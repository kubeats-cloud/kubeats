import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildWorkbookSheets,
  type CellValue,
  type SheetSpec,
} from "@/lib/xlsx";
import {
  REGISTERED_INSTITUTE_COLUMNS,
  UNASSIGNED_LABEL,
  buildRepSummary,
  getAllRegisteredInstituteRows,
  getRegisteredInstitutesBreakdown,
  type RegisteredInstituteRow,
  type RegisteredInstitutesBreakdownRow,
} from "@/lib/registered-institutes";

/**
 * The Registered Institutes Report, as ONE .xlsx with FOUR SHEETS.
 *
 * ⚠ ONE WORKBOOK, NOT FOUR FILES, AND THAT IS WHAT NEEDED `buildWorkbookSheets`.
 * The client's section 8 asks for a single download carrying the complete
 * institute list and three summaries; four files would be four downloads a
 * client has to keep together by hand, and the pivot they want to build spans
 * them. `xlsx.ts` had only a single-sheet writer and its header listed multiple
 * sheets under what it deliberately does not do — that paragraph has been
 * amended rather than contradicted, and `buildWorkbook` is now the n=1 case with
 * byte-identical output so no existing export moved.
 *
 * ⚠ ALL MATCHING RECORDS, NOT THE CURRENT PAGE. The screen is server-paginated
 * at fifty rows; this pages through the SAME RPC with the SAME filters until the
 * set is exhausted, which is what the client asked for in terms. The row cap is
 * reported rather than silently applied — see `getAllRegisteredInstituteRows`.
 *
 * ⚠ THE SAME THREE RPCs THE SCREEN READS, WITH THE SAME FILTERS. There is no
 * second query and no second shaping: sheet 1 is
 * `REGISTERED_INSTITUTE_COLUMNS`, the same list the table renders, and sheets
 * 2-4 are three groupings of `registered_institutes_breakdown()`, the same
 * function the Representative-Wise Summary reads. So the file and the page
 * cannot answer different questions — which is the whole point of the route
 * handing this its filters rather than rebuilding them.
 *
 * ⚠ A NULL IS WRITTEN AS A BLANK CELL, NOT AS "Not Provided". The screen prints
 * the sentence because an empty cell in a twenty-four-column grid reads as a
 * rendering fault; a spreadsheet is the other way round. It matters most in the
 * Class 12 column: "Not Provided" there would be TEXT in a numeric column, which
 * stops Excel summing it and quietly turns a reader's `=SUM()` into something
 * that skips the rows they care about. A blank is the honest, sum-safe answer
 * and it is NOT a zero. `NOT_PROVIDED` in `registered-institutes.ts` carries the
 * same note from the other side.
 *
 * ⚠ AND THE SUMMARY SHEETS CARRY THE CLIENT'S SIX COLUMNS AND NO SEVENTH. The
 * breakdown RPC also returns a Class 12 total per group, which would make a
 * plausible extra column on all three — and the brief does not ask for one, so
 * there is not one. The figure is on the screen's cards and in the main sheet's
 * own column.
 */

export type RegisteredInstitutesExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/* ------------------------------------------------------------------ */
/* Sheet 1 — the complete list                                         */
/* ------------------------------------------------------------------ */

/**
 * One cell, as the SPREADSHEET holds it.
 *
 * `column.value()` already returns null for "not provided"; this is the one
 * place that decides a blank rather than a sentence. Numbers stay numbers — the
 * writer emits `<v>` rather than an inline string for them, so Sr. No. and the
 * Class 12 count sort and sum as figures.
 */
const cell = (value: string | number | null): CellValue => value;

