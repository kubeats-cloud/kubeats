-- =============================================================================
-- KUbeats - migration 0102: the Registered Institutes Report
--
-- WHAT THIS ADDS - five functions, NO index, and nothing else
--
--   public.institute_class12_streams(jsonb)   the Class 12 stream list, as the
--                                   comma string the report prints. Created
--                                   first because three functions below call
--                                   it, and a `language sql` body IS resolved
--                                   at creation.
--   public.institute_class12_total(jsonb)     the NULL-SAFE head count. The one
--                                   place "no class 12 count was recorded" is
--                                   turned into NULL rather than 0. Read its
--                                   own header before touching any arithmetic
--                                   in this file.
--   public.registered_institutes_summary(...) ONE row: the seven summary cards,
--                                   and the filter OPTION universe.
--   public.registered_institutes_breakdown(...) the rep-wise, campus-wise and
--                                   state/city-wise aggregates - ONE function,
--                                   three groupings, because the on-screen
--                                   Representative-Wise Summary and sheets 2-4
--                                   of the download are the same arithmetic
--                                   asked three ways.
--   public.registered_institute_rows(...)     the twenty-four-column table
--                                   itself, SERVER-paginated, and the
--                                   drill-down behind a clicked count. One
--                                   function, because the client's section 5
--                                   defines its drill-down as section 3's table
--                                   narrowed to one representative.
--
-- AND NO INDEX. Section 3 is the measurement that decided that, and it is worth
-- reading before adding one back.
--
-- Nothing is altered and nothing is dropped. `public.institutes` keeps every
-- column, every CHECK, every trigger and all four policies exactly as 0101 left
-- them: this file adds a READ path over data that is already there, and the
-- registration form, the stored rows and every existing report are untouched.
--
-- APPLY THIS BEFORE THE CODE, OR AFTER IT. NOTHING SHIPPED CALLS ANY OF THESE.
--
-- Five new functions, all additive. A build that predates
-- them never names them; a build that follows them finds them. There is no
-- window in which either half is broken - the opposite of 0027, 0097 and the
-- rest of the deploy-coupled family. The recommended order is still
-- MIGRATION FIRST, because the screen has no data without these and the
-- reverse order has a window in which it has none.
--
-- =============================================================================
-- THE RULE THIS FILE IS BUILT AROUND: SCOPE BY OWNER, ONCE, THEN JOIN
-- =============================================================================
--
-- `institutes_select` is `using (public.supervises(registered_by))` (0042), so
-- "which institutes may this person read" is a question about the OWNER. The
-- shape that reads most naturally is to ask it per institute:
--
--     where public.supervises(i.registered_by)      -- DO NOT
--
-- As SQL that is one predicate. As a PLAN it is a SECURITY DEFINER call per
-- institute row, and `supervises()` reads `public.profiles` on every call. That
-- is migration 0097 section 4's bug exactly - a correlated DEFINER call that
-- scales with the number of ROWS - and 0097's post-mortem is the record of what
-- it cost there: ~1.1 million calls to answer a question with five distinct
-- answers, and an upload that outlived the API gateway.
--
-- So every function here asks it the other way round:
--
--   1. the DISTINCT OWNERS of the live institutes - one pass over
--      `public.institutes`, no function call;
--   2. `public.supervises()` once per DISTINCT OWNER;
--   3. the institutes joined against that set - a hash probe per row.
--
-- Measured on the development database: 2,575 profile rows, 196 live
-- institutes, 56 distinct owners. The naive shape is 196 calls and grows with
-- every institute registered; this is 56 and grows only when a rep who owns
-- nothing starts owning something. THE COST OF SCOPING IS BOUNDED BY HOW MANY
-- REPS OWN INSTITUTES, NEVER BY HOW MANY INSTITUTES EXIST, and that is the
-- property to preserve.
--
-- AND `as materialized` IS LOAD-BEARING, FOR 0097's AND 0099's REASON. Postgres
-- inlines a CTE referenced once and is then free to push its relation back under
-- a join and re-evaluate it per probe - which restores the per-row shape above.
-- `scope` and `in_scope` would be materialized anyway, being referenced more
-- than once; saying so is what stops a later edit that drops a reference from
-- silently undoing this.
--
-- `public.supervises()` IS THE AUTHORITY AND IS NOT RE-SPELLED HERE. It already
-- means "self, or admin, or a rep on my team" (0041), which is exactly the three
-- roles the client's section 10 asks for - admin sees all five campuses, a team
-- lead sees their own reps' institutes, a rep sees their own. Writing that
-- predicate out by hand to save the call would be a second copy of the
-- hierarchy, which is the drift 0010 and 0024 each have an assertion block to
-- prevent.
--
-- =============================================================================
-- A REP IS IN SCOPE HERE, WHICH IS THE OPPOSITE OF THE LEADS REPORT
-- =============================================================================
--
-- `leads_report_v2()` carries `and not public.is_rep()`, because a lead has no
-- owner - it has a SOURCE, and a rep reading that report would be reading the
-- company's. An institute HAS an owner, `supervises()` already narrows to it,
-- and the client's section 10 asks in terms for a representative to see their
-- own assigned institutes. So there is no `is_rep()` exclusion in this file and
-- there must not be one: it would turn "a rep sees their own" into "a rep sees
-- nothing", silently, with an empty report and no error.
--
-- =============================================================================
-- UNASSIGNED, AND WHY IT NEEDS A CLAUSE OF ITS OWN
-- =============================================================================
--
-- `supervises(null)` is FALSE - 0041 coalesces deliberately, so that an
-- institute with no owner is invisible to a rep rather than visible to every one
-- of them. An institute loses its owner when the rep's profile is deleted
-- (`registered_by` is `on delete set null`), and the admin registry already
-- shows those with an "Unassigned" badge.
--
-- The consequence here is that step 2 above can never admit them, so the
-- client's "Total Unassigned" card and the Unassigned row of the
-- Representative-Wise Summary would both be a structural zero. Every function
-- below therefore carries an explicit
--
--     (v_admin or s.rep_id is not null)
--
-- clause: an admin sees the unowned rows, a team lead and a rep do not. That is
-- the right answer to section 10 as well as the only one - an unowned institute
-- is on nobody's team and in nobody's name, so there is no supervisor it could
-- belong to, and an admin is the only person who can act on it (reassignment is
-- admin-only, FO010).
--
-- =============================================================================
-- WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
--
--   NO BOARD / OTHER BOARD SPLIT. There is no `other_board` column: the
--   registration form offers five boards as toggles and appends anything else as
--   free text to the SAME `boards text[]`. The five live in `BOARD_OPTIONS` in
--   src/lib/validation/institute.ts, and splitting the array in SQL would be a
--   second copy of that vocabulary - the exact drift 0010's and 0024's assertion
--   blocks exist to stop. So `boards` travels RAW and the split happens once, in
--   the shaping layer, where the vocabulary already is.
--
--   NO DELETE, NO WRITE, NO COLUMN. Every function here is STABLE. This report
--   cannot change an institute, and `institutes_update` is untouched.
--
--   NO SEPARATE SNAPSHOT TABLE. Section 9 asks for the report to read the live
--   institute database, so it does: there is nothing to refresh, nothing to
--   upload and nothing that can go stale.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. Apply-once: section 1 refuses a second run and names which half landed.
--   Roll back with
--   supabase/rollbacks/0102_registered_institutes_report_down.sql.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 1. Refuse early: what has to be here, and what must not be here yet
-- -----------------------------------------------------------------------------
do $$
declare
  missing text[] := '{}';
  item    text;
begin
  foreach item in array array[
      'institutes', 'profiles', 'campuses', 'institute_statuses',
      'institute_reassignment_history'
    ]::text[] loop
    if to_regclass('public.' || item) is null then
      missing := array_append(missing, 'public.' || item);
    end if;
  end loop;

  foreach item in array array['supervises(uuid)', 'is_admin()', 'app_today()']::text[] loop
    if to_regprocedure('public.' || item) is null then
      missing := array_append(missing, 'public.' || item);
    end if;
  end loop;

  -- The columns this report is built on. A database without one of them would
  -- apply this file happily - a `language plpgsql` body is not checked until it
  -- is called - and fail on the first page load.
  foreach item in array array[
      'name', 'type', 'campus_id', 'address', 'pincode', 'state', 'city',
      'area', 'boards', 'principal_name', 'principal_mobile',
      'decision_maker_name', 'decision_maker_designation',
      'decision_maker_mobile', 'class11', 'class12', 'status',
      'registered_by', 'created_at', 'deleted_at'
    ]::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'institutes'
         and column_name = item
    ) then
      missing := array_append(missing, 'public.institutes.' || item);
    end if;
  end loop;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles'
       and column_name = 'team_lead_id'
  ) then
    missing := array_append(missing, 'public.profiles.team_lead_id [migration 0041]');
  end if;

  if array_length(missing, 1) > 0 then
    raise exception
      '0102 needs migrations 0001, 0020a, 0026, 0041 and 0058 applied first. Missing: %',
      array_to_string(missing, ', ');
  end if;

  -- Apply-once. Each object named, so a PARTIAL application says which half.
  if to_regprocedure('public.institute_class12_streams(jsonb)') is not null
     or to_regprocedure('public.institute_class12_total(jsonb)') is not null
     or exists (
          select 1 from pg_proc
           where pronamespace = 'public'::regnamespace
             and proname in (
               'registered_institutes_summary',
               'registered_institutes_breakdown',
               'registered_institute_rows'
             )
        ) then
    raise exception
      '0102 is already applied, or partially applied. Run supabase/rollbacks/0102_registered_institutes_report_down.sql first, then this file.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. The two jsonb readers, FIRST because everything below calls them
--
-- A `language sql` body is parsed and its references resolved AT CREATION
-- (`check_function_bodies` is on by default), so a report function naming
-- either of these before it exists fails the transaction here rather than on a
-- screen later. Same ordering rule, and the same reason, as 0099 section 2.
--
-- Both are IMMUTABLE: they read one jsonb argument and no table, no setting and
-- no clock. That is what makes the claim true rather than merely declared, and
-- it is why section 7 asserts neither is SECURITY DEFINER - elevating a function
-- that reads nothing would be privilege for no purpose.
-- -----------------------------------------------------------------------------

