-- =============================================================================
-- KUbeats - DOWN migration 0095
--
-- Puts the Leads module back to f07d93a: §A, §C, §D and §F restored to their
-- live bodies as of 0081/0082/0092, and §B and §E's new functions plus §D's
-- index dropped. Eight objects, and nothing else.
--
-- ⚠ THIS FILE RESTORES BODIES, IT DOES NOT ONLY DROP THINGS, and that is the
-- difference from 0092's rollback. 0092 could get away with pure drops because
-- it never replaced anything - `lead_upload_commit()` CALLED `replace_leads()`
-- rather than rewriting it, so dropping 0092's objects left 0081's text
-- standing. 0095 replaces four function bodies, so a rollback that only dropped
-- the two new functions and the index would leave:
--
--   * `my_leads()` still hiding retired sources and still demanding role =
--     'rep' - which is the behaviour the client ASKED for, so leaving it would
--     be the least harmful of the four, but it would also mean the next reader
--     could not tell what is applied from what is in the migrations;
--   * `replace_leads()` still resolving sources case-insensitively WITH THE
--     UNIQUE INDEX GONE - so two spellings could be stored again while the
--     resolution picked whichever the planner found first. That is the one
--     genuinely dangerous half-state this pair can produce, and it is why §4
--     restores the body and §3 drops the index IN THAT ORDER.
--
-- ORDER, and every step is forced by something:
--   1. §B's set_source_reps() and §E's lead_program_names() - nothing in the
--      database references either, so they go first and their absence is what
--      the app's own rollback (reverting the commit) has to match.
--   2. §D's index, BEFORE the body that depends on it being absent.
--   3. §D's replace_leads(), back to 0081's exact text.
--   4. §A's my_leads(), back to 0081's exact text.
--   5. §C's lead_upload_commit(), back to 0092's exact text.
--   6. §F's leads_report(), back to 0082's exact text.
--
-- ⚠ THE APP MUST GO BACK WITH IT, and in the other order. `lead-actions.ts`
-- calls `set_source_reps`, `leads.ts` calls `lead_program_names`, and both
-- answer PGRST202 ("Could not find the function") once this file has run - the
-- Sources tab's Save Reps and Manage Targets' programme picker, broken with a
-- message naming neither. So: revert the code FIRST, then run this. Applying
-- 0095 is the reverse, as always - code first, migration second - which is what
-- "deploy together" means for this pair.
--
-- ⚠ NO DATA IS DESTROYED, AND NONE IS RESTORED EITHER. Not one row is inserted,
-- updated or deleted here. In particular:
--
--   * The CASING of any source already stored stays exactly as it is. §D never
--     renamed anything - first spelling wins, for ever - so there is nothing to
--     unfold. What comes back is the ability to store a SECOND spelling next
--     time, not a second spelling itself.
--   * Leads of a RETIRED source become visible to their mapped reps again the
--     moment §4's... §5's my_leads() lands. That is the point of rolling §A
--     back and it is instant; if that is not wanted, retire-as-hiding has to be
--     kept, which means not running this file.
--   * A non-rep who was mapped into `lead_source_reps` while 0095 was applied
--     starts receiving contact detail again. There should be none - §B refuses
--     to create one and the picker never offered it - but the check at the foot
--     of this file LISTS any it finds, because that is a fact somebody should
--     see before the window closes rather than after.
--
-- `drop ... if exists` on the two new functions and the index, so a partially
-- applied 0095 rolls back as far as it got rather than stopping on the first
-- thing already gone. The four `create or replace`s need no such guard: §0
-- refuses to run at all if any of the four is missing, because a rollback that
-- CREATED a function 0095 had only ever replaced would be inventing an object
-- rather than restoring one.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Preconditions.
--
-- The four functions this file restores must EXIST. If one does not, the
-- database is not in a state 0095 produced and guessing at it is worse than
-- stopping: a `create or replace` would succeed and leave an object whose
-- provenance nobody can read.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
begin
  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems, 'public.my_leads() does not exist');
  end if;
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems, 'public.replace_leads(jsonb,text[]) does not exist');
  end if;
  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is null then
    problems := array_append(problems, 'public.lead_upload_commit(uuid,text[]) does not exist');
  end if;
  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems, 'public.leads_report() does not exist');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception
      'The 0095 rollback will not run: % . This database is not in a state 0095 produced - restoring a body onto nothing would invent an object rather than put one back.',
      array_to_string(problems, '; ');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. §B - set_source_reps() goes.
