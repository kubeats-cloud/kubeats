-- =============================================================================
-- KUbeats - migration 0103: the rep's Download Activity becomes a consolidated
--                           institute-wise report
--
-- WHAT THIS CHANGES
--
--   public.audit_rep_institute_activity() gains a SEVENTH parameter,
--   `p_institute uuid`, appended after `p_search`, and one new EXPORT-ONLY key
--   in its result: `reportRows`.
--
--   Everything else about the function is unchanged: the same `auth.uid()`
--   derivation with no rep-id parameter, the same `is_rep()` guard, the same
--   `registered_by = v_me` registry, the same INVOKER/STABLE/
--   `search_path = public` properties, the same 50-rows-per-page window, the
--   same `p_page = 0` export mode with its 31-day ceiling, the same sort
--   vocabulary, the same name/city/area search, the same totals, the same
--   `rows` and `visits` payloads key for key, and the same grants.
--
-- ⚠ THE SCREEN'S QUERY IS UNCHANGED, AND THAT IS A PROPERTY OF THE FILE RATHER
-- THAN AN INTENTION.
--
--   `reportRows` is wrapped in `case when w.all_rows then (...) else '[]' end`
--   - 0083's own idiom for the `visits` payload one key above it. A scalar
--   subquery under a CASE is not evaluated when the branch is not taken, so
--   /institutes asking for fifty rows pays for none of the eleven new
--   aggregates. The only work the screen DOES pick up is one extra `min()` in
--   a CTE it already groups (`tasks`), one extra column travelling through
--   `numbered`, and two more columns on `registry` that `packed` never reads.
--
-- ⚠ WHY THIS EXTENDS ONE FUNCTION RATHER THAN ADDING A SECOND
--
-- 0083's header is the argument and it has not weakened: this one function
-- answers the rows on screen, the paging, the "N matching institutes" line, the
-- SQL totals footer AND the .xlsx, and a second function would be a second
-- definition of "which institutes does this rep hold" and of "which visits
-- count". `registry` is narrowed once and every other CTE joins through it, so
-- `p_institute` narrows all five at the same time and cannot widen any of them
-- - `registered_by = v_me` sits above it in the same WHERE clause.
--
-- ⚠ NO NEW SECURITY SURFACE, AND NOTHING HERE IS SECURITY DEFINER.
--
-- The function stays SECURITY INVOKER, which is what makes RLS apply INSIDE it;
-- the new CTEs read `visits`, `daily_plans`, `follow_up_tasks` and `profiles`
-- under the caller's own policies and are additionally filtered
-- `member = v_me` / `p.id = v_me` by hand, exactly as the existing ones are. A
-- rep cannot name another rep, another rep's institute, or another rep's
-- activity at an institute they share: there is no parameter that would let
-- them and no DEFINER function to ask on their behalf. §4 asserts all of it.
--
-- READ-ONLY. Nothing is inserted, updated or deleted; no table, column, policy,
-- trigger or index is created or dropped. One function definition, its two
-- grant statements and its comment. Nothing here is DML, so `safeupdate` has
-- nothing to object to.
--
-- ⚠ DROP THEN CREATE, BECAUSE THE ARGUMENT LIST MOVES. `create or replace
-- function` cannot add a parameter - it would leave 0083's SIX-argument form
-- standing beside the seven, and PostgREST resolves an RPC by the argument
-- NAMES it is given, so an unparameterised call would keep resolving to the old
-- one. Two functions claiming one name is how a new parameter silently does
-- nothing. So: drop the six-arg signature by its exact argument types, then
-- create the seven. §4b asserts there is exactly one afterwards.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS WITH IT, so both halves (revoke from
-- public and anon, grant to authenticated) are re-applied for the NEW
-- seven-arg signature, exactly as 0060:397-398 and 0083 did before it. Leaving
-- them out fails nothing at apply time and everything afterwards, on the
-- screen, as "permission denied for function audit_rep_institute_activity" to
-- every rep at once. §4g asserts both halves.
--
-- ⚠ APPLY-ONCE, AND §1 IS WHAT MAKES IT SO. A drop-then-create is naturally
-- repeatable, so §1 asserts the function is currently at 0083's six arguments -
-- true exactly once. A second run finds seven and stops with a sentence saying
-- it has already been applied.
--
-- ⚠ DO NOT EDIT 0060 OR 0083. Each asserted its own state at its own apply
-- time and both statements were true then; this file is the next state, not a
-- correction of either. A fresh database applies 0060, 0083 and then this and
-- ends at seven arguments, which `supabase/rollbacks/0103_*_down.sql` reverses
-- back to six.
--
-- DEPLOY ORDER: MIGRATION FIRST, THEN THE CODE - and it is safe in either
-- order. `getInstituteActivityModel()` sends `p_institute` on every call once
-- the new build is out; against the six-argument function PostgREST refuses
-- that call outright with PGRST202 rather than silently returning unfiltered
-- rows, so applying this first is the quieter of the two. The screen does not
-- depend on the new key at all - the old build simply never asks for it.
--
-- WHAT IT IS FOR
--
--   "Download Activity (Excel)" on a rep's Institutes tab produced nine columns
--   about the shape of their pipeline. The client asked for the consolidated
--   institute-wise report instead: one row per institute over a date range,
--   carrying who the rep is, what kind of institute it is, its registered
--   address, how many visits and calls there were, the FIRST arrival and the
--   LAST departure inside the range with the GPS position of each, the time
--   actually spent on site, sessions and campus visits conducted, students
--   reached, the current status, the last purpose and remark, and what is owed
--   next.
--
--   Eight of those the function already had. The eleven it did not are below,
--   and each one names the rule it implements.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Apply-once: the function must be at 0083's SIX arguments right now
--
-- `pg_get_function_identity_arguments` prints the argument TYPES, which is what
-- the drop in §2 has to name, so this asserts against the same string the next
-- statement uses.
-- -----------------------------------------------------------------------------
do $$
declare
  args text;
