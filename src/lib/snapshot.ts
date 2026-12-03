// One day's progress for a student, as stored in public.progress_snapshots. The browser records it when the student
// opens the app, and api/automation records it for everyone else, so both must produce the same row from the same
// profile. Pure: no DOM, no Supabase client.
import { evaluateAll, readinessOf, type StudentLike } from './eligibility'
import { istDay } from './dates'

type SnapshotInput = StudentLike & {
  skills: { level: number }[]
  integrations?: { leetcode?: { solved?: number | null } | null; codeforces?: { solved?: number | null } | null; codechef?: { solved?: number | null } | null } | null
  resume_analysis?: { overall?: number | null } | null
}

export function snapshotRow(userId: string, profile: SnapshotInput, day = istDay()) {
  const all = evaluateAll(profile)
  const count = (b: string) => all.filter((c) => c.bucket === b).length
  const i = profile.integrations ?? {}
  return {
    user_id: userId,
    day,
    readiness: readinessOf(all),
    eligible: count('eligible'),
    nearly: count('nearly'),
    can_become: count('canBecome'),
    not_eligible: count('notEligible'),
    avg_skill: Math.round(profile.skills.reduce((a, s) => a + s.level, 0) / Math.max(1, profile.skills.length)),
    problems_solved: (i.leetcode?.solved ?? 0) + (i.codeforces?.solved ?? 0) + (i.codechef?.solved ?? 0),
    resume_score: profile.resume_analysis?.overall ?? null,
  }
}
