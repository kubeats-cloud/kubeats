-- =============================================================================
-- KUbeats - migration 0099: the leads report, rep-wise x source-wise
--
-- WHAT THIS ADDS - four functions and two indexes, and nothing else
--
--   public.lead_registration_date(text)  the ONE place a Meritto DD/MM/YYYY
--                                   cell is turned into a date. Created first
--                                   because the three below call it, and a
--                                   `language sql` body IS checked at creation.
--   public.leads_report_v2(...)      the grid: one row per (rep, source), with
--                                   the fixed counts AND two DYNAMIC jsonb maps
--                                   (Counsellor Status, Form Initiated).
--   public.leads_report_summary(...) ONE row: the distinct-lead figures the
--                                   client reads first, the Data-Not-Available
--                                   signal for Admissions, and the filter
--                                   OPTION universe.
--   public.lead_rows(...)            the drill-down behind one clicked number,
--                                   SERVER-paginated, masked in SQL.
--
--   public.leads_counsellor_idx      leads (source_name, counsellor_status)
--   public.leads_name_idx            leads (name nulls last, id)
--
-- Nothing is altered and nothing is dropped. `leads_report()` - 0079, widened
-- by 0082, one predicate corrected by 0098 - is LEFT EXACTLY WHERE IT IS and
-- goes on serving the current /leads/report screen until the v2 screen replaces
-- it. It is dropped in a later migration, deliberately not here: this file must
-- be applicable while the live build still calls the old function, which is
-- what makes it migration-first and deploy-order-free.
--
-- ⚠ APPLY THIS BEFORE THE CODE, OR AFTER IT. NOTHING SHIPPED CALLS ANY OF THESE
--
-- Four new functions and two new indexes. A build that predates them never
-- names them; a build that follows them finds them. There is no window in which
-- either half is broken, which is the opposite of 0027, 0097 and the rest of
-- the deploy-coupled family, and it is why the whole of pass 1 is one migration
-- with no code beside it.
--
-- =============================================================================
-- ⚠ THE RULE THIS FILE IS BUILT AROUND: AGGREGATE BY SOURCE, THEN FAN OUT
-- =============================================================================
--
-- A lead has no rep. It has a SOURCE, and `lead_source_reps` maps a source to
-- the reps who work it - MANY-TO-MANY (0078 section 2). So "this rep's leads"
-- is a question about a source, answered once, and then attributed.
--
-- The shape that reads most naturally is the one that destroyed 0095: join the
-- mapping to `leads` and group the result. At 80,000 leads and 572 mappings
-- that is a join producing more rows than the table has, and every per-row
-- expression - a subquery, a function call, another table's RLS - then runs
-- 80,000+ times. 0097 section 4 is the post-mortem: a correlated scalar
-- subquery over SEVEN catalogue rows cost ~1.1 million SECURITY DEFINER calls
-- and turned a 2.4s import into a 13.9s one that outlived the API gateway.
--
-- So every function here is built the other way round:
--
--   1. ONE pass over `leads`, grouped by source (and, for a dynamic map, by
--      source and that one field). ~80,000 rows in, a few thousand out.
--   2. THEN join `lead_source_reps` - 572 rows - against the aggregate.
--
-- `public.supervises()` is therefore called once per MAPPING ROW and never once
-- per lead. The cost of scoping is bounded by how many reps exist, not by how
-- many leads were uploaded, and it cannot grow with the next import.
--
-- ⚠ AND `as materialized` IS LOAD-BEARING, FOR 0097's REASON. Postgres inlines
-- a CTE referenced once and is then free to push its relation back under a join
-- and re-evaluate it per probe. `scope` and `in_scope` are each referenced more
-- than once and would be materialized anyway; saying so is what stops a later
-- edit that drops one reference from silently restoring the per-row shape.
--
-- =============================================================================
-- ⚠ WHAT COUNTS AS ONE LEAD, AND WHY THE TOTALS ARE TWO DIFFERENT SUMS
-- =============================================================================
--
-- Two reps may work the same source. A lead from that source is then genuinely
-- in BOTH reps' figures - that is what the mapping means - so:
--
--   A REP's subtotal is a SUM of their sources. Within one rep each source is
--   distinct, so no lead is counted twice and `sum()` is exact.
--
--   THE GRAND TOTAL IS `count(distinct l.id)`. Adding the rep cards up would
--   count a shared source's leads once per rep, and the figure at the top of
--   the page would exceed the number of leads that exist.
--
-- The two therefore DISAGREE by design, and a report that shows both without
-- explaining the gap looks broken. `multi_rep_leads` below is the explanation,
-- counted in SQL: how many in-scope leads sit on a source worked by more than
-- one supervised rep. The screen prints it as a note under the tiles.
--
-- ⚠ `l.id`, THE uuid PRIMARY KEY, AND NOT `candidate_id` OR `user_id`. Those
-- two are Meritto's identifiers, carried as text, and 0078 says in terms that
-- they are NOT unique and NOT a key: two uploads may disagree and the snapshot
-- has no opinion. `count(distinct candidate_id)` would silently collapse every
-- lead whose id is blank into one - which in the client's own 14-column export
-- is all 80,012 of them.
--
-- =============================================================================
-- ⚠ WHAT IS DELIBERATELY NOT HERE
-- =============================================================================
--
--   NO CAMPUS ANYWHERE. A lead carries no campus, and a source's reps may sit
--   on several - the mapping is many-to-many - so "this campus's leads" has no
--   single answer. A filter that quietly picked one would be a wrong figure
--   wearing a right one's clothes. The Leads module has never had one and does
--   not gain one here.
--
--   NO SEPARATE "LEAD DISPOSITION". It is `leads.counsellor_status` under a
--   second name. One column, one group of dynamic columns, one filter.
--
-- ⚠ THE PAYMENT SPLIT IS 0095 §F's, NOT 0079's, AND THAT IS DELIBERATE
--
--   `ilike any (array['Payment Approved', 'Approved'])` - the client's own
--   spelling FIRST, the short form as insurance - is what 0095 §F wrote and
--   why. Still `ilike` on BARE LITERALS with no wildcards: `'%Approved%'`
--   would count "Payment Not Approved" as approved, which is the single worst
--   way this could be wrong, and it would break the invariant 0079 §2 rests on
--   (anything unrecognised is in `total` and in NEITHER split, so the screen's
--   "Other" remainder is real).
--
--   ⚠ AND `leads_report()` NO LONGER AGREES, because migration 0098 reverted
--   §F by accident. 0098 rewrote that function's whole body from 0082's text
--   rather than from 0095's, so the short forms went with it - and 0098 §4h
--   then ASSERTS the single-literal form, which is why nothing caught it.
--   `tests/integration/leads.test.ts`'s "§F leads_report counts both payment
--   spellings" block fails on `client/main` today and is the evidence.
--
--   This file deliberately does NOT fix `leads_report()` - that function is
--   frozen until the v2 screen replaces it, and touching it here would make a
--   migration-first change deploy-coupled. What it does is refuse to inherit
--   the regression: v2 counts both spellings, so when the old report is
--   dropped the behaviour §F asked for is the behaviour that survives.
--
--   NO ADMISSION COUNT TREATED AS A FIGURE. `admission_status` is null on every
--   row of the client's export - their report has no such column, which
--   src/lib/validation/lead.ts records and 0098 refused to paper over - so the
--   summary returns `admission_available`, a boolean, beside the count. False
--   means the screen prints "Data Not Available" rather than `0`. The day their
--   export carries the column the boolean turns true and the tile becomes a
--   figure with nothing to change here.
--
--   NO RETIRED SOURCE. `lead_sources.is_active` is false for a retired source
--   and 0095 section A made that the whole of what Retire means: its leads
--   reach no rep through `my_leads()`. A report that still counted them would
--   say a rep has leads they cannot open. All three report functions join
--   `lead_sources` and require `is_active`, which section 7 asserts.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. ⚠ APPLY-ONCE, in one transaction: the creates are bare rather than
--   `create or replace`, so a second run fails loudly instead of silently
--   redefining. Section 1 refuses early with a sentence naming the rollback.
--   Roll back with supabase/rollbacks/0099_leads_report_v2_down.sql.
--
-- DEPLOY ORDER
--   Any. Nothing shipped calls these. See the header.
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
  foreach item in array array['leads', 'lead_sources', 'lead_source_reps', 'profiles']::text[] loop
    if to_regclass('public.' || item) is null then
      missing := array_append(missing, 'public.' || item);
    end if;
  end loop;

  foreach item in array array['supervises(uuid)', 'is_admin()', 'is_team_lead()', 'is_rep()']::text[] loop
    if to_regprocedure('public.' || item) is null then
      missing := array_append(missing, 'public.' || item);
    end if;
  end loop;

  -- 0081's Format columns are what the dynamic groups are built on. A database
  -- without them would apply this file happily - a `language plpgsql` body is
  -- not checked until it is called - and fail on the first click.
  foreach item in array array[
      'registration_date', 'verification_status', 'form_initiated',
      'application_id', 'counsellor_status', 'counsellor_name'
    ]::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = item
    ) then
      missing := array_append(missing, 'public.leads.' || item || ' [migration 0081]');
    end if;
  end loop;

  if array_length(missing, 1) > 0 then
    raise exception
      '0099 needs migrations 0078, 0081 and 0041 applied first. Missing: %',
      array_to_string(missing, ', ');
  end if;

  -- Apply-once. Each object named, so a PARTIAL application says which half.
  if to_regprocedure('public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)') is not null
     or to_regprocedure('public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)') is not null
     or to_regprocedure('public.lead_registration_date(text)') is not null
     or to_regclass('public.leads_counsellor_idx') is not null
     or to_regclass('public.leads_name_idx') is not null then
    raise exception
      '0099 is already applied, or partially applied. Run supabase/rollbacks/0099_leads_report_v2_down.sql first, then this file.';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 2. lead_registration_date() - the one place a Meritto date is parsed
