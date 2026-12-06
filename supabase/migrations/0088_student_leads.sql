-- =============================================================================
-- KUbeats - migration 0088: the student leads themselves
--
-- Pass 2 of 4. 0087 built the CATALOGUES an admin maintains; this builds the
-- rows a rep creates against them, the audit trail, and the follow-up a status
-- opens and closes.
--
-- ⚠ IT DEPENDS ON 0087 AND CANNOT BE APPLIED WITHOUT IT. Every foreign key
-- below points at public.programs, public.lead_statuses or
-- public.lead_sub_statuses. Section 0 refuses rather than letting the first
-- `references` fail with a message about a missing relation.
--
-- WHAT THIS ADDS
--
--   public.student_leads               one enquiring student, owned by one rep
--   public.student_lead_history        append-only, one row per field that moved
--   public.student_follow_ups          what is owed on a lead, and when
--   public.create_student_lead()       insert + open the first follow-up
--   public.update_student_lead()       edit the details, never the status
--   public.change_student_lead_status() the Open/Closed automation
--
-- THE SHAPE IS BORROWED, TABLE BY TABLE, AND EACH BORROWING IS NAMED:
--
--   student_leads' RLS          public.rep_daily_status (0069 section 3), the
--                               three-clause SELECT and the campus-bearing
--                               INSERT/UPDATE, both halves.
--   student_lead_history        public.institute_reassignment_history (0058),
--                               all five of its properties.
--   the follow-up automation    public.materialise_due_followups() (0053), its
--                               advisory lock and its `not exists` dedupe.
--   the open-status rule        public.enforce_follow_up_when_open() (0023),
--                               asking the CATEGORY rather than a list.
--
-- -----------------------------------------------------------------------------
-- FIVE DECISIONS WORTH READING BEFORE CHANGING ANY OF IT
-- -----------------------------------------------------------------------------
--
-- 1. public.student_follow_ups IS A SEPARATE TABLE FROM public.follow_up_tasks,
-- AND IT IS NOT A PREFERENCE. Three things make that table unusable here, any
-- one of which would be enough:
--     * `institute_id uuid not null` (0038). A student lead has no institute,
--       and inventing one would put a person in the school pipeline.
--     * Its RLS routes entirely through `institutes.registered_by` (0042) -
--       `exists (select 1 from institutes i where i.id = institute_id and
--       supervises(i.registered_by))` - so a row with no institute is
--       unreachable by every policy on it.
--     * `follow_up_tasks_kind_valid` admits 'call' and 'meeting' only, and
--       since 0046/0052/0063 a kind='call' row IS the saved call report, with
--       twenty-three columns of visit vocabulary hanging off it.
--   So: a separate table with the same discipline, and `state` as an explicit
--   three-value column rather than 0038's `done_at is null`, because the
--   client's spec asks for pending / completed / closed and "closed" is not
--   "done" - a closed-lead follow-up was never completed, it stopped being
--   owed.
--
-- 2. CLOSING A LEAD NULLS ITS follow_up_date, which is what makes "reopening
-- requires a fresh date" true with NO special case anywhere. The alternative -
-- leaving the old date on the row - means a reopen with no date passes the
-- open-status trigger on a stale value, so the rule would have to be written a
-- second time inside the RPC and the two could drift. Nulling it makes the
-- ordinary trigger the only rule, and it is also the honest state: a lead with
-- no pending follow-up should not be showing a due date.
--   This DIFFERS from the institute side on purpose. 0023 says a closed
--   institute status "may still carry a follow-up - they said no, ask again
--   next intake". There, `visits.follow_up_date` is a note on a visit record.
--   Here it is the date a live row in student_follow_ups is keyed to, and
--   closing closes that row - so a surviving date would point at nothing.
--
-- 3. HISTORY IS WRITTEN BY A TRIGGER, NOT BY THE RPCs. The RPCs still write it
-- "in one transaction" - a trigger is inside the caller's transaction by
-- definition - but putting the writer in the database rather than in three
-- functions means every path records itself, including a direct PostgREST
-- UPDATE by an admin, and no future fourth writer can forget. That is 0058's
-- arrangement exactly, and 0011's.
--   THE TRIGGER STORES NAMES, NOT uuids, for status, sub-status and programme.
-- A uuid in a timeline is unreadable, and resolving the name AT WRITE TIME is
-- what an audit wants: renaming a status later must not rewrite what the
-- history says happened. The id is deliberately not kept beside it - this
-- table is a record of what a person saw, not a join key.
--
-- 4. THE DEDUPE LOGIC IS THE FRIENDLY PATH; THE PARTIAL UNIQUE INDEX IS THE
-- GUARANTEE. `student_follow_ups_one_pending` is unique on `lead_id` partial on
-- `state = 'pending'`, so a second pending row is impossible whatever any
-- caller does - the shape 0033's daily_plans_one_open_visit and 0053's
-- daily_plans_one_active_follow_up both use. The `update ... where state =
-- 'pending'` inside the RPC is what makes the common case quiet rather than a
-- 23505.
--
-- 5. THE FOLLOW-UP UPSERT IS WRITTEN TWICE, IN create_student_lead() AND IN
-- change_student_lead_status(), AND THAT IS DELIBERATE. The obvious fix is a
-- shared helper - but both RPCs are SECURITY INVOKER, so a helper they call
-- must itself be EXECUTE-able by `authenticated`, which would make it a SECOND
-- PUBLIC WRITER in front of the one table whose whole point is that the status
-- decides what is owed. A rep could then open a follow-up on a closed lead.
-- Twelve duplicated lines against a bypassable rule is not a close call;
-- CLAUDE.md's screen-ownership argument is the same one. A trigger on
-- student_leads was the other candidate and is arguably better still, but the
-- RPC is where a reader goes looking for "what happens when the status
-- changes", so the rule lives where it is read.
--
-- ORDER: APPLY THIS BEFORE THE CODE SHIPS, and AFTER 0087. Additive - no
-- existing table, policy, function or row is touched. Applied early it sits
-- unread; shipped first it empties /student-leads and fails every write.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY ONCE: every `create table` omits `if not exists`.
--
-- DOWN
--   supabase/rollbacks/0088_student_leads_down.sql. It drops the cross-table
--   SELECT policy explicitly before the tables and never uses CASCADE - on a
--   live database CASCADE would take whatever else has since been hung off
--   these tables, Pass 4's report views included. ⚠ AND IT DESTROYS REAL
--   WORK: every lead, every follow-up and the whole append-only history that
--   exists so those changes could not be lost. Take a backup first; that file
--   does not.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0087 first
--
-- Raised rather than collected, and before anything is created: every table
-- below carries a foreign key into one of 0087's three catalogues, and the
-- error Postgres gives for a missing one names a relation rather than a
-- migration.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.lead_statuses') is null
     or to_regclass('public.lead_sub_statuses') is null
     or to_regclass('public.programs') is null then
    raise exception
      '0088 needs 0087: apply supabase/migrations/0087_student_lead_config.sql first';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. public.student_leads