export function buildRegisteredInstitutesSheet(
  rows: readonly RegisteredInstituteRow[],
  options: { appliedFilters?: readonly string[]; truncated?: boolean } = {},
): SheetSpec {
  /*
   * ⚠ A TITLE ROW WHEN A FILTER IS APPLIED, AND ONLY THEN. A filtered export is
   * otherwise indistinguishable from one of the whole registry — the same
   * argument the printed header makes — and an unfiltered file does not need a
   * line saying so. It shifts every row index by one, which is why `headerRow`
   * below is computed rather than written as 0.
   *
   * ⚠ AND A SECOND LINE WHEN THE EXPORT WAS CAPPED. A download that silently
   * stops short is the worst of the three possible behaviours; saying so on the
   * sheet is the honest one.
   */
  const notes: CellValue[][] = [];
  const applied = options.appliedFilters ?? [];
  if (applied.length > 0) notes.push([`Filtered by ${applied.join("; ")}`]);
  if (options.truncated) {
    notes.push([
      "This download reached its row cap and is INCOMPLETE. Narrow the filters and download again.",
    ]);
  }
  const headerRow = notes.length;

  const header: CellValue[] = REGISTERED_INSTITUTE_COLUMNS.map(
    (column) => column.label,
  );

  const body: CellValue[][] = rows.map((row) =>
    REGISTERED_INSTITUTE_COLUMNS.map((column) => cell(column.value(row))),
  );

  return {
    name: "Complete Registered Institutes",
    rows: [...notes, header, ...body],
    boldRows: [...notes.map((_note, index) => index), headerRow],
    widths: REGISTERED_INSTITUTE_COLUMNS.map((column) => {
      if (column.key === "srNo") return 8;
      if (column.key === "name") return 34;
      if (column.key === "address") return 40;
      if (column.key === "status") return 28;
      return column.numeric ? 14 : 20;
    }),
    freezeRows: headerRow + 1,
    /*
     * ⚠ BOTH FROZEN COLUMNS, MATCHING THE SCREEN. Sr. No. and Institute Name
     * stay put across twenty-two more columns, for the same reason the screen
     * freezes the name: a reader scrolling to Decision Maker Mobile otherwise
     * loses which institute each row is.
     */
    freezeCols: 2,
  };
}

/* ------------------------------------------------------------------ */
/* Sheets 2-4 — the three summaries                                    */
/* ------------------------------------------------------------------ */

/**
 * The counts of one breakdown grouping, as a sheet.
 *
 * ⚠ ONE BUILDER FOR ALL THREE, because the client's three summary sheets differ
 * only in what their first column or two are called. Three functions would be
 * three places for the type counts to drift and for a Grand Total to be
 * forgotten from one of them.
 *
 * ⚠ EVERY SHEET GETS A GRAND TOTAL ROW, AND IT IS SUMMED FROM THE ROWS ABOVE IT.
 * One institute has exactly one owner, one campus and one (state, city), so each
 * grouping PARTITIONS the filtered set and the sum is exact — which is not true
 * of the leads report and is worth knowing is true here. A reader checking the
 * bottom row against the screen's Total Registered card will find them equal.
 */
function summarySheet(
  name: string,
  keyColumns: readonly string[],
  rows: readonly RegisteredInstitutesBreakdownRow[],
  options: {
    appliedFilters?: readonly string[];
    /** What a null key reads as. Only the rep grouping has one. */
    nullLabel?: string;
    cells: (row: RegisteredInstitutesBreakdownRow) => CellValue[];
  },
): SheetSpec {
  const notes: CellValue[][] = [];
  const applied = options.appliedFilters ?? [];
  if (applied.length > 0) notes.push([`Filtered by ${applied.join("; ")}`]);
  const headerRow = notes.length;

  const header: CellValue[] = [
    ...keyColumns,
    "Schools",
    "Coaching",
    "Consultants",
    "Total Institutes",
  ];

  const body: CellValue[][] = rows.map((row) => [
    ...options.cells(row),
    row.schools,
    row.coaching,
    row.consultants,
    row.total,
  ]);

  const total: CellValue[] = [
    "Grand Total",
    ...keyColumns.slice(1).map(() => null),
    rows.reduce((sum, row) => sum + row.schools, 0),
    rows.reduce((sum, row) => sum + row.coaching, 0),
    rows.reduce((sum, row) => sum + row.consultants, 0),
    rows.reduce((sum, row) => sum + row.total, 0),
  ];

  const all = [...notes, header, ...body, total];

  return {
    name,
    rows: all,
    boldRows: [
      ...notes.map((_note, index) => index),
      headerRow,
      all.length - 1,
    ],
    widths: [...keyColumns.map(() => 28), 12, 12, 14, 16],
    freezeRows: headerRow + 1,
    freezeCols: keyColumns.length,
  };
}

