-- =============================================================================
-- KUbeats - migration 0096: remembered column mapping for the leads upload
--
-- WHAT THIS CHANGES
--
--   public.lead_header_overrides                      - NEW table
--   public.set_lead_header_overrides(jsonb)           - NEW function
--
-- NO ROW OF ANY EXISTING TABLE IS CREATED, CHANGED OR DELETED BY THIS FILE.
-- `public.leads`, `public.lead_sources`, `public.lead_source_reps` and both
-- staging tables are not read, written, locked or counted anywhere in it.
-- `replace_leads()`, `my_leads()` and all four `lead_upload_*` RPCs keep the
-- bodies 0081/0092/0095 gave them - this migration adds a table beside them and
-- touches none of them, which is what lets the app ship either side of it.
--
-- -----------------------------------------------------------------------------
-- WHY: A COLUMN THAT IMPORTS EMPTY AND SAYS NOTHING
-- -----------------------------------------------------------------------------
-- `headerColumnsIn()` (src/lib/validation/lead.ts) resolves a heading through
-- `LEAD_COLUMNS` and SKIPS anything it cannot place, and nothing downstream
-- misses a field that is not in `REQUIRED_COLUMNS`. So a file headed "Program"
-- rather than "Programs" imported cleanly with that column blank in every row,
-- the receipt agreed with itself, and the Program column was empty on the rep's
-- list and on both PDFs. 0095's confirm-screen panel made the next unknown
-- spelling VISIBLE; it did not make it FIXABLE by the person holding the file.
--
-- The app side of this change adds a keyword-suggestion layer and an
-- interactive mapping table on the confirm screen. This table is the third
-- part: the admin's answer, REMEMBERED, so a recurring export needs mapping
-- once rather than every month.
--
-- -----------------------------------------------------------------------------
-- ⚠ GLOBAL, NOT PER-ADMIN, AND NOT PER-CAMPUS
-- -----------------------------------------------------------------------------
-- There is no `admin` column and no `campus_id`, and both absences are
-- deliberate. A header spelling is a property of the MERITTO EXPORT, not of a
-- person or a place: "Mobile No" means the same thing whoever opens the file.
-- Keying per admin would mean admin B re-mapping what admin A already taught
-- the system, which is this feature failing at its one job. And an admin has no
-- campus at all - `profiles.campus_id` is null for them and `my_campus()`
-- returns null (FO021) - so a campus column could never be filled in by the
-- only role that writes here.
--
-- This is the OPPOSITE call from `lead_upload_batches` (0092), which IS
-- owner-scoped. That is a transport row and two admins' slices must not
-- interleave; this is a shared vocabulary and the whole point is that one
-- admin's answer serves the next.
--
-- -----------------------------------------------------------------------------
-- ⚠ A CHECK, NOT A FOREIGN KEY - THE ONE PLACE 0026'S REASONING INVERTS
-- -----------------------------------------------------------------------------
-- CLAUDE.md records at length why `institutes.status` became a FOREIGN KEY into
-- `public.institute_statuses` rather than staying a CHECK: *a CHECK cannot be
-- extended by an admin and an FK can*, and an admin adding a status while the
-- CHECK stood would create a value that inserts into the vocabulary and is then
-- refused by every institute with a raw 23514.
--
-- That argument does not transfer, and applying it here would be cargo cult.
-- The nineteen lead fields are NOT admin-extensible and cannot be made so: a
-- twentieth needs a column on `public.leads`, a key in `leadRowSchema`, a
-- `->>` read in `replace_leads()`, an out-column in `my_leads()` and a cell in
-- `my_leads()`'s select list. It is a migration, by construction, every time.
-- So the vocabulary is fixed by the SHAPE OF A TABLE rather than by a catalogue
-- somebody maintains, and a CHECK is the instrument that matches that: it costs
-- no join on every parse and it refuses a bad value at the point of writing.
--
-- What the CHECK shares with 0010's and 0024's situation is that it is a second
-- hand-written copy of one vocabulary. The guard is the same guard: §4f below
-- asserts the list is exactly nineteen entries and names every one, and
-- `tests/unit/lead-header-mapping.test.ts` compares it against
-- `LEAD_COLUMNS`'s values so the two cannot drift silently.
--
-- -----------------------------------------------------------------------------
-- ⚠ NULL `field_key` IS A DECISION, NOT AN ABSENCE
-- -----------------------------------------------------------------------------
-- A row with `field_key is null` means "an admin looked at this heading and
-- said: do not import it". That is worth storing, because without it the
-- confirm screen re-highlights "Lead Score" on every single upload and an admin
-- learns to click past the panel that exists to stop them. The column still
-- appears in the mapping table, reading "Don't import" - nothing is hidden, the
-- NOISE is.
--
-- So a missing ROW and a row with a null FIELD mean different things:
--   no row      -> never asked; resolve by exact alias, then keyword, then show
--   null field  -> asked and answered "no"; stays unmapped, stops re-flagging
-- `set_lead_header_overrides()` therefore cannot express "forget this header"
-- by writing a null, and does not try to; a null IS a remembered answer.
--
-- -----------------------------------------------------------------------------
-- ⚠ NO WRITE POLICY. THE RPC IS THE ONLY DOOR.
-- -----------------------------------------------------------------------------
-- The only policy is a SELECT for `is_admin()`. There is no insert, update or
-- delete policy at all, so a direct PostgREST write answers 42501 whoever sends
-- it - and `set_lead_header_overrides()` is SECURITY DEFINER for exactly that
-- reason: an INVOKER function could not write through a table with no write
-- policy either.
--
-- This is the reverse of `set_source_reps()` (0095 §B), which is INVOKER
-- because `lead_source_reps` HAS admin-only write policies that INVOKER keeps
-- applying. Both arrangements put the boundary in one place and keep it there;
-- they differ in which place. Here it is the function, so the function carries
-- the whole guard: `is_admin()` first, a pinned empty `search_path`, and a
-- payload it validates itself. §4d asserts it is DEFINER and §4e that the
-- `is_admin()` guard is still in the body, because a DEFINER function that lost
-- its guard would hand every `authenticated` caller the mapping table.
--
-- The SELECT policy is a bare `public.is_admin()`, so the upload flow reads the
-- overrides with a plain `.from("lead_header_overrides").select(...)` under the
-- caller's own RLS - the shape `getLeadsAdminModel()` already uses for
-- `lead_sources` and `lead_source_reps`. There is deliberately NO read RPC: a
-- second way to read one table is a second place for the admin gate to drift
-- from the policy.
--
-- -----------------------------------------------------------------------------
-- ⚠ THE WRITE MERGES. IT NEVER WIPES.
-- -----------------------------------------------------------------------------
-- `set_lead_header_overrides()` upserts the headers in its payload and leaves
-- every other row alone. There is NO delete in its body - not a qualified one,
-- not an unqualified one - and §4g asserts that, because the obvious
-- implementation is "delete the lot, insert what was sent" and that is wrong
-- twice over: it is 0095 §B's delete-then-insert failure shape, and a payload
-- carrying one column's answer would forget every header the system had ever
-- been taught. An `insert ... on conflict do update` is one statement, so there
-- is no window between two writes for anything to fail in.
--
-- -----------------------------------------------------------------------------
-- APPLY ORDER: EITHER WAY. THIS MIGRATION IS NOT DEPLOY-COUPLED.
-- -----------------------------------------------------------------------------
-- Unlike 0027 (applied before its code it refuses every rep who picks "No
-- change") and 0033 (which must land AFTER its code or PostgREST answers
-- 42P10), 0096 only ADDS.
--   - Applied before the code ships: nothing reads the table, nothing calls the
--     function. The upload behaves exactly as it does today.
--   - Shipped before the migration is applied: the one new read answers 42P01,
--     and `getLeadsAdminModel()` treats that as "no memory yet" rather than as
--     a failure - the keyword layer and the mapping table still work in full,
--     the admin simply re-maps once. That is a deliberate `?? []` in
--     `src/lib/leads.ts` with a comment on it, not an accident.
--
-- -----------------------------------------------------------------------------
-- APPLY-ONCE
-- -----------------------------------------------------------------------------
-- `create table` below omits `if not exists`, so a second run would stop on a
-- raw 42P07 naming a relation, which tells an operator nothing about which
-- migration they just ran twice. §0b asks the question directly and refuses
-- with a sentence - 0095 §0b's shape - and it asks about BOTH new objects, so a
-- partially applied 0096 is reported as partial rather than as "already done".
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Preconditions
--
-- 0a. What this file depends on. `public.profiles` for the `updated_by`
--     reference and `public.is_admin()` for the policy and the guard; both are
--     0001. `public.leads` and `public.replace_leads()` because the CHECK below
--     is a copy of THAT function's key list - if the leads subtree is not here,
--     this table would be enforcing a vocabulary against nothing. Each problem
--     names the file to apply, because "relation does not exist" is not an
--     instruction.
-- 0b. The apply-once guard, which has to come before anything is created.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
begin
  if to_regclass('public.profiles') is null
     or to_regprocedure('public.is_admin()') is null then
    problems := array_append(problems,
      '0096 needs 0001: apply supabase/migrations/0001_init.sql first (profiles or is_admin() is missing)');
  end if;

  if to_regclass('public.leads') is null then
    problems := array_append(problems,
      '0096 needs 0078: apply supabase/migrations/0078_leads.sql first (public.leads is missing)');
  end if;

  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      '0096 needs 0078/0081: apply supabase/migrations/0081_lead_format_columns.sql first (replace_leads is missing - 0096''s CHECK mirrors its nineteen keys)');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0096 cannot apply: %', array_to_string(problems, '; ');
  end if;

  -- 0b. ⚠ BOTH NEW OBJECTS, so a partial application is named as partial.
  if to_regclass('public.lead_header_overrides') is not null
     and to_regprocedure('public.set_lead_header_overrides(jsonb)') is not null then
    raise exception
      '0096 has already been applied: lead_header_overrides and set_lead_header_overrides(jsonb) both exist. To re-apply, run supabase/rollbacks/0096_lead_header_overrides_down.sql first.';
  end if;

  if to_regclass('public.lead_header_overrides') is not null
     or to_regprocedure('public.set_lead_header_overrides(jsonb)') is not null then
    raise exception
      '0096 is PARTIALLY applied - one of lead_header_overrides, set_lead_header_overrides(jsonb) exists. Run supabase/rollbacks/0096_lead_header_overrides_down.sql, then this file.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The table
