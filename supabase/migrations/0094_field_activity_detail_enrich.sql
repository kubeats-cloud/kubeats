-- =============================================================================
-- KUbeats - migration 0094: the field activity drill-down carries the institute
--
-- WHAT THIS CHANGES
--
--   public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])
--     -> the SAME six arguments, and ELEVEN more OUT columns.
--     0093's fourteen are unchanged, in order, by name and by type. Added:
--       institute_id uuid, institute_type text,
--       checkin_lat / checkin_lng / checkin_accuracy,
--       checkin_location_manual, checkin_manual_reason,
--       checkout_lat / checkout_lng / checkout_accuracy,
--       institute_visit_count integer
--
-- public.field_activity_report() IS NOT TOUCHED. The summary grid is a count
-- per rep per day and gains nothing from any of this; this file names only the
-- drill-down, so a reader diffing it against 0093 sees one function change.
--
-- NO DATA CHANGE. Nothing is inserted, updated or deleted; no table, column,
-- policy, trigger or index is created or dropped. One function definition, its
-- grant and its comment. Nothing here is DML, so `safeupdate` has nothing to
-- object to and the file is legal under it as written.
--
-- -----------------------------------------------------------------------------
-- WHY: THE PANEL ANSWERED "WHEN" AND NOT "WHERE", AND NEVER "HOW OFTEN"
-- -----------------------------------------------------------------------------
-- The drill-down listed an arrival's institute, purpose, times, duration and
-- status. A supervisor reading it then had three questions it could not
-- answer, each of which sent them to another screen:
--
--   * WHAT KIND of institute is this - a school, a coaching centre, a
--     consultant? The three are worked completely differently, and the name
--     alone does not say.
--   * WHERE did the rep actually stand, at arrival and at departure? The
--     coordinates are on `daily_plans` already (0014, 0015, 0018) and every
--     other admin-facing surface prints them; this one did not.
--   * HOW MANY TIMES has anybody been to this school, ever? A second meeting
--     and a fourteenth read identically in a list of one day's work.
--
-- All three are facts about the institute behind the arrival, and all three are
-- one join and one subquery away from rows the function already returns. So
-- they go in the row rather than into a second round trip per record - a panel
-- showing 25 records would otherwise make 25 more requests to show a badge.
--
-- -----------------------------------------------------------------------------
-- ⚠ THE LIFETIME COUNT IS SCOPED BY RLS AND BY NOTHING ELSE
-- -----------------------------------------------------------------------------
-- `institute_visit_count` is a plain correlated subquery over
-- `public.daily_plans` inside a SECURITY INVOKER function, and that is the
-- whole of its access control:
--
--   * an ADMIN sees every rep's arrivals, so the count is the institute's
--     true lifetime total;
--   * a TEAM LEAD sees `supervises(member)`, so the count is what THEIR OWN
--     REPS have done at that institute;
--
-- and those are two different, both-correct answers to "total visits" asked by
-- two different readers. `daily_plans_select` is the policy that decides it.
--
-- ⚠ DO NOT MAKE THIS SECURITY DEFINER AND DO NOT ADD A GRAND-TOTAL PATH. Both
-- would show a team lead a number built from rows they may not read, and the
-- number is a real signal: "this school has been visited eleven times" tells a
-- lead something about reps whose work is deliberately not theirs to see. The
-- function stays INVOKER, the subquery stays a subquery, and the role is never
-- special-cased - which is also why there is no `is_admin()` branch anywhere
-- near the count. Section 4 asserts INVOKER rather than trusting it.
--
-- ⚠ AND IT IS KEYED ON `dp.institute_id`, NOT ON `i.id`. The join to
-- `institutes` is LEFT on purpose - 0080's header explains it - so that an
-- arrival whose institute the caller cannot read SURVIVES rather than
-- shortening the panel below the number that was clicked. On exactly those
-- rows `i.id` is null, so a count keyed on it would be 0: a visible wrong
-- number printed beside "Not in your campus", where the honest answer is the
-- arrivals the caller can actually read. `daily_plans.institute_id` is NOT NULL
-- (0001), so keying on it is always defined, and RLS still scopes the rows it
-- counts.
--
-- THE COUNTING RULE IS THE DETAIL'S OWN, both halves:
--   `dp2.cancelled_at is null and dp2.checkout_at is not null`
-- - a COMPLETED arrival, the same predicate the function's own WHERE clause
-- uses, so "total visits" counts the same thing the report counts. What it
-- does NOT carry is the date range: this is a lifetime figure, from the day the
-- institute was registered to now, which is the question it was asked.
--
-- (A scheduled-but-never-held arrival is therefore not counted. Counting those
-- too is one clause away - drop `checkout_at is not null` - but it would be a
-- different number under the same label, so it is left as COMPLETED.)
--
-- -----------------------------------------------------------------------------
-- ⚠ DROP THEN CREATE, BECAUSE THE OUT TABLE MOVES
-- -----------------------------------------------------------------------------
-- `create or replace function` cannot change a return type, and a `returns
-- table` column list IS the return type - so replacing in place fails with
-- 42P13, "cannot change return type of existing function". The exact
-- six-argument signature is therefore dropped first and recreated.
--
-- ⚠ BY ITS EXACT ARGUMENT TYPES, AND THE PROOF COUNTS THE OVERLOADS
-- AFTERWARDS. Every parameter of this function defaults, so a leftover
-- overload is not a harmless duplicate: PostgREST resolves an RPC by the
-- argument NAMES in the request body, and a call both forms accept is answered
-- PGRST203, "could not choose the best candidate function". That is invisible
-- until a reader opens the panel. Section 4 asserts exactly ONE function named
-- `field_activity_detail` exists when this file finishes.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS AND ITS COMMENT WITH IT. Section 3
-- re-applies both halves of the grant and the comment, exactly as 0093 did.
-- Without them the drill-down answers "permission denied for function
-- field_activity_detail" to every reader.
--
-- DEPLOY COUPLING: NONE, IN EITHER DIRECTION.
--   Migration first, code second -> the old build reads the fourteen columns it
--      knows and ignores the eleven it does not. The panel renders exactly as
--      it does today.
--   Code first, migration second -> the new build reads `institute_type`,
--      `institute_visit_count` and the location columns as `undefined`. The
--      type badge and the Total-visits stat do not render, the location rows
--      say what they say when a position was never captured, and nothing
--      throws. Degraded, not broken.
-- Apply this and deploy in whichever order is convenient; keep the gap short.
-- `npm run check:schema` cannot see this file - it adds no column to any table
-- - so the proof block below is what says it landed.
--
-- ⚠ APPLY-ONCE. Section 1 refuses to run if the OUT table already carries
-- `institute_visit_count`. A drop-then-create is naturally re-runnable and
-- that is exactly the danger: a second run would silently rebuild what was
-- already there instead of saying so. Same guard, same reasoning, as 0093 §1
-- and 0083 §1.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; it either applies whole or not at all.
--
-- ROLLBACK
--   supabase/rollbacks/0094_field_activity_detail_enrich_down.sql, which
--   restores 0093's six-argument fourteen-column form byte for byte.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Apply-once: the function must be at 0093's shape right now
--
-- Checked by NAME across the whole of `public`, not by `to_regprocedure` on one
-- signature: an unexpected second overload is a state this file must refuse to
-- add to, and a signature probe would not see it.
--
-- The row SHAPE is read from `proargnames`/`proargmodes` rather than from
-- `pg_get_functiondef()`, for the same reason section 4 does: the printed
-- definition is normalised text, and the invariant here is which columns exist.
-- -----------------------------------------------------------------------------
do $$
declare
  overloads   integer;
  detail_args text;
  outnames    text[];
