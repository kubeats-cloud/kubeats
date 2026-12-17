import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
/*
 * Imported back from the module the filter model moved to, rather than kept as
 * a second copy here: `listLeadProgramNames()` below is an ADMIN read of the
 * whole `leads` table for a datalist of programme names, not a filter, and it
 * still needs the one answer to "what counts as blank".
 */
import { distinctSorted } from "@/lib/validation/lead-filters";
import { LEAD_FIELDS, type LeadField } from "@/lib/validation/lead";

/**
 * The leads module's reads.
 *
 * TWO AUDIENCES, TWO ENTIRELY DIFFERENT PATHS, and the asymmetry is the point:
 *
 *   an admin  reads `public.leads` DIRECTLY, under `leads_select` (migration
 *             0078), which is `is_admin()`. They see every row including the
 *             Unassigned bucket, unmasked, because they are the one who decided
 *             what to mask.
 *   a rep     calls `my_leads()`. `leads_select` matches no row for them, so a
 *             direct read of the table returns the empty set; that function is
 *             SECURITY DEFINER, scopes to their own mapped sources, and returns
 *             `email` and `mobile` as NULL for a masked row.
 *
 * ⚠ THERE IS NO MASKING CODE IN THIS FILE, AND THERE MUST NEVER BE. The mask
 * lives in `my_leads()`, in SQL. A helper here that blanked two fields would
 * look like the same thing and would not be: it could be forgotten by the next
 * read path (the Pass-2 summary, the PDF), and the unmasked values would have
 * travelled into the RSC payload before any component chose not to render them.
 * If you find yourself wanting `if (row.masked) row.email = null` anywhere,
 * the row came from the wrong place.
 */

/* ------------------------------------------------------------------ */
/* The rep's own leads                                                 */
/* ------------------------------------------------------------------ */

export interface MyLead {
  id: string;
  sourceName: string;
  name: string | null;
  /** Null when hidden for this upload, which the row's `masked` tells apart. */
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  paymentStatus: string | null;
  admissionStatus: string | null;
  programs: string | null;
  /**
   * Whether the two fields above were withheld.
   *
   * Carried so the screen can say "Hidden" rather than leaving a blank cell —
   * which a rep would read as "we do not have a number for this lead" and chase
   * the admin about. It is a LABELLING aid and nothing more: the values are
   * already gone by the time this arrives.
   */
  masked: boolean;
  /*
   * The eight Format columns (migration 0081).
   *
   * ⚠ NONE OF THEM IS MASKED, AND THAT IS THE DATABASE'S DECISION, NOT THIS
   * FILE'S. `my_leads()` wraps `case when l.masked then null else … end` around
   * `email` and `mobile` and around nothing else, so these eight arrive
   * populated for a masked row exactly as `state`, `city`, `paymentStatus` and
   * `programs` already do. That is the client's rule: masking hides how to
   * CONTACT a lead, not what stage their application is at — a rep working a
   * masked source still has to see that a form was initiated and an interview
   * was given. `counsellorName` names a member of STAFF and is not a contact
   * field either.
   *
   * If one of them ever does need hiding, the change belongs in the function,
   * in SQL, beside the other two — never here. See this module's header for why
   * a mask applied in TypeScript would be a mask that has already travelled.
   */
  registrationDate: string | null;
  verificationStatus: string | null;
  formInitiated: string | null;
  applicationId: string | null;
  counsellorStatus: string | null;
  counsellorName: string | null;
  examGiven: string | null;
  interviewGiven: string | null;
  uploadedAt: string;
}

interface MyLeadRow {
  id: string;
  source_name: string | null;
  name: string | null;
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  payment_status: string | null;
  admission_status: string | null;
  programs: string | null;
  registration_date: string | null;
  verification_status: string | null;
  form_initiated: string | null;
  application_id: string | null;
  counsellor_status: string | null;
  counsellor_name: string | null;
  exam_given: string | null;
  interview_given: string | null;
  masked: boolean;
  uploaded_at: string;
}

