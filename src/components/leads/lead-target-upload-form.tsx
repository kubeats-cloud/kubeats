"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  FileSpreadsheetIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableFrame } from "@/components/ui/table-frame";
import { FormNotice } from "@/components/form-notice";
import { saveLeadProgramTargets } from "@/lib/lead-target-actions";
import type { AdminState } from "@/lib/admin-form-state";
import { draftFrom, toSaveRows } from "@/lib/lead-target-form";
import {
  noTargetSheetMessage,
  parseTargetSheet,
  sheetIsTargetSheet,
  type TargetProgramTotal,
} from "@/lib/validation/lead-target";
import { readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";

/**
 * The channel x programme target sheet.
 *
 * ⚠ EVERY INVARIANT OF `leads-upload-form.tsx`, FOR THE SAME REASONS, and they
 * are worth restating because this is the second importer and the first one's
 * header is where the arguments live:
 *
 *   - THE FILE NEVER LEAVES THE BROWSER. It is parsed here and only the parsed
 *     totals are posted. Nothing is stored, so there is no bucket, no path
 *     convention and no retention question — and Next's default 1 MB Server
 *     Action body limit, which this repo does not raise, is never near: eleven
 *     programmes is a few hundred bytes of JSON where the .xlsx is megabytes.
 *   - PARSED ON THE MAIN THREAD, WHICH IS A CSP REQUIREMENT. `src/proxy.ts`
 *     sets neither `worker-src` nor `child-src`, so both fall back to
 *     `default-src 'self'` and a blob-URL Web Worker cannot be constructed at
 *     all. A forty-row matrix is not work that needed one.
 *   - RE-VALIDATED SERVER-SIDE. `saveLeadProgramTargets()` runs the same schema
 *     again and `save_lead_program_targets()` re-checks every number in SQL,
 *     because a browser is not a boundary.
 *
 * ⚠ AND ONE INVARIANT THAT IS THIS SHEET'S ALONE: IT CARRIES NO REP AND NO
 * YEAR. The leads export identifies its own rows; this file is a grid of
 * numbers whose owner is in its filename at best. Both therefore come from the
 * controls above, and `toSaveRows()` is what refuses a save without them — the
 * same function the hand-typed table saves through, so there is one gate rather
 * than one per entry point.
 *
 * NOTHING IS WRITTEN UNTIL THE ADMIN CONFIRMS, which is the two-step
 * `leads-upload-form.tsx` insists on. The stakes are different and still real:
 * this save does not destroy a snapshot, but it DOES overwrite whatever this rep
 * already had for this year, and the preview is where an admin sees that the
 * forty-one channel rows collapsed to eleven programmes deliberately rather
 * than thirty rows going missing.
 */

type Parsed = {
  programs: TargetProgramTotal[];
  channelsCollapsed: number;
  programCount: number;
  skipped: number;
  fileName: string;
};

type Stage =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; parsed: Parsed }
  | { status: "failed"; message: string };

const norm = (value: string) => value.trim().toLowerCase();

