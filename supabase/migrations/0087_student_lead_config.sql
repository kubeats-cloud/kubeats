-- =============================================================================
-- KUbeats - migration 0087: the Student Lead module's CONFIGURATION layer
--
-- Pass 1 of 4. This file builds ONLY the catalogues an admin maintains and the
-- campus scoping over them. There is no student_leads table here, no history,
-- no follow-ups and no report - those are later passes, and nothing in this
-- file references them.
--
-- WHAT THIS ADDS
--
--   public.programs                   the programmes a student lead is for
--   public.program_campuses           which campuses a non-global programme is
--                                     offered at
--   public.set_program_campuses()     admin-only atomic replacement of one
--                                     programme's whole campus scope
--   public.lead_statuses              the TWO-LEVEL status vocabulary's parent
--                                     level: an open/closed category, the two
--                                     report-metric flags, and a campus scope
--   public.lead_status_campuses       the status campus junction
--   public.set_lead_status_campuses() the status twin of the above RPC
--   public.lead_sub_statuses          the child level, one parent status each
--
-- MIRRORS 0077 (purpose_campuses) AND 0086 (status_campuses) DELIBERATELY. The
-- junctions are 0086 section 2 column for column, the RPCs are
-- set_purpose_campuses() with a new name, and the retire-only grant shape is
-- 0027's. Everything those files argue - why a junction rather than a second
-- column, why the RPC is the only writer, why it is SECURITY INVOKER, why the
-- write policies are admin-only, why a new row is global by default - applies
-- here unchanged and is not restated. Only the DIFFERENCES are, below.
--
-- DIFFERENCE 1: THE KEY IS A uuid, NOT THE NAME, AND THAT IS THE ONE PLACE
-- institute_statuses IS DELIBERATELY NOT COPIED.
-- 0086's header records the cost of that table's `status text primary key`: the
-- junction had to be keyed on text, because there was no id for a `status_id`
-- to point at. A student lead's status needs CHILD ROWS - lead_sub_statuses -
-- and a child FK onto a renameable text primary key would mean every rename
-- cascading through the children, or being refused by them. So all three
-- catalogue tables get `id uuid primary key default gen_random_uuid()` and the
-- NAME is merely unique. Renaming a lead status is therefore an ordinary UPDATE
-- of a non-key column and needs no foreign-key choreography at all, which is
-- the opposite of renameStatus()'s rule and the right answer for a vocabulary
-- whose rows are referenced by id.
--
-- DIFFERENCE 2: THE SELECT POLICIES ALSO ASK is_active, WHICH 0086's DO NOT.
-- `institute_statuses_select` returns retired statuses to everybody and
-- `listStatusCatalogue()` filters them in the app - which it must, because a
-- rep still has to RENDER a badge for a status that has since been retired.
-- Nothing in this module has that requirement in Pass 1: a retired programme or
-- status is a picker entry nobody should be offered. So the policy is the
-- narrower `is_admin() or (is_active and <in scope>)`, and an admin - the only
-- reader who needs to see what they retired in order to restore it -
-- short-circuits before the test. If a later pass needs a rep to read a retired
-- row, that is a policy change with a reason, not a filter quietly added in
-- TypeScript.
--
-- DIFFERENCE 3: THE JUNCTIONS KEEP THEIR DELETE GRANT, AND THE CATALOGUES DO
-- NOT. This looks inconsistent and is the only arrangement that works.
--   * The three CATALOGUE tables are retire-only: 0027's exact grant shape
--     (`select, insert, update`, no DELETE to anyone) and three policies, no
--     delete policy. Deleting a status would erase what a past lead said.
--   * The two JUNCTIONS are replace-by-delete, and the RPCs that do the
--     replacing are SECURITY INVOKER - which is the whole point, since it keeps
--     the junction's own RLS applying inside them. An INVOKER function runs
--     with the CALLER's privileges, so a junction granted SELECT alone would
--     make every scope save fail with "permission denied for table
--     program_campuses" for an admin who is otherwise perfectly entitled. So
--     the junctions get all four grants, exactly as 0086 gives status_campuses,
--     and the admin-only insert/update/delete POLICIES are what actually
--     narrow them. The grant is the door; the policy is the lock.
--
-- DIFFERENCE 4: lead_sub_statuses HAS NO CAMPUS OF ITS OWN, by design. A
-- sub-status is a refinement of its parent and inherits the parent's audience
-- or it means nothing - "Fees Discussion Pending" under a status Kolkata cannot
-- see is a row with nowhere to be used. Its policy is therefore
-- `is_admin() or is_active`, and the SCOPE comes from the parent being
-- unreadable: Pass 2 and 3 only ever offer a sub-status under a status the
-- reader has already been given. This is a DELIBERATE departure from
-- status_fields_select (0067/0086), which copies its parent's four clauses
-- inline. That policy exists because a status_fields row is rendered INTO A
-- VISIT FORM independently of the vocabulary read; a sub-status is only ever
-- reached through its parent here, so the inline copy would be a second place
-- for one rule to drift - which 0086's own header names as the risk it was
-- guarding against.
--
-- ON THE PARTIAL UNIQUE INDEX, stated precisely because it is easy to
-- overclaim. `lead_statuses_one_admission_confirmed` is UNIQUE on a constant,
-- partial on `is_admission_confirmed` - so it guarantees AT MOST ONE row
-- carries the flag. It cannot guarantee at least one: a unique index has
-- nothing to say about an empty set. "None" is therefore caught two other ways
-- - the seed below ships exactly one, and the admin panel warns when no ACTIVE
-- status carries it, because retiring the flagged status is the realistic way
-- to reach zero. Pass 4's report is what would otherwise read a flat zero for
-- ever with nothing on screen to explain it, which is the failure 0025's
-- assertion block exists to prevent for the weekly metrics.
-- `is_interested` is deliberately UNCONSTRAINED: several statuses may
-- legitimately count as interest, because interest is a bucket rather than a
-- milestone.
--
-- STARTER ROWS, NOT A FIXED VOCABULARY. Section 7 seeds the ten statuses and
-- six sub-statuses the client's spec names, so the module is usable the day it
-- ships rather than presenting an admin with three empty panels and no example
-- of what a good row looks like. Every one can be renamed, re-scoped,
-- re-flagged or retired from Settings, and none is referenced by name anywhere
-- in the application - which is the whole reason the report reads the FLAGS
-- rather than matching strings, as leads_report() (0082) has to for Meritto's
-- vocabulary and this module does not.
-- `public.programs` is seeded EMPTY: the client supplied no programme list, and
-- a guessed one is worse than none - a wrong programme in a picker gets chosen,
-- and 0084's header records what free-text programme spellings already cost
-- this schema.
--
-- ORDER: APPLY THIS BEFORE THE CODE SHIPS. Purely additive - no existing table,
-- policy, function or row is touched - so applying it early changes nothing
-- observable: the five tables simply sit there unread. The reverse is loud and
-- blocks a screen: the Lead Management panels select from tables that do not
-- exist, so /settings/student-leads empties and every add fails. Same way round
-- as 0086, for a simpler reason.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY ONCE: every `create table` below omits `if not exists`, so a
--   second run fails loudly rather than re-seeding the vocabulary.
--
-- DOWN
--   supabase/rollbacks/0087_student_lead_config_down.sql drops the two RPCs,
--   the two cross-table SELECT policies, the two junctions and the three
--   catalogues - IN THAT ORDER, and the order is forced. `programs_select` and
--   `lead_statuses_select` each name their junction inside the policy
--   expression, which Postgres records as a dependency, so the junction cannot
--   be dropped while the policy stands; and the junction holds a foreign key to
--   the catalogue, so the catalogue cannot be dropped first either. Nothing
--   OUTSIDE this file depends on any of these tables in Pass 1, but the cycle
--   INSIDE it is real - the same trap 0086's rollback documents, found by
--   running the rollback rather than by reading it.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. public.programs - what a student lead is enquiring about
--
-- `is_global boolean not null default true` is 0077's and 0086's shape and for
-- their reason: a new programme is offered everywhere unless an admin says
-- otherwise, because a programme scoped by accident is a rep on every other
-- campus losing it from their picker with nothing on screen to explain why.
-- Fail-permissive on CREATE, fail-closed on READ.
--
-- THE UNIQUE IS AN EXPRESSION INDEX, NOT A TABLE CONSTRAINT, because
-- `unique (lower(btrim(name)))` is not legal in a column list - Postgres takes
-- an expression key only as a `create unique index`. What it buys is the thing
-- 0084's own column comment asks for and could not have: "B.Tech", "b.tech "
-- and "  B.Tech" are one programme. 0084 matches `lead_program_targets.program`
-- to `leads.programs` by `lower(btrim(...))` equality precisely because there
-- was no catalogue to reference, and records that a misspelled target matches
-- no lead and silently reports zero. This is the catalogue.
--
-- `sort_order` is nullable with no default. It is a display preference, and an
-- admin who has never ordered the list should get alphabetical rather than an
-- arbitrary insertion order dressed up as a decision - every read orders by
-- `sort_order nulls last, name`.
-- -----------------------------------------------------------------------------
create table public.programs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  is_active  boolean not null default true,
  is_global  boolean not null default true,
  sort_order integer,
  created_at timestamptz not null default now(),

  constraint programs_name_present check (length(btrim(name)) > 0),
  constraint programs_name_length check (length(btrim(name)) <= 120)
);