/*
 * The Class 12 streams an institute runs, as the comma list the report prints.
 *
 * `institutes.class12` is `{"science": 40, "commerce": 30}` - the KEYS are the
 * streams and the VALUES are the approximate head counts (0001). So the stream
 * list is the key set, ordered so two institutes with the same streams print
 * the same string and a reader can compare two rows by eye.
 *
 * NULL FOR AN EMPTY OBJECT, NOT AN EMPTY STRING. `{}` is what a row carries when
 * no Class 12 stream was ticked at all, and that is an ABSENCE - the screen
 * prints "Not Provided" for it and the .xlsx leaves the cell blank. An empty
 * string would render as a present-but-empty value, which is a different claim.
 */
create function public.institute_class12_streams(p_class12 jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    (
      select string_agg(k, ', ' order by k)
        from jsonb_object_keys(
               case when jsonb_typeof(coalesce(p_class12, '{}'::jsonb)) = 'object'
                    then p_class12
                    else '{}'::jsonb
               end
             ) as k
    ),
    ''
  );
$$;

comment on function public.institute_class12_streams(jsonb) is
  'The Class 12 streams an institute runs, as a comma list, from the KEYS of '
  'institutes.class12. NULL for an empty object, because no stream ticked is an '
  'absence rather than an empty value. IMMUTABLE; reads nothing. See migration '
  '0102.';


/*
 * THE TOTAL APPROXIMATE CLASS 12 STUDENT COUNT, AND THE ONE PLACE ABSENCE IS
 * KEPT APART FROM ZERO.
 *
 * This is the paragraph to read before touching any arithmetic in this file,
 * because the client's rule is explicit and the natural implementation breaks
 * it: a missing Class 12 student count is NULL, never 0, and must never be
 * added into a sum as a confirmed zero.
 *
 * WHAT THE STORED DATA CAN AND CANNOT SAY. `instituteFormDataToInput()` writes
 * `0` for a stream that was TICKED with the count box left blank
 * (`raw === "" ? 0 : Number(raw)`), so a stored 0 genuinely cannot be told apart
 * from a counted zero. That is a property of data already written, and this
 * report does not get to rewrite it - the brief forbids touching the form or the
 * stored rows, and inventing a distinction after the fact would be worse than
 * not having one.
 *
 * So the distinction this function CAN make honestly, and does, is the one the
 * data actually carries:
 *
 *   no numeric value recorded at all  ->  NULL   ("Not Provided", blank cell)
 *   one or more numeric values        ->  their sum
 *
 * `{}` - nothing ticked - is therefore NULL rather than 0, and an institute
 * whose streams were ticked and counted as zero is a true 0 and reads as 0.
 * Those are different facts and the report prints them differently.
 *
 * AND IT IS WHAT MAKES THE CARD HONEST TOO. `sum()` over this function IGNORES
 * nulls and returns NULL when every term is null, so "Total Approximate Class 12
 * Students" over a filtered set in which nobody recorded a count comes back as
 * NULL and the card says so, instead of printing a confident 0 for data that
 * does not exist. That behaviour is free, and it is the reason the return type
 * is nullable rather than `coalesce`d here.
 *
 * NON-NUMERIC VALUES ARE SKIPPED, NOT COUNTED AS ZERO AND NOT RAISED ON.
 * `class12` is `jsonb` with only `jsonb_typeof(class12) = 'object'` enforced
 * (0001), so a value could in principle be a string or null. `jsonb_typeof(v) =
 * 'number'` is the filter; anything else contributes nothing and, if it is the
 * only entry, leaves the answer NULL - which is the truthful reading of a cell
 * that holds no number.
 */
