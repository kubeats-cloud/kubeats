-- =============================================================================
-- KUbeats - migration 0095: the Leads module's A1 fixes
--
-- Six INDEPENDENT changes, from the read-only Leads audit against f07d93a. Each
-- has its own section, its own asserts in §7 and its own paragraph in the
-- rollback. None of them depends on another: A-C, E and F can stand with D
-- rolled back, and D can stand with any of the rest rolled back.
--
-- WHAT THIS CHANGES
--
--   A  public.my_leads()                      - two WHERE conditions, no new column
--   B  public.set_source_reps(text, uuid[])   - NEW
--   C  public.lead_upload_commit(uuid,text[]) - statement_timeout 120s -> 55s
--   D  public.replace_leads(jsonb,text[])     - case-insensitive source identity
--      public.lead_sources_name_ci_idx        - NEW unique index
--   E  public.lead_program_names()            - NEW
--   F  public.leads_report()                  - two literals become two pairs
--
-- NO ROW OF DATA IS CREATED, CHANGED OR DELETED BY THIS FILE. Five function
-- definitions, one new function, one index, their grants and their comments.
-- The only DML anywhere in it is inside `set_source_reps()`'s body, which is
-- qualified (`where source_name = p_source`) and so is legal under
-- `safeupdate`; §7h asserts that it is still qualified, because an unqualified
-- delete there would empty the whole mapping table on the first Save Reps.
--
-- ⚠ THE OUT SHAPE OF EVERY EXISTING FUNCTION IS UNCHANGED. `my_leads()` keeps
-- its twenty columns, `leads_report()` its eight, `replace_leads()` its
-- {total, unassigned, new_sources} receipt. That is what lets the app ship
-- either side of this file: §7 asserts each shape by `proargnames` rather than
-- by reading the body, which is the check 0081 §4c explains cannot be fooled by
-- a mis-ordered select.
--
-- -----------------------------------------------------------------------------
-- APPLY-ONCE, AND WHAT MAKES IT SO
-- -----------------------------------------------------------------------------
-- Five of the six changes are `create or replace` and are idempotent by nature.
-- D's unique index is not: a second run would stop on a raw 42P07 naming a
-- relation, which tells an operator nothing about which migration they just ran
-- twice. So §0 asks the question directly and refuses with a sentence, the way
-- 0082 §1c does - and it asks about ALL THREE new objects, so a partially
-- applied 0095 is reported as partial rather than as "already done".
--
-- -----------------------------------------------------------------------------
-- ⚠ §D IS THE DELICATE ONE, AND ITS PROOF IS DELIBERATELY STRUCTURAL
-- -----------------------------------------------------------------------------
-- The behavioural half of D's proof - "a casing variant of an existing mapped
-- source resolves to that source and creates no new catalogue row" - CANNOT be
-- run inside this migration, and that is not a shortcut:
--
--   1. `replace_leads()` DELETES EVERY LEAD. A sample run inside the migration
--      would destroy the client's current snapshot. A subtransaction rolled
--      back by a raise would undo it, but writing a path that deletes hundreds
--      of live rows and relies on an exception to put them back is not a proof,
--      it is a hazard with a proof-shaped comment over it.
--   2. It could not run anyway. `replace_leads()`'s first statement is
--      `if not public.is_admin()`, which reads `auth.uid()`; during a migration
--      that is NULL, so the call raises 'Only an admin can replace the leads
--      list.' before it reaches anything worth proving.
--
-- So §7f asserts what a migration CAN honestly assert: that the resolution is
-- case-insensitive IN THE BODY, that the index exists and is UNIQUE over
-- `lower(btrim(name))`, and that every `leads.source_name` and every
-- `lead_source_reps.source_name` still points at a catalogue row. The
-- behavioural proof lives in `tests/integration/leads.test.ts`, which can sign
-- in as a real admin and can afford to replace a snapshot.
--
-- ⚠ AND §0c REFUSES TO AUTO-MERGE. If two catalogue rows already collide under
-- `lower(btrim(name))` - which is exactly what the audit reproduced, "Shiksha"
-- and "shiksha" arriving from one spreadsheet - this file FAILS and lists them.
-- Merging them would mean choosing which name survives, repointing one row's
-- leads and mappings onto the other, and silently discarding whichever
-- `lead_source_reps` rows then duplicated. Every one of those is a decision
-- about who sees which leads, and none of them is a migration's to make.
--
-- -----------------------------------------------------------------------------
-- WHY EACH ONE
-- -----------------------------------------------------------------------------
-- A. RETIRE WAS A LABEL. `is_active` was read nowhere but the admin screen's
--    badge, so an admin who retired a source - and was told "Retired “X”." -
--    had changed nothing a rep could see: `my_leads()` kept handing them that
--    source's leads for ever. The client has settled it: Retire HIDES.
--    The role check beside it closes the other half of the same clause. A
--    non-rep mapped into `lead_source_reps` received full contact detail from
--    `my_leads()` - reproduced in the audit against a team lead - and the only
--    thing standing in the way was the picker offering reps alone. The
--    requirement that a supervisor sees aggregates and never a person's number
--    is now stated where it is enforced instead of where it is rendered.
--
-- B. SAVE REPS WAS TWO REQUESTS. `setSourceReps()` did a DELETE and then an
--    INSERT as two separate PostgREST calls, so a failure between them left the
--    source mapped to NOBODY - its leads invisible to every rep - while the
--    admin read "We could not update that source's reps." and reasonably took
--    that to mean nothing had changed. CLAUDE.md's rule is that a write
--    touching more than one table goes through a Postgres function so it is one
--    transaction; this touches one table twice, which fails the same way.
--
-- C. THE COMMIT COULD OUTLIVE THE GATEWAY. `statement_timeout` was 120s against
--    a gateway that cuts a request at about 60s, so between the two the admin
--    saw a failure WHILE THE TRANSACTION WENT ON TO COMMIT - and would then
--    re-upload a snapshot that had already landed. 55s makes the database abort
--    first, so the error the admin reads is true. It is not a performance fix:
--    100,000 rows commit in about 8 seconds, and nothing the client sends is
--    near either number.
--
-- D. "Shiksha" AND "shiksha" WERE TWO SOURCES. A case-variant SOU in one
--    spreadsheet created a second catalogue row, unmapped, whose leads no rep
--    could see - and no screen said why. The client has settled it: source
--    identity is CASE-INSENSITIVE.
--
-- E. THE PROGRAMME SUGGESTIONS WERE TRUNCATED. `listLeadProgramNames()` read
--    `select programs from leads` straight, and PostgREST silently caps a
--    response at 1,000 rows - so on a large snapshot a programme used only
--    beyond row 1,000 vanished from the picker AND an uploaded target naming it
--    was flagged "appears in no lead". That is precisely the silent
--    zero-achievement failure 0084's header built the suggestions to prevent,
--    re-created by the cap. This is the same fix 0092 made for the admin counts
--    with `lead_source_counts()`: group in the database, return few rows.
--
-- F. INSURANCE ONLY. The client's real export is confirmed to say "Payment
--    Approved"/"Payment Pending", and those stay FIRST in each array. The
--    second spelling is there because the repo's own realistic generator wrote
--    "Approved" and nobody could tell from the code which was right; if Meritto
--    ever shortens the label, the count bends instead of silently dropping to
--    zero. `admission` and `verified` are untouched - one value each, named by
--    the client, and 0082 §4e's assertion that neither reads `payment_status`
--    still has to pass.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Preconditions
--
-- 0a. The migrations this one rewrites must be in. Each is named with the file
--     to apply, because "function does not exist" is not an instruction.
-- 0b. The apply-once guard, which has to come before anything is created.
-- 0c. The case-insensitive collision check, which has to run BEFORE anything is
--     created too: the index in §4 would fail on it with a 23505 naming a key
--     value, and by then five other sections have already been replaced inside
--     this transaction. Asked first, the whole file is a no-op and the operator
--     is told which names to reconcile.
-- -----------------------------------------------------------------------------
do $$
declare
  problems  text[] := '{}';
  colliding text;
