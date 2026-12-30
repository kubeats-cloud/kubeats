-- =============================================================================
-- KUbeats - migration 0108: DAAT and KUAT attendance on a lead
--
-- LeadOps is adding two columns to the file an admin uploads on Manage leads:
-- "DAAT Attendance" and "KUAT Attendance". This gives them somewhere to land
-- and lets the report's drill-down read them back.
--
--   public.leads            two nullable text columns
--   public.replace_leads()  carries them - 0097 section 4's body plus two fields
--   public.lead_rows()      returns them - 0105 section 3's body plus two columns
--
-- PRESENT -> STORED, ABSENT -> NULL, AND NOTHING EVER REFUSED. `->>` on a key
-- the payload does not carry is null, so every file uploaded today, and every
-- batch staged by the build before this one, commits exactly as it did.
--
-- ⚠ TEXT, VERBATIM. No vocabulary, no boolean, no CHECK: 0081's rule for "Exam
-- Given", which reads like a boolean and is not one. Whatever LeadOps writes is
-- what the panel shows. A lead belongs to one entity, so one of the two is
-- normally blank; that is LeadOps' rule and nothing here enforces it.
--
-- ⚠ NOT MASKED. Attendance is not how to contact anybody. The mask stays on
-- email and mobile and on nothing else.
--
-- ⚠ THE UPLOAD MECHANICS ARE NOT TOUCHED. begin / the browser's direct slice
-- insert / commit are not in this file. replace_leads() gains two reads off a
-- row it had already parsed: no lookup, no function call, no other table, which
-- is the rule 0097 left behind.
--
-- ⚠ lead_rows() IS DROPPED AND RECREATED, because a function's OUT columns
-- cannot be changed in place (42P13). The drop takes its ACL and its comment;
-- section 4 restores both and section 5 checks. One transaction, so no caller
-- ever finds it missing.
--
-- NOT CHANGED: my_leads() (the rep's list keeps its twenty columns),
-- leads_report(), leads_report_v2(), leads_report_summary(), student_leads.
--
-- ORDER: MIGRATION FIRST, THEN THE CODE. Applied early it is inert - the running
-- build sends neither key and ignores the two extra columns. Code first does not
-- break either, but it is SILENT: an upload carrying the columns would commit
-- with both values dropped, and only a re-upload would bring them back.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste this whole file ->
--   Run. One transaction; a second run stops at section 0 and changes nothing.
--   Undo with supabase/rollbacks/0108_lead_attendance_down.sql.
-- =============================================================================

begin;


-- -----------------------------------------------------------------------------
-- 0. Once only, and only on top of 0097 and 0105
--
-- This file retypes two whole bodies. Over an older one it would quietly bring
-- in 0097's or 0105's half as well, so it refuses instead.
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'leads'
       and column_name in ('daat_attendance', 'kuat_attendance')
  ) then
    raise exception '0108 is already applied: public.leads already has an attendance column';
  end if;

  if to_regprocedure('public.replace_leads(jsonb,text[])') is null
     or position('catalogue as materialized' in
          (select prosrc from pg_proc
            where oid = to_regprocedure('public.replace_leads(jsonb,text[])'))) = 0 then
    raise exception '0108 needs 0097: apply supabase/migrations/0097_revert_header_overrides.sql first';
  end if;

  if to_regprocedure('public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)') is null
     or to_regprocedure('public.lead_counsellor_bucket(text)') is null then
    raise exception '0108 needs 0105: apply supabase/migrations/0105_leads_report_counsellor_allowlist.sql first';
  end if;
end $$;


-- -----------------------------------------------------------------------------
-- 1. The columns
--
-- No default: null means "this upload did not say", and a default would write a
-- value into every existing lead as though the spreadsheet had.
-- -----------------------------------------------------------------------------
alter table public.leads add column daat_attendance text;
alter table public.leads add column kuat_attendance text;

comment on column public.leads.daat_attendance is
  'The upload''s "DAAT Attendance" column, verbatim, as free text. NULL when the '
  'file had no such column or the cell was blank. Not contact detail, not masked.';

comment on column public.leads.kuat_attendance is
  'The upload''s "KUAT Attendance" column, verbatim, as free text. NULL when the '
  'file had no such column or the cell was blank. Not contact detail, not masked.';


