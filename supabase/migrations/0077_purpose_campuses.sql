-- =============================================================================
-- KUbeats - migration 0077: purposes may be global or available at campuses
--
-- Existing purposes remain global. Historical purpose reads stay unrestricted;
-- this table controls only which active purposes may be chosen for new work.
-- =============================================================================

begin;

alter table public.purposes
  add column if not exists is_global boolean not null default true;

comment on column public.purposes.is_global is
  'True means available at every campus and requires no purpose_campuses rows. '
  'False means available only at the one or more campuses assigned atomically '
  'through set_purpose_campuses().';

create table public.purpose_campuses (
  purpose_id uuid not null,
  campus_id uuid not null,
  created_at timestamptz not null default now(),

  constraint purpose_campuses_pkey primary key (purpose_id, campus_id),
  constraint purpose_campuses_purpose_fk
    foreign key (purpose_id) references public.purposes (id) on delete cascade,
  constraint purpose_campuses_campus_fk
    foreign key (campus_id) references public.campuses (id) on delete restrict
);

create index purpose_campuses_campus_idx
  on public.purpose_campuses (campus_id);

alter table public.purpose_campuses enable row level security;

revoke all on public.purpose_campuses from anon;
revoke all on public.purpose_campuses from authenticated;
grant select, insert, update, delete on public.purpose_campuses to authenticated;

create policy purpose_campuses_select on public.purpose_campuses
  for select to authenticated
  using (
    public.is_admin()
    or campus_id = public.my_campus()
    or exists (
      select 1
        from public.profiles r
       where r.campus_id = purpose_campuses.campus_id
         and public.supervises(r.id)
    )
  );

create policy purpose_campuses_insert on public.purpose_campuses
  for insert to authenticated
  with check (public.is_admin());

create policy purpose_campuses_update on public.purpose_campuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy purpose_campuses_delete on public.purpose_campuses
  for delete to authenticated
  using (public.is_admin());

create function public.set_purpose_campuses(
  p_purpose_id uuid,
  p_is_global boolean,
  p_campus_ids uuid[]
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_campus_ids uuid[];
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change purpose campuses.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_purpose_id is null or p_is_global is null then
    raise exception 'A purpose and availability mode are required.'
      using errcode = 'check_violation';
  end if;

  perform 1
    from public.purposes
   where id = p_purpose_id
   for update;
  if not found then
    raise exception 'That purpose does not exist.' using errcode = 'foreign_key_violation';
  end if;

  select coalesce(array_agg(distinct campus_id order by campus_id), '{}'::uuid[])
    into v_campus_ids
    from unnest(coalesce(p_campus_ids, '{}'::uuid[])) as requested(campus_id);

  if not p_is_global and cardinality(v_campus_ids) = 0 then
    raise exception 'Choose at least one campus, or choose All campuses.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
      from unnest(v_campus_ids) requested(campus_id)
     where requested.campus_id is null
        or not exists (
          select 1 from public.campuses c where c.id = requested.campus_id
        )
  ) then
    raise exception 'One or more selected campuses do not exist.'
      using errcode = 'foreign_key_violation';
  end if;

  delete from public.purpose_campuses where purpose_id = p_purpose_id;

  if p_is_global then
    update public.purposes set is_global = true where id = p_purpose_id;
  else
    insert into public.purpose_campuses (purpose_id, campus_id)
    select p_purpose_id, requested.campus_id
      from unnest(v_campus_ids) as requested(campus_id);

    update public.purposes set is_global = false where id = p_purpose_id;
  end if;
end;
$$;

revoke all on function public.set_purpose_campuses(uuid, boolean, uuid[]) from public;
revoke all on function public.set_purpose_campuses(uuid, boolean, uuid[]) from anon;
grant execute on function public.set_purpose_campuses(uuid, boolean, uuid[])
  to authenticated;

comment on function public.set_purpose_campuses(uuid, boolean, uuid[]) is
  'Admin-only atomic replacement of a purpose campus scope. Global removes all '
  'junction rows; non-global requires at least one existing campus.';