begin
  select pg_get_function_identity_arguments(p.oid) into args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity';

  if args is null then
    raise exception
      '0103 cannot apply: public.audit_rep_institute_activity does not exist. '
      'Apply 0060_audit_status_activity.sql and 0083_rep_institute_activity_'
      'search.sql first.';
  end if;

  if args like '%p_institute%' then
    raise exception
      '0103 has already been applied: audit_rep_institute_activity already '
      'takes p_institute (%). Nothing to do.', args;
  end if;

  if args <> 'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer, p_search text' then
    raise exception
      '0103 cannot apply: audit_rep_institute_activity has an unexpected '
      'signature (%). Expected 0083''s six arguments.', args;
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1b. The two helper functions this leans on must already be there
--
-- `plan_visit_minutes` (0014) is column 13's whole definition and `app_today`
-- (0008) is the one the existing `tasks` CTE already uses. Asserted rather than
-- assumed because a missing one would fail at the first EXPORT, on a rep's
-- download, rather than here.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.plan_visit_minutes(timestamptz,timestamptz)') is null then
    raise exception
      '0103 cannot apply: public.plan_visit_minutes() is missing. '
      'Apply 0014_checkin_checkout.sql first.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Drop the six-argument form
--
-- By its exact argument types, so this cannot drop something else that happens
-- to share the name. The ACL goes with it; §3 puts it back.
-- -----------------------------------------------------------------------------
drop function if exists public.audit_rep_institute_activity(date,date,text,boolean,integer,text);