--
-- ⚠ FIRST IN THE FILE BECAUSE THE THREE REPORT FUNCTIONS CALL IT. A
-- `language sql` body is parsed and its references resolved AT CREATION
-- (`check_function_bodies` is on by default), so a report function naming this
-- before it exists fails the transaction here rather than on a screen later.
--
-- ⚠ IT MIRRORS `parseLeadRangeDate()` IN src/lib/validation/lead-filters.ts,
-- INCLUDING THE REFUSALS, AND THE TWO MUST NOT DRIFT. That function is what the
-- current /leads screen filters by, in TypeScript, over rows it already holds;
-- this is the same rule in SQL so a report filtered in the database and a list
-- filtered in the browser cannot disagree about which leads fall in a month.
--
-- DAY-FIRST, `DD/MM/YYYY`, because that is what the client's report writes.
--
-- ⚠ NOT `to_date()`, AND THAT IS THE WHOLE REASON THIS IS A FUNCTION RATHER
-- THAN A CAST. `to_date('31/02/2026', 'DD/MM/YYYY')` silently returns
-- 2026-03-03 - it ROLLS an impossible date forward instead of refusing it - so
-- an unreadable cell would become a real date in the wrong month and land in
-- somebody's March total. The month-length check below is what refuses it.
--
-- IMMUTABLE, so it can be indexed later if a measurement ever asks for one. It
-- reads no table and no setting - a regex and arithmetic are the whole of it -
-- which is what makes that claim true rather than merely declared.
--
-- ⚠ NULL MEANS "CANNOT BE READ", AND SUCH A ROW IS EXCLUDED WHENEVER A BOUND IS
-- SET. That is a real, visible effect on a filtered total - the client's export
-- carries `#N/A` in this column on some rows - so the screen prints how many
-- rows a range dropped for being unreadable. Silently shrinking a filtered
-- total is how a report stops being trusted.
-- -----------------------------------------------------------------------------
create function public.lead_registration_date(p_raw text)
returns date
language sql
immutable
set search_path = ''
as $$
  with parts as (
    select btrim(coalesce(p_raw, '')) as raw
  ),
  split as (
    select
      case when p.raw ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$'
           then split_part(p.raw, '/', 1)::integer end as d,
      case when p.raw ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$'
           then split_part(p.raw, '/', 2)::integer end as m,
      case when p.raw ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$'
           then split_part(p.raw, '/', 3)::integer end as y
      from parts p
  )
  select case
    when s.d is null or s.m is null or s.y is null then null
    when s.m < 1 or s.m > 12 or s.d < 1 then null
    -- The month-length check. This is the half `to_date()` gets wrong: it would
    -- turn 31/02/2026 into 2026-03-03 rather than saying it is not a date.
    when s.d > extract(
      day from (
        make_date(s.y, s.m, 1) + interval '1 month' - interval '1 day'
      )
    )::integer then null
    else make_date(s.y, s.m, s.d)
  end
    from split s;
$$;

comment on function public.lead_registration_date(text) is
  'leads.registration_date (TEXT, DD/MM/YYYY as the client''s report writes it) '
  'as a date, or NULL when it cannot be read. Mirrors parseLeadRangeDate() in '
  'src/lib/validation/lead-filters.ts including its refusals, so the database '
  'and the browser agree about which leads fall in a month. NOT to_date(): that '
  'rolls 31/02 forward into March instead of refusing it.';


-- -----------------------------------------------------------------------------
-- 3. The two indexes
--
-- ⚠ EVERY INDEX ON `leads` IS AN UPLOAD COST, AND THAT IS THE ONLY REASON THERE
-- ARE TWO AND NOT SIX. `replace_leads()` (0078, rewritten by 0097 section 4)
-- DELETES the whole table and re-inserts it on every import, so each index here
-- is rebuilt over ~80,000 rows inside the transaction the API gateway is already
-- timing at ~60s.
--
-- MEASURED, rather than guessed. An 80,000-row insert into `public.leads`,
-- rolled back, steady state over three runs on one local box:
--
--   leads_pkey + leads_source_idx only (the 0098 baseline)   ~0.78 - 0.90 s
--   plus these two                                           ~0.97 - 1.15 s
--
-- So the pair costs about +0.25s, or roughly +30% of the INSERT step. Against
-- the 2.4s end-to-end `replace_leads()` 0097 section 4 measured that is about
-- 10%, on a budget 0097 bought back 5.8x of. The absolute numbers are local I/O
-- and are not the client's; what travels is the RATIO and the method. Re-measure
-- before adding a third - a number nobody checks is how a stale line becomes a
-- wrong decision, which this repo has already been bitten by over the Worker
-- bundle size.
--
--   leads_counsellor_idx  (source_name, btrim(coalesce(counsellor_status,''))) -
--     the drill-down's own predicate, in its own order. A cell is clicked as
--     "this source, this counsellor status", which is a prefix-then-equality
--     lookup rather than two independent filters, so the composite answers it
--     with one index scan where `leads_source_idx` (0078) answers it with a
--     scan plus a filter over every lead of that source.
--
--     ⚠ ON THE EXPRESSION AND NOT ON THE BARE COLUMN, AND THAT IS THE WHOLE
--     DIFFERENCE. `lead_rows()` compares `btrim(coalesce(counsellor_status,''))`
--     - it has to, because that is the key the grid's map is built on and the
--     two must match exactly - and an index on the plain column CANNOT serve an
--     expression predicate. Measured at 80,000 leads over seven sources:
--
--       bare column      70.6 ms, 18,285 heap blocks, 10,286 rows removed by
--                        filter. The index was used for `source_name` ALONE and
--                        the status was re-checked on every row of that source.
--       the expression    1.5 ms,  1,143 heap blocks, 0 rows removed.
--
--     Both `btrim(text)` and `COALESCE` are immutable, which is what makes the
--     expression indexable at all. The index and `lead_rows()`' predicate are
--     therefore one expression written twice, and section 8j asserts the
--     index's half still matches.
--
--   leads_name_idx  (name nulls last, id) - the drill-down's ORDER BY, exactly.
--     `lead_rows()` is SERVER-paginated, so the sort runs on every page and a
--     sort that cannot be satisfied from an index is a full sort of the matched
--     set per page. `nulls last` is in the index because it is in the query: a
--     btree storing nulls first cannot serve `order by name nulls last` without
--     re-sorting, and the nulls are real - `name` is a column the parser
--     requires and a cell it does not.
--
-- NOT created: an index per filterable column. Nine of them would roughly
-- double the import's index cost to serve filters a report applies once per
-- page load against a table small enough to scan, and the aggregates below are
-- seq-scan-and-hash by design - see the fan-out rule in the header. If a filter
-- ever becomes slow, measure first and add ONE.
-- -----------------------------------------------------------------------------
create index leads_counsellor_idx
  on public.leads (source_name, (btrim(coalesce(counsellor_status, ''))));

comment on index public.leads_counsellor_idx is
  'For lead_rows(): a drill-down cell is (source, counsellor status), which is '
  'one composite lookup rather than two filters. ON THE EXPRESSION, not the '
  'bare column, because lead_rows() compares btrim(coalesce(...)) to match the '
  'grid''s own map key - and an index on the plain column cannot serve an '
  'expression predicate (measured: 70.6ms and 18,285 heap blocks against 1.5ms '
  'and 1,143). Every index here is paid for on every upload - replace_leads() '
  're-inserts the whole table - so measure before adding a third. See migration '
  '0099 section 3.';

create index leads_name_idx
  on public.leads (name nulls last, id);

comment on index public.leads_name_idx is
  'For lead_rows()'' ORDER BY, which runs on every SERVER-paginated page. '
  '`nulls last` matches the query because a btree storing nulls first cannot '
  'serve it without re-sorting, and the nulls are real.';


