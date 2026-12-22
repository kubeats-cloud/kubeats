-- =============================================================================
-- KUbeats - migration 0106: the rep's Visit Activity Report
--
-- WHAT THIS ADDS
--
--   ONE new function, `public.rep_visit_activity_report()`, which answers a
--   question nothing in the schema answered before: "for each institute I hold,
--   what is the whole history of visits I actually made to it?" Ten columns,
--   one row per institute, and the individual visit records behind any one of
--   those rows.
--
--   It adds no table, no column, no policy, no trigger and no index. It is
--   READ-ONLY - an aggregate over `institutes`, `visits`, `daily_plans`,
--   `follow_up_tasks` and `profiles`, every one of which it leaves exactly as
--   it found it. Nothing here is DML, so `safeupdate` has nothing to object to.
--
-- ⚠ IT IS A SECOND FUNCTION RATHER THAN A SEVENTH PARAMETER ON 0103's, AND
-- THAT IS THE OPPOSITE CALL FROM 0103's OWN.
--
--   0103 extended `audit_rep_institute_activity()` because the consolidated
--   download answered the SAME question as the screen it sits on - which
--   institutes does this rep hold, over which range - and a second function
--   would have been a second definition of both. This report asks a DIFFERENT
--   question with a different unit and a different inclusion rule:
--
--     * `audit_rep_institute_activity()` reports EVERY institute the rep holds,
--       activity or none, and counts activities by their open/closed status
--       within a 31-day export ceiling;
--     * this one reports only institutes the rep HAS VISITED, carries each
--       visit's DATE rather than a status tally, and defaults to ALL TIME with
--       no ceiling at all.
--
--   Widening 0103 to cover both would mean one function whose registry is
--   sometimes an inner join and sometimes a left one, whose export mode
--   sometimes refuses an unbounded range and sometimes requires one, and whose
--   `rows` payload changes shape with a flag. That is two functions wearing one
--   name. So: a new function, and 0103's is not touched by a character.
--
-- ⚠ WHAT "A COMPLETED VISIT" IS, AND WHY IT IS A `visits` ROW
--
--   The brief counts completed visits only - not calls, not planned or
--   uncompleted ones - and in this schema that is exactly a row in
--   `public.visits`, for three reasons that are each a rule rather than a
--   convention:
--
--     * A PLANNED VISIT IS NOT ONE. A `daily_plans` row with no visit logged
--       against it is a plan - possibly checked in to, possibly not - and it
--       has no activity, no status and nothing to report. It is absent from
--       every CTE below because nothing here reads `daily_plans` except
--       THROUGH `visits.daily_plan_id`.
--     * A CALL IS NOT ONE. A call is a `follow_up_tasks` row of kind 'call'
--       (0064), a different table, and this function reads `follow_up_tasks`
--       for exactly one thing - the open task that answers column 10 - where it
--       contributes to no count and no date. §3f asserts the body never
--       mentions `kind = 'call'` at all.
--     * AND A VISIT ROW IS PROOF THE VISIT HAPPENED. `enforce_checkin_before_visit()`
--       (FO009) refuses a visit with no check-in, and `enforce_status_required()`
--       (FO024) refuses one that says nothing about where it left the institute.
--       So every row counted here is an arrival the rep made and reported on,
--       which is what the Last Visit Status column reads.
--
--   The practical consequence worth stating: a visit whose CHECK-OUT is still
--   missing is counted, and its check-out reads as absent. It is a visit that
--   happened - logged, with a status - whose departure was never stamped. The
--   alternative would be to drop a real visit out of the history because of a
--   button the rep did not press, which is the one thing a history must not do.
--
-- ⚠ ONE ROW PER INSTITUTE MEANS ONE ROW PER VISITED INSTITUTE.
--
--   `per_institute` is joined INNER, so an institute the rep holds and has
--   never visited is absent rather than present as a row of dashes. This is
--   the deliberate difference from 0103's export, whose whole subject is the
--   pipeline and which therefore carries every institute. Here the subject is
--   the VISITS: a row with no visits has no history, no dates, no last status
--   and a Total Visits of 0 that would open an empty drill-down under a figure
--   somebody clicked. §3e asserts the join is still inner.
--
-- ⚠ REP-SCOPED BY CONSTRUCTION, WITH NO PARAMETER THAT COULD WIDEN IT.
--
--   The rep is `auth.uid()` and there is no member id to pass - 0083's own
--   arrangement, for 0083's own reason: a forged call cannot name somebody
--   else. On top of that:
--
--     * SECURITY INVOKER, so RLS applies INSIDE the function. `institutes` is
--       `using (public.supervises(registered_by))` (0042) and `visits` is
--       `member = auth.uid() or is_admin()`, so even the explicit clauses below
--       are belt to the policies' braces.
--     * `registry` is `registered_by = v_me` and every other CTE joins through
--       it, so one clause narrows the rows, the drill-down, the totals and the
--       file at once.
--     * every CTE that reads a row-owning table also carries its own
--       `member = v_me`, by hand, exactly as 0103's do.
--
--   §3 asserts all of it, and `tests/integration/visit-activity-report.test.ts`
--   proves the behaviour: a second rep's institute is not merely unlisted, it
--   cannot be named - `p_institute` pointing at it returns nothing, because
--   `registry` never contained it.
--
-- ⚠ SECURITY INVOKER, SO `search_path = public` AND NOT `''`.
--
--   The project's rule is `search_path = ''` on a DEFINER function, where an
--   unqualified name would be resolved with the CALLER's path inside somebody
--   else's privileges. This function runs as the caller with the caller's
--   privileges, and it is 0083/0103's model character for character:
--   INVOKER + STABLE + `search_path = public`. §3c asserts both halves, because
--   a later "tidy-up" rewriting it as DEFINER would punch a hole straight
--   through the campus boundary - the same warning CLAUDE.md gives for
--   `log_visit()`.
--
-- ⚠ APPLY-ONCE, AND §1 IS WHAT MAKES IT SO. `create function` without `or
--   replace` fails on a second run, but it fails with a bare "already exists";
--   §1 asserts the absence first so a second run stops with a sentence saying
--   it has already been applied.
--
-- DEPLOY ORDER: MIGRATION FIRST, THEN THE CODE. The new route calls an RPC that
-- does not exist until this is applied, and PostgREST answers PGRST202 - so the
-- screen would render its error state for every rep who tapped the new More
-- row. Applied first it is INERT: a function nothing calls yet, reachable by no
-- existing screen, changing no existing behaviour.
--
-- ROLLBACK: `supabase/rollbacks/0106_rep_visit_activity_report_down.sql`, which
-- drops the function. Nothing is lost - it holds no data.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Apply-once: the function must not exist yet
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rep_visit_activity_report'
  ) then
    raise exception
      '0106 has already been applied: public.rep_visit_activity_report() exists. '
      'To redefine it, run supabase/rollbacks/0106_rep_visit_activity_report_down.sql first.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1b. What it is built on
