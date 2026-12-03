# How PlacementIQ is built, tested and released

This is the working agreement for every change, whether a person or an assistant makes it. The short version: work on a
branch, open a pull request, let CI prove it, apply any migration in production first, merge, and let the post-deploy check
confirm the live site.

## Environments

| Where | What it is | Database | Who uses it |
|---|---|---|---|
| Local | `npm run dev`, or the full local stack (README, "Everything local") | Your own Supabase, or `supabase start` | Development |
| CI | `.github/workflows/full-stack.yml`: a throwaway Supabase plus the build served like Vercel | Created and destroyed in each run | Every pull request |
| Preview | Vercel builds every pull request | None, until a staging project is set for the *Preview* environment | Look only |
| Production | https://placementiq-os.vercel.app, deployed from `main` | Production Supabase | Students, colleges, recruiters |

Previews cannot reach production: the app, the functions, the proxy and the content security policy each refuse
(`docs/PRODUCTION_SETTINGS.md`). To make previews usable, create a second Supabase project and set its values for the
*Preview* environment in Vercel.

## The flow for every change

1. **Branch** from `main`: `git switch -c short-description`.
2. **Build and test locally** before pushing:
   ```bash
   npm run build && npm run test:unit
   ```
   - For database changes, also run `npm run test:db`.
   - For anything a user sees, also run the full local stack and `npm run test:e2e`.
3. **Pull request** into `main`. The template lists what to confirm.
4. **CI must pass.** `main` is protected and these checks are required:
   - `build`: typecheck, production build, entry chunk free of three and GSAP, API unit tests, production dependency audit.
   - `database`: every migration replayed on plain Postgres, then the RLS, remediation, follow-up, journey, legacy and branch suites.
   - `secrets`: gitleaks over the whole history.
   - `e2e, pgTAP, ZAP, Lighthouse`:
     - Playwright on every page for every role, in three browsers.
     - pgTAP access rules.
     - OWASP ZAP active scan. It fails on any High alert, and on any Medium alert not reviewed in `.zap/accepted.json`.
     - Lighthouse budgets. Accessibility, best practices, SEO and layout shift block the merge; performance warns.
5. **Merge.** If the change adds a migration, `.github/workflows/migrate.yml` takes an encrypted backup and applies it to
   production. At the same time Vercel deploys `main`. See below.
6. **Watch the run.** A failed migration opens an issue labelled `migration-failed`; nothing after the failing file is
   applied.
7. **Post-deploy check.** `.github/workflows/post-deploy.yml` runs when Vercel reports the production deployment. It runs read-only checks:
   - Pages answer.
   - `/api/health` reaches the database.
   - Security headers are present.
   - Fonts come from the site itself.
   - Public sign-up is off.
   - Protected tables refuse anonymous reads.
   - No settings, source or repository files are served, and there are no source maps.
   - The API does not answer other websites, and the scheduled workers refuse callers without their key.

   If it fails, it opens an issue labelled `production-check`. Roll back (see below) and fix on a branch.

## Database migrations

- One file per change in `supabase/migrations/`, named `YYYYMMDDHHMMSS_what.sql`. The timestamp must be later than every
  existing one.
- Each file is one transaction (`begin; … commit;`) and must be safe to run twice. CI replays the latest one a second time
  and fails if it is not.
- Prefer additive changes. Removing a column or table needs a release in between: stop using it first, remove it later.
- Every migration that changes access gets a pgTAP test in `supabase/tests/pgtap/`, and that test must fail without the
  migration.
- **Applying in production is automatic** from `20261203000000_automation` on. After a merge that touches
  `supabase/migrations/`, `migrate.yml` runs `scripts/migrate-prod.sh`:
  - it backs up the database first (kept with the run for 30 days);
  - it applies only files that `private.schema_ledger` does not list, oldest first, and records each one;
  - it stops without applying anything if an older file was never recorded, or if the ledger is missing.
- The code and its migration go live within minutes of each other, in either order, so a migration must work with the
  code before it (add first, use later, remove in a later release).
- The workflow uses the `production-backup` environment and its secrets. To make every run wait for a person, add a
  required reviewer to that environment in GitHub. `workflow_dispatch` runs a dry run by default.
- **Before `20261203000000_automation` is applied**, migrations are pasted by hand: open the Supabase SQL editor, paste
  the file, run it during a quiet hour. Apply 20261125, 20261127 and 20261203 that way, in order; 20261203 records
  every migration so far in the ledger.

