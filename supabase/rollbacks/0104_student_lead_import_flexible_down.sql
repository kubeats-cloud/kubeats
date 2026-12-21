-- =============================================================================
-- KUbeats - DOWN migration 0104
--
-- Restores `public.bulk_insert_student_leads()` to 0089's strict form, drops
-- the clearing trigger, and drops the three columns 0104 added.
--
-- ⚠ IT DESTROYS REAL DATA, AND THAT IS THE ONE THING TO READ BEFORE RUNNING IT.
-- `extra_fields`, `unmapped_program` and `unmapped_status` hold the ONLY copy
-- of what an imported spreadsheet carried that this table has no field for - a
-- student's address, their parent's number, the programme their file named and
-- our catalogue does not. Dropping a column drops its contents; nothing in the
-- app re-derives them, because the file was never uploaded (the import parses
-- it in the browser, by design). TAKE A pg_dump FIRST; this file does not.
--
-- ⚠ AND IT RE-BREAKS THE CLIENT'S FILE. 0089's function refuses a row with no
-- status, an unmatched programme, or an open status and no date - which is
-- exactly the combination their fifty-row export carries, and exactly why 0104
-- exists. Rolling back returns the screen to "50 rows detected, 0 imported".
-- That is the intended effect of a rollback and is worth saying out loud.
--
-- ⚠ CODE FIRST, THEN THIS. The deployed build sends `extra_fields`,
-- `program_name`, `status_name` and `sub_status_name` on every row. Against
-- 0089's function those keys are simply unread - `->>` on a missing key is
-- null, so the call SUCCEEDS and every row is judged by the strict rules. No
-- error, just refusals. So roll the deploy back first and this second, or the
-- symptom is an import that reports fifty failures for no visible reason.
--
-- ORDER WITHIN THE FILE: the function first (it is the only thing that writes
-- the columns), then the trigger, then the columns. The reverse would leave a
-- live function inserting into columns that no longer exist.
--
-- WHAT THIS DOES NOT TOUCH, because 0104 did not either:
--   enforce_student_follow_up_when_open() (FO048) and its trigger
--   enforce_student_sub_status_parent()   (FO047) and its trigger
--   create_student_lead(), update_student_lead(), change_student_lead_status()
--   every policy on public.student_leads
--   replace_leads() and the admin's whole lead-upload path
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. 0089's function, verbatim
--
-- `create or replace`, same signature - so this is a redefinition rather than a
-- drop, and the grants below are re-applied anyway in case a future edit turns
-- it into one.
-- -----------------------------------------------------------------------------
create or replace function public.bulk_insert_student_leads(p_rows jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep        uuid := (select auth.uid());
  v_admin      boolean := public.is_admin();
  v_campus     uuid;
  v_row        jsonb;
  v_inserted   integer := 0;
  v_failed     integer := 0;
  v_duplicates integer := 0;
  v_errors     jsonb := '[]'::jsonb;
  v_index      integer := 0;

  v_name       text;
  v_mobile     text;
  v_email      text;
  v_remarks    text;
  v_due        date;
  v_program    uuid;
  v_status     uuid;
  v_sub        uuid;
  v_open       boolean;
  v_lead       uuid;
  v_reason     text;
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not (public.is_rep() or v_admin) then
    raise exception 'Only a rep or an admin can import student leads.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  v_campus := case when v_admin then null else public.my_campus() end;
  if v_campus is null then
    raise exception 'A student lead needs a campus.' using errcode = 'FO049';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index := v_index + 1;
    v_reason := null;
    v_program := null;
    v_sub := null;
    v_status := null;
    v_open := null;

    v_name    := nullif(btrim(coalesce(v_row ->> 'student_name', '')), '');
    v_mobile  := nullif(btrim(coalesce(v_row ->> 'mobile', '')), '');
    v_email   := nullif(btrim(coalesce(v_row ->> 'email', '')), '');
    v_remarks := nullif(btrim(coalesce(v_row ->> 'remarks', '')), '');

    if coalesce(v_row ->> 'is_duplicate', '') = 'true' then
      v_duplicates := v_duplicates + 1;
    end if;

    begin
      if v_name is null then
        v_reason := 'Student Name is required.';
        raise exception using errcode = 'check_violation';
      end if;

      if nullif(btrim(coalesce(v_row ->> 'follow_up_date', '')), '') is null then
        v_due := null;
      else
        v_due := (v_row ->> 'follow_up_date')::date;
      end if;

      if nullif(btrim(coalesce(v_row ->> 'program', '')), '') is not null then
        select p.id into v_program
          from public.programs p
         where p.is_active
           and lower(btrim(p.name)) = lower(btrim(v_row ->> 'program'))
         limit 1;
        if v_program is null then
          v_reason := format('Program "%s" is not on the list.', btrim(v_row ->> 'program'));
          raise exception using errcode = 'check_violation';
        end if;
      end if;

      if nullif(btrim(coalesce(v_row ->> 'status', '')), '') is null then
        v_reason := 'Status is required.';
        raise exception using errcode = 'check_violation';
      end if;

      select s.id, s.category = 'open' into v_status, v_open
        from public.lead_statuses s
       where s.is_active
         and lower(btrim(s.name)) = lower(btrim(v_row ->> 'status'))
       limit 1;
      if v_status is null then
        v_reason := format('Status "%s" is not on the list.', btrim(v_row ->> 'status'));
        raise exception using errcode = 'check_violation';
      end if;

      if nullif(btrim(coalesce(v_row ->> 'sub_status', '')), '') is not null then
        select ss.id into v_sub
          from public.lead_sub_statuses ss
         where ss.is_active
           and ss.status_id = v_status
           and lower(btrim(ss.name)) = lower(btrim(v_row ->> 'sub_status'))
         limit 1;
        if v_sub is null then
          v_reason := format(
            'Sub Status "%s" does not belong to status "%s".',
            btrim(v_row ->> 'sub_status'), btrim(v_row ->> 'status'));
          raise exception using errcode = 'check_violation';
        end if;
      end if;

      if v_open and v_due is null then
        v_reason := format(
          'Status "%s" leaves the lead open, so a Follow-up Date is needed.',
          btrim(v_row ->> 'status'));
        raise exception using errcode = 'check_violation';
      end if;

      insert into public.student_leads (
        rep_id, campus_id, program_id, status_id, sub_status_id,
        student_name, mobile, email, follow_up_date, remarks, created_by
      ) values (
        v_rep, v_campus, v_program, v_status, v_sub,
        v_name, v_mobile, v_email,
        case when v_open then v_due else null end,
        v_remarks, v_rep
      )
      returning id into v_lead;

      if v_open then
        insert into public.student_follow_ups (lead_id, rep_id, due_date)
        values (v_lead, v_rep, v_due);
      end if;

      v_inserted := v_inserted + 1;

    exception when others then
      v_failed := v_failed + 1;
      v_errors := v_errors || jsonb_build_object(
        'row', v_index,
        'student_name', coalesce(v_name, ''),
        'reason', coalesce(v_reason, 'That row could not be saved.')
      );
    end;
  end loop;

  return jsonb_build_object(
    'inserted', v_inserted,
    'failed', v_failed,
    'duplicates', v_duplicates,
    'errors', v_errors
  );
end;
$$;

revoke all on function public.bulk_insert_student_leads(jsonb) from public;
revoke all on function public.bulk_insert_student_leads(jsonb) from anon;
grant execute on function public.bulk_insert_student_leads(jsonb) to authenticated;

comment on function public.bulk_insert_student_leads(jsonb) is
  'ADDITIVE import of student leads - it only ever adds, and contains no '
  'DELETE and no table lock, which is the whole difference from '
  'replace_leads() (0078). Resolves programme, status and sub-status NAMES to '
  'ids against the ACTIVE catalogues; refuses a row per row rather than '
  'failing the file, and returns {inserted, failed, duplicates, errors}. A '
  'rep''s campus comes from my_campus(), never from the payload.';


-- -----------------------------------------------------------------------------
-- 2. The clearing trigger
-- -----------------------------------------------------------------------------
drop trigger if exists student_leads_clear_unmapped on public.student_leads;
drop function if exists public.clear_student_lead_unmapped();


-- -----------------------------------------------------------------------------
-- 3. The columns, and their CHECKs with them
--
-- The constraints are dropped explicitly rather than left to the column drop,
-- so a half-run of this file is readable: a column with no constraint is a
-- clear "1 did not finish", where the reverse is indistinguishable from 0104
-- never having been applied.
-- -----------------------------------------------------------------------------
alter table public.student_leads
  drop constraint if exists student_leads_extra_fields_shape,
  drop constraint if exists student_leads_unmapped_program_length,
  drop constraint if exists student_leads_unmapped_status_length;

alter table public.student_leads
  drop column if exists extra_fields,
  drop column if exists unmapped_program,
  drop column if exists unmapped_status;


-- -----------------------------------------------------------------------------
-- 4. Prove the rollback landed, and that it took nothing else with it
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  col      text;
  src      text;
begin
  foreach col in array array['extra_fields', 'unmapped_program', 'unmapped_status'] loop
    if exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'student_leads'
         and column_name = col
    ) then
      problems := array_append(problems, format('student_leads.%s survived', col));
    end if;
  end loop;

  if exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_leads'::regclass
       and tgname = 'student_leads_clear_unmapped'
  ) then
    problems := array_append(problems, 'student_leads_clear_unmapped survived');
  end if;

  select lower(p.prosrc) into src
    from pg_proc p
   where p.oid = to_regprocedure('public.bulk_insert_student_leads(jsonb)');

  if src is null then
    problems := array_append(problems, 'bulk_insert_student_leads is gone entirely');
  else
    if position('extra_fields' in src) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads still writes extra_fields - it would fail on every row');
    end if;
    if position('status is required' in src) = 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads is not 0089''s strict form');
    end if;
  end if;

  -- The rules 0104 never touched must still be here after undoing it.
  foreach col in array array[
    'student_leads_follow_up_when_open', 'student_leads_sub_status_parent',
    'student_leads_record_create'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.student_leads'::regclass and tgname = col
    ) then
      problems := array_append(problems, format('trigger %s is missing', col));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0104 rollback did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0104 rolled back: the three columns are gone and bulk_insert_student_leads() is 0089''s strict form again';
end $$;

commit;