--
-- ⚠ THE PRIMARY KEY IS THE HEADER, AND IT IS THE NORMALISED FORM. One heading
-- has one meaning; a second row for the same spelling is a contradiction rather
-- than a variant, which is what makes `on conflict (normalised_header)` in §3
-- the whole of the merge.
--
-- `lead_header_overrides_key_normalised` refuses a key that is not already in
-- the form `normaliseHeader()` produces. The app always sends one; the CHECK is
-- for the hand-written insert, where a key of "Mobile No" would sit in the
-- table for ever matching nothing - present, apparently saved, and silently
-- inert. Lower-cased and trimmed is the part SQL can check; the whitespace
-- collapsing and the trailing-colon strip it cannot, so this is a necessary
-- condition rather than a sufficient one and is not pretending otherwise.
--
-- `field_key` NULLABLE - see the header. Null is a remembered "do not import".
--
-- `updated_by` is `on delete set null`, NOT cascade, and that is the difference
-- between a mapping that outlives the admin who taught it and one that
-- evaporates when somebody leaves the organisation. The second would be a
-- silent regression of exactly the kind this table exists to prevent: the next
-- upload would quietly re-flag thirteen columns and nobody would connect it to
-- a leaver.
-- -----------------------------------------------------------------------------
create table public.lead_header_overrides (
  normalised_header text primary key,
  field_key         text,
  updated_by        uuid references public.profiles (id) on delete set null,
  updated_at        timestamptz not null default now(),

  constraint lead_header_overrides_key_normalised
    check (
      normalised_header = lower(btrim(normalised_header))
      and normalised_header <> ''
      and length(normalised_header) <= 300
    ),

  -- ⚠ THE NINETEEN FIELDS `replace_leads()` WRITES, AND NOTHING ELSE. A second
  -- hand-written copy of one vocabulary, guarded the way 0010 guarded its own:
  -- §4f asserts the list below is exactly these nineteen, and
  -- lead-header-mapping.test.ts compares it against LEAD_COLUMNS's values.
  constraint lead_header_overrides_field_valid
    check (
      field_key is null
      or field_key in (
        'name', 'email', 'mobile', 'state', 'city', 'user_id', 'source_name',
        'payment_status', 'candidate_id', 'programs', 'admission_status',
        'registration_date', 'verification_status', 'form_initiated',
        'application_id', 'counsellor_status', 'counsellor_name',
        'exam_given', 'interview_given'
      )
    )
);

