-- =============================================================================
-- KUbeats - migration 0086: a VISIT STATUS may be available at MANY campuses
--
-- WHAT THIS ADDS
--
--   public.institute_statuses.is_global   true = offered at every campus and
--                                         needs no status_campuses rows
--   public.status_campuses                the junction: which campuses a
--                                         non-global status is offered at
--   public.set_status_campuses()          admin-only atomic replacement of one
--                                         status's whole campus scope
--
-- MIRRORS 0077 (purpose_campuses) DELIBERATELY AND ALMOST LINE FOR LINE. The
-- client asked for the same thing on statuses that 0077 gave purposes: an admin
-- picks SEVERAL campuses, not one. Everything 0077's header argues - why a
-- junction rather than a second column, why the RPC is the only writer, why it
-- is SECURITY INVOKER, why the write policies are admin-only - applies here
-- unchanged, so it is not restated. Only the three DIFFERENCES are, below.
--
-- DIFFERENCE 1: THE KEY IS THE STATUS NAME, NOT AN id.
-- public.institute_statuses has `status text primary key` and no id column at
-- all (0010), and `institutes.status`, `visits.status_set_to`,
-- `institute_status_history.status` and `status_fields.status` are all foreign
-- keys to that text. So the junction column is `status text`, not `status_id`
-- uuid - a `status_id` here would be a column with nothing to point at.
-- `on update cascade` as well as `on delete cascade`, matching status_fields
-- (0054) and NOT matching institutes/visits/history: those three are
-- `on update restrict` BECAUSE that is what refuses to rename a status somebody
-- has already used, which is the rule renameStatus() relies on. A campus scope
-- is not history, so it should follow a rename rather than block one.
--
-- DIFFERENCE 2: THERE WAS ALREADY A SINGLE-CAMPUS COLUMN, AND IT IS RETIRED
-- HERE. 0065 gave this table `campus_id uuid` with NULL meaning "every campus",
-- and institute_statuses_select has been reading it ever since. Two sources of
-- truth for one question is how a status ends up visible at one campus and
-- scoped at another, so section 3 MOVES every scoped row into the junction and
-- then sets `campus_id` back to NULL on every row. The column is kept, DORMANT:
-- dropping it would need the rollback to invent values, and this repo keeps a
-- superseded column rather than losing what it held (visits.follow_up_time,
-- 0023, is the precedent). Nothing reads it after this file; the rollback is
-- what puts values back into it.
--
-- DIFFERENCE 3: THE SCOPE IS ENFORCED BY RLS HERE, NOT BY THE APP.
-- `purposes_select` is `using (true)` and 0077 therefore left reads alone -
-- purposeIsAvailableToCampus() in TypeScript is what filters a purpose picker.
-- `institute_statuses_select` has been the enforcement point for this table
-- since 0027 and was rewritten by 0065 to read campus_id, so moving the scope
-- into a junction MEANS REWRITING THAT POLICY - section 5 - or every status an
-- admin puts on two campuses would be invisible at both. listStatusCatalogue()
-- still selects with no filter of its own and needed no change, exactly as 0065
-- records.
--   AND SO DOES status_fields_select. 0067 copied 0065's four clauses inline,
--   because a status_fields row has no campus of its own and has to ask the
--   status it belongs to. Its own header names drifting from
--   institute_statuses_select as the risk; leaving it behind here would hide a
--   multi-campus status's dynamic fields from the very reps who can see the
--   status. Both policies are rewritten together and the proof block checks the
--   same landmarks on both.
--
-- ON RLS INSIDE AN RLS PREDICATE, which section 5's junction lookup raises and
-- which is worth being explicit about: a table referenced inside a policy
-- expression has ITS OWN policies applied too, so the lookup sees only the rows
-- status_campuses_select would return. That is benign here because
-- status_campuses_select is the same rule pointed at the same question: a rep
-- sees their own campus's junction rows, a team lead additionally sees those of
-- a campus holding a rep they supervise, and an admin short-circuits on
-- is_admin() before the lookup runs at all. If that policy were ever narrowed
-- the failure direction is a status DISAPPEARING from a picker, never one
-- appearing where it should not - fail-closed, which is the right way round for
-- a visibility rule.
--
-- ORDER: APPLY THIS BEFORE THE CODE SHIPS. The reverse of 0033 and the same way
-- round as the usual advice, for a reason worth stating:
--   * Applied first, old code still running: visibility is unchanged (section 3
--     preserves it exactly), reads keep working, and the only casualty is that
--     the old single-campus Select on Settings writes `campus_id`, which
--     nothing reads any more - an admin re-scoping a status in that window
--     appears to succeed and does nothing. Recoverable in one tap afterwards.
--   * Code shipped first, migration not applied: listStatusRows() selects
--     `is_global` and embeds `status_campuses`, so the Status Management card
--     empties and every add fails. Loud, and it blocks the admin's screen.
-- Neither is a disaster; the first is strictly smaller, so apply then deploy.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY ONCE: section 2 creates a table without `if not exists`, so a
--   second run fails loudly rather than re-running the backfill.
--
-- DOWN
--   supabase/rollbacks/0086_status_campuses_down.sql drops the policies, the
--   RPC, the table and the column, restores 0065's and 0067's policy text, and
--   puts campus_id back for every status that carries exactly ONE campus. A
--   status spread across several cannot survive the narrowing and is returned
--   to GLOBAL rather than arbitrarily pinned to one of them - the permissive
--   direction, named in a NOTICE so an admin can re-scope by hand.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. is_global - the flag that replaces "campus_id is null"
--
-- NOT NULL DEFAULT TRUE, so every existing row is global the instant the column
-- exists and section 3 narrows only the rows that were already narrow. Exactly
-- 0077's shape and for the same reason: a new status is offered everywhere
-- unless an admin says otherwise, because a status scoped by accident is a rep
-- on every other campus losing it from their picker with nothing on screen to
-- explain why.
-- -----------------------------------------------------------------------------
alter table public.institute_statuses
  add column if not exists is_global boolean not null default true;

