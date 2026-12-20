-- =============================================================================
-- KUbeats - migration 0098: the Verified count reads the values the data holds
--
-- WHAT THIS CHANGES
--
--   public.leads_report()'s `verified` column, and NOTHING ELSE. Same name,
--   same (empty) argument list, same EIGHT OUT columns in the same order, same
--   DEFINER/STABLE/empty-search_path properties, same grants, same LEFT JOIN,
--   same `count(l.id)`, same `supervises()` / `not is_rep()` scoping, same
--   grouping and ordering. One filter predicate is rewritten.
--
-- ⚠ THE BUG: `ilike 'Verified'` MATCHES NOTHING THE CLIENT ACTUALLY UPLOADS
--
-- 0082 counted `l.verification_status ilike 'Verified'` - case-insensitive
-- EQUALITY against a bare literal, no wildcards, which was the right shape and
-- the wrong word. Its header predicted the count would read 0 and explained the
-- zero as "the upload did not carry that value", which was true of the 480-row
-- sample in the tree at the time.
--
-- The column arrived and the predicate still never matched. Measured against
-- the client's real export - 80,012 rows, loaded 18 Dec 2026 - the column holds
-- exactly four values and not one of them is the word on its own:
--
--     NOT VERIFIED        67,842   84.79%
--     BOTH VERIFIED        4,804    6.00%
--     MOBILE VERIFIED      4,528    5.66%
--     EMAIL VERIFIED       2,838    3.55%
--                         ------
--                         80,012  (no blanks, no nulls, nothing unrecognised)
--
-- So `verified` reports 0 on every row of the report while 12,170 leads are
-- verified, and the "Total verified" tile on /leads/report has been reading a
-- wrong figure rather than an empty one. A zero that means "no data" and a zero
-- that means "the predicate is wrong" look identical on a screen, which is
-- precisely why this went unnoticed: 0082's own header had already supplied a
-- reason to expect it.
--
-- ⚠ WHY THESE THREE VALUES, AND WHY NO SUBSTRING MATCH
--
-- The client's own processing spec (rule BR-06) DERIVES this column from a pair
-- of Email and Mobile verification flags, and its truth table is exhaustive:
--
--     Email          Mobile         Output
--     VERIFIED       VERIFIED       BOTH VERIFIED
--     VERIFIED       NOT VERIFIED   EMAIL VERIFIED
--     NOT VERIFIED   VERIFIED       MOBILE VERIFIED
--     NOT VERIFIED   NOT VERIFIED   NOT VERIFIED
--
-- `MOBILE VERIFIED` therefore already means "mobile and NOT email" - there is
-- no overlap between the three positive values and no exclusion logic to write.
-- Summing them is a count of leads with at least one channel verified, which is
-- what "Total verified" has always meant on the screen.
--
-- ⚠ AND IT IS AN `in` LIST, NOT `like '%VERIFIED%'`. The tempting one-character
-- fix is a wildcard, and it is the wrong answer twice over: `%VERIFIED%` also
-- matches `NOT VERIFIED`, which would report all 80,012 as verified; and
-- `VERIFIED%` matches nothing, because every value ENDS with the word. An
-- explicit list of the values the data holds is the only form that cannot be
-- read as nearly right. Anything outside the list - a fifth state, a spelling
-- their report author changes - lands in `total` and in NEITHER this column nor
-- any other, which is 0079's and 0082's standing argument for a bare literal
-- and is preserved here: `verified <= total` always.
--
-- `upper(btrim(...))` RATHER THAN `ilike`. Three `ilike` comparisons OR'd
-- together would work and would be three chances to mistype a pattern; one fold
-- and one `in` list is the same question asked once. `replace_leads()` already
-- `btrim`s every cell on the way in, so the trim is belt and braces, not a fix.
--
-- ⚠ `count(l.id)`, NOT `count(*)`, AND THE LEFT JOIN IS WHY
--
-- Written to match its four sibling counts exactly. A non-matching LEFT JOIN row
-- carries every `l.*` as null, so `count(*)` would report 1 for a mapped source
-- with no leads - 0079 §2 explains this at length and its assertion block
-- checks the string is still there. The filter would exclude a null row anyway
-- (`upper(btrim(null)) in (...)` is null, not true), so this is null-safe twice;
-- being null-safe twice is cheaper than being the one column in the function
-- that counts differently from the other four.
--
-- ⚠ THE `admission` COLUMN IS DELIBERATELY UNTOUCHED
--
-- `admission_status ilike 'Admitted'` also reads 0, and that zero is HONEST:
-- the client's 14-column export carries no Admission Status column at all, so
-- the field is null on all 80,012 rows (src/lib/validation/lead.ts records this
-- and why guessing a heading for it would be worse). There is no predicate that
-- would make it right, because there is no data behind it. Changing it here
-- would be inventing a figure; what it needs is to render as "Data Not
-- Available" rather than as `0`, which is a SCREEN change and belongs with the
-- report rework. §4 asserts the admission predicate is still exactly what 0082
-- wrote, so this file cannot quietly have widened it too.
--
-- ⚠ `create or replace`, NOT `drop` THEN `create` - THE OPPOSITE OF 0082
--
-- 0082 had to drop first because it CHANGED the OUT columns, and a `returns
-- table` function's columns are OUT parameters: Postgres refuses with 42P13.
-- This file changes only the body, so `create or replace` is legal - and it is
-- the better instrument for two reasons beyond legality:
--
--   IT KEEPS THE ACL. A drop takes the function's grants with it, which is why
--   0082 needed a whole section to put them back and a check to catch that
--   section being dropped from the file. There is no window here in which
--   `authenticated` has no EXECUTE, so /leads/report cannot answer "permission
--   denied" mid-deploy. §3 still asserts both halves of the grant, because
--   asserting a property is cheap and assuming one is how it goes missing.
--
--   IT IS NOT A DEPLOY-COUPLED CHANGE. The signature is byte-identical, so a
--   browser holding the previous build calls the same function with the same
--   arguments and unpacks the same eight keys. Only the VALUE of one integer
--   moves. Apply this before the code or after it; neither order breaks.
--
-- ⚠ APPLY-ONCE, GUARDED ON THE BODY RATHER THAN ON THE SHAPE
--
-- 0082 got its apply-once property by asserting the column list, which is true
-- exactly once because it widened the shape. This file does not move the shape,
-- so the shape cannot tell the two states apart - §1 reads `prosrc` instead and
-- refuses three ways: already applied (the new list is in the body), nothing to
-- apply (neither the old predicate nor the new one is there, so somebody has
-- hand-edited the function and this file will not guess), and wrong starting
-- shape (not eight columns).
--
-- WHY NO MIGRATION TO THE TABLES AT ALL
--
-- Nothing is added, altered or backfilled. `verification_status` is 0081's
-- column, already present, already populated, already returned by `my_leads()`.
-- This file redefines one function body and touches no row, which is what makes
-- it safe to apply at any time and trivial to roll back.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. Roll back with
--   supabase/rollbacks/0098_fix_leads_report_verified_down.sql, which restores
--   0082's `ilike 'Verified'` body byte for byte.
--
--   ⚠ 0078, 0079, 0081 AND 0082 MUST ALL BE APPLIED FIRST. §1 asks, so a
--   database that is behind fails with the migration to go and apply named,
--   rather than with a raw "function does not exist".
--
-- DEPLOY ORDER
--   EITHER ORDER. See the `create or replace` note above: the signature does
--   not move, so there is no window in which the shipped code and the live
--   function disagree about the row shape. The only visible effect is that the
--   Total Verified tile and the Verified column start reading a true figure.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Preconditions, and the apply-once guard
--
-- Checked before the replace rather than only in §4, so a wrong starting state
-- costs nothing: the transaction aborts with the cause named while the existing
-- function is still in place and still working.
--
-- array_append() throughout: see 0032, 0035, 0041, 0079 and 0082 for why `||`
-- on a text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report.
-- -----------------------------------------------------------------------------
do $$
declare
  fn       oid;
  argnames text[];
  body     text;
