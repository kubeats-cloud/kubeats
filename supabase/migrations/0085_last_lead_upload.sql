-- =============================================================================
-- KUbeats - migration 0085: when the current leads snapshot was uploaded
--
-- WHAT THIS ADDS
--
--   public.last_lead_upload_at()   one timestamptz: max(uploaded_at) over
--                                  public.leads, readable by any signed-in
--                                  member of staff
--
-- ⚠ NOT DEPLOY-COUPLED. One new function; no table gains or loses a column, no
-- existing function changes its signature or its body, and nothing already in
-- the schema reads it. So it may be applied before the code ships or after it,
-- in either order, with no window in which either half is broken. Same property
-- 0084 states, and the opposite of 0027 and 0033 (see CLAUDE.md for both).
--
-- WHY IT HAS TO EXIST AT ALL, which is the only interesting thing about it.
-- The Target-vs-Achievement report carries a line saying how current the
-- achievement figures are - "Latest leads upload: <date time>" - because every
-- achieved count on that screen is a count over the CURRENT snapshot, and a
-- report read in March against February's upload is a report about February.
-- Without that line a stale snapshot and a bad month look identical.
--
-- The obvious implementation is `select max(uploaded_at) from public.leads` in
-- the page. That works for an admin and silently returns NULL for a TEAM LEAD,
-- who is the other half of this screen's audience: `leads_select` (0078 §4) is
-- a bare `public.is_admin()` and 0078 §7d asserts it may never grow an
-- `or supervises(...)`, so a team lead matches no row in that table at all. A
-- NULL renders as "-", which reads as "nothing has ever been uploaded" - the
-- one answer that is both wrong and reassuring.
--
-- ⚠ SO IT IS SECURITY DEFINER, AND THAT IS THE WHOLE POINT OF THE FILE.
-- `lead_target_achievement()`, `leads_report()` and `my_leads()` are DEFINER
-- for exactly this reason and each says so; this is the fourth member of that
-- set and much the smallest.
--
-- ⚠ WHAT IT MAY RETURN IS ONE SCALAR, AND THAT BOUND IS THE SAFETY ARGUMENT.
-- A DEFINER function over `public.leads` is a hole in the masking boundary if
-- it returns anything shaped like a row, so this one returns `timestamptz` and
-- has no parameters - there is no filter to push into it, no column to select,
-- and no way to ask it a second question. "When did the last upload happen" is
-- not sensitive: a team lead can already see the per-source lead COUNTS that
-- upload produced (`leads_report()`), so the timestamp tells them nothing about
-- anybody that the screen they are standing on does not.
--
-- If this ever needs to grow a parameter, it should become a new function
-- rather than this one gaining an argument - a filter on a DEFINER function
-- over this table is the thing to think twice about.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The function
--
-- `language sql` rather than plpgsql: it is one select and there is nothing to
-- branch on, so plpgsql would add a block for no behaviour. STABLE because it
-- reads the database and cannot change it, which lets the planner call it once
-- per statement instead of per row.
--
-- `set search_path = ''` with every name fully qualified, which is this repo's
-- rule for every function and is not optional on a DEFINER one: without it a
-- caller who can create objects could put a `leads` table on their own search
-- path and have this function read theirs instead.
--
-- NULL IS A REAL ANSWER and is returned rather than coalesced to anything.
-- `max()` over an empty table is NULL, which means "nothing has been uploaded
-- yet" - a true statement about a fresh project, and one the app renders as an
-- em dash. Coalescing to `now()` here would be inventing a fact; coalescing to
-- epoch would print 1970 on a client's report.
-- -----------------------------------------------------------------------------
create function public.last_lead_upload_at()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select max(uploaded_at) from public.leads;
$$;

revoke all on function public.last_lead_upload_at() from public;
revoke all on function public.last_lead_upload_at() from anon;
grant execute on function public.last_lead_upload_at() to authenticated;

comment on function public.last_lead_upload_at() is
  'When the current leads snapshot was uploaded: max(uploaded_at) over '
  'public.leads, or NULL if nothing has been. SECURITY DEFINER so a TEAM LEAD '
  'can read it - leads_select is is_admin() only (0078), so a direct select '
  'returns NULL for them and "no upload yet" and "not allowed" become '
  'indistinguishable. Returns one scalar and takes no parameters, deliberately: '
  'there is no filter to push in and no column to select, which is what keeps a '
  'DEFINER function over this table safe. Used for the "how current is this?" '
  'line on the Target-vs-Achievement report.';


