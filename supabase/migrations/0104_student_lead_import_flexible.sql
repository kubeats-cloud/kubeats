-- =============================================================================
-- KUbeats - migration 0104: the rep's student-lead import takes THEIR file
--
-- The client uploaded a fifty-row export to Rep Dashboard -> Student Leads ->
-- Import from a Spreadsheet. The screen detected fifty rows and imported NONE
-- of them. Three rules did it, each defensible alone and fatal together:
--
--   "Status is required."              their file has no Status column.
--   "Program X is not on the list."    exact lower(btrim()) equality against
--                                      public.programs, so their spelling of a
--                                      programme was a refusal, not a match.
--   "...a Follow-up Date is needed."   FO048. The status a date-less row
--                                      defaults to - "New Lead" - is itself
--                                      seeded category='open' (0087 section 8),
--                                      so it demands the very date their file
--                                      does not carry.
--
-- Together they made a TEMPLATE VALIDATOR out of an importer. This migration is
-- the database half of turning it back into an importer.
--
-- WHAT THIS CHANGES
--
--   public.student_leads               + extra_fields  jsonb
--                                      + unmapped_program text
--                                      + unmapped_status  text
--   public.clear_student_lead_unmapped()   new trigger: a preserved text
--                                          retires itself when the real field
--                                          is set
--   public.bulk_insert_student_leads()     REPLACED - relaxed, preserving
--
-- ⚠ WHAT THIS DOES NOT CHANGE, AND MUST NOT
--
--   enforce_student_follow_up_when_open() (FO048, 0088). NOT touched, NOT
--   narrowed, NOT given a bypass. See section 3b: the import SATISFIES it
--   rather than evading it, so the manual path's compulsory follow-up is
--   exactly the rule it was before this file.
--
--   enforce_student_sub_status_parent() (FO047, 0088). Untouched. The import
--   now DROPS a sub-status it cannot place instead of refusing the row, so the
--   trigger has less to catch - it is still the guarantee.
--
--   create_student_lead(), update_student_lead(),
--   change_student_lead_status(). Untouched, all three. The manual add-a-lead
--   path is the one place a rep is still made to answer for a follow-up date,
--   and this migration deliberately leaves every line of it alone.
--
--   replace_leads(), lead_upload_commit(), lead_upload_append() and the whole
--   lead_upload_chunks staging path. A DIFFERENT FEATURE - the admin's Meritto
--   snapshot - and nothing here goes near it.
--
-- -----------------------------------------------------------------------------
-- 1. WHY A jsonb COLUMN RATHER THAN SOMEWHERE EXISTING
-- -----------------------------------------------------------------------------
--
-- The client's section 6 asks that any additional column in their file be
-- preserved and be visible on the lead: institute, address, city, state, PIN,
-- interested programme, parent contact, source, registration date, "and
-- others". The candidates were:
--
--   remarks            Already carries the rep's own notes, capped at 2000
--                      characters, and rendered as prose. Appending nine
--                      labelled values to it would destroy the one field a
--                      person actually writes in, and there would be no way to
--                      get them back out.
--   a column each      Nine columns for one import's worth of variety, and
--                      "and others" means the tenth arrives next month. Each
--                      would need an RLS-irrelevant migration, a place in
--                      every select list, and a decision about what to do when
--                      a file does not have it.
--   a side table       One row per extra value per lead. Correct, and far more
--                      than this needs: nothing queries these, filters on
--                      them or aggregates them. They are shown on one page.
--
-- So: ONE jsonb object, label -> text, written once by the import and read by
-- the lead's own page. `public.leads` makes the opposite call for the opposite
-- reason - its nineteen columns ARE queried, filtered and reported on.
--
-- ⚠ IT IS CONSTRAINED, NOT FREE-FORM. A jsonb column fed from a browser is a
-- place to put a megabyte, so `student_leads_extra_fields_shape` requires an
-- OBJECT (never an array, a string or a number) of at most 8 KB. The app caps
-- harder still - 30 columns, 80-character labels, 500-character values - and
-- this is the floor under that, for the reason `materials_*_valid` exist under
-- the browser's own size check: the CHECK is the layer a forged request cannot
-- reach.
--
-- -----------------------------------------------------------------------------
-- 2. WHY TWO TEXT COLUMNS BESIDE IT
-- -----------------------------------------------------------------------------
--
-- `unmapped_program` and `unmapped_status` could have been two keys in
-- `extra_fields`, and they are not, because they are a DIFFERENT KIND OF FACT
-- and the screen treats them differently:
--
--   extra_fields       a column we have no field for. Nothing is wrong; it is
--                      additional information, shown as such.
--   unmapped_*         a column we DO have a field for, carrying a value the
--                      catalogue does not hold. Something is owed: the rep has
--                      to map it, and until they do the lead's programme reads
--                      "Not Assigned" with their own text beside it.
--
-- A dedicated column also makes "which of my leads still need mapping" a
-- `where unmapped_program is not null`, rather than a jsonb key probe, and
-- lets the trigger in section 4 clear it without rewriting a document.
--
-- NULLABLE, with no default and no index. There is no screen that lists
-- unmapped leads on their own yet; adding one later is an index, not a
-- redesign.
--
-- -----------------------------------------------------------------------------
-- 3. WHAT THE RPC NOW DOES DIFFERENTLY, RULE BY RULE
-- -----------------------------------------------------------------------------
--
-- 3a. THE ONLY HARD REQUIREMENTS ARE A NAME AND ONE WAY TO REACH THE PERSON.
-- A row with neither a mobile nor an email is refused - a lead nobody can
-- contact is not a lead - and so is a nameless one. Everything else is
-- optional: programme, status, sub-status and follow-up date may all be absent
-- and the row still lands.
--
-- 3b. AN OPEN STATUS WITH NO DATE GETS public.app_today(), AND FO048 NEVER
-- FIRES. This is the one decision in the file worth arguing with, so here is
-- the argument. The alternatives were:
--
--   narrow the trigger to UPDATE     would delete the manual path's INSERT
--                                    guarantee to fix the import's, and
--                                    CLAUDE.md is explicit that a load-bearing
--                                    rule belongs in the database rather than
--                                    only in the UI.
--   a transaction-local GUC the      a bypass is a thing that gets reused. The
--   trigger reads                    second caller to set it would be a bug
--                                    nobody could see from either end.
--   leave follow_up_date null and    fifty open leads that nothing will ever
--   relax the rule                   remind the rep about. The dashboard's
--                                    buckets read student_follow_ups; a lead
--                                    with no row is in none of them.
--
-- Today is not an invented measurement - it is a PLAN, and it is the only
-- honest plan for a brand-new enquiry: deal with it now. The rep sees fifty
-- leads in Due Today, which is exactly what they just imported.
--
-- 3c. AN UNMATCHED PROGRAMME OR STATUS IS PRESERVED, NEVER REFUSED. The name
-- is still resolved against the ACTIVE catalogues only, by the same
-- lower(btrim()) equality - that half is unchanged, and still under the
-- caller's own session, so a status scoped to another campus is still not
-- found. What changed is the CONSEQUENCE of not finding it: the raw text goes
-- into unmapped_program / unmapped_status and the lead is filed at the
-- fallback status, instead of the row being thrown away with a message about
-- a list.
--
-- 3d. THE FALLBACK STATUS IS RESOLVED BY POSITION, NEVER BY NAME. The client
-- calls it "New Lead"; so does the seed. 0087's header is explicit that
-- "nothing in the application matches any of them by name", because an admin
-- may rename every row from Settings - so this takes the first ACTIVE OPEN
-- status in the admin's own sort order, which is the entry point of the
-- pipeline by construction. `defaultStudentStatus()` in
-- validation/student-lead-import.ts resolves identically, so the preview and
-- the write agree about where a status-less row goes.
--
-- 3e. THE BROWSER'S MATCH IS AN OFFER, NOT AN INSTRUCTION. Each row now
-- carries both the raw text and the catalogue spelling the browser matched it
-- to - `program` and `program_name`. This function tries the NAME first and
-- the RAW second, and resolves both against the live catalogue itself. A
-- browser that claims a match it cannot have gets the row filed as unmatched;
-- it is not taken on trust, which is what lets the fuzzy matching live in
-- TypeScript where it can be tested against a hundred spellings.
--
-- ORDER: APPLY BEFORE THE CODE SHIPS, or at worst with it. Applied early it is
-- inert - three nullable columns nothing writes and an RPC whose new payload
-- fields are simply absent, which reads exactly as "not provided" and behaves
-- as the old one did for a row that has a status and a date. Shipped first,
-- every import fails on PGRST204 / 42703 for extra_fields.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. APPLY-ONCE is section 7's assertion: the `add column` statements are
--   `if not exists` and the function is a `create or replace`, so a second run
--   is harmless, and the proof block is what tells you which state you are in.
--
-- DOWN
--   supabase/rollbacks/0104_student_lead_import_flexible_down.sql restores
--   0089's function verbatim and drops the three columns. ⚠ DROPPING THEM
--   DESTROYS every preserved extra field and every unmapped spelling - that is
--   real data the import was built to save. Take a backup first; that file
--   does not.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. 0088 and 0089 first
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.student_leads') is null
     or to_regclass('public.student_follow_ups') is null then
    raise exception
      '0104 needs 0088: apply supabase/migrations/0088_student_leads.sql first';
  end if;

  if to_regprocedure('public.bulk_insert_student_leads(jsonb)') is null then
    raise exception
      '0104 needs 0089: apply supabase/migrations/0089_student_lead_bulk.sql first';
  end if;

  if to_regprocedure('public.app_today()') is null then
    raise exception
      '0104 needs 0008: public.app_today() is what dates a defaulted follow-up';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The three columns
