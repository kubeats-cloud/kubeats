/**
 * The student lead report's shape: its nine metrics, its groupings, and the
 * filter model its page and its export route both read.
 *
 * ⚠ A PLAIN MODULE. The filters component imports it, the server page imports
 * it, and the export route imports it — so one URL means one report in all
 * three. `lead-target-report.ts` is the same shape for the same reason.
 *
 * ⚠ AND THE METRICS ARE DEFINED ONCE, HERE. `/leads/report`'s own header
 * records what this is for: that page renders its numbers four times over —
 * the `<thead>`, a row per group, the subtotal and the grand total — and
 * "written out by hand that is four copies of the same list, and the failure
 * is not a crash — it is a header that says 'Admission' over a column of
 * Verified figures, on a PDF a client reads and nobody re-checks". This page
 * renders them in five places (it adds the summary cards), so the list is a
 * table and every renderer maps it.
 */

/* ------------------------------------------------------------------ */
/* The row the RPC returns                                             */
/* ------------------------------------------------------------------ */

/**
 * One group's numbers, as `student_lead_report()` (0090) returns them.
 *
 * The conversion rate is deliberately NOT here: it is a division, the RPC
 * leaves it to the caller, and `conversionOf()` below is the one place it is
 * computed — with the divide-by-zero guard that a per-call expression would
 * eventually forget.
 */
export interface StudentLeadReportGroup {
  groupId: string | null;
  groupLabel: string;
  total: number;
  newLeads: number;
  openLeads: number;
  closedLeads: number;
  interested: number;
  confirmedAdmissions: number;
  pendingFollowUps: number;
  overdueFollowUps: number;
}

/** Every numeric field of a group — what a card, a column and a total share. */
export type StudentLeadMetricKey = Exclude<
  keyof StudentLeadReportGroup,
  "groupId" | "groupLabel"
>;

export interface StudentLeadMetricDef {
  key: StudentLeadMetricKey;
  /** The column heading and the card title. One string, so they cannot differ. */
  label: string;
  /**
   * The semantic colour, for the CARD only.
   *
   * ⚠ BODY ROWS AND TOTALS DELIBERATELY IGNORE IT, which is the call
   * `/leads/report` makes and states: those rows are already `font-semibold`
   * against a filled background, "and colouring a bold cell on a tint is where
   * the semantic palette stops being legible".
   */
  tone: "success" | "warning" | "danger" | "neutral";
  /** One line under the card, saying what the number actually counts. */
  hint: string;
}

/**
 * The nine, in the order they read.
 *
 * ⚠ FOUR OF THEM COME FROM A FLAG OR THE CATEGORY ON THE STATUS ROW, NEVER
 * FROM A NAME — Open, Closed, Interested and Confirmed admissions. 0090's
 * header carries the argument and its proof block asserts the absence of any
 * status literal in the RPC. The hints below say so in a rep's words, because
 * "what counts as interested?" is the first question a supervisor asks and
 * the honest answer is "whatever an admin ticked in Settings".
 */
export const STUDENT_LEAD_METRICS: readonly StudentLeadMetricDef[] = [
  {
    key: "total",
    label: "Total leads",
    tone: "neutral",
    hint: "Everything in scope for these filters.",
  },
  {
    key: "newLeads",
    label: "New",
    tone: "neutral",
    hint: "Added inside the date range. With no range this equals the total.",
  },
  {
    key: "openLeads",
    label: "Open",
    tone: "warning",
    hint: "Sitting at a status an admin marked open.",
  },
  {
    key: "closedLeads",
    label: "Closed",
    tone: "neutral",
    hint: "Sitting at a status an admin marked closed.",
  },
  {
    key: "interested",
    label: "Interested",
    tone: "warning",
    hint: "At a status ticked “counts as interest” in Settings.",
  },
  {
    key: "confirmedAdmissions",
    label: "Confirmed admissions",
    tone: "success",
    hint: "At the one status ticked “counts as a confirmed admission”.",
  },
  {
    key: "pendingFollowUps",
    label: "Pending follow-ups",
    tone: "warning",
    hint: "Owed right now, whatever the date range says.",
  },
  {
    key: "overdueFollowUps",
    label: "Overdue follow-ups",
    tone: "danger",
    hint: "Pending and already past their day.",
  },
] as const;

