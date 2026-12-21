/**
 * The Registered Institutes Report's filters: the field table, the URL reader,
 * and the param builders.
 *
 * ⚠ PURE, AND NO `server-only`. The filter bar is a client component and reads
 * this module for its field table and its href builder; a `server-only` import
 * here would make it unbuildable. It touches no database and imports nothing but
 * types and one vocabulary, which is what lets
 * `tests/unit/registered-institutes-filters.test.ts` pin the whole derivation.
 *
 * ⚠ ONE FIELD TABLE, FIVE DERIVATIONS, AND THE GUARD TEST IS THE POINT. Every
 * filter must reach: the URL (so it survives a reload and a share), the summary
 * RPC, the breakdown RPC, the rows RPC, and the export route. Written out by
 * hand that is five lists, and the failure is silent — a filter that narrows the
 * screen and not the download hands a client a file that disagrees with the page
 * it came from, and a filter that narrows the table and not the cards puts two
 * plausible figures on one screen with nothing to say which is right. So the
 * table below is the only place a filter is DECLARED, and everything else maps
 * over it. Migration 0102 §8j asserts the other end: that all three functions
 * still carry every `param` named here.
 *
 * ⚠ THE SHAPE IS `leads-report-filters.ts`'s, DELIBERATELY, DOWN TO THE
 * FUNCTION NAMES. That module is the pattern this report was asked to mirror,
 * and a reader who has read one should not have to learn a second set of
 * conventions. What is NOT copied is `NO_SOURCE_SENTINEL` and the rep→source
 * resolution around it: a lead has no owner and had to be reached through its
 * source, which is the whole reason that file needs an impossible value to mean
 * "nothing matches". An institute HAS an owner — `registered_by` is a column —
 * so Representative is an ordinary `uuid[]` filter here and the sentinel has
 * nothing to do.
 */

/* ------------------------------------------------------------------ */
/* The field table                                                     */
/* ------------------------------------------------------------------ */

export interface RegisteredInstitutesFilterDef {
  /** The URL key, and the key `filter_options` carries in the payload. */
  readonly key: string;
  /** What the control is labelled. */
  readonly label: string;
  /** The array parameter all three RPCs take for this field. */
  readonly param: string;
  /**
   * Whether the values are uuids.
   *
   * ⚠ IT DECIDES WHETHER THE URL READER VALIDATES THEM, and that is not
   * cosmetic: Campus, Team Lead and Representative are `uuid[]` parameters, so a
   * comma list or a typo from a hand-edited URL is 22P02 from PostgREST — an
   * error page — rather than a filter. The nine text filters cannot fail that
   * way and are passed through as typed.
   *
   * ⚠ REQUIRED RATHER THAN OPTIONAL, AND SPELLED `false` ON THE NINE. An
   * omission would be indistinguishable from "nobody thought about it", which on
   * a field that decides whether a value is validated before it reaches a `uuid`
   * column is the wrong default to inherit silently — the same reasoning
   * CLAUDE.md records for the upload retry's `retryable === true`. Writing it
   * out also keeps `as const satisfies` from narrowing the nine to a shape with
   * no `uuid` property at all, which is how reading `def.uuid` becomes a type
   * error rather than a lookup.
   */
  readonly uuid: boolean;
}

/**
 * The twelve multi-select filters, in the order the bar renders them.
 *
 * ⚠ EVERY `param` HERE IS A PARAMETER MIGRATION 0102 DECLARES ON ALL THREE
 * FUNCTIONS. All sixteen were written into the three bodies at once, defaulted,
 * precisely so a later filter pass needs no migration: `create or replace
 * function` cannot ADD a parameter — it creates a second overload and PostgREST
 * then answers PGRST203 on every call — so adding one later means a drop and a
 * create, which takes the grants with it and is deploy-coupled.
 *
 * ⚠ AND EVERY `key` IS A KEY `registered_institutes_summary.filter_options`
 * CARRIES. The options come from that payload rather than from a separate read,
 * for the reason 0102 §4 gives: the option universe is computed over the
 * UNFILTERED in-scope set, because options narrowed to what is already chosen
 * collapse to the value already picked and a reader who chooses one city could
 * never choose a second. 0102 §8i asserts each of these keys is still in that
 * function's body.
 *
 * Campus first, then Team Lead, then Representative: each narrows which of the
 * next is worth choosing, and they are the three a supervisor reaches for first.
 */