--
-- `rep_id` IS THE OWNER AND THE PERMISSION, the way `institutes.registered_by`
-- is. Section 4's policies key on it, so moving it is a permissions change and
-- not bookkeeping - which is why Pass 3's reassignment will go through an
-- admin-only action with an audit row, exactly as reassignInstitute() does.
--
-- `campus_id` IS NOT NULL AND IS NEVER THE REP'S TO CHOOSE. The RPC takes it
-- from `my_campus()`; see section 5 and institute-actions.ts's own note. It is
-- `on delete restrict` because a campus with leads on it should not vanish
-- under them - deactivating is `campuses.active = false`.
--
-- ALL THREE CATALOGUE KEYS ARE `on delete restrict`, which is belt over braces:
-- 0087 grants nobody DELETE on any of the three, so the restriction is already
-- unreachable through the API. It is declared anyway so the intent survives a
-- future migration that grants one by accident - the delete would then be
-- refused rather than silently stranding a lead on a status that no longer
-- exists. `program_id` and `sub_status_id` are NULLABLE and `status_id` is not:
-- a lead always sits somewhere, and the other two are refinements.
--
-- `mobile` and `email` ARE OPTIONAL AND STILL VALIDATED. "Optional means may be
-- absent, never may be wrong" - `visits_met_phone_valid` (0018) is the
-- precedent and the regex is its, character for character.
-- -----------------------------------------------------------------------------
create table public.student_leads (
  id            uuid primary key default gen_random_uuid(),
  rep_id        uuid not null references public.profiles (id),
  campus_id     uuid not null references public.campuses (id) on delete restrict,
  program_id    uuid references public.programs (id) on delete restrict,
  status_id     uuid not null references public.lead_statuses (id) on delete restrict,
  sub_status_id uuid references public.lead_sub_statuses (id) on delete restrict,

  student_name  text not null,
  mobile        text,
  email         text,
  -- No default. A date is owed only when the status says so, and
  -- enforce_student_follow_up_when_open() below is what asks.
  follow_up_date date,
  remarks       text,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references public.profiles (id) on delete set null default auth.uid(),

  constraint student_leads_name_present check (length(btrim(student_name)) > 0),
  constraint student_leads_name_length check (length(btrim(student_name)) <= 160),
  -- visits_met_phone_valid's regex (0018), for its reason.
  constraint student_leads_mobile_valid
    check (mobile is null or mobile ~ '^[0-9]{10}$'),
  -- Deliberately loose. An address either has the shape of one or it does not;
  -- anything stricter refuses real addresses, and nothing here sends mail.
  constraint student_leads_email_valid
    check (email is null or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  constraint student_leads_email_length check (email is null or length(email) <= 254),
  constraint student_leads_remarks_length check (remarks is null or length(remarks) <= 2000)
);

comment on table public.student_leads is
  'One enquiring student, owned by one rep and scoped to one campus. The '
  'manual pipeline, deliberately NOT public.leads - that is the Meritto '
  'snapshot, fully replaced on every upload, with no history and no rep '
  'writes. These rows persist, grow, and are created by the rep who owns them.';

comment on column public.student_leads.campus_id is
  'Set from my_campus() for a rep and named explicitly by an admin; a rep''s '
  'submitted value is IGNORED rather than trusted, which is the rule '
  'createInstitute() states - honouring it could only ever let a tampered '
  'form try for a campus that is not theirs and be refused later.';

comment on column public.student_leads.follow_up_date is
  'The day this lead is next owed something. REQUIRED while the status is '
  'open (enforce_student_follow_up_when_open, FO048) and NULLED when the lead '
  'is closed - see 0088''s header, decision 2: that is what makes "reopening '
  'needs a fresh date" true without writing the rule twice.';

-- The dashboard's four buckets and the rep's own list both ask "what does this
-- rep owe, by date". Partial on the predicate for the reason
-- follow_up_tasks_open (0038) is: the dateless rows are the majority over time
-- and no screen asks for them.
create index student_leads_follow_up_idx
  on public.student_leads (rep_id, follow_up_date)
  where follow_up_date is not null;

-- The listing page is "this rep's leads, newest first", paged.
create index student_leads_rep_created_idx
  on public.student_leads (rep_id, created_at desc, id);

-- Pass 4's report groups by these three; the filters on the listing use them
-- too.
create index student_leads_status_idx on public.student_leads (status_id);
create index student_leads_program_idx on public.student_leads (program_id);
create index student_leads_campus_idx on public.student_leads (campus_id);


-- -----------------------------------------------------------------------------
-- 2. The two rules a CHECK cannot express, as triggers
--
-- Both cross tables - one asks whether a sub-status belongs to a status, the
-- other asks a status's category - and a CHECK constraint may not reference
-- another table. That is the same reason enforce_follow_up_when_open() (0023)
-- is a trigger rather than a CHECK.
--
-- SECURITY DEFINER on both, matching 0023's and 0014's: they read the
-- catalogues to answer a question about the row being written, and a rep whose
-- campus scoping hides a status must still be refused for the right reason
-- rather than told the status does not exist. The functions are narrow, return
-- booleans-worth-of-decision, and are granted to nobody.
-- -----------------------------------------------------------------------------

create or replace function public.enforce_student_sub_status_parent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.sub_status_id is null then
    return new;
  end if;

  if not exists (
    select 1
      from public.lead_sub_statuses s
     where s.id = new.sub_status_id
       and s.status_id = new.status_id
  ) then
    raise exception
      'That sub-status does not belong to the chosen status.'
      using errcode = 'FO047';
  end if;

  return new;
end;
$$;

comment on function public.enforce_student_sub_status_parent is
  'A sub-status belongs to exactly one status (0087), and this is what stops a '
  'lead pairing one with another status''s. A trigger rather than a CHECK '
  'because the question crosses a table.';

revoke all on function public.enforce_student_sub_status_parent() from public, anon, authenticated;

drop trigger if exists student_leads_sub_status_parent on public.student_leads;
create trigger student_leads_sub_status_parent
  before insert or update of status_id, sub_status_id on public.student_leads
  for each row execute function public.enforce_student_sub_status_parent();


/*
 * enforce_follow_up_when_open() (0023) pointed at this module's vocabulary.
 *
 * It asks `lead_statuses.category` rather than holding a list, for that
 * function's reason: the app's `followUpRequired()` and this ask one question
 * of one table, so neither side keeps its own copy and they cannot drift. An
 * admin adding an open status gets the rule for free.
 */
create or replace function public.enforce_student_follow_up_when_open()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.follow_up_date is not null then
    return new;
  end if;

  if exists (
    select 1
      from public.lead_statuses s
     where s.id = new.status_id
       and s.category = 'open'
  ) then
    raise exception
      'That status leaves the lead open, so a follow-up date is needed.'
      using errcode = 'FO048';
  end if;

  return new;
end;
$$;

comment on function public.enforce_student_follow_up_when_open is
  'FO048: an OPEN lead status needs a follow-up date. The student-lead twin of '
  'enforce_follow_up_when_open() (0023, FO016), asking lead_statuses.category '
  'rather than repeating a list. A CLOSED status needs none - and '
  'change_student_lead_status() nulls the date on closing, which is what makes '
  'a reopen need a fresh one with no second rule.';

revoke all on function public.enforce_student_follow_up_when_open() from public, anon, authenticated;

drop trigger if exists student_leads_follow_up_when_open on public.student_leads;
create trigger student_leads_follow_up_when_open
  before insert or update of status_id, follow_up_date on public.student_leads
  for each row execute function public.enforce_student_follow_up_when_open();


-- `updated_at` maintained in the database, so a direct write cannot leave it
-- stale. The listing's "Last Updated" column reads it.
create or replace function public.touch_student_lead()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.touch_student_lead() from public, anon, authenticated;

drop trigger if exists student_leads_touch on public.student_leads;
create trigger student_leads_touch
  before update on public.student_leads
  for each row execute function public.touch_student_lead();


-- -----------------------------------------------------------------------------
-- 3. public.student_lead_history - append-only
--
-- institute_reassignment_history (0058) in full, all five properties:
--   * no cascading foreign keys, so deleting a lead or a profile later cannot
--     destroy the evidence;
--   * `grant select` only - the DEFINER trigger is the one writer;
--   * a write trigger with `when (old.* is distinct from new.*)`, so a no-op
--     update records nothing;
--   * a (parent, time desc, id) index, which is the order the timeline reads;
--   * a `before update or delete or truncate ... for each statement`
--     immutability trigger.
--
-- THE NARROW SHAPE, NOT call_report_edits'. That table (0063) carries a column
-- pair per field - eleven columns for five fields - which is right when one
-- action edits a known set at once. A lead's timeline is a mixed sequence of
-- single changes read in order, so one row per change with a type and two text
-- values is both smaller and the shape the screen actually renders.
-- -----------------------------------------------------------------------------
create table public.student_lead_history (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid not null,
  change_type text not null,
  old_value   text,
  new_value   text,
  actor       uuid,
  changed_at  timestamptz not null default now(),

  constraint student_lead_history_type_valid check (
    change_type in (
      'created', 'status', 'sub_status', 'follow_up_date',
      'remarks', 'program', 'reassigned', 'student_name', 'mobile', 'email'
    )
  )
);

comment on table public.student_lead_history is
  'Append-only: one row per field that moved on a student lead, newest read '
  'first. Written ONLY by record_student_lead_change(). Stores the NAME of a '
  'status, sub-status or programme rather than its id, resolved at write time '
  '- renaming one later must not rewrite what the history says happened.';

create index student_lead_history_lookup
  on public.student_lead_history (lead_id, changed_at desc, id);


-- -----------------------------------------------------------------------------
-- 4. public.student_follow_ups
--
-- `state` RATHER THAN 0038's `done_at is null`, because the client's spec asks
-- for three outcomes and two of them are not "done": a COMPLETED follow-up was
-- acted on, a CLOSED one stopped being owed because the lead closed. Collapsing
-- them would make the dashboard's Completed bucket count abandoned work.
--
-- `on delete cascade` from the lead, which is safe because section 6 grants
-- nobody DELETE on public.student_leads - the cascade is reachable by the
-- service role alone, which is what lets an integration test clean up after
-- itself. Same arrangement 0087 gives lead_sub_statuses.
-- -----------------------------------------------------------------------------
create table public.student_follow_ups (
  id         uuid primary key default gen_random_uuid(),
  lead_id    uuid not null references public.student_leads (id) on delete cascade,
  rep_id     uuid not null references public.profiles (id),
  -- app_today(), NEVER current_date. 0008's lockstep rule: a row created at
  -- 23:00 IST must carry that day, not the next.
  due_date   date not null default public.app_today(),
  state      text not null default 'pending',
  created_at timestamptz not null default now(),
  closed_at  timestamptz,
  closed_by  uuid references public.profiles (id) on delete set null,

  constraint student_follow_ups_state_valid
    check (state in ('pending', 'completed', 'closed')),
  -- The two together, so a row cannot claim to be finished and carry no time,
  -- or carry a time while still pending. 0038's outcome_needs_done, both ways.
  constraint student_follow_ups_closed_at_matches_state check (
    (state = 'pending' and closed_at is null)
    or (state <> 'pending' and closed_at is not null)
  )
);

comment on table public.student_follow_ups is
  'What is owed on a student lead, and when. DELIBERATELY NOT '
  'public.follow_up_tasks: that table requires an institute, scopes its RLS '
  'through institutes.registered_by, and its kind=call rows are the saved call '
  'reports. See 0088''s header, decision 1.';

comment on column public.student_follow_ups.state is
  'pending = still owed. completed = a rep acted on it. closed = the lead '
  'closed and it stopped being owed. The last two are NOT the same thing, '
  'which is why this is a three-value column rather than 0038''s done_at.';

/*
 * ⚠ ONE PENDING FOLLOW-UP PER LEAD, AND THIS IS THE GUARANTEE.
 *
 * The RPCs below update an existing pending row rather than inserting a second
 * one, which is the quiet path; this index is what makes a duplicate
 * impossible whatever any caller does, including a direct PostgREST insert by
 * an admin. Unique on lead_id, partial on the predicate - the shape
 * daily_plans_one_open_visit (0033) and daily_plans_one_active_follow_up
 * (0053) both use, and for the same reason: the closed rows are the majority
 * over time and no uniqueness rule should see them.
 */
create unique index student_follow_ups_one_pending
  on public.student_follow_ups (lead_id)
  where state = 'pending';

-- The dashboard's four buckets: this rep's rows, by date, by state.
create index student_follow_ups_rep_due_idx
  on public.student_follow_ups (rep_id, state, due_date);


-- -----------------------------------------------------------------------------
-- 5. record_student_lead_change() - the one writer of the history
--
-- 0058's trigger, widened from one column to ten. SECURITY DEFINER because the
-- history table grants nobody INSERT: the evidence must not be writable by the
-- person being recorded.
--
-- TWO TRIGGERS, ONE FUNCTION. The INSERT one has no WHEN clause (there is no
-- OLD to compare); the UPDATE one carries `when (old.* is distinct from new.*)`
-- so a save that changed nothing records nothing. The function branches on
-- TG_OP.
--
-- NAMES, NOT ids - see the header, decision 3. The three lookups are against
-- tables of a few dozen rows and happen only when that field actually moved.
-- -----------------------------------------------------------------------------
create or replace function public.record_student_lead_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (
      new.id,
      'created',
      null,
      (select s.name from public.lead_statuses s where s.id = new.status_id),
      v_actor
    );
    return null;
  end if;

  if new.status_id is distinct from old.status_id then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (
      new.id,
      'status',
      (select s.name from public.lead_statuses s where s.id = old.status_id),
      (select s.name from public.lead_statuses s where s.id = new.status_id),
      v_actor
    );
  end if;

  if new.sub_status_id is distinct from old.sub_status_id then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (
      new.id,
      'sub_status',
      (select s.name from public.lead_sub_statuses s where s.id = old.sub_status_id),
      (select s.name from public.lead_sub_statuses s where s.id = new.sub_status_id),
      v_actor
    );
  end if;

  if new.program_id is distinct from old.program_id then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (
      new.id,
      'program',
      (select p.name from public.programs p where p.id = old.program_id),
      (select p.name from public.programs p where p.id = new.program_id),
      v_actor
    );
  end if;

  -- The DATE is the one an admin chasing a slipped promise asks about, so a
  -- move from the 4th to the 11th is a row of its own rather than being folded
  -- into the status change that caused it.
  if new.follow_up_date is distinct from old.follow_up_date then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (new.id, 'follow_up_date', old.follow_up_date::text, new.follow_up_date::text, v_actor);
  end if;

  if new.remarks is distinct from old.remarks then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (new.id, 'remarks', old.remarks, new.remarks, v_actor);
  end if;

  -- A reassignment is a PERMISSIONS change, not bookkeeping: section 6's
  -- policies key on rep_id, so moving it grants one rep sight of a lead and
  -- takes it from another. reassignInstitute() makes the same point about
  -- institutes.registered_by.
  if new.rep_id is distinct from old.rep_id then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (
      new.id,
      'reassigned',
      (select p.name from public.profiles p where p.id = old.rep_id),
      (select p.name from public.profiles p where p.id = new.rep_id),
      v_actor
    );
  end if;

  if new.student_name is distinct from old.student_name then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (new.id, 'student_name', old.student_name, new.student_name, v_actor);
  end if;

  if new.mobile is distinct from old.mobile then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (new.id, 'mobile', old.mobile, new.mobile, v_actor);
  end if;

  if new.email is distinct from old.email then
    insert into public.student_lead_history (lead_id, change_type, old_value, new_value, actor)
    values (new.id, 'email', old.email, new.email, v_actor);
  end if;

  return null;
end;
$$;

comment on function public.record_student_lead_change is
  'Appends one student_lead_history row per field that actually moved, '
  'whatever path made the change. 0058''s trigger widened from one column to '
  'ten. Resolves a status, sub-status, programme or rep to its NAME at write '
  'time, so a later rename cannot rewrite history.';

revoke all on function public.record_student_lead_change() from public, anon, authenticated;

drop trigger if exists student_leads_record_create on public.student_leads;
create trigger student_leads_record_create
  after insert on public.student_leads
  for each row execute function public.record_student_lead_change();

drop trigger if exists student_leads_record_change on public.student_leads;
create trigger student_leads_record_change
  after update on public.student_leads
  for each row
  when (old.* is distinct from new.*)
  execute function public.record_student_lead_change();


create or replace function public.reject_student_lead_history_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Student lead history is append-only' using errcode = '42501';
end;
$$;

revoke all on function public.reject_student_lead_history_mutation() from public, anon, authenticated;

drop trigger if exists student_lead_history_immutable on public.student_lead_history;
create trigger student_lead_history_immutable
  before update or delete or truncate
  on public.student_lead_history
  for each statement
  execute function public.reject_student_lead_history_mutation();


-- -----------------------------------------------------------------------------
-- 6. Who may read and write
--
-- Privileges spelled out, for the reason 0011, 0027, 0037, 0077 and 0087 all
-- give: 0001's blanket grant was a one-time statement and cannot reach a table
-- created later, so what would otherwise cover these three is the Supabase
-- project's DEFAULT PRIVILEGES and "rep-owned" would rest on a policy alone.
--
-- student_leads IS rep_daily_status's BLOCK (0069 section 3), unchanged in
-- shape:
--   SELECT   is_admin() or rep_id = auth.uid() or supervises(rep_id)
--   INSERT   is_admin() or (is_rep() and rep_id = auth.uid()
--                           and campus_id = my_campus())
--   UPDATE   the same, in BOTH using and with check
-- `supervises()` already covers self and admin by its own body (0041); the
-- three clauses are written out anyway, which is what 0069 does and what makes
-- the two audiences visible rather than folded into one call.
--
-- THE CAMPUS HALF IS institutes_insert's (0042): `campus_id = my_campus()` with
-- `is_rep()` beside it. The `is_rep()` is not decoration - a team lead HAS a
-- campus, so without it a supervisor could create a lead naming themselves and
-- Pass 4's per-rep report would start counting a supervisor's desk work.
--
-- BOTH HALVES OF UPDATE, as 0020b caught and 0028 restates: `using` decides
-- which rows may be targeted, `with check` what they may become. Without the
-- second a rep could move a lead to another rep or another campus.
--
-- NO DELETE ANYWHERE. A lead is a person somebody talked to; closing is the
-- end state, and student_lead_history would be orphaned by a delete it is
-- deliberately not cascaded to.
-- -----------------------------------------------------------------------------

-- 6a. student_leads ----------------------------------------------------------
alter table public.student_leads enable row level security;

revoke all on public.student_leads from public;
revoke all on public.student_leads from anon;
revoke all on public.student_leads from authenticated;
grant select, insert, update on public.student_leads to authenticated;

create policy student_leads_select on public.student_leads
  for select to authenticated
  using (
    public.is_admin()
    or rep_id = (select auth.uid())
    or public.supervises(rep_id)
  );

create policy student_leads_insert on public.student_leads
  for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_rep()
      and rep_id = (select auth.uid())
      and campus_id = public.my_campus()
    )
  );

