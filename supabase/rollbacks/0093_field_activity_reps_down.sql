-- =============================================================================
-- KUbeats - DOWN migration 0093
--
-- Restores `public.field_activity_report()` and `public.field_activity_detail()`
-- to 0080's five-argument forms. `p_reps uuid[]` goes away from both; the grid
-- gets `p_rep uuid` back in its place and the drill-down loses its sixth
-- argument. Nothing else changes.
--
-- ⚠ THIS IS A REDEFINITION, NOT A DROP, AND THE DIFFERENCE MATTERS. 0080's own
-- rollback would take the WHOLE Daily Field Activity report with it - both
-- functions, the grid on /activity, the drill-down panel and the two Excel
-- routes. This one leaves two working five-argument functions behind, because
-- rolling back 0093 is "undo the multi-select", not "undo the report". Running
-- 0080's rollback instead would be an outage where a reverted feature was
-- wanted.
--
-- NOTHING IS LOST. Neither function holds data - both are read-only SELECTs
-- over `profiles`, `daily_plans`, `visits`, `institutes` and
-- `rep_daily_status`, and every one of those tables is untouched here.
-- Re-applying 0093 restores the rep arrays exactly.
--
-- ⚠ CODE FIRST, THEN THIS. `getFieldActivityModel()` sends `p_reps` on every
-- call once the multi-select build is out. PostgREST resolves an RPC by the
-- argument NAMES it is given, so against the restored five-argument grid that
-- call is refused outright with PGRST202 ("Could not find the function ... in
-- the schema cache") and the Daily Field Activity card renders its error state
-- for every admin and team lead rather than degrading to an unfiltered grid.
-- So roll the deploy back first and this second - the mirror of 0093's own
-- apply-either-way note, which only holds in the forward direction.
--
-- ⚠ DROP THEN CREATE, BECAUSE THE ARGUMENT LISTS MOVE BACK. `create or replace
-- function` cannot change a return type and cannot remove a parameter any more
-- than it can add one - it would leave the array forms standing beside the
-- restored ones, and since every parameter of every one of the four defaults,
-- PostgREST would answer PGRST203 for a call both overloads accept. So each
-- array signature is dropped by its exact types, then the 0080 form is
-- created. Section 3 asserts there is exactly one function of each name
-- afterwards.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS AND ITS COMMENT WITH IT. Section 2
-- re-applies both halves and both comments for the five-argument signatures,
-- exactly as 0080 did. Without them the restored report answers "permission
-- denied for function field_activity_report" to every reader, which looks
-- nothing like a rollback and everything like an outage.
--
-- ⚠ THE BODIES BELOW ARE 0080's, BYTE FOR BYTE. Not "0093's with the array
-- clause deleted" - extracted from the file this reverts to, so a reader
-- diffing the two sees one source of truth rather than a near-miss. Every
-- load-bearing clause is therefore intact and section 3 re-asserts them: the
-- counting rule in both halves, `supervises()`, `generate_series`, the staff
-- gate naming both roles, the `rep_daily_status` join, the LATERAL on
-- `visits`, SECURITY INVOKER, STABLE and the pinned search_path.
--
-- NO DATA CHANGE, so `safeupdate` has nothing to object to: there is no DML in
-- this file at all.
--
-- RE-RUNNABLE, DELIBERATELY, UNLIKE 0093 ITSELF. 0093 carries an apply-once
-- guard because applying it twice would mean somebody had lost track of which
-- shape the database holds; a rollback that refuses to run because it has
-- already run is just an obstacle during an incident. `drop function if
-- exists` on BOTH signatures of BOTH names plus plain creates, so running this
-- against an already-rolled-back database succeeds and leaves the same two
-- five-argument functions.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Drop both shapes of both names
--
-- By exact argument types, so none of these can take something else that
-- happens to share a name. `if exists` on all four: the array forms are what
-- this reverts, and the five-argument forms are dropped too so a half-applied
-- state - or a second run of this file - lands in the same place rather than
-- failing on a name that is already there.
-- -----------------------------------------------------------------------------
drop function if exists public.field_activity_report(date,date,uuid,uuid,uuid[]);
drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]);
drop function if exists public.field_activity_report(date,date,uuid,uuid,uuid);
drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid);


