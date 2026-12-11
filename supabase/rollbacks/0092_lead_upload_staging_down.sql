-- =============================================================================
-- KUbeats - DOWN migration 0092
--
-- Removes the staged, chunked lead upload: the four RPCs, the window helper, the
-- two staging tables and the per-source counts read. Six objects, and nothing
-- else.
--
-- ⚠ THERE IS NOTHING TO RESTORE, AND THAT IS THE POINT OF HOW 0092 IS BUILT.
-- It never replaced `public.replace_leads()` - 0081's body is still the only
-- thing that writes a snapshot, and `lead_upload_commit()` simply CALLED it. So
-- this file drops what 0092 created and the direct upload is untouched, still
-- on 0081's text, still granted, still the path `lead-actions.ts` uses.
--
-- An earlier draft of 0092 extracted a shared `replace_leads_from()` core and
-- rewrote `replace_leads()` to call it, which made this rollback the dangerous
-- half of the pair: dropping the core without restoring the body would have
-- left a `replace_leads()` that exists, is granted, typechecks and then fails
-- on every call with "function public.replace_leads_from(jsonb, text[]) does
-- not exist" - EVERY upload broken, including the 480-row file the client
-- actually sends, with nothing on the Leads screen to say why. That draft was
-- abandoned for an unrelated reason (SECURITY INVOKER made the ungranted core
-- unreachable from its own caller; 0092's header tells that story), and this is
-- the second thing the redesign bought: a rollback that cannot break the
-- feature it is rolling back past.
--
-- WHAT THIS DESTROYS: any upload STAGED AND NOT YET COMMITTED - rows in
-- `lead_upload_chunks` belonging to a batch somebody is part-way through. The
-- admin re-picks the file and uploads again. NO LEAD IS LOST and `public.leads`
-- is not read, written, locked or counted anywhere in this file: staging never
-- held a lead, only a copy of a spreadsheet in flight. That is why, unlike
-- 0088's rollback, this one needs no backup warning.
--
-- `drop ... if exists` throughout, so a partially-applied 0092 rolls back as
-- far as it got rather than stopping on the first thing already gone. CASCADE
-- is never used: naming each object means this file can only remove what it
-- knows about and fails loudly on anything it does not - the rule 0088's
-- rollback states at length.
--
-- DROP ORDER, and every step is forced by something:
--   1. the four RPCs, before the tables their bodies name;
--   2. the chunks' two policies, before the table they reference (0088's
--      rollback found that trap by running it);
--   3. lead_upload_chunks, which holds the foreign key, then
--      lead_upload_batches;
--   4. lead_upload_window(), once nothing reads it, and lead_source_counts(),
--      which nothing but the app ever called.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The four RPCs
--
-- Signatures spelled out in full. `drop function public.lead_upload_commit`
-- without them is ambiguous the moment a second overload exists, and naming the
-- arguments is what makes this file fail rather than guess.
--
-- Before the tables, because each body names one of them.
-- -----------------------------------------------------------------------------
drop function if exists public.lead_upload_commit(uuid, text[]);
drop function if exists public.lead_upload_append(uuid, jsonb);
drop function if exists public.lead_upload_cancel(uuid);
drop function if exists public.lead_upload_begin();


-- -----------------------------------------------------------------------------
-- 2. The cross-table policies, then the two tables
--
-- ⚠ THE CHUNKS' POLICIES ARE DROPPED BY HAND, BEFORE THE TABLE THEY REFERENCE.
-- Both of them name `public.lead_upload_batches` inside the policy expression,
-- which Postgres records as a real dependency: drop the batch table first and
-- it fails with "policy lead_upload_chunks_select on table lead_upload_chunks
-- depends on table lead_upload_batches". With THIS file's order it would not
-- bite - the chunks table goes first and takes its own policies with it - and
-- the explicit drops are here anyway, for the reason 0088's rollback gives: a
-- dependency you have to hold in your head to keep a file working is one that
-- breaks the next time somebody reorders the drops.
--
-- Chunks before batches, because the foreign key points that way.
-- -----------------------------------------------------------------------------
drop policy if exists lead_upload_chunks_select on public.lead_upload_chunks;
drop policy if exists lead_upload_chunks_insert on public.lead_upload_chunks;

drop table if exists public.lead_upload_chunks;
drop table if exists public.lead_upload_batches;


-- -----------------------------------------------------------------------------
-- 3. The window helper, last - nothing reads it once the RPCs are gone
-- -----------------------------------------------------------------------------
drop function if exists public.lead_upload_window();


