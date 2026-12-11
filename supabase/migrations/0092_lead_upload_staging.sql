-- =============================================================================
-- KUbeats - migration 0092: staged, chunked lead uploads
--
-- WHAT THIS ADDS
--
--   public.lead_upload_batches        one row per upload in progress
--   public.lead_upload_chunks         the rows of that upload, in slices
--   public.lead_upload_window()       how long a staged batch stays claimable,
--                                     in one place so three readers agree
--   public.lead_upload_begin()        open a batch, sweeping abandoned ones
--   public.lead_upload_append(uuid, jsonb)
--                                     stage one slice
--   public.lead_upload_commit(uuid, text[])
--                                     reassemble and swap, in ONE transaction
--   public.lead_upload_cancel(uuid)   throw the batch away
--   public.lead_source_counts()       per-source counts for /leads/manage, in
--                                     ONE grouped query instead of reading
--                                     every lead row - see section 5
--
-- ⚠ AND `public.replace_leads()` IS NOT TOUCHED AT ALL - not its signature,
-- not its grant, and NOT ITS BODY. 0081's text stays exactly where 0081 put
-- it; `lead_upload_commit()` reassembles the staged slices and then CALLS it.
-- See "why the commit calls replace_leads()" below - this is the one decision
-- in the file worth reading before anything else.
--
-- Not one column, policy, grant, constraint, index or function body on
-- public.leads or public.lead_sources is touched. PURELY ADDITIVE: a build
-- that has never heard of this file keeps uploading through replace_leads()
-- exactly as it did, because that is still the only thing that writes.
--
-- -----------------------------------------------------------------------------
-- WHY: THE UPLOAD DIED AT ~2,200 ROWS, AND NOT WHERE THE CAP SAID IT WOULD
-- -----------------------------------------------------------------------------
-- The browser parses the .xlsx and posts EVERY row as one JSON Server Action
-- body. Next's default Server Action body limit is 1 MB and this repo does not
-- raise it (`next.config.ts` has no `serverActions.bodySizeLimit`), so the
-- nineteen-column shape runs out of body at roughly 2,200 rows: the request
-- comes back 500 with "Body exceeded 1 MB limit", which the browser renders as
-- a dead button and the client reported as "the page not found".
--
-- `MAX_UPLOAD_ROWS = 10_000` was therefore UNREACHABLE - the transport gave out
-- at a fifth of it, and the cap that was supposed to be the size control never
-- got to speak. The client's real files are now tens of thousands of rows and
-- the ask is 100K.
--
-- THE TWO OBVIOUS FIXES ARE BOTH WRONG, which is why this file exists:
--
--   RAISING bodySizeLimit moves the wall, it does not remove it. 100K rows of
--   this shape is tens of megabytes of JSON, and a Cloudflare Worker has a
--   FIXED 128 MB of memory that no plan raises - the request body, the parsed
--   JSON, and the array the action hands to postgres-js all live in it at once.
--   The failure would come back at a size nobody can predict, as an OOM with no
--   message, after the admin has waited two minutes.
--
--   SPLITTING THE FILE BY HAND cannot work AT ALL here, and this is the trap
--   worth naming because the UI used to suggest it. replace_leads() is a
--   SNAPSHOT SWAP: every call deletes every lead. Uploading a 100K file as
--   fifty 2K files leaves 2,000 leads, not 100,000. The old message
--   ("Split it and upload in parts") was advice that silently destroys 98% of
--   the data, and it is deleted by this change's client half.
--
-- SO THE ROWS TRAVEL IN SLICES AND THE SWAP STAYS ONE TRANSACTION. Each
-- `lead_upload_append()` is its own small request - a few hundred KB, well
-- under the 1 MB body cap and nowhere near the Worker's memory - and it stores
-- its slice in `lead_upload_chunks`. Nothing about `public.leads` has happened
-- yet. Then ONE `lead_upload_commit()` reassembles the slices IN THE DATABASE
-- and runs the identical replace: lock, delete, insert, receipt. The staging
-- rows never pass back out through the Worker, so the big payload exists only
-- as rows in Postgres, which is the one place in this stack that is sized for
-- it.
--
-- ⚠ THE ATOMIC-SNAPSHOT GUARANTEE IS UNCHANGED, AND THAT IS THE POINT OF
-- STAGING RATHER THAN OF APPENDING TO `leads` DIRECTLY. An append-as-you-go
-- design would have had to empty `leads` first and refill it over a minute of
-- round trips, during which the admin's own screen shows a half-built list and
-- a dropped connection leaves one for ever. Here the previous snapshot stands,
-- complete and readable, until the single commit replaces it - and a commit
-- that fails anywhere rolls back to that same previous snapshot, because the
-- delete and the insert are still in one transaction and still behind one
-- EXCLUSIVE lock. A cancelled or abandoned upload touches `leads` not at all.
--
-- -----------------------------------------------------------------------------
-- WHY THE COMMIT CALLS replace_leads() INSTEAD OF HOLDING ITS OWN COPY
-- -----------------------------------------------------------------------------
-- `lead_upload_commit()` needs to do precisely what `replace_leads()` does,
-- over a different source of rows. Copying the body would mean TWO copies of a
-- nineteen-column insert whose own comment in 0081 says:
--
--     "the three lists must agree ... a column present in one and absent from
--      another is either a syntax error or - much worse - a silent column
--      shift"
--
-- A twentieth column added to one copy and not the other is exactly that
-- failure, and it would surface as a chunked upload that silently drops a
-- column while a small direct upload keeps it - the hardest kind of bug to see,
-- because both paths "work".
--
-- SO THERE IS ONE BODY AND THE COMMIT CALLS IT. `lead_upload_commit()`
-- reassembles the slices into one jsonb array and hands it to
-- `public.replace_leads(v_rows, p_masked_sources)`. Nothing is extracted,
-- nothing is re-stated, and 0081's function is not even re-created - so the
-- two paths cannot drift, by construction rather than by discipline.
--
-- ⚠ THE FIRST ATTEMPT EXTRACTED A SHARED CORE AND IT COULD NOT WORK, which is
-- worth recording because it is the obvious design and it fails in a way that
-- reads like a configuration problem. A `replace_leads_from()` was created,
-- granted to nobody on the grounds that only its two callers needed it, and
-- `replace_leads()` was rewritten to call it. But SECURITY INVOKER means the
-- body runs as the CALLER: so an admin calling `replace_leads()` was an admin
-- calling `replace_leads_from()`, and `authenticated` held no EXECUTE on it.
-- Every upload - including every small one that had always worked - answered
--
--     permission denied for function replace_leads_from
--
-- caught by tests/integration/leads.test.ts refusing to start. The two ways out
-- were to grant EXECUTE to `authenticated`, which gives a second public door
-- with the same `is_admin()` lock behind it and one more name to keep in step,
-- or to call the function that is ALREADY granted, already admin-gated and
-- already correct. This file does the second, and is smaller for it: no new
-- function, no new grant, no `create or replace` over 0081's work, and a
-- rollback that only has to drop what it created.
--
-- ⚠ WHAT IT MUST NOT BECOME IS A `SECURITY DEFINER` CORE. That would have made
-- the ungranted version work, and it would punch a hole straight through 0078
-- §4's boundary - the warning CLAUDE.md gives for log_visit() and
-- close_visit(). Every RPC here is INVOKER, which is what keeps section 2's
-- policies and `leads`' own policies applying inside them.
--
-- ⚠ AND IT IS STILL ONE TRANSACTION. A plpgsql function runs inside its
-- caller's transaction and a nested call does not change that: the reassembly,
-- `replace_leads()`'s EXCLUSIVE lock, its delete, its insert and this
-- function's own removal of the batch either all happen or none do. The
-- atomic-snapshot guarantee is 0078's, unmodified, because the code that
-- provides it is 0078's, unmodified.
--
-- -----------------------------------------------------------------------------
-- WHY THE STAGING TABLES ARE OWNER-SCOPED AS WELL AS ADMIN-ONLY
-- -----------------------------------------------------------------------------
-- `is_admin()` alone would let admin B append rows to admin A's open batch and
-- have them land in A's snapshot under A's name, with A's receipt reporting a
-- total they did not upload. There is no legitimate reason for two admins to
-- share a batch, so both policies ask `admin = (select auth.uid())` TOO, and
-- all four RPCs re-ask it in the body rather than relying on the policy - a
-- SELECT that returns no row and an exception that says "not your batch" are
-- very different things to debug.
--
-- ⚠ NO DELETE GRANT ON THE **CHUNKS**, AND THE ASYMMETRY WITH THE BATCH TABLE
-- IS FORCED BY SECURITY INVOKER. All four RPCs run with the caller's
-- privileges - that is what keeps section 2's policies applying inside them -
-- so a DELETE in a body is a DELETE the calling role must actually hold. Three
-- of them remove a batch (`commit()` after a successful swap, `cancel()` on the
-- client's error path, `begin()`'s sweep), so `authenticated` holds DELETE on
-- `lead_upload_batches` and the owner-scoped policy is what narrows it to the
-- caller's own rows. Declaring the grant away instead would have left all three
-- raising "permission denied" - a cleanup path that cannot clean up.
--
-- That costs nothing, because deleting one's own batch directly through
-- PostgREST is byte-for-byte what `lead_upload_cancel()` already offers. The
-- grant that WOULD cost something is DELETE on `lead_upload_chunks`: a client
-- holding it could remove slices between the append and the commit and get a
-- snapshot silently short of what it uploaded, with a receipt that agrees with
-- itself. So the chunks have no DELETE grant and no DELETE policy, and go only
-- with their parent.
--
-- `lead_upload_chunks.batch_id` is `on delete cascade`, which is what makes all
-- three of those removals one statement - and the cascade reaches the chunks
-- despite that missing grant, because a referential action is performed by the
-- system and is not subject to the caller's privileges or to row security. It
-- is the one cascade in this file and it is contained to this file's own two
-- tables. The integration suite checks the chunks are actually gone after a
-- commit rather than taking that paragraph's word for it.
--
-- NO UPDATE GRANT ANYWHERE in this file: a staged slice is written once and
-- read once.
--
-- THE SWEEP IS IN begin(), NOT ON A SCHEDULE, which is the cheapest thing that
-- works: an abandoned batch is only ever created by an admin starting an upload,
-- and that admin's next upload clears it. No cron entry, nothing to restore
-- after a project move (docs/BACKUP-RESTORE.md lists what migrations cannot
-- carry, and this adds nothing to it). One hour is far longer than any real
-- upload - 100K rows is ~67 appends - and short enough that a browser closed
-- mid-upload does not leave rows for a day.
--
-- -----------------------------------------------------------------------------
-- ORDER: APPLY THIS AT ANY TIME, BEFORE OR AFTER ITS DEPLOY
-- -----------------------------------------------------------------------------
-- Purely additive to the existing path. `replace_leads()` keeps its signature
-- and its behaviour, so a build that has never heard of the four new RPCs goes
-- on using it; applied before the deploy the staging tables sit empty and
-- unread. The NEW code does need this file - `beginLeadUpload()` answers
-- PGRST202 without it - which is the ordinary direction, and the one
-- `npm run check:schema` cannot see because this file adds no column to an
-- existing table.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY ONCE: both `create table`s omit `if not exists`.
--
-- DOWN
--   supabase/rollbacks/0092_lead_upload_staging_down.sql. It only has to drop
--   what this file creates - there is no body to restore, because none was
--   replaced. Any upload in progress is lost; no lead is.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0081 first
--
-- Raised rather than collected, and before anything is created: section 2
-- extracts 0081's nineteen-column body, so applying this against a database
-- still on 0078's eleven columns would install a core function that inserts
-- into columns the table does not have. The error Postgres gives for that names
-- a column rather than a migration.
--
-- `registration_date` is the cheapest witness - it is 0081's first new column
-- and nothing else in the schema has that name.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.leads') is null then
    raise exception
      '0092 needs 0078: apply supabase/migrations/0078_leads.sql first';
  end if;

  if not exists (
    select 1
      from pg_attribute
     where attrelid = 'public.leads'::regclass
       and attname = 'registration_date'
       and not attisdropped
  ) then
    raise exception
      '0092 needs 0081: apply supabase/migrations/0081_lead_format_columns.sql first';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The two staging tables
