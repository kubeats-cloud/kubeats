-- =============================================================================
-- KUbeats - DOWN migration 0097
--
-- Puts 0096 back, puts the commit's statement_timeout back to 55s, and puts
-- 0095 section D's per-row source resolution back. Four effects, mirroring
-- 0097's four, in the reverse order:
--
--   public.lead_header_overrides              - RECREATED (0096's definition)
--   public.set_lead_header_overrides(jsonb)   - RECREATED (0096's definition)
--   public.lead_upload_commit(uuid, text[])   - REPLACED: statement_timeout
--                                               '120s' -> '55s', body identical
--   public.replace_leads(jsonb, text[])       - REPLACED: back to 0095 section
--                                               D's body, byte for byte
--
-- ⚠ SECTION 5 RESTORES A KNOWN BREAKAGE, AND THAT IS WHAT A ROLLBACK IS FOR.
-- 0097 section 4 is the reason the client's ~80,000-row export lands at all:
-- 0095's resolution ran a correlated scalar subquery once per lead row - twice,
-- after inlining - each one seq-scanning public.lead_sources under its own RLS.
-- Locally that was 14.81s against 2.44s end to end, and on the client's stack it
-- was past the API gateway's ~60s cut, so the transaction rolled back and no
-- row landed. Running this file puts that back.
--
-- So: ROLL BACK SECTIONS 1-4 AND LEAVE SECTION 5 OUT unless the rewrite is
-- itself what you are backing out of. The four effects are independent - 0097's
-- own header says section 4 is not deploy-coupled in either direction - and
-- this file is deliberately written so that stopping before section 5 is a
-- sensible thing to do rather than a half-finished state.
--
-- ⚠ THE SCHEMA COMES BACK, THE DATA DOES NOT. 0097 dropped the table, and a
-- dropped table takes its rows with it - this file creates an EMPTY one. Every
-- header mapping an admin had taught the importer is gone and cannot be
-- recovered from here. If those rows mattered, they had to be taken BEFORE
-- 0097 ran:
--
--   \copy (select * from public.lead_header_overrides)
--     to 'lead_header_overrides.csv' with csv header
--
-- and they come back with the matching `\copy ... from`. There is nothing this
-- file can do about it after the fact, and pretending otherwise would be worse
-- than saying so.
--
-- ⚠ ROLLING BACK THE SCHEMA IS NOT ENOUGH ON ITS OWN. The reason 0097 exists is
-- that the application code no longer READS this table or CALLS this function -
-- the mapping UI, `lead-header-actions.ts` and the keyword layer were all
-- deleted. Recreating the two objects gives nothing a reader, so this file is
-- only half a rollback unless the 0096 code is redeployed with it. It is here
-- because a migration must be reversible, not because reversing it alone
-- achieves anything.
--
-- ⚠ DEPLOY ORDER, INVERTED. 0097 needed the reverted CODE live first, because it
-- dropped a table the old code read. This file is the opposite and is safe in
-- either order: it only ADDS the table back, so no live code can be reading
-- something that disappears. Apply it first, then redeploy the 0096 build.
--
-- NO ROW OF ANY EXISTING TABLE IS CREATED, CHANGED OR DELETED BY THIS FILE, and
-- CASCADE is never used. `public.leads`, `public.lead_sources`,
-- `public.lead_source_reps`, both staging tables and `public.profiles` are not
-- read, written, locked or counted anywhere in it.
--
-- ORDER, and it is forced for 1-3; 4 and 5 are independent of everything above
-- them and of each other:
--   1. the table, because section 3's function body names it;
--   2. its RLS, grants and policy;
--   3. the function;
--   4. the commit, back to 55s;
--   5. replace_leads, back to 0095 section D - see the warning above.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Preconditions
--
-- `public.profiles` and `public.is_admin()` for the foreign key and the policy,
-- and `public.leads` because the CHECK below mirrors `replace_leads()`'s
-- nineteen keys - the same three 0096 section 0a asks for, for the same
-- reasons. And the commit, because section 4 replaces it rather than creating
-- it.
--
-- NO APPLY-ONCE GUARD AND NO `if not exists`. `create table` on a table that is
-- already there answers 42P07 and names it, which is the right outcome: this
-- file running twice means somebody has lost track of the state, and 0096's own
-- partial-apply message is what points at the fix.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
begin
  if to_regclass('public.profiles') is null
     or to_regprocedure('public.is_admin()') is null then
    problems := array_append(problems,
      '0097 rollback needs 0001: profiles or is_admin() is missing');
  end if;

  if to_regclass('public.leads') is null then
    problems := array_append(problems,
      '0097 rollback needs 0078: public.leads is missing, and the CHECK below mirrors replace_leads()''s keys');
  end if;

  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is null then
    problems := array_append(problems,
      '0097 rollback needs 0092: lead_upload_commit(uuid,text[]) is missing - section 4 replaces it, it does not create it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0097 rollback cannot run: %', array_to_string(problems, '; ');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The table - 0096 section 1, verbatim
--
-- The primary key is the NORMALISED header: one heading has one meaning, which
-- is what makes `on conflict (normalised_header)` in section 3 the whole of the
-- merge. `field_key` is nullable because null is a remembered "do not import" -
-- an ANSWER, not an absence. `updated_by` is `on delete set null`, never
-- cascade, so the mapping outlives the admin who taught it.
--
-- The field CHECK is a second hand-written copy of the nineteen keys
-- `replace_leads()` writes. 0096 section 4f asserted the list and
-- lead-header-mapping.test.ts compared it against LEAD_COLUMNS - and that test
-- is one of the files 0097's code revert deleted, so if this table ever comes
-- back for real, that guard has to come back with it.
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
-- 2. RLS - 0096 section 2, verbatim
--
-- One SELECT policy under a bare `is_admin()`, and NO write policy at all, which
-- is what makes the RPC in section 3 the only door and forces it to be DEFINER.
-- The grant list is `select` only and is spelled out per table: 0001's
-- `grant ... on all tables` was a one-time statement and cannot reach a table
-- created ninety-five migrations later.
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
-- 3. set_lead_header_overrides(jsonb) - 0096 section 3, verbatim
--
-- ⚠ SECURITY DEFINER, forced by section 2 rather than chosen: with no write
-- policy an INVOKER function is refused by RLS exactly as a direct write is. So
-- the body carries the whole boundary - `is_admin()` first, empty `search_path`,
-- its own payload validation and a 500-entry cap.
--
-- ⚠ IT MERGES AND CONTAINS NO DELETE. `on conflict (normalised_header) do
-- update` is ONE statement, so a payload carrying one column's answer cannot
-- wipe the others and there is no window between two writes for a failure to
-- land in. `distinct on` is what stops a 21000 when two columns of one sheet
-- share a heading.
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
  -- are untouched. `distinct on` prefers a real field to a "do not import", so
  -- mapping either copy of a duplicated heading is what gets remembered.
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
-- 4. lead_upload_commit(): back to 0095 section C's 55s
--
-- ⚠ ONE VALUE CHANGES AND NOTHING ELSE, in the opposite direction from 0097
-- section 3. The body below is identical to the one that file installs; `set
-- statement_timeout` goes from '120s' to '55s'.
--
-- ⚠ AND IT UNDOES A DELIBERATE OPERATOR ACTION. Prod was hand-ALTERed to 120s
-- because a 55s abort loses a swap that would have completed. Running this file
-- puts the abort back, which is 0095's trade: the database then gives up before
-- the ~60s gateway cut, so the admin's error and the database agree - at the
-- cost of refusing a commit that needed between 55 and 120 seconds. If the
-- reason for the hand-ALTER still holds, roll back sections 1-3 and leave this
-- one out.
-- -----------------------------------------------------------------------------
create or replace function public.lead_upload_commit(
  p_batch uuid,
  p_masked_sources text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
set statement_timeout = '55s'
as $$
declare
  v_rows    jsonb;
  v_receipt jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can replace the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (
    select 1
      from public.lead_upload_batches b
     where b.id = p_batch
       and b.admin = (select auth.uid())
       and b.created_at >= now() - public.lead_upload_window()
  ) then
    raise exception 'That upload is no longer open. Start it again.'
      using errcode = 'no_data_found';
  end if;

  select jsonb_agg(element.row_value order by c.seq, element.ord)
    into v_rows
    from public.lead_upload_chunks c
    cross join lateral jsonb_array_elements(c.rows)
      with ordinality as element(row_value, ord)
   where c.batch_id = p_batch;

  if v_rows is null then
    raise exception 'That upload has no rows staged. Start it again.'
      using errcode = 'no_data_found';
  end if;

  -- ⚠ THE SAME FUNCTION THE DIRECT PATH RUNS, not a copy of it. Everything
  -- about the swap - the admin check, the EXCLUSIVE lock, the add-only source
  -- learning, the delete, the nineteen-column insert and the receipt - is
  -- replace_leads(), called from inside this transaction. 0092's header says
  -- why that is a call rather than an extracted core; 0095 §D changes that
  -- function's source resolution and this path inherits it for free.
  v_receipt := public.replace_leads(v_rows, p_masked_sources);

  -- The batch has done its job. Cascade takes its slices; qualified, so it is
  -- legal under safeupdate and can only ever remove the one batch.
  delete from public.lead_upload_batches b
   where b.id = p_batch
     and b.admin = (select auth.uid());

  return v_receipt;
end;
$$;

comment on function public.lead_upload_commit(uuid, text[]) is
  'Reassembles a staged upload''s slices in the database and runs the SAME '
  'replace_leads() over them, in ONE transaction: the previous snapshot stands '
  'until this succeeds and survives untouched if it fails. Returns '
  'replace_leads()''s receipt, {total, unassigned, new_sources}. 0095 lowered '
  'statement_timeout from 120s to 55s so the database aborts BEFORE the ~60s '
  'gateway cut - past it the admin was shown an error while the transaction '
  'went on to commit, and would re-upload a snapshot that had already landed.';

revoke all on function public.lead_upload_commit(uuid, text[]) from public;
revoke all on function public.lead_upload_commit(uuid, text[]) from anon;
grant execute on function public.lead_upload_commit(uuid, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. replace_leads(): back to 0095 section D's per-row resolution
--
-- ⚠ READ THE WARNING IN THIS FILE'S HEADER BEFORE RUNNING THIS SECTION. It
-- restores the body whose plan made an 80,000-row upload outlive the API
-- gateway and roll back, leaving nothing behind and nothing to act on. It is
-- here because a migration must be reversible, not because reversing it is a
-- good idea on its own.
--
-- The body below is 0095 section D's, byte for byte, comments included - the
-- correlated `(select s.name from public.lead_sources s where ...)` resolution,
-- the `in (select ... from unnest(v_masked))` mask, and everything around them.
-- It is copied rather than retyped, for the reason 0097 section 3 gives about
-- the commit: the cheapest way to get a restore wrong is to type it out.
--
-- `lead_sources_name_ci_idx` IS NOT TOUCHED by this file, in either direction.
-- 0097 never dropped it - the rewrite kept 0095's case-insensitive identity
-- rather than reverting it, and made the index load-bearing for correctness
-- besides - so there is nothing here to recreate and nothing to remove. Both
-- bodies, the old and the new, need it to be there.
--
-- `create or replace`, so the oid, ACL and comment survive; the grants below
-- re-assert rather than repair, and section 6 checks them.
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
  --
  --     ⚠ 0095 §D: "new" IS NOW CASE-INSENSITIVE. `distinct on` over
  --     `lower(btrim(...))` collapses two spellings inside ONE payload to the
  --     first by sort order, and the `not exists` drops any that the catalogue
  --     already holds under some other casing. Without both, the unique index
  --     created below would refuse the insert with a 23505 and fail the upload.
  with parsed as (
    select distinct on (lower(btrim(row_value ->> 'source_name')))
           nullif(btrim(row_value ->> 'source_name'), '') as source_name
      from jsonb_array_elements(p_rows) as element(row_value)
     where nullif(btrim(row_value ->> 'source_name'), '') is not null
     order by lower(btrim(row_value ->> 'source_name')),
              nullif(btrim(row_value ->> 'source_name'), '')
  ),
  fresh as (
    select p.source_name
      from parsed p
     where not exists (
       select 1
         from public.lead_sources s
        where lower(btrim(s.name)) = lower(btrim(p.source_name))
     )
  ),
  inserted as (
    insert into public.lead_sources (name)
    select f.source_name
      from fresh f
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
   * ⚠ NINETEEN FIELDS, AND THE THREE LISTS MUST AGREE. `parsed` names the
   * JSON keys, the insert names the columns, the select names what fills them;
   * a column present in one and absent from another is either a syntax error
   * (if the counts differ) or - much worse - a silent column shift, which is
   * why the insert spells its column list out rather than relying on table
   * order.
   *
   * The JSON keys are the app's snake_case column names, not the client's
   * headings - `src/lib/validation/lead.ts` has already done that translation
   * by the time a payload reaches here, and `leadRowSchema`'s keys ARE this
   * contract.
   *
   * ⚠ 0095 §D: `resolved` MATCHES THE CATALOGUE CASE-INSENSITIVELY and takes
   * the CATALOGUE's spelling, so `leads.source_name` carries one name per
   * source however the spreadsheet spelled it. A source with no match is still
   * NULL here - which after 2b means the cell was blank, since anything
   * non-blank was just inserted - and NULL is the admin-only Unassigned bucket,
   * exactly as before. Written as a lookup rather than assumed, because a
   * RETIRED source is still in the catalogue and must still resolve.
   *
   * ⚠ AND THE MASK IS FOLDED ON BOTH SIDES. The admin's ticks are the
   * SPREADSHEET's spellings; the resolved name is the CATALOGUE's. Compared
   * exactly, a tick on a casing variant would miss and the rep would get
   * contact detail the admin asked to hide.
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
      (select s.name
         from public.lead_sources s
        where lower(btrim(s.name)) = lower(btrim(p.raw_source)))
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
      r.source_name is not null
        and lower(btrim(r.source_name)) in (
          select lower(btrim(masked_name))
            from unnest(v_masked) as ticked(masked_name)
        )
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
  '0081 included. Returns {total, unassigned, new_sources}. 0095 made source '
  'identity CASE-INSENSITIVE: a spelling that matches an existing catalogue row '
  'under lower(btrim(name)) reuses that row''s name rather than creating a '
  'second source, and the mask ticks are folded the same way so a tick on a '
  'casing variant still hides that source. First spelling wins - an upload '
  'never renames an existing source.';

revoke all on function public.replace_leads(jsonb, text[]) from public;
revoke all on function public.replace_leads(jsonb, text[]) from anon;
grant execute on function public.replace_leads(jsonb, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 6. Proof that the rollback is complete
--
-- Both 0096 objects back with their constraints, policy and grants; the commit
-- back to 55s with its body intact; replace_leads back on 0095 section D's
-- resolution; and - the half that matters more - the leads upload still
-- standing. A rollback that restored its own objects AND quietly broke the
-- import would pass a check that only looked at what it meant to create.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
begin
  -- 6a. The table, its primary key, both CHECKs, its RLS and its one policy.
  if to_regclass('public.lead_header_overrides') is null then
    problems := array_append(problems, 'public.lead_header_overrides was not recreated');
  else
    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and contype = 'p'
    ) then
      problems := array_append(problems,
        'lead_header_overrides has no primary key - the merge in set_lead_header_overrides() depends on one');
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and conname = 'lead_header_overrides_key_normalised'
    ) then
      problems := array_append(problems, 'lead_header_overrides_key_normalised is missing');
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.lead_header_overrides'::regclass
         and conname = 'lead_header_overrides_field_valid'
    ) then
      problems := array_append(problems, 'lead_header_overrides_field_valid is missing');
    end if;

    if not (select relrowsecurity from pg_class
             where oid = 'public.lead_header_overrides'::regclass) then
      problems := array_append(problems, 'lead_header_overrides does not have RLS enabled');
    end if;

    if (select count(*) from pg_policies
         where schemaname = 'public' and tablename = 'lead_header_overrides') <> 1 then
      problems := array_append(problems,
        'lead_header_overrides should carry exactly one policy - a write policy would make the DEFINER RPC pointless');
    end if;

    if has_table_privilege('authenticated', 'public.lead_header_overrides', 'INSERT')
       or has_table_privilege('authenticated', 'public.lead_header_overrides', 'UPDATE')
       or has_table_privilege('authenticated', 'public.lead_header_overrides', 'DELETE') then
      problems := array_append(problems,
        'authenticated has a write grant on lead_header_overrides - 0096 granted select only');
    end if;

    if not has_table_privilege('authenticated', 'public.lead_header_overrides', 'SELECT') then
      problems := array_append(problems,
        'authenticated cannot select lead_header_overrides - the confirm screen reads it directly');
    end if;
  end if;

  -- 6b. The write RPC: present, DEFINER, guarded, and still a merge.
  fn := to_regprocedure('public.set_lead_header_overrides(jsonb)');
  if fn is null then
    problems := array_append(problems, 'public.set_lead_header_overrides(jsonb) was not recreated');
  else
    select prosrc into body from pg_proc where oid = fn;

    if not (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'set_lead_header_overrides is not SECURITY DEFINER - with no write policy it would be refused by RLS');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems,
        'set_lead_header_overrides has lost its empty search_path - a DEFINER function without one is the classic hole');
    end if;

    if position('public.is_admin()' in body) = 0 then
      problems := array_append(problems,
        'set_lead_header_overrides has lost its is_admin() guard - it is DEFINER and would hand every authenticated caller the table');
    end if;

    if position('on conflict (normalised_header)' in body) = 0 then
      problems := array_append(problems,
        'set_lead_header_overrides no longer merges on the primary key');
    end if;

    if position('delete' in lower(body)) > 0 then
      problems := array_append(problems,
        'set_lead_header_overrides contains a DELETE - it must only ever merge, or one column''s answer forgets every other heading');
    end if;

    if has_function_privilege('anon', 'public.set_lead_header_overrides(jsonb)', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute set_lead_header_overrides');
    end if;
    if not has_function_privilege('authenticated', 'public.set_lead_header_overrides(jsonb)', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute set_lead_header_overrides');
    end if;
  end if;

  -- 6c. The commit, back to 55s, with everything else where 0095 left it.
  fn := to_regprocedure('public.lead_upload_commit(uuid,text[])');
  if fn is null then
    problems := array_append(problems,
      'lead_upload_commit(uuid,text[]) is missing - section 4 must have failed');
  else
    select prosrc into body from pg_proc where oid = fn;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting = 'statement_timeout=55s'
    ) then
      problems := array_append(problems, format(
        'lead_upload_commit does not pin statement_timeout to 55s - found (%s)',
        coalesce((select array_to_string(p.proconfig, ', ') from pg_proc p where p.oid = fn), '(none)')));
    end if;

    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, 'lead_upload_commit is SECURITY DEFINER, not INVOKER');
    end if;

    if position('public.replace_leads(' in body) = 0
       or position('b.admin = (select auth.uid())' in body) = 0
       or position('public.lead_upload_window()' in body) = 0
       or position('public.is_admin()' in body) = 0 then
      problems := array_append(problems,
        'lead_upload_commit''s body is not 0095 section C''s - one of replace_leads(), the owner-scoped batch, the freshness window or the is_admin() guard is gone');
    end if;
  end if;

  -- 6d. replace_leads, back on 0095's body - including the shape 0097 removed,
  --      because a rollback that left the fix in place while claiming to have
  --      reverted it is the one outcome nobody could diagnose later.
  fn := to_regprocedure('public.replace_leads(jsonb,text[])');
  if fn is null then
    problems := array_append(problems,
      'replace_leads(jsonb,text[]) is missing - section 5 must have failed, and both upload paths are dead without it');
  else
    select prosrc into body from pg_proc where oid = fn;

    if position('(select s.name' in body) = 0 then
      problems := array_append(problems,
        'replace_leads does not carry 0095 section D''s per-row scalar subquery - section 5 did not restore it');
    end if;

    if position('catalogue as materialized' in body) > 0 then
      problems := array_append(problems,
        'replace_leads still carries 0097''s materialized catalogue CTE - section 5 did not replace the body');
    end if;

    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
    end if;

    if position('lock table public.leads in exclusive mode' in body) = 0
       or position('on conflict (name) do nothing' in body) = 0
       or position('unnest(v_masked)' in body) = 0
       or position('delete from public.leads where true' in body) = 0 then
      problems := array_append(problems,
        'replace_leads'' restored body is not 0095 section D''s - one of the EXCLUSIVE lock, the add-only source insert, the mask fold or the full-replace delete is gone');
    end if;

    if not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems,
        'authenticated cannot execute replace_leads - lead_upload_commit is INVOKER and would be refused inside its own body');
    end if;
  end if;

  -- ⚠ THE INDEX IS NOT THIS FILE'S TO CREATE OR DROP, but 0095's resolution
  --     needs it as badly as 0097's did - without it a casing variant is stored
  --     as a second source. Asserted, not touched.
  if to_regclass('public.lead_sources_name_ci_idx') is null then
    problems := array_append(problems,
      'lead_sources_name_ci_idx is missing - neither 0095''s resolution nor 0097''s is safe without it, and this file never drops it');
  end if;

  -- 6e. What this file must not have disturbed.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null
     or to_regprocedure('public.my_leads()') is null
     or to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_append(uuid,jsonb)') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null
     or to_regprocedure('public.lead_upload_window()') is null then
    problems := array_append(problems,
      'part of the leads upload chain is missing - this rollback only ever added a table back and moved one timeout');
  end if;

  if to_regclass('public.leads') is null
     or to_regclass('public.lead_sources') is null
     or to_regclass('public.lead_source_reps') is null
     or to_regclass('public.lead_upload_batches') is null
     or to_regclass('public.lead_upload_chunks') is null then
    problems := array_append(problems, 'part of the leads subtree is missing');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0097 rollback did not complete: %', array_to_string(problems, '; ');
  end if;

  raise notice '0097 rolled back: lead_header_overrides (PK + 2 CHECKs, RLS, select-only grant, one policy) and set_lead_header_overrides(jsonb) (DEFINER, is_admin-guarded, merges, no DELETE) are back - EMPTY, the rows 0097 dropped are not recoverable from here; lead_upload_commit is back to statement_timeout=55s; and replace_leads is back on 0095 section D''s per-row resolution, WHICH IS THE SLOW ONE - an 80,000-row upload will outlive the API gateway and roll back again. supabase/migrations/0097_revert_header_overrides.sql can be applied again. Redeploy the 0096 build, or nothing reads either object.';
end $$;


commit;
