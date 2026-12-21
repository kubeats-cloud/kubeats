-- =============================================================================
-- KUbeats - DOWN migration 0102
--
-- Drops the five functions 0102 created. Five objects, and nothing else.
--
-- THIS IS A PURE DROP, AND THAT IS ONLY TRUE BECAUSE 0102 WAS A PURE ADD. It
-- replaced no body, altered no column, added no column, created no index and
-- backfilled no row - `public.institutes` and all four of its policies are
-- exactly as 0101 left them, and so are the registration form's CHECKs and
-- triggers. So unlike 0095's rollback there is nothing here to RESTORE: taking
-- these five away returns the database to its pre-0102 state byte for byte.
--
-- NO DATA IS DESTROYED AND NONE IS RESTORED. Not one row is inserted, updated or
-- deleted. The Registered Institutes Report never owned a row of its own - it is
-- a read over the registry, which is the whole reason the client's section 9
-- needs no upload and no manual preparation, and the reason backing it out
-- cannot lose an institute.
--
-- THE APP MUST GO BACK FIRST. `/institutes/registered-institutes` and
-- `/api/export/registered-institutes` call all three report functions, and every
-- one of them answers PGRST202 ("Could not find the function") the moment this
-- runs - a blank report with a message naming neither. So: revert the code,
-- wait for the build, then run this. That is the usual order for this repo and
-- the reverse of 0027's and 0097's.
--
-- IF 0102 HAS BEEN APPLIED BUT THE SCREEN HAS NOT SHIPPED YET, this file can be
-- run at any time with no code change at all - nothing in a pre-0102 build names
-- any of these.
--
-- ORDER, and each step is forced by something:
--   1. The three report functions, which are what the app calls.
--   2. The two jsonb readers, AFTER them: all three name
--      `institute_class12_total()` and two name `institute_class12_streams()`,
--      and Postgres refuses to drop a function another function's body depends
--      on only when a dependency is RECORDED - which it is not, for a function
--      reference inside a body. Dropping them first would therefore SUCCEED and
--      leave three report functions that fail at run time with "function does
--      not exist", so the order here is about leaving no such window rather than
--      about Postgres refusing.
--   3. `institutes_report_name_idx`, which 0102 does NOT create - see its
--      section 3 for the measurement that rejected it. The drop is here
--      `if exists` so that a database carrying the index from the FIRST
--      rehearsal of 0102, before that measurement was taken, is cleaned up by
--      this file rather than left with an index no migration accounts for.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. `if exists` throughout, so a partial 0102 rolls back
--   cleanly and this file is safe to run twice.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Drop, in the order the header gives
-- -----------------------------------------------------------------------------
drop function if exists public.registered_institute_rows(
  uuid, boolean, text, text, text, integer, integer,
  uuid[], uuid[], uuid[],
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  text, date, date, text
);

drop function if exists public.registered_institutes_breakdown(
  text,
  uuid[], uuid[], uuid[],
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  text, date, date, text
);

drop function if exists public.registered_institutes_summary(
  uuid[], uuid[], uuid[],
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  text, date, date, text
);

-- After the three that call them. See the header for why that order is about
-- the window rather than about Postgres refusing.
drop function if exists public.institute_class12_total(jsonb);
drop function if exists public.institute_class12_streams(jsonb);

-- Not 0102's, and present only in a database that saw its first rehearsal.
drop index if exists public.institutes_report_name_idx;


