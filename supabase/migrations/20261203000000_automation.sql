-- Automation: work that used to wait for a person or for a student to open the app now runs on a schedule.
-- One transaction, safe to run twice. Apply after 20261127000000_live_research.sql.
--
--   piq-automation  every 10 minutes  api/automation: re-syncs proven proof accounts older than a day, records each
--                                      student's daily progress snapshot, finds company job boards
--   piq-drives      daily 08:00 IST   closes drives whose deadline has passed; reminds eligible students who have not
--                                      applied, two days before a deadline
--
-- Research facts quoted from a company's own site with every number matched, and NPTEL certificates whose page shows
-- the roster name, are approved by the servers that check them (api/research-worker, api/connect). Everything else
-- still waits for a person.

begin;

-- ---------------------------------------------------------------------------
-- 1. Research: mark findings the worker approved on its own, so reviewers and students can tell.
-- ---------------------------------------------------------------------------
alter table public.research_findings add column if not exists auto_approved boolean not null default false;

-- ---------------------------------------------------------------------------
-- 2. Company catalogue: where a job board was found, and when the worker last looked.
-- ---------------------------------------------------------------------------
alter table public.company_catalog add column if not exists ats_checked_at timestamptz;
alter table public.company_catalog add column if not exists ats_found_on text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'company_catalog_ats_found_on') then
    alter table public.company_catalog add constraint company_catalog_ats_found_on
      check (ats_found_on is null or (char_length(ats_found_on) <= 600 and ats_found_on ~ '^https://'));
  end if;
end;
$$;

-- A change made by the worker keeps the name of the last person who edited the entry.
create or replace function private.company_catalog_stamp()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_by := coalesce((select auth.uid()), case when tg_op = 'UPDATE' then old.updated_by end);
  new.updated_at := now();
  return new;
end;
$$;

-- The worker noting that it looked (ats_checked_at alone) is not an edit worth an audit entry; finding a board is.
create or replace function private.audit_company_catalog()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (to_jsonb(new) - 'ats_checked_at' - 'updated_at' - 'updated_by')
                        = (to_jsonb(old) - 'ats_checked_at' - 'updated_at' - 'updated_by') then
    return new;
  end if;
  insert into public.audit_log (actor, org_id, action, target, detail)
  values ((select auth.uid()), null, lower('company_catalog.' || tg_op), coalesce(new.id, old.id),
          case when tg_op = 'UPDATE' then jsonb_build_object(
                 'from', jsonb_build_object('ctc_min', old.ctc_min, 'ctc_max', old.ctc_max, 'source_url', old.source_url, 'last_checked', old.last_checked, 'ats', old.ats, 'ats_board', old.ats_board),
                 'to', jsonb_build_object('ctc_min', new.ctc_min, 'ctc_max', new.ctc_max, 'source_url', new.source_url, 'last_checked', new.last_checked, 'ats', new.ats, 'ats_board', new.ats_board, 'ats_found_on', new.ats_found_on))
               else jsonb_build_object('name', coalesce(new.name, old.name)) end);
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2b. Proof accounts: when the nightly re-sync last failed (site down, account renamed), so it waits six hours before
--     trying that account again instead of every ten minutes.
-- ---------------------------------------------------------------------------
alter table public.coding_profiles add column if not exists refresh_failed_at timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Students whose progress snapshot for today (IST) is missing. Only the automation worker calls this.
-- ---------------------------------------------------------------------------
create or replace function public.automation_snapshot_due(n integer default 40)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select p.id
    from public.profiles p
   where p.org_id is not null
     and not exists (select 1 from public.user_roles r where r.user_id = p.id)
     and not exists (select 1 from public.progress_snapshots s
                      where s.user_id = p.id and s.day = (now() at time zone 'Asia/Kolkata')::date)
   order by p.id
   limit greatest(1, least(n, 200));
