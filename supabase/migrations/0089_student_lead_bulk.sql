-- =============================================================================
-- KUbeats - migration 0089: bulk insert, and the retired-row read fix
--
-- Pass 3 of 4. Two things, and the first one is a CORRECTION to 0087 rather
-- than an addition.
--
-- WHAT THIS CHANGES
--
--   programs_select            } all three rewritten to drop `is_active` from
--   lead_statuses_select       } the READ. Scope is unchanged.
--   lead_sub_statuses_select   }
--   public.bulk_insert_student_leads()   additive import, no delete, no lock
--
-- -----------------------------------------------------------------------------
-- PART A: WHY THE THREE READ POLICIES LOSE `is_active`
-- -----------------------------------------------------------------------------
--
-- 0087's difference 2 made these three policies narrower than
-- `institute_statuses_select` on purpose, and said so:
--
--     "Nothing in this module has that requirement in Pass 1: a retired
--      programme or status is a picker entry nobody should be offered. ... If
--      a later pass needs a rep to read a retired row, that is a policy change
--      with a reason, not a filter quietly added in TypeScript."
--
-- This is that later pass, and here is the reason.
--
-- 0088 gave `student_leads` three foreign keys into these catalogues. A lead
-- SITS at a status, and an admin may retire that status at any time - which is
-- what retiring is FOR. The moment they do, every lead at it has a `status_id`
-- pointing at a row its own owner can no longer read, and the consequence is
-- not subtle: `listStudentLeads()` embeds `lead_statuses(name, category,
-- tone)`, the embed comes back null, and the rep's own list shows "Status
-- unavailable" against leads whose status is perfectly well recorded. The
-- detail page shows the same. Nothing errors; the data is simply unreadable to
-- the person who entered it.
--
-- `institute_statuses_select` has been `using (true)` since 0027 for exactly
-- this reason, and `listStatusCatalogue()` is where the active filter lives -
-- "a rep still has to RENDER a badge for a status that has since been
-- retired". 0087 copied the shape of that policy and not its lesson.
--
-- SO THE LINE MOVES, IT DOES NOT DISAPPEAR. `is_active` now governs WHAT A
-- PICKER OFFERS, asked in-query by `listStudentLeadCatalogue()` (and by the
-- admin panels, which deliberately ask for retired rows too). It no longer
-- governs whether an already-referenced row can be READ. The campus scope -
-- `is_global` or the junction, with `my_campus()` and `supervises()` - is
-- UNCHANGED on all three policies, which is the half that is actually a
-- boundary.
--
-- WHAT THIS WIDENS, STATED PLAINLY: a rep can now read the name of a retired
-- programme, status or sub-status that is in their campus scope. That is the
-- whole of it. They could already read every ACTIVE one, the rows carry no
-- contact detail and no counts, and `lead_sub_statuses` never had a campus
-- clause at all (0087's difference 4). Nothing here lets anybody WRITE
-- anything new: all six write policies are untouched and still bare
-- `is_admin()`.
--
-- -----------------------------------------------------------------------------
-- PART B: THE ADDITIVE IMPORT, AND WHY IT SHARES NOTHING WITH replace_leads()
-- -----------------------------------------------------------------------------
--
-- `bulk_insert_student_leads()` borrows ONE IDIOM from `replace_leads()`
-- (0078) - `jsonb_array_elements` plus `->>` plus `nullif(btrim(...), '')`, so
-- a client sending a number or a nested object gets its text rendering rather
-- than an error - and NOTHING ELSE. In particular:
--
--   NO `delete from`. That function's whole shape is a snapshot swap: delete
--   every lead, insert the payload. This one only ever ADDS. There is no
--   unqualified DELETE in this file because there is no DELETE at all.
--
--   NO `lock table`. 0078 takes an EXCLUSIVE lock because two concurrent
--   uploads would both delete and then both insert, doubling the snapshot.
--   Nothing here deletes, so two concurrent imports simply both add - which is
--   the correct outcome for an additive operation and needs no serialisation.
--   The advisory lock 0088's status change takes is per-LEAD and is about one
--   row's follow-up; a fresh lead cannot be contended for, because nothing
--   else holds a reference to it yet.
--
--   NO MASKING, NO SOURCE CATALOGUE, NO `on conflict`. A duplicate student is
--   a judgement the IMPORTER makes and the rep confirms, not a constraint -
--   two people can legitimately share a name, and `student_leads` has no
--   unique key on one. Duplicates are detected and flagged in the browser
--   (validation/student-lead-import.ts) and the rep decides; by the time rows
--   reach here they have been chosen.
--
-- ROW BY ROW, NOT SET-AT-ONCE, which is the other structural difference.
-- `replace_leads()` inserts its whole payload in one statement because every
-- row is acceptable by construction. Here a row can be rejected - an unknown
-- programme, a sub-status under the wrong parent, an open status with no date
-- - and the receipt has to say HOW MANY failed. A single INSERT would make one
-- bad row fail the file. So the loop catches per row, counts, and carries on.
--
-- ⚠ AND THE PER-ROW CHECKS HERE ARE NOT THE GUARANTEE. 0088's triggers are:
-- `enforce_student_sub_status_parent()` (FO047) and
-- `enforce_student_follow_up_when_open()` (FO048) fire on every insert
-- whatever this function believes. The explicit checks exist so the receipt
-- can count a failure rather than abort, and so the row never reaches a
-- trigger that would roll the statement back. Belt, braces, and the braces are
-- the triggers.
--
-- RESOLVED BY NAME, AGAINST THE ACTIVE CATALOGUES ONLY. A spreadsheet carries
-- "B.Tech Computer Science", not a uuid, and `lower(btrim(...))` equality is
-- how 0084 already matches a programme name - the same comparison, now against
-- a real catalogue rather than against free text. ACTIVE only, deliberately:
-- Part A makes a retired row READABLE so an existing lead still displays, and
-- that must not become a way to file NEW leads against something an admin has
-- withdrawn.
--
-- ORDER: APPLY AFTER 0088. Section 0 refuses otherwise. Part A is a policy
-- rewrite and takes effect immediately; Part B is additive.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY-ONCE is section 4's assertion rather than a bare `create`: the
--   policy rewrites are `drop ... if exists` + `create`, which are naturally
--   repeatable, so the proof block is what catches a second run of a file that
--   has already landed.
--
-- DOWN
--   supabase/rollbacks/0089_student_lead_bulk_down.sql restores 0087's three
--   `is_active`-gated policies verbatim and drops the RPC. DATA-SAFE: it
--   deletes nothing and creates nothing, which is the one rollback in this
--   module that is. 0087_down and 0088_down are destructive once real leads
--   exist - that is accepted and the pre-deploy pg_dump is what covers it.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0087 and 0088 first
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.lead_statuses') is null
     or to_regclass('public.programs') is null
     or to_regclass('public.lead_sub_statuses') is null then
    raise exception
      '0089 needs 0087: apply supabase/migrations/0087_student_lead_config.sql first';
  end if;

  if to_regclass('public.student_leads') is null
     or to_regclass('public.student_follow_ups') is null then
    raise exception
      '0089 needs 0088: apply supabase/migrations/0088_student_leads.sql first';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. PART A - the three read policies, minus `is_active`
--
-- Each one is 0087's text with the `is_active and (...)` wrapper removed and
-- NOTHING ELSE changed. The campus scope is identical, down to the
-- `supervises()` clause that asks about a SUPERVISED REP'S campus rather than
-- the caller's own - the single easiest line in 0087 to get subtly wrong, and
-- re-pasted rather than rewritten for that reason.
--
-- `drop policy if exists` before each `create`, because Postgres has no
-- `create or replace policy`.
-- -----------------------------------------------------------------------------

drop policy if exists programs_select on public.programs;
create policy programs_select on public.programs
  for select to authenticated
  using (
    public.is_admin()
    or is_global
    or exists (
      select 1
        from public.program_campuses pc
       where pc.program_id = programs.id
         and (
           pc.campus_id = public.my_campus()
           or exists (
             select 1
               from public.profiles r
              where r.campus_id = pc.campus_id
                and public.supervises(r.id)
           )
         )
    )
  );

comment on policy programs_select on public.programs is
  'Readable by an admin, or when global, or when scoped to a campus the '
  'caller can see. DELIBERATELY NOT gated on is_active (0089): a lead sitting '
  'at a retired programme must still display it. is_active governs what a '
  'picker OFFERS and is asked in-query by listStudentLeadCatalogue().';

drop policy if exists lead_statuses_select on public.lead_statuses;
create policy lead_statuses_select on public.lead_statuses
  for select to authenticated
  using (
    public.is_admin()
    or is_global
    or exists (
      select 1
        from public.lead_status_campuses lsc
       where lsc.status_id = lead_statuses.id
         and (
           lsc.campus_id = public.my_campus()
           or exists (
             select 1
               from public.profiles r
              where r.campus_id = lsc.campus_id
                and public.supervises(r.id)
           )
         )
    )
  );

comment on policy lead_statuses_select on public.lead_statuses is
  'Readable by an admin, or when global, or when scoped to a campus the '
  'caller can see. DELIBERATELY NOT gated on is_active (0089) - see 0089''s '
  'header, Part A: a lead at a retired status must keep displaying it to its '
  'owner, which is why institute_statuses_select has been using (true) since '
  '0027.';

drop policy if exists lead_sub_statuses_select on public.lead_sub_statuses;
create policy lead_sub_statuses_select on public.lead_sub_statuses
  for select to authenticated
  using (true);

comment on policy lead_sub_statuses_select on public.lead_sub_statuses is
  'Readable by every signed-in user. A sub-status has no campus of its own '
  '(0087''s difference 4) - it is scoped by its parent being unreadable - and '
  'since 0089 it is not gated on is_active either, so a lead at a retired '
  'sub-status still displays it. Exactly institute_statuses_select''s shape.';


-- -----------------------------------------------------------------------------
-- 2. PART B - bulk_insert_student_leads()
--
-- SECURITY INVOKER with search_path pinned, like every other write in this
-- module: that is what keeps section 6 of 0088 applying INSIDE it. A DEFINER
-- rewrite would let a rep file leads against another rep or another campus.
--
-- THE RECEIPT IS COUNTED AS IT GOES, not promised beforehand - the rule
-- `replace_leads()` states and `DeleteMemberState` states: whoever has just
-- imported two hundred rows is owed what actually landed.
--
--   inserted    rows written
--   failed      rows refused, with the reasons collected alongside
--   duplicates  rows the CALLER marked as a known duplicate and sent anyway
--
-- ⚠ `duplicates` IS ECHOED, NOT DETECTED HERE. Duplicate-ness is a judgement
-- about a person - two students can share a name, and `student_leads` has no
-- unique key on one, deliberately. The browser detects candidates and the rep
-- decides; this function records how many of the rows it was given had been
-- flagged, so the receipt can say "12 inserted, 3 of them possible
-- duplicates". Making it a constraint here would refuse a real second student
-- with a common name.
-- -----------------------------------------------------------------------------
create function public.bulk_insert_student_leads(p_rows jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rep        uuid := (select auth.uid());
  v_admin      boolean := public.is_admin();
  v_campus     uuid;
  v_row        jsonb;
  v_inserted   integer := 0;
  v_failed     integer := 0;
  v_duplicates integer := 0;
  v_errors     jsonb := '[]'::jsonb;
  v_index      integer := 0;

  v_name       text;
  v_mobile     text;
  v_email      text;
  v_remarks    text;
  v_due        date;
  v_program    uuid;
  v_status     uuid;
  v_sub        uuid;
  v_open       boolean;
  v_lead       uuid;
  v_reason     text;
begin
  if v_rep is null then
    raise exception 'Your session has expired. Please sign in again.'
      using errcode = 'FO004';
  end if;

  if not (public.is_rep() or v_admin) then
    raise exception 'Only a rep or an admin can import student leads.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  -- The rep's own campus, never a submitted one. institute-actions.ts's rule,
  -- and the same line create_student_lead() takes.
  v_campus := case when v_admin then null else public.my_campus() end;
  if v_campus is null then
    raise exception 'A student lead needs a campus.' using errcode = 'FO049';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index := v_index + 1;
    v_reason := null;
    v_program := null;
    v_sub := null;
    v_status := null;
    v_open := null;

    -- Every field read as TEXT with `->>`, so a number, a boolean or a nested
    -- object in a cell arrives as its text rendering rather than throwing.
    -- 0078's idiom, for 0078's reason.
    v_name    := nullif(btrim(coalesce(v_row ->> 'student_name', '')), '');
    v_mobile  := nullif(btrim(coalesce(v_row ->> 'mobile', '')), '');
    v_email   := nullif(btrim(coalesce(v_row ->> 'email', '')), '');
    v_remarks := nullif(btrim(coalesce(v_row ->> 'remarks', '')), '');

    if coalesce(v_row ->> 'is_duplicate', '') = 'true' then
      v_duplicates := v_duplicates + 1;
    end if;

    begin
      if v_name is null then
        v_reason := 'Student Name is required.';
        raise exception using errcode = 'check_violation';
      end if;

      -- A date is read as text and cast here, so a malformed one is this
      -- row's failure rather than the statement's.
      if nullif(btrim(coalesce(v_row ->> 'follow_up_date', '')), '') is null then
        v_due := null;
      else
        v_due := (v_row ->> 'follow_up_date')::date;
      end if;

      /*
       * NAMES RESOLVED AGAINST THE ACTIVE CATALOGUES, by lower(btrim(...))
       * equality - 0084's comparison, now against a real catalogue. ACTIVE
       * only: Part A above makes a retired row READABLE so an existing lead
       * still displays, and that must not become a way to file NEW leads
       * against something an admin has withdrawn.
       *
       * The lookups go through this caller's own session, so a status scoped
       * to another campus is simply not found - the same refusal a rep would
       * get from the picker, arriving as a named reason rather than as a
       * foreign-key violation.
       */
      if nullif(btrim(coalesce(v_row ->> 'program', '')), '') is not null then
        select p.id into v_program
          from public.programs p
         where p.is_active
           and lower(btrim(p.name)) = lower(btrim(v_row ->> 'program'))
         limit 1;
        if v_program is null then
          v_reason := format('Program "%s" is not on the list.', btrim(v_row ->> 'program'));
          raise exception using errcode = 'check_violation';
        end if;
      end if;

      if nullif(btrim(coalesce(v_row ->> 'status', '')), '') is null then
        v_reason := 'Status is required.';
        raise exception using errcode = 'check_violation';
      end if;

      select s.id, s.category = 'open' into v_status, v_open
        from public.lead_statuses s
       where s.is_active
         and lower(btrim(s.name)) = lower(btrim(v_row ->> 'status'))
       limit 1;
      if v_status is null then
        v_reason := format('Status "%s" is not on the list.', btrim(v_row ->> 'status'));
        raise exception using errcode = 'check_violation';
      end if;

      if nullif(btrim(coalesce(v_row ->> 'sub_status', '')), '') is not null then
        -- Matched WITHIN the resolved status, so "belongs to the wrong parent"
        -- and "does not exist" are one lookup and one reason. FO047 is the
        -- backstop if this ever lets one through.
        select ss.id into v_sub
          from public.lead_sub_statuses ss
         where ss.is_active
           and ss.status_id = v_status
           and lower(btrim(ss.name)) = lower(btrim(v_row ->> 'sub_status'))
         limit 1;
        if v_sub is null then
          -- Worded as the preview words it (validation/student-lead-import.ts),
          -- so a row refused here after passing the browser check reports the
          -- same reason rather than a second phrasing of it.
          v_reason := format(
            'Sub Status "%s" does not belong to status "%s".',
            btrim(v_row ->> 'sub_status'), btrim(v_row ->> 'status'));
          raise exception using errcode = 'check_violation';
        end if;
      end if;

      -- Rule FO048, asked here so the receipt can name the row. The trigger
      -- asks it again on the insert below.
      if v_open and v_due is null then
        v_reason := format(
          'Status "%s" leaves the lead open, so a Follow-up Date is needed.',
          btrim(v_row ->> 'status'));
        raise exception using errcode = 'check_violation';
      end if;

      insert into public.student_leads (
        rep_id, campus_id, program_id, status_id, sub_status_id,
        student_name, mobile, email, follow_up_date, remarks, created_by
      ) values (
        v_rep, v_campus, v_program, v_status, v_sub,
        v_name, v_mobile, v_email,
        case when v_open then v_due else null end,
        v_remarks, v_rep
      )
      returning id into v_lead;

      /*
       * The pending follow-up, if the status owes one. No advisory lock and no
       * dedupe, for create_student_lead()'s reason: the lead was created one
       * statement ago and nothing else can hold a reference to it yet.
       * `student_follow_ups_one_pending` is still the guarantee.
       *
       * The history row is the trigger's, inside this transaction.
       */
      if v_open then
        insert into public.student_follow_ups (lead_id, rep_id, due_date)
        values (v_lead, v_rep, v_due);
      end if;

      v_inserted := v_inserted + 1;

    exception when others then
      /*
       * ⚠ PER ROW, SO ONE BAD ROW DOES NOT FAIL THE FILE - which is the whole
       * reason this is a loop rather than one INSERT ... SELECT. A PL/pgSQL
       * block with an EXCEPTION clause is a subtransaction, so the failed
       * row's partial work is rolled back and the import carries on.
       *
       * SQLERRM IS NOT SURFACED. `v_reason` is set by the checks above and is
       * wording this file owns; anything else - a CHECK, FO047, FO048, a
       * foreign key - falls back to a sentence rather than to database text,
       * which is the rule CLAUDE.md states for every error a user can see.
       */
      v_failed := v_failed + 1;
      v_errors := v_errors || jsonb_build_object(
        'row', v_index,
        'student_name', coalesce(v_name, ''),
        'reason', coalesce(v_reason, 'That row could not be saved.')
      );
    end;
  end loop;

  return jsonb_build_object(
    'inserted', v_inserted,
    'failed', v_failed,
    'duplicates', v_duplicates,
    'errors', v_errors
  );
end;
$$;

revoke all on function public.bulk_insert_student_leads(jsonb) from public;
revoke all on function public.bulk_insert_student_leads(jsonb) from anon;
grant execute on function public.bulk_insert_student_leads(jsonb) to authenticated;

comment on function public.bulk_insert_student_leads(jsonb) is
  'ADDITIVE import of student leads - it only ever adds, and contains no '
  'DELETE and no table lock, which is the whole difference from '
  'replace_leads() (0078). Resolves programme, status and sub-status NAMES to '
  'ids against the ACTIVE catalogues; refuses a row per row rather than '
  'failing the file, and returns {inserted, failed, duplicates, errors}. A '
  'rep''s campus comes from my_campus(), never from the payload.';


-- -----------------------------------------------------------------------------
-- 3. Prove it landed
--
-- array_append() throughout, never `||` on the problems array: 0041 section 7
-- records that `||` with a bare literal fails with 22P02 exactly when a check
-- has something to report. (`v_errors || jsonb_build_object(...)` above is a
-- JSONB concatenation, which is a different operator on a different type and
-- is the idiomatic way to append there.)
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid := to_regprocedure('public.bulk_insert_student_leads(jsonb)');
  qual     text;
  tbl      text;
begin
  -- 3a. PART A: none of the three read policies may still ask is_active, and
  --     all three must still ask the scope. Checked by reading the policy
  --     expression back, which is what catches a hand-edit as well as a
  --     half-applied file.
  foreach tbl in array array['programs', 'lead_statuses'] loop
    select pg_get_expr(polqual, polrelid) into qual
      from pg_policy
     where polname = tbl || '_select'
       and polrelid = ('public.' || tbl)::regclass;

    if qual is null then
      problems := array_append(problems, format('%s_select is missing', tbl));
    else
      if position('is_active' in qual) > 0 then
        problems := array_append(problems, format(
          '%s_select still gates on is_active - a lead at a retired row would show no %s to its own owner',
          tbl, tbl));
      end if;
      -- The scope half is UNCHANGED and must still be all there.
      if position('is_admin' in qual) = 0
         or position('is_global' in qual) = 0
         or position('my_campus' in qual) = 0
         or position('supervises' in qual) = 0 then
        problems := array_append(problems, format(
          '%s_select lost a campus-scope clause - 0089 was only supposed to drop is_active', tbl));
      end if;
    end if;
  end loop;

  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'lead_sub_statuses_select'
     and polrelid = 'public.lead_sub_statuses'::regclass;
  if qual is null then
    problems := array_append(problems, 'lead_sub_statuses_select is missing');
  elsif position('is_active' in qual) > 0 then
    problems := array_append(problems,
      'lead_sub_statuses_select still gates on is_active');
  end if;

  -- 3b. AND NO WRITE POLICY MOVED. 0089 owns the three reads and nothing else;
  --     a rewrite that loosened a write would be silent until a rep edited the
  --     vocabulary.
  foreach tbl in array array['programs', 'lead_statuses', 'lead_sub_statuses'] loop
    if (select count(*) from pg_policy
         where polrelid = ('public.' || tbl)::regclass) <> 3 then
      problems := array_append(problems,
        format('%s no longer has exactly three policies', tbl));
    end if;

    if (select count(*) from pg_policy
         where polrelid = ('public.' || tbl)::regclass
           and polcmd in ('a', 'w')
           and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
               like '%is_admin%') <> 2 then
      problems := array_append(problems,
        format('%s write policies are no longer both admin-gated', tbl));
    end if;

    -- Retire-only survives: still no DELETE grant and no delete policy.
    if has_table_privilege('authenticated', 'public.' || tbl, 'DELETE') then
      problems := array_append(problems, format('%s now grants DELETE', tbl));
    end if;
  end loop;

  -- 3c. PART B: the RPC, INVOKER, search_path pinned, granted correctly.
  --
  -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array containment:
  -- Postgres stores the FLATTENED guc value, so an empty search_path reads
  -- `search_path=""` and `@> array['search_path=']` is false on a function that
  -- pins it perfectly. 0085 section 2c writes the trap up.
  if fn is null then
    problems := array_append(problems, 'bulk_insert_student_leads is missing');
  else
    if (select p.prosecdef from pg_proc p where p.oid = fn) then
      problems := array_append(problems,
        'bulk_insert_student_leads is SECURITY DEFINER, not INVOKER - a rep could file leads against another rep or campus');
    end if;

    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems,
        'bulk_insert_student_leads does not pin search_path');
    end if;

    if has_function_privilege('anon', fn, 'EXECUTE')
       or not has_function_privilege('authenticated', fn, 'EXECUTE') then
      problems := array_append(problems,
        'bulk_insert_student_leads execute grants are not anon-denied/authenticated-only');
    end if;

    /*
     * ⚠ THE ADDITIVE PROPERTY, ASSERTED AGAINST THE BODY. This is the one
     * invariant that separates this function from replace_leads(), and the one
     * a later edit is most likely to undo by reaching for that file as a
     * template. A DELETE or a LOCK TABLE in here would turn an import into a
     * snapshot swap, and the first anybody would know is a rep's pipeline
     * emptying.
     */
    if (select position('delete' in lower(p.prosrc)) from pg_proc p where p.oid = fn) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads contains a DELETE - it is supposed to be purely additive');
    end if;

    if (select position('lock table' in lower(p.prosrc)) from pg_proc p where p.oid = fn) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads takes a table lock - nothing it does needs serialising');
    end if;

    -- The campus must come from my_campus(), never from the payload.
    if (select position('my_campus' in lower(p.prosrc)) from pg_proc p where p.oid = fn) = 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads no longer reads my_campus() - a rep could import against another campus');
    end if;
  end if;

  -- 3d. 0088's triggers are the backstop the loop relies on, so their absence
  --     is this file's problem too.
  foreach tbl in array array[
    'student_leads_sub_status_parent', 'student_leads_follow_up_when_open',
    'student_leads_record_create'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.student_leads'::regclass and tgname = tbl
    ) then
      problems := array_append(problems, format(
        'trigger %s is missing - the bulk import relies on it as the backstop', tbl));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0089 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0089 applied cleanly: the three catalogue reads no longer gate on is_active (scope unchanged), and bulk_insert_student_leads() is in place - INVOKER, additive, no DELETE and no table lock';
end $$;

commit;
