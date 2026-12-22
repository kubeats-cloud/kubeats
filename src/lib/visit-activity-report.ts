import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/dates";
import { TYPE_LABELS, type InstituteType } from "@/lib/validation/institute";
import type { VisitActivityFilters } from "@/lib/validation/visit-activity-filters";

/**
 * The rep's Visit Activity Report: the RPC shape, the read, and the ten columns.
 *
 * ⚠ TEN COLUMNS, AND THIS FILE IS THE ONLY PLACE THEY EXIST. The table on
 * screen and the .xlsx both read `VISIT_ACTIVITY_COLUMNS`, so a column cannot
 * appear in one and be missing from the other, or carry two different headings
 * in the two places. `visit-activity-report.test.ts` pins the count and the
 * order at the brief's ten, which is what makes adding an eleventh a decision
 * somebody writes a sentence about rather than a diff nobody notices.
 *
 * ⚠ NO `server-only`, AND IT CANNOT HAVE ONE. The drill-down panel fetches from
 * the BROWSER — the same arrangement `registered-institutes.ts` records — and
 * that is safe for the same reason the screen is: migration 0106's function is
 * SECURITY INVOKER, derives the rep from `auth.uid()`, guards on `is_rep()` and
 * takes no member id, so the browser's ANON-key session can only ever ask about
 * itself.
 *
 * ⚠ IT READS A DIFFERENT PAYLOAD FROM THE REP ACTIVITY REPORT AND DOES NOT
 * TOUCH IT. `institute-activity-report.ts` owns `audit_rep_institute_activity()`
 * and the twenty-five-column consolidated download; this owns
 * `rep_visit_activity_report()` and the ten-column visit history. Migration
 * 0106's header is the argument for them being two functions; this is the same
 * line drawn in TypeScript.
 */

/* ------------------------------------------------------------------ */
/* The RPC shape                                                       */
/* ------------------------------------------------------------------ */

/** One institute's visit history, as migration 0106 builds it. */
export interface VisitActivityRow {
  id: string;
  /** The signed-in rep's own name. Constant down the column, by construction. */
  repName: string | null;
  name: string;
  type: string;
  /**
   * Every completed visit's date, chronological, REPEATS AND ALL.
   *
   * ⚠ A LIST RATHER THAN A SET. Migration 0033 dropped
   * `daily_plans_unique_per_day`, so two visits at one school on one day are two
   * visits — and the brief asks for each of them. De-duplicating here would
   * silently disagree with `totalVisits`, which counts rows.
   */
  visitDates: string[] | null;
  totalVisits: number;
  lastVisitDate: string | null;
  lastVisitStatus: string | null;
  firstCheckinAt: string | null;
  lastCheckoutAt: string | null;
  nextFollowUpDate: string | null;
}

/** One visit behind a clicked Total Visits, as the drill-down lists it. */
export interface VisitActivityVisit {
  id: string;
  date: string;
  activity: string;
  lifecycleStatus: string | null;
  /** The purpose the rep planned under, when the visit came off a plan row. */
  purpose: string | null;
  status: string | null;
  checkinAt: string | null;
  checkoutAt: string | null;
  studentsAttended: number | null;
  followUpDate: string | null;
  remarks: string | null;
}

/** What `rep_visit_activity_report()` returns, key for key. */
export interface VisitActivityPayload {
  total: number;
  rows: VisitActivityRow[];
  /** Null unless one institute was named — see migration 0106 §2e. */
  visitCount: number | null;
  visits: VisitActivityVisit[];
}

export type VisitActivityResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const LOAD_FAILED =
  "We could not load your visit activity just now. Please try again in a moment.";

/* ------------------------------------------------------------------ */
/* The read                                                            */
/* ------------------------------------------------------------------ */

/**
 * The RPC's arguments, from the screen's filters. ONE BUILDER.
 *
 * ⚠ THE SCREEN, THE DRILL-DOWN AND THE DOWNLOAD ALL COME THROUGH HERE. That is
 * what makes "the file reflects the active search and filters" true by
 * construction rather than by being remembered in three places — the same
 * discipline `registeredInstitutesRpcArgs()` enforces for the report beside it.
 *
 * ⚠ AN EMPTY STRING IS SENT AS NULL. The RPC short-circuits on
 * `coalesce(trim(p_search),'') = ''`, so '' and null are the same question to
 * it; normalising here means there is one spelling of "no filter" crossing the
 * wire and no second code path to keep in step.
 */