export type MyLeadsResult =
  | { ok: true; leads: MyLead[] }
  | { ok: false; error: string };

/**
 * How many rows one `my_leads()` request asks for.
 *
 * ⚠ THIS IS POSTGREST'S OWN CAP, NOT A CHOICE. A set-returning RPC is capped at
 * `max_rows` (1,000 on Supabase and in `supabase/config.toml`), and the cap is
 * SILENT — no error, no header this client inspects, just a thousand rows. So
 * the page size is not something to tune: asking for more than the cap gets the
 * cap, and asking for less wastes a round trip.
 *
 * `.range(from, to)` is INCLUSIVE at both ends, which is why the arithmetic
 * below is `from + PAGE - 1` and the "short page" test is `< PAGE`.
 */
const MY_LEADS_PAGE = 1_000;

/**
 * The most rows `myLeads()` will assemble before it stops asking.
 *
 * ⚠ A CEILING, NOT A BUDGET. `MAX_UPLOAD_ROWS` is 200,000 for the whole
 * company across every source, so a single rep's share reaching 50,000 would
 * already be remarkable; this exists so that a pathological snapshot — or an
 * `is_active`/mapping mistake that pointed one rep at everything — cannot turn
 * one page render into fifty sequential requests and a browser tab that never
 * paints. Hitting it is LOGGED rather than shown: the rows assembled so far are
 * a correct prefix in `my_leads()`'s own order, and a rep with 50,000 leads has
 * a mapping problem rather than a reading problem.
 */
const MY_LEADS_CEILING = 50_000;

/**
 * Every lead mapped to the signed-in rep.
 *
 * ⚠ PAGED, BECAUSE `my_leads()` IS SILENTLY TRUNCATED AT 1,000 ROWS. This used
 * to say it returned the whole set unpaged, on a premise it stated out loud —
 * "the snapshot is one spreadsheet, ~480 rows for the whole company". Migration
 * 0092's chunked upload made a 100,000-row snapshot possible and that premise
 * false, and the way it failed was the worst available: PostgREST caps a
 * response at `max_rows` with no error and no header, so a rep with 1,667 leads
 * mapped to them got exactly 1,000 — and since the screen filters, sorts and
 * pages the array this returns, EVERYTHING downstream inherited the truncation.
 * The count read "1,000 matching leads", the twelve filter pickers only offered
 * values found in those 1,000, a search could not find lead 1,001, and both
 * PDFs stopped there while claiming to be the rep's whole list. Worse, it
 * disagreed with `/leads/manage`, which since 0092 counts in the database and
 * would have reported the true figure.
 *
 * This is the same bug `getLeadsAdminModel()` below was fixed for, and the same
 * fix is not available: that one became a grouped count returning one row per
 * source, and there is nothing to group here — the screen needs the rows.
 *
 * ⚠ SO IT PAGES, AND `my_leads()` KEEPS ITS EMPTY SIGNATURE. The RPC still
 * takes no arguments: a filter or an offset parameter on a SECURITY DEFINER
 * function is the one knob this schema is better off without, and `.range()`
 * pushes the window into PostgREST's own `Range` header instead — outside the
 * function, where it can narrow what comes back and cannot widen what the
 * function would return. The scoping and the mask stay entirely in SQL.
 *
 * ⚠ SEQUENTIAL, NOT PARALLEL. Each page's bound depends on whether the previous
 * one was short, so there is no count to fan out against — and `my_leads()`
 * carries its own `order by l.name nulls last, l.id`, which is a TOTAL order
 * (`id` is unique), so consecutive windows cannot overlap or skip a row. An
 * unordered paged read is the classic way to assemble a list with duplicates in
 * it and holes where rows used to be.
 *
 * The loop stops on the first SHORT page, so the common case — one spreadsheet,
 * a few hundred rows for this rep — is exactly one request, as it always was.
 */