--
-- A BATCH IS NOT A SNAPSHOT AND HOLDS NO LEAD OF ITS OWN. These rows are
-- transport, not record: they exist for the minute between the first append and
-- the commit, and nothing reads them except `lead_upload_commit()`. That is why
-- there is no `uploaded_at`, no source list, no row count and no status column -
-- every one of those would be a second place to learn what `public.leads`
-- already says after the swap, and 0085's `last_lead_upload_at()` already
-- answers "when was the last upload" off the snapshot itself.
--
-- `rows` IS jsonb AND IS THE SAME SHAPE `replace_leads()` TAKES - a JSON array
-- of row objects whose keys are `leadRowSchema`'s. Storing the slice verbatim
-- rather than exploding it into columns is deliberate: the commit's
-- `jsonb_array_elements` then reads exactly what 0081's `parsed` CTE reads, so
-- the chunked path and the direct path cannot disagree about what a cell means.
-- A per-column staging table would be a twentieth place for the three lists to
-- drift.
--
-- `seq` IS THE CLIENT'S ORDER AND IS UNIQUE PER BATCH. The commit orders by it
-- so the snapshot's row order matches the spreadsheet's - not that anything
-- depends on row order, but a receipt that counts 40,000 is much easier to
-- trust against a file when the first and last rows are where they should be.
-- UNIQUE because a retried append that re-sent the same slice would otherwise
-- DOUBLE those rows in the snapshot, silently; with the constraint it is a
-- 23505 the action can report.
-- -----------------------------------------------------------------------------
create table public.lead_upload_batches (
  id         uuid primary key default gen_random_uuid(),
  -- The admin who opened it. NOT a foreign key into public.profiles on
  -- purpose: this is a transport row, and a member deleted mid-upload should
  -- lose their batch to the sweep rather than block delete_member() (0068)
  -- with a 23503 on a row nobody will ever commit.
  admin      uuid not null,
  created_at timestamptz not null default now()
);