export function visitActivityRpcArgs(
  filters: VisitActivityFilters,
  institute?: string | null,
): Record<string, unknown> {
  return {
    p_from: filters.from || null,
    p_to: filters.to || null,
    p_search: filters.q.trim() || null,
    p_type: filters.type || null,
    p_status: filters.status || null,
    p_institute: institute || null,
  };
}

/**
 * The report, for one set of filters.
 *
 * TAKES ITS CLIENT, so the page, the export route and the drill-down panel can
 * each hand it their own — a server client, a server client, and the browser's.
 * It creates none of its own, which is what lets the integration suite drive the
 * real RPC under two different reps' sessions.
 *
 * ⚠ EVERY FIGURE ARRIVES AGGREGATED IN SQL. Nothing here counts, sums, filters
 * or sorts: the rows come back in the order they will be rendered and exported
 * in. That is what keeps the table and the file from being able to disagree, and
 * it is why a scoping bug here is impossible — there is no scoping here.
 */
export async function getVisitActivityReport(
  supabase: SupabaseClient,
  filters: VisitActivityFilters,
  institute?: string | null,
): Promise<VisitActivityResult<VisitActivityPayload>> {
  const { data, error } = await supabase.rpc(
    "rep_visit_activity_report",
    visitActivityRpcArgs(filters, institute),
  );

  if (error || !data) {
    logError("visit-activity:rpc", error ?? "Missing payload");
    /*
     * The RPC raises three sentences of its own — 42501 for a non-rep, 22023 for
     * a reversed range or an unknown type — and those are written to be read, so
     * they are passed through. Anything else is a database problem a rep cannot
     * act on and gets the generic line.
     */
    const code = error?.code ?? "";
    const useMessage = code === "42501" || code === "22023";
    return {
      ok: false,
      error: useMessage && error?.message ? error.message : LOAD_FAILED,
    };
  }

  const payload = data as VisitActivityPayload;
  return {
    ok: true,
    data: {
      total: Number(payload.total ?? 0) || 0,
      rows: payload.rows ?? [],
      visitCount:
        payload.visitCount === null || payload.visitCount === undefined
          ? null
          : Number(payload.visitCount) || 0,
      visits: payload.visits ?? [],
    },
  };
}

/* ------------------------------------------------------------------ */
/* Wording                                                             */
/* ------------------------------------------------------------------ */

/**
 * What a missing value reads as, on screen AND in the file.
 *
 * ⚠ THE BRIEF ASKS FOR AN EM DASH IN BOTH MEDIA, which is the opposite call
 * from the Registered Institutes Report — there a null is "Not Provided" on
 * screen and BLANK in the .xlsx, because a sentence in a numeric column stops
 * Excel summing it. Nothing here is summed: nine of the ten columns are text,
 * dates or a count that is never absent, so one wording in both places is the
 * simpler and the asked-for answer.
 *
 * ⚠ AND IT NEVER STANDS IN FOR A ZERO. Total Visits is the only number on the
 * row and it is at least 1 by construction — migration 0106 joins
 * `per_institute` INNER, so a row exists because visits exist. A dash here
 * always means "we have no record of this", never "none happened".
 */
export const MISSING = "—";

/** A date, or the dash. `formatDate` is the app's only date formatter. */
export function dateText(value: string | null | undefined): string {
  // `formatDate` answers "" for a value it cannot read, and an empty cell is
  // exactly the silent absence the dash exists to avoid — so the fallback is on
  // the OUTPUT and not only on the input.
  return (value && formatDate(value)) || MISSING;
}

/** An instant as a date AND a time, which is what columns 8 and 9 ask for. */
export function dateTimeText(value: string | null | undefined): string {
  return (value && formatDateTime(value)) || MISSING;
}

/**
 * Column 4: every visit date in one cell, chronological.
 *
 * ⚠ THE ORDER IS SQL's AND IS NOT RE-SORTED HERE. `jsonb_agg(… order by date,
 * id)` already returns them chronologically; sorting again in TypeScript would
 * be a second definition of the order, and the day they disagreed the cell and
 * the drill-down would list the same visits differently. The dates are
 * `YYYY-MM-DD`, so they are formatted in place and nothing is re-parsed.
 */
