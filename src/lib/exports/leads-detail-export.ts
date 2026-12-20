import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWorkbook, type CellValue, type SheetSpec } from "@/lib/xlsx";
import {
  LEAD_DRILL_EXPORT_CAP,
  getAllLeadRows,
  type LeadDrillRow,
  type LeadDrillScope,
} from "@/lib/leads-drilldown";

/**
 * One drill-down panel, as an .xlsx download.
 *
 * ⚠ IT GOES THROUGH `getAllLeadRows()`, WHICH GOES THROUGH THE SAME
 * `leadDrillArgs()` THE PANEL USES. That is what stops the file disagreeing
 * with the screen it was downloaded from: one builder, one set of predicates,
 * and the only thing that can differ between the two is the scope itself.
 *
 * ⚠ THE MASK IS THE DATABASE's AND IS NOT UNDONE HERE EITHER. `lead_rows()`
 * nulls email and mobile for a masked row OR a non-admin caller, so the sheet a
 * team lead downloads carries no contact detail at all — exactly what their
 * screen showed them. A spreadsheet is the one place a leak would be permanent
 * and shareable, so the two columns print "Withheld" rather than an empty cell:
 * a blank would read as "this lead has no number", which is a different claim.
 *
 * ⚠ AND THE FILE SAYS WHEN IT IS SHORT. A grand-total download on the client's
 * snapshot is 80,000 rows; `getAllLeadRows()` stops at
 * `LEAD_DRILL_EXPORT_CAP` and reports it, and this builder writes that into the
 * sheet's own first row rather than handing back a truncated file that looks
 * complete. A download that silently stops is the worst of the three possible
 * behaviours — worse than refusing, and far worse than a long wait.
 */

export type LeadsDetailExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/**
 * The columns, in order.
 *
 * ⚠ THE CONTACT PAIR IS LAST, as it is on `/leads` and on both printouts. A
 * reader scanning a sheet reads left to right, and the stage fields are what
 * this report is about; the two columns that may be withheld belong at the end
 * where their absence does not leave a hole in the middle of the record.
 */
export const LEAD_DETAIL_HEADERS = [
  "Name",
  "Source",
  "City",
  "State",
  "Programme",
  "Application Status",
  "Verification",
  "Form Initiated",
  "Counsellor Status",
  "Counsellor Name",
  "Registration Date",
  "Application ID",
  "Admission Status",
  "Mobile",
  "Email",
] as const;

/** What a withheld contact field prints. Never an empty cell — see the header. */
const WITHHELD = "Withheld";
const cell = (value: string | null | undefined): CellValue => value?.trim() || "";

export function buildLeadsDetailSheet(
  rows: readonly LeadDrillRow[],
  options: { title?: string; truncated?: boolean; name?: string } = {},
): SheetSpec {
  const body: CellValue[][] = rows.map((row) => [
    cell(row.name),
    cell(row.source_name),
    cell(row.city),
    cell(row.state),
    cell(row.programs),
    cell(row.payment_status),
    cell(row.verification_status),
    cell(row.form_initiated),
    cell(row.counsellor_status),
    cell(row.counsellor_name),
    cell(row.registration_date),
    cell(row.application_id),
    cell(row.admission_status),
    // ⚠ NULL IS "WITHHELD", NOT BLANK. The value is not in the payload to
    // print; what the reader needs is to know that, rather than to conclude the
    // client's list is emptier than it is.
    row.mobile === null ? WITHHELD : cell(row.mobile),
    row.email === null ? WITHHELD : cell(row.email),
  ]);

  /*
   * ⚠ A TITLE ROW ABOVE THE HEADERS, WHICH NO OTHER SHEET IN THIS APP HAS. It
   * earns its place for one reason: this file is one CELL of a report, and
   * opened a week later a bare grid of leads says nothing about which figure it
   * came from. The truncation notice rides on the same row, so a short file
   * cannot be mistaken for a complete one.
   */
  const notice = options.truncated
    ? ` — ⚠ TRUNCATED at ${LEAD_DRILL_EXPORT_CAP.toLocaleString("en-IN")} rows; narrow the filters and download again`
    : "";
  const title = `${options.title || "Leads"}${notice}`;

  const rowsOut: CellValue[][] = [
    [title],
    [...LEAD_DETAIL_HEADERS],
    ...body,
  ];

  return {
    name: options.name ?? "Leads",
    rows: rowsOut,
    boldRows: [0, 1],
    widths: [
      26, // Name — the one column that holds a sentence
      22, // Source
      14, 14, 18, 20, 18, 20, 22, 18, 16, 16, 18,
      16, // Mobile
      28, // Email
    ],
    // Two, because the title row is above the headers and both must stay put.
    freezeRows: 2,
  };
}

export async function buildLeadsDetailExport(
  supabase: SupabaseClient,
  scope: LeadDrillScope,
  filters: Record<string, unknown>,
  label: string,
): Promise<LeadsDetailExportResult> {
  const result = await getAllLeadRows(supabase, scope, filters);
  if (!result.ok) return result;

  return {
    ok: true,
    filename: `leads_${slug(label)}.xlsx`,
    bytes: buildWorkbook(
      buildLeadsDetailSheet(result.rows, {
        title: `${label} — ${result.total.toLocaleString("en-IN")} lead${
          result.total === 1 ? "" : "s"
        }`,
        truncated: result.truncated,
      }),
    ),
  };
}

/**
 * A filename fragment a filesystem will accept.
 *
 * A source name is free text the client's report writer chose, so it can carry
 * slashes, colons and quotes — all illegal in a Windows filename, and a
 * `Content-Disposition` header is not the place to find that out.
 */
function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "detail"
  );
}
