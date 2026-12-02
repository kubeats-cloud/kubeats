-- =============================================================================
-- KUbeats - migration 0078: the Meritto leads snapshot
--
-- WHAT THIS ADDS
--
--   1. public.lead_sources      - the PERSISTENT catalogue of known SOU values.
--   2. public.lead_source_reps  - the PERSISTENT many-to-many source -> rep map.
--   3. public.leads             - the SNAPSHOT, fully replaced on every upload.
--   4. public.replace_leads()   - one transaction: learn new sources, wipe the
--                                 snapshot, insert the new one.
--   5. public.my_leads()        - the ONLY way a rep reads a lead. Scopes AND
--                                 masks in the database.
--
-- THREE TABLES WITH THREE DIFFERENT LIFETIMES, AND THAT IS THE WHOLE DESIGN
--
-- `leads` is a snapshot of one spreadsheet and nothing more: the client's
-- requirement is that each upload FULLY REPLACES the last, with no history. So
-- it carries no `created_by`, no versioning and no soft delete - a row's whole
-- life is one upload.
--
-- What must NOT die with it is the two things an admin built by hand:
-- `lead_sources` (which SOU values this organisation has ever seen) and
-- `lead_source_reps` (who works which source). Wiping those on every upload
-- would mean re-mapping twenty-three sources every Monday morning, so they are
-- separate tables, and `replace_leads()` only ever ADDS to `lead_sources`.
--
-- WHY `leads.source_name` IS NULLABLE
--
-- A Meritto export legitimately contains rows with a blank SOU. The client's
-- rule is that such a lead goes to an admin-only "Unassigned" bucket and must
-- NEVER block the upload - so NULL is a real, expected value here rather than a
-- data fault, and nothing anywhere may refuse an insert over it. A rep never
-- sees one: `my_leads()` joins through `lead_source_reps`, and NULL joins to
-- nothing.
--
-- ⚠ MASKING IS A DATABASE RULE, NOT A RENDERING ONE
--
-- `masked` is per ROW rather than per source, and that is deliberate: the
-- client ticks "mask contact" per source FOR THIS UPLOAD, so the decision
-- belongs to the snapshot and not to the persistent mapping. `my_leads()`
-- returns `email` and `mobile` as NULL whenever `masked` is true, which is what
-- makes masking survive every path that could otherwise walk around it - a
-- forged request, a future PDF route, an export. A component that merely
-- declined to RENDER the two columns would still have shipped them in the RSC
-- payload. There is no app-side mask anywhere and there must not be one.
--
-- ⚠ A REP MATCHES NO ROW OF `leads`, AND THAT IS A POLICY RATHER THAN A GRANT
--
-- Worth stating precisely, because the obvious stronger move does not work.
-- `leads_select` is `is_admin()` and there is NO rep policy at all, so a rep's
-- select returns the empty set - not a narrowed set, not a masked set, nothing.
--
-- The GRANT, however, is held by `authenticated`, and it has to be: PostgREST
-- connects as that role for EVERY signed-in user, the admin included, so
-- withholding it would take the admin's own screen down with the rep's. RLS is
-- therefore the whole of the narrowing here, which is why section 7's proof
-- checks the policy's text so carefully and refuses any clause that would widen
-- it.
--
-- WHY A REP GETS NO ROWS RATHER THAN SOME ROWS WITH TWO COLUMNS BLANKED: RLS
-- hides a ROW, never a COLUMN. A policy letting a rep see their mapped rows
-- would hand them `email` and `mobile` of every one of those rows, masked or
-- not - the mask would be decoration. So the rep-facing read is a FUNCTION
-- instead: `my_leads()`, SECURITY DEFINER, which can see rows the caller's own
-- policy will not return and chooses what to put in each column.
--
-- A TEAM LEAD IS IN THE SAME POSITION, deliberately. The client's requirement is
-- that a team lead sees the per-rep/per-source SUMMARY and never raw contact
-- rows. That summary is Pass 2; until it exists a team lead reads nothing here,
-- which is the safe end to start from. `lead_sources` and `lead_source_reps`
-- they may read, because those carry no contact detail and the summary will need
-- them.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. ⚠ APPLY-ONCE, in one transaction, like 0075-0077: the creates are bare
--   rather than `if not exists`, so a second run fails loudly instead of
--   half-applying. Roll back with supabase/rollbacks/0078_leads_down.sql.
--
-- DEPLOY ORDER
--   MIGRATION FIRST, then the code. Nothing already shipped reads any of this,
--   so applying it to a live database changes no existing behaviour at all -
--   the opposite of 0027, and the same as 0077.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The persistent source catalogue
--
-- The NAME is the key rather than a surrogate id, for the reason 0026 gives for
-- `institute_statuses`: the thing a row IS is its name, the spreadsheet refers
-- to it by name, and a foreign key on the name makes "this lead's source is one
-- we know about" true by construction instead of by a lookup in the app.
--
-- `is_active` is the retirement switch the rest of this codebase uses for every
-- vocabulary (statuses 0026, purposes 0025, target statuses 0075). There is no
-- delete path offered here and the foreign keys below refuse one anyway while
-- anything references the row.
-- -----------------------------------------------------------------------------
create table public.lead_sources (
  name          text primary key,
  is_active     boolean not null default true,
  first_seen_at timestamptz not null default now(),

  constraint lead_sources_name_present check (length(btrim(name)) > 0),
  constraint lead_sources_name_length check (length(name) <= 200)
);