comment on table public.lead_upload_batches is
  'One lead upload in progress. Transport, not record: a row lives from '
  'lead_upload_begin() to lead_upload_commit() or lead_upload_cancel(), and '
  'lead_upload_begin() sweeps any older than an hour. Nothing in public.leads '
  'depends on one.';

comment on column public.lead_upload_batches.admin is
  'The admin who opened the batch. Every policy and every RPC asks it against '
  'auth.uid() - see 0092''s header: is_admin() alone would let one admin''s '
  'rows land in another admin''s snapshot.';

create table public.lead_upload_chunks (
  batch_id   uuid not null
               references public.lead_upload_batches (id) on delete cascade,
  seq        int not null,
  rows       jsonb not null,
  created_at timestamptz not null default now(),

  constraint lead_upload_chunks_seq_unique unique (batch_id, seq),
  -- The commit's jsonb_array_elements() needs an array; a client that sent an
  -- object or a bare number would otherwise fail inside the swap, after the
  -- delete, with a message about jsonb rather than about its own payload.
  constraint lead_upload_chunks_rows_array
    check (jsonb_typeof(rows) = 'array'),
  constraint lead_upload_chunks_seq_positive check (seq >= 0)
);

comment on table public.lead_upload_chunks is
  'One slice of a staged lead upload - a JSON array of rows in exactly the '
  'shape replace_leads() takes. Reassembled by lead_upload_commit() in the '
  'database, so the full payload never travels back out through the app.';

comment on column public.lead_upload_chunks.rows is
  'The slice verbatim, as jsonb. Deliberately NOT exploded into columns: the '
  'commit reads it with the same jsonb_array_elements/->> idiom 0081''s '
  'replace_leads() reads p_rows with, so the chunked and direct paths cannot '
  'disagree about what a cell means.';

-- The sweep in lead_upload_begin() and the ownership probe in the other three
-- RPCs are both "this admin's batches, by age".
create index lead_upload_batches_admin_created_idx
  on public.lead_upload_batches (admin, created_at);

-- The commit reads one batch's slices in order. The unique constraint's index
-- already serves `where batch_id = ... order by seq`, so there is deliberately
-- no second index here.


-- -----------------------------------------------------------------------------
-- 2. RLS on both staging tables
--
-- ADMIN-ONLY **AND** OWNER-SCOPED, for the reason the header gives. Both
-- clauses on every policy, because either one alone is a real hole: without
-- `is_admin()` a rep who learned a batch id could append rows that an admin's
-- commit would then write into the snapshot; without `admin = auth.uid()` two
-- admins' uploads can interleave.
--
-- `lead_upload_chunks` has no `admin` column of its own and asks its parent,
-- which is the shape `student_lead_history_select` (0088) uses and carries the
-- same rollback consequence - the DOWN file drops this policy by hand before
-- the table it references.
--
-- DELETE ON THE BATCH, NOT ON THE CHUNKS - the header explains why SECURITY
-- INVOKER forces that split, and why it hands a client nothing
-- `lead_upload_cancel()` does not already offer. No UPDATE on either: a staged
-- slice is written once and read once. The grant list is spelled out per table
-- rather than inherited, which is what 0077-0091 all do - 0001's
-- `grant ... on all tables` was a one-time statement and cannot reach a table
-- created fourteen migrations later.
-- -----------------------------------------------------------------------------