-- -----------------------------------------------------------------------------
-- 2. replace_leads() - 0097 section 4's body, with two fields added
--
-- ⚠ THREE LISTS AND ALL THREE MUST AGREE: the `parsed` CTE, the insert's column
-- list and the select that fills it. Everything else is 0097's text.
-- -----------------------------------------------------------------------------
create or replace function public.replace_leads(
  p_rows jsonb,
  p_masked_sources text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_masked      text[] := coalesce(p_masked_sources, '{}'::text[]);
  v_new_sources integer := 0;
  v_total       integer := 0;
  v_unassigned  integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can replace the leads list.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The parsed rows must be a JSON array.'
      using errcode = 'check_violation';
  end if;

  -- 2a. Serialise the whole swap against another upload. See 0078 §5a: without
  --     this, two concurrent uploads produce a DOUBLED snapshot and neither
  --     admin is told anything went wrong.
  lock table public.leads in exclusive mode;

  -- 2b. ⚠ BYTE FOR BYTE 0095 §D's, AND DELIBERATELY SO. Learn any source this
  --     spreadsheet introduces, case-insensitively; ONLY EVER ADDS, so a
  --     retired source is not silently un-retired and `first_seen_at` is never
  --     refreshed (0078 §5b). 0097 changes §2d and nothing here: this statement
  --     already runs once over the payload, and its `not exists` is evaluated
  --     over the DISTINCT sources - five rows, not eighty thousand.
  with parsed as (
    select distinct on (lower(btrim(row_value ->> 'source_name')))
           nullif(btrim(row_value ->> 'source_name'), '') as source_name
      from jsonb_array_elements(p_rows) as element(row_value)
     where nullif(btrim(row_value ->> 'source_name'), '') is not null
     order by lower(btrim(row_value ->> 'source_name')),
              nullif(btrim(row_value ->> 'source_name'), '')
  ),
  fresh as (
    select p.source_name
      from parsed p
     where not exists (
       select 1
         from public.lead_sources s
        where lower(btrim(s.name)) = lower(btrim(p.source_name))
     )
  ),
  inserted as (
    insert into public.lead_sources (name)
    select f.source_name
      from fresh f
    on conflict (name) do nothing
    returning 1
  )
  select count(*) into v_new_sources from inserted;

  -- 2c. Out with the old, inside the caller's transaction, so a failure in 2d
  --     leaves the PREVIOUS snapshot standing rather than an empty table.
  delete from public.leads where true;

  /*
   * 2d. Insert the replacement.
   *
   * ⚠ TWENTY-ONE FIELDS, AND THE THREE LISTS MUST AGREE. `parsed` names the
   * JSON keys, the insert names the columns, the select names what fills them;
   * a column present in one and absent from another is either a syntax error
   * (if the counts differ) or - much worse - a silent column shift, which is
   * why the insert spells its column list out rather than relying on table
   * order.
   *
   * The JSON keys are the app's snake_case column names, not the client's
   * headings - `src/lib/validation/lead.ts` has already done that translation
   * by the time a payload reaches here, and `leadRowSchema`'s keys ARE this
   * contract.
   *
   * ⚠ 0097: `catalogue` REPLACES 0095's PER-ROW SCALAR SUBQUERY. One scan of
   * public.lead_sources, materialized, then joined. See this section's header
   * for the plan it replaces and for why `as materialized` is load-bearing.
   */
  with catalogue as materialized (
    select
      -- The key both sides fold to. `lead_sources_name_ci_idx` is UNIQUE over
      -- exactly this expression, which is what makes the join below
      -- one-to-at-most-one; without it a collision would DOUBLE a lead row
      -- rather than raising, which the scalar subquery could not do.
      lower(btrim(s.name)) as key,
      -- The CATALOGUE's spelling, so first spelling still wins for ever.
      s.name               as name,
      -- ⚠ THE MASK, DECIDED PER SOURCE RATHER THAN PER ROW. The admin ticks
      -- the SPREADSHEET's spelling; the row carries the CATALOGUE's. Both are
      -- folded here, seven times, instead of eighty thousand. `exists` rather
      -- than `in (...)` so a null tick is false, not null - `masked` is NOT
      -- NULL and 0095's form raised 23502 on one.
      exists (
        select 1
          from unnest(v_masked) as ticked(masked_name)
         where lower(btrim(ticked.masked_name)) = lower(btrim(s.name))
      )                    as masked
      from public.lead_sources s
  ),
  parsed as (
    select
      -- Folded HERE so the join condition below is a plain column comparison
      -- the planner can hash, not an expression re-evaluated per probe.
      lower(btrim(nullif(btrim(row_value ->> 'source_name'), ''))) as source_key,
      nullif(btrim(row_value ->> 'name'), '')               as name,
      nullif(btrim(row_value ->> 'email'), '')              as email,
      nullif(btrim(row_value ->> 'mobile'), '')             as mobile,
      nullif(btrim(row_value ->> 'state'), '')              as state,
      nullif(btrim(row_value ->> 'city'), '')               as city,
      nullif(btrim(row_value ->> 'user_id'), '')            as user_id,
      nullif(btrim(row_value ->> 'payment_status'), '')     as payment_status,
      nullif(btrim(row_value ->> 'candidate_id'), '')       as candidate_id,
      nullif(btrim(row_value ->> 'programs'), '')           as programs,
      nullif(btrim(row_value ->> 'admission_status'), '')   as admission_status,
      nullif(btrim(row_value ->> 'registration_date'), '')   as registration_date,
      nullif(btrim(row_value ->> 'verification_status'), '') as verification_status,
      nullif(btrim(row_value ->> 'form_initiated'), '')      as form_initiated,
      nullif(btrim(row_value ->> 'application_id'), '')      as application_id,
      nullif(btrim(row_value ->> 'counsellor_status'), '')   as counsellor_status,
      nullif(btrim(row_value ->> 'counsellor_name'), '')     as counsellor_name,
      nullif(btrim(row_value ->> 'exam_given'), '')          as exam_given,
      nullif(btrim(row_value ->> 'interview_given'), '')     as interview_given,
      -- 0108: optional. `->>` on a key the payload does not carry is null.
      nullif(btrim(row_value ->> 'daat_attendance'), '')     as daat_attendance,
      nullif(btrim(row_value ->> 'kuat_attendance'), '')     as kuat_attendance
      from jsonb_array_elements(p_rows) as element(row_value)
  ),
  written as (
    insert into public.leads (
      source_name, name, email, mobile, state, city,
      user_id, payment_status, candidate_id, programs, admission_status,
      registration_date, verification_status, form_initiated, application_id,
      counsellor_status, counsellor_name, exam_given, interview_given,
      daat_attendance, kuat_attendance,
      masked
    )
    select
      c.name, p.name, p.email, p.mobile, p.state, p.city,
      p.user_id, p.payment_status, p.candidate_id, p.programs, p.admission_status,
      p.registration_date, p.verification_status, p.form_initiated, p.application_id,
      p.counsellor_status, p.counsellor_name, p.exam_given, p.interview_given,
      p.daat_attendance, p.kuat_attendance,
      -- No match - a blank source, or one nothing holds - is false here and
      -- null in c.name, which IS the admin-only Unassigned bucket.
      coalesce(c.masked, false)
      from parsed p
      -- ⚠ LEFT, not inner. An unmatched row must still be imported, into
      -- Unassigned; an inner join would silently DROP every blank-source lead.
      left join catalogue c on c.key = p.source_key
    returning source_name
  )
  select count(*), count(*) filter (where source_name is null)
    into v_total, v_unassigned
    from written;

  return jsonb_build_object(
    'total', v_total,
    'unassigned', v_unassigned,
    'new_sources', v_new_sources
  );
end;
$$;

comment on function public.replace_leads(jsonb, text[]) is
  'Admin-only atomic replacement of the whole leads snapshot. Adds any unknown '
  'SOU to lead_sources (never un-retiring one), deletes every lead, inserts the '
  'payload, and resolves a blank or unknown source to NULL (Unassigned). '
  'Carries twenty-one spreadsheet columns: 0078''s eleven, 0081''s eight Format '
  'ones and 0108''s two OPTIONAL attendance ones, null when the file has no such '
  'column. Returns {total, unassigned, new_sources}. Source identity is '
  'CASE-INSENSITIVE (0095): a spelling matching an existing row under '
  'lower(btrim(name)) reuses that row''s name, and the mask ticks are folded '
  'the same way. First spelling wins - an upload never renames a source. 0097 '
  'made that resolution SET-BASED: one materialized scan of lead_sources, '
  'joined to the parsed rows, in place of a scalar subquery the planner ran '
  'twice per lead row. Its cost is now bounded by how many sources exist, not '
  'by how many rows were uploaded - which is what stopped an 80,000-row export '
  'outliving the API gateway and rolling back.';

revoke all on function public.replace_leads(jsonb, text[]) from public;
revoke all on function public.replace_leads(jsonb, text[]) from anon;
grant execute on function public.replace_leads(jsonb, text[]) to authenticated;


-- -----------------------------------------------------------------------------
-- 3. lead_rows() - 0105 section 3's body, with two OUT columns added
--
-- The gate, the raises, the mask, the search, every predicate and the order are
-- 0105's text. Attendance is not searchable and is not a filter.
-- -----------------------------------------------------------------------------
drop function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date);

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
  /** 0108. Verbatim from the upload; NULL when the file had no such column. */
  daat_attendance     text,
  kuat_attendance     text,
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
         -- 0108: attendance is not contact detail, so neither is masked.
         m.daat_attendance,
         m.kuat_attendance,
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
  'and resolves to the count''s own predicate here rather than in the UI. For '
  'p_field = ''counsellor_status'' the p_value is one of the five bucket names '
  'public.lead_counsellor_bucket() emits and is matched through that same '
  'function, so "Other / Not Set" opens every non-allowlisted AND blank lead; '
  'p_value_null remains the blank door for ''form_initiated'' only. email and '
  'mobile are NULL when the row was masked OR the caller is not an admin '
  '(CLAUDE.md: a supervisor sees figures, never a phone number), and the search '
  'reads those masked expressions so a hidden value cannot be confirmed by '
  'typing it. SECURITY DEFINER; raises for a rep and for a rep the caller does '
  'not supervise. Carries DAAT and KUAT attendance unmasked: not '
  'contact detail. See migrations 0099, 0105 and 0108.';