comment on table public.programs is
  'The programmes a student lead can be enquiring about - the managed '
  'catalogue public.lead_program_targets.program and public.leads.programs '
  'never had (see 0084). Admin-maintained; retire with is_active = false, '
  'never delete. Campus scope lives in public.program_campuses.';

comment on column public.programs.is_global is
  'True means offered at every campus and requires no program_campuses rows. '
  'False means offered only at the campuses assigned atomically through '
  'set_program_campuses(). Default true for 0077''s reason: a programme scoped '
  'by accident is a rep elsewhere losing it with nothing to explain why.';

create unique index programs_name_unique
  on public.programs (lower(btrim(name)));

create index programs_active_idx
  on public.programs (is_active, sort_order, name);


-- -----------------------------------------------------------------------------
-- 2. public.program_campuses - 0086 section 2, column for column
--
-- `created_at` is never read by the app and is kept for the reason 0086 keeps
-- its own: a junction row is the only record that an admin made this choice at
-- all.
-- -----------------------------------------------------------------------------
create table public.program_campuses (
  program_id uuid not null,
  campus_id  uuid not null,
  created_at timestamptz not null default now(),

  constraint program_campuses_pkey primary key (program_id, campus_id),
  constraint program_campuses_program_fk
    foreign key (program_id) references public.programs (id)
      on update cascade on delete cascade,
  constraint program_campuses_campus_fk
    foreign key (campus_id) references public.campuses (id) on delete restrict
);

comment on table public.program_campuses is
  'Which campuses a non-global programme is offered at. One row per '
  '(programme, campus); the PRIMARY KEY is the uniqueness. Empty for a global '
  'programme. Written only by set_program_campuses().';

create index program_campuses_campus_idx
  on public.program_campuses (campus_id);