-- -----------------------------------------------------------------------------
-- 4. leads_report_v2() - the grid
--
-- ONE ROW PER (rep, source). Fixed counts as integers; Counsellor Status and
-- Form Initiated as jsonb MAPS of {value: count}.
--
-- ⚠ WHY THE DYNAMIC GROUPS ARE jsonb AND NOT COLUMNS. `counsellor_status` holds
-- 25+ values in the client's export and their report author adds to them. A
-- column per value would mean a migration per value, and the day one arrives
-- without it the screen is silently short a column. A map lets the UI build the
-- column set from the UNION of keys across ALL rows, so a new value becomes a
-- column by appearing in the data - which is the whole requirement.
--
-- ⚠ THE KEY IS THE RAW, TRIMMED VALUE, AND A BLANK ONE IS A SENTINEL. The UI
-- clicks a column through to `lead_rows()`, which matches on equality - so a
-- folded or prettified key would match nothing. `(not set)` stands in for null
-- and for blank, and the UI passes `p_value_null => true` for that column
-- rather than passing the sentinel as a value. Section 7 asserts the sentinel's
-- spelling is the same in both functions, because two copies of a magic string
-- is exactly how a column stops opening.
--
-- ⚠ AND THE SENTINEL IS NOT COLLISION-PROOF, WHICH IS WHY THE FLAG EXISTS. A
-- counsellor status literally spelled "(not set)" would share a column with the
-- blanks. The flag is what keeps the DRILL-DOWN correct either way: the column
-- opens on `p_value_null`, which asks the predicate, not the label.
--
-- ⚠ VERIFICATION IS FIVE DISJOINT COUNTS AND "TOTAL VERIFIED" IS NOT ONE OF
-- THEM. The client's own rule (BR-06, quoted in full in 0098) derives that
-- column from an Email flag and a Mobile flag and its truth table is
-- exhaustive: BOTH / EMAIL / MOBILE / NOT VERIFIED, no overlap. So the five
-- buckets here - those four plus "not set", for a blank cell - PARTITION the
-- leads, and mobile + email + both + not_verified + not_set = total exactly.
-- Total Verified is mobile + email + both, DERIVED in the shaping layer and
-- never returned as a sixth count: a count of its own would be a second place
-- for the same question to be asked and the only way for the tiles to stop
-- reconciling with the rows.
--
-- `upper(btrim(...))` folds the comparison, as 0098 does, for the same reason.
-- -----------------------------------------------------------------------------
create function public.leads_report_v2(
  /*
   * ⚠ EVERY FILTER PARAMETER IS HERE FROM THE START, EVEN THOUGH PASS 1 PASSES
   * NONE OF THEM, AND THAT IS NOT PREMATURE. `create or replace function`
   * cannot ADD a parameter - it creates a second OVERLOAD, and PostgREST then
   * answers PGRST203 ("could not choose the best candidate function") on every
   * call until one is dropped. Adding them later therefore means a drop and a
   * create, which takes the function's grants with it and is deploy-coupled.
   * Declaring them now, defaulted, costs one line each and makes the filter
   * pass a code change with no migration at all.
   *
   * ⚠ TYPED ARRAYS RATHER THAN ONE jsonb BAG. A bag would be shorter and would
   * accept a misspelled key in silence - a filter that quietly does nothing,
   * which is the class of bug this module has been bitten by twice (0082's
   * `ilike 'Verified'`, 0095's missing aliases). A named `text[]` parameter is
   * type-checked by Postgres, named in section 7's proof block, and a typo is
   * PGRST202 on the first call rather than a wrong figure for months.
   *
   * ⚠ NULL AND AN EMPTY ARRAY BOTH MEAN "NO FILTER". `x = any('{}')` is false,
   * so an empty array left to mean itself would match nothing and blank the
   * report - the same trap 0094's `p_reps` documents. Both are tested for, on
   * every one of the nine.
   */
  p_sources            text[] default null,
  p_programs           text[] default null,
  p_verification       text[] default null,
  p_form_initiated     text[] default null,
  p_payment            text[] default null,
  p_cities             text[] default null,
  p_states             text[] default null,
  p_counsellor_status  text[] default null,
  p_counsellor_name    text[] default null,
  /*
   * The registration-date range, day-first, parsed by
   * `public.lead_registration_date()` - see section 2 for why that is a
   * function and not a cast, and for what a cell it cannot read does to a
   * filtered total.
   */
  p_from               date default null,
  p_to                 date default null
)
returns table (
  rep_id      uuid,
  rep_name    text,
  source_name text,

  /** Leads of this source. Within one rep, sources are disjoint - see header. */
  total integer,

  /* The payment split, 0079's two literals unchanged. The remainder ("other")
     is DERIVED in shaping, never a third count: the database counts what the
     client named and `total`, so the arithmetic is on figures that already
     reconcile. */
  approved integer,
  pending  integer,

  /* Verification: five DISJOINT buckets that partition `total`. Total Verified
     is derived from the first three - see the section header. */
  mobile_verified      integer,
  email_verified       integer,
  both_verified        integer,
  not_verified         integer,
  verification_not_set integer,

  /** {counsellor status: count}. Keys raw and trimmed; blank is `(not set)`. */
  counsellor_statuses jsonb,
  /** {form initiated: count}. Same key rule, for the same reason. */
  form_initiations jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  /*
   * 4a. WHO AND WHAT IS IN SCOPE. ~572 rows, and the ONLY place `supervises()`
   * is called - once per mapping row, never once per lead.
   */
  scope as materialized (
    select m.source_name,
           m.rep_id,
           p.name as rep_name
      from public.lead_source_reps m
      join public.profiles p
        on p.id = m.rep_id
      join public.lead_sources s
        on s.name = m.source_name
     -- Retired sources reach no rep (0095 section A), so they are in nobody's
     -- report either. See the header.
     where s.is_active
       -- ⚠ THE ONLY SCOPING RULE IN THIS FUNCTION. DEFINER bypasses RLS, so
       -- removing this line turns a supervisor's report into a company-wide one
       -- for anybody holding a session. Section 7 asserts it is still here.
       and public.supervises(m.rep_id)
       and not public.is_rep()
       -- The Source filter. Applied HERE rather than against `leads`, so a
       -- filtered report drops the whole rep-source row instead of showing it
       -- at zero.
       and (p_sources is null or cardinality(p_sources) = 0
            or m.source_name = any(p_sources))
  ),

  /*
   * 4b. THE LEADS, FILTERED, ONCE. One pass over `leads`, narrowed to the
   * sources anybody in scope works. The semi-join is a hash probe per lead
   * against a few hundred keys - no function call, no second table's RLS, no
   * correlated subquery. See the fan-out rule in the header.
   */
  in_scope as materialized (
    select l.id,
           l.source_name,
           l.payment_status,
           l.verification_status,
           l.counsellor_status,
           l.form_initiated
      from public.leads l
     where l.source_name is not null
       and exists (select 1 from scope sc where sc.source_name = l.source_name)
       and (p_programs is null or cardinality(p_programs) = 0
            or btrim(coalesce(l.programs, '')) = any(p_programs))
       and (p_verification is null or cardinality(p_verification) = 0
            or btrim(coalesce(l.verification_status, '')) = any(p_verification))
       and (p_form_initiated is null or cardinality(p_form_initiated) = 0
            or btrim(coalesce(l.form_initiated, '')) = any(p_form_initiated))
       and (p_payment is null or cardinality(p_payment) = 0
            or btrim(coalesce(l.payment_status, '')) = any(p_payment))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(l.city, '')) = any(p_cities))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(l.state, '')) = any(p_states))
       and (p_counsellor_status is null or cardinality(p_counsellor_status) = 0
            or btrim(coalesce(l.counsellor_status, '')) = any(p_counsellor_status))
       and (p_counsellor_name is null or cardinality(p_counsellor_name) = 0
            or btrim(coalesce(l.counsellor_name, '')) = any(p_counsellor_name))
       and (p_from is null
            or public.lead_registration_date(l.registration_date) >= p_from)
       and (p_to is null
            or public.lead_registration_date(l.registration_date) <= p_to)
  ),

  /* 4c. The fixed counts, per source. ~500 rows out of ~80,000 in. */
  fixed as (
    select i.source_name,
           count(*)::integer as total,
           count(*) filter (
             where i.payment_status ilike any (array['Payment Approved', 'Approved'])
           )::integer as approved,
           count(*) filter (
             where i.payment_status ilike any (array['Payment Pending', 'Pending'])
           )::integer as pending,
           count(*) filter (
             where upper(btrim(i.verification_status)) = 'MOBILE VERIFIED'
           )::integer as mobile_verified,
           count(*) filter (
             where upper(btrim(i.verification_status)) = 'EMAIL VERIFIED'
           )::integer as email_verified,
           count(*) filter (
             where upper(btrim(i.verification_status)) = 'BOTH VERIFIED'
           )::integer as both_verified,
           count(*) filter (
             where upper(btrim(i.verification_status)) = 'NOT VERIFIED'
           )::integer as not_verified,
           /*
            * ⚠ THE FIFTH BUCKET IS A REMAINDER AND IS WRITTEN AS ONE. "Not set"
            * is everything the four named values do not claim - a blank cell, a
            * null, and a fifth state their report author invents - so writing
            * it as `is null or btrim = ''` would leave an unrecognised value in
            * NO bucket and the five would stop adding up to `total`. Written
            * this way they partition, always, whatever arrives in the column.
            */
           count(*) filter (
             where coalesce(upper(btrim(i.verification_status)), '') not in (
               'MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED', 'NOT VERIFIED'
             )
           )::integer as verification_not_set
      from in_scope i
     group by i.source_name
  ),

  /*
   * 4d. THE TWO STACKED AGGREGATES. Group by (source, value) first, then roll
   * the groups into one map per source with `jsonb_object_agg`.
   *
   * ⚠ IT IS TWO STEPS BECAUSE `jsonb_object_agg` NEEDS ONE ROW PER KEY. One
   * step - a `jsonb_object_agg(value, 1)` over the leads themselves - would
   * raise 22023 on the second lead carrying the same status, because the key
   * repeats. The inner `group by` is what makes each key appear exactly once.
   */
  counsellor_pairs as (
    select i.source_name,
           coalesce(nullif(btrim(i.counsellor_status), ''), '(not set)') as k,
           count(*)::integer as n
      from in_scope i
     group by i.source_name, 2
  ),
  counsellor as (
    select cp.source_name, jsonb_object_agg(cp.k, cp.n) as m
      from counsellor_pairs cp
     group by cp.source_name
  ),
  form_pairs as (
    select i.source_name,
           coalesce(nullif(btrim(i.form_initiated), ''), '(not set)') as k,
           count(*)::integer as n
      from in_scope i
     group by i.source_name, 2
  ),
  form as (
    select fp.source_name, jsonb_object_agg(fp.k, fp.n) as m
      from form_pairs fp
     group by fp.source_name
  )

  /*
   * 4e. FAN OUT. The aggregate is joined TO the mapping and not the other way
   * round, and the join is LEFT for 0079's reason: a source mapped to a rep
   * with no leads in the current snapshot is a real row - "you have this source
   * and this import brought you nothing" - and an inner join would make it
   * vanish, indistinguishable from a mapping nobody made.
   *
   * Which is why every count is `coalesce(..., 0)` and both maps
   * `coalesce(..., '{}')`: a non-matching LEFT JOIN carries nulls, and a null
   * where the UI expects an integer renders as `NaN`.
   */
  select sc.rep_id,
         sc.rep_name,
         sc.source_name,
         coalesce(f.total, 0),
         coalesce(f.approved, 0),
         coalesce(f.pending, 0),
         coalesce(f.mobile_verified, 0),
         coalesce(f.email_verified, 0),
         coalesce(f.both_verified, 0),
         coalesce(f.not_verified, 0),
         coalesce(f.verification_not_set, 0),
         coalesce(c.m, '{}'::jsonb),
         coalesce(fi.m, '{}'::jsonb)
    from scope sc
    left join fixed      f  on f.source_name  = sc.source_name
    left join counsellor c  on c.source_name  = sc.source_name
    left join form       fi on fi.source_name = sc.source_name
   -- ⚠ A TOTAL ORDER OVER THE GROUPING KEY, BECAUSE THE CLIENT READS THIS BY
   -- `.range()`. A paged read of an unordered set assembles duplicates and
   -- holes; `(rep_name, rep_id, source_name)` is unique in `scope`, so
   -- consecutive windows cannot overlap or skip. `rep_id` is in there for the
   -- two reps who share a name.
   order by sc.rep_name nulls last, sc.rep_id, sc.source_name;
$$;

