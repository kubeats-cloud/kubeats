import "server-only";

import {
  buildWorkbook,
  excelDateSerial,
  excelDayFraction,
  type CellFormat,
  type CellValue,
  type SheetCell,
  type SheetSpec,
} from "@/lib/xlsx";
import {
  getInstituteActivityModel,
  getInstituteStatusActivityModel,
  type InstituteActivityQuery,
  type InstituteStatusActivityQuery,
  type RepActivityReportRow,
} from "@/lib/institute-activity-report";
import type {
  InstituteActivityRow,
  StatusActivityVisit,
  StatusColumn,
} from "@/lib/institute-activity-counts";
import { ACTIVITY_TYPES, type ActivityType } from "@/lib/validation/weekly";
import { OTHER_INACTIVE_STATUS_LABEL } from "@/lib/exports/activity-grid";
import { INSTITUTE_ACTIVITY_LABELS } from "@/lib/institute-activity-counts";
import {
  openClosedTotals,
  sumInstituteActivityRows,
} from "@/lib/institute-activity-counts";
import { TYPE_LABELS, type InstituteType } from "@/lib/validation/institute";
import { activityLabel } from "@/lib/activities";
import {
  formatClockTime,
  formatDate,
  formatDateTime,
  formatTime,
  istFields,
} from "@/lib/dates";
import { formatArea, formatCoordinates, hasArea } from "@/lib/location-display";
import { formatDuration, visitMinutes } from "@/lib/validation/checkin";

/**
 * Excel for the Institute Activity report.
 *
 * Two shapes, because the two screens ask different questions:
 *
 *   - The admin/team-lead export is ONE ROW PER VISIT in the chosen range,
 *     with one column per active status (1/0) and the visit's follow-up
 *     columns, plus a Total row that sums the status and follow-up-created
 *     columns. The on-screen table is one row per institute; those status
 *     column totals are the parity check between the two.
 *   - The rep and presence exports stay one row per institute: they are the
 *     rep's own list and the R7 presence table, neither of which the client
 *     asked to change.
 *
 * Built from the SAME model the screen renders, so a filtered screen and its
 * file cannot count differently.
 */

export type InstituteActivityExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

const ACTIVITY_HEADERS: { key: ActivityType; open: string; closed: string }[] =
  ACTIVITY_TYPES.map((key) => ({
    key,
    open: `${INSTITUTE_ACTIVITY_LABELS[key]} Open`,
    closed: `${INSTITUTE_ACTIVITY_LABELS[key]} Closed`,
  }));

/** The visit sheet's fixed columns, before the status block. */
const VISIT_HEADERS: CellValue[] = [
  "Institute",
  "Rep",
  "Activity",
  "Meeting purpose",
  "Visit date",
  "Check-In Date (IST)",
  "Check-In Time (IST)",
  "Check-Out Date (IST)",
  "Check-Out Time (IST)",
  "Duration",
  "Location",
  "Status",
  "Next action",
  "Next action date",
  "Total follow-ups",
  "Open follow-ups",
];

function durationOf(visit: StatusActivityVisit): string | null {
  const minutes = visitMinutes({
    checkinAt: visit.checkinAt,
    checkoutAt: visit.checkoutAt,
    checkoutMissing: false,
  });
  return minutes === null ? null : formatDuration(minutes);
}

function nextActionLabel(value: string | null): string | null {
  if (value === "call") return "Call";
  if (value === "meeting") return "Meeting";
  return null;
}

const FOLLOW_UP_HEADERS: CellValue[] = [
  "Follow-up Date",
  "Follow-up Time (IST)",
  "Follow-up Created",
];

function sheetFor(rows: CellValue[][]): SheetSpec {
  const colCount = rows[0]?.length ?? 1;
  return {
    name: "Institute activity",
    rows,
    boldRows: [0, rows.length - 1],
    freezeRows: 1,
    widths: Array.from({ length: colCount }, (_, i) =>
      i === 0 || i === 10 ? 28 : 14,
    ),
  };
}

