-- =============================================================================
-- KUbeats - DOWN migration 0099
--
-- Drops the four functions and two indexes 0099 created. Six objects, and
-- nothing else.
--
-- ⚠ THIS IS A PURE DROP, AND THAT IS ONLY TRUE BECAUSE 0099 WAS A PURE ADD. It
-- replaced no body, altered no column and backfilled no row - `leads_report()`,
-- `my_leads()`, `replace_leads()` and every policy are exactly as 0098 left
-- them. So unlike 0095's rollback there is nothing here to RESTORE: taking
-- these six away returns the database to its pre-0099 state byte for byte.
--
-- ⚠ AND IT IS SAFE TO RUN WHILE THE OLD /leads/report SCREEN IS LIVE, for the
-- same reason 0099 was safe to apply while it was: that screen calls
-- `leads_report()`, which this file does not touch. Section 2 asserts it is
-- still there afterwards, because a rollback that took the WORKING report down
-- with the new one would be the worst possible outcome of backing a change out.
--
-- ⚠ THE APP MUST GO BACK FIRST, AND ONLY IF THE V2 SCREEN HAS SHIPPED. Pass 1
-- is migration-only: nothing in the deployed build names any of these, so at
-- that point this file can be run at any time with no code change at all. Once
-- pass 2 has shipped, `/leads/report` reads `leads_report_v2` and
-- `leads_report_summary`, and both answer PGRST202 ("Could not find the
-- function") the moment this runs - a blank report with a message naming
-- neither. So from pass 2 onwards: revert the code FIRST, then run this. That
-- is the usual order for this repo and the reverse of 0027's and 0097's.
--
-- ⚠ NO DATA IS DESTROYED AND NONE IS RESTORED. Not one row is inserted, updated
-- or deleted. Dropping the two indexes loses no information - an index is a
-- derived structure - and makes the next `replace_leads()` import slightly
-- FASTER, since every index on `public.leads` is rebuilt on every upload.
--
-- ORDER, and each step is forced by something:
--   1. The three report functions, which are what the app calls.
--   2. `lead_registration_date()`, AFTER them: all three name it, and Postgres
--      refuses to drop a function another function's body depends on only when
--      a dependency is recorded - which it is not, for a function reference
--      inside a body. Dropping it first would therefore SUCCEED and leave three
--      functions that fail at run time with "function does not exist", so the
--      order here is about leaving no such window rather than about Postgres
--      refusing.
--   3. The two indexes, last, because nothing depends on them either way.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. `if exists` throughout, so a partial 0099 rolls back
--   cleanly and this file is safe to run twice.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Drop, in the order the header gives
-- -----------------------------------------------------------------------------
drop function if exists public.lead_rows(
  uuid, text, text, text, boolean, text, integer, integer,
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  date, date
);

drop function if exists public.leads_report_summary(
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  date, date
);

drop function if exists public.leads_report_v2(
  text[], text[], text[], text[], text[], text[], text[], text[], text[],
  date, date
);

-- After the three that call it. See the header for why that order is about the
-- window rather than about Postgres refusing.
drop function if exists public.lead_registration_date(text);

drop index if exists public.leads_counsellor_idx;
drop index if exists public.leads_name_idx;


-- -----------------------------------------------------------------------------
-- 2. Prove the rollback left the right things standing
--
-- The positive half matters more than the negative one here: anybody running
-- this file is backing a change out, probably under pressure, and the question
-- they need answered is "is the report that was working still working".
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  -- 2a. The six are gone, by name, so a partial rollback says which half.
  for leftover in
    select unnest(array[
      'leads_report_v2', 'leads_report_summary', 'lead_rows',
      'lead_registration_date'
    ])
  loop
    if exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = leftover
    ) then
      problems := array_append(problems, format(
        '%s still exists - 0099''s rollback did not remove it, or a second overload was created', leftover));
    end if;
  end loop;

  if to_regclass('public.leads_counsellor_idx') is not null then
    problems := array_append(problems, 'leads_counsellor_idx still exists');
  end if;
  if to_regclass('public.leads_name_idx') is not null then
    problems := array_append(problems, 'leads_name_idx still exists');
  end if;

  /*
   * 2b. ⚠ AND THE REPORT THAT WAS ALREADY WORKING IS STILL THERE. 0099 never
   *     touched `leads_report()`; if it is missing now, something other than
   *     this file removed it and /leads/report is down. Said out loud because
   *     the person running this is backing a change out and that is the
   *     question they actually need answered.
   */
  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems,
      'leads_report() is MISSING - /leads/report is down. 0099 and this rollback both leave it alone, so re-apply 0079/0082/0098 or restore it.');
  elsif (select prosrc from pg_proc where oid = 'public.leads_report()'::regprocedure)
        not like '%MOBILE VERIFIED%' then
    problems := array_append(problems,
      'leads_report() is standing but its verified count is 0082''s broken predicate - re-apply 0098.');
  end if;

  -- 2c. The upload path's own objects, which this file must not have touched.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null
     or to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems,
      'replace_leads() or my_leads() is missing - neither is 0099''s and neither is this file''s');
  end if;

  -- 2d. 0078's own index on the table is NOT 0099's and must survive. Dropping
  --     it with the two new ones would quietly slow every rep-facing read.
  if to_regclass('public.leads_source_idx') is null then
    problems := array_append(problems,
      'leads_source_idx is missing - that is 0078''s index on leads(source_name), not one of 0099''s two');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0099 rollback did not complete cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0099 rolled back. leads_report_v2(), leads_report_summary(), lead_rows() '
    'and lead_registration_date() are gone, as are leads_counsellor_idx and '
    'leads_name_idx - so the next upload rebuilds two fewer indexes. '
    'leads_report() is still standing with 0098''s verified predicate, and '
    'replace_leads(), my_leads() and leads_source_idx are untouched. No row was '
    'inserted, updated or deleted. ⚠ IF THE V2 SCREEN HAS SHIPPED, REVERT THE '
    'APP TOO: /leads/report calls leads_report_v2 and leads_report_summary, and '
    'both now answer PGRST202.';
end $$;

commit;