create policy student_leads_update on public.student_leads
  for update to authenticated
  using (
    public.is_admin()
    or (
      public.is_rep()
      and rep_id = (select auth.uid())
      and campus_id = public.my_campus()
    )
  )
  with check (
    public.is_admin()
    or (
      public.is_rep()
      and rep_id = (select auth.uid())
      and campus_id = public.my_campus()
    )
  );


-- 6b. student_follow_ups -----------------------------------------------------
-- The same three clauses against its own rep_id. A follow-up is reachable
-- exactly when its lead is, because both carry the same owner.
alter table public.student_follow_ups enable row level security;

revoke all on public.student_follow_ups from public;
revoke all on public.student_follow_ups from anon;
revoke all on public.student_follow_ups from authenticated;
grant select, insert, update on public.student_follow_ups to authenticated;

create policy student_follow_ups_select on public.student_follow_ups
  for select to authenticated
  using (
    public.is_admin()
    or rep_id = (select auth.uid())
    or public.supervises(rep_id)
  );

create policy student_follow_ups_insert on public.student_follow_ups
  for insert to authenticated
  with check (
    public.is_admin()
    or (public.is_rep() and rep_id = (select auth.uid()))
  );

create policy student_follow_ups_update on public.student_follow_ups
  for update to authenticated
  using (
    public.is_admin()
    or (public.is_rep() and rep_id = (select auth.uid()))
  )
  with check (
    public.is_admin()
    or (public.is_rep() and rep_id = (select auth.uid()))
  );