$$;
revoke all on function public.automation_snapshot_due(integer) from public, anon, authenticated;
grant execute on function public.automation_snapshot_due(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Drives: close past deadlines, remind eligible students two days before. Eligibility is the same hard rule the app
--    uses before it lets a student apply (src/lib/eligibility.ts evaluateJob): branch, batch, CGPA, backlogs, Class X
--    and XII. Skills are advice there, not a gate, so they are not checked here either.
-- ---------------------------------------------------------------------------
create table if not exists private.drive_reminders (
  job_id uuid not null references public.job_postings (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (job_id, user_id)
);
revoke all on private.drive_reminders from public, anon, authenticated;

create or replace function private.drive_eligible(j public.job_postings, p public.profiles)
returns boolean language sql stable set search_path = '' as $$
  select (cardinality(j.branches) = 0
          or (coalesce(p.branch, '') <> '' and exists (
                select 1 from unnest(j.branches) b
                 where private.branch_codes(b) && private.branch_codes(p.branch))))
     and (cardinality(j.batches) = 0 or coalesce(p.batch, '') = any (j.batches))
     and coalesce(p.cgpa, 0) >= j.min_cgpa
     and coalesce(p.backlogs, 0) <= j.max_backlogs
     and coalesce(p.class_x, 0) >= j.min_class_x
     and coalesce(p.class_xii, 0) >= j.min_class_xii;
$$;
revoke all on function private.drive_eligible(public.job_postings, public.profiles) from public, anon, authenticated;

create or replace function private.run_drive_automation()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  closed integer;
  reminded integer;
begin
  -- Close drives whose last day has passed. Each closure is in the audit log, with no person as the actor.
  with done as (
    update public.job_postings j set status = 'closed'
     where j.status = 'open' and j.deadline is not null and j.deadline < today
    returning j.id, j.org_id, j.company, j.role, j.deadline
  ), logged as (
    insert into public.audit_log (actor, org_id, action, target, detail)
    select null, d.org_id, 'job.auto_closed', d.id::text,
           jsonb_build_object('company', d.company, 'role', d.role, 'deadline', d.deadline)
      from done d
    returning 1
  )
  select count(*) into closed from logged;

  -- Remind eligible students who have not applied, once per drive, when the deadline is today, tomorrow or the day
  -- after. Students who turned off "Drive announcements" are left alone.
  with due as (
    select j.id as job_id, p.id as user_id, j.company, j.role, j.deadline
      from public.job_postings j
      join public.profiles p on p.org_id = j.org_id
     where j.status = 'open'
       and j.deadline between today and today + 2
       and not exists (select 1 from public.user_roles r where r.user_id = p.id)
       and coalesce((p.notification_prefs ->> 'Drive announcements')::boolean, true)
       and not exists (select 1 from public.job_applications a where a.job_id = j.id and a.user_id = p.id)
       and not exists (select 1 from private.drive_reminders m where m.job_id = j.id and m.user_id = p.id)
       and private.drive_eligible(j, p)
  ), marked as (
    insert into private.drive_reminders (job_id, user_id)
    select job_id, user_id from due
    on conflict do nothing
    returning job_id, user_id
  ), sent as (
    insert into public.notifications (user_id, text, link)
    select d.user_id,
           format('Last %s to apply: %s, %s. You meet the requirements.',
                  case d.deadline - today when 0 then 'day' else (d.deadline - today + 1)::text || ' days' end,
                  d.company, d.role),
           '/jobs?job=' || d.job_id
      from due d join marked m using (job_id, user_id)
    returning 1
  )
  select count(*) into reminded from sent;

  return jsonb_build_object('closed', closed, 'reminded', reminded);
end;
$$;
revoke all on function private.run_drive_automation() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Approvals made by a server are in the audit log too, with no person as the actor. (Status changes made later by a
--    person are already logged by audit_credentials and audit_research_review.)
-- ---------------------------------------------------------------------------
create or replace function private.audit_auto_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Nested, because PL/pgSQL resolves every field in a condition: each table's own column is read only for that table.
  if tg_table_name = 'credentials' then
    if new.status = 'verified' then
      insert into public.audit_log (actor, org_id, action, target, detail)
      select null, p.org_id, 'credential.auto_verified', new.id::text,
             jsonb_build_object('kind', new.kind, 'ref', new.ref, 'student', new.user_id, 'how', new.data ->> 'source_check')
        from public.profiles p where p.id = new.user_id;
    end if;
  elsif tg_table_name = 'research_findings' then
    if new.auto_approved then
      insert into public.audit_log (actor, org_id, action, target, detail)
      values (null, null, 'research_finding.auto_approved', new.id::text,
              jsonb_build_object('company', new.company, 'kind', new.kind, 'source_url', new.source_url));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.audit_auto_approval() from public, anon, authenticated;
drop trigger if exists audit_credentials_auto on public.credentials;
create trigger audit_credentials_auto after insert on public.credentials for each row execute function private.audit_auto_approval();
drop trigger if exists audit_research_auto on public.research_findings;
create trigger audit_research_auto after insert on public.research_findings for each row execute function private.audit_auto_approval();

-- ---------------------------------------------------------------------------
-- 6. Schedules. piq-automation uses the research worker's two Vault secrets (docs/RESEARCH.md), so there is nothing
--    new to set: the URL is the same deployment with /api/automation in place of /api/research-worker.
-- ---------------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_net;
  create extension if not exists pg_cron;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname in ('piq-automation', 'piq-drives');
  perform cron.schedule('piq-automation', '*/10 * * * *', $job$
    select net.http_post(
      url := replace((select decrypted_secret from vault.decrypted_secrets where name = 'research_worker_url'),
                     '/api/research-worker', '/api/automation'),
      body := '{}'::jsonb,
      headers := jsonb_build_object('content-type', 'application/json',
        'x-worker-key', (select decrypted_secret from vault.decrypted_secrets where name = 'research_worker_secret')),
      timeout_milliseconds := 100000)
    where exists (select 1 from vault.decrypted_secrets where name = 'research_worker_url');
  $job$);
  perform cron.schedule('piq-drives', '30 2 * * *', 'select private.run_drive_automation()');
exception when others then
  raise notice 'pg_cron or pg_net is not available here (%); run private.run_drive_automation() and api/automation from another scheduler.', sqlerrm;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Which migrations this database has, so .github/workflows/migrate.yml applies only newer ones after a merge. Every
--    migration up to this one was applied by hand before it (docs/ENGINEERING.md), so they are recorded here.
-- ---------------------------------------------------------------------------
create table if not exists private.schema_ledger (
  name text primary key check (name ~ '^[0-9]{14}_[a-z0-9_]+$'),
  applied_at timestamptz not null default now(),
  applied_by text not null default current_user
);
revoke all on private.schema_ledger from public, anon, authenticated;
insert into private.schema_ledger (name) values
  ('20261004000000_init'),
  ('20261005000000_profile_integrations'),
  ('20261006000000_normalize_profile_data'),
  ('20261007000000_admin_jobs_onboarding'),
  ('20261008000000_organizations'),
  ('20261009000000_role_accounts'),
  ('20261010000000_roster_access_usage'),
  ('20261011000000_allowlisted_accounts'),
  ('20261012000000_classes_and_ai_quota'),
  ('20261013000000_platform_fee'),
  ('20261014000000_recruiters_and_feedback'),
  ('20261021000000_security_hardening'),
  ('20261021000100_revoke_event_trigger_exec'),
  ('20261024000000_audit_followups'),
  ('20261024000100_verified_academics_and_stats'),
  ('20261025000000_branch_tracks_and_evidence'),
  ('20261026000000_certification_partners'),
  ('20261031000000_profile_tracks_grant'),
  ('20261105000000_security_remediation'),
  ('20261110000000_audit_followups'),
  ('20261112000000_review_followups'),
  ('20261113000000_admin_two_factor'),
  ('20261114000000_contact_enquiries'),
  ('20261115000000_live_console'),
  ('20261116000000_company_catalog'),
  ('20261125000000_checklist_fixes'),
  ('20261127000000_live_research'),
  ('20261203000000_automation')
on conflict do nothing;

commit;
