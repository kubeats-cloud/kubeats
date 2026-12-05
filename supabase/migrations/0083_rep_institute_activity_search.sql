-- =============================================================================
-- KUbeats - migration 0083: an institute-name search on the rep's own
--                           per-institute activity RPC
--
-- WHAT THIS CHANGES
--
--   public.audit_rep_institute_activity() gains a SIXTH parameter, `p_search`,
--   appended after `p_page`. Everything else about the function is unchanged:
--   the same `auth.uid()` derivation with no rep-id parameter, the same
--   `is_rep()` guard, the same INVOKER/STABLE/`search_path = public`
--   properties, the same 50-rows-per-page window, the same `p_page = 0` export
--   mode with its 31-day ceiling, the same sort vocabulary, the same totals and
--   the same grants.
--
-- ⚠ ONE FUNCTION, THREE CONSUMERS, AND THAT IS THE WHOLE REASON THIS IS A
-- MIGRATION RATHER THAN A `.filter()` IN TYPESCRIPT.
--
--   the screen     /report's institute-wise table (getInstituteActivityModel)
--   the paging     `counts` selects `count(*) from registry` - 50 rows a page
--   the totals     `totals` sums over EVERY matching institute, in SQL
--   the file       the same function at `p_page = 0`, via the presence export
--
-- A search applied in the browser would narrow only the fifty rows that
-- happened to arrive, leave the footer totals counting institutes the reader
-- cannot see, print "N matching institutes" for a different N, and have no
-- effect at all on the .xlsx. Narrowing `registry` narrows all four at once,
-- because every other CTE in the function joins through it.
--
-- ⚠ THE CLAUSE IS COPIED FROM THE ADMIN TWIN, VERBATIM
--
-- `audit_institute_activity` (0060) already searches its own registry with
--
--   and (coalesce(trim(p_search),'') = '' or strpos(
--     lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)
--
-- and that expression is reproduced here character for character rather than
-- rewritten. Two reports that both answer "institute name contains" must agree
-- about what a match IS - on which fields (name, city and area, not name
-- alone), on case (folded both sides), and on whitespace (`trim` both sides, so
-- a stray space in the box is not a filter that matches nothing). A near-miss
-- would be a rep and an admin looking at the same school and disagreeing about
-- whether it is in the report.
--
-- `strpos(...) > 0` rather than `ilike '%' || ... || '%'` for the same reason
-- 0060 chose it: no pattern metacharacter in a reader's typed text can change
-- what is matched, so an institute called "100% Results Academy" is searchable
-- by its own name.
--
-- ⚠ NULL AND '' BOTH MEAN "NO SEARCH". `coalesce(trim(p_search),'') = ''`
-- is the first disjunct, so every existing caller - which passes nothing at all
-- - gets exactly today's answer. That is what makes this additive: the default
-- is `null`, `null` short-circuits to true, and an unparameterised call cannot
-- tell 0083 from 0060.
--
-- ⚠ DROP THEN CREATE, BECAUSE THE ARGUMENT LIST MOVES
--
-- `create or replace function` cannot add a parameter - it would create a
-- SECOND, overloaded function with five arguments standing beside the six, and
-- PostgREST resolves an RPC by the names it is given, so the five-arg form
-- would keep answering every call that omitted the new one. Two functions
-- claiming one name is how a search silently does nothing. So: drop the
-- five-arg signature by its exact argument types, then create the six.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS WITH IT. §3 re-applies both halves
-- (revoke from public and anon, grant to authenticated) for the NEW six-arg
-- signature, exactly as 0060:397-398 did for the five. Leaving them out fails
-- nothing at apply time and everything later, on the screen, as "permission
-- denied for function audit_rep_institute_activity" to every rep at once. §4
-- asserts both halves.
--
-- ⚠ APPLY-ONCE, AND §1 IS WHAT MAKES IT SO. A drop-then-create is naturally
-- repeatable, so §1 asserts the function is currently at FIVE arguments - true
-- exactly once. A second run finds six and stops with a sentence saying it has
-- already been applied, rather than silently rebuilding what is already there.
--
-- ⚠ DO NOT EDIT 0060. Its own assertion block proved the five-arg form at ITS
-- apply time and that statement was true then; this file is the next state, not
-- a correction of that one. A fresh database applies 0060 and then 0083 and
-- ends at six arguments, which is what `supabase/rollbacks/0083_*_down.sql`
-- reverses.
--
-- SAFE IN EITHER ORDER with its deploy. The parameter is optional on both
-- sides: code that never sends `p_search` works against the six-arg function,
-- and code that sends it against a five-arg function is refused by PostgREST
-- with PGRST202 rather than silently returning unfiltered rows. Applying this
-- first is the quieter of the two.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Apply-once: the function must be at FIVE arguments right now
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
      '0083 cannot apply: public.audit_rep_institute_activity does not exist. '
      'Apply 0060_audit_status_activity.sql first.';
  end if;

  if args like '%p_search%' then
    raise exception
      '0083 has already been applied: audit_rep_institute_activity already '
      'takes p_search (%). Nothing to do.', args;
  end if;

  if args <> 'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer' then
    raise exception
      '0083 cannot apply: audit_rep_institute_activity has an unexpected '
      'signature (%). Expected 0060''s five arguments.', args;
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Drop the five-argument form
--
-- By its exact argument types, so this cannot drop something else that happens
-- to share the name. The ACL goes with it; §3 puts it back.
-- -----------------------------------------------------------------------------
drop function if exists public.audit_rep_institute_activity(date,date,text,boolean,integer);


-- -----------------------------------------------------------------------------
-- 3. 0060's function, with the admin twin's search clause on its registry
--
-- The body below is 0060:192-396 with exactly two edits: the signature gains
-- `p_search`, and the `registry` CTE gains the clause quoted in the header.
-- Nothing else moved.
-- -----------------------------------------------------------------------------
create function public.audit_rep_institute_activity(
  p_from date default null, p_to date default null,
  p_sort text default 'institute', p_desc boolean default false,
  p_page integer default 1,
  p_search text default null
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_export boolean := coalesce(p_page,1) < 1;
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
  end if;

  return (
    with registry as materialized (
      select i.id,i.name,i.type,i.city,i.area,i.state,i.status from institutes i
      where i.deleted_at is null and i.registered_by = v_me
        and (coalesce(trim(p_search),'') = '' or strpos(
          lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)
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
        count(*) filter (where t.due_date <= public.app_today()) pending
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
      select payload,row_number() over (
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
        where w.all_rows or (n.position > (w.page-1)*50 and n.position <= w.page*50)),'[]'::jsonb)
    )
    from windowed w,totals tot
  );
end $$;

-- The drop in §2 took the ACL with it. Both halves, exactly as 0060:397-398
-- wrote them for the five-arg form.
revoke all on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text) from public,anon;
grant execute on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text) to authenticated;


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

  -- 4a. Exactly one function of this name, at six arguments, with p_search last.
  if args is null then
    problems := array_append(problems, 'audit_rep_institute_activity is missing');
  elsif args <> 'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer, p_search text' then
    problems := array_append(
      problems,
      'audit_rep_institute_activity has the wrong signature: ' || args
    );
  end if;

  /*
   * 4b. ONE function, not two. `create or replace` on a changed argument list
   *     would have left 0060's five-arg form standing beside this one, and
   *     PostgREST would keep resolving an unparameterised call to it - a search
   *     box that silently does nothing. This is the check that catches §2
   *     having been dropped from the file.
   */
  if (select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity') <> 1 then
    problems := array_append(
      problems,
      'audit_rep_institute_activity is overloaded - the five-argument form from 0060 must be dropped, not left beside the six'
    );
  end if;

  -- 4c. The search clause is actually in the body, on both of its halves: the
  --     parameter is read, and it is read through strpos over name/city/area.
  if body is not null then
    if body not like '%p_search%' then
      problems := array_append(problems, 'the body never reads p_search');
    end if;
    if body not like '%strpos(%' then
      problems := array_append(
        problems,
        'the body has no strpos() - the name match must be the admin twin''s literal containment test, never ilike with a reader''s metacharacters'
      );
    end if;
    if body not like '%concat_ws(%' then
      problems := array_append(
        problems,
        'the body has no concat_ws() - the search must cover name, city and area, as the admin report does'
      );
    end if;
    /*
     * The no-search short-circuit. Without it a null p_search would make the
     * whole clause null, registry would match nothing, and every existing
     * caller - which sends no search at all - would get an empty report.
     */
    if body not like '%coalesce(trim(p_search)%' then
      problems := array_append(
        problems,
        'the body has no coalesce(trim(p_search)...) guard - an absent search must mean every institute, never none'
      );
    end if;
    -- 4d. Scoping and the role guard, unchanged. These are the two lines that
    --     make this function safe to expose with no rep-id parameter.
    if body not like '%auth.uid()%' then
      problems := array_append(problems, 'the body no longer derives the rep from auth.uid()');
    end if;
    if body not like '%is_rep()%' then
      problems := array_append(problems, 'the body no longer guards on is_rep()');
    end if;
    if body not like '%registered_by = v_me%' then
      problems := array_append(problems, 'the registry CTE no longer scopes to registered_by = v_me');
    end if;
    -- 4e. The export ceiling, unchanged. p_page = 0 is the all-rows mode the
    --     .xlsx uses, and 31 days is the cap the route and the screen both
    --     quote back to the reader word for word.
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
   * the function, so even the `registered_by = v_me` clause above is belt to
   * RLS's braces. A DEFINER rewrite would punch straight through campus
   * scoping, which is the trap CLAUDE.md names for log_visit()/close_visit().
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

  -- 4g. Grants, both halves. The drop in §2 took the whole ACL, so this is the
  --     check that catches the two statements above having been dropped from
  --     the file - invisible at apply time, total on the screen.
  if has_function_privilege('anon', 'public.audit_rep_institute_activity(date,date,text,boolean,integer,text)', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute audit_rep_institute_activity');
  end if;

  if not has_function_privilege('authenticated', 'public.audit_rep_institute_activity(date,date,text,boolean,integer,text)', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute audit_rep_institute_activity - the drop in §2 takes the grants with it and §3 must put them back'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0083 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0083 applied: audit_rep_institute_activity takes six arguments with '
    'p_search last, matches name/city/area through strpos(concat_ws(...)) '
    'exactly as audit_institute_activity does, treats null and the empty '
    'string as "no search", still derives the rep from auth.uid() under an '
    'is_rep() guard, is still INVOKER and STABLE with search_path = public, '
    'keeps the 31-day export ceiling, exists exactly once, and is executable '
    'by authenticated and denied to anon.';
end $$;

commit;