create function public.institute_class12_total(p_class12 jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select sum((e.value #>> '{}')::numeric)::integer
    from jsonb_each(
           case when jsonb_typeof(coalesce(p_class12, '{}'::jsonb)) = 'object'
                then p_class12
                else '{}'::jsonb
           end
         ) as e
   where jsonb_typeof(e.value) = 'number';
$$;

comment on function public.institute_class12_total(jsonb) is
  'Total approximate Class 12 students for one institute: the sum of the NUMERIC '
  'values of institutes.class12, or NULL when the object records no number at '
  'all. NULL IS NOT ZERO - a missing count must never be summed as a confirmed '
  'zero, and sum() over this returns NULL for a set in which nobody recorded '
  'one. IMMUTABLE; reads nothing. See migration 0102.';


-- -----------------------------------------------------------------------------
-- 3. NO INDEX, AND THAT IS A MEASUREMENT RATHER THAN AN OMISSION
--
-- This file ORIGINALLY created `institutes_report_name_idx` on
-- `(name, id) where deleted_at is null`, by analogy with 0099's `leads_name_idx`
-- and with the same justification: it is exactly the paged read's
-- `order by institute_name nulls last, id`. It was built, applied, and then
-- taken out again, because the analogy was wrong on both halves.
--
-- WHY IT CANNOT BE THE ORDERING PATH. Section 6's ORDER BY is a CASE pair over a
-- whitelisted sort key (`sort_text` / `sort_num`), because the client asked for
-- a sortable table and a sort has to be chosen somewhere. An index on
-- `(name, id)` cannot serve an ORDER BY whose leading terms are those CASE
-- expressions - the planner has no way to know the chosen key happens to be
-- `name` today - so it would never be the path even for the default sort.
--
-- AND IT IS NOT NEEDED. Measured on the development database, with the registry
-- inflated to 8,036 live institutes across 56 owners (40 clones per real row,
-- inserted and rolled back):
--
--     registered_institute_rows(p_limit => 50)                     26 ms
--     registered_institute_rows(... sort class12_students desc)    90 ms
--     registered_institutes_breakdown('rep')                       76 ms
--     registered_institutes_summary()                             235 ms
--
-- and `pg_stat_user_indexes` recorded ZERO scans of the new index across all
-- three functions. A sort of a few thousand rows is cheaper than maintaining a
-- ninth index on a table every registration writes to.
--
-- WHAT THE SAME MEASUREMENT DID CONFIRM is the file header's scoping rule, which
-- is where the real cost was:
--
--     where public.supervises(i.registered_by)   -- per institute row   865 ms
--     supervises() per DISTINCT OWNER (this file)                      235 ms
--
-- at 8,036 institutes and 56 owners, and the gap grows with the registry while
-- the right-hand figure does not.
--
-- THE HONEST CAVEAT: at the registry's CURRENT size - 196 live institutes, 56
-- owners - the per-owner shape measured 25 ms against the naive shape's 20 ms,
-- because at 3.5 institutes per owner the extra CTE materialisation costs more
-- than the 140 function calls it saves. It is the SCALING that is being bought,
-- not today's milliseconds, and the crossover is already behind the client's
-- first thousand institutes.
--
-- The existing indexes are enough and none of them is this file's:
-- `institutes_registered_by_idx` (0028's), `institutes_campus_idx` (0020a's),
-- `institutes_state_idx`, `institutes_city_idx` and `institutes_status_idx`.
-- IF A FUTURE MEASUREMENT ASKS FOR ONE, this is the paragraph to argue with -
-- but measure first, against a registry the size of the client's, and say which
-- figure moved.
-- -----------------------------------------------------------------------------


-- =============================================================================
-- THE FILTERS: ONE PARAMETER LIST, SAID THREE TIMES, IDENTICALLY
-- =============================================================================
--
-- EVERY FILTER PARAMETER IS ON ALL THREE FUNCTIONS, WITH THE SAME NAME, THE SAME
-- TYPE AND THE SAME DEFAULT. The cards, the rep-wise summary, the table and
-- every drill-down must narrow by exactly the same predicate or the screen
-- disagrees with itself - a card counting one set above a table listing another,
-- with nothing on the page to say which is right. One builder in TypeScript
-- (`registeredInstitutesRpcArgs`) feeds all three, which only works because the
-- three signatures agree.
--
-- AND THEY ARE ALL DECLARED NOW, EVEN THOUGH NOTHING YET PASSES SOME OF THEM.
-- `create or replace function` cannot ADD a parameter - it creates a second
-- OVERLOAD, and PostgREST then answers PGRST203 ("could not choose the best
-- candidate function") on every call until one is dropped. Adding one later
-- therefore means a drop and a create, which takes the function's grants with it
-- and is deploy-coupled. 0099 section 4 records the same decision.
--
-- TYPED ARRAYS RATHER THAN ONE jsonb BAG. A bag would be shorter and would
-- accept a misspelled key in silence - a filter that quietly does nothing, which
-- is the class of bug the leads module was bitten by twice. A named `text[]`
-- parameter is type-checked by Postgres, named in section 7's proof block, and a
-- typo is PGRST202 on the first call rather than a wrong figure for months.
--
-- NULL AND AN EMPTY ARRAY BOTH MEAN "NO FILTER". `x = any('{}')` is false, so an
-- empty array left to mean itself would match nothing and blank the report. Both
-- are tested for, on every one of the twelve arrays.
--
-- REGISTRATION DATE IS READ IN THE APP'S OWN CALENDAR, NOT IN UTC.
-- `institutes.created_at` is `timestamptz`; `public.app_today()` defines the
-- app's day as `(now() at time zone 'Asia/Kolkata')::date` (0008), and
-- `todayISO()` in src/lib/dates.ts is its other half. A bare `created_at::date`
-- would render in the server's zone - UTC on this platform - so an institute
-- registered at 9pm IST would fall on the PREVIOUS day, and a one-day range
-- would miss it. `at time zone 'Asia/Kolkata'` is therefore not a nicety: it is
-- the same rule 0008 exists to pin, and section 7 asserts the literal is still
-- in all three bodies.


-- -----------------------------------------------------------------------------
-- 4. registered_institutes_summary() - the seven cards, and the filter options
--
-- ONE ROW. Not paged, and that is a property of the function rather than an
-- omission: it aggregates to exactly one row, which cannot be truncated at
-- PostgREST's thousand-row cap. 0099 section 5 makes the same argument for
-- keeping the tiles out of the paged grid.
--
-- THE SEVEN CARDS ARE THE CLIENT'S SEVEN, AND NO MORE. Total Registered, Total
-- Schools, Total Coaching Institutes, Total Consultants, Total Assigned, Total
-- Unassigned, Total Approximate Class 12 Students. Nothing else is counted here,
-- because nothing else was asked for.
--
-- THE THREE TYPE COUNTS PARTITION THE TOTAL, by construction:
-- `institutes_type_valid` is a CHECK over exactly three literals (0001) and the
-- column is NOT NULL, so schools + coaching + consultants = total with no
-- remainder and no fourth bucket. Assigned + unassigned partition it too. The
-- SCREEN checks both sums rather than trusting them - see the page - because the
-- failure would be silent and a client who spots it first has no way to tell
-- which figure is wrong.
--
-- class12_students IS NULLABLE AND THAT IS THE WHOLE POINT. `sum()` over
-- `institute_class12_total()` returns NULL when no institute in the filtered set
-- records a count, and the card then prints "Not Provided" instead of a
-- confident 0. See section 2.
--
-- filter_options IS COMPUTED OVER THE UNFILTERED IN-SCOPE SET, DELIBERATELY.
-- Options computed over the FILTERED rows collapse to the value already chosen,
-- so a reader who picks one city could never pick a second - 0099 section 5
-- states the same rule at length. `in_scope_all` is that second pass, and it is
-- the only reason this function reads the institutes twice.
-- -----------------------------------------------------------------------------
create function public.registered_institutes_summary(
  p_campuses   uuid[] default null,
  p_team_leads uuid[] default null,
  p_reps       uuid[] default null,
  p_types      text[] default null,
  p_statuses   text[] default null,
  p_states     text[] default null,
  p_cities     text[] default null,
  p_areas      text[] default null,
  p_pincodes   text[] default null,
  p_boards     text[] default null,
  p_class11    text[] default null,
  p_class12    text[] default null,
  /** 'assigned' | 'unassigned' | null. Anything else is read as no filter. */
  p_assigned   text   default null,
  p_from       date   default null,
  p_to         date   default null,
  /** The common search bar: name, representative, address, city, area, PIN. */
  p_q          text   default null
)
returns table (
  total_institutes integer,
  schools          integer,
  coaching         integer,
  consultants      integer,
  assigned         integer,
  unassigned       integer,
  /** NULL when nothing in the filtered set records a count. NEVER 0 for that. */
  class12_students integer,
  /**
   * The filter OPTION universe, UNFILTERED. One jsonb object, one array per
   * filter key, spelled as the UI's own keys so the shaping layer is a lookup
   * and not a translation. Every entry is {"value": ..., "label": ...} - the
   * same shape for all twelve, so one component renders them all.
   */
  filter_options jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  /*
   * RESOLVED ONCE, NOT ONCE PER ROW. `is_admin()` is SECURITY DEFINER and reads
   * `profiles`; naming it inside a select list or a where clause would be one
   * call per institute, which is 0097's bug in its smallest form.
   */
  v_admin boolean := public.is_admin();
  v_q     text    := nullif(btrim(coalesce(p_q, '')), '');
begin
  return query
  with
  /*
   * 4a. THE DISTINCT OWNERS. One pass over the live institutes, no function
   *     call. See the file header: this is step 1 of the three that keep
   *     `supervises()` off the per-row path.
   */
  owners as materialized (
    select distinct i.registered_by as rep_id
      from public.institutes i
     where i.deleted_at is null
       and i.registered_by is not null
  ),
  /*
   * 4b. WHO IS IN SCOPE. `public.supervises()` once per distinct owner, and
   *     THE ONLY SCOPING RULE IN THIS FUNCTION. DEFINER bypasses RLS, so
   *     removing this line turns a rep's report into a company-wide one for
   *     anybody holding a session. Section 7 asserts it is still here.
   */
  scope as materialized (
    select o.rep_id,
           p.name         as rep_name,
           p.team_lead_id as team_lead_id
      from owners o
      join public.profiles p
        on p.id = o.rep_id
     where public.supervises(o.rep_id)
  ),
  /*
   * 4c. THE INSTITUTES, FILTERED, ONCE.
   *
   * `(v_admin or s.rep_id is not null)` is the unassigned clause the header
   * explains: `supervises(null)` is false, so an unowned institute reaches step
   * 4b for nobody, and without this the client's Total Unassigned card would be
   * a structural zero.
   */
  in_scope as materialized (
    select i.id,
           i.type,
           i.registered_by,
           i.class12
      from public.institutes i
      left join scope s
        on s.rep_id = i.registered_by
     where i.deleted_at is null
       and (v_admin or s.rep_id is not null)
       and (p_campuses is null or cardinality(p_campuses) = 0
            or i.campus_id = any(p_campuses))
       and (p_team_leads is null or cardinality(p_team_leads) = 0
            or s.team_lead_id = any(p_team_leads))
       and (p_reps is null or cardinality(p_reps) = 0
            or i.registered_by = any(p_reps))
       and (p_types is null or cardinality(p_types) = 0
            or i.type = any(p_types))
       and (p_statuses is null or cardinality(p_statuses) = 0
            or i.status = any(p_statuses))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(i.state, '')) = any(p_states))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(i.city, '')) = any(p_cities))
       and (p_areas is null or cardinality(p_areas) = 0
            or btrim(coalesce(i.area, '')) = any(p_areas))
       and (p_pincodes is null or cardinality(p_pincodes) = 0
            or btrim(coalesce(i.pincode, '')) = any(p_pincodes))
       -- `&&` is array OVERLAP: the institute carries ANY of the chosen boards.
       -- Boards are many per institute, so "=" would be the wrong question.
       and (p_boards is null or cardinality(p_boards) = 0
            or i.boards && p_boards)
       and (p_class11 is null or cardinality(p_class11) = 0
            or i.class11 && p_class11)
       -- `?|` is jsonb "any of these KEYS exists". The Class 12 streams ARE the
       -- keys of that object (0001), so this is the class11 question asked of a
       -- different storage shape.
       and (p_class12 is null or cardinality(p_class12) = 0
            or i.class12 ?| p_class12)
       and (p_assigned is null
            or (p_assigned = 'assigned'   and i.registered_by is not null)
            or (p_assigned = 'unassigned' and i.registered_by is null)
            or p_assigned not in ('assigned', 'unassigned'))
       -- The app's own calendar day. See the note above section 4 for why a bare
       -- cast would put a 9pm IST registration on the previous day.
       and (p_from is null
            or (i.created_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null
            or (i.created_at at time zone 'Asia/Kolkata')::date <= p_to)
       and (
         v_q is null
         or i.name ilike '%' || v_q || '%'
         or s.rep_name ilike '%' || v_q || '%'
         or i.address ilike '%' || v_q || '%'
         or i.city ilike '%' || v_q || '%'
         or i.area ilike '%' || v_q || '%'
         or i.pincode ilike '%' || v_q || '%'
       )
  ),
  /*
   * 4d. THE SAME SET WITH NO FILTER APPLIED, for the option universe only.
   *
   * Scope is still applied - a team lead must not be offered another team's
   * cities - and nothing else is. See the section header.
   */
  in_scope_all as materialized (
    select i.id,
           i.type,
           i.campus_id,
           i.status,
           i.state,
           i.city,
           i.area,
           i.pincode,
           i.boards,
           i.class11,
           i.class12,
           i.registered_by,
           s.rep_name,
           s.team_lead_id
      from public.institutes i
      left join scope s
        on s.rep_id = i.registered_by
     where i.deleted_at is null
       and (v_admin or s.rep_id is not null)
  )
  select
    (select count(*)::integer from in_scope),
    (select count(*) filter (where i.type = 'school')::integer     from in_scope i),
    (select count(*) filter (where i.type = 'coaching')::integer   from in_scope i),
    (select count(*) filter (where i.type = 'consultant')::integer from in_scope i),
    (select count(*) filter (where i.registered_by is not null)::integer from in_scope i),
    (select count(*) filter (where i.registered_by is null)::integer     from in_scope i),
    /*
     * NULL-SAFE, AND NOT coalesce'd. `sum()` ignores nulls and is NULL over a
     * set of them, which is exactly the answer the client's rule asks for when
     * no institute in the filtered set records a Class 12 count. A coalesce to 0
     * here is the single most likely way this requirement gets broken.
     */
    (select sum(public.institute_class12_total(i.class12))::integer from in_scope i),
    jsonb_build_object(
      /*
       * THE KEYS ARE THE UI's OWN FILTER KEYS, SPELLED HERE. The filter bar and
       * its URL reader look these up by name, so a rename on either side is a
       * silently empty picker - which is why section 7 asserts every one of them
       * is still in this body.
       *
       * Campus, team lead and representative carry an ID as the value and a NAME
       * as the label, because those three filter on a uuid column. The other
       * nine filter on their own text, so value and label are the same string.
       * ONE SHAPE FOR ALL TWELVE so the bar renders them from one component.
       */
      'campus', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', c.id, 'label', c.name)), '[]'::jsonb)
          from in_scope_all a
          join public.campuses c on c.id = a.campus_id
      ),
      'teamLead', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', tl.id, 'label', tl.name)), '[]'::jsonb)
          from in_scope_all a
          join public.profiles tl on tl.id = a.team_lead_id
      ),
      'rep', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', a.registered_by, 'label', a.rep_name)), '[]'::jsonb)
          from in_scope_all a
         where a.registered_by is not null
      ),
      /*
       * The raw column values, NOT a label. "school" is relabelled "School" in
       * src/lib/validation/institute.ts, where the vocabulary lives; spelling
       * the labels here would be a second copy of it - the drift 0010 and 0024
       * each have an assertion block to prevent.
       */
      'type', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', a.type, 'label', a.type)), '[]'::jsonb)
          from in_scope_all a
      ),
      'status', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', a.status, 'label', a.status)), '[]'::jsonb)
          from in_scope_all a
         where nullif(btrim(coalesce(a.status, '')), '') is not null
      ),
      'state', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', btrim(a.state), 'label', btrim(a.state))), '[]'::jsonb)
          from in_scope_all a
         where nullif(btrim(coalesce(a.state, '')), '') is not null
      ),
      'city', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', btrim(a.city), 'label', btrim(a.city))), '[]'::jsonb)
          from in_scope_all a
         where nullif(btrim(coalesce(a.city, '')), '') is not null
      ),
      'area', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', btrim(a.area), 'label', btrim(a.area))), '[]'::jsonb)
          from in_scope_all a
         where nullif(btrim(coalesce(a.area, '')), '') is not null
      ),
      'pincode', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', btrim(a.pincode), 'label', btrim(a.pincode))), '[]'::jsonb)
          from in_scope_all a
         where nullif(btrim(coalesce(a.pincode, '')), '') is not null
      ),
      'board', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', btrim(b), 'label', btrim(b))), '[]'::jsonb)
          from in_scope_all a, unnest(a.boards) as b
         where nullif(btrim(coalesce(b, '')), '') is not null
      ),
      'class11', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', s11, 'label', s11)), '[]'::jsonb)
          from in_scope_all a, unnest(a.class11) as s11
      ),
      'class12', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('value', k, 'label', k)), '[]'::jsonb)
          from in_scope_all a, jsonb_object_keys(a.class12) as k
      )
    );
