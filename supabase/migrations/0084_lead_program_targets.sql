-- =============================================================================
-- KUbeats - migration 0084: annual rep x program lead targets, and the
--                           target-vs-achievement read
--
-- WHAT THIS ADDS
--
--   public.lead_program_targets          one admin-set target per
--                                        (rep, admission year, program)
--   public.save_lead_program_targets()   admin-only UPSERT of a batch of them
--   public.lead_target_achievement()     per rep x program: the target beside
--                                        what the current leads snapshot has
--                                        actually produced
--
-- ⚠ NOT DEPLOY-COUPLED. Every object here is NEW: no existing table gains or
-- loses a column, no existing function changes its signature or its body, and
-- nothing already in the schema reads any of it. So this may be applied before
-- the code ships or after it, in either order, with no window in which either
-- half is broken. That is the opposite of 0027 and of 0033 (see CLAUDE.md for
-- both) and it is worth stating rather than leaving a reader to work out.
--
-- ⚠ IT DOES NOT TOUCH THE WEEKLY TARGET MODULE, AND THE TWO MUST NOT BE
-- CONFLATED. `public.targets` (0013) is one row per MEMBER per PERIOD carrying
-- one integer column per visit metric, written by `save_weekly_targets()`
-- (0075) and locked by `enforce_target_lock()` (0042);
-- `public.target_status_targets` (0075) is its per-target-status child. None of
-- those has a programme dimension or a year, and this table has no period, no
-- lock and no metric column. They answer different questions for different
-- screens and share no row, no function and no constraint.
--
-- ⚠ AND IT IS NOT A PROGRAMMES CATALOGUE. `program` is text, matched to
-- `leads.programs` by `lower(btrim(...))` equality and by nothing else, because
-- there is no catalogue in this schema to reference - `leads.programs` is free
-- text out of Meritto (0078) and `institute_slabs.program` (0044) is free text
-- too. The consequence is stated plainly so nobody is surprised by it: a target
-- whose programme is spelled differently from the lead's matches NOTHING and
-- reports zero achievement for ever. There is no foreign key that could have
-- prevented that, so the REPORT is what has to surface it - see §3's union, and
-- the "target but no leads" / "leads but no target" signal it makes derivable.
--
-- WHAT COUNTS AS ACHIEVEMENT, AND WHAT MUST NEVER BE SUBSTITUTED FOR IT
--
--   form_achieved      leads.form_initiated   ilike 'Yes'
--   admission_achieved leads.admission_status ilike 'Admitted'
--
-- `ilike` on a bare literal with NO wildcards, which is `leads_report()`'s rule
-- (0079 §2, 0082 §2) and is kept here for the same reasons: case-insensitive
-- equality against the one value Meritto writes, so anything unrecognised
-- counts towards neither and each count stays <= the rep's lead total.
--
-- ⚠ NEITHER PREDICATE MAY BE POINTED AT `payment_status`. That is the tempting
-- fix the day both read zero - because `payment_status` is the one of the three
-- that currently has data in it - and it answers a different question under
-- this one's name. 0082 §4e asserts the same absence for the Admission and
-- Verified counts; §4 below asserts it here. Both of these legitimately read
-- zero until the client's export carries the two columns filled, which is a
-- true answer about the upload rather than a bug in the report.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The table
--
-- `rep_id ... on delete cascade` is copied from `lead_source_reps_rep_fk`
-- (0078 §2) together with its reasoning: `delete_member()` (0032, widened by
-- 0068) walks a FIXED list of tables and has never heard of this one, so the
-- cascade is what keeps that function working unchanged when a rep leaves. A
-- RESTRICT here would make `delete_member()` fail with a 23503 the admin
-- cannot act on, on a table they have no screen for.
--
-- `admission_year` is an INTEGER, not a date and not a text year. The file the
-- targets arrive in carries no year at all - it comes from the admin's own
-- picker - so there is no cell to misread, and an integer is what a BETWEEN
-- can be written against. 2000-2100 is wide enough to be uninteresting and
-- narrow enough to catch a four-digit typo or an Excel date serial pasted into
-- the wrong box, which is the one wrong value that would otherwise look
-- plausible.
--
-- Both targets DEFAULT 0 and are NOT NULL. A target of zero is a real answer -
-- "this rep is not chasing this programme this year" - and is distinguishable
-- from an absent row, which means "nobody has said". The report treats the two
-- differently: an absent row contributes no line at all unless the rep has
-- leads under that programme, whereas a zero row always shows.
-- -----------------------------------------------------------------------------
create table public.lead_program_targets (
  id               uuid primary key default gen_random_uuid(),
  rep_id           uuid not null,
  admission_year   integer not null,
  program          text not null,
  form_target      integer not null default 0,
  admission_target integer not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint lead_program_targets_rep_fk
    foreign key (rep_id) references public.profiles (id) on delete cascade,

  -- ⚠ THE UPSERT'S CONFLICT TARGET. `save_lead_program_targets()` names these
  -- three columns in its ON CONFLICT clause, so this constraint is not merely a
  -- uniqueness rule - removing or re-columning it makes every save fail with
  -- 42P10 ("there is no unique or exclusion constraint matching the ON CONFLICT
  -- specification"), which is the failure CLAUDE.md records for 0033.
  constraint lead_program_targets_unique unique (rep_id, admission_year, program),

  constraint lead_program_targets_program_present
    check (length(btrim(program)) > 0),
  constraint lead_program_targets_year_valid
    check (admission_year between 2000 and 2100),
  constraint lead_program_targets_non_negative
    check (form_target >= 0 and admission_target >= 0)
);

comment on table public.lead_program_targets is
  'One admin-set annual target per rep, admission year and programme: how many '
  'forms and how many admissions that rep is chasing. PERSISTS across every '
  'leads upload - replace_leads() touches only public.leads and '
  'public.lead_sources and has never heard of this table. Not public.targets: '
  'that is the WEEKLY visit-metric commitment and shares nothing with this.';

comment on column public.lead_program_targets.program is
  'Free text, matched to leads.programs by lower(btrim(...)) equality. There is '
  'no programmes catalogue in this schema to reference, so a misspelled target '
  'matches no lead and reports zero - which lead_target_achievement() surfaces '
  'rather than hides.';

comment on column public.lead_program_targets.admission_year is
  'The intake year the target is for. Supplied by the admin, never read from a '
  'spreadsheet cell, so no date-serial guessing is involved.';

/*
 * ⚠ THE REPORT FILTERS BY YEAR FIRST, WHICH IS WHY THIS INDEX EXISTS AND WHY
 * ITS COLUMNS ARE IN THIS ORDER. `lead_program_targets_unique` already indexes
 * (rep_id, admission_year, program) and is the right index for the UPSERT,
 * which arrives knowing the rep. `lead_target_achievement()` arrives knowing
 * only the year - the rep filter is optional - so it would have to scan. Same
 * "the primary key indexes it the other way round" argument as
 * `lead_source_reps_rep_idx` (0078 §2).
 */
create index lead_program_targets_year_program_idx
  on public.lead_program_targets (admission_year, program);


-- -----------------------------------------------------------------------------
-- 2. The updated_at trigger
--
-- Copied from `set_target_status_target_updated_at()` (0075 §2). A DEFAULT
-- cannot do this: it fires on INSERT only, so an UPSERT's UPDATE branch would
-- leave `updated_at` reading the moment the row was first created. The RPC also
-- sets it explicitly, which is belt and braces for the same reason the
-- `is_admin()` body check is - a direct SQL UPDATE by a privileged caller is
-- still stamped.
-- -----------------------------------------------------------------------------
create function public.set_lead_program_target_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger lead_program_targets_set_updated_at
  before update on public.lead_program_targets
  for each row execute function public.set_lead_program_target_updated_at();


-- -----------------------------------------------------------------------------
-- 3. Who may read and write the rows
--
-- Privileges spelled out rather than inherited, for the reason 0011, 0012,
-- 0077 and 0078 §4 all give: 0001's `grant ... on all tables` was a one-time
-- statement and cannot reach a table created later. Without these four lines
-- `authenticated` holds nothing and every read answers 42501.
--
-- SELECT is `supervises(rep_id)`: an admin sees every rep's targets, a team
-- lead their own reps', and a rep their own. A rep having read access is
-- deliberate and harmless - a target is a number about their own year, not
-- somebody's contact detail - and it costs nothing to leave open for a future
-- rep-facing screen. It is also NOT how the report reaches these rows; see §5.
--
-- WRITES ARE ADMIN-ONLY, all three of them. A rep must not set their own
-- target and a team lead must not set their team's: the client's requirement is
-- that an admin assigns these, and the upload screen is admin-only. DELETE is
-- granted and policied because a target entered against the wrong rep or the
-- wrong year is a mistake with no other way out - unlike a status or a purpose,
-- a target row references nothing and nothing references it, so there is
-- nothing to strand and no reason to prefer retirement over removal.
-- -----------------------------------------------------------------------------
alter table public.lead_program_targets enable row level security;

revoke all on public.lead_program_targets from anon;
revoke all on public.lead_program_targets from authenticated;
grant select, insert, update, delete on public.lead_program_targets to authenticated;

create policy lead_program_targets_select on public.lead_program_targets
  for select to authenticated
  using (public.supervises(rep_id));

create policy lead_program_targets_insert on public.lead_program_targets
  for insert to authenticated
  with check (public.is_admin());

create policy lead_program_targets_update on public.lead_program_targets
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy lead_program_targets_delete on public.lead_program_targets
  for delete to authenticated
  using (public.is_admin());


-- -----------------------------------------------------------------------------
-- 4. save_lead_program_targets() - the batch UPSERT
--
-- ⚠ UPSERT, NEVER DELETE-THEN-INSERT, and this is the one place this feature
-- deliberately does NOT follow `replace_leads()`. That function replaces the
-- whole snapshot because the client's requirement is a snapshot with no
-- history. Targets are the opposite: they are the thing an admin builds by
-- hand, one rep at a time, and uploading rep B's sheet must leave rep A's
-- numbers exactly where they were. A `delete from lead_program_targets` here
-- would silently wipe every other rep on every save. `save_weekly_targets()`
-- (0075 §4) is the shape this follows.
--
-- SECURITY INVOKER, so §3's policies still apply inside it - the same
-- requirement CLAUDE.md states for log_visit(), close_visit() and
-- replace_leads(). The `is_admin()` check in the body is therefore belt and
-- braces: it exists so an admin-less caller gets a sentence rather than a bare
-- policy rejection, exactly as `requireAdmin()` does one layer up.
--
-- EVERY FIELD IS READ OUT OF THE JSON WITH `->>` AND CAST HERE. Client types
-- are never trusted: a target arriving as the string "12" or as 12 both land as
-- 12, and anything that is not a whole number is refused by name rather than
-- silently truncated. The cast is the validation.
-- -----------------------------------------------------------------------------
create function public.save_lead_program_targets(p_rows jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item     record;
  v_rep      uuid;
  v_year     integer;
  v_program  text;
  v_form     numeric;
  v_adm      numeric;
  v_total    integer := 0;
  v_reps     uuid[] := '{}';
  v_programs text[] := '{}';
begin
  if not public.is_admin() then
    raise exception 'Only an admin can set lead programme targets.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The target rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  /*
   * Serialise the whole batch against another admin saving at the same moment.
   * 0078 §5a takes the same lock for the same reason: without it two concurrent
   * saves of overlapping (rep, year, programme) keys deadlock or interleave,
   * and neither admin is told anything went wrong. A targets batch is small, so
   * the lock is held for no time worth measuring.
   */
  lock table public.lead_program_targets in exclusive mode;

  for v_item in select row_value from jsonb_array_elements(p_rows) as element(row_value)
  loop
    v_program := nullif(btrim(v_item.row_value ->> 'program'), '');
    if v_program is null then
      raise exception 'Every target row needs a programme name.'
        using errcode = 'check_violation';
    end if;

    begin
      v_rep := (v_item.row_value ->> 'rep_id')::uuid;
    exception when others then
      raise exception 'One of those reps could not be identified.'
        using errcode = 'invalid_text_representation';
    end;
    if v_rep is null then
      raise exception 'Every target row needs a rep.'
        using errcode = 'check_violation';
    end if;

    begin
      v_year := (v_item.row_value ->> 'admission_year')::integer;
      v_form := (v_item.row_value ->> 'form_target')::numeric;
      v_adm  := (v_item.row_value ->> 'admission_target')::numeric;
    exception when others then
      raise exception 'Target “%” carries a value that is not a number.', v_program
        using errcode = 'check_violation';
    end;

    if v_year is null or v_year not between 2000 and 2100 then
      raise exception 'Target “%” has an admission year outside 2000-2100.', v_program
        using errcode = 'check_violation';
    end if;

    /*
     * Whole numbers, checked here rather than left to the ::integer cast,
     * because a cast ROUNDS: 2.6 would become 3 and be stored as a target
     * nobody typed. `save_weekly_targets()` (0075 §4) makes the same check with
     * the same `trunc` comparison, for the same reason.
     */
    if v_form is null or v_adm is null
       or v_form <> trunc(v_form) or v_adm <> trunc(v_adm)
       or v_form < 0 or v_adm < 0 then
      raise exception
        'Target “%” must carry whole, non-negative form and admission numbers.', v_program
        using errcode = 'check_violation';
    end if;

    insert into public.lead_program_targets (
      rep_id, admission_year, program, form_target, admission_target
    ) values (
      v_rep, v_year, v_program, v_form::integer, v_adm::integer
    )
    on conflict (rep_id, admission_year, program) do update set
      form_target      = excluded.form_target,
      admission_target = excluded.admission_target,
      updated_at       = now();

    v_total := v_total + 1;
    if not (v_rep = any (v_reps)) then
      v_reps := array_append(v_reps, v_rep);
    end if;
    if not (lower(v_program) = any (v_programs)) then
      v_programs := array_append(v_programs, lower(v_program));
    end if;
  end loop;

  /*
   * A RECEIPT, NOT A PROMISE - the counts this function made as it went, never
   * the ones the browser offered beforehand. `lead-actions.ts` states the same
   * rule for `replace_leads()`'s three numbers, and an admin who has just
   * overwritten a set of targets is owed what actually landed.
   */
  return jsonb_build_object(
    'total', v_total,
    'reps', coalesce(array_length(v_reps, 1), 0),
    'programs', coalesce(array_length(v_programs, 1), 0)
  );
end;
$$;

revoke all on function public.save_lead_program_targets(jsonb) from public;
revoke all on function public.save_lead_program_targets(jsonb) from anon;
grant execute on function public.save_lead_program_targets(jsonb) to authenticated;

comment on function public.save_lead_program_targets(jsonb) is
  'Admin-only UPSERT of annual rep x programme lead targets, keyed on '
  '(rep_id, admission_year, program). NEVER deletes: saving one rep''s sheet '
  'leaves every other rep''s targets untouched. SECURITY INVOKER, so the '
  'admin-only write policies apply inside it. Returns {total, reps, programs} '
  'as a receipt of what landed.';


-- -----------------------------------------------------------------------------
-- 5. lead_target_achievement() - the report
--
-- ⚠ SECURITY DEFINER, AND IT HAS TO BE. This is the one place this migration
-- departs from the obvious reading, so the reasoning is written out:
-- `leads_select` (0078 §4) is a bare `public.is_admin()` and 0078 §7d asserts
-- it may never grow an `or supervises(...)`. So a TEAM LEAD selecting from
-- `public.leads` matches no row at all. An INVOKER copy of this function would
-- therefore work perfectly for an admin and hand every team lead a report whose
-- target column was full and whose achievement column was zero throughout -
-- with nothing on screen to say why, because an empty achievement is also what
-- a genuinely idle month looks like. `leads_report()` (0079, 0082) is DEFINER
-- for exactly this reason and says so; `my_leads()` (0078 §6, 0081 §3) is
-- DEFINER for the same one. This is the third member of that set.
--
-- ⚠ WHICH MAKES `public.supervises()` THE WHOLE OF THE SCOPING, TWICE OVER.
-- DEFINER bypasses RLS, so neither `leads_select` nor
-- `lead_program_targets_select` narrows anything inside this function: the
-- `reps` CTE's `public.supervises(pr.id)` is the only boundary on the target
-- side AND on the achievement side, because every other CTE joins through it.
-- Deleting that one line turns a supervisor's report into a company-wide one
-- for anybody holding a session. 0082 §2 says the same sentence about its own
-- single clause, and §6 below asserts this one is still in the body.
--
-- ⚠ THE STAFF GATE RAISES RATHER THAN RETURNING NOTHING. A rep reaching this
-- RPC gets a visible error a developer can see, not an empty grid that reads
-- like a quiet year - 0080 §2's reasoning, and the reason it matters more here
-- is that DEFINER means a rep who got past the gate would see everything.
--
-- ⚠ THE RESULT IS A UNION OF TWO KEY SETS, not a left join from either side.
-- A rep's rows are the programmes that have a TARGET or have LEADS:
--
--   target, leads     the ordinary row
--   target, no leads  a commitment nothing has been delivered against - the
--                     row somebody needs to see, and the one an inner join or
--                     a join from the leads side would have dropped
--   leads, no target  work happening against no commitment, which is either an
--                     unset target or a programme spelled differently from the
--                     target's - and either way is the misspelling signal this
--                     feature has instead of a foreign key
--
-- Both sides are keyed on `lower(btrim(...))` so the two spellings of one
-- programme meet. The RETURNED spelling prefers the target's, because that is
-- the one an admin typed and the one the rest of the screen is labelled with;
-- the lead's is the fallback for a programme that has no target at all.
--
-- ⚠ A LEAD WITH NO PROGRAMME IS EXCLUDED FROM ACHIEVEMENT, DELIBERATELY, and
-- this is the one piece of information this function drops. `leads.programs` is
-- nullable and is EMPTY in every export the client has sent so far, so such a
-- lead belongs to no programme and cannot be credited against a programme
-- target without inventing one. Grouping it under a NULL key instead would put
-- a row with no programme name into a report whose every other row has one,
-- and `program` would stop being a column the UI can rely on. The consequence
-- to know: summing `form_achieved` across this report does NOT reconcile with
-- the rep's total lead count while any lead has a blank Programs cell.
--
-- `count(l.id)` RATHER THAN `count(*)`, 0079 §2's rule. It costs nothing here -
-- the join to `leads` is inner, so there is no null-row to miscount - and it
-- keeps the two leads reports written the same way, which is what stops one of
-- them being "fixed" in a direction the other did not go.
--
-- ⚠ `leads_total` IS THE NINTH COLUMN AND IT IS NOT DECORATION. Without it the
-- two interesting rows above are INDISTINGUISHABLE from an ordinary one. A
-- programme with fifty leads of which none has reached `form_initiated = Yes`
-- returns `form_achieved = 0`; so does a programme whose name matches no lead
-- at all because the admin typed "B.Tech." and the export says "B.Tech". The
-- first is a pipeline that has not converted yet - normal, and nothing to act
-- on. The second is a broken target that will read zero for ever, and it is
-- precisely the failure this schema has no foreign key to prevent. One integer
-- separates them: `leads_total = 0` beside a non-zero target is the misspelling
-- signal, and `leads_total > 0` beside no target is work against no commitment.
-- It is a COUNT, so it adds nothing to this function's exposure - there is
-- still no lead name, email or mobile anywhere in the row shape, which is what
-- lets a team lead read it.
-- -----------------------------------------------------------------------------
create function public.lead_target_achievement(
  p_admission_year integer,
  p_campus         uuid default null,
  p_team_lead      uuid default null,
  p_rep            uuid default null,
  p_program        text default null
)
returns table (
  rep_id             uuid,
  rep_name           text,
  campus_id          uuid,
  program            text,
  form_target        integer,
  admission_target   integer,
  form_achieved      integer,
  admission_achieved integer,
  -- See the header: the one column that tells "not converted yet" from
  -- "this programme name matches no lead at all".
  leads_total        integer
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_program_key text := nullif(btrim(lower(coalesce(p_program, ''))), '');
begin
  if not (public.is_admin() or public.is_team_lead()) then
    raise exception 'Only an admin or team lead can view the lead target report.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_admission_year is null then
    raise exception 'The lead target report needs an admission year.'
      using errcode = 'check_violation';
  end if;

  if p_admission_year not between 2000 and 2100 then
    raise exception 'That admission year is not one we can report on.'
      using errcode = 'check_violation';
  end if;

  return query
  with reps as (
    /*
     * THE BOUNDARY. `supervises()` first, then the three display filters -
     * belt-and-braces over `profiles_select` exactly as 0080 §2's own reps CTE
     * writes it, and the clause §6 asserts is still here.
     */
    select pr.id, pr.name, pr.campus_id
      from public.profiles pr
     where pr.role = 'rep'
       and public.supervises(pr.id)
       and (p_campus    is null or pr.campus_id    = p_campus)
       and (p_team_lead is null or pr.team_lead_id = p_team_lead)
       and (p_rep       is null or pr.id           = p_rep)
  ),
  targets as (
    select t.rep_id,
           lower(btrim(t.program)) as program_key,
           -- One row per key by construction: lead_program_targets_unique is
           -- on `program` itself, so two rows could differ only in case. min()
           -- picks one deterministically rather than letting the aggregate
           -- fail, and the sums below are then the honest total of both.
           min(btrim(t.program))                as program_label,
           sum(t.form_target)::integer          as form_target,
           sum(t.admission_target)::integer     as admission_target
      from public.lead_program_targets t
      join reps r on r.id = t.rep_id
     where t.admission_year = p_admission_year
       and (v_program_key is null or lower(btrim(t.program)) = v_program_key)
     group by t.rep_id, lower(btrim(t.program))
  ),
  achievement as (
    /*
     * ⚠ THE SHARED-SOURCE FAN-OUT IS INTENTIONAL AND IS NOT A BUG TO FIX HERE.
     * `lead_source_reps` is many-to-many (0078 §2), so a source worked by two
     * reps credits BOTH of them with its leads - which is the honest answer,
     * because both reps worked that source. The arithmetic consequence has to
     * be known rather than discovered: summing achievement across reps can
     * therefore exceed the number of leads in the snapshot. `leads_report()`
     * has had the same property since 0079.
     */
    select m.rep_id,
           lower(btrim(l.programs))          as program_key,
           min(btrim(l.programs))            as program_label,
           -- THE TWO PREDICATES. Bare literals, no wildcards, and NEITHER
           -- reads payment_status - see the file header, and §6 asserts it.
           count(l.id) filter (
             where l.form_initiated ilike 'Yes'
           )::integer                        as form_achieved,
           count(l.id) filter (
             where l.admission_status ilike 'Admitted'
           )::integer                        as admission_achieved,
           count(l.id)::integer              as leads_total
      from public.lead_source_reps m
      join reps r on r.id = m.rep_id
      join public.leads l on l.source_name = m.source_name
     where btrim(coalesce(l.programs, '')) <> ''
       and (v_program_key is null or lower(btrim(l.programs)) = v_program_key)
     group by m.rep_id, lower(btrim(l.programs))
  ),
  keys as (
    select t.rep_id, t.program_key from targets t
    union
    select a.rep_id, a.program_key from achievement a
  )
  select
    k.rep_id,
    r.name                                      as rep_name,
    r.campus_id,
    -- The admin's spelling wins; the lead's is the fallback for a programme
    -- nobody has set a target for.
    coalesce(t.program_label, a.program_label)   as program,
    coalesce(t.form_target, 0)                   as form_target,
    coalesce(t.admission_target, 0)              as admission_target,
    coalesce(a.form_achieved, 0)                 as form_achieved,
    coalesce(a.admission_achieved, 0)            as admission_achieved,
    coalesce(a.leads_total, 0)                   as leads_total
    from keys k
    join reps r
      on r.id = k.rep_id
    left join targets t
      on t.rep_id = k.rep_id and t.program_key = k.program_key
    left join achievement a
      on a.rep_id = k.rep_id and a.program_key = k.program_key
   order by r.name nulls last, coalesce(t.program_label, a.program_label);
end;
$fn$;

revoke all on function public.lead_target_achievement(integer, uuid, uuid, uuid, text)
  from public;
revoke all on function public.lead_target_achievement(integer, uuid, uuid, uuid, text)
  from anon;
grant execute on function public.lead_target_achievement(integer, uuid, uuid, uuid, text)
  to authenticated;

comment on function public.lead_target_achievement(integer, uuid, uuid, uuid, text) is
  'Per rep, per programme: the annual target beside what the current leads '
  'snapshot has produced. form_achieved counts leads.form_initiated ilike '
  '''Yes'' and admission_achieved counts leads.admission_status ilike '
  '''Admitted'' - NEITHER reads payment_status. Rows are the UNION of '
  'programmes that have a target and programmes that have leads, so an unmet '
  'commitment and an unmatched programme are both visible. SECURITY DEFINER '
  'because a team lead matches no row of public.leads; supervises() in the '
  'reps CTE is the whole of the scoping. leads_total is what tells "not '
  'converted yet" from "this programme name matches no lead", which is this '
  'feature''s only guard against a misspelled target. Leads with a blank '
  'Programs cell are excluded from achievement - they belong to no programme.';


-- -----------------------------------------------------------------------------
-- 6. Prove it landed the way it was meant to
--
-- STRUCTURAL ONLY. Behavioural coverage - that the two counts are right, that
-- they are independent of payment_status, that a save upserts rather than
-- duplicating, that one rep's save leaves another's alone, that an admin gets
-- every rep and a team lead only their own, and that a rep is refused - lives
-- in tests/integration/lead-targets.test.ts, because it needs authenticated
-- sessions in three different roles. The same division 0077, 0078, 0079, 0080
-- and 0082 all state.
--
-- array_append() throughout, never `||`. 0041 §7 records why: `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report, so the bug hides until the moment the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  save_fn  oid;
  rep_fn   oid;
  args     text;
  body     text;
begin
  -- 6a. The table, its columns and its constraints.
  if to_regclass('public.lead_program_targets') is null then
    raise exception '0084 did not apply cleanly: lead_program_targets is missing';
  end if;

  for args in
    select c.needed
      from (values
        ('id'), ('rep_id'), ('admission_year'), ('program'),
        ('form_target'), ('admission_target'), ('created_at'), ('updated_at')
      ) as c(needed)
     where not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'lead_program_targets'
          and column_name = c.needed
     )
  loop
    problems := array_append(problems, 'lead_program_targets is missing column ' || args);
  end loop;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lead_program_targets'
       and column_name in ('rep_id', 'admission_year', 'program', 'form_target', 'admission_target')
       and is_nullable = 'YES'
  ) then
    problems := array_append(problems, 'a required lead_program_targets column is nullable');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_program_targets_unique'
       and conrelid = 'public.lead_program_targets'::regclass
       and contype = 'u'
       and pg_get_constraintdef(oid) = 'UNIQUE (rep_id, admission_year, program)'
  ) then
    problems := array_append(
      problems,
      'lead_program_targets_unique is missing or has the wrong columns - the UPSERT''s ON CONFLICT would fail with 42P10'
    );
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_program_targets_rep_fk'
       and conrelid = 'public.lead_program_targets'::regclass
       and confrelid = 'public.profiles'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(
      problems,
      'the rep FK is missing or not ON DELETE CASCADE - delete_member() would start failing'
    );
  end if;

  for args in
    select c.needed
      from (values
        ('lead_program_targets_program_present'),
        ('lead_program_targets_year_valid'),
        ('lead_program_targets_non_negative')
      ) as c(needed)
     where not exists (
       select 1 from pg_constraint
        where conname = c.needed
          and conrelid = 'public.lead_program_targets'::regclass
          and contype = 'c'
     )
  loop
    problems := array_append(problems, 'CHECK ' || args || ' is missing');
  end loop;

  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'lead_program_targets'
       and indexname = 'lead_program_targets_year_program_idx'
  ) then
    problems := array_append(problems, 'lead_program_targets_year_program_idx is missing');
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.lead_program_targets'::regclass
       and tgname = 'lead_program_targets_set_updated_at'
       and not tgisinternal
  ) then
    problems := array_append(problems, 'the updated_at trigger is missing');
  end if;

  -- 6b. RLS, the four policies, and the grants.
  if not (select relrowsecurity from pg_class where oid = 'public.lead_program_targets'::regclass) then
    problems := array_append(problems, 'RLS is not enabled on lead_program_targets');
  end if;

  if (select count(*) from pg_policy where polrelid = 'public.lead_program_targets'::regclass) <> 4 then
    problems := array_append(
      problems,
      'expected select/insert/update/delete lead_program_targets policies'
    );
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'lead_program_targets_select'
       and polrelid = 'public.lead_program_targets'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%supervises%'
  ) then
    problems := array_append(problems, 'lead_program_targets_select is not supervises()-scoped');
  end if;

  if (select count(*) from pg_policy
       where polrelid = 'public.lead_program_targets'::regclass
         and polcmd in ('a', 'w', 'd')
         and coalesce(pg_get_expr(polwithcheck, polrelid), pg_get_expr(polqual, polrelid))
             like '%is_admin%') <> 3 then
    problems := array_append(
      problems,
      'lead_program_targets write policies are not all admin-gated'
    );
  end if;

  if has_table_privilege('anon', 'public.lead_program_targets', 'SELECT')
     or has_table_privilege('anon', 'public.lead_program_targets', 'INSERT')
     or has_table_privilege('anon', 'public.lead_program_targets', 'UPDATE')
     or has_table_privilege('anon', 'public.lead_program_targets', 'DELETE') then
    problems := array_append(problems, 'anon unexpectedly has lead_program_targets privileges');
  end if;

  if not has_table_privilege('authenticated', 'public.lead_program_targets', 'SELECT')
     or not has_table_privilege('authenticated', 'public.lead_program_targets', 'INSERT')
     or not has_table_privilege('authenticated', 'public.lead_program_targets', 'UPDATE')
     or not has_table_privilege('authenticated', 'public.lead_program_targets', 'DELETE') then
    problems := array_append(
      problems,
      'authenticated is missing a required lead_program_targets grant'
    );
  end if;

  /*
   * 6c. The two functions, at their EXACT identity arguments and with exactly
   *     one of each name. 0083 §4b records why the overload check matters: a
   *     second form left standing beside the intended one is what PostgREST
   *     silently resolves an unparameterised call to, and the symptom is a
   *     filter that does nothing.
   */
  save_fn := to_regprocedure('public.save_lead_program_targets(jsonb)');
  rep_fn  := to_regprocedure('public.lead_target_achievement(integer,uuid,uuid,uuid,text)');

  if save_fn is null then
    problems := array_append(problems, 'save_lead_program_targets(jsonb) is missing');
  end if;
  if rep_fn is null then
    problems := array_append(
      problems,
      'lead_target_achievement(integer,uuid,uuid,uuid,text) is missing'
    );
  end if;

  if save_fn is not null then
    select pg_get_function_identity_arguments(save_fn) into args;
    if args <> 'p_rows jsonb' then
      problems := array_append(problems, 'save_lead_program_targets has the wrong signature: ' || args);
    end if;
  end if;

  if rep_fn is not null then
    select pg_get_function_identity_arguments(rep_fn) into args;
    if args <> 'p_admission_year integer, p_campus uuid, p_team_lead uuid, p_rep uuid, p_program text' then
      problems := array_append(problems, 'lead_target_achievement has the wrong signature: ' || args);
    end if;
  end if;

  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'save_lead_program_targets') <> 1 then
    problems := array_append(problems, 'save_lead_program_targets is overloaded');
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'lead_target_achievement') <> 1 then
    problems := array_append(problems, 'lead_target_achievement is overloaded');
  end if;

  /*
   * 6d. The security properties, and they differ between the two on purpose.
   *
   * The SAVE is INVOKER so §3's admin-only write policies apply inside it.
   * The REPORT is DEFINER because `leads_select` is a bare is_admin() and a
   * team lead matches no row of public.leads - an INVOKER copy would hand them
   * a report with a full target column and a zero achievement column. §5's
   * header gives the whole argument. It is also STABLE, so it can be inlined
   * and cached per statement.
   */
  if save_fn is not null and (select prosecdef from pg_proc where oid = save_fn) then
    problems := array_append(
      problems,
      'save_lead_program_targets is SECURITY DEFINER - it must be INVOKER so the admin-only write policies apply inside it'
    );
  end if;

  if rep_fn is not null and not (select prosecdef from pg_proc where oid = rep_fn) then
    problems := array_append(
      problems,
      'lead_target_achievement is SECURITY INVOKER - a team lead matches no row of public.leads, so it must be DEFINER'
    );
  end if;

  if rep_fn is not null and (select provolatile from pg_proc where oid = rep_fn) <> 's' then
    problems := array_append(problems, 'lead_target_achievement is not STABLE');
  end if;

  /*
   * ⚠ `proconfig` STORES IT AS `search_path=""`, NOT AS `search_path=`, and a
   * first draft of this check asserted the latter and failed on all three
   * functions at once. The value is a GUC assignment string with the empty
   * string QUOTED, so the element reads `search_path=""`. Both spellings are
   * accepted here because the quoting is Postgres's business and not this
   * migration's; what matters is that search_path is pinned at all, which is
   * what stops a DEFINER function resolving an unqualified name through a
   * caller's path.
   */
  for args in
    select f.name
      from (values
        ('save_lead_program_targets'), ('lead_target_achievement'),
        ('set_lead_program_target_updated_at')
      ) as f(name)
     where not exists (
       select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = f.name
          and exists (
            select 1 from unnest(p.proconfig) cfg
             where cfg in ('search_path=""', 'search_path=')
          )
     )
  loop
    problems := array_append(problems, args || ' does not pin search_path to the empty string');
  end loop;

  /*
   * 6e. The predicates are actually in the body, and the WRONG one is not.
   *     0082 §4e asserts the same absence for its own two counts: pointing
   *     either of these at `payment_status` - the tempting fix the day they
   *     both read zero, because that column has data - answers a different
   *     question under this one's name, and nothing about the report would look
   *     broken.
   */
  if rep_fn is not null then
    /*
     * ⚠ COMMENTS STRIPPED FIRST, AND THIS IS NOT A NICETY. §5's body carries
     * the sentence "NEITHER reads payment_status" as an inline comment — the
     * documentation that exists to stop the mistake — so the negative check
     * below matched on the warning itself and the migration refused to apply
     * with "lead_target_achievement references payment_status". Exactly the
     * trap `tests/unit/lead-parse.test.ts` records for `xlsx-read.ts`, whose
     * header quotes the forbidden `new Worker(URL.createObjectURL(...))`
     * verbatim and had to be checked against comment-stripped code for the
     * same reason. Asserting against prose is asserting against the wrong text.
     *
     * Block comments go first (non-greedy, `.` matching newlines, which is
     * Postgres's default for a regex with no `n` flag), then `--` to end of
     * line. A `--` inside a string literal would be collateral damage; there is
     * none in this function, and the positive checks below would catch a strip
     * that ate the body.
     */
    select
      regexp_replace(
        regexp_replace(prosrc, '/\*.*?\*/', '', 'g'),
        '--[^' || chr(10) || ']*', '', 'g'
      )
      into body
      from pg_proc where oid = rep_fn;

    if body not like '%form_initiated%' then
      problems := array_append(problems, 'lead_target_achievement does not read form_initiated');
    end if;
    if body not like '%Admitted%' then
      problems := array_append(problems, 'lead_target_achievement does not count Admitted');
    end if;
    if body not like '%admission_status%' then
      problems := array_append(problems, 'lead_target_achievement does not read admission_status');
    end if;
    if body like '%payment_status%' then
      problems := array_append(
        problems,
        'lead_target_achievement references payment_status - the achievement counts must read form_initiated and admission_status only'
      );
    end if;
    if body not like '%supervises%' then
      problems := array_append(
        problems,
        'lead_target_achievement has lost its supervises() clause - the report would be company-wide for any session'
      );
    end if;
    if body not like '%count(l.id)%' then
      problems := array_append(problems, 'lead_target_achievement does not use count(l.id)');
    end if;
    if body not like '%leads_total%' then
      problems := array_append(
        problems,
        'lead_target_achievement does not return leads_total - a zero achievement would then be indistinguishable from a programme name that matches no lead'
      );
    end if;
    if body not like '%is_team_lead%' or body not like '%is_admin%' then
      problems := array_append(problems, 'lead_target_achievement has lost its staff gate');
    end if;
  end if;

  -- 6f. Execute grants: anon denied, authenticated allowed.
  if save_fn is not null and (
       has_function_privilege('anon', save_fn, 'EXECUTE')
       or not has_function_privilege('authenticated', save_fn, 'EXECUTE')
     ) then
    problems := array_append(
      problems,
      'save_lead_program_targets execute grants are not anon-denied/authenticated-only'
    );
  end if;

  if rep_fn is not null and (
       has_function_privilege('anon', rep_fn, 'EXECUTE')
       or not has_function_privilege('authenticated', rep_fn, 'EXECUTE')
     ) then
    problems := array_append(
      problems,
      'lead_target_achievement execute grants are not anon-denied/authenticated-only'
    );
  end if;

  /*
   * 6g. THE WEEKLY TARGET MODULE IS UNTOUCHED. The one failure this migration
   *     could cause outside its own objects is colliding with the feature whose
   *     name it shares, so the check is explicit rather than assumed: every
   *     column of public.targets that 0013 and 0040 created is still there, and
   *     this migration added nothing to it.
   */
  if to_regclass('public.targets') is not null then
    for args in
      select c.needed
        from (values
          ('period'), ('period_start'), ('meetings'), ('sessions_set'),
          ('sessions_done'), ('locked')
        ) as c(needed)
       where not exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'targets'
            and column_name = c.needed
       )
    loop
      problems := array_append(problems, 'public.targets lost column ' || args);
    end loop;

    if exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'targets'
         and column_name in ('program', 'admission_year')
    ) then
      problems := array_append(
        problems,
        'public.targets grew a programme or year column - the annual targets belong in lead_program_targets'
      );
    end if;
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0084 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0084 applied cleanly: lead_program_targets + save_lead_program_targets(jsonb) [INVOKER] + lead_target_achievement(integer,uuid,uuid,uuid,text) [DEFINER, STABLE]';
end $$;

commit;
