// Scheduled work that needs no person. Not for browsers: pg_cron calls it every 10 minutes (piq-automation, migration
// 20261203000000) with the shared secret in "x-worker-key" (RESEARCH_WORKER_SECRET). Each run does a little of each job,
// within about 80 seconds, so the load spreads across the day:
//
//   boards     finds the public job board (Greenhouse, Lever, Ashby) of catalogue companies that have none, from the
//              company's own website, and fills it in so live openings appear. Each company is checked once a month.
//   sync       re-fetches proof accounts students already proved (GitHub, LeetCode, ...) once their stats are a day old,
//              so scores and rankings stay current without the student reconnecting.
//   snapshots  records today's progress snapshot for students who did not open the app, so history charts and
//              college analytics have no gaps.
//
// Drive closing and deadline reminders run inside the database (private.run_drive_automation, daily).
import { setCatalogOverrides } from '../src/lib/eligibility'
import { assembleProfile, RELATED, type RelatedRows } from '../src/lib/profileShape'
import { snapshotRow } from '../src/lib/snapshot'
import type { CatalogOverride } from '../src/data/types'
import { PLATFORMS, refreshProven, type Platform } from './connect'
import { env, log, sameKey } from './_lib'
import { db, discoverBoard, websiteFor } from './_research'

export const config = { runtime: 'edge' }

const BUDGET_MS = 80_000
const DAY = 86_400_000

type Report = { boards: number; synced: number; sync_failed: number; snapshots: number }

const send = (path: string, init: RequestInit) => db(path, init)
const patch = (path: string, body: unknown) => db(path, { method: 'PATCH', body: JSON.stringify(body), headers: { prefer: 'return=minimal' } })
const rows = async <T>(path: string) => (await (await db(path)).json()) as T[]
const inList = (ids: string[]) => `in.(${ids.map(encodeURIComponent).join(',')})`

/* ---------------------------------------------------------------- boards */

async function boards(until: number, report: Report) {
  const month = new Date(Date.now() - 30 * DAY).toISOString()
  const due = await rows<{ id: string; name: string; careers_url: string; source_url: string }>(
    `company_catalog?select=id,name,careers_url,source_url&ats=is.null&or=(ats_checked_at.is.null,ats_checked_at.lt."${month}")&order=ats_checked_at.asc.nullsfirst&limit=2`,
  )
  const robots = new Map<string, string>()
  for (const c of due) {
    if (Date.now() > until) return
    const site = c.careers_url ? new URL(c.careers_url).origin + '/' : await websiteFor(c.name).catch(() => '')
    const hit = site ? await discoverBoard(site, robots).catch(() => null) : null
    const now = new Date().toISOString()
    await patch(`company_catalog?id=eq.${encodeURIComponent(c.id)}`, hit ? { ats: hit.ats, ats_board: hit.board, ats_found_on: hit.foundOn, ats_checked_at: now } : { ats_checked_at: now })
    if (hit) report.boards++
  }
}

/* ---------------------------------------------------------------- proof re-sync */

async function sync(until: number, report: Report) {
  const dayAgo = new Date(Date.now() - 20 * 3_600_000).toISOString()
  const failedRecently = new Date(Date.now() - 6 * 3_600_000).toISOString()
  const due = await rows<{ user_id: string; platform: string; username: string; stats: Record<string, any> | null }>(
    `coding_profiles?select=user_id,platform,username,stats&stats->ownership->>proven=eq.true&synced_at=lt.${dayAgo}` +
      `&or=(refresh_failed_at.is.null,refresh_failed_at.lt."${failedRecently}")&order=synced_at.asc&limit=30`,
  )
  for (const row of due) {
    if (Date.now() > until) return
    if (!PLATFORMS.includes(row.platform as Platform) || !row.username) continue
    try {
      const done = await refreshProven(row.platform as Platform, row.user_id, row, send)
      if (done === 'synced') report.synced++
      else throw new Error('account renamed')
    } catch (e) {
      report.sync_failed++
      log('warn', 'automation sync', { platform: row.platform, message: e instanceof Error ? e.message : String(e) })
      await patch(`coding_profiles?user_id=eq.${row.user_id}&platform=eq.${row.platform}`, { refresh_failed_at: new Date().toISOString() }).catch(() => undefined)
    }
  }
}