begin
  -- 1a. The function has to be here to be corrected.
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception
      '0098 needs migrations 0079 and 0082 applied first: public.leads_report() does not exist';
  end if;

  -- 1b. And `leads.verification_status` has to be here to be counted. 0081's
  --     column. Checked by name so the message says which migration is missing
  --     rather than letting the create fail mid-body with 42703.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'leads'
       and column_name  = 'verification_status'
  ) then
    raise exception
      '0098 needs migration 0081 applied first: public.leads.verification_status does not exist';
  end if;

  /*
   * 1c. ⚠ THE STARTING SHAPE MUST BE 0082's EIGHT. This file preserves the
   *     column list rather than changing it, so it has to start from the right
   *     one - a six-column function means 0082 was never applied (or was rolled
   *     back), and replacing it here would silently widen the shape under a
   *     file whose header promises it does not.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = fn;

  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    raise exception
      '0098 expected 0082''s eight-column leads_report() to correct, found (%). Apply 0082 first, or resolve by hand - this file will not guess.',
      coalesce(array_to_string(argnames, ', '), '(none)');
  end if;

  /*
   * 1d. ⚠ THE APPLY-ONCE GUARD, READ OFF THE BODY. See the header: the shape
   *     does not move, so the shape cannot tell "before" from "after".
   *     `prosrc` can, and it is asked in both directions.
   */
  select prosrc into body from pg_proc where oid = fn;

  if body is null then
    raise exception
      '0098 cannot read leads_report()''s body - resolve by hand rather than replacing a function nobody can inspect';
  end if;

  if body like '%MOBILE VERIFIED%' then
    raise exception
      '0098 has already been applied: leads_report()''s verified count already names MOBILE/EMAIL/BOTH VERIFIED. To re-apply, run supabase/rollbacks/0098_fix_leads_report_verified_down.sql first.';
  end if;

  /*
   *     And the state it IS in has to be the one this file was written against.
   *     A body carrying neither predicate has been hand-edited since 0082, and
   *     replacing it wholesale would throw away whatever that edit was.
   */
  if body not like '%ilike ''Verified''%' then
    raise exception
      '0098 expected leads_report()''s verified count to read `verification_status ilike ''Verified''` and it does not. The body has been changed since 0082 - resolve by hand; this file replaces the whole body and would discard that change.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The report, with a Verified count that can match something