-- -----------------------------------------------------------------------------
-- 2. Prove the rollback left the right things standing
--
-- The positive half matters more than the negative one here: anybody running
-- this file is backing a change out, probably under pressure, and the question
-- they need answered is "is the institute registry still intact".
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  -- 2a. The five are gone, by NAME rather than by signature, so a second
  --     overload left behind by a hand-edited `create or replace` is caught too.
  for leftover in
    select unnest(array[
      'registered_institutes_summary', 'registered_institutes_breakdown',
      'registered_institute_rows', 'institute_class12_streams',
      'institute_class12_total'
    ])
  loop
    if exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = leftover
    ) then
      problems := array_append(problems, format(
        '%s still exists - 0102''s rollback did not remove it, or a second overload was created with a different signature', leftover));
    end if;
  end loop;

  if to_regclass('public.institutes_report_name_idx') is not null then
    problems := array_append(problems, 'institutes_report_name_idx still exists');
  end if;

  /*
   * 2b. AND THE REGISTRY IS STILL THERE, WHOLE. 0102 never touched
   *     `public.institutes`; if any of this is missing now, something other than
   *     this file removed it and the institute registration form is broken.
   *     Said out loud because the person running this is backing a change out,
   *     and that is the question they actually need answered.
   */
  if to_regclass('public.institutes') is null then
    problems := array_append(problems,
      'public.institutes is MISSING - 0102 and this rollback both only add and drop functions over it. Restore from backup.');
  else
    foreach leftover in array array[
        'name', 'type', 'campus_id', 'address', 'pincode', 'state', 'city',
        'area', 'boards', 'principal_name', 'principal_mobile',
        'decision_maker_name', 'decision_maker_designation',
        'decision_maker_mobile', 'class11', 'class12', 'status',
        'registered_by', 'created_at', 'deleted_at'
      ] loop
      if not exists (
        select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'institutes'
           and column_name = leftover
      ) then
        problems := array_append(problems, format(
          'public.institutes.%s is missing - neither 0102 nor this file drops a column', leftover));
      end if;
    end loop;

    foreach leftover in array array[
        'institutes_type_valid', 'institutes_status_fk',
        'institutes_class11_streams_valid', 'institutes_class12_is_object'
      ] loop
      if not exists (select 1 from pg_constraint where conname = leftover) then
        problems := array_append(problems, format(
          '%s is missing from public.institutes - neither 0102 nor this file touches a constraint', leftover));
      end if;
    end loop;

    foreach leftover in array array[
        'institutes_select', 'institutes_insert', 'institutes_update'
      ] loop
      if not exists (
        select 1 from pg_policies
         where schemaname = 'public' and tablename = 'institutes'
           and policyname = leftover
      ) then
        problems := array_append(problems, format(
          'policy %s is missing from public.institutes - neither 0102 nor this file touches a policy', leftover));
      end if;
    end loop;
  end if;

  /*
   * 2c. The scoping helper and the reassignment audit, neither of which is
   *     0102's. `supervises()` carries every other report and every institute
   *     policy; `institute_reassignment_history` is the ONLY record of who
   *     originally registered an institute, because reassignment rewrites
   *     `registered_by` (0058). Losing either with this rollback would be far
   *     worse than losing the report.
   */
  if to_regprocedure('public.supervises(uuid)') is null then
    problems := array_append(problems,
      'public.supervises(uuid) is missing - that is 0041''s, not 0102''s, and every institute policy reads it. Re-apply 0041.');
  end if;
  if to_regclass('public.institute_reassignment_history') is null then
    problems := array_append(problems,
      'public.institute_reassignment_history is missing - that is 0058''s append-only audit and the only record of an institute''s ORIGINAL registrar. Re-apply 0058.');
  end if;

  /*
   * 2d. The other reports this file sits beside and must not have disturbed.
   *     /institutes/report (the pipeline) and /leads/report (the leads grid) are
   *     the two screens a reader would next assume were broken.
   */
  if to_regprocedure('public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)') is null then
    problems := array_append(problems,
      'leads_report_v2() is missing - that is 0099''s and /leads/report is down. Neither 0102 nor this file touches it.');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0102 rollback did not complete cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0102 rolled back. registered_institutes_summary(), '
    'registered_institutes_breakdown(), registered_institute_rows(), '
    'institute_class12_streams() and institute_class12_total() are gone. '
    'public.institutes keeps every column, constraint and policy; '
    'supervises() and institute_reassignment_history are untouched; '
    'leads_report_v2() is still standing. No row was inserted, updated or '
    'deleted. IF THE REPORT SCREEN HAS SHIPPED, REVERT THE APP TOO: '
    '/institutes/registered-institutes and /api/export/registered-institutes '
    'call all three of the dropped report functions and now answer PGRST202.';
end $$;

commit;