/**
 * One row per visit, one column per active status, then the follow-up columns.
 *
 * A status with no visits still gets its column, all zeros, because its
 * absence would read as "not a status" rather than "nothing happened".
 *
 * The Total row is the SUM OF THE ROWS ABOVE IT (each status flag is 1 or 0,
 * and Follow-up Created likewise), not the RPC's totals — that is what makes
 * the number in the file an independent check on the number on the screen.
 *
 * Blank cells are null, not a placeholder: a missing check-in time is not a
 * recorded time and must not read like one. Duration is derived from the two
 * timestamps; Meeting purpose and Next action are read from the plan and visit
 * as recorded, not inferred.
 */
export function statusActivitySheetRows(
  statuses: readonly StatusColumn[],
  visits: readonly StatusActivityVisit[],
): CellValue[][] {
  const activeStatuses = new Set(statuses.map((status) => status.status));
  const isOther = (visit: StatusActivityVisit) =>
    !visit.status || !activeStatuses.has(visit.status);
  const ordered = [...visits].sort((a, b) => {
    if (a.checkinAt !== b.checkinAt) {
      if (a.checkinAt === null) return 1;
      if (b.checkinAt === null) return -1;
      const byCheckin = Date.parse(a.checkinAt) - Date.parse(b.checkinAt);
      if (byCheckin !== 0) return byCheckin;
    }
    return a.institute < b.institute ? -1 : a.institute > b.institute ? 1 : 0;
  });
  const header: CellValue[] = [
    ...VISIT_HEADERS,
    ...statuses.map((status) => status.status),
    OTHER_INACTIVE_STATUS_LABEL,
    ...FOLLOW_UP_HEADERS,
  ];

  const body = ordered.map((visit) => [
    visit.institute,
    visit.member ?? null,
    activityLabel(visit.activity),
    visit.meetingPurpose ?? null,
    formatDate(visit.date) || null,
    visit.checkinAt ? formatDate(visit.checkinAt) : null,
    visit.checkinAt ? formatTime(visit.checkinAt) : null,
    visit.checkoutAt ? formatDate(visit.checkoutAt) : null,
    visit.checkoutAt ? formatTime(visit.checkoutAt) : null,
    durationOf(visit),
    visit.location ?? null,
    visit.status ?? null,
    nextActionLabel(visit.nextAction),
    visit.nextActionDate ? formatDate(visit.nextActionDate) : null,
    visit.totalFollowUps ?? 0,
    visit.openFollowUps ?? 0,
    ...statuses.map((status) => (visit.status === status.status ? 1 : 0)),
    isOther(visit) ? 1 : 0,
    visit.followUpDate ? formatDate(visit.followUpDate) : null,
    visit.followUpTime ? formatClockTime(visit.followUpTime) : null,
    visit.followUpCreated ? 1 : 0,
  ]);

  const total: CellValue[] = [
    "Total",
    ...Array<CellValue>(VISIT_HEADERS.length - 3).fill(null),
    ordered.reduce((sum, visit) => sum + (visit.totalFollowUps ?? 0), 0),
    ordered.reduce((sum, visit) => sum + (visit.openFollowUps ?? 0), 0),
    ...statuses.map(
      (status) => ordered.filter((visit) => visit.status === status.status).length,
    ),
    ordered.filter(isOther).length,
    null,
    null,
    ordered.filter((visit) => visit.followUpCreated).length,
  ];

  return [header, ...body, total];
}

export function instituteActivitySheetRows(
  rows: readonly InstituteActivityRow[],
  /** SQL totals over all matching rows; falls back to the passed rows. */
  totals?: Record<ActivityType, { open: number; closed: number }>,
): CellValue[][] {
  const header: CellValue[] = [
    "Institute",
    ...ACTIVITY_HEADERS.flatMap((h) => [h.open, h.closed]),
  ];

  const body = rows.map((row) => {
    const cells: CellValue[] = [row.name];
    for (const key of ACTIVITY_TYPES) {
      cells.push(row.byActivity[key].open, row.byActivity[key].closed);
    }
    return cells;
  });

  const total: CellValue[] = [
    "Total",
    ...ACTIVITY_TYPES.flatMap((key) =>
      (["open", "closed"] as const).map((category) =>
        totals
          ? totals[key][category]
          : rows.reduce((sum, row) => sum + row.byActivity[key][category], 0),
      ),
    ),
  ];
  return [header, ...body, total];
}

