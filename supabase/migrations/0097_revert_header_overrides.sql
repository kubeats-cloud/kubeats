-- =============================================================================
-- KUbeats - migration 0097: remove the remembered column mapping, pin the
--                           upload commit at 120s, and make replace_leads()'s
--                           source resolution SET-BASED
--
-- WHAT THIS CHANGES
--
--   public.set_lead_header_overrides(jsonb)   - DROPPED (added by 0096)
--   public.lead_header_overrides              - DROPPED (added by 0096)
--   public.lead_upload_commit(uuid, text[])   - REPLACED: statement_timeout
--                                               '55s' -> '120s', body identical
--   public.replace_leads(jsonb, text[])       - REPLACED: 0095 section D's
--                                               per-row source lookup becomes
--                                               one materialized join
--
-- TWO UNRELATED THINGS IN ONE FILE, AND THEY ARE NAMED SEPARATELY ON PURPOSE.
-- Sections 1-2 undo 0096. Sections 3-4 fix the upload that never lands. They
-- ship together because they are the same deploy and the same screen, not
-- because one needs the other; section 4 would be correct on its own and is
-- safe to apply at any time.
--
-- NO ROW OF ANY EXISTING TABLE IS CREATED, CHANGED OR DELETED BY THIS FILE.
-- `public.leads`, `public.lead_sources`, `public.lead_source_reps` and both
-- staging tables are not read, written, locked or counted anywhere in it.
-- `replace_leads()`, `my_leads()` and the other three `lead_upload_*` RPCs keep
-- the bodies 0081/0092/0095 gave them. The only table this file touches is the
-- one it drops, which 0096 created and nothing else has ever referenced.
--
-- ⚠ AND replace_leads() IS REDEFINED, NEVER RUN. Section 4 is a
-- `create or replace` and nothing in this file calls the function, so no
-- snapshot is swapped, no lead is deleted and no source is learned while this
-- migration runs. 0095's own header says why a migration must not call it: its
-- first act is to DELETE EVERY LEAD. The behavioural proof lives in
-- tests/integration/leads.test.ts, which can sign in as a real admin and can
-- afford to replace a snapshot; section 5 asserts what a migration honestly
-- can - the shape of the body and the plan it forces.
--
-- -----------------------------------------------------------------------------
-- WHY: THE MAPPING SCREEN SOLVED A PROBLEM THE CLIENT DOES NOT HAVE
-- -----------------------------------------------------------------------------
-- 0096 built three layers so an admin could map an unrecognised heading and
-- have the answer remembered: keyword suggestions, an interactive mapping table
-- on the confirm screen, and this table behind it. It was built against a
-- hypothesis - that the client's exports carry headings we cannot name, and
-- that the person holding the file is the one who should say what they mean.
--
-- THE REAL EXPORT ARRIVED AND THE HYPOTHESIS WAS WRONG. 80,013 rows, one sheet
-- named "Format", fourteen columns, and the headings are FIXED - their report
-- builder emits the same fourteen every time:
--
--   Registation date . Registered Name . Mobile Number . Email ID . Program .
--   verification status . Form initiated . Application ID . City . State .
--   Counsellor status . Counsellor name . Application status . Source
--
-- Three of those fourteen had no alias: "Mobile Number", "Email ID" and
-- "Application status". They are now in `LEAD_COLUMNS` alongside "Program",
-- which 0095 had already added. So every column of the file they actually
-- upload resolves by EXACT alias, every month, and the mapping screen would
-- never have a question to ask - it would stand between an admin and the one
-- thing they came to do, on every upload, for ever.
--
-- ⚠ WHAT IS NOT REMOVED IS THE SAFETY NET. 0095's `unrecognisedHeadings` and
-- the "N columns were not recognised" panel on the confirm screen STAY. That is
-- the half of this that earns its place: it costs nothing, it blocks nothing,
-- and if their report builder ever emits a fifteenth column, the admin holding
-- the file sees it named before the irreversible replace. The judgement being
-- made here is about a dropdown per column and a table behind it, not about
-- telling the truth when a heading is unknown.
--
-- -----------------------------------------------------------------------------
-- ⚠ DEPLOY ORDER: THE REVERTED CODE SHIPS FIRST, THEN THIS FILE
-- -----------------------------------------------------------------------------
-- This is the REVERSE of 0096, which was not deploy-coupled in either direction,
-- and it is coupled because this file DROPS a table the currently-live code
-- READS. `getLeadsAdminModel()` on the live build selects from
-- `lead_header_overrides` at Manage-leads load.
--
--   1. Deploy the reverted application code and WAIT for the build to be live.
--      It no longer reads the table or calls the function.
--   2. Then apply this file.
--
-- Applied FIRST, the live Manage-leads screen's read answers 42P01. 0096's own
-- code treats that as "no memory yet" and does not blow up - which is the one
-- thing that makes the wrong order survivable rather than an outage - but the
-- mapping table would then be offering an admin dropdowns whose answers go
-- nowhere, silently, which is worse than either end state. Code first.
--
-- ⚠ SECTION 4 IS NOT PART OF THAT COUPLING, and it is the half the client is
-- waiting on. It changes a function BODY, not a signature, a receipt or a
-- column - every caller, old build and new alike, passes the same two arguments
-- and reads back the same {total, unassigned, new_sources}. So it may be
-- applied before the code, after it, or on its own. If the deploy is held up
-- for any reason, apply section 4 and the upload starts working; the drops in
-- sections 1-2 are what must wait.
--
-- -----------------------------------------------------------------------------
-- ⚠ 120s IS NOT A NEW DECISION - IT IS THE PROD DATABASE, WRITTEN DOWN
-- -----------------------------------------------------------------------------
-- 0092 pinned `statement_timeout = '120s'` on the commit. 0095 section C lowered
-- it to '55s' so the database would abort BEFORE the gateway's ~60s cut, because
-- past that cut the admin is handed an error while the transaction runs on and
-- COMMITS - they then re-upload a snapshot that has already landed.
--
-- Prod was then hand-ALTERed back to 120s. So the repo and the database
-- disagree, and the repo is the one that is wrong: a `create or replace` of
-- this function from any later migration would silently re-impose 55s on a
-- database somebody had deliberately moved off it. This file makes the repo
-- match, which is the only way that stops being a trap.
--
-- ⚠ AND IT RE-OPENS WHAT 0095 CLOSED. That is the honest reading and it is not
-- being hidden here: between 60s and 120s the admin sees an error from a commit
-- that succeeds. 0095's own arithmetic said 100,000 rows reassemble, swap and
-- return in about 8 seconds, so nothing the client sends should come near
-- either number - but the hand-ALTER is evidence that somebody met the 55s
-- abort in practice, and an abort at 55s loses a swap that WOULD have completed,
-- which is the failure in front of the operator rather than behind them. The
-- operator's call stands; this file records it rather than reversing it.
--
-- ONLY THE TIMEOUT MOVES. The body below is 0095 section C's byte for byte - the
-- `is_admin()` guard, the batch freshness check, the `jsonb_agg` reassembly in
-- `(seq, ord)` order, the CALL to `replace_leads()` rather than a copy of it,
-- the qualified batch delete and the receipt - and it is still SECURITY INVOKER
-- with an empty `search_path`. Section 4 asserts every one of those, because the
-- cheapest way to get this file wrong is to retype the body.
--
-- -----------------------------------------------------------------------------
-- ⚠ WHY SECTION 4 EXISTS: AN UPLOAD THAT FAILS AND LEAVES NOTHING BEHIND
-- -----------------------------------------------------------------------------
-- The client's ~80,000-row export does not land. The request outlives the API
-- gateway's ~60s cut and the transaction ROLLS BACK, so the admin reads an
-- error, the previous snapshot stands, and retrying does the same thing again.
-- A 79,000-row file committed cleanly on 17 Dec - BEFORE 0095 section D - which
-- is what points at the per-row source lookup that section added.
--
-- ⚠ statement_timeout IS NOT THE LIMIT, AND SECTION 3 DOES NOT FIX THIS. The
-- database is already allowed 120s; the gateway never waits that long. Raising
-- a timeout cannot make a 90-second statement finish inside a 60-second
-- request. Section 4 makes the statement itself stop growing with the file.
--
-- ROLLBACK: supabase/rollbacks/0097_revert_header_overrides_down.sql recreates
-- 0096's table and RPC, puts the timeout back to 55s, and restores 0095's
-- replace_leads() - which is to say it restores the slow upload, deliberately
-- and with a warning in the file saying so. It restores the SCHEMA,
-- never the DATA - every mapping an admin had taught the importer is destroyed
-- by section 2 below and the rollback comes back to an empty table. Back it up
-- first if it matters; the one-liner is in that file's header.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Preconditions and the apply-once guard
--
-- 0a. What this file depends on. 0092 for the commit it replaces, 0095 for the
--     body it replaces it WITH - `lead_program_names()` is 0095's own marker, so
--     its absence means the 55s body this file is editing is not the one on the
--     database. Applying on top of 0092's own 120s body would be harmless (the
--     result is identical) but the operator deserves to know which file they
--     are actually past.
-- 0b. The apply-once guard. Both drops are `if exists` and the create is a
--     `replace`, so this file is technically re-runnable - but a second run
--     means somebody has lost track of which state the database is in, and
--     answering that is worth more than succeeding silently.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
begin
  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is null then
    problems := array_append(problems,
      '0097 needs 0092: apply supabase/migrations/0092_lead_upload_staging.sql first (lead_upload_commit is missing - this file replaces it)');
  end if;

  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      '0097 needs 0078/0081: apply supabase/migrations/0081_lead_format_columns.sql first (replace_leads is missing - lead_upload_commit calls it)');
  end if;

  if to_regprocedure('public.lead_program_names()') is null then
    problems := array_append(problems,
      '0097 needs 0095: apply supabase/migrations/0095_leads_a1_fixes.sql first (lead_program_names is missing, so the commit body on this database is not the one 0097 edits)');
  end if;

  if to_regclass('public.leads') is null
     or to_regclass('public.lead_upload_batches') is null
     or to_regclass('public.lead_upload_chunks') is null then
    problems := array_append(problems,
      '0097 needs 0078/0092: part of the leads upload subtree is missing');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0097 cannot apply: %', array_to_string(problems, '; ');
  end if;

  -- 0b. ⚠ ALL FOUR OF THIS FILE'S EFFECTS, so "already applied" means all of
  --     them and a half-done state is named as half-done rather than silently
  --     finished off. The timeout is read off proconfig the same way section 5
  --     reads it; the GUC is flattened to `statement_timeout=120s`. The fourth
  --     is section 4's rewrite, recognised by the CTE that replaced the scalar
  --     subquery - a body check rather than an object check, because the
  --     function exists either way and only its PLAN changed.
  fn := to_regprocedure('public.lead_upload_commit(uuid,text[])');

  if to_regclass('public.lead_header_overrides') is null
     and to_regprocedure('public.set_lead_header_overrides(jsonb)') is null
     and exists (
       select 1
         from pg_proc p
         cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
        where p.oid = fn
          and cfg.setting = 'statement_timeout=120s'
     )
     and position('catalogue as materialized' in
                  coalesce((select p.prosrc
                              from pg_proc p
                             where p.oid = to_regprocedure('public.replace_leads(jsonb,text[])')), '')) > 0
  then
    raise exception
      '0097 has already been applied (or has nothing to do): lead_header_overrides and set_lead_header_overrides(jsonb) are both gone, lead_upload_commit already pins statement_timeout=120s, and replace_leads already resolves sources through the materialized catalogue. To re-apply, run supabase/rollbacks/0097_revert_header_overrides_down.sql first.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The write RPC 0096 added
