-- =============================================================================
-- KUbeats - DOWN migration 0094
--
-- Restores `public.field_activity_detail()` to 0093's six-argument,
-- FOURTEEN-column form. The eleven columns 0094 appended go away:
-- institute_id, institute_type, the six check-in location columns, the three
-- check-out ones, and institute_visit_count. The ARGUMENTS do not move - 0094
-- never touched them, so neither does this.
--
-- `public.field_activity_report()` is not mentioned here, because 0094 never
-- mentioned it either.
--
-- ⚠ THIS IS A REDEFINITION, NOT A DROP, AND THE DIFFERENCE MATTERS. 0080's own
-- rollback would take the WHOLE Daily Field Activity report with it - both
-- functions, the grid on /activity, the drill-down panel and the two Excel
-- routes. 0093's would take the multi-select. This one leaves a working
-- six-argument drill-down behind, because rolling back 0094 is "undo the
-- institute facts", not "undo the report" and not "undo the rep filter".
-- Running either of the earlier rollbacks instead would be an outage where a
-- reverted feature was wanted.
--
-- NOTHING IS LOST. The function holds no data - it is a read-only SELECT over
-- `profiles`, `daily_plans`, `visits` and `institutes`, and every one of those
-- tables is untouched here. No column is dropped from any table; the eleven
-- that disappear are OUT columns of a function, and the values behind them
-- (`daily_plans.checkin_lat` and the rest) stay exactly where they are and
-- stay readable by every other screen that prints them. Re-applying 0094
-- restores the wider row exactly.
--
-- ⚠ CODE FIRST, THEN THIS - BUT ONLY LOOSELY. `describeDetailRow()` reads the
-- new columns by KEY, so against the restored fourteen-column row they are
-- `undefined`: the type badge and the Total-visits stat do not render, the
-- location rows read as a position that was never captured, and the Status
-- history section still works (it goes through `getInstituteStatusHistory()`
-- and needs an institute id, which it no longer has - so the section simply
-- does not render). Nothing throws and no other part of the panel is affected,
-- because PostgREST returns the row it has and supabase-js does not validate a
-- shape. So this is survivable in either order, unlike 0093's rollback, which
-- really does need the deploy reverted first - an argument NAME that no longer
-- exists is a PGRST202, where a missing OUT column is just a missing key.
-- Reverting the deploy first is still tidier.
--
-- ⚠ DROP THEN CREATE, BECAUSE THE RETURN TYPE MOVES BACK. `create or replace
-- function` cannot change a return type, and a `returns table` column list IS
-- the return type - replacing in place fails with 42P13. And because the
-- ARGUMENTS are identical in both shapes, a bare `create` would collide rather
-- than overload: there is no ambiguity to create here, only a conflict. The
-- exact six-argument signature is therefore dropped and recreated, and section
-- 3 asserts exactly one function of that name afterwards.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS AND ITS COMMENT WITH IT. Section 2
-- re-applies both halves of the grant and 0093's comment verbatim. Without
-- them the restored drill-down answers "permission denied for function
-- field_activity_detail" to every reader, which looks nothing like a rollback
-- and everything like an outage.
--
-- ⚠ THE BODY BELOW IS 0093's, BYTE FOR BYTE. Not "0094's with the appended
-- columns deleted" - extracted from the file this reverts to, so a reader
-- diffing the two sees one source of truth rather than a near-miss. Every
-- load-bearing clause is therefore intact and section 3 re-asserts them: the
-- counting rule in both halves, `supervises()`, the staff gate naming both
-- roles, the three modes and their `cardinality(p_reps) = 0` escape, the
-- LATERAL on `visits`, SECURITY INVOKER, STABLE and the pinned search_path.
--
-- NO DATA CHANGE, so `safeupdate` has nothing to object to: there is no DML in
-- this file at all.
--
-- RE-RUNNABLE, DELIBERATELY, UNLIKE 0094 ITSELF. 0094 carries an apply-once
-- guard because applying it twice would mean somebody had lost track of which
-- shape the database holds; a rollback that refuses to run because it has
-- already run is just an obstacle during an incident. `drop function if
-- exists` then `create` leaves the same end state however many times it runs.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Drop whichever six-argument form is there
--
-- By its exact argument types. 0094 and 0093 share them, so this one DROP
-- covers both the enriched form and an already-rolled-back one - which is what
-- makes the file re-runnable.
-- -----------------------------------------------------------------------------
drop function if exists public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]);


-- -----------------------------------------------------------------------------
-- 2. 0093's function, its comment and its grants, restored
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

revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from public;
revoke all on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) from anon;
grant execute on function public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove the rollback landed
--
-- The mirror of 0094 §4, asserting the FOURTEEN-column row and the ABSENCE of
-- 0094's eleven. array_append() throughout, for the reason 0032/0035/0041 give.
-- -----------------------------------------------------------------------------
do $$
declare
  problems  text[] := '{}';
  detail    oid;
  overloads integer;
  outnames  text[];
  body      text;
  needle    text;
begin
  detail := to_regprocedure('public.field_activity_detail(uuid,date,date,uuid,uuid,uuid[])');

  if detail is null then
    raise exception
      '0094 rollback failed: '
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

  -- The arguments, which 0094 never moved and this must not either.
  if pg_get_function_identity_arguments(detail)
     <> 'p_rep uuid, p_from date, p_to date, p_campus uuid, p_team_lead uuid, p_reps uuid[]' then
    problems := array_append(problems, format(
      'field_activity_detail takes (%s), expected 0093''s six arguments',
      pg_get_function_identity_arguments(detail)));
  end if;

  /*
   * THE ROW IS 0093's FOURTEEN, IN ORDER - which is also the assertion that
   * says 0094's eleven are gone. A set comparison would pass with the columns
   * reordered; this one does not.
   */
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
      'field_activity_detail returns (%s), expected exactly 0093''s fourteen '
      'columns', coalesce(array_to_string(outnames, ', '), '(none)')));
  end if;

  -- INVOKER, STABLE, search_path pinned. See 0094 §4d for why DEFINER here is
  -- the dangerous mistake and why the pin is read this way and not another.
  if (select prosecdef from pg_proc where oid = detail) then
    problems := array_append(problems,
      'field_activity_detail is SECURITY DEFINER - it must be INVOKER so RLS '
      'scopes it');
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
    raise exception '0094 rollback failed: field_activity_detail has no readable body';
  end if;

  -- Every clause 0093 asserted, because the one thing a drop-and-recreate can
  -- lose is a clause nobody mentioned.
  foreach needle in array array[
    'cancelled_at is null',
    'checkout_at is not null',
    'supervises',
    'is_admin',
    'is_team_lead',
    'cardinality(p_reps) = 0',
    'any(p_reps)',
    'p_rep is not null'
  ]::text[] loop
    if position(needle in body) = 0 then
      problems := array_append(problems, format(
        'field_activity_detail no longer contains "%s"', needle));
    end if;
  end loop;

  if position('lateral' in lower(body)) = 0 then
    problems := array_append(problems,
      'field_activity_detail no longer joins visits through a LATERAL - a plain '
      'join emits one row per visit, so an arrival reported twice breaks the '
      'count match');
  end if;

  /*
   * ⚠ AND 0094's SUBQUERY IS REALLY GONE FROM THE BODY, not merely absent from
   * the OUT list. A body still computing a lifetime count whose column was
   * removed would be a per-row scan of `daily_plans` doing nothing at all.
   */
  if position('public.daily_plans dp2' in body) <> 0 then
    problems := array_append(problems,
      '0094''s institute_visit_count subquery is still in the body - it would '
      'scan daily_plans once per row to produce a column nothing returns');
  end if;

  -- Grants, all three halves, and the comment the drop took with it.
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

  if coalesce(obj_description(detail, 'pg_proc'), '') = '' then
    problems := array_append(problems, 'field_activity_detail has no COMMENT');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0094 rollback failed: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0094 rolled back: field_activity_detail is back to 0093''s six-argument, '
    'fourteen-column form. institute_id, institute_type, the check-in and '
    'check-out location columns and institute_visit_count are gone from the row '
    'and the lifetime-count subquery is gone from the body; no table column was '
    'touched, so every value behind them is still there and still readable '
    'everywhere else. Exactly one function of that name remains, so no '
    'PostgREST call is ambiguous. It is INVOKER, STABLE, search_path-pinned and '
    'READ-ONLY, carries the counting rule, supervises(), the staff gate, the '
    'three modes with their cardinality(p_reps) = 0 escape and the LATERAL on '
    'visits, is executable by authenticated, denied to anon and PUBLIC, and '
    'carries its COMMENT. field_activity_report() was never touched by 0094 and '
    'is not touched here. ⚠ Revert the DEPLOY too if it has not been already: a '
    'build expecting the eleven extra columns reads them as undefined and '
    'degrades quietly rather than failing, so nothing will tell you.';
end $$;

commit;
