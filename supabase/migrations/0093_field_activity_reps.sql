-- =============================================================================
-- KUbeats - migration 0093: the field activity report takes a SET of reps
--
-- WHAT THIS CHANGES
--
--   public.field_activity_report(date,date,uuid,uuid,uuid)
--     -> public.field_activity_report(date,date,uuid,uuid,uuid[])
--     `p_rep uuid` becomes `p_reps uuid[]`. Same nine OUT columns, same types,
--     same order, same counting rule, same scoping. One WHERE clause changes.
--
--   public.field_activity_detail(uuid,date,date,uuid,uuid)
--     -> public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])
--     KEEPS `p_rep uuid` and GAINS `p_reps uuid[]`. Same fourteen OUT columns.
--
-- NO DATA CHANGE. Nothing is inserted, updated or deleted; no table, column,
-- policy, trigger or index is touched. Two function definitions, their grants
-- and their comments. Nothing here is DML, so `safeupdate` has nothing to
-- object to and the file is legal under it as written.
--
-- -----------------------------------------------------------------------------
-- WHY: THE REPRESENTATIVE FILTER IS A MULTI-SELECT NOW
-- -----------------------------------------------------------------------------
-- The Daily Field Activity card offered one rep or all of them. A supervisor
-- comparing three people in a five-campus team could do neither: picking one
-- hides the comparison, picking none buries it in forty rows. So `/activity`'s
-- Representative control became a searchable multi-select, and "the reps the
-- reader ticked" is a SET - which `p_rep uuid` cannot carry.
--
-- The alternative was to leave the RPC alone and filter the grid in TypeScript
-- after it returned. That is the mistake this file exists to avoid, and it is
-- worth naming: the four summary cards, the Total column and the Total-column
-- drill-down are all computed from the rows the RPC hands back, so a filter
-- applied afterwards would have to be applied again, identically, in five
-- places - the model, the summary, the drill-down, the grid export and the
-- detail export - and the Excel routes build from the SAME model function, so
-- any one of them missing it would download a different report from the one on
-- screen. One clause in the SQL is one place.
--
-- ⚠ CREATE OR REPLACE IS IMPOSSIBLE HERE, AND NOT BECAUSE OF A PREFERENCE.
-- Both functions `returns table`, and `create or replace function` may not
-- change a return type; both also change their ARGUMENT LIST, and a create
-- with a different argument list is a NEW function by Postgres's rules, not a
-- replacement. The result of trying would be two overloads of each name
-- standing side by side - and PostgREST resolves an RPC by the argument NAMES
-- in the request body, so `{p_from, p_to, p_campus, p_team_lead}` (every one
-- of which both overloads accept, since every parameter defaults) would be
-- AMBIGUOUS and answer PGRST203 for a call that used to work. So: drop by
-- exact argument types, then create.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS AND ITS COMMENT WITH IT. Section 4
-- re-issues the revoke-from-public, the revoke-from-anon and the grant to
-- `authenticated` for both new signatures, and section 3's creates are each
-- followed by their COMMENT. Without the grants the report answers "permission
-- denied for function field_activity_report" to every admin and team lead,
-- which looks nothing like a migration and everything like an outage; without
-- the comments the next reader loses the counting rule. Same reasoning as
-- 0083's rollback, which records the grant half shipping broken once.
--
-- ⚠ THE `cardinality(p_reps) = 0` CLAUSE IS LOAD-BEARING. `x = any('{}')` is
-- FALSE, not true - an empty array matches nothing in SQL - so a grid asked
-- for "no reps in particular" would come back completely blank. And an empty
-- array is exactly what the app sends when the filter is cleared, because
-- "All Representatives" is the default and the default is an empty selection.
-- The app also maps empty to null before the call, so this is belt and braces
-- - and it is the belt that matters: a null and an empty array must mean the
-- same thing here, because a caller cannot tell from the screen which one the
-- client chose to send. Section 5 asserts the clause is still in the body.
--
-- ⚠ THE DETAIL FUNCTION KEEPS p_rep AS WELL AS GAINING p_reps, and it needs
-- both. They answer two different questions:
--
--   p_rep  = "the cell I clicked" - ONE rep's arrivals, campus and team-lead
--            filters deliberately ignored because the cell already belongs to
--            them. Unchanged from 0080, including `supervises(p_rep)`.
--   p_reps = "the Total I clicked" - the arrivals behind a figure that was
--            summed over the SELECTED SUBSET. Without it, a Total drill-down
--            under a three-rep selection would list every rep in scope and the
--            panel's row count would disagree with the number that was
--            clicked - which is the one failure 0080 §3 calls worse than
--            having no drill-down at all.
--
-- The precedence is p_rep first, then p_reps, then the campus/team-lead
-- scoping, and it is written as one chain of `case`-free boolean clauses so
-- the three modes cannot overlap. Section 5 asserts all three are still there.
--
-- ⚠ A FILTER STILL NARROWS AND CANNOT WIDEN. `public.supervises(pr.id)` is
-- tested ALONGSIDE p_reps, never instead of it, so a team lead passing another
-- team's rep ids gets an empty grid rather than that team. That is 0080's own
-- property and nothing here relaxes it; the integration suite proves it for
-- the array form too. The 366-day ceiling, the staff gate, the counting rule
-- and the `rep_daily_status` join are all copied forward unchanged.
--
-- SECURITY INVOKER AND STABLE, BOTH, STILL. A DEFINER rewrite would turn the
-- one explicit `supervises()` clause in each body into the only boundary -
-- 0080 §4a writes up why that is the dangerous mistake here, and section 5
-- re-asserts it rather than trusting that this file copied it correctly.
--
-- APPLY-ORDER: EITHER WAY ROUND IS SURVIVABLE, BUT CODE-FIRST IS NOT.
--
--   Migration first, code second  -> the OLD build sends `p_rep`, PostgREST
--      cannot resolve it (PGRST202) and the Daily Field Activity card renders
--      its error state until the deploy lands. Visible, recoverable, nothing
--      lost - no rep is blocked, because this is a supervisor's report.
--   Code first, migration second  -> the NEW build sends `p_reps`, which the
--      0080 function does not accept: the same PGRST202 and the same error
--      state. Symmetrical.
--
-- So unlike 0027 and unlike 0033, there is no deploy coupling to get right in
-- one particular direction: both orders produce the same temporary error on
-- one card of one screen and neither can write a wrong row, because both
-- functions are read-only. Apply this and deploy in whichever order is
-- convenient; keep the gap short.
--
-- ⚠ APPLY-ONCE. Section 1 refuses to run if `p_reps` is already in either
-- signature - a drop-then-create is naturally re-runnable and that is exactly
-- the danger: running this twice would mean somebody had lost track of which
-- of the two shapes the database holds, and the second run would silently
-- rebuild what was already there instead of saying so. Same guard, same
-- reasoning, as 0083 §1.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; it either applies whole or not at all.
--
-- ROLLBACK
--   supabase/rollbacks/0093_field_activity_reps_down.sql, which restores
--   0080's two signatures byte for byte.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Apply-once: both functions must be at 0080's signatures right now
--
-- `pg_get_function_identity_arguments` prints the argument TYPES, which is the
-- string section 2's drops have to name - so this asserts against the same
-- text the next statements use rather than against a paraphrase of it.
--
-- Checked by NAME across the whole of `public`, not by `to_regprocedure` on
-- one signature: an unexpected third overload is a state this file must refuse
-- to add to, and a signature probe would not see it.
-- -----------------------------------------------------------------------------
do $$
declare
  grid_args   text;
  detail_args text;
  overloads   integer;
