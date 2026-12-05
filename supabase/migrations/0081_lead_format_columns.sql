-- =============================================================================
-- KUbeats - migration 0081: the eight Format columns on a lead
--
-- WHAT THIS ADDS
--
--   Eight more nullable `text` columns on public.leads, read out of the same
--   upload file by the same header-matching rule as the eleven already there:
--
--     registration_date     verification_status   form_initiated
--     application_id        counsellor_status     counsellor_name
--     exam_given            interview_given
--
--   and the two functions that carry a lead's columns re-stated so they travel:
--   replace_leads() writes them, my_leads() returns them.
--
-- ⚠ PURELY ADDITIVE, AND THAT IS THE WHOLE SPECIFICATION. Not one existing
-- column, header key, policy, grant, constraint, index or counting rule is
-- touched. A spreadsheet uploaded yesterday - with none of these eight headings
-- in it - imports exactly as it did, with eight nulls. That is what makes this
-- file safe to apply at any time, before or after its deploy, in either order:
-- the columns are nullable with no default and no CHECK, so a build that has
-- never heard of them cannot be refused by them, and a build that expects them
-- gets null until a file carries them.
--
-- WHY EACH ONE IS `text` AND NULLABLE, WITH NO CHECK
--
-- The same reason 0078 §3 gives for the original eleven, and it has not
-- weakened: this is somebody else's CRM export. `registration_date` is a DATE
-- column in the obvious reading and is NOT one here - Meritto writes it in
-- whatever format the report author's locale produced, and a `date` column
-- would refuse "28/11/2026", refuse "", and fail the whole upload over one cell
-- in four hundred and eighty rows. `exam_given` and `interview_given` read like
-- booleans and are not: the file says "Yes", "No", "NA", "-" and blank, and a
-- `boolean` would have to guess which of those is false. Stored verbatim,
-- displayed verbatim, never computed on.
--
-- ⚠ NONE OF THE EIGHT IS A CONTACT FIELD, AND NONE IS MASKED. `my_leads()`
-- blanks `email` and `mobile` and nothing else, which is unchanged here - the
-- eight come back plain for a masked row exactly as `state`, `city`,
-- `payment_status` and `programs` already do. That is deliberate and it is the
-- client's requirement: masking hides how to CONTACT a lead, not what stage
-- their application is at, and a rep working a masked source still has to be
-- able to see that a form was initiated and an interview was given. A
-- counsellor's NAME is the one that invites a second look, and it is not a
-- contact field either: it names a member of staff, carries no number and no
-- address, and is already on the rep's own side of the wall.
--
-- WHY `registation date` IS A RECOGNISED HEADING AND IS NOT A TYPO TO FIX
--
-- The client's export spells it "Registation Date", missing the `r`. We do not
-- own that spelling and cannot correct it in their report builder, so the app
-- recognises BOTH it and the correct "registration date" (see
-- src/lib/validation/lead.ts). The COLUMN here is spelled correctly;
-- the misspelling lives only in the header-matching table, which is exactly
-- where 0078's SOU -> source_name translation lives and for the same reason.
--
-- ⚠ TWO FUNCTIONS, TWO DIFFERENT TREATMENTS, AND THE ASYMMETRY IS FORCED
--
--   replace_leads()  CREATE OR REPLACE. Its signature (jsonb, text[]) and its
--                    return type (jsonb) are unchanged, so a replace is legal
--                    and is the right tool: it keeps the function's oid, and
--                    therefore keeps every grant and every dependency on it.
--   my_leads()       DROP then CREATE. Its RETURNS TABLE gains eight columns,
--                    and `create or replace function` CANNOT change a function's
--                    OUT parameters - it fails with "cannot change return type
--                    of existing function". So the grants have to be re-applied
--                    by hand afterwards, which is what section 3 does; a dropped
--                    function's privileges go with it, and forgetting them would
--                    leave every rep's Leads screen answering 42501 while the
--                    structural proof below still passed.
--
-- Everything else about both functions is identical to 0078: replace_leads()
-- stays SECURITY INVOKER with its admin check, its EXCLUSIVE lock, its
-- add-only source learning and its `delete ... where true`; my_leads() stays
-- SECURITY DEFINER, stable, parameterless, `search_path = ''`, and masks the
-- same two columns. Section 4 asserts the security mode of each, because
-- getting either backwards while retyping a body is the one mistake here that
-- a passing test suite would not catch.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. The `add column if not exists`es make the DDL half
--   re-runnable, but the whole file is still meant to be applied once; the
--   proof block at the foot refuses to leave anything half-applied.
--   Roll back with supabase/rollbacks/0081_lead_format_columns_down.sql.
--
-- DEPLOY ORDER
--   EITHER WAY ROUND. Additive-only, so there is no coupling to break:
--
--     migration first  a shipped build that does not know the eight columns
--                      never selects them and never sends them; replace_leads()
--                      reads eight keys its payload does not carry and writes
--                      eight nulls.
--     code first       the new build's upload sends eight extra JSON keys to a
--                      replace_leads() that ignores unknown keys (`->>` on an
--                      absent key is null, and the insert names its columns),
--                      and my_leads() returns twelve columns to a mapper that
--                      reads eight more and finds `undefined`, which the types
--                      model as null. The eight columns render as "—" until
--                      this file lands.
--
--   Neither state refuses a rep anything or loses a row, which is the opposite
--   of 0027 and the same as 0078.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The columns
--
-- `if not exists` on each, individually rather than as one statement, so the
-- DDL half of this file is idempotent and a half-finished manual run can be
-- repeated without first working out which of the eight landed. Order follows
-- the client's own column order in the export, which is also the order the two
-- rep screens render them in - one list to keep in step instead of three.
--
-- No `default`, deliberately: a default would be written into four hundred and
-- eighty existing rows as though the spreadsheet had said it. Null means "this
-- upload did not carry the column", which is a true and useful thing to be able
-- to tell from "the cell was blank" being, here, the same thing - see `cell` in
-- src/lib/validation/lead.ts for why those two are deliberately identical.
-- -----------------------------------------------------------------------------
alter table public.leads add column if not exists registration_date   text;
alter table public.leads add column if not exists verification_status text;
alter table public.leads add column if not exists form_initiated      text;
alter table public.leads add column if not exists application_id      text;
alter table public.leads add column if not exists counsellor_status   text;
alter table public.leads add column if not exists counsellor_name     text;
alter table public.leads add column if not exists exam_given          text;
alter table public.leads add column if not exists interview_given     text;

