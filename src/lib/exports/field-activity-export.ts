import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { buildWorkbook, type CellValue, type SheetMerge, type SheetSpec } from "@/lib/xlsx";
import {
  FIELD_SUB_COLUMNS,
  buildColumnGroups,
  describeCell,
  describeDetailRow,
  getFieldActivityDetail,
  getFieldActivityModel,
  type FieldActivityDetailArgs,
  type FieldActivityFilters,
  type FieldActivityModel,
} from "@/lib/field-activity-report";

/**
 * The Daily Field Activity downloads — the grid, and one drill-down panel.
 *
 * ⚠ BOTH READ THE SAME MODEL FUNCTIONS THE SCREEN DOES, and that is the whole
 * design. `buildFieldActivityGridSheet()` is handed the very model
 * `FieldActivityBox` renders, and every cell goes through `describeCell()` —
 * the same pure helper the table calls — so a zero-meeting day shows
 * "In-Office" in the file exactly where it shows it on screen. A second
 * formatting path here would be a second set of answers to the same question,
 * and the client would find the disagreement before we did.
 *
 * Likewise the detail sheet: `describeDetailRow()` shapes a panel row and a
 * spreadsheet row identically, so the download of a clicked number is the
 * panel it was clicked from.
 *
 * ⚠ THE WRITER HAS NO TIME TYPE, so check-in and check-out go in as the same
 * 12-hour IST strings the screen shows. That is not a compromise: a reader
 * opening this file wants to see "09:15 AM" next to a count, and a real
 * datetime cell would carry a date component the column does not mean.
 * `src/lib/dates.ts` is still the only place that formats one.
 *
 * SHEET-ONLY, NO ROUTE CONCERNS. These build bytes; the two routes under
 * `/api/export/` hold the gate, the parsing and the headers, exactly as
 * `activity-export.ts` and its route divide the work.
 */

export type FieldExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/** The em dash the report uses for "nothing to show", in Excel too. */
const DASH = "—";

/* ------------------------------------------------------------------ */
/* The grid                                                            */
/* ------------------------------------------------------------------ */

/**
 * The on-screen table, as one sheet.
 *
 * ⚠ THE TWO-LEVEL HEADER IS MERGES, NOT BLANK CELLS. Rep Name and Total
 * Meetings are merged DOWN two rows; each date is merged ACROSS its three
 * sub-columns. Leaving the spanned cells empty instead would look right until
 * somebody sorted or filtered the sheet, at which point the date headings
 * would detach from their columns.
 *
 * `freezeRows: 2` AND `freezeCols: 2` together, which is what Step D added to
 * the writer for: a month-long range is 95 columns, and without the column
 * freeze a reader scrolled to the far end has lost which rep each row is.
 */