end
$fn$;

comment on function public.registered_institutes_summary(uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) is
  'ONE ROW: the Registered Institutes Report''s seven summary cards, plus the '
  'filter OPTION universe. class12_students is NULL - never 0 - when no '
  'institute in the filtered set records a count. filter_options deliberately '
  'IGNORES the caller''s filters, because options narrowed to what is already '
  'chosen make a multi-select unusable. SECURITY DEFINER, scoped by '
  'supervises() per DISTINCT OWNER, with an explicit is_admin() clause for the '
  'unowned rows. See migration 0102.';


-- -----------------------------------------------------------------------------
-- 5. registered_institutes_breakdown() - rep-wise, campus-wise, state/city-wise
--
-- ONE FUNCTION, THREE GROUPINGS, AND THAT IS THE POINT RATHER THAN A SAVING.
-- The client asks for a Representative-Wise Summary on screen and for three
-- summary sheets in the download - representative, campus, state and city - and
-- all four are the same arithmetic over the same filtered set asked of a
-- different key. Three functions would be three places for the type counts to
-- drift, and the screen's rep table and the file's rep sheet would be the first
-- pair to disagree.
--
-- `p_group` IS A GROUPING NAME AND IS VALIDATED HERE, not a column name from the
-- caller. An unknown value RAISES rather than falling through to a default,
-- because a sheet silently grouped by the wrong key is a plausible-looking
-- document that is simply wrong.
--
-- THE UNASSIGNED BUCKET IS A ROW OF THIS RESULT, NOT A SEPARATE CALL. For
-- 'rep' it is the row with a null `group_key`, which the screen renders as
-- "Unassigned" and the client asks to be shown separately. Keeping it inside the
-- same aggregation is what makes "the rep rows plus the unassigned row equal the
-- Total Registered card" true by construction rather than by two queries
-- agreeing.
--
-- NO GRAND TOTAL ROW IS RETURNED, AND THAT IS DELIBERATE. One institute has
-- exactly one owner - `registered_by` is a single column, not a many-to-many
-- mapping - so the rows here PARTITION the filtered set and summing them is
-- exact. (That is the one way this report is simpler than the leads report,
-- whose grand total must be a `count(distinct)` because a source can be worked
-- by several reps.) The screen sums the rows for its Grand Total and then CHECKS
-- the sum against the Total Registered card, which is a stronger guarantee than
-- a second SQL aggregate nobody compares.
-- -----------------------------------------------------------------------------
create function public.registered_institutes_breakdown(
  /** 'rep' | 'campus' | 'state_city'. Anything else raises. */
  p_group      text,
  p_campuses   uuid[] default null,
  p_team_leads uuid[] default null,
  p_reps       uuid[] default null,
  p_types      text[] default null,
  p_statuses   text[] default null,
  p_states     text[] default null,
  p_cities     text[] default null,
  p_areas      text[] default null,
  p_pincodes   text[] default null,
  p_boards     text[] default null,
  p_class11    text[] default null,
  p_class12    text[] default null,
  p_assigned   text   default null,
  p_from       date   default null,
  p_to         date   default null,
  p_q          text   default null
)
returns table (
  /**
   * The stable identity of the group, as text.
   *
   * A rep's or campus's uuid for those two groupings, the state for
   * 'state_city', and NULL for the Unassigned row of 'rep'. TEXT rather than
   * uuid because one function serves three keys and only two of them are uuids;
   * the caller casts back where it needs to, and the drill-down takes a uuid
   * parameter of its own rather than this string.
   */
  group_key   text,
  /** Representative name / campus name / state. "Unassigned" is the caller's word. */
  label       text,
  /** The rep's OWN campus / null / the city. See the column note on the page. */
  sub_label   text,
  schools     integer,
  coaching    integer,
  consultants integer,
  total       integer,
  /** NULL - never 0 - when no institute in this group records a count. */
  class12_students integer
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_admin boolean := public.is_admin();
  v_q     text    := nullif(btrim(coalesce(p_q, '')), '');
begin
  if p_group is null or p_group not in ('rep', 'campus', 'state_city') then
    -- Named rather than defaulted. See the section header: a sheet grouped by
    -- the wrong key looks finished and is wrong.
    raise exception 'Unknown grouping for the registered institutes breakdown: %', p_group;
  end if;

  return query
  with
  owners as materialized (
    select distinct i.registered_by as rep_id
      from public.institutes i
     where i.deleted_at is null
       and i.registered_by is not null
  ),
  /*
   * Section 4b's scope, plus the rep's own campus NAME - which the
   * Representative-Wise Summary prints beside them.
   *
   * THE REP'S CAMPUS IS NOT THE INSTITUTE'S CAMPUS, and this is the one place in
   * the report where the difference shows. Migration 0062 lets an admin reassign
   * an institute to a rep on ANY campus and says in terms that it never moves
   * `institutes.campus_id` - so after a cross-campus reassignment the institute
   * stays on its own campus while its owner sits on another. Both facts are
   * true, both are reported, and neither is derived from the other: the table's
   * Campus column is the INSTITUTE's (section 6) and this one is the REP's.
   */
  scope as materialized (
    select o.rep_id,
           p.name         as rep_name,
           p.team_lead_id as team_lead_id,
           rc.name        as rep_campus_name
      from owners o
      join public.profiles p
        on p.id = o.rep_id
      left join public.campuses rc
        on rc.id = p.campus_id
     where public.supervises(o.rep_id)
  ),
  in_scope as materialized (
    select i.id,
           i.type,
           i.class12,
           i.registered_by,
           i.campus_id,
           ic.name  as campus_name,
           i.state,
           i.city,
           s.rep_name,
           s.rep_campus_name
      from public.institutes i
      left join scope s
        on s.rep_id = i.registered_by
      -- Five rows, hash-probed once. Not a correlated lookup: see the header's
      -- rule about per-row work against another table.
      left join public.campuses ic
        on ic.id = i.campus_id
     where i.deleted_at is null
       and (v_admin or s.rep_id is not null)
       and (p_campuses is null or cardinality(p_campuses) = 0
            or i.campus_id = any(p_campuses))
       and (p_team_leads is null or cardinality(p_team_leads) = 0
            or s.team_lead_id = any(p_team_leads))
       and (p_reps is null or cardinality(p_reps) = 0
            or i.registered_by = any(p_reps))
       and (p_types is null or cardinality(p_types) = 0
            or i.type = any(p_types))
       and (p_statuses is null or cardinality(p_statuses) = 0
            or i.status = any(p_statuses))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(i.state, '')) = any(p_states))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(i.city, '')) = any(p_cities))
       and (p_areas is null or cardinality(p_areas) = 0
            or btrim(coalesce(i.area, '')) = any(p_areas))
       and (p_pincodes is null or cardinality(p_pincodes) = 0
            or btrim(coalesce(i.pincode, '')) = any(p_pincodes))
       and (p_boards is null or cardinality(p_boards) = 0
            or i.boards && p_boards)
       and (p_class11 is null or cardinality(p_class11) = 0
            or i.class11 && p_class11)
       and (p_class12 is null or cardinality(p_class12) = 0
            or i.class12 ?| p_class12)
       and (p_assigned is null
            or (p_assigned = 'assigned'   and i.registered_by is not null)
            or (p_assigned = 'unassigned' and i.registered_by is null)
            or p_assigned not in ('assigned', 'unassigned'))
       and (p_from is null
            or (i.created_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null
            or (i.created_at at time zone 'Asia/Kolkata')::date <= p_to)
       and (
         v_q is null
         or i.name ilike '%' || v_q || '%'
         or s.rep_name ilike '%' || v_q || '%'
         or i.address ilike '%' || v_q || '%'
         or i.city ilike '%' || v_q || '%'
         or i.area ilike '%' || v_q || '%'
         or i.pincode ilike '%' || v_q || '%'
       )
  ),
  /*
   * ONE PROJECTION PER GROUPING, UNIONED, AND EXACTLY ONE BRANCH RUNS.
   *
   * Each arm carries `where p_group = '...'`, so the other two produce no rows
   * and no work. Written as a union of three fully-aggregated arms rather than
   * as a `group by case ... end`, because the three keys are different TYPES and
   * carry different sub-labels - a single grouping expression would have to
   * flatten them into one text column and then re-derive the sub-label, which is
   * where a campus name ends up printed in a city column.
   */
  grouped as (
      select (i.registered_by)::text        as group_key,
             i.rep_name                     as label,
             i.rep_campus_name              as sub_label,
             count(*) filter (where i.type = 'school')::integer     as schools,
             count(*) filter (where i.type = 'coaching')::integer   as coaching,
             count(*) filter (where i.type = 'consultant')::integer as consultants,
             count(*)::integer                                      as total,
             sum(public.institute_class12_total(i.class12))::integer as class12_students
        from in_scope i
       where p_group = 'rep'
       -- The rep's name and campus are functionally dependent on the id, but
       -- Postgres cannot know that across a CTE, so all three are grouped.
       -- A null id groups the Unassigned row, whose name and campus are both
       -- null - which is what the screen renders as "Unassigned".
       group by i.registered_by, i.rep_name, i.rep_campus_name

    union all

      select (i.campus_id)::text as group_key,
             i.campus_name       as label,
             null::text          as sub_label,
             count(*) filter (where i.type = 'school')::integer     as schools,
             count(*) filter (where i.type = 'coaching')::integer   as coaching,
             count(*) filter (where i.type = 'consultant')::integer as consultants,
             count(*)::integer                                      as total,
             sum(public.institute_class12_total(i.class12))::integer as class12_students
        from in_scope i
       where p_group = 'campus'
       group by i.campus_id, i.campus_name

    union all

      select null::text                    as group_key,
             nullif(btrim(coalesce(i.state, '')), '') as label,
             nullif(btrim(coalesce(i.city,  '')), '') as sub_label,
             count(*) filter (where i.type = 'school')::integer     as schools,
             count(*) filter (where i.type = 'coaching')::integer   as coaching,
             count(*) filter (where i.type = 'consultant')::integer as consultants,
             count(*)::integer                                      as total,
             sum(public.institute_class12_total(i.class12))::integer as class12_students
        from in_scope i
       where p_group = 'state_city'
       group by nullif(btrim(coalesce(i.state, '')), ''),
                nullif(btrim(coalesce(i.city,  '')), '')
  )
  select g.group_key,
         g.label,
         g.sub_label,
         g.schools,
         g.coaching,
         g.consultants,
         g.total,
         g.class12_students
    from grouped g
   /*
    * A TOTAL ORDER, so a paged or re-read result cannot shuffle. `label nulls
    * last` puts the Unassigned row at the end of the rep grouping, which is
    * where the client asks for it to be shown - separately, after the named
    * representatives.
    */
   order by g.label nulls last, g.sub_label nulls last, g.group_key nulls last;