/**
 * "Not Recorded", and it means exactly one thing.
 *
 * ⚠ A MISSING MEASUREMENT, NEVER A ZERO. A count of nought visits is the number
 * 0 and is written as 0; a check-in that was never made, a check-out that never
 * happened and a position nobody captured are absences, and printing 0 or a
 * blank for those would read as a measurement that came out low. The brief
 * spells it with a capital R, so that is what this is — the presence export
 * above keeps its own "Not recorded" because it is a different sheet and
 * nothing asked for it to change.
 */
export const NOT_RECORDED = "Not Recorded";

/** The registered address as one cell: the institute's own, not a position. */
function registeredAddress(row: RepActivityReportRow): string {
  const parts = [row.address, row.area, row.city, row.state, row.pincode]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(", ") : NOT_RECORDED;
}

/**
 * A captured GPS position as the words a reader gets: the area name when the
 * place cache knows one, and the coordinates, which are the actual record.
 *
 * ⚠ NEVER THE INSTITUTE'S ADDRESS. That is column 4 and it describes a building
 * on a form; this describes the ground the phone was standing on, and
 * substituting one for the other turns "the rep was here" into "the rep said
 * they were here" — see the header of `location-display.ts`, which is why these
 * take numbers and a cached label and not an institute.
 */
function capturedLocation(
  area: string | null,
  latitude: number | null,
  longitude: number | null,
): string {
  const coords = formatCoordinates(latitude, longitude);
  if (!coords) return NOT_RECORDED;
  return hasArea(area) ? `${formatArea(area)} (${coords})` : coords;
}

/** An IST calendar date as a real Excel date, or the honest absence. */
function dateCell(value: string | null): SheetCell {
  const fields = istFields(value);
  if (!fields) return NOT_RECORDED;
  return {
    value: excelDateSerial(fields.year, fields.month, fields.day),
    format: "date",
  };
}

/** The IST time of day of an instant, as a real Excel time. */
function timeCell(value: string | null): SheetCell {
  const fields = istFields(value);
  if (!fields) return NOT_RECORDED;
  return {
    value: excelDayFraction(fields.hour * 60 + fields.minute),
    format: "time",
  };
}

/**
 * Minutes on site as a real Excel duration.
 *
 * ZERO IS A NUMBER HERE, not an absence: an institute with no completed visit
 * in the range genuinely accrued no time, and the column is a sum. It is the
 * check-in, the check-out and the position that go missing, not a total.
 */
function durationCell(minutes: number): SheetCell {
  return { value: excelDayFraction(minutes), format: "duration" };
}

/**
 * The consolidated institute-wise activity report: ONE ROW PER INSTITUTE.
 *
 * THE FIRST TWENTY COLUMNS ARE THE CLIENT'S, IN THEIR ORDER. The five after
 * them are what the nine-column export this replaces already said — Open,
 * Closed, the two follow-up counts and Meetings completed — carried rather than
 * dropped, because a rep who has been downloading this file for months should
 * not find a number gone. Institute, Type, Location and Status were four of
 * that nine and are columns 2, 3, 4 and 17 of the twenty, so nothing is said
 * twice.
 *
 * ⚠ THE ROWS ARE THE RPC's, IN THE RPC's ORDER, and nothing is summed, counted
 * or filtered here. Every figure arrives aggregated in SQL under the rep's own
 * `registered_by = v_me` / `member = v_me` scoping (migration 0103), so this
 * function decides WORDING and nothing else — which is what keeps the file and
 * the table on screen from being able to disagree.
 *
 * The Total row sums the file's own body, not the RPC's totals, so the number
 * at the foot is an independent check on the numbers above it — the same stance
 * `statusActivitySheetRows` takes.
 */