export function buildFieldActivityGridSheet(
  model: FieldActivityModel,
  today: string,
  name = "Daily Field Activity",
): SheetSpec {
  const groups = buildColumnGroups(model, today);

  const bandRow: CellValue[] = ["Rep Name", "Total Meetings"];
  const subRow: CellValue[] = [null, null];
  for (const group of groups) {
    bandRow.push(group.label, null, null);
    subRow.push(...FIELD_SUB_COLUMNS);
  }

  const merges: SheetMerge[] = [
    { row: 0, col: 0, rowSpan: 2, colSpan: 1 },
    { row: 0, col: 1, rowSpan: 2, colSpan: 1 },
    ...groups.map((_group, index) => ({
      row: 0,
      col: 2 + index * FIELD_SUB_COLUMNS.length,
      rowSpan: 1,
      colSpan: FIELD_SUB_COLUMNS.length,
    })),
  ];

  const body: CellValue[][] = model.reps.map((rep) => {
    const row: CellValue[] = [rep.repName, rep.total];
    for (const group of groups) {
      const view = describeCell(rep.cells[group.date]);
      row.push(view.meetings);
      if (view.context) {
        /*
         * ⚠ THE SAME SUBSTITUTION THE SCREEN MAKES. On a zero-meeting day
         * whose recorded status is In-Office or On-Leave the table replaces
         * the two times with the label, because "missing meeting activity
         * must not be read as absence" — and a file that printed two dashes
         * there would be the one place that rule did not hold. The label goes
         * in the first time column; the second takes a dash, since Excel has
         * no merge per body cell and a repeated label would read as two
         * facts.
         */
        row.push(view.context, DASH);
      } else {
        row.push(view.firstCheckin, view.lastCheckout);
      }
    }
    return row;
  });

  /*
   * The Total row, bold, with the per-date Meetings totals and a dash under
   * each time sub-column — the earliest check-in ACROSS reps is one rep's
   * morning, not a fact about the team, so there is nothing to add up.
   */
  const totalRow: CellValue[] = ["All reps", model.grandTotal];
  for (const group of groups) totalRow.push(group.total, DASH, DASH);

  const rows = [bandRow, subRow, ...body, totalRow];

  return {
    name,
    rows,
    merges,
    // Both header rows, and the total — so a reader scanning the sheet does
    // not mistake the last line for the last rep on the team.
    boldRows: [0, 1, rows.length - 1],
    widths: [
      26, // Rep Name — the one column that holds a sentence
      14, // Total Meetings
      ...groups.flatMap(() => [10, 14, 14]),
    ],
    freezeRows: 2,
    freezeCols: 2,
  };
}

export async function buildFieldActivityExport(
  supabase: SupabaseClient,
  filters: FieldActivityFilters,
  today: string,
): Promise<FieldExportResult> {
  const result = await getFieldActivityModel(supabase, filters);
  if (!result.ok) return result;

  return {
    ok: true,
    filename: `field-activity_${filters.from}_${filters.to}.xlsx`,
    bytes: buildWorkbook(buildFieldActivityGridSheet(result.model, today)),
  };
}

/* ------------------------------------------------------------------ */
/* The drill-down                                                      */
/* ------------------------------------------------------------------ */

/** The flat sheet behind one clicked number. */
export const FIELD_DETAIL_HEADERS = [
  "Rep",
  "Institute",
  "Date",
  "Purpose",
  "Check-in",
  "Check-out",
  "Duration",
  "Status",
  "Remarks",
  "Follow-up",
] as const;

/**
 * One row per arrival, in the order the RPC returned them.
 *
 * ⚠ THE ROW COUNT IS THE CONTRACT. It equals the number that was clicked,
 * because the RPC's predicate is the grid's and this function neither filters
 * nor groups. The panel's search box is view-only for the same reason — see
 * `searchDetailRows()`.
 *
 * `Rep` is a column even for a single-rep download, so the two modes produce
 * the same shape and a client can concatenate two files without reconciling
 * headers.
 */
export function buildFieldDetailSheet(
  rows: readonly ReturnType<typeof describeDetailRow>[],
  name = "Field Activity Detail",
): SheetSpec {
  const body: CellValue[][] = rows.map((row) => [
    row.repName,
    row.instituteName,
    row.date,
    row.purpose,
    row.checkin,
    row.checkout,
    row.duration,
    row.status,
    // An empty cell rather than a dash: a blank remark is absent, and a sheet
    // full of em dashes is harder to filter than a sheet full of blanks.
    row.remarks,
    row.followUp,
  ]);

  return {
    name,
    rows: [[...FIELD_DETAIL_HEADERS], ...body],
    boldRows: [0],
    widths: [22, 30, 14, 22, 12, 12, 11, 24, 44, 14],
    freezeRows: 1,
  };
}

export async function buildFieldActivityDetailExport(
  supabase: SupabaseClient,
  args: FieldActivityDetailArgs,
): Promise<FieldExportResult> {
  const result = await getFieldActivityDetail(supabase, args);
  if (!result.ok) return result;

  const scope = args.rep ? "rep" : "all";
  return {
    ok: true,
    filename: `field-activity-detail_${scope}_${args.from}_${args.to}.xlsx`,
    bytes: buildWorkbook(buildFieldDetailSheet(result.rows.map((row) => describeDetailRow(row)))),
  };
}
