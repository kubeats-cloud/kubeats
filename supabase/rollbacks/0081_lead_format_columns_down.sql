-- =============================================================================
-- KUbeats - DOWN migration 0081
--
-- Reverses 0081 exactly: puts both functions back into their 0078 shapes and
-- then drops the eight Format columns from public.leads.
--
-- ⚠ THE ORDER IS FORCED AND IS THE OPPOSITE OF 0081's. The functions go FIRST,
-- the columns SECOND, and swapping the two halves is the one way to make this
-- file fail. `my_leads()` is `language sql` with a dollar-quoted body, so its
-- reads are re-parsed at call time and record no dependency - dropping the
-- columns first would therefore SUCCEED and leave a function standing that
-- selects `l.registration_date` from a table that no longer has it, failing at
-- the next call with "column l.registration_date does not exist". That is the
-- same trap 0078's own down-migration documents for `leads_report()`, pointing
-- the other way.
--
-- ⚠ WHAT IS LOST, AND IT IS REAL. `alter table ... drop column` destroys the
-- data in it. If the client has uploaded a file carrying the Format columns,
-- those eight values per lead are gone and are not recoverable from this
-- database. The snapshot itself loses nothing else - it is one spreadsheet, and
-- the spreadsheet still exists; re-apply 0081 and re-upload. Take a copy first
-- if there is any doubt:
--
--     copy (select id, source_name, name, registration_date, verification_status,
--                  form_initiated, application_id, counsellor_status,
--                  counsellor_name, exam_given, interview_given
--             from public.leads)
--       to stdout with csv header;
--
-- Nothing else is touched: `lead_sources`, `lead_source_reps`, the mapping an
-- admin built by hand, every policy, every grant and `leads_report()` all stand
-- exactly as they did. Unlike 0078's down-migration, this one drops no table.
--
-- ⚠ RUN THE CODE BACK FIRST, OR ACCEPT ONE BROKEN SCREEN. A build that expects
-- twenty columns from `my_leads()` and gets twelve does not error - the eight
-- missing keys read as `undefined`, which the mapper turns into null and the
-- two rep screens render as "—". An upload from such a build sends eight extra
-- JSON keys to a `replace_leads()` that no longer reads them, and they are
-- silently dropped. So the degraded state is "eight empty columns", not a
-- failure; reverting the deploy as well is tidier but is not urgent.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; the verification block at the foot refuses to leave
--   anything half-reversed.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. my_leads(), back to its twelve-column 0078 shape
--
-- DROP then CREATE, for the reason 0081 §3 gives in the other direction:
-- `create or replace function` cannot change a function's OUT parameters, and
-- narrowing a `returns table` is changing them. The drop takes the privileges
-- with it, so 0078's three grant statements are re-applied below - miss them
-- and every rep's Leads screen answers 42501 against a function that exists and
-- returns the right columns.
--
-- The body below is 0078 §6 character for character. It must stay that way: if
-- 0081 is ever re-applied after this, it starts from the shape 0078 installed.
-- -----------------------------------------------------------------------------
drop function if exists public.my_leads();