comment on table public.lead_sources is
  'Every SOU value this organisation has ever uploaded. PERSISTS across uploads '
  '- replace_leads() only ever adds to it. Retire with is_active = false; there '
  'is no delete path.';

comment on column public.lead_sources.first_seen_at is
  'When this source first arrived in an upload. What the admin screen uses to '
  'flag a brand-new source that has no reps mapped to it yet.';


-- -----------------------------------------------------------------------------
-- 2. The persistent mapping
--
-- MANY-TO-MANY: a source may be worked by several reps, and a rep may work
-- several sources. Exactly the shape `purpose_campuses` (0077) has, and the FK
-- rules are copied from it for the same reasons:
--
--   source_name  on update cascade  - renaming a source must not strand a
--                on delete restrict   mapping, and nothing may delete a source
--                                     that is still mapped.
--   rep_id       on delete cascade  - a deleted member's mappings go with them.
--                                     `delete_member()` (0032/0068) walks a
--                                     fixed list of tables and does not know
--                                     about this one, so the cascade is what
--                                     keeps that function working unchanged.
--
-- No `is_active` here: an unwanted mapping is simply removed. The row records a
-- current working arrangement, not history - unlike a source, nothing else
-- references it, so there is nothing to strand.
-- -----------------------------------------------------------------------------
create table public.lead_source_reps (
  source_name text not null,
  rep_id      uuid not null,
  created_at  timestamptz not null default now(),

  constraint lead_source_reps_pkey primary key (source_name, rep_id),
  constraint lead_source_reps_source_fk
    foreign key (source_name) references public.lead_sources (name)
    on update cascade on delete restrict,
  constraint lead_source_reps_rep_fk
    foreign key (rep_id) references public.profiles (id) on delete cascade
);

comment on table public.lead_source_reps is
  'Which reps work which lead source. Many-to-many, and PERSISTS across '
  'uploads - this is the thing an admin builds by hand and must never have to '
  'rebuild. my_leads() is the only reader that matters.';

-- The mapping is read in both directions: by rep (my_leads()) and by source
-- (the admin screen). The primary key indexes (source_name, rep_id); this is
-- the other way round.
create index lead_source_reps_rep_idx on public.lead_source_reps (rep_id);


-- -----------------------------------------------------------------------------
-- 3. The snapshot
--
-- EVERY SPREADSHEET COLUMN IS `text` AND NULLABLE, with no CHECK on shape.
-- That is not laziness, it is the requirement: this is somebody else's export,
-- and a row that arrives with a malformed mobile or an empty programme must
-- still land. A constraint here would fail the whole upload over one cell in one
-- of four hundred and eighty rows, which is precisely the outcome "must never
-- block the upload" rules out. The app normalises what it can (the leading
-- backtick Meritto puts on a mobile, see src/lib/validation/lead.ts) and stores
-- the rest verbatim.
--
-- `user_id` and `candidate_id` are MERITTO's identifiers, carried as text. They
-- are deliberately NOT unique and NOT a key: two uploads may disagree, and the
-- snapshot has no opinion about which spreadsheet was right.
-- -----------------------------------------------------------------------------
create table public.leads (
  id               uuid primary key default gen_random_uuid(),

  -- NULL = Unassigned. A real and expected value; see the header.
  source_name      text,

  name             text,
  email            text,
  mobile           text,
  state            text,
  city             text,
  user_id          text,
  payment_status   text,
  candidate_id     text,
  programs         text,
  admission_status text,

  -- Decided per upload by the admin's per-source tick, resolved to a row flag
  -- by replace_leads(). my_leads() is what acts on it.
  masked           boolean not null default false,
  uploaded_at      timestamptz not null default now(),

  constraint leads_source_fk
    foreign key (source_name) references public.lead_sources (name)
    on update cascade on delete restrict
);