begin
  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems,
      '0095 needs 0081: apply supabase/migrations/0081_lead_format_columns.sql first (my_leads is missing)');
  end if;

  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      '0095 needs 0078/0081: apply supabase/migrations/0081_lead_format_columns.sql first (replace_leads is missing)');
  end if;

  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is null then
    problems := array_append(problems,
      '0095 needs 0092: apply supabase/migrations/0092_lead_upload_staging.sql first (lead_upload_commit is missing)');
  end if;

  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems,
      '0095 needs 0079/0082: apply supabase/migrations/0082_leads_report_counts.sql first (leads_report is missing)');
  end if;

  if to_regclass('public.lead_sources') is null
     or to_regclass('public.lead_source_reps') is null
     or to_regclass('public.leads') is null then
    problems := array_append(problems,
      '0095 needs 0078: apply supabase/migrations/0078_leads.sql first');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0095 cannot apply: %', array_to_string(problems, '; ');
  end if;

  -- 0b. ⚠ ALL THREE NEW OBJECTS, so a partial application is named as partial.
  --     Five of the six sections are `create or replace` and would happily run
  --     again; it is the index that cannot, and an operator who reruns this
  --     file deserves better than 42P07.
  if to_regclass('public.lead_sources_name_ci_idx') is not null
     and to_regprocedure('public.set_source_reps(text,uuid[])') is not null
     and to_regprocedure('public.lead_program_names()') is not null then
    raise exception
      '0095 has already been applied: lead_sources_name_ci_idx, set_source_reps(text,uuid[]) and lead_program_names() all exist. To re-apply, run supabase/rollbacks/0095_leads_a1_fixes_down.sql first.';
  end if;

  if to_regclass('public.lead_sources_name_ci_idx') is not null
     or to_regprocedure('public.set_source_reps(text,uuid[])') is not null
     or to_regprocedure('public.lead_program_names()') is not null then
    raise exception
      '0095 is PARTIALLY applied - one or two of lead_sources_name_ci_idx, set_source_reps(text,uuid[]), lead_program_names() exist. Run supabase/rollbacks/0095_leads_a1_fixes_down.sql, then this file.';
  end if;

  -- 0c. ⚠ NO AUTO-MERGE. See the header.
  select string_agg(listed, '; ' order by listed)
    into colliding
    from (
      select array_to_string(array_agg(quote_literal(s.name) order by s.name), ' = ')
               as listed
        from public.lead_sources s
       group by lower(btrim(s.name))
      having count(*) > 1
    ) as collisions;

  if colliding is not null then
    raise exception
      '0095 cannot apply section D: these public.lead_sources rows already collide case-insensitively and must be reconciled by hand first - decide which name survives, repoint its leads and lead_source_reps, then delete the other. Colliding: %',
      colliding;
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. §A - my_leads(): the mapped profile must be a REP, and the source must be
--    ACTIVE.
--
-- ⚠ `create or replace`, NOT drop-and-create, and that is load-bearing here.
-- 0081 §3 had to DROP this function because it was widening the row shape, and
-- 0081 §4d records what that cost: the ACL went with it, and the three grant
-- statements after the create are the only reason a rep's Leads screen does not
-- answer 42501. This file changes no column, so it replaces - which keeps the
-- oid, the ACL and the comment, and makes the grants below a re-assertion
-- rather than a repair. §7a checks them anyway, for exactly the reason 0081 did.
--
-- ⚠ THE OUT SHAPE, THE MASK AND THE ORDER ARE BYTE-FOR-BYTE 0081's. Twenty
-- columns in the same order, `case when l.masked then null else … end` around
-- `email` and `mobile` AND AROUND NOTHING ELSE, `order by l.name nulls last,
-- l.id`. The eight Format columns stay unmasked: they are application stage,
-- not contact detail, and `counsellor_name` names a member of staff. Two WHERE
-- conditions is the whole diff.
--
-- ⚠ BOTH NEW CONDITIONS ARE `exists`, NOT JOINS. `lead_sources.name` is the
-- primary key so a join could not duplicate a row either, but a join would make
-- the row count depend on a second table's cardinality - and this function's
-- correctness is "one row per lead, or none". `exists` cannot be made to
-- multiply rows by a later edit, which is what the idiom is for; 0078 §4 writes
-- every one of its policy predicates the same way.
--
-- THE ROLE CHECK rides inside the existing `lead_source_reps` clause rather
-- than in a clause of its own, because it is a condition ON THE MAPPING: the
-- question is not "is the caller a rep" (an admin calling this legitimately gets
-- nothing, and did before) but "is the profile this mapping points at a rep".
-- A non-rep mapped in by hand - which only an admin can do, and which §B now
-- also refuses - stops receiving contact detail.
--
-- THE ACTIVE CHECK is its own clause, because it is a condition on the SOURCE.
-- A retired source's leads are still in the snapshot, still counted on
-- /leads/manage, still in the admin's own reads and still in leads_report()'s
-- figures; what changes is that no rep is handed them. Retiring is reversible
-- from the same button, and restoring brings them straight back.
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
    -- 0095 §A, first half: the mapping must point at a REP. Enforced here
    -- rather than relied upon from the admin picker's `role = 'rep'` filter.
    and exists (
      select 1
        from public.lead_source_reps m
        join public.profiles p
          on p.id = m.rep_id
       where m.source_name = l.source_name
         and m.rep_id = (select auth.uid())
         and p.role = 'rep'
    )
    -- 0095 §A, second half: a RETIRED source's leads reach no rep. This is the
    -- whole of what Retire now means, and the only place it is enforced.
    and exists (
      select 1
        from public.lead_sources s
       where s.name = l.source_name
         and s.is_active
    )
  order by l.name nulls last, l.id;
$$;

comment on function public.my_leads() is
  'The caller''s leads: rows whose source is mapped to them AND is still '
  'active, with email and mobile returned NULL when that row was masked for '
  'this upload. The ONLY rep-facing read of public.leads - SECURITY DEFINER '
  'because leads_select matches no row for them, and because only a function '
  'can blank a COLUMN, which RLS cannot. Takes no parameters, so there is '
  'nothing to tamper with. Carries 0081''s eight Format columns unmasked: they '
  'are application stage, not contact detail. 0095 added two conditions and no '
  'column: the mapped profile must have role = ''rep'', and lead_sources.is_active '
  'must be true - which is what makes Retire hide a source from its reps.';