export async function myLeads(): Promise<MyLeadsResult> {
  const supabase = await createClient();

  const rows: MyLeadRow[] = [];

  for (let from = 0; from < MY_LEADS_CEILING; from += MY_LEADS_PAGE) {
    const { data, error } = await supabase
      .rpc("my_leads")
      .range(from, from + MY_LEADS_PAGE - 1);

    if (error) {
      logError("leads:mine", error);
      return {
        ok: false,
        error:
          "We could not load your leads just now. Please try again in a moment.",
      };
    }

    const page = (data ?? []) as MyLeadRow[];
    rows.push(...page);

    // A short page is the end of the set. An EMPTY page ends it too and is the
    // ordinary case when the total is an exact multiple of the page size.
    if (page.length < MY_LEADS_PAGE) {
      return { ok: true, leads: shapeMyLeads(rows) };
    }
  }

  /*
   * The ceiling. Reported as a successful read of what was assembled, because
   * the alternative — an error — would take a rep's entire screen away over a
   * tail they were never going to scroll to. Logged so it is a fact somebody
   * can go and look at rather than a silent truncation of exactly the kind this
   * function was rewritten to stop being.
   */
  logError(
    "leads:mine",
    new Error(
      `my_leads() returned at least ${MY_LEADS_CEILING} rows for one member; stopped paging. Check the source mapping.`,
    ),
  );
  return { ok: true, leads: shapeMyLeads(rows) };
}

/**
 * The row -> `MyLead` mapping, lifted out so the two exits above share it.
 *
 * ⚠ IT MUST NOT GROW A MASKING RULE. See this module's header: the mask lives
 * in `my_leads()`, in SQL, and a masked row arrives here with `email` and
 * `mobile` already null. A helper on this side would look like the same thing
 * and would not be.
 */
function shapeMyLeads(rows: readonly MyLeadRow[]): MyLead[] {
  return rows
    // `my_leads()` already excludes a null source, so this narrows the type
    // rather than filtering anything out. Written as a guard because the
    // alternative is a non-null assertion on a value the database decides.
    .filter((row): row is MyLeadRow & { source_name: string } =>
      row.source_name !== null,
    )
    .map((row) => ({
      id: row.id,
      sourceName: row.source_name,
      name: row.name,
      email: row.email,
      mobile: row.mobile,
      state: row.state,
      city: row.city,
      paymentStatus: row.payment_status,
      admissionStatus: row.admission_status,
      programs: row.programs,
      // 0081's eight, renamed to the app's camelCase and otherwise carried
      // through untouched. `?? null` rather than a bare read, because a build
      // deployed ahead of migration 0081 gets a twelve-column row from
      // `my_leads()` and these eight would be `undefined` — which the type
      // above says cannot happen, and which the two screens would render as
      // "undefined" rather than as "—".
      registrationDate: row.registration_date ?? null,
      verificationStatus: row.verification_status ?? null,
      formInitiated: row.form_initiated ?? null,
      applicationId: row.application_id ?? null,
      counsellorStatus: row.counsellor_status ?? null,
      counsellorName: row.counsellor_name ?? null,
      examGiven: row.exam_given ?? null,
      interviewGiven: row.interview_given ?? null,
      masked: row.masked,
      uploadedAt: row.uploaded_at,
    }));
}

/* ------------------------------------------------------------------ */
/* Filtering, ordering and columns — shared by the list and the print  */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE FILTER, SORT AND COLUMN MODEL LIVES IN `validation/lead-filters.ts` AND
 * IS RE-EXPORTED HERE, SO THERE IS STILL EXACTLY ONE DEFINITION AND EVERY
 * EXISTING IMPORT OF `filterLeads`, `leadFilterParams`, `LeadFilters` OR THE
 * OPTION HELPERS FROM `@/lib/leads` KEEPS WORKING.
 *
 * It had to move because this file carries `import "server-only"` and two of
 * the screen's pieces are client components: the filter panel needs the field
 * table (twelve keys, headings and columns) and the table needs the column
 * table plus the sort href builder. Either holding its own copy of those is the
 * drift the tables exist to prevent. The same move `pipeline-report.ts` made
 * when the grid report's table became a client component, for the same reason.
 *
 * ⚠ THE TWO CLIENT COMPONENTS IMPORT FROM THE PURE MODULE DIRECTLY, NOT THROUGH
 * HERE — importing this file from a client component is a build error, and one
 * whose message names the marker package rather than the line that caused it.
 * `leads-print.test.ts` asserts that boundary, because `vitest.config` aliases
 * `server-only` away and so this suite would not otherwise catch it. These
 * re-exports are for the two SERVER pages, so a page asks one module for
 * anything leads-shaped.
 *
 * What is NOT re-exported is anything that reads a database. `myLeads()` above
 * is still the only rep-facing read, and the filtering and the sorting are both
 * applied to the array it returned — which is what makes the mask hold through
 * them. See the pure module's header for why that means a masked mobile can
 * never become a filter option, match a search, or be sorted by.
 */