export function LeadTargetUploadForm({
  repId,
  repName,
  year,
  stored,
  leadPrograms,
}: {
  /** "" when no rep is chosen — `toSaveRows()` is what refuses that. */
  repId: string;
  repName: string;
  year: string;
  /** What is stored for this rep and year, so the preview can show the change. */
  stored: TargetProgramTotal[];
  /** Programme spellings the current leads snapshot uses, for the match flag. */
  leadPrograms: string[];
}) {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  const [refusal, setRefusal] = useState<string | null>(null);
  const [result, setResult] = useState<AdminState | null>(null);
  const [saving, startSaving] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  const storedByProgram = new Map(
    stored.map((entry) => [norm(entry.program), entry]),
  );
  const leadProgramKeys = new Set(leadPrograms.map(norm));

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    setRefusal(null);
    setResult(null);
    setStage({ status: "reading" });

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      /*
       * ⚠ THE SHEET PICKER AND ITS MESSAGE ARE BOTH PASSED. `readSheetGrid()`
       * defaults to the LEADS pair, so calling it bare here would hunt for a
       * leads header in a target workbook, find none, and refuse the file with
       * a message about SOU columns — which is both wrong and unactionable. The
       * client's real exports put the wanted tab second, so choosing a tab by
       * its shape rather than by its position is not optional.
       */
      const grid = readSheetGrid(bytes, sheetIsTargetSheet, noTargetSheetMessage);
      const parsed = parseTargetSheet(grid);

      if (!parsed.ok) {
        setStage({ status: "failed", message: parsed.error });
        event.target.value = "";
        return;
      }

      setStage({
        status: "ready",
        parsed: {
          programs: parsed.programs,
          channelsCollapsed: parsed.channelsCollapsed,
          programCount: parsed.programCount,
          skipped: parsed.skipped,
          fileName: file.name,
        },
      });
    } catch (error) {
      // `XlsxReadError` already carries a sentence written for an admin;
      // anything else is a surprise and must not surface its message, which
      // could be a stack-shaped string.
      setStage({
        status: "failed",
        message:
          error instanceof XlsxReadError
            ? error.message
            : "That file could not be read. Open it in Excel, save it as .xlsx and try once more.",
      });
      event.target.value = "";
    }
  }

  function startAgain() {
    setStage({ status: "idle" });
    setRefusal(null);
    setResult(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  function saveParsed(programs: TargetProgramTotal[]) {
    /*
     * THE PARSER'S TOTALS BECOME DRAFT ROWS AND GO THROUGH THE TABLE'S OWN
     * GATE. That is the whole of the "one save path" rule in
     * `lead-target-form.ts`: the rep, the year, the duplicate check and the
     * schema are applied identically whether a human typed the numbers or a
     * spreadsheet did.
     */
    const prepared = toSaveRows(draftFrom(programs), repId, year);
    if (!prepared.ok) {
      setRefusal(prepared.error);
      setResult(null);
      return;
    }
    setRefusal(null);
    startSaving(async () => {
      const saved = await saveLeadProgramTargets(prepared.rows);
      setResult(saved);
      // Reload the table above from the database, so what the admin reads back
      // is what landed rather than what we posted.
      if (saved.ok) router.refresh();
    });
  }

  const ready = stage.status === "ready";
  const saved = Boolean(result?.ok);

  /** Programmes in the sheet that no lead in the current snapshot is under. */
  const unmatched = ready
    ? stage.parsed.programs.filter(
        (entry) => !leadProgramKeys.has(norm(entry.program)),
      )
    : [];

  /** Stored programmes the sheet says nothing about, so the save leaves them. */
  const untouched = ready
    ? stored.filter(
        (entry) =>
          !stage.parsed.programs.some(
            (parsed) => norm(parsed.program) === norm(entry.program),
          ),
      )
    : [];

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="space-y-2">
          <Label htmlFor="target-file">Targets sheet (.xlsx)</Label>
          <Input
            id="target-file"
            ref={fileInput}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="h-11 py-2"
            onChange={handleFile}
            disabled={saving}
            aria-describedby="target-file-hint"
          />
          <p id="target-file-hint" className="text-muted-foreground text-xs">
            The targets tab is found by its shape — a row of programme names,
            each merged across two columns, over a row of Forms and Admission
            headings — whichever tab it&rsquo;s on. Channels are summed into one
            total per programme. The file itself is never uploaded or stored.
          </p>
        </div>

        {stage.status === "reading" && (
          <p className="text-muted-foreground text-sm">Reading the spreadsheet…</p>
        )}
        {stage.status === "failed" && <FormNotice message={stage.message} />}

        {ready && (
          <div className="space-y-4">
            <div className="bg-secondary space-y-1 rounded-md px-3 py-2.5 text-sm">
              <p className="font-medium">
                {stage.parsed.channelsCollapsed}{" "}
                {stage.parsed.channelsCollapsed === 1 ? "channel" : "channels"}{" "}
                &rarr; {stage.parsed.programCount}{" "}
                {stage.parsed.programCount === 1 ? "programme" : "programmes"}
              </p>
              <p className="text-muted-foreground text-xs">
                From {stage.parsed.fileName}
                {stage.parsed.skipped > 0 &&
                  ` · ${stage.parsed.skipped} empty ${stage.parsed.skipped === 1 ? "row" : "rows"} skipped`}
              </p>
            </div>

            <TableFrame tone="secondary">
              <table className="w-full text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 text-left font-medium">
                      Programme
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">
                      Form target
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">
                      Admission target
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-left font-medium">
                      Stored now
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stage.parsed.programs.map((entry) => {
                    const current = storedByProgram.get(norm(entry.program));
                    return (
                      <tr key={entry.program} className="border-border border-t">
                        <td className="px-3 py-2.5">
                          <span className="font-medium">{entry.program}</span>
                          {!leadProgramKeys.has(norm(entry.program)) && (
                            <Badge variant="warning" className="ml-2">
                              No leads
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {entry.form_target.toLocaleString("en-IN")}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {entry.admission_target.toLocaleString("en-IN")}
                        </td>
                        <td className="text-muted-foreground px-3 py-2.5 text-xs tabular-nums">
                          {current
                            ? `${current.form_target} / ${current.admission_target} — will be overwritten`
                            : "nothing yet"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableFrame>

            {/*
              ⚠ THE MISSPELLING SIGNAL, SHOWN BEFORE THE WRITE RATHER THAN AFTER.
              A target's programme is matched to `leads.programs` by
              `lower(btrim(...))` equality and by nothing else — there is no
              catalogue either side can reference (0084's header) — so a sheet
              saying "Btech" against an export saying "B.Tech" stores perfectly
              and reports zero achievement for ever. This is the one moment the
              admin is holding both halves and can still fix it.
            */}
            {unmatched.length > 0 && (
              <div
                role="status"
                className="bg-warning-subtle text-warning-subtle-foreground flex items-start gap-2.5 rounded-md px-3 py-2.5 text-sm"
              >
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>
                  {unmatched.length === 1
                    ? `No lead in the current snapshot is under “${unmatched[0].program}”.`
                    : `${unmatched.length} of these programmes match no lead in the current snapshot: ${unmatched
                        .map((entry) => `“${entry.program}”`)
                        .join(", ")}.`}{" "}
                  Achievement is matched on the programme name, so a spelling
                  that differs from the export will report zero for ever. Either
                  spelling may be the right one — this is worth a look, not
                  necessarily a change.
                </p>
              </div>
            )}

            {untouched.length > 0 && (
              <p className="text-muted-foreground text-xs">
                {untouched.length}{" "}
                {untouched.length === 1 ? "programme" : "programmes"} already
                stored for {repName} {untouched.length === 1 ? "is" : "are"} not
                in this sheet and will be left exactly as{" "}
                {untouched.length === 1 ? "it is" : "they are"}:{" "}
                {untouched.map((entry) => entry.program).join(", ")}.
              </p>
            )}

            <div className="space-y-2">
              <Button
                type="button"
                className="h-11 w-full"
                disabled={saving || saved}
                onClick={() => saveParsed(stage.parsed.programs)}
              >
                <UploadIcon className="size-4" aria-hidden />
                {saving
                  ? "Saving…"
                  : `Save these ${stage.parsed.programCount} ${stage.parsed.programCount === 1 ? "target" : "targets"} for ${repName}, ${year}`}
              </Button>
              <p className="text-muted-foreground text-xs">
                Nothing is written until you press Save. The save updates this
                rep&rsquo;s {year} targets and touches no other rep and no other
                year.
              </p>
            </div>
          </div>
        )}

        {refusal && <FormNotice message={refusal} />}
        {result?.error && (
          <FormNotice message={result.error} fieldErrors={result.fieldErrors} />
        )}
        {saved && result?.message && (
          <div className="bg-success-subtle text-success-subtle-foreground space-y-2 rounded-md px-3 py-2 text-sm">
            <p role="status">{result.message}</p>
            <Button
              type="button"
              variant="outline"
              className="h-9"
              onClick={startAgain}
            >
              <FileSpreadsheetIcon className="size-4" aria-hidden />
              Upload another
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
