-- =============================================================================
-- KUbeats - DOWN migration 0106
--
-- Drops `public.rep_visit_activity_report()`, the rep's Visit Activity Report.
--
-- ⚠ A DROP, NOT A REDEFINITION, AND THAT IS THE DIFFERENCE FROM 0103's
-- ROLLBACK. 0103 changed a function that already existed, so undoing it meant
-- putting 0083's version back; 0106 CREATED this one, so undoing it means there
-- is no such function again. Nothing else in the app calls it.
--
-- NOTHING IS LOST. The function holds no data - it is a read-only aggregate
-- over `institutes`, `visits`, `daily_plans`, `follow_up_tasks` and `profiles`,
-- and 0106 created no table, column, policy, trigger or index to go with it.
-- Every visit, arrival and follow-up it reported on is still exactly where it
-- was, and re-applying 0106 restores the report in full.
--
-- ⚠ 0103's FUNCTION IS NOT TOUCHED, AND §2 PROVES IT. `audit_rep_institute_activity()`
-- is a different function answering a different question, and the consolidated
-- Download Activity export on a rep's Institutes tab depends on it. Dropping
-- the wrong one of the two would take that download away with no sign that this
-- file had done it.
--
-- ⚠ CODE FIRST, THEN THIS - the mirror of 0106's own migration-first order.
-- With this applied while the new build is still live, the Visit Activity
-- Report route calls an RPC that is gone and PostgREST answers PGRST202, so
-- every rep who taps the More row lands on an error state. Remove the route
-- (revert the deploy), then run this.
--
-- BY ITS EXACT ARGUMENT TYPES, so this cannot drop something else that happens
-- to share the name. The ACL goes with it, which is what 0106 §3i re-asserts on
-- the way back in.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The drop
-- -----------------------------------------------------------------------------
drop function if exists public.rep_visit_activity_report(date,date,text,text,text,uuid);


-- -----------------------------------------------------------------------------
-- 2. Proof: it is gone, and the report beside it is not
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rep_visit_activity_report'
  ) then
    problems := array_append(
      problems,
      'rep_visit_activity_report still exists - the drop named a different signature'
    );
  end if;

  -- 0103's seven-argument form, untouched. The consolidated Download Activity
  -- export reads it, and nothing in this file may have disturbed it.
  if (select pg_get_function_identity_arguments(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity')
     is distinct from
     'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer, p_search text, p_institute uuid' then
    problems := array_append(
      problems,
      'audit_rep_institute_activity is not at 0103''s seven arguments - this rollback must not touch it'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0106 rollback did not complete cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0106 rolled back: public.rep_visit_activity_report() is gone; audit_rep_institute_activity() is untouched.';
end $$;


commit;
