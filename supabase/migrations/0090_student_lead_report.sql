-- =============================================================================
-- KUbeats - migration 0090: the student lead report, and rep reassignment
--
-- Pass 4 of 4, and the last of the module's migrations.
--
-- WHAT THIS ADDS
--
--   public.student_lead_report()        the supervisor's numbers, grouped
--   public.guard_student_lead_owner()   FO052 - only an admin may move a lead
--   public.reassign_student_lead()      the move, its follow-ups and its
--                                       audit row, in one transaction
--
-- -----------------------------------------------------------------------------
-- THE REPORT READS FLAGS, NEVER NAMES, AND THAT IS WHY 0087 BUILT THE FLAGS
-- -----------------------------------------------------------------------------
--
-- `leads_report()` (0082) and `lead_target_achievement()` (0084) both count
-- with string literals - `l.payment_status ilike 'Payment Approved'`,
-- `l.admission_status ilike 'Admitted'`, `l.verification_status ilike
-- 'Verified'`. That is CORRECT there and would be wrong here, and the
-- difference is ownership: those two read MERITTO's vocabulary, which arrives
-- in a spreadsheet and which KUbeats cannot change. An admin renaming a column
-- value in Meritto is not something this app can be expected to track.
--
-- This module owns its vocabulary. `public.lead_statuses` is edited from
-- Settings, and an admin renaming "Admission Confirmed" is an ordinary
-- Tuesday. A report matching that literal would silently return zero
-- admissions for ever afterwards - no error, no empty state, just a number
-- that is wrong and looks fine. So 0087 put the question ON THE ROW:
--
--   s.is_admission_confirmed   which status means the admission is done
--   s.is_interested            which statuses count as interest
--   s.category                 open or closed
--
-- Every metric below reads one of those three. Section 3 asserts the body
-- contains all three AND contains no `ilike` at all, because the way this
-- breaks is somebody copying `leads_report()` as a template.
--
-- THE SAME MOVE `purposes.activity` MADE. PURPOSE_ACTIVITY was a hard-coded
-- map from four purpose LABELS, and its own comment named the weakness:
-- renaming a purpose in Settings silently dropped it out. 0024 put the mapping
-- on the row. This is that, for the lead report.
--
-- -----------------------------------------------------------------------------
-- WHAT THE DATE RANGE DOES, AND WHAT IT DELIBERATELY DOES NOT
-- -----------------------------------------------------------------------------
--
-- [p_from, p_to] filters the LEAD POPULATION by `created_at` - which leads
-- exist for this report at all. Null at either end means unbounded, so no
-- range is all-time.
--
-- ⚠ THE TWO FOLLOW-UP METRICS ARE AS-OF-TODAY AND ARE NOT DATE-RANGED, which
-- is the one asymmetry in the function and is deliberate. "Pending follow-ups"
-- and "Overdue follow-ups" answer "what does this rep owe RIGHT NOW"; counting
-- only the follow-ups that happen to fall inside an arbitrary reporting window
-- would answer a question nobody asks and would read as a bug the first time a
-- supervisor set the range to last month and saw zero overdue. The leads are
-- scoped by the range; what they owe is counted today, against
-- `public.app_today()` so "today" is the Indian calendar day the rest of the
-- app agrees on (0008's lockstep rule).
--
-- `New` is the one metric that IS the range: count of leads created inside it.
-- With no range it equals Total, which is correct and is what all-time means.
--
-- -----------------------------------------------------------------------------
-- SCOPING: supervises() AND NOTHING ELSE
-- -----------------------------------------------------------------------------
--
-- SECURITY DEFINER, so RLS does not apply inside - the same necessity
-- `leads_report()` and `lead_target_achievement()` both have, and for the same
-- reason: a supervisor matches no row of a rep's data by any policy, so an
-- INVOKER report would return them nothing. The entire boundary is therefore
-- the `public.supervises(sl.rep_id)` clause, and section 3 asserts it is still
-- in the body. Removing that line turns a supervisor's report into a
-- company-wide one for anybody holding a session.
--
-- SUPERVISES FIRST, THEN THE DISPLAY FILTERS, which is the order 0080 and 0084
-- both write and 0084's own comment calls "belt-and-braces": the boundary is
-- not a filter among filters, and a reader should not have to check whether an
-- optional parameter could widen it.
--
-- -----------------------------------------------------------------------------
-- REASSIGNMENT
-- -----------------------------------------------------------------------------
--
-- `student_leads.rep_id` is what `student_leads_select` keys on (0088), so
-- moving it GRANTS one rep sight of a lead and TAKES it from another. That is
-- a permissions change, not bookkeeping - the sentence `reassignInstitute()`
-- opens with - and it gets the same three-part treatment
-- `institutes.registered_by` has:
--
--   guard_student_lead_owner()   FO052. A trigger, so the rule holds against a
--                                direct PostgREST UPDATE as well as against
--                                the action. `guard_institute_owner()`'s
--                                FO010, with the campus half left out - a
--                                student lead is not a shared registry and
--                                cross-campus moves are the point, exactly as
--                                0062 concluded for institutes.
--   reassign_student_lead()      the move, the PENDING follow-ups and the
--                                audit row in ONE transaction.
--   student_lead_history         already records 'reassigned' by name, from
--                                0088's trigger. No new table.
--
-- ⚠ THE PENDING FOLLOW-UPS HAVE TO MOVE WITH THE LEAD, and forgetting that is
-- the whole reason this is an RPC rather than an UPDATE. `student_follow_ups`
-- carries its OWN `rep_id` - it has to, because the dashboard asks "what do I
-- owe" by member - so a lead reassigned without moving them leaves the work on
-- the OLD rep's dashboard and absent from the new one's. The lead would appear
-- in one person's list and be chased by another. Only PENDING rows move:
-- a completed or closed follow-up is a record of who actually did the work,
-- and rewriting that would be falsifying history.
--
-- ORDER: APPLY AFTER 0089. Section 0 refuses otherwise.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. Apply-once is section 3's assertion rather than a bare `create`.
--
-- DOWN
--   supabase/rollbacks/0090_student_lead_report_down.sql drops the two
--   functions and the trigger. DATA-SAFE, like 0089's and unlike 0087's and
--   0088's: it reads nothing, writes nothing and deletes nothing. What it
--   costs is that a rep's `rep_id` becomes editable by a rep again, which is
--   stated there.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0087-0089 first
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.student_leads') is null
     or to_regclass('public.student_follow_ups') is null
     or to_regclass('public.student_lead_history') is null then
    raise exception
      '0090 needs 0088: apply supabase/migrations/0088_student_leads.sql first';
  end if;

  if to_regprocedure('public.bulk_insert_student_leads(jsonb)') is null then
    raise exception
      '0090 needs 0089: apply supabase/migrations/0089_student_lead_bulk.sql first';
  end if;

  -- The three flags and the category the report counts by. Absent means 0087
  -- was applied in some older shape, and every metric below would return zero
  -- without complaining.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lead_statuses'
       and column_name = 'is_admission_confirmed'
  ) or not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lead_statuses'
       and column_name = 'is_interested'
  ) then
    raise exception
      '0090 needs 0087''s report flags on public.lead_statuses - every metric reads them';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. student_lead_report()