export function repActivityReportSheetRows(
  rows: readonly RepActivityReportRow[],
): SheetCell[][] {
  const header: CellValue[] = [
    "Representative Name",
    "Institute Name",
    "Institute Type",
    "Institute Location",
    "Total Visits",
    "Total Calls",
    "First Visit Date",
    "First Check-in Time",
    "First Check-in Location",
    "Last Visit Date",
    "Last Check-out Time",
    "Last Check-out Location",
    "Total Visit Duration",
    "Total Sessions Conducted",
    "Total Campus Visits",
    "Total Students Participated",
    "Current Institute Status",
    "Last Activity Purpose",
    "Next Follow-up Date",
    "Last Remarks",
    // Carried from the export this replaces.
    "Open",
    "Closed",
    "Follow-ups owned",
    "Follow-ups pending",
    "Meetings completed",
  ];

  const body: SheetCell[][] = rows.map((row) => [
    row.repName ?? NOT_RECORDED,
    row.name,
    TYPE_LABELS[row.type as InstituteType] ?? row.type,
    registeredAddress(row),
    row.totalVisits,
    row.totalCalls,
    dateCell(row.firstVisitDate),
    timeCell(row.firstCheckinAt),
    capturedLocation(
      row.firstCheckinArea,
      row.firstCheckinLat,
      row.firstCheckinLng,
    ),
    dateCell(row.lastVisitDate),
    timeCell(row.lastCheckoutAt),
    capturedLocation(
      row.lastCheckoutArea,
      row.lastCheckoutLat,
      row.lastCheckoutLng,
    ),
    durationCell(row.durationMinutes),
    row.sessionsCompleted,
    row.campusVisitsCompleted,
    row.studentsParticipated,
    row.status ?? "No status yet",
    row.lastPurpose ?? NOT_RECORDED,
    dateCell(row.nextFollowUpDate),
    row.lastRemarks ?? NOT_RECORDED,
    row.openTotal,
    row.closedTotal,
    row.followUpsOwned,
    row.followUpsPending,
    row.meetingsCompleted,
  ]);

  const sum = (pick: (row: RepActivityReportRow) => number) =>
    rows.reduce((n, row) => n + pick(row), 0);

  const total: SheetCell[] = [
    "Total",
    null,
    null,
    null,
    sum((row) => row.totalVisits),
    sum((row) => row.totalCalls),
    // Columns 7-12 are a single institute's first and last moments; there is no
    // such thing as the first check-in of a whole report, so these stay blank
    // rather than carrying a date that would read like one.
    null,
    null,
    null,
    null,
    null,
    null,
    durationCell(sum((row) => row.durationMinutes)),
    sum((row) => row.sessionsCompleted),
    sum((row) => row.campusVisitsCompleted),
    sum((row) => row.studentsParticipated),
    null,
    null,
    null,
    null,
    sum((row) => row.openTotal),
    sum((row) => row.closedTotal),
    sum((row) => row.followUpsOwned),
    sum((row) => row.followUpsPending),
    sum((row) => row.meetingsCompleted),
  ];

  return [header, ...body, total];
}

/**
 * The consolidated report's sheet: §6's four requirements, and nothing else.
 *
 * ⚠ THE AUTOFILTER STOPS ONE ROW SHORT OF THE GRID, on purpose. The last row is
 * the Total, and a filter whose range includes it hides it the moment a reader
 * narrows anything and sorts it in among the institutes. `fromRow: 0` is the
 * header row itself, which is what carries the dropdowns.
 *
 * `freezeCols: 2` was not asked for and is here for the same reason the Daily
 * Field Activity grid has it: twenty-five columns is wider than any screen, and
 * a reader scrolled to Last Remarks has otherwise lost which institute the row
 * belongs to. Two columns, so the rep's name and the institute's both stay.
 */
function repReportSheetFor(rows: SheetCell[][]): SheetSpec {
  const lastRow = rows.length - 1;
  const lastCol = (rows[0]?.length ?? 1) - 1;
  return {
    name: "Institute activity",
    rows,
    boldRows: [0, lastRow],
    freezeRows: 1,
    freezeCols: 2,
    autoFilter: { fromRow: 0, toRow: Math.max(0, lastRow - 1), fromCol: 0, toCol: lastCol },
    widths: autoFitWidths(rows),
  };
}

/**
 * Column widths from the content, clamped.
 *
 * "Auto-fit" in a file nobody opens to measure is the longest cell in the
 * column plus a little, held between a floor that keeps a header readable and a
 * ceiling that stops one long remark pushing every other column off the screen.
 * A formatted cell contributes the width of what Excel will RENDER, not of the
 * serial underneath it, which is why the three formats carry nominal widths.
 */
const FORMAT_WIDTHS: Record<CellFormat, number> = {
  date: 12,
  time: 8,
  duration: 10,
};