-- 2a. lead_upload_batches ----------------------------------------------------
alter table public.lead_upload_batches enable row level security;

revoke all on public.lead_upload_batches from public;
revoke all on public.lead_upload_batches from anon;
revoke all on public.lead_upload_batches from authenticated;
grant select, insert, delete on public.lead_upload_batches to authenticated;

create policy lead_upload_batches_select on public.lead_upload_batches
  for select to authenticated
  using (public.is_admin() and admin = (select auth.uid()));

create policy lead_upload_batches_insert on public.lead_upload_batches
  for insert to authenticated
  with check (public.is_admin() and admin = (select auth.uid()));

-- The sweep in begin(), the commit's own tidy-up and cancel() all pass through
-- this policy. Owner-scoped like the other two, so `where id = p_batch` in a
-- body cannot reach another admin's batch even if the id were known.
create policy lead_upload_batches_delete on public.lead_upload_batches
  for delete to authenticated
  using (public.is_admin() and admin = (select auth.uid()));

-- 2b. lead_upload_chunks -----------------------------------------------------
alter table public.lead_upload_chunks enable row level security;

revoke all on public.lead_upload_chunks from public;
revoke all on public.lead_upload_chunks from anon;
revoke all on public.lead_upload_chunks from authenticated;
grant select, insert on public.lead_upload_chunks to authenticated;

create policy lead_upload_chunks_select on public.lead_upload_chunks
  for select to authenticated
  using (
    public.is_admin()
    and exists (
      select 1
        from public.lead_upload_batches b
       where b.id = batch_id
         and b.admin = (select auth.uid())
    )
  );

create policy lead_upload_chunks_insert on public.lead_upload_chunks
  for insert to authenticated
  with check (
    public.is_admin()
    and exists (
      select 1
        from public.lead_upload_batches b
       where b.id = batch_id
         and b.admin = (select auth.uid())
    )
  );


-- -----------------------------------------------------------------------------
-- 3. public.replace_leads() is UNCHANGED, and that is a statement about this
--    file rather than a step in it
--
-- There is deliberately no `create or replace function public.replace_leads`
-- anywhere below. 0081 §2 installed the body that writes a snapshot and it is
-- still the only one; section 4's `lead_upload_commit()` calls it. Re-creating
-- it here - even with identical text - would put a second copy of those three
-- nineteen-column lists in the repository, which is the precise thing the
-- section above explains this design exists to avoid.
--
-- What the proof block at the foot DOES do is check it is still there, still
-- INVOKER and still granted to `authenticated`, because `lead_upload_commit()`
-- now depends on all three.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
-- 4. The four staged-upload RPCs
--
-- All four SECURITY INVOKER with `set search_path = ''`, all four admin-gated
-- with `insufficient_privilege`, all four granted to `authenticated` only -
-- which is how every RPC in 0078-0091 is built, and the reason is 0078 §5's:
-- INVOKER is what keeps section 2's policies applying inside them.
--
-- EVERY ONE RE-ASKS OWNERSHIP IN THE BODY. The policies already hide another
-- admin's batch, so a bare `update`/`select` would simply find nothing - and
-- "nothing happened" is indistinguishable from "the batch expired" and from "I
-- sent the wrong id". An explicit probe raising a sentence is what lets
-- `appendLeadUpload()` tell the admin to start again.
-- -----------------------------------------------------------------------------

-- 4a. How long an unclaimed batch is allowed to sit.
--
-- An hour. 100K rows at ~1,500 a slice is ~67 appends, which is seconds of
-- network, so an hour is two orders of magnitude of headroom for a slow
-- connection and still short enough that a browser closed mid-upload does not
-- leave staging rows overnight. Written once, as a function, so the sweep in
-- `begin()` and the freshness probe in `append()`/`commit()` cannot drift to
-- different numbers - the failure that would cause is a batch swept out from
-- under an append that still considered it live, reported as "that upload is no
-- longer open" halfway through a file.
create function public.lead_upload_window()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '1 hour' $$;

comment on function public.lead_upload_window() is
  'How long a staged lead upload stays claimable. Read by lead_upload_begin() '
  'sweep and by the freshness check in append/commit, so the two cannot '
  'disagree.';

revoke all on function public.lead_upload_window() from public;
revoke all on function public.lead_upload_window() from anon;
grant execute on function public.lead_upload_window() to authenticated;


-- 4b. lead_upload_begin() - open a batch, and clear the dead ones
--
-- THE SWEEP IS QUALIFIED, like every other DELETE in this repo's migrations:
-- `where created_at < now() - window`. An unqualified delete here would throw
-- away a batch an admin is in the middle of appending to, and under safeupdate
-- it would not run at all.
--
-- IT SWEEPS THE CALLER'S OWN BATCHES AND NOBODY ELSE'S, and that is a
-- consequence of SECURITY INVOKER rather than a choice: `lead_upload_batches`
-- is owner-scoped by policy, so a DELETE in this body can only ever see the
-- caller's rows. Writing `where created_at < ...` alone would therefore sweep
-- exactly the same rows while reading as though it swept everyone's - so the
-- `admin = auth.uid()` is spelled out, because a filter the policy supplies
-- invisibly is one the next reader has to know RLS to see.
--
-- Stated plainly rather than left implied: a batch belonging to an admin who
-- never uploads again persists. It is cleared by that admin's next upload and
-- by nothing else. The alternative is a DEFINER function holding DELETE on a
-- table, which is a real hole traded for a few staged rows nothing reads - and
-- `0092 down` removes them all anyway.
create function public.lead_upload_begin()
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_batch uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can upload the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  delete from public.lead_upload_batches
   where admin = (select auth.uid())
     and created_at < now() - public.lead_upload_window();

  insert into public.lead_upload_batches (admin)
  values ((select auth.uid()))
  returning id into v_batch;

  return v_batch;
