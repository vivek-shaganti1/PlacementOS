-- Scheduled automation (migration 20261203000000): drive closing and reminders, the snapshot queue, who may call them.
-- Synthetic data only; rolled back.
begin;
create temp table t_results (name text, pass boolean);
grant insert, select on t_results to authenticated, anon;
create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', 'aal2')::text, true); end $$;
create function pg_temp.owner() returns void language plpgsql as $$ begin perform set_config('request.jwt.claims', '', true); end $$;
create function pg_temp.ok(n text, v boolean) returns void language sql as $$ insert into t_results values (n, coalesce(v, false)) $$;
create function pg_temp.accept_invite(uid uuid, em text) returns void language plpgsql as $$
begin
  insert into auth.users (id, email, instance_id, aud, role) values (uid, em, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated');
  update auth.users set invited_at = now() where id = uid;
  update auth.users set email_confirmed_at = now() where id = uid;
end $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- Two colleges; four students at the first, one at the second, and the first college's admin.
insert into public.organizations (id, name, admin_emails, email_domains, plan) values
  ('0a000000-0000-4000-8000-00000000000a', 'Auto College', array['tpo@auto.example'], array['auto.example'], 'basic'),
  ('0b000000-0000-4000-8000-00000000000b', 'Other College', array['tpo@other.example'], array['other.example'], 'basic');
insert into public.org_students (org_id, email, full_name, roll_number, branch, batch) values
  ('0a000000-0000-4000-8000-00000000000a', 'asha@auto.example', 'Asha Rao', 'A1', 'CSE', '2027'),
  ('0a000000-0000-4000-8000-00000000000a', 'ravi@auto.example', 'Ravi Kumar', 'A2', 'ECE', '2027'),
  ('0a000000-0000-4000-8000-00000000000a', 'mina@auto.example', 'Mina Das', 'A3', 'CSE', '2027'),
  ('0a000000-0000-4000-8000-00000000000a', 'kiran@auto.example', 'Kiran Rao', 'A4', 'Computer Science and Engineering', '2027'),
  ('0b000000-0000-4000-8000-00000000000b', 'zoe@other.example', 'Zoe Paul', 'B1', 'CSE', '2027');
select pg_temp.accept_invite('11000000-0000-4000-8000-000000000011', 'asha@auto.example');
select pg_temp.accept_invite('12000000-0000-4000-8000-000000000012', 'ravi@auto.example');
select pg_temp.accept_invite('13000000-0000-4000-8000-000000000013', 'mina@auto.example');
select pg_temp.accept_invite('14000000-0000-4000-8000-000000000014', 'kiran@auto.example');
select pg_temp.accept_invite('15000000-0000-4000-8000-000000000015', 'zoe@other.example');
select pg_temp.accept_invite('ad000000-0000-4000-8000-0000000000ad', 'tpo@auto.example');
update public.profiles set cgpa = 8.4, backlogs = 0, class_x = 91, class_xii = 88 where id in
  ('11000000-0000-4000-8000-000000000011', '12000000-0000-4000-8000-000000000012', '13000000-0000-4000-8000-000000000013',
   '14000000-0000-4000-8000-000000000014', '15000000-0000-4000-8000-000000000015');
update public.profiles set notification_prefs = notification_prefs || '{"Drive announcements": false}' where id = '13000000-0000-4000-8000-000000000013';

-- Drives: closing tomorrow (CSE, CGPA 7), closing in ten days, already past, too strict, and one at the other college.
insert into public.job_postings (id, org_id, company, role, min_cgpa, max_backlogs, branches, batches, status, deadline) values
  ('d1000000-0000-4000-8000-0000000000d1', '0a000000-0000-4000-8000-00000000000a', 'Acme', 'SDE', 7, 0, array['CSE'], array['2027'], 'open', pg_temp.today() + 1),
  ('d2000000-0000-4000-8000-0000000000d2', '0a000000-0000-4000-8000-00000000000a', 'Later Inc', 'SDE', 0, 0, '{}', '{}', 'open', pg_temp.today() + 10),
  ('d3000000-0000-4000-8000-0000000000d3', '0a000000-0000-4000-8000-00000000000a', 'Past Ltd', 'Analyst', 0, 0, '{}', '{}', 'open', pg_temp.today() - 1),
  ('d4000000-0000-4000-8000-0000000000d4', '0a000000-0000-4000-8000-00000000000a', 'Strict Co', 'SDE', 9.5, 0, '{}', '{}', 'open', pg_temp.today()),
  ('d5000000-0000-4000-8000-0000000000d5', '0b000000-0000-4000-8000-00000000000b', 'Acme', 'SDE', 0, 0, '{}', '{}', 'open', pg_temp.today() + 1);
insert into public.job_applications (job_id, user_id) values ('d1000000-0000-4000-8000-0000000000d1', '14000000-0000-4000-8000-000000000014');
delete from public.notifications;

select pg_temp.ok('A1 the run reports what it did', private.run_drive_automation() = '{"closed": 1, "reminded": 2}'::jsonb);
select pg_temp.ok('A2 a drive past its deadline is closed', (select status = 'closed' from public.job_postings where id = 'd3000000-0000-4000-8000-0000000000d3'));
select pg_temp.ok('A3 drives still open are left open', (select count(*) = 4 from public.job_postings where status = 'open'));
select pg_temp.ok('A4 the closure is in the audit log with no person as actor', exists (select 1 from public.audit_log where action = 'job.auto_closed' and target = 'd3000000-0000-4000-8000-0000000000d3' and actor is null and org_id = '0a000000-0000-4000-8000-00000000000a'));
select pg_temp.ok('A5 an eligible student who has not applied is reminded', exists (select 1 from public.notifications where user_id = '11000000-0000-4000-8000-000000000011' and link = '/jobs?job=d1000000-0000-4000-8000-0000000000d1' and text like 'Last 2 days to apply: Acme, SDE.%'));
select pg_temp.ok('A6 a student outside the drive''s branches is not', not exists (select 1 from public.notifications where user_id = '12000000-0000-4000-8000-000000000012'));
select pg_temp.ok('A7 a student who turned off drive announcements is not', not exists (select 1 from public.notifications where user_id = '13000000-0000-4000-8000-000000000013'));
select pg_temp.ok('A8 a student who already applied is not', not exists (select 1 from public.notifications where user_id = '14000000-0000-4000-8000-000000000014' and link like '%d1000000%'));
select pg_temp.ok('A10 a drive ten days out sends nothing yet', not exists (select 1 from public.notifications where link like '%d2000000%'));
select pg_temp.ok('A11 a CGPA below the cut-off gets no reminder', not exists (select 1 from public.notifications where link like '%d4000000%'));
select pg_temp.ok('A12 the other college''s drive reminds only its own students', (select array_agg(user_id) = array['15000000-0000-4000-8000-000000000015'::uuid] from public.notifications where link like '%d5000000%'));
select pg_temp.ok('A13 admins are never reminded', not exists (select 1 from public.notifications where user_id = 'ad000000-0000-4000-8000-0000000000ad'));
select pg_temp.ok('A14 a second run the same day sends nothing new', private.run_drive_automation() = '{"closed": 0, "reminded": 0}'::jsonb and (select count(*) = 2 from public.notifications));

-- Drive eligibility matches the app's rule for a full branch name.
select pg_temp.ok('A15 "Computer Science and Engineering" is eligible for a CSE drive', private.drive_eligible(
  (select j from public.job_postings j where id = 'd1000000-0000-4000-8000-0000000000d1'),
  (select p from public.profiles p where id = '14000000-0000-4000-8000-000000000014')));

-- The snapshot queue: students only, and only those without today's snapshot.
select pg_temp.ok('S1 every student without a snapshot today is due', (select count(*) = 5 from public.automation_snapshot_due(50)));
insert into public.progress_snapshots (user_id, day, readiness, eligible, nearly, can_become, not_eligible) values
  ('11000000-0000-4000-8000-000000000011', pg_temp.today(), 50, 1, 1, 1, 1);
select pg_temp.ok('S2 a student with today''s snapshot is not', not exists (select 1 from public.automation_snapshot_due(50) s where s = '11000000-0000-4000-8000-000000000011'));
select pg_temp.ok('S3 admins are never queued', not exists (select 1 from public.automation_snapshot_due(50) s where s = 'ad000000-0000-4000-8000-0000000000ad'));
select pg_temp.ok('S4 the batch size is honoured', (select count(*) = 2 from public.automation_snapshot_due(2)));

-- Approvals made by a server are audited, with no person as the actor.
insert into public.credentials (user_id, kind, ref, skill, status, verified_by, data) values
  ('11000000-0000-4000-8000-000000000011', 'nptel', 'NPTEL24CS42S12345678', 'Data Structures & Algorithms', 'verified', 'platform', '{"source_check": "name_matched"}'),
  ('12000000-0000-4000-8000-000000000012', 'nptel', 'NPTEL24CS42S12345679', 'Data Structures & Algorithms', 'pending', null, '{}');
select pg_temp.ok('L1 an NPTEL certificate confirmed by name is in the audit log', exists (select 1 from public.audit_log where action = 'credential.auto_verified' and actor is null and org_id = '0a000000-0000-4000-8000-00000000000a' and detail ->> 'how' = 'name_matched'));
select pg_temp.ok('L2 a pending certificate is not logged as confirmed', (select count(*) = 1 from public.audit_log where action = 'credential.auto_verified'));
insert into public.research_requests (id, user_id, query) values ('ee000000-0000-4000-8000-0000000000ee', '11000000-0000-4000-8000-000000000011', 'Acme campus hiring');
insert into public.research_findings (request_id, company, kind, value, quote, source_url, source_kind, review, auto_approved) values
  ('ee000000-0000-4000-8000-0000000000ee', 'Acme', 'eligibility', 'CGPA 7', 'Candidates need a CGPA of 7 or above.', 'https://www.acme.example/careers', 'official', 'approved', true),
  ('ee000000-0000-4000-8000-0000000000ee', 'Acme', 'role', 'Analyst', 'Analyst, Pune, India', 'https://boards.greenhouse.io/acme', 'job_board', 'pending', false);
select pg_temp.ok('L3 an automatically approved finding is in the audit log, and only that one', (select count(*) = 1 from public.audit_log where action = 'research_finding.auto_approved' and actor is null));

-- The worker updating the catalogue: noting a check is not an edit; finding a board is, and keeps the last editor.
insert into public.company_catalog (id, name, updated_by) values ('acme', 'Acme', null);
alter table public.company_catalog disable trigger company_catalog_stamp;
update public.company_catalog set updated_by = 'ad000000-0000-4000-8000-0000000000ad' where id = 'acme';
alter table public.company_catalog enable trigger company_catalog_stamp;
delete from public.audit_log where target = 'acme';
update public.company_catalog set ats_checked_at = now() where id = 'acme';
select pg_temp.ok('C1 a check that found nothing writes no audit entry', not exists (select 1 from public.audit_log where target = 'acme'));
update public.company_catalog set ats = 'greenhouse', ats_board = 'acme', ats_found_on = 'https://www.acme.example/careers', ats_checked_at = now() where id = 'acme';
select pg_temp.ok('C2 a board found by the worker is in the audit log with no person as actor', exists (select 1 from public.audit_log where target = 'acme' and action = 'company_catalog.update' and actor is null and detail -> 'to' ->> 'ats_found_on' = 'https://www.acme.example/careers'));
select pg_temp.ok('C3 the last person who edited the entry is kept', (select updated_by = 'ad000000-0000-4000-8000-0000000000ad' from public.company_catalog where id = 'acme'));
do $$ begin
  update public.company_catalog set ats_found_on = 'http://acme.example/' where id = 'acme';
  perform pg_temp.ok('C5 the page a board was found on must be https', false);
exception when check_violation then perform pg_temp.ok('C5 the page a board was found on must be https', true);
end $$;

-- Only the server may call these.
select pg_temp.ok('P1 signed-in users cannot read the snapshot queue', not has_function_privilege('authenticated', 'public.automation_snapshot_due(integer)', 'execute'));
select pg_temp.ok('P2 signed-out visitors cannot either', not has_function_privilege('anon', 'public.automation_snapshot_due(integer)', 'execute'));
select pg_temp.ok('P3 nobody but the owner can run the drive job', not has_function_privilege('authenticated', 'private.run_drive_automation()', 'execute') and not has_function_privilege('anon', 'private.run_drive_automation()', 'execute'));
select pg_temp.ok('P4 the reminder ledger is private', not has_table_privilege('authenticated', 'private.drive_reminders', 'select'));
select pg_temp.as_user('11000000-0000-4000-8000-000000000011'); set local role authenticated;
do $$ begin
  update public.research_findings set auto_approved = true, review = 'approved';
exception when others then null;
end $$;
reset role; select pg_temp.owner();
select pg_temp.ok('P5 a student cannot approve a finding or mark it automatic', (select not auto_approved and review = 'pending' from public.research_findings where kind = 'role' and company = 'Acme'));

select name, pass from t_results order by name;
select count(*) filter (where pass) as passed, count(*) as total from t_results;
rollback;