create function public.my_leads()
returns table (
  id               uuid,
  source_name      text,
  name             text,
  email            text,
  mobile           text,
  state            text,
  city             text,
  payment_status   text,
  admission_status text,
  programs         text,
  masked           boolean,
  uploaded_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    l.id,
    l.source_name,
    l.name,
    -- The mask, applied in the database. Never undone anywhere downstream.
    case when l.masked then null else l.email end  as email,
    case when l.masked then null else l.mobile end as mobile,
    l.state,
    l.city,
    l.payment_status,
    l.admission_status,
    l.programs,
    l.masked,
    l.uploaded_at
  from public.leads l
  where l.source_name is not null
    and exists (
      select 1
        from public.lead_source_reps m
       where m.source_name = l.source_name
         and m.rep_id = (select auth.uid())
    )
  order by l.name nulls last, l.id;
$$;

comment on function public.my_leads() is
  'The caller''s leads: rows whose source is mapped to them, with email and '
  'mobile returned NULL when that row was masked for this upload. The ONLY '
  'rep-facing read of public.leads - SECURITY DEFINER because leads_select '
  'matches no row for them, and because only a function can blank a COLUMN, '
  'which RLS cannot. Takes no parameters, so there is nothing to tamper with.';

revoke all on function public.my_leads() from public;
revoke all on function public.my_leads() from anon;
grant execute on function public.my_leads() to authenticated;


-- -----------------------------------------------------------------------------
-- 2. replace_leads(), back to its eleven-column 0078 body
--
-- CREATE OR REPLACE, which is valid and is the right tool: the signature and
-- the return type never moved in either direction, so the oid and the ACL are
-- kept and 0078's revokes and grant stay in force untouched.
--
-- ⚠ THE EIGHT KEYS MUST COME OUT OF THE INSERT, not merely out of the `parsed`
-- CTE. Leaving them named in the insert's column list after section 3 has
-- dropped the columns gives "column registration_date of relation leads does
-- not exist" on the next upload - which is the same failure the header warns
-- about for the function/column ordering, one level in.
--
-- Identical to 0078 §5, character for character, for the same reason section 1
-- is.
-- -----------------------------------------------------------------------------
create or replace function public.replace_leads(
  p_rows jsonb,
  p_masked_sources text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_masked      text[] := coalesce(p_masked_sources, '{}'::text[]);
  v_new_sources integer := 0;
  v_total       integer := 0;
  v_unassigned  integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can replace the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  lock table public.leads in exclusive mode;

  with parsed as (
    select distinct nullif(btrim(row_value ->> 'source_name'), '') as source_name
      from jsonb_array_elements(p_rows) as element(row_value)
  ),
  inserted as (
    insert into public.lead_sources (name)
    select source_name
      from parsed
     where source_name is not null
    on conflict (name) do nothing
    returning 1
  )
  select count(*) into v_new_sources from inserted;

  delete from public.leads where true;

  with parsed as (
    select
      nullif(btrim(row_value ->> 'source_name'), '')      as raw_source,
      nullif(btrim(row_value ->> 'name'), '')             as name,
      nullif(btrim(row_value ->> 'email'), '')            as email,
      nullif(btrim(row_value ->> 'mobile'), '')           as mobile,
      nullif(btrim(row_value ->> 'state'), '')            as state,
      nullif(btrim(row_value ->> 'city'), '')             as city,
      nullif(btrim(row_value ->> 'user_id'), '')          as user_id,
      nullif(btrim(row_value ->> 'payment_status'), '')   as payment_status,
      nullif(btrim(row_value ->> 'candidate_id'), '')     as candidate_id,
      nullif(btrim(row_value ->> 'programs'), '')         as programs,
      nullif(btrim(row_value ->> 'admission_status'), '') as admission_status
      from jsonb_array_elements(p_rows) as element(row_value)
  ),
  resolved as (
    select
      (select s.name from public.lead_sources s where s.name = p.raw_source)
        as source_name,
      p.*
      from parsed p
  ),
  written as (
    insert into public.leads (
      source_name, name, email, mobile, state, city,
      user_id, payment_status, candidate_id, programs, admission_status, masked
    )
    select
      r.source_name, r.name, r.email, r.mobile, r.state, r.city,
      r.user_id, r.payment_status, r.candidate_id, r.programs, r.admission_status,
      r.source_name is not null and r.source_name = any (v_masked)
      from resolved r
    returning source_name
  )
  select count(*), count(*) filter (where source_name is null)
    into v_total, v_unassigned
    from written;

  return jsonb_build_object(
    'total', v_total,
    'unassigned', v_unassigned,
    'new_sources', v_new_sources
  );
end;
$$;

comment on function public.replace_leads(jsonb, text[]) is
  'Admin-only atomic replacement of the whole leads snapshot. Adds any unknown '
  'SOU to lead_sources (never un-retiring one), deletes every lead, inserts the '
  'payload, and resolves a blank or unknown source to NULL (Unassigned). '
  'Returns {total, unassigned, new_sources}.';


-- -----------------------------------------------------------------------------
-- 3. The columns, last
--
-- Safe only because sections 1 and 2 have already stopped naming them. One
-- statement each with `if exists`, so a partially-applied 0081 can still be
-- reversed; no `cascade`, so anything this file does not know about that depends
-- on one of these columns - a view somebody added, an index, a constraint -
-- stops the rollback dead rather than being silently removed and reported as a
-- NOTICE nobody reads. That is the same stance 0078's down-migration takes
-- about `drop table ... cascade`, for the same reason.
-- -----------------------------------------------------------------------------
alter table public.leads drop column if exists registration_date;
alter table public.leads drop column if exists verification_status;
alter table public.leads drop column if exists form_initiated;
alter table public.leads drop column if exists application_id;
alter table public.leads drop column if exists counsellor_status;
alter table public.leads drop column if exists counsellor_name;
alter table public.leads drop column if exists exam_given;
alter table public.leads drop column if exists interview_given;


-- -----------------------------------------------------------------------------
-- 4. Prove the reversal is complete
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  col      text;
  added    text[] := array[
    'registration_date', 'verification_status', 'form_initiated',
    'application_id', 'counsellor_status', 'counsellor_name',
    'exam_given', 'interview_given'
  ]::text[];
  outs     text[];
begin
  -- 4a. The eight columns are gone from public.leads.
  foreach col in array added loop
    if exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = col
    ) then
      problems := array_append(problems, format('public.leads.%s is still there', col));
    end if;
  end loop;

  -- 4b. ⚠ AND 0078's OWN COLUMNS ARE STILL THERE. A rollback that over-reached
  --     and took one of the original eleven with it would be far worse than one
  --     that under-reached: the snapshot's data would be gone and nothing in
  --     0081 would restore it.
  foreach col in array array[
    'id', 'source_name', 'name', 'email', 'mobile', 'state', 'city', 'user_id',
    'payment_status', 'candidate_id', 'programs', 'admission_status',
    'masked', 'uploaded_at'
  ]::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = col
    ) then
      problems := array_append(problems, format(
        '0078''s public.leads.%s is gone - this rollback must only remove 0081''s eight', col));
    end if;
  end loop;

  /*
   * 4c. my_leads() is back to exactly twelve columns, none of them one of the
   *     eight, and is STILL DEFINER with its grants re-applied. Read off
   *     `proargnames` rather than the source text, for the reason 0081 §4c
   *     gives: the signature cannot be fooled by a column selected into the
   *     wrong slot.
   */
  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems, 'my_leads() is missing - the drop ran and the create did not');
  else
    select proargnames into outs
      from pg_proc where oid = to_regprocedure('public.my_leads()');

    if array_length(outs, 1) <> 12 then
      problems := array_append(problems, format(
        'my_leads() returns %s columns, expected 0078''s 12', array_length(outs, 1)));
    end if;

    foreach col in array added loop
      if col = any (outs) then
        problems := array_append(problems, format('my_leads() still returns %s', col));
      end if;
    end loop;

    foreach col in array array[
      'id', 'source_name', 'name', 'email', 'mobile', 'state', 'city',
      'payment_status', 'admission_status', 'programs', 'masked', 'uploaded_at'
    ]::text[] loop
      if not (col = any (outs)) then
        problems := array_append(problems, format(
          'my_leads() is missing 0078''s %s column', col));
      end if;
    end loop;

    if not (select prosecdef from pg_proc
             where oid = to_regprocedure('public.my_leads()')) then
      problems := array_append(problems,
        'my_leads() is SECURITY INVOKER, not DEFINER - it would return nothing to a rep');
    end if;

    if (select provolatile from pg_proc
         where oid = to_regprocedure('public.my_leads()')) <> 's' then
      problems := array_append(problems, 'my_leads() is not STABLE');
    end if;

    -- ⚠ LIKE 'search_path=%' AGAINST proconfig, never array containment: the
    -- GUC value is flattened and an empty search_path is stored as
    -- `search_path=""`. 0035 documents the trap; 0081 walked into it once.
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = to_regprocedure('public.my_leads()')
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'my_leads() has lost its empty search_path');
    end if;

    -- The grants the drop in section 1 took with it.
    if has_function_privilege('anon', 'public.my_leads()', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute my_leads()');
    end if;

    if not has_function_privilege('authenticated', 'public.my_leads()', 'EXECUTE') then
      problems := array_append(problems,
        'authenticated cannot execute my_leads() - section 1''s drop took the grant and it was not re-applied');
    end if;

    if (select proacl from pg_proc where oid = to_regprocedure('public.my_leads()')) is null then
      problems := array_append(problems,
        'my_leads() has a default ACL - execute is granted to PUBLIC unless it is revoked');
    elsif exists (
      select 1 from pg_proc p, aclexplode(p.proacl) a
       where p.oid = to_regprocedure('public.my_leads()')
         and a.grantee = 0
         and a.privilege_type = 'EXECUTE'
    ) then
      problems := array_append(problems, 'PUBLIC can execute my_leads()');
    end if;
  end if;

  /*
   * 4d. replace_leads() no longer names any of the eight. This is the one that
   *     would bite on the next UPLOAD rather than on the next read: a key left
   *     in the insert's column list after section 3 dropped the column gives
   *     "column registration_date of relation leads does not exist", and
   *     nothing before an actual upload would reveal it.
   */
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems, 'replace_leads(jsonb,text[]) is missing');
  else
    foreach col in array added loop
      if (select prosrc from pg_proc
           where oid = to_regprocedure('public.replace_leads(jsonb,text[])')) like '%' || col || '%' then
        problems := array_append(problems, format(
          'replace_leads still names %s - the next upload would fail on a dropped column', col));
      end if;
    end loop;

    if (select prosecdef from pg_proc
         where oid = to_regprocedure('public.replace_leads(jsonb,text[])')) then
      problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
    end if;

    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems,
        'replace_leads execute grants are not anon-denied/authenticated-only');
    end if;
  end if;

  -- 4e. Nothing this rollback had no business touching has moved: the tables,
  --     the four policies, RLS, the mapping and 0079's report.
  foreach col in array array['leads', 'lead_source_reps', 'lead_sources']::text[] loop
    if to_regclass('public.' || col) is null then
      problems := array_append(problems, format(
        'public.%s is gone - this rollback drops COLUMNS, never a table', col));
    end if;
  end loop;

  if (select count(*) from pg_policy where polrelid = 'public.leads'::regclass) <> 4 then
    problems := array_append(problems, 'public.leads no longer has exactly four policies');
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.leads'::regclass) then
    problems := array_append(problems, 'RLS is not enabled on public.leads');
  end if;

  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems, 'leads_report() is gone - this rollback must not touch it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0081 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0081 rolled back: the eight Format columns are dropped from public.leads, '
    'my_leads() is back to 0078''s twelve columns (still DEFINER, STABLE, '
    'search_path-empty, grants re-applied) and replace_leads() back to its '
    'eleven-column body; 0078''s own columns, the three tables, the four '
    'policies, RLS and leads_report() are untouched. Any Format-column VALUES '
    'that had been uploaded are gone and are not recoverable from this database.';
end $$;

commit;
