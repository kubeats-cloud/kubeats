import { parseReportDate } from "@/lib/report-range";
import { INSTITUTE_TYPES, type InstituteType } from "@/lib/validation/institute";

/**
 * The Visit Activity Report's filters: one reader, one builder, one shape.
 *
 * ⚠ "ALL TIME" IS THE DEFAULT AND IT IS THE ABSENCE OF A RANGE, NOT A VALUE.
 * `from` and `to` are both "" on an unparameterised request, and the RPC reads
 * two nulls as "every visit ever". There is no `mode: "all"` flag and no pair of
 * sentinel dates, which is the same judgement `ResolvedReportRange.range`
 * records: "0001-01-01 to 9999-12-31" would be a range nobody chose turning up
 * in a heading and in a filename.
 *
 * ⚠ IT IS DELIBERATELY NOT `resolveReportRange()`. That module answers a
 * different question — five MODES, three of which snap to a period grid, with
 * Monthly as the default — and this report has no grid, no period navigator and
 * the opposite default. What it does borrow is `parseReportDate`, because
 * "is this a real calendar date no earlier than 2000" has one right answer and
 * two copies of it would drift.
 *
 * ⚠ EVERY FILTER LIVES IN THE URL. A filtered report can be reloaded, shared
 * and printed, and the export route rebuilds the same filters from the same
 * query string through the same reader — which is what makes "the file reflects
 * the active search and filters" structural rather than remembered. A
 * client-side-only filter would leave the download answering a different
 * question from the screen.
 */

export interface VisitActivityFilters {
  /** Institute name search. Trimmed by the RPC builder, not here. */
  q: string;
  /** One of the three institute types, or "" for all. */
  type: string;
  /** The LAST VISIT STATUS to keep, or "" for all. */
  status: string;
  /** `YYYY-MM-DD`, or "" — and "" on both ends is All Time. */
  from: string;
  to: string;
}

export const EMPTY_VISIT_ACTIVITY_FILTERS: VisitActivityFilters = {
  q: "",
  type: "",
  status: "",
  from: "",
  to: "",
};

/** The route the report lives at. One constant, used by every link to it. */
export const VISIT_ACTIVITY_PATH = "/visit-activity";

/** The .xlsx endpoint. Same query string, different path — see `exportHref`. */
export const VISIT_ACTIVITY_EXPORT_PATH = "/api/export/visit-activity";

/**
 * The longest search this report will carry.
 *
 * Not a validation rule so much as a refusal to put an essay in a query string:
 * the RPC's `strpos` over a name cannot match more than a name's worth of text,
 * and a 4 KB `?q=` is a URL nothing will render.
 */
const MAX_SEARCH = 100;

/**
 * The filters as the URL says them.
 *
 * ⚠ IT NEVER FAILS AND NEVER THROWS. An unreadable value is DROPPED, not
 * rejected: the one outcome this must not produce is an error page where a
 * report should be, because a hand-edited URL is the reader's typo and not their
 * problem. An unknown type or status simply is not applied, and the applied
 * filters the screen prints say so.
 *
 * ⚠ THE DATE PAIR IS VALIDATED BUT NOT RE-ORDERED. A From after a To is a
 * question the RPC refuses with a sentence naming both ends (22023); silently
 * swapping them would answer a question the reader did not ask and hide the
 * mistake. The filter bar prevents it; this is what happens when somebody types
 * the URL anyway.
 */
export function readVisitActivityFilters(
  params: Record<string, string | string[] | undefined> | URLSearchParams,
): VisitActivityFilters {
  const get = (key: string): string => {
    if (params instanceof URLSearchParams) return params.get(key) ?? "";
    const value = params[key];
    if (Array.isArray(value)) return value[0] ?? "";
    return value ?? "";
  };

  const type = get("type");
  const from = parseReportDate(get("from"));
  const to = parseReportDate(get("to"));

  return {
    q: get("q").slice(0, MAX_SEARCH),
    type: (INSTITUTE_TYPES as readonly string[]).includes(type) ? type : "",
    /*
     * ⚠ THE STATUS IS NOT CHECKED AGAINST A LIST, AND THAT IS NOT AN OVERSIGHT.
     * The vocabulary is `public.institute_statuses`, which an admin MAINTAINS
     * (0026) — so a list here would be a second copy of a table that changes,
     * and the day an admin added a status the filter would silently drop it.
     * The value is a filter, not a command: it is compared for equality in SQL
     * against a column that is itself a foreign key to that table, so an
     * unknown one matches nothing and can do nothing else.
     */
    status: get("status").slice(0, MAX_SEARCH),
    from: from ?? "",
    to: to ?? "",
  };
}