-- 6c. student_lead_history ---------------------------------------------------
-- SELECT ONLY, through the lead. 0058 gives its own history `is_admin()` alone;
-- this opens it to the owning rep and their supervisor, because the timeline is
-- rendered on the rep's own lead page and a rep who cannot see what they
-- themselves changed would be reading a blank panel on their own record.
--
-- ⚠ IT REFERENCES public.student_leads INSIDE THE POLICY, which Postgres
-- records as a real dependency: `drop table public.student_leads` fails while
-- this policy stands. The rollback drops it explicitly for that reason - not
-- because its own order needs it (it drops the history table first, which
-- takes this policy with it) but so no later reordering can resurrect the
-- failure. 0087's rollback hit the same shape of trap and was only found by
-- running it.
alter table public.student_lead_history enable row level security;

revoke all on public.student_lead_history from public;
revoke all on public.student_lead_history from anon;
revoke all on public.student_lead_history from authenticated;
grant select on public.student_lead_history to authenticated;

create policy student_lead_history_select on public.student_lead_history
  for select to authenticated
  using (
    exists (
      select 1
        from public.student_leads l
       where l.id = student_lead_history.lead_id
         and (
           public.is_admin()
           or l.rep_id = (select auth.uid())
           or public.supervises(l.rep_id)
         )
    )
  );