-- Structural proof. Behavioral RLS and RPC coverage lives in the integration
-- suite because it requires authenticated sessions with different roles.
do $$
declare
  problems text[] := '{}';
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'purposes'
       and column_name = 'is_global' and is_nullable = 'NO'
       and column_default = 'true'
  ) then
    problems := problems || 'purposes.is_global is missing, nullable, or not default true';
  end if;

  if exists (select 1 from public.purposes where not is_global) then
    problems := problems || 'an existing purpose was unexpectedly made non-global';
  end if;

  if exists (select 1 from public.purpose_campuses) then
    problems := problems || 'purpose_campuses was not empty on first application';
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'purposes_select'
       and polrelid = 'public.purposes'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) = 'true'
  ) then
    problems := problems || 'the existing unrestricted purposes_select policy changed or is missing';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.purpose_campuses'::regclass) then
    problems := problems || 'RLS is not enabled on purpose_campuses';
  end if;

  if (select count(*) from pg_policy where polrelid = 'public.purpose_campuses'::regclass) <> 4 then
    problems := problems || 'expected select/insert/update/delete purpose_campuses policies';
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'purpose_campuses_select'
       and polrelid = 'public.purpose_campuses'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
       and pg_get_expr(polqual, polrelid) like '%my_campus%'
       and pg_get_expr(polqual, polrelid) like '%supervises%'
  ) then
    problems := problems || 'purpose_campuses_select is missing a required visibility clause';
  end if;

  if (select count(*) from pg_policy
       where polrelid = 'public.purpose_campuses'::regclass
         and polcmd in ('a', 'w', 'd')
         and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) like '%is_admin%') <> 3 then
    problems := problems || 'purpose_campuses write policies are not all admin-gated';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'purpose_campuses_pkey'
       and conrelid = 'public.purpose_campuses'::regclass
       and contype = 'p'
       and pg_get_constraintdef(oid) = 'PRIMARY KEY (purpose_id, campus_id)'
  ) then
    problems := problems || 'purpose_campuses primary key is missing or has the wrong columns';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'purpose_campuses_purpose_fk'
       and conrelid = 'public.purpose_campuses'::regclass
       and confrelid = 'public.purposes'::regclass
       and confdeltype = 'c'
  ) then
    problems := problems || 'purpose FK is missing or not ON DELETE CASCADE';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'purpose_campuses_campus_fk'
       and conrelid = 'public.purpose_campuses'::regclass
       and confrelid = 'public.campuses'::regclass
       and confdeltype = 'r'
  ) then
    problems := problems || 'campus FK is missing or not ON DELETE RESTRICT';
  end if;

  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'purpose_campuses'
       and indexname = 'purpose_campuses_campus_idx'
  ) then
    problems := problems || 'purpose_campuses_campus_idx is missing';
  end if;

  if to_regprocedure('public.set_purpose_campuses(uuid,boolean,uuid[])') is null then
    problems := problems || 'set_purpose_campuses RPC is missing';
  end if;

  if exists (
    select 1 from pg_proc
     where oid = to_regprocedure('public.set_purpose_campuses(uuid,boolean,uuid[])')
       and prosecdef
  ) then
    problems := problems || 'set_purpose_campuses is SECURITY DEFINER, not INVOKER';
  end if;

  if has_table_privilege('anon', 'public.purpose_campuses', 'SELECT')
     or has_table_privilege('anon', 'public.purpose_campuses', 'INSERT')
     or has_table_privilege('anon', 'public.purpose_campuses', 'UPDATE')
     or has_table_privilege('anon', 'public.purpose_campuses', 'DELETE') then
    problems := problems || 'anon unexpectedly has purpose_campuses privileges';
  end if;

  if not has_table_privilege('authenticated', 'public.purpose_campuses', 'SELECT')
     or not has_table_privilege('authenticated', 'public.purpose_campuses', 'INSERT')
     or not has_table_privilege('authenticated', 'public.purpose_campuses', 'UPDATE')
     or not has_table_privilege('authenticated', 'public.purpose_campuses', 'DELETE') then
    problems := problems || 'authenticated is missing a required purpose_campuses table grant';
  end if;

  if has_function_privilege('anon', 'public.set_purpose_campuses(uuid,boolean,uuid[])', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.set_purpose_campuses(uuid,boolean,uuid[])', 'EXECUTE') then
    problems := problems || 'set_purpose_campuses execute grants are not anon-denied/authenticated-only';
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0077 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;
end $$;

commit;