/**
 * Confirmed admissions over total, as a percentage — or null.
 *
 * ⚠ NULL RATHER THAN ZERO WHEN THERE ARE NO LEADS, and the distinction is the
 * point. A rep with no leads has not converted 0% of anything; they have no
 * rate. Printing 0% beside a row of dashes invites somebody to average it into
 * a team figure, and `lead-target-report.ts`'s `pctLabel()` makes the same
 * argument for the same reason. The RPC guards the division too — it returns
 * the two counts and leaves the arithmetic here, which is what keeps one
 * definition of the rate for the cards, the table, the total and the export.
 */
export function conversionOf(group: {
  total: number;
  confirmedAdmissions: number;
}): number | null {
  if (group.total <= 0) return null;
  return (group.confirmedAdmissions / group.total) * 100;
}

/** The rate as it prints. "—" for a group with nothing in it. */
export function conversionLabel(group: {
  total: number;
  confirmedAdmissions: number;
}): string {
  const rate = conversionOf(group);
  return rate === null ? "—" : `${Math.round(rate)}%`;
}

/**
 * Every group's numbers added up.
 *
 * ⚠ THE GRAND TOTAL IS SUMMED FROM THE ROWS RATHER THAN ASKED FOR SEPARATELY,
 * so the cards, the table and the total row cannot disagree — the property
 * `/leads/report` has and the reason its RPC returns one row per source rather
 * than a tree. A second query for the total would be a second answer to one
 * question, and the client would find the disagreement before we did.
 *
 * The conversion rate is NOT summed: it is recomputed from the summed total
 * and the summed admissions, because averaging percentages weights a rep with
 * three leads the same as one with three hundred.
 */
export function totalOf(
  groups: readonly StudentLeadReportGroup[],
): StudentLeadReportGroup {
  const sum = (key: StudentLeadMetricKey) =>
    groups.reduce((running, group) => running + group[key], 0);

  return {
    groupId: null,
    groupLabel: "All",
    total: sum("total"),
    newLeads: sum("newLeads"),
    openLeads: sum("openLeads"),
    closedLeads: sum("closedLeads"),
    interested: sum("interested"),
    confirmedAdmissions: sum("confirmedAdmissions"),
    pendingFollowUps: sum("pendingFollowUps"),
    overdueFollowUps: sum("overdueFollowUps"),
  };
}

/* ------------------------------------------------------------------ */
/* Grouping                                                            */
/* ------------------------------------------------------------------ */

/**
 * ⚠ A CLOSED LIST, because the value reaches the RPC's `p_group_by`. That
 * function validates it again against the same four and raises rather than
 * interpolating — there is no dynamic SQL in it — but a hand-edited URL should
 * show the default grouping rather than an error page, so it is clamped here
 * too.
 */
export const STUDENT_LEAD_GROUPINGS = [
  "rep",
  "campus",
  "program",
  "status",
] as const;
export type StudentLeadGrouping = (typeof STUDENT_LEAD_GROUPINGS)[number];

export const GROUPING_LABEL: Record<StudentLeadGrouping, string> = {
  rep: "Rep",
  campus: "Campus",
  program: "Program",
  status: "Status",
};

/** Rep, because "how is each of my people doing" is what a supervisor opens this for. */
export const DEFAULT_STUDENT_LEAD_GROUPING: StudentLeadGrouping = "rep";