-- -----------------------------------------------------------------------------
-- 3. public.lead_statuses - the parent level of the two-level vocabulary
--
-- `category` IS THE SAME TWO-VALUE QUESTION institute_statuses has asked since
-- 0010, and it carries the same weight here that it does there: Pass 2's
-- Open/Closed automation reads it to decide whether changing a lead's status
-- OPENS a follow-up or CLOSES one, and Pass 4's report counts Open and Closed
-- off it. Nothing computes it and nothing defaults it.
--
-- `tone` IS NOT NULL WITH A DEFAULT, a small deliberate departure from a bare
-- `tone text`. Every row renders as a <Badge variant={tone}>, and a null
-- variant is a Badge with no colour at all rather than a neutral one - so the
-- column defaults to 'neutral' and is CHECK-constrained to the four the palette
-- actually has. That list mirrors STATUS_TONES in
-- src/lib/validation/institute.ts and institute_statuses_tone_valid, a third
-- copy of one vocabulary; section 8 does NOT compare them, because unlike
-- 0010's statuses these are a presentation choice rather than a rule anything
-- is counted by.
--
-- THE TWO FLAGS ARE THE WHOLE REASON THIS IS A TABLE AND NOT A CHECK
-- CONSTRAINT. Pass 4's report needs "how many confirmed admissions" and "how
-- many interested", and the client's spec asks for those to follow the
-- CONFIGURED statuses rather than literal names. `leads_report()` (0082) and
-- `lead_target_achievement()` (0084) both filter on string literals -
-- `ilike 'Admitted'`, `ilike 'Verified'` - which is correct there, because they
-- read Meritto's vocabulary and KUbeats does not own it. It would be wrong
-- here: an admin renaming "Admission Confirmed" in Settings would silently take
-- the metric to zero with nothing on any screen to say why. So the metric asks
-- a BOOLEAN COLUMN that travels with the row - the same move `purposes.activity`
-- made when it replaced PURPOSE_ACTIVITY's map from four purpose LABELS, for
-- exactly this failure.
-- -----------------------------------------------------------------------------
create table public.lead_statuses (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null,
  category               text not null,
  is_active              boolean not null default true,
  is_global              boolean not null default true,
  sort_order             integer not null default 100,
  tone                   text not null default 'neutral',
  is_admission_confirmed boolean not null default false,
  is_interested          boolean not null default false,
  created_at             timestamptz not null default now(),

  constraint lead_statuses_name_present check (length(btrim(name)) > 0),
  constraint lead_statuses_name_length check (length(btrim(name)) <= 120),
  constraint lead_statuses_category_valid check (category in ('open', 'closed')),
  constraint lead_statuses_tone_valid
    check (tone in ('success', 'warning', 'danger', 'neutral'))
);

comment on table public.lead_statuses is
  'The parent level of the student-lead status vocabulary: an open/closed '
  'category, a badge colour, the two report-metric flags, and a campus scope. '
  'Admin-maintained; retire with is_active = false, never delete. A uuid '
  'primary key rather than institute_statuses'' text one, because '
  'lead_sub_statuses needs a stable parent key - see 0087''s header.';

comment on column public.lead_statuses.category is
  'open = the lead is still in play and owes a follow-up. closed = that loop '
  'is finished. Read by the Open/Closed follow-up automation and by the '
  'report; the same two-value question institute_statuses.category has asked '
  'since 0010.';

comment on column public.lead_statuses.is_admission_confirmed is
  'Marks THE status that means an admission is confirmed, for the report''s '
  'Confirmed-admissions count and conversion rate. At most one row may carry '
  'it (lead_statuses_one_admission_confirmed). A flag rather than a name '
  'match, so renaming the status in Settings cannot silently zero the metric.';

comment on column public.lead_statuses.is_interested is
  'Marks a status that counts as interest. DELIBERATELY unconstrained, unlike '
  'is_admission_confirmed: several statuses may legitimately count, because '
  'interest is a bucket rather than a milestone.';

create unique index lead_statuses_name_unique
  on public.lead_statuses (lower(btrim(name)));

/*
 * AT MOST ONE, NOT EXACTLY ONE - see the header. Unique on a constant and
 * partial on the flag, which is the shape daily_plans_one_open_visit (0033) and
 * daily_plans_one_active_follow_up (0053) both use for "at most one row
 * satisfying a predicate". A unique index cannot require a non-empty set, so
 * zero is caught by the seed and by the panel's warning instead.
 */
create unique index lead_statuses_one_admission_confirmed
  on public.lead_statuses ((is_admission_confirmed))
  where is_admission_confirmed;

create index lead_statuses_active_idx
  on public.lead_statuses (is_active, sort_order, name);


-- -----------------------------------------------------------------------------
-- 4. public.lead_status_campuses - the same junction, keyed on the uuid
--
-- `on delete cascade` with NO `on update cascade` on the status FK, the one
-- line that differs from program_campuses above and from status_campuses. The
-- key is a uuid primary key with a default, so it is never updated - there is
-- nothing for an update rule to do, and declaring one would imply the key
-- moves. The campus FK stays `on delete restrict`: deactivating a campus is
-- `campuses.active = false`, and a campus somebody has scoped a status to
-- should not vanish under it.
-- -----------------------------------------------------------------------------
create table public.lead_status_campuses (
  status_id  uuid not null,
  campus_id  uuid not null,
  created_at timestamptz not null default now(),

  constraint lead_status_campuses_pkey primary key (status_id, campus_id),
  constraint lead_status_campuses_status_fk
    foreign key (status_id) references public.lead_statuses (id) on delete cascade,
  constraint lead_status_campuses_campus_fk
    foreign key (campus_id) references public.campuses (id) on delete restrict
);

comment on table public.lead_status_campuses is
  'Which campuses a non-global lead status is offered at. One row per '
  '(status, campus); the PRIMARY KEY is the uniqueness. Empty for a global '
  'status. Written only by set_lead_status_campuses().';