--
-- The signature is spelled out in full. `drop function public.set_source_reps`
-- without it is ambiguous the moment a second overload exists, and naming the
-- arguments is what makes this file fail rather than guess.
--
-- ⚠ `lead-actions.ts`'s setSourceReps() CALLS THIS. Once it is gone, Save Reps
-- on /leads/manage answers PGRST202 until the code is reverted to its
-- delete-then-insert pair. Revert the code first; see this file's header.
-- -----------------------------------------------------------------------------
drop function if exists public.set_source_reps(text, uuid[]);


-- -----------------------------------------------------------------------------
-- 2. §E - lead_program_names() goes.
--
-- ⚠ `leads.ts`'s listLeadProgramNames() CALLS THIS, and both target screens
-- call that. Once it is gone, Manage Targets and the Target-vs-Achievement
-- report answer PGRST202 instead of offering programme spellings - and the
-- "appears in no lead" flag on an uploaded target sheet stops working with it.
-- Reverting the code puts back the direct `select programs from leads`, which
-- is truncated at 1,000 rows but is at least a function that exists.
-- -----------------------------------------------------------------------------
drop function if exists public.lead_program_names();


-- -----------------------------------------------------------------------------
-- 3. §D, first half - the case-insensitive unique index goes.
--
-- ⚠ BEFORE §4 RESTORES THE BODY, AND THE ORDER IS THE WHOLE SAFETY OF THIS
-- FILE. Both sequences work; only one of them is safe at every intermediate
-- point:
--
--   index first, then body  - between the two statements the resolution still
--                             folds case, so a second spelling simply resolves
--                             to the first. Nothing can be stored wrongly.
--   body first, then index  - between the two statements the resolution matches
--                             EXACTLY while the unique index still stands, so
--                             an upload carrying "shiksha" beside "Shiksha"
--                             tries to insert the second and fails the whole
--                             upload with a 23505. Both statements are in one
--                             transaction so no concurrent upload can actually
--                             land in that window - but writing the order that
--                             would be wrong if it ever left a transaction is
--                             how the next person copies it into one that does.
--
-- `if exists`, so a 0095 that failed after §4's body and before its index rolls
-- back cleanly.
-- -----------------------------------------------------------------------------
drop index if exists public.lead_sources_name_ci_idx;


-- -----------------------------------------------------------------------------
-- 4. §D, second half - replace_leads() back to 0081's body.
--
-- Byte-for-byte 0081 §2: the admin check, the array check, the EXCLUSIVE lock,
-- the add-only source insert with `on conflict (name) do nothing` on the
-- PRIMARY KEY, the delete, the nineteen-column insert with its three agreeing
-- lists, the exact-match source lookup, the exact-match mask comparison and the
-- {total, unassigned, new_sources} receipt.
--
-- SECURITY INVOKER, and it has to stay so: 0081 §4e asserts it, and a DEFINER
-- rewrite punches a hole straight through 0078 §4's boundary - every policy
-- applies inside this function precisely because it is INVOKER.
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

