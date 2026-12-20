/**
 * The leads report's filters: the field table, the URL reader, and the two
 * param builders.
 *
 * ⚠ PURE, AND NO `server-only`. The filter bar is a client component and reads
 * this module for its field table and its href builder; a `server-only` import
 * here would make it unbuildable. It touches no database and imports nothing
 * but types, which is what lets `tests/unit/leads-report-filters.test.ts` pin
 * the whole derivation.
 *
 * ⚠ ONE FIELD TABLE, FOUR DERIVATIONS, AND THE GUARD TEST IS THE POINT. Every
 * filter must reach: the URL (so it survives a reload and a share), the two
 * report RPCs, the drill-down RPC, and both export routes. Written out by hand
 * that is four lists, and the failure is silent — a filter that narrows the
 * screen and not the download hands a client a file that disagrees with the
 * page it came from. So the table below is the only place a filter is DECLARED,
 * and everything else maps over it.
 *
 * ⚠ NO CAMPUS, AND IT IS NOT AN OVERSIGHT. A lead carries no campus, and a
 * source's reps may sit on several — `lead_source_reps` is many-to-many — so
 * "this campus's leads" has no single answer. A filter that quietly picked one
 * would be a wrong figure wearing a right one's clothes. The Leads module has
 * never had one.
 *
 * ⚠ NO "LEAD DISPOSITION" EITHER. It is `leads.counsellor_status` under a
 * second name: one column, one dynamic band, one filter.
 */

/* ------------------------------------------------------------------ */
/* The field table                                                     */
/* ------------------------------------------------------------------ */

export interface LeadsReportFilterDef {
  /** The URL key, and the key `filter_options` carries in the payload. */
  readonly key: string;
  /** What the control is labelled. */
  readonly label: string;
  /** The `text[]` parameter all three RPCs take for this field. */
  readonly param: string;
}

/**
 * The categorical filters, in the order the bar renders them.
 *
 * ⚠ EVERY `param` HERE IS A PARAMETER MIGRATION 0099 ALREADY DECLARES. All
 * eleven were written into the three functions in pass 1, defaulted, precisely
 * so this pass needed no migration: `create or replace function` cannot ADD a
 * parameter — it creates a second overload and PostgREST then answers PGRST203
 * on every call — so adding them later would have meant a drop and a create,
 * which takes the grants with it and is deploy-coupled.
 *
 * ⚠ AND EVERY `key` IS A KEY `leads_report_summary.filter_options` CARRIES.
 * The options come from that payload rather than from `lead_program_names()`,
 * which is SECURITY INVOKER over a table whose select policy is a bare
 * `is_admin()` — so it returns an EMPTY LIST to a team lead, and an empty
 * Programme picker is indistinguishable from a snapshot with no programmes in
 * it. 0099 §8h asserts each of these keys is still in that function's body.
 */
export const LEADS_REPORT_FILTERS = [
  { key: "source", label: "Source", param: "p_sources" },
  { key: "program", label: "Programme", param: "p_programs" },
  { key: "counsellorStatus", label: "Counsellor Status", param: "p_counsellor_status" },
  { key: "verification", label: "Verification", param: "p_verification" },
  // The client's own heading for `payment_status` — their export writes
  // "Application status" above the PAYMENT column. Using their word means the
  // filter, the column and their spreadsheet all say the same thing.
  { key: "payment", label: "Application Status", param: "p_payment" },
] as const satisfies readonly LeadsReportFilterDef[];

export type LeadsReportFilterKey = (typeof LEADS_REPORT_FILTERS)[number]["key"];

/**
 * ⚠ REP AND TEAM LEAD ARE NOT IN THE TABLE ABOVE, AND THIS IS THE PARAGRAPH TO
 * READ BEFORE MOVING THEM INTO IT.
 *
 * Neither is a column on `public.leads`. A lead has a SOURCE, and
 * `lead_source_reps` maps a source to the reps who work it — so "rep X's leads"
 * is not a predicate over leads at all, and 0099 declares no `p_rep` on either
 * report function.
 *
 * They are therefore resolved OUTSIDE the field table, in two steps that must
 * stay together:
 *
 *   1. the chosen reps' SOURCES are intersected into `p_sources`, so the
 *      summary's distinct-lead figures narrow exactly — "how many leads exist
 *      across the sources these reps work", counted once even where two of them
 *      share a source;
 *   2. the grid's rows are narrowed to those rep ids in the shaping layer, so
 *      the cards on screen are the chosen reps' and not every rep who happens
 *      to share one of their sources.
 *
 * ⚠ BOTH STEPS OR NEITHER. Step 1 alone leaves other reps' cards on screen
 * under narrowed tiles; step 2 alone leaves the tiles counting leads whose
 * cards are not shown. Either way the two disagree, which is the one failure
 * this whole report is built to avoid.
 *
 * ⚠ AND THE "counted under more than one rep" NOTE IS SUPPRESSED WHILE EITHER
 * IS ACTIVE. `multi_rep_leads` counts supervised reps per source, which is
 * narrowed by `p_sources` and NOT by the rep selection — so under a rep filter
 * it counts reps whose cards are not on screen and would explain a gap the
 * reader cannot see. See `LeadsReportTotals`.
 */
