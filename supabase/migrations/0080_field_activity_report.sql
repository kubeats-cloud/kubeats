-- =============================================================================
-- KUbeats - migration 0080: the daily field activity report
--
-- WHAT THIS ADDS
--
--   public.field_activity_report(from, to, campus, team_lead, rep)
--     A DENSE grid: one row per rep in scope per calendar day in the range,
--     carrying how many meetings they held that day, how many arrivals are
--     still open, the two ends of their field day, and the working status
--     that day was recorded under.
--
--   public.field_activity_detail(rep, from, to, campus, team_lead)
--     The drill-down behind a counted number: EXACTLY the arrivals the grid
--     counted, one row each. With `rep` it is one rep's cell or row; with
--     `rep` NULL it is a TOTAL - every rep in scope under the same campus and
--     team-lead filters the grid used, so the panel's row count equals the
--     figure that was clicked whichever of the four was clicked.
--
-- Both are READ-ONLY - SELECT and nothing else. Neither inserts, updates nor
-- deletes, which is what makes this file safe to apply at any time and
-- trivial to roll back: it adds two functions and touches no row of any table.
--
-- ⚠ THE COUNTING RULE (this is the whole specification, in one line)
--
--   a counted meeting = ONE public.daily_plans row where
--                       cancelled_at is null AND checkout_at is not null
--
-- THE UNIT OF COUNTING IS THE ARRIVAL, NOT THE VISIT. That is the sentence to
-- re-read before changing either function. `public.visits` is joined ONCE, in
-- the detail function, through a LATERAL that takes at most one row - and the
-- grid does not join it at all. Counting `visits` instead would double-count
-- every arrival a rep filed two reports against, and 0033 made that shape
-- possible by dropping `daily_plans_unique_per_day`: an institute may be
-- arrived at twice in a day, each arrival its own row. One arrival is at most
-- one meeting, by construction, because the arrival IS the row being counted.
--
-- ⚠ IT IS THE DASHBOARD'S "HELD" RULE, WORD FOR WORD. `countHeldVisits()` in
-- src/lib/dashboard-metrics.ts filters on `cancelledAt == null && checkoutAt
-- != null` and this predicate is the same two tests in SQL. A rep's Dashboard
-- and their line on this report must never disagree about how many meetings
-- they held - that is the first thing a client checks and the cheapest way to
-- lose their confidence in both screens at once.
--
-- It is NOT rule 7's weekly Meetings figure, which counts
-- `daily_plans where meetings_actual = 1` - that is one of the eight weekly
-- metrics and answers "how many of my commitments did I meet". This answers
-- "how many times did a rep complete a visit on each day", which includes a
-- session, a campus visit and an Olympiad call equally. Two different
-- questions; do not reconcile them.
--
-- ⚠ `checkout_missing = true` IS NOT COUNTED, and this needs no clause of its
-- own. 0014's `daily_plans_checkout_missing_valid` already says
-- `checkout_missing = false or (checkin_at is not null and checkout_at is
-- null)`, so a row claiming the check-out is missing CANNOT carry a
-- checkout_at - and `checkout_at is not null` therefore excludes it as a
-- consequence of the schema rather than as a second test. Said out loud
-- because the exclusion is deliberate and matches Held: a visit nobody
-- checked out of has no recorded departure, and this report is about recorded
-- field time. `plan_visit_status()` calls it "Completed" and in_progress
-- below has to exclude it explicitly for exactly that reason.
--
-- DAY BUCKETING IS `daily_plans.date`, WHICH IS ALREADY THE ASIA/KOLKATA
-- CALENDAR DAY - written by the app through `todayISO()` and read back by
-- `log_visit()` through `public.app_today()` (migration 0008). No timestamp is
-- truncated anywhere in this file. Truncating `checkin_at` would be a THIRD
-- definition of "what day is it", in UTC, disagreeing with both of the two
-- that already have to be changed together.
--
-- first_checkin / last_checkout are returned as raw timestamptz. The UI
-- formats them to the IST 12-hour clock through src/lib/dates.ts, which is the
-- only place in the app allowed to format a time.
--
-- ⚠ A ZERO IS NOT AN ABSENCE, WHICH IS WHY `working_status` IS HERE
--
-- The client's spec is explicit: "missing meeting activity must not be read as
-- absence". A bare 0 in a cell answers "how many meetings" and gets read as
-- "this rep did nothing all day" - which is wrong, and unfairly so, for a rep
-- who was in the office or on approved leave. So the grid also carries that
-- rep's own recorded status for that day from `rep_daily_status` (0069), and
-- the table shows In-Office / On-Leave in place of the dashes.
--
-- THREE STATES, NOT TWO. `in_field` is a real zero and renders as one;
-- `in_office` / `on_leave` are context; and NULL means nobody recorded
-- anything, which is a fourth thing again and must not be defaulted to
-- `in_field` - inventing "in the field" for an unrecorded day would turn a gap
-- in the record into a claim about where somebody was.
--
-- ⚠ BOTH FUNCTIONS ARE SECURITY INVOKER, AND SCOPED TWICE
--
-- This is the opposite call from 0079, and for a reason worth stating. That
-- report had to be DEFINER because `leads_select` is `is_admin()`, so a team
-- lead held no privilege that would return them a single row. Here every table
-- read is already supervisor-visible:
--
--   daily_plans_select              using (public.supervises(member))   [0042]
--   profiles_select                 using (public.supervises(id))       [0042]
--   institutes_select               using (public.supervises(registered_by))
--   visits_select                   supervisor-scoped the same way
--
-- So INVOKER needs no hole punched in anything, and RLS scopes the aggregate
-- automatically. The explicit `public.supervises(pr.id)` on the reps CTE is
-- belt-and-braces on top of that, kept for two reasons: it narrows the grid's
-- rep list in the query rather than relying on a policy that a later migration
-- could widen, and it is the clause the proof block can assert the body still
-- contains. KEEP BOTH. Removing the explicit one makes the function depend
-- entirely on policies written three migrations ago; switching to DEFINER
-- would make the explicit one the ONLY boundary, which is the configuration
-- 0079 has to live with and this file does not.
--
-- The staff gate is separate and is stated in the body: a REP calling either
-- RPC directly is refused outright, exactly as `leads_report()` refuses one.
-- This is a supervisor's report; a rep reads their own day on the Dashboard.
--
-- ⚠ WHAT IT DOES NOT ADD, AND MUST NOT
--
-- No UI, no Excel, no screen. Pass 1 is the database and the data layer only.
-- No existing report, RPC, component or test is touched by this file.
--
-- ⚠ visits_daily_plan_id_idx ALREADY EXISTS - 0018 CREATED IT
--
-- §1 below is therefore a no-op against any database that has 0018, and is
-- written `if not exists` so it stays one. It is here because the detail
-- function's LATERAL is keyed on `visits.daily_plan_id` and this file should
-- say so out loud rather than silently inherit an index from a migration
-- sixty files back.
--
-- ⚠ THE ROLLBACK THEREFORE DOES NOT DROP IT. 0018's index is 0018's to drop,
-- and it serves `getUnreportedVisitFor()` and the report read paths as well as
-- this one; a rollback of a reporting feature that quietly removed it would
-- leave a slower app and nothing to explain why.
-- supabase/rollbacks/0080_field_activity_report_down.sql asserts it SURVIVED,
-- the same way 0079's rollback asserts it did not reach 0078's tables.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. ⚠ APPLY-ONCE, in one transaction, like 0075-0079: both creates are
--   bare rather than `create or replace`, so a second run fails loudly instead
--   of silently redefining. Roll back with
--   supabase/rollbacks/0080_field_activity_report_down.sql.
--
-- DEPLOY ORDER
--   0080, then the code. Nothing already shipped calls either function, so
--   applying it changes no existing behaviour - which is why this is NOT one of
--   the deploy-coupled migrations (0027, 0033) and may be applied whenever.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. The pieces this file is built on have to be here first
--
-- Checked before the creates rather than only in §4, so a database missing one
-- fails naming the cause. Both bodies are plpgsql and therefore NOT validated
-- at create time - without this block the file would apply happily against a
-- database with no `supervises()` and fail on first call from a screen.
-- -----------------------------------------------------------------------------
do $$
declare
  missing text[] := '{}';
  fn      text;
