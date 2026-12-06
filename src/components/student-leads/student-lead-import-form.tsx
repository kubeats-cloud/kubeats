"use client";

import { useRef, useState, useTransition } from "react";
import {
  DownloadIcon,
  FileSpreadsheetIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { TableFrame } from "@/components/ui/table-frame";
import { FormNotice } from "@/components/form-notice";
import {
  importStudentLeads,
  listStudentLeadKeys,
  type StudentImportState,
} from "@/lib/student-lead-import-actions";
import {
  buildStudentLeadErrorReport,
  buildStudentLeadTemplate,
  downloadWorkbook,
  STUDENT_LEAD_ERRORS_FILE,
  STUDENT_LEAD_TEMPLATE_FILE,
} from "@/lib/student-lead-import-files";
import {
  importPayload,
  parseStudentLeadSheet,
  sheetIsStudentLeadSheet,
  noStudentLeadSheetMessage,
  type StudentImportRow,
  type StudentImportVerdict,
} from "@/lib/validation/student-lead-import";
import { readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";
import type { StudentLeadCatalogue } from "@/lib/validation/student-lead";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";

/**
 * Import a spreadsheet of student leads.
 *
 * ⚠ ADDITIVE, WHICH IS THE OPPOSITE OF THE OTHER UPLOAD IN THIS APP AND THE
 * FIRST THING TO BE SURE OF. `leads-upload-form.tsx` REPLACES the Meritto
 * snapshot — `replace_leads()` deletes every row and inserts the payload, and
 * the screen says so. This one only ever ADDS: `bulk_insert_student_leads()`
 * (0089) contains no DELETE and takes no table lock, and the migration's proof
 * block asserts both against the function body so a later edit cannot quietly
 * turn an import into a swap. Nothing a rep has already entered is touched.
 *
 * THE FOUR-STATE MACHINE IS `leads-upload-form.tsx`'s, unchanged in shape:
 * idle -> reading -> ready | failed. What differs is what "ready" holds: that
 * form stages rows it will send, this one stages rows with a VERDICT each, and
 * the rep decides about the duplicates before anything goes up.
 *
 * THE PREVIEW IS `lead-target-upload-form.tsx`'s tabular one — a
 * `TableFrame tone="secondary"` showing what will happen BEFORE the write.
 * That is the whole point of both: an import that reports its damage
 * afterwards is a worse tool than one that shows its intent first.
 *
 * ⚠ THE FILE IS NEVER UPLOADED. It is parsed here and the chosen rows go up as
 * JSON — `replaceLeads()`'s transport rule, and it buys three things: no raw
 * file to protect, retain or flush; no 1 MB Server Action body limit to
 * exceed; and a preview that is made of exactly the data that will be sent.
 */

type Stage =
  | { status: "idle" }
  | { status: "reading" }
  | {
      status: "ready";
      fileName: string;
      rows: StudentImportRow[];
      skipped: number;
      counts: Record<StudentImportVerdict, number>;
    }
  | { status: "failed"; message: string };

const VERDICT_TONE: Record<StudentImportVerdict, "success" | "warning" | "danger"> = {
  valid: "success",
  duplicate: "warning",
  invalid: "danger",
};

const VERDICT_LABEL: Record<StudentImportVerdict, string> = {
  valid: "Will import",
  duplicate: "Possible duplicate",
  invalid: "Will not import",
};

const headCell = "px-3 py-2.5 text-left font-medium whitespace-nowrap";
const cell = "px-3 py-2.5 align-top";

export function StudentLeadImportForm({
  catalogue,
}: {
  catalogue: StudentLeadCatalogue;
}) {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  /*
   * ⚠ DUPLICATES ARE INCLUDED BY DEFAULT, and that is the deliberate way
   * round. Two students can share a name and a blank mobile; `student_leads`
   * has no unique key on either, on purpose. The check is a WARNING, so the
   * safe default is "import what I gave you and tell me which ones to look
   * at" rather than silently dropping real people.
   */
  const [includeDuplicates, setIncludeDuplicates] = useState(true);
  const [result, setResult] = useState<StudentImportState | null>(null);
  const [importing, startImporting] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  /** Kept after a submit, so the error report stays downloadable. */
  const [lastRows, setLastRows] = useState<StudentImportRow[]>([]);

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    setResult(null);
    setStage({ status: "reading" });

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      /*
       * ⚠ THE THIRD CALLER OF `readSheetGrid()`, AND IT PASSES ITS OWN PAIR.
       * That function's two optional arguments default to the Meritto leads
       * pair, so the existing two importers are untouched — its header
       * predicted exactly this and the parameter exists for it.
       */
      const grid = readSheetGrid(
        bytes,
        sheetIsStudentLeadSheet,
        noStudentLeadSheetMessage,
      );

      /*
       * The rep's existing leads, fetched AT PARSE TIME rather than at render.
       * They may have sat on this page and added a lead in another tab, and
       * the duplicate check should be against what exists now.
       */
      const existing = await listStudentLeadKeys();
      const parsed = parseStudentLeadSheet(grid, catalogue, existing);

      if (!parsed.ok) {
        setStage({ status: "failed", message: parsed.error });
        event.target.value = "";
        return;
      }

      setStage({
        status: "ready",
        fileName: file.name,
        rows: parsed.rows,
        skipped: parsed.skipped,
        counts: parsed.counts,
      });
    } catch (error) {
      /*
       * `XlsxReadError` already carries a sentence written for a person —
       * which tabs were looked at, which headings were wanted. Anything else
       * is a surprise and must NOT surface its message, which could be a
       * stack-shaped string. `leads-upload-form.tsx` makes the same split.
       */
      setStage({
        status: "failed",
        message:
          error instanceof XlsxReadError
            ? error.message
            : "That file could not be read. Export it again as .xlsx and try once more.",
      });
      event.target.value = "";
    }
  }

  function reset() {
    setStage({ status: "idle" });
    setResult(null);
    setLastRows([]);
    if (fileInput.current) fileInput.current.value = "";
  }

  const ready = stage.status === "ready" ? stage : null;
  const sending = ready ? importPayload(ready.rows, includeDuplicates) : [];

  /*
   * The error report is made of two things: the rows the BROWSER refused, and
   * the rows the SERVER refused. The second only exists after a submit — a
   * status retired between the preview and the send, say — and the two are
   * concatenated rather than one replacing the other, so a rep fixing a file
   * gets every failure in one sheet.
   */
  const serverFailures: StudentImportRow[] = (result?.receipt?.errors ?? []).map(
    (failure) => {
      const source = lastRows.find(
        (row) => row.student_name === failure.student_name,
      );
      return {
        rowNumber: failure.row,
        verdict: "invalid" as const,
        reason: failure.reason,
        student_name: failure.student_name,
        mobile: source?.mobile ?? null,
        email: source?.email ?? null,
        program: source?.program ?? null,
        status: source?.status ?? null,
        sub_status: source?.sub_status ?? null,
        follow_up_date: source?.follow_up_date ?? null,
        remarks: source?.remarks ?? null,
      };
    },
  );

  const reportRows = [
    ...(ready?.rows ?? lastRows).filter((row) => row.verdict === "invalid"),
    ...serverFailures,
  ];

  return (
    <div className="space-y-6">
      {/* ------------------------------------------------------------ */}
      {/* The template                                                  */}
      {/* ------------------------------------------------------------ */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="text-sm font-medium">Start from the template</p>
            <p className="text-muted-foreground mt-1 max-w-prose text-sm">
              It carries the right column headings, one example row, and the
              exact programme, status and sub-status names your campus uses.
              Delete the example and the <code>#</code> notes before importing —
              anything left behind comes back as a row that could not be saved.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            onClick={() =>
              downloadWorkbook(
                buildStudentLeadTemplate(catalogue),
                STUDENT_LEAD_TEMPLATE_FILE,
              )
            }
          >
            <DownloadIcon className="size-4" aria-hidden />
            Download template
          </Button>
        </CardContent>
      </Card>

      {/* ------------------------------------------------------------ */}
      {/* The file                                                      */}
      {/* ------------------------------------------------------------ */}
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="space-y-2">
            <Label htmlFor="student-lead-file">Choose a .xlsx file</Label>
            <input
              id="student-lead-file"
              ref={fileInput}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="file:bg-secondary file:text-secondary-foreground block w-full text-sm file:mr-4 file:rounded-md file:border-0 file:px-4 file:py-2.5 file:text-sm file:font-medium"
              onChange={handleFile}
              disabled={stage.status === "reading" || importing}
            />
            <p className="text-muted-foreground text-xs">
              The file is read in your browser and never uploaded. Only the rows
              you choose are sent.
            </p>
          </div>

          {stage.status === "reading" && (
            <p className="text-muted-foreground text-sm" role="status">
              Reading that file…
            </p>
          )}

          {stage.status === "failed" && <FormNotice message={stage.message} />}
        </CardContent>
      </Card>

      {/* ------------------------------------------------------------ */}
      {/* The preview                                                   */}
      {/* ------------------------------------------------------------ */}
      {ready && (
        <Card>
          <CardContent className="space-y-4 pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">
                  {ready.rows.length.toLocaleString("en-IN")}{" "}
                  {ready.rows.length === 1 ? "row" : "rows"} read
                </p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  From {ready.fileName}
                  {ready.skipped > 0 &&
                    ` · ${ready.skipped} empty ${ready.skipped === 1 ? "row" : "rows"} skipped`}
                </p>
              </div>
              <Button type="button" variant="ghost" className="h-9" onClick={reset}>
                Choose another file
              </Button>
            </div>

            <div className="flex flex-wrap gap-2">
              <Badge variant="success">Will import: {ready.counts.valid}</Badge>
              <Badge variant="warning">
                Possible duplicates: {ready.counts.duplicate}
              </Badge>
              <Badge variant="danger">
                Will not import: {ready.counts.invalid}
              </Badge>
            </div>

            {ready.counts.duplicate > 0 && (
              <div className="border-warning flex items-start gap-2 border-l-2 py-0.5 pl-3">
                <TriangleAlertIcon
                  className="text-warning mt-0.5 size-4 shrink-0"
                  aria-hidden
                />
                <div className="space-y-2">
                  <p className="text-sm">
                    Some rows match a lead you already have, or appear twice in
                    this file. Two students can genuinely share a name, so this
                    is a warning rather than a refusal — your call.
                  </p>
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      id="include-duplicates"
                      checked={includeDuplicates}
                      onCheckedChange={(value) =>
                        setIncludeDuplicates(value === true)
                      }
                    />
                    <Label
                      htmlFor="include-duplicates"
                      className="text-sm font-normal"
                    >
                      Import the {ready.counts.duplicate} possible{" "}
                      {ready.counts.duplicate === 1 ? "duplicate" : "duplicates"}{" "}
                      too
                    </Label>
                  </div>
                </div>
              </div>
            )}

            {/*
              `TableFrame` IS THE ONLY SCROLLBOX — a second wrapper between it
              and the table would become the nearest scrollport, with no height
              cap of its own, and the sticky header would scroll away with the
              page. That is the bug the frame exists to prevent and
              `table-frame.test.ts` forbids the wrapper's class in this file.
            */}
            <TableFrame tone="secondary">
              <table className="min-w-full text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className={headCell}>
                      Row
                    </th>
                    <th scope="col" className={headCell}>
                      Student
                    </th>
                    <th scope="col" className={headCell}>
                      Status
                    </th>
                    <th scope="col" className={headCell}>
                      Follow-up
                    </th>
                    <th scope="col" className={headCell}>
                      Outcome
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ready.rows.map((row) => (
                    <tr
                      key={row.rowNumber}
                      className={cn(
                        "border-border border-t",
                        row.verdict === "invalid" && "border-l-danger border-l-2",
                      )}
                    >
                      <td className={cn(cell, "text-muted-foreground tabular-nums")}>
                        {row.rowNumber}
                      </td>
                      <td className={cell}>
                        <span className="font-medium">
                          {row.student_name || "—"}
                        </span>
                        {row.mobile && (
                          <span className="text-muted-foreground block text-xs">
                            {row.mobile}
                          </span>
                        )}
                      </td>
                      <td className={cn(cell, "whitespace-nowrap")}>
                        {row.status ?? <span className="text-muted-foreground">—</span>}
                        {row.sub_status && (
                          <span className="text-muted-foreground block text-xs">
                            {row.sub_status}
                          </span>
                        )}
                      </td>
                      <td className={cn(cell, "whitespace-nowrap")}>
                        {row.follow_up_date ? (
                          formatDate(row.follow_up_date)
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className={cell}>
                        <Badge variant={VERDICT_TONE[row.verdict]}>
                          {VERDICT_LABEL[row.verdict]}
                        </Badge>
                        {row.reason && (
                          <p className="text-muted-foreground mt-1 max-w-md text-xs">
                            {row.reason}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                className="h-11"
                // Nothing to send is not an error, so the control does not
                // offer the trip.
                disabled={importing || sending.length === 0}
                onClick={() =>
                  startImporting(async () => {
                    setLastRows(ready.rows);
                    const outcome = await importStudentLeads(sending);
                    setResult(outcome);
                    // The file is spent either way: its rows are now either in
                    // the database or in the report. Leaving the preview up
                    // would invite a second submit of the same rows.
                    if (outcome.ok) setStage({ status: "idle" });
                  })
                }
              >
                <UploadIcon className="size-4" aria-hidden />
                {importing
                  ? "Importing…"
                  : `Import ${sending.length.toLocaleString("en-IN")} ${sending.length === 1 ? "lead" : "leads"}`}
              </Button>

              {ready.counts.invalid > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() =>
                    downloadWorkbook(
                      buildStudentLeadErrorReport(reportRows),
                      STUDENT_LEAD_ERRORS_FILE,
                    )
                  }
                >
                  <FileSpreadsheetIcon className="size-4" aria-hidden />
                  Download the {ready.counts.invalid} unimportable{" "}
                  {ready.counts.invalid === 1 ? "row" : "rows"}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ------------------------------------------------------------ */}
      {/* The receipt                                                   */}
      {/* ------------------------------------------------------------ */}
      {result && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            {result.error && <FormNotice message={result.error} />}
            {result.ok && result.message && (
              <p
                role="status"
                className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
              >
                {result.message}
              </p>
            )}

            {/*
              The error report stays available AFTER the submit, which is the
              half that matters: the browser's refusals and the server's are
              concatenated, so a rep fixing their spreadsheet gets every
              failure in one sheet rather than two.
            */}
            {reportRows.length > 0 && (
              <Button
                type="button"
                variant="outline"
                className="h-10"
                onClick={() =>
                  downloadWorkbook(
                    buildStudentLeadErrorReport(reportRows),
                    STUDENT_LEAD_ERRORS_FILE,
                  )
                }
              >
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download error report ({reportRows.length})
              </Button>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