begin
  select count(*) into overloads
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'field_activity_detail';

  if overloads = 0 then
    raise exception
      '0094 cannot apply: public.field_activity_detail does not exist. Apply '
      '0080_field_activity_report.sql and 0093_field_activity_reps.sql first.';
  end if;

  if overloads <> 1 then
    raise exception
      '0094 cannot apply: expected exactly one field_activity_detail, found %. '
      'Resolve the overloads first - PostgREST resolves an RPC by argument '
      'NAMES and would answer PGRST203 for an ambiguous call.', overloads;
  end if;

  select pg_get_function_identity_arguments(p.oid) into detail_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'field_activity_detail';

  if detail_args
     <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]' then
    raise exception
      '0094 cannot apply: field_activity_detail has an unexpected signature '
      '(%). Expected 0093''s six arguments - this migration changes the OUT '
      'table and leaves the arguments exactly as they are.', detail_args;
  end if;

  select array_agg(u.nm order by u.ord) into outnames
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace,
         unnest(p.proargnames, p.proargmodes) with ordinality as u(nm, md, ord)
   where n.nspname = 'public'
     and p.proname = 'field_activity_detail'
     and u.md = 't';

  if outnames @> array['institute_visit_count']::text[] then
    raise exception
      '0094 has already been applied: field_activity_detail already returns '
      'institute_visit_count. Nothing to do.';
  end if;

  if outnames is distinct from array[
       'rep_id', 'rep_name',
       'plan_id', 'visit_id', 'the_date', 'institute_name', 'purpose',
       'checkin_at', 'checkout_at', 'duration_mins', 'visit_status',
       'status_set_to', 'remarks', 'follow_up_date'
     ]::text[] then
    raise exception
      '0094 cannot apply: field_activity_detail returns (%), expected exactly '
      '0093''s fourteen columns. This migration APPENDS to that list and must '
      'start from it.', coalesce(array_to_string(outnames, ', '), '(none)');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Drop 0093's form, and recreate it with the wider row
