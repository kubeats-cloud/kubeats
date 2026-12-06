import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buildWorkbook,
  type CellValue,
  type SheetMerge,
  type SheetSpec,
} from "@/lib/xlsx";
import { getStudentLeadReport } from "@/lib/student-lead-report-data";
import {
  conversionLabel,
  describeRange,
  GROUPING_LABEL,
  STUDENT_LEAD_METRICS,
  totalOf,
  type StudentLeadGrouping,
  type StudentLeadReportFilters,
} from "@/lib/student-lead-report";
import { formatDate } from "@/lib/dates";

/**
 * The student lead report, as an .xlsx download.
 *
 * ⚠ IT READS THE SAME MODEL THE SCREEN DOES, which is the whole design and
 * the reason this file is short. The rows come from `getStudentLeadReport()`
 * — the function the page calls — the grand total from `totalOf()`, and every
 * conversion cell from `conversionLabel()`. So a group with no leads reads "—"
 * in the file exactly where it reads "—" on screen, and the total row is the
 * same arithmetic. A second formatting path here would be a second set of
 * answers to one question, and the client would find the disagreement before
 * we did. `target-achievement-export.ts` and `field-activity-export.ts` both
 * state the identical rule.
 *
 * ⚠ THE CONVERSION RATE GOES IN AS A STRING, which is a writer constraint
 * rather than a preference. `xlsx.ts` has no formulas and no number formats —
 * its own header says so, and keeping it that way is what makes it
 * synchronous, dependency-free and byte-asserted. A real 0.6818 with a percent
 * format would also need the rounding re-done in Excel, so a figure the report
 * prints as 68% could display as 69% in the file somebody forwards.
 *
 * SHEET-ONLY, NO ROUTE CONCERNS. This builds bytes; the route holds the gate,
 * the parsing and the headers — the division `activity-export.ts` draws.
 */

export type StudentLeadReportExport =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/** The two columns before the numeric ones, and the one after. */
const LEADING = 1;

export async function buildStudentLeadReportExport(
  supabase: SupabaseClient,
  filters: StudentLeadReportFilters,
  grouping: StudentLeadGrouping,
): Promise<StudentLeadReportExport> {
  const result = await getStudentLeadReport(supabase, filters, grouping);
  if (!result.ok) return { ok: false, error: result.error };

  if (result.groups.length === 0) {
    // An empty workbook is a file somebody opens, finds nothing in, and has
    // to guess about. A sentence is better, and the route turns it into a 422
    // the DownloadButton surfaces.
    return {
      ok: false,
      error: "No student leads match those filters, so there is nothing to export.",
    };
  }

  const total = totalOf(result.groups);
  const groupHeading = GROUPING_LABEL[grouping];

  /*
   * ⚠ A TITLE ROW AND A SCOPE ROW ABOVE THE HEADER, which the screen does not
   * have and the file needs. A spreadsheet outlives its URL: forwarded on, it
   * shows numbers with no visible scope unless the scope is written into it.
   * The same reason the printed page carries its filter summary.
   */
  const rows: CellValue[][] = [
    ["Student lead report", null, null, null, null, null, null, null, null, null],
    [
      `${describeRange(filters, formatDate)} · grouped by ${groupHeading.toLowerCase()}`,
      null, null, null, null, null, null, null, null, null,
    ],
    [],
    [
      groupHeading,
      ...STUDENT_LEAD_METRICS.map((metric) => metric.label),
      "Conversion",
    ],
    ...result.groups.map((group): CellValue[] => [
      group.groupLabel,
      ...STUDENT_LEAD_METRICS.map((metric) => group[metric.key]),
      conversionLabel(group),
    ]),
    [
      "All",
      ...STUDENT_LEAD_METRICS.map((metric) => total[metric.key]),
      conversionLabel(total),
    ],
  ];

  const width = LEADING + STUDENT_LEAD_METRICS.length + 1;

  /*
   * The two banner rows span the sheet, which is what `merges` is for — the
   * grouped-header mechanism `activity-grid.ts` uses for its CLOSED/OPEN
   * bands, here doing the simpler job.
   */
  const merges: SheetMerge[] = [
    { row: 0, col: 0, rowSpan: 1, colSpan: width },
    { row: 1, col: 0, rowSpan: 1, colSpan: width },
  ];

  const headerRow = 3;
  const totalRow = rows.length - 1;

  const spec: SheetSpec = {
    name: "Student leads",
    rows,
    merges,
    boldRows: [0, headerRow, totalRow],
    // The header stays visible while a reader scrolls a long list of reps.
    freezeRows: headerRow + 1,
    // And the group name stays visible across ten numeric columns.
    freezeCols: 1,
    widths: [28, 12, 10, 10, 12, 13, 20, 18, 18, 13],
  };

  const stamp = new Date().toISOString().slice(0, 10);
  return {
    ok: true,
    filename: `kubeats-student-lead-report-${grouping}-${stamp}.xlsx`,
    bytes: buildWorkbook(spec),
  };
}