export const REGISTERED_INSTITUTES_FILTERS = [
  { key: "campus", label: "Campus", param: "p_campuses", uuid: true },
  { key: "teamLead", label: "Team Lead", param: "p_team_leads", uuid: true },
  { key: "rep", label: "Representative", param: "p_reps", uuid: true },
  { key: "type", label: "Institute Type", param: "p_types", uuid: false },
  { key: "status", label: "Institute Status", param: "p_statuses", uuid: false },
  { key: "state", label: "State", param: "p_states", uuid: false },
  { key: "city", label: "City", param: "p_cities", uuid: false },
  { key: "area", label: "Area", param: "p_areas", uuid: false },
  { key: "pincode", label: "PIN Code", param: "p_pincodes", uuid: false },
  { key: "board", label: "Board", param: "p_boards", uuid: false },
  { key: "class11", label: "Class 11 Streams", param: "p_class11", uuid: false },
  { key: "class12", label: "Class 12 Streams", param: "p_class12", uuid: false },
] as const satisfies readonly RegisteredInstitutesFilterDef[];

export type RegisteredInstitutesFilterKey =
  (typeof REGISTERED_INSTITUTES_FILTERS)[number]["key"];

/**
 * Assigned / Unassigned — the one filter that is NOT a multi-select.
 *
 * ⚠ THREE STATES, NOT A CHECKBOX. "" means both, which is not the same question
 * as either of the other two and is the default; a two-state control would have
 * to pick one of them as "off". 0102 reads anything it does not recognise as no
 * filter, so a stale URL narrows by what it can read rather than erroring.
 *
 * ⚠ AND IT IS NOT THE SAME THING AS THE DRILL-DOWN'S `p_unassigned`. This is a
 * FILTER and applies to the cards, both tables and the download alike; that is
 * WHICH CELL WAS CLICKED. Both can be active at once and they AND together — an
 * Unassigned cell clicked under "Assigned only" honestly matches nothing. See
 * `RegisteredInstitutesDrillScope`.
 */
export const ASSIGNMENT_VALUES = ["assigned", "unassigned"] as const;
export type AssignmentFilter = "" | (typeof ASSIGNMENT_VALUES)[number];

export const ASSIGNMENT_LABELS: Record<AssignmentFilter, string> = {
  "": "Assigned and unassigned",
  assigned: "Assigned only",
  unassigned: "Unassigned only",
};

/** The URL keys that are not one of the twelve. */
export const REGISTERED_INSTITUTES_ASSIGNED_KEY = "assigned" as const;
export const REGISTERED_INSTITUTES_FROM_KEY = "from" as const;
export const REGISTERED_INSTITUTES_TO_KEY = "to" as const;
export const REGISTERED_INSTITUTES_Q_KEY = "q" as const;
export const REGISTERED_INSTITUTES_SORT_KEY = "sort" as const;
export const REGISTERED_INSTITUTES_DIR_KEY = "dir" as const;
export const REGISTERED_INSTITUTES_PAGE_KEY = "page" as const;

/** Where the report lives. One constant, so every link agrees. */
export const REGISTERED_INSTITUTES_PATH = "/institutes/registered-institutes";
export const REGISTERED_INSTITUTES_EXPORT_PATH =
  "/api/export/registered-institutes";

/* ------------------------------------------------------------------ */
/* Sorting                                                             */
/* ------------------------------------------------------------------ */

/**
 * The thirteen sortable columns, spelled as migration 0102 §6's whitelist.
 *
 * ⚠ THE SAME THIRTEEN STRINGS, AND THE SQL IS THE AUTHORITY. 0102 resolves
 * `p_sort` into a `sort_text` / `sort_num` pair and falls back to `name` for
 * anything it does not recognise, so a key spelled differently here is a header
 * that silently sorts by name. The unit test pins this list; the SQL's own
 * `case` is what it has to match.
 *
 * ⚠ FOUR OF THE TWENTY-FOUR COLUMNS ARE DELIBERATELY NOT SORTABLE, and it is
 * not an oversight:
 *
 *   Board, Other Board   DERIVED in this app from one `boards` array (there is
 *                        no `other_board` column) — so there is nothing in the
 *                        database to sort by, and sorting by "the first board
 *                        alphabetically" is an order that looks meaningful and
 *                        is not.
 *   Class 11 / 12 Streams  A comma list sorts by its first stream, which groups
 *                        "Science" with "Science, Commerce" and separates both
 *                        from "Commerce, Science" — the same set, two places.
 *
 * Sr. No. is not in the list either, because it IS the current sort's position:
 * sorting by it would mean sorting by the sort.
 */
