import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildWorkbook,
  type CellValue,
  type SheetMerge,
  type SheetSpec,
} from "@/lib/xlsx";
import {
  getLeadsReportV2,
  leadsReportColumnCount,
  leadsReportColumns,
  leadsReportGroups,
  narrowRowsToReps,
  type LeadsReportColumnGroup,
  type LeadsReportV2Model,
} from "@/lib/leads-report-v2";

/**
 * The leads report grid, as an .xlsx download.
 *
 * ⚠ THE GROUPED HEADER IS TWO ROWS AND A MERGE LIST, which is the same shape
 * `buildFieldActivityGridSheet()` uses and for the same reason: a band header
 * is a merged cell, and Excel needs the merge declared rather than inferred
 * from an empty neighbour. Row 0 is the band names with `null` padding under
 * each; row 1 is one cell per column; the merges tie them together.
 *
 * ⚠ AND THE MERGES ARE DERIVED FROM THE BANDS, NEVER WRITTEN DOWN. Two of this
 * grid's bands are sized by the DATA — a counsellor status the client's report
 * author adds becomes a column — so a literal `colSpan` would shear the header
 * off the body the week that happened, in a file nobody re-checks.
 * `leadsReportColumnCount()` is the other half of the same sum and
 * `tests/unit/leads-report-export.test.ts` asserts the two agree.
 *
 * ⚠ IT READS THE SAME MODEL THE SCREEN DOES, through `getLeadsReportV2()` with
 * the same filters and the same rep narrowing. There is no second query and no
 * second shaping, so the file and the page cannot answer different questions —
 * which is the whole point of the route handing this its filters rather than
 * rebuilding them.
 *
 * ⚠ NO CONTACT DETAIL EXISTS IN THIS SHEET AND NONE COULD. The model comes
 * from `leads_report_v2()` and `leads_report_summary()`, which return
 * identifiers, integers and jsonb COUNT MAPS. The drill-down's export is the
 * one that carries lead rows, and it masks.
 */

export type LeadsReportExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/** The two frozen columns, which carry no band. */
const LEADING: readonly string[] = ["Source", "Total"];

