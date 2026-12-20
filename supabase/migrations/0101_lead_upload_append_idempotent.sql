-- =============================================================================
-- KUbeats - migration 0101: an idempotent lead_upload_append(), so a retry is
-- safe
--
-- WHAT THIS CHANGES
--
--   public.lead_upload_append() gains a THIRD parameter - a client-assigned
--   chunk sequence - and inserts `on conflict (batch_id, seq) do nothing` when
--   it is given one. That is the whole change. Every other line of 0092 section
--   4c's body is reproduced byte for byte: the `is_admin()` gate, the
--   jsonb-array check, the freshness probe, the 2,000-slice backstop, SECURITY
--   INVOKER, `set search_path = ''`, the void return and all three grants.
--
--   Nothing else in the schema is touched. Not `lead_upload_begin()`, not
--   `lead_upload_commit()`, not `lead_upload_cancel()`, not
--   `public.replace_leads()`, not one column, policy, index or constraint on
--   `lead_upload_batches`, `lead_upload_chunks`, `leads` or `lead_sources`.
--
-- -----------------------------------------------------------------------------
-- WHY: THE UPLOAD STILL STOPS MID-STREAM, AND IT IS NOT A WALL
-- -----------------------------------------------------------------------------
-- 0092 made the upload chunked; the slice budget came down to ~125 KB and 250
-- rows to keep one append inside a Cloudflare isolate's fixed 128 MB; 0097
-- section 4 made the commit's source resolution bounded by how many SOURCES
-- exist rather than by how many ROWS were uploaded. All three held. The
-- client's 80,000-row export still stops part way - and the position MOVES
-- between attempts: 7,999 rows, then 53,646, then 80,012, then 54,496 (part 220
-- of 322).
--
-- ⚠ A VARYING FAILURE POSITION IS THE WHOLE DIAGNOSIS. A data wall fails at the
-- same row every time - that repeatability is exactly what made the 500 KB
-- budget look like a bad row at position 8,000 until it was measured. A
-- position that moves across attempts on the same file is the opposite
-- finding: there is no bad row and no size ceiling. One append request out of
-- three hundred-odd was served by an isolate that was recycled, or was briefly
-- under memory pressure, and came back 500. At ~370 round trips per file, one
-- blip stops being an unlucky day and becomes a Tuesday.
--
-- ⚠ SO THE MISSING PIECE IS RESILIENCE, NOT CAPACITY. A single failed append
-- kills the whole upload because there is nothing behind it. The fix is to make
-- one append survivable: retry it. And a retry is only safe if re-sending the
-- same slice cannot write it twice - which, with 0092's body, it CAN.
--
-- -----------------------------------------------------------------------------
-- ⚠ WHY `max(seq) + 1` CANNOT BE RETRIED, AND WHY THE UNIQUE CONSTRAINT DOES
--    NOT SAVE IT
-- -----------------------------------------------------------------------------
-- 0092 section 4c numbers each slice `coalesce(max(seq), -1) + 1` in the
-- database, and its header gives the reason in full: so that two things do not
-- decide the same fact, and so "a retry that re-sent slice 7 as slice 8" cannot
-- happen. That reasoning is sound about a MISNUMBERED retry and silent about
-- the one that actually matters.
--
-- Consider an append whose insert COMMITS and whose response is then lost - an
-- isolate terminated after the write, a dropped connection, a 500 from a
-- gateway. The slice is in `lead_upload_chunks` at seq 7. The browser saw a
-- throw and knows nothing. It posts the same rows again, and
-- `coalesce(max(seq), -1) + 1` dutifully answers EIGHT. The row inserts
-- cleanly. It is not a duplicate of anything - `lead_upload_chunks_seq_unique`
-- is on `(batch_id, seq)` and `(batch, 8)` is free - so the constraint has
-- nothing to refuse. The commit then reassembles slices 0..8 and writes those
-- rows TWICE into the snapshot, the receipt agrees with itself, and the admin
-- has no way to tell.
--
-- The app worked around this by READING BACK: a thrown append was followed by
-- "how many slices are staged", and because slices go up strictly in order,
-- `index + 1` meant it landed and `index` meant re-send. That is correct, and
-- it is a whole extra round trip and a whole extra failure mode (what if the
-- read-back itself fails?) to answer a question the database could simply have
-- made unaskable.
--
-- ⚠ SO THE SEQUENCE MOVES TO THE CALLER, AND THE CONSTRAINT BECOMES LOAD-
--    BEARING. With the browser naming the slice - seq = the chunk's index - a
-- re-sent slice arrives as the SAME number, `(batch_id, seq)` is a genuine
-- duplicate, and `on conflict do nothing` makes the second send a no-op. One
-- call, one answer, no read-back, and the guarantee is a unique index rather
-- than an inference about ordering.
--
-- This reverses 0092 section 4c's "seq IS COMPUTED HERE, NOT TAKEN FROM THE
-- CLIENT". The reversal is deliberate and the thing it gives up is named below.
--
-- -----------------------------------------------------------------------------
-- ⚠ WHAT A CLIENT-ASSIGNED SEQUENCE GIVES UP: CONTIGUITY
-- -----------------------------------------------------------------------------
-- `max(seq) + 1` could not leave a GAP. A caller naming its own numbers can:
-- stage 0 and 2 and the batch is missing a slice nothing in the database would
-- notice. `lead_upload_commit()` aggregates whatever is there in `seq` order,
-- so the consequence is a snapshot SHORT by one slice, reported as a receipt
-- the admin would have to compare against their own row count to catch.
--
-- Three things answer that, and the first is the real one:
--
--   1. ⚠ THE BROWSER CHECKS THE COUNT BEFORE IT COMMITS. `replaceAll()` posts
--      slices strictly in order and only advances on success, so after N
--      successful appends the batch must hold exactly N slices. It asks - the
--      same `countStagedSlices()` read the retry used to use - and REFUSES to
--      commit on a mismatch. A gap therefore cannot reach `replace_leads()`
--      from this app at all.
--   2. A gap cannot be produced by the retry itself, which is the only new
--      code path. A retry re-sends the SAME index; it never skips one.
--   3. A forged caller could stage a gap, and a forged caller could already
--      stage nonsense ROWS, which is a strictly larger freedom. The boundary
--      here is `is_admin()` plus owner-scoping, not arithmetic about seq.
--
-- The alternative - have the function verify contiguity itself - would mean
-- reading `max(seq)` and `count(*)` on every one of ~370 appends to guard
-- against a client that is not ours. That is the per-request cost this whole
-- chunked design exists to bound, spent on a check the commit could do once.
-- It is not done here and it is not done in the commit either: the commit is
-- deliberately left byte for byte as 0092 wrote it.
--
-- -----------------------------------------------------------------------------
-- ⚠ ONE OVERLOAD, AND THAT IS WHY `p_seq` IS DEFAULTED RATHER THAN ADDED
-- -----------------------------------------------------------------------------
-- The function is DROPPED and re-created with three parameters, the third
-- `default null`. It is NOT created alongside the two-argument form.
--
-- Two overloads would be worse than useless: PostgREST answers PGRST203 ("could
-- not choose the best candidate function") on a two-argument call when two
-- candidates can take it, so adding a three-argument sibling would break the
-- CURRENTLY LIVE code on its first append - the exact opposite of what a
-- defaulted parameter is for. Section 3 asserts the count is one.
--
-- With the default, both call shapes resolve to the same function:
--
--   lead_upload_append(batch, rows)        -> p_seq is null -> max(seq) + 1
--   lead_upload_append(batch, rows, 7)     -> p_seq is 7    -> on conflict
--
-- ⚠ WHICH MAKES THIS MIGRATION-FIRST SAFE, and that is the reverse of 0027 and
-- 0097. Apply it and the live build - which posts two arguments and knows
-- nothing about p_seq - keeps uploading through the `max(seq) + 1` branch,
-- unchanged, including its read-back. Then the new build goes out and starts
-- naming its slices. There is no window in which either half is broken, and no
-- downtime.
--
-- ⚠ THE NULL BRANCH IS COMPATIBILITY, NOT A SECOND SUPPORTED MODE. It exists
-- for the minutes between applying this file and the new build going live, and
-- for a browser holding a cached page afterwards. It is deliberately IDENTICAL
-- to 0092's arithmetic - not improved, not tidied - so that a page from the
-- previous build behaves exactly as it did yesterday. Once every client passes
-- a seq the branch is dead weight and can be removed by a later file; it is not
-- removed here, because "every client" includes one that reloads tomorrow.
--
-- ⚠ AND `p_seq` IS CHECKED, NOT TRUSTED. A negative one would be refused by
-- `lead_upload_chunks_seq_positive` with a raw 23514 from inside the insert;
-- one past the backstop would be refused by nothing at all, since 0092 bounded
-- `max(seq)` and a caller naming 50,000 never goes near it. Both are checked up
-- front, with the same `check_violation` 0092 used.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS FILE DOES NOT CHANGE, SAID OUT LOUD
-- -----------------------------------------------------------------------------
--   - SECURITY INVOKER. 0092 section 4's reasoning applies unchanged: INVOKER
--     is what keeps `lead_upload_chunks_insert` applying inside the body. A
--     DEFINER rewrite here would let any admin's slices land in any batch.
--   - The `is_admin()` gate, raising `insufficient_privilege`.
--   - The jsonb-array check, raising `check_violation` - the one
--     `lead_upload_chunks_rows_array` would otherwise report from inside the
--     insert.
--   - The freshness probe, raising `no_data_found` - so a swept batch reads as
--     a sentence rather than as a foreign-key violation.
--   - The ownership re-ask in the body, which the policies already enforce and
--     0092 section 4 explains is restated so "nothing happened" cannot be
--     confused with "wrong id".
--   - `v_max_chunks` at 2,000, and the sentence it raises.
--   - `returns void`. The caller learns nothing about progress from an append,
--     which is `appendLeadUpload()`'s documented rule and the reason the
--     progress bar counts what it SENT rather than what landed.
--   - All three grant lines, re-stated because a dropped function takes its
--     grants with it.
--
-- ⚠ THERE IS NO ROW-COUNT BOUND IN THIS FUNCTION AND THIS FILE DOES NOT ADD
-- ONE. `UPLOAD_CHUNK_ROWS` (250) is enforced by `leadChunkSchema` inside
-- `appendLeadUpload()`, on the server, before the RPC is called - that is where
-- the app's own cap lives and 0092 never duplicated it here. Adding a second
-- copy would be a number to keep in step with a TypeScript constant, which is
-- the drift `purposes_activity_valid` / `visits_activity_valid` needed a whole
-- assertion block to police. The bound this function DOES carry is on SLICES,
-- not rows, and it is unchanged.
--
-- ⚠ 0092 section 6 AND 0097 section 5 BOTH NAME THE TWO-ARGUMENT SIGNATURE, and
-- after this file `to_regprocedure('public.lead_upload_append(uuid,jsonb)')` is
-- null - a three-argument function with a default is not found by a
-- two-argument lookup, however it may be CALLED. Neither block re-runs, so
-- nothing breaks; and a fresh database built by replaying every migration in
-- order applies 0092 and 0097 BEFORE this file, so both still pass against the
-- two-argument form that existed when they ran. Said here because the next
-- person to grep for that string deserves to find the explanation.
--
-- ROLLBACK: supabase/rollbacks/0101_lead_upload_append_idempotent_down.sql
-- restores 0092 section 4c's two-argument function verbatim. Safe to run only
-- while no build in the wild passes a third argument - a page from the new
-- build would get PGRST202 and the upload would stop at its first slice with
-- the DATABASE_BEHIND sentence, which is at least honest.
--
-- APPLY ONCE: section 1 refuses a database that already has the three-argument
-- form, and refuses one whose two-argument form is not 0092's.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Refuse unless the database is in the state this file was written against
--
-- Guarded on the SIGNATURE first, which is the one thing this file moves, and
-- then on `prosrc` - because a hand-edited two-argument body would be discarded
-- by the drop below, silently.
-- -----------------------------------------------------------------------------
do $$
declare
  two  oid;
  body text;
begin
  -- 1a. Already applied. Named by its three-argument signature, which nothing
  --     but this file creates.
  if to_regprocedure('public.lead_upload_append(uuid,jsonb,integer)') is not null then
    raise exception
      '0101 has already been applied: lead_upload_append() already takes a client-assigned sequence. To re-apply, run supabase/rollbacks/0101_lead_upload_append_idempotent_down.sql first.';
  end if;

  -- 1b. 0092 first. Without it there is nothing to replace and nothing to
  --     stage into.
  two := to_regprocedure('public.lead_upload_append(uuid,jsonb)');
  if two is null then
    raise exception
      '0101 needs public.lead_upload_append(uuid, jsonb) to exist - apply migration 0092 first';
  end if;

  -- 1c. The unique constraint this file's whole guarantee rests on. 0092
  --     created it for ordering hygiene; from here it is the only thing
  --     standing between a retry and a doubled slice, so it is a PRECONDITION
  --     rather than somebody else's business.
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.lead_upload_chunks'::regclass
       and conname = 'lead_upload_chunks_seq_unique'
       and contype = 'u'
  ) then
    raise exception
      '0101 needs lead_upload_chunks_seq_unique to be a unique constraint on (batch_id, seq) - without it `on conflict do nothing` has nothing to conflict against and a retry would double a slice';
  end if;

  -- 1d. And the body it is replacing is 0092's, unedited. This file reproduces
  --     that body; a divergent one has been changed since and would be lost.
  select prosrc into body from pg_proc where oid = two;
  if body is null then
    raise exception
      '0101 cannot read lead_upload_append()''s body - resolve by hand rather than dropping a function nobody can inspect';
  end if;
  if position('coalesce(max(c.seq), -1) + 1' in body) = 0
     or position('v_max_chunks constant integer := 2000' in body) = 0 then
    raise exception
      '0101 expected lead_upload_append()''s body to be migration 0092 section 4c''s and it is not. Resolve by hand; this file drops and replaces the function and would discard that change.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The function, with a client-assigned sequence