comment on table public.leads is
  'The current Meritto snapshot. FULLY REPLACED by replace_leads() on every '
  'upload - no history, by requirement. A rep never selects from this table; '
  'they call my_leads(), which scopes and masks.';

comment on column public.leads.source_name is
  'The SOU value, or NULL for the admin-only Unassigned bucket. NULL is '
  'expected, not a fault: a blank SOU must never block an upload.';

comment on column public.leads.masked is
  'True when this upload hid contact detail for this source. my_leads() returns '
  'email and mobile as NULL for such a row. Masking is enforced here and in '
  'that function, never in the app.';

create index leads_source_idx on public.leads (source_name);


-- -----------------------------------------------------------------------------
-- 4. Who may read and write the rows
--
-- Privileges spelled out rather than inherited, for the reason 0011, 0012 and
-- 0077 all give: 0001's `grant ... on all tables` was a one-time statement and
-- cannot reach a table created later.
-- -----------------------------------------------------------------------------

-- 4a. lead_sources --------------------------------------------------------
-- Readable by staff (who manage and will report on it) and by a rep for the
-- sources they are actually mapped to - which is what lets the rep's filter
-- offer source names without handing them the whole catalogue.
alter table public.lead_sources enable row level security;

revoke all on public.lead_sources from anon;
revoke all on public.lead_sources from authenticated;
grant select, insert, update, delete on public.lead_sources to authenticated;

create policy lead_sources_select on public.lead_sources
  for select to authenticated
  using (
    public.is_admin()
    or public.is_team_lead()
    or exists (
      select 1
        from public.lead_source_reps m
       where m.source_name = lead_sources.name
         and m.rep_id = (select auth.uid())
    )
  );

create policy lead_sources_insert on public.lead_sources
  for insert to authenticated
  with check (public.is_admin());

create policy lead_sources_update on public.lead_sources
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy lead_sources_delete on public.lead_sources
  for delete to authenticated
  using (public.is_admin());


-- 4b. lead_source_reps ----------------------------------------------------
-- Staff read every mapping; a rep reads only the rows naming themselves. The
-- rep clause is `rep_id = auth.uid()` and NOT `supervises(rep_id)`, which is
-- the one place this file departs from 0042's house predicate - and
-- deliberately. `supervises()` would hand a team lead their reps' mappings,
-- which is right, but it would ALSO be the wrong shape to reason about here:
-- what a rep may see is their own row and nothing else, and `is_team_lead()`
-- already covers the supervisor case explicitly. Written out so the two
-- audiences are visible rather than folded into one function call.
alter table public.lead_source_reps enable row level security;

revoke all on public.lead_source_reps from anon;
revoke all on public.lead_source_reps from authenticated;
grant select, insert, update, delete on public.lead_source_reps to authenticated;

create policy lead_source_reps_select on public.lead_source_reps
  for select to authenticated
  using (
    public.is_admin()
    or public.is_team_lead()
    or rep_id = (select auth.uid())
  );

create policy lead_source_reps_insert on public.lead_source_reps
  for insert to authenticated
  with check (public.is_admin());

create policy lead_source_reps_update on public.lead_source_reps
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy lead_source_reps_delete on public.lead_source_reps
  for delete to authenticated
  using (public.is_admin());