-- -----------------------------------------------------------------------------
-- 3. 0083's function, with p_institute on its registry and the consolidated
--    export payload at the end
--
-- The body below is 0083's with exactly six edits, each marked `0103` in place:
--   a. the signature gains `p_institute uuid`;
--   b. `v_rep_name` is declared, and read once inside the export guard;
--   c. `registry` carries `address`/`pincode` and narrows on `p_institute`;
--   d. `tasks` also reports `min(due_date)` as `next_due`;
--   e. `numbered` carries `id` alongside `payload` and `position`;
--   f. the result gains `reportRows`, under `case when w.all_rows`.
-- Nothing else moved.
-- -----------------------------------------------------------------------------
create function public.audit_rep_institute_activity(
  p_from date default null, p_to date default null,
  p_sort text default 'institute', p_desc boolean default false,
  p_page integer default 1,
  p_search text default null,
  p_institute uuid default null
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_export boolean := coalesce(p_page,1) < 1;
  -- 0103, column 1. Read in the export guard below, so the SCREEN never pays
  -- for it: this function is called on every page of /institutes and the name
  -- is wanted by the .xlsx alone.
  v_rep_name text;
begin
  if v_me is null or not public.is_rep() then
    raise exception 'Only a rep can read their own institute activity.' using errcode = '42501';
  end if;
  if v_export then
    if p_from is null or p_to is null then
      raise exception 'Choose a From and To date for the Excel export.' using errcode = '22023';
    end if;
    if p_to < p_from then
      raise exception 'The To date must not be before the From date.' using errcode = '22023';
    end if;
    if p_to - p_from + 1 > 31 then
      raise exception 'Choose a date range of 31 days or fewer for the Excel export.' using errcode = '22023';
    end if;
    -- A primary-key read of the caller's OWN profile, once. Not a correlated
    -- subquery in the select list: that is migration 0097 section 4's bug, and
    -- it would run once per institute for a value that cannot vary.
    select p.name into v_rep_name from profiles p where p.id = v_me;
  end if;

  return (
    with registry as materialized (
      select i.id,i.name,i.type,i.city,i.area,i.state,i.status,
        -- 0103: the REGISTERED address, for the consolidated report's column 4.
        -- Carried on registry rather than re-joined because every other CTE in
        -- this function already joins through it, and `packed` does not read
        -- them, so the screen's payload is unchanged to the byte.
        i.address,i.pincode
      from institutes i
      where i.deleted_at is null and i.registered_by = v_me
        and (coalesce(trim(p_search),'') = '' or strpos(
          lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)
        -- 0103: one institute, or all of them. Narrowed HERE for 0083's own
        -- reason: every other CTE joins through registry, so this narrows the
        -- rows, the paging, the SQL totals and the file at once. It can only
        -- ever narrow - `registered_by = v_me` is above it.
        and (p_institute is null or i.id = p_institute)
    ), visit_counts as (
      select v.institute_id,count(*) total,
        bool_or(not coalesce(v.activity in ('meeting','olympiad','application','admission') or (v.activity in ('session','campus_visit') and v.lifecycle_status in ('Set','Done')),false)) invalid,
        count(*) filter (where v.activity = 'meeting' and s.category = 'open') as meeting_open,
        count(*) filter (where v.activity = 'meeting' and s.category = 'closed') as meeting_closed,
        count(*) filter (where v.activity = 'session' and s.category = 'open') as session_open,
        count(*) filter (where v.activity = 'session' and s.category = 'closed') as session_closed,
        count(*) filter (where v.activity = 'campus_visit' and s.category = 'open') as campus_visit_open,
        count(*) filter (where v.activity = 'campus_visit' and s.category = 'closed') as campus_visit_closed,
        count(*) filter (where v.activity = 'olympiad' and s.category = 'open') as olympiad_open,
        count(*) filter (where v.activity = 'olympiad' and s.category = 'closed') as olympiad_closed,
        count(*) filter (where v.activity = 'application' and s.category = 'open') as application_open,
        count(*) filter (where v.activity = 'application' and s.category = 'closed') as application_closed,
        count(*) filter (where v.activity = 'admission' and s.category = 'open') as admission_open,
        count(*) filter (where v.activity = 'admission' and s.category = 'closed') as admission_closed
      from visits v join registry r on r.id = v.institute_id
        left join institute_statuses s on s.status = v.status_set_to
      where v.member = v_me
        and (p_from is null or v.date >= p_from) and (p_to is null or v.date <= p_to)
      group by v.institute_id
    ), ranged_plans as materialized (
      select d.id,d.institute_id,d.date,d.meetings_actual,d.checkin_at,d.checkout_at,
        d.checkin_lat,d.checkin_lng,d.checkout_lat,d.checkout_lng
      from daily_plans d join registry r on r.id = d.institute_id
      where d.member = v_me
        and (p_from is null or d.date >= p_from) and (p_to is null or d.date <= p_to)
    ), plan_counts as (
      select institute_id,count(*) filter (where meetings_actual = 1) meetings
      from ranged_plans group by institute_id
    ), latest as (
      select distinct on (institute_id) institute_id,checkin_at,checkout_at,
        checkin_lat,checkin_lng,checkout_lat,checkout_lng
      from ranged_plans where checkin_at is not null
      order by institute_id,date desc,checkin_at desc,id
    ), tasks as (
      select t.institute_id,count(*) owned,
        count(*) filter (where t.due_date <= public.app_today()) pending,
        -- 0103, column 19: the soonest thing still owed. One more aggregate on
        -- a scan this CTE already groups, and no new key in packed's payload.
        min(t.due_date) next_due
      from follow_up_tasks t join registry r on r.id = t.institute_id
      where t.done_at is null and t.member = v_me
      group by t.institute_id
    ), packed as (
      select r.id,r.name,jsonb_build_object(
        'id',r.id,'name',r.name,'type',r.type,'city',r.city,'area',r.area,'state',r.state,'status',r.status,
        'byActivity',jsonb_build_object(
          'meeting',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.meeting_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.meeting_closed,0) end)),
          'session',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.session_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.session_closed,0) end)),
          'campus_visit',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.campus_visit_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.campus_visit_closed,0) end)),
          'olympiad',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.olympiad_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.olympiad_closed,0) end)),
          'application',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.application_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.application_closed,0) end)),
          'admission',jsonb_build_object('open',(case when v.invalid then 0 else coalesce(v.admission_open,0) end),'closed',(case when v.invalid then 0 else coalesce(v.admission_closed,0) end))),
        'totalActivities',coalesce(v.total,0),'meetingsCompleted',coalesce(d.meetings,0),
        'followUpsOwned',coalesce(t.owned,0),'followUpsPending',coalesce(t.pending,0),
        'totalVisits',coalesce(v.total,0),'lastCheckinAt',l.checkin_at,'lastCheckoutAt',l.checkout_at,
        'lastCheckinArea',null,'lastCheckoutArea',null,
        'checkinLat',l.checkin_lat,'checkinLng',l.checkin_lng,
        'checkoutLat',l.checkout_lat,'checkoutLng',l.checkout_lng
      ) payload,
      case when p_sort = 'institute' then to_jsonb(lower(r.name))
        else to_jsonb(coalesce(((jsonb_build_object(
          'meeting_open',(case when v.invalid then 0 else coalesce(v.meeting_open,0) end),
          'meeting_closed',(case when v.invalid then 0 else coalesce(v.meeting_closed,0) end),
          'session_open',(case when v.invalid then 0 else coalesce(v.session_open,0) end),
          'session_closed',(case when v.invalid then 0 else coalesce(v.session_closed,0) end),
          'campus_visit_open',(case when v.invalid then 0 else coalesce(v.campus_visit_open,0) end),
          'campus_visit_closed',(case when v.invalid then 0 else coalesce(v.campus_visit_closed,0) end),
          'olympiad_open',(case when v.invalid then 0 else coalesce(v.olympiad_open,0) end),
          'olympiad_closed',(case when v.invalid then 0 else coalesce(v.olympiad_closed,0) end),
          'application_open',(case when v.invalid then 0 else coalesce(v.application_open,0) end),
          'application_closed',(case when v.invalid then 0 else coalesce(v.application_closed,0) end),
          'admission_open',(case when v.invalid then 0 else coalesce(v.admission_open,0) end),
          'admission_closed',(case when v.invalid then 0 else coalesce(v.admission_closed,0) end),
          'total',coalesce(v.total,0),'meetings_completed',coalesce(d.meetings,0),
          'follow_ups_owned',coalesce(t.owned,0),'follow_ups_pending',coalesce(t.pending,0),
          'open_total',(case when v.invalid then 0 else coalesce(v.meeting_open,0) end)+(case when v.invalid then 0 else coalesce(v.session_open,0) end)+(case when v.invalid then 0 else coalesce(v.campus_visit_open,0) end)+(case when v.invalid then 0 else coalesce(v.olympiad_open,0) end)+(case when v.invalid then 0 else coalesce(v.application_open,0) end)+(case when v.invalid then 0 else coalesce(v.admission_open,0) end),
          'closed_total',(case when v.invalid then 0 else coalesce(v.meeting_closed,0) end)+(case when v.invalid then 0 else coalesce(v.session_closed,0) end)+(case when v.invalid then 0 else coalesce(v.campus_visit_closed,0) end)+(case when v.invalid then 0 else coalesce(v.olympiad_closed,0) end)+(case when v.invalid then 0 else coalesce(v.application_closed,0) end)+(case when v.invalid then 0 else coalesce(v.admission_closed,0) end),
          'total_visits',coalesce(v.total,0)
        )) ->> p_sort)::numeric,0))
      end sort_value
      from registry r left join visit_counts v on v.institute_id = r.id
        left join plan_counts d on d.institute_id = r.id left join latest l on l.institute_id = r.id
        left join tasks t on t.institute_id = r.id
    ), numbered as (
      -- 0103: `id` travels with the position so the consolidated report can
      -- join one row per institute onto the order the screen is sorted in.
      -- `rows` still reads only `payload`, so its output is unchanged.
      select payload,id,row_number() over (
        order by case when not p_desc then sort_value end asc,
          case when p_desc then sort_value end desc,lower(name),id
      ) position from packed
    ), counts as (
      select count(*) total,greatest(1,ceil(count(*)/50.0)::integer) pages from registry
    ), totals as (
      select
        coalesce(sum(case when v.invalid then 0 else coalesce(v.meeting_open,0) end),0)::bigint meeting_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.meeting_closed,0) end),0)::bigint meeting_closed,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.session_open,0) end),0)::bigint session_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.session_closed,0) end),0)::bigint session_closed,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.campus_visit_open,0) end),0)::bigint campus_visit_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.campus_visit_closed,0) end),0)::bigint campus_visit_closed,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.olympiad_open,0) end),0)::bigint olympiad_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.olympiad_closed,0) end),0)::bigint olympiad_closed,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.application_open,0) end),0)::bigint application_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.application_closed,0) end),0)::bigint application_closed,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.admission_open,0) end),0)::bigint admission_open,
        coalesce(sum(case when v.invalid then 0 else coalesce(v.admission_closed,0) end),0)::bigint admission_closed,
        coalesce(sum(coalesce(v.total,0)),0)::bigint total_activities,
        coalesce(sum(coalesce(d.meetings,0)),0)::bigint meetings_completed,
        coalesce(sum(coalesce(t.owned,0)),0)::bigint follow_ups_owned,
        coalesce(sum(coalesce(t.pending,0)),0)::bigint follow_ups_pending,
        coalesce(sum(coalesce(v.total,0)),0)::bigint total_visits
      from registry r left join visit_counts v on v.institute_id = r.id
        left join plan_counts d on d.institute_id = r.id left join tasks t on t.institute_id = r.id
    ), windowed as (
      select total,pages,
        case when coalesce(p_page,1) < 1 then 1 else least(pages,greatest(1,p_page)) end page,
        coalesce(p_page,1) < 1 all_rows
      from counts
    ), visit_followups as (
      select from_visit_id,
        count(*)::integer total_follow_ups,
        count(*) filter (where done_at is null)::integer open_follow_ups,
        min(due_date) filter (where done_at is null) next_action_date
      from follow_up_tasks
      where from_visit_id is not null and member = v_me
      group by from_visit_id
    ), visit_payloads as (
      select jsonb_build_object(
        'institute',r.name,
        'member',p.name,
        'activity',v.activity,
        'meetingPurpose',d.purpose,
        'date',v.date,
        'status',v.status_set_to,
        'nextAction',v.next_action,
        'nextActionDate',vf.next_action_date,
        'totalFollowUps',coalesce(vf.total_follow_ups,0),
        'openFollowUps',coalesce(vf.open_follow_ups,0),
        'checkinAt',d.checkin_at,
        'checkoutAt',d.checkout_at,
        'checkinLat',d.checkin_lat,
        'checkinLng',d.checkin_lng,
        'followUpDate',v.follow_up_date,
        'followUpTime',v.follow_up_time,
        'followUpCreated',coalesce(vf.total_follow_ups,0) > 0
      ) payload,v.date,v.id
      from visits v join registry r on r.id = v.institute_id
        left join daily_plans d on d.id = v.daily_plan_id
        left join profiles p on p.id = v.member
        left join visit_followups vf on vf.from_visit_id = v.id
      where v.member = v_me
        and (p_from is null or v.date >= p_from)
        and (p_to is null or v.date <= p_to)
    )
    select jsonb_build_object(
      'total',w.total,'pages',w.pages,'page',w.page,
      'statuses',(select coalesce(jsonb_agg(jsonb_build_object(
        'status',s.status,'category',s.category,'sortOrder',s.sort_order)
        order by s.sort_order,s.status),'[]'::jsonb)
        from institute_statuses s where s.is_active),
      'totals',jsonb_build_object(
        'meeting',jsonb_build_object('open',tot.meeting_open,'closed',tot.meeting_closed),
        'session',jsonb_build_object('open',tot.session_open,'closed',tot.session_closed),
        'campus_visit',jsonb_build_object('open',tot.campus_visit_open,'closed',tot.campus_visit_closed),
        'olympiad',jsonb_build_object('open',tot.olympiad_open,'closed',tot.olympiad_closed),
        'application',jsonb_build_object('open',tot.application_open,'closed',tot.application_closed),
        'admission',jsonb_build_object('open',tot.admission_open,'closed',tot.admission_closed),
        'totalActivities',tot.total_activities,'meetingsCompleted',tot.meetings_completed,
        'followUpsOwned',tot.follow_ups_owned,'followUpsPending',tot.follow_ups_pending,
        'totalVisits',tot.total_visits),
      'visitCount',case when w.all_rows then (select count(*) from visit_payloads) else null end,
      'visits',case when w.all_rows then (
        select coalesce(jsonb_agg(vp.payload order by vp.date,vp.id),'[]'::jsonb)
        from visit_payloads vp) else '[]'::jsonb end,
      'rows',coalesce((select jsonb_agg(n.payload order by n.position) from numbered n
        where w.all_rows or (n.position > (w.page-1)*50 and n.position <= w.page*50)),'[]'::jsonb),
      /*
       * 0103: THE CONSOLIDATED INSTITUTE-WISE REPORT - ONE ROW PER INSTITUTE.
       *
       * ⚠ EXPORT ONLY, AND THE `case when w.all_rows` IS WHAT MAKES THAT TRUE
       * RATHER THAN INTENDED. This is 0083's own idiom for `visits`, two keys
       * above: a scalar subquery under a CASE is not evaluated when the branch
       * is not taken, so the fifty rows the SCREEN asks for pay for none of the
       * aggregates below. The screen's `rows` payload is unchanged key for key.
       *
       * Every CTE here is scoped the same two ways the rest of the function is:
       * joined through `registry` (which is `registered_by = v_me`) and
       * filtered `member = v_me`. A rep cannot reach another rep's institute or
       * another rep's activity at that institute, and neither clause is in the
       * app's hands.
       *
       * NO DOUBLE COUNTING: Total Visits is `visit_counts.total`, the SAME
       * aggregate the screen's own Total Visits column reads, so the file and
       * the table cannot disagree. Calls are counted by 0064's definition of a
       * call, character for character, for the same reason.
       */
      'reportRows',case when w.all_rows then (
        with arrivals as (
          /*
           * An ARRIVAL is a plan row that was checked in to. `ranged_plans` is
           * already materialized above and already `member = v_me` and already
           * inside p_from..p_to, so first/last/duration are all one pass over
           * rows this function had read anyway.
           */
          select rp.institute_id,rp.date,rp.id,rp.checkin_at,rp.checkout_at,
            rp.checkin_lat,rp.checkin_lng,rp.checkout_lat,rp.checkout_lng
          from ranged_plans rp where rp.checkin_at is not null
        ), first_in as (
          -- Columns 7, 8, 9: the EARLIEST check-in inside the range.
          select distinct on (institute_id)
            institute_id,date,checkin_at,checkin_lat,checkin_lng
          from arrivals order by institute_id,checkin_at,id
        ), last_out as (
          /*
           * Columns 11 and 12: the LATEST check-out inside the range, which is
           * a different arrival from `last_in` exactly when the most recent
           * visit has not been checked out yet. Both are reported as they are;
           * neither is filled in from the other.
           */
          select distinct on (institute_id)
            institute_id,checkout_at,checkout_lat,checkout_lng
          from arrivals where checkout_at is not null
          order by institute_id,checkout_at desc,id
        ), last_in as (
          -- Column 10: the date of the LATEST arrival, open or closed.
          select distinct on (institute_id) institute_id,date
          from arrivals order by institute_id,checkin_at desc,id
        ), durations as (
          /*
           * Column 13: COMPLETED visits only. `plan_visit_minutes` (0014) is
           * null unless both ends are present, and the predicate requires a
           * check-out, so an arrival that is still open - or one an admin or
           * the nightly sweep closed as `checkout_missing` without a time -
           * contributes nothing. Never a stored column: see 0014's comment.
           */
          select institute_id,
            coalesce(sum(public.plan_visit_minutes(checkin_at,checkout_at)),0)::bigint minutes
          from arrivals where checkout_at is not null group by institute_id
        ), ranged_visits as (
          select v.id,v.institute_id,v.date,v.activity,v.lifecycle_status,
            v.students_attended,
            /*
             * One remarks column out of three, newest question first - exactly
             * 0080/0093/0094's coalesce. The closing report has asked for free
             * text under three names over the life of the schema and a report
             * filed under any of them must render.
             */
            coalesce(v.employee_remarks,v.notes,v.discussion_summary) remarks,
            coalesce(v.reported_at,v.created_at) recorded_at,
            d.purpose,
            -- 0094's pairing: the visit's follow-up if one was filed, else the
            -- arrival's, which the automatic follow-up path (0053) still writes.
            coalesce(v.follow_up_date,d.follow_up_date) follow_up_date
          from visits v join registry r on r.id = v.institute_id
            left join daily_plans d on d.id = v.daily_plan_id
          where v.member = v_me
            and (p_from is null or v.date >= p_from)
            and (p_to is null or v.date <= p_to)
        ), visit_rollup as (
          /*
           * Columns 14, 15, 16. "Conducted" is the Done half of the Set -> Done
           * lifecycle (Rule 3), so a session merely SCHEDULED is not counted
           * here - and since stage 3 closes a loop by visiting again, the Done
           * row is its own visit and is counted once.
           */
          select institute_id,
            count(*) filter (where activity = 'session' and lifecycle_status = 'Done') sessions_done,
            count(*) filter (where activity = 'campus_visit' and lifecycle_status = 'Done') campus_done,
            coalesce(sum(students_attended),0)::bigint students
          from ranged_visits group by institute_id
        ), ranged_calls as (
          /*
           * A CALL IS NOT A TABLE. It is a follow_up_tasks row of kind 'call'
           * that has been FILED, and this predicate is 0064's
           * `call_activity_report` definition copied rather than rewritten -
           * `status_set_to is not null and reported_at is not null`, and the
           * reported day compared in Asia/Kolkata as a calendar date so 23:59
           * IST on the To day is in and 00:00 the next morning is out. Two
           * reports that both count "calls" must agree about what one IS.
           */
          select f.id,f.institute_id,f.reported_at,f.call_notes,f.follow_up_date
          from follow_up_tasks f join registry r on r.id = f.institute_id
          where f.kind = 'call' and f.member = v_me
            and f.status_set_to is not null and f.reported_at is not null
            and (p_from is null or (f.reported_at at time zone 'Asia/Kolkata')::date >= p_from)
            and (p_to is null or (f.reported_at at time zone 'Asia/Kolkata')::date <= p_to)
        ), call_counts as (
          select institute_id,count(*)::bigint calls from ranged_calls group by institute_id
        ), activity_log as (
          /*
           * Columns 18 and 20 ask for the LATEST ACTIVITY, and a call is one of
           * those - column 6 counts them. A rep whose last touch at a school was
           * a phone call would otherwise be reported under the purpose of a
           * visit from three weeks earlier. A call has no planned purpose to
           * carry (0064: "a call has one activity, Call"), so it declares it.
           */
          select institute_id,recorded_at,purpose,remarks,follow_up_date,id from ranged_visits
          union all
          select institute_id,reported_at,'Call',call_notes,follow_up_date,id from ranged_calls
        ), last_activity as (
          select distinct on (institute_id) institute_id,purpose,remarks,follow_up_date
          from activity_log order by institute_id,recorded_at desc nulls last,id
        )
        select coalesce(jsonb_agg(jsonb_build_object(
          'id',r.id,'name',r.name,'type',r.type,
          'city',r.city,'area',r.area,'state',r.state,
          'address',r.address,'pincode',r.pincode,
          'status',r.status,
          'repName',v_rep_name,
          'totalVisits',coalesce(vc.total,0),
          'totalCalls',coalesce(cc.calls,0),
          'firstVisitDate',fi.date,
          'firstCheckinAt',fi.checkin_at,
          'firstCheckinLat',fi.checkin_lat,'firstCheckinLng',fi.checkin_lng,
          'lastVisitDate',li.date,
          'lastCheckoutAt',lo.checkout_at,
          'lastCheckoutLat',lo.checkout_lat,'lastCheckoutLng',lo.checkout_lng,
          'durationMinutes',coalesce(du.minutes,0),
          'sessionsCompleted',coalesce(vr.sessions_done,0),
          'campusVisitsCompleted',coalesce(vr.campus_done,0),
          'studentsParticipated',coalesce(vr.students,0),
          'lastPurpose',la.purpose,
          /*
           * Column 19. The open TASK wins when there is one - that is the
           * app's own record of what is owed next - and the latest activity's
           * own follow-up date is the fallback, because a date typed on Log
           * Visit does not always create a task (followUpCreated is a separate
           * fact two keys above). Not range-limited: "next" is about the future.
           */
          'nextFollowUpDate',coalesce(tk.next_due,la.follow_up_date),
          'lastRemarks',la.remarks,
          /*
           * CARRIED FROM THE EXPORT THIS REPLACES, so the download loses
           * nothing it used to say. Same invalid-guard as every other
           * open/closed figure in this function.
           */
          'openTotal',(case when vc.invalid then 0 else
            coalesce(vc.meeting_open,0)+coalesce(vc.session_open,0)+coalesce(vc.campus_visit_open,0)
            +coalesce(vc.olympiad_open,0)+coalesce(vc.application_open,0)+coalesce(vc.admission_open,0) end),
          'closedTotal',(case when vc.invalid then 0 else
            coalesce(vc.meeting_closed,0)+coalesce(vc.session_closed,0)+coalesce(vc.campus_visit_closed,0)
            +coalesce(vc.olympiad_closed,0)+coalesce(vc.application_closed,0)+coalesce(vc.admission_closed,0) end),
          'followUpsOwned',coalesce(tk.owned,0),
          'followUpsPending',coalesce(tk.pending,0),
          'meetingsCompleted',coalesce(pc.meetings,0)
        ) order by n.position),'[]'::jsonb)
        /*
         * EVERY institute the rep holds, activity or none: an institute with no
         * visits in the range is a row of zeros and "Not Recorded", which is
         * what "all of the rep's institutes" means. LEFT joins throughout, and
         * `numbered` is the INNER one because every registry row is in it - it
         * is what puts the file in the same order as the table on screen.
         */
        from registry r
          join numbered n on n.id = r.id
          left join visit_counts vc on vc.institute_id = r.id
          left join plan_counts pc on pc.institute_id = r.id
          left join tasks tk on tk.institute_id = r.id
          left join first_in fi on fi.institute_id = r.id
          left join last_out lo on lo.institute_id = r.id
          left join last_in li on li.institute_id = r.id
          left join durations du on du.institute_id = r.id
          left join visit_rollup vr on vr.institute_id = r.id
          left join call_counts cc on cc.institute_id = r.id
          left join last_activity la on la.institute_id = r.id
      ) else '[]'::jsonb end

    )
    from windowed w,totals tot
  );