begin
  foreach fn in array array[
    'public.supervises(uuid)',
    'public.is_admin()',
    'public.is_team_lead()',
    'public.is_rep()',
    'public.plan_visit_status(timestamp with time zone,timestamp with time zone,boolean)',
    'public.plan_visit_minutes(timestamp with time zone,timestamp with time zone)'
  ]::text[] loop
    if to_regprocedure(fn) is null then
      missing := array_append(missing, fn);
    end if;
  end loop;

  foreach fn in array array[
    'daily_plans', 'visits', 'institutes', 'profiles',
    -- 0069. The working-status join below reads it; without the table the grid
    -- would fail on first call rather than here.
    'rep_daily_status'
  ]::text[] loop
    if to_regclass('public.' || fn) is null then
      missing := array_append(missing, 'public.' || fn);
    end if;
  end loop;

  /*
   * ⚠ AND IT HAS TO BE READABLE BY A SUPERVISOR UNDER INVOKER. The grid is
   * SECURITY INVOKER, so `rep_daily_status`'s own policy is what decides
   * whether the LEFT JOIN finds a row — and if that policy did not reach a
   * supervised rep, every `working_status` would come back null and the table
   * would silently read "no status recorded" for a team whose statuses are all
   * there. That is the quiet failure this check exists to make loud.
   *
   * 0069's `rep_daily_status_select` is
   *   is_admin() or rep_id = auth.uid() or supervises(rep_id)
   * which is exactly the reach the grid needs. Asserted by NAME here rather
   * than by its text, because the predicate may legitimately be reworded; what
   * must not happen is the policy going away or being narrowed to self only.
   */
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public'
       and p.tablename = 'rep_daily_status'
       and p.policyname = 'rep_daily_status_select'
  ) then
    missing := array_append(
      missing,
      'policy rep_daily_status_select [migration 0069] - without it working_status is null for every rep'
    );
  end if;

  /*
   * The five columns the counting rule and the day bucket are made of. A
   * database behind on 0014 (checkin_at / checkout_at / checkout_missing) or
   * 0049 (cancelled_at) would apply this file and then count every arrival as
   * a meeting or none at all, which is the failure mode that looks like a
   * reporting opinion rather than a missing migration.
   */
  foreach fn in array array[
    'date', 'member', 'cancelled_at', 'checkin_at', 'checkout_at', 'checkout_missing'
  ]::text[] loop
    if not exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public'
         and c.table_name = 'daily_plans'
         and c.column_name = fn
    ) then
      missing := array_append(missing, format('public.daily_plans.%s', fn));
    end if;
  end loop;

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = 'profiles'
       and c.column_name = 'team_lead_id'
  ) then
    missing := array_append(missing, 'public.profiles.team_lead_id [migration 0041]');
  end if;

  if array_length(missing, 1) > 0 then
    raise exception
      '0080 needs migrations 0014, 0018, 0041 and 0049 applied first. Missing: %',
      array_to_string(missing, ', ');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The drill-down's index