end
$fn$;

comment on function public.registered_institutes_breakdown(text,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) is
  'The Registered Institutes Report''s aggregates: one row per representative '
  '(p_group => rep, with the UNASSIGNED bucket as the null-keyed row), per '
  'campus, or per state and city. ONE function for the on-screen '
  'Representative-Wise Summary and all three summary sheets of the download, so '
  'the four cannot drift. Returns no grand-total row: one institute has one '
  'owner, so these rows partition the filtered set and the caller sums them - '
  'and then checks the sum against the Total Registered card. SECURITY DEFINER, '
  'scoped by supervises() per DISTINCT OWNER. See migration 0102.';


-- -----------------------------------------------------------------------------
-- 6. registered_institute_rows() - the table, and every drill-down behind it
--
-- ONE FUNCTION FOR THE MAIN TABLE AND FOR THE CLICKED COUNT, because the client
-- defines the second as the first: "counts are clickable, open the matching
-- institute list (full registration details)". A second function would be a
-- second copy of twenty-four columns and sixteen filters, and the day one of
-- them was edited the panel would list a different set from the figure that
-- opened it.
--
-- SERVER-PAGINATED, AND `total_count` RIDES ON EVERY ROW. A window over the
-- whole matched set, so one page tells the caller how big the set it is a page
-- of is - which is what lets the drill-down check itself against the number that
-- was clicked and SAY SO when they disagree. A separate counting function would
-- be a second predicate that could drift from this one's, which is the one
-- failure a drill-down must not have.
--
-- WHICH BUCKET WAS CLICKED IS `p_rep` + `p_unassigned` + `p_type`, AND THE THREE
-- ARE NOT INTERCHANGEABLE:
--
--   p_rep null, p_unassigned false   every institute in scope - the main table,
--                                    and the Grand Total row's cells
--   p_rep = X,  p_unassigned false   that representative's institutes
--   p_rep null, p_unassigned true    the UNOWNED ones - the Unassigned row
--
-- A null `p_rep` therefore means "every rep in scope" and NOT "no rep filter is
-- active", which is why the Unassigned row needs a flag of its own rather than
-- a sentinel id. Collapsing the two would make a grand-total click and an
-- unassigned click the same request.
--
-- `p_unassigned` IS NOT `p_assigned`. The first is WHICH CELL WAS CLICKED; the
-- second is the client's Assigned/Unassigned FILTER, which applies to the cards,
-- the rep summary, the table and the download alike. Both may be active at once
-- and they AND together, which is correct: an Unassigned cell clicked under an
-- "Assigned only" filter honestly matches nothing.
--
-- SORTING IS A WHITELIST, AND THE ORDER BY IS STATIC. `p_sort` selects one of
-- thirteen named keys into a `sort_text` / `sort_num` pair computed in the
-- matched CTE, and the ORDER BY then reads that pair. Nothing from the caller
-- reaches the SQL text, so there is no dynamic SQL here and nothing to escape -
-- an unknown key simply falls through to the default. The twelve columns NOT in
-- the list are Board, Other Board and the two stream lists: Board and Other
-- Board are DERIVED in TypeScript from one array (see the file header), and a
-- comma list of streams sorts alphabetically by its first stream, which is a
-- sort that looks like it works and does not mean anything.
--
-- THE TIE-BREAK IS `(name, id)` AND IT IS WHAT MAKES PAGING SAFE. Whatever the
-- chosen sort, two rows with equal keys must not be free to swap between page 1
-- and page 2 - an unordered paged read is the classic way to assemble a list
-- with duplicates in it and holes where rows used to be. `id` is unique, so the
-- order is total.
--
-- `boards` TRAVELS RAW, AS A text[]. See the file header: Board and Other Board
-- are one column split by `BOARD_OPTIONS`, which lives in TypeScript.
--
-- THERE IS NO CONTACT MASK IN THIS FUNCTION, and that is a decision rather than
-- an omission. The leads report masks email and mobile for a non-admin, because
-- a lead is a member of the public and CLAUDE.md's rule for that module is that
-- a supervisor sees figures and never a phone number. A principal's and a
-- decision maker's numbers are the INSTITUTE's own registration data: they are
-- on the institute detail page that every scoped reader can already open, the
-- client's section 3 lists both mobile columns by name, and the rows are scoped
-- to people who own or supervise them. Masking here would hide from a rep the
-- number they typed in themselves.
-- -----------------------------------------------------------------------------
create function public.registered_institute_rows(
  /** The clicked representative. Null admits every rep in scope - a total. */
  p_rep        uuid    default null,
  /** The Unassigned row. See the header for why this is not a null p_rep. */
  p_unassigned boolean default false,
  /** The clicked type column: school | coaching | consultant. Null = all three. */
  p_type       text    default null,
  /** One of the thirteen whitelisted sort keys. Unknown falls back to name. */
  p_sort       text    default null,
  /** 'asc' | 'desc'. Anything else is read as 'asc'. */
  p_dir        text    default null,
  p_limit      integer default 50,
  p_offset     integer default 0,

  -- The report's own filters, so a panel opened under a filter lists the rows
  -- that filter counted. Identical names, types and defaults to sections 4 and 5.
  p_campuses   uuid[] default null,
  p_team_leads uuid[] default null,
  p_reps       uuid[] default null,
  p_types      text[] default null,
  p_statuses   text[] default null,
  p_states     text[] default null,
  p_cities     text[] default null,
  p_areas      text[] default null,
  p_pincodes   text[] default null,
  p_boards     text[] default null,
  p_class11    text[] default null,
  p_class12    text[] default null,
  p_assigned   text   default null,
  p_from       date   default null,
  p_to         date   default null,
  p_q          text   default null
)
returns table (
  /** Not a column the client asked for - the React key and the detail link. */
  id uuid,
  /**
   * Sr. No. - the ABSOLUTE position in the whole matched set, not in this page.
   * Computed by a window over `matched` before the LIMIT, so page 2 starts at
   * 51 rather than at 1. A number counted in the browser would restart on every
   * page, which on a server-paginated table is simply wrong.
   */
  sr_no bigint,
  institute_name text,
  institute_type text,
  /** The INSTITUTE's campus. Not its representative's - see section 5. */
  campus_name text,
  /** The CURRENT assigned representative. */
  rep_name text,
  /** That representative's team lead. */
  team_lead_name text,
  /**
   * THE ORIGINAL REGISTRAR, WHICH IS NOT `rep_name` ONCE AN INSTITUTE HAS MOVED.
   *
   * Reassignment REWRITES `institutes.registered_by` (FO025), so the current
   * owner is the only thing that column remembers. The original is the FIRST
   * `from_rep` in `institute_reassignment_history` (0058, append-only) - and for
   * an institute that has never been reassigned there is no history row at all,
   * so the original and the current owner are the same person.
   *
   * It may name somebody the caller does not supervise - a rep on another team
   * who registered the institute before it was reassigned onto this one. That is
   * what the client's section 5 asks for in terms ("show original registration
   * info separately from current assignment"), and it is a NAME and nothing
   * else: no campus, no team, no contact detail, and no row of theirs becomes
   * readable because of it.
   */
  registered_by_name text,
  /** True when there is reassignment history, so the two names above can differ. */
  reassigned boolean,
  /**
   * The registration date, in the app's own calendar day.
   *
   * A `date`, read through `at time zone 'Asia/Kolkata'` like every filter in
   * this file - see the note above section 4. The caller formats it through
   * src/lib/dates.ts, which is the only thing in the app allowed to spell a date.
   */
  registration_date date,
  address text,
  pincode text,
  state text,
  city text,
  area text,
  /**
   * EVERY board, RAW. Board and Other Board are this one array split by
   * `BOARD_OPTIONS` in src/lib/validation/institute.ts - there is no
   * `other_board` column, and splitting it here would be a second copy of that
   * vocabulary. See the file header.
   */
  boards text[],
  principal_name text,
  principal_mobile text,
  decision_maker_name text,
  decision_maker_designation text,
  decision_maker_mobile text,
  /** All selected Class 11 streams, as a comma list. NULL when none. */
  class11_streams text,
  /** All selected Class 12 streams, as a comma list. NULL when none. */
  class12_streams text,
  /** NULL - never 0 - when this institute records no Class 12 count. */
  class12_students integer,
  /** The CURRENT institute status, or NULL when none has been set. */
  status text,
  /** The size of the whole matched set, repeated on every row. */
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  /*
   * Clamped, not trusted. A forged `p_limit` of 100,000 would be a
   * memory-exhaustion request wearing a page size; 1 is the floor so a zero
   * cannot produce an empty page that reads as "no rows". 0099 section 6 sets
   * the same two bounds for the same two reasons.
   */
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_q      text    := nullif(btrim(coalesce(p_q, '')), '');
  v_admin  boolean := public.is_admin();
  /*
   * The sort, normalised ONCE. An unrecognised key falls back to the default
   * rather than raising: a stale bookmark naming a column that has since been
   * removed should still open the report, and the heading it would have sorted
   * by is no longer on screen to explain an error.
   */
  v_sort   text    := coalesce(nullif(btrim(coalesce(p_sort, '')), ''), 'name');
  v_dir    text    := case when lower(coalesce(p_dir, '')) = 'desc' then 'desc' else 'asc' end;
begin
  /*
   * THE GATE, STATED RATHER THAN INHERITED. DEFINER bypasses RLS, so this is not
   * defence in depth - it is the only thing standing there.
   *
   * There is no role check beyond it, and that is the difference from
   * `lead_rows()`: a rep MAY read this report, scoped to the institutes they
   * own. See the file header. What is checked is that a caller naming a
   * representative is entitled to that representative - without it a team lead
   * could read another team's institutes by guessing a uuid. `scope` would
   * narrow it, so the answer would be empty rather than wrong, but a function
   * whose correctness depends on a CTE nobody reads is one edit away from being
   * a leak. The same arrangement, and the same argument, `field_activity_detail()`
   * and `lead_rows()` both make.
   */
  if p_rep is not null and not public.supervises(p_rep) then
    raise exception 'Not permitted for this representative.'
      using errcode = 'insufficient_privilege';
  end if;

  /*
   * The clicked TYPE is validated too, and for the reason 0099 gives for its
   * bucket names: an unknown value left to fall through would return the
   * UNFILTERED set under a narrow heading - a panel that disagrees with its own
   * figure, which is the failure a drill-down exists to avoid.
   */
  if p_type is not null and p_type not in ('school', 'coaching', 'consultant') then
    raise exception 'Unknown institute type: %', p_type;
  end if;

  return query
  with
  owners as materialized (
    select distinct i.registered_by as rep_id
      from public.institutes i
     where i.deleted_at is null
       and i.registered_by is not null
  ),
  scope as materialized (
    select o.rep_id,
           p.name  as rep_name,
           p.team_lead_id,
           tl.name as team_lead_name
      from owners o
      join public.profiles p
        on p.id = o.rep_id
      left join public.profiles tl
        on tl.id = p.team_lead_id
     -- Section 4b's single scoping rule, again, and for the same reason.
     where public.supervises(o.rep_id)
  ),
  /*
   * THE ORIGINAL REGISTRAR, RESOLVED ONCE OVER THE WHOLE HISTORY TABLE.
   *
   * `distinct on (institute_id) ... order by institute_id, changed_at, id` is
   * the EARLIEST row per institute, whose `from_rep` is who held it before the
   * first reassignment - i.e. the original registrar. `id` breaks a tie between
   * two reassignments recorded in the same microsecond, so the answer is
   * deterministic rather than whichever row the scan happened to reach first.
   *
   * ONE PASS, THEN A HASH PROBE. Asking this per institute row - a correlated
   * `(select ... order by ... limit 1)` in the select list - is 0097 section 4's
   * bug exactly, and it is the shape that reads most naturally here. The history
   * table holds a row per reassignment, not per institute, so it is smaller than
   * the registry in every database where reassignment is the exception.
   *
   * The join to `profiles` is INSIDE this CTE and is a hash join against the
   * primary key, not a per-row lookup. See the out-column's own note for why a
   * name outside the caller's team is reported here on purpose.
   */
  origin as materialized (
    select distinct on (h.institute_id)
           h.institute_id,
           h.from_rep,
           pr.name as from_rep_name
      from public.institute_reassignment_history h
      left join public.profiles pr
        on pr.id = h.from_rep
     order by h.institute_id, h.changed_at asc, h.id asc
  ),
  matched as (
    select i.id,
           i.name                                       as institute_name,
           i.type                                       as institute_type,
           ic.name                                      as campus_name,
           s.rep_name,
           s.team_lead_name,
           /*
            * The original registrar. When there IS history the first `from_rep`
            * is the answer, EVEN WHEN IT IS NULL - an institute registered
            * without an owner has no original registrar, and coalescing to the
            * current one would invent a fact. When there is NO history the
            * institute has never moved, so the current owner IS the original.
            */
           case when o.institute_id is not null
                then o.from_rep_name
                else s.rep_name
           end                                          as registered_by_name,
           (o.institute_id is not null)                 as reassigned,
           (i.created_at at time zone 'Asia/Kolkata')::date as registration_date,
           i.address,
           i.pincode,
           i.state,
           i.city,
           i.area,
           i.boards,
           i.principal_name,
           i.principal_mobile,
           i.decision_maker_name,
           i.decision_maker_designation,
           i.decision_maker_mobile,
           nullif(array_to_string(i.class11, ', '), '') as class11_streams,
           public.institute_class12_streams(i.class12)  as class12_streams,
           public.institute_class12_total(i.class12)    as class12_students,
           i.status,
           /*
            * THE SORT KEY PAIR. One `case` over the whitelist, in one place, so
            * the ORDER BY below is static and nothing from the caller reaches
            * the SQL text. Exactly one of the two is non-null for any given key.
            *
            * `lower()` on the text keys so "Agarwal" and "agarwal" sort
            * together rather than in two alphabets - the client's registry is
            * typed by hand by several people.
            */
           case v_sort
             /*
              * ⚠ `name` IS LISTED HERE EVEN THOUGH IT IS ALSO THE TIE-BREAK, AND
              * LEAVING IT OUT IS A BUG THAT LOOKS LIKE IT WORKS.
              *
              * The first version of this CASE let `name` fall through to the
              * `else null` arm, reasoning that the ORDER BY already ends with
              * `m.institute_name nulls last, m.id`. It does - but that tail is
              * ALWAYS ASCENDING, because its whole job is to make the order
              * total so a paged read cannot repeat or skip a row. So the
              * default column, the one the report opens on, could not be
              * reversed: clicking Institute Name a second time changed the URL,
              * the arrow and nothing else. Caught by the integration suite's
              * "asc is desc reversed" assertion, which is why that assertion is
              * written as a comparison between the two directions rather than
              * as a check that the first row is what somebody expected.
              */
             when 'name'          then lower(coalesce(i.name, ''))
             when 'type'          then i.type
             when 'campus'        then lower(coalesce(ic.name, ''))
             when 'rep'           then lower(coalesce(s.rep_name, ''))
             when 'team_lead'     then lower(coalesce(s.team_lead_name, ''))
             when 'registered_by' then lower(coalesce(
                                           case when o.institute_id is not null
                                                then o.from_rep_name
                                                else s.rep_name
                                           end, ''))
             when 'pincode'       then coalesce(i.pincode, '')
             when 'state'         then lower(coalesce(i.state, ''))
             when 'city'          then lower(coalesce(i.city, ''))
             when 'area'          then lower(coalesce(i.area, ''))
             when 'status'        then lower(coalesce(i.status, ''))
             else null
           end                                          as sort_text,
           case v_sort
             when 'registration_date'
               then extract(epoch from i.created_at)
             when 'class12_students'
               then public.institute_class12_total(i.class12)::numeric
             else null
           end                                          as sort_num
      from public.institutes i
      left join scope s
        on s.rep_id = i.registered_by
      left join public.campuses ic
        on ic.id = i.campus_id
      left join origin o
        on o.institute_id = i.id
     where i.deleted_at is null
       -- The unassigned clause. See the file header.
       and (v_admin or s.rep_id is not null)

       -- WHICH CELL WAS CLICKED. Three independent narrowings; see the header
       -- for why a null p_rep is not the same question as p_unassigned.
       and (p_rep is null or i.registered_by = p_rep)
       and (not coalesce(p_unassigned, false) or i.registered_by is null)
       and (p_type is null or i.type = p_type)

       -- Sections 4c's filters, predicate for predicate.
       and (p_campuses is null or cardinality(p_campuses) = 0
            or i.campus_id = any(p_campuses))
       and (p_team_leads is null or cardinality(p_team_leads) = 0
            or s.team_lead_id = any(p_team_leads))
       and (p_reps is null or cardinality(p_reps) = 0
            or i.registered_by = any(p_reps))
       and (p_types is null or cardinality(p_types) = 0
            or i.type = any(p_types))
       and (p_statuses is null or cardinality(p_statuses) = 0
            or i.status = any(p_statuses))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(i.state, '')) = any(p_states))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(i.city, '')) = any(p_cities))
       and (p_areas is null or cardinality(p_areas) = 0
            or btrim(coalesce(i.area, '')) = any(p_areas))
       and (p_pincodes is null or cardinality(p_pincodes) = 0
            or btrim(coalesce(i.pincode, '')) = any(p_pincodes))
       and (p_boards is null or cardinality(p_boards) = 0
            or i.boards && p_boards)
       and (p_class11 is null or cardinality(p_class11) = 0
            or i.class11 && p_class11)
       and (p_class12 is null or cardinality(p_class12) = 0
            or i.class12 ?| p_class12)
       and (p_assigned is null
            or (p_assigned = 'assigned'   and i.registered_by is not null)
            or (p_assigned = 'unassigned' and i.registered_by is null)
            or p_assigned not in ('assigned', 'unassigned'))
       and (p_from is null
            or (i.created_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null
            or (i.created_at at time zone 'Asia/Kolkata')::date <= p_to)
       and (
         v_q is null
         or i.name ilike '%' || v_q || '%'
         or s.rep_name ilike '%' || v_q || '%'
         or i.address ilike '%' || v_q || '%'
         or i.city ilike '%' || v_q || '%'
         or i.area ilike '%' || v_q || '%'
         or i.pincode ilike '%' || v_q || '%'
       )
  )
  select m.id,
         /*
          * BOTH WINDOWS ARE OVER THE WHOLE MATCHED SET, computed before the
          * LIMIT below. That is what makes Sr. No. absolute and `total_count`
          * the size of the set rather than of the page.
          *
          * The window's ORDER BY is a copy of the statement's, deliberately: a
          * serial number counted in one order and displayed in another is a
          * column of numbers that are individually right and collectively
          * meaningless.
          */
         row_number() over (
           order by
             (case when v_dir = 'asc'  then m.sort_text end) asc  nulls last,
             (case when v_dir = 'desc' then m.sort_text end) desc nulls last,
             (case when v_dir = 'asc'  then m.sort_num  end) asc  nulls last,
             (case when v_dir = 'desc' then m.sort_num  end) desc nulls last,
             m.institute_name nulls last,
             m.id
         ) as sr_no,
         m.institute_name,
         m.institute_type,
         m.campus_name,
         m.rep_name,
         m.team_lead_name,
         m.registered_by_name,
         m.reassigned,
         m.registration_date,
         m.address,
         m.pincode,
         m.state,
         m.city,
         m.area,
         m.boards,
         m.principal_name,
         m.principal_mobile,
         m.decision_maker_name,
         m.decision_maker_designation,
         m.decision_maker_mobile,
         m.class11_streams,
         m.class12_streams,
         m.class12_students,
         m.status,
         count(*) over () as total_count
    from matched m
   /*
    * THE SORT, AND THEN THE TIE-BREAK THAT MAKES PAGING SAFE.
    *
    * When `v_dir` is 'asc' the two 'desc' arms are NULL for every row, so they
    * are a constant and reorder nothing; when it is 'desc' the two 'asc' arms
    * are. One of `sort_text` / `sort_num` is null for every row by construction,
    * so only one of the four does any work.
    *
    * `(institute_name, id)` last, always. `id` is unique, so the order is TOTAL
    * and consecutive windows cannot overlap or skip a row - which is the whole
    * reason a paged read is safe. Removing it is how a paged list grows
    * duplicates and holes.
    */
   order by
     (case when v_dir = 'asc'  then m.sort_text end) asc  nulls last,
     (case when v_dir = 'desc' then m.sort_text end) desc nulls last,
     (case when v_dir = 'asc'  then m.sort_num  end) asc  nulls last,
     (case when v_dir = 'desc' then m.sort_num  end) desc nulls last,
     m.institute_name nulls last,
     m.id
   limit v_limit offset v_offset;
