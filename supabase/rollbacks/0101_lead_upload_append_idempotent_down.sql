-- =============================================================================
-- KUbeats - DOWN migration 0101
--
-- Puts `public.lead_upload_append()` back to migration 0092 section 4c's
-- two-argument form: `max(seq) + 1` computed in the database, a plain insert
-- with no `on conflict`, and no client-assigned sequence. One function, and
-- nothing else.
--
-- ⚠ READ THIS BEFORE RUNNING IT: IT IS DEPLOY-COUPLED, AND IN THE DIRECTION
--    THAT HURTS
--
-- 0101 itself is migration-FIRST safe - its `p_seq` is defaulted, so applying
-- it leaves a build that posts two arguments working exactly as before. This
-- file is the opposite. The build that ships with 0101 passes THREE arguments,
-- and once the three-argument function is gone PostgREST answers PGRST202
-- ("could not find the function public.lead_upload_append(p_batch, p_rows,
-- p_seq) in the schema cache") on the very first append. `errors.ts` maps that
-- to DATABASE_BEHIND, so the admin reads "this part of the app is newer than
-- the database it is talking to" and the upload stops at slice zero - honest,
-- and completely broken.
--
-- SO THE CODE GOES BACK FIRST. Roll the deployment back to a build that does
-- not pass `p_seq`, wait for it, then run this. The reverse of 0101's own
-- order, for the same reason 0097's rollback reverses 0097's.
--
-- ⚠ AND THE RETRY GOES BACK TO BEING UNSAFE. That is the point of the file,
-- not a side effect. With `max(seq) + 1` restored, a re-sent slice arrives as
-- the NEXT number, `lead_upload_chunks_seq_unique` has nothing to refuse, and
-- the commit writes those rows twice. A caller that retries an append without
-- the pre-0101 `countStagedSlices()` / `resumeDecision()` read-back can
-- silently double rows in the snapshot - which is exactly why the code has to
-- go back too, and why the build being rolled back to is the one that still
-- carries that read-back. 0101 DELETED it, because it was answering a question
-- `on conflict do nothing` makes unaskable.
--
-- There is one good reason to run it: 0101 drops and re-creates a function, and
-- if something about the new body turns out to be wrong, going back to the body
-- that has been live since 0092 is better than debugging forward on a client's
-- upload.
--
-- ⚠ WHAT IT DOES NOT TOUCH, AND MUST NOT
--
--   `lead_upload_begin()`, `lead_upload_commit()`, `lead_upload_cancel()`,
--   `lead_upload_window()` and `public.replace_leads()` - 0101 did not touch
--   one of them and neither does this. Section 2 names all five, because a
--   `drop function` that took a neighbour with it is the failure worth
--   catching.
--
--   `lead_upload_chunks_seq_unique`. 0101 made it load-bearing for correctness
--   and this file makes it merely hygienic again, but it is NOT dropped: the
--   table's ordering guarantee was always its first job, and a batch that lost
--   it could stage two slices at the same seq.
--
--   Not one column, policy, index, constraint or row anywhere.
--
-- APPLY ONCE: section 1 refuses a database that does not have 0101's
-- three-argument form, and refuses one that already has the two-argument form
-- back.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Refuse unless 0101 is actually what is installed
-- -----------------------------------------------------------------------------
do $$
declare
  three oid;
  body  text;
begin
  three := to_regprocedure('public.lead_upload_append(uuid,jsonb,integer)');
  if three is null then
    if to_regprocedure('public.lead_upload_append(uuid,jsonb)') is not null then
      raise exception
        '0101 is not applied: lead_upload_append() is already migration 0092''s two-argument form. Nothing to roll back.';
    end if;
    raise exception
      '0101 down cannot run: there is no lead_upload_append() at all - apply migration 0092 first';
  end if;

  -- The body it is replacing is 0101's, unedited. This file drops the function;
  -- a hand-edited body would be lost without a word.
  select prosrc into body from pg_proc where oid = three;
  if body is null then
    raise exception
      '0101 down cannot read lead_upload_append()''s body - resolve by hand rather than dropping a function nobody can inspect';
  end if;
  if position('on conflict on constraint lead_upload_chunks_seq_unique do nothing' in body) = 0 then
    raise exception
      '0101 down expected lead_upload_append()''s body to be 0101''s and it is not - the `on conflict do nothing` insert is missing. Resolve by hand; this file drops and replaces the function and would discard that change.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. Migration 0092 section 4c's function, verbatim
--
-- ⚠ COPIED FROM 0092, NOT RETYPED, AND NOT COPIED FROM 0101. 0101's null branch
-- is 0092's arithmetic and the two agree today - but a rollback that reads from
-- the thing it is undoing is how 0098 reverted 0095 section F by accident. The
-- source of truth for this body is supabase/migrations/0092_lead_upload_staging.sql.
--
-- The comments below are 0092's own, including the ones this file's existence
-- contradicts ("seq IS COMPUTED HERE, NOT TAKEN FROM THE CLIENT"). They are
-- kept because restoring a body means restoring the body, and because the
-- reasoning they carry is precisely what the caller has to go back to.
-- -----------------------------------------------------------------------------
drop function public.lead_upload_append(uuid, jsonb, integer);

