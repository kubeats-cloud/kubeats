-- =============================================================================
-- KUbeats - DOWN migration 0085
--
-- Removes public.last_lead_upload_at().
--
-- ⚠ IT DESTROYS NO DATA, which makes it the easy one in this directory. The
-- function owns no table, no column and no row: it is one STABLE select over
-- `public.leads`, and dropping it leaves that table and every policy on it
-- exactly as they were. Compare 0084's down, which drops the targets an admin
-- typed in by hand.
--
-- WHAT BREAKS IF THIS IS RUN WHILE THE CODE IS STILL DEPLOYED: the
-- Target-vs-Achievement report's "Latest leads upload" line, and only that
-- line. `getLastLeadUpload()` maps a failed RPC to null and the page renders an
-- em dash, so the screen stays up and the figures on it stay right - the
-- degraded answer is indistinguishable from a project with nothing uploaded
-- yet, which is why the function was worth adding and is also why losing it is
-- survivable. Nothing else in the app calls it.
--
-- So, unlike the migration's deploy order, this one genuinely is reversible in
-- either direction at any time.
-- =============================================================================

begin;

drop function if exists public.last_lead_upload_at();

-- array_append() rather than `||`, for the reason 0041 §7 gives: `||` on a
-- text[] with a bare literal raises 22P02 exactly when a check has something to
-- report, so the proof fails for the wrong reason at the worst moment.
do $$
declare
  problems text[] := '{}';
begin
  if to_regprocedure('public.last_lead_upload_at()') is not null then
    problems := array_append(problems, 'last_lead_upload_at still exists');
  end if;

  -- The table the function read must survive a rollback of the function.
  -- Named explicitly because this file is one somebody runs in a hurry, and a
  -- `drop ... cascade` typed here instead of the plain drop above would take
  -- public.leads' dependents with it.
  if to_regclass('public.leads') is null then
    problems := array_append(problems, 'public.leads was dropped - 0085 never owned it');
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_select'
  ) then
    problems := array_append(problems, 'leads_select was dropped - 0085 never owned it');
  end if;

  -- 0084's objects are a separate feature and must be standing either way.
  if to_regprocedure('public.lead_target_achievement(integer,uuid,uuid,uuid,text)') is null then
    problems := array_append(problems, 'lead_target_achievement is missing - 0085 never owned it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0085 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0085 rolled back cleanly: last_lead_upload_at() is gone; public.leads, leads_select and 0084 untouched';
end $$;

commit;