comment on column public.institute_statuses.is_global is
  'True means offered at every campus and requires no status_campuses rows. '
  'False means offered only at the one or more campuses assigned atomically '
  'through set_status_campuses(). Replaces the "campus_id is null" test 0065 '
  'introduced; see that column''s comment.';


-- -----------------------------------------------------------------------------
-- 2. The junction, its index, its grants and its four policies
--
-- Column-for-column 0077's purpose_campuses apart from the key type, including
-- created_at - it is never read by the app and is kept because a junction row
-- is the only record that an admin made this choice at all.
-- -----------------------------------------------------------------------------
create table public.status_campuses (
  status     text not null,
  campus_id  uuid not null,
  created_at timestamptz not null default now(),

  constraint status_campuses_pkey primary key (status, campus_id),
  constraint status_campuses_status_fk
    foreign key (status) references public.institute_statuses (status)
      on update cascade on delete cascade,
  constraint status_campuses_campus_fk
    foreign key (campus_id) references public.campuses (id) on delete restrict
);

comment on table public.status_campuses is
  'Which campuses a non-global visit status is offered at. One row per '
  '(status, campus); the PRIMARY KEY is the uniqueness. Empty for a global '
  'status. Written only by set_status_campuses().';

create index status_campuses_campus_idx
  on public.status_campuses (campus_id);

alter table public.status_campuses enable row level security;

revoke all on public.status_campuses from anon;
revoke all on public.status_campuses from authenticated;
grant select, insert, update, delete on public.status_campuses to authenticated;

create policy status_campuses_select on public.status_campuses
  for select to authenticated
  using (
    public.is_admin()
    or campus_id = public.my_campus()
    or exists (
      select 1
        from public.profiles r
       where r.campus_id = status_campuses.campus_id
         and public.supervises(r.id)
    )
  );

create policy status_campuses_insert on public.status_campuses
  for insert to authenticated
  with check (public.is_admin());

create policy status_campuses_update on public.status_campuses
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy status_campuses_delete on public.status_campuses
  for delete to authenticated
  using (public.is_admin());