/* ---------------------------------------------------------------- daily snapshots */

const CATALOG_COLUMNS = 'id,name,about,careers_url,ctc_min,ctc_max,ats,ats_board,source_url,last_checked,updated_at'

/** Loads full profiles for a batch of students the way the browser assembles one (src/lib/auth.tsx). */
async function loadProfiles(ids: string[]) {
  const many = Object.entries(RELATED).filter(([, q]) => !('limit' in q))
  const latest = Object.entries(RELATED).filter(([, q]) => 'limit' in q)
  const [bases, creds, ...lists] = await Promise.all([
    rows<Record<string, any>>(`profiles?select=*&id=${inList(ids)}`),
    rows<Record<string, any>>(`credentials?select=*&user_id=${inList(ids)}`),
    ...many.map(([t, q]) => {
      const [col, dir = 'asc'] = q.order.split('.')
      return rows<Record<string, any>>(`${t}?select=user_id,${q.select}&user_id=${inList(ids)}&order=${col}.${dir}`)
    }),
  ])
  // Tables where only the newest row counts (resume_analyses, jd_matches): one small query per student.
  const newest = await Promise.all(
    ids.map((id) => Promise.all(latest.map(([t, q]) => {
      const [col, dir = 'asc'] = q.order.split('.')
      return rows<Record<string, any>>(`${t}?select=${q.select}&user_id=eq.${id}&order=${col}.${dir}&limit=1`)
    }))),
  )
  return bases.map((base) => {
    const i = ids.indexOf(base.id)
    const rel = Object.fromEntries([
      ...many.map(([t], k) => [t, lists[k].filter((r) => r.user_id === base.id)]),
      ...latest.map(([t], k) => [t, newest[i][k]]),
    ]) as RelatedRows
    return { id: base.id as string, profile: { ...assembleProfile(base, rel), credentials: creds.filter((c) => c.user_id === base.id) } }
  })
}

async function snapshots(until: number, report: Report) {
  setCatalogOverrides(await rows<CatalogOverride>(`company_catalog?select=${CATALOG_COLUMNS}`))
  while (Date.now() < until) {
    const ids = (await (await db('rpc/automation_snapshot_due', { method: 'POST', body: JSON.stringify({ n: 40 }) })).json()) as string[]
    if (!ids.length) return
    const built = (await loadProfiles(ids)).map(({ id, profile }) => snapshotRow(id, profile))
    if (!built.length) return
    await db('progress_snapshots?on_conflict=user_id,day', { method: 'POST', body: JSON.stringify(built), headers: { prefer: 'return=minimal,resolution=merge-duplicates' } })
    report.snapshots += built.length
  }
}

/* ---------------------------------------------------------------- run */

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  if (!sameKey(env('RESEARCH_WORKER_SECRET') ?? '', req.headers.get('x-worker-key') ?? '')) return new Response('Forbidden', { status: 403 })
  const started = Date.now()
  const enc = new TextEncoder()
  const report: Report = { boards: 0, synced: 0, sync_failed: 0, snapshots: 0 }
  // Answer at once and keep working while the body streams, like the research worker.
  const body = new ReadableStream({
    async start(ctrl) {
      ctrl.enqueue(enc.encode('working\n'))
      // Each job gets its share of the budget; one failing job never stops the others.
      const jobs: [string, (until: number, r: Report) => Promise<void>, number][] = [['boards', boards, 0.2], ['sync', sync, 0.55], ['snapshots', snapshots, 1]]
      for (const [name, job, share] of jobs) {
        try {
          await job(started + BUDGET_MS * share, report)
        } catch (e) {
          log('error', 'automation', { job: name, message: e instanceof Error ? e.message : String(e) })
        }
      }
      log('info', 'automation', report)
      ctrl.enqueue(enc.encode(JSON.stringify(report) + '\n'))
      ctrl.close()
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } })
}

