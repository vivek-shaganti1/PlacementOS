import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState, type FormEvent, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import Avatar from '../components/Avatar'
import { BarList, Columns, EmptyChart, SERIES } from '../components/charts'
import { Card, Meter, Page, Ring, Stat } from '../components/Page'
import { useAdminOrgs, useRecruiter, useStudents, type StudentRow } from '../lib/admin'
import { useAuth } from '../lib/auth'
import { sectionLabel, yearLabel, yearOfStudy } from '../lib/academics'
import { provenIntegrations } from '../lib/trust'
import { ShowMoreButton, useShowMore } from '../components/ShowMore'
import { branchCode, evaluateJob, SKILL_SHORT, SKILLS, type JobPosting } from '../lib/eligibility'
import { FILE_SIGNALS, TRACK_BY_ID, TRACKS, tracksFor, type FileSignal } from '../lib/branches'
import { ctcText, isOpen, STATUS_META, useJobs, type JobApplication, type JobStatus } from '../lib/jobs'
import { useApp } from '../lib/store'
import { errMsg, supabase, type Credential } from '../lib/supabase'
import { safeUrl } from '../lib/links'
import { plural } from '../lib/format'
import { HoldButton } from '../components/HoldButton'
import { useDialog } from '../lib/useDialog'
import { istDay } from '../lib/dates'

const tone = (v: number) => (v >= 75 ? '#12b76a' : v >= 55 ? '#f79009' : '#f04438')

function Denied() {
  return (
    <Page title="Admin" subtitle="This area is for the placement cell.">
      <Card><p className="py-8 text-center text-[13px] text-ink-mute">You don't have admin access. Ask an existing admin to add you under Admin → Admins.</p></Card>
    </Page>
  )
}

/* ================================================================ overview */
export function AdminOverview() {
  const { isAdmin } = useAuth()
  const { rows, loading } = useStudents()
  const { jobs, applications } = useJobs()
  const navigate = useNavigate()
  if (!isAdmin) return <Denied />
  const students = rows.filter((r) => !r.isAdmin || r.profile.onboarded_at)
  const onboarded = students.filter((r) => r.profile.onboarded_at).length
  const analysed = students.filter((r) => r.resume !== null)
  const avg = (f: (r: StudentRow) => number) => (students.length ? Math.round(students.reduce((a, r) => a + f(r), 0) / students.length) : 0)
  const bands = [
    { band: '0-39', n: students.filter((r) => r.readiness < 40).length },
    { band: '40-59', n: students.filter((r) => r.readiness >= 40 && r.readiness < 60).length },
    { band: '60-74', n: students.filter((r) => r.readiness >= 60 && r.readiness < 75).length },
    { band: '75-89', n: students.filter((r) => r.readiness >= 75 && r.readiness < 90).length },
    { band: '90+', n: students.filter((r) => r.readiness >= 90).length },
  ]
  const branches = Object.entries(students.reduce<Record<string, number>>((a, r) => ({ ...a, [r.profile.branch || 'Not set']: (a[r.profile.branch || 'Not set'] ?? 0) + 1 }), {}))
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value)
  const funnel = (Object.keys(STATUS_META) as JobStatus[]).map((s) => ({ name: STATUS_META[s].label, value: applications.filter((a) => a.status === s).length }))

  return (
    <Page title="Placement cell" subtitle="Live view of every student, drive and application." wide>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        <Stat label="Students" value={`${students.length}`} sub={`${onboarded} completed onboarding`} />
        <Stat label="Avg. readiness" value={`${avg((r) => r.readiness)}`} sub="Each student's own track" tone="text-brand-dark" />
        {/* Only students with an analysed resume count; with none, there is no average to show. */}
        <Stat label="Avg. resume score" value={analysed.length ? `${Math.round(analysed.reduce((a, r) => a + (r.resume ?? 0), 0) / analysed.length)}` : '—'} sub={analysed.length ? `Across ${analysed.length} analysed resume${analysed.length === 1 ? '' : 's'}` : 'No resumes analysed yet'} />
        <Stat label="Open drives" value={`${jobs.filter(isOpen).length}`} sub={`${jobs.length} posted in total`} />
        <Stat label="Offers" value={`${applications.filter((a) => a.status === 'offer').length}`} sub={plural(applications.length, 'application')} tone="text-[#067647]" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="Readiness distribution">
          {students.length ? <Columns data={bands} x="band" y="n" name="Students" height={220} /> : <EmptyChart>{loading ? 'Loading…' : 'No students yet.'}</EmptyChart>}
        </Card>
        <Card title="Students by branch">
          {branches.length ? <BarList data={branches.slice(0, 6)} color={SERIES[0]} /> : <EmptyChart>No students yet.</EmptyChart>}
        </Card>
        <Card title="Application pipeline">
          <BarList data={funnel} color={SERIES[2]} />
        </Card>
      </div>

      <Card title="Top students" action={<button onClick={() => navigate('/admin/students')} className="text-[11.5px] font-semibold text-brand-dark hover:underline">All students →</button>}>
        <div className="divide-y divide-line">
          {students.slice(0, 8).map((r) => (
            <div key={r.profile.id} className="flex items-center gap-3 py-2.5">
              <span className="w-8 text-[13px] font-semibold text-ink-faint">#{r.rank}</span>
              <Avatar src={r.profile.avatar_url ?? undefined} name={r.profile.full_name || r.profile.email} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-ink">{r.profile.full_name || r.profile.email}</span>
                <span className="block truncate text-[11px] text-ink-mute">{r.profile.branch || '—'} · {r.profile.batch || '—'} · CGPA {r.profile.cgpa || '—'}</span>
              </span>
              <span className="hidden text-[12px] text-ink-mute sm:inline">Readiness {r.readiness}</span>
              <span className="w-[48px] text-right sm:w-[70px]"><span className="block text-[14px] font-semibold text-brand-dark">{r.score}</span><span className="block text-[10px] text-ink-faint">Rank score</span></span>
            </div>
          ))}
          {!students.length && <p className="py-6 text-center text-[12px] text-ink-faint">{loading ? 'Loading…' : 'No students have signed up yet.'}</p>}
        </div>
      </Card>
      <FeedbackSummary />
    </Page>
  )
}

const FEEDBACK_LABEL: Record<string, string> = {
  next_step: 'Next best step', roadmap: 'Learning roadmap', assistant: 'AI assistant', what_if: 'What-If Simulator', eligibility: 'Eligibility stacks', resume: 'Resume analysis',
}

/** How useful students find each kind of recommendation, with their latest comments. */
function FeedbackSummary() {
  const [rows, setRows] = useState<{ target: string; helpful: boolean; comment: string; created_at: string }[]>([])
  useEffect(() => {
    supabase.from('recommendation_feedback').select('target, helpful, comment, created_at').order('created_at', { ascending: false }).limit(500).then(({ data }) => setRows(data ?? []))
  }, [])
  const byTarget = Object.keys(FEEDBACK_LABEL).map((t) => {
    const xs = rows.filter((r) => r.target === t)
    return { t, n: xs.length, pct: xs.length ? Math.round((xs.filter((r) => r.helpful).length / xs.length) * 100) : null }
  })
  const comments = rows.filter((r) => r.comment).slice(0, 5)
  return (
    <Card title={`Student feedback on recommendations (${rows.length})`}>
      {rows.length === 0 ? (
        <p className="py-4 text-center text-[12.5px] text-ink-faint">No feedback yet. Students rate the next best step, the What-If Simulator and other recommendations as they use them.</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
            {byTarget.filter((x) => x.n).map((x) => (
              <Meter key={x.t} label={`${FEEDBACK_LABEL[x.t]} · ${x.n} response${x.n === 1 ? '' : 's'}`} value={x.pct ?? 0} tone={(x.pct ?? 0) >= 70 ? '#12b76a' : (x.pct ?? 0) >= 50 ? '#f79009' : '#f04438'} />
            ))}
          </div>
          {comments.length > 0 && (
            <div className="mt-4 space-y-1.5 text-[12.5px]">
              <p className="font-semibold text-ink">Latest suggestions</p>
              {comments.map((c, i) => <p key={i} className="text-ink-soft"><span className="text-ink-faint">{FEEDBACK_LABEL[c.target]}:</span> {c.comment}</p>)}
            </div>
          )}
        </>
      )}
    </Card>
  )
}