-- -----------------------------------------------------------------------------
-- 2. 0080's two functions, their comments and their grants
--
-- Extracted from supabase/migrations/0080_field_activity_report.sql unchanged.
-- -----------------------------------------------------------------------------
create function public.field_activity_report(
  p_from      date,
  p_to        date,
  p_campus    uuid default null,
  p_team_lead uuid default null,
  p_rep       uuid default null
)
returns table (
  rep_id        uuid,
  rep_name      text,
  campus_id     uuid,
  the_date      date,
  meetings      integer,
  in_progress   integer,
  first_checkin timestamptz,
  last_checkout timestamptz,
  /*
   * ⚠ WHY A REPORT ABOUT MEETINGS RETURNS A WORKING STATUS.
   *
   * "Missing meeting activity must not be read as absence." A zero in a cell
   * answers "how many meetings", and on its own it is read as "this rep did
   * nothing" — which is wrong, and unfairly so, for a rep who was in the
   * office all day or on approved leave. Those are two different facts and the
   * grid cannot tell them apart without this column.
   *
   * It comes from `rep_daily_status` (0069), the rep's own recorded status for
   * that calendar day, LEFT JOINed so an unrecorded day stays null — null is
   * "nobody said", NOT "in the field", and the UI must keep those distinct
   * too. `in_field` with no meetings is a genuine zero and renders as one.
   */
  working_status text
)
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
begin
  /*
   * THE STAFF GATE. A rep is refused outright rather than handed their own
   * single row: this is a supervisor's report, and a rep reads their own day
   * on the Dashboard, where the same arithmetic already lives as
   * countHeldVisits(). `leads_report()` refuses a rep for the same reason.
   *
   * Raised rather than returning nothing, so a rep who reaches the RPC gets an
   * error a developer can see rather than an empty grid that reads like a
   * quiet week.
   */
  if not (public.is_admin() or public.is_team_lead()) then
    raise exception 'Only an admin or team lead can view the field activity report.';
  end if;

  if p_from is null or p_to is null then
    raise exception 'The field activity report needs both a from and a to date.';
  end if;

  if p_to < p_from then
    raise exception 'The to date cannot be before the from date.';
  end if;

  if (p_to - p_from) > 366 then
    raise exception 'The field activity report covers at most 366 days at a time.';
  end if;

  return query
  with reps as (
    select pr.id, pr.name, pr.campus_id
      from public.profiles pr
     where pr.role = 'rep'
       -- See the header. Belt-and-braces over profiles_select, and the clause
       -- §4 asserts is still here.
       and public.supervises(pr.id)
       and (p_campus    is null or pr.campus_id    = p_campus)
       and (p_team_lead is null or pr.team_lead_id = p_team_lead)
       and (p_rep       is null or pr.id           = p_rep)
  ),
  days as (
    /*
     * generate_series over dates resolves to the timestamptz overload, so the
     * round trip out to an instant and back through ::date is done entirely in
     * the session's zone - midnight there, plus whole calendar days, read back
     * there. Consistent in any zone, and never compared against a timestamp:
     * the join below is date-to-date against `daily_plans.date`, which is
     * already the Asia/Kolkata calendar day.
     */
    select d::date as the_date
      from generate_series(p_from, p_to, interval '1 day') d
  ),
  agg as (
    /*
     * ⚠ ONE ROW PER (member, date), AND `daily_plans` IS THE ONLY TABLE HERE.
     * No join to `visits`, by design - see the header. The unit of counting is
     * the arrival.
     *
     * RLS does the scoping: daily_plans_select is supervises(member), so a
     * team lead's aggregate contains only their own reps' arrivals whatever
     * this CTE asks for. The reps CTE then decides which of those rows can
     * find a partner.
     */
    select dp.member,
           dp.date,
           -- THE COUNTING RULE. Both halves, in this order, in both functions.
           count(*) filter (
             where dp.cancelled_at is null and dp.checkout_at is not null
           )::integer as meetings,
           /*
            * Still on site: arrived, no departure recorded, and NOT one of the
            * rows an admin or the nightly sweep marked `checkout_missing`.
            * That last test is the one clause the counting rule does not need
            * (0014's CHECK makes checkout_missing and checkout_at mutually
            * exclusive) and this one cannot do without: without it an
            * abandoned visit from three weeks ago would read as a rep who is
            * still standing in a school. It is NOT a meeting and is never
            * added to one - a later UI shows it as "pending check-out".
            */
           count(*) filter (
             where dp.cancelled_at is null
               and dp.checkin_at is not null
               and dp.checkout_at is null
               and coalesce(dp.checkout_missing, false) = false
           )::integer as in_progress,
           /*
            * The field day's two ends, and they are deliberately asymmetric
            * about completion. first_checkin is the earliest ARRIVAL whether
            * or not the visit was ever finished - a rep who checked in at
            * 09:05 and abandoned the visit still started work at 09:05, and
            * saying otherwise would move their day later by however long the
            * first visit went unclosed. last_checkout is the latest recorded
            * DEPARTURE, which only a finished visit has.
            *
            * Both skip cancelled arrivals, which are not work.
            */
           min(dp.checkin_at) filter (
             where dp.cancelled_at is null and dp.checkin_at is not null
           ) as first_checkin,
           max(dp.checkout_at) filter (
             where dp.cancelled_at is null
           ) as last_checkout
      from public.daily_plans dp
     where dp.date between p_from and p_to
     group by dp.member, dp.date
  )
  select r.id,
         r.name,
         r.campus_id,
         dd.the_date,
         coalesce(a.meetings, 0),
         coalesce(a.in_progress, 0),
         -- NOT coalesced. A day with no arrival has no first check-in, and
         -- null is the honest answer; the UI renders it as an em dash.
         a.first_checkin,
         a.last_checkout,
         /*
          * ⚠ NOT COALESCED EITHER, and this one matters more than the two
          * above. A day nobody recorded a status for is NULL, and the UI must
          * read that as "nobody said" rather than defaulting it to
          * `in_field` - inventing "in the field" for an unrecorded day would
          * turn a gap in the record into a claim about where a rep was.
          */
         rds.status as working_status
    from reps r
    cross join days dd
    left join agg a
      on a.member = r.id
     and a.date = dd.the_date
    /*
     * ⚠ LEFT, AND ON (rep, date) - the same grain as the grid itself.
     *
     * `rep_daily_status`'s primary key is (rep_id, status_date), so this join
     * can match at most one row per cell and cannot multiply the grid. It is
     * joined onto the reps x days skeleton rather than into `agg`, because a
     * status exists for days with NO arrival at all - which is precisely the
     * case it is here to explain.
     *
     * Scoped by RLS, not by a clause: this function is INVOKER and 0069's
     * `rep_daily_status_select` is
     * `is_admin() or rep_id = auth.uid() or supervises(rep_id)`, so a
     * supervisor reaches their own reps' statuses and nobody else's. §0
     * refuses to apply if that policy is missing, because its absence would
     * show as every status being null rather than as an error.
     */
    left join public.rep_daily_status rds
      on rds.rep_id = r.id
     and rds.status_date = dd.the_date
   order by r.name nulls last, dd.the_date;