--
-- ONE ROW PER GROUP, so a single call feeds the summary cards, the grouped
-- table and the grand total: the page sums the rows for the cards and the
-- total rather than asking three times, which is what makes the three
-- incapable of disagreeing. `leads_report()` has the same property and the
-- report page's own header explains why one column list driving four
-- renderings matters.
--
-- THE GROUP KEY IS A PAIR - an id and a label - rather than a label alone.
-- Two reps can share a name, two programmes can be spelled alike after an
-- admin edit, and a report that collapsed them would be quietly wrong in the
-- one direction nobody checks. The caller groups on the id and prints the
-- label.
--
-- `p_group_by` IS VALIDATED AGAINST A LIST rather than interpolated: it picks
-- between four fixed CASE arms, so there is no dynamic SQL anywhere in this
-- function and no way for a parameter to name a column.
-- -----------------------------------------------------------------------------
create function public.student_lead_report(
  p_from      date default null,
  p_to        date default null,
  p_campus    uuid default null,
  p_team_lead uuid default null,
  p_rep       uuid default null,
  p_program   uuid default null,
  p_status    uuid default null,
  p_group_by  text default 'rep'
)
returns table (
  group_id             uuid,
  group_label          text,
  total                integer,
  new_leads            integer,
  open_leads           integer,
  closed_leads         integer,
  interested           integer,
  confirmed_admissions integer,
  pending_follow_ups   integer,
  overdue_follow_ups   integer
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_group text := lower(coalesce(p_group_by, 'rep'));
begin
  if not (public.is_admin() or public.is_team_lead()) then
    raise exception 'Only an admin or a team lead can view the student lead report.'
      using errcode = 'insufficient_privilege';
  end if;

  if v_group not in ('rep', 'campus', 'program', 'status') then
    raise exception 'That is not a grouping this report offers.'
      using errcode = 'check_violation';
  end if;

  return query
  with scoped as (
    /*
     * THE BOUNDARY, FIRST. `supervises()` before any display filter - 0080 §2
     * and 0084's reps CTE both write it this way, and 0084 calls it
     * belt-and-braces. DEFINER means RLS is not running, so this clause is
     * the whole of what stops a team lead reading another team's pipeline.
     */
    select
      sl.id,
      sl.rep_id,
      sl.campus_id,
      sl.program_id,
      sl.status_id,
      sl.created_at,
      s.category,
      s.is_interested,
      s.is_admission_confirmed
      from public.student_leads sl
      join public.lead_statuses s on s.id = sl.status_id
     where public.supervises(sl.rep_id)
       -- The date range filters the POPULATION by created_at. Null at either
       -- end is unbounded, so no range means all-time.
       and (p_from    is null or sl.created_at >= p_from::timestamptz)
       -- `< p_to + 1` rather than `<= p_to`: created_at is a timestamptz and a
       -- lead entered at 16:40 on the last day of the range must be inside it.
       -- `<= p_to` would compare against midnight and silently drop the whole
       -- final day, which is the classic off-by-one in a date-ranged report.
       and (p_to      is null or sl.created_at < (p_to + 1)::timestamptz)
       and (p_campus  is null or sl.campus_id = p_campus)
       and (p_rep     is null or sl.rep_id = p_rep)
       and (p_program is null or sl.program_id = p_program)
       and (p_status  is null or sl.status_id = p_status)
       and (
         p_team_lead is null
         or exists (
           select 1 from public.profiles pr
            where pr.id = sl.rep_id and pr.team_lead_id = p_team_lead
         )
       )
  ),
  owed as (
    /*
     * ⚠ AS OF TODAY, NOT DATE-RANGED. See the header: "what does this rep owe
     * right now" is the question, and counting only the follow-ups falling
     * inside an arbitrary window would answer a different one and read as a
     * bug the first time somebody set the range to last month.
     *
     * `app_today()`, never `current_date` - 0008's lockstep rule, so "overdue"
     * turns over at midnight in India rather than at 05:30.
     */
    select
      f.lead_id,
      count(*) filter (where f.state = 'pending')::integer as pending,
      count(*) filter (
        where f.state = 'pending' and f.due_date < public.app_today()
      )::integer as overdue
      from public.student_follow_ups f
      join scoped sc on sc.id = f.lead_id
     group by f.lead_id
  ),
  grouped as (
    select
      case v_group
        when 'rep'     then sc.rep_id
        when 'campus'  then sc.campus_id
        when 'program' then sc.program_id
        else sc.status_id
      end as gid,
      sc.*,
      coalesce(o.pending, 0) as pending,
      coalesce(o.overdue, 0) as overdue
      from scoped sc
      left join owed o on o.lead_id = sc.id
  )
  select
    g.gid,
    /*
     * The label, resolved per grouping. `coalesce(..., 'Unassigned')` on the
     * programme arm only: `program_id` is the one nullable key of the four, and
     * a lead with no programme is an ordinary row rather than a fault - it must
     * still be counted somewhere rather than vanishing from the breakdown.
     */
    case v_group
      when 'rep'     then (select pr.name from public.profiles pr where pr.id = g.gid)
      when 'campus'  then (select c.name from public.campuses c where c.id = g.gid)
      when 'program' then coalesce(
                            (select p.name from public.programs p where p.id = g.gid),
                            'No programme')
      else (select s2.name from public.lead_statuses s2 where s2.id = g.gid)
    end as group_label,

    count(*)::integer                                              as total,
    -- Inside the range. With no range this equals total, which is what
    -- all-time means.
    count(*) filter (
      where (p_from is null or g.created_at >= p_from::timestamptz)
        and (p_to   is null or g.created_at < (p_to + 1)::timestamptz)
    )::integer                                                     as new_leads,

    -- ⚠ EVERY ONE OF THE NEXT FOUR READS A FLAG OR THE CATEGORY, NEVER A NAME.
    -- See this file's header for why, and section 3 for the assertion that
    -- keeps it true. (That check scans this body for a case-insensitive text
    -- match operator, so the operator's name is deliberately not written in
    -- this comment - it would match itself.)
    count(*) filter (where g.category = 'open')::integer           as open_leads,
    count(*) filter (where g.category = 'closed')::integer         as closed_leads,
    count(*) filter (where g.is_interested)::integer               as interested,
    count(*) filter (where g.is_admission_confirmed)::integer      as confirmed_admissions,

    coalesce(sum(g.pending), 0)::integer                           as pending_follow_ups,
    coalesce(sum(g.overdue), 0)::integer                           as overdue_follow_ups
    from grouped g
   group by g.gid
   order by 2 nulls last;
end;
$fn$;

revoke all on function public.student_lead_report(date, date, uuid, uuid, uuid, uuid, uuid, text) from public;
revoke all on function public.student_lead_report(date, date, uuid, uuid, uuid, uuid, uuid, text) from anon;
grant execute on function public.student_lead_report(date, date, uuid, uuid, uuid, uuid, uuid, text)
  to authenticated;

comment on function public.student_lead_report(date, date, uuid, uuid, uuid, uuid, uuid, text) is
  'Per group (rep, campus, programme or status): totals, the open/closed '
  'split, interest, confirmed admissions and what is owed today. EVERY metric '
  'reads lead_statuses.category or its two role flags, NEVER a status name - '
  'an admin renaming a status must not zero a number. SECURITY DEFINER '
  'because a supervisor matches no row by any policy; supervises(sl.rep_id) is '
  'the whole of the scoping. The conversion rate is the caller''s division of '
  'confirmed_admissions by total, guarded there.';


-- -----------------------------------------------------------------------------
-- 2. Reassignment
--
-- The guard first, because the RPC below relies on it rather than replacing
-- it: a trigger holds against a direct PostgREST UPDATE, which an action
-- cannot.
-- -----------------------------------------------------------------------------
create or replace function public.guard_student_lead_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Null for the service role and the SQL editor, i.e. trusted contexts.
  -- Never null for a signed-in user; anon holds no grant on this table.
  caller uuid := (select auth.uid());
begin
  if new.rep_id is distinct from old.rep_id then
    if caller is not null and not public.is_admin() then
      raise exception
        'Who a student lead belongs to can only be changed by an admin.'
        using errcode = 'FO052';
    end if;
  end if;

  return new;
end;
$$;

comment on function public.guard_student_lead_owner is
  'A SECURITY CONTROL, not bookkeeping: student_leads.rep_id decides who can '
  'see the row (student_leads_select, 0088), so changing it grants and revokes '
  'access. Immutable for a rep (FO052); an admin, the service role and the SQL '
  'editor may reassign. guard_institute_owner()''s FO010 WITHOUT its campus '
  'half - a cross-campus move is the point here, exactly as 0062 concluded for '
  'institutes.';

revoke all on function public.guard_student_lead_owner() from public, anon, authenticated;

drop trigger if exists student_leads_guard_owner on public.student_leads;
create trigger student_leads_guard_owner
  before update of rep_id on public.student_leads
  for each row execute function public.guard_student_lead_owner();


/*
 * reassign_student_lead() - the move, what it owes, and the audit row.
 *
 * ⚠ SECURITY INVOKER, so `student_leads_update` still applies inside and the
 * guard above still fires. The `is_admin()` check in the body is belt and
 * braces: it exists so an admin gets a sentence rather than a policy
 * rejection, and so the two disagree loudly if they ever drift. Same
 * arrangement every other write in this module has.
 *
 * ⚠ AND IT IS AN RPC RATHER THAN AN UPDATE BECAUSE OF THE FOLLOW-UPS. See the
 * header: `student_follow_ups` carries its own `rep_id`, so a lead moved
 * without moving them is chased by one person and listed by another. PENDING
 * ONLY - a completed or closed follow-up records who actually did the work.
 *
 * The history row is 0088's trigger's, inside this transaction, and already
 * resolves both reps to their NAMES at write time.
 */
create function public.reassign_student_lead(
  p_lead_id uuid,
  p_new_rep uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old_rep    uuid;
  v_new_campus uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not public.is_admin() then
    raise exception 'Only an admin can change who a student lead belongs to.'
      using errcode = 'FO052';
  end if;

  if p_new_rep is null then
    raise exception 'Choose the rep this lead should belong to.'
      using errcode = 'check_violation';
  end if;

  -- Locked, so a concurrent status change cannot leave the follow-up pointing
  -- at one rep and the lead at another.
  select rep_id into v_old_rep
    from public.student_leads
   where id = p_lead_id
   for update;
  if not found then
    raise exception 'That lead could not be found.' using errcode = 'FO050';
  end if;

  if v_old_rep = p_new_rep then
    raise exception 'That lead already belongs to that rep.'
      using errcode = 'check_violation';
  end if;

  /*
   * A REP, AND AN ACTIVE ONE. `rep_id` has a foreign key to `profiles`, which
   * would accept an admin or a team lead — and a lead owned by either is one
   * no rep can see and nothing can chase, because `student_leads_select`'s
   * middle clause is `rep_id = auth.uid()` and the dashboard asks per member.
   * `listAllReps()` offers only reps; this refuses anything else, so a forged
   * post cannot park a lead somewhere invisible.
   */
  select campus_id into v_new_campus
    from public.profiles
   where id = p_new_rep and role = 'rep';
  if not found then
    raise exception 'That is not a rep this lead can be given to.'
      using errcode = 'foreign_key_violation';
  end if;

  /*
   * ⚠ THE CAMPUS MOVES WITH THE LEAD, and that is the one thing this does
   * that the institute reassignment does not.
   *
   * `student_leads_update`'s rep branch is `rep_id = auth.uid() and campus_id
   * = my_campus()`, so a lead left on its old campus after moving to a rep on
   * another one would be readable by its new owner (SELECT keys on rep_id)
   * and UNEDITABLE by them (UPDATE also keys on campus). They would see it,
   * and every save would be refused with nothing on screen to explain it.
   * 0062 removed the same-campus restriction so cross-campus moves are the
   * point; carrying the campus is what makes the destination usable.
   */
  update public.student_leads
     set rep_id    = p_new_rep,
         campus_id = coalesce(v_new_campus, campus_id)
   where id = p_lead_id;

  -- PENDING only. A completed or closed follow-up is a record of who did the
  -- work and is not rewritten.
  update public.student_follow_ups
     set rep_id = p_new_rep
   where lead_id = p_lead_id
     and state = 'pending';
end;
$$;

revoke all on function public.reassign_student_lead(uuid, uuid) from public;
revoke all on function public.reassign_student_lead(uuid, uuid) from anon;
grant execute on function public.reassign_student_lead(uuid, uuid) to authenticated;

comment on function public.reassign_student_lead(uuid, uuid) is
  'Admin-only move of a student lead to another rep: the lead, its campus, its '
  'PENDING follow-ups and the audit row (0088''s trigger) in one transaction. '
  'Completed and closed follow-ups are left alone - they record who did the '
  'work. The campus travels because student_leads_update keys on it, so a lead '
  'left behind would be visible to its new owner and uneditable by them.';


-- -----------------------------------------------------------------------------
-- 3. Prove it landed
--
-- array_append() throughout, never `||`: 0041 section 7 records that `||` on a
-- text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report, so the bug hides until the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn_report  oid := to_regprocedure('public.student_lead_report(date,date,uuid,uuid,uuid,uuid,uuid,text)');
  fn_assign  oid := to_regprocedure('public.reassign_student_lead(uuid,uuid)');
  fn_guard   oid := to_regprocedure('public.guard_student_lead_owner()');
  body       text;
  fn         oid;
  fn_name    text;
begin
  -- 3a. The report: present, DEFINER, search_path pinned, granted.
  if fn_report is null then
    raise exception '0090 did not apply cleanly: student_lead_report is missing';
  end if;

  if not (select p.prosecdef from pg_proc p where p.oid = fn_report) then
    problems := array_append(problems,
      'student_lead_report is SECURITY INVOKER - a supervisor matches no row by any policy and would read nothing');
  end if;

  if not (select p.provolatile = 's' from pg_proc p where p.oid = fn_report) then
    problems := array_append(problems, 'student_lead_report is not STABLE');
  end if;

  -- 3b. The report body: the flags, the category, the boundary — and NO
  --     status literal anywhere.
  select p.prosrc into body from pg_proc p where p.oid = fn_report;

  foreach fn_name in array array[
    'is_admission_confirmed', 'is_interested', 'category'
  ] loop
    if position(fn_name in body) = 0 then
      problems := array_append(problems, format(
        'student_lead_report no longer reads %s - a metric that stopped reading the flag is counting something else',
        fn_name));
    end if;
  end loop;

  /*
   * ⚠ THE ASSERTION THIS WHOLE DESIGN TURNS ON. leads_report() (0082) and
   * lead_target_achievement() (0084) both count with `ilike 'Admitted'` and
   * friends, which is right for MERITTO's vocabulary and wrong for one this
   * app owns: an admin renaming a status in Settings would silently zero the
   * metric for ever. The way that regression arrives is somebody copying one
   * of those two as a template, so the absence of `ilike` is pinned here
   * rather than left to review.
   */
  if position('ilike' in lower(body)) > 0 then
    problems := array_append(problems,
      'student_lead_report contains an ILIKE - every metric is supposed to read a flag or the category, never a status name');
  end if;

  if position('supervises' in body) = 0 then
    problems := array_append(problems,
      'student_lead_report lost its supervises() clause - DEFINER bypasses RLS, so that line is the entire boundary');
  end if;

  if position('app_today' in body) = 0 then
    problems := array_append(problems,
      'student_lead_report no longer reads app_today() - overdue would turn over at the server''s midnight, not India''s');
  end if;

  -- 3c. Both callable functions: search_path pinned, anon denied.
  foreach fn_name in array array[
    'public.student_lead_report(date,date,uuid,uuid,uuid,uuid,uuid,text)',
    'public.reassign_student_lead(uuid,uuid)'
  ] loop
    fn := to_regprocedure(fn_name);
    if fn is null then
      problems := array_append(problems, format('%s is missing', fn_name));
    else
      -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array
      -- containment: Postgres stores the FLATTENED guc value, so an empty
      -- search_path reads `search_path=""` and `@> array['search_path=']` is
      -- false on a function that pins it perfectly. 0085 §2c writes it up.
      if not exists (
        select 1
          from pg_proc p
          cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
         where p.oid = fn
           and cfg.setting like 'search_path=%'
      ) then
        problems := array_append(problems, format('%s does not pin search_path', fn_name));
      end if;

      if has_function_privilege('anon', fn, 'EXECUTE')
         or not has_function_privilege('authenticated', fn, 'EXECUTE') then
        problems := array_append(problems, format(
          '%s execute grants are not anon-denied/authenticated-only', fn_name));
      end if;
    end if;
  end loop;

  -- 3d. The reassignment RPC must stay INVOKER, or the guard below and
  --     student_leads_update both stop applying inside it.
  if fn_assign is not null
     and (select p.prosecdef from pg_proc p where p.oid = fn_assign) then
    problems := array_append(problems,
      'reassign_student_lead is SECURITY DEFINER - the owner guard and the update policy would stop applying inside it');
  end if;

  -- It must move the pending follow-ups, which is the reason it exists at all.
  select p.prosrc into body from pg_proc p where p.oid = fn_assign;
  if position('student_follow_ups' in body) = 0 then
    problems := array_append(problems,
      'reassign_student_lead no longer touches student_follow_ups - the work would stay on the old rep''s dashboard');
  end if;
  if position('pending' in body) = 0 then
    problems := array_append(problems,
      'reassign_student_lead no longer filters on pending - a completed follow-up records who did the work and must not be rewritten');
  end if;

  -- 3e. The guard: DEFINER, callable by nobody, and wired to the one column.
  if fn_guard is null then
    problems := array_append(problems, 'guard_student_lead_owner is missing');
  else
    if not (select p.prosecdef from pg_proc p where p.oid = fn_guard) then
      problems := array_append(problems, 'guard_student_lead_owner is not SECURITY DEFINER');
    end if;
    if has_function_privilege('authenticated', fn_guard, 'EXECUTE') then
      problems := array_append(problems,
        'guard_student_lead_owner is executable by authenticated - a trigger function should be reachable only by its trigger');
    end if;
  end if;

  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.student_leads'::regclass
       and t.tgname = 'student_leads_guard_owner'
       and pg_get_triggerdef(t.oid) like '%rep_id%'
  ) then
    problems := array_append(problems,
      'the rep_id guard trigger is missing or no longer watches rep_id - a rep could hand themselves another rep''s lead');
  end if;

  -- 3f. And 0088's own triggers are still there: the history row this
  --     reassignment relies on is theirs, not this file's.
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_leads'::regclass
       and tgname = 'student_leads_record_change'
  ) then
    problems := array_append(problems,
      'student_leads_record_change is missing - a reassignment would move the lead and record nothing');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0090 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0090 applied cleanly: student_lead_report() counts by flag and category with no status literal anywhere, and reassignment is admin-only (FO052) and carries its pending follow-ups';
end $$;

commit;
