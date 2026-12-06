-- =============================================================================
-- KUbeats - DOWN migration 0088
--
-- Removes the student leads themselves: the four RPCs, the cross-table SELECT
-- policy, the three tables and the five functions behind their triggers.
-- 0087's catalogues are untouched.
--
-- ⚠ THIS ONE DESTROYS REAL WORK, UNLIKE 0087's. That file rolled back three
-- empty-or-seeded catalogues; this drops every student lead anybody has
-- entered, every follow-up owed on one, and the whole append-only history that
-- was built precisely so those changes could not be lost. There is no backup
-- step here and this file will not take one - read docs/BACKUP-RESTORE.md and
-- take one first if the table has ever been written to. The proof block at the
-- foot reports how many rows went, which is a receipt rather than a warning:
-- by then they are gone.
--
-- ⚠ THE CROSS-TABLE POLICY IS DROPPED BY HAND, BEFORE THE TABLES, and the
-- reason is worth stating precisely rather than overclaiming.
-- `student_lead_history_select` references public.student_leads inside the
-- policy expression, which Postgres records as a real dependency: drop the
-- leads table first and it fails with "policy student_lead_history_select on
-- table student_lead_history depends on table student_leads". Verified by
-- running exactly that.
--   With THIS file's order it would not bite, because section 3 drops
-- student_lead_history first and a table takes its own policies with it. The
-- explicit drop is here anyway, for two reasons: it makes the file
-- order-independent, so a later edit that reorders the drops cannot
-- resurrect the failure; and 0087's rollback had the same shape of trap and
-- was found only by running it. A dependency you have to hold in your head to
-- keep a file working is one that breaks the next time somebody tidies it.
--
-- ⚠ AND CASCADE IS NEVER USED. On 0087 that was a preference; here it is the
-- difference between dropping what this file owns and dropping whatever else
-- somebody has since hung off these tables - Pass 4's report views among them.
-- Naming each object means this file can only ever remove what it knows about
-- and fails loudly on anything it does not.
--
-- DROP ORDER, and every step is forced by something:
--   1. the RPCs, before the tables their bodies name;
--   2. the cross-table policy, before the table it references;
--   3. student_follow_ups, which holds a foreign key into student_leads;
--   4. student_lead_history (no FKs of its own, but its trigger must go with
--      it, which `drop table` handles);
--   5. student_leads;
--   6. the trigger functions, which are only droppable once no trigger uses
--      them - `drop table` has taken those triggers by then.
--
-- `drop ... if exists` throughout, so a partially-applied 0088 rolls back as
-- far as it got rather than stopping on the first thing already gone.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The four RPCs
--
-- Signatures spelled out in full. `drop function public.create_student_lead`
-- without them is ambiguous the moment a second overload exists, and naming
-- the arguments is what makes this file fail rather than guess.
-- -----------------------------------------------------------------------------
drop function if exists public.create_student_lead(text, uuid, uuid, uuid, text, text, date, text, uuid);
drop function if exists public.update_student_lead(uuid, text, uuid, text, text, date, text);
drop function if exists public.change_student_lead_status(uuid, uuid, uuid, date, text);
drop function if exists public.complete_student_follow_up(uuid);


-- -----------------------------------------------------------------------------
-- 2. The cross-table policy - the dependency the header describes
--
-- The only one of the seven policies 0088 creates that reaches outside its own
-- table. The other six go with their tables in section 3.
-- -----------------------------------------------------------------------------
drop policy if exists student_lead_history_select on public.student_lead_history;


-- -----------------------------------------------------------------------------
-- 3. The three tables
--
-- `drop table` takes each table's remaining policies, indexes, grants,
-- constraints and triggers with it, so none of those is dropped by hand - the
-- way 0086's and 0087's own rollbacks do it.
--
-- The row counts are read BEFORE the drops, so the notice at the foot can say
-- what was actually destroyed rather than reporting zero because the tables
-- have gone.
-- -----------------------------------------------------------------------------
do $$
declare
  leads   integer := 0;
  owed    integer := 0;
  history integer := 0;
begin
  if to_regclass('public.student_leads') is not null then
    select count(*) into leads from public.student_leads;
  end if;
  if to_regclass('public.student_follow_ups') is not null then
    select count(*) into owed from public.student_follow_ups;
  end if;
  if to_regclass('public.student_lead_history') is not null then
    select count(*) into history from public.student_lead_history;
  end if;

  if leads > 0 or history > 0 then
    raise notice
      '0088 down is destroying % student lead(s), % follow-up(s) and % history row(s) - these are not recoverable from this file',
      leads, owed, history;
  end if;
end $$;

drop table if exists public.student_follow_ups;
drop table if exists public.student_lead_history;
drop table if exists public.student_leads;


-- -----------------------------------------------------------------------------
-- 4. The five functions the triggers used
--
-- After the tables, because a function with a trigger still pointing at it
-- cannot be dropped. Section 3 took those triggers with their tables.
-- -----------------------------------------------------------------------------
drop function if exists public.record_student_lead_change();
drop function if exists public.reject_student_lead_history_mutation();
drop function if exists public.enforce_student_sub_status_parent();
drop function if exists public.enforce_student_follow_up_when_open();
drop function if exists public.touch_student_lead();


-- -----------------------------------------------------------------------------
-- 5. Prove it went, and prove 0087 did not go with it
--
-- Same array_append() discipline as the up file, for 0041 section 7's reason.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  foreach leftover in array array[
    'student_leads', 'student_lead_history', 'student_follow_ups'
  ] loop
    if to_regclass('public.' || leftover) is not null then
      problems := array_append(problems, format('public.%s still exists', leftover));
    end if;
  end loop;

  foreach leftover in array array[
    'public.create_student_lead(text,uuid,uuid,uuid,text,text,date,text,uuid)',
    'public.update_student_lead(uuid,text,uuid,text,text,date,text)',
    'public.change_student_lead_status(uuid,uuid,uuid,date,text)',
    'public.complete_student_follow_up(uuid)',
    'public.record_student_lead_change()',
    'public.reject_student_lead_history_mutation()',
    'public.enforce_student_sub_status_parent()',
    'public.enforce_student_follow_up_when_open()',
    'public.touch_student_lead()'
  ] loop
    if to_regprocedure(leftover) is not null then
      problems := array_append(problems, format('%s still exists', leftover));
    end if;
  end loop;

  /*
   * ⚠ THE CHECK CASCADE WOULD HAVE DEFEATED. 0088 owns three tables and
   * nothing else; if this file has taken a catalogue or a neighbouring
   * vocabulary with it, that is silent until a rep's picker empties. Named
   * individually rather than counted, so the message says which.
   */
  foreach leftover in array array[
    'public.programs', 'public.lead_statuses', 'public.lead_sub_statuses',
    'public.program_campuses', 'public.lead_status_campuses',
    'public.follow_up_tasks', 'public.institute_statuses'
  ] loop
    if to_regclass(leftover) is null then
      problems := array_append(problems, format(
        '%s is gone - 0088 never owned it and this rollback must not have touched it', leftover));
    end if;
  end loop;

  if to_regprocedure('public.set_lead_status_campuses(uuid,boolean,uuid[])') is null then
    problems := array_append(problems,
      'set_lead_status_campuses is gone - that is 0087''s and this rollback must not have touched it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0088 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0088 down applied cleanly: the student lead tables and their RPCs are gone, and 0087''s catalogues are untouched';
end $$;

commit;