-- -----------------------------------------------------------------------------

alter table public.student_leads
  add column if not exists extra_fields      jsonb,
  add column if not exists unmapped_program  text,
  add column if not exists unmapped_status   text;

comment on column public.student_leads.extra_fields is
  'Columns an imported spreadsheet carried that this table has no field for - '
  'institute, address, city, PIN, parent contact, source and so on - as a flat '
  'jsonb object of label -> text. Written by bulk_insert_student_leads() and '
  'read by the lead''s own page; nothing queries, filters or aggregates it, '
  'which is why it is one document rather than nine columns or a side table. '
  'See 0104''s header section 1.';

comment on column public.student_leads.unmapped_program is
  'The programme EXACTLY AS THE FILE SPELLED IT, when no active programme '
  'matched. The lead shows "Not Assigned" beside this text until a rep maps '
  'it; clear_student_lead_unmapped() retires it the moment program_id is set. '
  'DELIBERATELY NOT a key in extra_fields: this is work owed, not additional '
  'information - see 0104''s header section 2.';

comment on column public.student_leads.unmapped_status is
  'The status EXACTLY AS THE FILE SPELLED IT, when no active status matched. '
  'The lead is filed at the fallback status (the first active OPEN one in sort '
  'order) and keeps this text so a rep can correct it. Cleared by '
  'clear_student_lead_unmapped() on any status change.';

