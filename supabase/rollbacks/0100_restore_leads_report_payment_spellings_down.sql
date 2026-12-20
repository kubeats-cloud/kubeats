-- =============================================================================
-- KUbeats - DOWN migration 0100
--
-- Puts `public.leads_report()`'s payment split back to the two single `ilike`
-- literals 0098 left - that is, back to the REGRESSION 0100 corrects. One
-- function body, two predicates, and nothing else.
--
-- ⚠ READ THIS BEFORE RUNNING IT: THE STATE THIS RESTORES IS A KNOWN BUG
--
-- 0095 §F widened the payment split to accept the short forms as insurance
-- against Meritto shortening the label into a silent under-count. 0098 reverted
-- that by accident - it copied "every other line" from 0082, which predates §F.
-- 0100 put it back.
--
-- So this file is not a return to a neutral state. It re-introduces a
-- deliberate revert, and the two assertions in
-- `tests/integration/leads.test.ts` under "§F leads_report counts both payment
-- spellings" go RED again the moment it runs. That is the correct behaviour of
-- this rollback and is how you can tell it worked.
--
-- There is one good reason to run it: 0100 replaces a whole function body, and
-- if something about that body turns out to be wrong, going back to the body
-- that was live is better than debugging forward on a client's report. §2's
-- assertions therefore check the restored body as carefully as 0100 checks its
-- own.
--
-- ⚠ WHAT IT DOES NOT TOUCH, AND MUST NOT
--
--   0098's `verified` predicate. It is in the body this file writes, by name
--   and in full, exactly as 0100 wrote it - rolling 0100 back must not roll
--   0098 back with it. §2 asserts the three positive values are still there.
--   0082's `admission` literal, for the same reason.
--   The eight OUT columns, the LEFT JOIN, `count(l.id)`, `supervises()`,
--   `not is_rep()`, DEFINER, STABLE, the empty search_path and the grants.
--
-- ⚠ NO CODE HAS TO GO BACK WITH IT, IN EITHER DIRECTION. 0100 shipped with no
-- code change: the signature is byte-identical and only the VALUE of two
-- integers moves, and only for a lead whose payment status is a short form - of
-- which the client's current export has none. So this is safe to run against a
-- live deployment with nothing else to coordinate, which is the opposite of
-- 0095's and 0097's rollbacks.
--
-- ⚠ AND IT DOES NOT PUT 0099 BACK. The v2 functions count both spellings in
-- their own bodies and are untouched here; after this runs, `leads_report()`
-- and `leads_report_v2()` DISAGREE about a short-form payment status again.
-- That is the state `client/main` is in today. Roll 0099 back separately, with
-- its own file, if that is what you meant.
--
-- ⚠ ALSO REVERT 0098's §4h ASSERTION. 0100 loosened it, in 0098's own file, to
-- stop it certifying the regression (0100 §3 explains the shape and why it was
-- loosened rather than pointed at the array form). That edit is in git, not in
-- the database, so this file cannot undo it - `git revert` the 0100 commit if
-- you want the tree to match the database again.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. Guarded on the BODY, like 0100 and 0098: the shape
--   does not move, so it cannot tell "rolled back" from "applied".
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Refuse unless 0100 is actually applied
-- -----------------------------------------------------------------------------
do $$
declare
  fn   oid;
  body text;
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception
      '0100 rollback: public.leads_report() does not exist. Nothing to roll back - apply 0079, 0082 and 0098.';
  end if;

  select prosrc into body from pg_proc where oid = fn;
  if body is null then
    raise exception
      '0100 rollback cannot read leads_report()''s body - resolve by hand rather than replacing a function nobody can inspect';
  end if;

  if position('''Payment Approved'', ''Approved''' in body) = 0 then
    raise exception
      '0100 is not applied: leads_report()''s payment split is already the two single ilike literals. Nothing to roll back.';
  end if;

  /*
   * ⚠ AND 0098 HAS TO BE IN THERE, because the body below carries its verified
   * predicate. Against a database at 0095 - which also has §F's arrays, and so
   * passes the check above - this file would smuggle 0098's fix in under a
   * ROLLBACK's name, and 0098 could then never apply.
   */
  if body not like '%MOBILE VERIFIED%' then
    raise exception
      '0100 rollback expected 0098 to be applied - leads_report()''s verified count does not name MOBILE/EMAIL/BOTH VERIFIED. This looks like a 0095-era body with section F''s arrays; roll back 0095 instead, or apply 0098.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The 0098 body, restored verbatim