export const LEADS_REPORT_REP_KEY = "rep" as const;
export const LEADS_REPORT_TEAM_LEAD_KEY = "tl" as const;

/** The registration-date range's two URL keys. */
export const LEADS_REPORT_FROM_KEY = "from" as const;
export const LEADS_REPORT_TO_KEY = "to" as const;

/* ------------------------------------------------------------------ */
/* The model                                                           */
/* ------------------------------------------------------------------ */

export type LeadsReportFilters = {
  [K in LeadsReportFilterKey]: string[];
} & {
  /** Chosen rep ids. Resolved to sources and to rows — see the note above. */
  reps: string[];
  /** A chosen team lead, whose reps are folded into `reps` on the server. */
  teamLead: string;
  /** Registration-date bounds, ISO, already validated. */
  from: string;
  to: string;
};

export function emptyLeadsReportFilters(): LeadsReportFilters {
  /*
   * Built in two halves and asserted once, which is the same shape
   * `emptyLeadFilters()` uses: the categorical keys come from the TABLE rather
   * than being written out here, so adding a filter is one entry there and
   * nothing at all in this function. The cast is what lets the object start
   * incomplete; the loop below is what completes it.
   */
  const filters = {
    reps: [],
    teamLead: "",
    from: "",
    to: "",
  } as unknown as LeadsReportFilters;
  for (const def of LEADS_REPORT_FILTERS) filters[def.key] = [];
  return filters;
}

/* ------------------------------------------------------------------ */
/* Reading the URL                                                     */
/* ------------------------------------------------------------------ */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An ISO bound, or "".
 *
 * ⚠ THE CALENDAR IS CHECKED, NOT ONLY THE SHAPE. `2026-02-31` matches the regex
 * and is not a date; passed to Postgres as a `date` it would be a 22008 rather
 * than a filter, and the screen would show an error where it should show a
 * month. The same check `readBound()` in `lead-filters.ts` makes for the rep's
 * own list, so the two screens agree about what a usable bound is.
 */
function readBound(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!ISO_DATE.test(text)) return "";
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
    ? text
    : "";
}

type SearchParamValue = string | string[] | undefined;

const asList = (value: SearchParamValue): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value : [];

/**
 * The filters a URL carries.
 *
 * ⚠ ONE READER FOR THE SCREEN AND BOTH EXPORT ROUTES. The routes rebuild the
 * filters from their own query string and must arrive at the same object the
 * page did, or a download silently answers a different question. That is why
 * this takes a plain record rather than a `URLSearchParams`: a Next.js page
 * gets the first and a route handler the second, and `fromSearchParams()`
 * below bridges them.
 *
 * ⚠ AN UNPARSEABLE VALUE IS DROPPED, NOT REFUSED. A stale or hand-edited URL
 * should narrow by what it can read and ignore the rest — refusing would turn a
 * shared link into an error page long after whoever shared it has gone.
 */
export function readLeadsReportFilters(
  searchParams: Record<string, SearchParamValue>,
): LeadsReportFilters {
  const filters = emptyLeadsReportFilters();

  for (const def of LEADS_REPORT_FILTERS) {
    filters[def.key] = asList(searchParams[def.key]).filter(
      (value) => value !== "",
    );
  }

  // Rep ids are validated as uuids before they can reach a `uuid` column: a
  // comma list or a typo would be 22P02 from PostgREST rather than a filter.
  filters.reps = [
    ...new Set(asList(searchParams[LEADS_REPORT_REP_KEY]).filter((id) => UUID.test(id))),
  ];
  const lead = searchParams[LEADS_REPORT_TEAM_LEAD_KEY];
  filters.teamLead = typeof lead === "string" && UUID.test(lead) ? lead : "";

  filters.from = readBound(
    typeof searchParams[LEADS_REPORT_FROM_KEY] === "string"
      ? (searchParams[LEADS_REPORT_FROM_KEY] as string)
      : "",
  );
  filters.to = readBound(
    typeof searchParams[LEADS_REPORT_TO_KEY] === "string"
      ? (searchParams[LEADS_REPORT_TO_KEY] as string)
      : "",
  );

  return filters;
}