end;
$$;

comment on function public.lead_upload_begin() is
  'Opens a staged lead upload and returns its id. Sweeps the caller''s own '
  'batches older than lead_upload_window() first, which is the whole of this '
  'feature''s housekeeping - no cron entry, nothing to restore after a project '
  'move.';

revoke all on function public.lead_upload_begin() from public;
revoke all on function public.lead_upload_begin() from anon;
grant execute on function public.lead_upload_begin() to authenticated;


-- 4c. lead_upload_append() - stage one slice
--
-- `seq` IS COMPUTED HERE, NOT TAKEN FROM THE CLIENT. The browser sends slices
-- in order and could perfectly well number them, but then two things decide the
-- same fact and a retry that re-sent slice 7 as slice 8 would DOUBLE those rows
-- in the snapshot. Computed as `max(seq) + 1` under the unique constraint, a
-- genuine double-submit of the same slice is a 23505 rather than a silent
-- duplication - and the constraint is what holds, not this arithmetic.
--
-- THE FRESHNESS PROBE IS WHY `p_batch` IS NOT ENOUGH ON ITS OWN. A batch swept
-- by a later `begin()` would leave an append inserting into a parent that no
-- longer exists, which is a 23503 naming a foreign key; asked up front it is a
-- sentence the admin can act on.
--
-- ⚠ AND THE SLICE COUNT IS CAPPED, which is the only place a TOTAL bound can
-- honestly live now. `MAX_UPLOAD_ROWS` (200,000) is the product rule and the
-- browser applies it at parse time; a forged caller never goes near the parser,
-- and an append cannot see a total without re-reading every slice it has
-- already stored. `max(seq)` is already in hand, so refusing past 2,000 slices
-- costs nothing and bounds a batch at 2,000 x whatever `appendLeadUpload()`
-- lets through per slice.
--
-- ⚠ A BACKSTOP, NOT THE RULE, AND DELIBERATELY NOWHERE NEAR THE APP'S CAP. The
-- browser packs slices to a BYTE budget, so how many a real file needs depends
-- on how full its cells are - roughly a hundred for 100,000 rows, more for a
-- file of unusually long values. A limit set close to the expected count would
-- refuse a legitimate upload at slice 500 with a message about size, which is
-- the failure this whole migration exists to stop happening again. 2,000 cannot
-- be reached by any file the parser would accept, and still stops an
-- authenticated caller growing a staging table without limit.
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