--
-- ⚠ THE SINGLE LITERALS ARE THE WHOLE DIFFERENCE from 0100 §2, and they are the
-- regression - see the header. Everything else below is 0100's text, which is
-- the live 0098 text, which is 0082's with one predicate corrected.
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
     * ⚠ 0082's TWO SINGLE LITERALS - the state 0098 left and 0100 corrected.
     * Restoring these means a lead whose payment status is the SHORT form
     * ("Approved", "Pending") stops being counted in either split and silently
     * falls into the screen's "Other" remainder. That is the known bug; see
     * this file's header before deciding you want it.
     */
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
    count(l.id) filter (
      where l.admission_status ilike 'Admitted'
    )::integer                                as admission,
    /*
     * ⚠ 0098's PREDICATE, AND THIS ROLLBACK MUST NOT TAKE IT WITH IT. Rolling
     * 0100 back restores a payment split, not a verification one; dropping
     * these three values would silently roll 0098 back too and put the Total
     * Verified tile back to reading 0 while 12,170 leads are verified.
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
  -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. DEFINER bypasses RLS, so
  -- removing this line turns a supervisor's report into a company-wide one for
  -- anybody holding a session.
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
  'source counts exactly as an unmasked one does. ⚠ The payment split accepts '
  'ONLY the client''s long spelling - 0095 section F''s short-form insurance is '
  'rolled back, so a lead reading "Approved" counts in neither split.';

-- Redundant after a replace, and kept for the reason 0098 and 0100 both give:
-- the day this becomes a drop-and-create, the grants have to already be here.
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove the rollback left the right things standing
--
-- The positive half matters more than the negative one: anybody running this is
-- backing a change out, probably under pressure, and the question they need
-- answered is "is the rest of the report still right".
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
    raise exception '0100 rollback did not complete: leads_report() is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;

  -- 3a. The arrays are gone and the single literals are back. That IS the
  --     rollback, and it is the one assertion here that wants the bug.
  if position('''Payment Approved'', ''Approved''' in body) > 0 then
    problems := array_append(problems,
      '0095 section F''s array is still in the payment split - the rollback did not take');
  end if;
  if body not like '%l.payment_status ilike ''Payment Approved''%'
     or body not like '%l.payment_status ilike ''Payment Pending''%' then
    problems := array_append(problems,
      'the payment split is neither 0095 section F''s arrays nor 0082''s literals - resolve by hand');
  end if;

  /*
   * 3b. ⚠ AND 0098 IS STILL APPLIED. This is the half that would be a real
   *     failure rather than a messy one: a rollback that silently took the
   *     verified fix with it would put a wrong figure back on a client's
   *     report, and the screen would look exactly the same.
   */
  if body not like '%MOBILE VERIFIED%'
     or body not like '%EMAIL VERIFIED%'
     or body not like '%BOTH VERIFIED%' then
    problems := array_append(problems,
      '0098''s verified predicate went with the rollback - the Total Verified tile is reading 0 again. Re-apply 0098.');
  end if;
  if body not like '%l.admission_status ilike ''Admitted''%' then
    problems := array_append(problems, '0082''s admission literal is gone');
  end if;

  -- 3c. The scoping and the join, both of which a body replacement can lose.
  if body not like '%supervises%' then
    problems := array_append(problems,
      'leads_report no longer calls supervises() - as a DEFINER function it would report every rep to every caller');
  end if;
  if body not like '%is_rep()%' then
    problems := array_append(problems, 'leads_report no longer excludes is_rep()');
  end if;
  if body not like '%count(l.id)%' then
    problems := array_append(problems,
      'leads_report no longer counts l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads');
  end if;

  -- 3d. The shape, and the negative half 0079 section 3b wrote.
  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = fn;
  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report returns %s, expected 0082''s eight columns',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;
  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name', 'candidate_id', 'user_id')
  ) then
    problems := array_append(problems,
      'leads_report returns a contact column - a team lead reads this report in full');
  end if;

  -- 3e. The function's own properties and its grants.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(problems, 'leads_report is SECURITY INVOKER, not DEFINER');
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
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;
  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'authenticated cannot execute leads_report');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0100 rollback did not complete cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0100 rolled back. leads_report()''s payment split is 0082''s two single '
    'ilike literals again, so a lead whose payment status reads "Approved" or '
    '"Pending" counts in NEITHER split and falls into the screen''s Other '
    'remainder - that is 0095 section F''s insurance removed, and it is the '
    'known bug this rollback deliberately restores. 0098''s verified predicate, '
    '0082''s admission literal, the eight COUNT-ONLY columns, the LEFT JOIN '
    'with count(l.id), supervises() and not is_rep(), DEFINER, STABLE, the '
    'empty search_path and both halves of the grant are all untouched. No row '
    'was inserted, updated or deleted. ⚠ The two "section F" assertions in '
    'tests/integration/leads.test.ts are RED again, which is how you can tell '
    'this worked. ⚠ 0099''s v2 functions still count BOTH spellings and are '
    'untouched, so the two reports now disagree.';
end $$;

commit;
