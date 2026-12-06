-- =============================================================================
-- KUbeats - DOWN migration 0087
--
-- Removes the Student Lead module's configuration layer entirely: both campus
-- RPCs, the two SELECT policies that reach across tables, both junctions and
-- all three catalogues.
--
-- ⚠ THERE IS A DEPENDENCY CYCLE AND IT HAS TO BE BROKEN BY HAND. The obvious
-- reading of this file is that it has none - nothing OUTSIDE 0087 references any
-- of these five tables in Pass 1 - and that is true and beside the point. The
-- cycle is internal, and it is the same trap 0086's rollback documents:
--
--   * `programs_select` and `lead_statuses_select` each reference their
--     junction inside the policy expression, and Postgres records that as a
--     real dependency. So `drop table public.program_campuses` fails with
--     "policy programs_select on table programs depends on table
--     program_campuses".
--   * Dropping the PARENT first does not help either: `program_campuses` holds
--     a foreign key to `public.programs`, so that drop fails the other way
--     round.
--
-- Neither order works with plain drops, which is why section 2 exists. The two
-- policies are dropped explicitly first - harmless, since the tables carrying
-- them are about to go - and `drop table ... cascade` is deliberately NOT used:
-- CASCADE would have silently taken whatever else happened to be attached,
-- which on a database that has already had Pass 2 applied is every
-- student_leads row's status. Naming the two policies means this file can only
-- ever remove what it knows about, and fails loudly on anything it does not.
-- This was found by running the rollback, not by reading it.
--
-- ⚠ AND IT GETS HARDER THE MOMENT PASS 2 LANDS. A `student_leads.status_id` FK
-- makes `drop table public.lead_statuses` fail outright, and at that point this
-- file is wrong rather than merely incomplete: rolling the config layer back
-- would mean deciding what happens to every lead whose status is about to stop
-- existing. Pass 2's own down file is where that decision belongs, and this
-- notice is here so whoever writes it does not discover the problem from a
-- failed drop.
--
-- WHAT IS ACTUALLY LOST, stated plainly: every programme an admin added, every
-- campus scope they set, and any status or sub-status they added or renamed on
-- top of the ten and six 0087 seeds. Re-applying 0087 brings the seeds back and
-- nothing else. There is no backup step here because this is a rollback of a
-- feature not yet in use - if it ever is, take a backup first
-- (docs/BACKUP-RESTORE.md), because this file does not.
--
-- `drop ... if exists` throughout, so a partially-applied 0087 rolls back as
-- far as it got rather than stopping on the first thing that is already gone.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The two RPCs
--
-- First, because each one's body names a junction and a catalogue. A function
-- body is not a recorded dependency in Postgres, so this is not forced by the
-- planner - but dropping the writer before the thing it writes is the order
-- that cannot leave a callable function pointing at a missing table, which is
-- what a half-finished rollback would otherwise hand the next caller.
-- -----------------------------------------------------------------------------
drop function if exists public.set_program_campuses(uuid, boolean, uuid[]);
drop function if exists public.set_lead_status_campuses(uuid, boolean, uuid[]);


-- -----------------------------------------------------------------------------
-- 2. The two cross-table SELECT policies - the dependency the header describes
--
-- Each one is what makes its junction undroppable. Named individually rather
-- than reached with CASCADE; see the header for why. The other seven policies
-- 0087 creates reference nothing outside their own table and go with their
-- tables in section 3.
-- -----------------------------------------------------------------------------
drop policy if exists programs_select on public.programs;
drop policy if exists lead_statuses_select on public.lead_statuses;


-- -----------------------------------------------------------------------------
-- 3. The junctions, then the catalogues
--
-- `drop table` takes the table's remaining policies, indexes, grants and
-- constraints with it, so none of those is dropped by hand - the way 0086's own
-- section 3 does it. Junctions before their parents (the foreign keys point
-- that way), and lead_sub_statuses before lead_statuses for the same reason.
-- -----------------------------------------------------------------------------
drop table if exists public.program_campuses;
drop table if exists public.lead_status_campuses;
drop table if exists public.lead_sub_statuses;
drop table if exists public.programs;
drop table if exists public.lead_statuses;


-- -----------------------------------------------------------------------------
-- 4. Prove it went
--
-- Same array_append() discipline as the up file, for 0041 section 7's reason.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  foreach leftover in array array[
    'programs', 'program_campuses', 'lead_statuses',
    'lead_status_campuses', 'lead_sub_statuses'
  ] loop
    if to_regclass('public.' || leftover) is not null then
      problems := array_append(problems, format('public.%s still exists', leftover));
    end if;
  end loop;

  if to_regprocedure('public.set_program_campuses(uuid,boolean,uuid[])') is not null then
    problems := array_append(problems, 'set_program_campuses still exists');
  end if;

  if to_regprocedure('public.set_lead_status_campuses(uuid,boolean,uuid[])') is not null then
    problems := array_append(problems, 'set_lead_status_campuses still exists');
  end if;

  -- Nothing 0087 touched outside its own five tables, so nothing outside them
  -- should have moved. The two most load-bearing neighbours are checked rather
  -- than assumed - and this is exactly the check CASCADE would have defeated: a
  -- rollback that took institute_statuses' campus scoping with it would be
  -- silent until a rep's status picker emptied.
  if to_regclass('public.status_campuses') is null then
    problems := array_append(problems,
      'public.status_campuses is gone - 0087 never owned it and this rollback must not have touched it');
  end if;

  if to_regclass('public.purpose_campuses') is null then
    problems := array_append(problems,
      'public.purpose_campuses is gone - 0087 never owned it and this rollback must not have touched it');
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'institute_statuses_select'
       and polrelid = 'public.institute_statuses'::regclass
  ) then
    problems := array_append(problems,
      'institute_statuses_select is gone - section 2 dropped a policy it does not own');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0087 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0087 down applied cleanly: the student-lead config layer is gone and the visit and purpose vocabularies are untouched';
end $$;

commit;
