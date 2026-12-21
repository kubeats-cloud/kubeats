-- =============================================================================
-- KUbeats - DOWN migration 0105
--
-- Puts the Counsellor Status band back to 0099's behaviour: ONE COLUMN PER
-- DISTINCT RAW SPELLING, with a blank keyed `(not set)` and that column opening
-- on `p_value_null`. Two function bodies back to 0099's text, then
-- `public.lead_counsellor_bucket(text)` dropped.
--
-- ⚠ READ THIS BEFORE RUNNING IT: THE CODE HAS TO GO BACK TOO, AND IT GOES BACK
-- SECOND
--
-- 0105 is deploy-coupled MIGRATION-FIRST, so its rollback is the mirror:
-- the BUILD must be rolled back FIRST, then this file. The build that shipped
-- with 0105 asks the grid for five fixed columns by name - Interested, Not
-- Interested, Follow-up, Interested Lead, Other / Not Set. Against a grid this
-- file has restored, four of those still find a raw key of the same spelling
-- (so they read a figure) and "Other / Not Set" reads 0 on every row, while
-- every other spelling in the data is counted in `total` and in NO column. The
-- band would stop adding up with nothing on screen to explain the gap. Clicking
-- "Other / Not Set" would send that string as `p_value` to a restored
-- `lead_rows()` doing raw equality and open an empty panel.
--
-- So: `git revert` the 0105 commit, wait for the build to go out, then run this.
-- The reverse order is survivable for minutes; this one is not.
--
-- ⚠ WHAT COMES BACK, AND IT IS WHAT THE CLIENT ASKED TO BE RID OF. 0099's band
-- is a column for every value in the export - Invalid, Duplicate Lead, Prospect
-- 2027, Lateral Entry and twenty more. That is the state this restores, and it
-- is a state somebody read a report in and complained about. Run this only
-- because something about the replaced BODIES turns out to be wrong; if the
-- complaint is about WHICH statuses are on the allowlist, edit the `when` list
-- in a new migration instead - that is a three-line change and this is not.
--
-- ⚠ WHAT IT DOES NOT TOUCH, AND MUST NOT
--
--   Role scoping and the mask. Both bodies are 0099's, which carry
--   `supervises()`, `not is_rep()`, `s.is_active`, the two raises in
--   `lead_rows()` and the SQL mask on email and mobile. §3 asserts every one of
--   them is still there, as carefully as 0105 §5d does - a rollback that
--   quietly loosened the boundary would be worse than the thing it undid.
--
--   Lead Disposition. `form_initiated` was fully dynamic before 0105 and after
--   it; nothing here moves it either.
--
--   The verification counts, the payment split, every filter, both indexes, the
--   OUT columns, the grants, DEFINER, STABLE and the empty search_path.
--
--   `leads_report_summary()`, which 0105 never touched.
--
--   The Verification "Not Set" COLUMN. That half of the release was CODE-ONLY -
--   the count never left SQL - so `git revert` is the whole of its rollback and
--   there is nothing in this file for it.
--
-- ⚠ `create or replace`, SO THE GRANTS SURVIVE. The OUT columns are unchanged
-- in both directions, so Postgres does not raise 42P13 and `authenticated`
-- never loses EXECUTE mid-rollback.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction. Guarded on the BODIES and on the dropped function,
--   because the SHAPE does not move - a signature check cannot tell "rolled
--   back" from "applied".
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. leads_report_v2() - 0099 section 4's body, verbatim
--
-- `counsellor_pairs` keys the RAW trimmed value again, with `(not set)` for a
-- blank. Every other line is 0099's and was 0105's too.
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


-- -----------------------------------------------------------------------------
-- 2. lead_rows() - 0099 section 6's body, verbatim
--
-- The `counsellor_status` branch matches the RAW trimmed value again and opens
-- the blank column on `p_value_null`. Every other line is 0099's.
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
-- 3. The allowlist function itself
--
-- Dropped LAST, after both callers have stopped naming it. Postgres does not
-- track a function-to-function dependency, so the order is for the reader
-- rather than for the planner - but a reader who stops this file half way
-- through has a database that still works either way round only if the drop is
-- the last thing in it.
--
-- `drop function` and not `if exists`: this file's whole job is to undo 0105,
-- and a 0105 that did not create it is a 0105 that did not apply.
-- -----------------------------------------------------------------------------
drop function public.lead_counsellor_bucket(text);


-- -----------------------------------------------------------------------------
-- 4. Prove the rollback landed
--
-- Guarded on the BODIES, because the signatures and the OUT columns are
-- identical in both directions - a shape check cannot tell "rolled back" from
-- "applied". And guarded on the boundary, every clause of it, for the reason
-- the header gives: the one way a rollback could do real harm is by restoring
-- a body that is 0099's in every respect except the scoping.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  grid     oid;
  rows_fn  oid;
  gridbody text;
  rowsbody text;
  needle   text;