export type {
  LeadColumnDef,
  LeadColumnField,
  LeadColumnKey,
  LeadFilterFieldDef,
  LeadFilterField,
  LeadFilterKey,
  LeadFilterOptions,
  LeadFilterRow,
  LeadFilters,
  LeadRangeField,
  LeadScalarFilterKey,
  LeadScalarFilters,
  LeadSearchField,
  LeadSort,
  LeadSortDirection,
  LeadTableRow,
} from "@/lib/validation/lead-filters";

export {
  DEFAULT_LEAD_SORT,
  LEAD_COLUMNS,
  LEAD_COLUMN_KEYS,
  LEAD_FILTER_FIELDS,
  LEAD_HIDEABLE_COLUMNS,
  LEAD_RANGE_FIELD,
  LEAD_SCALAR_FILTER_KEYS,
  LEAD_SEARCH_FIELDS,
  LEAD_SORTABLE_COLUMNS,
  LEAD_SORT_DIRECTIONS,
  LEAD_SOURCE_FILTER_KEY,
  blankLeadColumns,
  describeLeadFilters,
  emptyLeadFilters,
  filterLeads,
  leadAllSourcesParams,
  leadColumnIsSortable,
  leadFieldOptions,
  leadFilterOptions,
  leadFilterParams,
  leadFiltersActive,
  leadFiltersActiveCount,
  leadProgramOptions,
  leadRangeActive,
  leadSortHref,
  leadSourceOptions,
  leadUnreadableDateCount,
  leadViewHref,
  leadViewParams,
  nextLeadSortDirection,
  parseLeadRangeDate,
  readLeadFilters,
  readLeadSort,
  sortLeads,
} from "@/lib/validation/lead-filters";

/* ------------------------------------------------------------------ */
/* The admin's view of the snapshot and the mapping                    */
/* ------------------------------------------------------------------ */

export interface LeadSourceRow {
  name: string;
  isActive: boolean;
  firstSeenAt: string;
  /** How many rows in the CURRENT snapshot carry this source. */
  leadCount: number;
  /** Who works it. Empty is the state the screen flags at the top. */
  repIds: string[];
  /** True when every lead of this source is masked in the current snapshot. */
  masked: boolean;
}

export interface LeadSnapshot {
  total: number;
  /** Rows with no source — the admin-only bucket. */
  unassigned: number;
  /** When the current snapshot was uploaded, or null when there is none. */
  uploadedAt: string | null;
}

export interface LeadsAdminModel {
  snapshot: LeadSnapshot;
  sources: LeadSourceRow[];
  /** Active reps, for the mapping picker. */
  reps: { id: string; name: string }[];
  /**
   * What an admin has taught the importer about headings we do not recognise by
   * name (migration 0096), keyed as `normaliseHeader()` produces them. A null
   * value is a remembered "do not import".
   *
   * A plain object rather than a Map because it crosses the server/client
   * boundary as a prop, and a Map does not survive serialisation.
   */
  headerOverrides: Record<string, LeadField | null>;
}

export type LeadsAdminResult =
  | { ok: true; model: LeadsAdminModel }
  | { ok: false; error: string };