-- 4c. leads ---------------------------------------------------------------
-- ⚠ ADMIN ONLY, AND THE POLICY IS THE HALF THAT MATTERS.
--
-- The grant below looks identical to the other two tables' and has to be:
-- PostgREST connects as `authenticated` for every signed-in user, so taking
-- SELECT away from that role would take it away from the ADMIN too and the
-- management screen would read nothing. The narrowing is entirely
-- `leads_select`, which is `is_admin()` and nothing else.
--
-- So a rep or a team lead selecting from `public.leads` gets an empty set.
-- There is no rep policy to write because there is no rep read at all - section
-- 6's my_leads() is it, and being a FUNCTION rather than a policy is what lets
-- it blank two columns, which RLS cannot do.
--
-- ⚠ EVERY ONE OF THESE FOUR IS A BARE `is_admin()`, AND SECTION 7 REFUSES TO
-- LET THAT CHANGE. Adding `or supervises(...)` here - the house predicate
-- everywhere else in this schema, so the natural thing to reach for - would
-- hand a team lead raw contact rows and make my_leads()'s mask bypassable by
-- reading the table directly. 7d asserts the absence of each such clause by
-- name for that reason.
alter table public.leads enable row level security;

revoke all on public.leads from anon;
revoke all on public.leads from authenticated;
grant select, insert, update, delete on public.leads to authenticated;

create policy leads_select on public.leads
  for select to authenticated
  using (public.is_admin());

create policy leads_insert on public.leads
  for insert to authenticated
  with check (public.is_admin());

create policy leads_update on public.leads
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy leads_delete on public.leads
  for delete to authenticated
  using (public.is_admin());