revoke all on function public.my_leads() from public;
revoke all on function public.my_leads() from anon;
grant execute on function public.my_leads() to authenticated;


-- -----------------------------------------------------------------------------
-- 2. §B - set_source_reps(): the mapping save, in one transaction.
--
-- ⚠ SECURITY INVOKER, AND THE `is_admin()` GUARD IS NOT THE BOUNDARY. RLS on
-- `lead_source_reps` is: its insert, update and delete policies are each a bare
-- `public.is_admin()` (0078 §4), and INVOKER is what keeps them applying inside
-- this body. The guard is defence in depth and a better error - it turns a
-- policy's silent zero-row delete into a sentence - and it is the same
-- arrangement `replace_leads()` has, which 0081 §4e asserts must stay INVOKER
-- for exactly this reason. A DEFINER rewrite here would hand every
-- `authenticated` caller the whole mapping table.
--
-- ⚠ THE DELETE IS QUALIFIED. `where source_name = p_source`, never a bare
-- `delete from public.lead_source_reps`: one would be illegal under
-- `safeupdate` and the other would empty every source's mapping on the first
-- Save Reps. §7h asserts the WHERE is still in the body.
--
-- ⚠ NON-REP AND UNKNOWN IDS ARE SKIPPED SILENTLY, NOT REFUSED. The picker can
-- only offer active reps, so a bad id means a forged call or a rep deleted
-- between the screen rendering and Save being pressed - and the second of those
-- is a real race with a harmless answer: map the reps that still exist. Raising
-- instead would mean an admin re-picking a whole list because one member had
-- left. `distinct` is there because the primary key would otherwise refuse a
-- repeated id with a 23505 that reads like a real failure.
--
-- ⚠ IT RETURNS THE COUNT ACTUALLY WRITTEN, which is what lets the action's
-- message be true rather than a restatement of what it asked for. An admin who
-- ticked four reps and had one deleted underneath them is told three.
--
-- NOTHING READS `is_active` HERE. A retired source can still have its reps
-- edited - the admin may be setting up a source they are about to restore - and
-- §A is what stops those reps seeing anything while it stays retired.
-- -----------------------------------------------------------------------------
create function public.set_source_reps(
  p_source  text,
  p_rep_ids uuid[]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_source  text := btrim(coalesce(p_source, ''));
  v_written integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can map reps to a lead source.'
      using errcode = 'insufficient_privilege';
  end if;

  if v_source = '' then
    raise exception 'No source was named.'
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1 from public.lead_sources s where s.name = v_source
  ) then
    raise exception 'That source is not in the catalogue.'
      using errcode = 'no_data_found';
  end if;

  -- Out with this source's mapping. QUALIFIED - see the section header.
  delete from public.lead_source_reps m
   where m.source_name = v_source;

  -- In with the valid ids, in the same transaction. A non-rep or unknown id
  -- contributes nothing rather than failing the save.
  insert into public.lead_source_reps (source_name, rep_id)
  select distinct v_source, p.id
    from public.profiles p
   where p.id = any (coalesce(p_rep_ids, '{}'::uuid[]))
     and p.role = 'rep';

  get diagnostics v_written = row_count;
  return v_written;
end;
$$;

comment on function public.set_source_reps(text, uuid[]) is
  'Replaces one lead source''s rep mapping in ONE transaction, and returns how '
  'many rows were written. Replaces the delete-then-insert pair in '
  'lead-actions.ts, whose failure between the two calls left a source mapped to '
  'nobody while the admin was told the save had failed. SECURITY INVOKER, so '
  'lead_source_reps'' admin-only write policies (0078) still apply inside it; '
  'the is_admin() guard is defence in depth and a readable error. Ids that are '
  'not an existing profile with role = ''rep'' are skipped silently, because the '
  'realistic cause is a rep deleted between the screen rendering and Save.';

