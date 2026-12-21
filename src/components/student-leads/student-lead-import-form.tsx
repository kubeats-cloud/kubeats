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
  type StudentImportFlag,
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
 * contains no DELETE and takes no table lock, and 0104's proof block asserts
 * both against the function body so a later edit cannot quietly turn an import
 * into a swap. Nothing a rep has already entered is touched — including on a
 * duplicate, which is inserted beside the existing lead or skipped, never
 * merged over it.
 *
 * THE FOUR-STATE MACHINE IS `leads-upload-form.tsx`'s, unchanged in shape:
 * idle -> reading -> ready | failed.
 *
 * ⚠ WHAT CHANGED IN THE REWRITE IS WHAT "READY" SHOWS. It used to be a row per
 * row with a red reason against each — which, when the client uploaded a file
 * whose Status column simply did not exist, was fifty identical lines of "Status
 * is required." under a heading saying fifty rows had been read. The client's
 * section 7 asks for a COMPACT SUMMARY and explicitly not for row-by-row errors
 * about missing optional information, so:
 *
 *   FOUR COUNTS, which are their section 9 word for word — total, importable,
 *   duplicates, failed.
 *   ONE LINE PER THING THE IMPORTER DID, counted rather than repeated: "3
 *   programmes could not be matched", not three rows of red.
 *   A SAMPLE OF THE ROWS, not all of them, because a preview is for confirming
 *   that the columns landed in the right fields — which the first twenty rows
 *   answer as well as five hundred would.
 *   THE FAILURES IN FULL, because those are the ones somebody has to act on,
 *   and there are now only three ways to earn one.
 *
 * ⚠ THE FILE IS NEVER UPLOADED. It is parsed here and the chosen rows go up as
 * JSON — `replaceLeads()`'s transport rule, and it buys three things: no raw
 * file to protect, retain or flush; no 1 MB Server Action body limit to
 * exceed; and a preview that is made of exactly the data that will be sent.
 */

type Ready = {
  status: "ready";
  fileName: string;
  rows: StudentImportRow[];
  skipped: number;
  counts: Record<StudentImportVerdict, number>;
  flagCounts: Record<StudentImportFlag, number>;
  extraColumns: string[];
  defaultStatusName: string | null;
};

type Stage =
  | { status: "idle" }
  | { status: "reading" }
  | Ready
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

/** How many rows the preview table shows before it stops. */
const PREVIEW_ROWS = 20;

const headCell = "px-3 py-2.5 text-left font-medium whitespace-nowrap";
const cell = "px-3 py-2.5 align-top";

/**
 * One sentence per flag, given the number of rows carrying it.
 *
 * ⚠ IT IS A FUNCTION OF A COUNT, WHICH IS THE WHOLE POINT. The parser returns
 * flags rather than sentences precisely so this can say a thing once with a
 * number in front of it. A note interpolated per row could only have been
 * grouped by comparing strings.
 *
 * Every line here describes something that DID NOT stop the row importing, so
 * the tone is informational rather than red. The rows that cannot import say
 * so for themselves, in the table below.
 */
function flagSentence(
  flag: StudentImportFlag,
  n: number,
  defaultStatusName: string | null,
): string | null {
  const rows = `${n} ${n === 1 ? "row" : "rows"}`;
  switch (flag) {
    case "program_approximate":
      return `${rows}: the programme was matched to the closest one on your list — check the preview.`;
    case "program_unmatched":
      return `${rows}: the programme is not on your list, so it is kept as written and the lead reads “Not Assigned” until you set one.`;
    case "program_missing":
      return `${rows} have no programme. They will import and read “Not Assigned”.`;
    case "status_defaulted":
      return defaultStatusName
        ? `${rows} have no status. They will be filed as “${defaultStatusName}”.`
        : `${rows} have no status.`;
    case "status_unmatched":
      return defaultStatusName
        ? `${rows}: the status is not one of yours. It is kept as written and the lead is filed as “${defaultStatusName}”.`
        : `${rows}: the status is not one of yours and is kept as written.`;
    case "sub_status_dropped":
      return `${rows}: the sub status does not belong to that status, so it is kept on the lead rather than set.`;
    case "follow_up_unreadable":
      return `${rows}: the follow-up date could not be read. It is kept as written.`;
    case "follow_up_defaulted":
      return `${rows} have no follow-up date against an open status, so the follow-up is set for today.`;
    case "mobile_unreadable":
      return `${rows}: the mobile number is not ten digits. It is kept on the lead as written.`;
    case "email_unreadable":
      return `${rows}: the email address could not be read. It is kept on the lead as written.`;
    case "remarks_truncated":
      return `${rows}: the remarks were longer than 2,000 characters and were shortened.`;
    // Reported as the column list instead, which is more use than a count.
    case "extras_kept":
      return null;
  }
}