-- -----------------------------------------------------------------------------
-- 5. replace_leads() - the snapshot swap
--
-- SECURITY INVOKER, so every policy in section 4 still applies inside it. That
-- is the same requirement CLAUDE.md states for log_visit() and close_visit(),
-- and for the same reason: a DEFINER rewrite would punch a hole straight
-- through the boundary above. The `is_admin()` check in the body is therefore
-- belt and braces - it exists so a rep gets a sentence rather than a policy
-- rejection, exactly as `requireAdmin()` does one layer up.
--
-- THE SHAPE IS set_purpose_campuses()'s (0077), one size up: take the write
-- lock, delete what is there, insert the replacement, all in the caller's
-- transaction. The whole swap is therefore atomic - a failed insert leaves the
-- PREVIOUS snapshot intact rather than an empty table, which is the one
-- behaviour that matters if an upload goes wrong halfway.
--
-- EVERY FIELD IS READ OUT OF THE JSON AS TEXT, with `->>`. Client types are
-- never trusted: a number, a boolean or a nested object in a cell all arrive as
-- their text rendering rather than throwing, and `nullif(btrim(...), '')`
-- collapses whitespace-only cells to NULL so "blank SOU" means the same thing
-- however the spreadsheet spelled it.
-- -----------------------------------------------------------------------------
create function public.replace_leads(
  p_rows jsonb,
  p_masked_sources text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_masked      text[] := coalesce(p_masked_sources, '{}'::text[]);
  v_new_sources integer := 0;
  v_total       integer := 0;
  v_unassigned  integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can replace the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  /*
   * 5a. Serialise the whole swap against another upload.
   *
   * ⚠ THE LOCK IS NOT DECORATION, AND IT GOES FIRST. Without it two concurrent
   * uploads both reach `delete from public.leads`; under READ COMMITTED the
   * second blocks on the first's row locks, then re-evaluates, finds those rows
   * already gone and deletes NOTHING - and goes on to insert its own four
   * hundred and eighty on top of the first's. The result is a doubled snapshot
   * and neither admin told anything was wrong. Row locks cannot prevent it,
   * because the rows that conflict are the OLD ones and each transaction's new
   * rows do not exist yet.
   *
   * EXCLUSIVE rather than ACCESS EXCLUSIVE: it conflicts with another
   * replace_leads() (which asks for the same mode) and with any concurrent
   * write, while still permitting a plain SELECT - so an admin reading the
   * current snapshot in another tab is not blocked by an upload in progress.
   * 0077 takes the same kind of lock, as `for update` on the one parent row it
   * is replacing children for; this is that idea at table scope, because here
   * there is no parent row to point at.
   */
  lock table public.leads in exclusive mode;

  /*
   * 5b. Learn any source this spreadsheet introduces.
   *
   * ⚠ ONLY EVER ADDS. An `on conflict do nothing` rather than an upsert,
   * because a source already in the catalogue may have been RETIRED by an
   * admin, and a fresh upload mentioning it must not silently un-retire it -
   * that is the admin's decision, made on the admin screen. `first_seen_at`
   * stays at the first sighting for the same reason: it is what the screen
   * uses to flag a genuinely new source, and refreshing it on every upload
   * would make every source look new for ever.
   */
  with parsed as (
    select distinct nullif(btrim(row_value ->> 'source_name'), '') as source_name
      from jsonb_array_elements(p_rows) as element(row_value)
  ),
  inserted as (
    insert into public.lead_sources (name)
    select source_name
      from parsed
     where source_name is not null
    on conflict (name) do nothing
    returning 1
  )
  select count(*) into v_new_sources from inserted;

  -- 5c. Out with the old. Inside the caller's transaction, so a failure in 5d
  --     rolls this back and leaves the PREVIOUS snapshot standing rather than
  --     an empty table - the one behaviour that matters if an upload breaks
  --     halfway.
  delete from public.leads where true;

  /*
   * 5d. Insert the replacement.
   *
   * `source_name` resolves to the SOU only when the catalogue knows it, and to
   * NULL otherwise. After 5b the catalogue knows every non-blank SOU in this
   * payload, so in practice NULL here means the cell was blank - but the join
   * is written as a lookup rather than assumed, because a RETIRED source is
   * still in the catalogue and must still resolve, while a source that somehow
   * failed to insert must land in Unassigned rather than violating the foreign
   * key and failing the whole upload.
   *
   * `masked` compares the RESOLVED source against the admin's list, so a blank
   * SOU is never masked - there is no source to have ticked, and an Unassigned
   * row is admin-only anyway.
   */
  with parsed as (
    select
      nullif(btrim(row_value ->> 'source_name'), '')      as raw_source,
      nullif(btrim(row_value ->> 'name'), '')             as name,
      nullif(btrim(row_value ->> 'email'), '')            as email,
      nullif(btrim(row_value ->> 'mobile'), '')           as mobile,
      nullif(btrim(row_value ->> 'state'), '')            as state,
      nullif(btrim(row_value ->> 'city'), '')             as city,
      nullif(btrim(row_value ->> 'user_id'), '')          as user_id,
      nullif(btrim(row_value ->> 'payment_status'), '')   as payment_status,
      nullif(btrim(row_value ->> 'candidate_id'), '')     as candidate_id,
      nullif(btrim(row_value ->> 'programs'), '')         as programs,
      nullif(btrim(row_value ->> 'admission_status'), '') as admission_status
      from jsonb_array_elements(p_rows) as element(row_value)
  ),
  resolved as (
    select
      (select s.name from public.lead_sources s where s.name = p.raw_source)
        as source_name,
      p.*
      from parsed p
  ),
  written as (
    insert into public.leads (
      source_name, name, email, mobile, state, city,
      user_id, payment_status, candidate_id, programs, admission_status, masked
    )
    select
      r.source_name, r.name, r.email, r.mobile, r.state, r.city,
      r.user_id, r.payment_status, r.candidate_id, r.programs, r.admission_status,
      r.source_name is not null and r.source_name = any (v_masked)
      from resolved r
    returning source_name
  )
  select count(*), count(*) filter (where source_name is null)
    into v_total, v_unassigned
    from written;

  return jsonb_build_object(
    'total', v_total,
    'unassigned', v_unassigned,
    'new_sources', v_new_sources
  );
end;
$$;

comment on function public.replace_leads(jsonb, text[]) is
  'Admin-only atomic replacement of the whole leads snapshot. Adds any unknown '
  'SOU to lead_sources (never un-retiring one), deletes every lead, inserts the '
  'payload, and resolves a blank or unknown source to NULL (Unassigned). '
  'Returns {total, unassigned, new_sources}.';

revoke all on function public.replace_leads(jsonb, text[]) from public;
revoke all on function public.replace_leads(jsonb, text[]) from anon;
grant execute on function public.replace_leads(jsonb, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 6. my_leads() - the only rep-facing read
--
-- ⚠ SECURITY DEFINER, AND THAT IS THE POINT RATHER THAN A CONVENIENCE.
--
-- `leads_select` matches no row for a rep or a team lead (section 4c), so their
-- own select on the table returns the empty set. This function runs as its
-- owner, so it sees the rows they cannot - and hands back only what two rules
-- allow:
--
--   SCOPE   a row whose source is mapped to the CALLER in lead_source_reps.
--           `auth.uid()` is read inside the function, so there is no parameter
--           to tamper with and no way to ask for somebody else's leads.
--   MASK    `email` and `mobile` come back NULL when `masked` is true.
--
-- Both in SQL, both unconditional. A future PDF route, an export, or a forged
-- request all go through this same function and get the same answer, which is
-- what makes masking something an app cannot bypass rather than something it
-- promises not to.
--
-- A team lead calling this gets nothing, and correctly: `lead_source_reps` maps
-- SOURCES TO REPS, and a lead is not mapped to a supervisor. `supervises()` is
-- deliberately absent - using it here would hand a team lead every contact
-- detail of every rep they supervise, which is exactly what the client asked
-- not to happen.
--
-- An admin calling this also gets only their own mapped rows, which is honest:
-- an admin has no mapping, so they get none. They read the table directly under
-- `leads_select` instead.
--
-- Narrow, as every DEFINER function in this schema is required to be: one
-- question, one row shape, no parameters.
-- -----------------------------------------------------------------------------
create function public.my_leads()
returns table (
  id               uuid,
  source_name      text,
  name             text,
  email            text,
  mobile           text,
  state            text,
  city             text,
  payment_status   text,
  admission_status text,
  programs         text,
  masked           boolean,
  uploaded_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    l.id,
    l.source_name,
    l.name,
    -- The mask, applied in the database. Never undone anywhere downstream.
    case when l.masked then null else l.email end  as email,
    case when l.masked then null else l.mobile end as mobile,
    l.state,
    l.city,
    l.payment_status,
    l.admission_status,
    l.programs,
    l.masked,
    l.uploaded_at
  from public.leads l
  where l.source_name is not null
    and exists (
      select 1
        from public.lead_source_reps m
       where m.source_name = l.source_name
         and m.rep_id = (select auth.uid())
    )
  order by l.name nulls last, l.id;
$$;

comment on function public.my_leads() is
  'The caller''s leads: rows whose source is mapped to them, with email and '
  'mobile returned NULL when that row was masked for this upload. The ONLY '
  'rep-facing read of public.leads - SECURITY DEFINER because leads_select '
  'matches no row for them, and because only a function can blank a COLUMN, '
  'which RLS cannot. Takes no parameters, so there is nothing to tamper with.';

revoke all on function public.my_leads() from public;
revoke all on function public.my_leads() from anon;
grant execute on function public.my_leads() to authenticated;


-- -----------------------------------------------------------------------------
-- 7. Prove it landed the way it was meant to
--
-- Structural only. Behavioural RLS and RPC coverage - that masking actually
-- nulls a field for a rep, that one rep cannot read another's leads, that a
-- team lead reads no raw rows - lives in tests/integration/leads.test.ts,
-- because it needs authenticated sessions in three different roles. Same
-- division 0077 states.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  tbl      text;
  expected integer;
begin
  -- 7a. The three tables exist and all three have RLS on.
  foreach tbl in array array['lead_sources', 'lead_source_reps', 'leads']::text[] loop
    if to_regclass('public.' || tbl) is null then
      problems := array_append(problems, format('public.%s is missing', tbl));
    elsif not (select relrowsecurity from pg_class where oid = ('public.' || tbl)::regclass) then
      problems := array_append(problems, format('RLS is not enabled on %s', tbl));
    end if;
  end loop;

  -- Nothing below can be checked if a table failed to create at all.
  if array_length(problems, 1) > 0 then
    raise exception '0078 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  -- 7b. Exactly four policies on each - select/insert/update/delete, no more.
  foreach tbl in array array['lead_sources', 'lead_source_reps', 'leads']::text[] loop
    select count(*) into expected
      from pg_policy where polrelid = ('public.' || tbl)::regclass;
    if expected <> 4 then
      problems := array_append(problems, format(
        'expected 4 policies on %s, found %s', tbl, expected));
    end if;
  end loop;

  -- 7c. Every WRITE policy on all three tables is admin-gated. Nine in all:
  --     three tables times insert/update/delete.
  select count(*) into expected
    from pg_policy
   where polrelid in (
           'public.lead_sources'::regclass,
           'public.lead_source_reps'::regclass,
           'public.leads'::regclass)
     and polcmd in ('a', 'w', 'd')
     and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
         like '%is_admin%';
  if expected <> 9 then
    problems := array_append(problems, format(
      'expected 9 admin-gated write policies across the three tables, found %s', expected));
  end if;

  /*
   * 7d. ⚠ THE ONE THAT MATTERS MOST: leads_select must be admin-only, so no
   *     rep or team lead can reach a raw contact row through PostgREST and
   *     read round my_leads()'s mask.
   *
   *     Asserted as "mentions is_admin, and mentions NOTHING ELSE that could
   *     widen it", rather than as an exact string. `pg_get_expr()` schema-
   *     qualifies a function or not depending on the search_path in force, so
   *     `= 'is_admin()'` would pass on one database and fail on another - 0076
   *     uses `like '%is_admin%'` for that reason. The negative half is what
   *     gives this assertion its teeth: each forbidden name is a predicate
   *     somebody could add here by habit from 0042's house style, and every one
   *     of them would hand a non-admin a raw row.
   */
  if not exists (
    select 1 from pg_policy
     where polname = 'leads_select'
       and polrelid = 'public.leads'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
  ) then
    problems := array_append(
      problems,
      'leads_select is missing or is not gated by is_admin() - a rep or team lead could read raw contact rows'
    );
  end if;

  if exists (
    select 1 from pg_policy
     where polname = 'leads_select'
       and polrelid = 'public.leads'::regclass
       and (pg_get_expr(polqual, polrelid) like '%supervises%'
            or pg_get_expr(polqual, polrelid) like '%is_team_lead%'
            or pg_get_expr(polqual, polrelid) like '%is_rep%'
            or pg_get_expr(polqual, polrelid) like '%my_campus%'
            or pg_get_expr(polqual, polrelid) like '%auth.uid%'
            or pg_get_expr(polqual, polrelid) like '%lead_source_reps%')
  ) then
    problems := array_append(
      problems,
      'leads_select has been widened past is_admin() - masking can then be bypassed by reading the table directly'
    );
  end if;

  -- 7e. The source-catalogue and mapping reads let a rep see their own and
  --     staff see all. Checked by content, as 0077 checks its own.
  if not exists (
    select 1 from pg_policy
     where polname = 'lead_sources_select'
       and polrelid = 'public.lead_sources'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
       and pg_get_expr(polqual, polrelid) like '%is_team_lead%'
       and pg_get_expr(polqual, polrelid) like '%lead_source_reps%'
  ) then
    problems := array_append(problems, 'lead_sources_select is missing a required visibility clause');
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'lead_source_reps_select'
       and polrelid = 'public.lead_source_reps'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
       and pg_get_expr(polqual, polrelid) like '%is_team_lead%'
       and pg_get_expr(polqual, polrelid) like '%auth.uid%'
  ) then
    problems := array_append(problems, 'lead_source_reps_select is missing a required visibility clause');
  end if;

  -- 7f. Foreign keys, with the on-update / on-delete rules spelled out. 'c' is
  --     cascade, 'r' is restrict - see pg_constraint.confupdtype/confdeltype.
  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_source_reps_source_fk'
       and conrelid = 'public.lead_source_reps'::regclass
       and confrelid = 'public.lead_sources'::regclass
       and confupdtype = 'c' and confdeltype = 'r'
  ) then
    problems := array_append(
      problems,
      'lead_source_reps_source_fk is missing or is not ON UPDATE CASCADE / ON DELETE RESTRICT'
    );
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_source_reps_rep_fk'
       and conrelid = 'public.lead_source_reps'::regclass
       and confrelid = 'public.profiles'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(
      problems,
      'lead_source_reps_rep_fk is missing or is not ON DELETE CASCADE'
    );
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'leads_source_fk'
       and conrelid = 'public.leads'::regclass
       and confrelid = 'public.lead_sources'::regclass
       and confupdtype = 'c' and confdeltype = 'r'
  ) then
    problems := array_append(
      problems,
      'leads_source_fk is missing or is not ON UPDATE CASCADE / ON DELETE RESTRICT'
    );
  end if;

  -- 7g. ⚠ leads.source_name MUST stay nullable. A NOT NULL here is how a blank
  --     SOU would start blocking an upload, which is the one thing the client
  --     ruled out.
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'leads'
       and column_name = 'source_name' and is_nullable = 'NO'
  ) then
    problems := array_append(
      problems,
      'leads.source_name is NOT NULL - a blank SOU would then block the whole upload'
    );
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'leads'
       and column_name = 'masked' and is_nullable = 'NO'
       and column_default = 'false'
  ) then
    problems := array_append(problems, 'leads.masked is missing, nullable, or not default false');
  end if;

  -- 7h. The indexes the two read paths lean on.
  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'leads' and indexname = 'leads_source_idx'
  ) then
    problems := array_append(problems, 'leads_source_idx is missing');
  end if;

  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'lead_source_reps'
       and indexname = 'lead_source_reps_rep_idx'
  ) then
    problems := array_append(problems, 'lead_source_reps_rep_idx is missing');
  end if;

  -- 7i. Both functions exist, with the right security mode each. Getting
  --     either backwards is the single most damaging mistake available here:
  --     a DEFINER replace_leads() would bypass section 4's boundary, and an
  --     INVOKER my_leads() would return nothing to a REP - leads_select matches
  --     no row for them - while still working for an admin, so the regression
  --     would pass every test run from an admin session and break only the one
  --     screen the function exists for.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems, 'replace_leads RPC is missing');
  elsif (select prosecdef from pg_proc
          where oid = to_regprocedure('public.replace_leads(jsonb,text[])')) then
    problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
  end if;

  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems, 'my_leads RPC is missing');
  elsif not (select prosecdef from pg_proc
              where oid = to_regprocedure('public.my_leads()')) then
    problems := array_append(problems, 'my_leads is SECURITY INVOKER, not DEFINER - it would return nothing');
  end if;

  /*
   * 7j. Grants, both halves. anon gets nothing anywhere; authenticated gets all
   *     three tables, INCLUDING leads - see 4c for why that is correct rather
   *     than a hole. PostgREST connects as `authenticated` for the admin too,
   *     so the grant cannot distinguish them; `leads_select` (checked in 7d) is
   *     what does.
   */
  foreach tbl in array array['lead_sources', 'lead_source_reps', 'leads']::text[] loop
    if has_table_privilege('anon', 'public.' || tbl, 'SELECT')
       or has_table_privilege('anon', 'public.' || tbl, 'INSERT')
       or has_table_privilege('anon', 'public.' || tbl, 'UPDATE')
       or has_table_privilege('anon', 'public.' || tbl, 'DELETE') then
      problems := array_append(problems, format('anon unexpectedly has %s privileges', tbl));
    end if;
  end loop;

  foreach tbl in array array['lead_sources', 'lead_source_reps']::text[] loop
    if not has_table_privilege('authenticated', 'public.' || tbl, 'SELECT')
       or not has_table_privilege('authenticated', 'public.' || tbl, 'INSERT')
       or not has_table_privilege('authenticated', 'public.' || tbl, 'UPDATE')
       or not has_table_privilege('authenticated', 'public.' || tbl, 'DELETE') then
      problems := array_append(problems, format(
        'authenticated is missing a required %s table grant', tbl));
    end if;
  end loop;

  if not has_table_privilege('authenticated', 'public.leads', 'SELECT') then
    problems := array_append(
      problems,
      'authenticated has no SELECT on leads, so the admin screen cannot read it - RLS is what narrows this to an admin'
    );
  end if;

  if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
    problems := array_append(problems, 'replace_leads execute grants are not anon-denied/authenticated-only');
  end if;

  if has_function_privilege('anon', 'public.my_leads()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.my_leads()', 'EXECUTE') then
    problems := array_append(problems, 'my_leads execute grants are not anon-denied/authenticated-only');
  end if;

  -- 7k. First application: all three tables start empty.
  if exists (select 1 from public.lead_sources)
     or exists (select 1 from public.lead_source_reps)
     or exists (select 1 from public.leads) then
    problems := array_append(problems, 'the leads tables were not empty on first application');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0078 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0078 applied: lead_sources, lead_source_reps and leads created with RLS; '
    'leads_select is admin-only so no rep or team lead reads a raw contact row; '
    'replace_leads is INVOKER, my_leads is DEFINER and masks email/mobile; '
    'anon has nothing.';
end $$;

commit;