/** The same reader, for a route handler's `URLSearchParams`. */
export function leadsReportFiltersFrom(
  params: URLSearchParams,
): LeadsReportFilters {
  const record: Record<string, SearchParamValue> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    record[key] = all.length > 1 ? all : all[0];
  }
  return readLeadsReportFilters(record);
}

/* ------------------------------------------------------------------ */
/* Writing the URL                                                     */
/* ------------------------------------------------------------------ */

/**
 * The filters as URL pairs — the ONE builder the screen's links, the
 * drill-down's download and both export routes are built from.
 *
 * ⚠ PAIRS AND NOT A STRING, so a caller can append its own keys without
 * re-parsing. `leadDrillExportHref()` takes exactly this list.
 *
 * Empty values are omitted so a cleared filter leaves no trace in the URL — a
 * `?program=` that means "all programmes" is indistinguishable from a bug.
 */
export function leadsReportFilterParams(
  filters: LeadsReportFilters,
): [string, string][] {
  const params: [string, string][] = [];

  for (const def of LEADS_REPORT_FILTERS) {
    for (const value of filters[def.key]) {
      if (value !== "") params.push([def.key, value]);
    }
  }
  for (const id of filters.reps) params.push([LEADS_REPORT_REP_KEY, id]);
  if (filters.teamLead) {
    params.push([LEADS_REPORT_TEAM_LEAD_KEY, filters.teamLead]);
  }
  if (filters.from) params.push([LEADS_REPORT_FROM_KEY, filters.from]);
  if (filters.to) params.push([LEADS_REPORT_TO_KEY, filters.to]);

  return params;
}

export function leadsReportHref(filters: LeadsReportFilters): string {
  const query = new URLSearchParams(leadsReportFilterParams(filters)).toString();
  return query ? `/leads/report?${query}` : "/leads/report";
}

/* ------------------------------------------------------------------ */
/* Writing the RPC arguments                                           */
/* ------------------------------------------------------------------ */

/**
 * The filters as RPC arguments, for all three 0099 functions.
 *
 * ⚠ ONE BUILDER, THREE FUNCTIONS, AND THAT IS WHY THE GRID, THE TILES AND THE
 * DRILL-DOWN CANNOT DISAGREE. All three take the same eleven parameters with
 * the same names and the same defaults, so there is nothing to translate
 * between them — a filter either reaches all three or it reaches none.
 *
 * ⚠ AN EMPTY ARRAY IS SENT AS `null`, NOT AS `[]`. `x = any('{}')` is false in
 * Postgres, so an empty array left to mean itself would match NOTHING and blank
 * the report. 0099's bodies test for both — `p_sources is null or
 * cardinality(p_sources) = 0` — so either would in fact work today; sending
 * null is the belt to that braces, and it keeps the argument list short enough
 * to read in a log.
 *
 * ⚠ `repSources` IS THE REP AND TEAM-LEAD FILTER, RESOLVED. See the note beside
 * `LEADS_REPORT_REP_KEY`: neither is a column on `leads`, so the server turns
 * the chosen reps into the sources they work and INTERSECTS that with any
 * explicit Source choice. Passing it as `null` means no rep filter is active;
 * passing an EMPTY ARRAY means one is and it resolved to no sources at all,
 * which must narrow the report to nothing rather than to everything — so it is
 * the one case where an empty list is sent as a single impossible value rather
 * than as null.
 *
 * ⚠ THE SENTINEL LEADS WITH A SPACE, AND THAT IS WHAT MAKES IT IMPOSSIBLE
 * STRUCTURALLY RATHER THAN BY CONVENTION. `replace_leads()` btrims every cell
 * before it learns a source, and `lead_sources_name_present` (0078) refuses a
 * name that is blank after trimming — so no row of `lead_sources` can ever
 * begin with whitespace, and nothing in `leads.source_name` can equal this.
 *
 * ⚠ AND IT IS PRINTABLE ASCII ON PURPOSE. The first version of this constant
 * picked up a literal NUL (U+0000) from a shell heredoc, which LOOKED like a
 * leading space and is a character Postgres `text` cannot hold at all — so a
 * rep filter that resolved to no sources would have raised `unsupported
 * Unicode escape sequence` instead of rendering an empty report. CLAUDE.md
 * records the same hazard for uploaded cells, which is why
 * `stripUnstorableCharacters()` exists. The unit test asserts the code points.
 */