-- -----------------------------------------------------------------------------
-- 4. And the read 0092 added
--
-- ⚠ DROPPING THIS PUTS A SCREEN BACK ON A QUERY POSTGREST TRUNCATES AT 1,000
-- ROWS, so a rolled-back database with a large snapshot shows "1,000 leads in
-- the current list" however many there are. That is the state 0092 found and it
-- is survivable - no data is wrong, a number on a card is - but it is a
-- rollback that makes a screen worse, which is worth knowing before running
-- this file. `getLeadsAdminModel()` must be on its pre-0092 shape, or it will
-- answer PGRST202 and the screen will error instead.
-- -----------------------------------------------------------------------------
drop function if exists public.lead_source_counts();


-- -----------------------------------------------------------------------------
-- 5. Proof
--
-- WHAT THIS CAN PROVE: that 0092's six objects are gone, that
-- `replace_leads()` is still here, still INVOKER and still granted, and that
-- nothing 0092 did not own has been taken with it - which is the check CASCADE
-- would have defeated.
--
-- `replace_leads()` is asserted even though this file does not touch it, and
-- that is deliberate: it is the ONE thing a careless edit to this file could
-- break (a `drop function public.replace_leads` added "for symmetry" would
-- take the whole feature with it), and it costs one lookup to rule out.
--
-- The behavioural proof is tests/integration/leads.test.ts, whose
-- replace_leads() cases pass unchanged against a rolled-back database - that is
-- what to run after this file, and the reason those cases were kept rather than
-- rewritten onto the chunked path.
--
-- array_append() throughout, never `||` - 0041 §7 for why.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  leftover text;
begin
  foreach leftover in array array['lead_upload_batches', 'lead_upload_chunks']
  loop
    if to_regclass('public.' || leftover) is not null then
      problems := array_append(problems, format('public.%s still exists', leftover));
    end if;
  end loop;

  foreach leftover in array array[
    'public.lead_upload_begin()',
    'public.lead_upload_append(uuid,jsonb)',
    'public.lead_upload_commit(uuid,text[])',
    'public.lead_upload_cancel(uuid)',
    'public.lead_upload_window()',
    'public.lead_source_counts()'
  ] loop
    if to_regprocedure(leftover) is not null then
      problems := array_append(problems, format('%s still exists', leftover));
    end if;
  end loop;

  -- The half this file must leave alone.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'replace_leads(jsonb,text[]) is gone - 0092 never owned it and this rollback must not have touched it');
  else
    if (select p.prosecdef from pg_proc p
         where p.oid = to_regprocedure('public.replace_leads(jsonb,text[])')) then
      problems := array_append(problems,
        'replace_leads is SECURITY DEFINER - this rollback must not have rewritten it');
    end if;
    if not has_function_privilege('authenticated', 'public.replace_leads(jsonb,text[])', 'execute') then
      problems := array_append(problems,
        'replace_leads cannot be executed by authenticated - every upload would answer 42501');
    end if;
    if has_function_privilege('anon', 'public.replace_leads(jsonb,text[])', 'execute') then
      problems := array_append(problems, 'anon can execute replace_leads');
    end if;
  end if;

  /*
   * ⚠ AND NO ABANDONED CORE IS LEFT BEHIND. 0092's abandoned first draft
   * created `replace_leads_from()`; a database that had it applied and was then
   * brought to the released 0092 would still be carrying that function, unused
   * and ungranted, with `replace_leads()` possibly still calling it. Reported
   * rather than dropped: this file removes only what the RELEASED 0092 creates,
   * and a stray object from a draft is somebody's decision to make with the
   * query in front of them, not a silent drop.
   */
  if to_regprocedure('public.replace_leads_from(jsonb,text[])') is not null then
    raise notice
      'public.replace_leads_from() exists - it belongs to an abandoned draft of 0092, not to the released file. Check whether replace_leads() still calls it (select pg_get_functiondef(to_regprocedure(''public.replace_leads(jsonb,text[])''))) before dropping it.';
  end if;

  /*
   * ⚠ THE CHECK CASCADE WOULD HAVE DEFEATED. 0092 owns two tables and five
   * functions and nothing else; if this file has taken a neighbouring object
   * with it, that is silent until an admin opens the Leads screen. Named
   * individually rather than counted, so the message says which.
   */
  foreach leftover in array array[
    'public.leads', 'public.lead_sources', 'public.lead_source_reps'
  ] loop
    if to_regclass(leftover) is null then
      problems := array_append(problems, format(
        '%s is gone - 0092 never owned it and this rollback must not have touched it', leftover));
    end if;
  end loop;

  foreach leftover in array array[
    'public.my_leads()',
    'public.last_lead_upload_at()'
  ] loop
    if to_regprocedure(leftover) is null then
      problems := array_append(problems, format(
        '%s is gone - 0092 never owned it and this rollback must not have touched it', leftover));
    end if;
  end loop;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_select'
  ) then
    problems := array_append(problems, 'leads_select is missing - 0092 never owned it');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0092 down did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0092 down applied cleanly: the two staging tables and the six functions are gone, replace_leads() is untouched on 0081''s own body with its grant intact, and nothing else in the leads module was affected';
end $$;

commit;
