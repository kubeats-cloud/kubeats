-- =============================================================================
-- KUbeats - DOWN migration 0077
--
-- Removes purpose campus availability. Existing purposes and historical plan
-- links remain; after rollback every active purpose is again offered globally.
-- =============================================================================

begin;

drop function if exists public.set_purpose_campuses(uuid, boolean, uuid[]);
drop table if exists public.purpose_campuses;
alter table public.purposes drop column if exists is_global;

do $$
declare
  problems text[] := '{}';
begin
  if to_regprocedure('public.set_purpose_campuses(uuid,boolean,uuid[])') is not null then
    problems := problems || 'set_purpose_campuses still exists';
  end if;
  if to_regclass('public.purpose_campuses') is not null then
    problems := problems || 'purpose_campuses still exists';
  end if;
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'purposes'
       and column_name = 'is_global'
  ) then
    problems := problems || 'purposes.is_global still exists';
  end if;
  if array_length(problems, 1) > 0 then
    raise exception '0077 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;
end $$;

commit;