### Production ledger

| Migration | What | Applied in production |
|---|---|---|
| 20261004000000 … 20261031000000 | Schema, roles, roster, drives, evidence, certifications | Yes (before 2026-11) |
| 20261105000000_security_remediation | Mailbox proof, temporary passwords, audit log, limits | 2026-11-11 |
| 20261110000000_audit_followups | Roster linking, neutral refusals, certificate ownership | 2026-11-11 |
| 20261112000000_review_followups | File paths, upload rule, indexes, more audit | 2026-11-12 |
| 20261113000000_admin_two_factor | Admin powers need a second factor | 2026-11-12 |
| 20261114000000_contact_enquiries | Contact form storage and its rate limit | 2026-11-15 |
| 20261115000000_live_console | Publishes console tables for live updates | 2026-11-15 |
| 20261116000000_company_catalog | Verified company catalogue, drive statistics | 2026-11-15 |
| 20261125000000_checklist_fixes | Set-based visibility, AI daily cap, consent, retention, delete guard | **Pending** |
| 20261127000000_live_research | Live company research, two branch-name fixes | **Pending** |
| 20261203000000_automation | Scheduled proof sync, snapshots, drive reminders and closing, job boards, automatic approvals, migration ledger | **Pending** (the last one applied by hand) |

## Releases and versions

- `package.json` holds the version, following semantic versioning:
  - **Major:** something users must act on.
  - **Minor:** new features.
  - **Patch:** fixes.
- Every merged pull request adds a line to `CHANGELOG.md` under "Unreleased". Releasing means moving those lines under a
  version heading, bumping `package.json`, merging, then tagging:
  ```bash
  git tag v0.3.0
  git push origin v0.3.0
  ```

## Rolling back

| What broke | Do this |
|---|---|
| The app (bad deploy) | Vercel → Deployments → the previous production deployment → **Instant Rollback**. It takes seconds and does not touch the database. |
| A migration | Migrations have no automatic down step. Write a new migration that undoes it. If data was damaged, restore from the nightly backup into a new project (`testing/BACKUPS.md`) and copy the affected rows back. |
| A leaked key | Rotate it in Supabase or Groq, update Vercel, redeploy. The secret key also signs proof codes unless `CONNECT_PROOF_SECRET` is set. |

## Scheduled jobs

| Job | When | Where it reports |
|---|---|---|
| Database and stored-file backup (encrypted, restore-tested) | Nightly, 03:00 IST | Issue labelled `backup-failed` |
| `piq-automation` (pg_cron → `/api/automation`): proof re-sync, daily snapshots, job boards | Every 10 minutes | Vercel logs, event `automation` |
| `piq-drives` (pg_cron, in the database): close past drives, deadline reminders | Daily, 08:00 IST | `audit_log` (`job.auto_closed`) |
| `piq-research` (pg_cron → `/api/research-worker`) | Every minute while requests wait | Vercel logs |
| `piq-retention` (pg_cron, in the database) | Daily, 03:10 IST | — |
| Migrations after a merge | On merge | Issue labelled `migration-failed` |
| CI on `main` | Weekly, Mondays | Catches new dependency advisories |
| Full stack plus live Lighthouse (read-only) | Weekly, Mondays | Actions artifacts |
| Uptime check (opens an issue) | Every 15 minutes | Issues labelled `site-down` |
| Dependabot (actions and npm) | Weekly, Mondays 09:00 IST | Pull requests |

## Two-factor sign-in for admins

- Platform admins and placement cells must enter a code from an authenticator app.
- The database enforces this (`20261113000000_admin_two_factor.sql`): a password-only session has no admin powers.
- **Before applying it**, tell every admin they will be asked to set up an app at their next sign-in, and suggest a second
  app (Settings → Two-factor sign-in) as a backup.
- **A lost phone** is reset by the project owner in Supabase: Authentication → Users → the user → remove the MFA factor. The
  admin then sets up a new app at their next sign-in.

## Where things live

| Thing | Where |
|---|---|
| Secrets (Supabase secret key, Groq key, proof secret, Adzuna keys) | Vercel environment variables only |
| Backup secrets | GitHub environment `production-backup` (branch `main` only) |
| Auth settings (sign-up off, redirect URLs, SMTP, MFA) | Supabase dashboard; listed in `testing/RELEASE_RUNBOOK.md` |
| Test accounts | `tests/e2e/accounts.json`, valid only in a local or CI stack |
| Reviews and test reports | `testing/` |
