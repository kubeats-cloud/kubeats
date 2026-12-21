import { buildWorkbook, type CellValue, type SheetSpec } from "@/lib/xlsx";
import {
  STUDENT_LEAD_HEADINGS,
  type StudentImportRow,
} from "@/lib/validation/student-lead-import";
import type { StudentLeadCatalogue } from "@/lib/validation/student-lead";

/**
 * The two spreadsheets this feature HANDS OUT: the blank template, and the
 * error report for the rows an import refused.
 *
 * ⚠ BOTH ARE BUILT IN THE BROWSER, which is a departure from every other
 * .xlsx in this app and is deliberate. The five existing exports go through
 * `/api/export/*` because each one is a REPORT — it needs a database read, a
 * role gate and a `supervises()`-scoped query, so the bytes can only honestly
 * be made on the server. Neither of these needs any of that:
 *
 *   the template      is a constant plus the names of the statuses and
 *                     programmes the rep has already been handed for their
 *                     pickers. There is nothing to fetch and nothing to gate —
 *                     a round trip would be asking the server to tell the
 *                     client what the client just told it.
 *   the error report  is made of the VALIDATION RESULTS, which exist only in
 *                     the browser. Posting them up to have them formatted and
 *                     sent back would be the same data twice over the wire for
 *                     no gain, and would need a route that accepts arbitrary
 *                     rows and echoes them — a shape worth avoiding.
 *
 * `buildWorkbook()` is dependency-free and synchronous (xlsx.ts's header
 * records why it exists rather than SheetJS), so it runs in a browser exactly
 * as it does in a route handler.
 *
 * ⚠ IF A BLOB DOWNLOAD IS EVER BLOCKED, the fallback is a route, not a
 * rewrite. `downloadWorkbook()` below is the only place that touches the DOM;
 * swapping it for a `DownloadButton` pointing at `/api/export/...` would leave
 * both builders untouched. The CSP in `proxy.ts` sets no `object-src` or
 * `sandbox` directive and an `a[download]` with a blob: href is not something
 * `default-src` governs, so this is expected to work — but the seam is there
 * on purpose, because that is the kind of thing a browser changes its mind
 * about.
 */

/* ------------------------------------------------------------------ */
/* Handing bytes to the browser                                        */
/* ------------------------------------------------------------------ */

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Save a workbook to the viewer's machine.
 *
 * ⚠ THE OBJECT URL IS REVOKED, and not immediately. Revoking in the same tick
 * as the click races the browser's own fetch of the blob and produces a
 * zero-byte or failed download in some versions; one frame later is after the
 * navigation has started. `AutoPrint` makes the same `requestAnimationFrame`
 * argument for the same class of reason. The anchor is removed either way, so
 * nothing is left in the document.
 */