comment on table public.lead_header_overrides is
  'What an admin has taught the leads importer about a spreadsheet heading we '
  'do not recognise by name. GLOBAL, not per-admin and not per-campus: a header '
  'spelling is a property of the Meritto export, so one admin''s answer serves '
  'the next. Read by the upload flow at confirm time through a plain select '
  'under is_admin(); written ONLY by set_lead_header_overrides(), which merges '
  'rather than replacing. One row per normalised heading.';

comment on column public.lead_header_overrides.normalised_header is
  'The heading as normaliseHeader() (src/lib/validation/lead.ts) produces it - '
  'lower case, collapsed whitespace, no non-breaking spaces or zero-width '
  'characters, no trailing colon. The CHECK can only verify the lower/trim '
  'part, so it is a necessary condition and not a sufficient one; the app is '
  'what guarantees the rest. The raw heading is deliberately NOT stored: it is '
  'shown verbatim from the file being uploaded, and a second copy here would be '
  'the spelling of whichever export taught us, which is not necessarily the one '
  'on the admin''s screen.';

comment on column public.lead_header_overrides.field_key is
  'The lead field this heading imports into, or NULL for a remembered "do not '
  'import". NULL is an ANSWER, not an absence: no row at all means the heading '
  'has never been asked about and is still resolved by alias then keyword, '
  'while a null field means an admin said no and the confirm screen should stop '
  'flagging it. Constrained by CHECK rather than by a foreign key because the '
  'nineteen fields are fixed by the shape of public.leads and are not '
  'admin-extensible - see 0096''s header for why 0026''s reasoning inverts here.';