export function buildLeadsReportGridSheet(
  model: LeadsReportV2Model,
  options: { name?: string; appliedFilters?: readonly string[] } = {},
): SheetSpec {
  const groups = leadsReportGroups(model);
  const columns = leadsReportColumns(groups);

  /*
   * ⚠ A TITLE ROW ABOVE THE BANDS WHEN A FILTER IS APPLIED, AND ONLY THEN.
   * A filtered export is otherwise indistinguishable from one of the whole
   * snapshot — the same argument the printed header makes — and an unfiltered
   * file does not need a line saying so. It shifts every row index by one,
   * which is why the merges below are built against `headerRow` rather than
   * against 0.
   */
  const applied = options.appliedFilters ?? [];
  const titleRows: CellValue[][] =
    applied.length > 0 ? [[`Filtered by ${applied.join("; ")}`]] : [];
  const headerRow = titleRows.length;

  const bandRow: CellValue[] = [...LEADING];
  const labelRow: CellValue[] = LEADING.map(() => null);
  const merges: SheetMerge[] = LEADING.map((_label, index) => ({
    row: headerRow,
    col: index,
    rowSpan: 2,
    colSpan: 1,
  }));

  let col = LEADING.length;
  for (const group of groups) {
    bandRow.push(group.label);
    // The band's own cell plus one `null` per extra column it spans — the
    // padding Excel merges over.
    for (let i = 1; i < group.columns.length; i += 1) bandRow.push(null);
    for (const column of group.columns) labelRow.push(column.label);
    merges.push({
      row: headerRow,
      col,
      rowSpan: 1,
      colSpan: group.columns.length,
    });
    col += group.columns.length;
  }

  const body: CellValue[][] = [];
  for (const rep of model.reps) {
    /*
     * ⚠ THE REP's NAME IS A ROW OF ITS OWN, NOT A COLUMN. The screen gives each
     * rep a card; a flat sheet has no cards, so without this every row would
     * read as a source and nothing would say whose. A spanned label row is how
     * a spreadsheet says "the rows under me belong together", and it keeps the
     * Source column holding only source names — which matters because a reader
     * will sort and pivot this file.
     */
    body.push([`${rep.repName} — ${rep.sources.length} source${rep.sources.length === 1 ? "" : "s"}`]);
    for (const source of rep.sources) {
      body.push([
        source.sourceName,
        source.total,
        ...columns.map((column) => column.value(source)),
      ]);
    }
    body.push([
      "All sources",
      rep.total,
      ...columns.map((column) => column.value(rep)),
    ]);
  }

  /*
   * ⚠ THE SAME TWO TOTAL ROWS THE SCREEN PRINTS, AND THE DASHES WITH THEM.
   * "All leads" is distinct and has no per-status figure; "Sum of rep cards"
   * has every column and double-counts a shared source. One row carrying both
   * arithmetics would be worse than either, and a number copied into the
   * distinct row's dynamic columns would be a double count wearing a distinct
   * count's label.
   */
  const { summary, cardSum } = model;
  const distinctRow: CellValue[] = [
    "All leads (distinct)",
    summary.totalLeads,
    ...columns.map((column) =>
      column.dynamic
        ? "—"
        : column.value({
            total: summary.totalLeads,
            approved: summary.approved,
            pending: summary.pending,
            other: summary.other,
            mobileVerified: summary.mobileVerified,
            emailVerified: summary.emailVerified,
            bothVerified: summary.bothVerified,
            notVerified: summary.notVerified,
            verificationNotSet: summary.verificationNotSet,
            totalVerified: summary.totalVerified,
            counsellorStatuses: {},
            formInitiations: {},
          }),
    ),
  ];
  const sumRow: CellValue[] = [
    "Sum of rep cards",
    cardSum.total,
    ...columns.map((column) => column.value(cardSum)),
  ];

  const rows = [...titleRows, bandRow, labelRow, ...body, distinctRow, sumRow];

  return {
    name: options.name ?? "Leads by rep and source",
    rows,
    merges,
    boldRows: [
      ...titleRows.map((_row, index) => index),
      headerRow,
      headerRow + 1,
      rows.length - 2,
      rows.length - 1,
    ],
    widths: [
      28, // Source — the one column that holds a sentence
      10, // Total
      ...columns.map(() => 13),
    ],
    // Past the title (if any) and both header rows.
    freezeRows: headerRow + 2,
    // ⚠ BOTH FROZEN COLUMNS, matching the screen. At twenty-plus columns a
    // reader scrolling to the far end otherwise loses which source each row is.
    freezeCols: LEADING.length,
  };
}

export async function buildLeadsReportExport(
  supabase: SupabaseClient,
  filters: Record<string, unknown>,
  repIds: readonly string[],
  appliedFilters: readonly string[],
): Promise<LeadsReportExportResult> {
  const result = await getLeadsReportV2(supabase, filters, (rows) =>
    narrowRowsToReps(rows, repIds),
  );
  if (!result.ok) return result;

  return {
    ok: true,
    filename: `leads-report_${new Date().toISOString().slice(0, 10)}.xlsx`,
    bytes: buildWorkbook(
      buildLeadsReportGridSheet(result.model, { appliedFilters }),
    ),
  };
}

/**
 * How wide the sheet is, for the test that pins the header against the body.
 *
 * Exported rather than recomputed in the test so the two cannot drift: the
 * assertion is that the BANDS and the BODY agree, not that either matches a
 * number somebody typed.
 */
export function leadsReportSheetWidth(
  groups: readonly LeadsReportColumnGroup[],
): number {
  return leadsReportColumnCount(groups);
}