comment on function public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) is
  'The leads grid: one row per (rep, source), with the fixed counts and two '
  'DYNAMIC jsonb maps (counsellor status, form initiated) whose keys the UI '
  'turns into columns. COUNTS ONLY - no lead name, email or mobile exists in '
  'the shape. SECURITY DEFINER because a supervisor matches no row of '
  'public.leads; supervises(m.rep_id) and not is_rep() are the whole of the '
  'scoping. Aggregates by SOURCE then fans out to reps, so supervises() is '
  'called once per mapping row and never once per lead - see migration 0099. '
  'Retired sources excluded. A rep''s subtotal is a SUM; the grand total is '
  'count(distinct id) and comes from leads_report_summary().';


-- -----------------------------------------------------------------------------
-- 5. leads_report_summary() - the tiles, the signal, and the option universe
--
-- ONE ROW. Everything on it is either a DISTINCT-lead figure or a fact about
-- what the snapshot can answer.
--
-- ⚠ WHY A SECOND FUNCTION AND NOT A SUMMARY ROW IN THE FIRST. The grid's rows
-- are per (rep, source) and the tiles are per LEAD, so they are two different
-- aggregates over the same filtered set; a sentinel row inside a paged result
-- would arrive on whichever page the order put it on and could be cut off by
-- PostgREST's 1,000-row cap entirely.
--
-- ⚠ AND THE FILTER OPTIONS RIDE HERE, UNFILTERED, WHICH IS THE ONE PLACE THE
-- CALLER'S FILTERS DO NOT APPLY. Deliberate, and the only shape that leaves a
-- multi-select usable: options computed over the FILTERED rows collapse to the
-- value already chosen, so a reader who picks one programme could never pick a
-- second. They are therefore computed over the in-scope snapshot with the
-- caller's filters IGNORED - the same rows, the same scoping, no narrowing.
-- `in_scope_all` and `scope_all` are separate CTEs from `in_scope` and `scope`
-- for exactly that reason, and section 7 asserts all four are still here.
--
-- They come from here rather than from `lead_program_names()` (0095 section E)
-- because that function is SECURITY INVOKER over `public.leads`, whose select
-- policy is a bare `is_admin()` - so it returns an EMPTY LIST to a team lead,
-- and an empty Programme picker is indistinguishable from a snapshot with no
-- programmes in it.
-- -----------------------------------------------------------------------------
create function public.leads_report_summary(
  p_sources            text[] default null,
  p_programs           text[] default null,
  p_verification       text[] default null,
  p_form_initiated     text[] default null,
  p_payment            text[] default null,
  p_cities             text[] default null,
  p_states             text[] default null,
  p_counsellor_status  text[] default null,
  p_counsellor_name    text[] default null,
  p_from               date default null,
  p_to                 date default null
)
returns table (
  /* 1. The headline. count(distinct l.id) - see the file header for why this is
        smaller than the rep cards added up, and `multi_rep_leads` below for the
        figure that explains the gap. */
  total_leads integer,

  /* 2-3. The payment split. The remainder is derived in shaping. */
  approved integer,
  pending  integer,

  /* 4-8. The five verification buckets, partitioning `total_leads`. Total
          Verified is mobile + email + both, DERIVED in shaping. */
  mobile_verified      integer,
  email_verified       integer,
  both_verified        integer,
  not_verified         integer,
  verification_not_set integer,

  /* 9-10. ⚠ THE COUNT AND WHETHER IT MEANS ANYTHING. `admission_available` is
           false when not one in-scope lead carries a non-blank
           `admission_status`, which is the state of every row of the client's
           14-column export - their report has no such column. The screen reads
           the BOOLEAN and prints "Data Not Available" rather than `0`, because
           a zero that means "no data" and a zero that means "nobody was
           admitted" are indistinguishable on a tile. The day the column
           arrives this turns true and the tile becomes a figure with no code
           change at all. */
  admission           integer,
  admission_available boolean,

  /* 11-12. The shape of the report itself. */
  reps    integer,
  sources integer,

  /* 13. ⚠ WHY THE TILES ARE SMALLER THAN THE CARDS. How many in-scope leads sit
         on a source worked by MORE THAN ONE supervised rep - so a reader who
         adds the rep cards up and gets a bigger number has a sentence
         explaining it, instead of two figures and no way to tell which is
         wrong. */
  multi_rep_leads integer,

  /* 14. The filter OPTION universe, UNFILTERED - see the section header. One
         jsonb object, one array per filter key, spelled as the UI's own keys so
         the shaping layer is a lookup and not a translation. */
  filter_options jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  scope as materialized (
    select m.source_name, m.rep_id
      from public.lead_source_reps m
      join public.profiles p
        on p.id = m.rep_id
      join public.lead_sources s
        on s.name = m.source_name
     where s.is_active
       -- Section 4's single scoping rule, again. See that header.
       and public.supervises(m.rep_id)
       and not public.is_rep()
       and (p_sources is null or cardinality(p_sources) = 0
            or m.source_name = any(p_sources))
  ),

  /*
   * ⚠ THE SOURCES IN SCOPE REGARDLESS OF THE SOURCE FILTER. `filter_options`
   * must offer every source the caller may read, or picking one source would
   * empty the Source picker and strand them there. So the option universe is
   * built over THIS, and every figure over `scope` above.
   */
  scope_all as materialized (
    select m.source_name, m.rep_id
      from public.lead_source_reps m
      join public.profiles p
        on p.id = m.rep_id
      join public.lead_sources s
        on s.name = m.source_name
     where s.is_active
       and public.supervises(m.rep_id)
       and not public.is_rep()
  ),

  /* The filtered leads - the same predicates as section 4b, which section 7
     pins by comparing the two bodies. */
  in_scope as materialized (
    select l.id, l.source_name, l.payment_status, l.verification_status,
           l.admission_status
      from public.leads l
     where l.source_name is not null
       and exists (select 1 from scope sc where sc.source_name = l.source_name)
       and (p_programs is null or cardinality(p_programs) = 0
            or btrim(coalesce(l.programs, '')) = any(p_programs))
       and (p_verification is null or cardinality(p_verification) = 0
            or btrim(coalesce(l.verification_status, '')) = any(p_verification))
       and (p_form_initiated is null or cardinality(p_form_initiated) = 0
            or btrim(coalesce(l.form_initiated, '')) = any(p_form_initiated))
       and (p_payment is null or cardinality(p_payment) = 0
            or btrim(coalesce(l.payment_status, '')) = any(p_payment))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(l.city, '')) = any(p_cities))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(l.state, '')) = any(p_states))
       and (p_counsellor_status is null or cardinality(p_counsellor_status) = 0
            or btrim(coalesce(l.counsellor_status, '')) = any(p_counsellor_status))
       and (p_counsellor_name is null or cardinality(p_counsellor_name) = 0
            or btrim(coalesce(l.counsellor_name, '')) = any(p_counsellor_name))
       and (p_from is null
            or public.lead_registration_date(l.registration_date) >= p_from)
       and (p_to is null
            or public.lead_registration_date(l.registration_date) <= p_to)
  ),

  /* The option universe's rows: in scope, NO user filter. See the header. */
  in_scope_all as materialized (
    select l.programs, l.verification_status, l.form_initiated, l.payment_status,
           l.city, l.state, l.counsellor_status, l.counsellor_name
      from public.leads l
     where l.source_name is not null
       and exists (select 1 from scope_all sa where sa.source_name = l.source_name)
  ),

  /* How many supervised reps work each in-scope source. More than one is what
     makes the rep cards add up to more than the headline. */
  reps_per_source as (
    select sc.source_name, count(*)::integer as n
      from scope sc
     group by sc.source_name
  ),

  figures as (
    select
      count(distinct i.id)::integer as total_leads,
      count(distinct i.id) filter (
        where i.payment_status ilike any (array['Payment Approved', 'Approved'])
      )::integer as approved,
      count(distinct i.id) filter (
        where i.payment_status ilike any (array['Payment Pending', 'Pending'])
      )::integer as pending,
      count(distinct i.id) filter (
        where upper(btrim(i.verification_status)) = 'MOBILE VERIFIED'
      )::integer as mobile_verified,
      count(distinct i.id) filter (
        where upper(btrim(i.verification_status)) = 'EMAIL VERIFIED'
      )::integer as email_verified,
      count(distinct i.id) filter (
        where upper(btrim(i.verification_status)) = 'BOTH VERIFIED'
      )::integer as both_verified,
      count(distinct i.id) filter (
        where upper(btrim(i.verification_status)) = 'NOT VERIFIED'
      )::integer as not_verified,
      count(distinct i.id) filter (
        where coalesce(upper(btrim(i.verification_status)), '') not in (
          'MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED', 'NOT VERIFIED'
        )
      )::integer as verification_not_set,
      /*
       * 0082's literal, unchanged and still reading 0 against the client's
       * data. See `admission_available` beside it: this file does not try to
       * make a column with no data behind it produce a figure.
       */
      count(distinct i.id) filter (
        where i.admission_status ilike 'Admitted'
      )::integer as admission,
      /*
       * ⚠ "IS THERE ANYTHING IN THE COLUMN AT ALL", NOT "IS THE COUNT > 0". A
       * snapshot where the column IS populated and nobody happens to be
       * admitted is a true 0 and must render as 0, not as "Data Not Available".
       */
      bool_or(nullif(btrim(coalesce(i.admission_status, '')), '') is not null)
        as admission_available
      from in_scope i
  )

  select
    coalesce(fg.total_leads, 0),
    coalesce(fg.approved, 0),
    coalesce(fg.pending, 0),
    coalesce(fg.mobile_verified, 0),
    coalesce(fg.email_verified, 0),
    coalesce(fg.both_verified, 0),
    coalesce(fg.not_verified, 0),
    coalesce(fg.verification_not_set, 0),
    coalesce(fg.admission, 0),
    -- `bool_or` over no rows is null, which a truthy check in TypeScript would
    -- read as "available". An empty report has nothing to show either way, and
    -- false is the honest answer.
    coalesce(fg.admission_available, false),
    (select count(distinct sc.rep_id)::integer from scope sc),
    (select count(distinct sc.source_name)::integer from scope sc),
    (select count(distinct i.id)::integer
       from in_scope i
       join reps_per_source r on r.source_name = i.source_name
      where r.n > 1),
    /*
     * ⚠ THE KEYS ARE THE UI's OWN FILTER KEYS, SPELLED HERE. The filter bar and
     * its URL reader look these up by name, so a rename on either side is a
     * silently empty picker - which is why section 7 asserts every one of them
     * is still in this body. `source` first because it is the one list built
     * from the MAPPING rather than from the leads: a source mapped to a rep
     * with no leads in this snapshot is still a source they may filter to.
     */
    jsonb_build_object(
      'source', (select coalesce(jsonb_agg(distinct sa.source_name), '[]'::jsonb)
                   from scope_all sa),
      'program', (select coalesce(jsonb_agg(distinct btrim(a.programs)), '[]'::jsonb)
                    from in_scope_all a where nullif(btrim(a.programs), '') is not null),
      'verification', (select coalesce(jsonb_agg(distinct btrim(a.verification_status)), '[]'::jsonb)
                         from in_scope_all a where nullif(btrim(a.verification_status), '') is not null),
      'formInitiated', (select coalesce(jsonb_agg(distinct btrim(a.form_initiated)), '[]'::jsonb)
                          from in_scope_all a where nullif(btrim(a.form_initiated), '') is not null),
      'payment', (select coalesce(jsonb_agg(distinct btrim(a.payment_status)), '[]'::jsonb)
                    from in_scope_all a where nullif(btrim(a.payment_status), '') is not null),
      'city', (select coalesce(jsonb_agg(distinct btrim(a.city)), '[]'::jsonb)
                 from in_scope_all a where nullif(btrim(a.city), '') is not null),
      'state', (select coalesce(jsonb_agg(distinct btrim(a.state)), '[]'::jsonb)
                  from in_scope_all a where nullif(btrim(a.state), '') is not null),
      'counsellorStatus', (select coalesce(jsonb_agg(distinct btrim(a.counsellor_status)), '[]'::jsonb)
                             from in_scope_all a where nullif(btrim(a.counsellor_status), '') is not null),
      'counsellorName', (select coalesce(jsonb_agg(distinct btrim(a.counsellor_name)), '[]'::jsonb)
                           from in_scope_all a where nullif(btrim(a.counsellor_name), '') is not null)
    )
    from figures fg;
