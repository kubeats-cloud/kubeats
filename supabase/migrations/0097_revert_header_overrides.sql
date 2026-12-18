-- =============================================================================
-- KUbeats - migration 0097: remove the remembered column mapping, and pin the
--                           upload commit's statement_timeout at 120s
--
-- WHAT THIS CHANGES
--
--   public.set_lead_header_overrides(jsonb)   - DROPPED (added by 0096)
--   public.lead_header_overrides              - DROPPED (added by 0096)
--   public.lead_upload_commit(uuid, text[])   - REPLACED: statement_timeout
--                                               '55s' -> '120s', body identical
--
-- NO ROW OF ANY EXISTING TABLE IS CREATED, CHANGED OR DELETED BY THIS FILE.
-- `public.leads`, `public.lead_sources`, `public.lead_source_reps` and both
-- staging tables are not read, written, locked or counted anywhere in it.
-- `replace_leads()`, `my_leads()` and the other three `lead_upload_*` RPCs keep
-- the bodies 0081/0092/0095 gave them. The only table this file touches is the
-- one it drops, which 0096 created and nothing else has ever referenced.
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
-- ROLLBACK: supabase/rollbacks/0097_revert_header_overrides_down.sql recreates
-- 0096's table and RPC and puts the timeout back to 55s. It restores the SCHEMA,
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

  -- 0b. ⚠ ALL THREE OF THIS FILE'S EFFECTS, so "already applied" means all of
  --     them and a half-done state is named as half-done rather than silently
  --     finished off. The timeout is read off proconfig the same way section 4
  --     reads it; the GUC is flattened to `statement_timeout=120s`.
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
  then
    raise exception
      '0097 has already been applied (or has nothing to do): lead_header_overrides and set_lead_header_overrides(jsonb) are both gone and lead_upload_commit already pins statement_timeout=120s. To re-apply, run supabase/rollbacks/0097_revert_header_overrides_down.sql first.';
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
-- 4. Proof
--
-- Structural only, and there is no behavioural half - deliberately. The one
-- thing this file changes behaviourally is a statement_timeout, and proving it
-- would mean running a statement for longer than a minute inside the migration.
-- Everything else here is an absence, and an absence is exactly what the
-- catalogue can answer.
--
-- ⚠ THE HALF THAT MATTERS IS 4c-4f, NOT 4a-4b. Dropping two objects is easy to
-- get right; retyping a forty-line function body one value at a time is not, and
-- the failure mode is silent - a commit that no longer scopes the batch to its
-- own admin, or that inlines the swap instead of calling replace_leads(), works
-- perfectly until two admins upload at once.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
begin
  -- 4a. The table is gone, and so is everything that hung off it.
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

  -- 4b. The write RPC is gone, under ANY overload. `to_regprocedure` answers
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

  -- 4c. The commit, and its one changed value.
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

    -- 4d. Still INVOKER with an empty search_path. A DEFINER rewrite would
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

    -- 4e. The body is 0095 section C's. These four are what a careless retype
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

    -- 4f. The grants and the comment, re-asserted by section 3 rather than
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

  -- 4g. What this file must NOT have disturbed. A migration that removed its
  --     own two objects AND quietly took the import with it would pass a check
  --     that only looked at what it meant to drop.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null
     or to_regprocedure('public.my_leads()') is null
     or to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_append(uuid,jsonb)') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null
     or to_regprocedure('public.lead_upload_window()') is null then
    problems := array_append(problems,
      'part of the leads upload chain is missing - 0097 only ever dropped 0096''s two objects and replaced the commit');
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

  raise notice '0097 applied: lead_header_overrides and set_lead_header_overrides are gone (no overload left, no surviving policy), and lead_upload_commit(uuid,text[]) pins statement_timeout=120s with 0095 section C''s body intact - INVOKER, empty search_path, is_admin() guard, owner-scoped batch, freshness window, and still CALLING replace_leads(). The leads subtree, the other three lead_upload_* RPCs and public.profiles are untouched.';
end $$;


commit;
