-- =============================================================================
-- KUbeats - DOWN migration 0078
--
-- Removes the leads module entirely: the snapshot, the persistent source
-- catalogue, the source -> rep mapping and both RPCs.
--
-- ⚠ IF 0079 IS APPLIED, ROLL THAT BACK FIRST.
--   supabase/rollbacks/0079_leads_report_down.sql drops `leads_report()`, whose
--   body reads all three of these tables. A `language sql` function with a
--   dollar-quoted body records no dependency on what it reads, so Postgres will
--   NOT stop you running this first - it will let the tables go and leave
--   `leads_report()` standing, broken, failing at call time with "relation
--   public.leads does not exist". The verification block at the foot of this
--   file refuses to finish in that state rather than letting it happen quietly.
--
-- ⚠ THIS IS DESTRUCTIVE IN A WAY 0077's DOWN IS NOT, and the difference is worth
-- reading before running it. 0077 rolled back an availability rule and left
-- every purpose standing. This drops three tables, and two of them hold work
-- that cannot be recovered from anywhere else:
--
--   leads             loses nothing of value. It is one spreadsheet's snapshot
--                     and the spreadsheet still exists; re-upload it.
--   lead_sources      loses `first_seen_at`, so after a re-apply every source
--     and             looks new again.
--   lead_source_reps  loses THE MAPPING - who works which source. That is
--                     hand-built, is referenced by nothing else, and is not in
--                     any export. Take a copy first if there is any chance of
--                     re-applying:
--
--       copy (select source_name, rep_id from public.lead_source_reps)
--         to stdout with csv header;
--
-- ⚠ WHY THERE IS A `drop policy` BEFORE THE TABLES, WHICH IS THE FIX THIS FILE
--   NEEDED. The first version dropped the three tables in foreign-key order and
--   failed, every time, on a database where 0078 was actually applied:
--
--     ERROR: cannot drop table lead_source_reps because other objects depend on it
--     DETAIL: policy lead_sources_select on table lead_sources depends on
--             table lead_source_reps
--
--   `lead_sources_select` (0078 §4a) reads `lead_source_reps` in its USING
--   clause - that is how a rep is shown the sources they are mapped to - and a
--   policy's expression records a real dependency on every table it names. So
--   the mapping table cannot go while that policy stands, and the policy's own
--   table cannot go first either, because both other tables have foreign keys
--   onto it. There is no ordering of three `drop table`s that resolves it; the
--   cycle has to be broken by dropping the POLICY.
--
--   ⚠ AND NOT BY `drop table ... cascade`, which is the one-word fix and the
--   wrong one. Cascade would have silently removed whatever else happened to
--   depend on these tables - a view somebody added, a policy on a table this
--   module has never heard of - and reported it as a NOTICE nobody reads. These
--   drops stay plain so that any dependency this file does not know about stops
--   it dead, which is the same reason every assertion block in this schema
--   raises rather than warns.
--
--   The other policies need no such treatment: each names only its own table,
--   so each is dropped automatically with it.
--
-- `lead_source_reps_rep_fk` points AT public.profiles and never the other way,
-- so no member row is touched. The block at the foot asserts that too.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; the proof block at the foot refuses to leave anything
--   half-dropped.
-- =============================================================================

begin;

drop function if exists public.my_leads();
drop function if exists public.replace_leads(jsonb, text[]);

/*
 * The dependency cycle, broken. See the long note above: this one policy reads
 * a DIFFERENT table from the one it is attached to, which is what no ordering
 * of the three drops below can get around.
 *
 * `if exists` so this file still runs on a database where 0078 was only
 * partially applied - which, since 0078 is one transaction, should be
 * impossible, but a rollback is the wrong place to be fussy about it.
 */
drop policy if exists lead_sources_select on public.lead_sources;

-- Then the tables, referencing ones first: `leads_source_fk` and
-- `lead_source_reps_source_fk` are both ON DELETE RESTRICT, so dropping the
-- catalogue before its two children would fail on the foreign keys even with
-- the policy out of the way.
drop table if exists public.leads;
drop table if exists public.lead_source_reps;
drop table if exists public.lead_sources;

do $$
declare
  problems text[] := '{}';
  tbl      text;
begin
  if to_regprocedure('public.my_leads()') is not null then
    problems := array_append(problems, 'my_leads still exists');
  end if;
  if to_regprocedure('public.replace_leads(jsonb,text[])') is not null then
    problems := array_append(problems, 'replace_leads still exists');
  end if;

  foreach tbl in array array['leads', 'lead_source_reps', 'lead_sources']::text[] loop
    if to_regclass('public.' || tbl) is not null then
      problems := array_append(problems, format('public.%s still exists', tbl));
    end if;
  end loop;

  /*
   * ⚠ 0079's FUNCTION MUST NOT BE LEFT BEHIND, and nothing in Postgres stops
   * that happening. `leads_report()` is `language sql` with a dollar-quoted
   * body, so its reads of these three tables are re-parsed at call time and
   * record no dependency - the drops above succeed with it still in place, and
   * the first call afterwards fails with "relation public.leads does not
   * exist". Running the rollbacks in the wrong order is an ordinary mistake;
   * leaving a broken function in a live schema is not an ordinary consequence.
   */
  if to_regprocedure('public.leads_report()') is not null then
    problems := array_append(
      problems,
      'leads_report() is still here and its tables are gone - run '
      'supabase/rollbacks/0079_leads_report_down.sql, which should have been run FIRST'
    );
  end if;

  -- ⚠ public.profiles must be untouched. lead_source_reps_rep_fk pointed at it
  -- with ON DELETE CASCADE, which cascades FROM a deleted profile and never TO
  -- one - so dropping the table cannot have removed a member. Asserted because
  -- "the rollback deleted the team" is the one failure nobody could undo.
  if to_regclass('public.profiles') is null then
    problems := array_append(problems, 'public.profiles is gone - this rollback must never touch it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0078 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0078 rolled back: leads, lead_source_reps, lead_sources and both RPCs are '
    'gone; profiles is untouched. The source -> rep mapping is NOT recoverable '
    'from this database.';
end $$;

commit;