$$;

comment on function public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) is
  'ONE ROW: the leads report''s distinct-lead figures, the Admissions '
  'Data-Not-Available signal, the "counted under more than one rep" '
  'explanation, and the filter OPTION universe. Every figure is '
  'count(distinct l.id), so the headline is smaller than the rep cards summed '
  'and multi_rep_leads says by how many leads. filter_options deliberately '
  'IGNORES the caller''s filters - options narrowed to what is already chosen '
  'make a multi-select unusable. COUNTS ONLY, SECURITY DEFINER, scoped through '
  'supervises() and not is_rep(). See migration 0099.';


-- -----------------------------------------------------------------------------
-- 6. lead_rows() - the drill-down behind one clicked number
--
-- ⚠ SERVER-PAGINATED, AND THAT IS THE DIFFERENCE FROM EVERY OTHER DRILL-DOWN IN
-- THIS APP. `FieldActivityPanel` pages in memory with `auditWindow()` because
-- one clicked cell is a few hundred visits. A cell here is a (rep, source,
-- counsellor status) intersection of an 80,000-row snapshot, and the client's
-- largest single source carries five figures on its own - so the same shape
-- would fetch 10,000+ contact rows into a browser to render 25 of them, and
-- PostgREST would silently cut it at 1,000 anyway. `p_limit` / `p_offset` are
-- the window and `total_count` is how the panel knows there is more.
--
-- ⚠ `total_count` IS ON EVERY ROW AND IS THE SAME NUMBER ON ALL OF THEM. A
-- window function over the whole matched set, so one page tells the panel the
-- size of the set it is a page of. A separate counting function would be a
-- second query whose predicate could drift from this one's, which is the one
-- failure a drill-down must not have: the panel checks this against the figure
-- that was clicked and SAYS SO when they disagree.
--
-- ⚠ THE MASK IS APPLIED IN SQL, TWICE OVER, AND SEARCH READS THE MASKED FORM
--
--   `l.masked` is the per-upload, per-source flag `replace_leads()` resolves,
--   and it nulls email and mobile exactly as `my_leads()` does.
--
--   ⚠ AND SO DOES `not v_admin`. CLAUDE.md's standing rule for this module is
--   "see WHO works a source, see FIGURES only for the people you supervise, see
--   a phone number NEVER" - 0079's header states it as the whole reason a team
--   lead may read this report at all. A drill-down that handed a supervisor 480
--   mobile numbers would reverse that rule in passing, in a pass whose subject
--   is analytics. So a non-admin gets the rows, the stage fields and the names,
--   and never the two contact columns. ⚠ IF THE CLIENT WANTS A TEAM LEAD TO SEE
--   CONTACT DETAIL, `v_admin` IS THE ONE THING TO TAKE OUT OF THESE THREE
--   EXPRESSIONS - it is deliberately one named boolean rather than an inlined
--   `is_admin()` call, so reversing it is a decision somebody makes on purpose
--   rather than a line nobody can find.
--
--   THE SEARCH RUNS AGAINST THE MASKED EXPRESSIONS. Searching the raw column
--   would make a masked row findable BY the value it is hiding - type the
--   number, get the lead, read the name beside the blank - which is a
--   disclosure oracle wearing a search box. So the predicate repeats the same
--   `case` expression rather than reading `l.email`.
--
-- ⚠ IT RAISES RATHER THAN RELYING ON RLS, FOR TWO CASES
--
--   A REP. `leads_select` is `is_admin()`, so a rep reads nothing from the
--   table - but this is DEFINER, so that policy is not in the way. An empty
--   list would look like a source with no leads; an exception says what
--   happened.
--
--   AN UNSUPERVISED `p_rep`. This takes a rep id from the CALLER. Without the
--   check a team lead could read another team's leads by guessing a uuid -
--   `scope` would narrow it, so the answer would be empty rather than wrong,
--   but a function whose correctness depends on a CTE nobody reads is one edit
--   away from being a leak. The same arrangement, and the same argument,
--   `field_activity_detail()` (0094) makes.
--
--   `p_source` IS NOT CHECKED THE SAME WAY, and that is not an omission: a
--   source is not a person, `scope` admits only the sources the caller's own
--   reps work, and a stale URL naming a source since re-mapped is honestly
--   answered with an empty panel rather than an error page.
-- -----------------------------------------------------------------------------
create function public.lead_rows(
  /** The clicked rep. Null admits every rep the caller supervises - a total. */
  p_rep uuid default null,
  /** The clicked source. Null means every source of that rep. */
  p_source text default null,
  /*
   * WHICH NUMBER WAS CLICKED, as a BUCKET NAME and not a column name.
   *
   * ⚠ THAT DISTINCTION IS THE WHOLE POINT. "Approved" is
   * `payment_status ilike 'Payment Approved'` and "Verified (mobile)" is
   * `upper(btrim(verification_status)) = 'MOBILE VERIFIED'` - predicates, not
   * values. Taking a column and a value from the caller would mean the UI
   * holding a second copy of each predicate, and the day one is edited the
   * panel lists a different set from the figure it opened. A bucket name
   * resolves to the predicate HERE, beside the count that uses it.
   *
   *   null                   every lead in scope (a Total cell)
   *   payment_approved       ) the payment split, and its remainder
   *   payment_pending        )
   *   payment_other          )
   *   verified_mobile        ) the five verification buckets
   *   verified_email         )
   *   verified_both          )
   *   verified_not           )
   *   verification_not_set   )
   *   counsellor_status      ) the DYNAMIC groups: p_value carries the raw
   *   form_initiated         ) key, or p_value_null asks for the blanks
   */
  p_field text default null,
  /** The raw, trimmed value for a dynamic group. Ignored for a bucket. */
  p_value text default null,
  /*
   * ⚠ THE BLANK COLUMN OPENS ON THIS FLAG AND NEVER ON THE SENTINEL. Section
   * 4's maps key a blank cell as `(not set)`; passing that string here as a
   * value would match a counsellor status literally spelled that way, and
   * nothing else. The flag asks the PREDICATE instead, so a column and its
   * panel agree whatever the data contains.
   */
  p_value_null boolean default false,
  /** Free text over name, application id, city, counsellor, and the MASKED pair. */
  p_q text default null,
  p_limit integer default 50,
  p_offset integer default 0,

  -- The report's own filters, so a panel opened under a filter lists the rows
  -- that filter counted. Identical names, types and defaults to sections 4 and 5.
  p_sources            text[] default null,
  p_programs           text[] default null,
  p_verification       text[] default null,
  p_form_initiated     text[] default null,
  p_payment            text[] default null,
  p_cities             text[] default null,
  p_states             text[] default null,
  p_counsellor_status  text[] default null,
  p_counsellor_name    text[] default null,
  p_from               date default null,
  p_to                 date default null
)
returns table (
  id                  uuid,
  name                text,
  /** NULL when the row was masked for this upload, OR the caller is not an admin. */
  email               text,
  mobile              text,
  city                text,
  state               text,
  source_name         text,
  programs            text,
  payment_status      text,
  verification_status text,
  form_initiated      text,
  counsellor_status   text,
  counsellor_name     text,
  registration_date   text,
  application_id      text,
  admission_status    text,
  /** Whether THIS ROW was masked, so the panel can say so rather than show a gap. */
  masked              boolean,
  /** The size of the whole matched set, repeated on every row. See the header. */
  total_count         bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  -- Clamped, not trusted. A forged `p_limit` of 100,000 would be a
  -- memory-exhaustion request wearing a page size; 1 is the floor so a zero
  -- cannot produce an empty page that reads as "no rows".
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_q      text    := nullif(btrim(coalesce(p_q, '')), '');
  /*
   * ⚠ RESOLVED ONCE, NOT ONCE PER ROW. `is_admin()` is SECURITY DEFINER and
   * reads `profiles`; calling it inside the select list would be one call per
   * lead - 80,000 of them - which is 0097's bug in its smallest form. A local
   * boolean is also what makes the mask reversible in one place (see header).
   */
  v_admin  boolean := public.is_admin();
begin
  /*
   * ⚠ THE GATE, STATED RATHER THAN INHERITED. DEFINER bypasses RLS, so neither
   * of these is defence in depth - each is the only thing standing there.
   */
  if public.is_rep() or not (v_admin or public.is_team_lead()) then
    raise exception 'Only an admin or team lead can open the leads report.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rep is not null and not public.supervises(p_rep) then
    raise exception 'Not permitted for this rep.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_field is not null and p_field not in (
       'payment_approved', 'payment_pending', 'payment_other',
       'verified_mobile', 'verified_email', 'verified_both', 'verified_not',
       'verification_not_set', 'counsellor_status', 'form_initiated'
     ) then
    -- Named rather than ignored. An unknown field left to fall through would
    -- return the UNFILTERED set under a narrow heading - a panel that disagrees
    -- with its own figure, which is the failure this drill-down exists to
    -- avoid.
    raise exception 'Unknown report field: %', p_field;
  end if;

  return query
  with
  scope as materialized (
    select m.source_name
      from public.lead_source_reps m
      join public.profiles p
        on p.id = m.rep_id
      join public.lead_sources s
        on s.name = m.source_name
     where s.is_active
       -- Section 4's single scoping rule, again, and for the same reason.
       and public.supervises(m.rep_id)
       -- The clicked rep. Null admits every rep the caller supervises, which
       -- is what a grand-total cell means.
       and (p_rep is null or m.rep_id = p_rep)
       and (p_sources is null or cardinality(p_sources) = 0
            or m.source_name = any(p_sources))
  ),
  matched as (
    select l.*
      from public.leads l
     where l.source_name is not null
       and exists (select 1 from scope sc where sc.source_name = l.source_name)
       and (p_source is null or l.source_name = p_source)

       -- Section 4b's filters, predicate for predicate.
       and (p_programs is null or cardinality(p_programs) = 0
            or btrim(coalesce(l.programs, '')) = any(p_programs))
       and (p_verification is null or cardinality(p_verification) = 0
            or btrim(coalesce(l.verification_status, '')) = any(p_verification))
       and (p_form_initiated is null or cardinality(p_form_initiated) = 0
            or btrim(coalesce(l.form_initiated, '')) = any(p_form_initiated))
       and (p_payment is null or cardinality(p_payment) = 0
            or btrim(coalesce(l.payment_status, '')) = any(p_payment))
       and (p_cities is null or cardinality(p_cities) = 0
            or btrim(coalesce(l.city, '')) = any(p_cities))
       and (p_states is null or cardinality(p_states) = 0
            or btrim(coalesce(l.state, '')) = any(p_states))
       and (p_counsellor_status is null or cardinality(p_counsellor_status) = 0
            or btrim(coalesce(l.counsellor_status, '')) = any(p_counsellor_status))
       and (p_counsellor_name is null or cardinality(p_counsellor_name) = 0
            or btrim(coalesce(l.counsellor_name, '')) = any(p_counsellor_name))
       and (p_from is null
            or public.lead_registration_date(l.registration_date) >= p_from)
       and (p_to is null
            or public.lead_registration_date(l.registration_date) <= p_to)

       /*
        * ⚠ THE CLICKED BUCKET, AND EACH PREDICATE IS THE COUNT'S OWN. Every
        * line here is a copy of a `filter (where ...)` from section 4c, and
        * section 7 asserts the literals still appear in both bodies. The day
        * they diverge the panel lists a different set from the number that
        * opened it, and nothing on screen would say which is right.
        */
       and (
         p_field is null
         or (p_field = 'payment_approved'
             and l.payment_status ilike any (array['Payment Approved', 'Approved']))
         or (p_field = 'payment_pending'
             and l.payment_status ilike any (array['Payment Pending', 'Pending']))
         -- The payment REMAINDER: everything the two literals do not claim,
         -- which is what the screen's "Other" column counts. `coalesce` because
         -- `null ilike x` is null, and `not null` is null, not true - so a lead
         -- with no payment status at all would fall out of every bucket.
         or (p_field = 'payment_other'
             and not coalesce(l.payment_status ilike any (array['Payment Approved', 'Approved']), false)
             and not coalesce(l.payment_status ilike any (array['Payment Pending', 'Pending']), false))
         or (p_field = 'verified_mobile'
             and upper(btrim(l.verification_status)) = 'MOBILE VERIFIED')
         or (p_field = 'verified_email'
             and upper(btrim(l.verification_status)) = 'EMAIL VERIFIED')
         or (p_field = 'verified_both'
             and upper(btrim(l.verification_status)) = 'BOTH VERIFIED')
         or (p_field = 'verified_not'
             and upper(btrim(l.verification_status)) = 'NOT VERIFIED')
         or (p_field = 'verification_not_set'
             and coalesce(upper(btrim(l.verification_status)), '') not in (
               'MOBILE VERIFIED', 'EMAIL VERIFIED', 'BOTH VERIFIED', 'NOT VERIFIED'
             ))
         /*
          * The dynamic groups. `p_value_null` is the blank column and `p_value`
          * the named one; neither falls back to the other, so a click carrying
          * neither matches NOTHING rather than everything. A null `p_value`
          * with the flag off is therefore an empty panel, which is the honest
          * answer to a malformed click.
          */
         or (p_field = 'counsellor_status'
             and (case when p_value_null
                       then nullif(btrim(coalesce(l.counsellor_status, '')), '') is null
                       else p_value is not null
                            and btrim(coalesce(l.counsellor_status, '')) = btrim(p_value)
                  end))
         or (p_field = 'form_initiated'
             and (case when p_value_null
                       then nullif(btrim(coalesce(l.form_initiated, '')), '') is null
                       else p_value is not null
                            and btrim(coalesce(l.form_initiated, '')) = btrim(p_value)
                  end))
       )

       /*
        * ⚠ THE SEARCH READS THE MASKED FORM OF THE CONTACT PAIR. See the
        * header: searching `l.email` directly would let a reader confirm a
        * hidden address by typing it, which is a disclosure oracle wearing a
        * search box. The other four fields are masked by nothing and are read
        * plain.
        */
       and (
         v_q is null
         or l.name ilike '%' || v_q || '%'
         or l.application_id ilike '%' || v_q || '%'
         or l.city ilike '%' || v_q || '%'
         or l.counsellor_name ilike '%' || v_q || '%'
         or (case when l.masked or not v_admin then null else l.email end)
              ilike '%' || v_q || '%'
         or (case when l.masked or not v_admin then null else l.mobile end)
              ilike '%' || v_q || '%'
       )
  )
  select m.id,
         m.name,
         -- The mask, in the database, over these two columns and no others.
         -- See the header for why `not v_admin` is half of it.
         case when m.masked or not v_admin then null else m.email  end,
         case when m.masked or not v_admin then null else m.mobile end,
         m.city,
         m.state,
         m.source_name,
         m.programs,
         m.payment_status,
         m.verification_status,
         m.form_initiated,
         m.counsellor_status,
         m.counsellor_name,
         m.registration_date,
         m.application_id,
         m.admission_status,
         m.masked,
         count(*) over () as total_count
    from matched m
   -- `leads_name_idx` is (name nulls last, id), which is this, exactly. `id`
   -- breaks the tie so a paged read cannot repeat or skip a row between pages.
   order by m.name nulls last, m.id
   limit v_limit offset v_offset;