--
-- ⚠ A NO-OP ON ANY DATABASE THAT HAS 0018, WHICH IS ALL OF THEM. 0018 §5
-- already created `visits_daily_plan_id_idx` - partially, `where daily_plan_id
-- is not null`, which is strictly better for this use than a full index would
-- be: the LATERAL below looks up a KNOWN plan id, never a null one, so every
-- row the index omits is a row the lookup can never want.
--
-- `if not exists` and left in rather than deleted, because the dependency is
-- real and a reader of this file should not have to find it sixty migrations
-- back. If it is ever dropped upstream, this recreates it - full rather than
-- partial, which still answers the lookup correctly.
--
-- See the header: the rollback asserts this index SURVIVES. It is not ours.
-- -----------------------------------------------------------------------------
create index if not exists visits_daily_plan_id_idx
  on public.visits (daily_plan_id);


-- -----------------------------------------------------------------------------
-- 2. public.field_activity_report() - the dense grid
--
-- ⚠ DENSE IS THE POINT, AND IT IS WHY THIS IS A CROSS JOIN.
--
-- "Rep C did nothing on Wednesday" is the single most useful cell on a
-- supervisor's screen, and a plain `group by member, date` cannot produce it:
-- no arrival means no row means the rep silently disappears from that column,
-- indistinguishable from a rep who is not on the team. So the row set is built
-- from the ESTABLISHMENT - every rep in scope crossed with every day in the
-- range - and the counts are LEFT JOINed onto it. A rep with no activity in
-- the whole range still gets their full row of zeroes, and a day on which
-- nobody worked still gets its column.
--
-- Which is also why the UI never has to reconcile a sparse result against a
-- date range it generated itself: the grid it is handed is already rectangular,
-- exactly `reps x days`.
--
-- THE THREE FILTERS ARE EACH `p_x is null or ...`, the house idiom (0064,
-- 0055): absent means "do not narrow", never "match null". They compose - a
-- campus AND a team lead AND one rep is a legal, if redundant, request.
--
-- ⚠ A FILTER NARROWS, IT CANNOT WIDEN. `public.supervises(pr.id)` is tested
-- alongside them, not instead of them, so a team lead passing another lead's
-- id in p_team_lead gets an empty grid rather than that lead's team. The same
-- property 0064 states for its own p_member.
--
-- THE 366-DAY CEILING is a guard on the CROSS JOIN, not on taste. Twenty reps
-- over five years is 36,500 rows of mostly zeroes assembled in memory to be
-- thrown away by a screen that shows a fortnight. 366 is a leap year, so "the
-- last twelve months" always fits.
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


