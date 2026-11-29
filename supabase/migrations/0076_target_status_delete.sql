-- =============================================================================
-- KUbeats - migration 0076: admins may delete an unused target status
--
-- A target status with saved weekly values is still protected by
-- target_status_targets_status_fk ON DELETE RESTRICT (0075). This migration
-- opens only the permission path: authenticated receives DELETE, and RLS lets
-- that verb through only when public.is_admin() is true.
--
-- No saved target value is deleted or changed here.
-- =============================================================================

begin;

grant delete on public.target_statuses to authenticated;

drop policy if exists target_statuses_delete on public.target_statuses;
create policy target_statuses_delete on public.target_statuses
  for delete to authenticated
  using (public.is_admin());

-- Prove the permission is narrow and the saved-value guard is unchanged.
do $$
declare
  problems text[] := '{}';
  delete_policy_count integer;
begin
  select count(*) into delete_policy_count
    from pg_policy
   where polrelid = 'public.target_statuses'::regclass
     and polcmd = 'd';

  if delete_policy_count <> 1 then
    problems := array_append(problems, format(
      'expected exactly one DELETE policy on target_statuses, found %s',
      delete_policy_count
    ));
  end if;

  if not exists (
    select 1
      from pg_policy
     where polname = 'target_statuses_delete'
       and polrelid = 'public.target_statuses'::regclass
       and polcmd = 'd'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
       and polroles = array[(select oid from pg_roles where rolname = 'authenticated')]
  ) then
    problems := array_append(
      problems,
      'target_statuses_delete is missing, is not authenticated-only, or is not gated by is_admin()'
    );
  end if;

  if not has_table_privilege('authenticated', 'public.target_statuses', 'DELETE') then
    problems := array_append(problems, 'authenticated has no DELETE grant on target_statuses');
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
    raise exception '0076 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0076 applied: authenticated has DELETE, target_statuses_delete is the one '
    'DELETE policy and is admin-gated, anon has no DELETE, and saved weekly '
    'values remain protected by target_status_targets_status_fk ON DELETE RESTRICT.';
end $$;

commit;