/**
 * Everything the admin screen renders: the current snapshot's shape, the
 * persistent source catalogue with its mapping, and the reps to map to.
 *
 * ⚠ COUNTED IN THE DATABASE, AND IT USED TO BE COUNTED HERE. This function read
 * every lead row and tallied them in TypeScript, on a premise it stated out
 * loud — "the volume is one spreadsheet ... one read of (source_name, masked)
 * over ~480 rows is a few kilobytes". The chunked upload (migration 0092) made
 * a 100,000-row snapshot possible and that premise false, and the way it failed
 * is the worst available: PostgREST caps a response at 1,000 rows and the cap
 * is SILENT — no error, no header this client checks, just a thousand rows. So
 * an admin who had just uploaded 40,000 leads saw the receipt say "40,000 leads
 * uploaded" and the card above it say "1,000 leads in the current list", which
 * reads exactly like an upload that failed. Seen in a browser, not reasoned
 * about.
 *
 * `lead_source_counts()` is one grouped query returning one row per source
 * INCLUDING the NULL group, so the total, the Unassigned count and the
 * per-source figures all come out of the same answer and cannot disagree with
 * each other. 0092 §5 records why the three client-side alternatives — PostgREST
 * aggregates, per-source head counts, paging — were each rejected.
 *
 * ⚠ NO LEAD ROW IS READ HERE AT ALL NOW, which is the stronger form of the rule
 * this function already followed. It never selected the contact columns because
 * the screen shows counts and mapping and never shows a phone or an email; it
 * now does not select a lead row of any shape. The payload is one row per
 * source whatever the snapshot's size.
 *
 * `uploaded_at` IS THE ONE THING STILL READ OFF A ROW, through
 * `last_lead_upload_at()` (migration 0085) — a single scalar, already built for
 * this question, and already DEFINER so it answers the same for everyone.
 */