begin
  grid    := to_regprocedure('public.leads_report_v2(text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  rows_fn := to_regprocedure('public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');

  if grid is null or rows_fn is null then
    raise exception
      '0105 rollback did not apply cleanly: leads_report_v2 or lead_rows is missing';
  end if;

  select prosrc into gridbody from pg_proc where oid = grid;
  select prosrc into rowsbody from pg_proc where oid = rows_fn;

  -- 4a. The bucket function is gone, and neither body still reaches for it. A
  --     body that named a dropped function would fail at RUN time, on a
  --     client's screen, rather than here.
  if to_regprocedure('public.lead_counsellor_bucket(text)') is not null then
    problems := array_append(problems, 'public.lead_counsellor_bucket(text) still exists - 0105 was not rolled back');
  end if;
  if gridbody like '%lead_counsellor_bucket%' then
    problems := array_append(problems,
      'leads_report_v2 still calls lead_counsellor_bucket() - every call would fail with 42883 once the function is dropped');
  end if;
  if rowsbody like '%lead_counsellor_bucket%' then
    problems := array_append(problems,
      'lead_rows still calls lead_counsellor_bucket() - every counsellor drill-down would fail with 42883');
  end if;

  -- 4b. 0099's band is back: a blank counsellor status keys the sentinel, and
  --     the drill-down opens it on the predicate.
  if gridbody not like '%coalesce(nullif(btrim(i.counsellor_status), ''''), ''(not set)'')%' then
    problems := array_append(problems,
      'leads_report_v2 does not key a blank counsellor_status as `(not set)` - 0099''s dynamic band has not been restored');
  end if;
  if rowsbody not like '%btrim(coalesce(l.counsellor_status, '''')) = btrim(p_value)%' then
    problems := array_append(problems,
      'lead_rows does not match a counsellor column on the RAW trimmed value - 0099''s drill-down has not been restored');
  end if;
  if rowsbody not like '%nullif(btrim(coalesce(l.counsellor_status, '''')), '''') is null%' then
    problems := array_append(problems,
      'lead_rows does not open the blank counsellor column on p_value_null - that column would match the sentinel STRING instead');
  end if;

  -- 4c. The boundary, clause by clause. See the header.
  if gridbody not like '%supervises%' or rowsbody not like '%supervises%' then
    problems := array_append(problems,
      'the rollback restored a body with no supervises() - as DEFINER functions they would report every rep to every caller');
  end if;
  if gridbody not like '%is_rep()%' or rowsbody not like '%is_rep()%' then
    problems := array_append(problems, 'the rollback restored a body with no is_rep() exclusion');
  end if;
  if gridbody not like '%s.is_active%' or rowsbody not like '%s.is_active%' then
    problems := array_append(problems, 'the rollback restored a body that no longer requires lead_sources.is_active');
  end if;
  if rowsbody not like '%case when m.masked or not v_admin then null else m.email%'
     or rowsbody not like '%case when m.masked or not v_admin then null else m.mobile%' then
    problems := array_append(problems,
      'the rollback restored a lead_rows with no SQL mask on email or mobile');
  end if;
  if rowsbody not like '%then null else l.email end)%' then
    problems := array_append(problems,
      'the rollback restored a lead_rows whose search no longer reads the MASKED email expression');
  end if;
  if rowsbody not like '%count(*) over ()%' then
    problems := array_append(problems, 'the rollback restored a lead_rows with no total_count over the matched set');
  end if;

  -- 4d. The structural properties 0099 asserted, re-checked because both
  --     bodies have just been rewritten again.
  if gridbody not like '%from scope sc%' or gridbody not like '%left join fixed%' then
    problems := array_append(problems,
      'the rollback restored a leads_report_v2 that joins the mapping the natural way round - see 0099''s fan-out rule');
  end if;
  if gridbody not like '%as materialized%' or rowsbody not like '%as materialized%' then
    problems := array_append(problems, 'the rollback dropped `as materialized` from one of the two bodies');
  end if;
  if gridbody not like '%jsonb_object_agg%' then
    problems := array_append(problems, 'the rollback lost the stacked jsonb_object_agg from leads_report_v2');
  end if;
  if gridbody not like '%nullif(btrim(i.form_initiated)%'
     or rowsbody not like '%nullif(btrim(coalesce(l.form_initiated%' then
    problems := array_append(problems,
      'the rollback disturbed the form_initiated band, which 0105 never touched in either direction');
  end if;

  foreach needle in array array[
      '''MOBILE VERIFIED''', '''EMAIL VERIFIED''', '''BOTH VERIFIED''', '''NOT VERIFIED''',
      '''Payment Approved'', ''Approved''', '''Payment Pending'', ''Pending'''
    ]::text[] loop
    if position(needle in gridbody) = 0 then
      problems := array_append(problems, format('the rollback lost the predicate %s from leads_report_v2', needle));
    end if;
    if position(needle in rowsbody) = 0 then
      problems := array_append(problems, format('the rollback lost the predicate %s from lead_rows', needle));
    end if;
  end loop;

  if not (select prosecdef from pg_proc where oid = grid)
     or not (select prosecdef from pg_proc where oid = rows_fn) then
    problems := array_append(problems, 'the rollback left leads_report_v2 or lead_rows SECURITY INVOKER');
  end if;
  if (select provolatile from pg_proc where oid = grid) <> 's'
     or (select provolatile from pg_proc where oid = rows_fn) <> 's' then
    problems := array_append(problems, 'the rollback left leads_report_v2 or lead_rows non-STABLE');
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
      problems := array_append(problems, format('%s has more than one overload', needle));
    end if;
  end loop;

  -- 4e. Grants, both halves, on the two restored functions.
  foreach needle in array array[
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

  if cardinality(problems) > 0 then
    raise exception E'0105 rollback did not apply the way it was meant to:\n  - %',
      array_to_string(problems, E'\n  - ');
  end if;
end
$$;
