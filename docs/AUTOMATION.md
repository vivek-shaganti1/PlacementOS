# Automation

What PlacementIQ does on its own, when, and how to see or stop it. Added in `20261203000000_automation.sql`.

## What runs

| Job | Where | When | What it does |
|---|---|---|---|
| Proof re-sync | `api/automation` (`piq-automation`) | Every 10 minutes, a few accounts at a time | Re-fetches each proven account once its stats are 20 hours old. Proof carries over only while the handle is unchanged. A renamed or unreachable account is left as it was and tried again after 6 hours. Unproven accounts are never touched. |
| Daily snapshot | `api/automation` | Every 10 minutes until everyone has one | Writes today's progress snapshot (IST) for each student who did not open the app, with `src/lib/snapshot.ts`, the same function the app uses. |
| Job boards | `api/automation` | Every 10 minutes, two companies at a time | For catalogue companies without a board, reads the company's own front page, `/careers` and careers subdomains (robots.txt obeyed). A Greenhouse, Lever or Ashby board counts only if one of those pages links to it **and** its public API answers. Each company is checked at most once in 30 days. |
| Drives | `private.run_drive_automation()` (`piq-drives`) | Daily, 08:00 IST | Closes open drives whose deadline has passed (audit: `job.auto_closed`). Reminds students who meet the drive's branch, batch, CGPA, backlog and Class X/XII rules and have not applied, when the deadline is within two days. Once per student per drive, and never if they turned off "Drive announcements". |
| Research approval | `api/research-worker` | As facts are found | A fact quoted word for word from the company's own site, with every number matched and at least 20 characters, is approved and labelled "Checked automatically". Others wait for a platform admin. |
| NPTEL confirmation | `api/connect` | When a student adds a certificate | If nptel.ac.in's page for that certificate ID shows the student's roster name as one phrase, it is confirmed (`verified_by = 'platform'`). Otherwise the placement cell confirms it. |
| Migrations | `.github/workflows/migrate.yml` | After a merge that adds one | Backs up, then applies migrations missing from `private.schema_ledger`. See `docs/ENGINEERING.md`. |
| Backups | `.github/workflows/backup.yml` | Nightly, 03:00 IST | Database and stored files, encrypted. See `testing/BACKUPS.md`. |

Every automatic change made by a server is in the audit log with no person as the actor:
`credential.auto_verified`, `research_finding.auto_approved`, `job.auto_closed` and `company_catalog.update`.

## Setting it up

Nothing new, once research is set up (`docs/RESEARCH.md`): `piq-automation` uses the same two Vault secrets
(`research_worker_url`, `research_worker_secret`) and calls `/api/automation` on the same deployment. Without them the
schedule does nothing. `piq-drives` needs only pg_cron.

## Watching it

- Each run of `api/automation` logs an `automation` event in Vercel with how many boards it found, accounts it synced,
  syncs that failed and snapshots it wrote.
- `select * from cron.job_run_details order by start_time desc limit 20;` shows the schedule's own runs.
- `select private.run_drive_automation();` runs the drive job now and returns `{"closed": n, "reminded": n}`.

## Turning something off

- Everything in `api/automation`: `select cron.unschedule('piq-automation');`
- Drives: `select cron.unschedule('piq-drives');`
- To schedule them again, run the last block of the migration again.
- Automatic approvals are code rules (`autoApprove` in `api/_research.ts`, `nameOnPage` in `api/connect.ts`); a platform
  admin can reject any automatic research approval in Research review.