-- -----------------------------------------------------------------------------
-- 2. Prove it landed the way it was meant to
--
-- STRUCTURAL ONLY. That it returns the right VALUE, and that a team lead can
-- actually call it, is in tests/integration/leads.test.ts - that needs two
-- authenticated sessions and a snapshot, which a DO block has neither of. The
-- same division 0077 through 0084 all state.
--
-- array_append() throughout, never `||`. 0041 §7 records why: `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report, so the bug hides until the moment the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid := to_regprocedure('public.last_lead_upload_at()');
begin
  if fn is null then
    raise exception '0085 did not apply cleanly: last_lead_upload_at() is missing';
  end if;

  -- 2a. DEFINER, which is the entire reason the function exists. An INVOKER
  -- copy would work perfectly for an admin and hand every team lead a NULL.
  if not (select p.prosecdef from pg_proc p where p.oid = fn) then
    problems := array_append(
      problems,
      'last_lead_upload_at() is not SECURITY DEFINER - a team lead would read NULL'
    );
  end if;

  -- 2b. STABLE. 'i' would be wrong (it reads a table whose contents change)
  -- and 'v' would stop the planner folding it to one call per statement.
  if (select p.provolatile from pg_proc p where p.oid = fn) <> 's' then
    problems := array_append(problems, 'last_lead_upload_at() is not STABLE');
  end if;

  -- 2c. The search_path pin, which is not cosmetic on a DEFINER function.
  --
  -- ⚠ `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, NEVER ARRAY
  -- CONTAINMENT AND NEVER pg_get_functiondef(). This repo has had the same
  -- false alarm twice and 0035 §proof writes it up in full: 0032 hunted the
  -- source spelling in pg_get_functiondef(), whose output is normalised to
  -- ` SET search_path TO ''` so the string `search_path=` never appears in it
  -- at all; 0035 then read proconfig correctly and tested
  -- `proconfig @> array['search_path=']`, which is containment and so demands
  -- an element spelled EXACTLY that. Postgres stores the FLATTENED GUC value
  -- and an empty search_path is flattened with quoting, so the element reads
  -- `search_path=""` and the containment test is false — rolling the migration
  -- back while naming a fault in a function that pins search_path perfectly.
  --
  -- The invariant is that the CLAUSE IS PRESENT, not what it is spelled as.
  -- The value it pins to is the `set search_path = ''` on the create above,
  -- which is where that decision belongs. Identical in form to 0032's and
  -- 0035's, deliberately, so the three cannot drift.
  if not exists (
    select 1
      from pg_proc p
      cross join lateral unnest(coalesce(p.proconfig, '{}'::text[]))
        as cfg(setting)
     where p.oid = fn
       and cfg.setting like 'search_path=%'
  ) then
    problems := array_append(
      problems,
      'last_lead_upload_at() does not pin search_path'
    );
  end if;

  -- 2d. It returns ONE scalar and takes NO argument. Asserted because the
  -- safety argument in this file's header rests on both: a parameter would be a
  -- filter pushed into a DEFINER function over public.leads.
  if (select p.pronargs from pg_proc p where p.oid = fn) <> 0 then
    problems := array_append(problems, 'last_lead_upload_at() has grown a parameter');
  end if;
  if (select p.prorettype from pg_proc p where p.oid = fn) <> 'timestamptz'::regtype then
    problems := array_append(problems, 'last_lead_upload_at() no longer returns timestamptz');
  end if;
  if (select p.proretset from pg_proc p where p.oid = fn) then
    problems := array_append(problems, 'last_lead_upload_at() returns a set, not a scalar');
  end if;

  -- 2e. The grant: staff yes, anonymous no. 0031 §proof checks its own the
  -- same way and for the same reason - a grant is as much part of the
  -- interface as the signature.
  if not has_function_privilege('authenticated', 'public.last_lead_upload_at()', 'execute') then
    problems := array_append(
      problems,
      'authenticated cannot execute last_lead_upload_at() - the report line would fail for everyone'
    );
  end if;
  if has_function_privilege('anon', 'public.last_lead_upload_at()', 'execute') then
    problems := array_append(problems, 'anon can execute last_lead_upload_at()');
  end if;

  -- 2f. And nothing else moved. 0085 reads public.leads and owns nothing else;
  -- `leads_select` staying admin-only is the premise the DEFINER argument above
  -- is built on, so it is re-asserted here rather than assumed.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_select'
  ) then
    problems := array_append(problems, 'leads_select is missing - 0085 never owned it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0085 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0085 applied cleanly: last_lead_upload_at() is a STABLE DEFINER scalar, executable by authenticated and not by anon';
end $$;

commit;