export function autoFitWidths(
  rows: readonly SheetCell[][],
  { min = 10, max = 44 }: { min?: number; max?: number } = {},
): number[] {
  const columns = rows.reduce((n, row) => Math.max(n, row.length), 0);
  return Array.from({ length: columns }, (_, c) => {
    let longest = 0;
    for (const row of rows) {
      const cell = row[c];
      if (cell === null || cell === undefined) continue;
      const length =
        typeof cell === "object"
          ? FORMAT_WIDTHS[cell.format]
          : String(cell).length;
      if (length > longest) longest = length;
    }
    return Math.min(max, Math.max(min, longest + 2));
  });
}

export function presenceSheetRows(
  rows: readonly InstituteActivityRow[],
): CellValue[][] {
  const totals = sumInstituteActivityRows(rows);
  return [
    [
      "Institute Name",
      "Check-In Date and Time",
      "Check-Out Date and Time",
      "Location",
      "Number of Open Status activities",
      "Number of Closed Status activities",
      "Total Number of Visits",
      "Total Number of Meetings",
      "Total activity count",
    ],
    ...rows.map((row) => {
      const oc = openClosedTotals(row);
      return [
        row.name,
        row.lastCheckinAt ? formatDateTime(row.lastCheckinAt) : "Not recorded",
        row.lastCheckoutAt ? formatDateTime(row.lastCheckoutAt) : "Not recorded",
        row.lastCheckinAt ? formatArea(row.lastCheckinArea) : "—",
        oc.open,
        oc.closed,
        row.totalVisits,
        row.meetingsCompleted,
        row.totalActivities,
      ];
    }),
    [
      "Total",
      "",
      "",
      "",
      totals.open,
      totals.closed,
      totals.totalVisits,
      totals.meetingsCompleted,
      totals.totalActivities,
    ],
  ];
}

/** The admin/team-lead visit-level workbook, over EVERY matching visit. */
export async function buildInstituteStatusActivityExport(
  query: InstituteStatusActivityQuery = {},
): Promise<InstituteActivityExportResult> {
  // `p_page = 0` is the RPC's export mode: every matching institute and every
  // visit row, with the same 31-day ceiling enforced in SQL. Nothing is
  // assembled in the browser.
  const result = await getInstituteStatusActivityModel({
    ...query,
    allRows: true,
    page: undefined,
  });
  if (!result.ok) return { ok: false, error: result.error };

  const dataRows = statusActivitySheetRows(
    result.model.statuses,
    result.model.visits,
  );
  const bytes = buildWorkbook(sheetFor(dataRows));
  const { from, to } = result.model.range;
  return {
    ok: true,
    filename: `institute-activity-${from ?? "start"}_${to ?? "end"}.xlsx`,
    bytes,
  };
}

/** The rep and presence workbooks, one institute per row. */
export async function buildInstituteActivityExport(
  query: InstituteActivityQuery & { view?: "rep" | "presence" } = {},
): Promise<InstituteActivityExportResult> {
  // Every export is the whole filtered set, not the page on screen.
  const allRows = true;
  const result = await getInstituteActivityModel({
    ...query,
    allRows,
    page: undefined,
  });
  if (!result.ok) return { ok: false, error: result.error };

  /*
   * ⚠ THE REP VIEW READS `reportRows`, NOT `rows`, AND THAT IS THE WHOLE
   * ENHANCEMENT. Both come out of the same call to the same function at
   * `p_page = 0` under the same `registered_by = v_me` scoping; the
   * consolidated payload simply carries the eleven figures the paged one has no
   * reason to. `rows` still feeds the presence and admin sheets unchanged.
   */
  if (query.view === "rep") {
    const dataRows = repActivityReportSheetRows(result.model.reportRows);
    const bytes = buildWorkbook(repReportSheetFor(dataRows));
    const { from, to } = result.model.range;
    const stamp = from || to ? `${from ?? "start"}_${to ?? "end"}` : "all";
    return {
      ok: true,
      filename: `institute-activity-${stamp}.xlsx`,
      bytes,
    };
  }

  const dataRows =
    query.view === "presence"
      ? presenceSheetRows(result.model.rows)
      : instituteActivitySheetRows(
          result.model.rows,
          result.model.totals.byActivity,
        );
  const bytes = buildWorkbook(sheetFor(dataRows));
  const { from, to } = result.model.range;
  const stamp = from || to ? `${from ?? "start"}_${to ?? "end"}` : "all";
  return {
    ok: true,
    filename: `institute-activity-${stamp}.xlsx`,
    bytes,
  };
}