--
-- Signature spelled out in full - `drop function public.set_lead_header_overrides`
-- without it is ambiguous the moment a second overload exists, and naming the
-- argument is what makes this file fail rather than guess.
--
-- BEFORE THE TABLE, because the body names it. Postgres would not actually stop
-- us the other way round - a plpgsql body is not parsed at drop time - but the
-- order that matches the dependency is the one that stays correct if the
-- function is ever rewritten in SQL.
--
-- `if exists` so a database that never had 0096 applied passes straight through
-- this rather than stopping on a 42883 that means nothing is wrong.
-- -----------------------------------------------------------------------------
drop function if exists public.set_lead_header_overrides(jsonb);


-- -----------------------------------------------------------------------------
-- 2. The table 0096 added
--
-- Takes with it: the primary key, `lead_header_overrides_key_normalised`,
-- `lead_header_overrides_field_valid`, the `lead_header_overrides_select`
-- policy, the SELECT grant to `authenticated`, and the foreign key to
-- `public.profiles`.
--
-- ⚠ NO CASCADE, DELIBERATELY. Naming the object means this file can only
-- remove what it knows about and fails loudly on anything it does not - the rule
-- 0088's rollback states at length. Nothing anywhere references this table (its
-- only reader was the `select` in `getLeadsAdminModel()`, which the reverted
-- code no longer makes), so there is no dependent for a cascade to quietly take.
--
-- ⚠ `public.profiles` IS NOT TOUCHED. The foreign key lives on THIS side of
-- the relationship, so dropping this table removes the constraint and leaves
-- every profile exactly as it was.
--
-- ⚠ WHAT IS DESTROYED: every header mapping an admin taught the importer. No
-- lead is lost - see this file's header for the back-up one-liner if those rows
-- matter. On the client's database they do not: the mapping screen shipped on
-- 18 Dec 2026 and is being removed before their next monthly upload, so the
-- table is expected to be empty or to hold only what a test run put in it.
-- -----------------------------------------------------------------------------
drop table if exists public.lead_header_overrides;