--
-- ⚠ DROP THEN CREATE, NOT `create or replace`. Postgres will not change a
-- function's argument list in place, and `create or replace` with an extra
-- parameter creates an OVERLOAD instead of replacing - which is the PGRST203
-- failure the header describes. The drop names the exact signature, so it
-- cannot take a three-argument form with it.
--
-- ⚠ AND THE DROP TAKES THE GRANTS. They are re-stated below, identically to
-- 0092's; forgetting them is a function nobody can call, reported as 42501.
-- -----------------------------------------------------------------------------
drop function public.lead_upload_append(uuid, jsonb);

create function public.lead_upload_append(
  p_batch uuid,
  p_rows jsonb,
  /*
   * ⚠ DEFAULTED, AND THE DEFAULT IS WHAT MAKES THIS MIGRATION-FIRST SAFE. A
   * two-argument call from the current build resolves here with p_seq null and
   * takes 0092's branch unchanged. See the header.
   */
  p_seq integer default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_seq integer;
  -- 2,000 slices. See 0092 section 4c's header for why this is not
  -- MAX_UPLOAD_ROWS and why it sits so far above any count a real file
  -- produces. Unchanged, and still the only TOTAL bound this function carries.
  v_max_chunks constant integer := 2000;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can upload the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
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

  /*
   * ⚠ THE TWO BRANCHES, AND THE ONLY DIFFERENCE BETWEEN THEM IS WHO NAMES THE
   * SLICE.
   *
   * NULL - the compatibility branch, for a build that predates this file.
   * 0092's arithmetic, reproduced rather than improved: whatever a cached page
   * did yesterday it does today. A re-sent slice still arrives as the NEXT
   * number here, so a caller on this branch still needs its read-back - which
   * is precisely why the branch is compatibility and not a supported mode.
   *
   * NOT NULL - the caller named it. Re-sending the same number is a genuine
   * `(batch_id, seq)` duplicate and `do nothing` makes it a no-op, so a retry
   * cannot write a slice twice however many times it is attempted.
   */
  if p_seq is null then
    select coalesce(max(c.seq), -1) + 1
      into v_seq
      from public.lead_upload_chunks c
     where c.batch_id = p_batch;

    if v_seq >= v_max_chunks then
      raise exception 'That upload is larger than one replacement can carry.'
        using errcode = 'check_violation';
    end if;

    insert into public.lead_upload_chunks (batch_id, seq, rows)
    values (p_batch, v_seq, p_rows);
  else
    /*
     * ⚠ CHECKED, NOT TRUSTED. A negative seq would be refused by
     * `lead_upload_chunks_seq_positive` from inside the insert, as a raw 23514
     * with a constraint name in it; asked here it is the same errcode carrying
     * a sentence. And the 2,000-slice backstop has to be re-stated on this
     * branch: 0092 bounded `max(seq)`, which a caller naming its own number
     * never goes near.
     */
    if p_seq < 0 then
      raise exception 'That upload slice was numbered wrongly.'
        using errcode = 'check_violation';
    end if;

    if p_seq >= v_max_chunks then
      raise exception 'That upload is larger than one replacement can carry.'
        using errcode = 'check_violation';
    end if;

    insert into public.lead_upload_chunks (batch_id, seq, rows)
    values (p_batch, p_seq, p_rows)
    on conflict on constraint lead_upload_chunks_seq_unique do nothing;
  end if;
end;
$$;

comment on function public.lead_upload_append(uuid, jsonb, integer) is
  'Stages one slice of a lead upload - a JSON array of rows in exactly the '
  'shape replace_leads() takes. With p_seq the CALLER numbers the slice and a '
  're-send of the same number is a no-op (on conflict do nothing), so a '
  'transient failure can be retried without doubling rows; with p_seq null it '
  'numbers the slice max(seq) + 1 as migration 0092 did, which is what keeps a '
  'build that predates 0101 working unchanged. Nothing in public.leads is '
  'touched until lead_upload_commit().';

revoke all on function public.lead_upload_append(uuid, jsonb, integer) from public;
revoke all on function public.lead_upload_append(uuid, jsonb, integer) from anon;
grant execute on function public.lead_upload_append(uuid, jsonb, integer) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove it landed the way it was meant to
--
-- Structural only. The behavioural half - that a re-sent seq inserts nothing,
-- that both call shapes work, that a gap cannot reach the commit - lives in
-- tests/integration/leads.test.ts under "0101 lead_upload_append is
-- idempotent", which needs an authenticated admin session and real rows.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
  argnames text[];
  argdefs  integer;
begin
  fn := to_regprocedure('public.lead_upload_append(uuid,jsonb,integer)');
  if fn is null then
    raise exception '0101 did not apply cleanly: lead_upload_append(uuid, jsonb, integer) is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;
  if body is null then
    raise exception '0101 did not apply cleanly: lead_upload_append() has no readable body';
  end if;

  -- 3a. ⚠ EXACTLY ONE OVERLOAD. Two candidates and PostgREST answers PGRST203
  --     on a two-argument call, which would break the currently live build on
  --     its first append - the precise failure the defaulted parameter exists
  --     to avoid. This is the most important check in the file.
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = 'lead_upload_append') <> 1 then
    problems := array_append(problems,
      'lead_upload_append has more than one overload - PostgREST answers PGRST203 and every append fails, including the current build''s two-argument call');
  end if;

  -- 3b. The parameter names, in order. PostgREST calls by NAME, so p_seq
  --     spelled anything else is an RPC the new build cannot reach.
  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = fn;
  if argnames <> array['p_batch', 'p_rows', 'p_seq']::text[] then
    problems := array_append(problems, format(
      'lead_upload_append takes %s, expected exactly (p_batch, p_rows, p_seq)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  -- 3c. ⚠ p_seq IS DEFAULTED, which is what keeps the two-argument call
  --     resolving. Without the default this file is deploy-COUPLED and the live
  --     build breaks the moment it is applied.
  select pronargdefaults into argdefs from pg_proc where oid = fn;
  if coalesce(argdefs, 0) < 1 then
    problems := array_append(problems,
      'lead_upload_append''s p_seq has no default - the current build''s two-argument call would fail with PGRST202 the moment this is applied');
  end if;

  -- 3d. And the old two-argument form is GONE as a distinct function. It is
  --     still CALLABLE, through the default; `to_regprocedure` resolves exact
  --     argument types and so cannot see it, which is the whole of the note in
  --     the header about 0092 section 6 and 0097 section 5.
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = 'lead_upload_append'
         and p.pronargs = 2) <> 0 then
    problems := array_append(problems,
      'a two-argument lead_upload_append still exists beside the three-argument one');
  end if;

  -- 3e. ⚠ THE IDEMPOTENCY ITSELF, by the constraint it names. `do nothing`
  --     against anything else - or an unqualified `on conflict` - would not be
  --     this guarantee.
  if position('on conflict on constraint lead_upload_chunks_seq_unique do nothing' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append does not insert `on conflict on constraint lead_upload_chunks_seq_unique do nothing` - a retried slice would be staged twice and the commit would write its rows twice');
  end if;

  -- 3f. And the constraint is still there, still unique. 3e names it; if it is
  --     dropped the insert fails outright rather than silently losing the
  --     guarantee, but say so with a sentence rather than a 42704.
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.lead_upload_chunks'::regclass
       and conname = 'lead_upload_chunks_seq_unique'
       and contype = 'u'
  ) then
    problems := array_append(problems,
      'lead_upload_chunks_seq_unique is missing or is not a unique constraint - 0101''s whole guarantee rests on it');
  end if;

  -- 3g. ⚠ THE COMPATIBILITY BRANCH IS INTACT. Without it, applying this file
  --     breaks the live build - so it is asserted as hard as the new branch.
  if position('coalesce(max(c.seq), -1) + 1' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append no longer computes max(seq) + 1 for a null p_seq - a build that predates 0101 would stop uploading the moment this is applied');
  end if;

  -- 3h. Everything 0092 put in the body and this file promises not to have
  --     moved. The gate, the array check, the freshness probe, the ownership
  --     re-ask, the backstop.
  if position('public.is_admin()' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append no longer gates on is_admin()');
  end if;
  if position('jsonb_typeof(p_rows)' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append no longer checks that p_rows is a JSON array');
  end if;
  if position('public.lead_upload_window()' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append no longer probes the batch for freshness - a swept batch would report a foreign-key violation instead of a sentence');
  end if;
  if position('b.admin = (select auth.uid())' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append no longer re-asks ownership in the body - one admin''s slices could land in another admin''s snapshot');
  end if;
  if position('v_max_chunks constant integer := 2000' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append''s 2,000-slice backstop is gone or has moved');
  end if;

  -- 3i. ⚠ AND THE BACKSTOP IS CHECKED ON BOTH BRANCHES. 0092 bounded max(seq);
  --     a caller naming its own number never goes near that, so the new branch
  --     needs its own check or the bound is reachable only by accident.
  if position('p_seq >= v_max_chunks' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append does not bound a client-assigned p_seq against v_max_chunks - a caller could stage slice 50,000 and grow the staging table without limit');
  end if;
  if position('p_seq < 0' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append does not refuse a negative p_seq - it would arrive as a raw 23514 from lead_upload_chunks_seq_positive');
  end if;

  -- 3j. ⚠ SECURITY INVOKER AND search_path PINNED. A DEFINER rewrite would
  --     punch straight through lead_upload_chunks_insert, which is what scopes
  --     a slice to its own batch's owner.
  --
  --     ⚠ `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, NEVER ARRAY
  --     CONTAINMENT AND NEVER pg_get_functiondef(). 0035's proof block writes
  --     this up in full and 0092 section 6e repeats it: pg_get_functiondef()
  --     normalises the clause so the string `search_path=` never appears in it.
  if (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(problems,
      'lead_upload_append is SECURITY DEFINER - it must be INVOKER so lead_upload_chunks_insert applies inside it');
  end if;
  if not exists (
    select 1
      from pg_proc p, unnest(coalesce(p.proconfig, '{}'::text[])) as c(setting)
     where p.oid = fn
       and c.setting like 'search_path=%'
  ) then
    problems := array_append(problems,
      'lead_upload_append does not pin search_path');
  end if;

  -- 3k. Returns void, as 0092 did. A caller must learn nothing about progress
  --     from an append; the only honest figure is the commit's receipt.
  if (select prorettype from pg_proc where oid = fn) <> 'void'::regtype then
    problems := array_append(problems,
      'lead_upload_append no longer returns void');
  end if;

  -- 3l. Grants, both halves. A dropped function takes its grants with it, so
  --     this is the check that catches a re-create that forgot them.
  if has_function_privilege('anon', fn, 'EXECUTE') then
    problems := array_append(problems, 'anon can execute lead_upload_append');
  end if;
  if not has_function_privilege('authenticated', fn, 'EXECUTE') then
    problems := array_append(problems,
      'authenticated cannot execute lead_upload_append - every upload would fail with 42501');
  end if;

  -- 3m. ⚠ AND NOTHING ELSE IN 0092 MOVED. This file drops a function; naming
  --     the other three is how a drop that took a neighbour with it gets
  --     caught.
  if to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_commit(uuid,text[])') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null
     or to_regprocedure('public.lead_upload_window()') is null then
    problems := array_append(problems,
      'one of 0092''s other staged-upload functions is missing');
  end if;
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'public.replace_leads(jsonb, text[]) is missing - lead_upload_commit() calls it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0101 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0101 applied: lead_upload_append() takes a client-assigned p_seq, '
    'defaulted to null, and inserts `on conflict on constraint '
    'lead_upload_chunks_seq_unique do nothing` when it is given one - so a '
    'transient append can be retried and a re-sent slice is a no-op rather '
    'than a second copy. The null branch is 0092 section 4c''s max(seq) + 1 '
    'arithmetic verbatim, which is what keeps the currently live build '
    'uploading unchanged and makes this file MIGRATION-FIRST SAFE. Exactly one '
    'overload, so no PGRST203. The is_admin() gate, the jsonb-array check, the '
    'freshness probe, the ownership re-ask, the 2,000-slice backstop, SECURITY '
    'INVOKER, the pinned search_path, the void return and all three grants are '
    'unchanged; p_seq is additionally bounded below by zero and above by the '
    'same backstop. No column, policy, index or constraint was touched, and no '
    'row was inserted, updated or deleted.';
end $$;

commit;