create function public.lead_upload_append(
  p_batch uuid,
  p_rows jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_seq integer;
  -- 2,000 slices. See the header above for why this is not MAX_UPLOAD_ROWS and
  -- why it sits so far above any count a real file produces.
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
end;
$$;

comment on function public.lead_upload_append(uuid, jsonb) is
  'Stages one slice of a lead upload - a JSON array of rows in exactly the '
  'shape replace_leads() takes. Numbers the slice itself; nothing in '
  'public.leads is touched until lead_upload_commit().';

revoke all on function public.lead_upload_append(uuid, jsonb) from public;
revoke all on function public.lead_upload_append(uuid, jsonb) from anon;
grant execute on function public.lead_upload_append(uuid, jsonb) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove the rollback landed
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  body     text;
  argnames text[];
begin
  fn := to_regprocedure('public.lead_upload_append(uuid,jsonb)');
  if fn is null then
    raise exception '0101 down did not apply cleanly: lead_upload_append(uuid, jsonb) is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;
  if body is null then
    raise exception '0101 down did not apply cleanly: lead_upload_append() has no readable body';
  end if;

  -- 3a. One overload, and it is the two-argument one. Two would be PGRST203.
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = 'lead_upload_append') <> 1 then
    problems := array_append(problems,
      'lead_upload_append has more than one overload - PostgREST answers PGRST203 and every append fails');
  end if;
  if to_regprocedure('public.lead_upload_append(uuid,jsonb,integer)') is not null then
    problems := array_append(problems,
      '0101''s three-argument lead_upload_append is still there');
  end if;

  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = fn;
  if argnames <> array['p_batch', 'p_rows']::text[] then
    problems := array_append(problems, format(
      'lead_upload_append takes %s, expected exactly (p_batch, p_rows)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  -- 3b. 0092's arithmetic is back and 0101's idempotency is gone. Both halves,
  --     because a body carrying one and not the other is neither version.
  if position('coalesce(max(c.seq), -1) + 1' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append does not compute max(seq) + 1 - this is not 0092''s body');
  end if;
  if position('on conflict' in body) > 0 then
    problems := array_append(problems,
      'lead_upload_append still carries an `on conflict` clause - 0101 has not actually been rolled back');
  end if;
  if position('p_seq' in body) > 0 then
    problems := array_append(problems,
      'lead_upload_append still mentions p_seq');
  end if;

  -- 3c. And everything 0092 put in the body.
  if position('public.is_admin()' in body) = 0
     or position('jsonb_typeof(p_rows)' in body) = 0
     or position('public.lead_upload_window()' in body) = 0
     or position('b.admin = (select auth.uid())' in body) = 0
     or position('v_max_chunks constant integer := 2000' in body) = 0 then
    problems := array_append(problems,
      'lead_upload_append is missing one of 0092''s gates - is_admin(), the jsonb-array check, the freshness probe, the ownership re-ask or the 2,000-slice backstop');
  end if;

  -- 3d. INVOKER, search_path pinned, void, and the grants the drop took.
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
    problems := array_append(problems, 'lead_upload_append does not pin search_path');
  end if;
  if (select prorettype from pg_proc where oid = fn) <> 'void'::regtype then
    problems := array_append(problems, 'lead_upload_append no longer returns void');
  end if;
  if has_function_privilege('anon', fn, 'EXECUTE') then
    problems := array_append(problems, 'anon can execute lead_upload_append');
  end if;
  if not has_function_privilege('authenticated', fn, 'EXECUTE') then
    problems := array_append(problems,
      'authenticated cannot execute lead_upload_append - every upload would fail with 42501');
  end if;

  -- 3e. The unique constraint is NOT dropped. See the header.
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.lead_upload_chunks'::regclass
       and conname = 'lead_upload_chunks_seq_unique'
       and contype = 'u'
  ) then
    problems := array_append(problems,
      'lead_upload_chunks_seq_unique is gone - this file must not drop it');
  end if;

  -- 3f. And 0092's other four, plus replace_leads(). A drop that took a
  --     neighbour with it.
  if to_regprocedure('public.lead_upload_begin()') is null
     or to_regprocedure('public.lead_upload_commit(uuid,text[])') is null
     or to_regprocedure('public.lead_upload_cancel(uuid)') is null
     or to_regprocedure('public.lead_upload_window()') is null
     or to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'one of 0092''s other staged-upload functions, or replace_leads(), is missing');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0101 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0101 rolled back: lead_upload_append() is migration 0092 section 4c''s '
    'two-argument function again - max(seq) + 1 computed in the database, a '
    'plain insert with no `on conflict`, no p_seq. ⚠ A RETRIED APPEND IS '
    'UNSAFE AGAIN: a re-sent slice arrives as the next number and the commit '
    'writes its rows twice, so the only caller that may retry is a PRE-0101 '
    'build - one carrying the countStagedSlices()/resumeDecision() read-back, '
    'which 0101 deleted. ⚠ AND A BUILD THAT PASSES p_seq IS '
    'NOW BROKEN - PGRST202 on its first append, reported as DATABASE_BEHIND. '
    'Roll the code back first if you have not. lead_upload_chunks_seq_unique, '
    '0092''s other four functions, replace_leads() and every column, policy, '
    'index and row are untouched.';
end $$;

commit;