end
$fn$;

comment on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) is
  'The drill-down behind one clicked number on the leads report: the lead rows '
  'themselves, SERVER-paginated, with total_count on every row so the panel can '
  'check itself against the figure that was clicked. p_field is a BUCKET NAME '
  'and resolves to the count''s own predicate here rather than in the UI. email '
  'and mobile are NULL when the row was masked OR the caller is not an admin '
  '(CLAUDE.md: a supervisor sees figures, never a phone number), and the search '
  'reads those masked expressions so a hidden value cannot be confirmed by '
  'typing it. SECURITY DEFINER; raises for a rep and for a rep the caller does '
  'not supervise. See migration 0099.';


-- -----------------------------------------------------------------------------
-- 7. Grants
--
-- Said for each, rather than looped, so a function added to this file without a
-- grant shows up in the diff instead of being discovered as a 42501 on a screen.
-- -----------------------------------------------------------------------------
revoke all on function public.lead_registration_date(text) from public;
revoke all on function public.lead_registration_date(text) from anon;
grant execute on function public.lead_registration_date(text) to authenticated;

revoke all on function public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from public;
revoke all on function public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from anon;
grant execute on function public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) to authenticated;

revoke all on function public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from public;
revoke all on function public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from anon;
grant execute on function public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) to authenticated;

revoke all on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from public;
revoke all on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from anon;
grant execute on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) to authenticated;


-- -----------------------------------------------------------------------------
-- 8. Prove it landed the way it was meant to
--
-- Structural only. Behavioural coverage - that an admin sees every rep, that a
-- team lead sees their own, that a rep is refused, that the masking holds, that
-- the five verification buckets add up and that a drill-down's `total_count`
-- equals the grid's figure - lives in tests/integration/leads.test.ts, because
-- it needs authenticated sessions in three different roles. The same division
-- 0079, 0080 and 0094 state.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  grid     oid;
  summ     oid;
  rows_fn  oid;
  datefn   oid;
  argnames text[];
  body     text;
  gridbody text;
  summbody text;
  rowsbody text;
  needle   text;
