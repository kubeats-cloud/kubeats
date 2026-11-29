-- =============================================================================
-- KUbeats - DOWN migration 0076
--
-- Reverses supabase/migrations/0076_target_status_delete.sql by removing the
-- admin DELETE policy and authenticated DELETE grant. It does not restore a
-- target status that was already deleted while 0076 was active.
--
-- NOT applied by walking migrations/: this file lives in rollbacks/ so a
-- forward apply cannot run it by accident.
-- =============================================================================

begin;

drop policy if exists target_statuses_delete on public.target_statuses;
revoke delete on public.target_statuses from authenticated;

-- Prove the table is back to the pre-0076 permission shape and the RESTRICT FK
-- protecting saved weekly values is still unchanged.
do $$
declare
  problems text[] := '{}';
begin
  if exists (
    select 1
      from pg_policy
     where polrelid = 'public.target_statuses'::regclass
       and polcmd = 'd'
  ) then
    problems := array_append(problems, 'a DELETE policy still exists on target_statuses');
  end if;

  if has_table_privilege('authenticated', 'public.target_statuses', 'DELETE') then
    problems := array_append(problems, 'authenticated still holds DELETE on target_statuses');
  end if;

  if has_table_privilege('anon', 'public.target_statuses', 'DELETE') then
    problems := array_append(problems, 'anon holds DELETE on target_statuses');
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'target_status_targets_status_fk'
       and conrelid = 'public.target_status_targets'::regclass
       and confrelid = 'public.target_statuses'::regclass
       and confdeltype = 'r'
  ) then
    problems := array_append(
      problems,
      'target_status_targets_status_fk is missing or no longer ON DELETE RESTRICT'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0076 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0076 down applied: target-status DELETE policy and authenticated DELETE '
    'grant are gone; anon has no DELETE; the saved-value RESTRICT FK remains.';
end $$;

commit;
