-- =============================================================================
-- KUbeats - DOWN migration 0078
--
-- Removes the leads module entirely: the snapshot, the persistent source
-- catalogue, the source -> rep mapping and both RPCs.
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
-- Nothing outside this module references any of it, so the drops are plain:
-- `leads_source_fk` and `lead_source_reps_source_fk` are both ON DELETE
-- RESTRICT, which is why the order below matters - the referencing tables go
-- first. `lead_source_reps_rep_fk` points AT public.profiles and never the other
-- way, so no member row is touched.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; the proof block at the foot refuses to leave anything
--   half-dropped.
-- =============================================================================

begin;

drop function if exists public.my_leads();
drop function if exists public.replace_leads(jsonb, text[]);

-- Referencing tables first: both foreign keys onto lead_sources are ON DELETE
-- RESTRICT, so dropping the catalogue before its children would fail.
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