export function buildRepSummarySheet(
  rows: readonly RegisteredInstitutesBreakdownRow[],
  appliedFilters?: readonly string[],
): SheetSpec {
  return summarySheet("Representative-Wise Summary", ["Representative", "Campus"], rows, {
    appliedFilters,
    /*
     * ⚠ THE UNASSIGNED ROW IS A ROW OF THIS SHEET, NAMED. It is the null-keyed
     * row of the rep grouping — the institutes whose owner's profile was deleted
     * — and the client asks for it shown separately rather than folded into a
     * representative or dropped. Dropping it would make the Grand Total
     * disagree with the Total Registered card by exactly its size.
     */
    cells: (row) => [
      row.group_key === null ? UNASSIGNED_LABEL : (row.label ?? UNASSIGNED_LABEL),
      // A rep's OWN campus, which after a cross-campus reassignment (0062) is
      // not necessarily the institute's. See the screen's own column note.
      row.sub_label,
    ],
  });
}

export function buildCampusSummarySheet(
  rows: readonly RegisteredInstitutesBreakdownRow[],
  appliedFilters?: readonly string[],
): SheetSpec {
  return summarySheet("Campus-Wise Summary", ["Campus"], rows, {
    appliedFilters,
    // A null campus means the institute has none recorded. It cannot normally
    // happen — `enforce_institute_campus()` (FO022) refuses an insert without
    // one — but a row predating 0020b can, so it is named rather than blank.
    cells: (row) => [row.label ?? "No campus recorded"],
  });
}

export function buildStateCitySummarySheet(
  rows: readonly RegisteredInstitutesBreakdownRow[],
  appliedFilters?: readonly string[],
): SheetSpec {
  return summarySheet("State & City-Wise Summary", ["State", "City"], rows, {
    appliedFilters,
    cells: (row) => [row.label, row.sub_label],
  });
}

/* ------------------------------------------------------------------ */
/* The workbook                                                        */
/* ------------------------------------------------------------------ */

export async function buildRegisteredInstitutesExport(
  supabase: SupabaseClient,
  filters: Record<string, unknown>,
  appliedFilters: readonly string[],
  /**
   * The clicked cell, when the download comes from a drill-down rather than
   * from the report's own header.
   *
   * ⚠ IT NARROWS SHEET 1 AND LEAVES THE THREE SUMMARIES ALONE, deliberately. A
   * reader who opened one representative's Schools and downloaded it wants THOSE
   * institutes; the summaries are the context that tells them where those sit,
   * and narrowing them to one cell would leave three sheets each holding a
   * single row.
   */
  scope: {
    rep?: string | null;
    unassigned?: boolean;
    type?: "school" | "coaching" | "consultant" | null;
    sort?: string;
    dir?: "asc" | "desc";
  } = {},
): Promise<RegisteredInstitutesExportResult> {
  /*
   * ⚠ FOUR READS, IN PARALLEL, AND NONE DERIVED FROM ANOTHER. The three
   * groupings answer three different questions over the same filtered set, and
   * none of them can be computed from the row list — which is capped, and which
   * a drill-down may have narrowed. `Promise.all` because nothing here depends
   * on anything else here.
   */
  const [list, reps, campuses, places] = await Promise.all([
    getAllRegisteredInstituteRows(supabase, filters, scope),
    getRegisteredInstitutesBreakdown(supabase, "rep", filters),
    getRegisteredInstitutesBreakdown(supabase, "campus", filters),
    getRegisteredInstitutesBreakdown(supabase, "state_city", filters),
  ]);

  if (!list.ok) return list;
  if (!reps.ok) return { ok: false, error: reps.error };
  if (!campuses.ok) return { ok: false, error: campuses.error };
  if (!places.ok) return { ok: false, error: places.error };

  return {
    ok: true,
    filename: `registered-institutes_${new Date().toISOString().slice(0, 10)}.xlsx`,
    bytes: buildWorkbookSheets([
      buildRegisteredInstitutesSheet(list.rows, {
        appliedFilters,
        truncated: list.truncated,
      }),
      buildRepSummarySheet(reps.data, appliedFilters),
      buildCampusSummarySheet(campuses.data, appliedFilters),
      buildStateCitySummarySheet(places.data, appliedFilters),
    ]),
  };
}

/**
 * The Grand Total a summary sheet writes, exposed so a test can check it against
 * the rows rather than against a number somebody typed.
 *
 * `buildRepSummary()` is the screen's own summer and this is the sheet's; they
 * are the same arithmetic and the test asserts they agree.
 */
export function sheetGrandTotal(
  rows: readonly RegisteredInstitutesBreakdownRow[],
): number {
  return buildRepSummary(rows).grandTotal.total;
}
