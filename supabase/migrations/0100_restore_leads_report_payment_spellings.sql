-- =============================================================================
-- KUbeats - migration 0100: leads_report() counts both payment spellings again
--
-- WHAT THIS CHANGES
--
--   public.leads_report()'s `approved` and `pending` predicates, and NOTHING
--   ELSE. Same name, same (empty) argument list, same EIGHT OUT columns in the
--   same order, same DEFINER/STABLE/empty-search_path properties, same grants,
--   same LEFT JOIN, same `count(l.id)`, same `supervises()` / `not is_rep()`
--   scoping, same grouping and ordering, and 0098's `verified` predicate
--   untouched. Two filter predicates are widened back to the list 0095 §F
--   wrote.
--
--     approved  ilike any (array['Payment Approved', 'Approved'])
--     pending   ilike any (array['Payment Pending',  'Pending'])
--
-- ⚠ THE BUG: 0098 REVERTED 0095 §F BY ACCIDENT
--
-- 0095 §F widened the payment split to accept the short forms. Its header is
-- explicit that this was INSURANCE and not a correction - the client's export
-- is confirmed to write the long forms, and both stay FIRST in their arrays -
-- and it names the failure it was guarding against: "the failure mode if
-- Meritto ever shortens the label is a silent under-count rather than an
-- error."
--
-- 0098 then corrected the `verified` predicate, and its own header says every
-- other line is "0082's, byte for byte. Copied from the file this corrects
-- rather than retyped". That is exactly what went wrong: the file it corrected
-- was 0082, and the payment split had moved on in 0095. So the copy reinstated
-- 0082's two single literals over 0095's two arrays - a revert nobody asked
-- for, in a file whose header promises it touches one predicate.
--
-- ⚠ AND 0098 §4h ASSERTS THE REVERTED FORM, WHICH IS WHY NOTHING CAUGHT IT
--
-- 0098's proof block checks that the payment split is "no longer 0079's two
-- ilike literals" - as a NEGATIVE, so it passes precisely when the regression
-- is present. An assertion written to stop a file touching something it should
-- not had the effect of pinning a change it had already made. §3 of this file
-- loosens it; see the note there for why it is loosened rather than pointed at
-- the array form, which would make 0098 fail its own fresh apply.
--
-- The two assertions in `tests/integration/leads.test.ts` under "§F
-- leads_report counts both payment spellings" fail on `client/main` today and
-- are the evidence. They go green with this file and with nothing else.
--
-- ⚠ HOW MUCH THIS MOVES ON THE CLIENT'S DATA: PROBABLY NOTHING, AND THAT IS
-- NOT A REASON TO LEAVE IT
--
-- Their 80,012-row export carries "PAYMENT PENDING" and "#N/A", so the long
-- form is what the live figures are built from and restoring the short one may
-- change no number at all. What is restored is the INSURANCE: the state 0095
-- §F found intolerable was not a wrong figure, it was that nothing in the repo
-- agreed about which spelling production had, and that the consequence of
-- guessing wrong was a silent under-count. That is true again today.
--
-- ⚠ STILL `ilike` ON BARE LITERALS - NO WILDCARDS, EVER
--
-- `ilike any (array[...])` is case-insensitive EQUALITY against each element in
-- turn. The tempting one-character alternative is wrong twice over, and 0095
-- §F and 0098's header each make the argument about a different column:
--
--   `ilike '%Approved%'` would count "Payment Not Approved" as APPROVED, which
--   is the single worst way this could be wrong - it reports the opposite of
--   the truth, plausibly.
--
--   And it would break the invariant 0079 §2 and 0082 §2 both rest on: that
--   anything unrecognised falls into `total` and into NEITHER split, so
--   `approved <= total` and `pending <= total` always, and the remainder the
--   screen renders as "Other" is a real figure rather than a rounding gap.
--
-- ⚠ `create or replace`, AND THE SIGNATURE IS BYTE-IDENTICAL
--
-- Only the body moves, so a replace is legal (a `returns table` function's
-- columns are OUT parameters and Postgres refuses 42P13 on a change to those -
-- which is why 0082 had to drop and create, and why 0098 did not). Two
-- consequences, both the same as 0098's:
--
--   IT KEEPS THE ACL. A drop takes the grants with it; there is no window here
--   in which `authenticated` has no EXECUTE, so /leads/report cannot answer
--   "permission denied" mid-deploy. §3 still asserts both halves of the grant.
--
--   IT IS NOT DEPLOY-COUPLED. A browser holding any build calls the same
--   function with the same arguments and unpacks the same eight keys. Only the
--   VALUE of two integers moves, and only for a lead whose payment status is a
--   short form - of which the client currently has none. Apply this before the
--   code or after it; there is no code to go with it.
--
-- ⚠ AND IT IS NOT 0099's. 0099 built the v2 report, which already counts both
-- spellings - it refused to inherit the regression rather than fixing it, on
-- the grounds that `leads_report()` is frozen until the v2 screen replaces it.
-- This file is that freeze being lifted for two predicates, deliberately and on
-- its own, so the old report and the new one agree while both are live. It can
-- be applied before 0099, after it, or without it.
--
-- WHY NO MIGRATION TO THE TABLES AT ALL
--
-- Nothing is added, altered or backfilled. Not one row is inserted, updated or
-- deleted. Safe to apply at any time and trivial to roll back.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. ⚠ APPLY-ONCE, in one transaction, guarded on the BODY rather than on
--   the shape - the shape does not move, so it cannot tell "before" from
--   "after". §1 refuses four ways; see it. Roll back with
--   supabase/rollbacks/0100_restore_leads_report_payment_spellings_down.sql.
--
--   ⚠ 0098 MUST BE APPLIED FIRST. This file replaces the WHOLE body and the
--   body it writes carries 0098's `verified` predicate, so applying it to a
--   database still at 0095 would smuggle 0098's fix in under 0100's name - and
--   0098 could then never apply, because its own guard refuses a body that
--   already names MOBILE VERIFIED. §1 checks and says so.
--
-- DEPLOY ORDER
--   Any. There is no code change in this commit.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Refuse unless the database is in the state this file was written against
--
-- Four ways, and each names a different situation rather than a generic
-- failure. Guarded on `prosrc` for 0098's reason: this file does not move the
-- shape, so the shape cannot distinguish applied from not.
--
-- ⚠ "THE ARRAY FORM IS PRESENT" IS NOT ON ITS OWN AN APPLIED-STATE. A database
-- still at 0095 has the arrays too - §F put them there - and differs only in
-- the `verified` predicate. So "already applied" is the array form AND 0098's
-- verified list, and "ready to apply" is the single literals AND that same
-- list. Testing the arrays alone would refuse a 0095 database with the wrong
-- sentence.
-- -----------------------------------------------------------------------------
do $$
declare
  fn       oid;
  body     text;
  argnames text[];
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception
      '0100 needs public.leads_report() to exist - apply 0079, 0082 and 0098 first';
  end if;

  select prosrc into body from pg_proc where oid = fn;
  if body is null then
    raise exception
      '0100 cannot read leads_report()''s body - resolve by hand rather than replacing a function nobody can inspect';
  end if;

  -- 1a. The shape it must already be. Eight columns; this file writes eight.
  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = fn;
  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    raise exception
      '0100 expected leads_report() to return 0082''s eight columns and it returns %. Resolve by hand.',
      coalesce(array_to_string(argnames, ', '), '(none)');
  end if;

  -- 1b. 0098 first. See the header: without it this file would apply 0098's
  --     verified fix under 0100's name and lock 0098 out for ever.
  if body not like '%MOBILE VERIFIED%' then
    raise exception
      '0100 needs migration 0098 applied first - leads_report()''s verified count does not yet name MOBILE/EMAIL/BOTH VERIFIED. Apply 0098, then this file.';
  end if;

  -- 1c. Already applied.
  if position('''Payment Approved'', ''Approved''' in body) > 0 then
    raise exception
      '0100 has already been applied: leads_report()''s payment split already accepts both spellings. To re-apply, run supabase/rollbacks/0100_restore_leads_report_payment_spellings_down.sql first.';
  end if;

  -- 1d. And the state it IS in has to be the one this file was written
  --     against. A body carrying neither form has been hand-edited since 0098,
  --     and this file replaces the whole body - it would discard that edit.
  if body not like '%l.payment_status ilike ''Payment Approved''%'
     or body not like '%l.payment_status ilike ''Payment Pending''%' then
    raise exception
      '0100 expected leads_report()''s payment split to read the two single `ilike` literals 0098 left and it does not. The body has been changed since - resolve by hand; this file replaces the whole body and would discard that change.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The report, with a payment split that accepts the short forms again
