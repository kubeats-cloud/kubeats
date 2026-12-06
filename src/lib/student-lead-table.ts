/**
 * The listing screen's columns, filters and sort — a PLAIN module, imported by
 * the client table and by the server page alike.
 *
 * ⚠ THE FILTER MODEL IS SERVER-SIDE HERE, AND THAT IS THE ONE PLACE THIS
 * DELIBERATELY DIVERGES FROM `/leads`.
 *
 * `validation/lead-filters.ts` derives every filter's OPTIONS from the rows
 * already in memory (`distinctSorted()` over the loaded snapshot) and filters
 * them with `filterLeads()` in TypeScript. That is right there and would be
 * wrong here, for a reason about the data rather than about taste:
 * `public.leads` is one Meritto snapshot, fully replaced on every upload and
 * read in its entirety — about 480 rows, all of which the page already holds.
 * `public.student_leads` is PERSISTENT AND GROWING: nobody replaces it, every
 * rep adds to it for ever, and a page that loaded all of them to compute a
 * filter's options would get slower every week until it stopped loading.
 *
 * So two things move to the server, and they move for two different reasons:
 *
 *   FILTERING + PAGING   because the set is unbounded. The query runs in
 *                        Postgres over an index and returns one page.
 *   THE OPTIONS          because they are not in the page any more — and
 *                        because they should never have been derived from
 *                        rows. Programme, status and sub-status are
 *                        CONFIGURED lists (0087), so the filter offers what an
 *                        admin configured, not what happens to appear on the
 *                        fifteen rows on screen. A filter whose options come
 *                        from the current page cannot be used to find the rows
 *                        that are not on it.
 *
 * Everything else is reused wholesale: `auditWindow()` pages it,
 * `FilterMultiSelect` renders each control, `SortHeaderLabel` draws the
 * headers, `useTableView` remembers folded columns, and `TableFrame` is the
 * scrollbox.
 */

/* ------------------------------------------------------------------ */
/* Columns                                                             */
/* ------------------------------------------------------------------ */

export interface StudentLeadColumnDef {
  key: string;
  label: string;
  /**
   * The database column this header sorts by, or null for a column that does
   * not sort. `sortHeaderAria()` reads the null to decide whether to announce
   * the column as sortable at all.
   */
  sortKey: StudentLeadSortKey | null;
  /** False for the three a reader may never fold away. See below. */
  hideable: boolean;
}

/**
 * ⚠ STUDENT NAME, STATUS AND ACTIONS CANNOT BE HIDDEN, and the reason differs
 * for each. The name is the frozen first column and the only thing that
 * identifies a row — folding it leaves fifteen anonymous lines. The status is
 * what the whole screen is about. Actions is the way out of the table, and a
 * reader who folded it would have no route to a lead and no obvious way back.
 * `LEAD_COLUMNS` makes the same three-column exception for the same reason.
 */
export const STUDENT_LEAD_COLUMNS: readonly StudentLeadColumnDef[] = [
  { key: "name", label: "Student Name", sortKey: "student_name", hideable: false },
  { key: "mobile", label: "Mobile", sortKey: null, hideable: true },
  { key: "email", label: "Email", sortKey: null, hideable: true },
  { key: "program", label: "Program", sortKey: null, hideable: true },
  { key: "status", label: "Status", sortKey: null, hideable: false },
  { key: "subStatus", label: "Sub Status", sortKey: null, hideable: true },
  {
    key: "followUp",
    label: "Follow-up Date",
    sortKey: "follow_up_date",
    hideable: true,
  },
  { key: "created", label: "Created", sortKey: "created_at", hideable: true },
  { key: "updated", label: "Last Updated", sortKey: "updated_at", hideable: true },
  { key: "actions", label: "Actions", sortKey: null, hideable: false },
] as const;

export const STUDENT_LEAD_COLUMN_KEYS: readonly string[] =
  STUDENT_LEAD_COLUMNS.map((column) => column.key);

export const STUDENT_LEAD_HIDEABLE_COLUMNS = STUDENT_LEAD_COLUMNS.filter(
  (column) => column.hideable,
);

/* ------------------------------------------------------------------ */
/* Sort                                                                */
/* ------------------------------------------------------------------ */

/**
 * ⚠ A CLOSED LIST, BECAUSE IT REACHES A QUERY. These four strings are passed
 * to PostgREST's `.order()`, so an unchecked value from a URL would be a
 * column name a stranger chose. `readStudentLeadSort()` below is the only way
 * one gets in, and it falls back rather than throwing — a hand-edited sort
 * parameter should show the default list, not an error page.
 *
 * Status, programme and sub-status are deliberately NOT sortable. They are
 * resolved through an embed, so ordering by one would mean ordering by its
 * uuid — which looks like it works and sorts by nothing a reader can see.
 * Sorting by a status's NAME needs a view or a join Pass 4 may add; offering
 * it now would be offering a control that lies.
 */