export const NO_SOURCE_SENTINEL = " (no source)";

export function leadsReportRpcArgs(
  filters: LeadsReportFilters,
  repSources: readonly string[] | null = null,
): Record<string, unknown> {
  const args: Record<string, unknown> = {};

  for (const def of LEADS_REPORT_FILTERS) {
    const chosen = filters[def.key];
    args[def.param] = chosen.length > 0 ? chosen : null;
  }

  if (repSources !== null) {
    const explicit = filters.source;
    const narrowed =
      explicit.length > 0
        ? repSources.filter((source) => explicit.includes(source))
        : [...repSources];
    /*
     * ⚠ THE SENTINEL, AND IT IS NOT PARANOIA. A rep with no mapped source —
     * or a Source choice that does not overlap the chosen reps' — must produce
     * an EMPTY report, not an unfiltered one. Sending `null` would mean "no
     * source filter" and show the whole company; sending `[]` would hit 0099's
     * `cardinality = 0` branch and do the same. A value no source can equal is
     * the only way to say "nothing matches" through a parameter whose empty
     * states both mean "everything".
     */
    args.p_sources = narrowed.length > 0 ? narrowed : [NO_SOURCE_SENTINEL];
  }

  args.p_from = filters.from || null;
  args.p_to = filters.to || null;

  return args;
}

/* ------------------------------------------------------------------ */
/* Describing them                                                     */
/* ------------------------------------------------------------------ */

export function leadsReportFiltersActive(filters: LeadsReportFilters): boolean {
  if (filters.reps.length > 0 || filters.teamLead !== "") return true;
  if (filters.from !== "" || filters.to !== "") return true;
  return LEADS_REPORT_FILTERS.some((def) => filters[def.key].length > 0);
}

export function leadsReportFiltersActiveCount(
  filters: LeadsReportFilters,
): number {
  let count = 0;
  for (const def of LEADS_REPORT_FILTERS) {
    if (filters[def.key].length > 0) count += 1;
  }
  if (filters.reps.length > 0) count += 1;
  if (filters.teamLead !== "") count += 1;
  // The range counts once however many bounds are set — it is one control.
  if (filters.from !== "" || filters.to !== "") count += 1;
  return count;
}

/**
 * What is applied, in words, for the printed header.
 *
 * On paper there is no filter bar, so a printout of a FILTERED report is
 * indistinguishable from one of the whole thing unless the sheet says so. The
 * rep's own list makes the same argument for `describeLeadFilters()`.
 *
 * Rep and team lead are described by the NAMES the caller resolves, because an
 * id on a printed page tells a reader nothing.
 */
export function describeLeadsReportFilters(
  filters: LeadsReportFilters,
  names: { reps?: Record<string, string>; teamLeads?: Record<string, string> } = {},
): string[] {
  const clauses: string[] = [];

  if (filters.teamLead) {
    clauses.push(
      `team lead “${names.teamLeads?.[filters.teamLead] ?? "selected"}”`,
    );
  }
  if (filters.reps.length > 0) {
    clauses.push(
      `representative “${filters.reps
        .map((id) => names.reps?.[id] ?? "selected")
        .join(", ")}”`,
    );
  }
  for (const def of LEADS_REPORT_FILTERS) {
    const values = filters[def.key];
    if (values.length > 0) {
      clauses.push(`${def.label.toLowerCase()} “${values.join(", ")}”`);
    }
  }
  if (filters.from && filters.to) {
    clauses.push(`registration date “${filters.from} to ${filters.to}”`);
  } else if (filters.from) {
    clauses.push(`registration date “from ${filters.from}”`);
  } else if (filters.to) {
    clauses.push(`registration date “to ${filters.to}”`);
  }

  return clauses;
}

/** Is a registration-date bound applied at all? Decides the exclusion note. */
export function leadsReportRangeActive(filters: LeadsReportFilters): boolean {
  return filters.from !== "" || filters.to !== "";
}