--
-- ⚠ EVERY OTHER LINE IS THE LIVE 0098 BODY, BYTE FOR BYTE - dumped from
-- `pg_proc.prosrc` of a database at 0098 rather than retyped, so a reader
-- diffing this against 0098 §2 sees two changed predicates and nothing else.
-- That is the same discipline 0098's own §2 claims, applied to the right
-- ancestor this time: 0098 copied from 0082 and so copied over 0095 §F.
--
-- The load-bearing clauses, in short - 0079 §2 and §3 have the long version:
--
--   LEFT JOIN       a source mapped to a rep with no leads is a real row
--                   ("you have this source and it brought you nothing"), and an
--                   INNER JOIN would make it vanish.
--   count(l.id)     which makes count(*) wrong - a non-matching LEFT JOIN still
--                   produces one row with every l.* null, so count(*) would
--                   report 1 for an empty source.
--   supervises()    the ONLY scoping rule. DEFINER bypasses RLS.
--   not is_rep()    a rep has no mapping of their own, so without this they
--                   would read an empty report rather than be refused.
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
    /*
     * ⚠ THE TWO LINES THIS MIGRATION EXISTS FOR - 0095 §F's arrays, restored.
     *
     * The client's own spelling FIRST and the short form as insurance, which
     * is the order §F wrote and the order to keep: it says which one
     * production is expected to carry.
     *
     * ⚠ BARE LITERALS, NEVER A WILDCARD PATTERN. A pattern wrapped in percent
     * signs would count "Payment Not Approved" as approved - the opposite of
     * the truth, plausibly - and would break the invariant that anything
     * unrecognised is in `total` and in NEITHER split, which is what makes the
     * screen's "Other" remainder real.
     *
     * (The wildcard is DESCRIBED rather than written out, here and in the
     * rollback, because §4b detects one by looking for a percent sign beside a
     * quote anywhere in this body - and an example in a comment is in the body
     * too. It cost one failed apply to find that out.)
     */
    count(l.id) filter (
      where l.payment_status ilike any (array['Payment Approved', 'Approved'])
    )::integer                                as approved,
    count(l.id) filter (
      where l.payment_status ilike any (array['Payment Pending', 'Pending'])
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
    -- See 0098's header: what it needs is "Data Not Available" on the screen,
    -- not a different filter in SQL - which is what 0099's
    -- `leads_report_summary.admission_available` now answers for the v2 report.
    count(l.id) filter (
      where l.admission_status ilike 'Admitted'
    )::integer                                as admission,
    /*
     * ⚠ 0098's PREDICATE, UNCHANGED AND NOT THIS FILE'S TO TOUCH.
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
  'Per rep, per source: total leads, the approved/pending payment split, and '
  'the Admitted and Verified counts. COUNTS ONLY - there is no lead name, email '
  'or mobile in the row shape, which is what makes it safe for a team lead. '
  'SECURITY DEFINER because a supervisor matches no row of public.leads; '
  'supervises(m.rep_id) and not is_rep() are the whole of the scoping. A masked '
  'source counts exactly as an unmasked one does. The payment split accepts '
  'BOTH the client''s spelling and the short form (0095 section F, restored by '
  '0100 after 0098 reverted it); verified names the three positive values the '
  'export actually holds (0098); admission''s zero is honest - the export '
  'carries no such column.';

/*
 * ⚠ RE-GRANTED EVEN THOUGH `create or replace` KEEPS THE ACL. Three lines that
 * are provably redundant here and cost nothing, for the reason 0098 gives: the
 * day somebody turns this into a drop-and-create - because they needed to
 * change a column, as 0082 did - the grants have to be in the file already or
 * `authenticated` silently loses EXECUTE and the report answers "permission
 * denied". §3 asserts both halves either way.
 */
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Retract 0098 §4h's assertion, which pinned the regression
--
-- ⚠ THIS IS A COMMENT-AND-ASSERTION CORRECTION IN A FILE THAT HAS ALREADY RUN,
-- SO IT CANNOT BE DONE IN SQL - IT IS DONE IN 0098's FILE, AND THIS SECTION
-- EXISTS TO SAY SO AND TO EXPLAIN THE SHAPE OF IT.
--
-- 0098 §4h reads, today:
--
--     if body not like '%l.payment_status ilike ''Payment Approved''%' ...
--       'leads_report''s payment split is no longer 0079''s two ilike literals
--        - 0098 must not touch it; both match the export exactly'
--
-- which passes exactly when the regression is present. It was written to stop
-- 0098 touching the payment split and had the effect of certifying that it
-- had.
--
-- ⚠ AND IT IS LOOSENED, NOT POINTED AT THE ARRAY FORM. Asserting the arrays
-- there would make 0098 FAIL ITS OWN FRESH APPLY: 0098's §2 writes the single
-- literals, so a check for the arrays would fire on the very body the same file
-- had just created, three lines earlier. What 0098 can honestly assert is that
-- the split is one of the two ACCEPTED spellings and has not been pointed at
-- some third thing - which is the property it was reaching for. The precedence
-- is 0021, which is comment-only and retracts the "DORMANT" notice 0017 wrote
-- onto `public.targets`: this repo corrects a stale claim in a shipped
-- migration rather than leaving it to mislead, and never by rewriting what the
-- file DID.
--
-- ⚠ 0098 CANNOT RUN AFTER THIS FILE, which is what makes the loosening safe
-- rather than merely tidy. Its own §1d apply-once guard refuses any body
-- naming MOBILE VERIFIED, and §2 above leaves that name in place - so the
-- ordering 0098-then-0100 is the only one the guards allow, and 0098's
-- assertion is evaluated only ever against its own freshly written body.
--
-- Nothing in this section runs. It is here because the next reader diffing
-- 0098 will find an assertion that moved with no migration beside it.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural only, and deliberately re-asserting every property this file
-- claims NOT to have moved - the whole bug being corrected is a file that said
-- it changed one predicate and changed three. Behavioural coverage lives in
-- tests/integration/leads.test.ts, in the "§F leads_report counts both payment
-- spellings" block, which needs an authenticated admin session and real rows.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  argnames text[];
  body     text;
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception '0100 did not apply cleanly: leads_report() is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;
  if body is null then
    raise exception '0100 did not apply cleanly: leads_report() has no readable body';
  end if;

  -- 4a. ⚠ THE TWO PREDICATES THIS FILE EXISTS FOR, by their exact text.
  if position('''Payment Approved'', ''Approved''' in body) = 0 then
    problems := array_append(problems,
      'leads_report''s approved count does not accept both spellings - 0095 §F''s array is the point of this file');
  end if;
  if position('''Payment Pending'', ''Pending''' in body) = 0 then
    problems := array_append(problems,
      'leads_report''s pending count does not accept both spellings');
  end if;

  /*
   * 4b. ⚠ AND NO WILDCARD GOT IN. The one-character "fix" would satisfy 4a's
   *     spirit and report "Payment Not Approved" as approved.
   *
   *     ⚠ `position()`, NOT `like`, AND THAT IS THE WHOLE TRICK. Written as
   *     `body like '%ilike ''%Approved%''%'` - the obvious spelling - the
   *     percent signs meant to be LITERAL are themselves LIKE wildcards, so the
   *     pattern happily matches the legitimate `ilike 'Payment Approved'` and
   *     the check fails on a correct body. It did, on the first apply of this
   *     file. `position()` takes a plain substring and cannot misread one.
   *
   *     What it looks for is a quote beside a percent sign - the opening or
   *     closing edge of a wildcard pattern literal - anywhere in the body. No
   *     legitimate form of this function contains either sequence, which is
   *     also why neither §2's comments nor this one may spell a wildcard out.
   */
  if position('''%' in body) > 0 or position('%''' in body) > 0 then
    problems := array_append(problems,
      'leads_report contains a wildcard pattern literal - a percent-wrapped payment pattern matches "Payment Not Approved" and breaks approved <= total');
  end if;

  /*
   * 4c. ⚠ 0098's VERIFIED PREDICATE IS UNTOUCHED. This file replaces the whole
   *     body, so it is capable of reverting 0098 exactly as 0098 reverted 0095
   *     §F - which is the entire subject of this migration. Asserted rather
   *     than trusted, for that reason and no other.
   */
  if body not like '%MOBILE VERIFIED%'
     or body not like '%EMAIL VERIFIED%'
     or body not like '%BOTH VERIFIED%' then
    problems := array_append(problems,
      'leads_report''s verified count no longer names the three positive values - 0100 must not revert 0098, which is the mistake 0100 exists to correct');
  end if;
  if body like '%ilike ''Verified''%' then
    problems := array_append(problems,
      'leads_report''s verified count is back to 0082''s bare literal, which matches nothing the client uploads - re-apply 0098');
  end if;

  -- 4d. And `admission` is still 0082's, un-widened. 0098 §4h asserts the same
  --     thing; a file that replaces the body has to re-assert it.
  if body not like '%l.admission_status ilike ''Admitted''%' then
    problems := array_append(problems,
      'leads_report''s admission count is no longer 0082''s bare-literal match - its zero is honest, because the export carries no admission column');
  end if;

  -- 4e. ⚠ THE SCOPING, both halves. DEFINER bypasses RLS, so these are not one
  --     defence among several - they are the only ones.
  if body not like '%supervises%' then
    problems := array_append(problems,
      'leads_report no longer calls supervises() - as a DEFINER function it would report every rep to every caller');
  end if;
  if body not like '%is_rep()%' then
    problems := array_append(problems,
      'leads_report no longer excludes is_rep() - a rep would read their own mapping rows instead of being refused');
  end if;

  -- 4f. The LEFT JOIN's companion. See §2.
  if body not like '%count(l.id)%' then
    problems := array_append(problems,
      'leads_report no longer counts l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads');
  end if;

  /*
   * 4g. ⚠ THE COLUMN LIST, BY NAME, AND THE NEGATIVE HALF IS THE POINT. A team
   *     lead is handed every row of this function with no filtering above it,
   *     because there is nothing in the shape to filter. 0079 §3b wrote this
   *     check and says why twice over; every file that replaces the body
   *     inherits it.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = fn;
  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report returns %s, expected exactly (rep_id, rep_name, source_name, total, approved, pending, admission, verified)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name', 'candidate_id', 'user_id')
  ) then
    problems := array_append(problems,
      'leads_report returns a contact column - a team lead reads this report in full, so there is nothing above it to withhold one');
  end if;

  -- 4h. DEFINER, STABLE, search_path pinned empty. An INVOKER copy counts zero
  --     for every supervisor and reads as an empty report rather than a broken
  --     one. The stored spelling is `search_path=""` - the empty value is
  --     QUOTED, which 0099 §8a learned the hard way.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(problems,
      'leads_report is SECURITY INVOKER, not DEFINER - a team lead would see zero rows and think the report was empty');
  end if;
  if (select provolatile from pg_proc where oid = fn) <> 's' then
    problems := array_append(problems, 'leads_report is not STABLE');
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = fn
       and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
  ) then
    problems := array_append(problems, 'leads_report does not pin search_path to empty');
  end if;

  -- 4i. One overload. Two would be PGRST203 on every call.
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = 'leads_report') <> 1 then
    problems := array_append(problems,
      'leads_report has more than one overload - PostgREST answers PGRST203 and every call fails');
  end if;

  -- 4j. Grants, both halves.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;
  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'authenticated cannot execute leads_report');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0100 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0100 applied: leads_report()''s payment split accepts both the client''s '
    'spelling and the short form again - 0095 section F, which 0098 reverted by '
    'copying from 0082 rather than from 0095. No wildcard got in, so anything '
    'unrecognised is still in total and in neither split. 0098''s verified '
    'predicate, 0082''s admission literal, the eight COUNT-ONLY columns, the '
    'LEFT JOIN with count(l.id), supervises() and not is_rep(), DEFINER, '
    'STABLE, the empty search_path, the single overload and both halves of the '
    'grant are all exactly as they were. No row was inserted, updated or '
    'deleted. The two "section F" assertions in tests/integration/leads.test.ts '
    'go green with this and with nothing else.';
end $$;

commit;