-- -----------------------------------------------------------------------------
-- 4. The grants the drop took. 0099 section 7's three statements.
-- -----------------------------------------------------------------------------
revoke all on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from public;
revoke all on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) from anon;
grant execute on function public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date) to authenticated;


-- -----------------------------------------------------------------------------
-- 5. Prove it landed the way it was meant to
--
-- Structural only: proving the write would mean a migration that deletes every
-- lead. The behaviour is in tests/integration/leads.test.ts.
-- -----------------------------------------------------------------------------
do $$
declare
  problems text[] := '{}';
  repl     oid := to_regprocedure('public.replace_leads(jsonb,text[])');
  rows_fn  oid := to_regprocedure('public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)');
  replbody text;
  rowsbody text;
  needle   text;
begin
  if repl is null or rows_fn is null then
    raise exception '0108 did not apply cleanly: replace_leads or lead_rows is missing';
  end if;
  select prosrc into replbody from pg_proc where oid = repl;
  select prosrc into rowsbody from pg_proc where oid = rows_fn;

  foreach needle in array array['daat_attendance', 'kuat_attendance']::text[] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'leads' and column_name = needle
         and data_type = 'text' and is_nullable = 'YES' and column_default is null
    ) then
      problems := array_append(problems, format(
        'public.leads.%s is not a plain nullable text column - a file without it would be refused or misreported', needle));
    end if;

    -- All three lists. Two of three is a value parsed and never written.
    if position('row_value ->> ''' || needle || '''' in replbody) = 0
       or position('p.' || needle in replbody) = 0
       or array_length(string_to_array(replbody, needle), 1) - 1 <> 4 then
      problems := array_append(problems, format(
        'replace_leads does not carry %s through all three of its lists', needle));
    end if;

    if position('m.' || needle in rowsbody) = 0
       or not (select needle = any(proargnames) from pg_proc where oid = rows_fn) then
      problems := array_append(problems, format('lead_rows does not return %s', needle));
    end if;
  end loop;

  -- Neither function may have lost its privilege model or its pinned path. The
  -- two are DELIBERATELY different: replace_leads() is INVOKER so every leads
  -- policy applies inside it; lead_rows() is DEFINER with its own raises.
  if (select prosecdef from pg_proc where oid = repl) then
    problems := array_append(problems, 'replace_leads is SECURITY DEFINER, not INVOKER');
  end if;
  if not (select prosecdef from pg_proc where oid = rows_fn) then
    problems := array_append(problems, 'lead_rows is SECURITY INVOKER - a team lead would open an empty panel');
  end if;
  if (select provolatile from pg_proc where oid = rows_fn) <> 's' then
    problems := array_append(problems, 'lead_rows is not STABLE');
  end if;
  foreach needle in array array['replace_leads', 'lead_rows']::text[] loop
    -- The stored spelling is `search_path=""`, quotes included - 0099 section 8a.
    if not exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = needle
         and 'search_path=""' = any(coalesce(p.proconfig, '{}'::text[]))
    ) then
      problems := array_append(problems, format('%s does not pin search_path to empty', needle));
    end if;
    if (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname = needle) <> 1 then
      problems := array_append(problems, format(
        '%s has more than one overload - PostgREST answers PGRST203 and every call fails', needle));
    end if;
  end loop;

  -- What a retyped replace_leads() must still carry, each for the reason 0097
  -- section 5h gives. A body missing one of these works perfectly on a small
  -- file and fails, or leaks, on the client's.
  foreach needle in array array[
      'catalogue as materialized',
      'left join catalogue c on c.key = p.source_key',
      'unnest(v_masked)',
      'lock table public.leads in exclusive mode',
      'on conflict (name) do nothing',
      'delete from public.leads where true',
      'public.is_admin()',
      '''unassigned'''
    ]::text[] loop
    if position(needle in replbody) = 0 then
      problems := array_append(problems, format('replace_leads lost: %s', needle));
    end if;
  end loop;

  -- And lead_rows(): the scope, both raises, the mask, the search that reads the
  -- mask, the counsellor bucket and the total the panel checks itself against.
  foreach needle in array array[
      'public.supervises(m.rep_id)',
      'public.supervises(p_rep)',
      'public.is_rep()',
      's.is_active',
      'as materialized',
      'case when m.masked or not v_admin then null else m.email  end',
      'case when m.masked or not v_admin then null else m.mobile end',
      'then null else l.email end)',
      'then null else l.mobile end)',
      'public.lead_counsellor_bucket(l.counsellor_status)',
      'verification_not_set',
      'count(*) over ()'
    ]::text[] loop
    if position(needle in rowsbody) = 0 then
      problems := array_append(problems, format('lead_rows lost: %s', needle));
    end if;
  end loop;

  -- lead_rows() was DROPPED, so its ACL went with it. Said for both.
  foreach needle in array array[
      'public.replace_leads(jsonb,text[])',
      'public.lead_rows(uuid,text,text,text,boolean,text,integer,integer,text[],text[],text[],text[],text[],text[],text[],text[],text[],date,date)'
    ]::text[] loop
    if has_function_privilege('anon', needle, 'EXECUTE') then
      problems := array_append(problems, format('anon can execute %s', needle));
    end if;
    if not has_function_privilege('authenticated', needle, 'EXECUTE') then
      problems := array_append(problems, format('authenticated cannot execute %s', needle));
    end if;
  end loop;

  -- The rep's list is untouched by this file.
  if (select array_to_string(proargnames, ',') from pg_proc
       where oid = to_regprocedure('public.my_leads()')) like '%attendance%' then
    problems := array_append(problems, 'my_leads() returns attendance - 0108 was not meant to touch it');
  end if;

  if exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.leads'::regclass and not t.tgisinternal
  ) then
    problems := array_append(problems,
      'public.leads has a user trigger - it fires once per uploaded row inside replace_leads()');
  end if;

  if cardinality(problems) > 0 then
    raise exception E'0108 did not apply the way it was meant to:\n  - %',
      array_to_string(problems, E'\n  - ');
  end if;

  raise notice '0108 applied: leads.daat_attendance and leads.kuat_attendance exist, replace_leads() stores them when the upload carries them, and lead_rows() returns them.';
end
$$;

commit;