-- -----------------------------------------------------------------------------
-- 3. Move 0065's single campus into the junction, then retire the column
--
-- IN A BLOCK SO IT CAN PROVE ITSELF. The whole risk of this file is a scoped
-- status quietly becoming global, which would put one campus's statuses in
-- every campus's picker; counting before and after and refusing to commit on a
-- mismatch is cheap, and a `where` on every UPDATE keeps it legal under
-- safeupdate for the authenticated role.
--
-- Every statement is qualified. No unfiltered UPDATE or DELETE appears in this
-- file or in the RPC below.
-- -----------------------------------------------------------------------------
do $$
declare
  scoped integer;
  linked integer;
begin
  select count(*) into scoped
    from public.institute_statuses
   where campus_id is not null;

  insert into public.status_campuses (status, campus_id)
  select s.status, s.campus_id
    from public.institute_statuses s
   where s.campus_id is not null;

  select count(*) into linked from public.status_campuses;
  if linked <> scoped then
    raise exception
      '0086 backfill did not preserve the scope: % campus-scoped status(es) became % junction row(s)',
      scoped, linked;
  end if;

  update public.institute_statuses
     set is_global = false
   where campus_id is not null;

  update public.institute_statuses
     set campus_id = null
   where campus_id is not null;

  raise notice
    '0086 backfill: % campus-scoped status(es) moved from institute_statuses.campus_id into status_campuses',
    scoped;
end $$;

comment on column public.institute_statuses.campus_id is
  'DORMANT SINCE 0086. It held the ONE campus a status was scoped to (0065), '
  'with NULL meaning every campus. 0086 moved every value into '
  'public.status_campuses so a status can be offered at several campuses, set '
  'this column back to NULL on every row, and rewrote '
  'institute_statuses_select and status_fields_select to read is_global and '
  'the junction instead. Nothing reads it now. Kept rather than dropped so the '
  '0086 rollback has somewhere to put the scope back; see that file for what '
  'happens to a status spread across more than one campus.';


-- -----------------------------------------------------------------------------
-- 4. set_status_campuses() - the only writer
--
-- SECURITY INVOKER, like set_purpose_campuses() and for the same reason: the
-- admin check is explicit, and keeping it INVOKER means the junction's own RLS
-- still applies inside it rather than being punched through. search_path is
-- pinned and every name fully qualified, which is this repo's rule for every
-- function.
--
-- One call replaces the whole scope, so an admin never sees a half-applied
-- selection: the DELETE is filtered to the one status, and the INSERT that
-- follows is in the same transaction.
-- -----------------------------------------------------------------------------
create function public.set_status_campuses(
  p_status text,
  p_is_global boolean,
  p_campus_ids uuid[]
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_campus_ids uuid[];
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change status campuses.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_status is null or btrim(p_status) = '' or p_is_global is null then
    raise exception 'A status and availability mode are required.'
      using errcode = 'check_violation';
  end if;

  perform 1
    from public.institute_statuses
   where status = p_status
   for update;
  if not found then
    raise exception 'That status does not exist.' using errcode = 'foreign_key_violation';
  end if;

  select coalesce(array_agg(distinct campus_id order by campus_id), '{}'::uuid[])
    into v_campus_ids
    from unnest(coalesce(p_campus_ids, '{}'::uuid[])) as requested(campus_id);

  if not p_is_global and cardinality(v_campus_ids) = 0 then
    raise exception 'Choose at least one campus, or choose All campuses.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
      from unnest(v_campus_ids) requested(campus_id)
     where requested.campus_id is null
        or not exists (
          select 1 from public.campuses c where c.id = requested.campus_id
        )
  ) then
    raise exception 'One or more selected campuses do not exist.'
      using errcode = 'foreign_key_violation';
  end if;

  delete from public.status_campuses where status = p_status;

  if p_is_global then
    update public.institute_statuses set is_global = true where status = p_status;
  else
    insert into public.status_campuses (status, campus_id)
    select p_status, requested.campus_id
      from unnest(v_campus_ids) as requested(campus_id);

    update public.institute_statuses set is_global = false where status = p_status;
  end if;
end;
$$;

revoke all on function public.set_status_campuses(text, boolean, uuid[]) from public;
revoke all on function public.set_status_campuses(text, boolean, uuid[]) from anon;
grant execute on function public.set_status_campuses(text, boolean, uuid[])
  to authenticated;