end;
$fn$;

comment on function public.field_activity_report(date, date, uuid, uuid, uuid) is
  'Daily field activity: one row per rep in scope per day in the range, dense '
  '(a rep with no arrivals still gets a row of zeroes). A counted meeting is '
  'ONE daily_plans row with cancelled_at null and checkout_at not null - the '
  'same rule as countHeldVisits() on the Dashboard, and the unit is the '
  'ARRIVAL, not the visit, so an institute arrived at twice in a day counts '
  'twice and a visit reported twice counts once. READ-ONLY and SECURITY '
  'INVOKER: RLS scopes the aggregate and supervises(pr.id) scopes the rep '
  'list. Admin and team lead only; a rep is refused. working_status carries '
  'rep_daily_status (0069) for that day so a zero-meeting cell can show '
  'In-Office or On-Leave instead of reading as absence; null means nobody '
  'recorded a status and is NOT the same as in_field.';


create function public.field_activity_detail(
  /*
   * ⚠ EVERY PARAMETER DEFAULTS, AND p_from/p_to HAVE TO.
   *
   * PostgreSQL refuses "input parameters after one with a default value must
   * also have defaults", so the moment p_rep became optional the two dates
   * could not stay required in the SIGNATURE. They are still required in
   * FACT - the body raises on a null one, with the same sentence the grid
   * uses - which is the stronger guarantee anyway: PostgREST calls this by
   * NAME, so a positional default was never what stopped a caller omitting
   * an argument.
   */
  p_rep       uuid default null,
  p_from      date default null,
  p_to        date default null,
  p_campus    uuid default null,
  p_team_lead uuid default null
)
returns table (
  /*
   * ⚠ rep_id AND rep_name LEAD THE ROW, and they are here for the multi-rep
   * mode below: a panel opened from the Total row lists arrivals belonging to
   * several people, and a row that does not say whose record it is would be
   * unreadable. Single-rep mode returns them too rather than nulling them -
   * one shape, so the client never branches on which drill-down it opened.
   */
  rep_id         uuid,
  rep_name       text,
  plan_id        uuid,
  visit_id       uuid,
  the_date       date,
  institute_name text,
  purpose        text,
  checkin_at     timestamptz,
  checkout_at    timestamptz,
  duration_mins  integer,
  visit_status   text,
  status_set_to  text,
  remarks        text,
  follow_up_date date
)
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
begin
  -- Same staff gate as the grid, for the same reason.
  if not (public.is_admin() or public.is_team_lead()) then
    raise exception 'Only an admin or team lead can view the field activity report.';
  end if;

  /*
   * ⚠ AND THE REP MUST BE ONE OF THEIRS. This takes a rep id from the CALLER,
   * so without this clause a team lead could read another team's arrivals by
   * guessing a uuid. RLS would still hide them - daily_plans_select is
   * supervises(member) - but relying on that alone means the function is
   * correct only for as long as that policy is. Refusing here says so out
   * loud, and gives the caller an error rather than a confusing empty list.
   *
   * An admin passes, because supervises() answers true for everyone when
   * is_admin() does.
   *
   * ⚠ ONLY ON THE SINGLE-REP PATH. With p_rep null this is a drill-down into a
   * TOTAL, and the reps CTE below does the scoping instead - exactly the
   * filter the grid used to produce that total, which is what makes the two
   * agree. `supervises(null)` is false for a non-admin, so testing it
   * unconditionally would refuse every team lead their own Total row.
   */
  if p_rep is not null and not public.supervises(p_rep) then
    raise exception 'Not permitted for this rep.';
  end if;

  if p_from is null or p_to is null then
    raise exception 'The field activity report needs both a from and a to date.';
  end if;

  if p_to < p_from then
    raise exception 'The to date cannot be before the from date.';
  end if;

  return query
  /*
   * ⚠ THE SAME REPS-IN-SCOPE FILTER THE GRID USES, WORD FOR WORD, and that is
   * what makes a Total-row drill-down trustworthy. The grid's own `reps` CTE
   * is role='rep' + supervises() + the three filters; if this listed arrivals by
   * any other rule the panel would show a different number from the one that
   * was clicked, and nothing on screen would say which was right.
   *
   * p_rep NOT NULL  -> narrows to that rep and IGNORES p_campus/p_team_lead,
   *                    because the cell that was clicked already belongs to
   *                    them; re-applying a campus filter could empty a panel
   *                    opened from a visible number.
   * p_rep NULL      -> every rep in scope, narrowed by the report's own campus
   *                    and team-lead filters, so the row count equals the grid
   *                    total over the same range.
   *
   * INNER JOIN, not a where-in: an arrival whose member is out of scope has no
   * partner and drops, which is the same thing the grid's cross join does.
   */
  with reps as (
    select pr.id, pr.name
      from public.profiles pr
     where pr.role = 'rep'
       and public.supervises(pr.id)
       and (p_rep is null or pr.id = p_rep)
       and (p_rep is not null or p_campus    is null or pr.campus_id    = p_campus)
       and (p_rep is not null or p_team_lead is null or pr.team_lead_id = p_team_lead)
  )
  select r.id,
         r.name,
         dp.id,
         v.id,
         dp.date,
         i.name,
         dp.purpose,
         dp.checkin_at,
         dp.checkout_at,
         /*
          * Minutes on site. `public.plan_visit_minutes()` (0014) is the app's
          * single definition of this arithmetic and is used rather than a
          * second copy of the extract/60 expression - the same reasoning
          * `plan_visit_status()` is called below rather than re-written as a
          * CASE. It also clamps at zero, which a hand-written copy would not.
          *
          * Never null in this result: 0014's `daily_plans_checkout_needs_
          * checkin` makes checkin_at NOT NULL whenever checkout_at is, and the
          * predicate below requires checkout_at.
          */
         public.plan_visit_minutes(dp.checkin_at, dp.checkout_at),
         public.plan_visit_status(dp.checkin_at, dp.checkout_at, dp.checkout_missing),
         v.status_set_to,
         /*
          * One remarks column out of three, newest question first. The closing
          * report has asked for free text under three different names over the
          * life of the schema - `discussion_summary` (0005, the retired long
          * report), `notes` (0001), `employee_remarks` (0005, "How did it
          * go?") - and a report filed under any of them must render. Same
          * by-era reading `report-view.tsx` does for the student counts.
          */
         coalesce(v.employee_remarks, v.notes, v.discussion_summary),
         /*
          * The visit's follow-up if one was filed, else the arrival's. 0023
          * moved the follow-up onto Log Visit, so `visits.follow_up_date` is
          * where a current one lives; `daily_plans.follow_up_date` (0001) is
          * older and still populated on the automatic follow-up path (0053).
          */
         coalesce(v.follow_up_date, dp.follow_up_date)
    from public.daily_plans dp
    -- LEFT, not inner. See the header: an inner join breaks the count match
    -- for an institute the caller cannot read.
    left join public.institutes i
      on i.id = dp.institute_id
    -- ⚠ LATERAL + limit 1. The reason the invariant holds. See the header.
    left join lateral (
      select vv.*
        from public.visits vv
       where vv.daily_plan_id = dp.id
       order by vv.created_at desc
       limit 1
    ) v on true
    -- The scope, as a join. See the CTE above.
    join reps r
      on r.id = dp.member
   where dp.date between p_from and p_to
     -- THE COUNTING RULE, copied from the grid. Both halves.
     and dp.cancelled_at is null
     and dp.checkout_at is not null
   order by r.name nulls last, dp.date, dp.checkin_at;
