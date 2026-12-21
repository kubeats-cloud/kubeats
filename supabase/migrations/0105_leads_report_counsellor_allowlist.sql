-- =============================================================================
-- KUbeats - migration 0105: Counsellor Status is an ALLOWLIST, not the data
--
-- WHAT THIS CHANGES - one new function and two bodies, and nothing else
--
--   public.lead_counsellor_bucket(text)  NEW. The ONE place the allowlist
--                                   lives. Folds a raw counsellor status to
--                                   one of FIVE bucket names.
--   public.leads_report_v2(...)     `counsellor_pairs` keys by the BUCKET
--                                   instead of by the raw value. Same name,
--                                   same arguments, same OUT columns, same
--                                   DEFINER/STABLE/empty-search_path, same
--                                   grants, same scoping, same everything
--                                   else - `create or replace`, body only.
--   public.lead_rows(...)           the `counsellor_status` bucket branch
--                                   matches on the BUCKET. Same signature,
--                                   same OUT columns, same mask, same raises.
--
-- `leads_report_summary()` IS NOT TOUCHED, and that is a decision rather than
-- an omission. It returns no counsellor map - the grid owns that band - and its
-- `filter_options.counsellorStatus` is the FILTER picker, which must go on
-- listing every RAW value in the snapshot. An admin who wants to see the eleven
-- leads somebody filed under "Prospect 2027" still can; what this file changes
-- is which values get a COLUMN of their own, never which values exist.
--
-- ⚠ APPLY THIS BEFORE THE CODE. MIGRATION FIRST.
--
-- The two directions are not symmetrical:
--
--   MIGRATION FIRST (this one). The previous build discovers its columns from
--   the keys the grid returns, so it renders exactly the five buckets, in its
--   own descending-by-total order, with "Other / Not Set" as an ordinary named
--   column. Its drill-down sends that key as `p_value`, which this file's
--   `lead_rows()` resolves correctly. Nothing is wrong and nothing is broken;
--   the only thing missing is the FIXED column order the new build pins.
--
--   CODE FIRST would be wrong in a way a reader could not see. The new build
--   asks for five fixed columns by name; against an unmigrated grid four of
--   them would find a raw key by luck, "Other / Not Set" would read 0 on every
--   row, and every junk value's leads would be counted in Total and in NO
--   column. The band would silently stop reconciling, which is the one failure
--   this grid is built not to have.
--
-- ⚠ WHY THIS IS A MIGRATION AND NOT A `.filter()` IN TypeScript
--
-- The bucketing has to be the same question in three places - the grid's map,
-- the drill-down's predicate and the .xlsx - and only one of those is a React
-- render. Folding in the UI would leave `lead_rows()` matching the RAW value,
-- so clicking "Other / Not Set" would open an empty panel under a figure of
-- 4,000. The payload and the panel agree here because they call one function.
--
-- ⚠ AND WHY A FUNCTION RATHER THAN THE CASE EXPRESSION WRITTEN OUT TWICE
--
-- 0099 section 8g already has to ASSERT that the payment and verification
-- predicates are the same text in the grid and in the drill-down, because
-- those cannot be shared without a call per row. This one can be, so it is:
-- one definition, two callers, nothing to drift and nothing to assert about
-- two copies agreeing.
--
-- ⚠ THE COST OF THAT CALL, STATED RATHER THAN WAVED AT. `lead_counsellor_bucket`
-- pins `search_path`, and Postgres does not inline a SQL function carrying a
-- SET clause - so this IS a call per lead row in `counsellor_pairs`, roughly
-- 80,000 of them on the client's snapshot. That is deliberate and it is not
-- 0097's bug: the function reads NO TABLE, calls no SECURITY DEFINER helper and
-- evaluates no policy. It is a `lower()`, a `regexp_replace()` and a CASE over
-- a short string - microseconds, bounded, and identical for every row.
-- `public.lead_registration_date()` (0099 section 2) is the same shape, pinned
-- the same way, already called per row by the date filters in all three
-- functions. The rule 0097 left behind is about per-row work that TOUCHES
-- ANOTHER TABLE, and this touches none.
--
-- ⚠ NO INDEX, AND NOT BY OVERSIGHT. 0102 section 3 is the argument: an index
-- added by analogy is a line nobody measures. `leads_counsellor_idx` is
-- `(source_name, btrim(coalesce(counsellor_status, '')))` and it keeps BOTH of
-- its jobs - the `source_name` prefix still narrows the drill-down to one
-- source, and the expression still serves the `p_counsellor_status` FILTER,
-- which goes on comparing the raw trimmed value. What the new bucket predicate
-- cannot use is that second column, so it is a fold over the rows of one source
-- rather than an index probe. A source is a few thousand rows out of eighty
-- thousand; if that is ever measured to be slow, the fix is an index over
-- `(source_name, public.lead_counsellor_bucket(counsellor_status))` and the
-- measurement goes in the file that adds it.
--
-- -----------------------------------------------------------------------------
-- THE ALLOWLIST, AND WHY A BLANK AND A TYPO SHARE A COLUMN
-- -----------------------------------------------------------------------------
--
-- The client's export carries 25+ distinct `counsellor_status` values and their
-- report author adds to them. 0099 made every one of them a column, on the
-- grounds that a value arriving without a column is a figure the screen is
-- silently short. That was the right call for a band nobody had read yet; the
-- client has now read it, and the answer is that four of those values are the
-- pipeline and the rest are data-entry noise - Invalid, Duplicate Lead,
-- Prospect 2027, Lateral Entry. Twenty columns of noise beside four of signal
-- is a worse failure than a missing column, because it hides the four.
--
-- So: FOUR dedicated buckets, and a fifth that is a REMAINDER.
--
--   Interested
--   Not Interested      its own column, NEVER merged with Interested
--   Follow-up
--   Interested Lead     its own column, NEVER merged with Interested
--   Other / Not Set     everything else, INCLUDING blank and null
--
-- ⚠ THE FIFTH IS WRITTEN AS A REMAINDER, WHICH IS WHAT MAKES THE BAND
-- RECONCILE. `else` claims every value the four do not, so the five PARTITION
-- the leads whatever arrives in the column - a junk value their report author
-- invents next month lands in "Other / Not Set" with no code change, exactly as
-- the client asked, and the band goes on adding up to `total`. Written the
-- other way round - five named predicates - an unrecognised value would fall
-- into NO bucket and the band would quietly come up short. It is the same
-- argument, in the same words, that 0099 section 4c makes for the verification
-- remainder.
--
-- ⚠ A BLANK IS NOT ITS OWN BUCKET ANY MORE, AND THAT IS THE CLIENT'S CALL. 0099
-- keyed a blank cell `(not set)` and the UI gave it a column; the spec folds it
-- into "Other / Not Set". So the counsellor band no longer produces the
-- `(not set)` sentinel at all and the drill-down's `p_value_null` flag is no
-- longer how that column opens - it opens on the bucket NAME like the other
-- four. The flag stays in the signature and stays in use, because
-- `form_initiated` is still fully dynamic and still keys its blanks that way.
-- 0099 section 8e checks the grid body still contains `(not set)`; it does,
-- from `form_pairs`, and section 5 below re-checks that it is form_pairs and
-- not counsellor_pairs that carries it.
--
-- ⚠ THE BUCKET NAME IS THE KEY AND THE LABEL AND THE DRILL-DOWN'S VALUE, ALL
-- THREE. That is the simplification the allowlist buys: 0099 needed the
-- sentinel/flag pair because a KEY was raw data and could collide with a label.
-- A bucket name is a closed vocabulary this function alone emits, so
-- `lead_rows()` compares the bucket to `p_value` directly - no second
-- normalisation, no sentinel, nothing to collide with. A counsellor status
-- literally spelled "Other / Not Set" folds into the remainder like any other
-- unrecognised value, which is both correct and the only answer available.
--
-- -----------------------------------------------------------------------------
-- THE NORMALISER: WHOLE VALUE, CASE-FOLDED, SEPARATORS DROPPED
-- -----------------------------------------------------------------------------
--
--   regexp_replace(lower(coalesce(p_status, '')), '[^a-z0-9]+', '', 'g')
--
-- ⚠ THE MATCH IS ON THE WHOLE NORMALISED VALUE AND NEVER ON A PREFIX, and that
-- is the single most important line in this file. `like 'Interested%'` would
-- make "Interested" swallow "Interested Lead" and "Interested in KU Course" -
-- the first of those is a column the client asked to keep SEPARATE and the
-- second belongs in the remainder. A prefix match would put all three under one
-- heading and the band would still add up, so nothing on screen would say it
-- was wrong.
--
-- ⚠ SEPARATORS ARE DROPPED RATHER THAN NORMALISED TO A SPACE. The spec asks for
-- space and hyphen to be equivalent, which a fold to a single space would also
-- give. Dropping them is strictly wider and costs nothing: Meritto writes
-- "FOLLOW UP", the client's own spelling is "Follow-up", and a report writer
-- that one day emits "FollowUp" or "Follow_Up" would otherwise drop a whole
-- bucket's worth of leads into the remainder with no error anywhere. All four
-- fold to distinct keys with the separators gone - interested, notinterested,
-- followup, interestedlead - so nothing collides.
--
-- ⚠ AND IT CATCHES THE NON-BREAKING SPACE, WHICH `btrim` DOES NOT. Spreadsheet
-- exports carry U+00A0 where a person typed a space, and `btrim()` strips only
-- ASCII whitespace - so a "FOLLOW UP" joined by one would survive a
-- trim-and-fold and land in the remainder. `[^a-z0-9]+` removes it with
-- everything else that is not a letter or a digit.
--
-- ⚠ IT IS NOT `strict`. A strict function short-circuits to NULL on a NULL
-- argument without running the body, and a lead with no counsellor status at
-- all would then carry a NULL bucket: outside all five, in `total` and in no
-- column, and the band would stop reconciling for exactly the rows the client
-- asked to see folded in. `coalesce` inside the body is what sends a null to
-- the remainder, and section 5 asserts the function was not marked strict.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS FILE DOES NOT TOUCH
-- -----------------------------------------------------------------------------
--
--   Role scoping. `supervises(m.rep_id)`, `not is_rep()` and the raises in
--   `lead_rows()` are copied through byte for byte, and 0099 section 8c
--   re-asserts them on every fresh apply.
--
--   The mask. `lead_rows()`' two `case when m.masked or not v_admin` columns and
--   the search that reads them are unchanged, as is `v_admin`.
--
--   Lead Disposition - `form_initiated` - stays FULLY DYNAMIC. The client asked
--   for the counsellor band and only the counsellor band. Its `form_pairs` CTE,
--   its `(not set)` sentinel and its `p_value_null` branch are all untouched.
--
--   The verification buckets, the payment split, the filters, the indexes, the
--   ordering, the grants and every OUT column of both functions.
--
--   The Verification "Not Set" COLUMN is dropped in the same release, and that
--   half is CODE-ONLY - the count stays in `leads_report_v2`,
--   `leads_report_summary` and `lead_rows`' bucket list, because it is what
--   makes the remaining four verification figures reconcile to `total`. Only
--   the screen and the sheet stop printing it. Nothing in this file is needed
--   for it; it is named here so a reader of either half can find the other.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. lead_counsellor_bucket() - the allowlist, and the only copy of it in SQL
--
-- ⚠ THIS IS THE CONSTANT. To add a status the client decides is pipeline rather
-- than noise, add one `when` below, add the same bucket name to
-- `COUNSELLOR_BUCKETS` in `src/lib/leads-report-v2.ts` so it gets a column, and
-- extend section 5's assertion. Three lines and a migration, deliberately: a
-- bucket is a column on a report the client prints, not a setting.
--
-- IMMUTABLE because it reads nothing and the same text always folds the same
-- way - which is also what would let an index be built over it later (see the
-- header for why there is not one yet).
--
-- NOT `security definer`: it has no table to be privileged about, and 0099
-- section 8a makes the same point about `lead_registration_date`.
-- -----------------------------------------------------------------------------
create function public.lead_counsellor_bucket(p_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case regexp_replace(lower(coalesce(p_status, '')), '[^a-z0-9]+', '', 'g')
           when 'interested'     then 'Interested'
           when 'notinterested'  then 'Not Interested'
           when 'followup'       then 'Follow-up'
           when 'interestedlead' then 'Interested Lead'
           -- ⚠ THE REMAINDER. Everything the four do not claim, blank and null
           -- included. See the header for why this is an `else` and not a
           -- fifth `when`.
           else 'Other / Not Set'
         end;
$$;

comment on function public.lead_counsellor_bucket(text) is
  'Folds a raw counsellor status to one of five bucket names: Interested, Not '
  'Interested, Follow-up, Interested Lead, or the remainder Other / Not Set - '
  'which claims every unrecognised value AND a blank, so the five partition the '
  'leads whatever arrives in the column. Matches the WHOLE normalised value '
  '(lower-cased, every non-alphanumeric character dropped), never a prefix: '
  '"Interested" must not swallow "Interested Lead" or "Interested in KU '
  'Course". Not STRICT - a null status must reach the remainder, not become a '
  'null bucket. THE ALLOWLIST LIVES HERE AND NOWHERE ELSE IN SQL; the UI''s '
  'column list is COUNSELLOR_BUCKETS in src/lib/leads-report-v2.ts. See '
  'migration 0105.';


-- -----------------------------------------------------------------------------
-- 2. leads_report_v2() - `counsellor_pairs` keys by the bucket
--
-- ⚠ COPIED FROM 0099 SECTION 4, BYTE FOR BYTE, WITH ONE CTE's KEY EXPRESSION
-- CHANGED. The whole body is reproduced rather than patched because
-- `create or replace` takes a whole body; every other line here - the scoping,
-- the materialized CTEs, the filters, the fixed counts, the verification
-- remainder, `form_pairs`, the LEFT JOINs, the coalesces and the total order -
-- is 0099's text. Read the diff against 0099 and it is `counsellor_pairs` and
-- nothing else.
--
-- ⚠ `create or replace` IS LEGAL AND MATTERS. The OUT columns are unchanged, so
-- Postgres does not raise 42P13 - and a replace KEEPS THE ACL, so there is no
-- window in which `authenticated` has lost EXECUTE and /leads/report answers
-- "permission denied" mid-deploy. Section 5 still asserts both halves of the
-- grant.
-- -----------------------------------------------------------------------------
create or replace function public.leads_report_v2(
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
  /*
   * ⚠ 0105: THE ONE LINE THAT MOVED. The key is the BUCKET, not the raw value
   * - `public.lead_counsellor_bucket()` folds the 25+ spellings in the client's
   * export to five names, and `else 'Other / Not Set'` claims everything the
   * four allowlisted buckets do not, blank and null included. So this map has
   * at most FIVE keys and they PARTITION the source's leads, where 0099's had
   * one key per distinct spelling.
   *
   * ⚠ `group by ... 2` IS NOW GROUPING BY THE BUCKET, which is what collapses
   * twenty junk spellings into one column without a second pass. It is also why
   * the function is called once per lead row and not once per key - see the
   * header for why that is affordable here and is not 0097's bug.
   *
   * ⚠ AND THE SENTINEL IS GONE FROM THIS CTE. A blank no longer keys
   * `(not set)`; it folds into the remainder like any other unrecognised value.
   * `form_pairs` below still keys its blanks that way and is untouched.
   */
  counsellor_pairs as (
    select i.source_name,
           public.lead_counsellor_bucket(i.counsellor_status) as k,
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


-- -----------------------------------------------------------------------------
-- 3. lead_rows() - the counsellor column opens on its BUCKET
--
-- ⚠ COPIED FROM 0099 SECTION 6, BYTE FOR BYTE, WITH ONE BRANCH OF ONE `or`
-- CHAIN CHANGED. The gate, the two raises, the `p_field` allowlist, the
-- clamped limit, `v_admin`, the mask on email and mobile, the search that reads
-- the masked expressions, every filter, the payment and verification branches,
-- the `form_initiated` branch, `count(*) over ()` and the total order are all
-- 0099's text.
--
-- ⚠ `verification_not_set` STAYS IN THE `p_field` ALLOWLIST even though the
-- screen no longer renders that column. Removing it would 400 a bookmarked or
-- emailed drill-down URL for a figure that is still counted and still
-- reconciles, and it would mean this file touching a bucket the spec did not
-- ask about. A bucket nothing links to costs one line.
-- -----------------------------------------------------------------------------
create or replace function public.lead_rows(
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
         /*
          * ⚠ 0105: COUNSELLOR STATUS OPENS ON THE BUCKET NAME. `p_value` is one
          * of the five names `public.lead_counsellor_bucket()` emits, and this
          * compares the LEAD's bucket to it - the same function the grid
          * counted by, so the panel and the figure cannot disagree by
          * construction rather than by assertion.
          *
          * ⚠ NO SECOND NORMALISATION. `p_value` is NOT folded again: a bucket
          * name is a closed vocabulary this database alone produces, so folding
          * it would be asking the question twice and would quietly accept a
          * caller's own spelling of a bucket. An unrecognised `p_value` matches
          * NOTHING, which is the honest answer to a stale URL naming a status
          * that is no longer a column.
          *
          * ⚠ AND `p_value_null` IS NOT CONSULTED HERE ANY MORE. A blank
          * counsellor status folds into "Other / Not Set", so that column opens
          * on its NAME; there is no separate blank column left to open on the
          * predicate. The flag stays in the signature for `form_initiated`,
          * which is still fully dynamic - see the branch below.
          */
         or (p_field = 'counsellor_status'
             and p_value is not null
             and public.lead_counsellor_bucket(l.counsellor_status) = btrim(p_value))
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

comment on function public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) is
  'The leads grid: one row per (rep, source), with the fixed counts and two '
  'jsonb maps whose keys the UI turns into columns. Counsellor Status is an '
  'ALLOWLIST of FIVE buckets from public.lead_counsellor_bucket() - Interested, '
  'Not Interested, Follow-up, Interested Lead, and the remainder Other / Not '
  'Set, which claims every other value AND a blank - so that band partitions '
  'the row total. Form Initiated is still FULLY DYNAMIC, one key per distinct '
  'value, blank keyed `(not set)`. COUNTS ONLY - no lead name, email or mobile '
  'exists in the shape. SECURITY DEFINER because a supervisor matches no row of '
  'public.leads; supervises(m.rep_id) and not is_rep() are the whole of the '
  'scoping. Aggregates by SOURCE then fans out to reps, so supervises() is '
  'called once per mapping row and never once per lead - see migration 0099. '
  'Retired sources excluded. A rep''s subtotal is a SUM; the grand total is '
  'count(distinct id) and comes from leads_report_summary(). See migration 0105 '
  'for the counsellor allowlist.';

comment on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) is
  'The drill-down behind one clicked number on the leads report: the lead rows '
  'themselves, SERVER-paginated, with total_count on every row so the panel can '
  'check itself against the figure that was clicked. p_field is a BUCKET NAME '
  'and resolves to the count''s own predicate here rather than in the UI. For '
  'p_field = ''counsellor_status'' the p_value is one of the five bucket names '
  'public.lead_counsellor_bucket() emits and is matched through that same '
  'function, so "Other / Not Set" opens every non-allowlisted AND blank lead; '
  'p_value_null remains the blank door for ''form_initiated'' only. email and '
  'mobile are NULL when the row was masked OR the caller is not an admin '
  '(CLAUDE.md: a supervisor sees figures, never a phone number), and the search '
  'reads those masked expressions so a hidden value cannot be confirmed by '
  'typing it. SECURITY DEFINER; raises for a rep and for a rep the caller does '
  'not supervise. See migrations 0099 and 0105.';


-- -----------------------------------------------------------------------------
-- 4. Grants
--
-- ONLY the new function needs one. `create or replace` keeps the ACL on the two
-- replaced functions, which is the whole reason they are replaced rather than
-- dropped and recreated - section 5 asserts both halves on all three anyway, so
-- a future drop-and-create that forgets a grant fails the apply rather than
-- being discovered as a 42501 on a client's screen.
--
-- Said for each rather than looped, as 0099 section 7 is, for the same reason.
-- -----------------------------------------------------------------------------
revoke all on function public.lead_counsellor_bucket(text) from public;
revoke all on function public.lead_counsellor_bucket(text) from anon;
grant execute on function public.lead_counsellor_bucket(text) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. Prove it landed the way it was meant to
--
-- Structural, plus the fold itself EXERCISED - because the fold is the only
-- thing in this file a signature cannot see, and getting it wrong is a wrong
-- column on a client's report rather than an error anywhere. The same division
-- 0099 section 8n makes for the date parser.
--
-- Behavioural coverage - that the band reconciles per source, per rep and in
-- the grand total, that a drill-down's total_count equals the clicked figure,
-- that the masking and the three roles are unchanged - lives in
-- tests/integration/leads.test.ts, which has authenticated sessions.
--
-- array_append() throughout: see 0032, 0035 and 0041 for why `||` on a text[]
-- with a bare literal fails with 22P02 exactly when a check has something to
-- report.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  grid     oid;
  rows_fn  oid;
  bucket   oid;
  gridbody text;
  rowsbody text;
  needle   text;
  got      text;
begin
  bucket  := to_regprocedure('public.lead_counsellor_bucket(text)');
  grid    := to_regprocedure('public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  rows_fn := to_regprocedure('public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');

  if bucket is null or grid is null or rows_fn is null then
    raise exception
      '0105 did not apply cleanly: one of lead_counsellor_bucket, leads_report_v2 or lead_rows is missing';
  end if;

  select prosrc into gridbody from pg_proc where oid = grid;
  select prosrc into rowsbody from pg_proc where oid = rows_fn;

  /*
   * 5a. THE NEW FUNCTION'S PROPERTIES.
   *
   * ⚠ NOT STRICT IS THE LOAD-BEARING ONE. A strict function returns NULL for a
   *    NULL argument WITHOUT running the body, so every lead with no counsellor
   *    status would carry a null bucket - counted in `total`, in none of the
   *    five columns, and the band would stop reconciling for exactly the rows
   *    the client asked to see folded into the remainder.
   */
  if (select proisstrict from pg_proc where oid = bucket) then
    problems := array_append(problems,
      'lead_counsellor_bucket is STRICT - a null counsellor status would fold to a NULL bucket instead of to the remainder, and the band would stop adding up to total');
  end if;

  if (select provolatile from pg_proc where oid = bucket) <> 'i' then
    problems := array_append(problems,
      'lead_counsellor_bucket is not IMMUTABLE - it reads nothing, so it must be, and only an IMMUTABLE fold could ever be indexed');
  end if;

  -- It reads no table, so privilege would be privilege for no purpose - the
  -- same point 0099 section 8a makes about lead_registration_date.
  if (select prosecdef from pg_proc where oid = bucket) then
    problems := array_append(problems,
      'lead_counsellor_bucket is SECURITY DEFINER - it reads no table and needs no privilege');
  end if;

  -- ⚠ THE STORED SPELLING IS `search_path=""`, NOT `search_path=` - Postgres
  -- QUOTES the empty value. 0099 section 8a's note records this failing on a
  -- function that WAS pinned.
  if not exists (
    select 1 from pg_proc p
     where p.oid = bucket
       and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
  ) then
    problems := array_append(problems, 'lead_counsellor_bucket does not pin search_path to empty');
  end if;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = 'lead_counsellor_bucket') <> 1 then
    problems := array_append(problems,
      'lead_counsellor_bucket has more than one overload - PostgREST answers PGRST203 and every call fails');
  end if;

  /*
   * 5b. ⚠ THE FOLD, EXERCISED RATHER THAN INSPECTED. This is the whole feature:
   *     a wrong answer here is a wrong column on a report the client prints,
   *     and no signature, grant or body check would notice. Every case below is
   *     one the spec names by hand.
   */
  foreach needle in array array[
      -- The client's own spellings.
      'Interested', 'Not Interested', 'Follow-up', 'Interested Lead',
      -- Meritto's uppercase, which is what the file actually carries.
      'INTERESTED', 'NOT INTERESTED', 'FOLLOW UP', 'INTERESTED LEAD',
      -- Space and hyphen equivalent, in both directions, plus neither.
      'Follow Up', 'follow-up', 'FollowUp', 'not-interested', 'Not-Interested'
    ]::text[] loop
    if public.lead_counsellor_bucket(needle) = 'Other / Not Set' then
      problems := array_append(problems, format(
        'lead_counsellor_bucket(%L) folded to the remainder - the normaliser is not case- and separator-insensitive', needle));
    end if;
  end loop;

  -- And each of the four lands in its OWN bucket, which is the half the loop
  -- above cannot see.
  if public.lead_counsellor_bucket('INTERESTED') <> 'Interested'
     or public.lead_counsellor_bucket('interested') <> 'Interested' then
    problems := array_append(problems, 'lead_counsellor_bucket does not fold Interested to Interested');
  end if;
  if public.lead_counsellor_bucket('NOT INTERESTED') <> 'Not Interested'
     or public.lead_counsellor_bucket('not-interested') <> 'Not Interested' then
    problems := array_append(problems, 'lead_counsellor_bucket does not fold Not Interested to its own bucket');
  end if;
  if public.lead_counsellor_bucket('FOLLOW UP') <> 'Follow-up'
     or public.lead_counsellor_bucket('Follow-up') <> 'Follow-up' then
    problems := array_append(problems, 'lead_counsellor_bucket does not fold Follow up to Follow-up');
  end if;
  if public.lead_counsellor_bucket('INTERESTED LEAD') <> 'Interested Lead' then
    problems := array_append(problems, 'lead_counsellor_bucket does not fold Interested Lead to its own bucket');
  end if;

  /*
   * ⚠ THE WHOLE-VALUE RULE, AND THESE THREE ARE THE POINT OF THE WHOLE FILE.
   * "Interested" must NOT swallow "Interested Lead" (a kept column of its own)
   * or "Interested in KU Course" (the remainder). A prefix match would put all
   * three under one heading and the band would STILL add up, so nothing on
   * screen would say it was wrong.
   */
  if public.lead_counsellor_bucket('Interested Lead') = 'Interested' then
    problems := array_append(problems,
      'lead_counsellor_bucket matched "Interested Lead" as "Interested" - the normaliser is matching a PREFIX, and two columns the client asked to keep separate have been merged');
  end if;
  if public.lead_counsellor_bucket('Interested in KU Course') <> 'Other / Not Set' then
    problems := array_append(problems,
      'lead_counsellor_bucket did not fold "Interested in KU Course" to the remainder - it is matching a PREFIX of Interested');
  end if;
  if public.lead_counsellor_bucket('Not Interested') = 'Interested' then
    problems := array_append(problems,
      'lead_counsellor_bucket matched "Not Interested" as "Interested" - Not Interested is its own column and is NEVER merged');
  end if;

  -- The remainder claims the junk the client named, a blank, a whitespace-only
  -- cell and a NULL. These five are what "Other / Not Set" means.
  foreach needle in array array[
      'Invalid', 'Duplicate Lead', 'Prospect 2027', 'Lateral Entry', 'Contacted', ''
    ]::text[] loop
    if public.lead_counsellor_bucket(needle) <> 'Other / Not Set' then
      problems := array_append(problems, format(
        'lead_counsellor_bucket(%L) is %L and not the remainder - a value nobody allowlisted has been given a column of its own',
        needle, public.lead_counsellor_bucket(needle)));
    end if;
  end loop;

  if public.lead_counsellor_bucket(null) <> 'Other / Not Set' then
    problems := array_append(problems, format(
      'lead_counsellor_bucket(null) is %L and not the remainder - a lead with no counsellor status would be in total and in no column',
      coalesce(public.lead_counsellor_bucket(null), '(null)')));
  end if;
  if public.lead_counsellor_bucket('   ') <> 'Other / Not Set' then
    problems := array_append(problems,
      'lead_counsellor_bucket("   ") is not the remainder - a whitespace-only cell would get a column of its own');
  end if;

  /*
   * ⚠ IT EMITS FIVE VALUES AND ONLY FIVE. The UI's column list is a FIXED five
   * read from `COUNSELLOR_BUCKETS`, so a sixth bucket name here would be a
   * figure with no column - in `total`, in no cell, and the band would stop
   * reconciling with nothing on screen to explain the gap. This is the
   * assertion that makes the TypeScript constant safe to be a literal list.
   */
  select string_agg(distinct b, ', ' order by b) into got
    from (
      select public.lead_counsellor_bucket(v) as b
        from unnest(array[
          'Interested', 'INTERESTED', 'Not Interested', 'NOT INTERESTED',
          'Follow-up', 'FOLLOW UP', 'Interested Lead', 'INTERESTED LEAD',
          'Invalid', 'Duplicate Lead', 'Prospect 2027', 'Lateral Entry',
          'Interested in KU Course', '', '   ', null
        ]) as v
    ) s;
  if got <> 'Follow-up, Interested, Interested Lead, Not Interested, Other / Not Set' then
    problems := array_append(problems, format(
      'lead_counsellor_bucket emits %L, which is not the five buckets COUNSELLOR_BUCKETS in src/lib/leads-report-v2.ts renders as columns', got));
  end if;

  /*
   * 5c. ⚠ BOTH CALLERS GO THROUGH THE FUNCTION. If either body stops calling
   *     it, the grid and the drill-down are answering different questions and
   *     a clicked column lists a different set from the figure that opened it -
   *     the one failure this drill-down exists not to have. It is cheaper to
   *     assert the shared call than to assert two copies of a predicate agree,
   *     which is what 0099 section 8g has to do for payment and verification.
   */
  if gridbody not like '%lead_counsellor_bucket%' then
    problems := array_append(problems,
      'leads_report_v2 no longer buckets counsellor_status - the band would go back to one column per raw spelling');
  end if;
  if rowsbody not like '%lead_counsellor_bucket%' then
    problems := array_append(problems,
      'lead_rows no longer buckets counsellor_status - clicking "Other / Not Set" would match the literal string and open an empty panel under a four-figure count');
  end if;

  -- ⚠ AND THE GRID NO LONGER KEYS A COUNSELLOR BLANK AS THE SENTINEL. 0099
  --   section 8e checks `(not set)` is still SOMEWHERE in this body; after this
  --   file the only thing that may carry it is form_pairs, so check the pair of
  --   facts rather than just the one.
  if gridbody like '%coalesce(nullif(btrim(i.counsellor_status)%' then
    problems := array_append(problems,
      'leads_report_v2 still keys a blank counsellor_status as the `(not set)` sentinel - the client asked for blanks to fold into Other / Not Set');
  end if;
  if gridbody not like '%(not set)%'
     or gridbody not like '%nullif(btrim(i.form_initiated)%' then
    problems := array_append(problems,
      'leads_report_v2''s form_initiated band no longer keys a blank as `(not set)` - Lead Disposition is meant to stay fully dynamic and 0105 touches none of it');
  end if;

  -- form_initiated keeps its blank door. The flag is in the signature for it
  -- and for nothing else now.
  if rowsbody not like '%p_value_null%' then
    problems := array_append(problems,
      'lead_rows no longer takes the null-flag predicate - the form_initiated "(not set)" column would then open on the sentinel STRING and match a value literally spelled that way');
  end if;
  if rowsbody not like '%nullif(btrim(coalesce(l.form_initiated%' then
    problems := array_append(problems,
      'lead_rows no longer opens the form_initiated blank column on the predicate');
  end if;

  /*
   * 5d. ⚠ EVERYTHING 0105 PROMISED NOT TO TOUCH, RE-CHECKED HERE. 0099 section
   *     8 only runs on ITS OWN fresh apply, and these two bodies have just been
   *     rewritten - so a file whose header says "scoping and masking are copied
   *     byte for byte" has to prove it in the same transaction, or the promise
   *     is only a comment.
   */
  if gridbody not like '%supervises%' or rowsbody not like '%supervises%' then
    problems := array_append(problems,
      '0105 dropped supervises() from one of the two bodies it replaced - as DEFINER functions they would report every rep to every caller');
  end if;
  if gridbody not like '%is_rep()%' or rowsbody not like '%is_rep()%' then
    problems := array_append(problems, '0105 dropped the is_rep() exclusion from one of the two bodies it replaced');
  end if;
  if gridbody not like '%s.is_active%' or rowsbody not like '%s.is_active%' then
    problems := array_append(problems, '0105 dropped the lead_sources.is_active requirement from one of the two bodies it replaced');
  end if;
  if gridbody not like '%from scope sc%' or gridbody not like '%left join fixed%' then
    problems := array_append(problems,
      '0105 rewrote leads_report_v2 to join the mapping the natural way round - see 0099''s fan-out rule and 0097 section 4');
  end if;
  if gridbody not like '%as materialized%' or rowsbody not like '%as materialized%' then
    problems := array_append(problems,
      '0105 dropped `as materialized` from one of the two bodies - Postgres may then inline the CTE and re-evaluate it per probe, which is 0097''s bug');
  end if;
  if gridbody not like '%jsonb_object_agg%' then
    problems := array_append(problems, '0105 lost the stacked jsonb_object_agg from leads_report_v2');
  end if;
  if rowsbody not like '%case when m.masked or not v_admin then null else m.email%'
     or rowsbody not like '%case when m.masked or not v_admin then null else m.mobile%' then
    problems := array_append(problems,
      '0105 lost lead_rows'' SQL mask on email or mobile - the mask is the database''s job here, not a component''s');
  end if;
  if rowsbody not like '%then null else l.email end)%' then
    problems := array_append(problems,
      '0105 lost lead_rows'' search against the MASKED email expression - a masked row would be findable by the address it is hiding');
  end if;
  if rowsbody not like '%count(*) over ()%' then
    problems := array_append(problems,
      '0105 lost lead_rows'' total_count over the matched set - the panel could not check itself against the clicked figure');
  end if;

  -- ⚠ THE VERIFICATION COUNTS STAY IN SQL. Only the screen and the sheet stop
  --   printing the "Not Set" column; the count is what makes the other four
  --   reconcile to `total`, and a reader of the code half could easily conclude
  --   the SQL should go too.
  foreach needle in array array[
      '''MOBILE VERIFIED''', '''EMAIL VERIFIED''', '''BOTH VERIFIED''', '''NOT VERIFIED''',
      '''Payment Approved'', ''Approved''', '''Payment Pending'', ''Pending'''
    ]::text[] loop
    if position(needle in gridbody) = 0 then
      problems := array_append(problems, format('0105 lost the predicate %s from leads_report_v2', needle));
    end if;
    if position(needle in rowsbody) = 0 then
      problems := array_append(problems, format('0105 lost the predicate %s from lead_rows', needle));
    end if;
  end loop;
  if gridbody not like '%verification_not_set%' or rowsbody not like '%verification_not_set%' then
    problems := array_append(problems,
      '0105 removed the verification "not set" REMAINDER from SQL - only the COLUMN was dropped; the count is what makes the other four verification figures add up to total');
  end if;

  -- 5e. Properties and OUT columns of the two replaced functions, unchanged. A
  --     `create or replace` cannot change the OUT columns (42P13), so this is
  --     really a check that neither was quietly dropped and recreated.
  if not (select prosecdef from pg_proc where oid = grid)
     or not (select prosecdef from pg_proc where oid = rows_fn) then
    problems := array_append(problems, '0105 left leads_report_v2 or lead_rows SECURITY INVOKER - a team lead would read an empty report');
  end if;
  if (select provolatile from pg_proc where oid = grid) <> 's'
     or (select provolatile from pg_proc where oid = rows_fn) <> 's' then
    problems := array_append(problems, '0105 left leads_report_v2 or lead_rows non-STABLE');
  end if;
  for needle in select unnest(array['leads_report_v2', 'lead_rows']) loop
    if not exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = needle
         and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
    ) then
      problems := array_append(problems, format('%s no longer pins search_path to empty', needle));
    end if;
    if (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname = needle) <> 1 then
      problems := array_append(problems, format(
        '%s has more than one overload - PostgREST answers PGRST203 and every call fails', needle));
    end if;
  end loop;

  if (select coalesce(proargnames, '{}'::text[]) from pg_proc where oid = grid) <> array[
       'p_sources', 'p_programs', 'p_verification', 'p_form_initiated',
       'p_payment', 'p_cities', 'p_states', 'p_counsellor_status',
       'p_counsellor_name', 'p_from', 'p_to',
       'rep_id', 'rep_name', 'source_name', 'total', 'approved', 'pending',
       'mobile_verified', 'email_verified', 'both_verified', 'not_verified',
       'verification_not_set', 'counsellor_statuses', 'form_initiations'
     ]::text[] then
    problems := array_append(problems,
      'leads_report_v2''s parameters and columns are no longer 0099''s - 0105 may change the body and nothing else');
  end if;

  -- 5f. Grants, both halves, on all three. The two replaced functions keep
  --     their ACL through `create or replace`; this is what would catch a
  --     future drop-and-create that forgot to re-grant.
  foreach needle in array array[
      'public.lead_counsellor_bucket(text)',
      'public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)',
      'public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)'
    ]::text[] loop
    if has_function_privilege('anon', needle, 'EXECUTE') then
      problems := array_append(problems, format('anon can execute %s', needle));
    end if;
    if not has_function_privilege('authenticated', needle, 'EXECUTE') then
      problems := array_append(problems, format('authenticated cannot execute %s', needle));
    end if;
  end loop;

  -- 5g. Still no user trigger on public.leads. 0099 section 8k and 0097 section
  --     5j make the argument; this file rewrites two functions that read that
  --     table, so it is the right place to re-check.
  if exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.leads'::regclass
       and not t.tgisinternal
  ) then
    problems := array_append(problems,
      'public.leads has a user trigger - it fires once per uploaded row inside replace_leads(), which is the path 0097 spent a migration making fast');
  end if;

  -- 5h. The filter picker still offers every RAW value. The allowlist decides
  --     which values get a COLUMN, never which exist - see the header.
  if (select prosrc from pg_proc
       where oid = to_regprocedure('public.leads_report_summary(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)'))
      not like '%''counsellorStatus''%' then
    problems := array_append(problems,
      'leads_report_summary no longer offers counsellorStatus as a filter option - the allowlist is about columns, not about which values a reader may filter to');
  end if;

  if cardinality(problems) > 0 then
    raise exception E'0105 did not apply the way it was meant to:\n  - %',
      array_to_string(problems, E'\n  - ');
  end if;
end
$$;
