-- =============================================================================
-- KUbeats - DOWN migration 0091
--
-- Puts 0073's view definition back verbatim and drops the three indexes.
--
-- DATA-SAFE. It reads nothing, writes nothing and deletes nothing: one view
-- definition is replaced and three indexes go. Every institute, visit,
-- follow-up task and status row is untouched, and no application column
-- changes, so the app cannot tell this ran by reading any row.
--
-- ⚠ WHAT ROLLING THIS BACK ACTUALLY COSTS, and it is the whole reason 0091
-- exists: /pending's open-institutes list TIMES OUT AGAIN FOR AN ADMIN. 0073's
-- view asks `institute_status_is_open()` and `call_status_is_open()` six times
-- per institute; neither can be inlined (both pin search_path), each runs its
-- own RLS-checked query against a vocabulary table, and at team scale that was
-- measured at 8.0 s per statement - cancelled by the hosted `authenticated`
-- statement_timeout, with the cancel landing inside `call_status_category`.
-- A rep is unaffected either way, because RLS narrows `institutes` to one
-- campus before the open test runs.
--
-- So roll the CODE back and leave this file alone unless the rewritten view
-- itself is the problem. The two are not coupled in either direction: the
-- view's output is identical, and the /pending change that shipped with 0091
-- (no exact team-wide count) works against either definition. If the LIST is
-- what is wrong, this file is the way back; if the count line or the paging is
-- what is wrong, this file will not help and will make the page slower.
--
-- WHAT THIS FILE DOES NOT DO: it does not touch
-- `institute_status_is_open()`, `call_status_is_open()`, either `..._category()`
-- function, either vocabulary table, or any policy. 0091 did not either.
--
-- DROP ORDER: the view first, then the indexes. Nothing requires that order -
-- an index is not a dependency of a view - but restoring the definition before
-- taking away what it was planned against keeps the window in which the slow
-- view runs without its indexes as short as a single transaction.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. 0073's view, verbatim
--
-- Copied from 0073 section 4 rather than paraphrased, so a diff between the two
-- files is empty. The four columns 0073 appended (status_source, is_open,
-- visit_status, call_status) are part of it: this rolls back 0091, not 0073.
-- -----------------------------------------------------------------------------
create or replace view public.audit_open_follow_ups with (security_invoker = true) as
select
  i.id            as institute_id,
  i.name          as institute_name,
  i.city,
  case gov.source when 'call' then i.call_status else i.status end as status,
  i.registered_by as owner,
  owner_profile.name as owner_name,
  a.id            as attribution_id,
  a.source        as attribution_source,
  a.member,
  actor.name      as member_name,
  a.date          as set_on,
  a.follow_up_date,
  a.expected_date,
  a.notes,
  gov.source      as status_source,
  (coalesce(public.institute_status_is_open(i.status), false)
   or coalesce(public.call_status_is_open(i.call_status), false)) as is_open,
  i.status        as visit_status,
  i.call_status   as call_status
from public.institutes i
cross join lateral (
  select case
    when coalesce(public.institute_status_is_open(i.status), false)
     and not coalesce(public.call_status_is_open(i.call_status), false) then 'visit'
    when coalesce(public.call_status_is_open(i.call_status), false)
     and not coalesce(public.institute_status_is_open(i.status), false) then 'call'
    when lv.at is null then 'call'
    when lc.at is null then 'visit'
    when lv.at >= lc.at then 'visit'
    else 'call'
  end as source
  from (select max(x.at) as at from (
          select v.created_at as at
            from public.visits v
           where v.institute_id = i.id and v.status_set_to is not null
        ) x) lv
  cross join (select max(y.at) as at from (
          select t.reported_at as at
            from public.follow_up_tasks t
           where t.institute_id = i.id and t.kind = 'call'
             and t.status_set_to is not null and t.reported_at is not null
        ) y) lc
) gov
left join lateral (
  select * from (
    select v.id, 'visit'::text as source, v.member,
           v.date, v.follow_up_date, v.expected_date, v.notes,
           v.created_at as at
      from public.visits v
     where v.institute_id = i.id and v.status_set_to = i.status
    union all
    select t.id, 'call'::text, t.member,
           (t.reported_at at time zone 'Asia/Kolkata')::date,
           t.follow_up_date, t.expected_date, t.call_notes,
           t.reported_at
      from public.follow_up_tasks t
     where t.institute_id = i.id and t.status_set_to = i.call_status
       and t.kind = 'call' and t.reported_at is not null
  ) events
  where events.source = gov.source
  order by events.at desc, events.id
  limit 1
) a on true
left join public.profiles owner_profile on owner_profile.id = i.registered_by
left join public.profiles actor on actor.id = a.member
where i.deleted_at is null;

-- 0091's comment described the rewrite, so it would be a lie on this
-- definition. Back to no comment, which is what 0073 left.
comment on view public.audit_open_follow_ups is null;

grant select on public.audit_open_follow_ups to authenticated;


-- -----------------------------------------------------------------------------
-- 2. The three indexes
--
-- `if exists`, so this file is re-runnable and so it does not fail on a
-- database where 0091's section 1 was the part that did not get applied.
--
-- ⚠ `visits_institute_id_idx` and `follow_up_tasks_by_institute` are NOT
-- dropped here and must not be: they are 0001's and 0038's, they predate this
-- work, and the restored view plans against them.
-- -----------------------------------------------------------------------------
drop index if exists public.visits_institute_status_recent;
drop index if exists public.follow_up_tasks_call_institute_recent;
drop index if exists public.institutes_registered_by_idx;


-- -----------------------------------------------------------------------------
-- 3. Proof that the rollback landed
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  definition text;
begin
  select pg_get_viewdef('public.audit_open_follow_ups'::regclass) into definition;

  -- 0073's view is the one that asks the functions per row. If those names are
  -- absent, this file did not replace anything.
  if position('institute_status_is_open' in definition) = 0
     or position('call_status_is_open' in definition) = 0 then
    problems := array_append(problems,
      'audit_open_follow_ups does not call the is_open functions - 0073''s definition is not what is installed');
  end if;

  if not exists (
    select 1 from pg_class c
    cross join lateral unnest(coalesce(c.reloptions, '{}'::text[])) as o(opt)
    where c.oid = 'public.audit_open_follow_ups'::regclass
      and o.opt = 'security_invoker=true'
  ) then
    problems := array_append(problems,
      'audit_open_follow_ups is not security_invoker - campus scoping would not apply inside it');
  end if;

  if (select count(*) from information_schema.columns
      where table_schema = 'public' and table_name = 'audit_open_follow_ups') <> 18 then
    problems := array_append(problems,
      'audit_open_follow_ups does not have 0073''s eighteen columns');
  end if;

  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'i' and n.nspname = 'public'
      and c.relname in ('visits_institute_status_recent',
                        'follow_up_tasks_call_institute_recent',
                        'institutes_registered_by_idx')
  ) then
    problems := array_append(problems, 'one of 0091''s three indexes is still present');
  end if;

  -- The two older indexes the restored view needs.
  if not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'i' and n.nspname = 'public'
      and c.relname = 'visits_institute_id_idx'
  ) then
    problems := array_append(problems,
      'visits_institute_id_idx is gone - 0001''s index was dropped, which this file must not do');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0091 rollback did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0091 rolled back: 0073''s view definition is restored and the three indexes are gone. /pending''s open list is slow for an admin again.';
end $$;

commit;