/** True when anything narrows the report. Drives the "Reset" affordance. */
export function visitActivityFiltersActive(filters: VisitActivityFilters): boolean {
  return (
    filters.q.trim() !== "" ||
    filters.type !== "" ||
    filters.status !== "" ||
    filters.from !== "" ||
    filters.to !== ""
  );
}

/** How many are applied, for the count beside the Filters heading. */
export function visitActivityFiltersActiveCount(
  filters: VisitActivityFilters,
): number {
  let count = 0;
  if (filters.q.trim() !== "") count += 1;
  if (filters.type !== "") count += 1;
  if (filters.status !== "") count += 1;
  // The range is ONE filter however many ends it has: a reader who set From and
  // To has applied a date range, not two date filters.
  if (filters.from !== "" || filters.to !== "") count += 1;
  return count;
}

/**
 * The query string these filters make. ONE BUILDER.
 *
 * ⚠ AN EMPTY FILTER IS OMITTED RATHER THAN SENT AS BLANK. `?q=&type=` and a
 * bare path mean the same thing to the reader above, so the shorter one is what
 * a reader copies out of the address bar and what a bookmark records. It also
 * makes "is this report filtered" answerable from the URL alone.
 *
 * ⚠ THE KEYS ARE WRITTEN IN A FIXED ORDER, so the same filters always produce
 * the same string — which is what lets the drill-down panel key its fetch on it.
 */
export function visitActivityQuery(filters: VisitActivityFilters): string {
  const params = new URLSearchParams();
  const q = filters.q.trim();
  if (q !== "") params.set("q", q);
  if (filters.type !== "") params.set("type", filters.type);
  if (filters.status !== "") params.set("status", filters.status);
  if (filters.from !== "") params.set("from", filters.from);
  if (filters.to !== "") params.set("to", filters.to);
  return params.toString();
}

/** The report's own URL for a set of filters. */
export function visitActivityHref(filters: VisitActivityFilters): string {
  const query = visitActivityQuery(filters);
  return query === "" ? VISIT_ACTIVITY_PATH : `${VISIT_ACTIVITY_PATH}?${query}`;
}

/**
 * The download's URL for the SAME filters.
 *
 * The screen's own path with the export path swapped in, which is the
 * arrangement every other report in this app uses — see
 * `registeredInstitutesExportHref`. The route reads the query string back
 * through `readVisitActivityFilters`, so there is exactly one reader and the
 * file cannot narrow differently from the screen.
 */
export function visitActivityExportHref(filters: VisitActivityFilters): string {
  const query = visitActivityQuery(filters);
  return query === ""
    ? VISIT_ACTIVITY_EXPORT_PATH
    : `${VISIT_ACTIVITY_EXPORT_PATH}?${query}`;
}

/**
 * The applied filters as a sentence, for the heading and for the sheet.
 *
 * ⚠ THE .xlsx NEEDS THIS MORE THAN THE SCREEN DOES. A file with no "Filtered
 * by" line is indistinguishable from the whole history once it is off the
 * screen it was taken from, and a reader who opens it next month has no address
 * bar to consult. "All time" is stated rather than left out for the same
 * reason: it is the answer to "which dates does this cover".
 */
export function describeVisitActivityFilters(
  filters: VisitActivityFilters,
  typeLabels?: Record<string, string>,
): string[] {
  const applied: string[] = [];
  const q = filters.q.trim();
  if (q !== "") applied.push(`institute name contains "${q}"`);
  if (filters.type !== "") {
    applied.push(
      `type ${typeLabels?.[filters.type] ?? filters.type}`,
    );
  }
  if (filters.status !== "") applied.push(`last visit status ${filters.status}`);

  if (filters.from !== "" && filters.to !== "") {
    applied.push(`visits from ${filters.from} to ${filters.to}`);
  } else if (filters.from !== "") {
    applied.push(`visits from ${filters.from}`);
  } else if (filters.to !== "") {
    applied.push(`visits up to ${filters.to}`);
  } else {
    applied.push("all time");
  }

  return applied;
}

/** The three types, for the picker. Exported so the bar maps rather than lists. */
export const VISIT_ACTIVITY_TYPES: readonly InstituteType[] = INSTITUTE_TYPES;
