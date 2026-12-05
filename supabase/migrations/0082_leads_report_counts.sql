-- =============================================================================
-- KUbeats - migration 0082: Admission and Verified counts on the leads report
--
-- WHAT THIS CHANGES
--
--   public.leads_report() gains two columns, `admission` and `verified`,
--   appended after `pending`. Everything else about it is unchanged: the same
--   join, the same `supervises()` scoping, the same payment split, the same
--   grouping and ordering, the same DEFINER/STABLE/empty-search_path
--   properties, the same grants.
--
-- ⚠ COUNTS ONLY, STILL. 0079's §3b asserts the column list BY NAME and says
-- why: a team lead is handed every row of this function with no filtering above
-- it, because there is nothing in the shape to filter. That property is
-- preserved here and is the reason this migration may exist at all - the two
-- new columns are INTEGERS. Eight columns, two identifiers and six counts, and
-- still no lead's name, email or mobile anywhere in the shape. §4 re-asserts
-- the negative check 0079 wrote, against the new list.
--
-- ⚠ THESE TWO COUNTS READ THE LEADS' OWN FIELDS, NOT PAYMENT, AND THE
-- INDEPENDENCE IS THE POINT
--
--   admission   leads.admission_status    ilike 'Admitted'   (column: 0078)
--   verified    leads.verification_status ilike 'Verified'   (column: 0081)
--
-- Neither predicate mentions `payment_status` and neither is derived from
-- `approved`. A lead may be Admitted with payment still pending, and verified
-- with no payment row at all - those are different questions about the same
-- person, and deriving one from the other would silently answer the wrong one.
-- §4 asserts both column names are in the body for exactly that reason: the
-- obvious wrong "fix" to a count that reads zero is to point it at the payment
-- column that has data.
--
-- ⚠ `ilike` ON A BARE LITERAL, NO WILDCARDS - the payment split's pattern,
-- deliberately copied. Both columns are FREE TEXT out of somebody else's CRM
-- (`leads.verification_status`'s own comment in 0081 says so: "Free text - not
-- a vocabulary, not joined to anything"), so this is case-insensitive EQUALITY
-- against the one value the client named, and anything else - a second
-- admission state, a blank cell, a value their report author renamed - lands in
-- `total` and in NEITHER new column. So `admission <= total` and
-- `verified <= total` always, and the difference is "everything else", exactly
-- as 0079 argued for the payment pair. A made-up second bucket would be a
-- column the client never asked for, and folding an unrecognised value into the
-- counted one would overstate the figure a supervisor is measured on.
--
-- `replace_leads()` already `btrim`s every cell, so leading and trailing
-- whitespace cannot defeat either comparison.
--
-- ⚠ BOTH COUNTS READ 0 UNTIL DATA ARRIVES, AND THAT IS NOT A BUG. Both columns
-- are populated from the client's Meritto export and both are empty in every
-- environment today - the one real export in the tree carries `Admission
-- Status` blank in all 480 rows and no `Verification Status` column at all.
-- A zero here means "the upload did not carry that value", which is a true
-- answer. Nothing is backfilled and nothing is defaulted: see 0081 §1 for why
-- a default on either column would be a lie written into four hundred and
-- eighty rows.
--
-- ⚠ DROP THEN CREATE, BECAUSE THE RETURN SHAPE MOVES
--
-- `create or replace function` CANNOT change a function's OUT columns - a
-- `returns table` function's columns are OUT parameters, and Postgres refuses
-- with 42P13 "cannot change return type of existing function". So this is a
-- drop and a fresh create inside one transaction, which is why it is here as a
-- migration rather than as an edit to 0079.
--
-- ⚠ DROPPING A FUNCTION DROPS ITS GRANTS WITH IT. §3 re-applies all three
-- (revoke from public, revoke from anon, grant to authenticated). Leaving them
-- out would not fail anything at apply time - it fails later, on the screen,
-- as "permission denied for function leads_report" to every admin and team
-- lead at once. §4 asserts both halves, the same way 0079's §3d does.
--
-- ⚠ APPLY-ONCE, AND §1 IS WHAT MAKES IT SO. 0079 got that property from a bare
-- `create` that fails on a second run; this file cannot, because a drop-then-
-- create is naturally repeatable. So §1 asserts the function is currently at
-- SIX columns, which is true exactly once: the second run finds eight and stops
-- with a sentence that says it has already been applied, rather than silently
-- rebuilding what is already there.
--
-- ⚠ DO NOT "FIX" 0079's OR 0081's SIX-COLUMN ASSERTIONS
--
-- Both files assert that `leads_report()` returns exactly six columns -
-- 0079:245-252 (by name) and 0081:703-709 (by count). Both of those DO blocks
-- run at THEIR OWN apply time, which is before this one, so the in-order
-- sequence is consistent and neither needs touching:
--
--   0079 creates it with six        -> its own assertion passes
--   0081 widens `leads`, not this   -> its "0081 must not have widened it"
--                                      check passes, still six
--   0082 widens it to eight         -> §4 below asserts eight
--
-- Neither assertion checks FINAL state, and editing a migration that has
-- already been applied somewhere is how a schema and its history stop agreeing.
-- Verified by applying 0078 -> 0079 -> 0081 -> 0082 in order on a clean
-- database, and by rolling 0082 back and re-applying it.
--
-- WHY NO MIGRATION TO THE TABLES AT ALL
--
-- Nothing is added, altered or backfilled. `admission_status` is 0078's column
-- and `verification_status` is 0081's, both already present, both already
-- returned by `my_leads()`. This file redefines one function and touches no
-- row, which is what makes it safe to apply at any time and trivial to roll
-- back.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. Roll back with
--   supabase/rollbacks/0082_leads_report_counts_down.sql, which restores the
--   six-column form.
--
--   ⚠ 0078, 0079 AND 0081 MUST ALL BE APPLIED FIRST. The body names both new
--   columns, and with `check_function_bodies` at its default `on` a
--   `language sql` body is parsed at CREATE time - so a database missing
--   `verification_status` would fail here with a raw "column does not exist"
--   pointing into the middle of a function definition. §1 asks first so the
--   failure names the migration to go and apply.
--
-- DEPLOY ORDER
--   MIGRATION FIRST, THEN THE CODE. `getLeadsReport()` reads the two new
--   fields off every row; shipped against the six-column function they arrive
--   `undefined` and the screen renders "NaN" in six places. The reverse order
--   is harmless: the eight-column function hands two extra fields to a build
--   that ignores them. This is the usual direction, unlike 0027 and 0033.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Preconditions, and the apply-once guard
--
-- Checked before the drop rather than only in §4, so a wrong starting state
-- costs nothing: the transaction aborts with the cause named while the existing
-- six-column function is still in place.
--
-- array_append() throughout: see 0032, 0035, 0041 and 0079 for why `||` on a
-- text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report.
-- -----------------------------------------------------------------------------
do $$
declare
  missing  text[] := '{}';
  col      text;
  argnames text[];
begin
  -- 1a. The function has to be here to be widened, and it has to be 0079's.
  if to_regprocedure('public.leads_report()') is null then
    raise exception
      '0082 needs migration 0079 applied first: public.leads_report() does not exist';
  end if;

  -- 1b. Both source columns. Named one at a time so the message says WHICH.
  foreach col in array array['admission_status', 'verification_status']::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name   = 'leads'
         and column_name  = col
    ) then
      missing := array_append(missing, format('public.leads.%s', col));
    end if;
  end loop;

  if array_length(missing, 1) > 0 then
    raise exception
      '0082 needs migrations 0078 and 0081 applied first. Missing: %',
      array_to_string(missing, ', ');
  end if;

  /*
   * 1c. ⚠ THE APPLY-ONCE GUARD. See the header: a drop-then-create is
   *     repeatable by nature, so this is what gives the file the fail-loudly
   *     property 0079 got from its bare `create`. A second run finds eight
   *     columns and stops here.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = to_regprocedure('public.leads_report()');

  if argnames = array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    raise exception
      '0082 has already been applied: leads_report() already returns admission and verified';
  end if;

  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending'
     ]::text[] then
    raise exception
      '0082 expected 0079''s six-column leads_report() to widen, found (%). Resolve by hand - this file will not guess.',
      coalesce(array_to_string(argnames, ', '), '(none)');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The report, two columns wider
--
-- ⚠ EVERY LINE 0079 WROTE IS UNCHANGED. The LEFT JOIN onto `leads`, the
-- `count(l.id)` rather than `count(*)`, the two payment filters, the
-- `supervises()` clause, the `not is_rep()` clause, the group-by and the
-- order-by are all byte-identical, because each of them is load-bearing and
-- 0079's §2 and §3 explain why at length. Read that file before changing any
-- of them; the short version:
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
-- The two new counts are `count(l.id) filter (...)` in the same shape as the
-- payment pair, so they are null-safe on the same non-matching rows for the
-- same reason: a null `admission_status` matches neither the filter nor
-- anything else.
--
-- APPENDED AFTER `pending`, NOT INSERTED. Column ORDER in a `returns table` is
-- the row shape every caller unpacks, and PostgREST hands it back as named JSON
-- keys - but `select *` in SQL, and a future positional consumer, would both
-- silently re-map if these went in the middle. Appending is the only change
-- that cannot reorder anything that already exists.
-- -----------------------------------------------------------------------------
drop function public.leads_report();

create function public.leads_report()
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
  'Per rep, per source: total leads, the approved/pending payment split, and '
  'the Admitted and Verified counts. COUNTS ONLY - there is no lead name, '
  'email or mobile in the row shape, which is what makes it safe for a team '
  'lead. The admission and verified counts read leads.admission_status and '
  'leads.verification_status, NOT payment_status: a lead may be Admitted with '
  'payment pending. SECURITY DEFINER because a supervisor matches no row of '
  'public.leads; supervises(m.rep_id) is the whole of the scoping. A masked '
  'source counts exactly as an unmasked one does.';


-- -----------------------------------------------------------------------------
-- 3. Grants, re-applied
--
-- ⚠ NOT OPTIONAL AND NOT INHERITED. The drop in §2 took the function's whole
-- ACL with it, so without these three lines `authenticated` has no EXECUTE and
-- /leads/report answers "permission denied for function leads_report" to every
-- admin and team lead at once - at apply time nothing looks wrong at all.
-- Same three statements 0079 ended with, for the same reasons: `public` and
-- `anon` are revoked because a signed-out caller must not spend a query on
-- this, and `authenticated` is the whole grant because the SCOPING is
-- `supervises()`'s job and not the grant's.
-- -----------------------------------------------------------------------------
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it landed the way it was meant to
--
-- Structural only, and it is 0079's §3 re-asserted against the new shape plus
-- two checks of its own. Behavioural coverage - that the two counts are right,
-- that they are independent of `payment_status`, that an admin gets every rep,
-- that a team lead gets only their own, that a rep gets nothing and that
-- masking does not move any figure - lives in tests/integration/leads.test.ts,
-- because it needs authenticated sessions in three different roles. The same
-- division 0077, 0078 and 0079 state.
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
    raise exception '0082 did not apply cleanly: leads_report() is missing';
  end if;

  -- 4a. DEFINER, and stable. 0079's reasoning, unchanged: an INVOKER copy
  --     counts zero for every supervisor and reads as an empty report rather
  --     than a broken one, and a VOLATILE one cannot be inlined or cached per
  --     statement. Both properties are re-declared by §2's create, so this
  --     catches a create that was edited and not re-read.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(
      problems,
      'leads_report is SECURITY INVOKER, not DEFINER - a team lead would see zero rows and think the report was empty'
    );
  end if;

  if (select provolatile from pg_proc where oid = fn) <> 's' then
    problems := array_append(problems, 'leads_report is not STABLE');
  end if;

  if (select prosrc from pg_proc where oid = fn) is null then
    problems := array_append(problems, 'leads_report has no readable body');
  end if;

  /*
   * 4b. ⚠ THE COLUMN LIST, BY NAME, AT EIGHT. This is 0079's §3b with two
   *     names appended, and it is still a NEGATIVE assertion as much as a
   *     positive one - see 4c.
   *
   *     `proargnames` holds the OUT names for a `returns table` function, in
   *     order, and there are no IN arguments, so this is the whole signature.
   *     Asserted as an ordered array rather than as a count, so appending
   *     `verified` before `admission`, or inserting either before `pending`,
   *     is caught too: order IS the row shape.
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

  if coalesce(array_length(argnames, 1), 0) <> 8 then
    problems := array_append(problems, format(
      'leads_report returns %s columns, expected 8', coalesce(array_length(argnames, 1), 0)
    ));
  end if;

  /*
   * 4c. ⚠ STILL NO CONTACT COLUMN. 0079 said this twice on purpose and the
   *     second saying is the one that matters, so it is kept verbatim: 4b
   *     would already catch an added column, but it reports it as "the column
   *     list changed", and the next reader's instinct on seeing that is to
   *     update the expected list. This one names the actual harm.
   *
   *     The harm has not changed because this migration widened the shape - a
   *     team lead still reads every row of this function in full, and two more
   *     integers do not alter that. `email`, `mobile` or a lead's own `name`
   *     here would hand a supervisor the contact detail the client explicitly
   *     ruled out, with no screen, action or policy anywhere above to stop it.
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
   * 4d. ⚠ THE SCOPING CLAUSE IS STILL IN THE BODY. DEFINER bypasses RLS, so
   *     `supervises()` is not one defence among several here - it is the only
   *     one. A body without it returns every rep's counts to every caller.
   *     Re-asserted because §2 rewrote the whole body.
   */
  select prosrc into body from pg_proc where oid = fn;

  if body not like '%supervises%' then
    problems := array_append(
      problems,
      'leads_report no longer calls supervises() - as a DEFINER function it would then report every rep to every caller'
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

  /*
   * 4e. ⚠ THE TWO NEW COUNTS READ THE LEADS' OWN FIELDS. This is the check
   *     this migration exists to make, and it guards the one wrong change that
   *     would look right: both counts read 0 in every environment today
   *     (neither column has data yet), and the obvious way to "fix" a column
   *     of zeros is to point it at `payment_status`, which does. That would
   *     answer a different question and report it under this one's name - a
   *     lead may be Admitted with payment still pending.
   *
   *     Named one at a time so the message says WHICH one went missing.
   */
  if body not like '%admission_status%' then
    problems := array_append(
      problems,
      'leads_report no longer reads leads.admission_status - the admission count must come from the lead''s own field, never from payment_status'
    );
  end if;

  if body not like '%verification_status%' then
    problems := array_append(
      problems,
      'leads_report no longer reads leads.verification_status - the verified count must come from the lead''s own field, never from payment_status'
    );
  end if;

  -- 4f. Grants, both halves. The drop in §2 took the whole ACL, so this is the
  --     check that catches §3 having been dropped from the file - the failure
  --     it guards against is invisible at apply time and total on the screen.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;

  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute leads_report - the drop in §2 takes the grants with it and §3 must put them back'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0082 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0082 applied: leads_report() is DEFINER and STABLE, returns EIGHT '
    'COUNT-ONLY columns with no contact detail, counts admission from '
    'leads.admission_status and verified from leads.verification_status (never '
    'from payment_status), scopes through supervises(), is executable by '
    'authenticated and denied to anon.';
end $$;

commit;
