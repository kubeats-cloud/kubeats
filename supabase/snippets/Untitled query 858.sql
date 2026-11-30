create table if not exists public.target_statuses (
  name text primary key,

  constraint target_statuses_name_not_blank check (length(trim(name)) > 0)
);

comment on table public.target_statuses is
  'Admin-managed target-status names (Admin #8 / Rep #2). A vocabulary of its '
  'own - not institute_statuses, not a public.targets column. Read by anyone '
  'signed in; written only by an admin.';

alter table public.target_statuses enable row level security;

revoke all on public.target_statuses from authenticated;
revoke all on public.target_statuses from anon;
grant select, insert on public.target_statuses to authenticated;

drop policy if exists target_statuses_select on public.target_statuses;
create policy target_statuses_select on public.target_statuses
  for select to authenticated
  using (true);

drop policy if exists target_statuses_insert on public.target_statuses;
create policy target_statuses_insert on public.target_statuses
  for insert to authenticated
  with check (public.is_admin());

do $$
declare
  problems text[] := '{}';
  pol      record;
  n        integer;
begin
  if not exists (
    select 1 from information_schema.tables
     where table_schema = 'public' and table_name = 'target_statuses'
  ) then
    problems := array_append(problems, 'public.target_statuses is missing');
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'target_statuses'
       and column_name = 'name'
  ) then
    problems := array_append(problems, 'target_statuses.name is missing');
  end if;

  if not (select c2.relrowsecurity
            from pg_class c2 join pg_namespace n2 on n2.oid = c2.relnamespace
           where n2.nspname = 'public' and c2.relname = 'target_statuses') then
    problems := array_append(
      problems,
      'row level security is NOT enabled on target_statuses - every policy below is inert');
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'target_statuses_name_not_blank'
  ) then
    problems := array_append(problems, 'target_statuses_name_not_blank is missing');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.target_statuses'::regclass and contype = 'p'
  ) then
    problems := array_append(problems, 'target_statuses has no primary key - duplicates are not prevented');
  end if;

  n := 0;
  for pol in
    select policyname, cmd, qual, with_check
      from pg_policies
     where schemaname = 'public' and tablename = 'target_statuses'
  loop
    n := n + 1;
    if pol.cmd = 'SELECT' and (pol.qual is null or pol.qual <> 'true') then
      problems := array_append(problems, 'target_statuses_select is not open to every signed-in role');
    end if;
    if pol.cmd = 'INSERT' and (pol.with_check is null or pol.with_check not like '%is_admin%') then
      problems := array_append(problems, 'target_statuses_insert does not check is_admin()');
    end if;
  end loop;

  if n <> 2 then
    problems := array_append(problems, format(
      'expected 2 policies on target_statuses (select, insert), found %s', n));
  end if;

  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'target_statuses' and grantee = 'anon'
  ) then
    problems := array_append(problems, 'anon holds a grant on target_statuses');
  end if;

  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'target_statuses'
       and grantee = 'authenticated' and privilege_type in ('UPDATE', 'DELETE')
  ) then
    problems := array_append(
      problems,
      'authenticated holds UPDATE or DELETE on target_statuses - neither was asked for');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0045 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0045 applied: target_statuses is live, % policies, select-open and admin-insert-only.', n;
end $$;