export function visitDatesText(dates: readonly string[] | null): string {
  if (!dates || dates.length === 0) return MISSING;
  const text = dates
    .map((date) => formatDate(date))
    .filter((date) => date !== "")
    .join(", ");
  return text === "" ? MISSING : text;
}

/** The institute type as the client spells it. */
export function typeText(type: string): string {
  return TYPE_LABELS[type as InstituteType] ?? type;
}

/* ------------------------------------------------------------------ */
/* The columns                                                         */
/* ------------------------------------------------------------------ */

export interface VisitActivityColumn {
  key: string;
  /** The heading, identical on screen and in the sheet. */
  label: string;
  /** Right-aligned and tabular on screen; a real number in the sheet. */
  numeric?: boolean;
  /** What the cell says. One function, both media. */
  text: (row: VisitActivityRow) => string;
}

/**
 * The brief's ten columns, in the brief's order.
 *
 * ⚠ EXACTLY TEN, AND THE TEST THAT COUNTS THEM IS MEANT TO FAIL WHEN AN
 * ELEVENTH IS ADDED. The client asked for these ten and no more; a column added
 * here appears in the table, in the .xlsx header and in the Total row's width
 * at once, so the count is the one place to argue about it.
 *
 * ⚠ `text` IS THE SHARED DEFINITION AND THE SHEET USES IT FOR SEVEN OF THE TEN.
 * The other three — the two timestamps and Total Visits — go into the file as
 * REAL Excel values rather than as their wording, because the brief asks for
 * sortable date/time formats and a filter over strings sorts "1 Sep" above
 * "2 Aug". `visit-activity-export.ts` records which three and why; the headings
 * and the order still come from here, so the two media cannot diverge on either.
 */
export const VISIT_ACTIVITY_COLUMNS: readonly VisitActivityColumn[] = [
  { key: "repName", label: "Rep Name", text: (row) => row.repName ?? MISSING },
  { key: "name", label: "Institute Name", text: (row) => row.name },
  { key: "type", label: "Institute Type", text: (row) => typeText(row.type) },
  {
    key: "visitDates",
    label: "All Visit Dates",
    text: (row) => visitDatesText(row.visitDates),
  },
  {
    key: "totalVisits",
    label: "Total Visits",
    numeric: true,
    text: (row) => String(row.totalVisits),
  },
  {
    key: "lastVisitDate",
    label: "Last Visit Date",
    text: (row) => dateText(row.lastVisitDate),
  },
  {
    key: "lastVisitStatus",
    label: "Last Visit Status",
    text: (row) => row.lastVisitStatus ?? MISSING,
  },
  {
    key: "firstCheckinAt",
    label: "First Check-in Date & Time",
    text: (row) => dateTimeText(row.firstCheckinAt),
  },
  {
    key: "lastCheckoutAt",
    label: "Last Check-out Date & Time",
    text: (row) => dateTimeText(row.lastCheckoutAt),
  },
  {
    key: "nextFollowUpDate",
    label: "Next Follow-up Date",
    text: (row) => dateText(row.nextFollowUpDate),
  },
];

/**
 * One visit's own line in the drill-down.
 *
 * A SEPARATE SHAPE FROM THE TEN COLUMNS, deliberately: the grid is one row per
 * INSTITUTE and the panel is one row per VISIT, so they describe different
 * things and sharing a column list would mean one of them carrying columns that
 * are constant down the whole list.
 */
export function visitActivityLabel(visit: VisitActivityVisit): string {
  const parts = [visit.purpose, ACTIVITY_LABELS[visit.activity] ?? visit.activity];
  if (visit.lifecycleStatus) parts.push(visit.lifecycleStatus);
  return parts.filter(Boolean).join(" · ");
}

/** The six activities, as the rest of the app words them. */
const ACTIVITY_LABELS: Record<string, string> = {
  meeting: "Meeting",
  session: "Session",
  campus_visit: "Campus visit",
  olympiad: "Olympiad",
  application: "Application",
  admission: "Admission",
};
