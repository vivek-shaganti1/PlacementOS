// Shared helpers for the /api edge functions. Files starting with "_" are not deployed as routes.
import { scrub } from '../src/lib/scrub'
import { assembleProfile, RELATED, type RelatedRows } from '../src/lib/profileShape'
declare const process: { env: Record<string, string | undefined> }

export const env = (k: string) => process.env[k]

export const SUPABASE_URL = env('VITE_SUPABASE_URL') || env('SUPABASE_URL') || 'https://oewjimwozaksyigfyrkz.supabase.co'
export const SUPABASE_KEY =
  env('VITE_SUPABASE_PUBLISHABLE_KEY') || env('SUPABASE_PUBLISHABLE_KEY') || 'sb_publishable_l4oFZfheVfvTBAfU3t9sRg_AwdkNqse'
export const GROQ_MODEL = env('GROQ_MODEL') || 'openai/gpt-oss-120b'

/** The production project. Only the production deployment may talk to it (checklist D-18). */
const PRODUCTION = 'https://oewjimwozaksyigfyrkz.supabase.co'
/** A preview or staging deployment pointed at the production database refuses to run, instead of touching real records. */
export const wrongDatabase = () => {
  const target = env('VERCEL_ENV')
  return !!target && target !== 'production' && SUPABASE_URL === PRODUCTION
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

/** Every outbound request gets a deadline so a slow upstream cannot hold a function until the platform kills it. */
export const timeout = (ms: number) => AbortSignal.timeout(ms)

/** Compares a shared secret in constant time (for the scheduled workers). An empty expected value never matches. */
export const sameKey = (a: string, b: string) => {
  if (!a || a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

/** One JSON object per line, so logs can be searched by request id, route and status. */
export const log = (level: 'error' | 'warn' | 'info', event: string, fields: Record<string, unknown> = {}) => {
  const safe = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' ? scrub(v, k === 'stack' ? 1500 : 200) : v]))
  ;(level === 'error' ? console.error : console.log)(JSON.stringify({ level, event, at: new Date().toISOString(), ...safe }))
}

/** Sends an unexpected server error to Sentry when SENTRY_DSN is set: name, message and stack, scrubbed; nothing else. */
export async function report(e: unknown, route: string, requestId: string) {
  const dsn = env('SENTRY_DSN')
  const m = dsn?.match(/^https:\/\/([0-9a-f]+)@([\w.-]+)\/(\d+)$/)
  if (!m) return
  const [, key, host, project] = m
  const id = crypto.randomUUID().replace(/-/g, '')
  const err = e instanceof Error ? e : new Error(String(e))
  const event = {
    event_id: id, platform: 'javascript', level: 'error', timestamp: Date.now() / 1000, environment: env('VERCEL_ENV') ?? 'local',
    tags: { route, request_id: requestId },
    exception: { values: [{ type: err.name, value: scrub(err.message) }] },
    extra: { stack: scrub(err.stack, 1500) },
  }
  const body = `${JSON.stringify({ event_id: id })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}`
  await fetch(`https://${host}/api/${project}/envelope/?sentry_key=${key}&sentry_version=7`, { method: 'POST', body, signal: timeout(2_000) }).catch(() => undefined)
}

/** Only a failed network call or an unreadable upstream answer is an outage; any other TypeError is a bug of ours. */
const isUpstream = (e: unknown) =>
  (e instanceof TypeError && /fetch failed|failed to fetch|network|load failed|internal error; reference|connection/i.test(e.message)) ||
  (e instanceof SyntaxError && /JSON/i.test(e.message))

/** Run a handler, turning thrown HttpErrors into JSON responses. Every response carries x-request-id. */
export const handle = (fn: (req: Request) => Promise<Response>) => async (req: Request) => {
  const requestId = crypto.randomUUID()
  const route = new URL(req.url).pathname
  const done = (res: Response) => {
    const headers = new Headers(res.headers)
    headers.set('x-request-id', requestId)
    return new Response(res.body, { status: res.status, headers })
  }
  if (wrongDatabase()) return done(json({ error: 'This preview is not connected to a database.' }, 503))
  try {
    return done(await fn(req))
  } catch (e) {
    if (e instanceof HttpError) {
      if (e.status >= 500) log('error', 'request', { requestId, route, status: e.status, message: e.message })
      return done(json({ error: e.message }, e.status))
    }
    // An upstream that is slow, unreachable or answers garbage is not a bug here; say so with the right status, so
    // clients and monitoring can tell an outage from a defect.
    const { name, message, stack } = e as Error
    if (name === 'TimeoutError' || name === 'AbortError') {
      log('error', 'upstream timeout', { requestId, route, status: 504 })
      return done(json({ error: 'A service we depend on took too long. Try again shortly.' }, 504))
    }
    if (isUpstream(e)) {
      log('error', 'upstream', { requestId, route, status: 502, name, message })
      return done(json({ error: 'A service we depend on is not answering. Try again shortly.' }, 502))
    }
    log('error', 'unexpected', { requestId, route, status: 500, name, message, stack })
    await report(e, route, requestId)
    return done(json({ error: 'Unexpected server error', request_id: requestId }, 500))
  }
}

export const bearer = (req: Request) => {
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw new HttpError(401, 'Not signed in')
  return token
}

/** Calls Supabase REST as the signed-in user, so RLS applies. */
export async function rest(token: string, path: string, init: RequestInit = {}, apikey = SUPABASE_KEY) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    signal: timeout(10_000),
    ...init,
    headers: { apikey, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
  if (res.status === 401) throw new HttpError(401, 'Session expired. Please sign in again.')
  if (!res.ok) {
    const text = await res.text()
    // Turn the common database refusals into messages an admin can act on.
    const known = text.match(/(ROSTER_DOMAIN|APPLICATION_STEP|DRIVE_HAS_OUTCOMES|CREDENTIAL_TAKEN|RESEARCH_LIMIT): ([^"]{1,200})/)
    if (known) throw new HttpError(422, known[2])
    if (/coding_profiles_one_owner/.test(text)) throw new HttpError(409, 'Another student has already proven this account is theirs. If it is yours, ask your placement cell.')
    if (/credentials_one_owner/.test(text)) throw new HttpError(409, 'This certificate is already on another student\'s profile.')
    if (/org_students_roll_key/.test(text)) throw new HttpError(409, 'That roll number is already used by another student in this college. Check the roll number or update that student instead.')
    if (/"code":"23505"/.test(text)) throw new HttpError(409, 'This record already exists.')
    if (/"code":"42501"|row-level security/.test(text)) throw new HttpError(403, 'You do not have permission to change this.')
    // Never echo raw database text (table, column and constraint names) to the browser; keep it in the server log.
    // Only the error code and constraint are logged: Postgres "detail" text can contain the row's values (emails, names).
    let code = '', constraint = ''
    try {
      const j = JSON.parse(text)
      code = String(j.code ?? '')
      constraint = String(j.message ?? '').match(/constraint "([^"]+)"/)?.[1] ?? ''
    } catch {
      /* not JSON */
    }
    log('error', 'db', { status: res.status, path: path.split('?')[0], code, constraint })
    throw new HttpError(502, 'The database rejected this request. Try again, or contact your placement cell if it keeps happening.')
  }
  return res
}

/**
 * Records one AI action against the student's monthly plan quota, before the model is called.
 * Throws 429 with a readable message once the quota is used up.
 */
export async function consumeAi(token: string, kind: 'chat' | 'resume' | 'jd_match' | 'research') {
  // A switch for the owner: AI_DISABLED=true stops every model call without a deploy of new code.
  if (env('AI_DISABLED') === 'true') throw new HttpError(503, 'AI features are paused right now. Everything else still works.')
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_ai`, {
    signal: timeout(10_000),
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: kind }),
  })
  if (res.ok) return (await res.json()) as number
  const err = (await res.json().catch(() => ({}))) as { message?: string }
  const msg = err.message ?? ''
  if (msg.startsWith('AI_QUOTA: ')) throw new HttpError(429, msg.slice('AI_QUOTA: '.length))
  if (res.status === 401) throw new HttpError(401, 'Session expired. Please sign in again.')
  // Anything else is a database message; never pass its wording to the browser.
  log('error', 'consume_ai', { status: res.status, message: msg })
  throw new HttpError(403, 'AI is not available for this account.')
}

/** Loads the caller's own profile; doubles as token validation. */
/** The user id inside a bearer token. Not a verification: every caller passes the token to Supabase, which verifies it. */
export function tokenSubject(token: string): string {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const sub = (JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '='))) as { sub?: string }).sub ?? ''
    if (/^[0-9a-f-]{36}$/i.test(sub)) return sub
  } catch {
    /* fall through */
  }
  throw new HttpError(401, 'Session expired. Please sign in again.')
}

/** The claims of a token Supabase has already accepted. Not a verification on its own. */
export function tokenClaims(token: string): Record<string, any> {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '='))) as Record<string, any>
  } catch {
    return {}
  }
}

export async function loadProfile(token: string): Promise<Record<string, any>> {
  // Accounts on a temporary password can do nothing else until they choose their own (the database enforces this too).
  if (tokenClaims(token).app_metadata?.must_change_password === true) throw new HttpError(403, 'Choose your own password first.')
  // Filter by the caller's own id: admins and recruiters can see other profiles, so "the first visible row" is not "mine".
  const [profile] = (await (await rest(token, `profiles?select=*&id=eq.${tokenSubject(token)}&limit=1`)).json()) as Record<string, any>[]
  if (!profile) throw new HttpError(401, 'Not signed in')
  return profile
}

/** Loads the caller's profile together with every related table, assembled like the browser does. */
export async function loadStudent(token: string) {
  const base = await loadProfile(token)
  const entries = Object.entries(RELATED)
  const rows = await Promise.all(
    entries.map(async ([table, q]) => {
      const [col, dir = 'asc'] = q.order.split('.')
      const limit = 'limit' in q ? `&limit=${q.limit}` : ''
      // Scoped to this student explicitly as well as by RLS (admins and recruiters can see other students' rows).
      return (await rest(token, `${table}?select=${q.select}&user_id=eq.${base.id}&order=${col}.${dir}${limit}`)).json()
    }),
  )
  return assembleProfile(base, Object.fromEntries(entries.map(([t], i) => [t, rows[i]])) as RelatedRows) as Record<string, any> & { id: string }
}

/** Inserts or upserts rows (array or single object) as the caller. */
export async function insertRows(token: string, table: string, rows: unknown, upsertOn?: string) {
  await rest(token, `${table}${upsertOn ? `?on_conflict=${upsertOn}` : ''}`, {
    method: 'POST',
    body: JSON.stringify(rows),
    headers: { prefer: `return=minimal${upsertOn ? ',resolution=merge-duplicates' : ''}` },
  })
}

/**
 * Inserts rows into a "verified" table: coding stats this server fetched from the platforms, and resume and JD scores
 * it computed. Students can read and delete these rows but not write them, so a student cannot type in a 2400 rating or a
 * resume score of 100. Every row is stamped with `userId`, which the caller takes from the verified profile, never from
 * the request body. Before the database migration that removes students' write access, the student token still works,
 * so this falls back to it when the secret key is not configured.
 */
export async function insertVerified(token: string, userId: string, table: string, rows: Record<string, unknown> | Record<string, unknown>[], upsertOn?: string) {
  const stamped = Array.isArray(rows) ? rows.map((r) => ({ ...r, user_id: userId })) : { ...rows, user_id: userId }
  const key = env('SUPABASE_SECRET_KEY')
  await rest(key || token, `${table}${upsertOn ? `?on_conflict=${upsertOn}` : ''}`, {
    method: 'POST',
    body: JSON.stringify(stamped),
    headers: { prefer: `return=minimal${upsertOn ? ',resolution=merge-duplicates' : ''}` },
  }, key || SUPABASE_KEY)
}

export async function deleteRows(token: string, table: string, filter: string) {
  await rest(token, `${table}?${filter}`, { method: 'DELETE', headers: { prefer: 'return=minimal' } })
}

export async function saveProfile(token: string, id: string, patch: Record<string, unknown>) {
  await rest(token, `profiles?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(patch), headers: { prefer: 'return=minimal' } })
}

/** Profile columns students cannot write themselves (resume_text). Falls back to their token before the migration. */
export async function saveServerField(token: string, id: string, patch: Record<string, unknown>) {
  const key = env('SUPABASE_SECRET_KEY')
  await rest(key || token, `profiles?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(patch), headers: { prefer: 'return=minimal' } }, key || SUPABASE_KEY)
}

/** The name the college has on its roster: the only name a student cannot edit. */
export async function rosterName(id: string): Promise<string> {
  const key = env('SUPABASE_SECRET_KEY')
  if (!key) return ''
  const rows = (await (await rest(key, `org_students?user_id=eq.${id}&select=full_name&limit=1`, {}, key)).json()) as { full_name: string | null }[]
  return String(rows[0]?.full_name ?? '').trim()
}

/** Gives an AI action back when the model call failed. Never blocks the error the student should see. */
export async function refundAi(userId: string) {
  const key = env('SUPABASE_SECRET_KEY')
  if (!key) return
  await fetch(`${SUPABASE_URL}/rest/v1/rpc/refund_ai`, {
    signal: timeout(5_000),
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ target: userId }),
  }).catch(() => undefined)
}

/** What the model call cost, for the spend report. Never blocks or fails the answer. */
async function recordTokens(userId: string, total: number) {
  const key = env('SUPABASE_SECRET_KEY')
  if (!key) return
  await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_ai_tokens`, {
    signal: timeout(2_000),
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ target: userId, total: Math.round(total) }),
  }).catch(() => undefined)
}

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/** Models tried in order. Each Groq model has its own per-minute token budget, so falling back on 429 multiplies capacity. */
export const MODELS = [GROQ_MODEL, ...(env('GROQ_FALLBACK_MODELS') ?? 'openai/gpt-oss-20b,qwen/qwen3.8-27b').split(',').map((m) => m.trim())].filter(
  (m, i, all) => m && all.indexOf(m) === i,
)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function groq(messages: ChatMessage[], opts: { json?: boolean; maxTokens?: number; temperature?: number; user?: string } = {}) {
  if (env('AI_DISABLED') === 'true') throw new HttpError(503, 'AI features are paused right now. Everything else still works.')
  const key = env('GROQ_API_KEY')
  if (!key) throw new HttpError(503, 'The AI is not available right now.')
  let lastStatus = 0
  // One budget for the whole call, so a slow model leaves time for the next and the function ends before the platform kills it.
  const deadline = Date.now() + 24_000
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = deadline - Date.now()
      if (left < 2_000) throw new HttpError(504, 'The AI took too long to answer. Try again in a moment.')
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        signal: timeout(Math.min(left, 14_000)),
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: opts.temperature ?? 0.4,
          max_tokens: opts.maxTokens ?? 1000,
          ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
          ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
          messages,
        }),
      }).catch((e: unknown) => {
        // A timeout on one model moves on to the next instead of failing the whole request.
        log('error', 'groq fetch', { model, name: e instanceof Error ? e.name : 'error' })
        return null
      })
      if (!res) {
        lastStatus = 504
        break
      }
      if (res.ok) {
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { total_tokens?: number } }
        if (opts.user && data.usage?.total_tokens) await recordTokens(opts.user, data.usage.total_tokens)
        // Some models wrap reasoning in <think> tags; never show that to users.
        const content = data.choices?.[0]?.message?.content?.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
        if (content) return content
        lastStatus = 502
        break
      }
      lastStatus = res.status
      const detail = await res.text()
      log('error', 'groq', { model, status: res.status, message: detail })
      // Rate limited: wait briefly if the reset is imminent, otherwise move to the next model.
      const wait = Number(res.headers.get('retry-after') ?? '0')
      if (res.status === 429 && attempt === 0 && wait > 0 && wait <= 3) {
        await sleep(wait * 1000)
        continue
      }
      break
    }
  }
  throw new HttpError(502, lastStatus === 429 ? 'The AI is at its usage limit right now. Try again in a minute.' : 'The AI service returned an error.')
}

/** House style for AI text: no emojis, em dashes, arrows or checkmark bullets. */
export const STYLE_RULES =
  'Write in plain, professional English. Do not use emojis, em dashes, arrows or checkmark symbols. Do not use the construction "it is not X, it is Y". Use commas, colons or full stops instead of dashes.'

export function tidy(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s*–\s*(?=\D)/g, ', ')
    .replace(/\s*(→|->|⇒)\s*/g, ' to ')
    .replace(/^[ \t]*[✓✔✅☑]\s*/gm, '- ')
    .replace(/[✓✔✅☑★]/g, '')
    .replace(/,\s*,/g, ',')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** Applies tidy() to every string inside a JSON-like value. */
export function tidyDeep<T>(value: T): T {
  if (typeof value === 'string') return tidy(value) as T
  if (Array.isArray(value)) return value.map(tidyDeep) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tidyDeep(v)])) as T
  return value
}

export function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T
  } catch {
    const m = text.match(/\{[\s\S]*\}/)
    if (m) return JSON.parse(m[0]) as T
    throw new HttpError(502, 'The AI returned malformed data. Please retry.')
  }
}
