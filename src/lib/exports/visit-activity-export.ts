import {
  buildWorkbook,
  excelDateSerial,
  type CellValue,
  type SheetCell,
  type SheetSpec,
} from "@/lib/xlsx";
import { istFields } from "@/lib/dates";
import {
  MISSING,
  VISIT_ACTIVITY_COLUMNS,
  type VisitActivityRow,
} from "@/lib/visit-activity-report";

/**
 * The Visit Activity Report as a one-sheet .xlsx.
 *
 * ⚠ ONE SHEET, TEN COLUMNS, ONE ROW PER INSTITUTE — the brief's words, and the
 * reason this is not `registered-institutes-export.ts`'s four-sheet shape. There
 * is no summary to put beside it: the report IS the summary, one row per
 * institute, and a second sheet holding the same ten columns grouped some other
 * way is a question nobody asked.
 *
 * ⚠ THE HEADINGS AND THE ORDER COME FROM `VISIT_ACTIVITY_COLUMNS`, never from a
 * list retyped here. That is what makes "the export matches the on-screen ten
 * columns" structural: a column renamed on screen is renamed in the file by the
 * same edit, and `visit-activity-report.test.ts` compares the two headers cell
 * for cell rather than trusting it.
 *
 * ⚠ THREE COLUMNS GO IN AS REAL EXCEL VALUES, AND WHICH THREE IS A DECISION
 * WORTH READING BEFORE CHANGING EITHER OF THE OTHER TWO.
 *
 *   Total Visits               a NUMBER, so the column sums and sorts
 *   Last Visit Date            a date serial under `d mmm yyyy`
 *   Next Follow-up Date        the same
 *
 * ⚠ THE TWO "Date & Time" COLUMNS ARE SORTABLE TEXT, NOT A SERIAL, AND THAT IS
 * THE WRITER'S LIMIT RATHER THAN A PREFERENCE. `xlsx.ts` knows three formats —
 * `d mmm yyyy`, `hh:mm` and `[h]:mm` — and NONE of them renders a date AND a
 * time in one cell: a date-time serial under `date` hides the time the column
 * promises, and under `time` hides the date. The fix would be a fourth `numFmt`,
 * and `styles.xml` is a PACKAGE PART, so that single entry changes the bytes of
 * every format-using export in the app and breaks the two counts
 * `xlsx-formats.test.ts` pins (`<numFmts count="3">`, `<cellXfs count="8">`) —
 * which is exactly the kind of reach this feature was asked to stay out of.
 *
 * So those two cells carry `YYYY-MM-DD HH:MM`, which is the one text spelling of
 * an instant that SORTS AND FILTERS CHRONOLOGICALLY — "22 Dec 2026, 14:15", the
 * screen's own wording, would order "1 Sep" above "2 Aug" in a spreadsheet. The
 * fields come from `istFields()`, so the timezone is still Asia/Kolkata's and
 * still decided in `dates.ts`; only the punctuation is this file's.
 *
 * The remaining five are text by nature: a name, a type, a status, and a comma
 * list of dates, which cannot be a serial because a cell holds one value.
 *
 * ⚠ A MISSING VALUE IS THE DASH HERE TOO, which is the opposite call from the
 * Registered Institutes Report's blank — see `MISSING` in
 * `visit-activity-report.ts`. The brief asks for "—" and nothing in this sheet
 * is summed by Excel except Total Visits, which is never absent.
 */

/** The sheet's name. Short, because Excel caps a tab at 31 characters. */
const SHEET_NAME = "Visit Activity";

/**
 * An instant as `YYYY-MM-DD HH:MM` — one cell, and one that sorts.
 *
 * ⚠ ONE CELL, NOT TWO. The brief asks for "Date & Time" as a single column, so
 * splitting it into a date beside a time would be an eleventh and a twelfth
 * column wearing one heading. See this module's header for why it is text rather
 * than a serial, and for what it would cost to make it one.
 *
 * ⚠ ZERO-PADDED, WHICH IS THE WHOLE REASON THIS SPELLING WAS CHOSEN. "2026-3-5"
 * sorts above "2026-12-01" as text; "2026-03-05" does not. The padding is what
 * makes a text column behave like a date column for sorting and filtering, which
 * is the one thing a reader does with these two.
 *
 * The fields are Asia/Kolkata's — `istFields()`'s job, so the timezone is still
 * decided in `dates.ts` and cannot depend on where the export runs.
 */