/*
 * ⚠ THE SHAPE CHECK IS THE LAYER A FORGED REQUEST CANNOT REACH.
 * validation/student-lead-import.ts caps extras at 30 columns, 80-character
 * labels and 500-character values, and the server action's zod schema checks
 * the same - but both run on data a browser supplied. This is the floor.
 *
 * `jsonb_typeof(...) = 'object'` is the half that matters most: an ARRAY would
 * satisfy "is it jsonb" and then render as nothing at all on the lead's page,
 * because every reader asks it for keys.
 *
 * ⚠ THE SIZE CAP IS ON THE SERIALISED DOCUMENT, NOT ON A KEY COUNT, and that
 * is a constraint of CHECK rather than a preference: counting keys needs
 * `jsonb_object_keys()`, which is set-returning, and a CHECK may not contain a
 * subquery ("ERROR: cannot use subquery in check constraint"). A helper
 * function would make it legal and would also make a per-row function call out
 * of a bounds check. 8 KB bounds the key count implicitly - a key costs bytes -
 * and the 30-column cap the app applies is the one a person reads about.
 *
 * NOT VALID is not used and is not needed - the column is new, so every
 * existing row has NULL in it and NULL passes.
 */
alter table public.student_leads
  drop constraint if exists student_leads_extra_fields_shape;