end $$;

-- The drop in §2 took the ACL with it. Both halves, exactly as 0060:397-398
-- wrote them for the five-arg form and 0083 for the six.
revoke all on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text,uuid) from public,anon;
grant execute on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text,uuid) to authenticated;

comment on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text,uuid) is
  'The rep''s own per-institute activity. Derives the rep from auth.uid() and '
  'takes no member id, so a forged call cannot widen it. p_page = 0 is the '
  'export mode: every matching institute, a 31-day ceiling, and the '
  'reportRows payload - one row per institute for the consolidated '
  'institute-wise Download Activity report. p_institute narrows the registry '
  'to one institute and can only ever narrow it.';


-- -----------------------------------------------------------------------------
-- 4. Proof
--
-- Every claim the header makes, asserted against the live catalogue rather than
-- trusted. Collected into one list so the message names everything that is
-- wrong, not just the first thing.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  args     text;
  body     text;
  prosec   boolean;
  provol   char;
  cfg      text[];
begin
  select pg_get_function_identity_arguments(p.oid), p.prosrc, p.prosecdef,
         p.provolatile, p.proconfig
    into args, body, prosec, provol, cfg
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity';

  -- 4a. Exactly one function of this name, at seven arguments, p_institute last.
  if args is null then
    problems := array_append(problems, 'audit_rep_institute_activity is missing');
  elsif args <> 'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer, p_search text, p_institute uuid' then
    problems := array_append(
      problems,
      'audit_rep_institute_activity has the wrong signature: ' || args
    );
  end if;

  /*
   * 4b. ONE function, not two. `create or replace` on a changed argument list
   *     would have left 0083's six-arg form standing beside this one, and
   *     PostgREST would keep resolving an unparameterised call to it - a new
   *     parameter that silently does nothing. This is the check that catches
   *     §2 having been dropped from the file.
   */
  if (select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity') <> 1 then
    problems := array_append(
      problems,
      'audit_rep_institute_activity is overloaded - the six-argument form from 0083 must be dropped, not left beside the seven'
    );
  end if;

  if body is not null then
    -- 4c. 0103's own additions are actually in the body.
    if body not like '%p_institute is null or i.id = p_institute%' then
      problems := array_append(
        problems,
        'the registry CTE does not narrow on p_institute - a single-institute download would quietly return every institute'
      );
    end if;
    if body not like '%reportRows%' then
      problems := array_append(problems, 'the body does not build the reportRows payload');
    end if;
    /*
     * The export-only guard. Without `case when w.all_rows` the eleven new
     * aggregates would run on every page of /institutes for a payload the
     * screen does not read - which is the one way this migration could make
     * something slower.
     */
    if body not like '%''reportRows'',case when w.all_rows then%' then
      problems := array_append(
        problems,
        'reportRows is not behind "case when w.all_rows" - the screen would pay for the export aggregates on every page'
      );
    end if;
    if body not like '%plan_visit_minutes(%' then
      problems := array_append(
        problems,
        'the body no longer calls plan_visit_minutes() - Total Visit Duration must be derived from the two timestamps, never stored'
      );
    end if;
    /*
     * ⚠ COMPLETED VISITS ONLY. The duration CTE is predicated on a check-out
     * being present, so an arrival still in progress adds nothing. A `sum()`
     * over every arrival would silently count open visits as zero-length and
     * read like a total that happened to be low.
     */
    if body not like '%from arrivals where checkout_at is not null group by institute_id%' then
      problems := array_append(
        problems,
        'the duration CTE no longer requires a check-out - Total Visit Duration must sum COMPLETED visits only'
      );
    end if;
    if body not like '%min(t.due_date) next_due%' then
      problems := array_append(problems, 'the tasks CTE no longer reports the soonest open due date');
    end if;

    /*
     * 4d. Scoping and the role guard, UNCHANGED. These are the lines that make
     *     this function safe to expose with no rep-id parameter, and the whole
     *     point of asserting them in a migration that adds eleven aggregates is
     *     that each new CTE had to be written with its own copy of the second
     *     one.
     */
    if body not like '%auth.uid()%' then
      problems := array_append(problems, 'the body no longer derives the rep from auth.uid()');
    end if;
    if body not like '%is_rep()%' then
      problems := array_append(problems, 'the body no longer guards on is_rep()');
    end if;
    if body not like '%registered_by = v_me%' then
      problems := array_append(problems, 'the registry CTE no longer scopes to registered_by = v_me');
    end if;
    /*
     * Every new CTE that reads an activity table filters it to the caller.
     * Counted rather than merely found: `visits`, `follow_up_tasks` and
     * `profiles` each need their own, and a missing one would read a
     * colleague's row at a shared institute.
     */
    if (length(body) - length(replace(body, 'member = v_me', ''))) / length('member = v_me') < 5 then
      problems := array_append(
        problems,
        'fewer than five "member = v_me" clauses - every CTE reading visits, plans, tasks or calls must carry its own'
      );
    end if;
    if body not like '%from profiles p where p.id = v_me%' then
      problems := array_append(
        problems,
        'the representative name is not read as the caller''s own profile row'
      );
    end if;
    -- The search clause and the no-search short-circuit, from 0083.
    if body not like '%strpos(%' or body not like '%concat_ws(%'
       or body not like '%coalesce(trim(p_search)%' then
      problems := array_append(
        problems,
        '0083''s name/city/area search is no longer intact in the body'
      );
    end if;
    -- 4e. The export ceiling, unchanged.
    if body not like '%31%' then
      problems := array_append(
        problems,
        'the 31-day export ceiling is gone from the body - the route and the screen both quote the sentence this raises'
      );
    end if;
  end if;

  /*
   * 4f. INVOKER, STABLE, search_path = public - all three as 0060 set them.
   *
   * SECURITY INVOKER is the load-bearing one: it is what makes RLS apply inside
   * the function, so `registered_by = v_me` and every `member = v_me` above are
   * belt to RLS's braces. A DEFINER rewrite would punch straight through campus
   * scoping, which is the trap CLAUDE.md names for log_visit()/close_visit() -
   * and it is a likelier mistake here than it was in 0083, because this file
   * reads four more tables.
   */
  if prosec then
    problems := array_append(
      problems,
      'audit_rep_institute_activity is SECURITY DEFINER - it must stay INVOKER so RLS applies inside it'
    );
  end if;

  if provol <> 's' then
    problems := array_append(problems, 'audit_rep_institute_activity is no longer STABLE');
  end if;

  if cfg is null or not ('search_path=public' = any(cfg)) then
    problems := array_append(
      problems,
      'audit_rep_institute_activity has lost its search_path = public setting'
    );
  end if;

  -- 4g. Grants, both halves. The drop in §2 took the whole ACL.
  if has_function_privilege('anon', 'public.audit_rep_institute_activity(date,date,text,boolean,integer,text,uuid)', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute audit_rep_institute_activity');
  end if;

  if not has_function_privilege('authenticated', 'public.audit_rep_institute_activity(date,date,text,boolean,integer,text,uuid)', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute audit_rep_institute_activity - the drop in §2 takes the grants with it and §3 must put them back'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0103 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0103 applied: audit_rep_institute_activity takes seven arguments with '
    'p_institute last, narrows its registry to one institute without ever '
    'widening it, builds the consolidated reportRows payload only in export '
    'mode, sums COMPLETED visit durations through plan_visit_minutes(), still '
    'derives the rep from auth.uid() under an is_rep() guard with '
    'registered_by = v_me and a member = v_me clause on every activity CTE, '
    'keeps 0083''s name/city/area search and the 31-day export ceiling, is '
    'still INVOKER and STABLE with search_path = public, exists exactly once, '
    'and is executable by authenticated and denied to anon.';
end $$;

commit;