-- -----------------------------------------------------------------------------
-- 3. public.field_activity_detail() - the arrivals behind one rep's cells
--
-- ⚠ THE COUNT-MATCH INVARIANT IS THE WHOLE CONTRACT OF THIS FUNCTION.
--
--   rows from field_activity_detail(rep, from, to)
--     == sum of that rep's `meetings` in the grid over the same range
--
-- A drill-down that disagrees with the number it drills into is worse than no
-- drill-down: it makes a client distrust both figures and there is no way to
-- tell from the screen which one is wrong. Two things hold it:
--
--   1. THE SAME PREDICATE, written the same way. `dp.cancelled_at is null and
--      dp.checkout_at is not null` - copied, not paraphrased. §4 asserts both
--      bodies still contain both halves.
--
--   2. ⚠ THE LATERAL, WHICH IS WHY `visits` CANNOT MULTIPLY A ROW. 0033 made
--      two visits against one arrival possible and `log_visit()` has written
--      `visits.daily_plan_id` since; a plain `left join public.visits v on
--      v.daily_plan_id = dp.id` would emit one row per VISIT, so an arrival
--      reported twice would appear twice here and the invariant would break by
--      exactly one. `limit 1` inside a LATERAL makes the cardinality of the
--      result the cardinality of `daily_plans`, structurally. Do not unroll it
--      into a plain join, however much simpler it looks.
--
--      `order by vv.created_at desc` - the LATEST report wins, which is the
--      same choice `getUnreportedVisitFor()` makes and the one a reader
--      expects: a correction filed after the fact is the current truth.
--
-- ⚠ THE INSTITUTE JOIN IS LEFT, AND THAT IS ALSO THE INVARIANT.
--
-- `institutes_select` is `supervises(registered_by)` (0042), which is NOT the
-- same question as `supervises(dp.member)`. An institute reassigned to a rep
-- on another team (0062 lets an admin do exactly that) leaves a historical
-- arrival whose institute row the caller cannot read - and an INNER JOIN would
-- silently DROP that arrival, making the drill-down one row shorter than the
-- count it came from. LEFT JOIN keeps the arrival and returns a null name,
-- which is the house convention CLAUDE.md states for this exact case: a
-- scoping fault reads as "Not in your campus", never as a deleted row and
-- never as a missing line.
--
-- EVERY ROW HERE WAS COUNTED. The predicate is the counting rule, so a
-- scheduled, in-progress, abandoned or cancelled arrival is not in this
-- result at all. `visit_status` is therefore always 'Completed' today; it is
-- returned anyway, from `plan_visit_status()` rather than as a literal, so
-- that the day the predicate widens the column is already telling the truth.
-- -----------------------------------------------------------------------------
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


-- Grants, 0079 style: nothing to public, nothing to anon, execute to a session.
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid) from public;
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid) from anon;
grant execute on function public.field_activity_report(date,date,uuid,uuid,uuid) to authenticated;

revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid) from public;
revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid) from anon;
grant execute on function public.field_activity_detail(uuid,date,date,uuid,uuid) to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural only, and fail-closed. Behavioural coverage - that a team lead
-- sees only their reps, that an admin sees everyone, that a rep is refused,
-- that the counts match seeded arrivals state by state, and that the count
-- match invariant holds - lives in tests/integration/field-activity.test.ts,
-- because it needs authenticated sessions in three roles. The same division
-- 0077, 0078 and 0079 state.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems   text[] := '{}';
  grid       oid;
  detail     oid;
  fn         oid;
  label      text;
  outnames   text[];
  body       text;
  needle     text;
begin
  grid   := to_regprocedure('public.field_activity_report(date,date,uuid,uuid,uuid)');
  detail := to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid)');

  if grid is null then
    raise exception '0080 did not apply cleanly: field_activity_report() is missing';
  end if;
  if detail is null then
    raise exception '0080 did not apply cleanly: field_activity_detail() is missing';
  end if;

  /*
   * 4a. INVOKER and STABLE, both functions.
   *
   *     ⚠ A DEFINER COPY IS THE DANGEROUS MISTAKE HERE, not a harmless one.
   *     Both functions read tables whose RLS is already supervisor-scoped, so
   *     DEFINER would buy nothing and would turn the one explicit
   *     supervises() clause in each body into the ONLY boundary - a team lead
   *     reading the whole company the day somebody simplifies it away. This is
   *     the exact inverse of 0079's assertion, which insists on DEFINER
   *     because its table is admin-only; the two must not be copied onto each
   *     other.
   *
   *     VOLATILE would mean neither can be inlined or cached per statement -
   *     and would also be a lie, since both are SELECT-only.
   */
  foreach label in array array['report', 'detail']::text[] loop
    fn := case when label = 'report' then grid else detail end;

    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, format(
        'field_activity_%s is SECURITY DEFINER - it must be INVOKER so RLS scopes it; '
        'as DEFINER its one supervises() clause becomes the only boundary', label));
    end if;

    if (select provolatile from pg_proc where oid = fn) <> 's' then
      problems := array_append(problems, format(
        'field_activity_%s is not STABLE', label));
    end if;

    if (select prosrc from pg_proc where oid = fn) is null then
      problems := array_append(problems, format(
        'field_activity_%s has no readable body', label));
    end if;
  end loop;

  /*
   * 4b. THE OUT COLUMN LISTS, BY NAME AND IN ORDER.
   *
   *     The data layer reads these by key and the UI will read them by name,
   *     so a rename here is a silent undefined on a screen rather than a type
   *     error anywhere. Pinned for the same reason 0079 pins its six.
   *
   *     ⚠ proargnames HOLDS THE IN PARAMETERS TOO, unlike 0079's, which has
   *     none. So the OUT names have to be filtered out of it by proargmodes -
   *     't' is a `returns table` column, 'i' is an IN argument. Comparing the
   *     whole of proargnames would be asserting the call signature and the row
   *     shape at once and reading as if it were only the latter.
   */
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
      'field_activity_report returns (%s), expected exactly '
      '(rep_id, rep_name, campus_id, the_date, meetings, in_progress, first_checkin, '
      'last_checkout, working_status)',
      coalesce(array_to_string(outnames, ', '), '(none)')
    ));
  end if;

  select array_agg(u.nm order by u.ord) into outnames
    from pg_proc p,
         unnest(p.proargnames, p.proargmodes) with ordinality as u(nm, md, ord)
   where p.oid = detail and u.md = 't';

  /*
   * ⚠ rep_id AND rep_name LEAD, and the ORDER is asserted, not just the set.
   * A multi-rep panel reads the first two columns to say whose arrival each
   * row is; appending them at the end instead would still satisfy a
   * set-comparison and would silently shift every other column's position for
   * anything reading this positionally.
   */
  if outnames is distinct from array[
       'rep_id', 'rep_name',
       'plan_id', 'visit_id', 'the_date', 'institute_name', 'purpose',
       'checkin_at', 'checkout_at', 'duration_mins', 'visit_status',
       'status_set_to', 'remarks', 'follow_up_date'
     ]::text[] then
    problems := array_append(problems, format(
      'field_activity_detail returns (%s), expected exactly '
      '(rep_id, rep_name, plan_id, visit_id, the_date, institute_name, purpose, '
      'checkin_at, checkout_at, duration_mins, visit_status, status_set_to, '
      'remarks, follow_up_date)',
      coalesce(array_to_string(outnames, ', '), '(none)')
    ));
  end if;

  /*
   * 4c. ⚠ THE COUNTING RULE IS STILL IN BOTH BODIES, BOTH HALVES.
   *
   *     This is the assertion the feature's credibility rests on. The grid and
   *     the drill-down must agree, and they agree because the predicate is the
   *     same two tests written the same way in both. Drop `cancelled_at is
   *     null` from one and a cancelled arrival counts on one screen and not
   *     the other; drop `checkout_at is not null` and the report stops
   *     matching the rep's own Dashboard. Neither failure raises an error
   *     anywhere - they just produce two numbers, both plausible.
   *
   *     And supervises(), which is the scoping clause in each.
   */
  foreach label in array array['report', 'detail']::text[] loop
    fn := case when label = 'report' then grid else detail end;
    select prosrc into body from pg_proc where oid = fn;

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

  /*
   * 4d. The grid's own three: the dense grid is built from a day series, and
   *     the staff gate names both staff roles. A gate testing only is_admin()
   *     would lock out every team lead - the readers the report was asked for
   *     - and would look like a permissions bug rather than a missing clause.
   */
  select prosrc into body from pg_proc where oid = grid;

  foreach needle in array array[
    'generate_series', 'is_admin', 'is_team_lead'
  ]::text[] loop
    if position(needle in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_report no longer contains "%s" - without the series the '
        'grid goes sparse and a rep with no arrivals vanishes from the report', needle));
    end if;
  end loop;

  /*
   * And the working-status join, which is what stops a zero-meeting cell
   * reading as absence. Its loss would not raise anywhere: `working_status`
   * would simply be null for every cell and the table would say "no status
   * recorded" for a whole team whose statuses are all on record.
   */
  if position('rep_daily_status' in body) = 0 then
    problems := array_append(problems,
      'field_activity_report no longer joins rep_daily_status - every working_status '
      'would be null and a rep who was in the office all day would read as absent');
  end if;

  -- The drill-down's LATERAL, which is the only thing stopping `visits` from
  -- multiplying an arrival and breaking the count match. See §3.
  select prosrc into body from pg_proc where oid = detail;
  if position('lateral' in lower(body)) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer joins visits through a LATERAL - a plain '
      'join emits one row per visit, so an arrival reported twice breaks the count match');
  end if;

  -- 4e. The index the LATERAL reads. 0018 owns it; this only checks it is there.
  if not exists (
    select 1
      from pg_index ix
      join pg_class c on c.oid = ix.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'visits_daily_plan_id_idx'
       and ix.indrelid = 'public.visits'::regclass
  ) then
    problems := array_append(problems,
      'visits_daily_plan_id_idx is missing from public.visits');
  end if;

  /*
   * 4f. Grants, all three halves, on both functions.
   *
   *     PUBLIC is checked through proacl rather than has_function_privilege(),
   *     which takes a role name and PUBLIC is not one. grantee 0 IS public in
   *     an aclitem. A NULL proacl is flagged too: that means no grant or
   *     revoke was ever recorded, and the DEFAULT for a function is execute to
   *     PUBLIC - so null here would be the permissive case passing a test
   *     looking for an absent entry.
   */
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
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0080 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0080 applied: field_activity_report() and field_activity_detail() are both '
    'INVOKER, STABLE and READ-ONLY, both carry the Option-A counting rule '
    '(cancelled_at is null and checkout_at is not null) and scope through '
    'supervises(); the grid is dense via generate_series and gated to admin + '
    'team lead; the drill-down joins visits through a LATERAL so the count '
    'match holds; the grid carries working_status from rep_daily_status so a '
    'zero-meeting day is not read as absence; visits_daily_plan_id_idx is '
    'present; both are executable by authenticated and denied to anon and PUBLIC.';
end $$;

commit;