--
-- `is_rep()` is the guard and `supervises()` is what `institutes_select` calls;
-- both are asserted rather than assumed, because a missing one would fail at the
-- first rep who opened the report rather than here.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.is_rep()') is null then
    raise exception
      '0106 cannot apply: public.is_rep() is missing. Apply 0041_team_leads.sql first.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'visits' and column_name = 'daily_plan_id'
  ) then
    raise exception
      '0106 cannot apply: public.visits.daily_plan_id is missing. Apply 0018_core_flow.sql first.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'daily_plans' and column_name = 'checkout_at'
  ) then
    raise exception
      '0106 cannot apply: public.daily_plans.checkout_at is missing. Apply 0014_checkin_checkout.sql first.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The function
--
-- Parameters, and what each one may and may not do:
--
--   p_from / p_to   the inclusive window over `visits.date`. BOTH NULL IS THE
--                   DEFAULT AND MEANS ALL TIME - the whole history, which is
--                   what the screen opens on. A window narrows the counts, the
--                   dates, the last visit, the first check-in and the last
--                   check-out together, so every column in a row answers the
--                   same question. Column 10 is the one exception and says so.
--   p_search        institute NAME, case-insensitive substring. Not the city,
--                   not the rep - the brief asks for a name search and a
--                   broader one would make "search" mean something different
--                   here from what it means on /institutes.
--   p_type          one of the three `institutes_type_valid` values, or null
--                   for all. An unknown value RAISES rather than matching
--                   nothing: a filter that silently returns an empty report is
--                   indistinguishable from a rep who has visited nobody.
--   p_status        the LAST VISIT STATUS to keep, or null for all. It narrows
--                   ROWS, never which visits are counted - see §2d.
--   p_institute     one institute, for the drill-down. It can only ever NARROW:
--                   `registered_by = v_me` sits above it in the same WHERE.
-- -----------------------------------------------------------------------------
create function public.rep_visit_activity_report(
  p_from      date    default null,
  p_to        date    default null,
  p_search    text    default null,
  p_type      text    default null,
  p_status    text    default null,
  p_institute uuid    default null
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_me uuid := auth.uid();
  -- Column 1. A primary-key read of the caller's OWN profile, ONCE. Not a
  -- correlated subquery in the select list: that is migration 0097 section 4's
  -- bug, and it would run once per institute for a value that cannot vary.
  v_rep_name text;
begin
  if v_me is null or not public.is_rep() then
    raise exception 'Only a representative can read their own visit activity.'
      using errcode = '42501';
  end if;

  if p_from is not null and p_to is not null and p_to < p_from then
    raise exception 'The To date must not be before the From date.' using errcode = '22023';
  end if;

  if p_type is not null and p_type not in ('school', 'coaching', 'consultant') then
    raise exception 'Unknown institute type: %', p_type using errcode = '22023';
  end if;

  select p.name into v_rep_name from profiles p where p.id = v_me;

  return (
    -- 2a. WHICH INSTITUTES. The one scoping clause, which every CTE below joins
    -- through, so a rep cannot reach another rep's institute from any of them.
    with registry as materialized (
      select i.id, i.name, i.type
      from institutes i
      where i.deleted_at is null
        and i.registered_by = v_me
        and (p_type is null or i.type = p_type)
        and (
          coalesce(trim(p_search), '') = ''
          or strpos(lower(i.name), lower(trim(p_search))) > 0
        )
        and (p_institute is null or i.id = p_institute)
    ),

    /*
     * 2b. WHICH VISITS. A COMPLETED VISIT IS A `visits` ROW - see the header for
     * why, and for what that excludes. `daily_plans` is reached only through
     * `visits.daily_plan_id`, so a plan with no visit logged against it
     * contributes nothing anywhere; `follow_up_tasks` is not read here at all,
     * so a call cannot add to a count or a date.
     *
     * The left join is deliberate: a visit predating the check-in columns, or
     * one whose plan link was never written, is still a visit that happened and
     * must still appear in the history with its check-in and check-out absent.
     */
    completed as materialized (
      select v.id, v.institute_id, v.date, v.activity, v.lifecycle_status,
        v.status_set_to, v.students_attended, v.follow_up_date,
        -- One remarks column out of three, newest question first - 0080's
        -- coalesce, copied rather than rewritten. The closing report has asked
        -- for free text under three names over the life of the schema and a
        -- report filed under any of them must render.
        coalesce(v.employee_remarks, v.notes, v.discussion_summary) as remarks,
        -- When the report was FILED, which is what orders two visits on one
        -- date. `created_at` is NOT NULL, so this is never null and the
        -- ordering below can never fall back to the id alone by accident.
        coalesce(v.reported_at, v.created_at) as recorded_at,
        d.purpose, d.checkin_at, d.checkout_at
      from visits v
        join registry r on r.id = v.institute_id
        left join daily_plans d on d.id = v.daily_plan_id
      where v.member = v_me
        and (p_from is null or v.date >= p_from)
        and (p_to is null or v.date <= p_to)
    ),

    /*
     * 2c. Columns 4, 5, 6, 8 and 9, in one pass.
     *
     * `visit_dates` IS AN ARRAY WITH REPEATS, which is the whole of the
     * client's column 4: migration 0033 dropped `daily_plans_unique_per_day`,
     * so a morning meeting and an afternoon session at one school are two
     * visits on one date and the cell says that date twice. Ordered by date
     * then id, so it is chronological and stable between two reads.
     *
     * FIRST CHECK-IN AND LAST CHECK-OUT ARE AGGREGATES OVER THE COUNTED VISITS,
     * not over every arrival. An arrival the rep never logged a visit for is
     * not a completed visit, and letting it set the earliest check-in would put
     * a time in column 8 belonging to a visit column 5 does not count.
     *
     * `max(checkout_at)` ignores nulls, so a history whose most recent visit is
     * still open reports the previous visit's departure rather than nothing -
     * the LATEST check-out there is, which is what the column asks for.
     */
    per_institute as (
      select c.institute_id,
        count(*)::bigint as total_visits,
        jsonb_agg(c.date order by c.date, c.id) as visit_dates,
        max(c.date) as last_visit_date,
        min(c.checkin_at) as first_checkin_at,
        max(c.checkout_at) as last_checkout_at
      from completed c
      group by c.institute_id
    ),

    /*
     * Column 7, and half of column 10. THE MOST RECENT COMPLETED VISIT: latest
     * date first, then the later filing, then the id - so two visits on one
     * date resolve to the one reported last rather than to whichever the
     * planner happened to reach first.
     */
    last_visit as (
      select distinct on (c.institute_id)
        c.institute_id, c.status_set_to, c.follow_up_date
      from completed c
      order by c.institute_id, c.date desc, c.recorded_at desc, c.id desc
    ),

    /*
     * The other half of column 10. The soonest thing still OWED - the app's own
     * record of what comes next - and DELIBERATELY NOT RANGE-LIMITED, because
     * "next" is about the future and a window over past visits says nothing
     * about it. 0103's column 19 resolves it the same way and for the same
     * reason.
     *
     * This is the only place `follow_up_tasks` is read, and it contributes to
     * no count and no date in columns 4-9. A kind='call' row can appear here
     * exactly as a kind='meeting' row can - what is owed is owed whichever way
     * the rep means to do it - and in neither case does it become a visit.
     */
    tasks as (
      select t.institute_id, min(t.due_date) as next_due
      from follow_up_tasks t
        join registry r on r.id = t.institute_id
      where t.done_at is null and t.member = v_me
      group by t.institute_id
    ),

    /*
     * 2d. One row per VISITED institute.
     *
     * ⚠ `join per_institute` IS INNER AND `join last_visit` IS TOO. An
     * institute with no completed visit in the window is absent - see the
     * header. `last_visit` is derived from the same CTE as `per_institute`, so
     * the two cannot disagree about which institutes have a visit.
     *
     * ⚠ THE STATUS FILTER IS APPLIED HERE, OVER THE LAST VISIT'S STATUS, AND
     * NOT INSIDE `completed`. Filtering the visits themselves would change what
     * Total Visits counts and which dates column 4 lists - so "institutes whose
     * status is Session scheduled" would come back with a visit count that is
     * not the institute's visit count, and the drill-down would disagree with
     * the figure that opened it. The filter narrows ROWS; it never narrows
     * history.
     */
    rows_out as (
      select r.id, r.name, jsonb_build_object(
        'id', r.id,
        'repName', v_rep_name,
        'name', r.name,
        'type', r.type,
        'visitDates', pi.visit_dates,
        'totalVisits', pi.total_visits,
        'lastVisitDate', pi.last_visit_date,
        'lastVisitStatus', lv.status_set_to,
        'firstCheckinAt', pi.first_checkin_at,
        'lastCheckoutAt', pi.last_checkout_at,
        'nextFollowUpDate', coalesce(tk.next_due, lv.follow_up_date)
      ) as payload
      from registry r
        join per_institute pi on pi.institute_id = r.id
        join last_visit lv on lv.institute_id = r.id
        left join tasks tk on tk.institute_id = r.id
      where p_status is null or lv.status_set_to = p_status
    )

    select jsonb_build_object(
      'total', (select count(*) from rows_out),
      -- Alphabetical by institute, the id breaking a tie between two schools
      -- sharing a name, so the screen and the .xlsx list them identically.
      'rows', coalesce(
        (select jsonb_agg(ro.payload order by lower(ro.name), ro.id) from rows_out ro),
        '[]'::jsonb
      ),
      /*
       * 2e. THE DRILL-DOWN, and it is behind `p_institute is not null` for
       * 0083's own reason: a scalar subquery under a CASE is not evaluated when
       * the branch is not taken, so the GRID pays for none of this. The panel
       * asks for one institute and gets that institute's visits; the grid asks
       * for all of them and gets an empty array.
       *
       * THE SAME `completed` CTE THE COUNT COMES FROM, which is what makes the
       * list and the figure that opened it the same answer. A second definition
       * of "which visits count" is exactly how a drill-down comes to disagree
       * with its own number.
       */
      'visitCount', case when p_institute is not null
        then (select count(*) from completed) else null end,
      'visits', case when p_institute is not null then (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', c.id,
          'date', c.date,
          'activity', c.activity,
          'lifecycleStatus', c.lifecycle_status,
          'purpose', c.purpose,
          'status', c.status_set_to,
          'checkinAt', c.checkin_at,
          'checkoutAt', c.checkout_at,
          'studentsAttended', c.students_attended,
          'followUpDate', c.follow_up_date,
          'remarks', c.remarks
        ) order by c.date, c.recorded_at, c.id), '[]'::jsonb)
        from completed c
      ) else '[]'::jsonb end
    )
  );