comment on function public.set_status_campuses(text, boolean, uuid[]) is
  'Admin-only atomic replacement of a visit status''s campus scope. Global '
  'removes all junction rows and sets is_global; non-global requires at least '
  'one existing campus. The text/boolean/uuid[] twin of '
  'set_purpose_campuses() - see 0086''s header for why the key is the status '
  'name rather than an id.';


-- -----------------------------------------------------------------------------
-- 5. The visibility rewrite - both policies, together
--
-- FOUR CLAUSES AGAIN, with the first and third rewritten:
--
--   is_global                            - was `campus_id is null`
--   public.is_admin()                    - unchanged from 0065
--   a junction row for my campus         - was `campus_id = my_campus()`
--   a junction row for a campus holding
--   a rep I supervise                    - was the same test against campus_id
--
-- The supervises() clause is still written against public.supervises() rather
-- than profiles.team_lead_id, for the reason 0042 rewrote thirty policies that
-- way: one function answers "may the caller see this member's work", and a
-- second hand-written copy of that question is exactly the drift these
-- assertion blocks exist to catch.
--
-- status_fields_select gets the identical predicate, reached through the status
-- its row belongs to. Written inline rather than factored into a shared
-- function, matching the choice 0065, 0066 and 0067 each made and for the
-- reason 0067 gives: the policy stays readable on its own, and section 6 checks
-- both texts for the same landmarks so they cannot drift apart silently.
-- -----------------------------------------------------------------------------
drop policy if exists institute_statuses_select on public.institute_statuses;
create policy institute_statuses_select on public.institute_statuses
  for select to authenticated
  using (
    is_global
    or public.is_admin()
    or exists (
      select 1
        from public.status_campuses sc
       where sc.status = institute_statuses.status
         and (
           sc.campus_id = public.my_campus()
           or exists (
             select 1
               from public.profiles r
              where r.campus_id = sc.campus_id
                and public.supervises(r.id)
           )
         )
    )
  );

drop policy if exists status_fields_select on public.status_fields;
create policy status_fields_select on public.status_fields
  for select to authenticated
  using (
    exists (
      select 1
        from public.institute_statuses s
       where s.status = status_fields.status
         and (
           s.is_global
           or public.is_admin()
           or exists (
             select 1
               from public.status_campuses sc
              where sc.status = s.status
                and (
                  sc.campus_id = public.my_campus()
                  or exists (
                    select 1
                      from public.profiles r
                     where r.campus_id = sc.campus_id
                       and public.supervises(r.id)
                  )
                )
           )
         )
    )
  );


-- -----------------------------------------------------------------------------
-- 6. Prove it landed
--
-- STRUCTURAL, plus the three consistency invariants the backfill leaves behind.
-- That a rep at one campus really does see a status scoped to two campuses, and
-- that a rep elsewhere does not, needs two authenticated sessions and lives in
-- tests/integration/status-campuses.test.ts - the same division 0077 states.
--
-- array_append() throughout, never `||`. 0041 section 7 records why: `||` on a
-- text[] with a bare literal fails with 22P02 exactly when a check has
-- something to report, so the bug hides until the moment the proof is needed.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid := to_regprocedure('public.set_status_campuses(text,boolean,uuid[])');
  qual     text;
  n        integer;
