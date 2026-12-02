-- =============================================================================
-- KUbeats - migration 0079: the leads summary report
--
-- WHAT THIS ADDS
--
--   public.leads_report() - per rep, per source: how many leads, how many with
--   payment approved, how many pending. COUNTS ONLY.
--
-- ⚠ THE WHOLE POINT IS WHAT IT DOES NOT RETURN
--
-- 0078 left a team lead reading nothing at all: `leads_select` is `is_admin()`,
-- and `my_leads()` joins through a mapping that names REPS, so a supervisor
-- matches no row of either. That was the safe end to start from and it is not
-- where the client wants to end up - they asked for a team lead to see their
-- own reps' lead volume and payment split, and never a lead's name, email or
-- mobile.
--
-- This function is that requirement expressed as a row shape. There is no
-- contact column in it to withhold, mask or forget to withhold: the six columns
-- are two identifiers and four integers. A team lead may therefore be handed
-- the whole result with no filtering anywhere above it, which is a far stronger
-- guarantee than a query that selects contact detail and then declines to
-- render it - that one is one careless `select *` away from a leak, and this one
-- is not. §3's proof block asserts the column list by name for exactly that
-- reason.
--
-- ⚠ SECURITY DEFINER, AND `supervises()` IS THE ONLY BOUNDARY
--
-- It has to be DEFINER: a team lead holds no privilege that would let
-- `leads_select` return them a row, so an INVOKER version would count zero for
-- everybody and look like an empty report rather than a broken one. Being
-- DEFINER means RLS is bypassed inside it and the `where public.supervises(...)`
-- clause is the entire scoping rule:
--
--   an admin      is_admin() is true inside supervises(), so every rep matches.
--   a team lead   matches the reps whose profiles.team_lead_id is them (0041).
--   a rep         matches only themselves - and a rep has no row in
--                 lead_source_reps, which maps SOURCES TO REPS and never to a
--                 lead's owner, so they get nothing. Correct, and the reason
--                 /leads/report is staff-gated rather than relying on this.
--
-- Deleting that one line would make this a company-wide report for anyone with
-- a session. §3 asserts the body still contains it.
--
-- WHY NO MIGRATION TO THE TABLES AT ALL
--
-- Nothing is added, altered or backfilled. The counts come from `leads`,
-- `lead_source_reps` and `profiles` exactly as 0078 left them, which is what
-- makes this safe to apply at any time and trivial to roll back.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. ⚠ APPLY-ONCE, in one transaction, like 0075-0078: the create is bare
--   rather than `create or replace`, so a second run fails loudly instead of
--   silently redefining. Roll back with
--   supabase/rollbacks/0079_leads_report_down.sql.
--
--   ⚠ 0078 MUST BE APPLIED FIRST. The body names all three of its tables, and
--   a `language sql` function with a dollar-quoted body is not checked until it
--   is called - so this file would apply happily against a database with no
--   leads tables and fail on first use. §3 refuses to let that happen.
--
-- DEPLOY ORDER
--   0078, then 0079, then the code. Nothing already shipped calls this, so
--   applying it changes no existing behaviour.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. 0078 has to be here first
--
-- Checked before the create rather than only in §3, so the failure names the
-- cause instead of arriving later as a missing-relation error from a screen.
-- -----------------------------------------------------------------------------
do $$
declare
  missing text[] := '{}';
  tbl     text;