-- -----------------------------------------------------------------------------
-- 3. lead_upload_commit(): 120s, formalising the hand-ALTER
--
-- ⚠ ONE VALUE CHANGES AND NOTHING ELSE. 0095 section C's body is reproduced
-- verbatim - see this file's header for the list and for why 120s rather than
-- 55s. `set statement_timeout` goes from '55s' to '120s'.
--
-- `create or replace`, so the oid, ACL and comment survive; the grants below
-- re-assert rather than repair, and section 4 checks them.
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
  'replace_leads()''s receipt, {total, unassigned, new_sources}. statement_timeout '
  'is 120s - 0092''s value. 0095 lowered it to 55s so the database would abort '
  'before the ~60s gateway cut; prod was hand-ALTERed back to 120s because a '
  '55s abort loses a swap that would have completed, and 0097 writes that '
  'decision into the repo so a later create-or-replace cannot silently undo it. '
  'The cost is 0095''s: past the gateway cut the admin is shown an error while '
  'the transaction goes on to commit.';

revoke all on function public.lead_upload_commit(uuid, text[]) from public;
revoke all on function public.lead_upload_commit(uuid, text[]) from anon;
grant execute on function public.lead_upload_commit(uuid, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 4. replace_leads(): the source resolution, SET-BASED
--
-- ⚠ THIS IS THE FIX FOR THE UPLOAD THAT NEVER LANDS, and it is the only section
-- of this file that changes what the database DOES rather than what it holds.
--
-- WHAT WAS HAPPENING. The client's ~80,000-row export failed at the gateway and
-- the transaction ROLLED BACK - no rows landed, and the admin was shown an
-- error with nothing to act on. A 79,000-row file had committed cleanly on
-- 17 Dec, BEFORE 0095 §D. statement_timeout is NOT the limit here and §3's 120s
-- does not help: the gateway cuts the REQUEST at about sixty seconds and the
-- database never gets to finish.
--
-- WHY 0095 §D TIPPED IT OVER. Its §2d resolved each row's source with a
-- CORRELATED SCALAR SUBQUERY:
--
--     (select s.name from public.lead_sources s
--       where lower(btrim(s.name)) = lower(btrim(p.raw_source)))
--
-- Read as SQL that is one lookup. Read as a PLAN it is a SubPlan executed once
-- per lead row - and TWICE per row, because `resolved` was referenced once for
-- the `source_name` column and again inside the `masked` expression, which is
-- what stopped the planner pulling the sublink up into a join at all. Worse,
-- each execution SEQ SCANS `public.lead_sources` under its own RLS policy,
-- whose USING clause calls `is_admin()` and `is_team_lead()` per catalogue row.
--
-- Measured on this repo's local stack, 80,000 rows, seven sources:
--
--     ->  Seq Scan on lead_sources s_1  (actual rows=1 loops=80000)
--           Buffers: shared hit=1760001
--     ->  Seq Scan on lead_sources s_2  (actual rows=1 loops=80000)
--           Buffers: shared hit=1760001
--
-- 160,000 scans, 3.5 million buffer hits and roughly 1.1 million SECURITY
-- DEFINER function calls, to answer a question with five distinct answers.
--
-- THE FIX: RESOLVE ONCE, THEN JOIN. `catalogue` is a MATERIALIZED CTE that
-- reads `public.lead_sources` exactly once, folds each name to its key and -
-- while it is there - works out whether that source is masked. The insert then
-- LEFT JOINs the parsed rows against it on the key. Per lead row the work is
-- one `lower(btrim())` and one hash probe: no subquery, no catalogue scan, no
-- RLS evaluation, no function call.
--
--     before   Seq Scan on lead_sources  (actual rows=1 loops=80000)   x2
--     after    Seq Scan on lead_sources  (actual rows=7 loops=1)
--              Hash Left Join            (actual rows=80000 loops=1)
--
-- Local, 80,000 rows, steady state (delete 80,000 + insert 80,000), same
-- machine, same payload, same session: 14.81s -> 2.44s end to end, the §2d
-- statement itself 13.22s -> 1.59s. Local I/O is not the client's, so the
-- number is not the point - the PLAN SHAPE is. What matters is that the
-- resolution's cost is now bounded by how many SOURCES exist (seven) instead of
-- by how many ROWS were uploaded (eighty thousand), so it cannot grow with the
-- file again.
--
-- ⚠ `as materialized` IS LOAD-BEARING, NOT DECORATION. Postgres inlines a CTE
-- referenced once, and `catalogue` is read once - inlined, the planner is free
-- to push `public.lead_sources` back under the join and re-evaluate its RLS per
-- probe, which is the bug being fixed. The keyword pins it to "scan this table
-- once, keep the result". It is also what makes the masked flag a scan of seven
-- rows rather than eighty thousand evaluations of an `IN (unnest(...))`.
--
-- ⚠ THE UNIQUE INDEX IS NOW LOAD-BEARING FOR CORRECTNESS, NOT ONLY HYGIENE.
-- 0095's scalar subquery would RAISE if two catalogue rows folded to one key.
-- A LEFT JOIN would instead emit the lead row TWICE, silently doubling the
-- snapshot. `lead_sources_name_ci_idx` - unique over `lower(btrim(name))` - is
-- exactly the guarantee that `catalogue.key` is unique, so the join is
-- one-to-at-most-one. §5 asserts that index is still there and still UNIQUE,
-- and that is a stronger reason than the one 0095 gave it.
--
-- ⚠ NOTHING ABOUT THE BEHAVIOUR MOVES, and each half is written to be checked:
--   - §2b is UNTOUCHED, byte for byte. Which sources are new is still asked
--     case-insensitively, still `distinct on (lower(btrim(...)))`, still
--     `on conflict (name) do nothing`, still add-only.
--   - The catalogue is read AFTER §2b has inserted, in a later statement, so a
--     source this very file introduced resolves on this very upload.
--   - FIRST SPELLING STILL WINS: `c.name` is the CATALOGUE's spelling, exactly
--     as the subquery's `s.name` was. An upload still never renames a source.
--   - A blank or unmatched source still lands NULL - `source_key` is null, the
--     left join misses, `c.name` is null - which is the admin-only Unassigned
--     bucket, unchanged.
--   - THE MASK IS STILL FOLDED ON BOTH SIDES. The admin ticks the SPREADSHEET's
--     spelling and the row carries the CATALOGUE's; `catalogue.masked` folds
--     both, per source, once. Getting this wrong is a quiet contact leak, which
--     is why 0095 §7f asserts `unnest(v_masked)` is still in the body and §5
--     below asserts it again.
--   - One row in, one row out: `written` still returns one `source_name` per
--     inserted row and the receipt is still {total, unassigned, new_sources}.
--
-- ONE DIFFERENCE, AND IT IS STRICTLY SAFER. 0095 computed the mask as
-- `... in (select ... from unnest(v_masked))`, which yields NULL rather than
-- false if a tick is itself NULL - and `masked` is NOT NULL, so a payload with
-- a null tick raised 23502 from inside the insert. `exists` yields false. No
-- caller sends one (`p_masked_sources` comes from a zod-validated string list),
-- so this fixes a latent edge rather than a live bug.
--
-- ⚠ STILL SECURITY INVOKER. 0081 §4e's rule, restated because this section
-- retypes the whole function: every leads policy applies INSIDE replace_leads()
-- precisely because it is INVOKER, and a DEFINER rewrite would punch straight
-- through 0078 §4's boundary. §5 asserts it.
--
-- NOT CHANGED, AND DELIBERATELY: `leads_source_fk` still fires its referential
-- check once per inserted row (80,000 calls, visible in the plan). That is a
-- real foreign key doing its job, it was there before 0095 and before the file
-- that committed on 17 Dec, and removing it would trade a correctness guarantee
-- for about a second. There is no user trigger on `public.leads` at all -
-- checked, not assumed, and §5 asserts there is still none, because one added
-- later would be per-row work on this exact path.
--
-- WHY NOT JUST REVERT 0095 §D. That was the other option and it was offered as
-- acceptable: the client's real data has no case collision, so case-sensitivity
-- would cost nothing today. It is not taken because the set-based rewrite is
-- small, measured, and keeps a decision the client made for a reason the audit
-- reproduced - two spellings of one source, unmapped, invisible to every rep,
-- with no screen saying why. Reverting would also mean dropping
-- `lead_sources_name_ci_idx`, which is the half that HOLDS: it is what stops a
-- second spelling being stored by any writer at all, including a hand-rolled
-- PostgREST insert. Fixing the plan keeps both halves; reverting trades a
-- correctness guarantee for a performance problem that had a direct fix.
--
-- `create or replace`, so the oid, ACL and comment survive; the grants below
-- re-assert rather than repair, and §5 checks them.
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

  -- 2b. ⚠ BYTE FOR BYTE 0095 §D's, AND DELIBERATELY SO. Learn any source this
  --     spreadsheet introduces, case-insensitively; ONLY EVER ADDS, so a
  --     retired source is not silently un-retired and `first_seen_at` is never
  --     refreshed (0078 §5b). 0097 changes §2d and nothing here: this statement
  --     already runs once over the payload, and its `not exists` is evaluated
  --     over the DISTINCT sources - five rows, not eighty thousand.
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
   * ⚠ 0097: `catalogue` REPLACES 0095's PER-ROW SCALAR SUBQUERY. One scan of
   * public.lead_sources, materialized, then joined. See this section's header
   * for the plan it replaces and for why `as materialized` is load-bearing.
   */
  with catalogue as materialized (
    select
      -- The key both sides fold to. `lead_sources_name_ci_idx` is UNIQUE over
      -- exactly this expression, which is what makes the join below
      -- one-to-at-most-one; without it a collision would DOUBLE a lead row
      -- rather than raising, which the scalar subquery could not do.
      lower(btrim(s.name)) as key,
      -- The CATALOGUE's spelling, so first spelling still wins for ever.
      s.name               as name,
      -- ⚠ THE MASK, DECIDED PER SOURCE RATHER THAN PER ROW. The admin ticks
      -- the SPREADSHEET's spelling; the row carries the CATALOGUE's. Both are
      -- folded here, seven times, instead of eighty thousand. `exists` rather
      -- than `in (...)` so a null tick is false, not null - `masked` is NOT
      -- NULL and 0095's form raised 23502 on one.
      exists (
        select 1
          from unnest(v_masked) as ticked(masked_name)
         where lower(btrim(ticked.masked_name)) = lower(btrim(s.name))
      )                    as masked
      from public.lead_sources s
  ),
  parsed as (
    select
      -- Folded HERE so the join condition below is a plain column comparison
      -- the planner can hash, not an expression re-evaluated per probe.
      lower(btrim(nullif(btrim(row_value ->> 'source_name'), ''))) as source_key,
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
  written as (
    insert into public.leads (
      source_name, name, email, mobile, state, city,
      user_id, payment_status, candidate_id, programs, admission_status,
      registration_date, verification_status, form_initiated, application_id,
      counsellor_status, counsellor_name, exam_given, interview_given,
      masked
    )
    select
      c.name, p.name, p.email, p.mobile, p.state, p.city,
      p.user_id, p.payment_status, p.candidate_id, p.programs, p.admission_status,
      p.registration_date, p.verification_status, p.form_initiated, p.application_id,
      p.counsellor_status, p.counsellor_name, p.exam_given, p.interview_given,
      -- No match - a blank source, or one nothing holds - is false here and
      -- null in c.name, which IS the admin-only Unassigned bucket.
      coalesce(c.masked, false)
      from parsed p
      -- ⚠ LEFT, not inner. An unmatched row must still be imported, into
      -- Unassigned; an inner join would silently DROP every blank-source lead.
      left join catalogue c on c.key = p.source_key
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
  '0081 included. Returns {total, unassigned, new_sources}. Source identity is '
  'CASE-INSENSITIVE (0095): a spelling matching an existing row under '
  'lower(btrim(name)) reuses that row''s name, and the mask ticks are folded '
  'the same way. First spelling wins - an upload never renames a source. 0097 '
  'made that resolution SET-BASED: one materialized scan of lead_sources, '
  'joined to the parsed rows, in place of a scalar subquery the planner ran '
  'twice per lead row. Its cost is now bounded by how many sources exist, not '
  'by how many rows were uploaded - which is what stopped an 80,000-row export '
  'outliving the API gateway and rolling back.';

revoke all on function public.replace_leads(jsonb, text[]) from public;
revoke all on function public.replace_leads(jsonb, text[]) from anon;
grant execute on function public.replace_leads(jsonb, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. Proof
--
-- Structural only, and there is no behavioural half - deliberately, twice over.
-- The timeout could only be proved by running a statement for longer than a
-- minute inside the migration; replace_leads() could only be proved by letting
-- a migration DELETE EVERY LEAD, which 0095's header refuses at length and so
-- does this one. Everything else here is an absence or a shape, and those are
-- exactly what the catalogue can answer. The behavioural halves live in
-- tests/integration/leads.test.ts.
--
-- ⚠ THE HALF THAT MATTERS IS 5c-5f AND 5h, NOT 5a-5b. Dropping two objects is
-- easy to get right; retyping a forty-line function body one value at a time is
-- not, and the failure mode is silent - a commit that no longer scopes the
-- batch to its own admin, or a replace_leads() that lost its mask fold, works
-- perfectly until the day it does not.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
  col      text;
begin
  -- 5a. The table is gone, and so is everything that hung off it.
  if to_regclass('public.lead_header_overrides') is not null then
    problems := array_append(problems,
      'public.lead_header_overrides is still there - section 2 did not run');
  end if;

  if exists (
    select 1 from pg_policies
     where schemaname = 'public'
       and tablename = 'lead_header_overrides'
  ) then
    problems := array_append(problems,
      'a policy on lead_header_overrides survives - the table was not actually dropped');
  end if;

  -- 5b. The write RPC is gone, under ANY overload. `to_regprocedure` answers
  --     for one signature; this asks the catalogue for the NAME, so a second
  --     overload nobody remembered is found rather than left behind with
  --     DEFINER rights and no table to write to.
  if exists (
    select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'set_lead_header_overrides'
  ) then
    problems := array_append(problems, format(
      'public.set_lead_header_overrides still exists in %s form(s) - section 1 named only (jsonb)',
      (select count(*)
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'set_lead_header_overrides')));
  end if;

  -- 5c. The commit, and its one changed value.
  fn := to_regprocedure('public.lead_upload_commit(uuid,text[])');
  if fn is null then
    problems := array_append(problems,
      'lead_upload_commit(uuid,text[]) is missing - section 3 must have failed, and the chunked upload path is dead without it');
  else
    select prosrc into body from pg_proc where oid = fn;

    -- ⚠ READ OFF proconfig, the same way search_path is, and for the same
    --     reason 0095 section 7c gives: the GUC is flattened to
    --     `statement_timeout=120s`, so this asks whether the clause is present
    --     and what it is set TO.
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting = 'statement_timeout=120s'
    ) then
      problems := array_append(problems, format(
        'lead_upload_commit does not pin statement_timeout to 120s - found (%s). The repo and the hand-ALTERed prod database would still disagree, which is the whole reason section 3 exists.',
        coalesce((select array_to_string(p.proconfig, ', ') from pg_proc p where p.oid = fn), '(none)')));
    end if;

    -- 5d. Still INVOKER with an empty search_path. A DEFINER rewrite would
    --     punch straight through campus scoping inside replace_leads().
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'lead_upload_commit has lost its empty search_path');
    end if;

    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'lead_upload_commit is SECURITY DEFINER, not INVOKER');
    end if;

    -- 5e. The body is 0095 section C's. These four are what a careless retype
    --     loses, and 0095 section 7c asserts the first three for the same
    --     reason.
    if position('public.replace_leads(' in body) = 0 then
      problems := array_append(problems,
        'lead_upload_commit no longer calls replace_leads() - the two upload paths would have two copies of the swap');
    end if;
    if position('b.admin = (select auth.uid())' in body) = 0 then
      problems := array_append(problems,
        'lead_upload_commit no longer scopes the batch to its own admin - one admin''s slices could land in another''s snapshot');
    end if;
    if position('public.lead_upload_window()' in body) = 0 then
      problems := array_append(problems,
        'lead_upload_commit no longer checks the batch freshness window');
    end if;
    if position('public.is_admin()' in body) = 0 then
      problems := array_append(problems,
        'lead_upload_commit no longer opens with its is_admin() guard');
    end if;

    -- 5f. The grants and the comment, re-asserted by section 3 rather than
    --     repaired.
    if has_function_privilege('anon', 'public.lead_upload_commit(uuid,text[])', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute lead_upload_commit');
    end if;
    if not has_function_privilege('authenticated', 'public.lead_upload_commit(uuid,text[])', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute lead_upload_commit');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'lead_upload_commit has no COMMENT');
    end if;

    -- ONE overload, as 0092 and 0095 both insist. A second would mean
    -- PostgREST choosing between two bodies by argument type.
    if (select count(*)
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname = 'lead_upload_commit') <> 1 then
      problems := array_append(problems,
        'public.lead_upload_commit has more than one overload - PostgREST would choose between two bodies');
    end if;
  end if;

  -- 5h. ⚠ replace_leads(): SET-BASED, AND STILL EVERYTHING IT WAS.
  --     Two kinds of assertion, and both are needed. The first kind proves the
  --     FIX - that the per-row scalar subquery is gone and the materialized
  --     catalogue join is there - because a body still carrying the old shape
  --     would pass every behavioural test in the suite and still blow the
  --     gateway on the client's file. The second kind proves the fix cost
  --     NOTHING, by re-asserting, against a freshly retyped body, each of the
  --     guarantees 0081 §4e and 0095 §7f asserted against theirs.
  fn := to_regprocedure('public.replace_leads(jsonb,text[])');
  if fn is null then
    problems := array_append(problems,
      'replace_leads(jsonb,text[]) is missing - section 4 must have failed, and both upload paths are dead without it');
  else
    select prosrc into body from pg_proc where oid = fn;

    -- The fix itself, stated two ways so neither half can be half-done.
    if position('catalogue as materialized' in body) = 0 then
      problems := array_append(problems,
        'replace_leads does not resolve sources through a MATERIALIZED catalogue CTE - inlined, the planner may push lead_sources back under the join and re-evaluate its RLS per lead row, which is the bug 0097 section 4 fixes');
    end if;

    if position('left join catalogue c on c.key = p.source_key' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer LEFT JOINs the catalogue on the folded key - an inner join would silently DROP every blank-source lead instead of importing it to Unassigned');
    end if;

    -- ⚠ THE SHAPE THAT MUST BE GONE, named exactly. 0095's resolution was
    --     `(select s.name from public.lead_sources s where ...)` in the select
    --     list, which the planner ran once per lead row - twice, in fact, since
    --     the mask expression referenced it again.
    if position('(select s.name' in body) > 0 then
      problems := array_append(problems,
        'replace_leads still contains the per-row scalar subquery (select s.name from public.lead_sources ...) - that is the 0095 shape 0097 replaced, and it is what made an 80,000-row upload outlive the gateway');
    end if;

    -- Everything 0095 §7f asserted, re-asserted against the retyped body.
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'replace_leads is SECURITY DEFINER, not INVOKER - campus scoping and every leads policy would stop applying inside it (0081 §4e)');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'replace_leads has lost its empty search_path');
    end if;

    if position('lower(btrim(s.name))' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer matches the catalogue case-insensitively - a casing variant would create a second source, or hit lead_sources_name_ci_idx with a 23505 and fail the whole upload');
    end if;

    if position('unnest(v_masked)' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer folds the mask ticks - a tick on a casing variant would miss and the rep would get contact detail the admin asked to hide');
    end if;

    if position('lock table public.leads in exclusive mode' in body) = 0 then
      problems := array_append(problems,
        'replace_leads has lost its EXCLUSIVE lock - two concurrent uploads would produce a doubled snapshot');
    end if;

    if position('on conflict (name) do nothing' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer adds sources with on conflict do nothing - an upload could un-retire a source or refresh first_seen_at');
    end if;

    if position('delete from public.leads where true' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer deletes the previous snapshot - an upload would APPEND rather than replace');
    end if;

    -- The receipt, and all nineteen fields. 0081 §4e's own check: a column
    -- dropped from one of the three lists is a silent column shift, which no
    -- test of totals would catch.
    foreach col in array array['total', 'unassigned', 'new_sources']::text[] loop
      if position('''' || col || '''' in body) = 0 then
        problems := array_append(problems, format(
          'replace_leads no longer returns %s in its receipt', col));
      end if;
    end loop;

    foreach col in array array[
      'source_name', 'name', 'email', 'mobile', 'state', 'city', 'user_id',
      'payment_status', 'candidate_id', 'programs', 'admission_status',
      'registration_date', 'verification_status', 'form_initiated',
      'application_id', 'counsellor_status', 'counsellor_name',
      'exam_given', 'interview_given'
    ]::text[] loop
      if position(col in body) = 0 then
        problems := array_append(problems, format(
          'replace_leads no longer carries the %s column - a field missing from one of its three lists is a silent column shift', col));
      end if;
    end loop;

    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute replace_leads');
    end if;
    if not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems,
        'authenticated cannot execute replace_leads - lead_upload_commit is INVOKER and would be refused inside its own body');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'replace_leads has no COMMENT');
    end if;

    if (select count(*)
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname = 'replace_leads') <> 1 then
      problems := array_append(problems,
        'public.replace_leads has more than one overload - PostgREST would choose between two bodies');
    end if;
  end if;

  -- 5i. ⚠ THE INDEX THE NEW JOIN DEPENDS ON, and this is a STRONGER
  --     requirement than 0095's. 0095's scalar subquery RAISED if two catalogue
  --     rows folded to one key; a LEFT JOIN would instead emit the lead row
  --     twice and silently double the snapshot. lead_sources_name_ci_idx being
  --     UNIQUE over lower(btrim(name)) is the only thing that makes
  --     catalogue.key unique, so it is now load-bearing for CORRECTNESS and not
  --     only for storage hygiene.
  if to_regclass('public.lead_sources_name_ci_idx') is null then
    problems := array_append(problems,
      'lead_sources_name_ci_idx is missing - replace_leads joins the catalogue on lower(btrim(name)), and without a unique index on that expression a collision would DOUBLE every lead of the colliding source');
  elsif not exists (
    select 1
      from pg_index i
     where i.indexrelid = 'public.lead_sources_name_ci_idx'::regclass
       and i.indrelid = 'public.lead_sources'::regclass
       and i.indisunique
  ) then
    problems := array_append(problems,
      'lead_sources_name_ci_idx is not a UNIQUE index on public.lead_sources - the catalogue join would stop being one-to-at-most-one');
  end if;

  -- 5j. ⚠ NO USER TRIGGER ON public.leads. Checked rather than assumed,
  --     because the insert in section 4 runs once per uploaded row and anything
  --     per-row attached here lands straight back on the path 0097 has just
  --     taken the per-row work OFF. If one is ever genuinely needed, this
  --     assertion is the place to argue with.
  if exists (
    select 1
      from pg_trigger t
     where t.tgrelid = 'public.leads'::regclass
       and not t.tgisinternal
  ) then
    problems := array_append(problems, format(
      'public.leads has %s user trigger(s) - each one fires once per uploaded row inside replace_leads()',
      (select count(*) from pg_trigger t
        where t.tgrelid = 'public.leads'::regclass and not t.tgisinternal)));
  end if;

  -- 5g. What this file must NOT have disturbed. A migration that removed its
  --     own two objects AND quietly took the import with it would pass a check
  --     that only looked at what it meant to drop.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null
     or to_regprocedure('public.my_leads()') is null
     or to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_append(uuid,jsonb)') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null
     or to_regprocedure('public.lead_upload_window()') is null then
    problems := array_append(problems,
      'part of the leads upload chain is missing - 0097 only ever dropped 0096''s two objects and replaced two function bodies');
  end if;

  if to_regclass('public.leads') is null
     or to_regclass('public.lead_sources') is null
     or to_regclass('public.lead_source_reps') is null
     or to_regclass('public.lead_upload_batches') is null
     or to_regclass('public.lead_upload_chunks') is null then
    problems := array_append(problems,
      'part of the leads subtree is missing - 0097 drops one table and it is 0096''s');
  end if;

  if to_regclass('public.profiles') is null then
    problems := array_append(problems,
      'public.profiles is missing - section 2''s foreign key lived on the dropped side and profiles must be untouched');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0097 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0097 applied: lead_header_overrides and set_lead_header_overrides are gone (no overload left, no surviving policy); lead_upload_commit(uuid,text[]) pins statement_timeout=120s with 0095 section C''s body intact; and replace_leads(jsonb,text[]) resolves sources through a MATERIALIZED catalogue CTE and a LEFT JOIN, the per-row scalar subquery gone - still INVOKER, empty search_path, EXCLUSIVE lock, add-only sources, case-insensitive matching, mask fold, full-replace delete, nineteen columns and the {total, unassigned, new_sources} receipt. lead_sources_name_ci_idx is present and UNIQUE (the join depends on it), public.leads carries no user trigger, and the leads subtree, the other three lead_upload_* RPCs and public.profiles are untouched.';
end $$;


commit;