export const REGISTERED_INSTITUTES_SORTS = [
  "name",
  "type",
  "campus",
  "rep",
  "team_lead",
  "registered_by",
  "registration_date",
  "pincode",
  "state",
  "city",
  "area",
  "status",
  "class12_students",
] as const;

export type RegisteredInstitutesSort =
  (typeof REGISTERED_INSTITUTES_SORTS)[number];

export interface RegisteredInstitutesSortState {
  key: RegisteredInstitutesSort;
  dir: "asc" | "desc";
}

export const DEFAULT_SORT: RegisteredInstitutesSortState = {
  key: "name",
  dir: "asc",
};

/* ------------------------------------------------------------------ */
/* The model                                                           */
/* ------------------------------------------------------------------ */

export type RegisteredInstitutesFilters = {
  [K in RegisteredInstitutesFilterKey]: string[];
} & {
  /** "" | "assigned" | "unassigned" — three states. See ASSIGNMENT_VALUES. */
  assigned: AssignmentFilter;
  /** Registration-date bounds, ISO, already validated against the calendar. */
  from: string;
  to: string;
  /** The common search bar: name, representative, address, city, area, PIN. */
  q: string;
};

export function emptyRegisteredInstitutesFilters(): RegisteredInstitutesFilters {
  /*
   * Built in two halves and asserted once, the same shape
   * `emptyLeadsReportFilters()` uses: the twelve keys come from the TABLE rather
   * than being written out here, so adding a filter is one entry there and
   * nothing at all in this function.
   */
  const filters = {
    assigned: "",
    from: "",
    to: "",
    q: "",
  } as unknown as RegisteredInstitutesFilters;
  for (const def of REGISTERED_INSTITUTES_FILTERS) filters[def.key] = [];
  return filters;
}

/* ------------------------------------------------------------------ */
/* Reading the URL                                                     */
/* ------------------------------------------------------------------ */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** How long a search term may be, so a forged URL cannot post a novel. */
export const MAX_SEARCH_LENGTH = 120;

/**
 * An ISO bound, or "".
 *
 * ⚠ THE CALENDAR IS CHECKED, NOT ONLY THE SHAPE. `2026-02-31` matches the regex
 * and is not a date; passed to Postgres as a `date` it would be a 22008 rather
 * than a filter, and the screen would show an error where it should show a
 * month. The same check `readBound()` in `leads-report-filters.ts` makes, so the
 * two reports agree about what a usable bound is.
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

const first = (value: SearchParamValue): string =>
  typeof value === "string" ? value : Array.isArray(value) ? (value[0] ?? "") : "";

/**
 * The filters a URL carries.
 *
 * ⚠ ONE READER FOR THE SCREEN AND THE EXPORT ROUTE. The route rebuilds the
 * filters from its own query string and must arrive at the same object the page
 * did, or a download silently answers a different question. That is why this
 * takes a plain record rather than a `URLSearchParams`: a Next.js page gets the
 * first and a route handler the second, and `registeredInstitutesFiltersFrom()`
 * below bridges them.
 *
 * ⚠ AN UNPARSEABLE VALUE IS DROPPED, NOT REFUSED. A stale or hand-edited URL
 * should narrow by what it can read and ignore the rest — refusing would turn a
 * shared link into an error page long after whoever shared it has gone. The one
 * thing that cannot simply be dropped is a malformed uuid, because it would
 * reach a `uuid[]` parameter; `def.uuid` is what decides.
 */
export function readRegisteredInstitutesFilters(
  searchParams: Record<string, SearchParamValue>,
): RegisteredInstitutesFilters {
  const filters = emptyRegisteredInstitutesFilters();

  for (const def of REGISTERED_INSTITUTES_FILTERS) {
    const values = asList(searchParams[def.key]).filter((value) => value !== "");
    filters[def.key] = def.uuid
      ? // Deduplicated as well as validated: a uuid repeated in the query
        // string would be sent twice to `= any(...)`, which is harmless but
        // makes the applied-filter sentence read "Campus A, Campus A".
        [...new Set(values.filter((value) => UUID.test(value)))]
      : [...new Set(values)];
  }

  const assigned = first(searchParams[REGISTERED_INSTITUTES_ASSIGNED_KEY]);
  filters.assigned = (ASSIGNMENT_VALUES as readonly string[]).includes(assigned)
    ? (assigned as AssignmentFilter)
    : "";

  filters.from = readBound(first(searchParams[REGISTERED_INSTITUTES_FROM_KEY]));
  filters.to = readBound(first(searchParams[REGISTERED_INSTITUTES_TO_KEY]));

  filters.q = first(searchParams[REGISTERED_INSTITUTES_Q_KEY])
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);

  return filters;
}

