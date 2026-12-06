-- =============================================================================
-- KUbeats - DOWN migration 0084
--
-- Removes the annual rep x programme lead targets and both of their RPCs.
--
-- ⚠ IT DROPS THE TABLE, SO IT DROPS THE TARGETS. Unlike most rollbacks in this
-- directory, this one destroys data an admin entered by hand: every
-- (rep, admission year, programme) commitment goes with the table. There is no
-- other copy - the target Excel the numbers came from lives on the admin's own
-- machine and is never uploaded (the parser runs in the browser; see
-- `src/lib/validation/lead-target.ts`). Take a dump of
-- `public.lead_program_targets` before running this if the rows matter.
--
-- Nothing else is affected. `public.leads`, `public.lead_sources` and
-- `public.lead_source_reps` are only ever READ by 0084 and are not referenced
-- here; `public.targets` and `public.target_status_targets` - the WEEKLY target
-- module - were never touched by 0084 at all and the proof block re-asserts
-- that `public.targets` is still standing.
--
-- Functions first, then the trigger function, then the table. The trigger
-- itself goes with the table; `set_lead_program_target_updated_at()` does not,
-- which is why it is dropped by name.
-- =============================================================================

begin;

drop function if exists public.lead_target_achievement(integer, uuid, uuid, uuid, text);
drop function if exists public.save_lead_program_targets(jsonb);
drop table if exists public.lead_program_targets;
drop function if exists public.set_lead_program_target_updated_at();

-- array_append() rather than `||`, for the reason 0041 §7 gives: `||` on a
-- text[] with a bare literal raises 22P02 exactly when a check has something to
-- report, so the proof fails for the wrong reason at the worst moment.
do $$
declare
  problems text[] := '{}';
begin
  if to_regprocedure('public.lead_target_achievement(integer,uuid,uuid,uuid,text)') is not null then
    problems := array_append(problems, 'lead_target_achievement still exists');
  end if;

  if to_regprocedure('public.save_lead_program_targets(jsonb)') is not null then
    problems := array_append(problems, 'save_lead_program_targets still exists');
  end if;

  if to_regclass('public.lead_program_targets') is not null then
    problems := array_append(problems, 'lead_program_targets still exists');
  end if;

  if to_regprocedure('public.set_lead_program_target_updated_at()') is not null then
    problems := array_append(problems, 'set_lead_program_target_updated_at still exists');
  end if;

  -- The weekly target module must survive a rollback of the annual one. Named
  -- explicitly because the two features' names are one word apart and this is
  -- the file somebody runs in a hurry.
  if to_regclass('public.targets') is null then
    problems := array_append(problems, 'public.targets was dropped - 0084 never owned it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0084 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0084 rolled back cleanly: lead_program_targets and both RPCs are gone; public.targets untouched';
end $$;

commit;
