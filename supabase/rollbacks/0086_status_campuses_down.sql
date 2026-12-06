-- =============================================================================
-- KUbeats - DOWN migration 0086
--
-- Returns visit statuses to 0065's ONE-campus-or-global rule: restores the
-- dormant institute_statuses.campus_id, puts institute_statuses_select and
-- status_fields_select back to the text 0065 and 0067 created, and drops the
-- junction, the RPC and is_global.
--
-- WHAT CANNOT SURVIVE THE NARROWING, stated out loud rather than quietly
-- picked. A status offered at THREE campuses has no single campus_id to go
-- back to. Two ways to resolve that and only one of them is safe:
--
--   * Pin it to one of the three. Two campuses whose reps have been using it
--     lose it from their picker with nothing on screen to say why, and an
--     institute already sitting at that status renders a badge the rep cannot
--     resolve.
--   * Return it to GLOBAL. It appears in two campuses' pickers that did not
--     ask for it - untidy, visible, and fixed by one tap on Settings.
--
-- So: exactly one campus is restored verbatim; more than one goes global and is
-- NAMED IN A NOTICE so an admin knows which rows to re-scope. Fail-permissive
-- here is the opposite of the UP migration's fail-closed, deliberately - this
-- is losing information, and losing it loudly in the direction that keeps
-- people working.
--
-- ORDER MATTERS TWICE, AND THE SECOND ONE IS NOT OPTIONAL:
--
--   1. The campus_id restore READS status_campuses, so it runs before the table
--      is dropped.
--   2. institute_statuses_select and status_fields_select both REFERENCE
--      status_campuses after 0086, and Postgres records that as a dependency -
--      `drop table` fails with "other objects depend on it" until both have
--      been put back on 0065's and 0067's campus_id text. So section 2 restores
--      them and section 3 does the dropping, never the other way round.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Put the scope back into the column, as far as a single column can hold it
--
-- Both statements are filtered. No unqualified UPDATE appears in this file.
-- -----------------------------------------------------------------------------
do $$
declare
  spread text;
begin
  select string_agg(s.status, ', ' order by s.status) into spread
    from public.institute_statuses s
   where not s.is_global
     and (select count(*) from public.status_campuses sc where sc.status = s.status) > 1;

  update public.institute_statuses s
     set campus_id = (
       select sc.campus_id from public.status_campuses sc where sc.status = s.status
     )
   where not s.is_global
     and (select count(*) from public.status_campuses sc where sc.status = s.status) = 1;

  if spread is not null then
    raise notice
      '0086 down: these status(es) were offered at more than one campus and are now GLOBAL again - re-scope them by hand: %',
      spread;
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Restore 0065's and 0067's visibility rules, verbatim
--
-- FIRST, because both currently reference status_campuses and the table cannot
-- be dropped while they do.
-- -----------------------------------------------------------------------------
drop policy if exists institute_statuses_select on public.institute_statuses;
create policy institute_statuses_select on public.institute_statuses
  for select to authenticated
  using (
    campus_id is null
    or public.is_admin()
    or campus_id = public.my_campus()
    or exists (
      select 1
      from public.profiles r
      where r.campus_id = institute_statuses.campus_id
        and public.supervises(r.id)
    )
  );

drop policy if exists status_fields_select on public.status_fields;
create policy status_fields_select on public.status_fields
  for select to authenticated
  using (
    exists (
      select 1
      from public.institute_statuses s
      where s.status = status_fields.status
        and (
          s.campus_id is null
          or public.is_admin()
          or s.campus_id = public.my_campus()
          or exists (
            select 1
            from public.profiles r
            where r.campus_id = s.campus_id
              and public.supervises(r.id)
          )
        )
    )
  );


-- -----------------------------------------------------------------------------
-- 3. Drop the junction's own policies, then the RPC and the table
-- -----------------------------------------------------------------------------
drop policy if exists status_campuses_select on public.status_campuses;
drop policy if exists status_campuses_insert on public.status_campuses;
drop policy if exists status_campuses_update on public.status_campuses;
drop policy if exists status_campuses_delete on public.status_campuses;

drop function if exists public.set_status_campuses(text, boolean, uuid[]);
drop table if exists public.status_campuses;


-- -----------------------------------------------------------------------------
-- 4. And the flag, which nothing references any more
-- -----------------------------------------------------------------------------
alter table public.institute_statuses drop column if exists is_global;

comment on column public.institute_statuses.campus_id is
  'NULL = visible to every campus (every status seeded or added before 0065, '
  'and the default for a new one until an admin says otherwise). Set = visible '
  'only to that campus, its admins, and any team lead who supervises a rep '
  'there - see institute_statuses_select. The PRIMARY KEY is still the bare '
  'status name, so a status name stays globally unique even once campus-scoped: '
  'two campuses cannot each own a different status under the same name.';


-- -----------------------------------------------------------------------------
-- 5. Prove the rollback landed
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  qual     text;
begin
  if to_regprocedure('public.set_status_campuses(text,boolean,uuid[])') is not null then
    problems := array_append(problems, 'set_status_campuses still exists');
  end if;

  if to_regclass('public.status_campuses') is not null then
    problems := array_append(problems, 'status_campuses still exists');
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'institute_statuses'
       and column_name = 'is_global'
  ) then
    problems := array_append(problems, 'institute_statuses.is_global still exists');
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'institute_statuses'
       and column_name = 'campus_id'
  ) then
    problems := array_append(problems,
      'institute_statuses.campus_id is gone - 0086 never dropped it and the restored policy needs it');
  end if;

  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'institute_statuses_select'
     and polrelid = 'public.institute_statuses'::regclass;
  if qual is null then
    problems := array_append(problems, 'institute_statuses_select is missing');
  elsif position('campus_id IS NULL' in qual) = 0 or position('status_campuses' in qual) > 0 then
    problems := array_append(problems,
      'institute_statuses_select was not restored to 0065''s campus_id rule');
  end if;

  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'status_fields_select'
     and polrelid = 'public.status_fields'::regclass;
  if qual is null then
    problems := array_append(problems, 'status_fields_select is missing');
  elsif position('campus_id IS NULL' in qual) = 0 or position('status_campuses' in qual) > 0 then
    problems := array_append(problems,
      'status_fields_select was not restored to 0067''s campus_id rule');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0086 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0086 down applied cleanly: statuses are back on 0065''s single campus_id rule';
end $$;

commit;