/** The same reader, for a route handler's `URLSearchParams`. */
export function registeredInstitutesFiltersFrom(
  params: URLSearchParams,
): RegisteredInstitutesFilters {
  const record: Record<string, SearchParamValue> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    record[key] = all.length > 1 ? all : all[0];
  }
  return readRegisteredInstitutesFilters(record);
}

/**
 * The sort a URL carries, falling back to the default.
 *
 * Unrecognised keys fall back rather than erroring, for the reason 0102 §6 gives
 * from the SQL side: a stale bookmark naming a column that has since been
 * removed should still open the report, and the heading it would have sorted by
 * is no longer on screen to explain an error.
 */
export function readRegisteredInstitutesSort(
  searchParams: Record<string, SearchParamValue>,
): RegisteredInstitutesSortState {
  const key = first(searchParams[REGISTERED_INSTITUTES_SORT_KEY]);
  const dir = first(searchParams[REGISTERED_INSTITUTES_DIR_KEY]);
  return {
    key: (REGISTERED_INSTITUTES_SORTS as readonly string[]).includes(key)
      ? (key as RegisteredInstitutesSort)
      : DEFAULT_SORT.key,
    dir: dir === "desc" ? "desc" : "asc",
  };
}

/** The 1-based page a URL carries. Anything unreadable is page 1. */
export function readRegisteredInstitutesPage(
  searchParams: Record<string, SearchParamValue>,
): number {
  const raw = Number(first(searchParams[REGISTERED_INSTITUTES_PAGE_KEY]));
  return Number.isInteger(raw) && raw >= 1 ? raw : 1;
}

/* ------------------------------------------------------------------ */
/* Writing the URL                                                     */
/* ------------------------------------------------------------------ */

/**
 * The filters as URL pairs — the ONE builder the screen's links, the sort
 * headers, the pager and the export route are all built from.
 *
 * ⚠ PAIRS AND NOT A STRING, so a caller can append its own keys without
 * re-parsing. The sort headers append `sort` and `dir`; the pager appends
 * `page`; the download appends nothing.
 *
 * Empty values are omitted so a cleared filter leaves no trace in the URL — a
 * `?city=` that means "all cities" is indistinguishable from a bug.
 */
export function registeredInstitutesFilterParams(
  filters: RegisteredInstitutesFilters,
): [string, string][] {
  const params: [string, string][] = [];

  for (const def of REGISTERED_INSTITUTES_FILTERS) {
    for (const value of filters[def.key]) {
      if (value !== "") params.push([def.key, value]);
    }
  }
  if (filters.assigned !== "") {
    params.push([REGISTERED_INSTITUTES_ASSIGNED_KEY, filters.assigned]);
  }
  if (filters.from) params.push([REGISTERED_INSTITUTES_FROM_KEY, filters.from]);
  if (filters.to) params.push([REGISTERED_INSTITUTES_TO_KEY, filters.to]);
  if (filters.q) params.push([REGISTERED_INSTITUTES_Q_KEY, filters.q]);

  return params;
}

/**
 * The report's own URL under a set of filters.
 *
 * ⚠ `page` IS DELIBERATELY NOT CARRIED. Applying a filter changes which rows
 * exist, so staying on page 7 of a result that now has two pages would land the
 * reader on an empty table with a pager that says "Page 7 of 2". Every filter
 * change returns to page 1; the sort headers and the pager carry the page
 * themselves because neither changes the SET.
 */
export function registeredInstitutesHref(
  filters: RegisteredInstitutesFilters,
  extra: readonly (readonly [string, string])[] = [],
): string {
  const params = new URLSearchParams(
    registeredInstitutesFilterParams(filters) as [string, string][],
  );
  for (const [key, value] of extra) params.append(key, value);
  const query = params.toString();
  return query
    ? `${REGISTERED_INSTITUTES_PATH}?${query}`
    : REGISTERED_INSTITUTES_PATH;
}

/**
 * Where a sort header points: this column, reversing it if it is already active.
 *
 * ⚠ IT KEEPS THE PAGE. Sorting does not change which rows MATCH, only their
 * order — but it does change which rows are on page 3, so a reader who sorts
 * while on page 3 lands on the third page of the new order. That is the
 * behaviour a spreadsheet has, and the alternative (silently jumping to page 1)
 * loses their place for no reason a reader could predict.
 */