begin
  -- 6a. The column.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'institute_statuses'
       and column_name = 'is_global' and is_nullable = 'NO'
       and column_default = 'true'
  ) then
    problems := array_append(problems,
      'institute_statuses.is_global is missing, nullable, or not default true');
  end if;

  -- 6b. The junction's shape: the key, both foreign keys and the index.
  if to_regclass('public.status_campuses') is null then
    raise exception '0086 did not apply cleanly: public.status_campuses is missing';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'status_campuses_pkey'
       and conrelid = 'public.status_campuses'::regclass
       and contype = 'p'
       and pg_get_constraintdef(oid) = 'PRIMARY KEY (status, campus_id)'
  ) then
    problems := array_append(problems,
      'status_campuses primary key is missing or has the wrong columns - (status, campus_id) is the uniqueness');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'status_campuses_status_fk'
       and conrelid = 'public.status_campuses'::regclass
       and confrelid = 'public.institute_statuses'::regclass
       and confdeltype = 'c'
       and confupdtype = 'c'
  ) then
    problems := array_append(problems,
      'the status FK is missing, or is not ON DELETE CASCADE ON UPDATE CASCADE');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'status_campuses_campus_fk'
       and conrelid = 'public.status_campuses'::regclass
       and confrelid = 'public.campuses'::regclass
       and confdeltype = 'r'
  ) then
    problems := array_append(problems, 'the campus FK is missing or not ON DELETE RESTRICT');
  end if;

  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'status_campuses'
       and indexname = 'status_campuses_campus_idx'
  ) then
    problems := array_append(problems, 'status_campuses_campus_idx is missing');
  end if;

  -- 6c. RLS on the junction: enabled, four policies, reads scoped, writes
  --     admin-only. The same questions 0077 asks of its own.
  if not (select relrowsecurity from pg_class where oid = 'public.status_campuses'::regclass) then
    problems := array_append(problems, 'RLS is not enabled on status_campuses');
  end if;

  if (select count(*) from pg_policy where polrelid = 'public.status_campuses'::regclass) <> 4 then
    problems := array_append(problems,
      'expected select/insert/update/delete status_campuses policies');
  end if;

  if not exists (
    select 1 from pg_policy
     where polname = 'status_campuses_select'
       and polrelid = 'public.status_campuses'::regclass
       and polcmd = 'r'
       and pg_get_expr(polqual, polrelid) like '%is_admin%'
       and pg_get_expr(polqual, polrelid) like '%my_campus%'
       and pg_get_expr(polqual, polrelid) like '%supervises%'
  ) then
    problems := array_append(problems,
      'status_campuses_select is missing a required visibility clause');
  end if;

  if (select count(*) from pg_policy
       where polrelid = 'public.status_campuses'::regclass
         and polcmd in ('a', 'w', 'd')
         and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
             like '%is_admin%') <> 3 then
    problems := array_append(problems, 'status_campuses write policies are not all admin-gated');
  end if;

  -- 6d. Grants: staff yes, anonymous no - on the table and on the function. A
  --     grant is as much part of the interface as the signature.
  if has_table_privilege('anon', 'public.status_campuses', 'SELECT')
     or has_table_privilege('anon', 'public.status_campuses', 'INSERT')
     or has_table_privilege('anon', 'public.status_campuses', 'UPDATE')
     or has_table_privilege('anon', 'public.status_campuses', 'DELETE') then
    problems := array_append(problems, 'anon unexpectedly has status_campuses privileges');
  end if;

  if not has_table_privilege('authenticated', 'public.status_campuses', 'SELECT')
     or not has_table_privilege('authenticated', 'public.status_campuses', 'INSERT')
     or not has_table_privilege('authenticated', 'public.status_campuses', 'UPDATE')
     or not has_table_privilege('authenticated', 'public.status_campuses', 'DELETE') then
    problems := array_append(problems,
      'authenticated is missing a required status_campuses table grant');
  end if;

  -- 6e. The RPC: present, INVOKER, search_path pinned, granted correctly.
  if fn is null then
    problems := array_append(problems, 'set_status_campuses RPC is missing');
  else
    if (select p.prosecdef from pg_proc p where p.oid = fn) then
      problems := array_append(problems,
        'set_status_campuses is SECURITY DEFINER, not INVOKER - campus scoping would stop applying inside it');
    end if;

    -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array
    -- containment and never pg_get_functiondef(). 0085 section 2c writes the
    -- whole trap up: Postgres stores the FLATTENED guc value, so an empty
    -- search_path reads `search_path=""` and `@> array['search_path=']` is
    -- false on a function that pins it perfectly. The invariant is that the
    -- CLAUSE IS PRESENT.
    if not exists (
      select 1
        from pg_proc p
        cross join lateral unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
       where p.oid = fn
         and cfg.setting like 'search_path=%'
    ) then
      problems := array_append(problems, 'set_status_campuses does not pin search_path');
    end if;

    if has_function_privilege('anon', fn, 'EXECUTE')
       or not has_function_privilege('authenticated', fn, 'EXECUTE') then
      problems := array_append(problems,
        'set_status_campuses execute grants are not anon-denied/authenticated-only');
    end if;
  end if;

  -- 6f. The backfill's three invariants. Together they say: the old column is
  --     empty, no scoped status lost its campuses, and no global status kept
  --     any. Any one of the three failing is a status in the wrong picker.
  select count(*) into n from public.institute_statuses where campus_id is not null;
  if n <> 0 then
    problems := array_append(problems, format(
      '%s status(es) still carry the dormant campus_id - section 3 is supposed to leave every row NULL', n));
  end if;

  select count(*) into n
    from public.institute_statuses s
   where not s.is_global
     and not exists (select 1 from public.status_campuses sc where sc.status = s.status);
  if n <> 0 then
    problems := array_append(problems, format(
      '%s non-global status(es) have no campus at all - they would be invisible to every rep', n));
  end if;

  select count(*) into n
    from public.status_campuses sc
   where not exists (
     select 1 from public.institute_statuses s where s.status = sc.status and not s.is_global
   );
  if n <> 0 then
    problems := array_append(problems, format(
      '%s junction row(s) belong to a GLOBAL status - the two halves of the scope disagree', n));
  end if;

  -- 6g. institute_statuses_select: the new shape, and the old one gone.
  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'institute_statuses_select'
     and polrelid = 'public.institute_statuses'::regclass;

  if qual is null then
    problems := array_append(problems, 'institute_statuses_select is missing');
  else
    if position('is_global' in qual) = 0 then
      problems := array_append(problems,
        'institute_statuses_select does not read is_global - the rewrite did not apply');
    end if;
    if position('status_campuses' in qual) = 0 then
      problems := array_append(problems,
        'institute_statuses_select does not consult status_campuses - a multi-campus status would be invisible');
    end if;
    if position('campus_id IS NULL' in qual) > 0 then
      problems := array_append(problems,
        'institute_statuses_select still tests campus_id IS NULL - 0065''s clause survived the rewrite');
    end if;
    if position('is_admin' in qual) = 0 then
      problems := array_append(problems, 'institute_statuses_select lost its admin clause');
    end if;
    if position('my_campus' in qual) = 0 then
      problems := array_append(problems, 'institute_statuses_select lost its own-campus clause');
    end if;
    if position('supervises' in qual) = 0 then
      problems := array_append(problems,
        'institute_statuses_select lost its supervises() clause - a cross-campus team lead would lose statuses');
    end if;
  end if;

  -- 6h. status_fields_select: the same landmarks, reached through the status
  --     the row belongs to. 0067's own assertion checks the join; this checks
  --     that the predicate inside it moved with 6g.
  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'status_fields_select'
     and polrelid = 'public.status_fields'::regclass;

  if qual is null then
    problems := array_append(problems, 'status_fields_select is missing');
  else
    if position('institute_statuses' in qual) = 0 then
      problems := array_append(problems, 'status_fields_select no longer joins institute_statuses');
    end if;
    if position('is_global' in qual) = 0 or position('status_campuses' in qual) = 0 then
      problems := array_append(problems,
        'status_fields_select was left on 0067''s campus_id predicate - a multi-campus status would show the status and hide its dynamic fields');
    end if;
    if position('supervises' in qual) = 0 then
      problems := array_append(problems, 'status_fields_select lost its supervises() clause');
    end if;
  end if;

  -- 6i. And nothing else on either table moved. 0086 owns the select policies
  --     and the new objects; the admin-only write policies are 0027's and are
  --     re-asserted rather than assumed.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'institute_statuses'
       and policyname = 'institute_statuses_insert'
  ) or not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'institute_statuses'
       and policyname = 'institute_statuses_update'
  ) then
    problems := array_append(problems,
      'an institute_statuses write policy is missing - 0086 never owned them');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0086 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0086 applied cleanly: status_campuses + set_status_campuses() are in place, and institute_statuses_select and status_fields_select both read is_global and the junction';
end $$;

commit;
