-- =============================================================================
-- KUbeats - DOWN migration 0080
--
-- Drops the two daily-field-activity report functions. Nothing else.
--
-- NOTHING IS LOST, AND THAT IS UNUSUALLY LITERAL HERE. Both functions are
-- READ-ONLY - SELECT and nothing else - over `daily_plans`, `visits`,
-- `institutes` and `profiles`, all four of which this file does not touch.
-- They hold no data, no state and no history; re-applying 0080 restores them
-- exactly. That is the whole difference between this rollback and 0078's,
-- which destroys a hand-built mapping.
--
-- ⚠ visits_daily_plan_id_idx IS NOT DROPPED, AND MUST NOT BE.
--
-- This is the one trap in this file and the reason it has a verification block
-- at all. 0080 §1 contains `create index if not exists
-- visits_daily_plan_id_idx`, which reads as if 0080 created it - but
-- **migration 0018 §5 did**, partially, sixty files earlier, and that `if not
-- exists` has been a no-op on every database that has ever run it.
--
-- The index serves `getUnreportedVisitFor()`, the Pending read paths and the
-- admin activity report as well as 0080's LATERAL. Dropping it here would roll
-- back a REPORTING feature and leave a measurably slower app behind, with
-- nothing in this file or in 0018 to say why - the kind of fault that is found
-- months later and attributed to data volume. So the block below asserts it
-- SURVIVED, exactly as 0079's rollback asserts it did not reach 0078's tables,
-- and for exactly the same reason: to stop somebody "completing" this file by
-- adding the drop.
--
-- If 0018's index genuinely has to go, that is 0018's rollback's business.
--
-- ORDER: detail first, then the grid. Neither function references the other
-- and no view, policy, trigger or default anywhere reads either - both are
-- called only from `src/lib/field-activity-report.ts` - so the order is
-- presentational rather than load-bearing, and `if exists` makes a partial
-- re-run safe. Stated so nobody has to go and check.
--
-- THE CODE GOES FIRST. `getFieldActivityModel()` and `getFieldActivityDetail()`
-- call these and nothing else, so they will error the moment this runs. That
-- is the intended consequence of rolling the feature back, and it is why the
-- deploy order is migration-then-code and the rollback order is
-- code-then-migration. Until Pass 2 ships a screen, nothing in the app calls
-- either function and this is unobservable.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run.
-- =============================================================================

begin;

drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid);
drop function if exists public.field_activity_report(date,date,uuid,uuid,uuid);

do $$
declare
  problems text[] := '{}';
  fn       text;
begin
  -- 1. Both functions are gone.
  foreach fn in array array[
    'public.field_activity_detail(uuid,date,date,uuid,uuid)',
    'public.field_activity_report(date,date,uuid,uuid,uuid)'
  ]::text[] loop
    if to_regprocedure(fn) is not null then
      problems := array_append(problems, format('%s still exists', fn));
    end if;
  end loop;

  /*
   * 2. ⚠ AND THE INDEX IS STILL HERE. See the header: it is 0018's, not
   *    0080's, and the `if not exists` in 0080 §1 that makes it look otherwise
   *    has never created it on any real database. This assertion is the whole
   *    reason this block exists.
   */
  if not exists (
    select 1
      from pg_index ix
      join pg_class c on c.oid = ix.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'visits_daily_plan_id_idx'
       and ix.indrelid = 'public.visits'::regclass
  ) then
    problems := array_append(problems,
      'visits_daily_plan_id_idx is gone - 0080''s rollback must not touch it. '
      'It belongs to migration 0018 and serves getUnreportedVisitFor(), Pending '
      'and the admin activity report, not only 0080''s drill-down');
  end if;

  /*
   * 3. Nothing else 0080 leaned on is this file's business either. 0080 reads
   *    these four and writes none of them; a rollback that reached one would
   *    be destroying data to retract a report.
   */
  foreach fn in array array['daily_plans', 'visits', 'institutes', 'profiles']::text[] loop
    if to_regclass('public.' || fn) is null then
      problems := array_append(problems, format(
        'public.%s is gone - 0080''s rollback drops two read-only functions and nothing else', fn));
    end if;
  end loop;

  -- 0014's two derived helpers are called BY 0080, not owned by it, and the
  -- rest of the app reads them too.
  foreach fn in array array[
    'public.plan_visit_status(timestamp with time zone,timestamp with time zone,boolean)',
    'public.plan_visit_minutes(timestamp with time zone,timestamp with time zone)',
    'public.supervises(uuid)'
  ]::text[] loop
    if to_regprocedure(fn) is null then
      problems := array_append(problems, format(
        '%s is gone - 0080''s rollback must not touch it', fn));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0080 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0080 rolled back: field_activity_report() and field_activity_detail() are '
    'gone. visits_daily_plan_id_idx (migration 0018), both plan_visit_* helpers '
    'and every row of daily_plans, visits, institutes and profiles are '
    'untouched - re-apply 0080 to restore the report.';
end $$;

commit;