/* ================================================================ students */
/**
 * Objective evidence beyond coding platforms: design files found in GitHub, KiCad components, Credly badges, Hugging Face,
 * CTFtime, NPTEL certificates and GATE scorecards. The placement cell confirms GATE scorecards here after opening the PDF.
 */
function EvidencePanel({ p }: { p: StudentRow['profile'] }) {
  const { showToast } = useApp()
  const [creds, setCreds] = useState<Credential[]>([])
  const load = () =>
    supabase.from('credentials').select('*').eq('user_id', p.id).order('created_at', { ascending: false }).then(({ data }) => setCreds((data ?? []) as Credential[]))
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id])
  // Only accounts the student proved are evidence.
  const i = provenIntegrations(p.integrations)
  const signals = Object.entries(i.github?.signals ?? {}) as [FileSignal, { repos: string[]; files: number }][]
  const parts = [...new Set((i.github?.kicad ?? []).flatMap((k) => k.components))]
  const review = async (id: string, approve: boolean) => {
    // The file must still be the one submitted: its fingerprint was recorded by the server at that moment.
    const c = creds.find((x) => x.id === id)
    if (approve && c?.file_path && !c.data.sha256 && !window.confirm('This scorecard has no recorded fingerprint. Confirm only if you have opened the PDF and it is genuine.')) return
    if (approve && c?.file_path && c.data.sha256) {
      const { data: file } = await supabase.storage.from('resumes').download(c.file_path)
      const hash = file ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('') : ''
      if (hash !== c.data.sha256) return showToast('This scorecard file has changed since it was submitted. Reject it and ask the student to submit again.')
    }
    const { error } = await supabase.rpc('review_credential', { target: id, approve })
    if (error) return showToast(errMsg(error))
    showToast(approve ? 'Confirmed.' : 'Rejected.')
    load()
  }
  const openPdf = async (path: string) => {
    const win = window.open('', '_blank')
    if (win) win.opener = null
    const { data, error } = await supabase.storage.from('resumes').createSignedUrl(path, 120)
    if (error || !data) {
      win?.close()
      return showToast(`Could not open the scorecard: ${error ? errMsg(error) : 'not found'}`)
    }
    // A blocked pop-up must not fail silently: open it here instead.
    if (win) win.location.href = data.signedUrl
    else window.location.assign(data.signedUrl)
  }
  const empty = !signals.length && !parts.length && !i.credly?.badges.length && !i.huggingface && !i.ctftime && !creds.length
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] font-semibold text-ink">Verified evidence</p>
        <span className="text-[11px] text-ink-faint">Tracks: {tracksFor(p).map((t) => TRACK_BY_ID.get(t)?.label).join(', ')}</span>
      </div>
      {empty && <p className="mt-1 text-[12px] text-ink-mute">No design files, badges or certificates yet.</p>}
      {signals.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {signals.map(([sig, v]) => (
            <span key={sig} title={v.repos.join(', ')} className="rounded-full border border-[#c9f0d9] bg-[#ecfdf3] px-2 py-0.5 text-[11px] font-medium text-[#067647]">{FILE_SIGNALS[sig].label} · {plural(v.repos.length, 'repo')}</span>
          ))}
        </div>
      )}
      {parts.length > 0 && <p className="mt-2 text-[12px] text-ink-soft"><b className="font-semibold">KiCad components:</b> {parts.slice(0, 18).join(', ')}</p>}
      {!!i.credly?.badges.length && <p className="mt-2 text-[12px] text-ink-soft"><b className="font-semibold">Credly:</b> {i.credly.badges.slice(0, 6).map((b) => `${b.name} (${b.issuer})`).join(' · ')}</p>}
      {i.huggingface && <p className="mt-2 text-[12px] text-ink-soft"><b className="font-semibold">Hugging Face:</b> {plural(i.huggingface.models, 'model')}, {plural(i.huggingface.datasets, 'dataset')}, {i.huggingface.downloads.toLocaleString('en-US')} downloads</p>}
      {i.ctftime && <p className="mt-2 text-[12px] text-ink-soft"><b className="font-semibold">CTFtime:</b> {i.ctftime.team}, {Math.round(i.ctftime.rating_points)} rating points ({i.ctftime.year})</p>}
      {creds.length > 0 && (
        <div className="mt-2 divide-y divide-line rounded-[12px] border border-line bg-white/70">
          {creds.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[12px]">
              <span className="font-semibold text-ink">{c.kind === 'gate' ? c.title : `NPTEL · ${c.title || c.ref}`}</span>
              <span className="text-ink-mute">{c.kind === 'gate' ? `Score ${c.score}${c.data.air ? ` · AIR ${c.data.air}` : ''} · reg. ${c.ref}` : c.skill}</span>
              <span className="text-[11px] font-medium text-ink-faint">{c.status === 'verified' ? (c.verified_by === 'platform' ? 'Confirmed automatically: NPTEL shows the roster name' : 'Confirmed') : c.status === 'pending' ? (c.kind === 'nptel' ? 'Found on nptel.ac.in, not yet confirmed' : 'Pending') : c.status}</span>
              {c.kind === 'gate' && c.file_path && <button onClick={() => openPdf(c.file_path!)} className="text-brand-dark underline">Open PDF</button>}
              {c.status === 'pending' && (
                <span className="ml-auto flex gap-2">
                  <button onClick={() => review(c.id, true)} className="rounded-md bg-[#12b76a] px-2.5 py-1 text-[11px] font-semibold text-white">Confirm</button>
                  <button onClick={() => review(c.id, false)} className="rounded-md border border-line px-2.5 py-1 text-[11px] font-medium text-[#b42318]">Reject</button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Where a student's academics come from, so the placement cell and recruiters know which numbers to trust. */
function AcademicsBadge({ source }: { source?: 'default' | 'student' | 'college' }) {
  if (!source) return null
  const meta = {
    college: ['Verified by placement cell', 'border-[#c9f0d9] bg-[#ecfdf3] text-[#067647]'],
    student: ['Self-reported, locked', 'border-[#fde7c2] bg-[#fffaeb] text-[#b54708]'],
    default: ['Not entered yet', 'border-line bg-white text-ink-mute'],
  }[source]
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta[1]}`}>{meta[0]}</span>
}

function StudentDrawer({ row, applications, jobs, orgName, onClose }: { row: StudentRow; applications: JobApplication[]; jobs: JobPosting[]; orgName?: string; onClose: () => void }) {
  const p = row.profile
  const { showToast } = useApp()
  const i = provenIntegrations(p.integrations)
  const drawer = useRef<HTMLElement>(null)
  useDialog(true, onClose, drawer)
  const openResume = async () => {
    if (!p.resume_path) return
    const win = window.open('', '_blank')
    if (win) win.opener = null
    const { data, error } = await supabase.storage.from('resumes').createSignedUrl(p.resume_path, 300)
    if (error || !data) {
      win?.close()
      return showToast(`Could not open resume: ${error ? errMsg(error) : 'not found'}`)
    }
    // A blocked pop-up must not fail silently: open it here instead.
    if (win) win.location.href = data.signedUrl
    else window.location.assign(data.signedUrl)
  }
  const apps = applications.filter((a) => a.user_id === p.id)
  return (
    <motion.div className="fixed inset-0 z-50 flex justify-end bg-[oklch(0.2_0.05_285/0.18)] p-2 sm:p-3" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.2 } }} exit={{ opacity: 0, transition: { duration: 0.16 } }} onMouseDown={onClose}>
      <motion.aside
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-label={`Student: ${p.full_name || p.email}`}
        className="glass-strong scroll-thin h-full w-full max-w-[560px] overflow-y-auto overscroll-contain rounded-[24px] p-4 sm:p-6"
        initial={{ opacity: 0, transform: 'translateX(48px)' }}
        animate={{ opacity: 1, transform: 'translateX(0px)', transition: { duration: 0.32, ease: [0.32, 0.72, 0, 1] } }}
        exit={{ opacity: 0, transform: 'translateX(32px)', transition: { duration: 0.18, ease: [0.23, 1, 0.32, 1] } }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-start gap-4">
          <Avatar src={p.avatar_url ?? undefined} name={p.full_name || p.email} size={56} />
          <div className="min-w-0 flex-1">
            <p className="text-[19px] font-semibold tracking-[-0.02em] text-ink">{p.full_name || 'n/a'}</p>
            <p className="text-[12px] text-ink-mute">{yearLabel(yearOfStudy(p.batch, p.program))} · {p.branch}{p.section ? ` · Section ${p.section}` : ''} · Class of {p.batch || 'n/a'} · {orgName ?? p.college}</p>
            <p className="text-[12px] text-ink-mute">Roll number: <span className="tabular-nums text-ink">{p.roll_number || 'not set'}</span></p>
            <p className="text-[12px] text-ink-mute">{[p.email, p.phone].filter(Boolean).join(' · ')}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-[11.5px] font-semibold">
              {safeUrl(p.linkedin_url) && <a href={safeUrl(p.linkedin_url)} target="_blank" rel="noreferrer" className="text-brand-dark hover:underline">LinkedIn</a>}
              {p.github_username && <a href={`https://github.com/${p.github_username}`} target="_blank" rel="noreferrer" className="text-brand-dark hover:underline">GitHub</a>}
              {safeUrl(p.portfolio_url) && <a href={safeUrl(p.portfolio_url)} target="_blank" rel="noreferrer" className="text-brand-dark hover:underline">Portfolio</a>}
              {p.resume_path && <button onClick={openResume} className="text-brand-dark hover:underline">Resume</button>}
            </div>
          </div>
          <Ring value={row.score} size={84} stroke={8} label={`Rank #${row.rank}`} />
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <p className="text-[12px] font-semibold text-ink">Academics</p>
          <AcademicsBadge source={p.academics_source} />
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          {[['CGPA', p.cgpa || '—'], ['Backlogs', p.backlogs], ['Class X', `${p.class_x || '—'}%`], ['Class XII', `${p.class_xii || '—'}%`]].map(([k, v]) => (
            <div key={k as string} className="rounded-[12px] border border-white/80 bg-white/70 px-2 py-2.5">
              <p className="text-[10.5px] text-ink-mute">{k}</p>
              <p className="text-[15px] font-semibold text-ink">{v}</p>
            </div>
          ))}
        </div>

        <p className="mt-5 text-[12px] font-semibold text-ink">Skills from proven evidence</p>
        <div className="mt-2 grid grid-cols-1 gap-x-5 gap-y-2.5 sm:grid-cols-2">
          {(row.trusted.skills).slice(0, 8).map((s) => <Meter key={s.name} label={SKILL_SHORT[s.name] ?? s.name} value={s.level} tone={tone(s.level)} />)}
        </div>

        <p className="mt-5 text-[12px] font-semibold text-ink">Coding profiles</p>
        <table className="mt-2 w-full text-left text-[12px]">
          <tbody>
            {[
              ['GitHub', p.github_username, p.github_username && `https://github.com/${p.github_username}`, i.github ? `${i.github.original_repos} original repos · ${i.github.stars} stars · ${i.github.followers} followers` : p.github_username ? 'Connected, ownership not proven' : 'Not connected'],
              ['LeetCode', p.leetcode_username, p.leetcode_username && `https://leetcode.com/u/${p.leetcode_username}`, i.leetcode ? `${i.leetcode.solved} solved (Easy ${i.leetcode.easy} · Medium ${i.leetcode.medium} · Hard ${i.leetcode.hard})${i.leetcode.contest_rating ? ` · contest ${i.leetcode.contest_rating} over ${i.leetcode.contests}` : ''}` : 'Not connected'],
              ['Codeforces', p.codeforces_username, p.codeforces_username && `https://codeforces.com/profile/${p.codeforces_username}`, i.codeforces ? `${i.codeforces.rating ?? 'unrated'}${i.codeforces.rank ? ` (${i.codeforces.rank})` : ''} · peak ${i.codeforces.max_rating ?? 'n/a'}${i.codeforces.solved != null ? ` · ${i.codeforces.solved} solved` : ''}` : 'Not connected'],
              ['CodeChef', p.codechef_username, p.codechef_username && `https://www.codechef.com/users/${p.codechef_username}`, i.codechef ? `${i.codechef.rating ?? 'unrated'}${i.codechef.stars ? ` · ${i.codechef.stars} star` : ''}${i.codechef.solved != null ? ` · ${i.codechef.solved} solved` : ''}` : 'Not connected'],
              ['HackerRank', p.hackerrank_username, p.hackerrank_username && `https://www.hackerrank.com/profile/${p.hackerrank_username}`, p.hackerrank_username ? 'Profile link only' : 'Not added'],
            ].map(([k, user, url, detail]) => (
              <tr key={k as string} className="border-b border-line align-top">
                <td className="w-[92px] py-2 font-semibold text-ink">{k}</td>
                <td className="py-2 text-ink-soft">
                  {user ? <a href={url as string} target="_blank" rel="noreferrer" className="text-brand underline">@{user}</a> : null}
                  <span className="block text-ink-mute">{detail}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <EvidencePanel p={p} />

        {i.github?.top_repos.length ? (
          <>
            <p className="mt-5 text-[12px] font-semibold text-ink">GitHub repositories ({i.github.top_repos.length})</p>
            <div className="mt-1.5 divide-y divide-line">
              {i.github.top_repos.map((r) => (
                <div key={r.name} className="py-2 text-[12px]">
                  <div className="flex items-baseline gap-2">
                    <a href={safeUrl(r.url)} target="_blank" rel="noreferrer" className="font-semibold text-brand underline">{r.name}</a>
                    <span className="text-ink-faint">{[r.language, r.stars ? `${r.stars} stars` : ''].filter(Boolean).join(' · ')}</span>
                  </div>
                  {r.description && <p className="text-ink-mute">{r.description}</p>}
                  {r.topics.length > 0 && <p className="text-[11px] text-ink-faint">{r.topics.slice(0, 6).join(', ')}</p>}
                </div>
              ))}
            </div>
          </>
        ) : null}

        <p className="mt-5 text-[12px] font-semibold text-ink">Resume</p>
        {p.resume_analysis ? (
          <div className="mt-1.5 text-[12px] text-ink-soft">
            <p>Score <span className="tabular-nums text-ink">{p.resume_analysis.overall}</span> · {p.resume_analysis.stats.words} words · {p.resume_analysis.stats.quantified} of {p.resume_analysis.stats.bullets} bullets quantified</p>
            <p className="mt-1 text-ink-mute">{p.resume_analysis.summary}</p>
          </div>
        ) : (
          <p className="mt-1.5 text-[12px] text-ink-faint">{p.resume_path ? 'Uploaded, not analyzed yet.' : 'No resume uploaded.'}</p>
        )}
        <p className="mt-2 text-[12px] text-ink-mute">Profile strength {row.strength}% · readiness {row.readiness} · {plural(row.eligible, 'company', 'companies')} eligible</p>

        <p className="mt-5 text-[12px] font-semibold text-ink">Projects ({p.projects.length})</p>
        <ul className="mt-1.5 space-y-1 text-[12px] text-ink-soft">
          {p.projects.map((x) => <li key={x.title}>• <b className="text-ink">{x.title}</b>{x.tech && <span className="text-ink-faint"> · {x.tech}</span>}</li>)}
        </ul>
        <p className="mt-4 text-[12px] font-semibold text-ink">Experience</p>
        <ul className="mt-1.5 space-y-1 text-[12px] text-ink-soft">
          {p.internships.map((x) => <li key={x.org + x.role}>• {x.role} · {x.org} <span className="text-ink-faint">{x.period}</span></li>)}
          {!p.internships.length && <li className="text-ink-faint">None listed.</li>}
        </ul>
        <p className="mt-4 text-[12px] font-semibold text-ink">Certifications ({p.certifications.length})</p>
        <ul className="mt-1.5 space-y-1 text-[12px] text-ink-soft">
          {p.certifications.map((c) => <li key={c.name}>{safeUrl(c.credential_url) ? <a href={safeUrl(c.credential_url)} target="_blank" rel="noreferrer" className="underline">{c.name}</a> : c.name}<span className="text-ink-faint"> {[c.issuer, c.date].filter(Boolean).join(' · ')}</span></li>)}
          {!p.certifications.length && <li className="text-ink-faint">None listed.</li>}
        </ul>
        <p className="mt-4 text-[12px] font-semibold text-ink">Achievements ({p.achievements.length})</p>
        <ul className="mt-1.5 space-y-1 text-[12px] text-ink-soft">
          {p.achievements.map((a) => <li key={a.title}>{a.title}<span className="text-ink-faint"> {[a.detail, a.date].filter(Boolean).join(' · ')}</span></li>)}
          {!p.achievements.length && <li className="text-ink-faint">None listed.</li>}
        </ul>

        <p className="mt-4 text-[12px] font-semibold text-ink">Applications ({apps.length})</p>
        <div className="mt-1.5 space-y-1.5">
          {apps.map((a) => {
            const j = jobs.find((x) => x.id === a.job_id)
            return (
              <p key={a.job_id} className="flex items-center gap-2 text-[12px] text-ink-soft">
                <span className="flex-1">{j?.company} — {j?.role}</span>
                <span className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${STATUS_META[a.status].cls}`}>{STATUS_META[a.status].label}</span>
              </p>
            )
          })}
        </div>
      </motion.aside>
    </motion.div>
  )
}

export function AdminStudents() {
  const { isAdmin, isSuperAdmin } = useAuth()
  const { rows, loading, error } = useStudents()
  const { orgs } = useAdminOrgs()
  const [params] = useSearchParams()
  const [org, setOrg] = useState(params.get('org') ?? 'all')
  const orgName = (id: string | null) => orgs.find((o) => o.id === id)?.short_name || orgs.find((o) => o.id === id)?.name || 'No college'
  const { jobs, applications } = useJobs()
  const [q, setQ] = useState('')
  const [branch, setBranch] = useState(params.get('branch') ?? 'all')
  const [batch, setBatch] = useState('all')
  const [year, setYear] = useState(params.get('year') ?? 'all')
  const [section, setSection] = useState(params.get('section') ?? 'all')
  const [sort, setSort] = useState<'score' | 'readiness' | 'cgpa' | 'resume' | 'dsa' | 'solved' | 'projects' | 'internships' | 'applications'>('score')
  const [open, setOpen] = useState<StudentRow | null>(null)
  // Numeric thresholds (blank = no filter) and application filters
  const [minCgpa, setMinCgpa] = useState('')
  const [maxBacklogs, setMaxBacklogs] = useState('')
  const [minProjects, setMinProjects] = useState('')
  const [minScore, setMinScore] = useState('')
  const [minSolved, setMinSolved] = useState('')
  const [drive, setDrive] = useState('any')
  const [appStatus, setAppStatus] = useState('any')
  const [onboarding, setOnboarding] = useState('any')
  const branches = [...new Set(rows.map((r) => branchCode(r.profile.branch)))].sort()
  const sections = [...new Set(rows.map((r) => r.profile.section || ''))].sort()
  const batches = [...new Set(rows.map((r) => r.profile.batch).filter(Boolean))]
  const appsOf = useMemo(() => {
    const m = new Map<string, JobApplication[]>()
    for (const a of applications) m.set(a.user_id, [...(m.get(a.user_id) ?? []), a])
    return m
  }, [applications])
  const num = (v: string) => (v.trim() === '' ? null : Number(v))
  const filtersOn = [minCgpa, maxBacklogs, minProjects, minScore, minSolved].some((v) => v !== '') || drive !== 'any' || appStatus !== 'any' || onboarding !== 'any'
  const clearFilters = () => {
    setMinCgpa(''); setMaxBacklogs(''); setMinProjects(''); setMinScore(''); setMinSolved(''); setDrive('any'); setAppStatus('any'); setOnboarding('any')
  }
  const shown = useMemo(() => {
    const val = (r: StudentRow) =>
      sort === 'cgpa' ? r.profile.cgpa
        : sort === 'resume' ? r.resume ?? -1
          : sort === 'projects' ? r.trusted.integrations.github?.original_repos ?? 0
            : sort === 'internships' ? r.profile.internships.length
              : sort === 'applications' ? appsOf.get(r.profile.id)?.length ?? 0
                : r[sort]
    const [cg, bl, pr, sc, so] = [num(minCgpa), num(maxBacklogs), num(minProjects), num(minScore), num(minSolved)]
    return rows
      .filter((r) => (r.profile.full_name + r.profile.email + r.profile.college + (r.profile.roll_number ?? '')).toLowerCase().includes(q.toLowerCase()))
      .filter((r) => (branch === 'all' || branchCode(r.profile.branch) === branch) && (batch === 'all' || r.profile.batch === batch))
      .filter((r) => year === 'all' || String(yearOfStudy(r.profile.batch, r.profile.program)) === year)
      .filter((r) => section === 'all' || (r.profile.section || '') === section)
      .filter((r) => org === 'all' || (org === 'none' ? !r.profile.org_id : r.profile.org_id === org))
      .filter((r) => (cg == null || r.profile.cgpa >= cg) && (bl == null || r.profile.backlogs <= bl) && (pr == null || (r.trusted.integrations.github?.original_repos ?? 0) >= pr))
      .filter((r) => (sc == null || r.score >= sc) && (so == null || r.solved >= so))
      .filter((r) => onboarding === 'any' || (onboarding === 'done' ? !!r.profile.onboarded_at : !r.profile.onboarded_at))
      .filter((r) => {
        const apps = appsOf.get(r.profile.id) ?? []
        if (drive === 'any' && appStatus === 'any') return true
        if (appStatus === 'none') return drive === 'any' ? apps.length === 0 : !apps.some((a) => a.job_id === drive)
        return apps.some((a) => (drive === 'any' || a.job_id === drive) && (appStatus === 'any' || a.status === appStatus))
      })
      .sort((a, b) => val(b) - val(a))
  }, [rows, q, branch, batch, year, section, sort, org, minCgpa, maxBacklogs, minProjects, minScore, minSolved, drive, appStatus, onboarding, appsOf])
  const page = useShowMore(shown)
  if (!isAdmin) return <Denied />

  const exportCsv = () => {
    const head = ['Rank', 'Name', 'Roll number', 'College', 'Email', 'Phone', 'Year', 'Branch', 'Section', 'Batch', 'CGPA', 'Backlogs', 'Projects', 'Internships', 'Applications', 'Readiness', 'Resume', 'Lead skill', 'Problems solved', 'Profile strength', 'Score']
    const lines = shown.map((r) => [r.rank, r.profile.full_name, r.profile.roll_number ?? '', orgName(r.profile.org_id), r.profile.email, r.profile.phone, yearLabel(yearOfStudy(r.profile.batch, r.profile.program)), r.profile.branch, r.profile.section, r.profile.batch, r.profile.cgpa, r.profile.backlogs, r.profile.projects.length, r.profile.internships.length, appsOf.get(r.profile.id)?.length ?? 0, r.readiness, r.resume ?? '', r.dsa, r.solved, r.strength, r.score])
    // A cell starting with = + - @ is a formula in Excel and Sheets; prefix it so student-entered text stays text.
    const cell = (v: unknown) => {
      let s = String(v ?? '')
      // Phone numbers ("+91 98…") are not formulas: leave values made only of digits, +, spaces and dashes alone.
      if (/^[=+\-@\t\r]/.test(s) && !/^[+\d][\d\s\-()]*$/.test(s)) s = `'${s}`
      return `"${s.replace(/"/g, '""')}"`
    }
    const csv = [head, ...lines].map((l) => l.map(cell).join(',')).join('\n')
    const a = document.createElement('a')
    // The byte-order mark tells Excel the file is UTF-8, so names in Indic scripts, accents and "₹" open correctly.
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    a.href = url
    a.download = `placementiq-students-${istDay()}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <Page title="Students" subtitle="Ranked by a composite placement score: 50% readiness for their tracks, 30% lead skill, 20% CGPA. Only proven evidence and academics count." wide actions={<button onClick={exportCsv} className="btn-glass">Export CSV</button>}>
      <Card>
        <div className="flex flex-wrap gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, roll number" aria-label="Search students" className="field w-full sm:w-[260px]" />
          {orgs.length > 1 && (
            <select value={org} onChange={(e) => setOrg(e.target.value)} className="field w-full sm:w-auto" aria-label="College">
              <option value="all">All colleges</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              {isSuperAdmin && <option value="none">No college</option>}
            </select>
          )}
          <select value={branch} onChange={(e) => setBranch(e.target.value)} className="field w-full sm:w-auto" aria-label="Branch">
            <option value="all">All branches</option>
            {branches.map((b) => <option key={b}>{b}</option>)}
          </select>
          <select value={year} onChange={(e) => setYear(e.target.value)} className="field w-full sm:w-auto" aria-label="Year">
            <option value="all">All years</option>
            {[1, 2, 3, 4].map((y) => <option key={y} value={String(y)}>{yearLabel(y)}</option>)}
            <option value="0">Graduated</option>
          </select>
          <select value={section} onChange={(e) => setSection(e.target.value)} className="field w-full sm:w-auto" aria-label="Section">
            <option value="all">All sections</option>
            {sections.map((x) => <option key={x} value={x}>{sectionLabel(x)}</option>)}
          </select>
          <select value={batch} onChange={(e) => setBatch(e.target.value)} className="field min-w-0 flex-1 sm:w-auto sm:flex-none" aria-label="Batch">
            <option value="all">All graduation years</option>
            {batches.map((b) => <option key={b}>{b}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="field min-w-0 flex-1 sm:ml-auto sm:w-auto sm:flex-none" aria-label="Sort">
            <option value="score">Sort: Overall score</option>
            <option value="readiness">Sort: Readiness</option>
            <option value="cgpa">Sort: CGPA</option>
            <option value="resume">Sort: Resume</option>
            <option value="dsa">Sort: lead skill</option>
            <option value="solved">Sort: Problems solved</option>
            <option value="projects">Sort: Projects</option>
            <option value="internships">Sort: Internships</option>
            <option value="applications">Sort: Applications</option>
          </select>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-[repeat(5,minmax(0,1fr))_1.4fr_1fr_1fr]">
          {([
            ['Min CGPA', minCgpa, setMinCgpa, 'e.g. 7.5'],
            ['Max backlogs', maxBacklogs, setMaxBacklogs, 'e.g. 0'],
            ['Min projects', minProjects, setMinProjects, 'e.g. 2'],
            ['Min score', minScore, setMinScore, '0 to 100'],
            ['Min solved', minSolved, setMinSolved, 'problems'],
          ] as const).map(([label, v, set, ph]) => (
            <label key={label} className="block">
              <span className="text-[11px] font-medium text-ink-mute">{label}</span>
              <input type="number" step="any" min="0" value={v} onChange={(e) => set(e.target.value)} placeholder={ph} className="field mt-1 h-[36px]" />
            </label>
          ))}
          <label className="block">
            <span className="text-[11px] font-medium text-ink-mute">Drive</span>
            <select value={drive} onChange={(e) => setDrive(e.target.value)} className="field mt-1 h-[36px]">
              <option value="any">Any drive</option>
              {jobs.map((j) => <option key={j.id} value={j.id}>{j.company} · {j.role}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] font-medium text-ink-mute">Application</span>
            <select value={appStatus} onChange={(e) => setAppStatus(e.target.value)} className="field mt-1 h-[36px]">
              <option value="any">Any</option>
              <option value="none">Not applied</option>
              {(Object.keys(STATUS_META) as JobStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] font-medium text-ink-mute">Onboarding</span>
            <select value={onboarding} onChange={(e) => setOnboarding(e.target.value)} className="field mt-1 h-[36px]">
              <option value="any">Any</option>
              <option value="done">Completed</option>
              <option value="pending">Incomplete</option>
            </select>
          </label>
        </div>
        <div className="mt-2 flex items-center justify-between text-[12px] text-ink-mute">
          <span>{shown.length.toLocaleString('en-US')} of {plural(rows.length, 'student')}</span>
          {filtersOn && <button onClick={clearFilters} className="font-semibold text-brand-dark hover:underline">Clear filters</button>}
        </div>
        {error && <p className="mt-3 text-[12px] text-[#b42318]">{error}</p>}
        <div className="mt-3 space-y-2 md:hidden">
          {page.visible.map((r) => (
            <button key={r.profile.id} onClick={() => setOpen(r)} className="flex w-full items-center gap-3 rounded-[14px] border border-white/80 bg-white/70 p-3 text-left">
              <span className="w-6 text-[12px] font-semibold text-ink-faint">#{r.rank}</span>
              <Avatar src={r.profile.avatar_url ?? undefined} name={r.profile.full_name || r.profile.email} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-ink">{r.profile.full_name || '—'}</span>
                <span className="block truncate text-[11px] text-ink-mute">{r.profile.branch || '—'} · {r.profile.batch || '—'} · CGPA {r.profile.cgpa || '—'}</span>
                <span className="block text-[11px] text-ink-faint">Readiness {r.readiness} · Resume {r.resume ?? '—'} · Lead skill {r.dsa}</span>
              </span>
              <span className="text-[16px] font-semibold tabular-nums text-brand-dark">{r.score}</span>
            </button>
          ))}
        </div>
        <div className="mt-4 hidden overflow-x-auto md:block">
          <table className="w-full text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-line text-[11px] font-semibold text-ink-mute">
                {['#', 'Student', 'Roll no.', ...(isSuperAdmin ? ['College'] : []), 'Class', 'CGPA', 'Backlogs', 'Projects', 'Apps', 'Readiness', 'Resume', 'Lead skill', 'Solved', 'Profile', 'Score'].map((h) => <th key={h} className="px-2 py-2">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {page.visible.map((r) => (
                <tr key={r.profile.id} onClick={() => setOpen(r)} className="cursor-pointer border-b border-line/70 transition hover:bg-white/70">
                  <td className="px-2 py-2.5 font-semibold text-ink-faint">{r.rank}</td>
                  <td className="px-2 py-2.5">
                    <span className="flex items-center gap-2">
                      <Avatar src={r.profile.avatar_url ?? undefined} name={r.profile.full_name || r.profile.email} size={26} />
                      <span>
                        {/* The name is the row's real control, so keyboard and screen-reader users can open the student too. */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpen(r)
                          }}
                          className="block rounded text-left font-semibold text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                        >
                          {r.profile.full_name || r.profile.email}
                        </button>
                        <span className="block text-[11px] text-ink-faint">{r.profile.onboarded_at ? r.profile.email : 'Onboarding incomplete'}</span>
                      </span>
                    </span>
                  </td>
                  <td className="tabular-nums px-2 py-2.5 text-ink-soft">{r.profile.roll_number || 'n/a'}</td>
                  {isSuperAdmin && <td className="px-2 py-2.5 text-ink-soft">{orgName(r.profile.org_id)}</td>}
                  <td className="whitespace-nowrap px-2 py-2.5 text-ink-soft">
                    {yearLabel(yearOfStudy(r.profile.batch, r.profile.program))}
                    <span className="block text-[11px] text-ink-faint">{branchCode(r.profile.branch)}{r.profile.section ? ` · Sec ${r.profile.section}` : ''}</span>
                  </td>
                  <td className="px-2 py-2.5 tabular-nums">
                    {r.profile.cgpa || 'n/a'}
                    {r.profile.academics_source === 'college' && <span title="Verified by placement cell" aria-label="verified" className="ml-1 text-[#067647]">✓</span>}
                  </td>
                  <td className="px-2 py-2.5 tabular-nums">{r.profile.backlogs}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.profile.projects.length}</td>
                  <td className="px-2 py-2.5 tabular-nums">{appsOf.get(r.profile.id)?.length ?? 0}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.readiness}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.resume ?? '—'}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.dsa}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.solved}</td>
                  <td className="px-2 py-2.5 tabular-nums">{r.strength}%</td>
                  <td className="px-2 py-2.5 text-[13.5px] font-semibold tabular-nums text-brand-dark">{r.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && <p className="py-8 text-center text-[12px] text-ink-faint">{loading ? 'Loading students…' : 'No students match.'}</p>}
        </div>
        <ShowMoreButton more={page.more} onClick={page.showMore} />
      </Card>
      <AnimatePresence>{open && <StudentDrawer row={open} jobs={jobs} applications={applications} orgName={orgs.find((o) => o.id === open.profile.org_id)?.name} onClose={() => setOpen(null)} />}</AnimatePresence>
    </Page>
  )
}

/* ================================================================ jobs */
const emptyJob = {
  company: '', role: 'Software Engineer', location: '', job_type: 'Full Time', ctc_min: '', ctc_max: '', description: '',
  min_cgpa: '7', max_backlogs: '0', min_class_x: '60', min_class_xii: '60', min_internships: '0', min_projects: '1',
  branches: 'CSE, IT', batches: '', deadline: '', status: 'open' as JobPosting['status'],
  skills: Object.fromEntries(SKILLS.map((s) => [s, s === 'Data Structures & Algorithms' ? 70 : s === 'Aptitude & Reasoning' ? 60 : 0])) as Record<string, number>,
}

function JobForm({ initial, onDone }: { initial?: JobPosting; onDone: () => void }) {
  const { session, role } = useAuth()
  const { orgs } = useAdminOrgs()
  // Recruiters post only for the college that added them, and only under their own company name.
  const recruiter = useRecruiter()
  const isRecruiter = role === 'recruiter'
  const [orgId, setOrgId] = useState<string>(initial?.org_id ?? '')
  useEffect(() => {
    if (isRecruiter && recruiter && !orgId) setOrgId(recruiter.org_id)
    else if (!isRecruiter && !orgId && orgs.length) setOrgId(orgs[0].id)
  }, [orgs, orgId, isRecruiter, recruiter])
  const { showToast } = useApp()
  const [f, setF] = useState(() =>
    initial
      ? {
          company: initial.company, role: initial.role, location: initial.location, job_type: initial.job_type,
          ctc_min: initial.ctc_min?.toString() ?? '', ctc_max: initial.ctc_max?.toString() ?? '', description: initial.description,
          min_cgpa: String(initial.min_cgpa), max_backlogs: String(initial.max_backlogs), min_class_x: String(initial.min_class_x),
          min_class_xii: String(initial.min_class_xii), min_internships: String(initial.min_internships), min_projects: String(initial.min_projects),
          branches: initial.branches.join(', '), batches: initial.batches.join(', '), deadline: initial.deadline ?? '', status: initial.status,
          skills: Object.fromEntries(Object.entries(initial.skill_requirements ?? {}).map(([s, v]) => [s, Number(v) || 0])) as Record<string, number>,
        }
      : { ...emptyJob, company: recruiter?.company ?? '' },
  )
  useEffect(() => {
    if (isRecruiter && recruiter && !initial) setF((x) => ({ ...x, company: recruiter.company }))
  }, [isRecruiter, recruiter, initial])
  const [busy, setBusy] = useState(false)
  // The track whose skills the sliders show: the one that best covers the drive's existing requirements.
  const [track, setTrack] = useState(() => {
    const keys = Object.keys(f.skills).filter((k) => f.skills[k] > 0)
    return [...TRACKS].sort((a, b) => b.skills.filter((x) => keys.includes(x)).length - a.skills.filter((x) => keys.includes(x)).length)[0]?.id ?? 'software'
  })
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v })
  const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!orgId) return showToast('Choose the college this drive is for.')
    if (!f.company.trim() || !f.role.trim()) return showToast('Company and role are required.')
    if (f.description.trim().length < 80) return showToast('Paste the full job description (at least a few lines) — students are matched against it.')
    // Numbers must be numbers, in range, and the CTC band the right way round ("20–5 LPA" was accepted before).
    const n = (v: string) => (v.trim() === '' ? null : Number(v))
    const bad = (v: string, lo: number, hi: number) => { const x = n(v); return x !== null && (!Number.isFinite(x) || x < lo || x > hi) }
    if (bad(f.ctc_min, 0, 500) || bad(f.ctc_max, 0, 500)) return showToast('CTC must be a number of LPA between 0 and 500.')
    if (n(f.ctc_min) !== null && n(f.ctc_max) !== null && n(f.ctc_min)! > n(f.ctc_max)!) return showToast('Minimum CTC cannot be more than maximum CTC.')
    if (bad(f.min_cgpa, 0, 10)) return showToast('Minimum CGPA must be between 0 and 10.')
    if ([f.min_class_x, f.min_class_xii].some((v) => bad(v, 0, 100))) return showToast('Class X and XII minimums must be percentages between 0 and 100.')
    if ([f.max_backlogs, f.min_internships, f.min_projects].some((v) => bad(v, 0, 50) || (n(v) !== null && !Number.isInteger(n(v))))) return showToast('Backlogs, internships and projects must be whole numbers.')
    setBusy(true)
    const row = {
      company: f.company.trim(), role: f.role.trim(), location: f.location.trim(), job_type: f.job_type,
      ctc_min: f.ctc_min ? Number(f.ctc_min) : null, ctc_max: f.ctc_max ? Number(f.ctc_max) : null, description: f.description.trim(),
      min_cgpa: Number(f.min_cgpa) || 0, max_backlogs: Number(f.max_backlogs) || 0, min_class_x: Number(f.min_class_x) || 0,
      min_class_xii: Number(f.min_class_xii) || 0, min_internships: Number(f.min_internships) || 0, min_projects: Number(f.min_projects) || 0,
      branches: list(f.branches), batches: list(f.batches), deadline: f.deadline || null, status: f.status,
      skill_requirements: Object.fromEntries(Object.entries(f.skills).filter(([, v]) => v > 0)),
      org_id: orgId,
      ...(isRecruiter ? { company: recruiter?.company ?? f.company.trim(), recruiter_id: session?.user.id } : {}),
    }
    const { error } = initial
      ? await supabase.from('job_postings').update(row).eq('id', initial.id)
      : await supabase.from('job_postings').insert({ ...row, created_by: session?.user.id })
    setBusy(false)
    if (error) return showToast(`Could not save: ${errMsg(error)}`)
    showToast(initial ? 'Drive updated.' : row.status === 'open' ? 'Drive posted — students have been notified.' : 'Draft saved.')
    onDone()
  }

  const input = (k: keyof typeof f, label: string, props: Record<string, unknown> = {}) => (
    <label className="block">
      <span className="text-[11.5px] font-medium text-ink-mute">{label}</span>
      <input className="field mt-1" value={f[k] as string} onChange={(e) => set(k, e.target.value)} {...props} />
    </label>
  )

  return (
    <form onSubmit={submit} className="space-y-4">
      {!isRecruiter && orgs.length > 1 && (
        <label className="block max-w-[420px]">
          <span className="text-[11.5px] font-medium text-ink-mute">College</span>
          <select className="field mt-1" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {input('company', 'Company', isRecruiter ? { readOnly: true, title: 'Recruiters post for their own company' } : {})}
        {input('role', 'Role')}
        {input('location', 'Location')}
        {input('ctc_min', 'CTC min (LPA)', { inputMode: 'decimal' })}
        {input('ctc_max', 'CTC max (LPA)', { inputMode: 'decimal' })}
        <label className="block">
          <span className="text-[11.5px] font-medium text-ink-mute">Type</span>
          <select className="field mt-1" value={f.job_type} onChange={(e) => set('job_type', e.target.value)}>
            {['Full Time', 'Internship', 'Internship + PPO'].map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
      </div>
      <label className="block">
        <span className="text-[11.5px] font-medium text-ink-mute">Job description (students' resumes are matched against this)</span>
        <textarea className="field mt-1 h-auto py-2" rows={7} value={f.description} onChange={(e) => set('description', e.target.value)} />
      </label>
      <p className="text-[12px] font-semibold text-ink">Eligibility criteria</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {input('min_cgpa', 'Min CGPA')}
        {input('max_backlogs', 'Max active backlogs')}
        {input('min_class_x', 'Min Class X %')}
        {input('min_class_xii', 'Min Class XII %')}
        {input('min_internships', 'Min internships')}
        {input('min_projects', 'Min projects')}
        {input('branches', 'Branches (comma separated, empty = all)')}
        {input('batches', 'Batches (e.g. 2026, 2027)')}
        {input('deadline', 'Apply by', { type: 'date' })}
        <label className="block">
          <span className="text-[11.5px] font-medium text-ink-mute">Status</span>
          <select className="field mt-1" value={f.status} onChange={(e) => set('status', e.target.value)}>
            <option value="open">Open (visible, notifies students)</option>
            <option value="draft">Draft (hidden)</option>
            <option value="closed">Closed</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[12px] font-semibold text-ink">Required skill levels <span className="font-normal text-ink-faint">(0 = not required)</span></p>
        {/* Which skill set this role tests: software for IT drives, VLSI for chip companies, structural for civil, ... */}
        <select className="field h-[32px] w-full max-w-full text-[12px] sm:ml-auto sm:w-auto" value={track} onChange={(e) => {
          const t = e.target.value
          setTrack(t)
          // A new drive starts from the chosen track's skills (aptitude 60, the rest set by the recruiter).
          if (!initial) setF({ ...f, skills: Object.fromEntries((TRACK_BY_ID.get(t)?.skills ?? []).map((sk) => [sk, sk === 'Aptitude & Reasoning' ? 60 : 0])) })
        }} aria-label="Role type">
          {TRACKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {[...new Set([...(TRACK_BY_ID.get(track)?.skills ?? []), ...Object.keys(f.skills).filter((k) => f.skills[k] > 0)])].map((s) => (
          <label key={s} className="block">
            <span className="flex justify-between text-[11.5px] text-ink-soft"><span>{s}</span><b className="tabular-nums">{f.skills[s] ?? 0}</b></span>
            <input type="range" min={0} max={100} step={5} value={f.skills[s] ?? 0} onChange={(e) => setF({ ...f, skills: { ...f.skills, [s]: Number(e.target.value) } })} className="w-full accent-[#6d4aff]" aria-label={s} />
          </label>
        ))}
      </div>
      <div className="flex gap-2">
        <button disabled={busy} className="btn-primary">{busy ? 'Saving…' : initial ? 'Save changes' : 'Post drive'}</button>
        <button type="button" onClick={onDone} className="btn-glass">Cancel</button>
      </div>
    </form>
  )
}

export function AdminJobs() {
  const { isAdmin, role } = useAuth()
  const isRecruiter = role === 'recruiter'
  const recruiter = useRecruiter()
  const [openRow, setOpenRow] = useState<StudentRow | null>(null)
  const { showToast } = useApp()
  const { jobs, applications, reload } = useJobs()
  const { rows } = useStudents()
  const [mode, setMode] = useState<'list' | 'new' | 'edit'>('list')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = jobs.find((j) => j.id === selectedId) ?? jobs[0] ?? null

  // Applications that arrive while this page is open are announced and marked "New" for a while.
  const known = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    const ids = new Set(applications.map((a) => `${a.job_id}:${a.user_id}`))
    // The first non-empty answer is the baseline, not news.
    if (!known.current) {
      if (jobs.length || applications.length) known.current = ids
      return
    }
    const added = applications.filter((a) => !known.current!.has(`${a.job_id}:${a.user_id}`))
    known.current = ids
    if (!added.length) return
    const company = (id: string) => jobs.find((j) => j.id === id)?.company ?? 'a drive'
    showToast(added.length === 1 ? `New application to ${company(added[0].job_id)}.` : `${added.length} new applications.`)
    setFresh((old) => new Set([...old, ...added.map((a) => `${a.job_id}:${a.user_id}`)]))
    const t = window.setTimeout(() => setFresh(new Set()), 20_000)
    return () => window.clearTimeout(t)
  }, [applications, jobs, showToast])

  if (!isAdmin && !isRecruiter) return <Denied />

  const applicants = selected
    ? applications
        .filter((a) => a.job_id === selected.id)
        .map((a) => {
          const r = rows.find((x) => x.profile.id === a.user_id)
          return { a, r, ev: r ? evaluateJob(selected, r.trusted) : null }
        })
        .sort((x, y) => (y.ev?.match ?? 0) - (x.ev?.match ?? 0))
    : []
  const eligibleNotApplied = selected ? rows.filter((r) => r.profile.org_id === selected.org_id).filter((r) => !applications.some((a) => a.job_id === selected.id && a.user_id === r.profile.id) && evaluateJob(selected, r.trusted).eligibleToApply).length : 0

  const setStatus = async (a: JobApplication, status: JobStatus) => {
    // Offers and rejections notify the student immediately, so they are confirmed first.
    if ((status === 'offer' || status === 'rejected') && !window.confirm(`Mark this applicant as ${STATUS_META[status].label.toLowerCase()}? The student is notified right away.`)) return
    const { error } = await supabase.from('job_applications').update({ status }).eq('job_id', a.job_id).eq('user_id', a.user_id)
    if (error) return showToast(`Could not update: ${errMsg(error)}`)
    showToast(`Marked ${STATUS_META[status].label.toLowerCase()} — the student has been notified.`)
    reload()
  }
  const toggle = async (j: JobPosting) => {
    const status = j.status === 'open' ? 'closed' : 'open'
    const { error } = await supabase.from('job_postings').update({ status }).eq('id', j.id)
    if (error) return showToast(errMsg(error))
    reload()
  }
  const remove = async (j: JobPosting) => {
    const { error } = await supabase.from('job_postings').delete().eq('id', j.id)
    if (error) return showToast(errMsg(error))
    setSelectedId(null)
    reload()
  }

  if (mode !== 'list')
    return (
      <Page title={mode === 'new' ? 'Post a new drive' : `Edit ${selected?.company}`} subtitle="Students are scored against these criteria and the job description.">
        <Card>
          <JobForm initial={mode === 'edit' ? selected ?? undefined : undefined} onDone={() => { setMode('list'); reload() }} />
        </Card>
      </Page>
    )

  return (
    <Page
      title={isRecruiter ? `${recruiter?.company ?? 'Your'} drives` : 'Job postings'}
      subtitle={isRecruiter ? 'Post drives for this college, see ranked applicants with their full profiles, and move them through your pipeline.' : 'Post drives, see ranked applicants and move them through the pipeline.'}
      wide actions={<button onClick={() => setMode('new')} className="btn-primary">+ Post a drive</button>}>
      {jobs.length === 0 ? (
        <Card><p className="py-10 text-center text-[13px] text-ink-mute">No drives yet. Post your first one — every student is notified and scored against it instantly.</p></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[340px_1fr]">
          <Card className="self-start">
            <div className="space-y-2">
              {jobs.map((j) => {
                const n = applications.filter((a) => a.job_id === j.id).length
                return (
                  <button key={j.id} onClick={() => setSelectedId(j.id)} className={`w-full rounded-[16px] border p-3 text-left transition ${selected?.id === j.id ? 'border-brand bg-white shadow-[var(--shadow-2)]' : 'border-white/80 bg-white/60 hover:bg-white'}`}>
                    <p className="text-[13px] font-semibold text-ink">{j.company}</p>
                    <p className="text-[11.5px] text-ink-mute">{j.role}</p>
                    <p className="mt-1.5 flex gap-1.5 text-[10.5px]">
                      <span className={`rounded-md px-1.5 py-0.5 font-semibold ${j.status === 'open' ? 'bg-[#ecfdf3] text-[#067647]' : j.status === 'draft' ? 'bg-white text-ink-mute' : 'bg-[#fef3f2] text-[#b42318]'}`}>{j.status}</span>
                      <span className="rounded-md bg-white px-1.5 py-0.5 text-ink-soft">{n} applicant{n === 1 ? '' : 's'}</span>
                    </p>
                  </button>
                )
              })}
            </div>
          </Card>

          {selected && (
            <div className="space-y-4">
              <div className="card p-5">
                <div className="flex flex-wrap items-start gap-2 sm:gap-3">
                  <div className="min-w-[220px] flex-1">
                    <p className="text-[18px] font-semibold tracking-[-0.03em] sm:text-[20px]">{selected.company} — {selected.role}</p>
                    <p className="text-[12.5px] text-ink-mute">{ctcText(selected)} · {selected.location || 'Location TBA'} · {selected.deadline ? `apply by ${selected.deadline}` : 'no deadline'}</p>
                    <p className="mt-1 text-[12px] text-ink-mute">
                      Min CGPA {selected.min_cgpa} · backlogs ≤ {selected.max_backlogs} · {selected.branches.join(', ') || 'all branches'} · {selected.batches.join(', ') || 'all batches'}
                    </p>
                  </div>
                  <button onClick={() => setMode('edit')} className="btn-glass py-1.5 text-[12px]">Edit</button>
                  <button onClick={() => toggle(selected)} className="btn-glass py-1.5 text-[12px]">{selected.status === 'open' ? 'Close' : 'Open'}</button>
                  <HoldButton onConfirm={() => remove(selected)} holdMs={2000} warning={`Deletes the ${selected.company} drive and all its applications. This cannot be undone.`} className="btn-glass py-1.5 text-[12px] text-[#b42318]">Delete</HoldButton>
                </div>
                <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Stat label="Applicants" value={`${applicants.length}`} />
                  {isRecruiter ? (
                    <Stat label="Shortlisted" value={`${applicants.filter((x) => x.a.status === 'shortlisted' || x.a.status === 'interview').length}`} tone="text-[#1570cd]" />
                  ) : (
                    <Stat label="Eligible, not applied" value={`${eligibleNotApplied}`} tone="text-[#b45309]" />
                  )}
                  <Stat label="Offers" value={`${applicants.filter((x) => x.a.status === 'offer').length}`} tone="text-[#067647]" />
                </div>
              </div>

              <Card title="Applicants, ranked on proven evidence and college academics">
                <div className="divide-y divide-line">
                  {applicants.map(({ a, r, ev }, idx) => (
                    <div key={a.user_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                      <span className="w-6 text-[12px] font-semibold text-ink-faint">{idx + 1}</span>
                      {fresh.has(`${a.job_id}:${a.user_id}`) && <span className="rounded-full bg-brand px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">New</span>}
                      <Avatar src={r?.profile.avatar_url ?? undefined} name={r?.profile.full_name || 'Student'} size={30} />
                      <span className="min-w-[140px] flex-1">
                        <button type="button" onClick={() => r && setOpenRow(r)} className="block truncate text-left text-[13px] font-semibold text-ink hover:underline">{r?.profile.full_name ?? 'Student'}</button>
                        <span className="block text-[11px] text-ink-mute">{r?.profile.branch} · CGPA {r?.profile.cgpa} · resume {r?.resume ?? '—'}</span>
                      </span>
                      <span className="text-center text-[11px] text-ink-mute">Match<b className="block text-[14px] text-ink">{ev?.match ?? '—'}%</b></span>
                      <span title="Advisory: scored from resume text the student supplied. Not used in the ranking." className="text-center text-[11px] text-ink-mute">AI fit (advisory)<b className="block text-[14px] text-ink">{a.ai_fit ?? '—'}</b></span>
                      <select value={a.status} onChange={(e) => setStatus(a, e.target.value as JobStatus)} className="field h-[32px] w-full py-0 text-[12px] sm:w-[130px]" aria-label={`Status for ${r?.profile.full_name}`}>
                        {(Object.keys(STATUS_META) as JobStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
                      </select>
                    </div>
                  ))}
                  {!applicants.length && <p className="py-6 text-center text-[12px] text-ink-faint">No applications yet.</p>}
                </div>
              </Card>
            </div>
          )}
        </div>
      )}
      <AnimatePresence>{openRow && <StudentDrawer row={openRow} jobs={jobs} applications={applications} onClose={() => setOpenRow(null)} />}</AnimatePresence>
    </Page>
  )
}