end
$fn$;

comment on function public.registered_institute_rows(uuid,boolean,text,text,text,integer,integer,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) is
  'The Registered Institutes Report''s own rows - one per institute, the '
  'client''s twenty-four columns - SERVER-paginated, and the drill-down behind a '
  'clicked count. p_rep + p_unassigned + p_type are WHICH CELL was clicked and '
  'are not interchangeable: a null p_rep means every rep in scope, so the '
  'Unassigned row needs its own flag. sr_no and total_count are windows over the '
  'whole matched set, so the serial number is absolute and the caller can check '
  'the panel against the figure that opened it. boards travels RAW because Board '
  'and Other Board are one array split by BOARD_OPTIONS in TypeScript. '
  'class12_students is NULL, never 0, for an institute that records no count. '
  'SECURITY DEFINER; raises for a representative the caller does not supervise. '
  'See migration 0102.';


-- -----------------------------------------------------------------------------
-- 7. Grants
--
-- Said for each, rather than looped, so a function added to this file without a
-- grant shows up in the diff instead of being discovered as a 42501 on a screen.
--
-- `authenticated`, NOT a narrower role, and the scoping is the functions' own.
-- A rep is a legitimate caller here - see the file header - and what they SEE is
-- `supervises()`, not who may execute.
-- -----------------------------------------------------------------------------
revoke all on function public.institute_class12_streams(jsonb) from public;
revoke all on function public.institute_class12_streams(jsonb) from anon;
grant execute on function public.institute_class12_streams(jsonb) to authenticated;