function dateTimeCell(value: string | null): SheetCell {
  const fields = istFields(value);
  if (!fields) return MISSING;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${fields.year}-${pad(fields.month)}-${pad(fields.day)} ` +
    `${pad(fields.hour)}:${pad(fields.minute)}`
  );
}

/** A calendar date as a real Excel date, or the honest absence. */
function dateCell(value: string | null): SheetCell {
  const fields = istFields(value);
  if (!fields) return MISSING;
  return {
    value: excelDateSerial(fields.year, fields.month, fields.day),
    format: "date",
  };
}

/**
 * The header row — the ten column labels, in the table's own order.
 *
 * Exported so a test can compare it against what the table renders without
 * building a workbook, and so there is visibly no second list.
 */
export function visitActivityHeader(): CellValue[] {
  return VISIT_ACTIVITY_COLUMNS.map((column) => column.label);
}

/**
 * The sheet's grid: the notes, the header and one row per institute.
 *
 * ⚠ NOTHING IS COUNTED, SUMMED OR SORTED HERE. Every figure arrives aggregated
 * by migration 0106 under the rep's own scoping, and the rows arrive in the
 * order the screen shows them — so this function decides WORDING and FORMAT and
 * nothing else, which is what keeps the file and the table from being able to
 * disagree.
 *
 * ⚠ THERE IS NO TOTAL ROW, AND THAT IS A DECISION. Nine of the ten columns have
 * no meaningful total — there is no such thing as the first check-in of a whole
 * report, and a list of every visit date for every institute in one cell is not
 * a figure. A Total row carrying one number and nine blanks reads as a row of
 * missing data, and it would have to be kept outside the autofilter to avoid
 * being sorted into the body. The brief asks for ten columns and one row per
 * institute; the count a reader wants is in the caption above the table.
 */
export function visitActivitySheetRows(
  rows: readonly VisitActivityRow[],
  appliedFilters: readonly string[] = [],
): { rows: SheetCell[][]; headerRow: number } {
  const notes: CellValue[][] = [["Visit Activity Report"]];
  if (appliedFilters.length > 0) {
    notes.push([`Filtered by: ${appliedFilters.join("; ")}`]);
  }
  notes.push([]);

  const body: SheetCell[][] = rows.map((row) => [
    row.repName ?? MISSING,
    row.name,
    VISIT_ACTIVITY_COLUMNS[2]!.text(row),
    VISIT_ACTIVITY_COLUMNS[3]!.text(row),
    // A real number: the one column in this sheet a reader may want to sum.
    row.totalVisits,
    dateCell(row.lastVisitDate),
    row.lastVisitStatus ?? MISSING,
    dateTimeCell(row.firstCheckinAt),
    dateTimeCell(row.lastCheckoutAt),
    dateCell(row.nextFollowUpDate),
  ]);

  return {
    rows: [...notes, visitActivityHeader(), ...body],
    headerRow: notes.length,
  };
}

/**
 * The whole workbook.
 *
 * ⚠ `freezeRows` IS THE HEADER ROW + 1 AND `freezeCols` IS 2. The brief asks for
 * a frozen header row; freezing the first two columns alongside it is what makes
 * a ten-column sheet readable at the far end, because the Rep Name and the
 * Institute Name are what every other cell in the row is ABOUT. That is the same
 * pair the table on screen freezes, so scrolling the two behaves identically.
 *
 * ⚠ `autoFilter` COVERS THE HEADER THROUGH THE LAST BODY ROW AND NOTHING ELSE.
 * There is no Total row to exclude here, but the bounds are still explicit
 * rather than "the whole grid" — the notes above the header are not data and a
 * filter that included them would offer "Visit Activity Report" as a value of
 * the Rep Name column.
 */
export function buildVisitActivitySheet(
  rows: readonly VisitActivityRow[],
  appliedFilters: readonly string[] = [],
): SheetSpec {
  const { rows: grid, headerRow } = visitActivitySheetRows(rows, appliedFilters);

  return {
    name: SHEET_NAME,
    rows: grid,
    boldRows: [0, headerRow],
    widths: [
      18, // Rep Name
      30, // Institute Name
      14, // Institute Type
      52, // All Visit Dates — the one column that holds a list
      12, // Total Visits
      16, // Last Visit Date
      26, // Last Visit Status
      24, // First Check-in Date & Time
      24, // Last Check-out Date & Time
      20, // Next Follow-up Date
    ],
    freezeRows: headerRow + 1,
    freezeCols: 2,
    /*
     * Only when there is a body to filter. An `<autoFilter>` whose range is the
     * header row alone is a dropdown over nothing, and an empty report is
     * already saying what it needs to say with no rows in it.
     */
    autoFilter:
      rows.length > 0
        ? {
            fromRow: headerRow,
            toRow: headerRow + rows.length,
            fromCol: 0,
            toCol: VISIT_ACTIVITY_COLUMNS.length - 1,
          }
        : undefined,
  };
}

export interface VisitActivityExport {
  filename: string;
  bytes: Uint8Array;
}

/**
 * The file, named for the day it was taken.
 *
 * The date is in the NAME rather than only in the "Filtered by" line because a
 * reader with three of these in a downloads folder has nothing else to tell them
 * apart — and the report's own range is All Time by default, so the filename
 * cannot carry it.
 */
export function buildVisitActivityExport(
  rows: readonly VisitActivityRow[],
  appliedFilters: readonly string[] = [],
  today: string = new Date().toISOString().slice(0, 10),
): VisitActivityExport {
  return {
    filename: `visit-activity-report_${today}.xlsx`,
    bytes: buildWorkbook(buildVisitActivitySheet(rows, appliedFilters)),
  };
}