export function downloadWorkbook(bytes: Uint8Array, fileName: string): void {
  const blob = new Blob([bytes as BlobPart], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  requestAnimationFrame(() => URL.revokeObjectURL(url));
}

/* ------------------------------------------------------------------ */
/* The template                                                        */
/* ------------------------------------------------------------------ */

/** The column order the template prints, and the order the report mirrors. */
const TEMPLATE_COLUMNS = [
  STUDENT_LEAD_HEADINGS.student_name,
  STUDENT_LEAD_HEADINGS.mobile,
  STUDENT_LEAD_HEADINGS.email,
  STUDENT_LEAD_HEADINGS.program,
  STUDENT_LEAD_HEADINGS.status,
  STUDENT_LEAD_HEADINGS.sub_status,
  STUDENT_LEAD_HEADINGS.follow_up_date,
  STUDENT_LEAD_HEADINGS.remarks,
] as const;

/**
 * A blank, importable workbook: the header, one worked example, and the rules.
 *
 * ⚠ THE EXAMPLE ROW IS BUILT FROM THE READER'S OWN CATALOGUE, not written as
 * a literal. A template that printed "Interested" against an installation
 * whose statuses are named something else would be a file that fails on its
 * own example — and the first thing anybody does with a template is edit the
 * example row. So the first ACTIVE open status, its first sub-status and the
 * first programme are used, and the Follow-up Date is filled in precisely
 * because that status is open.
 *
 * ⚠ AND THE RULES GO IN THE SHEET ITSELF, below the data. A separate "read
 * me" tab would be the better shape and is not available: `buildWorkbook()`
 * writes ONE sheet, which its own header lists among the things it
 * deliberately does not do.
 *
 * WHICH MEANS THE RULES BLOCK IS READ AS DATA IF IT IS LEFT IN, and that is
 * worth being exact about rather than hoping. `parseStudentLeadSheet()` skips
 * a wholly blank row and CARRIES ON — a blank row is not a terminator — so
 * every "# ..." line below comes back as a row with a name and nothing else.
 *
 * ⚠ IT IS STILL REFUSED AFTER THE RELAXATION, AND BY A DIFFERENT RULE. It used
 * to land as invalid with "Status is required."; a status is optional now, so
 * what catches it is the one requirement that remains — a "# ..." row carries
 * no mobile and no email, and a lead nobody can contact is not a lead. The
 * consequence is unchanged: each lands in the preview as invalid, and in the
 * report, which is noise rather than damage. Nothing is imported. That this
 * still holds is asserted in `student-lead-parse.test.ts` rather than assumed,
 * because the relaxation could easily have made the notes importable.
 *
 * So every rules line is written into the FIRST column only and prefixed
 * "# ", the first line of the block says to delete it, and the note under the
 * download button says so again. Cheap, honest, and it fails in the direction
 * that shows the rep what happened.
 */
export function buildStudentLeadTemplate(
  catalogue: StudentLeadCatalogue,
): Uint8Array {
  const openStatus = catalogue.statuses.find((row) => row.category === "open");
  const subStatus = openStatus
    ? catalogue.subStatuses.find((row) => row.statusId === openStatus.id)
    : undefined;
  const programme = catalogue.programs[0];

  // Tomorrow, as a plain ISO string. Not `todayISO()` — that module is the
  // app's definition of the Indian calendar day for DATA, and this is an
  // example in a file. A fixed future date would go stale.
  const example = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  const rows: CellValue[][] = [
    [...TEMPLATE_COLUMNS],
    [
      "Asha Mehta",
      "9876543210",
      "asha@example.com",
      programme?.name ?? "",
      openStatus?.name ?? "",
      subStatus?.name ?? "",
      openStatus ? example : "",
      "Walked in, asked about fees",
    ],
    [],
    ["# Delete this block and the example row before importing."],
    [`# ${STUDENT_LEAD_HEADINGS.student_name} is required, and so is one of ${STUDENT_LEAD_HEADINGS.mobile} or ${STUDENT_LEAD_HEADINGS.email}.`],
    [`# Everything else is optional — a row with no ${STUDENT_LEAD_HEADINGS.program}, ${STUDENT_LEAD_HEADINGS.status}, ${STUDENT_LEAD_HEADINGS.sub_status} or ${STUDENT_LEAD_HEADINGS.follow_up_date} still imports.`],
    [`# ${STUDENT_LEAD_HEADINGS.mobile}: ten digits. A country code or spacing is fine — it is cleaned up for you.`],
    [`# ${STUDENT_LEAD_HEADINGS.follow_up_date}: YYYY-MM-DD. Left blank against an open status, the follow-up is set for today.`],
    [`# ${STUDENT_LEAD_HEADINGS.program} and ${STUDENT_LEAD_HEADINGS.status} are matched to the lists below. Anything we cannot match is kept on the lead for you to set afterwards.`],
    ["# You can add columns of your own — address, city, parent contact, source and so on. They are kept on the lead."],
    [],
    ["# Statuses you can use:"],
    ...catalogue.statuses.map((row): CellValue[] => [
      `#   ${row.name} (${row.category === "open" ? "open — needs a follow-up date" : "closed"})`,
    ]),
    [],
    ["# Sub statuses, under their status:"],
    ...catalogue.subStatuses.map((row): CellValue[] => {
      const parent = catalogue.statuses.find((s) => s.id === row.statusId);
      return [`#   ${row.name} (under ${parent?.name ?? "?"})`];
    }),
    [],
    ["# Programs you can use:"],
    ...catalogue.programs.map((row): CellValue[] => [`#   ${row.name}`]),
  ];

  const spec: SheetSpec = {
    name: "Student Leads",
    rows,
    boldRows: [0],
    freezeRows: 1,
    widths: [24, 16, 28, 26, 24, 26, 18, 40],
  };

  return buildWorkbook(spec);
}

/* ------------------------------------------------------------------ */
/* The error report                                                    */
/* ------------------------------------------------------------------ */

/**
 * The rows an import refused, with a Reason column.
 *
 * ⚠ IT IS THE SAME SHAPE AS THE TEMPLATE PLUS TWO COLUMNS, which is the one
 * property that matters: a rep fixes the Reason, deletes the two extra
 * columns, and re-uploads the file. A report in a different column order
 * would have to be re-typed into the template, which is the difference
 * between a tool and a receipt.
 *
 * `Row` is the row number IN THEIR SPREADSHEET as the preview counted it —
 * 1-based from the first row under the header — so "row 14" means something
 * they can find.
 */
export function buildStudentLeadErrorReport(
  rows: readonly StudentImportRow[],
): Uint8Array {
  const body: CellValue[][] = rows.map((row) => [
    row.rowNumber,
    row.student_name,
    row.mobile,
    row.email,
    row.program,
    row.status,
    row.sub_status,
    row.follow_up_date,
    row.remarks,
    row.reason,
  ]);

  const spec: SheetSpec = {
    name: "Not imported",
    rows: [["Row", ...TEMPLATE_COLUMNS, "Reason"], ...body],
    boldRows: [0],
    freezeRows: 1,
    widths: [8, 24, 16, 28, 26, 24, 26, 18, 40, 60],
  };

  return buildWorkbook(spec);
}

/** The two file names, in one place so the button and the test agree. */
export const STUDENT_LEAD_TEMPLATE_FILE = "kubeats-student-leads-template.xlsx";
export const STUDENT_LEAD_ERRORS_FILE = "kubeats-student-leads-not-imported.xlsx";