comment on column public.leads.registration_date is
  'The client''s "Registation Date" column (their spelling), as TEXT. Not a '
  'date: Meritto writes whatever the report author''s locale produced, and a '
  'date column would fail the whole upload over one unparseable cell.';

comment on column public.leads.verification_status is
  'The client''s "Verification Status" column, verbatim. Free text - not a '
  'vocabulary, not joined to anything.';

comment on column public.leads.form_initiated is
  'The client''s "Form Initiated" column, verbatim. Reads like a boolean and is '
  'not one: the file says Yes, No, NA, - and blank.';

comment on column public.leads.application_id is
  'The client''s "Application Id" column. Meritto''s identifier, carried as '
  'text and deliberately NOT unique and NOT a key - two uploads may disagree, '
  'exactly as for user_id and candidate_id.';

comment on column public.leads.counsellor_status is
  'The client''s "Counsellor Status" column, verbatim.';

comment on column public.leads.counsellor_name is
  'The client''s "Counsellor Name" column. Names a member of STAFF, so it is '
  'not a contact field and my_leads() does not mask it: no number, no address, '
  'and already on the rep''s side of the wall.';

comment on column public.leads.exam_given is
  'The client''s "Exam Given" column, verbatim. Yes/No/NA/blank as text.';

comment on column public.leads.interview_given is
  'The client''s "Interview Given" column, verbatim. Yes/No/NA/blank as text.';