-- -----------------------------------------------------------------------------
-- 7. The write RPCs
--
-- All three SECURITY INVOKER with search_path pinned, which is the rule
-- CLAUDE.md states for log_visit() and close_visit() and the reason is the
-- same: INVOKER is what keeps campus scoping applying INSIDE them. A DEFINER
-- rewrite would punch a hole straight through section 6.
--
-- The `is_rep() or is_admin()` check in each body is belt and braces - every
-- policy underneath is keyed the same way - and exists so a team lead gets a
-- sentence rather than a policy rejection, exactly as requireAdmin() does one
-- layer up.
-- -----------------------------------------------------------------------------

/*
 * create_student_lead() - the row, and the follow-up its status opens.
 *
 * ⚠ THE REP'S CAMPUS IS NOT A PARAMETER, and p_campus_id is read ONLY for an
 * admin. institute-actions.ts states the rule: a rep's choice is IGNORED
 * rather than trusted, because `my_campus()` is the same answer RLS would
 * enforce anyway, so honouring a submitted value could only ever let a
 * tampered form try for a campus that is not theirs and be refused later.
 *
 * ⚠ `rep_id` IS ALWAYS THE CALLER, INCLUDING FOR AN ADMIN, and that is a known
 * limitation of this pass rather than a decision about admins. There is no
 * p_rep_id because there is no reassignment yet: Pass 3 adds the admin-only
 * move, with its own audit row (the trigger already records 'reassigned'), and
 * that is where "create this on somebody else's behalf" belongs too. Until
 * then an admin who creates a lead owns it, which is visible and correctable
 * rather than silent.
 *
 * The history row is written by the trigger, inside this transaction.
 */