revoke all on function public.replace_leads(jsonb, text[]) from public;
revoke all on function public.replace_leads(jsonb, text[]) from anon;
grant execute on function public.replace_leads(jsonb, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. §A - my_leads() back to 0081's body.
--
-- The twenty columns, the mask over email and mobile alone, and the ONE
-- condition the mapping used to carry: mapped to the caller, with no question
-- asked about the profile's role or the source's state.
--
-- ⚠ TWO BEHAVIOURS COME BACK THE INSTANT THIS COMMITS, and they are the two
-- things 0095 §A was for. A retired source's leads reach its mapped reps again;
-- and any non-rep in `lead_source_reps` starts receiving contact detail again.
-- §6's check lists the second if it finds it.
--
-- `create or replace`, so the oid, the ACL and the comment survive; the grants
-- below re-assert rather than repair. 0081 §4d records why they are written out
-- at all: that migration DROPPED this function to widen its row shape, and a
-- dropped function's ACL goes with it.
-- -----------------------------------------------------------------------------
create or replace function public.my_leads()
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

revoke all on function public.my_leads() from public;
revoke all on function public.my_leads() from anon;
grant execute on function public.my_leads() to authenticated;


-- -----------------------------------------------------------------------------
-- 6. §C - lead_upload_commit() back to 0092's body, statement_timeout and all.
--
-- One value changes back: '55s' to '120s'. Everything else here is 0092's text.
--
-- ⚠ WHAT COMES BACK IS THE PHANTOM COMMIT. Past the gateway's ~60s cut the
-- admin is shown an error while the transaction runs on and commits, and they
-- re-upload a snapshot that already landed. Nothing the client currently sends
-- is near that - 100,000 rows commit in about 8 seconds - so this is a
-- correctness regression with no performance consequence either way.
-- -----------------------------------------------------------------------------
create or replace function public.lead_upload_commit(
  p_batch uuid,
  p_masked_sources text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
set statement_timeout = '120s'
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
  -- 0081's `replace_leads()`, called from inside this transaction. See 0092's
  -- header for why that is a call rather than an extracted core.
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
  'replace_leads() over them, in ONE transaction: the previous '
  'snapshot stands until this succeeds and survives untouched if it fails. '
  'Returns replace_leads()''s receipt, {total, unassigned, new_sources}.';

revoke all on function public.lead_upload_commit(uuid, text[]) from public;
revoke all on function public.lead_upload_commit(uuid, text[]) from anon;
grant execute on function public.lead_upload_commit(uuid, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 7. §F - leads_report() back to 0082's single literals.
--
-- `ilike 'Payment Approved'` and `ilike 'Payment Pending'`, each one value. The
-- eight columns, the DEFINER model, the `supervises()` scoping and the
-- `not is_rep()` refusal are unchanged by either direction of this change.
--
-- What comes back is only the exposure 0095 §F insured against: if Meritto ever
-- shortens the label to "Approved", the count silently reads zero and the
-- screen's "Other" column absorbs the difference. That is visible rather than
-- invisible, which is why §F was insurance rather than a fix.
-- -----------------------------------------------------------------------------
create or replace function public.leads_report()
returns table (
  rep_id      uuid,
  rep_name    text,
  source_name text,
  total       integer,
  approved    integer,
  pending     integer,
  admission   integer,
  verified    integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.rep_id,
    p.name                                    as rep_name,
    m.source_name,
    count(l.id)::integer                      as total,
    count(l.id) filter (
      where l.payment_status ilike 'Payment Approved'
    )::integer                                as approved,
    count(l.id) filter (
      where l.payment_status ilike 'Payment Pending'
    )::integer                                as pending,
    -- ⚠ THE LEADS' OWN FIELDS, NOT PAYMENT. See 0082's header: a lead may be
    -- Admitted with payment still pending, and verified with no payment at
    -- all. Pointing either of these at `payment_status` - the tempting fix
    -- when they read zero, because that column has data - answers a different
    -- question and reports it under this one's name.
    count(l.id) filter (
      where l.admission_status ilike 'Admitted'
    )::integer                                as admission,
    count(l.id) filter (
      where l.verification_status ilike 'Verified'
    )::integer                                as verified
  from public.lead_source_reps m
  join public.profiles p
    on p.id = m.rep_id
  left join public.leads l
    on l.source_name = m.source_name
  -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. See 0082's header: DEFINER
  -- bypasses RLS, so removing this line turns a supervisor's report into a
  -- company-wide one for anybody holding a session.
  where public.supervises(m.rep_id)
    and not public.is_rep()
  group by m.rep_id, p.name, m.source_name
  order by p.name nulls last, m.source_name;
$$;

comment on function public.leads_report() is
  'Per rep, per source: total leads and the payment split, plus the Admitted '
  'and Verified counts. Counts only - two identifiers and six integers, with no '
  'contact column in the shape, which is why a team lead may read it. SECURITY '
  'DEFINER, scoped by supervises() and refused to a rep by not is_rep(). The '
  'payment filters are ilike on one bare literal each, with no wildcards, so '
  'anything unrecognised is in total and in neither.';

revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 8. The proof that the rollback landed.
--
-- Same shape as 0095 §7 pointed the other way: every one of 0095's six changes
-- must be GONE, and nothing 0078/0081/0082/0092 built may have gone with it.
-- Collected in `problems` and raised once, so an operator sees every fault.
--
-- The last check is not an assertion about the rollback at all - it LISTS any
-- non-rep currently mapped to a source, because the restored `my_leads()` will
-- hand them contact detail and that is a fact somebody should see now rather
-- than discover later. It appends to `problems` deliberately: a rollback that
-- silently re-opens a contact path is exactly the thing that should stop and
-- make somebody look.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
  outs     text[];
  n        integer;
  listed   text;
begin
  -- 0095's three new objects are gone.
  if to_regprocedure('public.set_source_reps(text,uuid[])') is not null then
    problems := array_append(problems, 'set_source_reps(text,uuid[]) is still there');
  end if;
  if to_regprocedure('public.lead_program_names()') is not null then
    problems := array_append(problems, 'lead_program_names() is still there');
  end if;
  if to_regclass('public.lead_sources_name_ci_idx') is not null then
    problems := array_append(problems, 'lead_sources_name_ci_idx is still there');
  end if;

  -- §A is back to one condition: no role check, no is_active check.
  fn := to_regprocedure('public.my_leads()');
  if fn is null then
    problems := array_append(problems, 'my_leads() is missing - the rollback dropped it instead of replacing it');
  else
    select proargnames, prosrc into outs, body from pg_proc where oid = fn;
    if array_length(outs, 1) <> 20 then
      problems := array_append(problems, format(
        'my_leads() returns %s columns, expected 0081''s 20', array_length(outs, 1)));
    end if;
    if position('p.role = ''rep''' in body) > 0 then
      problems := array_append(problems, 'my_leads() still carries 0095''s role check');
    end if;
    if position('s.is_active' in body) > 0 then
      problems := array_append(problems, 'my_leads() still carries 0095''s is_active check');
    end if;
    select count(*) into n from regexp_matches(body, 'case when l\.masked', 'g');
    if n <> 2 then
      problems := array_append(problems, format(
        'my_leads() masks %s columns, expected exactly 2 (email and mobile)', n));
    end if;
    if not (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, 'my_leads() is no longer SECURITY DEFINER');
    end if;
    if not exists (
      select 1 from pg_proc p
      cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'my_leads() has lost its empty search_path');
    end if;
    if has_function_privilege('anon', 'public.my_leads()', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.my_leads()', 'EXECUTE') then
      problems := array_append(problems,
        'my_leads() execute grants are not anon-denied/authenticated-only');
    end if;
  end if;

  -- §D is back to exact matching, and the index it needed is gone with it.
  fn := to_regprocedure('public.replace_leads(jsonb,text[])');
  if fn is null then
    problems := array_append(problems, 'replace_leads(jsonb,text[]) is missing');
  else
    select prosrc into body from pg_proc where oid = fn;
    if position('lower(btrim(s.name))' in body) > 0 then
      problems := array_append(problems,
        'replace_leads still folds case against the catalogue - with lead_sources_name_ci_idx dropped, two spellings could be stored while the resolution picked whichever the planner found first');
    end if;
    if position('unnest(v_masked)' in body) > 0 then
      problems := array_append(problems, 'replace_leads still carries 0095''s folded mask comparison');
    end if;
    if position('r.source_name = any (v_masked)' in body) = 0 then
      problems := array_append(problems, 'replace_leads has not got 0081''s exact-match mask comparison back');
    end if;
    if position('lock table public.leads in exclusive mode' in body) = 0 then
      problems := array_append(problems, 'replace_leads has lost its EXCLUSIVE lock');
    end if;
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
    end if;
  end if;

  -- §C is back to 120s.
  fn := to_regprocedure('public.lead_upload_commit(uuid,text[])');
  if fn is null then
    problems := array_append(problems, 'lead_upload_commit(uuid,text[]) is missing');
  else
    if not exists (
      select 1 from pg_proc p
      cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn and cfg.setting = 'statement_timeout=120s'
    ) then
      problems := array_append(problems, format(
        'lead_upload_commit does not pin statement_timeout to 120s - found (%s)',
        coalesce((select array_to_string(p.proconfig, ', ') from pg_proc p where p.oid = fn), '(none)')));
    end if;
    if position('public.replace_leads(' in
                (select prosrc from pg_proc where oid = fn)) = 0 then
      problems := array_append(problems, 'lead_upload_commit no longer calls replace_leads()');
    end if;
  end if;

  -- §F is back to one literal each.
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    problems := array_append(problems, 'leads_report() is missing');
  else
    select proargnames, prosrc into outs, body from pg_proc where oid = fn;
    if array_length(outs, 1) <> 8 then
      problems := array_append(problems, format(
        'leads_report() returns %s columns, expected 0082''s 8', array_length(outs, 1)));
    end if;
    if position('ilike any' in body) > 0 then
      problems := array_append(problems, 'leads_report() still accepts both payment spellings');
    end if;
    if position('l.payment_status ilike ''Payment Approved''' in body) = 0
       or position('l.payment_status ilike ''Payment Pending''' in body) = 0 then
      problems := array_append(problems,
        'leads_report() has not got 0082''s single payment literals back');
    end if;
    select count(*) into n from regexp_matches(body, 'payment_status ilike', 'g');
    if n <> 2 then
      problems := array_append(problems, format(
        'leads_report() filters on payment_status %s times, expected exactly 2', n));
    end if;
    if position('public.supervises(m.rep_id)' in body) = 0
       or position('not public.is_rep()' in body) = 0 then
      problems := array_append(problems, 'leads_report() has lost its scoping');
    end if;
  end if;

  -- Nothing 0078/0081/0082/0092 built went with the rollback.
  if to_regprocedure('public.lead_source_counts()') is null then
    problems := array_append(problems, 'lead_source_counts() is gone - the 0095 rollback must not touch 0092');
  end if;
  if to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_append(uuid,jsonb)') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null then
    problems := array_append(problems, '0092''s other upload RPCs are gone');
  end if;
  if not exists (
    select 1 from pg_policy
     where polname = 'leads_select'
       and polrelid = 'public.leads'::regclass
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
  ) then
    problems := array_append(problems, 'leads_select is no longer admin-only');
  end if;

  -- ⚠ NOT AN ASSERTION ABOUT THE ROLLBACK - A FACT ABOUT THE DATA. See §8's
  --    header: the restored my_leads() hands contact detail to anybody in
  --    lead_source_reps, role unchecked.
  select string_agg(format('%s (%s)', p.name, p.role), ', ' order by p.name)
    into listed
    from public.lead_source_reps m
    join public.profiles p on p.id = m.rep_id
   where p.role <> 'rep';
  if listed is not null then
    problems := array_append(problems, format(
      'ROLLED BACK, BUT LOOK: these non-reps are mapped to a lead source and the restored my_leads() will hand them contact detail - %s. Remove the mappings, or re-apply 0095.',
      listed));
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0095 rollback did not complete cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0095 rolled back. set_source_reps(text,uuid[]), lead_program_names() and '
    'lead_sources_name_ci_idx are gone. my_leads() is 0081''s - twenty columns, '
    'DEFINER, search_path-pinned, masking email and mobile only, and mapped-to-me '
    'as its ONLY condition, so a retired source''s leads reach its reps again. '
    'replace_leads() is 0081''s - exact-match source resolution and exact-match '
    'mask comparison, still INVOKER, lock intact. lead_upload_commit() is back to '
    'statement_timeout=120s and still calls replace_leads(). leads_report() is '
    '0082''s - one payment literal each, eight columns, supervises()-scoped. '
    '0092''s other RPCs, lead_source_counts() and leads_select''s admin-only gate '
    'are untouched. No non-rep is mapped to a source. ⚠ REVERT THE APP TOO: '
    'lead-actions.ts calls set_source_reps and leads.ts calls lead_program_names, '
    'and both now answer PGRST202.';
end $$;

commit;