--
-- ⚠ EVERY OTHER LINE IS 0082's, BYTE FOR BYTE. Copied from the file this
-- corrects rather than retyped, so a reader diffing the two sees one changed
-- predicate and nothing else. The load-bearing clauses and why, in short - read
-- 0079 §2 and §3 for the long version:
--
--   LEFT JOIN       a source mapped to a rep with no leads is a real row
--                   ("you have this source and it brought you nothing"), and an
--                   INNER JOIN would make it vanish.
--   count(l.id)     which makes count(*) wrong - a non-matching LEFT JOIN still
--                   produces one row with every l.* null, so count(*) would
--                   report 1 for an empty source.
--   supervises()    THE ONLY SCOPING RULE IN THIS FUNCTION. DEFINER bypasses
--                   RLS, so removing this line turns a supervisor's report into
--                   a company-wide one for anybody holding a session.
--   not is_rep()    a rep has no row in lead_source_reps and would get nothing
--                   anyway; this refuses them outright rather than by accident.
--
-- The eight OUT columns keep their names, their types and their ORDER. Column
-- order in a `returns table` IS the row shape every caller unpacks; PostgREST
-- hands it back as named JSON keys, but `select *` in SQL and any positional
-- consumer would silently re-map if one moved.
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
    --
    -- ⚠ `admission` IS 0082's PREDICATE, UNCHANGED, AND ITS ZERO IS HONEST.
    -- The client's export carries no Admission Status column, so the field is
    -- null on every row and no predicate here could make the count non-zero.
    -- See this file's header: what it needs is "Data Not Available" on the
    -- screen, not a different filter in SQL.
    count(l.id) filter (
      where l.admission_status ilike 'Admitted'
    )::integer                                as admission,
    /*
     * ⚠ THE ONE LINE THIS MIGRATION EXISTS FOR.
     *
     * The three POSITIVE values the client's export actually holds, folded for
     * case and whitespace and compared as a list. `MOBILE VERIFIED` already
     * means "mobile and not email" (their rule BR-06 emits `BOTH VERIFIED`
     * when both are true), so the three do not overlap and summing them is a
     * count of leads with at least one channel verified.
     *
     * NOT a wildcard: `%VERIFIED%` would also match `NOT VERIFIED` and report
     * every lead as verified, and `VERIFIED%` matches nothing because every
     * value ends with the word. Anything outside this list is in `total` and
     * in no other column, so `verified <= total` always.
     */
    count(l.id) filter (
      where upper(btrim(l.verification_status)) in (
        'MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED'
      )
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
  'Per rep, per source: total leads, the approved/pending payment split, the '
  'Admitted count and the count of leads with at least one channel verified. '
  'COUNTS ONLY - there is no lead name, email or mobile in the row shape, which '
  'is what makes it safe for a team lead. `verified` counts the three positive '
  'values the client''s export holds (MOBILE / EMAIL / BOTH VERIFIED), folded '
  'for case; 0082 compared against the bare word "Verified", which matches none '
  'of them and reported 0 for every rep. `admission` reads '
  'leads.admission_status and is still 0 because that column is absent from '
  'the export - a true answer, not a predicate to fix. Neither reads '
  'payment_status: a lead may be Admitted with payment pending. SECURITY '
  'DEFINER because a supervisor matches no row of public.leads; '
  'supervises(m.rep_id) is the whole of the scoping. A masked source counts '
  'exactly as an unmasked one does.';


-- -----------------------------------------------------------------------------
-- 3. Grants, asserted rather than re-applied
--
-- ⚠ NOTHING TO PUT BACK, AND THAT IS THE POINT OF `create or replace`.
-- 0082 needed a whole section here because its drop took the function's ACL
-- with it; a replace keeps it. These three statements are therefore
-- IDEMPOTENT RESTATEMENTS, not repairs: they cost nothing, they leave the ACL
-- exactly as 0082 set it, and they mean this file still declares the grant it
-- depends on rather than inheriting it silently from a file four migrations
-- back. §4 checks both halves either way.
-- -----------------------------------------------------------------------------
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural only, and most of it is 0079 §3 and 0082 §4 re-asserted - because
-- §2 rewrote the whole body, every property those files checked had to be
-- re-declared and could therefore have been lost. The checks specific to this
-- migration are 4e (the three values are named) and 4f (exactly one overload).
--
-- Behavioural coverage - that the count equals MOBILE + EMAIL + BOTH, that it
-- does not count NOT VERIFIED, that an admin gets every rep, that a team lead
-- gets only their own, that a rep gets nothing and that masking moves no figure
-- - lives in tests/integration/leads.test.ts, because it needs authenticated
-- sessions in three different roles. The same division 0077 to 0082 all state.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  argnames text[];
  body     text;
  val      text;
  overloads integer;
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception '0098 did not apply cleanly: leads_report() is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;

  -- 4a. DEFINER, and stable. 0079's reasoning, unchanged: an INVOKER copy
  --     counts zero for every supervisor and reads as an empty report rather
  --     than a broken one, and a VOLATILE one cannot be inlined or cached per
  --     statement. Both are re-declared by §2, so this catches a create that
  --     was edited and not re-read.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(
      problems,
      'leads_report is SECURITY INVOKER, not DEFINER - a team lead would see zero rows and think the report was empty'
    );
  end if;

  if (select provolatile from pg_proc where oid = fn) <> 's' then
    problems := array_append(problems, 'leads_report is not STABLE');
  end if;

  if body is null then
    problems := array_append(problems, 'leads_report has no readable body');
  end if;

  /*
   * 4b. The pinned search_path, which is what stops a schema on the caller's
   *     own path shadowing `public` inside a DEFINER function.
   *
   *     ⚠ `LIKE 'search_path=%'` AGAINST `proconfig`, NEVER array containment
   *     and never `pg_get_functiondef()`. Both wrong forms have already cost
   *     this repo a false alarm, and 0035:340-358 writes the lesson out in
   *     full: `pg_get_functiondef()` normalises the clause to `SET search_path
   *     TO ''`, so the string `search_path=` never appears in it at all; and
   *     `proconfig @> array['search_path=']` is containment, true only for an
   *     element spelled EXACTLY that, while Postgres flattens an empty
   *     search_path with quoting and stores `search_path=""`. The invariant is
   *     that the clause is PRESENT, not how it is spelled - what it pins to is
   *     the `set search_path = ''` on §2's create, which is where that
   *     decision belongs.
   */
  if not exists (
    select 1
      from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
      cross join lateral unnest(coalesce(p.proconfig, '{}'::text[]))
        as cfg(setting)
     where ns.nspname = 'public'
       and p.proname = 'leads_report'
       and cfg.setting like 'search_path=%'
  ) then
    problems := array_append(
      problems,
      'leads_report no longer sets search_path = '''' - a DEFINER function must not resolve names off the caller''s path'
    );
  end if;

  /*
   * 4c. ⚠ THE COLUMN LIST, BY NAME, STILL AT EIGHT AND STILL IN ORDER. This
   *     file promises not to move the shape, and this is the check that keeps
   *     the promise. Asserted as an ordered array rather than as a count, so a
   *     reordering is caught too: order IS the row shape.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = fn;

  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report returns %s, expected exactly (rep_id, rep_name, source_name, total, approved, pending, admission, verified)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  /*
   * 4d. ⚠ STILL NO CONTACT COLUMN. 0079 said this twice on purpose and 0082
   *     kept the second saying; it is kept again, verbatim, for the same
   *     reason. 4c would already catch an added column, but it reports it as
   *     "the column list changed", and the next reader's instinct on seeing
   *     that is to update the expected list. This one names the actual harm: a
   *     team lead reads every row of this function in full, so there is
   *     nothing above it to withhold a phone number.
   */
  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name', 'candidate_id', 'user_id')
  ) then
    problems := array_append(
      problems,
      'leads_report returns a contact column - a team lead reads this report in full, so there is nothing above it to withhold one'
    );
  end if;

  /*
   * 4e. ⚠ THE CHECK THIS MIGRATION EXISTS TO MAKE. The three positive values
   *     are each named in the body, one at a time so the message says WHICH
   *     one went missing - a count that silently drops `EMAIL VERIFIED` is
   *     2,838 leads short on the client's current export and looks entirely
   *     plausible on the screen.
   */
  foreach val in array array['MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED']::text[] loop
    if body not like '%' || val || '%' then
      problems := array_append(problems, format(
        'leads_report''s verified count does not name %s - the three positive values are the whole of the fix', val));
    end if;
  end loop;

  --     And the old predicate is actually gone. Said separately from the three
  --     above: a body carrying both would compile, count correctly, and leave
  --     the next reader unable to tell which line was live.
  if body like '%ilike ''Verified''%' then
    problems := array_append(
      problems,
      'leads_report still compares verification_status against the bare word ''Verified'' - that predicate matches none of the four values the export holds'
    );
  end if;

  /*
   *     ⚠ AND IT IS THE FOLDED `in` LIST, NOT A WILDCARD. This one assertion
   *     carries two guarantees and is written as one string because a form
   *     that satisfies it cannot be either failure:
   *
   *       `upper(btrim(...))`  the fold. Without it a differently-cased value
   *                            out of a future export - `Both Verified` - would
   *                            miss the list silently.
   *       ` in (`              which a wildcard form could not also be. The
   *                            tempting one-character "fix" to this count is
   *                            `like '%VERIFIED%'`, and that matches
   *                            `NOT VERIFIED` too: it would report all 80,012
   *                            leads as verified, which is a far worse answer
   *                            than the zero this file replaces.
   */
  if body not like '%upper(btrim(l.verification_status)) in (%' then
    problems := array_append(
      problems,
      'leads_report''s verified count is not a folded `upper(btrim(verification_status)) in (...)` list - either the case fold is gone, or it has become a wildcard match, and %VERIFIED% also matches NOT VERIFIED'
    );
  end if;

  /*
   * 4f. ⚠ EXACTLY ONE OVERLOAD. `create or replace` matches on the argument
   *     list, so a version of this file that had added a parameter would have
   *     CREATED A SECOND FUNCTION rather than replacing the first - and
   *     PostgREST, which calls by name, would then be free to pick either. The
   *     app would read a corrected count or the old zero depending on how the
   *     call was shaped, which is the hardest class of bug to see from a
   *     screen. 0026's `count(*) = 1` check, for the same reason.
   */
  select count(*) into overloads
    from pg_proc pr
    join pg_namespace ns on ns.oid = pr.pronamespace
   where ns.nspname = 'public'
     and pr.proname = 'leads_report';

  if overloads <> 1 then
    problems := array_append(problems, format(
      'public.leads_report has %s overloads, expected exactly 1 - PostgREST calls by name and would be free to pick either', overloads));
  end if;

  /*
   * 4g. ⚠ THE SCOPING CLAUSE IS STILL IN THE BODY. DEFINER bypasses RLS, so
   *     `supervises()` is not one defence among several here - it is the only
   *     one. A body without it returns every rep's counts to every caller.
   *     Re-asserted because §2 rewrote the whole body.
   */
  if body not like '%supervises%' then
    problems := array_append(
      problems,
      'leads_report no longer calls supervises() - as a DEFINER function it would then report every rep to every caller'
    );
  end if;

  if body not like '%is_rep()%' then
    problems := array_append(
      problems,
      'leads_report no longer refuses a rep outright - 0079 added not is_rep() so the refusal is stated rather than an accident of the mapping'
    );
  end if;

  -- And it still counts `l.id` rather than `*`, which is what makes a mapped
  -- source with no leads report 0 instead of 1. See 0079 §2.
  if body not like '%count(l.id)%' then
    problems := array_append(
      problems,
      'leads_report no longer counts l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads'
    );
  end if;

  if body not like '%left join public.leads%' then
    problems := array_append(
      problems,
      'leads_report no longer LEFT JOINs public.leads - an inner join makes a mapped source with no leads vanish from the report entirely'
    );
  end if;

  /*
   * 4h. ⚠ THE OTHER THREE COUNTS ARE UNTOUCHED. This file corrects ONE
   *     predicate; the failure it guards here is somebody "finishing the job"
   *     by also rewriting the admission count or the payment split, both of
   *     which are correct. `admission` in particular reads 0 for a true reason
   *     - the column is absent from the export - and a predicate change would
   *     be inventing a figure rather than fixing one.
   */
  if body not like '%l.admission_status ilike ''Admitted''%' then
    problems := array_append(
      problems,
      'leads_report''s admission count is no longer 0082''s bare-literal match on admission_status - 0098 must not touch it; its zero is honest, because the export carries no admission column'
    );
  end if;

  /*
   *     ⚠ CORRECTED BY MIGRATION 0100, AND THIS PARAGRAPH IS THE RETRACTION.
   *
   *     This check used to read `not like '%ilike ''Payment Approved''%'`, and
   *     it was WRONG in a way worth recording rather than quietly editing out:
   *     0095 §F had already widened the split to
   *     `ilike any (array['Payment Approved', 'Approved'])`, and §2 of THIS
   *     file reverted that by copying "every other line" from 0082 - which
   *     predates §F. So the assertion passed exactly when the regression was
   *     present. An assertion written to stop this file touching the payment
   *     split ended up certifying that it had.
   *
   *     0100 restores §F's arrays. The check now accepts EITHER spelling,
   *     which is the property this section was actually reaching for: the
   *     split must still be a bare-literal match on `payment_status` and must
   *     not have been pointed at a third thing or at a wildcard.
   *
   *     ⚠ IT IS NOT POINTED AT THE ARRAY FORM ALONE, and that is not timidity.
   *     §2 above writes the single literals, so a check for the arrays would
   *     fire on the very body this same file created three lines earlier and
   *     0098 would fail its own fresh apply. The ordering the guards allow is
   *     0098 then 0100 - §1d refuses any body already naming MOBILE VERIFIED -
   *     so this is only ever evaluated against 0098's own output, and 0100's
   *     §4a is what asserts the arrays once they are there.
   *
   *     Precedent for editing a shipped migration this way: 0021, which is
   *     comment-only and retracts the "DORMANT" notice 0017 wrote onto
   *     `public.targets`. What a file DID is never rewritten; a claim that has
   *     become false is corrected where the next reader will find it.
   */
  if not (
       (body like '%l.payment_status ilike ''Payment Approved''%'
        and body like '%l.payment_status ilike ''Payment Pending''%')
       or (position('''Payment Approved'', ''Approved''' in body) > 0
           and position('''Payment Pending'', ''Pending''' in body) > 0)
     ) then
    problems := array_append(
      problems,
      'leads_report''s payment split is neither 0082''s two single ilike literals nor 0095 section F''s two arrays - 0098 must not touch it, and 0100 restores section F; a third form means somebody has edited it by hand'
    );
  end if;

  -- And no wildcard, whichever of the two forms it is in. `%Approved%` would
  -- count "Payment Not Approved" as approved - the opposite of the truth,
  -- plausibly - and would break `approved <= total`, which is what makes the
  -- screen's "Other" remainder a real figure.
  -- position(), NOT like: percent signs meant to be literal are themselves
  -- LIKE wildcards, so the obvious spelling matches the legitimate
  -- `ilike 'Payment Approved'` and fails on a correct body. 0100 section 4b
  -- records the failed apply that found this out.
  if position('''%' in body) > 0 or position('%''' in body) > 0 then
    problems := array_append(
      problems,
      'leads_report contains a wildcard pattern literal - a percent-wrapped payment pattern matches "Payment Not Approved" and breaks approved <= total'
    );
  end if;

  -- 4i. Grants, both halves. A replace keeps the ACL rather than dropping it,
  --     so this is a restatement rather than a repair - but an unasserted
  --     property is how one goes missing.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;

  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute leads_report - every admin and team lead would read "permission denied" on /leads/report'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0098 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0098 applied: leads_report()''s verified count now names MOBILE VERIFIED, '
    'EMAIL VERIFIED and BOTH VERIFIED, folded for case, instead of the bare '
    'word "Verified" that matched none of them. Same eight COUNT-ONLY columns '
    'in the same order, same single overload, still DEFINER and STABLE with an '
    'empty search_path, still scoped through supervises() and not is_rep(), '
    'still LEFT JOINing and counting l.id, admission and the payment split '
    'untouched, executable by authenticated and denied to anon.';
end $$;

commit;