create index lead_status_campuses_campus_idx
  on public.lead_status_campuses (campus_id);


-- -----------------------------------------------------------------------------
-- 5. public.lead_sub_statuses - the child level
--
-- SHAPE FROM location_cities (0001:62-69): a parent FK, a name, and
-- `unique (parent, name)` so two parents may each have a "Requested Callback"
-- and one parent may not have two. `is_active` is institute_statuses', for the
-- same retire-only reason.
--
-- `on delete cascade` on the parent, which is SAFE ONLY BECAUSE THE PARENT
-- CANNOT BE DELETED. Section 6's grants give nobody DELETE on
-- public.lead_statuses - not an admin, not for an unused status - so the
-- cascade is reachable by the service role alone, which is exactly the
-- arrangement that lets an integration test clean up after itself.
-- location_cities takes the same cascade for the same practical reason.
--
-- NO CAMPUS COLUMN AND NO CAMPUS JUNCTION. See the header's difference 4: a
-- sub-status inherits its parent's audience or it means nothing.
-- -----------------------------------------------------------------------------
create table public.lead_sub_statuses (
  id         uuid primary key default gen_random_uuid(),
  status_id  uuid not null references public.lead_statuses (id) on delete cascade,
  name       text not null,
  is_active  boolean not null default true,
  sort_order integer,
  created_at timestamptz not null default now(),

  constraint lead_sub_statuses_name_present check (length(btrim(name)) > 0),
  constraint lead_sub_statuses_name_length check (length(btrim(name)) <= 120)
);

comment on table public.lead_sub_statuses is
  'The child level of the student-lead status vocabulary: one parent status '
  'each. Admin-maintained; retire with is_active = false, never delete. No '
  'campus of its own - it inherits its parent''s audience, see 0087''s header.';

create unique index lead_sub_statuses_name_unique
  on public.lead_sub_statuses (status_id, lower(btrim(name)));

create index lead_sub_statuses_parent_idx
  on public.lead_sub_statuses (status_id, sort_order, name);