revoke all on function public.institute_class12_total(jsonb) from public;
revoke all on function public.institute_class12_total(jsonb) from anon;
grant execute on function public.institute_class12_total(jsonb) to authenticated;

revoke all on function public.registered_institutes_summary(uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from public;
revoke all on function public.registered_institutes_summary(uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from anon;
grant execute on function public.registered_institutes_summary(uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) to authenticated;

revoke all on function public.registered_institutes_breakdown(text,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from public;
revoke all on function public.registered_institutes_breakdown(text,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from anon;
grant execute on function public.registered_institutes_breakdown(text,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) to authenticated;

revoke all on function public.registered_institute_rows(uuid,boolean,text,text,text,integer,integer,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from public;
revoke all on function public.registered_institute_rows(uuid,boolean,text,text,text,integer,integer,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) from anon;
grant execute on function public.registered_institute_rows(uuid,boolean,text,text,text,integer,integer,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text) to authenticated;


-- -----------------------------------------------------------------------------
-- 8. Prove it landed the way it was meant to
--
-- Structural only. Behavioural coverage - that an admin sees every rep, that a
-- team lead sees only their own, that a rep sees only theirs, that the cards
-- reconcile with the rows, that the rep rows plus Unassigned equal the total,
-- that a reassignment moves an institute between two reps' counts, and that a
-- null Class 12 count is never summed as a zero - lives in
-- tests/integration/registered-institutes.test.ts, because it needs
-- authenticated sessions in three different roles. The same division 0079, 0080,
-- 0094 and 0099 state.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems  text[] := '{}';
  summ      oid;
  brk       oid;
  rows_fn   oid;
  streams   oid;
  total     oid;
  summbody  text;
  brkbody   text;
  rowsbody  text;
  needle    text;
  argnames  text[];
begin
  summ    := to_regprocedure('public.registered_institutes_summary(uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text)');
  brk     := to_regprocedure('public.registered_institutes_breakdown(text,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text)');
  rows_fn := to_regprocedure('public.registered_institute_rows(uuid,boolean,text,text,text,integer,integer,uuid[],uuid[],uuid[],text[],text[],text[],text[],text[],text[],text[],text[],text[],text,date,date,text)');
  streams := to_regprocedure('public.institute_class12_streams(jsonb)');
  total   := to_regprocedure('public.institute_class12_total(jsonb)');

  if summ is null or brk is null or rows_fn is null
     or streams is null or total is null then
    raise exception
      '0102 did not apply cleanly: one of registered_institutes_summary, registered_institutes_breakdown, registered_institute_rows, institute_class12_streams or institute_class12_total is missing or has a different signature';
  end if;

  select prosrc into summbody from pg_proc where oid = summ;
  select prosrc into brkbody  from pg_proc where oid = brk;
  select prosrc into rowsbody from pg_proc where oid = rows_fn;

  /*
   * 8a. ALL THREE REPORT FUNCTIONS ARE DEFINER, AND THAT IS WHY EVERY CHECK
   *     BELOW MATTERS. An INVOKER copy would be re-filtered by
   *     `institutes_select` on top of its own scope - which is the same answer
   *     for a rep and a WRONGLY NARROW one for an admin reading the unassigned
   *     rows, since `supervises(null)` is false in a policy too. Being DEFINER
   *     is also what makes `supervises()` the only boundary there is.
   */
  if not (select prosecdef from pg_proc where oid = summ) then
    problems := array_append(problems, 'registered_institutes_summary is SECURITY INVOKER, not DEFINER');
  end if;
  if not (select prosecdef from pg_proc where oid = brk) then
    problems := array_append(problems, 'registered_institutes_breakdown is SECURITY INVOKER, not DEFINER');
  end if;
  if not (select prosecdef from pg_proc where oid = rows_fn) then
    problems := array_append(problems, 'registered_institute_rows is SECURITY INVOKER, not DEFINER');
  end if;

  -- The two jsonb readers must NOT be DEFINER: they read nothing, so elevating
  -- them would be privilege for no purpose.
  if (select prosecdef from pg_proc where oid = streams) then
    problems := array_append(problems, 'institute_class12_streams is SECURITY DEFINER - it reads no table and needs no privilege');
  end if;
  if (select prosecdef from pg_proc where oid = total) then
    problems := array_append(problems, 'institute_class12_total is SECURITY DEFINER - it reads no table and needs no privilege');
  end if;

  -- Volatility. STABLE for the three readers, so they can be cached per
  -- statement and so nothing here can write. IMMUTABLE for the two jsonb
  -- readers, which is what lets them be used in an index expression later.
  if (select provolatile from pg_proc where oid = summ) <> 's' then
    problems := array_append(problems, 'registered_institutes_summary is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = brk) <> 's' then
    problems := array_append(problems, 'registered_institutes_breakdown is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = rows_fn) <> 's' then
    problems := array_append(problems, 'registered_institute_rows is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = streams) <> 'i' then
    problems := array_append(problems, 'institute_class12_streams is not IMMUTABLE - it reads nothing, so it must be');
  end if;
  if (select provolatile from pg_proc where oid = total) <> 'i' then
    problems := array_append(problems, 'institute_class12_total is not IMMUTABLE - it reads nothing, so it must be');
  end if;

  -- 8b. search_path pinned to empty on all five. A DEFINER function with a
  --     searchable path is the schema-shadowing hole every function in this
  --     database is pinned against.
  --
  --     THE STORED SPELLING IS `search_path=""`, NOT `search_path=`. Postgres
  --     QUOTES the empty value when it records the setting, so a check for the
  --     bare prefix matches nothing and the assertion fails on a function that
  --     IS pinned - which is exactly what it did the first time 0099's block ran.
  for needle in
    select unnest(array[
      'registered_institutes_summary', 'registered_institutes_breakdown',
      'registered_institute_rows', 'institute_class12_streams',
      'institute_class12_total'
    ])
  loop
    if not exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = needle
         and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
    ) then
      problems := array_append(problems, format('%s does not pin search_path to empty', needle));
    end if;
  end loop;

  /*
   * 8c. THE SCOPING RULE IS STILL IN ALL THREE BODIES. This is the assertion
   *     that matters most in the file: all three are DEFINER, so deleting this
   *     one line from any of them turns that function into a company-wide read
   *     for anybody holding a session, with no error and no empty screen to
   *     notice.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    if position('public.supervises(' in
         case needle when 'summ' then summbody
                     when 'brk'  then brkbody
                     else rowsbody end) = 0 then
      problems := array_append(problems, format(
        'the %s function no longer calls public.supervises() - it is SECURITY DEFINER, so it would return every institute in the database to any caller', needle));
    end if;
  end loop;

  /*
   * 8d. AND IT IS STILL ASKED PER OWNER, NOT PER INSTITUTE. `owners` is the CTE
   *     that bounds the number of `supervises()` calls by how many reps own
   *     institutes rather than by how many institutes exist - migration 0097
   *     section 4 is the post-mortem of what the other shape costs. A body that
   *     has lost this CTE may still be CORRECT and will be slow in a way that
   *     grows with the client's registry.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    if position('owners as materialized' in
         case needle when 'summ' then summbody
                     when 'brk'  then brkbody
                     else rowsbody end) = 0 then
      problems := array_append(problems, format(
        'the %s function has lost its `owners as materialized` CTE - supervises() is being called per institute row, which is 0097 section 4''s bug', needle));
    end if;
  end loop;

  /*
   * 8e. THE UNASSIGNED CLAUSE. `supervises(null)` is false, so without this an
   *     admin sees no unowned institute at all and the client's Total Unassigned
   *     card and Unassigned summary row are both a structural zero.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    if position('v_admin or s.rep_id is not null' in
         case needle when 'summ' then summbody
                     when 'brk'  then brkbody
                     else rowsbody end) = 0 then
      problems := array_append(problems, format(
        'the %s function has lost its unassigned clause - supervises(null) is false, so Total Unassigned would read 0 for an admin whatever the data says', needle));
    end if;
  end loop;

  /*
   * 8f. THE CALENDAR DAY. A bare `created_at::date` renders in the server's
   *     zone - UTC on this platform - so an institute registered at 9pm IST
   *     falls on the previous day and a one-day range misses it. Migration 0008
   *     exists to pin exactly this, and `todayISO()` is its other half.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    if position('Asia/Kolkata' in
         case needle when 'summ' then summbody
                     when 'brk'  then brkbody
                     else rowsbody end) = 0 then
      problems := array_append(problems, format(
        'the %s function no longer reads created_at in Asia/Kolkata - a 9pm IST registration would fall on the previous day', needle));
    end if;
  end loop;

  /*
   * 8g. NO `is_rep()` EXCLUSION. This is the one place this report deliberately
   *     differs from the leads report, and the mistake is easy to make by
   *     copying 0099: a rep MUST see their own assigned institutes (the client's
   *     section 10), and `and not public.is_rep()` would turn that into an empty
   *     report with no error.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    if position('is_rep()' in
         case needle when 'summ' then summbody
                     when 'brk'  then brkbody
                     else rowsbody end) > 0 then
      problems := array_append(problems, format(
        'the %s function calls is_rep() - a representative must see their OWN institutes here, unlike the leads report. See 0102''s header.', needle));
    end if;
  end loop;

  /*
   * 8h. THE NULL-SAFE HEAD COUNT IS THE ONE DOING THE SUMMING, AND IT IS NOT
   *     coalesce'd. A `coalesce(..., 0)` anywhere near it is how the client's
   *     "a missing Class 12 count is null, not 0" requirement gets broken, and
   *     the symptom is a confident zero rather than an error.
   */
  if position('sum(public.institute_class12_total' in summbody) = 0 then
    problems := array_append(problems,
      'registered_institutes_summary no longer sums institute_class12_total() - the Class 12 card may be treating a missing count as a confirmed zero');
  end if;
  if position('sum(public.institute_class12_total' in brkbody) = 0 then
    problems := array_append(problems,
      'registered_institutes_breakdown no longer sums institute_class12_total() - the per-group Class 12 figures may be treating a missing count as a confirmed zero');
  end if;
  if position('coalesce(public.institute_class12_total' in summbody) > 0
     or position('coalesce(public.institute_class12_total' in brkbody) > 0
     or position('coalesce(public.institute_class12_total' in rowsbody) > 0 then
    problems := array_append(problems,
      'institute_class12_total() is being coalesced - that turns "no count recorded" into a confirmed 0, which the client''s brief forbids in any sum or display');
  end if;

  /*
   * 8i. EVERY FILTER KEY THE UI LOOKS UP IS STILL IN THE SUMMARY's
   *     `filter_options`. A rename on either side is a silently EMPTY picker -
   *     a control that opens onto nothing and reads as broken rather than as an
   *     absent dimension.
   */
  foreach needle in array array[
      'campus', 'teamLead', 'rep', 'type', 'status', 'state', 'city', 'area',
      'pincode', 'board', 'class11', 'class12'
    ] loop
    if position('''' || needle || '''' in summbody) = 0 then
      problems := array_append(problems, format(
        'registered_institutes_summary no longer builds the %L filter option list - that picker would open onto nothing', needle));
    end if;
  end loop;

  /*
   * 8j. EVERY FILTER PARAMETER IS ON ALL THREE FUNCTIONS, BY NAME. One builder
   *     in TypeScript feeds all three, so a parameter missing from one is a
   *     filter that narrows the cards and not the table - or the screen and not
   *     the download. PGRST202 on the first call would be the kind outcome; a
   *     differently-shaped overload answering PGRST203 is the likely one.
   */
  foreach needle in array array[
      'p_campuses', 'p_team_leads', 'p_reps', 'p_types', 'p_statuses',
      'p_states', 'p_cities', 'p_areas', 'p_pincodes', 'p_boards',
      'p_class11', 'p_class12', 'p_assigned', 'p_from', 'p_to', 'p_q'
    ] loop
    for argnames in
      select p.proargnames from pg_proc p where p.oid in (summ, brk, rows_fn)
    loop
      if not (needle = any(argnames)) then
        problems := array_append(problems, format(
          'one of the three report functions is missing the %L parameter - a filter would narrow part of the screen and not the rest', needle));
      end if;
    end loop;
  end loop;

  /*
   * 8k. THE PAGED READ's TIE-BREAK. Without `m.id` last in the ORDER BY the
   *     order is not total, and two institutes with the same name are free to
   *     swap between page 1 and page 2 - which is how a paged list grows
   *     duplicates and holes. The client asks in terms for no duplicate rows.
   */
  if position('m.institute_name nulls last,' in rowsbody) = 0
     or position('m.id' in rowsbody) = 0 then
    problems := array_append(problems,
      'registered_institute_rows has lost its (institute_name, id) tie-break - a paged read could then repeat or skip a row between pages');
  end if;

  /*
   * 8l. NOTHING HERE WRITES. All three are STABLE (checked above), which
   *     Postgres enforces, and this is the belt to that braces: the report is a
   *     READ over the existing registry and must never have grown a write path.
   */
  foreach needle in array array['summ', 'brk', 'rows'] loop
    declare
      body text := case needle when 'summ' then summbody
                               when 'brk'  then brkbody
                               else rowsbody end;
    begin
      if body ~* '\minsert\s+into\s+public\.'
         or body ~* '\mupdate\s+public\.'
         or body ~* '\mdelete\s+from\s+public\.' then
        problems := array_append(problems, format(
          'the %s function contains a write statement - this report is read-only and must not touch the registry', needle));
      end if;
    end;
  end loop;

  /*
   * 8m. THE REGISTRY ITSELF IS UNTOUCHED. 0102 adds a read path and nothing
   *     else; if any of these is missing, something other than this file removed
   *     it and the institute form is broken.
   */
  foreach needle in array array[
      'institutes_type_valid', 'institutes_status_fk',
      'institutes_class11_streams_valid', 'institutes_class12_is_object'
    ] loop
    if not exists (select 1 from pg_constraint where conname = needle) then
      problems := array_append(problems, format(
        '%s is missing from public.institutes - 0102 does not touch it, so something else did', needle));
    end if;
  end loop;

  foreach needle in array array[
      'institutes_select', 'institutes_insert', 'institutes_update'
    ] loop
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public' and tablename = 'institutes' and policyname = needle
    ) then
      problems := array_append(problems, format(
        'policy %s is missing from public.institutes - 0102 does not touch the policies', needle));
    end if;
  end loop;

  /*
   * 8n. EVERY WHITELISTED SORT KEY IS ACTUALLY RESOLVED.
   *
   * ⚠ THIS IS THE ASSERTION THE FIRST DRAFT OF THIS FILE NEEDED AND DID NOT
   * HAVE. `name` was missing from section 6's sort-key CASE, on the reasoning
   * that the ORDER BY already ends with `institute_name, id` - and it does, but
   * that tail is always ASCENDING, because its job is to make the order total
   * for paging. So the default column could not be reversed, and the only
   * symptom was an arrow that changed and a table that did not. A key named in
   * `REGISTERED_INSTITUTES_SORTS` but absent from this body is a header that
   * silently sorts by something else, which is the same failure wearing a
   * different column's name.
   *
   * The thirteen are checked against the BODY rather than against a list
   * repeated here, so the SQL remains the authority and the TypeScript side is
   * pinned separately in registered-institutes-filters.test.ts.
   */
  foreach needle in array array[
      'name', 'type', 'campus', 'rep', 'team_lead', 'registered_by',
      'pincode', 'state', 'city', 'area', 'status',
      'registration_date', 'class12_students'
    ] loop
    if position('when ''' || needle || '''' in rowsbody) = 0 then
      problems := array_append(problems, format(
        'registered_institute_rows does not resolve the %L sort key - that heading would silently sort by the default instead', needle));
    end if;
  end loop;

  /*
   * 8o. AND NO INDEX WAS ADDED. Section 3 is the measurement that rejected one -
   *     the ORDER BY is a CASE pair, so an index on `(name, id)` can never be
   *     its path, and `pg_stat_user_indexes` recorded zero scans of the one this
   *     file originally created. Asserted as an absence so that re-adding it is
   *     a decision somebody passes through section 3 to make.
   */
  if to_regclass('public.institutes_report_name_idx') is not null then
    problems := array_append(problems,
      'institutes_report_name_idx exists - 0102 deliberately creates no index; see its section 3 for the measurement, and drop this one or amend that paragraph');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0102 did not land cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0102 applied. registered_institutes_summary(), '
    'registered_institutes_breakdown() and registered_institute_rows() are in '
    'place, all three SECURITY DEFINER, STABLE, search_path-pinned and scoped by '
    'supervises() per DISTINCT OWNER with an explicit admin clause for the '
    'unowned rows. institute_class12_streams() and institute_class12_total() are '
    'IMMUTABLE and un-elevated; the head count is NULL, never 0, when no count '
    'was recorded. No column, constraint, policy, trigger or row on '
    'public.institutes was altered. NOTHING SHIPPED CALLS THESE YET, so this '
    'file is safe to have applied before or after the deploy.';
end $$;

commit;