end;
$fn$;

comment on function public.field_activity_detail(uuid, date, date, uuid, uuid) is
  'The arrivals behind one rep''s cells in field_activity_report() - EXACTLY '
  'the rows that function counted, one per arrival, so the drill-down and the '
  'number always agree. The LATERAL on visits is what guarantees that: an '
  'arrival reported twice is still one row. READ-ONLY and SECURITY INVOKER; '
  'staff only, and supervises(p_rep) refuses a rep outside the caller''s team.';



-- Grants, 0080 style, re-issued: the drops in section 1 took the old ones with
-- them. Nothing to public, nothing to anon, execute to a signed-in session.
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid) from public;
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid) from anon;
grant execute on function public.field_activity_report(date,date,uuid,uuid,uuid) to authenticated;

revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid) from public;
revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid) from anon;
grant execute on function public.field_activity_detail(uuid,date,date,uuid,uuid) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove the rollback landed
--
-- Fail-closed, and it checks the REVERSAL as well as the restoration: a
-- leftover array overload is the one failure that would not show until a
-- PostgREST call arrived whose named arguments both forms accept, and that
-- call is answered PGRST203 rather than resolved.
--
-- array_append() throughout, for the reason 0032, 0035 and 0041 give.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  grid     oid;
  detail   oid;
  fn       oid;
  label    text;
  outnames text[];
  body     text;
  needle   text;