begin
  select count(*) into overloads
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('field_activity_report', 'field_activity_detail');

  if overloads = 0 then
    raise exception
      '0093 cannot apply: public.field_activity_report / field_activity_detail '
      'do not exist. Apply 0080_field_activity_report.sql first.';
  end if;

  if overloads <> 2 then
    raise exception
      '0093 cannot apply: expected exactly one field_activity_report and one '
      'field_activity_detail, found % functions of those two names. Resolve the '
      'overloads first - PostgREST resolves an RPC by argument NAMES and would '
      'answer PGRST203 for an ambiguous call.', overloads;
  end if;

  select pg_get_function_identity_arguments(p.oid) into grid_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'field_activity_report';

  select pg_get_function_identity_arguments(p.oid) into detail_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'field_activity_detail';

  if grid_args like '%p_reps%' or detail_args like '%p_reps%' then
    raise exception
      '0093 has already been applied: a field activity function already takes '
      'p_reps (report: %, detail: %). Nothing to do.', grid_args, detail_args;
  end if;

  if grid_args <> 'p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_rep uuid' then
    raise exception
      '0093 cannot apply: field_activity_report has an unexpected signature '
      '(%). Expected 0080''s five arguments.', grid_args;
  end if;

  if detail_args <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid' then
    raise exception
      '0093 cannot apply: field_activity_detail has an unexpected signature '
      '(%). Expected 0080''s five arguments.', detail_args;
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Drop 0080's two forms
--
-- By their exact argument types, so neither drop can take something else that
-- happens to share the name. The ACL and the COMMENT go with each; sections 3
-- and 4 put both back.
-- -----------------------------------------------------------------------------
drop function if exists public.field_activity_report(date,date,uuid,uuid,uuid);
drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid);