export const STUDENT_LEAD_SORT_KEYS = [
  "student_name",
  "follow_up_date",
  "created_at",
  "updated_at",
] as const;
export type StudentLeadSortKey = (typeof STUDENT_LEAD_SORT_KEYS)[number];

export const STUDENT_LEAD_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type StudentLeadSortDirection =
  (typeof STUDENT_LEAD_SORT_DIRECTIONS)[number];

export interface StudentLeadSort {
  key: StudentLeadSortKey;
  dir: StudentLeadSortDirection;
}

/**
 * Newest first, which is what a rep opening their own list is looking for: the
 * lead they added this morning. Sorting by follow-up date would put the
 * overdue ones on top, which is the DASHBOARD's job and already done there.
 */
export const DEFAULT_STUDENT_LEAD_SORT: StudentLeadSort = {
  key: "created_at",
  dir: "desc",
};

export function readStudentLeadSort(
  key: string | undefined,
  dir: string | undefined,
): StudentLeadSort {
  const sortKey = (STUDENT_LEAD_SORT_KEYS as readonly string[]).includes(key ?? "")
    ? (key as StudentLeadSortKey)
    : DEFAULT_STUDENT_LEAD_SORT.key;
  const sortDir = (STUDENT_LEAD_SORT_DIRECTIONS as readonly string[]).includes(
    dir ?? "",
  )
    ? (dir as StudentLeadSortDirection)
    : DEFAULT_STUDENT_LEAD_SORT.dir;
  return { key: sortKey, dir: sortDir };
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

/**
 * Open / Closed, as a filter over the CATEGORY rather than over a list of
 * status names. An admin adding a status gets it in the right bucket with no
 * deploy — the same reason Pass 4's report will read the category and the
 * flags rather than matching names.
 */
export const STUDENT_LEAD_CATEGORIES = ["open", "closed"] as const;
export type StudentLeadCategoryFilter =
  (typeof STUDENT_LEAD_CATEGORIES)[number];

export interface StudentLeadFilters {
  /** Name or mobile. One box, because a rep searching knows which they have. */
  q: string;
  programIds: string[];
  statusIds: string[];
  subStatusIds: string[];
  categories: string[];
  /** Follow-up date range, inclusive. Either end may stand alone. */
  from: string | null;
  to: string | null;

  /*
   * ⚠ THE THREE BELOW ARE STAFF-ONLY, AND THEY ARE READ FOR EVERYBODY.
   *
   * A rep is never OFFERED these controls — their list is their own, so a
   * campus or rep filter would narrow one person's pipeline to itself. But
   * they are parsed from the URL whatever the role, deliberately: narrowing
   * is never a way to see more, and `student_leads_select` is what decides
   * which rows exist. A rep who hand-edited `?rep=<somebody else>` gets an
   * empty list rather than somebody else's leads — the filter intersects with
   * RLS, it does not bypass it.
   *
   * Refusing them for a rep would mean a second role check in a module whose
   * whole stance is that scoping is the database's job, and it would buy
   * nothing.
   */
  campusIds: string[];
  repIds: string[];
  /** Resolved to that lead's reps at query time; see `listStudentLeads()`. */
  teamLeadIds: string[];
}

export function emptyStudentLeadFilters(): StudentLeadFilters {
  return {
    q: "",
    programIds: [],
    statusIds: [],
    subStatusIds: [],
    categories: [],
    from: null,
    to: null,
    campusIds: [],
    repIds: [],
    teamLeadIds: [],
  };
}

/** The query-parameter names, in one place so the page and the links agree. */
export const STUDENT_LEAD_PARAM = {
  q: "q",
  program: "program",
  status: "status",
  subStatus: "sub",
  category: "cat",
  from: "from",
  to: "to",
  sortKey: "sort",
  sortDir: "dir",
  page: "page",
  campus: "campus",
  rep: "rep",
  teamLead: "lead",
} as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const many = (value: string | string[] | undefined): string[] => {
  if (Array.isArray(value)) return value.filter((v) => v !== "");
  return value && value !== "" ? [value] : [];
};

const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export function readStudentLeadFilters(
  params: Record<string, string | string[] | undefined>,
): StudentLeadFilters {
  const from = one(params[STUDENT_LEAD_PARAM.from]);
  const to = one(params[STUDENT_LEAD_PARAM.to]);
  return {
    q: (one(params[STUDENT_LEAD_PARAM.q]) ?? "").trim().slice(0, 120),
    programIds: many(params[STUDENT_LEAD_PARAM.program]),
    statusIds: many(params[STUDENT_LEAD_PARAM.status]),
    subStatusIds: many(params[STUDENT_LEAD_PARAM.subStatus]),
    // Narrowed to the two the column accepts, so a hand-edited value cannot
    // reach the query as a third category nothing matches.
    categories: many(params[STUDENT_LEAD_PARAM.category]).filter((value) =>
      (STUDENT_LEAD_CATEGORIES as readonly string[]).includes(value),
    ),
    // A malformed date is DROPPED rather than refused. Nothing is being
    // written, and the honest answer for a read is the unfiltered list rather
    // than an error about a URL somebody shared.
    from: from && DATE.test(from) ? from : null,
    to: to && DATE.test(to) ? to : null,
    campusIds: many(params[STUDENT_LEAD_PARAM.campus]),
    repIds: many(params[STUDENT_LEAD_PARAM.rep]),
    teamLeadIds: many(params[STUDENT_LEAD_PARAM.teamLead]),
  };
}

/**
 * The filters as URL entries.
 *
 * ⚠ ENTRIES, NOT A RECORD, and `auditHref()` is therefore not used on this
 * screen — the same call `/leads` made and recorded. A `Record<string, string>`
 * cannot express `?status=a&status=b`; its second value overwrites the first,
 * so a pager link would silently drop all but one value of every multi-select
 * and page two would show a wider list than page one. `auditWindow()` is
 * untouched and still shared.
 */
export function studentLeadParams(
  filters: StudentLeadFilters,
  sort: StudentLeadSort,
): [string, string][] {
  const entries: [string, string][] = [];
  if (filters.q) entries.push([STUDENT_LEAD_PARAM.q, filters.q]);
  for (const id of filters.programIds) entries.push([STUDENT_LEAD_PARAM.program, id]);
  for (const id of filters.statusIds) entries.push([STUDENT_LEAD_PARAM.status, id]);
  for (const id of filters.subStatusIds) {
    entries.push([STUDENT_LEAD_PARAM.subStatus, id]);
  }
  for (const value of filters.categories) {
    entries.push([STUDENT_LEAD_PARAM.category, value]);
  }
  if (filters.from) entries.push([STUDENT_LEAD_PARAM.from, filters.from]);
  if (filters.to) entries.push([STUDENT_LEAD_PARAM.to, filters.to]);
  for (const id of filters.campusIds) entries.push([STUDENT_LEAD_PARAM.campus, id]);
  for (const id of filters.repIds) entries.push([STUDENT_LEAD_PARAM.rep, id]);
  for (const id of filters.teamLeadIds) {
    entries.push([STUDENT_LEAD_PARAM.teamLead, id]);
  }
  if (sort.key !== DEFAULT_STUDENT_LEAD_SORT.key) {
    entries.push([STUDENT_LEAD_PARAM.sortKey, sort.key]);
  }
  if (sort.dir !== DEFAULT_STUDENT_LEAD_SORT.dir) {
    entries.push([STUDENT_LEAD_PARAM.sortDir, sort.dir]);
  }
  return entries;
}

export function studentLeadHref(
  params: [string, string][],
  page: number,
): string {
  const search = new URLSearchParams(params);
  if (page > 1) search.set(STUDENT_LEAD_PARAM.page, String(page));
  const query = search.toString();
  return query ? `/student-leads?${query}` : "/student-leads";
}

/**
 * Where one sortable header points.
 *
 * The ACTIVE column points at the OPPOSITE direction, which is what makes a
 * second tap reverse it; every other column starts at the direction that
 * column is usually wanted in — descending for the three dates (newest and
 * soonest first), ascending for a name. `SortHeaderLabel` draws the
 * three-state indicator from the same pair.
 */
export function studentLeadSortHref(
  column: StudentLeadSortKey,
  filters: StudentLeadFilters,
  sort: StudentLeadSort,
): string {
  const next: StudentLeadSort =
    sort.key === column
      ? { key: column, dir: sort.dir === "asc" ? "desc" : "asc" }
      : { key: column, dir: column === "student_name" ? "asc" : "desc" };
  // Page 1, deliberately: a reorder makes the current page number meaningless,
  // and landing on page four of a newly sorted list reads as a bug.
  return studentLeadHref(studentLeadParams(filters, next), 1);
}

export function studentLeadFiltersActive(filters: StudentLeadFilters): boolean {
  return (
    filters.q !== "" ||
    filters.programIds.length > 0 ||
    filters.statusIds.length > 0 ||
    filters.subStatusIds.length > 0 ||
    filters.categories.length > 0 ||
    filters.from !== null ||
    filters.to !== null ||
    filters.campusIds.length > 0 ||
    filters.repIds.length > 0 ||
    filters.teamLeadIds.length > 0
  );
}

/* ------------------------------------------------------------------ */
/* Row shape                                                           */
/* ------------------------------------------------------------------ */

/**
 * One row as the table renders it — names already resolved, so the component
 * holds no ids it would have to look up and no catalogue it would have to be
 * handed.
 */
export interface StudentLeadRow {
  id: string;
  studentName: string;
  mobile: string | null;
  email: string | null;
  programName: string | null;
  statusName: string;
  statusCategory: StudentLeadCategoryFilter;
  statusTone: string;
  subStatusName: string | null;
  followUpDate: string | null;
  createdAt: string;
  updatedAt: string;
  /** Shown to staff only; a rep's own name told back to them says nothing. */
  repName: string | null;
}
