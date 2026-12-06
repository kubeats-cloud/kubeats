-- =============================================================================
-- KUbeats - DOWN migration 0089
--
-- Puts the three catalogue read policies back on 0087's `is_active` gate and
-- drops the bulk import.
--
-- ⚠ THE ONE ROLLBACK IN THIS MODULE THAT IS DATA-SAFE, and it is worth saying
-- so because the other two are not. 0089 created no table, wrote no row and
-- deleted nothing; reversing it removes one function and restores three policy
-- expressions. Nothing a rep has entered is touched.
--
--   0087_down  drops the catalogues. Once leads exist it cannot run at all -
--              student_leads holds three foreign keys into them.
--   0088_down  drops every lead, every follow-up and the whole append-only
--              history. It says so in a NOTICE as it goes, by which time they
--              are gone.
--   0089_down  this file. Safe.
--
-- That asymmetry is accepted rather than fixed: the pre-deploy pg_dump
-- (docs/BACKUP-RESTORE.md) is what covers the other two, and a rollback of a
-- feature in use is a restore, not a migration.
--
-- ⚠ WHAT ROLLING THIS BACK ACTUALLY COSTS, stated plainly: the bug 0089 fixed
-- comes back. A lead sitting at a status, programme or sub-status an admin has
-- since RETIRED stops displaying it to its own owner — `listStudentLeads()`
-- embeds the catalogue row, the embed comes back null under the restored
-- policy, and the Status column reads "Status unavailable" on data that is
-- perfectly well recorded. Nothing errors. If any status has been retired
-- since 0089 was applied, expect that the moment this runs.
--
-- ⚠ AND ANY IMPORT IN FLIGHT FAILS, loudly rather than quietly: the UI calls
-- `bulk_insert_student_leads` by name, so the action returns "Could not find
-- the function" until the code is rolled back with it. Deploy order in
-- reverse: code first, then this.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The RPC
--
-- Signature spelled out. `drop function public.bulk_insert_student_leads`
-- without it is ambiguous the moment a second overload exists, and naming the
-- argument is what makes this file fail rather than guess.
-- -----------------------------------------------------------------------------
drop function if exists public.bulk_insert_student_leads(jsonb);


-- -----------------------------------------------------------------------------
-- 2. 0087's three read policies, restored verbatim
--
-- Character for character what 0087 section 6 creates, including the
-- `supervises()` clause that asks about a SUPERVISED REP'S campus rather than
-- the caller's own — re-pasted rather than rewritten, because writing it the
-- other way round would collapse it into the `my_campus()` clause beside it
-- and silently cost a team lead every campus but their own.
--
-- No CASCADE anywhere in this file, and nothing is dropped but the function.
-- -----------------------------------------------------------------------------

drop policy if exists programs_select on public.programs;
create policy programs_select on public.programs
  for select to authenticated
  using (
    public.is_admin()
    or (
      is_active
      and (
        is_global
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
      )
    )
  );

drop policy if exists lead_statuses_select on public.lead_statuses;
create policy lead_statuses_select on public.lead_statuses
  for select to authenticated
  using (
    public.is_admin()
    or (
      is_active
      and (
        is_global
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
      )
    )
  );

drop policy if exists lead_sub_statuses_select on public.lead_sub_statuses;
create policy lead_sub_statuses_select on public.lead_sub_statuses
  for select to authenticated
  using (public.is_admin() or is_active);


-- -----------------------------------------------------------------------------
-- 3. Prove it went back
--
-- Same array_append() discipline as the up file, for 0041 section 7's reason.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  qual     text;
  tbl      text;
begin
  if to_regprocedure('public.bulk_insert_student_leads(jsonb)') is not null then
    problems := array_append(problems, 'bulk_insert_student_leads still exists');
  end if;

  -- All three back on the is_active gate, with their scope intact.
  foreach tbl in array array['programs', 'lead_statuses'] loop
    select pg_get_expr(polqual, polrelid) into qual
      from pg_policy
     where polname = tbl || '_select'
       and polrelid = ('public.' || tbl)::regclass;

    if qual is null then
      problems := array_append(problems, format('%s_select is missing', tbl));
    else
      if position('is_active' in qual) = 0 then
        problems := array_append(problems,
          format('%s_select was not restored to 0087''s is_active gate', tbl));
      end if;
      if position('my_campus' in qual) = 0 or position('supervises' in qual) = 0 then
        problems := array_append(problems,
          format('%s_select lost a campus-scope clause on the way back', tbl));
      end if;
    end if;
  end loop;

  select pg_get_expr(polqual, polrelid) into qual
    from pg_policy
   where polname = 'lead_sub_statuses_select'
     and polrelid = 'public.lead_sub_statuses'::regclass;
  if qual is null then
    problems := array_append(problems, 'lead_sub_statuses_select is missing');
  elsif position('is_active' in qual) = 0 then
    problems := array_append(problems,
      'lead_sub_statuses_select was not restored to 0087''s is_active gate');
  end if;

  /*
   * ⚠ AND 0088's TABLES ARE STILL THERE. This file owns one function and three
   * policy expressions; if it has taken a lead table with it, that is silent
   * until a rep opens an empty pipeline. Checked rather than assumed — the
   * same guard 0087_down and 0088_down each carry for their own neighbours.
   */
  foreach tbl in array array[
    'public.student_leads', 'public.student_follow_ups',
    'public.student_lead_history', 'public.programs',
    'public.lead_statuses', 'public.lead_sub_statuses'
  ] loop
    if to_regclass(tbl) is null then
      problems := array_append(problems, format(
        '%s is gone - 0089 never owned it and this rollback must not have touched it', tbl));
    end if;
  end loop;

  foreach tbl in array array[
    'public.create_student_lead(text,uuid,uuid,uuid,text,text,date,text,uuid)',
    'public.change_student_lead_status(uuid,uuid,uuid,date,text)'
  ] loop
    if to_regprocedure(tbl) is null then
      problems := array_append(problems, format(
        '%s is gone - that is 0088''s and this rollback must not have touched it', tbl));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0089 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0089 down applied cleanly: the three catalogue reads are back on 0087''s is_active gate and the bulk import is gone - no data was touched';
end $$;

commit;
