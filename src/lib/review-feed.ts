import type { CallReport } from "@/lib/call-reports";
import type { VisitFilters, VisitRow } from "@/lib/admin-workspace";
import { todayISO } from "@/lib/dates";
import { instituteNameOr } from "@/lib/institute-scope";
import { withReturnTo } from "@/lib/review-links";

export interface ReviewRow extends VisitRow {
  kind: "visit" | "call";
  href: string;
  reportLabel: "Log Visit Report" | "Call Report";
}

export interface ReviewFeed {
  rows: ReviewRow[];
  total: number;
  visitTotal: number;
  callTotal: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export function reviewKinds(filters: VisitFilters): {
  visits: boolean;
  calls: boolean;
} {
  if (filters.activity === "call") return { visits: false, calls: true };
  if (filters.activity) return { visits: true, calls: false };
  if (filters.reported === "calls") return { visits: false, calls: true };
  // THE TWO STATUS FILTERS ARE PER-REGISTER, and this is what enforces it. A
  // visit has a visit status and a call has a call status; showing the other
  // register unfiltered beneath a status filter would leave rows on screen
  // that the filter plainly did not match. Call status wins if both are set
  // on a hand-edited URL — it is the only one that can apply to a call, and
  // the wrong answer here is a wider list, not a missing one.
  if (filters.callStatus) return { visits: false, calls: true };
  if (filters.visitStatus) return { visits: true, calls: false };
  if (filters.lifecycle || filters.reported === "unreported") {
    return { visits: true, calls: false };
  }
  return { visits: true, calls: true };
}

/**
 * `from` is the register's own current URL — filters, page and all — so the
 * detail page's Back returns to the list the reader was reading rather than to
 * a freshly unfiltered one. OPTIONAL on purpose: omitted, the href is exactly
 * what it has always been, which is what keeps a caller that has no URL to
 * offer (and every link already in the wild) working unchanged.
 */
export function visitToReviewRow(visit: VisitRow, from?: string): ReviewRow {
  return {
    ...visit,
    kind: "visit",
    href: withReturnTo(`/review/${visit.id}`, from),
    reportLabel: "Log Visit Report",
  };
}

export function callToReviewRow(report: CallReport, from?: string): ReviewRow {
  return {
    id: report.id,
    date: todayISO(new Date(report.reported_at)),
    activity: "call",
    activityLabel: "Call",
    lifecycle: null,
    status: report.status_set_to,
    notes: report.call_notes,
    reportedAt: report.reported_at,
    standing: report.status_set_to,
    memberId: report.member,
    memberName: report.profiles?.name ?? "Unknown",
    instituteId: report.institute_id,
    instituteName: instituteNameOr(report.institutes?.name, "review-feed"),
    city: null,
    photo: null,
    instituteStatusUpdatedAt: null,
    instituteFollowUpDate: null,
    kind: "call",
    // Already has a query string, so `withReturnTo` appends with `&`.
    href: withReturnTo(`/review/${report.id}?kind=call`, from),
    reportLabel: "Call Report",
  };
}

function sortTime(row: ReviewRow): number {
  if (row.kind === "call") {
    return row.reportedAt ? Date.parse(row.reportedAt) : 0;
  }
  return Date.parse(`${row.date}T00:00:00+05:30`);
}

function compareRows(a: ReviewRow, b: ReviewRow): number {
  return sortTime(b) - sortTime(a);
}

export function mergeReviewFeed(input: {
  visits: readonly VisitRow[];
  calls: readonly CallReport[];
  visitTotal: number;
  callTotal: number;
  requestedPage: number;
  pageSize: number;
  /** The register's own URL, stamped onto every row's link. See above. */
  from?: string;
}): ReviewFeed {
  const total = input.visitTotal + input.callTotal;
  const pageCount = Math.max(1, Math.ceil(total / input.pageSize));
  const page = Math.min(
    Math.max(1, Number.isFinite(input.requestedPage) ? Math.floor(input.requestedPage) : 1),
    pageCount,
  );
  const rows = [
    // Arrow functions, not bare references: `Array#map` passes the index as a
    // second argument, which would land in `from` and put `?from=0` on row one.
    ...input.visits.map((visit) => visitToReviewRow(visit, input.from)),
    ...input.calls.map((call) => callToReviewRow(call, input.from)),
  ].sort(compareRows);
  const start = (page - 1) * input.pageSize;
  return {
    rows: rows.slice(start, start + input.pageSize),
    total,
    visitTotal: input.visitTotal,
    callTotal: input.callTotal,
    page,
    pageSize: input.pageSize,
    pageCount,
  };
}