--
-- By its exact argument types, so the drop cannot take something else that
-- happens to share the name. The ACL and the COMMENT go with it; section 3
-- puts both back.
-- -----------------------------------------------------------------------------
drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]);

-- ⚠ THE BODY BELOW IS 0093's, WITH EXACTLY TWO EDITS: eleven columns appended
-- to the `returns table` list, and eleven expressions appended to the SELECT
-- list in the same order. Nothing else moved.
--
-- Not the staff gate, not `supervises(p_rep)`, not the three range guards, not
-- the `reps` CTE and its three modes, not the LEFT join on institutes, not the
-- LATERAL on visits with its `limit 1`, not the by-era remarks coalesce, not
-- the follow-up coalesce, not the counting rule, not the ORDER BY. Copied
-- rather than re-derived, so a reader diffing the two files sees the appended
-- columns rather than a near-miss. Section 4 re-asserts every one of those
-- clauses, because each of them fails silently.
create function public.field_activity_detail(
  /*
   * ⚠ UNCHANGED FROM 0093, INCLUDING THE DEFAULTS AND THE ORDER. PostgreSQL
   * refuses "input parameters after one with a default value must also have
   * defaults", so p_from/p_to could not stay required in the SIGNATURE once
   * p_rep became optional; they are still required in FACT, because the body
   * raises on a null one. This migration changes the OUT table and must not
   * move an argument: PostgREST calls this by NAME, and a renamed or reordered
   * parameter is a PGRST202 on every click of the panel.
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
   * ⚠ 0093's FOURTEEN FIRST, IN ORDER. The data layer reads these by key and
   * the UI by name, so a rename is a silent `undefined` on a screen rather
   * than an error anywhere - and anything reading the row positionally (the
   * Excel sheet's column widths, say) depends on the order as well. Section 4
   * pins all twenty-five, in order.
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
  follow_up_date date,

  /*
   * ⚠ APPENDED, NEVER INTERLEAVED. Putting `institute_id` next to
   * `institute_name` would read better and would shift every column after it
   * by one, which is why it is here instead.
   *
   * `institute_id` is `dp.institute_id` rather than `i.id`, so it is present
   * even on an arrival whose institute the caller cannot read - the status
   * history behind it is readable by everyone (`institute_status_history`'s
   * select policy is `using (true)`, 0011), so the id is still worth having.
   */
  institute_id   uuid,
  /** school / coaching / consultant (0001). Null when the institute is unreadable. */
  institute_type text,

  /*
   * WHERE THE REP STOOD, at arrival and at departure, straight off the plan
   * row: lat/lng from 0014, accuracy from 0015, the manual-location escape
   * from 0018.
   *
   * ⚠ THE ESCAPE IS RETURNED, NOT HIDDEN. `checkin_location_manual` means the
   * rep checked in with no fix at all and typed a reason, and an override
   * nobody can see is a bypass - CLAUDE.md's rule for `enforce_checkin_located`
   * (FO012) is a logged escape, never a silent one. So both halves travel
   * together and the panel prints the reason beside the missing coordinates.
   *
   * The location-hidden-during-a-visit rule does not apply to any of this:
   * that rule is about what a REP sees MID-VISIT. This is a supervisor reading
   * a finished record, which is the case the rule explicitly keeps.
   */
  checkin_lat             double precision,
  checkin_lng             double precision,
  checkin_accuracy        double precision,
  checkin_location_manual boolean,
  checkin_manual_reason   text,
  checkout_lat            double precision,
  checkout_lng            double precision,
  checkout_accuracy       double precision,

  /*
   * ⚠ LIFETIME, RLS-SCOPED, AND NOT THE SAME NUMBER FOR EVERY READER. See the
   * header: an admin gets the institute's true total and a team lead gets
   * their own reps' total, because the subquery that produces it is an
   * ordinary read inside an INVOKER function. Both are correct answers to the
   * question each of them asked.
   */
  institute_visit_count   integer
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
         coalesce(v.follow_up_date, dp.follow_up_date),

         /* ---- 0094's eleven, in the OUT table's order ------------------- */

         /*
          * dp.institute_id, not i.id: NOT NULL (0001) and therefore present
          * even on the LEFT-join miss, which is the row that most needs an id
          * the client can still ask the status history about.
          */
         dp.institute_id,
         i.type,

         dp.checkin_lat,
         dp.checkin_lng,
         dp.checkin_accuracy,
         /*
          * `coalesce(..., false)` because the column is `not null default
          * false` (0018), and this keeps that promise in the ROW as well: a
          * three-state boolean on the client - true, false, unknown - would
          * make "was this a manual check-in?" a question with no answer, where
          * the honest answer for every row here is one of the first two.
          */
         coalesce(dp.checkin_location_manual, false),
         dp.checkin_manual_reason,
         dp.checkout_lat,
         dp.checkout_lng,
         dp.checkout_accuracy,

         /*
          * ⚠ THE LIFETIME COUNT. A correlated subquery, deliberately: it is
          * scoped by `daily_plans_select` and by nothing else, which is what
          * makes an admin's total and a team lead's total two different and
          * both-correct numbers. See the header for why this must never become
          * SECURITY DEFINER or grow a role branch.
          *
          * THE DETAIL'S OWN COUNTING RULE, BOTH HALVES - a COMPLETED arrival -
          * so "total visits" counts the same thing the report counts. And NO
          * DATE BOUND, which is the point: from registration to now.
          *
          * `daily_plans_institute_idx` (0001) is the index this reads; section
          * 4 checks it is still there.
          */
         (select count(*)
            from public.daily_plans dp2
           where dp2.institute_id = dp.institute_id
             and dp2.cancelled_at is null
             and dp2.checkout_at is not null)::integer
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


-- -----------------------------------------------------------------------------
-- 3. The comment and the grants, re-issued - the drop in section 2 took the
--    old ones with it
--
-- 0093 style, spelled out rather than inherited: nothing to public, nothing to
-- anon, execute to a signed-in session. Section 4 checks all three halves,
-- including the NULL-proacl case, because a function with no recorded grant or
-- revoke defaults to EXECUTE for PUBLIC - so "no entry for public" is the
-- permissive state, not the safe one.
-- -----------------------------------------------------------------------------
comment on function public.field_activity_detail(uuid, date, date, uuid, uuid, uuid[]) is
  'The arrivals behind a counted figure in field_activity_report() - EXACTLY '
  'the rows that function counted, one per arrival, so the drill-down and the '
  'number always agree. The LATERAL on visits is what guarantees that: an '
  'arrival reported twice is still one row. THREE modes: p_rep names the '
  'clicked cell''s rep and ignores every other filter; with p_rep null, a '
  'non-empty p_reps is the Total under the reader''s rep selection; with both '
  'absent (or p_reps empty) it is every rep in scope under the report''s campus '
  'and team-lead filters. Each row also carries the INSTITUTE behind the '
  'arrival (0094): its id and type, the check-in and check-out coordinates, '
  'accuracy and manual-location escape from the plan row, and '
  'institute_visit_count - COMPLETED arrivals at that institute over all time, '
  'with no date bound. That count is scoped by RLS and by nothing else, so an '
  'admin gets the institute''s true total and a team lead gets their own reps'' '
  'total; both are correct answers to the question each asked, and it must '
  'never be made SECURITY DEFINER or given a role branch. READ-ONLY and '
  'SECURITY INVOKER; staff only, supervises(p_rep) refuses a rep outside the '
  'caller''s team, and ids in p_reps that the caller does not supervise simply '
  'contribute no rows.';

revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from public;
revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from anon;
grant execute on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural, fail-closed, plus one behavioural probe: the function must be
-- callable and its body must PLAN, because a subquery that cannot be planned
-- would otherwise only be discovered by a reader opening the panel.
--
-- The rest of the behaviour - that a lead's count is their own reps' and an
-- admin's is everyone's - lives in tests/integration/field-activity.test.ts,
-- because it needs authenticated sessions in three roles. The same division
-- 0077 to 0093 state.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems  text[] := '{}';
  detail    oid;
  overloads integer;
  outnames  text[];
  body      text;
  needle    text;
  probe     integer;
begin
  /*
   * 4a. EXACTLY ONE FUNCTION OF THIS NAME, and it is the six-argument form.
   *
   * The count is the half that matters. A leftover overload would be invisible
   * until a PostgREST call arrived whose named arguments both forms accept -
   * every parameter defaults - and that call is answered PGRST203, "could not
   * choose the best candidate function".
   */
  detail := to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])');

  if detail is null then
    raise exception
      '0094 did not apply cleanly: '
      'field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) is missing';
  end if;

  select count(*) into overloads
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'field_activity_detail';

  if overloads <> 1 then
    problems := array_append(problems, format(
      'there are now %s functions named field_activity_detail - PostgREST would '
      'answer PGRST203 for a call more than one of them accepts', overloads));
  end if;

  /*
   * 4b. THE ARGUMENT LIST IS 0093's, UNTOUCHED.
   *
   *     PostgREST resolves an RPC by the argument NAMES in the request body,
   *     so a parameter renamed here would be a PGRST202 on every click of the
   *     panel rather than a type error anywhere.
   */
  if pg_get_function_identity_arguments(detail)
     <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]' then
    problems := array_append(problems, format(
      'field_activity_detail takes (%s), expected '
      '(p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]) '
      '- 0094 changes the OUT table and must not move an argument',
      pg_get_function_identity_arguments(detail)));
  end if;

  /*
   * 4c. THE OUT COLUMN LIST: 0093's fourteen in their original order, then
   *     0094's eleven.
   *
   *     ⚠ THE ORDER IS ASSERTED, NOT JUST THE SET. The data layer reads these
   *     by key, but the Excel sheet's widths and `rep_id`/`rep_name` leading a
   *     multi-rep panel are positional facts - and a set comparison would pass
   *     happily while every column after `institute_name` had shifted by one.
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
   where p.oid = detail and u.md = 't';

  if outnames is distinct from array[
       'rep_id', 'rep_name',
       'plan_id', 'visit_id', 'the_date', 'institute_name', 'purpose',
       'checkin_at', 'checkout_at', 'duration_mins', 'visit_status',
       'status_set_to', 'remarks', 'follow_up_date',
       'institute_id', 'institute_type',
       'checkin_lat', 'checkin_lng', 'checkin_accuracy',
       'checkin_location_manual', 'checkin_manual_reason',
       'checkout_lat', 'checkout_lng', 'checkout_accuracy',
       'institute_visit_count'
     ]::text[] then
    problems := array_append(problems, format(
      'field_activity_detail returns (%s), expected 0093''s fourteen columns in '
      'order followed by institute_id, institute_type, checkin_lat, checkin_lng, '
      'checkin_accuracy, checkin_location_manual, checkin_manual_reason, '
      'checkout_lat, checkout_lng, checkout_accuracy, institute_visit_count',
      coalesce(array_to_string(outnames, ', '), '(none)')));
  end if;

  /*
   * 4d. INVOKER, STABLE and search_path-pinned.
   *
   *     ⚠ DEFINER IS THE DANGEROUS MISTAKE HERE, and 0094 makes it worse than
   *     it already was. The function reads tables whose RLS is already
   *     supervisor-scoped, so DEFINER would buy nothing - and it would turn
   *     `institute_visit_count` into a number built from every rep in the
   *     company, handed to a team lead who may not read a single one of those
   *     rows. The count is a real signal, not a formality.
   *
   *     VOLATILE would mean it cannot be inlined or cached per statement - and
   *     would also be a lie, since it is SELECT-only.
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
  if (select prosecdef from pg_proc where oid = detail) then
    problems := array_append(problems,
      'field_activity_detail is SECURITY DEFINER - it must be INVOKER so RLS '
      'scopes it, and institute_visit_count especially: as DEFINER that count '
      'would be built from every rep in the company and shown to a team lead '
      'who cannot read one of those rows');
  end if;

  if (select provolatile from pg_proc where oid = detail) <> 's' then
    problems := array_append(problems, 'field_activity_detail is not STABLE');
  end if;

  if not exists (
    select 1
      from pg_proc p
      cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
     where p.oid = detail
       and cfg.setting like 'search_path=%'
  ) then
    problems := array_append(problems,
      'field_activity_detail does not pin search_path');
  end if;

  select prosrc into body from pg_proc where oid = detail;
  if body is null then
    raise exception
      '0094 did not apply cleanly: field_activity_detail has no readable body';
  end if;

  /*
   * 4e. ⚠ EVERY CLAUSE 0093 ASSERTED IS STILL IN THE BODY.
   *
   *     This whole block is carried forward rather than trimmed, because the
   *     one thing a drop-and-recreate can lose is a clause nobody mentioned.
   *     The counting rule is what makes the grid and the drill-down agree;
   *     supervises() is the scoping clause that makes p_reps able to narrow
   *     and unable to widen; neither failure raises an error anywhere - they
   *     just produce two numbers, both plausible.
   */
  foreach needle in array array[
    'cancelled_at is null',
    'checkout_at is not null',
    'supervises',
    'is_admin',
    'is_team_lead'
  ]::text[] loop
    if position(needle in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_detail no longer contains "%s"', needle));
    end if;
  end loop;

  /*
   *     ⚠ THE EMPTY-ARRAY ESCAPE. `pr.id = any('{}'::uuid[])` is FALSE, so a
   *     selection the reader has cleared - which is the SCREEN'S DEFAULT -
   *     would return an empty drill-down without raising anywhere. There is no
   *     error to notice and no row to inspect.
   */
  if position('cardinality(p_reps) = 0' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer tests cardinality(p_reps) = 0 - an empty '
      'selection would match no rep at all (id = any(''{}'') is false) and the '
      'panel would read as a team that did nothing');
  end if;

  if position('any(p_reps)' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer narrows by p_reps at all - a Total '
      'drill-down would stop matching the figure it was opened from');
  end if;

  if position('lateral' in lower(body)) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer joins visits through a LATERAL - a plain '
      'join emits one row per visit, so an arrival reported twice breaks the '
      'count match');
  end if;

  if position('p_rep is not null' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer distinguishes the single-rep mode - the '
      'clicked-cell drill-down would start re-applying the campus and team-lead '
      'filters and could empty a panel opened from a visible number');
  end if;

  /*
   * 4f. 0094's OWN CLAUSES, each of which fails quietly.
   *
   *     The subquery keyed on `dp.institute_id` rather than `i.id`: with `i.id`
   *     every arrival whose institute the caller cannot read would print
   *     "Total visits: 0" beside "Not in your campus", which is a wrong number
   *     rather than an absent one.
   */
  if position('dp2.institute_id = dp.institute_id' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail''s institute_visit_count subquery is no longer '
      'keyed on dp.institute_id - keyed on i.id instead it would count 0 for '
      'every arrival whose institute the caller cannot read, printing a wrong '
      'number beside "Not in your campus"');
  end if;

  if position('public.daily_plans dp2' in body) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer counts lifetime arrivals from '
      'public.daily_plans - institute_visit_count must be an ordinary '
      'RLS-scoped read, never a DEFINER helper or a materialised total');
  end if;

  -- The index that subquery reads. 0001 owns it; this only checks it is there.
  if not exists (
    select 1
      from pg_index ix
      join pg_class c on c.oid = ix.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'daily_plans_institute_idx'
       and ix.indrelid = 'public.daily_plans'::regclass
  ) then
    problems := array_append(problems,
      'daily_plans_institute_idx is missing from public.daily_plans - '
      'institute_visit_count is a correlated subquery per row and needs it');
  end if;

  -- 0093 §5h's: the index the LATERAL reads. 0018 owns it.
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
   * 4g. THE COLUMNS THE NEW EXPRESSIONS READ, asserted against the live
   *     tables rather than trusted to 0014/0015/0018 having been applied.
   *
   *     A missing one would be a 42703 at CREATE time rather than here; this
   *     block exists to name the migration to go and read when it is.
   */
  foreach needle in array array[
    'checkin_lat', 'checkin_lng', 'checkin_accuracy',
    'checkin_location_manual', 'checkin_manual_reason',
    'checkout_lat', 'checkout_lng', 'checkout_accuracy'
  ]::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = 'daily_plans'
         and column_name = needle
    ) then
      problems := array_append(problems, format(
        'public.daily_plans has no %s - apply 0014, 0015 and 0018', needle));
    end if;
  end loop;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'institutes'
       and column_name = 'type'
  ) then
    problems := array_append(problems, 'public.institutes has no type column');
  end if;

  /*
   * 4h. A CALLABILITY PROBE, and it is honest about how little it proves.
   *
   *     ⚠ THE MIGRATION RUNS AS THE OWNER, which is neither an admin nor a
   *     team lead, so the staff gate at the TOP of the body raises before the
   *     query underneath it is ever planned - `is_admin()` reads `auth.uid()`
   *     and there is no session here. That is correct behaviour and the probe
   *     accepts it; what it establishes is that the six-argument form RESOLVES
   *     by name, is EXECUTABLE, and reaches its own gate rather than failing
   *     on the way in. Any other SQLSTATE is reported.
   *
   *     ⚠ IT DOES NOT PROVE THE SUBQUERY PLANS. plpgsql prepares a statement
   *     on first execution, so an unplannable SELECT in a body whose gate
   *     raises first is never reached - and `check_function_bodies` validates
   *     plpgsql SYNTAX at CREATE time, never column existence. Section 4g is
   *     what actually covers that, by asking the live tables for every column
   *     the new expressions read, and the integration suite below is what
   *     exercises the query with a session that passes the gate.
   *
   *     The count arithmetic itself is asserted against three authenticated
   *     sessions in tests/integration/field-activity.test.ts, which is the
   *     only place it can be.
   */
  begin
    select count(*)::integer into probe
      from public.field_activity_detail(
        p_rep => null, p_from => '2000-01-01'::date, p_to => '2000-01-02'::date);

    if probe is null or probe < 0 then
      problems := array_append(problems,
        'field_activity_detail returned no countable result for an empty range');
    end if;
  exception
    when insufficient_privilege or raise_exception then
      -- The staff gate, firing as it should for a session with no role.
      null;
    when others then
      problems := array_append(problems, format(
        'field_activity_detail could not be planned or executed: %s (%s)',
        sqlerrm, sqlstate));
  end;

  /*
   * 4i. Grants, all three halves - section 2's drop took the old ACL with it,
   *     so this is checking that section 3 ran rather than that nothing
   *     changed.
   *
   *     PUBLIC is checked through proacl rather than has_function_privilege(),
   *     which takes a role name and PUBLIC is not one. grantee 0 IS public in
   *     an aclitem. A NULL proacl is flagged too: that means no grant or
   *     revoke was ever recorded, and the DEFAULT for a function is execute to
   *     PUBLIC - so null here would be the permissive case passing a test
   *     looking for an absent entry.
   */
  if has_function_privilege('anon',
       'public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute field_activity_detail');
  end if;

  if not has_function_privilege('authenticated',
       'public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])', 'EXECUTE') then
    problems := array_append(problems,
      'authenticated cannot execute field_activity_detail');
  end if;

  if (select proacl from pg_proc where oid = detail) is null then
    problems := array_append(problems,
      'field_activity_detail has a default ACL - execute is granted to PUBLIC '
      'unless it is revoked');
  elsif exists (
    select 1
      from pg_proc p, aclexplode(p.proacl) a
     where p.oid = detail
       and a.grantee = 0
       and a.privilege_type = 'EXECUTE'
  ) then
    problems := array_append(problems, 'PUBLIC can execute field_activity_detail');
  end if;

  -- And the comment the drop took with it. Losing it loses the counting rule
  -- and the RLS-scoping note for the next reader, which is the only place
  -- either is written in the database itself.
  if coalesce(obj_description(detail, 'pg_proc'), '') = '' then
    problems := array_append(problems, 'field_activity_detail has no COMMENT');
  end if;

  if position('institute_visit_count' in coalesce(obj_description(detail, 'pg_proc'), '')) = 0 then
    problems := array_append(problems,
      'field_activity_detail''s COMMENT does not mention institute_visit_count - '
      'the RLS-scoping rule for that column is written there and nowhere else '
      'in the database');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0094 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0094 applied: field_activity_detail keeps its six arguments and now returns '
    'twenty-five columns - 0093''s fourteen in order, then institute_id, '
    'institute_type, the check-in and check-out coordinates, accuracy and '
    'manual-location escape from the plan row, and institute_visit_count. That '
    'count is COMPLETED arrivals at the institute over all time with no date '
    'bound, keyed on dp.institute_id so an unreadable institute does not read '
    'as zero, and scoped by RLS and nothing else: an admin gets the '
    'institute''s true total, a team lead gets their own reps''. Exactly one '
    'field_activity_detail remains, so no PostgREST call can be ambiguous. '
    'Still INVOKER, STABLE, search_path-pinned and READ-ONLY; still carries the '
    'counting rule (cancelled_at is null and checkout_at is not null), '
    'supervises(), the staff gate, the cardinality(p_reps) = 0 escape, the '
    'three modes and the LATERAL on visits so the count match holds. '
    'daily_plans_institute_idx and visits_daily_plan_id_idx are present. '
    'Executable by authenticated, denied to anon and PUBLIC, and it carries its '
    'COMMENT. field_activity_report() is untouched.';
end $$;

commit;