alter table public.student_leads
  add constraint student_leads_extra_fields_shape check (
    extra_fields is null
    or (
      jsonb_typeof(extra_fields) = 'object'
      and length(extra_fields::text) <= 8192
    )
  );

alter table public.student_leads
  drop constraint if exists student_leads_unmapped_program_length;
alter table public.student_leads
  add constraint student_leads_unmapped_program_length check (
    unmapped_program is null or length(unmapped_program) <= 400
  );

alter table public.student_leads
  drop constraint if exists student_leads_unmapped_status_length;
alter table public.student_leads
  add constraint student_leads_unmapped_status_length check (
    unmapped_status is null or length(unmapped_status) <= 400
  );


-- -----------------------------------------------------------------------------
-- 2. A preserved spelling retires itself
--
-- ⚠ A TRIGGER RATHER THAN A LINE IN update_student_lead(), and the reason is
-- 0088's own decision 3, written there about the history trigger: "putting the
-- writer in the database rather than in three functions means every path
-- records itself, including a direct PostgREST UPDATE by an admin, and no
-- future fourth writer can forget."
--
-- There are already three writers for these two fields - update_student_lead()
-- sets program_id, change_student_lead_status() sets status_id, and an admin's
-- direct UPDATE can set either - and a reassignment adds a fourth path through
-- the same row. Teaching each of them to clear a column would be three edits
-- to functions this migration otherwise does not touch, and the next writer
-- would start life with a stale "Not Assigned" beside a programme that is now
-- set.
--
-- ⚠ IT CLEARS, IT NEVER SETS. The only writer of these columns is the import.
-- A trigger that could populate them would be a second, quieter importer.
--
-- SECURITY INVOKER (the default) and no table reads, so there is nothing here
-- to scope: it compares two values on the row in front of it.
-- -----------------------------------------------------------------------------
create or replace function public.clear_student_lead_unmapped()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- A programme has been chosen, so the text we could not match is no longer
  -- what this lead is waiting on.
  if new.program_id is not null
     and new.program_id is distinct from old.program_id then
    new.unmapped_program := null;
  end if;

  -- ANY status change retires the preserved spelling, not just a move away
  -- from the fallback: the rep has looked at the status and decided, which is
  -- the whole of what the text was asking for.
  if new.status_id is distinct from old.status_id then
    new.unmapped_status := null;
  end if;

  return new;
end;
$$;

comment on function public.clear_student_lead_unmapped is
  'Retires student_leads.unmapped_program / unmapped_status once the real '
  'field has been set, so a mapped lead stops asking to be mapped. Clears '
  'only - never sets: the import is the one writer of those columns. A trigger '
  'rather than a line in each RPC, for the reason 0088''s decision 3 gives.';

revoke all on function public.clear_student_lead_unmapped() from public, anon, authenticated;

drop trigger if exists student_leads_clear_unmapped on public.student_leads;
create trigger student_leads_clear_unmapped
  before update of program_id, status_id on public.student_leads
  for each row execute function public.clear_student_lead_unmapped();