-- 4d. lead_upload_commit() - reassemble, and swap
--
-- ⚠ ONE TRANSACTION, AND EVERYTHING ABOUT THAT MATTERS. A plpgsql function
-- runs inside its caller's transaction, so the reassembly, the EXCLUSIVE lock,
-- the delete, the insert and the batch's own removal either all happen or none
-- do. A commit that fails on row 80,000 leaves the PREVIOUS snapshot exactly as
-- it was and - because the batch delete rolls back with it - leaves the staged
-- rows in place, so the client's `cancelLeadUpload()` has something to clean up
-- and a retry is possible without re-uploading.
--
-- THE REASSEMBLY IS `jsonb_agg` OVER `jsonb_array_elements`, ORDERED BY seq.
-- It never leaves the database: the one place the whole payload is materialised
-- is inside this statement, which is the only part of the stack sized for it.
-- The `order by` inside the aggregate is what makes the snapshot's row order
-- the spreadsheet's.
--
-- AN EMPTY BATCH IS REFUSED rather than replacing the snapshot with nothing.
-- `jsonb_agg` over no rows returns NULL, which `replace_leads()` would
-- reject as "not a JSON array" - correct, but the message names the payload
-- shape rather than the real problem, and this is the one error on this path
-- that would arrive AFTER an admin watched a progress bar fill. So it is asked
-- directly, before the swap.
--
-- ⚠ AND IT RAISES statement_timeout FOR ITS OWN DURATION, WHICH IS THE ONE
-- THING ABOUT THIS FUNCTION THAT WAS MEASURED RATHER THAN REASONED.
--
-- The `authenticated` role carries `statement_timeout = 8s` (and `anon` 3s) -
-- the setting 0091's header works against, and the right default for a query
-- behind somebody's screen. This is not that: it is one deliberate bulk
-- replacement, and on a seeded local database a 100,000-row commit measured
--
--   reassembly (jsonb_agg over 100 slices)      ~0.7 s   (65 MB external sort)
--   the whole commit, delete and insert         ~6 s     best of several runs
--                                               ~12 s    worst
--
-- against a limit of 8. So it failed INTERMITTENTLY - the 40,000-row file went
-- through every time and the 100,000-row file came back `57014 canceling
-- statement due to statement timeout` from inside the commit, which is the
-- worst possible shape of bug: it depends on how busy the database is, and it
-- lands on the one call that has already taken a minute of the admin's appends.
-- Found by tests/integration/upload-measure.test.ts against a real 8 MiB
-- workbook; it is not something a 2,400-row fixture can show.
--
-- 120 seconds is ten times the measured worst case at 100,000 rows and covers
-- the app's own 200,000-row cap (~25 s) with room over. It is still a LIMIT: a
-- commit that somehow runs away is ended rather than holding `public.leads`
-- under an EXCLUSIVE lock for ever, which is what `statement_timeout = 0` here
-- would have meant.
--
-- ⚠ `statement_timeout` IS A USERSET GUC, so an INVOKER function may raise it
-- for itself - no DEFINER, no role change, nothing granted. And the nested
-- `replace_leads()` call runs INSIDE this window, which is why 0078's function
-- needs no change: the timeout is raised for the duration of this function and
-- everything it calls, then restored. Raising it on `replace_leads()` instead
-- would have widened the single-request path too, where 8 s is still right -
-- that path cannot carry more than a 1 MB body anyway.
create function public.lead_upload_commit(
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
  -- 0081's `replace_leads()`, called from inside this transaction. See this
  -- file's header for why that is a call rather than an extracted core.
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


-- 4e. lead_upload_cancel() - throw the batch away
--
-- The client's error path, and the Replace button's own "start again". Returns
-- nothing and raises nothing for a batch that is already gone: cancel is called
-- precisely when something has already failed, and a second error on the way
-- out would replace the message the admin needs with a message about cleanup.
--
-- Qualified on both the id AND the owner. The policy would already hide
-- another admin's row, but see section 4's header: asking in the body is what
-- keeps "not yours" from reading as "already cancelled".
create function public.lead_upload_cancel(p_batch uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can upload the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  delete from public.lead_upload_batches b
   where b.id = p_batch
     and b.admin = (select auth.uid());
end;
$$;

comment on function public.lead_upload_cancel(uuid) is
  'Discards a staged lead upload and its slices (cascade). Silent on a batch '
  'that is already gone - it is called on an error path, where a second error '
  'would hide the first.';

revoke all on function public.lead_upload_cancel(uuid) from public;
revoke all on function public.lead_upload_cancel(uuid) from anon;
grant execute on function public.lead_upload_cancel(uuid) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. lead_source_counts() - the other half of "a large file works"
--
-- ⚠ THIS IS A READ, IN A FILE OTHERWISE ABOUT A WRITE, AND IT IS HERE BECAUSE
-- THE WRITE IS WHAT BREAKS IT. `/leads/manage` builds its summary - leads in
-- the current list, how many are Unassigned, how many each source has, and
-- whether a source is masked - by reading EVERY lead row and counting them in
-- TypeScript. `getLeadsAdminModel()` says so and justifies it:
--
--     "the volume is one spreadsheet ... One read of (source_name, masked) over
--      ~480 rows is a few kilobytes."
--
-- That was true and is now false, and the way it fails is the worst available:
-- PostgREST caps a response at 1,000 rows (`max_rows`, the hosted default and
-- supabase/config.toml's) and the cap is SILENT - no error, no header the
-- client checks, just a thousand rows. So an admin who uploaded 40,000 leads
-- through the rest of this file saw the receipt say "40,000 leads uploaded" and
-- the card above it say "1,000 leads in the current list", which reads exactly
-- like an upload that failed. Observed in a browser against a real 40,000-row
-- file; it is the first thing an admin would have reported.
--
-- ⚠ AND IT CANNOT BE FIXED IN THE CLIENT. Three things were tried first:
--
--   PostgREST AGGREGATES (`select=source_name,count()`) would be one request
--   and exact, and Supabase ships with `db-aggregates-enabled = false`: the
--   server answers "Use of aggregate functions is not allowed". Enabling it is
--   a project-level setting this app must not depend on - CLAUDE.md's
--   portability rule is that the app talks to its own interface, and a read
--   that works on one Supabase project and not another is exactly that.
--
--   HEAD COUNTS (`select('*', {count:'exact', head:true})`) are exact and need
--   no migration, and they answer ONE question each. Two for the headline
--   figures plus two per source is fifty-odd round trips on a page load.
--
--   PAGING the existing read is forty requests for 40,000 rows and a hundred
--   for 100,000, to compute four numbers.
--
-- One grouped query is the honest answer, and Postgres is where a GROUP BY
-- lives. It returns one row per source INCLUDING the NULL group, so the
-- Unassigned count and the total both fall out of the same answer rather than
-- being asked for separately and risking disagreement.
--
-- ⚠ SECURITY INVOKER, so `leads_select` (0078 §4c, bare `is_admin()`) applies
-- INSIDE it and a rep or a team lead gets an empty set. That is the whole of
-- its access control and it is why this is not a DEFINER function like
-- `leads_report()` next door: that one exists precisely to let a team lead read
-- counts they cannot read directly, and it is built to carry no contact detail.
-- This one has no such requirement - only an admin opens /leads/manage - so it
-- takes the weaker, safer form. A DEFINER rewrite would hand every signed-in
-- user a per-source census of the leads table.
--
-- `masked_total` RATHER THAN A BOOLEAN, because the screen's rule is
-- `leadCount > 0 && maskedCount === leadCount` - a consistency check as much as
-- a display rule, since a partial mask would mean two uploads' rows are both
-- present, which `replace_leads()` makes impossible. Returning a boolean here
-- would compute that in the database and throw away the evidence for it.
-- -----------------------------------------------------------------------------
create function public.lead_source_counts()
returns table (
  source_name  text,
  total        integer,
  masked_total integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    l.source_name,
    count(*)::integer                              as total,
    count(*) filter (where l.masked)::integer      as masked_total
    from public.leads l
   group by l.source_name
$$;

comment on function public.lead_source_counts() is
  'One row per source in the CURRENT snapshot - including the NULL row, which '
  'is the Unassigned bucket - with how many leads it has and how many of those '
  'are masked. Replaces /leads/manage reading every lead row to count them in '
  'TypeScript, which PostgREST silently truncated at 1,000. SECURITY INVOKER, '
  'so leads_select (admin-only) is what scopes it.';

revoke all on function public.lead_source_counts() from public;
revoke all on function public.lead_source_counts() from anon;
grant execute on function public.lead_source_counts() to authenticated;


-- -----------------------------------------------------------------------------
-- 6. Proof
--
-- WHAT A DO BLOCK CAN AND CANNOT PROVE, the same division 0077-0091 all state.
-- It proves the SHAPE: the tables exist, RLS is on, the policies are there, the
-- six functions are INVOKER with a pinned search_path, and the grants are
-- staff-yes/anon-no. It cannot prove the BEHAVIOUR - that a chunked upload
-- yields the same leads as a direct one, that another admin cannot append to
-- someone's batch, that a failed commit leaves the previous snapshot standing.
-- Those need authenticated sessions and a snapshot, which a DO block has
-- neither of; they are in tests/integration/leads.test.ts.
--
-- array_append() throughout, never `||`. 0041 §7 records why: `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report, so the bug hides until the moment the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  wanted   text;
  fn       oid;
begin
  -- 6a. The two tables, with RLS on. RLS off would publish every staged row to
  -- every signed-in user, which for a leads upload is the whole contact list.
  foreach wanted in array array['lead_upload_batches', 'lead_upload_chunks']
  loop
    if to_regclass('public.' || wanted) is null then
      problems := array_append(problems, format('public.%s is missing', wanted));
    elsif not (
      select c.relrowsecurity
        from pg_class c
       where c.oid = ('public.' || wanted)::regclass
    ) then
      problems := array_append(problems, format('public.%s has RLS disabled', wanted));
    end if;
  end loop;

  -- 6b. The four policies, by name. A missing SELECT policy on an RLS-enabled
  -- table is not an error anywhere - it just means nobody can read it - so the
  -- symptom would be a commit that reassembles zero rows and refuses, with
  -- nothing to say why.
  foreach wanted in array array[
    'lead_upload_batches:lead_upload_batches_select',
    'lead_upload_batches:lead_upload_batches_insert',
    'lead_upload_batches:lead_upload_batches_delete',
    'lead_upload_chunks:lead_upload_chunks_select',
    'lead_upload_chunks:lead_upload_chunks_insert'
  ] loop
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = split_part(wanted, ':', 1)
         and policyname = split_part(wanted, ':', 2)
    ) then
      problems := array_append(problems, format('policy %s is missing', wanted));
    end if;
  end loop;

  -- 6c. The grants, and the asymmetry between the two tables IS the assertion.
  --
  -- Both: anon reads nothing, authenticated inserts and reads (an INVOKER
  -- commit cannot reassemble what the caller may not select), and neither may
  -- UPDATE - a staged slice is written once.
  --
  -- The batch table MUST allow DELETE, because three INVOKER bodies remove a
  -- batch and a missing grant makes all three raise "permission denied" rather
  -- than clean up. The chunks must NOT: a client that could remove slices
  -- between the append and the commit would get a snapshot silently short of
  -- what it uploaded, with a receipt that agrees with itself. Both directions
  -- are asserted, because each one alone is a real fault and they point
  -- opposite ways.
  foreach wanted in array array['lead_upload_batches', 'lead_upload_chunks']
  loop
    if has_table_privilege('authenticated', 'public.' || wanted, 'update') then
      problems := array_append(problems, format(
        'authenticated holds UPDATE on public.%s - a staged slice is written once', wanted));
    end if;
    if has_table_privilege('anon', 'public.' || wanted, 'select')
       or has_table_privilege('anon', 'public.' || wanted, 'insert') then
      problems := array_append(problems, format('anon can reach public.%s', wanted));
    end if;
    if not has_table_privilege('authenticated', 'public.' || wanted, 'insert') then
      problems := array_append(problems, format(
        'authenticated cannot INSERT into public.%s - no upload could be staged', wanted));
    end if;
    if not has_table_privilege('authenticated', 'public.' || wanted, 'select') then
      problems := array_append(problems, format(
        'authenticated cannot SELECT public.%s - an INVOKER commit could not reassemble the batch', wanted));
    end if;
  end loop;

  if not has_table_privilege('authenticated', 'public.lead_upload_batches', 'delete') then
    problems := array_append(problems,
      'authenticated cannot DELETE public.lead_upload_batches - begin()''s sweep, commit()''s tidy-up and cancel() are all INVOKER and would be refused');
  end if;
  if has_table_privilege('authenticated', 'public.lead_upload_chunks', 'delete') then
    problems := array_append(problems,
      'authenticated holds DELETE on public.lead_upload_chunks - slices could be removed between the append and the commit');
  end if;

  -- 6d. The unique constraint that makes a retried slice a 23505 instead of a
  -- silent doubling. Named, because it is the only thing standing between a
  -- double-submit and 1,500 duplicate leads.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.lead_upload_chunks'::regclass
       and conname = 'lead_upload_chunks_seq_unique'
       and contype = 'u'
  ) then
    problems := array_append(problems,
      'lead_upload_chunks_seq_unique is missing or is not a unique constraint');
  end if;

  -- 6e. The six new functions plus replace_leads() itself: each one present,
  -- SECURITY INVOKER, and pinning search_path.
  --
  -- ⚠ replace_leads() IS IN THIS LIST THOUGH THIS FILE DOES NOT CREATE IT, and
  -- that is the point: `lead_upload_commit()` calls it, so its being present,
  -- INVOKER and granted is now a precondition of the chunked upload rather than
  -- somebody else's business. A DEFINER replace_leads() would also silently
  -- turn every staged commit into a boundary bypass.
  --
  -- ⚠ `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, NEVER ARRAY
  -- CONTAINMENT AND NEVER pg_get_functiondef(). This repo has had the same
  -- false alarm twice and 0035 §proof writes it up in full: pg_get_functiondef()
  -- normalises the clause to ` SET search_path TO ''` so the string
  -- `search_path=` never appears in it, and `proconfig @> array['search_path=']`
  -- demands an element spelled exactly that while Postgres stores the FLATTENED
  -- value `search_path=""`. The invariant is that the CLAUSE IS PRESENT, not
  -- what it is spelled as.
  --
  -- INVOKER on every one of them is load-bearing, not tidiness: it is what
  -- keeps section 2's policies and 0078 §4's boundary applying inside them. A
  -- DEFINER replace_leads() would let anything that could reach it write the
  -- whole snapshot, staged commit included.
  foreach wanted in array array[
    'public.replace_leads(jsonb,text[])',
    'public.lead_upload_begin()',
    'public.lead_upload_append(uuid,jsonb)',
    'public.lead_upload_commit(uuid,text[])',
    'public.lead_upload_cancel(uuid)',
    'public.lead_upload_window()',
    'public.lead_source_counts()'
  ] loop
    fn := to_regprocedure(wanted);
    if fn is null then
      problems := array_append(problems, format('%s is missing', wanted));
      continue;
    end if;

    if (select p.prosecdef from pg_proc p where p.oid = fn) then
      problems := array_append(problems, format(
        '%s is SECURITY DEFINER, not INVOKER - it would bypass every policy on public.leads', wanted));
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, format('%s does not pin search_path', wanted));
    end if;
  end loop;

  /*
   * 6f. THE COMMIT'S RAISED statement_timeout, asserted because losing it is
   * not a syntax error - it is an intermittent 57014 on the one call that has
   * already cost the admin a minute of appends, and only on their largest
   * files. See section 4d's header for the measurements: a 100,000-row commit
   * runs 6-12 s against the `authenticated` role's 8 s default.
   *
   * Read the same way as the search_path pin - `like` against UNNESTED
   * proconfig, never array containment, for the reason 0035 §proof records in
   * full. The VALUE is checked here as well as the presence, which search_path
   * deliberately does not do: an empty search_path is flattened with quoting so
   * its spelling is not stable, whereas a timeout is a plain string and a
   * `statement_timeout=8s` left behind by a careless edit would be exactly the
   * bug this line exists to catch.
   */
  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is not null then
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = to_regprocedure('public.lead_upload_commit(uuid,text[])')
         and cfg.setting = 'statement_timeout=120s'
    ) then
      problems := array_append(problems,
        'lead_upload_commit does not pin statement_timeout=120s - a 100k-row commit would intermittently die on the authenticated role''s 8s default');
    end if;
  end if;

  -- 6g. The grants on the functions: the four the app calls are executable by
  -- authenticated and not by anon; the CORE is executable by neither.
  foreach wanted in array array[
    'public.lead_upload_begin()',
    'public.lead_upload_append(uuid,jsonb)',
    'public.lead_upload_commit(uuid,text[])',
    'public.lead_upload_cancel(uuid)',
    'public.lead_upload_window()',
    'public.lead_source_counts()'
  ] loop
    if to_regprocedure(wanted) is null then
      continue;  -- already reported above
    end if;
    if not has_function_privilege('authenticated', wanted, 'execute') then
      problems := array_append(problems, format(
        'authenticated cannot execute %s - the upload would fail for every admin', wanted));
    end if;
    if has_function_privilege('anon', wanted, 'execute') then
      problems := array_append(problems, format('anon can execute %s', wanted));
    end if;
  end loop;

  -- 6h. AND replace_leads() IS STILL EXECUTABLE BY authenticated, which is the
  -- assertion the redesign made load-bearing.
  --
  -- ⚠ THIS IS THE CHECK THAT WOULD HAVE CAUGHT THE FIRST ATTEMPT AT THIS FILE.
  -- It extracted the swap into an ungranted `replace_leads_from()` and had
  -- `replace_leads()` call it - but SECURITY INVOKER runs the body as the
  -- CALLER, so every upload answered "permission denied for function
  -- replace_leads_from". The same trap is now one level out: an admin calling
  -- `lead_upload_commit()` is an admin calling `replace_leads()`, so if that
  -- grant ever goes, the chunked upload stops working and the direct one does
  -- too. 0092 does not touch the grant; it depends on it, which is why it is
  -- asserted here.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'replace_leads(jsonb,text[]) is missing - lead_upload_commit() calls it');
  else
    if not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'execute') then
      problems := array_append(problems,
        'authenticated cannot execute replace_leads - lead_upload_commit() is INVOKER and would be refused inside its own body');
    end if;
    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'execute') then
      problems := array_append(problems, 'anon can execute replace_leads');
    end if;
    if (select p.prorettype from pg_proc p
         where p.oid = to_regprocedure('public.replace_leads(jsonb,text[])')) <> 'jsonb'::regtype then
      problems := array_append(problems, 'replace_leads no longer returns jsonb');
    end if;
  end if;

  -- 6i. And nothing this file does not own has moved. 0092 owns two tables and
  -- six functions; `leads_select` staying admin-only is the premise section
  -- 2's whole argument is built on, and my_leads() is what a rep reads through.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_select'
  ) then
    problems := array_append(problems, 'leads_select is missing - 0092 never owned it');
  end if;
  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems, 'my_leads() is gone - 0092 never owned it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0092 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0092 applied cleanly: lead_upload_batches/chunks are admin-and-owner scoped (DELETE on the batch only, none on the slices), the four staged RPCs are INVOKER with a pinned search_path, the commit holds its 120s statement_timeout, lead_source_counts() answers /leads/manage in one grouped query, and replace_leads() - which lead_upload_commit() calls rather than copies - is still INVOKER and still executable by authenticated';
end $$;

commit;