revoke all on function public.set_source_reps(text, uuid[]) from public;
revoke all on function public.set_source_reps(text, uuid[]) from anon;
grant execute on function public.set_source_reps(text, uuid[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. §C - lead_upload_commit(): abort before the gateway does.
--
-- ⚠ ONE VALUE CHANGES AND NOTHING ELSE. 0092's body is reproduced verbatim -
-- the admin check, the batch freshness check, the `jsonb_agg` reassembly in
-- `(seq, ord)` order, the call to `replace_leads()` rather than a copy of it,
-- the qualified batch delete and the receipt. `set statement_timeout` goes from
-- '120s' to '55s'.
--
-- WHY 55 AND NOT 59. The gateway's cut is "about 60 seconds", not a documented
-- constant, and the margin has to cover the round trip and the transaction's
-- own commit after the statement finishes. Five seconds is cheap: nothing the
-- client sends is within an order of magnitude of either number - 100,000 rows
-- reassemble, swap and return in about 8 seconds - so the only request this
-- value can ever affect is one that was going to fail anyway, and the question
-- is only whether it fails honestly.
--
-- ⚠ WHAT IT FIXES IS A LIE, NOT A TIMEOUT. Past 60s the gateway hands the admin
-- an error while the transaction runs on and COMMITS. They then re-upload a
-- snapshot that has already landed. Aborting at 55s means the error and the
-- database agree: the previous snapshot stands, and trying again is the right
-- next move rather than a second swap.
--
-- `create or replace`, so the oid, ACL and comment survive; the grants below
-- re-assert rather than repair, and §7c checks them.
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
-- 4. §D - case-insensitive source identity.
--
-- THE CLIENT'S DECISION: "Shiksha" and "shiksha" are ONE source. The audit
-- reproduced what two were: a case variant in one spreadsheet created a second
-- catalogue row, nobody was mapped to it, its leads were invisible to every rep
-- and no screen said why.
--
-- TWO HALVES, AND THEY ARE NOT INTERCHANGEABLE:
--
--   the INDEX makes a second spelling impossible to store, whatever writes it -
--   a hand-rolled insert through PostgREST included. It is the half that holds.
--   the RESOLUTION makes `replace_leads()` reuse the spelling already in the
--   catalogue instead of hitting that index and failing the whole upload with a
--   23505. It is the half that keeps uploads working.
--
-- Without the resolution the index would REFUSE the very file the client sends.
-- Without the index the resolution would be a convention. Both, or neither -
-- which is why the rollback drops them together.
--
-- ⚠ §2b HAD TO BE REWRITTEN, NOT JUST §2d. 0081's `on conflict (name) do
-- nothing` is an arbiter on the PRIMARY KEY, and "shiksha" does not conflict
-- with "Shiksha" on that key - so the insert would proceed and the new unique
-- index would raise 23505, failing the upload. So the insert now selects only
-- the sources that have NO case-insensitive match, and `on conflict (name) do
-- nothing` stays as the belt against two rows of ONE payload differing only in
-- case (the `distinct lower(btrim(...))` below makes that impossible too, and
-- keeping both costs nothing).
--
-- ⚠ FIRST SPELLING WINS, FOR EVER. A source already in the catalogue keeps the
-- name it was first stored under; a later file spelled differently resolves to
-- it and does NOT rename it. That is deliberate and it is the conservative
-- half: `leads.source_name` and `lead_source_reps.source_name` are both foreign
-- keys to it, both `on update cascade`, so renaming would work - and would mean
-- an upload silently changing a name an admin reads on two screens, with the
-- last file to arrive deciding. `first_seen_at` already follows the same rule
-- for the same reason (0078 §5b).
--
-- ⚠ THE MASK RESOLUTION IS CASE-INSENSITIVE TOO, and missing that would have
-- been a quiet contact leak. The admin ticks a name from the list the BROWSER
-- parsed - which is the spreadsheet's spelling, so possibly the variant - while
-- the row now resolves to the catalogue's spelling. Compared exactly, the tick
-- would miss and four hundred phone numbers an admin asked to hide would go to
-- the rep unmasked. Both sides are folded.
--
-- ⚠ `btrim` IS APPLIED ON BOTH SIDES OF EVERY COMPARISON AND IN THE INDEX. The
-- incoming value is already `nullif(btrim(...), '')`, so this is belt-and-braces
-- there; what it is NOT belt-and-braces about is the catalogue side, which may
-- hold a name stored before any of this.
--
-- NOTHING ABOUT THE REST OF THE FUNCTION MOVES: the admin check, the EXCLUSIVE
-- lock, the add-only rule, `first_seen_at` never refreshed, the delete, the
-- nineteen-column insert with its three agreeing lists, and the
-- {total, unassigned, new_sources} receipt. §7f asserts the receipt keys and
-- the nineteen fields are all still there.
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

-- The half that holds. Any writer, not only replace_leads().
--
-- ⚠ `lower(btrim(name))`, MATCHING THE RESOLUTION ABOVE EXPRESSION FOR
-- EXPRESSION. An index on `lower(name)` alone would let "Shiksha " in beside
-- "Shiksha" while the resolution treated them as one - so an upload would
-- resolve to whichever the planner found first, which is not a rule.
create unique index lead_sources_name_ci_idx
  on public.lead_sources (lower(btrim(name)));

comment on index public.lead_sources_name_ci_idx is
  'Source identity is case- and whitespace-insensitive (0095 §D). Paired with '
  'replace_leads()''s matching resolution: without that, this index would refuse '
  'the very upload the client sends with a 23505. The expression must stay '
  'identical to the one in replace_leads() §2b/§2d.';


-- -----------------------------------------------------------------------------
-- 5. §E - lead_program_names(): the programme spellings, grouped in the
--    database.
--
-- ⚠ THIS IS 0092's `lead_source_counts()` FIX, APPLIED TO THE OTHER READ THAT
-- NEEDED IT. `listLeadProgramNames()` ran `select programs from leads` straight
-- and PostgREST caps a response at 1,000 rows SILENTLY. On a large snapshot the
-- programme picker on Manage Targets therefore thinned out, and - far worse -
-- `lead-target-upload-form.tsx` flagged an uploaded target programme as
-- "appears in no lead" when it appeared only beyond row 1,000. 0084's header
-- built these suggestions specifically to stop a target silently reporting zero
-- achievement for ever; the cap re-created the failure it was defending
-- against. Grouping in SQL returns one row per spelling - a few dozen - whatever
-- the snapshot's size.
--
-- ⚠ SECURITY INVOKER, EXACTLY LIKE `lead_source_counts()`, AND THAT IS WHAT
-- KEEPS THE SCOPING WHERE IT ALREADY WAS. `leads_select` (0078 §4) is a bare
-- `public.is_admin()`, so this returns the empty set to a team lead or a rep -
-- which is byte-for-byte what `listLeadProgramNames()` did before, since its
-- direct select was governed by the same policy. A DEFINER function here would
-- QUIETLY WIDEN a team lead's view of the pipeline on /leads/report/targets,
-- which is a behaviour change nobody asked for and which this file is not the
-- place to make. If the client later wants a team lead to see programme names,
-- that is a one-line change to this function and a decision to record, not a
-- side effect of a truncation fix.
--
-- THE BLANK RULE IS THE APP'S, RESTATED. `distinctSorted()` in
-- `validation/lead-filters.ts` drops a value whose `trim()` is empty; so does
-- this. Two answers to "what counts as blank" is how a suggestion list and a
-- flag come to disagree about the same cell.
--
-- RETURNS `setof text` RATHER THAN A ONE-COLUMN TABLE, because there is one
-- column and nothing to name. Ordered here rather than in TypeScript so the
-- picker's order cannot depend on which locale the server happens to run under.
-- -----------------------------------------------------------------------------
create function public.lead_program_names()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select distinct btrim(l.programs)
    from public.leads l
   where nullif(btrim(l.programs), '') is not null
   order by 1
$$;

comment on function public.lead_program_names() is
  'The distinct, trimmed, non-blank programme spellings in the CURRENT leads '
  'snapshot, sorted. Replaces listLeadProgramNames() reading every lead row for '
  'one text column, which PostgREST silently truncated at 1,000 - so a '
  'programme used only beyond row 1,000 vanished from Manage Targets'' picker '
  'and an uploaded target naming it was wrongly flagged "appears in no lead". '
  'SECURITY INVOKER, so leads_select (admin-only) is what scopes it, exactly as '
  'it scoped the direct select this replaces - a DEFINER rewrite would silently '
  'widen a team lead''s view.';

revoke all on function public.lead_program_names() from public;
revoke all on function public.lead_program_names() from anon;
grant execute on function public.lead_program_names() to authenticated;


-- -----------------------------------------------------------------------------
-- 6. §F - leads_report(): both spellings of the payment split.
--
-- ⚠ INSURANCE, NOT A CORRECTION. The client's export is confirmed to write
-- "Payment Approved" and "Payment Pending", and both stay FIRST in their
-- arrays. What prompted this is that nothing in the repo agreed: the realistic
-- generator (`scripts/make-large-leads-file.mjs`, fixed in the same change)
-- emitted "Approved", so a reader could not tell which spelling production had,
-- and the failure mode if Meritto ever shortens the label is a silent
-- under-count rather than an error.
--
-- ⚠ STILL `ilike` ON BARE LITERALS WITH NO WILDCARDS - now `ilike any (array[...])`,
-- which is case-insensitive equality against each in turn. A wildcard would be
-- the wrong fix twice over: `ilike '%Approved%'` would count "Payment Not
-- Approved" as approved, and it would break the invariant 0079 §2 and 0082 §2
-- both rest on - that anything unrecognised falls into `total` and into
-- neither, so `approved <= total` and `pending <= total` always, and the
-- remainder the screen renders as "Other" is real.
--
-- ⚠ THE TWO ARRAYS CANNOT OVERLAP, and that matters more than it looks: a value
-- matching both filters would be counted twice and `approved + pending` could
-- exceed `total`. "Payment Approved"/"Approved" against "Payment
-- Pending"/"Pending" share no member under case folding. §7g asserts it.
--
-- ⚠ `admission` AND `verified` ARE UNTOUCHED - one literal each, named by the
-- client, and NEITHER reads `payment_status`. That is the one wrong fix the day
-- they read zero (0082 §4e and 0084's header both say so and both assert it),
-- and §7g re-asserts it here because this file is rewriting the body they live
-- in.
--
-- The OUT shape, the DEFINER model, the `supervises()` scoping and the
-- `not is_rep()` refusal are all 0082's, unchanged. This function still returns
-- two identifiers and six integers and there is no contact column in the shape
-- to withhold - which is the whole reason a team lead may read it.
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
    -- 0095 §F: the client's spelling FIRST, the short form as insurance.
    count(l.id) filter (
      where l.payment_status ilike any (array['Payment Approved', 'Approved'])
    )::integer                                as approved,
    count(l.id) filter (
      where l.payment_status ilike any (array['Payment Pending', 'Pending'])
    )::integer                                as pending,
    -- ⚠ THE LEADS' OWN FIELDS, NOT PAYMENT. See the header: a lead may be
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
  -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. See the header: DEFINER bypasses
  -- RLS, so removing this line turns a supervisor's report into a company-wide
  -- one for anybody holding a session.
  where public.supervises(m.rep_id)
    and not public.is_rep()
  group by m.rep_id, p.name, m.source_name
  order by p.name nulls last, m.source_name;
$$;

comment on function public.leads_report() is
  'Per rep, per source: total leads and the payment split, plus the Admitted '
  'and Verified counts (0082). Counts only - two identifiers and six integers, '
  'with no contact column in the shape, which is why a team lead may read it. '
  'SECURITY DEFINER, scoped by supervises() and refused to a rep by '
  'not is_rep(). 0095 made the payment filters accept both the client''s '
  '"Payment Approved"/"Payment Pending" and the short "Approved"/"Pending" as '
  'insurance; still ilike on bare literals with no wildcards, so anything '
  'unrecognised is in total and in neither, and the screen''s "Other" remainder '
  'stays real. admission and verified are unchanged and still never read '
  'payment_status.';

revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 7. The proof.
--
-- One block, `problems text[]` collected with `array_append` and raised once at
-- the end, so an operator sees EVERY fault rather than the first. Grouped A-F
-- to match the sections, plus §7h for the two whole-file invariants: no
-- unqualified DML, and no ambiguous overload.
--
-- ⚠ `like 'search_path=%'` AGAINST proconfig, NEVER array containment and never
-- pg_get_functiondef()'s text. 0081 §4c records hitting the second trap:
-- Postgres FLATTENS the GUC, so an empty search_path is stored as the element
-- `search_path=""` and `proconfig @> array['search_path=']` is false against a
-- function that pins it perfectly. The invariant is that the clause is PRESENT.
--
-- ⚠ SHAPES ARE READ OFF `proargnames`, not off the body. 0081 §4c: a `like` on
-- the source would pass on a column selected into the wrong output slot; the
-- signature cannot be fooled that way.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
  outs     text[];
  n        integer;
  col      text;
begin
  -- ===========================================================================
  -- 7a. §A - my_leads(): same twenty columns, same mask, two new conditions.
  -- ===========================================================================
  fn := to_regprocedure('public.my_leads()');
  if fn is null then
    problems := array_append(problems, 'my_leads() is missing');
  else
    select proargnames, prosrc into outs, body from pg_proc where oid = fn;

    if array_length(outs, 1) <> 20 then
      problems := array_append(problems, format(
        'my_leads() returns %s columns, expected 20 - 0095 adds WHERE conditions and no column',
        array_length(outs, 1)));
    end if;

    foreach col in array array[
      'id', 'source_name', 'name', 'email', 'mobile', 'state', 'city',
      'payment_status', 'admission_status', 'programs', 'registration_date',
      'verification_status', 'form_initiated', 'application_id',
      'counsellor_status', 'counsellor_name', 'exam_given', 'interview_given',
      'masked', 'uploaded_at'
    ]::text[] loop
      if not (col = any (outs)) then
        problems := array_append(problems, format(
          'my_leads() no longer returns %s', col));
      end if;
    end loop;

    if not (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'my_leads() is SECURITY INVOKER, not DEFINER - it would return nothing to a rep');
    end if;

    if (select provolatile from pg_proc where oid = fn) <> 's' then
      problems := array_append(problems, 'my_leads() is not STABLE');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'my_leads() has lost its empty search_path');
    end if;

    -- ⚠ THE TWO NEW CONDITIONS. Asserted on the body because they are WHERE
    --    clauses and a signature cannot show them. A behavioural check is in
    --    tests/integration/leads.test.ts, which can be a real rep.
    if position('p.role = ''rep''' in body) = 0 then
      problems := array_append(problems,
        'my_leads() does not require the mapped profile to be a rep - a team lead or admin mapped in by hand would receive contact detail');
    end if;

    if position('s.is_active' in body) = 0 then
      problems := array_append(problems,
        'my_leads() does not require the source to be active - Retire would go back to being a label');
    end if;

    -- ⚠ AND THE MASK IS STILL EXACTLY TWO COLUMNS. 0081 masks email and mobile
    --    and nothing else; a third `case when l.masked` would mean a Format
    --    column had been hidden by accident, and none would mean the mask was
    --    dropped while the WHERE was being edited.
    select count(*) into n
      from regexp_matches(body, 'case when l\.masked', 'g');
    if n <> 2 then
      problems := array_append(problems, format(
        'my_leads() masks %s columns, expected exactly 2 (email and mobile)', n));
    end if;

    if position('else l.email end' in body) = 0
       or position('else l.mobile end' in body) = 0 then
      problems := array_append(problems,
        'my_leads() no longer masks email and mobile specifically');
    end if;

    if has_function_privilege('anon', 'public.my_leads()', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute my_leads()');
    end if;
    if not has_function_privilege('authenticated', 'public.my_leads()', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute my_leads()');
    end if;
    if (select proacl from pg_proc where oid = fn) is null then
      problems := array_append(problems,
        'my_leads() has a default ACL - execute is granted to PUBLIC unless it is revoked');
    elsif exists (
      select 1 from pg_proc p, aclexplode(p.proacl) a
       where p.oid = fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then
      problems := array_append(problems, 'PUBLIC can execute my_leads()');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'my_leads() has no COMMENT');
    end if;
  end if;

  -- ===========================================================================
  -- 7b. §B - set_source_reps(): exists, INVOKER, rep-filtered, qualified.
  -- ===========================================================================
  fn := to_regprocedure('public.set_source_reps(text,uuid[])');
  if fn is null then
    problems := array_append(problems, 'set_source_reps(text,uuid[]) is missing');
  else
    select prosrc into body from pg_proc where oid = fn;

    -- ⚠ INVOKER, and this is the one that matters most in this section. A
    --    DEFINER rewrite would hand every `authenticated` caller the whole
    --    mapping table to rewrite - the is_admin() guard is defence in depth,
    --    the RLS policies are the boundary, and INVOKER is what keeps them
    --    applying inside the body.
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'set_source_reps is SECURITY DEFINER, not INVOKER - lead_source_reps'' admin-only policies would stop applying inside it');
    end if;

    if (select prorettype from pg_proc where oid = fn) <> 'integer'::regtype then
      problems := array_append(problems,
        'set_source_reps no longer returns integer - the action reads the written count from it');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'set_source_reps does not pin search_path');
    end if;

    if position('public.is_admin()' in body) = 0 then
      problems := array_append(problems, 'set_source_reps has lost its is_admin() guard');
    end if;

    -- The rep filter: a non-rep id must contribute nothing.
    if position('p.role = ''rep''' in body) = 0 then
      problems := array_append(problems,
        'set_source_reps does not filter to role = ''rep'' - a team lead or admin could be mapped to a source and would then read contact detail');
    end if;

    if position('distinct' in body) = 0 then
      problems := array_append(problems,
        'set_source_reps does not de-duplicate the rep ids - a repeated id would raise 23505 on the primary key');
    end if;

    if has_function_privilege('anon', 'public.set_source_reps(text,uuid[])', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute set_source_reps');
    end if;
    if not has_function_privilege('authenticated', 'public.set_source_reps(text,uuid[])', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute set_source_reps');
    end if;
    if (select proacl from pg_proc where oid = fn) is null then
      problems := array_append(problems,
        'set_source_reps has a default ACL - execute is granted to PUBLIC unless it is revoked');
    elsif exists (
      select 1 from pg_proc p, aclexplode(p.proacl) a
       where p.oid = fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then
      problems := array_append(problems, 'PUBLIC can execute set_source_reps');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'set_source_reps has no COMMENT');
    end if;
  end if;

  -- ===========================================================================
  -- 7c. §C - lead_upload_commit(): 55s, and nothing else moved.
  -- ===========================================================================
  fn := to_regprocedure('public.lead_upload_commit(uuid,text[])');
  if fn is null then
    problems := array_append(problems, 'lead_upload_commit(uuid,text[]) is missing');
  else
    select prosrc into body from pg_proc where oid = fn;

    -- ⚠ READ OFF proconfig, the same way search_path is, and for the same
    --    reason: the GUC is flattened to `statement_timeout=55s`, so this asks
    --    whether the clause is present and what it is set TO.
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting = 'statement_timeout=55s'
    ) then
      problems := array_append(problems, format(
        'lead_upload_commit does not pin statement_timeout to 55s - found (%s). Past the ~60s gateway cut the admin is shown an error while the transaction commits.',
        coalesce((select array_to_string(p.proconfig, ', ') from pg_proc p where p.oid = fn), '(none)')));
    end if;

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

    -- The body is 0092's. These three are what a careless retype would lose.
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

    if has_function_privilege('anon', 'public.lead_upload_commit(uuid,text[])', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute lead_upload_commit');
    end if;
    if not has_function_privilege('authenticated', 'public.lead_upload_commit(uuid,text[])', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute lead_upload_commit');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'lead_upload_commit has no COMMENT');
    end if;
  end if;

  -- ===========================================================================
  -- 7d/7f. §D - case-insensitive source identity: the index, the resolution,
  --        and the referential integrity it must not have disturbed.
  -- ===========================================================================
  if to_regclass('public.lead_sources_name_ci_idx') is null then
    problems := array_append(problems, 'lead_sources_name_ci_idx is missing');
  else
    -- UNIQUE, over the right relation, on an EXPRESSION, and that expression
    -- must be the one replace_leads() resolves with. An index on `lower(name)`
    -- alone would let "Shiksha " in beside "Shiksha".
    if not exists (
      select 1 from pg_index i
       where i.indexrelid = 'public.lead_sources_name_ci_idx'::regclass
         and i.indrelid = 'public.lead_sources'::regclass
         and i.indisunique
    ) then
      problems := array_append(problems,
        'lead_sources_name_ci_idx is not a UNIQUE index on public.lead_sources - a second spelling could be stored');
    end if;

    if position('lower(btrim(name))' in
                replace(pg_get_indexdef('public.lead_sources_name_ci_idx'::regclass), ' ', ''))
       = 0
       and position('lower(btrim(name))' in
                pg_get_indexdef('public.lead_sources_name_ci_idx'::regclass)) = 0 then
      problems := array_append(problems, format(
        'lead_sources_name_ci_idx is not over lower(btrim(name)) - found: %s',
        pg_get_indexdef('public.lead_sources_name_ci_idx'::regclass)));
    end if;
  end if;

  fn := to_regprocedure('public.replace_leads(jsonb,text[])');
  if fn is null then
    problems := array_append(problems, 'replace_leads(jsonb,text[]) is missing');
  else
    select prosrc into body from pg_proc where oid = fn;

    -- ⚠ STILL INVOKER. 0081 §4e: a DEFINER replace_leads() punches a hole
    --    straight through 0078 §4's boundary - every policy applies inside it
    --    precisely because it is INVOKER.
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'replace_leads is SECURITY DEFINER, not INVOKER - campus scoping and every policy would stop applying inside it');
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

    -- The resolution is case-insensitive in BOTH places it has to be: §2b
    -- (is this source new?) and §2d (which catalogue row does this row use?).
    -- Three occurrences at least - two in those, one in the mask fold.
    select count(*) into n
      from regexp_matches(body, 'lower\(btrim\(', 'g');
    if n < 4 then
      problems := array_append(problems, format(
        'replace_leads folds case in only %s place(s); §2b, §2d and the mask all need it (expected at least 4 occurrences of lower(btrim()', n));
    end if;

    if position('lower(btrim(s.name))' in body) = 0 then
      problems := array_append(problems,
        'replace_leads does not match the lead_sources catalogue case-insensitively - a casing variant would create a second source, or hit lead_sources_name_ci_idx with a 23505 and fail the whole upload');
    end if;

    -- ⚠ THE MASK FOLD. Missing it is a quiet contact leak: the admin ticks the
    --    SPREADSHEET's spelling, the row resolves to the CATALOGUE's.
    if position('unnest(v_masked)' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer folds the mask ticks - a tick on a casing variant would miss and the rep would get contact detail the admin asked to hide');
    end if;

    -- Nothing else moved: the lock, the add-only rule, the receipt, and all
    -- nineteen fields in all three lists (0081 §4e's own check).
    if position('lock table public.leads in exclusive mode' in body) = 0 then
      problems := array_append(problems,
        'replace_leads has lost its EXCLUSIVE lock - two concurrent uploads would produce a doubled snapshot');
    end if;
    if position('on conflict (name) do nothing' in body) = 0 then
      problems := array_append(problems,
        'replace_leads no longer adds sources with on conflict do nothing - an upload could un-retire a source or refresh first_seen_at');
    end if;
    foreach col in array array[
      'total', 'unassigned', 'new_sources'
    ]::text[] loop
      if position('''' || col || '''' in body) = 0 then
        problems := array_append(problems, format(
          'replace_leads no longer returns %s in its receipt', col));
      end if;
    end loop;
    foreach col in array array[
      'source_name', 'name', 'email', 'mobile', 'state', 'city', 'user_id',
      'payment_status', 'candidate_id', 'programs', 'admission_status',
      'registration_date', 'verification_status', 'form_initiated',
      'application_id', 'counsellor_status', 'counsellor_name', 'exam_given',
      'interview_given'
    ]::text[] loop
      if (select count(*) from regexp_matches(body, col, 'g')) < 3 then
        problems := array_append(problems, format(
          'replace_leads mentions %s fewer than three times - it must be parsed, named in the insert, and selected', col));
      end if;
    end loop;

    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'EXECUTE') then
      problems := array_append(problems,
        'replace_leads execute grants are not anon-denied/authenticated-only');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'replace_leads has no COMMENT');
    end if;
  end if;

  -- ⚠ REFERENTIAL INTEGRITY, WHICH IS THE HALF A MIGRATION CAN ACTUALLY PROVE.
  --    The index and the resolution both key on the catalogue, and the two
  --    foreign keys that point at it are what decides who sees which leads. If
  --    either has an orphan now, something about §D went wrong in a way no
  --    amount of body-reading would show.
  select count(*) into n
    from public.leads l
   where l.source_name is not null
     and not exists (
       select 1 from public.lead_sources s where s.name = l.source_name
     );
  if n > 0 then
    problems := array_append(problems, format(
      '%s public.leads row(s) carry a source_name that is not in lead_sources - the leads_source_fk is broken', n));
  end if;

  select count(*) into n
    from public.lead_source_reps m
   where not exists (
     select 1 from public.lead_sources s where s.name = m.source_name
   );
  if n > 0 then
    problems := array_append(problems, format(
      '%s public.lead_source_reps row(s) point at a source that is not in lead_sources - the mapping is broken', n));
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

  if not exists (
    select 1 from pg_constraint
     where conname = 'lead_source_reps_rep_fk'
       and conrelid = 'public.lead_source_reps'::regclass
       and confrelid = 'public.profiles'::regclass
       and confdeltype = 'c'
  ) then
    problems := array_append(problems,
      'lead_source_reps_rep_fk is missing or is no longer ON DELETE CASCADE - delete_member() relies on it');
  end if;

  -- And still no collision, now that the index is there to prevent one.
  select count(*) into n
    from (
      select 1 from public.lead_sources s
       group by lower(btrim(s.name))
      having count(*) > 1
    ) as collisions;
  if n > 0 then
    problems := array_append(problems, format(
      '%s case-insensitive collision group(s) survive in lead_sources, which lead_sources_name_ci_idx should have made impossible', n));
  end if;

  -- ===========================================================================
  -- 7e. §E - lead_program_names().
  -- ===========================================================================
  fn := to_regprocedure('public.lead_program_names()');
  if fn is null then
    problems := array_append(problems, 'lead_program_names() is missing');
  else
    if (select prorettype from pg_proc where oid = fn) <> 'text'::regtype
       or not (select proretset from pg_proc where oid = fn) then
      problems := array_append(problems,
        'lead_program_names() does not return setof text');
    end if;

    if (select pronargs from pg_proc where oid = fn) <> 0 then
      problems := array_append(problems, 'lead_program_names() has grown a parameter');
    end if;

    if (select provolatile from pg_proc where oid = fn) <> 's' then
      problems := array_append(problems, 'lead_program_names() is not STABLE');
    end if;

    -- ⚠ INVOKER, so leads_select (admin-only) keeps scoping it exactly as it
    --    scoped the direct select this replaces. DEFINER here would silently
    --    widen a team lead's view of the pipeline on /leads/report/targets.
    if (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'lead_program_names() is SECURITY DEFINER - that would widen a team lead''s view beyond what the direct select it replaces ever returned');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'lead_program_names() does not pin search_path');
    end if;

    if has_function_privilege('anon', 'public.lead_program_names()', 'EXECUTE') then
      problems := array_append(problems, 'anon can execute lead_program_names()');
    end if;
    if not has_function_privilege('authenticated', 'public.lead_program_names()', 'EXECUTE') then
      problems := array_append(problems, 'authenticated cannot execute lead_program_names()');
    end if;
    if (select proacl from pg_proc where oid = fn) is null then
      problems := array_append(problems,
        'lead_program_names() has a default ACL - execute is granted to PUBLIC unless it is revoked');
    elsif exists (
      select 1 from pg_proc p, aclexplode(p.proacl) a
       where p.oid = fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then
      problems := array_append(problems, 'PUBLIC can execute lead_program_names()');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'lead_program_names() has no COMMENT');
    end if;
  end if;

  -- ===========================================================================
  -- 7g. §F - leads_report(): both spellings, still counts-only, still scoped.
  -- ===========================================================================
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    problems := array_append(problems, 'leads_report() is missing');
  else
    select proargnames, prosrc into outs, body from pg_proc where oid = fn;

    if array_length(outs, 1) <> 8 then
      problems := array_append(problems, format(
        'leads_report() returns %s columns, expected 8 - it is counts-only and 0095 must not have widened it',
        array_length(outs, 1)));
    end if;

    foreach col in array array[
      'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
      'admission', 'verified'
    ]::text[] loop
      if not (col = any (outs)) then
        problems := array_append(problems, format(
          'leads_report() no longer returns %s', col));
      end if;
    end loop;

    -- ⚠ NO CONTACT COLUMN, EVER. This is why a team lead may read it at all.
    foreach col in array array[
      'email', 'mobile', 'candidate_id', 'user_id'
    ]::text[] loop
      if col = any (outs) then
        problems := array_append(problems, format(
          'leads_report() has grown a %s column - it must stay counts-only', col));
      end if;
    end loop;

    -- Both spellings, in both filters.
    if position('''Payment Approved'', ''Approved''' in body) = 0 then
      problems := array_append(problems,
        'leads_report() does not accept both Payment Approved and Approved');
    end if;
    if position('''Payment Pending'', ''Pending''' in body) = 0 then
      problems := array_append(problems,
        'leads_report() does not accept both Payment Pending and Pending');
    end if;

    -- ⚠ NO WILDCARDS. `ilike '%Approved%'` would count "Payment Not Approved"
    --    as approved and would break approved <= total, which is what makes the
    --    screen's "Other" remainder real.
    if position('%' in body) > 0 then
      problems := array_append(problems,
        'leads_report() contains a % wildcard - the filters must be ilike on bare literals so anything unrecognised falls into total and into neither');
    end if;

    -- ⚠ 0082 §4e's check, re-asserted because this file rewrote the body it
    --    lives in: admission and verified must NEVER read payment_status.
    --
    --    Counted as `payment_status ilike` - the FILTER form - and not as the
    --    bare column name, which was the first draft of this assert and which
    --    failed against a correct function: 0082's own body carries the
    --    sentence "Pointing either of these at `payment_status`" as a comment,
    --    and `prosrc` includes comments. Counting the column name therefore
    --    counts the warning against doing the thing as though it were the
    --    thing. Two filters is the invariant; the comment above them is the
    --    reason it exists and must not make the check fail.
    select count(*) into n
      from regexp_matches(body, 'payment_status ilike', 'g');
    if n <> 2 then
      problems := array_append(problems, format(
        'leads_report() filters on payment_status %s times, expected exactly 2 (approved and pending) - admission and verified must not read it', n));
    end if;
    if position('l.admission_status ilike ''Admitted''' in body) = 0 then
      problems := array_append(problems,
        'leads_report()''s admission count no longer reads admission_status ilike ''Admitted''');
    end if;
    if position('l.verification_status ilike ''Verified''' in body) = 0 then
      problems := array_append(problems,
        'leads_report()''s verified count no longer reads verification_status ilike ''Verified''');
    end if;

    -- The scoping, which DEFINER makes the only boundary there is.
    if position('public.supervises(m.rep_id)' in body) = 0 then
      problems := array_append(problems,
        'leads_report() has lost its supervises() scoping - a supervisor''s report would become a company-wide one for anybody holding a session');
    end if;
    if position('not public.is_rep()' in body) = 0 then
      problems := array_append(problems,
        'leads_report() no longer refuses a rep');
    end if;
    if not (select prosecdef from pg_proc where oid = fn) then
      problems := array_append(problems,
        'leads_report() is no longer SECURITY DEFINER');
    end if;
    if (select provolatile from pg_proc where oid = fn) <> 's' then
      problems := array_append(problems, 'leads_report() is not STABLE');
    end if;
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'leads_report() has lost its empty search_path');
    end if;

    if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
      problems := array_append(problems,
        'leads_report() execute grants are not anon-denied/authenticated-only');
    end if;
    if coalesce(obj_description(fn, 'pg_proc'), '') = '' then
      problems := array_append(problems, 'leads_report() has no COMMENT');
    end if;
  end if;

  -- ===========================================================================
  -- 7h. Whole-file invariants.
  -- ===========================================================================

  -- ⚠ NO UNQUALIFIED DML. `set_source_reps()` is the only body in this file
  --    that writes, and a bare `delete from public.lead_source_reps` would
  --    empty every source's mapping on the first Save Reps - the exact failure
  --    §B exists to prevent, arrived at from the other direction. Illegal under
  --    safeupdate too.
  select prosrc into body from pg_proc
   where oid = to_regprocedure('public.set_source_reps(text,uuid[])');
  if body is not null then
    if position('m.source_name = v_source' in body) = 0 then
      problems := array_append(problems,
        'set_source_reps'' delete is not qualified by source_name - it would empty the whole mapping table');
    end if;
    if body ~ 'delete\s+from\s+public\.lead_source_reps\s*;' then
      problems := array_append(problems,
        'set_source_reps contains an UNQUALIFIED delete from public.lead_source_reps');
    end if;
  end if;

  -- ⚠ EXACTLY ONE OVERLOAD EACH, OR POSTGREST ANSWERS PGRST203. Every function
  --    this file touches is called by name from the app with named arguments;
  --    a second form of any of them makes that call ambiguous and the screen
  --    fails with a message about overloading that names no cause. 0093 §4
  --    makes the same check for the same reason.
  for col in
    select unnest(array[
      'my_leads', 'set_source_reps', 'lead_upload_commit', 'replace_leads',
      'lead_program_names', 'leads_report'
    ]::text[])
  loop
    select count(*) into n
      from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = col;
    if n <> 1 then
      problems := array_append(problems, format(
        'public.%s has %s overloads, expected exactly 1 - PostgREST would answer PGRST203', col, n));
    end if;
  end loop;

  -- ⚠ THE THINGS 0095 MUST NOT HAVE TOUCHED. leads_select admin-only is what
  --    stops a rep reading round my_leads()'s mask; four policies on leads; RLS
  --    on all three tables. 0078 §7d and 0081 §4f assert the same and this file
  --    rewrote two of the functions that sit behind them.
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
  if exists (
    select 1 from pg_policy
     where polname = 'leads_select'
       and polrelid = 'public.leads'::regclass
       and (pg_get_expr(polqual, polrelid) like '%supervises%'
            or pg_get_expr(polqual, polrelid) like '%is_team_lead%'
            or pg_get_expr(polqual, polrelid) like '%lead_source_reps%'
            or pg_get_expr(polqual, polrelid) like '%auth.uid%')
  ) then
    problems := array_append(problems,
      'leads_select has been widened past is_admin() - masking can then be bypassed by reading the table directly');
  end if;
  if (select count(*) from pg_policy where polrelid = 'public.leads'::regclass) <> 4 then
    problems := array_append(problems, 'public.leads no longer has exactly four policies');
  end if;
  foreach col in array array['leads', 'lead_sources', 'lead_source_reps']::text[] loop
    if not (select relrowsecurity from pg_class
             where oid = ('public.' || col)::regclass) then
      problems := array_append(problems, format('RLS is not enabled on public.%s', col));
    end if;
  end loop;

  -- lead_source_counts() is 0092's and this file must not have disturbed it -
  -- it is the other half of the "count in the database" pair §E completes.
  if to_regprocedure('public.lead_source_counts()') is null then
    problems := array_append(problems,
      'lead_source_counts() is gone - 0095 must not touch it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0095 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0095 applied. §A my_leads: still twenty columns, DEFINER, STABLE, '
    'search_path-pinned, masking email and mobile and nothing else - plus two '
    'new conditions, the mapped profile must be role = rep and lead_sources.is_active '
    'must be true, so Retire now HIDES a source from its reps. '
    '§B set_source_reps(text,uuid[]): new, INVOKER, is_admin()-guarded, returns '
    'the written count, filters to role = rep, de-duplicates, and its delete is '
    'qualified by source_name. '
    '§C lead_upload_commit: statement_timeout pinned to 55s so the database '
    'aborts before the ~60s gateway, still INVOKER, still calling replace_leads() '
    'rather than copying it, still owner-scoped and window-checked. '
    '§D source identity is case-insensitive: lead_sources_name_ci_idx is UNIQUE '
    'over lower(btrim(name)), replace_leads folds case in §2b, §2d AND the mask '
    'ticks, keeps its EXCLUSIVE lock, its add-only on-conflict rule, all nineteen '
    'fields and its {total, unassigned, new_sources} receipt, and is still '
    'INVOKER; no lead or mapping row is orphaned, both foreign keys hold, and no '
    'collision group survives. '
    '§E lead_program_names(): new, INVOKER (so leads_select still scopes it '
    'exactly as it scoped the direct select), STABLE, no parameters, setof text. '
    '§F leads_report: approved and pending accept both the client''s '
    '"Payment Approved"/"Payment Pending" and the short forms, with NO wildcard '
    'anywhere; admission and verified unchanged and payment_status mentioned '
    'exactly twice; still eight columns, counts-only, DEFINER, supervises()-scoped '
    'and refused to a rep. '
    'Whole file: no unqualified DML, exactly one overload of each of the six '
    'functions, leads_select still admin-only, four policies on leads, RLS on all '
    'three tables, and lead_source_counts() untouched.';
end $$;

commit;
