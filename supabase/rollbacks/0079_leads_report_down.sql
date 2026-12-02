-- =============================================================================
-- KUbeats - DOWN migration 0079
--
-- Drops the leads summary report function. Nothing else.
--
-- ⚠ RUN THIS BEFORE 0078's ROLLBACK, NOT AFTER. `leads_report()` is
-- `language sql` with a dollar-quoted body, so its reads of `leads`,
-- `lead_source_reps` and `profiles` are re-parsed at call time and record no
-- dependency in pg_depend. Postgres will therefore let 0078's down-migration
-- drop all three tables with this function still in place, leaving something
-- that applies cleanly and fails on first call with "relation public.leads does
-- not exist". 0078's own verification block now refuses to finish in that
-- state, which is the backstop; this note is the instruction.
--
-- NOTHING IS LOST. The function holds no data - it is a view over `leads` and
-- `lead_source_reps` expressed as a function, and both tables are untouched
-- here. Re-applying 0079 restores it exactly. That is the whole difference
-- between this rollback and 0078's, which destroys a hand-built mapping.
--
-- The staff report screen (`/leads/report`) calls this and nothing else, so it
-- will error after this runs. That is the intended consequence of rolling the
-- feature back, and it is why the deploy order is migration-then-code and the
-- rollback order is code-then-migration.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run.
-- =============================================================================

begin;

drop function if exists public.leads_report();

do $$
declare
  problems text[] := '{}';
  tbl      text;
begin
  if to_regprocedure('public.leads_report()') is not null then
    problems := array_append(problems, 'leads_report() still exists');
  end if;

  /*
   * ⚠ THE THREE TABLES MUST STILL BE HERE. This rollback drops one function and
   * must not have reached anything else - and the assertion is worth the four
   * lines because the failure it guards against is somebody "tidying up" by
   * adding the table drops to this file instead of running 0078's own
   * rollback, which carries the warning about the unrecoverable mapping.
   */
  foreach tbl in array array['leads', 'lead_sources', 'lead_source_reps']::text[] loop
    if to_regclass('public.' || tbl) is null then
      problems := array_append(problems, format(
        'public.%s is gone - 0079''s rollback must not touch 0078''s tables', tbl));
    end if;
  end loop;

  -- 0078's own two functions are not this file's business either.
  if to_regprocedure('public.my_leads()') is null
     or to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(
      problems,
      '0078''s RPCs are gone - 0079''s rollback must not touch them'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0079 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0079 rolled back: leads_report() is gone. The leads tables, both 0078 RPCs '
    'and every row are untouched - re-apply 0079 to restore the report.';
end $$;

commit;
