-- =============================================================================
-- KUbeats - DOWN migration 0098
--
-- Restores `public.leads_report()`'s `verified` column to 0082's predicate,
-- `l.verification_status ilike 'Verified'`. Nothing else is touched: the same
-- name, the same empty argument list, the same EIGHT OUT columns in the same
-- order, DEFINER, STABLE, `search_path = ''`, the `supervises()` /
-- `not is_rep()` scoping, the LEFT JOIN, `count(l.id)`, the payment split, the
-- admission count, the grouping and the ordering.
--
-- ⚠ THIS PUTS A KNOWN-WRONG FIGURE BACK, DELIBERATELY, AND THAT IS WHAT A
-- ROLLBACK IS FOR. `ilike 'Verified'` matches NONE of the four values the
-- client's export holds (`NOT VERIFIED`, `BOTH VERIFIED`, `MOBILE VERIFIED`,
-- `EMAIL VERIFIED`), so after running this the Verified column and the "Total
-- verified" tile read 0 again while 12,170 leads are verified. That is the
-- state 0098 was written to leave behind, and restoring it is the only honest
-- thing a rollback of 0098 can do - a rollback that quietly kept the fix would
-- mean nobody could get back to the shape the rest of the deployment was
-- tested against.
--
-- ⚠ THE BODY BELOW IS 0082's, BYTE FOR BYTE. Copied from
-- supabase/migrations/0082_leads_report_counts.sql rather than reconstructed
-- from 0098 with one line changed - so a reader diffing the two sees one source
-- of truth rather than a near-miss. Every load-bearing clause is therefore
-- intact and §3 re-asserts them.
--
-- NOTHING IS LOST. The function holds no data - it is a view over `leads` and
-- `lead_source_reps` expressed as a function. Both tables are untouched here,
-- as is `leads.verification_status` (0081), which keeps every value it holds.
-- Re-applying 0098 restores the corrected count exactly.
--
-- ⚠ NO CODE ROLLBACK IS REQUIRED, AND THAT IS THE DIFFERENCE FROM 0082's
-- ROLLBACK. 0082's down NARROWS the shape, so the shipped code reads
-- `row.verified` off a column that no longer exists and renders NaN - which is
-- why that file insists on code-first. This one does not move the shape at all:
-- the eight columns, their names, their types and their order are identical
-- either side. The shipped `shapeLeadsReport()` unpacks the same keys and
-- simply receives a different integer. So this may be run at any time, before
-- or after any deploy, in any order.
--
-- ⚠ `create or replace`, NOT `drop` THEN `create`, FOR THE SAME REASON 0098 IS.
-- The signature does not move, so a replace is legal - and it KEEPS THE
-- FUNCTION'S ACL. 0082's rollback needs a whole section to re-grant because its
-- drop takes the ACL with it; there is no window here in which `authenticated`
-- has no EXECUTE, so /leads/report cannot answer "permission denied" during an
-- incident, which is exactly when this file gets run. §2 restates the three
-- grant lines anyway, idempotently, and §3 checks both halves.
--
-- RE-RUNNABLE, DELIBERATELY, UNLIKE 0098 ITSELF. 0098 carries an apply-once
-- guard because applying it twice would mean somebody had lost track of the
-- schema; a rollback that refuses to run because it has already run is just an
-- obstacle during an incident. `create or replace` plus no guard, so running
-- this against an already-rolled-back database succeeds and leaves the same
-- function.
--
-- ⚠ IT STILL REFUSES ONE STARTING STATE. §1 checks the function exists and is
-- at eight columns. A six-column function means 0082 was never applied or was
-- rolled back, and replacing it here would silently WIDEN the shape under a
-- file whose whole claim is that it does not move it.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The one starting state this file refuses
--
-- Checked before the replace, so a wrong starting shape costs nothing: the
-- transaction aborts with the cause named while the existing function is still
-- in place and still working.
-- -----------------------------------------------------------------------------
do $$
declare
  fn       oid;
  argnames text[];
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception
      '0098 down: public.leads_report() does not exist - there is nothing to roll back. Apply 0079 and 0082 first.';
  end if;

  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = fn;

  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'admission', 'verified'
     ]::text[] then
    raise exception
      '0098 down expected the eight-column leads_report() and found (%). This file restores one PREDICATE, not a shape - resolve by hand, or roll back 0082 with its own down file if the shape is what you meant to undo.',
      coalesce(array_to_string(argnames, ', '), '(none)');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. 0082's function, exactly as 0082 wrote it
--
-- ⚠ EVERY LINE IS 0082's. See the header: copied from that file, including its
-- comments, so the two cannot drift. The load-bearing clauses and why, in
-- short - read 0079 §2 and §3 for the long version:
--
--   LEFT JOIN       a source mapped to a rep with no leads is a real row, and
--                   an INNER JOIN would make it vanish.
--   count(l.id)     which makes count(*) wrong - a non-matching LEFT JOIN still
--                   produces one row with every l.* null, so count(*) would
--                   report 1 for an empty source.
--   supervises()    THE ONLY SCOPING RULE IN THIS FUNCTION. DEFINER bypasses
--                   RLS, so removing this line turns a supervisor's report into
--                   a company-wide one for anybody holding a session.
--   not is_rep()    a rep has no row in lead_source_reps and would get nothing
--                   anyway; this refuses them outright rather than by accident.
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
-- 3. Grants, restated
--
-- A replace keeps the ACL, so unlike 0082's rollback there is nothing to
-- repair here. These three lines are idempotent restatements: they cost
-- nothing, they leave the ACL exactly as it was, and they mean this file still
-- declares the grant it depends on rather than inheriting it silently.
-- -----------------------------------------------------------------------------
revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 4. Prove it is back to 0082's predicate
-- -----------------------------------------------------------------------------
do $$
declare
  problems  text[] := '{}';
  fn        oid;
  argnames  text[];
  body      text;
  val       text;
  overloads integer;