export async function getLeadsAdminModel(): Promise<LeadsAdminResult> {
  const supabase = await createClient();

  const [leads, uploadedAtRow, sources, mapping, reps, overrides] =
    await Promise.all([
      supabase.rpc("lead_source_counts"),
      supabase.rpc("last_lead_upload_at"),
      supabase
        .from("lead_sources")
        .select("name, is_active, first_seen_at")
        .order("name"),
      supabase.from("lead_source_reps").select("source_name, rep_id"),
      supabase
        .from("profiles")
        .select("id, name")
        .eq("role", "rep")
        .order("name"),
      /*
       * ⚠ A PLAIN SELECT, NOT AN RPC, and migration 0096 is built for it: the
       * table's only policy is a bare `is_admin()` SELECT, so this runs under
       * the caller's own RLS exactly as the two reads above it do. A read RPC
       * would be a second way to read one table and a second place for the
       * admin gate to drift from the policy.
       */
      supabase.from("lead_header_overrides").select("normalised_header, field_key"),
    ]);

  /*
   * ⚠ `uploadedAtRow.error` IS FATAL HERE, NOT SHRUGGED OFF, and that is a
   * judgement rather than an oversight. A null RESULT is normal — it means
   * nothing has been uploaded yet, and the card says so. A null because the
   * CALL failed means the database is missing `last_lead_upload_at()` (0085) or
   * refusing it, and shrugging would render "Nothing uploaded yet" over a table
   * full of leads: a silent lie on the one card an admin checks after an
   * upload. An error message they can act on is better than a wrong number they
   * cannot see is wrong.
   */
  /*
   * ⚠ `overrides.error` IS DELIBERATELY NOT IN THIS LIST, and it is the one
   * read here that must never be fatal. Migration 0096 is not deploy-coupled:
   * shipped before it is applied, this select answers 42P01, and an absent
   * overrides table means exactly what an EMPTY one means — "no memory yet".
   * The keyword layer and the mapping table still work in full and the admin
   * re-maps once, which is a graceful degradation; putting it in `failure`
   * would instead render `ErrorState` over the whole Manage leads screen and
   * take the upload with it, because of a convenience table.
   *
   * It is still LOGGED, so a genuine permission fault is a fact somebody can go
   * and look at rather than an upload that silently forgets everything it was
   * taught.
   */
  if (overrides.error) logError("leads:header-overrides", overrides.error);

  const failure =
    leads.error ??
    uploadedAtRow.error ??
    sources.error ??
    mapping.error ??
    reps.error;
  if (failure) {
    logError("leads:admin", failure);
    return {
      ok: false,
      error: "We could not load the leads just now. Please try again in a moment.",
    };
  }

  /*
   * One row per source, plus the NULL row for Unassigned. Read defensively
   * because it crosses a JSON boundary: a count that came back as something
   * other than a number would otherwise make `total` NaN and render as "NaN
   * leads in the current list" on the screen this change exists to make honest.
   */
  const countRows = (leads.data ?? []) as {
    source_name: string | null;
    total: number | null;
    masked_total: number | null;
  }[];

  const counts = new Map<string, number>();
  const maskedCounts = new Map<string, number>();
  let unassigned = 0;
  let total = 0;

  for (const row of countRows) {
    const rowTotal = Number(row.total ?? 0);
    const rowMasked = Number(row.masked_total ?? 0);
    total += rowTotal;
    if (row.source_name) {
      counts.set(row.source_name, rowTotal);
      maskedCounts.set(row.source_name, rowMasked);
    } else {
      // The NULL group IS the Unassigned bucket — the same row of the same
      // answer, so the two figures cannot drift apart.
      unassigned += rowTotal;
    }
  }

  /*
   * "When was the current snapshot taken", from the scalar built for exactly
   * that question in 0085. It is a `max(uploaded_at)` over the table, which is
   * what the old row-by-row tally computed here — deliberately a max rather
   * than the first row's value, because a partially-swapped table would
   * otherwise report the wrong one and say nothing about it.
   */
  const uploadedAt = (uploadedAtRow.data as string | null) ?? null;

  const repsBySource = new Map<string, string[]>();
  for (const row of mapping.data ?? []) {
    const existing = repsBySource.get(row.source_name);
    if (existing) existing.push(row.rep_id);
    else repsBySource.set(row.source_name, [row.rep_id]);
  }

  /*
   * ⚠ READ DEFENSIVELY, AND A BAD FIELD IS DROPPED RATHER THAN CARRIED. 0096's
   * CHECK makes an unknown `field_key` impossible to insert, so this can only
   * fire on a database whose constraint was removed by hand — and the cost of
   * carrying one through would be a dropdown rendering a value it has no option
   * for, which looks to the admin like the column is mapped to something and
   * then imports nothing. `null` is left as null deliberately: it is a
   * remembered "do not import", not a miss.
   */
  const allowedFields = new Set<string>(LEAD_FIELDS);
  const headerOverrides: Record<string, LeadField | null> = {};
  for (const row of overrides.data ?? []) {
    const header = row.normalised_header;
    if (typeof header !== "string" || header === "") continue;
    const field = row.field_key;
    if (field === null || field === undefined) {
      headerOverrides[header] = null;
      continue;
    }
    if (!allowedFields.has(field)) {
      logError(
        "leads:header-overrides",
        new Error(`lead_header_overrides has an unknown field_key: ${field}`),
      );
      continue;
    }
    headerOverrides[header] = field as LeadField;
  }

  return {
    ok: true,
    model: {
      snapshot: { total, unassigned, uploadedAt },
      sources: (sources.data ?? []).map((source) => {
        const leadCount = counts.get(source.name) ?? 0;
        return {
          name: source.name,
          isActive: source.is_active,
          firstSeenAt: source.first_seen_at,
          leadCount,
          repIds: repsBySource.get(source.name) ?? [],
          // "Masked" means the whole source is hidden, which is the only state
          // the per-source tick can produce. A partial count would mean two
          // uploads' rows are both present, which replace_leads() makes
          // impossible — so `> 0 && === leadCount` is a consistency check as
          // much as a display rule.
          masked: leadCount > 0 && maskedCounts.get(source.name) === leadCount,
        };
      }),
      reps: (reps.data ?? []).map((rep) => ({
        id: rep.id,
        name: rep.name ?? "Unnamed member",
      })),
      headerOverrides,
    },
  };
}