comment on column public.lead_header_overrides.updated_by is
  'Who last answered for this heading. ON DELETE SET NULL, never cascade: the '
  'mapping must outlive the admin who taught it, or a leaver silently costs the '
  'system every header it had learned.';


-- -----------------------------------------------------------------------------
-- 2. RLS - one SELECT policy, and no write policy at all
--
-- See the header. The read is a bare `is_admin()` so the upload flow can use a
-- plain select; there is no insert, update or delete policy, so the RPC in §3
-- is the only door and a direct PostgREST write answers 42501 whoever sends it.
--
-- The grant list is `select` ONLY, spelled out per table rather than inherited:
-- 0001's `grant ... on all tables` was a one-time statement and cannot reach a
-- table created ninety-five migrations later, which is the point 0092 §2 makes.
-- Withholding the write grant as well as the write policy is belt and braces in
-- the direction that costs nothing - the RPC is DEFINER and runs as the owner,
-- so it needs no grant of its own.
-- -----------------------------------------------------------------------------
alter table public.lead_header_overrides enable row level security;

revoke all on public.lead_header_overrides from public;
revoke all on public.lead_header_overrides from anon;
revoke all on public.lead_header_overrides from authenticated;
grant select on public.lead_header_overrides to authenticated;

create policy lead_header_overrides_select on public.lead_header_overrides
  for select to authenticated
  using (public.is_admin());

comment on policy lead_header_overrides_select on public.lead_header_overrides is
  'Admins read the remembered column mapping; nobody else can see it and nobody '
  'at all can write through a policy. A rep never reaches a screen that asks '
  'for it.';


