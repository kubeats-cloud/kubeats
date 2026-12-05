-- =============================================================================
-- KUbeats - DOWN migration 0082
--
-- Restores `public.leads_report()` to 0079's six-column form: `rep_id`,
-- `rep_name`, `source_name`, `total`, `approved`, `pending`. The `admission`
-- and `verified` counts go away. Nothing else is touched.
--
-- ⚠ THIS IS A REDEFINITION, NOT A DROP, AND THE DIFFERENCE MATTERS. 0079's own
-- rollback drops the function outright and leaves /leads/report erroring; this
-- one leaves a WORKING six-column report behind, because rolling back 0082 is
-- "undo the two new counts", not "undo the leads report". Running 0079's
-- rollback instead would take the whole report with it.
--
-- NOTHING IS LOST. The function holds no data - it is a view over `leads` and
-- `lead_source_reps` expressed as a function, and both tables are untouched
-- here, as are `leads.admission_status` (0078) and `leads.verification_status`
-- (0081), which keep every value they hold. Re-applying 0082 restores the two
-- counts exactly.
--
-- ⚠ CODE FIRST, THEN THIS. `shapeLeadsReport()` reads `row.admission` and
-- `row.verified` off every row; against the six-column function they arrive
-- `undefined` and the screen renders "NaN" in six places rather than failing
-- visibly. So roll the deploy back first and this second - the mirror of
-- 0082's migration-then-code order.
--
-- ⚠ DROP THEN CREATE, for the same reason 0082 is. `create or replace` cannot
-- narrow a `returns table` function's OUT columns any more than it can widen
-- them: Postgres refuses with 42P13. And the drop takes the function's ACL with
-- it, so §2 re-applies all three grants - without them the restored report
-- answers "permission denied for function leads_report" to every admin and team
-- lead, which looks nothing like a rollback and everything like an outage.
--
-- ⚠ THE BODY BELOW IS 0079's, BYTE FOR BYTE. Not "0082's with two lines
-- deleted" - copied from the file this reverts to, so a reader comparing the
-- two sees one source of truth rather than a near-miss. Both load-bearing
-- clauses are therefore intact and §3 re-asserts them: `supervises()`, which
-- is the ONLY scoping rule in a DEFINER function, and `count(l.id)` rather
-- than `count(*)`, which is what makes a mapped source with no leads report 0
-- instead of 1.
--
-- RE-RUNNABLE, DELIBERATELY, UNLIKE 0082 ITSELF. 0082 carries an apply-once
-- guard because applying it twice would mean somebody had lost track of the
-- schema; a rollback that refuses to run because it has already run is just an
-- obstacle during an incident. `drop function if exists` plus a plain create,
-- so running this against an already-rolled-back database succeeds and leaves
-- the same six-column function.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. 0079's function, exactly as 0079 wrote it
-- -----------------------------------------------------------------------------
drop function if exists public.leads_report();

create function public.leads_report()
returns table (
  rep_id      uuid,
  rep_name    text,
  source_name text,
  total       integer,
  approved    integer,
  pending     integer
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
    )::integer                                as pending
  from public.lead_source_reps m
  join public.profiles p
    on p.id = m.rep_id
  left join public.leads l
    on l.source_name = m.source_name
  -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. See 0079's header: DEFINER
  -- bypasses RLS, so removing this line turns a supervisor's report into a
  -- company-wide one for anybody holding a session.
  where public.supervises(m.rep_id)
    and not public.is_rep()
  group by m.rep_id, p.name, m.source_name
  order by p.name nulls last, m.source_name;
$$;

comment on function public.leads_report() is
  'Per rep, per source: total leads and the approved/pending payment split. '
  'COUNTS ONLY - there is no lead name, email or mobile in the row shape, which '
  'is what makes it safe for a team lead. SECURITY DEFINER because a supervisor '
  'matches no row of public.leads; supervises(m.rep_id) is the whole of the '
  'scoping. A masked source counts exactly as an unmasked one does.';


-- -----------------------------------------------------------------------------
-- 2. Grants, re-applied
--
-- The drop in §1 took the whole ACL. Without these the restored report is
-- unreadable by everyone who is meant to read it, and nothing at apply time
-- says so.
-- -----------------------------------------------------------------------------
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove it is back to six
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid;
  argnames text[];
  body     text;
  col      text;
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception '0082 down did not apply cleanly: leads_report() is missing';
  end if;

  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = fn;

  -- 3a. The six, by name and in order - 0079's §3b assertion, which is the
  --     state this file exists to restore.
  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report returns %s, expected exactly (rep_id, rep_name, source_name, total, approved, pending)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  -- 3b. And the two 0082 added are actually gone, named one at a time. Said
  --     separately from 3a for the reason 0079 gives for saying its column
  --     check twice: 3a reports "the list changed", this one reports what
  --     failed to be undone.
  foreach col in array array['admission', 'verified']::text[] loop
    if col = any (argnames) then
      problems := array_append(problems, format(
        'leads_report still returns %s - 0082 was not rolled back', col));
    end if;
  end loop;

  -- 3c. DEFINER and STABLE, both re-declared by §1's create.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(
      problems,
      'leads_report is SECURITY INVOKER, not DEFINER - a team lead would see zero rows and think the report was empty'
    );
  end if;

  if (select provolatile from pg_proc where oid = fn) <> 's' then
    problems := array_append(problems, 'leads_report is not STABLE');
  end if;

  /*
   * 3d. ⚠ BOTH LOAD-BEARING CLAUSES SURVIVED THE ROLLBACK. A rollback is
   *     written in a hurry and read later, which is exactly when a hand-edited
   *     body loses the one line that scopes it. `supervises()` is the ONLY
   *     scoping rule in a DEFINER function, and `count(l.id)` is what makes an
   *     empty mapped source report 0 rather than 1.
   */
  select prosrc into body from pg_proc where oid = fn;

  if body not like '%supervises%' then
    problems := array_append(
      problems,
      'the restored leads_report does not call supervises() - as a DEFINER function it would report every rep to every caller'
    );
  end if;

  if body not like '%count(l.id)%' then
    problems := array_append(
      problems,
      'the restored leads_report does not count l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads'
    );
  end if;

  -- 3e. Grants, both halves.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;

  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute the restored leads_report - the drop in §1 takes the grants with it and §2 must put them back'
    );
  end if;

  /*
   * 3f. ⚠ THIS ROLLBACK MUST NOT HAVE REACHED THE COLUMNS. It redefines one
   *     function; `leads.admission_status` (0078) and
   *     `leads.verification_status` (0081) are not its business, and the
   *     failure this guards against is somebody "finishing the job" by adding
   *     their drops to this file - which would destroy uploaded data that
   *     0082 never created.
   */
  foreach col in array array['admission_status', 'verification_status']::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name   = 'leads'
         and column_name  = col
    ) then
      problems := array_append(problems, format(
        'public.leads.%s is gone - 0082''s rollback must not touch 0078''s or 0081''s columns', col));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0082 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0082 rolled back: leads_report() is back to 0079''s six COUNT-ONLY '
    'columns, still DEFINER and STABLE, still scoped through supervises(), '
    'still executable by authenticated and denied to anon. '
    'leads.admission_status and leads.verification_status are untouched and '
    'keep every value - re-apply 0082 to restore the two counts.';
end $$;

commit;