export function readStudentLeadGrouping(
  value: string | undefined,
): StudentLeadGrouping {
  return (STUDENT_LEAD_GROUPINGS as readonly string[]).includes(value ?? "")
    ? (value as StudentLeadGrouping)
    : DEFAULT_STUDENT_LEAD_GROUPING;
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

/**
 * The query-parameter names.
 *
 * ⚠ PREFIXED `slr_`, so this report's filters cannot collide with anything
 * else's. The one that would is `/activity`'s own `tab`, since the Student
 * Lead card links from there — and a shared `from`/`to` would mean opening
 * this report inherited the activity grid's date range. `lead-target-report`
 * prefixes its own `t_` for the same reason.
 */
export const SLR_PARAM = {
  from: "slr_from",
  to: "slr_to",
  campus: "slr_campus",
  teamLead: "slr_lead",
  rep: "slr_rep",
  program: "slr_program",
  status: "slr_status",
  groupBy: "slr_group",
} as const;

export interface StudentLeadReportFilters {
  /** Inclusive, on `created_at`. Either end may stand alone; both null is all-time. */
  from: string | null;
  to: string | null;
  campus: string | null;
  teamLead: string | null;
  rep: string | null;
  program: string | null;
  status: string | null;
}

export function emptyStudentLeadReportFilters(): StudentLeadReportFilters {
  return {
    from: null,
    to: null,
    campus: null,
    teamLead: null,
    rep: null,
    program: null,
    status: null,
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

const uuidOrNull = (value: string | undefined): string | null =>
  value && UUID.test(value) ? value : null;

/**
 * ⚠ EVERY MALFORMED VALUE IS DROPPED RATHER THAN REFUSED. Nothing is being
 * written, and the honest answer for a READ is the unfiltered report rather
 * than an error about a URL somebody shared — the stance `/leads/report` and
 * the export routes both take. A dropped filter is visible (the control shows
 * "All"); an error page is not recoverable without editing the address bar.
 *
 * ⚠ AND THE FROM/TO ARE NOT SWAPPED IF THEY ARE BACKWARDS. A range whose end
 * precedes its start returns nothing, which is the honest answer to a
 * nonsensical question; silently reversing it would show a report for dates
 * the reader did not ask for and could not see they had not asked for.
 */
export function readStudentLeadReportFilters(
  params: Record<string, string | string[] | undefined>,
): StudentLeadReportFilters {
  const from = one(params[SLR_PARAM.from]);
  const to = one(params[SLR_PARAM.to]);
  return {
    from: from && DATE.test(from) ? from : null,
    to: to && DATE.test(to) ? to : null,
    campus: uuidOrNull(one(params[SLR_PARAM.campus])),
    teamLead: uuidOrNull(one(params[SLR_PARAM.teamLead])),
    rep: uuidOrNull(one(params[SLR_PARAM.rep])),
    program: uuidOrNull(one(params[SLR_PARAM.program])),
    status: uuidOrNull(one(params[SLR_PARAM.status])),
  };
}

/** The filters as URL entries — the shape a link and the export href share. */
export function studentLeadReportParams(
  filters: StudentLeadReportFilters,
  grouping: StudentLeadGrouping,
): [string, string][] {
  const entries: [string, string][] = [];
  const add = (key: string, value: string | null) => {
    if (value) entries.push([key, value]);
  };
  add(SLR_PARAM.from, filters.from);
  add(SLR_PARAM.to, filters.to);
  add(SLR_PARAM.campus, filters.campus);
  add(SLR_PARAM.teamLead, filters.teamLead);
  add(SLR_PARAM.rep, filters.rep);
  add(SLR_PARAM.program, filters.program);
  add(SLR_PARAM.status, filters.status);
  if (grouping !== DEFAULT_STUDENT_LEAD_GROUPING) {
    entries.push([SLR_PARAM.groupBy, grouping]);
  }
  return entries;
}

export function studentLeadReportHref(
  entries: [string, string][],
  base = "/student-leads/report",
): string {
  const query = new URLSearchParams(entries).toString();
  return query ? `${base}?${query}` : base;
}

export function studentLeadReportFiltersActive(
  filters: StudentLeadReportFilters,
): boolean {
  return Object.values(filters).some((value) => value !== null);
}

/**
 * The range, in words, for the printed header.
 *
 * ⚠ IT GOES ON THE PAPER because a printout outlives its URL: a PDF forwarded
 * to somebody shows numbers with no visible scope unless the scope is printed
 * on it. `/leads/report` prints its own filter summary for the same reason,
 * through `describeLeadFilters()`.
 *
 * Takes the formatter rather than importing `dates.ts`, so this module stays
 * free of the one file that may only format a date — and so a caller rendering
 * on the server and one rendering in the browser cannot disagree about the
 * spelling of a month.
 */
export function describeRange(
  filters: StudentLeadReportFilters,
  format: (iso: string) => string,
): string {
  if (filters.from && filters.to) {
    return `${format(filters.from)} – ${format(filters.to)}`;
  }
  if (filters.from) return `From ${format(filters.from)}`;
  if (filters.to) return `Up to ${format(filters.to)}`;
  return "All time";
}
