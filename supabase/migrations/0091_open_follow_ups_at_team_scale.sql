-- =============================================================================
-- KUbeats - migration 0091: audit_open_follow_ups at TEAM SCALE
--
-- WHAT THIS CHANGES
--
--   public.audit_open_follow_ups            rewritten. Same 18 columns, same
--                                           types, same order, same rows -
--                                           section 3 proves all four. Only
--                                           HOW it asks "is this institute
--                                           open" changes.
--   visits_institute_status_recent          index: the per-institute visit
--                                           probes the view makes.
--   follow_up_tasks_call_institute_recent   index: the same for logged calls.
--   institutes_registered_by_idx            index: the `owner` filter
--                                           (/team/[memberId], /pending?owner=).
--
-- NO DATA CHANGE. Nothing is inserted, updated or deleted, and no column, table
-- or policy is touched. One view definition and three indexes.
--
-- -----------------------------------------------------------------------------
-- WHY: /pending TIMED OUT FOR AN ADMIN, AND THE CAUSE WAS NOT THE ROW COUNT
-- -----------------------------------------------------------------------------
-- 0073's view asks each institute whether either of its two tracks is open by
-- calling `public.institute_status_is_open()` and `public.call_status_is_open()`.
-- Both are `language sql stable` with `set search_path = ''`, and a SQL function
-- carrying a SET clause CANNOT BE INLINED by the planner - that is a hard
-- restriction, not a cost decision. So each call is a real function invocation
-- that runs its own query against the vocabulary table, each of those applies
-- that table's RLS policy (campus-scoped since 0065/0086, so `my_campus()` or
-- `supervises()` runs too), and each `..._is_open()` first calls
-- `..._category()`, which is a second un-inlinable function.
--
-- The view makes SIX such calls per institute - three for each track: once in
-- the `is_open` output, twice in the governing-track CASE - and the attribution
-- lateral's union re-evaluates that CASE once per branch on top. Measured on a
-- seeded team-scale database (9600 institutes, 3030 of them open, 29k visits,
-- 9.6k follow-up tasks), as an admin, under the hosted `authenticated`
-- `statement_timeout = 8s`:
--
--   count:exact over the view      CANCELLED at 8.0s
--   the ordered 50-row page        CANCELLED at 8.0s
--
-- and the cancel landed inside `call_status_is_open` -> `call_status_category`
-- -> `my_campus`, which is the whole diagnosis in one stack. A rep was never
-- affected because RLS narrows `institutes` to one campus BEFORE the open test
-- runs, so a rep paid for a hundred rows where an admin paid for thousands.
--
-- THE SAME QUESTION, ASKED ONCE PER VOCABULARY INSTEAD OF ONCE PER ROW.
-- `institute_statuses.status` and `call_statuses.status` are UNIQUE - both are
-- foreign-key targets (0026, 0074), which is what makes this safe - so the two
-- vocabularies can simply be LEFT JOINED and the category read as a column.
-- Ten rows, hashed once. The three remaining readings of "is it open" are then
-- plain boolean comparisons. After the rewrite, same database, same admin:
--
--   count:exact over the view      749 ms   (was cancelled at 8000 ms)
--   the ordered 50-row page        723 ms   (was cancelled at 8000 ms)
--
-- ⚠ IT IS THE SAME QUESTION, AND THAT IS NOT AN ASSUMPTION. `coalesce(vs.category
-- = 'open', false)` and `coalesce(institute_status_is_open(i.status), false)`
-- agree on all three inputs that exist: an open status, a closed one, and no
-- status at all (both give false for null, which is why the coalesce is still
-- there - "no status yet" is not "closed", and 0010's comment says so). A status
-- the READER cannot see also behaves identically, because the function is NOT
-- security definer either (0070 says so deliberately) - it has always read that
-- table under the caller's RLS, exactly as this join does. Section 3 does not
-- take any of that on trust: it compares the view's `is_open` against the two
-- functions over every live institute and refuses to commit if one row differs.
--
-- THE FUNCTIONS ARE NOT TOUCHED AND NOT DEPRECATED. `institute_status_is_open()`
-- and `call_status_is_open()` remain the right way to ask this question about
-- ONE row - from a trigger, a policy, an RPC - and 0010's and 0070's reasoning
-- stands. What does not scale is asking it six times per row across a whole
-- team's registry, and only this view did that.
--
-- AND THE max() PROBES ARE NOW LAZY. The governing track only needs "which
-- event was more recent" when BOTH tracks are open or NEITHER is; in the two
-- single-open cases the answer is already decided. 0073 computed them with a
-- `cross join lateral` regardless, so every institute paid for two aggregate
-- probes. They now sit in the CASE's `else` arm as a subquery, which the
-- executor reaches only when the earlier arms do not match - measured at 93
-- executions out of 1012 open institutes on the smaller fixture.
--
-- -----------------------------------------------------------------------------
-- WHY THREE INDEXES, GIVEN THEY ARE NOT WHAT FIXED THIS
-- -----------------------------------------------------------------------------
-- Honestly: adding them ALONE moved nothing. Measured before the rewrite, the
-- admin count went 2793 ms -> 3062 ms and the page 2735 ms -> 2769 ms, i.e. noise
-- either way, because the lookups were never the bottleneck - the function calls
-- were. They are here because once the function calls are gone they are what the
-- remaining work consists of, and they do three things worth having:
--
--   * `visits_institute_status_recent` serves BOTH per-institute visit probes
--     with one index - the `max(created_at)` tiebreak and the attribution scan,
--     which matches on (institute_id, status_set_to) and wants the newest first.
--     0001's `visits_institute_id_idx` gave only the first column.
--   * `follow_up_tasks_call_institute_recent` turns the call probe into an INDEX
--     ONLY scan (Heap Fetches: 0), which is the one change here that reduces
--     I/O rather than CPU - it is the difference that grows on a cold cache,
--     and prod's cache is not this fixture's.
--   * `institutes_registered_by_idx` is for the `owner` filter, which had no
--     index at all: /team/[memberId] went 268 ms -> 29 ms with it.
--
-- Each is kept only because it was measured to be used: section 3 asserts they
-- exist, and the plans behind these numbers are in docs/pending-list-perf.md.
--
-- ORDER: APPLY AFTER 0073 (the view) and 0074 (the call_status FK). Section 0
-- refuses otherwise.
--
-- DEPLOY COUPLING: NONE, in either direction. The view's output is unchanged,
-- so the code that reads it does not care whether this has been applied; and
-- the code change that ships with it (/pending stops asking for an exact
-- team-wide count) is an independent improvement that needs nothing from here.
-- Apply it before the deploy, after it, or weeks later.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. RE-RUNNABLE: `create or replace view` and `create index if not exists`
--   are both idempotent, so a second run is a no-op rather than an error.
--   Section 3's full-table proof costs one pass over `institutes` plus the six
--   function calls per row this file exists to remove - a few seconds at team
--   scale, once.
--
-- DOWN
--   supabase/rollbacks/0091_open_follow_ups_at_team_scale_down.sql restores
--   0073's view verbatim and drops the three indexes. DATA-SAFE, and it brings
--   the timeout back with it - which is stated there.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0073 and 0074 first
--
-- The view has to exist to be replaced, and `call_statuses.status` has to be
-- the FK target 0074 made it, because section 2's left join relies on that
-- column being unique. Section 3 checks the uniqueness itself; this is the
-- cheap ordering check.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.audit_open_follow_ups') is null then
    raise exception
      '0091 needs 0073 first: public.audit_open_follow_ups does not exist';
  end if;
  if to_regclass('public.call_statuses') is null
     or to_regclass('public.institute_statuses') is null then
    raise exception
      '0091 needs 0010 and 0070 first: a status vocabulary table is missing';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The indexes
--
-- `if not exists` rather than a bare create, so re-running this file is a
-- no-op. All three are plain btrees and none is UNIQUE, so none of them can
-- refuse to build on existing data.
-- -----------------------------------------------------------------------------

-- Serves both per-institute visit probes: the `max(created_at)` tiebreak
-- (institute_id + status_set_to is not null) and the attribution scan
-- (institute_id + status_set_to = i.status, newest first).
create index if not exists visits_institute_status_recent
  on public.visits (institute_id, status_set_to, created_at desc)
  where status_set_to is not null;

-- The same two probes on the call track. The predicate repeats the view's own
-- filter so the index covers it exactly, which is what lets the probe be an
-- INDEX ONLY scan.
create index if not exists follow_up_tasks_call_institute_recent
  on public.follow_up_tasks (institute_id, status_set_to, reported_at desc)
  where kind = 'call' and status_set_to is not null and reported_at is not null;

-- `institutes.registered_by` is this view's `owner`, and /team/[memberId] and
-- /pending?owner= both filter on it. Partial because a registry row may have no
-- owner (0028 allows it) and "no owner" is never what is being asked for.
create index if not exists institutes_registered_by_idx
  on public.institutes (registered_by)
  where registered_by is not null;


-- -----------------------------------------------------------------------------
-- 2. The view
--
-- EVERY COLUMN KEEPS ITS NAME, TYPE, POSITION AND MEANING. This is a plain
-- `create or replace`, so Postgres itself refuses anything else. Against 0073
-- there are exactly two differences:
--
--   1. `vs` and `cs` are left-joined, and the two `track` booleans replace the
--      six `..._is_open()` calls. `institute_statuses.status` and
--      `call_statuses.status` are unique, so neither join can multiply a row -
--      section 3 asserts that rather than assuming it.
--   2. The two `max()` probes moved from an unconditional `cross join lateral`
--      into the governing CASE's `else` arm, where they are only reached when
--      both tracks are open or neither is.
--
-- The attribution lateral, the `where i.deleted_at is null`, the two `profiles`
-- joins and the tie-goes-to-the-visit-track rule are 0073's, unchanged. The
-- union's `where events.source = gov.source` still plans as a one-time filter
-- per branch; what changed is that the filter is now a text comparison instead
-- of four function calls.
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
  (track.visit_open or track.call_open) as is_open,
  i.status        as visit_status,
  i.call_status   as call_status
from public.institutes i
left join public.institute_statuses vs on vs.status = i.status
left join public.call_statuses cs on cs.status = i.call_status
cross join lateral (
  -- `coalesce(..., false)`, not a bare comparison: an institute with no status
  -- yet joins to nothing, and 0010 is explicit that "no status yet" is neither
  -- open nor closed. This is the same coalesce 0073 wrapped the functions in.
  select coalesce(vs.category = 'open', false) as visit_open,
         coalesce(cs.category = 'open', false) as call_open
) track
cross join lateral (
  select case
    when track.visit_open and not track.call_open then 'visit'
    when track.call_open and not track.visit_open then 'call'
    else (
      -- Both open, or neither: the later status-setting event governs, and a
      -- tie goes to the visit track (0073's behaviour, preserved). This arm is
      -- the only one that needs the probes, so it is the only one that pays
      -- for them.
      select case
        when lv.at is null then 'call'
        when lc.at is null then 'visit'
        when lv.at >= lc.at then 'visit'
        else 'call'
      end
      from (select max(v.created_at) as at
              from public.visits v
             where v.institute_id = i.id
               and v.status_set_to is not null) lv
      cross join (select max(t.reported_at) as at
              from public.follow_up_tasks t
             where t.institute_id = i.id
               and t.kind = 'call'
               and t.status_set_to is not null
               and t.reported_at is not null) lc
    )
  end as source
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

comment on view public.audit_open_follow_ups is
  'One row per institute, with is_open covering BOTH tracks and status_source '
  'naming the governing one. 0091 reads the open/closed category off the two '
  'vocabulary tables by join rather than through institute_status_is_open() / '
  'call_status_is_open(): identical answers, but asked once per vocabulary '
  'instead of six times per institute, which is what made an admin time out.';

grant select on public.audit_open_follow_ups to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Proof
--
-- The interesting assertion is 3d, which checks the REWRITE AGAINST THE
-- FUNCTIONS IT REPLACED over every live institute. Everything else here is the
-- usual shape check; that one is the reason to trust this file.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  definition text;
  wrong bigint;
  expected text[] := array[
    'institute_id','institute_name','city','status','owner','owner_name',
    'attribution_id','attribution_source','member','member_name','set_on',
    'follow_up_date','expected_date','notes','status_source','is_open',
    'visit_status','call_status'];
  found text[];
  idx text;
begin
  -- 3a. The view is still there, still security_invoker, still authenticated's
  --     to read and nobody else's. A DEFINER view here would read `institutes`
  --     with the owner's rights and hand every campus to every rep.
  if to_regclass('public.audit_open_follow_ups') is null then
    raise exception '0091 did not apply cleanly: audit_open_follow_ups is missing';
  end if;

  if not exists (
    select 1 from pg_class c
    cross join lateral unnest(coalesce(c.reloptions, '{}'::text[])) as o(opt)
    where c.oid = 'public.audit_open_follow_ups'::regclass
      and o.opt = 'security_invoker=true'
  ) then
    problems := array_append(problems,
      'audit_open_follow_ups is not security_invoker - it would read institutes with the owner''s rights and defeat campus scoping');
  end if;

  -- `authenticated` only, and deliberately NOT "and not anon". Supabase's
  -- default privileges grant every table in `public` to anon, authenticated
  -- and service_role, so `anon` holds a SELECT grant on `visits` too and
  -- asserting otherwise would refuse to apply on a correctly configured
  -- database. What stops anon is RLS: `institutes_select` and every policy
  -- this view reads through are `to authenticated`, so an anon caller gets
  -- zero rows from it - checked, not assumed. The anon-denial assertions
  -- elsewhere in this repo are about FUNCTIONS, whose default grant is to
  -- PUBLIC and which every migration therefore revokes by hand.
  if not has_table_privilege('authenticated', 'public.audit_open_follow_ups', 'SELECT') then
    problems := array_append(problems,
      'authenticated cannot select audit_open_follow_ups - /pending would answer nothing for everyone');
  end if;

  -- 3b. The 18 columns, by name and in order. Postgres enforces this for
  --     `create or replace view` already; asserted anyway so a future rewrite
  --     that drops the REPLACE and recreates the view cannot quietly reshape it
  --     under getOpenFollowUps(), which selects all eighteen by name.
  select array_agg(column_name::text order by ordinal_position) into found
  from information_schema.columns
  where table_schema = 'public' and table_name = 'audit_open_follow_ups';

  if found is distinct from expected then
    problems := array_append(problems, format(
      'audit_open_follow_ups columns changed: expected %s, found %s',
      array_to_string(expected, ','), array_to_string(found, ',')));
  end if;

  -- 3c. The two left joins are only safe because these are unique. Without
  --     the unique constraints a status shared by two catalogue rows would
  --     DUPLICATE every institute holding it, and the symptom would be a
  --     doubled Pending list rather than an error.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.institute_statuses'::regclass
      and contype in ('p','u')
      and conkey = array[(select attnum from pg_attribute
                          where attrelid = 'public.institute_statuses'::regclass
                            and attname = 'status')]
  ) then
    problems := array_append(problems,
      'institute_statuses.status is not unique - the vocabulary join could multiply institute rows');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.call_statuses'::regclass
      and contype in ('p','u')
      and conkey = array[(select attnum from pg_attribute
                          where attrelid = 'public.call_statuses'::regclass
                            and attname = 'status')]
  ) then
    problems := array_append(problems,
      'call_statuses.status is not unique - the vocabulary join could multiply institute rows');
  end if;

  -- 3d. THE ONE THAT MATTERS. `is_open` must still mean exactly what
  --     institute_status_is_open() or call_status_is_open() means, for every
  --     institute that exists. Run as the migrator, so RLS is not narrowing
  --     either side and the comparison covers the whole registry.
  --
  --     One row per institute on both sides, so a plain join on institute_id
  --     cannot miss one: the view's `where i.deleted_at is null` is repeated
  --     here rather than left out, or every soft-deleted institute would
  --     report as a disagreement.
  select count(*) into wrong
  from public.institutes i
  join public.audit_open_follow_ups a on a.institute_id = i.id
  where i.deleted_at is null
    and a.is_open is distinct from (
      coalesce(public.institute_status_is_open(i.status), false)
      or coalesce(public.call_status_is_open(i.call_status), false));

  if wrong > 0 then
    problems := array_append(problems, format(
      'the rewritten is_open disagrees with institute_status_is_open()/call_status_is_open() on %s institute(s) - the rewrite is NOT the same question',
      wrong));
  end if;

  -- And the same for the governing track, which is the other thing the rewrite
  -- restructured. `status` must still be the governing track's status, and when
  -- a row is open that status must be an OPEN one - the property 0073's header
  -- claims and the app's `.eq('is_open', true)` filter depends on.
  select count(*) into wrong
  from public.audit_open_follow_ups a
  where a.status is distinct from
    case a.status_source when 'call' then a.call_status else a.visit_status end;

  if wrong > 0 then
    problems := array_append(problems, format(
      'status no longer matches the track status_source names, on %s row(s)', wrong));
  end if;

  select count(*) into wrong
  from public.audit_open_follow_ups a
  where a.is_open
    and not coalesce(
      case a.status_source
        when 'call' then public.call_status_is_open(a.status)
        else public.institute_status_is_open(a.status)
      end, false);

  if wrong > 0 then
    problems := array_append(problems, format(
      'an open row reports a CLOSED governing status, on %s row(s) - the governing-track CASE is wrong', wrong));
  end if;

  -- 3e. The six per-row function calls are GONE from the definition. This is
  --     the regression guard: the view can be edited again without this file
  --     being read, and putting either name back into it is how the timeout
  --     returns. The functions themselves stay - they are correct for one row
  --     and used elsewhere - so the assertion is about this view only.
  select pg_get_viewdef('public.audit_open_follow_ups'::regclass) into definition;

  if position('institute_status_is_open' in definition) > 0
     or position('call_status_is_open' in definition) > 0 then
    problems := array_append(problems,
      'audit_open_follow_ups calls institute_status_is_open()/call_status_is_open() again - those cannot be inlined (they pin search_path), so this is six un-inlinable function calls per institute and the admin timeout is back');
  end if;

  if position('institute_statuses' in definition) = 0
     or position('call_statuses' in definition) = 0 then
    problems := array_append(problems,
      'audit_open_follow_ups no longer reads the vocabulary tables - it cannot be deciding open/closed from the managed categories');
  end if;

  -- 3f. The three indexes.
  foreach idx in array array[
    'visits_institute_status_recent',
    'follow_up_tasks_call_institute_recent',
    'institutes_registered_by_idx'] loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'i' and n.nspname = 'public' and c.relname = idx
    ) then
      problems := array_append(problems, format('index %s is missing', idx));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0091 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0091 applied cleanly: audit_open_follow_ups reads the open/closed category by join, is_open agrees with institute_status_is_open()/call_status_is_open() on every live institute, and the three probe indexes are in place';
end $$;

commit;