begin
  fn := to_regprocedure('public.leads_report()');
  if fn is null then
    raise exception '0098 down did not apply cleanly: leads_report() is missing';
  end if;

  select prosrc into body from pg_proc where oid = fn;

  -- 4a. The predicate this file exists to restore is back.
  if body not like '%l.verification_status ilike ''Verified''%' then
    problems := array_append(
      problems,
      'leads_report does not compare verification_status against ''Verified'' - 0098 was not rolled back'
    );
  end if;

  -- 4b. And 0098's three values are actually gone, named one at a time: a body
  --     carrying both predicates would compile and leave the next reader
  --     unable to tell which line was live.
  foreach val in array array['MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED']::text[] loop
    if body like '%' || val || '%' then
      problems := array_append(problems, format(
        'leads_report still names %s - 0098 was not fully rolled back', val));
    end if;
  end loop;

  -- 4c. The shape did not move. This file restores a predicate, and the failure
  --     it guards against is a hand-edited create that widened or narrowed the
  --     columns on the way past.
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

  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name', 'candidate_id', 'user_id')
  ) then
    problems := array_append(
      problems,
      'leads_report returns a contact column - a team lead reads this report in full, so there is nothing above it to withhold one'
    );
  end if;

  -- 4d. DEFINER, STABLE and a pinned search_path, all re-declared by §2.
  if not (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(
      problems,
      'leads_report is SECURITY INVOKER, not DEFINER - a team lead would see zero rows and think the report was empty'
    );
  end if;

  if (select provolatile from pg_proc where oid = fn) <> 's' then
    problems := array_append(problems, 'leads_report is not STABLE');
  end if;

  -- LIKE against proconfig, never array containment - see 0035:340-358 and
  -- 0098 §4b for the false alarm both other forms have already caused.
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
      'leads_report no longer pins search_path - a definer function without one is a privilege hole'
    );
  end if;

  /*
   * 4e. ⚠ BOTH LOAD-BEARING CLAUSES SURVIVED THE ROLLBACK. A rollback is
   *     written in a hurry and read later, which is exactly when a hand-edited
   *     body loses the one line that scopes it. `supervises()` is the ONLY
   *     scoping rule in a DEFINER function, and `count(l.id)` is what makes an
   *     empty mapped source report 0 rather than 1.
   */
  if body not like '%supervises%' then
    problems := array_append(
      problems,
      'the restored leads_report does not call supervises() - as a DEFINER function it would report every rep to every caller'
    );
  end if;

  if body not like '%is_rep()%' then
    problems := array_append(
      problems,
      'the restored leads_report does not refuse a rep outright - 0079 added not is_rep() so the refusal is stated rather than an accident of the mapping'
    );
  end if;

  if body not like '%count(l.id)%' then
    problems := array_append(
      problems,
      'the restored leads_report does not count l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads'
    );
  end if;

  if body not like '%left join public.leads%' then
    problems := array_append(
      problems,
      'the restored leads_report does not LEFT JOIN public.leads - an inner join makes a mapped source with no leads vanish from the report entirely'
    );
  end if;

  -- 4f. Exactly one overload, for the reason 0098 §4f gives: PostgREST calls by
  --     name and would be free to pick either.
  select count(*) into overloads
    from pg_proc pr
    join pg_namespace ns on ns.oid = pr.pronamespace
   where ns.nspname = 'public'
     and pr.proname = 'leads_report';

  if overloads <> 1 then
    problems := array_append(problems, format(
      'public.leads_report has %s overloads, expected exactly 1', overloads));
  end if;

  -- 4g. Grants, both halves.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;

  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(
      problems,
      'authenticated cannot execute the restored leads_report - every admin and team lead would read "permission denied" on /leads/report'
    );
  end if;

  /*
   * 4h. ⚠ THIS ROLLBACK MUST NOT HAVE REACHED THE COLUMN. It redefines one
   *     function body; `leads.verification_status` (0081) is not its business,
   *     and the failure this guards against is somebody "finishing the job" by
   *     adding its drop to this file - which would destroy uploaded data that
   *     0098 never created.
   */
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'leads'
       and column_name  = 'verification_status'
  ) then
    problems := array_append(
      problems,
      'public.leads.verification_status is gone - 0098''s rollback must not touch 0081''s column'
    );
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0098 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0098 rolled back: leads_report()''s verified count is back to 0082''s '
    '`verification_status ilike ''''Verified''''`, which matches none of the '
    'four values the client''s export holds - so the Verified column and the '
    'Total verified tile read 0 again. Same eight COUNT-ONLY columns in the '
    'same order, same single overload, still DEFINER and STABLE with a pinned '
    'search_path, still scoped through supervises() and not is_rep(), still '
    'LEFT JOINing and counting l.id, executable by authenticated and denied to '
    'anon. leads.verification_status is untouched and keeps every value - '
    're-apply 0098 to restore the corrected count.';
end $$;

commit;