create function public.create_student_lead(
  p_student_name   text,
  p_status_id      uuid,
  p_program_id     uuid default null,
  p_sub_status_id  uuid default null,
  p_mobile         text default null,
  p_email          text default null,
  p_follow_up_date date default null,
  p_remarks        text default null,
  p_campus_id      uuid default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep    uuid := (select auth.uid());
  v_admin  boolean := public.is_admin();
  v_campus uuid;
  v_lead   uuid;
  v_open   boolean;
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not (public.is_rep() or v_admin) then
    raise exception 'Only a rep or an admin can add a student lead.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_status_id is null then
    raise exception 'Choose the status this lead sits at.' using errcode = 'check_violation';
  end if;

  -- An admin names a campus because they have none of their own; a rep's is
  -- taken from their profile and their submission is discarded.
  v_campus := case when v_admin then p_campus_id else public.my_campus() end;
  if v_campus is null then
    raise exception 'A student lead needs a campus.' using errcode = 'FO049';
  end if;

  insert into public.student_leads (
    rep_id, campus_id, program_id, status_id, sub_status_id,
    student_name, mobile, email, follow_up_date, remarks, created_by
  ) values (
    v_rep, v_campus, p_program_id, p_status_id, p_sub_status_id,
    btrim(p_student_name), nullif(btrim(coalesce(p_mobile, '')), ''),
    nullif(btrim(coalesce(p_email, '')), ''),
    p_follow_up_date, nullif(btrim(coalesce(p_remarks, '')), ''), v_rep
  )
  returning id into v_lead;

  /*
   * The first follow-up, if the status owes one.
   *
   * No advisory lock and no dedupe here, unlike change_student_lead_status()
   * below: the lead was created one statement ago and nothing else can hold a
   * reference to it yet, so there is nothing to serialise against and no
   * existing row to find. The partial unique index is still the guarantee.
   * See 0088's header, decision 5, for why this is not a shared helper.
   */
  select s.category = 'open' into v_open
    from public.lead_statuses s where s.id = p_status_id;

  if coalesce(v_open, false) then
    insert into public.student_follow_ups (lead_id, rep_id, due_date)
    values (v_lead, v_rep, p_follow_up_date);
  end if;

  return v_lead;
end;
$$;

revoke all on function public.create_student_lead(text, uuid, uuid, uuid, text, text, date, text, uuid) from public;
revoke all on function public.create_student_lead(text, uuid, uuid, uuid, text, text, date, text, uuid) from anon;
grant execute on function public.create_student_lead(text, uuid, uuid, uuid, text, text, date, text, uuid)
  to authenticated;

comment on function public.create_student_lead(text, uuid, uuid, uuid, text, text, date, text, uuid) is
  'Creates one student lead and, when its status is OPEN, the single pending '
  'follow-up it owes - in one transaction. SECURITY INVOKER, so section 6''s '
  'policies apply inside. A rep''s campus comes from my_campus(); p_campus_id '
  'is read only for an admin, who has none.';


/*
 * update_student_lead() - the details, and DELIBERATELY NOT THE STATUS.
 *
 * ⚠ THE SPLIT IS THE POINT. Changing a status is not an edit: it opens or
 * closes a follow-up, and folding it in here would mean every ordinary
 * correction - a misspelled name, a second phone number - ran the automation
 * and took the advisory lock. change_student_lead_status() below is the one
 * place that rule lives, which is the same separation `close_visit()` has from
 * `log_visit()`.
 *
 * `p_follow_up_date` IS accepted, because moving a date without changing the
 * status is a real and common edit - and it keeps the pending row in step.
 */
create function public.update_student_lead(
  p_lead_id        uuid,
  p_student_name   text,
  p_program_id     uuid default null,
  p_mobile         text default null,
  p_email          text default null,
  p_follow_up_date date default null,
  p_remarks        text default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep uuid := (select auth.uid());
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not (public.is_rep() or public.is_admin()) then
    raise exception 'Only a rep or an admin can edit a student lead.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Serialised against a concurrent status change on the same lead, so the
  -- follow-up this leaves behind agrees with the status that function leaves
  -- behind. `for update` also turns an unreadable or missing lead into a
  -- sentence rather than an UPDATE that matches nothing and reports success.
  perform 1 from public.student_leads where id = p_lead_id for update;
  if not found then
    raise exception 'That lead could not be found, or it is not yours to edit.'
      using errcode = 'FO050';
  end if;

  update public.student_leads
     set student_name   = btrim(p_student_name),
         program_id     = p_program_id,
         mobile         = nullif(btrim(coalesce(p_mobile, '')), ''),
         email          = nullif(btrim(coalesce(p_email, '')), ''),
         follow_up_date = p_follow_up_date,
         remarks        = nullif(btrim(coalesce(p_remarks, '')), '')
   where id = p_lead_id;

  -- The pending row follows the date. Filtered to 'pending' so a completed or
  -- closed follow-up is history and stays where it is.
  update public.student_follow_ups
     set due_date = p_follow_up_date
   where lead_id = p_lead_id
     and state = 'pending'
     and p_follow_up_date is not null;
end;
$$;

revoke all on function public.update_student_lead(uuid, text, uuid, text, text, date, text) from public;
revoke all on function public.update_student_lead(uuid, text, uuid, text, text, date, text) from anon;
grant execute on function public.update_student_lead(uuid, text, uuid, text, text, date, text)
  to authenticated;

comment on function public.update_student_lead(uuid, text, uuid, text, text, date, text) is
  'Edits a student lead''s details and keeps its pending follow-up''s due date '
  'in step. Does NOT change the status - that is '
  'change_student_lead_status(), which is where the open/closed automation '
  'lives.';


/*
 * change_student_lead_status() - the Open/Closed automation.
 *
 * materialise_due_followups() (0053) at one lead's scale: take the advisory
 * lock first, then decide, then write. The lock is keyed on the LEAD rather
 * than the member, because two reps never share a lead but an admin and its
 * owner might both be acting on one.
 *
 * WHAT IT GUARANTEES
 *   OPEN    exactly one pending follow-up, carrying the given date. An
 *           existing pending row is UPDATED, never joined by a second.
 *   CLOSED  no pending follow-up, and the lead's own follow_up_date nulled -
 *           which is what makes a later reopen demand a fresh date through the
 *           ordinary trigger rather than through a second rule here. See the
 *           header, decision 2.
 *
 * Every history row is the trigger's; nothing is written here by hand.
 */
create function public.change_student_lead_status(
  p_lead_id        uuid,
  p_status_id      uuid,
  p_sub_status_id  uuid default null,
  p_follow_up_date date default null,
  p_remarks        text default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep  uuid := (select auth.uid());
  v_open boolean;
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not (public.is_rep() or public.is_admin()) then
    raise exception 'Only a rep or an admin can change a lead''s status.'
      using errcode = 'insufficient_privilege';
  end if;

  -- 0053's lock, at one lead's scale. Taken BEFORE anything is read, so two
  -- concurrent changes on one lead cannot both find no pending row and both
  -- try to insert one.
  perform pg_advisory_xact_lock(hashtextextended(p_lead_id::text, 88));

  perform 1 from public.student_leads where id = p_lead_id for update;
  if not found then
    raise exception 'That lead could not be found, or it is not yours to change.'
      using errcode = 'FO050';
  end if;

  select s.category = 'open' into v_open
    from public.lead_statuses s where s.id = p_status_id;
  if v_open is null then
    raise exception 'That status does not exist, or it is not available here.'
      using errcode = 'foreign_key_violation';
  end if;

  /*
   * The lead first, so FO047 and FO048 are raised before any follow-up moves.
   * On a CLOSE the date is nulled; see the header. The remarks are written
   * unconditionally, which is what lets "closed - selected another university"
   * be recorded in the same tap.
   */
  update public.student_leads
     set status_id      = p_status_id,
         sub_status_id  = p_sub_status_id,
         follow_up_date = case when v_open then p_follow_up_date else null end,
         remarks        = coalesce(nullif(btrim(coalesce(p_remarks, '')), ''), remarks)
   where id = p_lead_id;

  if v_open then
    -- UPDATE FIRST, INSERT ONLY IF NOTHING MOVED. 0053 dedupes with
    -- `not exists`; the same idea expressed as "did the update touch a row",
    -- which costs one statement instead of two and cannot race inside the
    -- advisory lock above.
    update public.student_follow_ups
       set due_date = p_follow_up_date
     where lead_id = p_lead_id
       and state = 'pending';

    if not found then
      insert into public.student_follow_ups (lead_id, rep_id, due_date)
      select p_lead_id, l.rep_id, p_follow_up_date
        from public.student_leads l
       where l.id = p_lead_id;
    end if;
  else
    -- Closed, not completed: this follow-up was never acted on, it stopped
    -- being owed. The dashboard's Completed bucket must not count it.
    update public.student_follow_ups
       set state     = 'closed',
           closed_at = now(),
           closed_by = v_rep
     where lead_id = p_lead_id
       and state = 'pending';
  end if;
end;
$$;

revoke all on function public.change_student_lead_status(uuid, uuid, uuid, date, text) from public;
revoke all on function public.change_student_lead_status(uuid, uuid, uuid, date, text) from anon;
grant execute on function public.change_student_lead_status(uuid, uuid, uuid, date, text)
  to authenticated;

comment on function public.change_student_lead_status(uuid, uuid, uuid, date, text) is
  'The Open/Closed automation. An OPEN status leaves exactly one pending '
  'follow-up carrying the given date (updated, never duplicated); a CLOSED one '
  'closes any pending follow-up and nulls the lead''s own date, so reopening '
  'needs a fresh one through FO048 rather than through a second rule here. '
  'Advisory-locked per lead, the way materialise_due_followups() (0053) is per '
  'member.';


/*
 * complete_student_follow_up() - the rep saying "done", from the dashboard.
 *
 * A FOURTH RPC AND A SMALL ONE, because the alternative is a bare UPDATE from
 * the app and `student_follow_ups_update` would permit a rep to set any state
 * on any of their rows - including re-opening a closed one behind the status's
 * back. This is the only sanctioned way a follow-up becomes 'completed', and
 * it refuses anything that is not currently pending.
 */
create function public.complete_student_follow_up(p_follow_up_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep uuid := (select auth.uid());
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  update public.student_follow_ups
     set state     = 'completed',
         closed_at = now(),
         closed_by = v_rep
   where id = p_follow_up_id
     and state = 'pending';

  if not found then
    raise exception 'That follow-up is not open, or it is not yours to close.'
      using errcode = 'FO051';
  end if;
end;
$$;

revoke all on function public.complete_student_follow_up(uuid) from public;
revoke all on function public.complete_student_follow_up(uuid) from anon;
grant execute on function public.complete_student_follow_up(uuid) to authenticated;

comment on function public.complete_student_follow_up(uuid) is
  'Marks one PENDING follow-up completed. The only sanctioned path to that '
  'state - a bare UPDATE would let a rep set any state on any of their rows, '
  'including reopening one the status closed.';


-- -----------------------------------------------------------------------------
-- 8. Prove it landed
--
-- STRUCTURAL. That a rep sees only their own leads, that an OPEN status leaves
-- exactly one pending follow-up and a CLOSED one closes it, and that reopening
-- demands a fresh date, need authenticated sessions and live in
-- tests/integration/student-leads.test.ts - the division 0077, 0086 and 0087
-- all state.
--
-- array_append() throughout, never `||`: 0041 section 7 records that `||` on a
-- text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report, so the bug hides until the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  tbl      text;
  fn_name  text;
  fn       oid;
  qual     text;
  n        integer;
  sigs     text[] := array[
    'public.create_student_lead(text,uuid,uuid,uuid,text,text,date,text,uuid)',
    'public.update_student_lead(uuid,text,uuid,text,text,date,text)',
    'public.change_student_lead_status(uuid,uuid,uuid,date,text)',
    'public.complete_student_follow_up(uuid)'
  ];
begin
  -- 8a. The three tables, RLS on each, and anon shut out of all of them.
  foreach tbl in array array['student_leads', 'student_lead_history', 'student_follow_ups'] loop
    if to_regclass('public.' || tbl) is null then
      raise exception '0088 did not apply cleanly: public.% is missing', tbl;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || tbl)::regclass) then
      problems := array_append(problems, format('RLS is not enabled on %s', tbl));
    end if;
    if has_table_privilege('anon', 'public.' || tbl, 'SELECT')
       or has_table_privilege('anon', 'public.' || tbl, 'INSERT')
       or has_table_privilege('anon', 'public.' || tbl, 'UPDATE')
       or has_table_privilege('anon', 'public.' || tbl, 'DELETE') then
      problems := array_append(problems, format('anon unexpectedly has privileges on %s', tbl));
    end if;
    -- NO DELETE ANYWHERE, which is the rule most likely to be undone by habit.
    if has_table_privilege('authenticated', 'public.' || tbl, 'DELETE') then
      problems := array_append(problems, format(
        '%s grants DELETE - a lead is a person somebody talked to, and closing is the end state', tbl));
    end if;
    if exists (select 1 from pg_policy
                where polrelid = ('public.' || tbl)::regclass and polcmd = 'd') then
      problems := array_append(problems, format('%s has a DELETE policy', tbl));
    end if;
  end loop;

  -- 8b. student_leads' three-clause block, 0069's shape.
  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'student_leads_select'
     and polrelid = 'public.student_leads'::regclass;
  if qual is null then
    problems := array_append(problems, 'student_leads_select is missing');
  elsif qual not like '%is_admin%' or qual not like '%supervises%' then
    problems := array_append(problems,
      'student_leads_select is missing a required visibility clause');
  end if;

  -- BOTH HALVES OF UPDATE. Without `with check` a rep could move a lead to
  -- another rep or another campus; 0020b caught exactly that.
  if not exists (
    select 1 from pg_policy
     where polname = 'student_leads_update'
       and polrelid = 'public.student_leads'::regclass
       and polqual is not null
       and polwithcheck is not null
  ) then
    problems := array_append(problems,
      'student_leads_update is missing its using or its with check half');
  end if;

  -- The campus clause and the is_rep() beside it, on both write policies.
  foreach tbl in array array['student_leads_insert', 'student_leads_update'] loop
    qual := coalesce(
      (select pg_get_expr(polwithcheck, polrelid) from pg_policy
        where polname = tbl and polrelid = 'public.student_leads'::regclass),
      ''
    );
    if qual not like '%my_campus%' or qual not like '%is_rep%' then
      problems := array_append(problems, format(
        '%s lost its campus or its is_rep() clause - a team lead has a campus and could create a lead naming themselves',
        tbl));
    end if;
  end loop;

  -- 8c. The history table's five properties.
  if has_table_privilege('authenticated', 'public.student_lead_history', 'INSERT')
     or has_table_privilege('authenticated', 'public.student_lead_history', 'UPDATE') then
    problems := array_append(problems,
      'student_lead_history is writable by authenticated - the DEFINER trigger is supposed to be its only writer');
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_lead_history'::regclass
       and tgname = 'student_lead_history_immutable'
  ) then
    problems := array_append(problems, 'the history immutability trigger is missing');
  end if;

  -- No cascading FK: a later profile or lead deletion must not destroy the
  -- evidence, which is 0058's first property.
  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.student_lead_history'::regclass
       and contype = 'f'
  ) then
    problems := array_append(problems,
      'student_lead_history has a foreign key - 0058 deliberately gives its audit table none');
  end if;

  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and indexname = 'student_lead_history_lookup'
  ) then
    problems := array_append(problems, 'student_lead_history_lookup is missing');
  end if;

  -- The UPDATE recorder must carry its WHEN clause, or a save that changed
  -- nothing writes a history row.
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.student_leads'::regclass
       and t.tgname = 'student_leads_record_change'
       and pg_get_triggerdef(t.oid) like '%IS DISTINCT FROM%'
  ) then
    problems := array_append(problems,
      'student_leads_record_change lost its WHEN (old.* is distinct from new.*) clause');
  end if;

  -- 8d. The follow-up table's guarantee.
  if not exists (
    select 1
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
     where c.relname = 'student_follow_ups_one_pending'
       and i.indisunique
       and i.indpred is not null
  ) then
    problems := array_append(problems,
      'student_follow_ups_one_pending is missing, not unique, or not partial - a lead could owe two follow-ups at once');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'student_follow_ups_state_valid'
       and conrelid = 'public.student_follow_ups'::regclass
  ) then
    problems := array_append(problems, 'student_follow_ups_state_valid is missing');
  end if;

  -- app_today(), never current_date. 0008's lockstep rule.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'student_follow_ups'
       and column_name = 'due_date'
       and column_default like '%app_today%'
  ) then
    problems := array_append(problems,
      'student_follow_ups.due_date does not default to app_today() - current_date reads the server''s calendar day, not India''s');
  end if;

  -- 8e. The two cross-table triggers on the lead.
  foreach tbl in array array[
    'student_leads_sub_status_parent', 'student_leads_follow_up_when_open',
    'student_leads_record_create', 'student_leads_touch'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.student_leads'::regclass and tgname = tbl
    ) then
      problems := array_append(problems, format('trigger %s is missing', tbl));
    end if;
  end loop;

  -- 8f. All four RPCs: present, INVOKER, search_path pinned, granted right.
  --
  -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array containment
  -- and never pg_get_functiondef(). 0085 section 2c writes the trap up:
  -- Postgres stores the FLATTENED guc value, so an empty search_path reads
  -- `search_path=""` and `@> array['search_path=']` is false on a function
  -- that pins it perfectly. The invariant is that the CLAUSE IS PRESENT.
  foreach fn_name in array sigs loop
    fn := to_regprocedure(fn_name);
    if fn is null then
      problems := array_append(problems, format('%s is missing', fn_name));
    else
      if (select p.prosecdef from pg_proc p where p.oid = fn) then
        problems := array_append(problems, format(
          '%s is SECURITY DEFINER, not INVOKER - campus scoping would stop applying inside it', fn_name));
      end if;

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

  -- The two trigger functions are DEFINER and must be callable by nobody.
  foreach fn_name in array array[
    'public.record_student_lead_change()',
    'public.enforce_student_sub_status_parent()',
    'public.enforce_student_follow_up_when_open()'
  ] loop
    fn := to_regprocedure(fn_name);
    if fn is null then
      problems := array_append(problems, format('%s is missing', fn_name));
    elsif has_function_privilege('authenticated', fn, 'EXECUTE') then
      problems := array_append(problems, format(
        '%s is executable by authenticated - a trigger function should be reachable only by its trigger', fn_name));
    end if;
  end loop;

  -- 8g. Nothing was seeded, and nothing 0087 owns moved.
  select count(*) into n from public.student_leads;
  if n <> 0 then
    problems := array_append(problems, format(
      'expected public.student_leads to start empty, found %s row(s)', n));
  end if;

  if to_regclass('public.lead_statuses') is null
     or to_regclass('public.programs') is null then
    problems := array_append(problems,
      '0087''s catalogues are gone - 0088 never owned them');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0088 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0088 applied cleanly: student_leads, student_lead_history and student_follow_ups are in place with their four INVOKER RPCs, the append-only history trigger and the one-pending-follow-up index';
end $$;

commit;