begin
  grid    := to_regprocedure('public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  summ    := to_regprocedure('public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  rows_fn := to_regprocedure('public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  datefn  := to_regprocedure('public.lead_registration_date(text)');

  if grid is null or summ is null or rows_fn is null or datefn is null then
    raise exception
      '0099 did not apply cleanly: one of leads_report_v2, leads_report_summary, lead_rows or lead_registration_date is missing';
  end if;

  select prosrc into gridbody from pg_proc where oid = grid;
  select prosrc into summbody from pg_proc where oid = summ;
  select prosrc into rowsbody from pg_proc where oid = rows_fn;

  /*
   * 8a. ⚠ ALL THREE REPORT FUNCTIONS ARE DEFINER, AND THAT IS WHY EVERY CHECK
   *     BELOW MATTERS. A supervisor matches no row of `public.leads` -
   *     `leads_select` is a bare `is_admin()` - so an INVOKER copy would count
   *     zero for every team lead and read as an empty report rather than a
   *     broken one, which is exactly the failure 0079 called out. And being
   *     DEFINER is what makes `supervises()` the only boundary there is.
   */
  if not (select prosecdef from pg_proc where oid = grid) then
    problems := array_append(problems, 'leads_report_v2 is SECURITY INVOKER, not DEFINER - a team lead would read an empty report');
  end if;
  if not (select prosecdef from pg_proc where oid = summ) then
    problems := array_append(problems, 'leads_report_summary is SECURITY INVOKER, not DEFINER - a team lead would read zero on every tile');
  end if;
  if not (select prosecdef from pg_proc where oid = rows_fn) then
    problems := array_append(problems, 'lead_rows is SECURITY INVOKER, not DEFINER - every drill-down would open empty for a team lead');
  end if;

  -- `lead_registration_date` is the one that must NOT be DEFINER: it reads
  -- nothing, so elevating it would be privilege for no purpose.
  if (select prosecdef from pg_proc where oid = datefn) then
    problems := array_append(problems, 'lead_registration_date is SECURITY DEFINER - it reads no table and needs no privilege');
  end if;

  -- Volatility. STABLE for the three readers so they can be inlined and cached
  -- per statement; IMMUTABLE for the parser so it could be indexed later.
  if (select provolatile from pg_proc where oid = grid) <> 's' then
    problems := array_append(problems, 'leads_report_v2 is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = summ) <> 's' then
    problems := array_append(problems, 'leads_report_summary is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = rows_fn) <> 's' then
    problems := array_append(problems, 'lead_rows is not STABLE');
  end if;
  if (select provolatile from pg_proc where oid = datefn) <> 'i' then
    problems := array_append(problems, 'lead_registration_date is not IMMUTABLE - it reads nothing, so it must be');
  end if;

  -- search_path pinned to empty on all four. A DEFINER function with a
  -- searchable path is the schema-shadowing hole every function in this
  -- database is pinned against.
  for needle in
    select unnest(array['leads_report_v2', 'leads_report_summary', 'lead_rows', 'lead_registration_date'])
  loop
    if not exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = needle
         -- ⚠ THE STORED SPELLING IS `search_path=""`, NOT `search_path=`.
         -- Postgres QUOTES the empty value when it records the setting, so a
         -- check for the bare prefix matches nothing and the assertion fails on
         -- a function that IS pinned - which is exactly what it did the first
         -- time this block ran.
         and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
    ) then
      problems := array_append(problems, format('%s does not pin search_path to empty', needle));
    end if;
  end loop;

  /*
   * 8b. ⚠ THE GRID'S AND THE SUMMARY'S COLUMN LISTS, BY NAME, AND THESE ARE
   *     NEGATIVE ASSERTIONS AS MUCH AS POSITIVE ONES.
   *
   *     A team lead is handed every row of both with no filtering above them,
   *     because there is nothing in either shape to filter. Adding `email`,
   *     `mobile` or a lead's own `name` here - the obvious "while we are in
   *     here, show who they are" change - would hand a supervisor the contact
   *     detail the client explicitly ruled out, and no screen, action or policy
   *     anywhere above would stop it. 0079 section 3b wrote this check for the
   *     old report; the two new count-only functions inherit it.
   */
  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = grid;
  if argnames <> array[
       'p_sources', 'p_programs', 'p_verification', 'p_form_initiated',
       'p_payment', 'p_cities', 'p_states', 'p_counsellor_status',
       'p_counsellor_name', 'p_from', 'p_to',
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'mobile_verified', 'email_verified', 'both_verified', 'not_verified',
       'verification_not_set', 'counsellor_statuses', 'form_initiations'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report_v2''s parameters and columns are %s, which is not what 0099 wrote',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name', 'candidate_id', 'user_id')
  ) then
    problems := array_append(problems,
      'leads_report_v2 returns a contact column - a team lead reads this grid in full, so there is nothing above it to withhold one');
  end if;

  select coalesce(proargnames, '{}'::text[]) into argnames from pg_proc where oid = summ;
  if argnames <> array[
       'p_sources', 'p_programs', 'p_verification', 'p_form_initiated',
       'p_payment', 'p_cities', 'p_states', 'p_counsellor_status',
       'p_counsellor_name', 'p_from', 'p_to',
       'total_leads', 'approved', 'pending', 'mobile_verified', 'email_verified',
       'both_verified', 'not_verified', 'verification_not_set', 'admission',
       'admission_available', 'reps', 'sources', 'multi_rep_leads',
       'filter_options'
     ]::text[] then
    problems := array_append(problems, format(
      'leads_report_summary''s parameters and columns are %s, which is not what 0099 wrote',
      coalesce(array_to_string(argnames, ', '), '(none)')
    ));
  end if;

  if exists (
    select 1 from unnest(argnames) as col(name)
     where col.name in ('email', 'mobile', 'phone', 'lead_name')
  ) then
    problems := array_append(problems,
      'leads_report_summary returns a contact column - it is a tile row read in full by a team lead');
  end if;

  /*
   * 8c. ⚠ THE SCOPING CLAUSE IS STILL IN ALL THREE BODIES. DEFINER bypasses
   *     RLS, so `supervises()` is not one defence among several here - it is
   *     the only one. A body without it reports every rep's figures to anybody
   *     holding a session.
   */
  if gridbody not like '%supervises%' then
    problems := array_append(problems, 'leads_report_v2 no longer calls supervises() - as a DEFINER function it would report every rep to every caller');
  end if;
  if summbody not like '%supervises%' then
    problems := array_append(problems, 'leads_report_summary no longer calls supervises() - its tiles would total the whole company for anybody');
  end if;
  if rowsbody not like '%supervises%' then
    problems := array_append(problems, 'lead_rows no longer calls supervises() - every lead row in the database would be one click away');
  end if;

  -- And a rep is refused by all three, two of them in the WHERE and one by
  -- raising. A rep has no mapping of their own, so without this they would get
  -- an empty report rather than a refusal - which reads as "no leads".
  if gridbody not like '%is_rep()%' then
    problems := array_append(problems, 'leads_report_v2 no longer excludes is_rep()');
  end if;
  if summbody not like '%is_rep()%' then
    problems := array_append(problems, 'leads_report_summary no longer excludes is_rep()');
  end if;
  if rowsbody not like '%is_rep()%' then
    problems := array_append(problems, 'lead_rows no longer refuses a rep');
  end if;

  -- Retired sources reach nobody. 0095 section A made that the whole meaning of
  -- Retire, and a report that still counted them would promise a rep leads they
  -- cannot open.
  if gridbody not like '%s.is_active%'
     or summbody not like '%s.is_active%'
     or rowsbody not like '%s.is_active%' then
    problems := array_append(problems,
      'one of the three report functions no longer requires lead_sources.is_active - a retired source would be counted for a rep who cannot read it');
  end if;

  /*
   * 8d. ⚠ THE GRID AGGREGATES BY SOURCE AND FANS OUT AFTERWARDS. This is the
   *     0097 lesson expressed as an assertion: the mapping must be LEFT JOINED
   *     to the aggregate, which means `from scope` and `left join fixed`. A
   *     body that reads `from public.leads l join public.lead_source_reps` has
   *     been rewritten the natural way and will do per-row work at 80,000 rows.
   */
  if gridbody not like '%from scope sc%' or gridbody not like '%left join fixed%' then
    problems := array_append(problems,
      'leads_report_v2 no longer joins the mapping TO the aggregate - see migration 0099''s fan-out rule and 0097 section 4');
  end if;

  if gridbody not like '%as materialized%'
     or summbody not like '%as materialized%'
     or rowsbody not like '%as materialized%' then
    problems := array_append(problems,
      'one of the three report functions dropped `as materialized` - Postgres may then inline the CTE and re-evaluate it per probe, which is exactly 0097''s bug');
  end if;

  -- Two stacked aggregates: the inner group-by per key, then jsonb_object_agg.
  -- One step raises 22023 on the first repeated key.
  if gridbody not like '%jsonb_object_agg%' then
    problems := array_append(problems, 'leads_report_v2 no longer builds the dynamic groups with jsonb_object_agg');
  end if;

  /*
   * 8e. ⚠ THE SENTINEL IS SPELLED THE SAME IN BOTH FUNCTIONS. The grid keys a
   *     blank cell as `(not set)` and the UI renders that key as a column; the
   *     drill-down opens that column on `p_value_null` rather than on the
   *     string. If the grid's spelling changes and the UI follows it, nothing
   *     breaks - but if somebody "tidies" the grid to key blanks as the empty
   *     string, the column header becomes blank on a client's PDF.
   */
  if gridbody not like '%(not set)%' then
    problems := array_append(problems, 'leads_report_v2 no longer keys a blank dynamic value as `(not set)`');
  end if;

  if rowsbody not like '%p_value_null%' then
    problems := array_append(problems,
      'lead_rows no longer takes the null-flag predicate - the "(not set)" column would then open on the sentinel STRING and match a status literally spelled that way');
  end if;

  /*
   * 8f. ⚠ THE DRILL-DOWN'S TWO LOAD-BEARING PROPERTIES.
   *
   *     The mask, in SQL. Without it a team lead opening a cell reads 480 phone
   *     numbers, which reverses the rule 0079's header calls the whole reason
   *     they may read this report at all.
   *
   *     `total_count`, so the panel can check itself against the figure that
   *     was clicked. A drill-down that silently disagrees with its own number
   *     is worse than none: a client sees two plausible figures and nothing
   *     says which is wrong.
   */
  if rowsbody not like '%case when m.masked or not v_admin then null else m.email%' then
    problems := array_append(problems,
      'lead_rows no longer masks email in SQL - the mask is the database''s job here, not a component''s');
  end if;
  if rowsbody not like '%case when m.masked or not v_admin then null else m.mobile%' then
    problems := array_append(problems, 'lead_rows no longer masks mobile in SQL');
  end if;
  if rowsbody not like '%count(*) over ()%' then
    problems := array_append(problems,
      'lead_rows no longer returns total_count over the whole matched set - the panel could not check itself against the clicked figure');
  end if;
  -- The search must read the masked expression, or a hidden value becomes
  -- confirmable by typing it. See the header.
  if rowsbody not like '%then null else l.email end)%' then
    problems := array_append(problems,
      'lead_rows'' search no longer runs against the MASKED email expression - a masked row would be findable by the address it is hiding');
  end if;

  /*
   * 8g. ⚠ THE COUNT PREDICATES ARE THE SAME TEXT IN THE GRID AND IN THE
   *     DRILL-DOWN. This is the pair that makes a clicked number and its panel
   *     agree, and the one place two copies of a predicate genuinely exist -
   *     one inside a `filter (where ...)`, one inside a bucket branch. They
   *     cannot be shared without a function call per row, which is the thing
   *     0097 forbids, so they are asserted instead.
   */
  foreach needle in array array[
      '''Payment Approved'', ''Approved''',
      '''Payment Pending'', ''Pending''',
      '''MOBILE VERIFIED''',
      '''EMAIL VERIFIED''',
      '''BOTH VERIFIED''',
      '''NOT VERIFIED'''
    ]::text[] loop
    if position(needle in gridbody) = 0 then
      problems := array_append(problems, format('leads_report_v2 no longer contains the predicate %s', needle));
    end if;
    if position(needle in rowsbody) = 0 then
      problems := array_append(problems, format(
        'lead_rows no longer contains the predicate %s - a clicked column would then list a different set from the figure it opened', needle));
    end if;
    if position(needle in summbody) = 0 then
      problems := array_append(problems, format('leads_report_summary no longer contains the predicate %s', needle));
    end if;
  end loop;

  /*
   * 8h. ⚠ THE SUMMARY COUNTS DISTINCT LEADS AND THE GRID DOES NOT. If the
   *     summary ever becomes `count(*)`, the headline silently starts counting
   *     a shared source's leads once per rep and exceeds the number of leads
   *     that exist - and `multi_rep_leads` would then explain a gap that is no
   *     longer there.
   */
  if summbody not like '%count(distinct i.id)%' then
    problems := array_append(problems,
      'leads_report_summary no longer counts DISTINCT leads - a source worked by two reps would be counted twice in the headline');
  end if;

  if summbody not like '%scope_all%' or summbody not like '%in_scope_all%' then
    problems := array_append(problems,
      'leads_report_summary no longer builds filter_options over the UNFILTERED in-scope rows - the pickers would collapse to whatever is already chosen');
  end if;

  -- The filter_options keys the UI reads by name. A rename here is a silently
  -- empty picker rather than an error anywhere.
  foreach needle in array array[
      '''source''', '''program''', '''verification''', '''formInitiated''',
      '''payment''', '''city''', '''state''', '''counsellorStatus''',
      '''counsellorName'''
    ]::text[] loop
    if position(needle in summbody) = 0 then
      problems := array_append(problems, format(
        'leads_report_summary''s filter_options no longer carries the key %s - that picker would render empty with no error', needle));
    end if;
  end loop;

  -- And the Data-Not-Available signal, which is the whole of decision 2.
  if summbody not like '%bool_or%' then
    problems := array_append(problems,
      'leads_report_summary no longer answers whether admission_status holds anything - the tile would print 0 and claim nobody was admitted');
  end if;

  /*
   * 8i. ⚠ 0079's REPORT IS UNTOUCHED AND STILL SERVING THE LIVE SCREEN. This
   *     file is applicable while the previous build is still deployed, which is
   *     the whole reason it is migration-first. Dropping leads_report() here -
   *     the tidy-minded change - would take /leads/report down the moment this
   *     applies.
   */
  if to_regprocedure('public.leads_report()') is null then
    problems := array_append(problems,
      'leads_report() is gone - 0099 must leave it standing, because the live build still calls it. Restore it before deploying.');
  end if;

  -- 8j. The indexes, and that they are over the columns the queries order and
  --     filter by. An index on the wrong column order answers neither.
  /*
   * ⚠ ON THE EXPRESSION, AND THE ASSERTION IS THE POINT RATHER THAN THE
   * PARANOIA. The index and `lead_rows()`' predicate are one expression written
   * in two places; an index rewritten onto the bare column still APPLIES and
   * still gets USED - for the `source_name` prefix alone - so the failure is a
   * drill-down that is fifty times slower and looks entirely correct. Measured
   * numbers are in section 3.
   */
  if to_regclass('public.leads_counsellor_idx') is null then
    problems := array_append(problems, 'leads_counsellor_idx is missing');
  elsif pg_get_indexdef('public.leads_counsellor_idx'::regclass)
        not like '%btrim(COALESCE(counsellor_status%' then
    problems := array_append(problems, format(
      'leads_counsellor_idx is not over btrim(coalesce(counsellor_status, '''')) - an index on the bare column cannot serve lead_rows'' expression predicate and silently degrades to a source-only scan: %s',
      pg_get_indexdef('public.leads_counsellor_idx'::regclass)));
  end if;

  /*
   * ⚠ `(name, id)` IS THE RIGHT ANSWER AND THE WORDS "NULLS LAST" ARE NOT IN
   * IT, which is worth recording because the first version of this check looked
   * for them and failed on a correct index. For an ASCENDING btree column NULLS
   * LAST IS THE DEFAULT, so Postgres normalises `name nulls last` away and
   * `pg_get_indexdef` reports plain `btree (name, id)`. The index does store
   * nulls last; it simply does not say so. What would actually break
   * `lead_rows`' ORDER BY is somebody writing `name desc` or `name nulls
   * first`, and BOTH of those do appear in the definition - so that is what
   * this asserts.
   */
  if to_regclass('public.leads_name_idx') is null then
    problems := array_append(problems, 'leads_name_idx is missing');
  elsif pg_get_indexdef('public.leads_name_idx'::regclass) not like '%(name, id)%'
        or pg_get_indexdef('public.leads_name_idx'::regclass) like '%NULLS FIRST%'
        or pg_get_indexdef('public.leads_name_idx'::regclass) like '%DESC%' then
    problems := array_append(problems, format(
      'leads_name_idx is not ascending (name, id) with the default nulls-last, so it cannot serve lead_rows'' ORDER BY: %s',
      pg_get_indexdef('public.leads_name_idx'::regclass)));
  end if;

  /*
   * 8k. ⚠ NO TRIGGER ON public.leads, STILL. 0097 section 5j asserts the same
   *     thing for the same reason, and this file is the one that adds INDEXES
   *     to that table - so it is the right place to re-check that nothing else
   *     has been attached to the upload's hot path. Anything here fires once
   *     per uploaded row inside the transaction replace_leads() runs in.
   */
  if exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.leads'::regclass
       and not t.tgisinternal
  ) then
    problems := array_append(problems,
      'public.leads has a user trigger - it fires once per uploaded row inside replace_leads(), which is the path 0097 spent a migration making fast');
  end if;

  -- 8l. Grants, both halves, on all four.
  foreach needle in array array[
      'public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)',
      'public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)',
      'public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)',
      'public.lead_registration_date(text)'
    ]::text[] loop
    if has_function_privilege('anon', needle, 'EXECUTE') then
      problems := array_append(problems, format('anon can execute %s', needle));
    end if;
    if not has_function_privilege('authenticated', needle, 'EXECUTE') then
      problems := array_append(problems, format('authenticated cannot execute %s', needle));
    end if;
  end loop;

  -- 8m. One overload each. Two would be PGRST203 on every call, and it is the
  --     failure a later "just add a parameter" produces - see section 4's note
  --     on why every filter parameter is declared up front.
  for needle in select unnest(array['leads_report_v2', 'leads_report_summary', 'lead_rows', 'lead_registration_date'])
  loop
    if (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname = needle) <> 1 then
      problems := array_append(problems, format(
        '%s has more than one overload - PostgREST answers PGRST203 and every call fails', needle));
    end if;
  end loop;

  /*
   * 8n. The date parser, exercised rather than inspected. Four cases, and the
   *     third is the one `to_date()` gets wrong.
   */
  if public.lead_registration_date('05/09/2026') <> date '2026-09-05' then
    problems := array_append(problems, 'lead_registration_date is not day-first - 05/09/2026 must be 5 September');
  end if;
  if public.lead_registration_date('31/02/2026') is not null then
    problems := array_append(problems,
      'lead_registration_date accepted 31/02/2026 - it must REFUSE an impossible date, not roll it into March the way to_date() does');
  end if;
  if public.lead_registration_date('#N/A') is not null then
    problems := array_append(problems, 'lead_registration_date did not refuse #N/A, which the client''s export contains');
  end if;
  if public.lead_registration_date('29/02/2024') <> date '2024-02-29' then
    problems := array_append(problems, 'lead_registration_date refused a real leap day');
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '0099 did not apply cleanly: %', array_to_string(problems, '; ');
  end if;

  raise notice
    '0099 applied: leads_report_v2(), leads_report_summary() and lead_rows() are '
    'DEFINER and STABLE with search_path pinned empty, all three scoped through '
    'supervises() and not is_rep(), all three excluding retired sources. The grid '
    'aggregates by SOURCE and LEFT JOINs the mapping to the aggregate, keeps its '
    'CTEs materialized and builds the dynamic groups with jsonb_object_agg keyed '
    '`(not set)`. The summary counts DISTINCT leads, answers whether '
    'admission_status holds anything at all, and builds filter_options over the '
    'UNFILTERED in-scope rows. lead_rows masks email and mobile in SQL for a '
    'masked row OR a non-admin caller, searches those masked expressions, and '
    'returns total_count over the whole matched set. Every count predicate '
    'appears in all three bodies. leads_counsellor_idx and leads_name_idx exist '
    'and public.leads still has no user trigger. leads_report() is UNTOUCHED and '
    'still serves the live screen. anon holds nothing; authenticated may execute '
    'all four.';
end $$;

commit;