begin
  foreach tbl in array array['leads', 'lead_sources', 'lead_source_reps']::text[] loop
    if to_regclass('public.' || tbl) is null then
      missing := array_append(missing, 'public.' || tbl);
    end if;
  end loop;

  if to_regprocedure('public.supervises(uuid)') is null then
    missing := array_append(missing, 'public.supervises(uuid) [migration 0041]');
  end if;

  if array_length(missing, 1) > 0 then
    raise exception
      '0079 needs migration 0078 (and 0041) applied first. Missing: %',
      array_to_string(missing, ', ');
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The report
--
-- ⚠ LEFT JOIN ONTO `leads`, AND `count(l.id)` RATHER THAN `count(*)`. The two
-- go together and neither is incidental.
--
-- A source mapped to a rep with no leads in the current snapshot is a real and
-- interesting row: "you have this source and this upload brought you nothing
-- from it" is information a supervisor wants, and an INNER JOIN would make that
-- rep-source pair vanish from the report entirely - indistinguishable from a
-- mapping that was never made. So the join is LEFT.
--
-- Which makes `count(*)` wrong: a non-matching LEFT JOIN still produces one row
-- with every `l.*` null, so `count(*)` would report 1 for an empty source.
-- `count(l.id)` counts non-null ids and therefore reports 0. The two filtered
-- counts are safe either way, since a null `payment_status` matches neither.
--
-- ⚠ MASKING IS IRRELEVANT HERE, AND THAT IS CORRECT. `leads.masked` hides the
-- CONTACT DETAIL of a row, not the row; a masked lead is still a lead and still
-- counts. Nothing in this function reads `masked`, so a source the admin
-- masked reports exactly the same totals as one they did not - which is what a
-- supervisor comparing two reps needs, and the integration suite pins it.
--
-- THE PAYMENT SPLIT IS `ilike` ON A LITERAL, with no wildcards: case-insensitive
-- equality against the two values Meritto writes. Anything else - a third
-- status, a blank cell, a value their report author renamed - lands in `total`
-- and in NEITHER of the other two, so `approved + pending <= total` always and
-- the difference is "everything else". That is deliberate rather than lossy: a
-- made-up third bucket would be a column the client never asked for, and
-- silently folding an unknown status into `pending` would overstate the chase
-- list. `replace_leads()` already `btrim`s every cell, so leading and trailing
-- whitespace cannot defeat the comparison.
-- -----------------------------------------------------------------------------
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
  -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. See the header: DEFINER bypasses
  -- RLS, so removing this line turns a supervisor's report into a company-wide
  -- one for anybody holding a session.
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

revoke all on function public.leads_report() from public;
revoke all on function public.leads_report() from anon;
grant execute on function public.leads_report() to authenticated;


-- -----------------------------------------------------------------------------
-- 3. Prove it landed the way it was meant to
--
-- Structural only. Behavioural coverage - that an admin gets every rep, that a
-- team lead gets only their own, that a rep gets nothing, that the counts match
-- seeded data and that masking does not move them - lives in
-- tests/integration/leads.test.ts, because it needs authenticated sessions in
-- three different roles. The same division 0077 and 0078 state.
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
    raise exception '0079 did not apply cleanly: leads_report() is missing';
  end if;

  -- 3a. DEFINER, and stable. Getting either wrong is a different bug each way:
  --     an INVOKER copy counts zero for every supervisor and reads as an empty
  --     report rather than a broken one, and a VOLATILE one cannot be inlined
  --     or cached per statement.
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
   * 3b. ⚠ THE COLUMN LIST, BY NAME. This is the assertion the whole feature
   *     rests on, and it is a NEGATIVE one as much as a positive.
   *
   *     A team lead is handed every row of this function with no filtering
   *     above it, because there is nothing in the shape to filter. Adding
   *     `email`, `mobile` or a lead's own `name` here - the obvious "while we
   *     are in here, show who they are" change - would hand a supervisor the
   *     contact detail the client explicitly ruled out, and no screen, action
   *     or policy anywhere above would stop it.
   *
   *     `proargnames` holds the OUT names for a `returns table` function, in
   *     order, and there are no IN arguments, so this is the whole signature.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames
    from pg_proc where oid = fn;

  if argnames <> array[
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report returns %s, expected exactly (rep_id, rep_name, source_name, total, approved, pending)',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  -- Said twice, on purpose. The check above would already catch an added
  -- column, but it would report it as "the column list changed", and the next
  -- reader's instinct on seeing that is to update the expected list. This one
  -- names the actual harm.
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
   * 3c. ⚠ THE SCOPING CLAUSE IS STILL IN THE BODY. DEFINER bypasses RLS, so
   *     `supervises()` is not one defence among several here - it is the only
   *     one. A body without it returns every rep's counts to every caller.
   */
  select prosrc into body from pg_proc where oid = fn;

  if body not like '%supervises%' then
    problems := array_append(
      problems,
      'leads_report no longer calls supervises() - as a DEFINER function it would then report every rep to every caller'
    );
  end if;

  -- And it still counts `l.id` rather than `*`, which is what makes a mapped
  -- source with no leads report 0 instead of 1. See §2.
  if body not like '%count(l.id)%' then
    problems := array_append(
      problems,
      'leads_report no longer counts l.id - with the LEFT JOIN, count(*) reports 1 for a source with no leads'
    );
  end if;

  -- 3d. Grants, both halves.
  if has_function_privilege('anon', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'anon can execute leads_report');
  end if;

  if not has_function_privilege('authenticated', 'public.leads_report()', 'EXECUTE') then
    problems := array_append(problems, 'authenticated cannot execute leads_report');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0079 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0079 applied: leads_report() is DEFINER and STABLE, returns six COUNT-ONLY '
    'columns with no contact detail, scopes through supervises(), is executable '
    'by authenticated and denied to anon.';
end $$;

commit;