-- -----------------------------------------------------------------------------
-- 3a. The grid, taking a set of reps
--
-- ⚠ THE BODY BELOW IS 0080's, WITH EXACTLY TWO EDITS: the last parameter
-- becomes `p_reps uuid[]`, and the one line that read
--
--     and (p_rep is null or pr.id = p_rep)
--
-- becomes the three-way clause quoted in the header. Nothing else moved - not
-- the staff gate, not the three range guards, not the 366-day ceiling, not the
-- counting rule, not the `generate_series` that makes the grid dense, not the
-- `rep_daily_status` join, not the ORDER BY. Copied rather than re-derived, so
-- a reader diffing the two files sees one change rather than a near-miss.
--
-- THE OUT COLUMN LIST IS BYTE-IDENTICAL, which is a requirement rather than a
-- courtesy: the data layer reads these by key and the UI by name, so a rename
-- here is a silent `undefined` on a screen rather than an error anywhere.
-- Section 5 pins all nine, in order.
-- -----------------------------------------------------------------------------
create function public.field_activity_report(
  p_from      date,
  p_to        date,
  p_campus    uuid default null,
  p_team_lead uuid default null,
  /*
   * ⚠ NULL AND '{}' MEAN THE SAME THING: every rep in scope. See the header -
   * `x = any('{}')` is false, so the cardinality test is what stops a cleared
   * filter blanking the grid. The app normalises empty to null before the
   * call; this clause is what makes that an optimisation rather than a
   * requirement.
   */
  p_reps      uuid[] default null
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
       -- §5 asserts is still here.
       and public.supervises(pr.id)
       and (p_campus    is null or pr.campus_id    = p_campus)
       and (p_team_lead is null or pr.team_lead_id = p_team_lead)
       /*
        * ⚠ THE SELECTED SET - AND THE cardinality() TEST IS NOT OPTIONAL.
        * `pr.id = any('{}'::uuid[])` is FALSE for every row, so without the
        * middle clause an empty selection would return a completely blank grid
        * rather than the whole team. "All Representatives" is the screen's
        * DEFAULT, so that is the common case, not an edge one.
        */
       and (p_reps is null or cardinality(p_reps) = 0 or pr.id = any(p_reps))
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
     * No join to `visits`, by design - see 0080's header. The unit of counting
     * is the arrival.
     *
     * RLS does the scoping: daily_plans_select is supervises(member), so a
     * team lead's aggregate contains only their own reps' arrivals whatever
     * this CTE asks for. The reps CTE then decides which of those rows can
     * find a partner - and with p_reps set, which of THOSE the reader asked
     * for.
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
            * added to one - the UI shows it as "pending check-out".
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
     * supervisor reaches their own reps' statuses and nobody else's.
     */
    left join public.rep_daily_status rds
      on rds.rep_id = r.id
     and rds.status_date = dd.the_date
   order by r.name nulls last, dd.the_date;
end;
$fn$;

comment on function public.field_activity_report(date, date, uuid, uuid, uuid[]) is
  'Daily field activity: one row per rep in scope per day in the range, dense '
  '(a rep with no arrivals still gets a row of zeroes). A counted meeting is '
  'ONE daily_plans row with cancelled_at null and checkout_at not null - the '
  'same rule as countHeldVisits() on the Dashboard, and the unit is the '
  'ARRIVAL, not the visit, so an institute arrived at twice in a day counts '
  'twice and a visit reported twice counts once. p_reps is the SET of reps the '
  'reader ticked; null OR an empty array means every rep in scope, because '
  'id = any(''{}'') is false and an empty selection is the screen''s default. '
  'READ-ONLY and SECURITY INVOKER: RLS scopes the aggregate and '
  'supervises(pr.id) scopes the rep list, so p_reps can only ever narrow what '
  'the caller could already read. Admin and team lead only; a rep is refused. '
  'working_status carries rep_daily_status (0069) for that day so a '
  'zero-meeting cell can show In-Office or On-Leave instead of reading as '
  'absence; null means nobody recorded a status and is NOT the same as '
  'in_field.';


-- -----------------------------------------------------------------------------
-- 3b. The drill-down, which now has THREE modes rather than two
--
-- ⚠ THE COUNT-MATCH INVARIANT IS STILL THE WHOLE CONTRACT, and the new mode is
-- here to keep it. 0080 had:
--
--   rows from field_activity_detail(rep, from, to)   == that rep's grid total
--   rows from field_activity_detail(null, from, to)  == the grid's grand total
--
-- and the second of those stopped being true the moment the grid gained a rep
-- subset: the grand total on screen is now the sum over the TICKED reps, while
-- a `p_rep null` drill-down listed every rep in scope. p_reps is how the panel
-- carries the selection it was opened from, so the three modes are:
--
--   p_rep not null                 -> that one rep. Campus, team lead and
--                                     p_reps all ignored; the cell already
--                                     belongs to them, and re-applying a
--                                     filter could empty a panel opened from a
--                                     visible number. `supervises(p_rep)` is
--                                     still checked, as 0080.
--   p_rep null, p_reps non-empty   -> exactly those reps. The Total under a
--                                     selection.
--   p_rep null, p_reps null/empty  -> every rep in scope, narrowed by the
--                                     report's own campus and team-lead
--                                     filters. 0080's Total, unchanged.
--
-- ⚠ AND THE SAME `cardinality() = 0` TEST, FOR THE SAME REASON - here it is
-- what makes the third mode reachable at all. Written as `p_reps is null or
-- cardinality(p_reps) = 0` guarding the campus/team-lead clauses, so an empty
-- array falls through to them rather than matching nothing.
--
-- Everything else is 0080's body unchanged: the staff gate, the
-- `supervises(p_rep)` refusal, the LEFT join on institutes, the LATERAL on
-- visits with its `limit 1`, the by-era remarks coalesce, the follow-up
-- coalesce, the counting rule and the ORDER BY. Section 5 re-asserts the
-- LATERAL, because a plain join there breaks the invariant by exactly one row
-- per twice-reported arrival and raises nothing anywhere.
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
   *
   * ⚠ p_reps IS APPENDED LAST, after p_team_lead, and that is deliberate.
   * PostgREST sends named arguments, so position is not what resolves a call -
   * but a reader diffing this against 0080 should see five arguments in their
   * original order plus one new one, not six shuffled.
   */
  p_rep       uuid default null,
  p_from      date default null,
  p_to        date default null,
  p_campus    uuid default null,
  p_team_lead uuid default null,
  /** The ticked reps behind a Total. Read only when p_rep is null. */
  p_reps      uuid[] default null
)
returns table (
  /*
   * ⚠ rep_id AND rep_name LEAD THE ROW, and they are here for the multi-rep
   * modes: a panel opened from the Total row lists arrivals belonging to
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
   *
   * ⚠ p_reps IS DELIBERATELY NOT CHECKED HERE, and that is not an omission.
   * The CTE below tests `supervises(pr.id)` for every rep it admits, so an id
   * the caller does not supervise simply finds no partner and contributes no
   * rows - the same narrowing the grid does. Raising instead would turn a
   * stale URL carrying a since-reassigned rep into an error page where an
   * empty panel is the honest answer, and p_reps can hold twenty ids where
   * p_rep holds one.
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
   * ⚠ THE SAME REPS-IN-SCOPE FILTER THE GRID USES, and that is what makes a
   * Total-row drill-down trustworthy. The grid's own `reps` CTE is role='rep'
   * + supervises() + campus + team lead + p_reps; if this listed arrivals by
   * any other rule the panel would show a different number from the one that
   * was clicked, and nothing on screen would say which was right.
   *
   * INNER JOIN below, not a where-in: an arrival whose member is out of scope
   * has no partner and drops, which is the same thing the grid's cross join
   * does.
   */
  with reps as (
    select pr.id, pr.name
      from public.profiles pr
     where pr.role = 'rep'
       and public.supervises(pr.id)
       -- Mode 1: the clicked cell. Narrows to that rep and ignores the rest.
       and (p_rep is null or pr.id = p_rep)
       /*
        * Mode 2: the Total under a selection. Only when no single rep was
        * asked for, and only when the array actually holds something -
        * `pr.id = any('{}')` is false, so an empty array has to fall through
        * to mode 3 rather than matching nothing.
        */
       and (p_rep is not null or p_reps is null or cardinality(p_reps) = 0
            or pr.id = any(p_reps))
       /*
        * Mode 3: the unfiltered Total. The report's own campus and team-lead
        * filters, exactly as 0080 - skipped on mode 1 (the cell already
        * belongs to that rep) and left in force on mode 2, because the grid
        * applied them there too.
        */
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
    -- LEFT, not inner. See 0080's header: an inner join breaks the count match
    -- for an institute the caller cannot read.
    left join public.institutes i
      on i.id = dp.institute_id
    -- ⚠ LATERAL + limit 1. The reason the invariant holds. See 0080 §3.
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

comment on function public.field_activity_detail(uuid, date, date, uuid, uuid, uuid[]) is
  'The arrivals behind a counted figure in field_activity_report() - EXACTLY '
  'the rows that function counted, one per arrival, so the drill-down and the '
  'number always agree. The LATERAL on visits is what guarantees that: an '
  'arrival reported twice is still one row. THREE modes: p_rep names the '
  'clicked cell''s rep and ignores every other filter; with p_rep null, a '
  'non-empty p_reps is the Total under the reader''s rep selection; with both '
  'absent (or p_reps empty) it is every rep in scope under the report''s campus '
  'and team-lead filters. READ-ONLY and SECURITY INVOKER; staff only, '
  'supervises(p_rep) refuses a rep outside the caller''s team, and ids in '
  'p_reps that the caller does not supervise simply contribute no rows.';


-- -----------------------------------------------------------------------------
-- 4. Grants, re-issued - the drops in section 2 took the old ones with them
--
-- 0079/0080 style, spelled out rather than inherited: nothing to public,
-- nothing to anon, execute to a signed-in session. Section 5 checks all three
-- halves on both new signatures, including the NULL-proacl case, because a
-- function with no recorded grant or revoke defaults to EXECUTE for PUBLIC -
-- so "no entry for public" is the permissive state, not the safe one.
-- -----------------------------------------------------------------------------
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid[]) from public;
revoke all on function public.field_activity_report(date,date,uuid,uuid,uuid[]) from anon;
grant execute on function public.field_activity_report(date,date,uuid,uuid,uuid[]) to authenticated;

revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from public;
revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from anon;
grant execute on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. Prove it landed the way it was meant to
--
-- Structural only, and fail-closed. Behavioural coverage - that a three-rep
-- selection returns exactly those three, that an empty array is every rep,
-- that a team lead passing another team's ids gets nothing, and that the
-- Total-column drill-down matches the grid's own total under the same
-- selection - lives in tests/integration/field-activity.test.ts, because it
-- needs authenticated sessions in three roles. The same division 0077 to 0080
-- state.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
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
  /*
   * 5a. BOTH NEW SIGNATURES EXIST, AND NEITHER OLD ONE SURVIVED.
   *
   * The second half is the one that matters. A leftover five-argument overload
   * would be invisible until a PostgREST call arrived whose named arguments
   * both forms accept - every parameter defaults on both - and that call is
   * answered PGRST203, "could not choose the best candidate function". So the
   * old signatures are asserted ABSENT rather than trusted to have dropped.
   */
  grid   := to_regprocedure('public.field_activity_report(date,date,uuid,uuid,uuid[])');
  detail := to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])');

  if grid is null then
    raise exception
      '0093 did not apply cleanly: field_activity_report(date,date,uuid,uuid,uuid[]) is missing';
  end if;
  if detail is null then
    raise exception
      '0093 did not apply cleanly: field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) is missing';
  end if;

  if to_regprocedure('public.field_activity_report(date,date,uuid,uuid,uuid)') is not null then
    problems := array_append(problems,
      '0080''s field_activity_report(...,uuid) is still present beside the new array form - '
      'PostgREST would answer PGRST203 for a call both overloads accept');
  end if;
  if to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid)') is not null then
    problems := array_append(problems,
      '0080''s field_activity_detail(uuid,date,date,uuid,uuid) is still present beside the '
      'new six-argument form - PostgREST would answer PGRST203 for an ambiguous call');
  end if;

  /*
   * 5b. INVOKER, STABLE and search_path-pinned, both functions.
   *
   *     ⚠ A DEFINER COPY IS THE DANGEROUS MISTAKE HERE, not a harmless one.
   *     Both functions read tables whose RLS is already supervisor-scoped, so
   *     DEFINER would buy nothing and would turn the one explicit
   *     supervises() clause in each body into the ONLY boundary - a team lead
   *     reading the whole company the day somebody simplifies it away.
   *
   *     VOLATILE would mean neither can be inlined or cached per statement -
   *     and would also be a lie, since both are SELECT-only.
   *
   *     ⚠ THE search_path PIN IS READ AS `LIKE 'search_path=%'` AGAINST
   *     UNNESTED proconfig, never as array containment and never through
   *     pg_get_functiondef(). This repo has had the same false alarm twice and
   *     0035 writes it up in full: the printed definition normalises the clause
   *     to ` SET search_path TO ''` so the string `search_path=` never appears
   *     in it, while `proconfig @> array['search_path=']` demands an element
   *     spelled exactly that where Postgres stores the flattened
   *     `search_path=""`. The invariant is that the CLAUSE IS PRESENT.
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

    if (select prosrc from pg_proc where oid = fn) is null then
      problems := array_append(problems, format(
        'field_activity_%s has no readable body', label));
    end if;
  end loop;

  /*
   * 5c. THE ARGUMENT LISTS, BY NAME AND TYPE.
   *
   *     PostgREST resolves an RPC by the argument NAMES in the request body,
   *     so `p_reps` spelled `p_rep_ids` here would be a PGRST202 on every load
   *     of the card rather than a type error anywhere. Asserted as the
   *     identity-argument string, which is also what section 2's drops name.
   */
  if pg_get_function_identity_arguments(grid)
     <> 'p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]' then
    problems := array_append(problems, format(
      'field_activity_report takes (%s), expected '
      '(p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[])',
      pg_get_function_identity_arguments(grid)));
  end if;

  /*
   *     ⚠ p_rep SURVIVES ALONGSIDE p_reps, and the assertion says so. The
   *     single-cell drill-down is the common case and it is the one that
   *     carries `supervises(p_rep)`; losing the parameter would make every
   *     cell click a PGRST202, which reads as the whole panel being broken.
   */
  if pg_get_function_identity_arguments(detail)
     <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]' then
    problems := array_append(problems, format(
      'field_activity_detail takes (%s), expected '
      '(p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[])',
      pg_get_function_identity_arguments(detail)));
  end if;

  /*
   * 5d. THE OUT COLUMN LISTS, BY NAME AND IN ORDER - 0080's, unchanged.
   *
   *     The data layer reads these by key and the UI by name, so a rename here
   *     is a silent `undefined` on a screen rather than a type error anywhere.
   *     This migration changes the ARGUMENTS and must not change the row, so
   *     these two blocks are copied from 0080 §4b verbatim.
   *
   *     ⚠ proargnames HOLDS THE IN PARAMETERS TOO, so the OUT names have to be
   *     filtered out of it by proargmodes - 't' is a `returns table` column,
   *     'i' is an IN argument. Comparing the whole of proargnames would be
   *     asserting the call signature and the row shape at once and reading as
   *     if it were only the latter.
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
   * 5e. ⚠ THE COUNTING RULE IS STILL IN BOTH BODIES, BOTH HALVES.
   *
   *     This is the assertion the feature's credibility rests on. The grid and
   *     the drill-down must agree, and they agree because the predicate is the
   *     same two tests written the same way in both. Drop `cancelled_at is
   *     null` from one and a cancelled arrival counts on one screen and not
   *     the other; drop `checkout_at is not null` and the report stops
   *     matching the rep's own Dashboard. Neither failure raises an error
   *     anywhere - they just produce two numbers, both plausible.
   *
   *     And supervises(), which is the scoping clause in each - the one thing
   *     that makes p_reps able to narrow and unable to widen.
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

    /*
     * ⚠ THE EMPTY-ARRAY ESCAPE, IN BOTH BODIES. `pr.id = any('{}'::uuid[])` is
     * FALSE, so a selection the reader has cleared - which is the SCREEN'S
     * DEFAULT - would return a completely blank grid and an empty drill-down
     * without raising anywhere. There is no error to notice and no row to
     * inspect: the report simply reads as a team that did nothing. This is the
     * single most likely way to break this migration by "simplifying" it, so
     * it is asserted rather than trusted to the header.
     */
    if position('cardinality(p_reps) = 0' in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_%s no longer tests cardinality(p_reps) = 0 - an empty '
        'selection would match no rep at all (id = any(''{}'') is false) and the '
        'report would read as a team that did nothing', label));
    end if;

    if position('any(p_reps)' in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_%s no longer narrows by p_reps at all - the rep filter '
        'would silently stop applying', label));
    end if;
  end loop;

  /*
   * 5f. The grid's own four: the dense grid is built from a day series, the
   *     staff gate names both staff roles, and the working-status join is what
   *     stops a zero-meeting cell reading as absence. A gate testing only
   *     is_admin() would lock out every team lead - the readers the report was
   *     asked for - and would look like a permissions bug rather than a
   *     missing clause.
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

  if position('rep_daily_status' in body) = 0 then
    problems := array_append(problems,
      'field_activity_report no longer joins rep_daily_status - every working_status '
      'would be null and a rep who was in the office all day would read as absent');
  end if;

  /*
   *     And the three filters that are NOT p_reps. The multi-select rides
   *     ALONGSIDE Quick Range / Campus / Team Lead rather than replacing any
   *     of them, so losing one here would quietly widen a filtered grid.
   */
  foreach needle in array array['p_campus', 'p_team_lead']::text[] loop
    if position(needle in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_report no longer narrows by %s - the rep multi-select '
        'rides alongside the campus and team-lead filters, not instead of them',
        needle));
    end if;
  end loop;

  /*
   * 5g. The drill-down's LATERAL, which is the only thing stopping `visits`
   *     from multiplying an arrival and breaking the count match, and its own
   *     three-mode scoping. `p_rep is not null` appearing in the body is what
   *     says modes 1 and 2/3 are still told apart; without it the clicked-cell
   *     path would start honouring the campus filter and could empty a panel
   *     opened from a visible number.
   */
  select prosrc into body from pg_proc where oid = detail;

  if position('lateral' in lower(body)) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer joins visits through a LATERAL - a plain '
      'join emits one row per visit, so an arrival reported twice breaks the count match');
  end if;

  if position('p_rep is not null' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer distinguishes the single-rep mode - the '
      'clicked-cell drill-down would start re-applying the campus and team-lead '
      'filters and could empty a panel opened from a visible number');
  end if;

  -- 5h. The index the LATERAL reads. 0018 owns it; this only checks it is there.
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
   * 5i. Grants, all three halves, on both NEW signatures - section 2's drops
   *     took the old ACLs with them, so this is checking that section 4 ran
   *     rather than that nothing changed.
   *
   *     PUBLIC is checked through proacl rather than has_function_privilege(),
   *     which takes a role name and PUBLIC is not one. grantee 0 IS public in
   *     an aclitem. A NULL proacl is flagged too: that means no grant or
   *     revoke was ever recorded, and the DEFAULT for a function is execute to
   *     PUBLIC - so null here would be the permissive case passing a test
   *     looking for an absent entry.
   */
  foreach label in array array[
    'public.field_activity_report(date,date,uuid,uuid,uuid[])',
    'public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])'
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

    -- And the comment the drop took with it. Losing it loses the counting rule
    -- for the next reader, which is the only place it is written in the
    -- database itself.
    if coalesce(obj_description(label::regprocedure, 'pg_proc'), '') = '' then
      problems := array_append(problems, format('%s has no COMMENT', label));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0093 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0093 applied: field_activity_report now takes p_reps uuid[] in place of '
    'p_rep uuid, and field_activity_detail keeps p_rep AND gains p_reps for the '
    'Total drill-down under a rep selection. 0080''s two five-argument forms are '
    'gone, so no PostgREST call can be ambiguous. Both are still INVOKER, STABLE, '
    'search_path-pinned and READ-ONLY; both carry the counting rule '
    '(cancelled_at is null and checkout_at is not null), both scope through '
    'supervises() so p_reps can only narrow, and both test cardinality(p_reps) = 0 '
    'so a cleared selection means every rep rather than none. The nine grid and '
    'fourteen detail OUT columns are unchanged; the grid is still dense via '
    'generate_series, gated to admin + team lead and carries working_status from '
    'rep_daily_status; the drill-down still joins visits through a LATERAL so the '
    'count match holds. visits_daily_plan_id_idx is present. Both are executable '
    'by authenticated, denied to anon and PUBLIC, and both carry their COMMENT.';
end $$;

commit;