-- -----------------------------------------------------------------------------
-- 6. Who may read and write - privileges first, then policies
--
-- Privileges spelled out rather than inherited, for the reason 0011, 0012,
-- 0027, 0037 and 0077 all give: 0001's `grant ... on all tables` was a one-time
-- statement and cannot reach a table created later, and what would otherwise
-- cover these five is the Supabase project's DEFAULT PRIVILEGES - so without
-- these lines "admin-only" would rest on a policy alone.
--
-- THE THREE CATALOGUES GET NO DELETE AND THE TWO JUNCTIONS DO. The header's
-- difference 3 is the argument; this is where it is spelled. `select, insert,
-- update` is 0027's exact grant on institute_statuses, and it is what makes
-- retirement the only removal path for a row a lead could be pointing at.
--
-- EVERY SELECT POLICY IS FAIL-CLOSED. The junction lookup inside a policy has
-- its OWN policies applied, so it sees only the rows the junction's select
-- policy would return - benign here, because that policy is the same rule
-- pointed at the same question, and 0086's header reasons it out at length. If
-- either were ever narrowed, the failure direction is a row DISAPPEARING from
-- a picker, never one appearing where it should not.
--
-- ⚠ THE supervises() CLAUSE ASKS ABOUT A SUPERVISED REP'S CAMPUS, NOT ABOUT
-- THE CALLER'S OWN. It is `exists (select 1 from profiles r where
-- r.campus_id = j.campus_id and supervises(r.id))` - "is there a member I
-- supervise at this campus" - which is 0086 section 5 verbatim. Written the
-- other way round, as `r.id = auth.uid() and supervises(r.id)`, it would
-- collapse into the `my_campus()` clause beside it and do nothing: supervises()
-- returns true for the caller's own id by its first branch (0041), so the test
-- would reduce to "my own profile's campus matches", which the previous clause
-- already asks. A team lead would silently see nothing outside their own
-- campus, and no error would ever be raised. This is the single easiest line in
-- the file to get subtly wrong.
-- -----------------------------------------------------------------------------

-- 6a. programs ---------------------------------------------------------------
alter table public.programs enable row level security;

revoke all on public.programs from public;
revoke all on public.programs from anon;
revoke all on public.programs from authenticated;
grant select, insert, update on public.programs to authenticated;

create policy programs_select on public.programs
  for select to authenticated
  using (
    public.is_admin()
    or (
      is_active
      and (
        is_global
        or exists (
          select 1
            from public.program_campuses pc
           where pc.program_id = programs.id
             and (
               pc.campus_id = public.my_campus()
               or exists (
                 select 1
                   from public.profiles r
                  where r.campus_id = pc.campus_id
                    and public.supervises(r.id)
               )
             )
        )
      )
    )
  );

create policy programs_insert on public.programs
  for insert to authenticated
  with check (public.is_admin());

create policy programs_update on public.programs
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());


-- 6b. program_campuses -------------------------------------------------------
alter table public.program_campuses enable row level security;

revoke all on public.program_campuses from public;
revoke all on public.program_campuses from anon;
revoke all on public.program_campuses from authenticated;
grant select, insert, update, delete on public.program_campuses to authenticated;

create policy program_campuses_select on public.program_campuses
  for select to authenticated
  using (
    public.is_admin()
    or campus_id = public.my_campus()
    or exists (
      select 1
        from public.profiles r
       where r.campus_id = program_campuses.campus_id
         and public.supervises(r.id)
    )
  );

create policy program_campuses_insert on public.program_campuses
  for insert to authenticated
  with check (public.is_admin());

create policy program_campuses_update on public.program_campuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy program_campuses_delete on public.program_campuses
  for delete to authenticated
  using (public.is_admin());


-- 6c. lead_statuses ----------------------------------------------------------
alter table public.lead_statuses enable row level security;

revoke all on public.lead_statuses from public;
revoke all on public.lead_statuses from anon;
revoke all on public.lead_statuses from authenticated;
grant select, insert, update on public.lead_statuses to authenticated;

create policy lead_statuses_select on public.lead_statuses
  for select to authenticated
  using (
    public.is_admin()
    or (
      is_active
      and (
        is_global
        or exists (
          select 1
            from public.lead_status_campuses lsc
           where lsc.status_id = lead_statuses.id
             and (
               lsc.campus_id = public.my_campus()
               or exists (
                 select 1
                   from public.profiles r
                  where r.campus_id = lsc.campus_id
                    and public.supervises(r.id)
               )
             )
        )
      )
    )
  );

create policy lead_statuses_insert on public.lead_statuses
  for insert to authenticated
  with check (public.is_admin());

create policy lead_statuses_update on public.lead_statuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());


-- 6d. lead_status_campuses ---------------------------------------------------
alter table public.lead_status_campuses enable row level security;

revoke all on public.lead_status_campuses from public;
revoke all on public.lead_status_campuses from anon;
revoke all on public.lead_status_campuses from authenticated;
grant select, insert, update, delete on public.lead_status_campuses to authenticated;

create policy lead_status_campuses_select on public.lead_status_campuses
  for select to authenticated
  using (
    public.is_admin()
    or campus_id = public.my_campus()
    or exists (
      select 1
        from public.profiles r
       where r.campus_id = lead_status_campuses.campus_id
         and public.supervises(r.id)
    )
  );

create policy lead_status_campuses_insert on public.lead_status_campuses
  for insert to authenticated
  with check (public.is_admin());

create policy lead_status_campuses_update on public.lead_status_campuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy lead_status_campuses_delete on public.lead_status_campuses
  for delete to authenticated
  using (public.is_admin());


-- 6e. lead_sub_statuses ------------------------------------------------------
-- `is_admin() or is_active`, and no campus clause at all. See the header's
-- difference 4: a sub-status inherits its parent's audience, and the parent is
-- the row that is actually scoped.
alter table public.lead_sub_statuses enable row level security;

revoke all on public.lead_sub_statuses from public;
revoke all on public.lead_sub_statuses from anon;
revoke all on public.lead_sub_statuses from authenticated;
grant select, insert, update on public.lead_sub_statuses to authenticated;

create policy lead_sub_statuses_select on public.lead_sub_statuses
  for select to authenticated
  using (public.is_admin() or is_active);

create policy lead_sub_statuses_insert on public.lead_sub_statuses
  for insert to authenticated
  with check (public.is_admin());

create policy lead_sub_statuses_update on public.lead_sub_statuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());


-- -----------------------------------------------------------------------------
-- 7. The two campus RPCs - the only writers of the two junctions
--
-- set_purpose_campuses() (0077) twice over, with the parent table and the
-- message changed and nothing else. SECURITY INVOKER for that file's reason and
-- 0086's: the admin check is explicit, and keeping it INVOKER means the
-- junction's own RLS still applies inside rather than being punched through.
-- search_path is pinned and every name fully qualified, which is this repo's
-- rule for every function.
--
-- One call replaces the whole scope, so an admin never sees a half-applied
-- selection: the DELETE is filtered to the one parent row, and the INSERT that
-- follows is in the same transaction. No unqualified DELETE or UPDATE appears
-- in this file or in either function.
--
-- `for update` ON THE PARENT FIRST, which is 0077's and 0086's lock and does
-- two jobs: it serialises two admins re-scoping the same row, and its
-- `if not found` is how an unknown id becomes a sentence rather than a silent
-- no-op that reports success.
-- -----------------------------------------------------------------------------
create function public.set_program_campuses(
  p_program_id uuid,
  p_is_global boolean,
  p_campus_ids uuid[]
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_campus_ids uuid[];
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change programme campuses.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_program_id is null or p_is_global is null then
    raise exception 'A programme and availability mode are required.'
      using errcode = 'check_violation';
  end if;

  perform 1
    from public.programs
   where id = p_program_id
   for update;
  if not found then
    raise exception 'That programme does not exist.' using errcode = 'foreign_key_violation';
  end if;

  select coalesce(array_agg(distinct campus_id order by campus_id), '{}'::uuid[])
    into v_campus_ids
    from unnest(coalesce(p_campus_ids, '{}'::uuid[])) as requested(campus_id);

  if not p_is_global and cardinality(v_campus_ids) = 0 then
    raise exception 'Choose at least one campus, or choose All campuses.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
      from unnest(v_campus_ids) requested(campus_id)
     where requested.campus_id is null
        or not exists (
          select 1 from public.campuses c where c.id = requested.campus_id
        )
  ) then
    raise exception 'One or more selected campuses do not exist.'
      using errcode = 'foreign_key_violation';
  end if;

  delete from public.program_campuses where program_id = p_program_id;

  if p_is_global then
    update public.programs set is_global = true where id = p_program_id;
  else
    insert into public.program_campuses (program_id, campus_id)
    select p_program_id, requested.campus_id
      from unnest(v_campus_ids) as requested(campus_id);

    update public.programs set is_global = false where id = p_program_id;
  end if;
end;
$$;

revoke all on function public.set_program_campuses(uuid, boolean, uuid[]) from public;
revoke all on function public.set_program_campuses(uuid, boolean, uuid[]) from anon;
grant execute on function public.set_program_campuses(uuid, boolean, uuid[])
  to authenticated;

comment on function public.set_program_campuses(uuid, boolean, uuid[]) is
  'Admin-only atomic replacement of a programme''s campus scope. Global '
  'removes all junction rows and sets is_global; non-global requires at least '
  'one existing campus. The uuid-keyed twin of set_purpose_campuses().';


create function public.set_lead_status_campuses(
  p_status_id uuid,
  p_is_global boolean,
  p_campus_ids uuid[]
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_campus_ids uuid[];
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change lead status campuses.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_status_id is null or p_is_global is null then
    raise exception 'A lead status and availability mode are required.'
      using errcode = 'check_violation';
  end if;

  perform 1
    from public.lead_statuses
   where id = p_status_id
   for update;
  if not found then
    raise exception 'That lead status does not exist.' using errcode = 'foreign_key_violation';
  end if;

  select coalesce(array_agg(distinct campus_id order by campus_id), '{}'::uuid[])
    into v_campus_ids
    from unnest(coalesce(p_campus_ids, '{}'::uuid[])) as requested(campus_id);

  if not p_is_global and cardinality(v_campus_ids) = 0 then
    raise exception 'Choose at least one campus, or choose All campuses.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
      from unnest(v_campus_ids) requested(campus_id)
     where requested.campus_id is null
        or not exists (
          select 1 from public.campuses c where c.id = requested.campus_id
        )
  ) then
    raise exception 'One or more selected campuses do not exist.'
      using errcode = 'foreign_key_violation';
  end if;

  delete from public.lead_status_campuses where status_id = p_status_id;

  if p_is_global then
    update public.lead_statuses set is_global = true where id = p_status_id;
  else
    insert into public.lead_status_campuses (status_id, campus_id)
    select p_status_id, requested.campus_id
      from unnest(v_campus_ids) as requested(campus_id);

    update public.lead_statuses set is_global = false where id = p_status_id;
  end if;
end;
$$;

revoke all on function public.set_lead_status_campuses(uuid, boolean, uuid[]) from public;
revoke all on function public.set_lead_status_campuses(uuid, boolean, uuid[]) from anon;
grant execute on function public.set_lead_status_campuses(uuid, boolean, uuid[])
  to authenticated;

comment on function public.set_lead_status_campuses(uuid, boolean, uuid[]) is
  'Admin-only atomic replacement of a lead status''s campus scope. Global '
  'removes all junction rows and sets is_global; non-global requires at least '
  'one existing campus. The lead-status twin of set_program_campuses().';


-- -----------------------------------------------------------------------------
-- 8. STARTER ROWS - the client's spec, as rows an admin owns
--
-- Every one of these can be renamed, re-scoped, re-flagged or retired from
-- Settings, and nothing in the application matches any of them by name. See the
-- header. They are seeded GLOBAL, which is the column default and the right
-- answer for a vocabulary nobody has scoped yet.
--
-- `sort_order` runs the two categories in one sequence - the six open statuses
-- are the pipeline in the order a lead moves through it, and the four closed
-- ones follow - because that is the order the panel and every later picker read
-- them in, and interleaving them would make the pipeline unreadable.
--
-- `tone` follows the palette CLAUDE.md fixes: green = done/achieved, amber =
-- scheduled/in-progress, red = pending/overdue, slate = neutral. So "Admission
-- Confirmed" is the one green row, the three statuses that are waiting on
-- somebody are red, the ones in motion are amber, and every closed-but-not-won
-- outcome is slate. Colour tracks the OUTCOME rather than the category, which
-- is the rule institute_statuses' own tone column exists for.
-- -----------------------------------------------------------------------------
insert into public.lead_statuses
  (name, category, sort_order, tone, is_admission_confirmed, is_interested)
values
  ('New Lead',                   'open',   1,  'neutral', false, false),
  ('Interested',                 'open',   2,  'warning', false, true),
  ('Contacted',                  'open',   3,  'warning', false, false),
  ('Counselling Pending',        'open',   4,  'danger',  false, false),
  ('Application Pending',        'open',   5,  'danger',  false, false),
  ('Admission in Process',       'open',   6,  'warning', false, false),
  ('Admission Confirmed',        'closed', 7,  'success', true,  false),
  ('Not Interested',             'closed', 8,  'neutral', false, false),
  ('Admission Taken Elsewhere',  'closed', 9,  'neutral', false, false),
  ('Invalid Lead',               'closed', 10, 'neutral', false, false);

-- Joined to the parent by NAME, which is safe exactly here and nowhere else:
-- these ten rows were inserted four statements ago in this same transaction, so
-- the names are known and unique. Anything later in the module's life resolves
-- a status by id.
insert into public.lead_sub_statuses (status_id, name, sort_order)
select s.id, v.name, v.sort_order
  from (values
    ('Interested',     'Fees Discussion Pending',     1),
    ('Interested',     'Parents Counselling Pending', 2),
    ('Contacted',      'Call Not Answered',           1),
    ('Contacted',      'Requested Callback',          2),
    ('Not Interested', 'Financial Issue',             1),
    ('Not Interested', 'Selected Another University', 2)
  ) as v(status_name, name, sort_order)
  join public.lead_statuses s on s.name = v.status_name;


-- -----------------------------------------------------------------------------
-- 9. Prove it landed
--
-- STRUCTURAL, plus the seed's own invariants. That a rep at one campus really
-- sees a status scoped to two campuses, and that a rep elsewhere does not,
-- needs two authenticated sessions and lives in
-- tests/integration/student-lead-config.test.ts - the same division 0077 and
-- 0086 both state.
--
-- array_append() throughout, never `||`. 0041 section 7 records why: `||` on a
-- text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report, so the bug hides until the moment the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems   text[] := '{}';
  fn_program oid := to_regprocedure('public.set_program_campuses(uuid,boolean,uuid[])');
  fn_status  oid := to_regprocedure('public.set_lead_status_campuses(uuid,boolean,uuid[])');
  catalogue  text;
  junction   text;
  fn         oid;
  qual       text;
  n          integer;
begin
  -- 9a. All five tables exist at all. Raised rather than collected: every check
  --     below reads one of them through ::regclass, which errors outright on a
  --     missing table and would bury the real message.
  foreach catalogue in array array[
    'programs', 'program_campuses', 'lead_statuses',
    'lead_status_campuses', 'lead_sub_statuses'
  ] loop
    if to_regclass('public.' || catalogue) is null then
      raise exception '0087 did not apply cleanly: public.% is missing', catalogue;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || catalogue)::regclass) then
      problems := array_append(problems, format('RLS is not enabled on %s', catalogue));
    end if;
    if has_table_privilege('anon', 'public.' || catalogue, 'SELECT')
       or has_table_privilege('anon', 'public.' || catalogue, 'INSERT')
       or has_table_privilege('anon', 'public.' || catalogue, 'UPDATE')
       or has_table_privilege('anon', 'public.' || catalogue, 'DELETE') then
      problems := array_append(problems,
        format('anon unexpectedly has privileges on %s', catalogue));
    end if;
  end loop;

  -- 9b. THE RETIRE-ONLY RULE, which is the one invariant a later migration is
  --     most likely to undo by habit. Three catalogues, three policies each
  --     (select/insert/update), NO delete policy and NO delete grant - not to
  --     an admin, not for an unused row. 0027's shape.
  foreach catalogue in array array['programs', 'lead_statuses', 'lead_sub_statuses'] loop
    if not has_table_privilege('authenticated', 'public.' || catalogue, 'SELECT')
       or not has_table_privilege('authenticated', 'public.' || catalogue, 'INSERT')
       or not has_table_privilege('authenticated', 'public.' || catalogue, 'UPDATE') then
      problems := array_append(problems,
        format('authenticated is missing a required %s grant', catalogue));
    end if;

    if has_table_privilege('authenticated', 'public.' || catalogue, 'DELETE') then
      problems := array_append(problems, format(
        '%s grants DELETE - retiring with is_active is supposed to be the only removal path',
        catalogue));
    end if;

    if (select count(*) from pg_policy
         where polrelid = ('public.' || catalogue)::regclass) <> 3 then
      problems := array_append(problems,
        format('expected exactly select/insert/update policies on %s', catalogue));
    end if;

    if exists (select 1 from pg_policy
                where polrelid = ('public.' || catalogue)::regclass
                  and polcmd = 'd') then
      problems := array_append(problems,
        format('%s has a DELETE policy - there is no delete path for a lead vocabulary', catalogue));
    end if;

    -- Both write policies admin-gated, as 0086 6c asks of its junction.
    if (select count(*) from pg_policy
         where polrelid = ('public.' || catalogue)::regclass
           and polcmd in ('a', 'w')
           and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
               like '%is_admin%') <> 2 then
      problems := array_append(problems,
        format('%s write policies are not all admin-gated', catalogue));
    end if;
  end loop;

  -- 9c. The two junctions: all four grants (an INVOKER RPC writes them as the
  --     caller), four policies, reads scoped, writes admin-only.
  foreach junction in array array['program_campuses', 'lead_status_campuses'] loop
    if not has_table_privilege('authenticated', 'public.' || junction, 'SELECT')
       or not has_table_privilege('authenticated', 'public.' || junction, 'INSERT')
       or not has_table_privilege('authenticated', 'public.' || junction, 'UPDATE')
       or not has_table_privilege('authenticated', 'public.' || junction, 'DELETE') then
      problems := array_append(problems, format(
        'authenticated is missing a %s grant - a SECURITY INVOKER RPC writes it as the caller, so SELECT alone makes every scope save fail',
        junction));
    end if;

    if (select count(*) from pg_policy
         where polrelid = ('public.' || junction)::regclass) <> 4 then
      problems := array_append(problems,
        format('expected select/insert/update/delete policies on %s', junction));
    end if;

    select pg_get_expr(polqual, polrelid) into qual
      from pg_policy
     where polrelid = ('public.' || junction)::regclass
       and polcmd = 'r';
    if qual is null then
      problems := array_append(problems, format('%s_select is missing', junction));
    elsif qual not like '%is_admin%'
       or qual not like '%my_campus%'
       or qual not like '%supervises%' then
      problems := array_append(problems,
        format('%s_select is missing a required visibility clause', junction));
    end if;

    if (select count(*) from pg_policy
         where polrelid = ('public.' || junction)::regclass
           and polcmd in ('a', 'w', 'd')
           and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
               like '%is_admin%') <> 3 then
      problems := array_append(problems,
        format('%s write policies are not all admin-gated', junction));
    end if;
  end loop;

  -- 9d. Both junction primary keys and all four foreign keys.
  if not exists (
    select 1 from pg_constraint
     where conname = 'program_campuses_pkey'
       and conrelid = 'public.program_campuses'::regclass
       and contype = 'p'
       and pg_get_constraintdef(oid) = 'PRIMARY KEY (program_id, campus_id)'
  ) then
    problems := array_append(problems,
      'program_campuses primary key is missing or has the wrong columns');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_status_campuses_pkey'
       and conrelid = 'public.lead_status_campuses'::regclass
       and contype = 'p'
       and pg_get_constraintdef(oid) = 'PRIMARY KEY (status_id, campus_id)'
  ) then
    problems := array_append(problems,
      'lead_status_campuses primary key is missing or has the wrong columns');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'program_campuses_program_fk'
       and conrelid = 'public.program_campuses'::regclass
       and confrelid = 'public.programs'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(problems,
      'the programme FK is missing or is not ON DELETE CASCADE');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_status_campuses_status_fk'
       and conrelid = 'public.lead_status_campuses'::regclass
       and confrelid = 'public.lead_statuses'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(problems,
      'the lead status FK is missing or is not ON DELETE CASCADE');
  end if;

  -- Both campus FKs RESTRICT: a campus somebody has scoped to must not vanish
  -- under the scope. Deactivating one is campuses.active = false.
  if not exists (
    select 1 from pg_constraint
     where conname = 'program_campuses_campus_fk'
       and conrelid = 'public.program_campuses'::regclass
       and confrelid = 'public.campuses'::regclass
       and confdeltype = 'r'
  ) then
    problems := array_append(problems,
      'program_campuses campus FK is missing or not ON DELETE RESTRICT');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_status_campuses_campus_fk'
       and conrelid = 'public.lead_status_campuses'::regclass
       and confrelid = 'public.campuses'::regclass
       and confdeltype = 'r'
  ) then
    problems := array_append(problems,
      'lead_status_campuses campus FK is missing or not ON DELETE RESTRICT');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_sub_statuses_status_id_fkey'
       and conrelid = 'public.lead_sub_statuses'::regclass
       and confrelid = 'public.lead_statuses'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(problems,
      'the sub-status parent FK is missing or is not ON DELETE CASCADE');
  end if;

  -- 9e. The name uniqueness and the partial flag index. The three name indexes
  --     are what make "B.Tech" and "b.tech " one row, which is the gap 0084's
  --     own column comment names.
  foreach catalogue in array array[
    'programs_name_unique', 'lead_statuses_name_unique', 'lead_sub_statuses_name_unique',
    'program_campuses_campus_idx', 'lead_status_campuses_campus_idx'
  ] loop
    if not exists (
      select 1 from pg_indexes where schemaname = 'public' and indexname = catalogue
    ) then
      problems := array_append(problems, format('index %s is missing', catalogue));
    end if;
  end loop;

  if not exists (
    select 1
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
     where c.relname = 'lead_statuses_one_admission_confirmed'
       and i.indisunique
       and i.indpred is not null
  ) then
    problems := array_append(problems,
      'lead_statuses_one_admission_confirmed is missing, not unique, or not partial - the confirmed-admissions metric could have two sources');
  end if;

  -- 9f. Both RPCs: present, INVOKER, search_path pinned, granted correctly.
  --
  -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array containment
  -- and never pg_get_functiondef(). 0085 section 2c writes the whole trap up:
  -- Postgres stores the FLATTENED guc value, so an empty search_path reads
  -- `search_path=""` and `@> array['search_path=']` is false on a function that
  -- pins it perfectly. The invariant is that the CLAUSE IS PRESENT.
  foreach catalogue in array array['set_program_campuses', 'set_lead_status_campuses'] loop
    fn := case catalogue
            when 'set_program_campuses' then fn_program
            else fn_status
          end;

    if fn is null then
      problems := array_append(problems, format('%s RPC is missing', catalogue));
    else
      if (select p.prosecdef from pg_proc p where p.oid = fn) then
        problems := array_append(problems, format(
          '%s is SECURITY DEFINER, not INVOKER - the junction''s RLS would stop applying inside it',
          catalogue));
      end if;

      if not exists (
        select 1
          from pg_proc p
          cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
         where p.oid = fn
           and cfg.setting like 'search_path=%'
      ) then
        problems := array_append(problems, format('%s does not pin search_path', catalogue));
      end if;

      if has_function_privilege('anon', fn, 'EXECUTE')
         or not has_function_privilege('authenticated', fn, 'EXECUTE') then
        problems := array_append(problems, format(
          '%s execute grants are not anon-denied/authenticated-only', catalogue));
      end if;
    end if;
  end loop;

  -- 9g. The seed. Ten statuses, exactly one carrying the admission flag, at
  --     least one carrying interest, six sub-statuses, and NO programmes - the
  --     client supplied no list and a guessed one gets chosen.
  select count(*) into n from public.lead_statuses;
  if n <> 10 then
    problems := array_append(problems, format('expected 10 seeded lead statuses, found %s', n));
  end if;

  select count(*) into n from public.lead_statuses where is_admission_confirmed;
  if n <> 1 then
    problems := array_append(problems, format(
      'expected exactly 1 status flagged is_admission_confirmed, found %s - the report''s conversion rate reads off that one row',
      n));
  end if;

  select count(*) into n from public.lead_statuses where is_interested;
  if n < 1 then
    problems := array_append(problems,
      'no status is flagged is_interested - the Interested metric would read zero for ever');
  end if;

  select count(*) into n from public.lead_statuses where category = 'open';
  if n <> 6 then
    problems := array_append(problems, format('expected 6 open statuses, found %s', n));
  end if;

  select count(*) into n from public.lead_sub_statuses;
  if n <> 6 then
    problems := array_append(problems, format('expected 6 seeded sub-statuses, found %s', n));
  end if;

  select count(*) into n from public.programs;
  if n <> 0 then
    problems := array_append(problems, format(
      'expected public.programs to be seeded EMPTY, found %s row(s)', n));
  end if;

  -- Nothing seeded may be scoped: every starter row is global, which is both
  -- the column default and the only safe answer before an admin has decided.
  select count(*) into n
    from public.lead_statuses s
   where not s.is_global;
  if n <> 0 then
    problems := array_append(problems, format(
      '%s seeded status(es) are not global - a scoped starter row would be invisible to most reps on day one', n));
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0087 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0087 applied cleanly: programs, lead_statuses and lead_sub_statuses are in place with their two campus junctions and both INVOKER scope RPCs; 10 starter statuses (1 admission-confirmed) and 6 sub-statuses seeded, programs left empty';
end $$;

commit;