export function registeredInstitutesSortHref(
  column: RegisteredInstitutesSort,
  current: RegisteredInstitutesSortState,
  filters: RegisteredInstitutesFilters,
  page: number,
): string {
  const dir = current.key === column && current.dir === "asc" ? "desc" : "asc";
  const extra: [string, string][] = [
    [REGISTERED_INSTITUTES_SORT_KEY, column],
    [REGISTERED_INSTITUTES_DIR_KEY, dir],
  ];
  if (page > 1) extra.push([REGISTERED_INSTITUTES_PAGE_KEY, String(page)]);
  return registeredInstitutesHref(filters, extra);
}

/* ------------------------------------------------------------------ */
/* The download's URL                                                   */
/* ------------------------------------------------------------------ */

/**
 * The drill-down's own URL keys.
 *
 * ⚠ PREFIXED `cell`, BECAUSE `rep` AND `type` ARE ALREADY FILTER KEYS AND THESE
 * ARE A DIFFERENT QUESTION. The twelve filters narrow the whole report; these
 * three say WHICH CELL of the Representative-Wise Summary was clicked, and both
 * sets travel in the same query string when a drill-down is downloaded. Reusing
 * `rep` for both would make a clicked representative indistinguishable from a
 * filtered one — and they behave differently: a filter narrows the cards and all
 * four sheets, a clicked cell narrows only the institute list.
 */
export const CELL_REP_KEY = "cellRep" as const;
export const CELL_TYPE_KEY = "cellType" as const;
export const CELL_UNASSIGNED_KEY = "cellUnassigned" as const;

/**
 * Where a Download Excel button points.
 *
 * ⚠ ONE BUILDER FOR THE REPORT'S HEADER AND FOR THE DRILL-DOWN'S PANEL, so the
 * file and the screen cannot diverge. With no `cell` the file is the whole
 * filtered report; with one, sheet 1 is that cell's institutes and the three
 * summary sheets are still the whole filtered report — see
 * `buildRegisteredInstitutesExport` for why.
 *
 * ⚠ THE SORT TRAVELS, SO THE FILE IS IN THE ORDER THE READER WAS LOOKING AT.
 * It changes no figure, and a download that silently re-sorted would make the
 * row a client is looking for hard to find in the file they just took.
 */
export function registeredInstitutesExportHref(
  filters: RegisteredInstitutesFilters,
  sort?: RegisteredInstitutesSortState,
  cell?: {
    rep?: string | null;
    unassigned?: boolean;
    type?: string | null;
  },
): string {
  const params = new URLSearchParams(
    registeredInstitutesFilterParams(filters) as [string, string][],
  );
  if (sort) {
    params.append(REGISTERED_INSTITUTES_SORT_KEY, sort.key);
    params.append(REGISTERED_INSTITUTES_DIR_KEY, sort.dir);
  }
  if (cell?.rep) params.append(CELL_REP_KEY, cell.rep);
  // Only when true: an absent flag and `false` mean the same thing, and the
  // shorter URL is the one a person can read.
  if (cell?.unassigned) params.append(CELL_UNASSIGNED_KEY, "1");
  if (cell?.type) params.append(CELL_TYPE_KEY, cell.type);
  const query = params.toString();
  return query
    ? `${REGISTERED_INSTITUTES_EXPORT_PATH}?${query}`
    : REGISTERED_INSTITUTES_EXPORT_PATH;
}

/** Where a pager link points: the same question, a different window. */
export function registeredInstitutesPageHref(
  page: number,
  sort: RegisteredInstitutesSortState,
  filters: RegisteredInstitutesFilters,
): string {
  const extra: [string, string][] = [];
  if (sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir) {
    extra.push(
      [REGISTERED_INSTITUTES_SORT_KEY, sort.key],
      [REGISTERED_INSTITUTES_DIR_KEY, sort.dir],
    );
  }
  if (page > 1) extra.push([REGISTERED_INSTITUTES_PAGE_KEY, String(page)]);
  return registeredInstitutesHref(filters, extra);
}

/* ------------------------------------------------------------------ */
/* Writing the RPC arguments                                           */
/* ------------------------------------------------------------------ */