/**
 * The programme spellings the CURRENT leads snapshot uses, sorted.
 *
 * ⚠ IT EXISTS TO DEFEND ONE SPECIFIC SILENT FAILURE, not to populate a picker
 * for its own sake. `lead_program_targets.program` is free text matched to
 * `leads.programs` — itself free text out of Meritto — by `lower(btrim(...))`
 * equality and by nothing else; there is no programmes catalogue in this schema
 * for either side to reference, which 0084's header states plainly along with
 * the consequence: a target typed "B.Tech." against an export saying "B.Tech"
 * matches no lead and reports zero achievement for ever, with nothing wrong on
 * the face of it. Manage Targets offers these spellings under its programme
 * input and flags an uploaded one that appears in none of them, which is the
 * cheapest defence available — the admin picks instead of typing, and the two
 * sides agree by construction.
 *
 * ⚠ READ HERE RATHER THAN IN `lead-targets.ts`, AND THAT PLACEMENT IS
 * DELIBERATE. That module opens by stating that it NEVER SEES A LEAD, which is
 * what makes "a team lead may read the target report" safe to reason about —
 * there is no lead name, email or mobile anywhere in its shapes to withhold or
 * forget to withhold. A select against `public.leads` there would retire that
 * property for one list of strings. This file already reads leads.
 *
 * ADMIN-ONLY BY RLS AND BY NOTHING HERE. `leads_select` (0078 §4) is a bare
 * `public.is_admin()`, so a team lead or a rep calling this gets an empty list
 * rather than an error — correct, since Manage Targets is an admin screen three
 * times over and nobody else can reach the control this feeds.
 *
 * ⚠ GROUPED IN THE DATABASE SINCE MIGRATION 0095, AND IT USED TO BE DISTINCT-ED
 * HERE. This read `select programs from leads` over every row and de-duplicated
 * in TypeScript — "one text column over one spreadsheet's worth of rows" — on
 * the same premise `myLeads()` above carried, and it broke the same way:
 * PostgREST silently caps a response at 1,000 rows, so on a large snapshot a
 * programme used only beyond row 1,000 was simply absent. The consequence was
 * not a thinner picker. It was the flag above turning into a false accusation:
 * `lead-target-upload-form.tsx` marks an uploaded target programme "appears in
 * no lead" by looking it up in THIS list, so a target naming a real programme
 * was flagged as a typo — which is the silent zero-achievement failure 0084
 * built these suggestions to prevent, re-created by the cap.
 *
 * `lead_program_names()` returns one row per spelling — a few dozen — whatever
 * the snapshot's size, and does the trimming, the blank test and the sort in
 * SQL. The same move 0092 made for the admin counts with `lead_source_counts()`.
 *
 * ADMIN-ONLY BY RLS AND BY NOTHING HERE, STILL. The RPC is SECURITY INVOKER, so
 * `leads_select` (0078 §4, a bare `public.is_admin()`) scopes it exactly as it
 * scoped the direct select this replaces — a team lead or a rep gets an empty
 * list rather than an error, which is unchanged behaviour and deliberately so.
 *
 * Returns an empty list on failure: the suggestions quietly thin out, which is
 * the right failure for a convenience that is never the only way to type a
 * programme name.
 */
export async function listLeadProgramNames(): Promise<string[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("lead_program_names");

  if (error) {
    logError("leads:program-names", error);
    return [];
  }

  /*
   * ⚠ STILL THROUGH `distinctSorted()`, THOUGH THE RPC ALREADY DID BOTH. It is
   * two lines of defence rather than a leftover: the function crosses a JSON
   * boundary, so this is also where a null or a non-string that somehow came
   * back stops being rendered into a picker, and it keeps "what counts as
   * blank" answered in the one place the filters answer it. Running it over a
   * few dozen already-distinct strings costs nothing.
   */
  return distinctSorted((data ?? []) as (string | null)[]);
}