begin
  grid   := to_regprocedure('public.field_activity_report(date,date,uuid,uuid,uuid)');
  detail := to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid)');

  if grid is null then
    raise exception
      '0093 rollback failed: field_activity_report(date,date,uuid,uuid,uuid) is missing';
  end if;
  if detail is null then
    raise exception
      '0093 rollback failed: field_activity_detail(uuid,date,date,uuid,uuid) is missing';
  end if;

  -- Exactly one of each name, so nothing is ambiguous to PostgREST.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'field_activity_report') <> 1 then
    problems := array_append(problems,
      'more than one public.field_activity_report remains - PostgREST would answer '
      'PGRST203 for a call every overload accepts');
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'field_activity_detail') <> 1 then
    problems := array_append(problems,
      'more than one public.field_activity_detail remains - PostgREST would answer '
      'PGRST203 for a call every overload accepts');
  end if;

  -- And neither body mentions the array parameter any more.
  foreach label in array array['report', 'detail']::text[] loop
    fn := case when label = 'report' then grid else detail end;
    select prosrc into body from pg_proc where oid = fn;

    if position('p_reps' in body) > 0 then
      problems := array_append(problems, format(
        'field_activity_%s still references p_reps - the rollback restored a body '
        'that is not 0080''s', label));
    end if;

    /*
     * INVOKER, STABLE and the pinned search_path, for the reasons 0080 §4a and
     * 0093 §5b both give at length. `like` against UNNESTED proconfig, never
     * array containment and never pg_get_functiondef().
     */
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, format(
        'field_activity_%s is SECURITY DEFINER - it must be INVOKER so RLS scopes it',
        label));
    end if;

    if (select provolatile from pg_proc where oid = fn) <> 's' then
      problems := array_append(problems, format('field_activity_%s is not STABLE', label));
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, format(
        'field_activity_%s does not pin search_path', label));
    end if;

    -- The counting rule, both halves, and the scoping clause.
    foreach needle in array array[
      'cancelled_at is null',
      'checkout_at is not null',
      'supervises'
    ]::text[] loop
      if position(needle in body) = 0 then
        problems := array_append(problems, format(
          'field_activity_%s no longer contains "%s"', label, needle));
      end if;
    end loop;
  end loop;

  -- The argument lists, back to 0080's.
  if pg_get_function_identity_arguments(grid)
     <> 'p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_rep uuid' then
    problems := array_append(problems, format(
      'field_activity_report takes (%s), expected 0080''s five arguments',
      pg_get_function_identity_arguments(grid)));
  end if;

  if pg_get_function_identity_arguments(detail)
     <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid' then
    problems := array_append(problems, format(
      'field_activity_detail takes (%s), expected 0080''s five arguments',
      pg_get_function_identity_arguments(detail)));
  end if;

  -- The OUT column lists are what this rollback must NOT have changed.
  select array_agg(u.nm order by u.ord) into outnames
    from pg_proc p,
         unnest(p.proargnames, p.proargmodes) with ordinality as u(nm, md, ord)
   where p.oid = grid and u.md = 't';

  if outnames is distinct from array[
       'rep_id', 'rep_name', 'campus_id', 'the_date',
       'meetings', 'in_progress', 'first_checkin', 'last_checkout',
       'working_status'
     ]::text[] then
    problems := array_append(problems, format(
      'field_activity_report returns (%s), expected 0080''s nine columns',
      coalesce(array_to_string(outnames, ', '), '(none)')));
  end if;

  select array_agg(u.nm order by u.ord) into outnames
    from pg_proc p,
         unnest(p.proargnames, p.proargmodes) with ordinality as u(nm, md, ord)
   where p.oid = detail and u.md = 't';

  if outnames is distinct from array[
       'rep_id', 'rep_name',
       'plan_id', 'visit_id', 'the_date', 'institute_name', 'purpose',
       'checkin_at', 'checkout_at', 'duration_mins', 'visit_status',
       'status_set_to', 'remarks', 'follow_up_date'
     ]::text[] then
    problems := array_append(problems, format(
      'field_activity_detail returns (%s), expected 0080''s fourteen columns',
      coalesce(array_to_string(outnames, ', '), '(none)')));
  end if;

  -- The grid's dense series, its staff gate and its working-status join.
  select prosrc into body from pg_proc where oid = grid;
  foreach needle in array array[
    'generate_series', 'is_admin', 'is_team_lead', 'rep_daily_status'
  ]::text[] loop
    if position(needle in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_report no longer contains "%s"', needle));
    end if;
  end loop;

  -- The drill-down's LATERAL, which is what holds the count match.
  select prosrc into body from pg_proc where oid = detail;
  if position('lateral' in lower(body)) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer joins visits through a LATERAL - a plain '
      'join emits one row per visit and breaks the count match');
  end if;

  -- Grants and comments, which the drops took with them.
  foreach label in array array[
    'public.field_activity_report(date,date,uuid,uuid,uuid)',
    'public.field_activity_detail(uuid,date,date,uuid,uuid)'
  ]::text[] loop
    if has_function_privilege('anon', label, 'EXECUTE') then
      problems := array_append(problems, format('anon can execute %s', label));
    end if;

    if not has_function_privilege('authenticated', label, 'EXECUTE') then
      problems := array_append(problems, format('authenticated cannot execute %s', label));
    end if;

    if (select proacl from pg_proc where oid = label::regprocedure) is null then
      problems := array_append(problems, format(
        '%s has a default ACL - execute is granted to PUBLIC unless it is revoked', label));
    elsif exists (
      select 1
        from pg_proc p, aclexplode(p.proacl) a
       where p.oid = label::regprocedure
         and a.grantee = 0
         and a.privilege_type = 'EXECUTE'
    ) then
      problems := array_append(problems, format('PUBLIC can execute %s', label));
    end if;

    if coalesce(obj_description(label::regprocedure, 'pg_proc'), '') = '' then
      problems := array_append(problems, format('%s has no COMMENT', label));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0093 rollback failed: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0093 rolled back: field_activity_report() and field_activity_detail() are '
    'back to 0080''s five-argument forms, p_reps is gone from both signatures and '
    'both bodies, exactly one function of each name remains so no PostgREST call '
    'is ambiguous, both are INVOKER, STABLE, search_path-pinned and READ-ONLY, '
    'both carry the counting rule and supervises(), the nine grid and fourteen '
    'detail OUT columns are unchanged, the grid is still dense with its staff '
    'gate and working_status join, the drill-down still joins visits through a '
    'LATERAL, and both are executable by authenticated, denied to anon and '
    'PUBLIC, and carry their COMMENT. ⚠ Roll the DEPLOY back too if it has not '
    'been already: a build that sends p_reps gets PGRST202 from these.';
end $$;

commit;
