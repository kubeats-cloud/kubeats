-- =============================================================================
-- KUbeats - DOWN migration 0096
--
-- Removes the remembered column mapping: one function and one table. Two
-- objects, and nothing else.
--
-- ⚠ THERE IS NOTHING TO RESTORE, AND THAT IS BY DESIGN OF 0096. That file
-- replaced no function and altered no table - it added a table beside the leads
-- subtree and a function that writes only to it. `replace_leads()`, `my_leads()`
-- and all four `lead_upload_*` RPCs still carry the bodies 0081, 0092 and 0095
-- gave them, so this rollback cannot break the upload it is rolling back past.
-- Compare 0092's rollback, which has to explain at length why an earlier draft
-- of its own migration would have made this file the dangerous half of the pair.
--
-- WHAT THIS DESTROYS: every header mapping an admin has taught the importer.
-- NO LEAD IS LOST - `public.leads` is not read, written, locked or counted
-- anywhere in this file, and neither is `lead_sources` or `lead_source_reps`.
-- The cost is that the next upload of a file with non-canonical headings asks
-- the admin to map those columns again, exactly as it did before 0096. The
-- confirm screen still shows every column and still refuses to import anything
-- invisibly; it simply has no memory to pre-fill from.
--
-- ⚠ SO BACK THE TABLE UP FIRST IF THE MAPPINGS MATTER. One line, and it is
-- cheap - the table has one row per unusual heading, which is tens of rows at
-- the very most:
--
--   \copy (select * from public.lead_header_overrides)
--     to 'lead_header_overrides.csv' with csv header
--
-- `drop ... if exists` throughout, so a partially-applied 0096 rolls back as
-- far as it got rather than stopping on the first thing already gone - which is
-- exactly the state 0096 §0b refuses to apply on top of, so this file is what
-- that message points at. CASCADE is never used: naming each object means this
-- file can only remove what it knows about and fails loudly on anything it does
-- not, the rule 0088's rollback states at length.
--
-- DROP ORDER, and it is forced:
--   1. the function, whose body names the table;
--   2. the table, which takes its primary key, both CHECKs, its policy and its
--      grants with it.
--
-- The policy is NOT dropped by hand here, unlike `lead_upload_chunks`' two in
-- 0092's rollback. That pair had to go first because they REFERENCED another
-- table; `lead_header_overrides_select` references only `is_admin()` and its
-- own table, so `drop table` removes it cleanly. Dropping a policy whose table
-- is about to go would be noise that reads like a precaution.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. The write RPC
--
-- Signature spelled out in full. `drop function public.set_lead_header_overrides`
-- without it is ambiguous the moment a second overload exists, and naming the
-- argument is what makes this file fail rather than guess - 0092's rollback
-- makes the same point about its four.
--
-- Before the table, because the body names it. (Postgres would not actually
-- stop us the other way round - a plpgsql body is not parsed at drop time - but
-- the order that matches the dependency is the one that stays correct if the
-- function is ever rewritten in SQL.)
-- -----------------------------------------------------------------------------
drop function if exists public.set_lead_header_overrides(jsonb);


-- -----------------------------------------------------------------------------
-- 2. The table
--
-- Takes with it: the primary key, `lead_header_overrides_key_normalised`,
-- `lead_header_overrides_field_valid`, the `lead_header_overrides_select`
-- policy, the SELECT grant to `authenticated`, and the foreign key to
-- `public.profiles`.
--
-- ⚠ `public.profiles` IS NOT TOUCHED. The foreign key lives on THIS side of the
-- relationship, so dropping this table removes the constraint and leaves every
-- profile exactly as it was. Nothing anywhere references
-- `lead_header_overrides`, so there is no third object to find.
-- -----------------------------------------------------------------------------
drop table if exists public.lead_header_overrides;


-- -----------------------------------------------------------------------------
-- 3. Proof that the rollback is complete
--
-- Both objects gone, and - the half that matters more - the leads upload still
-- intact. A rollback that removed its own two objects AND quietly took a
-- function the import depends on with it would pass a check that only looked at
-- what it meant to drop.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
begin
  if to_regclass('public.lead_header_overrides') is not null then
    problems := array_append(problems, 'public.lead_header_overrides is still there');
  end if;

  if to_regprocedure('public.set_lead_header_overrides(jsonb)') is not null then
    problems := array_append(problems, 'public.set_lead_header_overrides(jsonb) is still there');
  end if;

  -- The upload this rollback must not have disturbed.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'public.replace_leads(jsonb,text[]) is missing - 0096 never touched it and this rollback must not have either');
  end if;

  if to_regprocedure('public.my_leads()') is null then
    problems := array_append(problems,
      'public.my_leads() is missing - 0096 never touched it and this rollback must not have either');
  end if;

  if to_regprocedure('public.lead_upload_commit(uuid,text[])') is null then
    problems := array_append(problems,
      'public.lead_upload_commit(uuid,text[]) is missing - 0096 never touched it and this rollback must not have either');
  end if;

  if to_regclass('public.leads') is null
     or to_regclass('public.lead_sources') is null
     or to_regclass('public.lead_source_reps') is null then
    problems := array_append(problems,
      'part of the leads subtree is missing - 0096 only ever added a table beside it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0096 rollback did not complete: %', array_to_string(problems, '; ');
  end if;

  raise notice '0096 rolled back: lead_header_overrides and set_lead_header_overrides(jsonb) are gone; replace_leads, my_leads, lead_upload_commit and the leads subtree are untouched. supabase/migrations/0096_lead_header_overrides.sql can be applied again.';
end $$;


commit;
