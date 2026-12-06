-- =============================================================================
-- KUbeats - DOWN migration 0090
--
-- Drops the report, the reassignment RPC and the owner guard.
--
-- DATA-SAFE, like 0089's. It reads nothing, writes nothing and deletes
-- nothing: three functions and one trigger go, and every lead, follow-up and
-- history row is untouched. The module's four rollbacks divide cleanly:
--
--   0087_down  drops the catalogues. Once leads exist it cannot run at all.
--   0088_down  destroys every lead, follow-up and history row.
--   0089_down  safe.
--   0090_down  this file. Safe.
--
-- ⚠ WHAT ROLLING THIS BACK ACTUALLY COSTS, and the second item is the one
-- worth pausing on:
--
--   * The report goes. `/student-leads/report` and its export route call
--     `student_lead_report` by name, so both answer "could not find the
--     function" until the code is rolled back with them. Loud, and only a
--     report.
--
--   * ⚠ `student_leads.rep_id` BECOMES EDITABLE BY A REP AGAIN. The guard is
--     the only thing enforcing FO052, and `student_leads_update` (0088)
--     permits a rep to update their own rows — including that column. With
--     the trigger gone, a rep can hand their own lead to another rep, or take
--     one they can already see, by a direct PostgREST call. The UI offers no
--     such control, so this is a hole rather than a feature, and it is the
--     reason to roll the CODE back only and leave this file alone unless the
--     trigger itself is the problem.
--
-- DROP ORDER: the trigger before its function, because a function with a
-- trigger pointing at it cannot be dropped.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The two callable functions
--
-- Signatures spelled out. `drop function public.student_lead_report` without
-- them is ambiguous the moment a second overload exists, and naming the
-- arguments is what makes this file fail rather than guess.
-- -----------------------------------------------------------------------------
drop function if exists public.student_lead_report(date, date, uuid, uuid, uuid, uuid, uuid, text);
drop function if exists public.reassign_student_lead(uuid, uuid);


-- -----------------------------------------------------------------------------
-- 2. The owner guard — trigger first, then the function
-- -----------------------------------------------------------------------------
drop trigger if exists student_leads_guard_owner on public.student_leads;
drop function if exists public.guard_student_lead_owner();


-- -----------------------------------------------------------------------------
-- 3. Prove it went, and prove nothing else did
--
-- Same array_append() discipline as the up file, for 0041 section 7's reason.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  foreach leftover in array array[
    'public.student_lead_report(date,date,uuid,uuid,uuid,uuid,uuid,text)',
    'public.reassign_student_lead(uuid,uuid)',
    'public.guard_student_lead_owner()'
  ] loop
    if to_regprocedure(leftover) is not null then
      problems := array_append(problems, format('%s still exists', leftover));
    end if;
  end loop;

  if exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_leads'::regclass
       and tgname = 'student_leads_guard_owner'
  ) then
    problems := array_append(problems, 'the rep_id guard trigger still exists');
  end if;

  /*
   * ⚠ AND 0088's OWN TRIGGERS SURVIVED. This file drops one trigger off
   * `student_leads`; taking the history recorder or either rule trigger with
   * it would be silent until a lead changed and recorded nothing, or until an
   * open status accepted a lead with no follow-up date.
   */
  foreach leftover in array array[
    'student_leads_record_create', 'student_leads_record_change',
    'student_leads_sub_status_parent', 'student_leads_follow_up_when_open',
    'student_leads_touch'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.student_leads'::regclass and tgname = leftover
    ) then
      problems := array_append(problems, format(
        'trigger %s is gone - 0090 never owned it and this rollback must not have touched it', leftover));
    end if;
  end loop;

  foreach leftover in array array[
    'public.student_leads', 'public.student_follow_ups',
    'public.student_lead_history'
  ] loop
    if to_regclass(leftover) is null then
      problems := array_append(problems, format(
        '%s is gone - 0090 never owned it and this rollback must not have touched it', leftover));
    end if;
  end loop;

  foreach leftover in array array[
    'public.create_student_lead(text,uuid,uuid,uuid,text,text,date,text,uuid)',
    'public.change_student_lead_status(uuid,uuid,uuid,date,text)',
    'public.bulk_insert_student_leads(jsonb)'
  ] loop
    if to_regprocedure(leftover) is null then
      problems := array_append(problems, format(
        '%s is gone - that belongs to 0088 or 0089 and this rollback must not have touched it', leftover));
    end if;
  end loop;

  if array_length(problems, 1) > 0 then
    raise exception '0090 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0090 down applied cleanly: the report and the reassignment are gone, no data was touched - but student_leads.rep_id is editable by a rep again until the trigger is restored';
end $$;

commit;