-- -----------------------------------------------------------------------------
-- 2. replace_leads(), with the eight columns carried through
--
-- CREATE OR REPLACE, which is valid here because neither the signature
-- `(jsonb, text[])` nor the return type `jsonb` moves. That keeps the oid, and
-- therefore keeps 0078's revokes and grant in force without re-stating them -
-- the opposite of my_leads() below, and the reason the two are treated
-- differently.
--
-- ⚠ THE BODY IS 0078's, WITH EIGHT LINES ADDED IN THREE PLACES AND NOTHING
-- ELSE CHANGED. The three places are the `parsed` CTE, the insert's column list
-- and the select that feeds it; miss the second or the third and eight columns
-- parse perfectly and are silently never written, with no error anywhere. The
-- admin check, the EXCLUSIVE lock, the add-only source learning, the
-- `delete ... where true` and the returned {total, unassigned, new_sources}
-- are all character-for-character what 0078 installed. Re-read 0078 §5 for why
-- each of those is the way it is; none of that reasoning is restated here,
-- because a second copy of it is a second thing to drift.
-- -----------------------------------------------------------------------------
create or replace function public.replace_leads(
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

  -- 2a. Serialise the whole swap against another upload. See 0078 §5a: without
  --     this, two concurrent uploads produce a DOUBLED snapshot and neither
  --     admin is told anything went wrong.
  lock table public.leads in exclusive mode;

  -- 2b. Learn any source this spreadsheet introduces. ONLY EVER ADDS - a
  --     retired source must not be silently un-retired by an upload, and
  --     `first_seen_at` must not be refreshed or every source looks new for
  --     ever. 0078 §5b.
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

  -- 2c. Out with the old, inside the caller's transaction, so a failure in 2d
  --     leaves the PREVIOUS snapshot standing rather than an empty table.
  delete from public.leads where true;

  /*
   * 2d. Insert the replacement.
   *
   * ⚠ NINETEEN FIELDS NOW, AND THE THREE LISTS MUST AGREE. `parsed` names the
   * JSON keys, the insert names the columns, the select names what fills them;
   * a column present in one and absent from another is either a syntax error
   * (if the counts differ) or - much worse - a silent column shift, which is
   * why the insert spells its column list out rather than relying on table
   * order. The eight new keys are the LAST eight of each list, in the client's
   * own column order, so the three read as one block and a future addition has
   * an obvious place to go.
   *
   * The JSON keys are the app's snake_case column names, not the client's
   * headings - `src/lib/validation/lead.ts` has already done that translation
   * by the time a payload reaches here, and `leadRowSchema`'s keys ARE this
   * contract.
   */
  with parsed as (
    select
      nullif(btrim(row_value ->> 'source_name'), '')        as raw_source,
      nullif(btrim(row_value ->> 'name'), '')               as name,
      nullif(btrim(row_value ->> 'email'), '')              as email,
      nullif(btrim(row_value ->> 'mobile'), '')             as mobile,
      nullif(btrim(row_value ->> 'state'), '')              as state,
      nullif(btrim(row_value ->> 'city'), '')               as city,
      nullif(btrim(row_value ->> 'user_id'), '')            as user_id,
      nullif(btrim(row_value ->> 'payment_status'), '')     as payment_status,
      nullif(btrim(row_value ->> 'candidate_id'), '')       as candidate_id,
      nullif(btrim(row_value ->> 'programs'), '')           as programs,
      nullif(btrim(row_value ->> 'admission_status'), '')   as admission_status,
      nullif(btrim(row_value ->> 'registration_date'), '')   as registration_date,
      nullif(btrim(row_value ->> 'verification_status'), '') as verification_status,
      nullif(btrim(row_value ->> 'form_initiated'), '')      as form_initiated,
      nullif(btrim(row_value ->> 'application_id'), '')      as application_id,
      nullif(btrim(row_value ->> 'counsellor_status'), '')   as counsellor_status,
      nullif(btrim(row_value ->> 'counsellor_name'), '')     as counsellor_name,
      nullif(btrim(row_value ->> 'exam_given'), '')          as exam_given,
      nullif(btrim(row_value ->> 'interview_given'), '')     as interview_given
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
      user_id, payment_status, candidate_id, programs, admission_status,
      registration_date, verification_status, form_initiated, application_id,
      counsellor_status, counsellor_name, exam_given, interview_given,
      masked
    )
    select
      r.source_name, r.name, r.email, r.mobile, r.state, r.city,
      r.user_id, r.payment_status, r.candidate_id, r.programs, r.admission_status,
      r.registration_date, r.verification_status, r.form_initiated, r.application_id,
      r.counsellor_status, r.counsellor_name, r.exam_given, r.interview_given,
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
  'Carries the nineteen spreadsheet columns, the eight Format ones added by '
  '0081 included. Returns {total, unassigned, new_sources}.';


-- -----------------------------------------------------------------------------
-- 3. my_leads(), with the eight columns on the row shape
--
-- ⚠ DROPPED AND RECREATED, NOT REPLACED, AND THAT IS FORCED RATHER THAN
-- CHOSEN. `create or replace function` cannot change a function's OUT
-- parameters - and a `returns table (...)` IS a list of OUT parameters - so a
-- replace here fails outright with "cannot change return type of existing
-- function". The drop is therefore the only route, and it takes the function's
-- privileges with it, which is why the three grant statements below are not
-- optional tidiness: without them every rep's Leads screen answers 42501 and
-- the proof block in section 4 would still pass if it only checked existence.
-- 4d checks the grants for that reason.
--
-- `drop function` rather than `drop function if exists`: on a database where
-- 0078 is applied the function IS there, and a missing one means this file is
-- being run somewhere 0078 never landed - in which case the `alter table`s
-- above have already failed and nothing below should be reached. Failing loudly
-- is the house rule for an apply-once migration.
--
-- ⚠ THE EIGHT ARE RETURNED PLAIN. Only `email` and `mobile` are masked, which
-- is 0078's rule unchanged - see this file's header for why none of the eight
-- is a contact field, the counsellor's name included. A `case when l.masked`
-- wrapped around any of the eight would be a NEW rule, not this migration's.
--
-- Everything else is 0078 §6 verbatim: SECURITY DEFINER (because `leads_select`
-- matches no row for a rep), `stable`, `set search_path = ''`, NO PARAMETERS so
-- there is nothing to tamper with, the scope read from `auth.uid()` inside the
-- function, and the same `order by`.
-- -----------------------------------------------------------------------------
drop function public.my_leads();

create function public.my_leads()
returns table (
  id                  uuid,
  source_name         text,
  name                text,
  email               text,
  mobile              text,
  state               text,
  city                text,
  payment_status      text,
  admission_status    text,
  programs            text,
  registration_date   text,
  verification_status text,
  form_initiated      text,
  application_id      text,
  counsellor_status   text,
  counsellor_name     text,
  exam_given          text,
  interview_given     text,
  masked              boolean,
  uploaded_at         timestamptz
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
    -- The mask, applied in the database. Never undone anywhere downstream, and
    -- it covers these two columns and no others.
    case when l.masked then null else l.email end  as email,
    case when l.masked then null else l.mobile end as mobile,
    l.state,
    l.city,
    l.payment_status,
    l.admission_status,
    l.programs,
    -- 0081's eight, plain: application STAGE, not how to contact anybody.
    l.registration_date,
    l.verification_status,
    l.form_initiated,
    l.application_id,
    l.counsellor_status,
    l.counsellor_name,
    l.exam_given,
    l.interview_given,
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
  'which RLS cannot. Takes no parameters, so there is nothing to tamper with. '
  'Carries 0081''s eight Format columns unmasked: they are application stage, '
  'not contact detail.';

-- ⚠ RE-APPLIED BECAUSE THE DROP ABOVE TOOK THEM. Identical to 0078's three
-- statements, deliberately - a rollback restores the same three.
revoke all on function public.my_leads() from public;
revoke all on function public.my_leads() from anon;
grant execute on function public.my_leads() to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural only, the division 0078 §7 states. The BEHAVIOUR - that a row
-- carrying the eight headings survives parse -> replace_leads() -> my_leads()
-- and reaches the rep, and that a file WITHOUT them still imports with eight
-- nulls - needs three authenticated sessions and lives in
-- tests/integration/leads.test.ts.
--
-- array_append() throughout rather than `||` with a bare literal: see 0032,
-- 0035 and 0041 for why the latter fails with 22P02 exactly when a check has
-- something to report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  col      text;
  added    text[] := array[
    'registration_date', 'verification_status', 'form_initiated',
    'application_id', 'counsellor_status', 'counsellor_name',
    'exam_given', 'interview_given'
  ]::text[];
  outs     text[];
begin
  -- 4a. The eight columns exist on public.leads, are `text`, and are NULLABLE.
  --     The nullability is the half that matters: a NOT NULL on any of them is
  --     how a file that predates the Format columns would start being refused,
  --     which is the one thing "additive only" rules out.
  foreach col in array added loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = col
    ) then
      problems := array_append(problems, format('public.leads.%s is missing', col));
    else
      if (select is_nullable from information_schema.columns
           where table_schema = 'public' and table_name = 'leads'
             and column_name = col) <> 'YES' then
        problems := array_append(problems, format(
          'public.leads.%s is NOT NULL - a file without that column would be refused', col));
      end if;
      if (select data_type from information_schema.columns
           where table_schema = 'public' and table_name = 'leads'
             and column_name = col) <> 'text' then
        problems := array_append(problems, format('public.leads.%s is not text', col));
      end if;
      if (select column_default from information_schema.columns
           where table_schema = 'public' and table_name = 'leads'
             and column_name = col) is not null then
        problems := array_append(problems, format(
          'public.leads.%s has a default - it would be written into existing rows as though the sheet had said it', col));
      end if;
    end if;
  end loop;

  -- 4b. ⚠ THE ELEVEN ORIGINAL COLUMNS ARE STILL THERE. This migration is
  --     additive and this is the assertion that says so: a rename or a drop
  --     among them would take the upload's header mapping with it silently.
  foreach col in array array[
    'source_name', 'name', 'email', 'mobile', 'state', 'city', 'user_id',
    'payment_status', 'candidate_id', 'programs', 'admission_status',
    'masked', 'uploaded_at'
  ]::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = col
    ) then
      problems := array_append(problems, format(
        '0078''s public.leads.%s is gone - 0081 is additive and must not remove a column', col));
    end if;
  end loop;

  -- Nothing below can be meaningfully checked if the table itself did not take
  -- the columns.
  if array_length(problems, 1) > 0 then
    raise exception '0081 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  /*
   * 4c. my_leads() now LISTS all eight, and still lists the twelve it had.
   *
   *     Read off `proargnames`, which for a `returns table` function holds the
   *     OUT parameter names - so this asks the function's actual signature
   *     rather than its source text. Checking the body with a `like` would pass
   *     on a column that is selected into the wrong output slot; the signature
   *     cannot be fooled that way, and a mis-ordered select would fail the
   *     create outright on a type mismatch at the `boolean` and `timestamptz`
   *     at the end, which is part of why `masked` and `uploaded_at` stay last.
   */
  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems, 'my_leads() is missing - the drop ran and the create did not');
  else
    select proargnames into outs
      from pg_proc where oid = to_regprocedure('public.my_leads()');

    foreach col in array added loop
      if not (col = any (outs)) then
        problems := array_append(problems, format(
          'my_leads() does not return %s', col));
      end if;
    end loop;

    foreach col in array array[
      'id', 'source_name', 'name', 'email', 'mobile', 'state', 'city',
      'payment_status', 'admission_status', 'programs', 'masked', 'uploaded_at'
    ]::text[] loop
      if not (col = any (outs)) then
        problems := array_append(problems, format(
          'my_leads() has LOST 0078''s %s column', col));
      end if;
    end loop;

    if array_length(outs, 1) <> 20 then
      problems := array_append(problems, format(
        'my_leads() returns %s columns, expected 20', array_length(outs, 1)));
    end if;

    -- ⚠ STILL DEFINER. An INVOKER my_leads() returns NOTHING to a rep -
    -- `leads_select` matches no row for them - while still working for an
    -- admin, so the regression would pass every test run from an admin session
    -- and break only the one screen the function exists for. 0078 §7i makes the
    -- same point; retyping a function body is exactly when it gets lost.
    if not (select prosecdef from pg_proc
             where oid = to_regprocedure('public.my_leads()')) then
      problems := array_append(problems,
        'my_leads() is SECURITY INVOKER, not DEFINER - it would return nothing to a rep');
    end if;

    if (select provolatile from pg_proc
         where oid = to_regprocedure('public.my_leads()')) <> 's' then
      problems := array_append(problems, 'my_leads() is not STABLE');
    end if;

    /*
     * search_path pinned. ⚠ LIKE 'search_path=%' AGAINST proconfig, NEVER
     * array containment and never pg_get_functiondef()'s text. 0035 §
     * documents both halves of this trap at length and this file hit the
     * second one on its first run: Postgres FLATTENS the GUC value, so an
     * empty search_path is stored as the element `search_path=""` and
     * `proconfig @> array['search_path=']` - which asks for an element spelled
     * EXACTLY that - is false against a function that pins it perfectly. The
     * invariant is that the clause is PRESENT; what it is pinned TO is decided
     * by the `set search_path = ''` on the create above.
     */
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = to_regprocedure('public.my_leads()')
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'my_leads() has lost its empty search_path');
    end if;
  end if;

  /*
   * 4d. ⚠ THE GRANTS, WHICH THE DROP TOOK WITH IT. This is the failure mode
   *     specific to this migration: section 3 had to drop the function to widen
   *     its row shape, and a dropped function's ACL is gone. Miss the three
   *     statements that follow the create and every rep's Leads screen answers
   *     42501 - with a function that exists, returns the right twenty columns
   *     and passes every check above.
   *
   *     PUBLIC is checked through proacl rather than has_function_privilege(),
   *     which takes a role name and PUBLIC is not one; grantee 0 IS public in an
   *     aclitem. A NULL proacl is flagged too - that means no grant or revoke
   *     was ever recorded, and the DEFAULT for a function is execute to PUBLIC,
   *     so null here would be the permissive case passing a test looking for an
   *     absent entry. 0080 §4f takes the same three-part shape.
   */
  if has_function_privilege('anon', 'public.my_leads()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute my_leads()');
  end if;

  if not has_function_privilege('authenticated', 'public.my_leads()', 'EXECUTE') then
    problems := array_append(problems,
      'authenticated cannot execute my_leads() - the drop in section 3 took the grant and it was not re-applied');
  end if;

  if (select proacl from pg_proc where oid = to_regprocedure('public.my_leads()')) is null then
    problems := array_append(problems,
      'my_leads() has a default ACL - execute is granted to PUBLIC unless it is revoked');
  elsif exists (
    select 1 from pg_proc p, aclexplode(p.proacl) a
     where p.oid = to_regprocedure('public.my_leads()')
       and a.grantee = 0
       and a.privilege_type = 'EXECUTE'
  ) then
    problems := array_append(problems, 'PUBLIC can execute my_leads()');
  end if;

  /*
   * 4e. replace_leads() is still there, still INVOKER, and still holds its own
   *     grants - which it does for free, because section 2 REPLACED it rather
   *     than dropping it and so kept its oid and its ACL. Asserted anyway: the
   *     obvious way to write section 2 is drop-and-create by symmetry with
   *     section 3, and that would silently lose these.
   *
   *     A DEFINER replace_leads() would punch a hole straight through 0078 §4's
   *     boundary - campus scoping and every policy apply INSIDE it precisely
   *     because it is INVOKER. 0078 §7i says the same.
   */
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems, 'replace_leads(jsonb,text[]) is missing');
  else
    if (select prosecdef from pg_proc
         where oid = to_regprocedure('public.replace_leads(jsonb,text[])')) then
      problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
    end if;

    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems,
        'replace_leads execute grants are not anon-denied/authenticated-only');
    end if;

    -- The eight columns are actually WRITTEN, not merely parsed. A key read in
    -- the `parsed` CTE and left out of the insert's column list parses fine and
    -- stores nothing, with no error anywhere - which is the one silent failure
    -- available in section 2. Checked against the function's own source, which
    -- is the only place this is visible without running an upload.
    foreach col in array added loop
      if (select count(*) from regexp_matches(
            (select prosrc from pg_proc
              where oid = to_regprocedure('public.replace_leads(jsonb,text[])')),
            col, 'g')) < 3 then
        problems := array_append(problems, format(
          'replace_leads mentions %s fewer than three times - it must be parsed, named in the insert, and selected', col));
      end if;
    end loop;
  end if;

  /*
   * 4f. ⚠ NOTHING ELSE MOVED. 0081 is additive, and these are the things an
   *     "additive" change could still break by accident while two functions are
   *     being retyped: the four policies on public.leads, leads_select being
   *     admin-only (which is what stops a rep reading round the mask), RLS
   *     being on at all, and the source foreign key with its on-update cascade.
   */
  if (select count(*) from pg_policy where polrelid = 'public.leads'::regclass) <> 4 then
    problems := array_append(problems, 'public.leads no longer has exactly four policies');
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'leads_select'
       and polrelid = 'public.leads'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
  ) then
    problems := array_append(problems,
      'leads_select is missing or is not gated by is_admin() - a rep or team lead could read raw contact rows');
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.leads'::regclass) then
    problems := array_append(problems, 'RLS is not enabled on public.leads');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'leads_source_fk'
       and conrelid = 'public.leads'::regclass
       and confrelid = 'public.lead_sources'::regclass
       and confupdtype = 'c' and confdeltype = 'r'
  ) then
    problems := array_append(problems,
      'leads_source_fk is missing or is not ON UPDATE CASCADE / ON DELETE RESTRICT');
  end if;

  -- 0079's counts-only report must be untouched: it reads `payment_status` and
  -- `id` and nothing 0081 adds, so it cannot have gained a contact column - but
  -- it IS a function over public.leads and this file rewrote two of those.
  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems, 'leads_report() is gone - 0081 must not touch it');
  elsif array_length(
    (select proargnames from pg_proc where oid = to_regprocedure('public.leads_report()')), 1
  ) <> 6 then
    problems := array_append(problems,
      'leads_report() no longer returns exactly six columns - it is counts-only and 0081 must not have widened it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0081 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0081 applied: public.leads carries the eight Format columns (registration_date, '
    'verification_status, form_initiated, application_id, counsellor_status, '
    'counsellor_name, exam_given, interview_given) as nullable text with no default; '
    'replace_leads is still INVOKER and parses, names and selects all eight; '
    'my_leads was dropped and recreated with twenty columns, is still DEFINER, STABLE '
    'and search_path-empty, masks email and mobile ONLY, and its grants were '
    're-applied (anon and PUBLIC denied, authenticated allowed); leads_select is '
    'still admin-only, the four policies and leads_source_fk are untouched, and '
    'leads_report stays counts-only at six columns.';
end $$;

commit;