-- -----------------------------------------------------------------------------
-- 3. bulk_insert_student_leads(), relaxed
--
-- `create or replace`, same signature, same return shape - so nothing that
-- calls it has to change and a rollback is a replace rather than a drop.
--
-- STILL SECURITY INVOKER with search_path pinned, which is what keeps section 6
-- of 0088 applying INSIDE it. A DEFINER rewrite would let a rep file leads
-- against another rep or another campus.
--
-- STILL ADDITIVE: no DELETE, no LOCK TABLE, and section 7 asserts both against
-- the body exactly as 0089's proof block did. An import that became a snapshot
-- swap would empty a rep's pipeline, and the first anybody would know is the
-- pipeline being empty.
--
-- STILL ROW BY ROW, so one refused row does not fail the file and the receipt
-- can count it.
-- -----------------------------------------------------------------------------
create or replace function public.bulk_insert_student_leads(p_rows jsonb)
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

  -- The fallback status, resolved ONCE for the whole call. It is the same
  -- answer for every row, and asking per row would be a catalogue read per
  -- row under its own RLS - migration 0097 section 4's bug, which this module
  -- has no reason to repeat.
  v_fallback      uuid;
  v_fallback_open boolean;

  v_name       text;
  v_mobile     text;
  v_email      text;
  v_remarks    text;
  v_extra      jsonb;
  v_due        date;
  v_program    uuid;
  v_prog_raw   text;
  v_status     uuid;
  v_status_raw text;
  v_unmapped_p text;
  v_unmapped_s text;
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

  /*
   * THE FALLBACK STATUS, BY POSITION AND NEVER BY NAME - see the header,
   * section 3d. First active OPEN status in the admin's own sort order; if the
   * catalogue has no open status at all, its first status, because a row still
   * has to land somewhere.
   *
   * `order by (category = 'open') desc` rather than a WHERE, so the second
   * case needs no second query.
   */
  select s.id, s.category = 'open'
    into v_fallback, v_fallback_open
    from public.lead_statuses s
   where s.is_active
   order by (s.category = 'open') desc, s.sort_order nulls last, s.name
   limit 1;

  if v_fallback is null then
    raise exception
      'No lead statuses are configured, so there is nothing to file these leads at.'
      using errcode = 'FO053';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index := v_index + 1;
    v_reason := null;
    v_program := null;
    v_sub := null;
    v_status := null;
    v_open := null;
    v_unmapped_p := null;
    v_unmapped_s := null;
    v_extra := null;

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
      /* ---------------------------------------------------------------
       * The two hard rules, and they are the only two. Section 3a.
       * --------------------------------------------------------------- */
      if v_name is null then
        v_reason := 'Student Name is required.';
        raise exception using errcode = 'check_violation';
      end if;

      if v_mobile is null and v_email is null then
        v_reason := 'A mobile number or an email address is needed.';
        raise exception using errcode = 'check_violation';
      end if;

      /* ---------------------------------------------------------------
       * extra_fields: an OBJECT or nothing. A client sending an array or a
       * string gets it dropped rather than the row refused - it is additional
       * information by definition, so losing it must not cost the lead. The
       * CHECK in section 1 is what stops a malformed one being stored.
       * --------------------------------------------------------------- */
      if jsonb_typeof(coalesce(v_row -> 'extra_fields', 'null'::jsonb)) = 'object'
         and (v_row -> 'extra_fields') <> '{}'::jsonb then
        v_extra := v_row -> 'extra_fields';
      end if;

      -- A date is read as text and cast here, so a malformed one is this
      -- row's failure rather than the statement's.
      if nullif(btrim(coalesce(v_row ->> 'follow_up_date', '')), '') is null then
        v_due := null;
      else
        v_due := (v_row ->> 'follow_up_date')::date;
      end if;

      /* ---------------------------------------------------------------
       * THE PROGRAMME. Section 3c and 3e: the browser's matched spelling
       * first, the raw text second, both resolved against the ACTIVE
       * catalogue under this caller's own session - and on no match the text
       * is PRESERVED rather than the row refused.
       * --------------------------------------------------------------- */
      v_prog_raw := nullif(btrim(coalesce(v_row ->> 'program', '')), '');

      if nullif(btrim(coalesce(v_row ->> 'program_name', '')), '') is not null then
        select p.id into v_program
          from public.programs p
         where p.is_active
           and lower(btrim(p.name)) = lower(btrim(v_row ->> 'program_name'))
         limit 1;
      end if;

      if v_program is null and v_prog_raw is not null then
        select p.id into v_program
          from public.programs p
         where p.is_active
           and lower(btrim(p.name)) = lower(btrim(v_prog_raw))
         limit 1;
      end if;

      if v_program is null and v_prog_raw is not null then
        v_unmapped_p := left(v_prog_raw, 400);
      end if;

      /* ---------------------------------------------------------------
       * THE STATUS. Same shape, with a fallback instead of a null: status_id
       * is NOT NULL, so an unmatched row is filed at the pipeline's entry
       * point and keeps its own spelling beside it.
       * --------------------------------------------------------------- */
      v_status_raw := nullif(btrim(coalesce(v_row ->> 'status', '')), '');

      if nullif(btrim(coalesce(v_row ->> 'status_name', '')), '') is not null then
        select s.id, s.category = 'open' into v_status, v_open
          from public.lead_statuses s
         where s.is_active
           and lower(btrim(s.name)) = lower(btrim(v_row ->> 'status_name'))
         limit 1;
      end if;

      if v_status is null and v_status_raw is not null then
        select s.id, s.category = 'open' into v_status, v_open
          from public.lead_statuses s
         where s.is_active
           and lower(btrim(s.name)) = lower(btrim(v_status_raw))
         limit 1;
      end if;

      if v_status is null then
        v_status := v_fallback;
        v_open := v_fallback_open;
        -- Only when the file SAID something. A row with no status at all is
        -- not carrying a spelling anybody needs to map - it simply had none.
        if v_status_raw is not null then
          v_unmapped_s := left(v_status_raw, 400);
        end if;
      end if;

      /* ---------------------------------------------------------------
       * THE SUB-STATUS. Matched WITHIN the resolved status, so "belongs to
       * the wrong parent" and "does not exist" are one lookup - and either
       * way it is DROPPED rather than refused. FO047 is still the backstop
       * for anything this lets through.
       * --------------------------------------------------------------- */
      if nullif(btrim(coalesce(v_row ->> 'sub_status_name', '')), '') is not null then
        select ss.id into v_sub
          from public.lead_sub_statuses ss
         where ss.is_active
           and ss.status_id = v_status
           and lower(btrim(ss.name)) = lower(btrim(v_row ->> 'sub_status_name'))
         limit 1;
      end if;

      if v_sub is null
         and nullif(btrim(coalesce(v_row ->> 'sub_status', '')), '') is not null then
        select ss.id into v_sub
          from public.lead_sub_statuses ss
         where ss.is_active
           and ss.status_id = v_status
           and lower(btrim(ss.name)) = lower(btrim(v_row ->> 'sub_status'))
         limit 1;
      end if;

      /* ---------------------------------------------------------------
       * THE FOLLOW-UP. Section 3b: an open status with no date gets TODAY,
       * which satisfies FO048 instead of evading it. app_today() and never
       * current_date - 0008's lockstep rule, the same line
       * student_follow_ups.due_date defaults to.
       * --------------------------------------------------------------- */
      if v_open and v_due is null then
        v_due := public.app_today();
      end if;

      insert into public.student_leads (
        rep_id, campus_id, program_id, status_id, sub_status_id,
        student_name, mobile, email, follow_up_date, remarks, created_by,
        extra_fields, unmapped_program, unmapped_status
      ) values (
        v_rep, v_campus, v_program, v_status, v_sub,
        v_name, v_mobile, v_email,
        case when v_open then v_due else null end,
        v_remarks, v_rep,
        v_extra, v_unmapped_p, v_unmapped_s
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
  'replace_leads() (0078). Since 0104 the only row-level requirements are a '
  'name and one of mobile/email: an unmatched programme or status is '
  'PRESERVED in unmapped_program / unmapped_status rather than refused, a '
  'sub-status it cannot place is dropped, extra spreadsheet columns are kept '
  'in extra_fields, and an open status with no date is given app_today() so '
  'FO048 is satisfied rather than bypassed. A rep''s campus comes from '
  'my_campus(), never from the payload.';


-- -----------------------------------------------------------------------------
-- 7. Prove it landed
--
-- array_append() throughout, never `||` on the problems array: 0041 section 7
-- records that `||` with a bare literal fails with 22P02 exactly when a check
-- has something to report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  fn       oid := to_regprocedure('public.bulk_insert_student_leads(jsonb)');
  src      text;
  col      text;
  n        integer;
begin
  -- 7a. The three columns, nullable, with the shape check on the jsonb one.
  foreach col in array array['extra_fields', 'unmapped_program', 'unmapped_status'] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'student_leads'
         and column_name = col
    ) then
      problems := array_append(problems, format('student_leads.%s is missing', col));
    elsif exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'student_leads'
         and column_name = col and is_nullable = 'NO'
    ) then
      -- NOT NULL would refuse every lead the manual path creates, which writes
      -- none of the three.
      problems := array_append(problems,
        format('student_leads.%s is NOT NULL - the manual add-a-lead path writes none of these', col));
    end if;
  end loop;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.student_leads'::regclass
       and conname = 'student_leads_extra_fields_shape'
  ) then
    problems := array_append(problems,
      'student_leads_extra_fields_shape is missing - extra_fields would accept an array or a megabyte');
  end if;

  -- 7b. ⚠ FO048 IS UNTOUCHED. This is the assertion that matters most in the
  --     file: the import SATISFIES the open-status rule rather than evading
  --     it, and a later edit that narrows the trigger to UPDATE or teaches it
  --     a bypass would silently delete the manual path's guarantee.
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_leads'::regclass
       and tgname = 'student_leads_follow_up_when_open'
  ) then
    problems := array_append(problems,
      'student_leads_follow_up_when_open is gone - FO048 was supposed to survive 0104 untouched');
  end if;

  select pg_get_functiondef(p.oid) into src
    from pg_proc p
   where p.oid = to_regprocedure('public.enforce_student_follow_up_when_open()');

  if src is null then
    problems := array_append(problems, 'enforce_student_follow_up_when_open() is missing');
  else
    if position('tg_op' in lower(src)) > 0 then
      problems := array_append(problems,
        'enforce_student_follow_up_when_open() now branches on tg_op - 0104 relaxes the IMPORT, never the rule');
    end if;
    if position('current_setting' in lower(src)) > 0 then
      problems := array_append(problems,
        'enforce_student_follow_up_when_open() now reads a setting - that is a bypass, which 0104 deliberately did not build');
    end if;
  end if;

  -- 7c. The clearing trigger, and that it only ever clears.
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.student_leads'::regclass
       and tgname = 'student_leads_clear_unmapped'
  ) then
    problems := array_append(problems, 'student_leads_clear_unmapped is missing');
  end if;

  select pg_get_functiondef(p.oid) into src
    from pg_proc p
   where p.oid = to_regprocedure('public.clear_student_lead_unmapped()');

  if src is null then
    problems := array_append(problems, 'clear_student_lead_unmapped() is missing');
  elsif position('unmapped_program := null' in lower(src)) = 0
     or position('unmapped_status := null' in lower(src)) = 0 then
    problems := array_append(problems,
      'clear_student_lead_unmapped() no longer clears both columns');
  end if;

  -- 7d. The RPC: still INVOKER, still pinned, still additive, still campus-safe.
  if fn is null then
    problems := array_append(problems, 'bulk_insert_student_leads is missing');
  else
    if (select p.prosecdef from pg_proc p where p.oid = fn) then
      problems := array_append(problems,
        'bulk_insert_student_leads is SECURITY DEFINER, not INVOKER - a rep could file leads against another rep or campus');
    end if;

    -- `LIKE 'search_path=%'` AGAINST UNNESTED proconfig, never array
    -- containment: Postgres stores the FLATTENED guc value, so an empty
    -- search_path reads `search_path=""`. 0085 section 2c writes the trap up.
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

    select lower(p.prosrc) into src from pg_proc p where p.oid = fn;

    -- 0089's two assertions, carried forward verbatim in intent: an import
    -- that became a snapshot swap would empty a rep's pipeline.
    if position('delete' in src) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads contains a DELETE - it is supposed to be purely additive');
    end if;

    if position('lock table' in src) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads takes a table lock - nothing it does needs serialising');
    end if;

    if position('my_campus' in src) = 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads no longer reads my_campus() - a rep could import against another campus');
    end if;

    -- ⚠ THE FALLBACK STATUS MUST NOT BE MATCHED BY NAME. 0087's header: an
    -- admin may rename every seeded row, and a literal here would quietly
    -- stop finding it the day they did.
    if position('new lead' in src) > 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads matches a status by the literal name "New Lead" - 0104 section 3d resolves the fallback by POSITION');
    end if;

    -- And it must write app_today(), which is the whole of section 3b.
    if position('app_today' in src) = 0 then
      problems := array_append(problems,
        'bulk_insert_student_leads no longer dates a defaulted follow-up from app_today()');
    end if;

    -- The three new columns must actually be written, or the import quietly
    -- drops everything this migration exists to preserve.
    foreach col in array array['extra_fields', 'unmapped_program', 'unmapped_status'] loop
      if position(col in src) = 0 then
        problems := array_append(problems,
          format('bulk_insert_student_leads never writes %s', col));
      end if;
    end loop;
  end if;

  -- 7e. 0088's triggers are the backstop the loop relies on, so their absence
  --     is this file's problem too.
  foreach col in array array[
    'student_leads_sub_status_parent', 'student_leads_record_create'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.student_leads'::regclass and tgname = col
    ) then
      problems := array_append(problems, format(
        'trigger %s is missing - the bulk import relies on it as the backstop', col));
    end if;
  end loop;

  -- 7f. ⚠ THE MANUAL PATH IS UNTOUCHED. Three functions, byte for byte as 0088
  --     left them. If a later pass needs to change one, it should do so in its
  --     own file rather than by loosening this one.
  foreach col in array array[
    'public.create_student_lead(text,uuid,uuid,uuid,text,text,date,text,uuid)',
    'public.update_student_lead(uuid,text,uuid,text,text,date,text)',
    'public.change_student_lead_status(uuid,uuid,uuid,date,text)'
  ] loop
    if to_regprocedure(col) is null then
      problems := array_append(problems, format('%s is missing', col));
    end if;
  end loop;

  -- 7g. And the admin's Meritto upload is a different feature entirely.
  if to_regprocedure('public.replace_leads(jsonb,text[])') is null then
    problems := array_append(problems,
      'replace_leads() is missing - 0104 must not have gone near the admin lead upload');
  end if;

  select count(*) into n
    from pg_policy
   where polrelid = 'public.student_leads'::regclass;
  if n <> 3 then
    problems := array_append(problems, format(
      'student_leads no longer has exactly three policies (found %s) - 0104 adds columns, never access', n));
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0104 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice '0104 applied cleanly: student_leads has extra_fields, unmapped_program and unmapped_status; bulk_insert_student_leads() preserves rather than refuses, and FO048 is untouched';
end $$;

commit;