/**
 * The filters as RPC arguments, for all three of migration 0102's functions.
 *
 * ⚠ ONE BUILDER, THREE FUNCTIONS, AND THAT IS WHY THE CARDS, THE TWO TABLES AND
 * EVERY DRILL-DOWN CANNOT DISAGREE. All three take the same sixteen parameters
 * with the same names and the same defaults, so there is nothing to translate
 * between them — a filter either reaches all three or it reaches none. 0102 §8j
 * asserts the SQL half of that.
 *
 * ⚠ AN EMPTY ARRAY IS SENT AS `null`, NOT AS `[]`. `x = any('{}')` is false in
 * Postgres, so an empty array left to mean itself would match NOTHING and blank
 * the report. 0102's bodies test for both — `p_x is null or cardinality(p_x) =
 * 0` — so either would in fact work today; sending null is the belt to that
 * braces, and it keeps the argument list short enough to read in a log.
 *
 * ⚠ AND THERE IS NO IMPOSSIBLE-VALUE SENTINEL HERE. `leads-report-filters.ts`
 * needs `NO_SOURCE_SENTINEL` because a rep filter there has to be resolved into
 * a SOURCE list, which can legitimately come out empty and must then mean
 * "nothing matches" rather than "no filter". Representative is a real column on
 * `institutes`, so an empty selection here simply means the reader has chosen no
 * representative — which is no filter, honestly.
 */
export function registeredInstitutesRpcArgs(
  filters: RegisteredInstitutesFilters,
): Record<string, unknown> {
  const args: Record<string, unknown> = {};

  for (const def of REGISTERED_INSTITUTES_FILTERS) {
    const chosen = filters[def.key];
    args[def.param] = chosen.length > 0 ? chosen : null;
  }

  args.p_assigned = filters.assigned === "" ? null : filters.assigned;
  args.p_from = filters.from || null;
  args.p_to = filters.to || null;
  args.p_q = filters.q.trim() || null;

  return args;
}

/* ------------------------------------------------------------------ */
/* Describing them                                                     */
/* ------------------------------------------------------------------ */

export function registeredInstitutesFiltersActive(
  filters: RegisteredInstitutesFilters,
): boolean {
  if (filters.assigned !== "" || filters.q !== "") return true;
  if (filters.from !== "" || filters.to !== "") return true;
  return REGISTERED_INSTITUTES_FILTERS.some(
    (def) => filters[def.key].length > 0,
  );
}

export function registeredInstitutesFiltersActiveCount(
  filters: RegisteredInstitutesFilters,
): number {
  let count = 0;
  for (const def of REGISTERED_INSTITUTES_FILTERS) {
    if (filters[def.key].length > 0) count += 1;
  }
  if (filters.assigned !== "") count += 1;
  if (filters.q !== "") count += 1;
  // The range counts once however many bounds are set — it is one control.
  if (filters.from !== "" || filters.to !== "") count += 1;
  return count;
}

/**
 * What is applied, in words, for the printed header and the .xlsx title row.
 *
 * On paper and in a spreadsheet there is no filter bar, so a filtered export is
 * indistinguishable from one of the whole registry unless the document says so.
 * The leads report makes the same argument for `describeLeadsReportFilters()`.
 *
 * ⚠ THE NAMES, NOT THE IDS, for the three uuid filters. A line that says
 * `campus "a8c215fd-…"` tells a reader nothing, and this sentence is the only
 * thing in a downloaded file that says it is not the whole registry. The caller
 * passes the label lookup it already has from `filter_options`.
 */
export function describeRegisteredInstitutesFilters(
  filters: RegisteredInstitutesFilters,
  labels: Record<string, Record<string, string>> = {},
): string[] {
  const clauses: string[] = [];

  for (const def of REGISTERED_INSTITUTES_FILTERS) {
    const values = filters[def.key];
    if (values.length === 0) continue;
    const named = values.map(
      (value) => labels[def.key]?.[value] ?? (def.uuid ? "selected" : value),
    );
    clauses.push(`${def.label.toLowerCase()} “${named.join(", ")}”`);
  }

  if (filters.assigned !== "") {
    clauses.push(ASSIGNMENT_LABELS[filters.assigned].toLowerCase());
  }
  if (filters.from && filters.to) {
    clauses.push(`registered “${filters.from} to ${filters.to}”`);
  } else if (filters.from) {
    clauses.push(`registered “from ${filters.from}”`);
  } else if (filters.to) {
    clauses.push(`registered “to ${filters.to}”`);
  }
  if (filters.q) clauses.push(`search “${filters.q}”`);

  return clauses;
}