export function StudentLeadImportForm({
  catalogue,
}: {
  catalogue: StudentLeadCatalogue;
}) {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  /*
   * ⚠ DUPLICATES ARE INCLUDED BY DEFAULT, and that is the deliberate way
   * round. The check is a WARNING — the import never overwrites, so the worst
   * a duplicate can do is sit beside the lead it resembles — and the safe
   * default is "import what I gave you and tell me which ones to look at"
   * rather than silently dropping real people. The client's section 8 asks
   * that a rep be able to SKIP them, which is this control.
   */
  const [includeDuplicates, setIncludeDuplicates] = useState(true);
  const [result, setResult] = useState<StudentImportState | null>(null);
  const [importing, startImporting] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  /** Kept after a submit, so the error report stays downloadable. */
  const [lastRows, setLastRows] = useState<StudentImportRow[]>([]);
  const [lastTotal, setLastTotal] = useState(0);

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
        flagCounts: parsed.flagCounts,
        extraColumns: parsed.extraColumns,
        defaultStatusName: parsed.defaultStatusName,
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
    setLastTotal(0);
    if (fileInput.current) fileInput.current.value = "";
  }

  const ready = stage.status === "ready" ? stage : null;
  const sending = ready ? importPayload(ready.rows, includeDuplicates) : [];

  /*
   * The report is made of two things: the rows the BROWSER refused, and the
   * rows the SERVER refused. The second only exists after a submit — a status
   * retired between the preview and the send, say — and the two are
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
        flags: [],
        student_name: failure.student_name,
        mobile: source?.mobile ?? null,
        email: source?.email ?? null,
        program: source?.program ?? null,
        program_name: source?.program_name ?? null,
        status: source?.status ?? null,
        status_name: source?.status_name ?? null,
        sub_status: source?.sub_status ?? null,
        sub_status_name: source?.sub_status_name ?? null,
        follow_up_date: source?.follow_up_date ?? null,
        remarks: source?.remarks ?? null,
        extra_fields: source?.extra_fields ?? {},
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
      {/* The template — offered, never required                        */}
      {/* ------------------------------------------------------------ */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="text-sm font-medium">Upload your own file</p>
            {/*
              ⚠ THE WORDING IS THE FEATURE. The old copy opened with "Start
              from the template" and told a rep to delete the example row
              before importing, which read as an instruction to reshape their
              spreadsheet — and the whole point of the rework is that they do
              not have to. The template is still here because somebody
              starting from nothing needs a shape to type into; it is no longer
              presented as the way in.
            */}
            <p className="text-muted-foreground mt-1 max-w-prose text-sm">
              Any .xlsx with a <strong>Student Name</strong> column and a
              mobile or an email will do — the columns can be in any order, and
              Program, Status, Sub Status and Follow-up Date are all optional.
              Anything else your file carries is kept on the lead. The template
              below is only if you are starting from scratch.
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
      {/* The summary, then the preview                                 */}
      {/* ------------------------------------------------------------ */}
      {ready && (
        <Card>
          <CardContent className="space-y-5 pt-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{ready.fileName}</p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Read in your browser
                  {ready.skipped > 0 &&
                    ` · ${ready.skipped} empty ${ready.skipped === 1 ? "row" : "rows"} skipped`}
                </p>
              </div>
              <Button type="button" variant="ghost" className="h-9" onClick={reset}>
                Choose another file
              </Button>
            </div>

            {/*
              THE CLIENT'S SECTION 9, WORD FOR WORD AND IN THEIR ORDER. Four
              numbers, and "Successfully imported" is deliberately phrased as
              "Will import" until it has actually happened — the receipt below
              is what reports what landed, and this one is a forecast. A screen
              that calls a forecast a result is how "50 rows detected" came to
              mean nothing.
            */}
            <SummaryCounts
              total={ready.rows.length}
              willImport={ready.counts.valid}
              duplicates={ready.counts.duplicate}
              failed={ready.counts.invalid}
            />

            <ImporterNotes ready={ready} />

            {ready.counts.duplicate > 0 && (
              <div className="border-warning flex items-start gap-2 border-l-2 py-0.5 pl-3">
                <TriangleAlertIcon
                  className="text-warning mt-0.5 size-4 shrink-0"
                  aria-hidden
                />
                <div className="space-y-2">
                  <p className="text-sm">
                    Some rows carry a mobile number or an email address you
                    already have, or that appears twice in this file. Nothing is
                    ever overwritten — a duplicate is imported beside the
                    existing lead, or skipped. Your call.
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
            <div className="space-y-2">
              <p className="text-muted-foreground text-xs">
                {ready.rows.length > PREVIEW_ROWS
                  ? `The first ${PREVIEW_ROWS} rows, so you can check the columns landed in the right places.`
                  : "Every row, so you can check the columns landed in the right places."}
              </p>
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
                        Program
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
                    {ready.rows.slice(0, PREVIEW_ROWS).map((row) => (
                      <PreviewRow key={row.rowNumber} row={row} />
                    ))}
                  </tbody>
                </table>
              </TableFrame>
            </div>

            {/*
              THE FAILURES IN FULL AND SEPARATELY, because after the relaxation
              there are only three ways to earn one — no name, no way to reach
              the person, a name longer than the column — and every one of them
              is somebody's to fix. Capped at twenty on screen with the rest in
              the report, so a wholly wrong file does not render five hundred
              rows of red.
            */}
            {ready.counts.invalid > 0 && (
              <div className="border-danger space-y-1.5 border-l-2 py-0.5 pl-3">
                <p className="text-sm font-medium">
                  {ready.counts.invalid}{" "}
                  {ready.counts.invalid === 1 ? "row cannot" : "rows cannot"} be
                  imported
                </p>
                <ul className="text-muted-foreground space-y-0.5 text-xs">
                  {ready.rows
                    .filter((row) => row.verdict === "invalid")
                    .slice(0, PREVIEW_ROWS)
                    .map((row) => (
                      <li key={row.rowNumber}>
                        Row {row.rowNumber}
                        {row.student_name ? ` · ${row.student_name}` : ""} —{" "}
                        {row.reason}
                      </li>
                    ))}
                  {ready.counts.invalid > PREVIEW_ROWS && (
                    <li>
                      …and {ready.counts.invalid - PREVIEW_ROWS} more, in the
                      report below.
                    </li>
                  )}
                </ul>
              </div>
            )}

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
                    setLastTotal(ready.rows.length);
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
      {/* The receipt — what actually landed                            */}
      {/* ------------------------------------------------------------ */}
      {result && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            {result.error && <FormNotice message={result.error} />}
            {result.ok && result.receipt && (
              <>
                {/*
                  THE SAME FOUR NUMBERS AS THE FORECAST, now as a result — the
                  RPC's own counts and not the ones the browser promised. A rep
                  who has just imported two hundred rows is owed what actually
                  landed, and the two can legitimately differ.
                */}
                <SummaryCounts
                  total={lastTotal}
                  willImport={result.receipt.inserted}
                  duplicates={result.receipt.duplicates}
                  failed={result.receipt.failed}
                  settled
                />
                {result.message && (
                  <p
                    role="status"
                    className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
                  >
                    {result.message} They are on your Student Leads list now,
                    assigned to you.
                  </p>
                )}
              </>
            )}

            {/*
              The report stays available AFTER the submit, which is the half
              that matters: the browser's refusals and the server's are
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
                Download the report ({reportRows.length})
              </Button>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The pieces                                                          */
/* ------------------------------------------------------------------ */

/**
 * The client's section 9: total, imported, duplicates, failed.
 *
 * ⚠ ONE COMPONENT FOR THE FORECAST AND THE RESULT, so the two cannot drift
 * into different words for one number. `settled` only changes the tense — "Will
 * import" before the trip, "Imported" after — because a forecast presented as a
 * result is the thing this screen was already bad at.
 */
function SummaryCounts({
  total,
  willImport,
  duplicates,
  failed,
  settled = false,
}: {
  total: number;
  willImport: number;
  duplicates: number;
  failed: number;
  settled?: boolean;
}) {
  const cells: { label: string; value: number; tone: string }[] = [
    { label: "Total records", value: total, tone: "text-foreground" },
    {
      label: settled ? "Successfully imported" : "Will import",
      value: willImport,
      tone: "text-success",
    },
    { label: "Duplicate records", value: duplicates, tone: "text-warning" },
    { label: "Failed records", value: failed, tone: "text-danger" },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {cells.map((item) => (
        <div
          key={item.label}
          className="bg-secondary/40 rounded-md px-3 py-2.5"
        >
          <dt className="text-muted-foreground text-xs">{item.label}</dt>
          <dd className={cn("mt-0.5 text-xl font-semibold tabular-nums", item.tone)}>
            {item.value.toLocaleString("en-IN")}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What the importer did to rows that still imported, one line per kind.
 *
 * Renders nothing at all when a file needed no adjusting — a clean import
 * should look clean, not come with a list of things that did not happen.
 */
function ImporterNotes({ ready }: { ready: Ready }) {
  const notes = (Object.keys(ready.flagCounts) as StudentImportFlag[])
    .filter((flag) => ready.flagCounts[flag] > 0)
    .map((flag) =>
      flagSentence(flag, ready.flagCounts[flag], ready.defaultStatusName),
    )
    .filter((line): line is string => line !== null);

  if (notes.length === 0 && ready.extraColumns.length === 0) return null;

  return (
    <div className="bg-secondary/40 space-y-1.5 rounded-md px-3 py-2.5">
      <p className="text-sm font-medium">What this import will do</p>
      <ul className="text-muted-foreground space-y-1 text-xs">
        {notes.map((line) => (
          <li key={line}>{line}</li>
        ))}
        {ready.extraColumns.length > 0 && (
          <li>
            Columns kept on each lead:{" "}
            {ready.extraColumns.map((label) => `“${label}”`).join(", ")}.
          </li>
        )}
      </ul>
    </div>
  );
}

/** One preview row. Extracted only to keep the table readable. */
function PreviewRow({ row }: { row: StudentImportRow }) {
  return (
    <tr
      className={cn(
        "border-border border-t",
        row.verdict === "invalid" && "border-l-danger border-l-2",
      )}
    >
      <td className={cn(cell, "text-muted-foreground tabular-nums")}>
        {row.rowNumber}
      </td>
      <td className={cell}>
        <span className="font-medium">{row.student_name || "—"}</span>
        <span className="text-muted-foreground block text-xs">
          {row.mobile ?? row.email ?? "no contact"}
        </span>
      </td>
      {/*
        ⚠ THE RESOLVED NAME, FALLING BACK TO "NOT ASSIGNED" — the client's
        section 4. When the two differ, the file's own spelling goes underneath:
        a rep checking a preview needs to see that "BBA Aviation" became
        nothing, or that it became "BBA (Aviation)" by an approximate match.
      */}
      <td className={cn(cell, "whitespace-nowrap")}>
        {row.program_name ?? (
          <span className="text-muted-foreground">Not Assigned</span>
        )}
        {row.program && row.program !== row.program_name && (
          <span className="text-muted-foreground block text-xs">
            file: {row.program}
          </span>
        )}
      </td>
      <td className={cn(cell, "whitespace-nowrap")}>
        {row.status_name}
        {row.status && row.status !== row.status_name && (
          <span className="text-muted-foreground block text-xs">
            file: {row.status}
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
        {row.verdict !== "valid" && row.reason && (
          <p className="text-muted-foreground mt-1 max-w-md text-xs">
            {row.reason}
          </p>
        )}
      </td>
    </tr>
  );
}