end $$;

-- Both halves, exactly as 0083 and 0103 wrote them for the report beside this
-- one. Without them every rep gets "permission denied for function
-- rep_visit_activity_report" the moment the new More row is tapped.
revoke all on function public.rep_visit_activity_report(date,date,text,text,text,uuid) from public, anon;
grant execute on function public.rep_visit_activity_report(date,date,text,text,text,uuid) to authenticated;

comment on function public.rep_visit_activity_report(date,date,text,text,text,uuid) is
  'A rep''s own institute-wise visit history: one row per institute they have '
  'visited, with every completed visit''s date, the latest visit''s status, the '
  'earliest check-in, the latest check-out and what is owed next. A COMPLETED '
  'VISIT IS A public.visits ROW - never a plan with no visit logged against it '
  'and never a follow_up_tasks call. Derives the rep from auth.uid() and takes '
  'no member id, so a forged call cannot widen it. p_from/p_to both null is ALL '
  'TIME. p_institute returns that institute''s individual visit records for the '
  'drill-down and can only ever narrow the report.';


-- -----------------------------------------------------------------------------
-- 3. Proof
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
  where n.nspname = 'public' and p.proname = 'rep_visit_activity_report';

  -- 3a. It exists, at exactly these six arguments in this order.
  if args is null then
    problems := array_append(problems, 'rep_visit_activity_report is missing');
  elsif args <> 'p_from date, p_to date, p_search text, p_type text, p_status text, p_institute uuid' then
    problems := array_append(
      problems,
      'rep_visit_activity_report has the wrong signature: ' || args
    );
  end if;

  -- 3b. ONE function of this name. PostgREST resolves an RPC by the argument
  -- NAMES it is given, so a second overload is how a parameter silently does
  -- nothing.
  if (select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'rep_visit_activity_report') <> 1 then
    problems := array_append(
      problems,
      'rep_visit_activity_report is overloaded - there must be exactly one'
    );
  end if;

  /*
   * 3c. INVOKER and STABLE, with search_path pinned to public.
   *
   * The INVOKER half is the load-bearing one: it is what makes RLS apply inside
   * the function, and a DEFINER rewrite would hand every rep the whole
   * registry. STABLE because it only reads. `search_path = public` rather than
   * `''` because this runs as the caller - see the header.
   */
  if prosec then
    problems := array_append(
      problems,
      'rep_visit_activity_report is SECURITY DEFINER - it must be INVOKER so RLS applies inside it'
    );
  end if;
  if provol <> 's' then
    problems := array_append(problems, 'rep_visit_activity_report is not STABLE');
  end if;
  if cfg is null or not ('search_path=public' = any(cfg)) then
    problems := array_append(
      problems,
      'rep_visit_activity_report does not pin search_path=public'
    );
  end if;

  if body is not null then
    -- 3d. The rep guard and both scoping clauses.
    if body not like '%public.is_rep()%' then
      problems := array_append(
        problems,
        'the body does not guard on public.is_rep() - a non-rep could read it'
      );
    end if;
    if body not like '%i.registered_by = v_me%' then
      problems := array_append(
        problems,
        'the registry CTE does not narrow on registered_by = v_me'
      );
    end if;
    if body not like '%v.member = v_me%' then
      problems := array_append(
        problems,
        'the completed-visits CTE does not narrow on member = v_me'
      );
    end if;
    if body not like '%t.member = v_me%' then
      problems := array_append(
        problems,
        'the follow-up tasks CTE does not narrow on member = v_me'
      );
    end if;
    if body like '%p_member%' or body like '%p_rep%' then
      problems := array_append(
        problems,
        'the function takes a member/rep parameter - the rep must come from auth.uid() and nowhere else'
      );
    end if;

    /*
     * 3e. ONE ROW PER VISITED INSTITUTE. Both joins inner: `per_institute` is
     * what makes a visit-less institute absent, and `last_visit` is what makes
     * column 7 present on every row that IS there. A `left join` on either
     * would quietly put rows of dashes into a visit history.
     */
    if body not like '%join per_institute pi on pi.institute_id = r.id%'
       or body like '%left join per_institute%' then
      problems := array_append(
        problems,
        'per_institute is not joined INNER - an institute with no completed visit would appear as a row of dashes'
      );
    end if;
    if body not like '%join last_visit lv on lv.institute_id = r.id%'
       or body like '%left join last_visit%' then
      problems := array_append(
        problems,
        'last_visit is not joined INNER - Last Visit Status could be absent on a row that has visits'
      );
    end if;

    /*
     * 3f. A CALL IS NOT A VISIT. `follow_up_tasks` is read for the open task
     * behind column 10 and for nothing else, so the body must not select on the
     * call predicate at all. If a later edit wants calls in this report they
     * need a column of their own, not a line in a count.
     */
    if body like '%kind = ''call''%' then
      problems := array_append(
        problems,
        'the body matches kind = ''call'' - a call must never contribute to a visit count or a visit date'
      );
    end if;

    /*
     * 3g. The drill-down is behind the institute branch, so the grid pays for
     * none of it - 0083's idiom, and the one way this function could make the
     * screen slower than it needs to be.
     */
    if body not like '%''visits'', case when p_institute is not null then%' then
      problems := array_append(
        problems,
        'the visits payload is not behind "case when p_institute is not null" - the grid would build it on every read'
      );
    end if;

    -- 3h. All time is the default, so neither date parameter may be required.
    if body like '%Choose a From and To date%' then
      problems := array_append(
        problems,
        'the body requires a date range - all time is the default for this report'
      );
    end if;
  end if;

  -- 3i. Both halves of the ACL.
  if has_function_privilege('authenticated',
       'public.rep_visit_activity_report(date,date,text,text,text,uuid)', 'execute') is not true then
    problems := array_append(problems, 'authenticated cannot execute rep_visit_activity_report');
  end if;
  if has_function_privilege('anon',
       'public.rep_visit_activity_report(date,date,text,text,text,uuid)', 'execute') then
    problems := array_append(problems, 'anon can execute rep_visit_activity_report');
  end if;

  /*
   * 3j. 0103's function is UNTOUCHED. This migration adds a second report
   * beside the consolidated download; if its signature has moved, something in
   * this file has edited the wrong function.
   */
  if (select pg_get_function_identity_arguments(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'audit_rep_institute_activity')
     is distinct from
     'p_from date, p_to date, p_sort text, p_desc boolean, p_page integer, p_search text, p_institute uuid' then
    problems := array_append(
      problems,
      'audit_rep_institute_activity is no longer at 0103''s seven arguments - 0106 must not touch it'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0106 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0106 applied: public.rep_visit_activity_report() is installed, INVOKER, STABLE and rep-scoped.';
end $$;


commit;