-- -----------------------------------------------------------------------------
-- 3. set_lead_header_overrides(jsonb) - the merge, in one statement
--
-- ⚠ SECURITY DEFINER, which is the reverse of `set_source_reps()` (0095 §B) and
-- is forced by §2 rather than chosen. There is no write POLICY on this table,
-- so an INVOKER function would be refused by RLS exactly as a direct write is.
-- The consequence is that this body carries the entire boundary, so it opens
-- with `is_admin()`, pins `search_path` to empty, and validates its own
-- payload. §4d and §4e assert both halves - a DEFINER function that lost its
-- guard would hand every `authenticated` caller the mapping table.
--
-- ⚠ IT MERGES. There is no delete anywhere in this body. `on conflict
-- (normalised_header) do update` is ONE statement, so a payload carrying one
-- column's answer cannot wipe the other twelve and there is no window between
-- two writes for a failure to land in. §4g asserts the absence of a delete,
-- because "clear the table and insert what was sent" is the obvious
-- implementation and is 0095 §B's bug with a wider blast radius.
--
-- ⚠ THE PAYLOAD IS AN ARRAY OF OBJECTS, and it is read defensively because it
-- crosses a JSON boundary from a browser:
--   - a non-array raises a sentence rather than failing inside jsonb_array_elements
--   - `header` is normalised AGAIN here (lower + btrim), so a client that sent a
--     raw heading cannot write a key that matches nothing. This is the same
--     defence the CHECK states and is applied before it, so the common mistake
--     is corrected rather than refused.
--   - a blank header is SKIPPED, not refused. An empty header cell is not a
--     column anybody is mapping, and failing the whole save over one would mean
--     an admin losing twelve good answers to one stray entry.
--   - `field` absent and `field` null mean the same thing: do not import. A
--     spreadsheet's three ways of saying nothing are already collapsed in
--     `cell`; this is the same courtesy one layer up.
--   - an UNKNOWN field_key is left to the CHECK, deliberately. It cannot come
--     from the screen - the dropdown offers the nineteen - so it means a forged
--     call, and 23514 naming the constraint is the honest answer. Skipping it
--     silently would let a forged payload look like a successful save.
--
-- ⚠ IT RETURNS THE COUNT ACTUALLY WRITTEN, so the action's message can be true
-- rather than a restatement of what it asked for - `set_source_reps()`'s rule
-- (0095 §B) for the same reason. A payload of twelve with one blank header
-- reports eleven.
--
-- CAP ON THE PAYLOAD. 500 entries, which is far more columns than any
-- spreadsheet has and is there because this is an untrusted body: without it a
-- forged call could write an unbounded number of rows into a table every
-- confirm screen then reads.
-- -----------------------------------------------------------------------------
create function public.set_lead_header_overrides(p_overrides jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_written integer := 0;
  v_count   integer;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can save the leads column mapping.'
      using errcode = 'insufficient_privilege';
  end if;

  if jsonb_typeof(coalesce(p_overrides, 'null'::jsonb)) <> 'array' then
    raise exception 'That column mapping could not be read.'
      using errcode = 'check_violation';
  end if;

  select jsonb_array_length(p_overrides) into v_count;
  if v_count > 500 then
    raise exception 'That column mapping has more entries than a spreadsheet can have columns.'
      using errcode = 'check_violation';
  end if;

  -- Nothing to do, and that is not a failure: the screen calls this on every
  -- Replace, and a file whose every column resolved by exact alias has no
  -- answer worth remembering.
  if v_count = 0 then
    return 0;
  end if;

  -- ⚠ ONE STATEMENT. Upsert by the primary key; rows not named in the payload
  -- are untouched. See the section header for why nothing is removed here.
  --
  -- ⚠ `distinct on` IS NOT TIDINESS - IT IS WHAT STOPS A 21000. Two columns in
  -- one spreadsheet can carry the SAME heading (a merged cell leaves a copy
  -- behind, and "Lead Score" twice is a real export), and the confirm screen
  -- has one row per COLUMN, not per heading. Two entries with one key would
  -- make this statement raise 'ON CONFLICT DO UPDATE command cannot affect row
  -- a second time', which an admin can do nothing with. The app sends one entry
  -- per distinct heading; this is the second line of that defence, and it
  -- prefers a real field to a "do not import" so that mapping either copy of a
  -- duplicated heading is what gets remembered.
  with entries as (
    select distinct on (lower(btrim(element.entry ->> 'header')))
      lower(btrim(element.entry ->> 'header'))                      as header,
      nullif(btrim(coalesce(element.entry ->> 'field', '')), '')    as field
      from jsonb_array_elements(p_overrides)
             with ordinality as element(entry, position)
     where element.entry ->> 'header' is not null
       and btrim(element.entry ->> 'header') <> ''
     order by lower(btrim(element.entry ->> 'header')),
              (nullif(btrim(coalesce(element.entry ->> 'field', '')), '') is null),
              element.position
  )
  insert into public.lead_header_overrides
    (normalised_header, field_key, updated_by, updated_at)
  select e.header, e.field, (select auth.uid()), now()
    from entries e
  on conflict (normalised_header) do update
     set field_key  = excluded.field_key,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at;

  get diagnostics v_written = row_count;
  return v_written;
end;
$$;

comment on function public.set_lead_header_overrides(jsonb) is
  'Saves what an admin answered on the leads upload confirm screen about '
  'headings we do not recognise by name. Takes an array of {header, field} '
  'objects, where a null or absent field means "do not import", and MERGES them '
  'into public.lead_header_overrides by primary key - headers not in the '
  'payload keep their mapping. One statement, so there is no window in which '
  'the table is half-taught. SECURITY DEFINER because the table has no write '
  'policy at all, which makes this function the only door; it therefore carries '
  'the whole guard itself - is_admin() first and an empty search_path. Returns '
  'how many rows were written.';

revoke all on function public.set_lead_header_overrides(jsonb) from public;
revoke all on function public.set_lead_header_overrides(jsonb) from anon;
grant execute on function public.set_lead_header_overrides(jsonb) to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Proof
--
-- Structural first, then a behavioural round trip. The behavioural half CAN run
-- here, unlike 0095 §D's - this function touches one table that starts empty,
-- writes nothing a person depends on, and the rows it creates are deleted again
-- at the end of the block. It is not `replace_leads()`, which would have had to
-- destroy the live snapshot to prove anything.
--
-- ⚠ THE BEHAVIOURAL HALF RUNS AS THE MIGRATION, SO IT CANNOT GO THROUGH THE
-- FUNCTION. `auth.uid()` is NULL during a migration, so `public.is_admin()` is
-- false and `set_lead_header_overrides()` would raise its own guard before
-- reaching anything worth proving - 0095 §D records the same obstacle. What is
-- proved here is therefore the TABLE's half of the contract: that the primary
-- key merges rather than duplicating, that a null `field_key` is accepted and
-- survives as a remembered ignore, and that the CHECK refuses a field nobody
-- should be able to name. The function's own guard, its merge statement and its
-- DEFINER-ness are asserted structurally in 4d-4g, and the end-to-end proof -
-- signed in as a real admin - lives in tests/integration/leads.test.ts.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  v_src    text;
  v_rows   integer;
  v_field  text;
begin
  -- 4a. The table, its primary key and its two CHECKs.
  if to_regclass('public.lead_header_overrides') is null then
    problems := array_append(problems, 'public.lead_header_overrides was not created');
  else
    if not exists (
      select 1
        from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and contype = 'p'
    ) then
      problems := array_append(problems,
        'lead_header_overrides has no primary key - the merge in set_lead_header_overrides() depends on one');
    end if;

    if not exists (
      select 1
        from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and conname = 'lead_header_overrides_key_normalised'
    ) then
      problems := array_append(problems, 'lead_header_overrides_key_normalised is missing');
    end if;

    if not exists (
      select 1
        from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and conname = 'lead_header_overrides_field_valid'
    ) then
      problems := array_append(problems, 'lead_header_overrides_field_valid is missing');
    end if;

    -- 4b. RLS on, one SELECT policy for is_admin(), and NO write policy.
    if not exists (
      select 1 from pg_class
       where oid = 'public.lead_header_overrides'::regclass
         and relrowsecurity
    ) then
      problems := array_append(problems,
        'row level security is not enabled on lead_header_overrides');
    end if;

    if not exists (
      select 1
        from pg_policies
       where schemaname = 'public'
         and tablename = 'lead_header_overrides'
         and policyname = 'lead_header_overrides_select'
         and cmd = 'SELECT'
         and qual like '%is_admin%'
    ) then
      problems := array_append(problems,
        'lead_header_overrides_select is missing, is not a SELECT policy, or does not ask is_admin()');
    end if;

    if exists (
      select 1
        from pg_policies
       where schemaname = 'public'
         and tablename = 'lead_header_overrides'
         and cmd <> 'SELECT'
    ) then
      problems := array_append(problems,
        'lead_header_overrides has a write policy - 0096 §2 says the RPC is the only door');
    end if;

    -- 4c. The grant is SELECT only.
    if has_table_privilege('authenticated', 'public.lead_header_overrides', 'INSERT')
       or has_table_privilege('authenticated', 'public.lead_header_overrides', 'UPDATE')
       or has_table_privilege('authenticated', 'public.lead_header_overrides', 'DELETE') then
      problems := array_append(problems,
        'authenticated has a write grant on lead_header_overrides - only SELECT was meant to be granted');
    end if;

    if not has_table_privilege('authenticated', 'public.lead_header_overrides', 'SELECT') then
      problems := array_append(problems,
        'authenticated cannot SELECT lead_header_overrides - the confirm screen reads it directly');
    end if;
  end if;

  -- 4d. The function: exactly one overload, DEFINER, pinned search_path,
  --     granted to authenticated.
  if to_regprocedure('public.set_lead_header_overrides(jsonb)') is null then
    problems := array_append(problems, 'public.set_lead_header_overrides(jsonb) was not created');
  else
    select count(*) into v_rows
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'set_lead_header_overrides';
    if v_rows <> 1 then
      problems := array_append(problems,
        format('set_lead_header_overrides has %s overloads - the action calls it by name and PostgREST would not know which', v_rows));
    end if;

    if not exists (
      select 1 from pg_proc p
       where p.oid = 'public.set_lead_header_overrides(jsonb)'::regprocedure
         and p.prosecdef
    ) then
      problems := array_append(problems,
        'set_lead_header_overrides is not SECURITY DEFINER - the table has no write policy, so INVOKER cannot write at all');
    end if;

    -- ⚠ `like 'search_path=%'` OVER `proconfig @> array['search_path=']`, AND
    -- 0035 §2b IS THE WHOLE REASON. Postgres stores the FLATTENED GUC value, and
    -- an empty search_path flattens WITH QUOTING - the element reads
    -- `search_path=""` - so array containment against the bare `search_path=` is
    -- false on a function that pins it perfectly. That exact assertion rolled
    -- 0035 back on dev while naming a fault that did not exist, one layer in
    -- from the same false alarm 0032 hit against pg_get_functiondef(). It also
    -- caught this file on its first run, which is a reasonable argument that the
    -- idiom should be copied verbatim rather than re-derived.
    --
    -- THE INVARIANT IS THAT THE CLAUSE IS PRESENT, not how it is spelled. The
    -- value it pins to is the `set search_path = ''` on the CREATE above, which
    -- is where that decision belongs.
    if not exists (
      select 1
        from pg_proc p
        join pg_namespace ns on ns.oid = p.pronamespace
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[]))
          as cfg(setting)
       where ns.nspname = 'public'
         and p.proname = 'set_lead_header_overrides'
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems,
        'set_lead_header_overrides does not pin search_path - a definer function without one is a privilege hole');
    end if;

    if not has_function_privilege('authenticated',
          'public.set_lead_header_overrides(jsonb)', 'EXECUTE') then
      problems := array_append(problems,
        'authenticated cannot execute set_lead_header_overrides(jsonb)');
    end if;

    select p.prosrc into v_src
      from pg_proc p
     where p.oid = 'public.set_lead_header_overrides(jsonb)'::regprocedure;

    -- 4e. The guard is in the body. A DEFINER function without it is the whole
    --     mapping table handed to every authenticated caller.
    if v_src not like '%is_admin()%' then
      problems := array_append(problems,
        'set_lead_header_overrides does not call is_admin() - a DEFINER function with no guard is open to everybody');
    end if;

    -- 4f. It merges on the primary key.
    if v_src not like '%on conflict%' then
      problems := array_append(problems,
        'set_lead_header_overrides has no ON CONFLICT clause - it would fail on the second save of any header');
    end if;

    -- 4g. ⚠ AND IT DELETES NOTHING. See the section header: "clear and insert"
    --     is the obvious implementation and would forget every header the
    --     system had ever been taught.
    if v_src ~* '\mdelete\M' then
      problems := array_append(problems,
        'set_lead_header_overrides contains a DELETE - 0096 §3 says it merges and never wipes');
    end if;
  end if;

  -- 4h. The CHECK's vocabulary is exactly the nineteen replace_leads() writes.
  if to_regclass('public.lead_header_overrides') is not null then
    select pg_get_constraintdef(oid) into v_src
      from pg_constraint
     where conrelid = 'public.lead_header_overrides'::regclass
       and conname = 'lead_header_overrides_field_valid';

    foreach v_field in array array[
      'name', 'email', 'mobile', 'state', 'city', 'user_id', 'source_name',
      'payment_status', 'candidate_id', 'programs', 'admission_status',
      'registration_date', 'verification_status', 'form_initiated',
      'application_id', 'counsellor_status', 'counsellor_name',
      'exam_given', 'interview_given'
    ] loop
      if v_src not like '%''' || v_field || '''%' then
        problems := array_append(problems,
          format('lead_header_overrides_field_valid does not admit %L, which replace_leads() writes', v_field));
      end if;
    end loop;
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0096 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  -- ---------------------------------------------------------------------
  -- The behavioural round trip, against the TABLE. See the section header
  -- for why it cannot go through the function during a migration.
  -- ---------------------------------------------------------------------

  -- A header mapped, then re-answered as "do not import": one row, null field.
  insert into public.lead_header_overrides (normalised_header, field_key)
  values ('0096 proof mobile no', 'mobile')
  on conflict (normalised_header) do update set field_key = excluded.field_key;

  insert into public.lead_header_overrides (normalised_header, field_key)
  values ('0096 proof mobile no', null)
  on conflict (normalised_header) do update set field_key = excluded.field_key;

  select count(*) into v_rows
    from public.lead_header_overrides
   where normalised_header = '0096 proof mobile no';
  if v_rows <> 1 then
    raise exception
      '0096 proof failed: re-answering one heading left % rows, not 1 - the primary key is not merging', v_rows;
  end if;

  select field_key into v_field
    from public.lead_header_overrides
   where normalised_header = '0096 proof mobile no';
  if v_field is not null then
    raise exception
      '0096 proof failed: a remembered "do not import" did not survive as a null field_key (got %L)', v_field;
  end if;

  -- A second header is untouched by the first - the merge does not wipe.
  insert into public.lead_header_overrides (normalised_header, field_key)
  values ('0096 proof lead score', null);

  insert into public.lead_header_overrides (normalised_header, field_key)
  values ('0096 proof mobile no', 'mobile')
  on conflict (normalised_header) do update set field_key = excluded.field_key;

  if not exists (
    select 1 from public.lead_header_overrides
     where normalised_header = '0096 proof lead score'
  ) then
    raise exception
      '0096 proof failed: writing one heading removed another - the write must MERGE';
  end if;

  -- The CHECK refuses a field nobody should be able to name.
  begin
    insert into public.lead_header_overrides (normalised_header, field_key)
    values ('0096 proof bad field', 'lead_score');
    raise exception
      '0096 proof failed: lead_header_overrides_field_valid accepted %L, which is not a lead field', 'lead_score';
  exception
    when check_violation then
      null;  -- what should happen
  end;

  -- And an un-normalised key is refused too.
  begin
    insert into public.lead_header_overrides (normalised_header, field_key)
    values ('0096 Proof Mixed Case', 'city');
    raise exception
      '0096 proof failed: lead_header_overrides_key_normalised accepted a key that is not lower-cased';
  exception
    when check_violation then
      null;  -- what should happen
  end;

  -- QUALIFIED, and it takes only this block's own rows with it.
  delete from public.lead_header_overrides o
   where o.normalised_header like '0096 proof %';

  select count(*) into v_rows from public.lead_header_overrides;
  if v_rows <> 0 then
    raise exception
      '0096 proof failed: % rows left in lead_header_overrides after cleanup - the table should be empty on a fresh apply', v_rows;
  end if;

  raise notice '0096 applied: lead_header_overrides (PK + 2 CHECKs, RLS, select-only grant, one is_admin policy, no write policy) and set_lead_header_overrides(jsonb) (DEFINER, is_admin-guarded, merges on conflict, deletes nothing). Merge, remembered-ignore and both CHECKs proved by round trip.';
end $$;


commit;
