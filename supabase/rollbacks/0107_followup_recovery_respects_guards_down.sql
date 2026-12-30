-- =============================================================================
-- KUbeats - DOWN migration 0107
--
-- Puts back 0073's materialise_due_followups(), verbatim. THAT BODY IS A KNOWN
-- BUG: a rep holding one of the rows 0107's header describes loses Today's plan
-- again the next time they open the app. No code goes back with this.
-- =============================================================================

begin;

create or replace function public.materialise_due_followups()
returns void language plpgsql security invoker set search_path='' as $$
declare
  uid uuid := auth.uid();
  purpose public.purposes%rowtype;
  task record;
  existing public.daily_plans%rowtype;
begin
  if uid is null or not public.is_rep() then
    raise exception 'Only a Rep can load their daily follow-ups.' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text,51));
  select * into purpose from public.purposes
    where is_active and activity='meeting' and not requires_note
    order by (label='Follow-up') desc,label limit 1;
  if not found then raise exception 'An active follow-up meeting purpose is required.' using errcode='22023'; end if;

  -- Recover scheduled institute follow-ups from the latest saved visit, without copying reports.
  insert into public.follow_up_tasks(member,institute_id,kind,due_date,purpose_id,from_visit_id)
  select uid,v.institute_id,coalesce(v.next_action,'meeting'),v.follow_up_date,purpose.id,v.id
  from (select distinct on (institute_id) * from public.visits
        where reported_at is not null order by institute_id,date desc,created_at desc,id) v
  join public.institutes i on i.id=v.institute_id
  where i.registered_by=uid and i.deleted_at is null and public.institute_status_is_open(i.status)
    and v.follow_up_date<=public.app_today()
    and not exists(select 1 from public.follow_up_tasks t where t.from_visit_id=v.id
      or (t.member=uid and t.institute_id=v.institute_id and t.due_date=v.follow_up_date));

  -- The same recovery for a saved call with a scheduled date but no next task
  -- yet. The CALL track decides whether that call still owes a follow-up.
  insert into public.follow_up_tasks(member,institute_id,kind,due_date,purpose_id,from_call_id)
  select uid,c.institute_id,coalesce(c.next_action,'meeting'),c.follow_up_date,purpose.id,c.id
  from public.follow_up_tasks c join public.institutes i on i.id=c.institute_id
  where c.member=uid and c.kind='call' and c.reported_at is not null
    and c.follow_up_date<=public.app_today() and i.deleted_at is null
    and i.registered_by=uid and public.call_status_is_open(i.call_status)
    and not exists(select 1 from public.follow_up_tasks t where t.from_call_id=c.id
      or (t.member=uid and t.institute_id=c.institute_id and t.due_date=c.follow_up_date
          and t.created_at>=c.reported_at));

  for task in select t.* from public.follow_up_tasks t join public.institutes i on i.id=t.institute_id
    where t.member=uid and t.kind='meeting' and t.done_at is null
      and t.due_date<=public.app_today() and i.deleted_at is null
      and public.institute_status_is_open(i.status) order by t.due_date,t.id
  loop
    select * into existing from public.daily_plans
      where follow_up_task_id=task.id and cancelled_at is null for update;
    if found then
      if existing.date>=public.app_today() or existing.checkin_at is not null then continue; end if;
      update public.daily_plans set cancelled_at=now() where id=existing.id;
    end if;
    select * into existing from public.daily_plans
      where member=uid and date=public.app_today() and institute_id=task.institute_id
        and purpose_id=purpose.id and follow_up_task_id is null and cancelled_at is null
      order by created_at limit 1 for update;
    if found then
      update public.daily_plans set follow_up_task_id=task.id where id=existing.id;
      if existing.checkout_at is not null then
        update public.follow_up_tasks set done_at=existing.checkout_at,outcome='done' where id=task.id;
      end if;
    else
      insert into public.daily_plans(member,date,institute_id,purpose,purpose_id,follow_up_task_id)
      values(uid,public.app_today(),task.institute_id,purpose.label,purpose.id,task.id);
    end if;
  end loop;
end;
$$;

revoke all on function public.materialise_due_followups() from public,anon;
grant execute on function public.materialise_due_followups() to authenticated;

do $$
declare
  problems text[] := '{}';
  fn   oid := to_regprocedure('public.materialise_due_followups()');
  body text;
begin
  if fn is null then
    raise exception '0107 rollback did not apply cleanly: materialise_due_followups() is missing';
  end if;
  select regexp_replace(prosrc, '\s+', ' ', 'g') into body from pg_proc where oid = fn;

  if position('then purpose.id end' in body) > 0
     or position('i.status is null' in body) > 0 then
    problems := array_append(problems, '0107''s body is still installed');
  end if;
  if position('i.registered_by=uid and public.call_status_is_open(i.call_status)' in body) = 0 then
    problems := array_append(problems, '0073''s call-track gate is missing');
  end if;


  -- INVOKER, so RLS and every trigger still decide what this rep may write.
  if (select prosecdef from pg_proc where oid = fn) then
    problems := array_append(problems, 'it is SECURITY DEFINER, and must be INVOKER');
  end if;
  if not exists (
    select 1 from pg_proc p, unnest(coalesce(p.proconfig, '{}'::text[])) as c(setting)
     where p.oid = fn and c.setting in ('search_path=', 'search_path=""')
  ) then
    problems := array_append(problems, 'it does not pin an empty search_path');
  end if;
  if (select prorettype from pg_proc where oid = fn) <> 'void'::regtype then
    problems := array_append(problems, 'it no longer returns void');
  end if;
  if has_function_privilege('anon', fn, 'EXECUTE') then
    problems := array_append(problems, 'anon can execute it');
  end if;
  if not has_function_privilege('authenticated', fn, 'EXECUTE') then
    problems := array_append(problems, 'authenticated cannot execute it - every rep Dashboard would fail');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0107 rollback did not apply cleanly: %', array_to_string(problems, '; ');
  end if;
  raise notice '0107 rolled back: materialise_due_followups() is 0073''s again.';
end $$;

commit;
