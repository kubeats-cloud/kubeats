"use client";

import { useRef, useState, useTransition } from "react";
import { FileSpreadsheetIcon, UploadIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormNotice } from "@/components/form-notice";
import {
  OptionSearchControls,
  identityText,
  useOptionSearch,
} from "@/components/leads/option-search-controls";
import { replaceLeads } from "@/lib/lead-actions";
import type { AdminState } from "@/lib/admin-form-state";
import { parseLeadSheet, type LeadRow } from "@/lib/validation/lead";
import { readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";

/**
 * Uploading a Meritto export.
 *
 * ⚠ THE FILE NEVER LEAVES THE BROWSER. This inverts the materials upload
 * deliberately. There, the FILE goes straight to storage and the action records
 * a row describing it; here the file is PARSED in the browser and only the rows
 * are posted — nothing is ever stored, so there is no bucket, no path
 * convention, no retention question and no raw spreadsheet full of four hundred
 * and eighty phone numbers sitting in object storage waiting to be forgotten
 * about. The client's requirement is a snapshot with no history; keeping the
 * source file would be history.
 *
 * It also sidesteps the limit a server-action upload would hit. Next's default
 * Server Action body limit is 1 MB and this repo does not raise it; a 1–2 MB
 * .xlsx would be refused outright. The parsed rows are eleven short strings
 * each, which for the client's file is a few hundred kilobytes of JSON.
 *
 * ⚠ PARSED ON THE MAIN THREAD, AND THAT IS A CSP REQUIREMENT, NOT A
 * PREFERENCE. `src/proxy.ts` sets neither `worker-src` nor `child-src`, so both
 * fall back to `default-src 'self'` and a blob-URL Web Worker cannot be
 * constructed at all. `readSheetGrid()`'s header records which parser packages
 * that ruled out and why. 480 rows parse in well under a frame budget's worth
 * of noticeable time; this is not work that needed a worker.
 *
 * THE TWO STEPS ARE SEPARATE ON PURPOSE. Choosing a file only PARSES it and
 * shows what was found; nothing is written until the admin presses Replace.
 * That matters because Replace destroys the previous snapshot — so the admin
 * sees the row count, the source list, which sources are new and which they are
 * about to mask BEFORE anything is irreversible.
 */

/** Stable empty list, so the search hook's memo survives a render with no file. */
const EMPTY_SOURCES: readonly string[] = [];

type Parsed = {
  rows: LeadRow[];
  sources: string[];
  skipped: number;
  fileName: string;
};

type Stage =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; parsed: Parsed }
  | { status: "failed"; message: string };

export function LeadsUploadForm({
  /** Sources already in the catalogue, so "new" can be shown before the write. */
  knownSources,
  /** Which sources are masked in the CURRENT snapshot — the ticks mount from it. */
  maskedSources,
}: {
  knownSources: string[];
  maskedSources: string[];
}) {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  const [masked, setMasked] = useState<Set<string>>(new Set(maskedSources));
  const [result, setResult] = useState<AdminState | null>(null);
  const [saving, startSaving] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  const known = new Set(knownSources);

  /*
   * ⚠ READ BEFORE THE HOOK BELOW, AND THEREFORE BEFORE THE `ready` GUARD. The
   * mask list only renders once a file has parsed, but `useOptionSearch()` is a
   * hook and cannot be called conditionally — so the parsed sources are pulled
   * out here and the empty case passes an empty list. `EMPTY_SOURCES` is a
   * module constant rather than a fresh `[]` so the hook's memo is not
   * invalidated on every render while no file is loaded.
   *
   * The array inside a `ready` stage is the one `setStage()` stored, so its
   * identity is stable for as long as that file is loaded — which is what makes
   * the filter below recompute on a keystroke and on nothing else.
   */
  const sources = stage.status === "ready" ? stage.parsed.sources : EMPTY_SOURCES;
  const search = useOptionSearch(sources, identityText);

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    setResult(null);
    setStage({ status: "reading" });
    // A new file is a new source list, so last file's search term must not
    // narrow it — and a term that matches nothing in the new list would look
    // like an upload that found no sources.
    search.reset();

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const grid = readSheetGrid(bytes);
      const parsed = parseLeadSheet(grid);

      if (!parsed.ok) {
        setStage({ status: "failed", message: parsed.error });
        event.target.value = "";
        return;
      }

      /*
       * The ticks are carried over from the current snapshot for the sources
       * that are still present, and a NEW source starts UNMASKED.
       *
       * Deliberately that way round rather than defaulting new sources to
       * masked: masking is the admin's explicit decision about one source, and a
       * tick nobody set would hide contact detail from the rep who needs it
       * while looking, on screen, exactly like a decision somebody made.
       */
      setMasked((current) => {
        const next = new Set<string>();
        for (const source of parsed.sources) {
          if (current.has(source)) next.add(source);
        }
        return next;
      });

      setStage({
        status: "ready",
        parsed: {
          rows: parsed.rows,
          sources: parsed.sources,
          skipped: parsed.skipped,
          fileName: file.name,
        },
      });
    } catch (error) {
      // XlsxReadError already carries a sentence written for an admin; anything
      // else is a surprise and must not surface its message, which could be a
      // stack-shaped string.
      setStage({
        status: "failed",
        message:
          error instanceof XlsxReadError
            ? error.message
            : "That file could not be read. Export it again from Meritto as Excel and try once more.",
      });
      event.target.value = "";
    }
  }

  function startAgain() {
    setStage({ status: "idle" });
    setResult(null);
    search.reset();
    if (fileInput.current) fileInput.current.value = "";
  }

  /*
   * ⚠ MASK ALL MEANS "THE SOURCES ON SCREEN", AND IT ADDS RATHER THAN REPLACES —
   * the same rule, for the same reason, as the rep picker's Select all. With no
   * search typed `search.visible` is every source, so the plain reading holds;
   * with "goog" typed it is the Google rows, which is the only honest meaning of
   * "all" when the reader can see two of twenty-three.
   */
  const maskAllVisible = () =>
    setMasked((current) => new Set([...current, ...search.visible]));

  /*
   * ⚠ AND UNMASK ALL CLEARS THE LOT, HIDDEN TICKS INCLUDED. The asymmetry is
   * deliberate and it is the safe direction on this screen: the dangerous
   * mistake here is a source left masked by accident (a rep cannot see a phone
   * number and nobody knows why), not one left unmasked, and "Deselect all"
   * sparing ticks the reader cannot see would be exactly that mistake. The line
   * under the list says so when a search is hiding any of them.
   */
  const unmaskAll = () => setMasked(new Set());

  const everyVisibleMasked =
    search.visible.length > 0 &&
    search.visible.every((source) => masked.has(source));

  /**
   * Ticked, but filtered out of view — what the warning under the list counts.
   *
   * Read off `masked` rather than off `sources`, so it is the number of TICKS
   * the reader cannot see. `masked` only ever holds sources from the current
   * file — `handleFile()` prunes it to the parsed list — so there is no stale
   * tick from a previous upload to inflate it.
   */
  const visibleSources = new Set(search.visible);
  const hiddenMaskedCount = [...masked].filter(
    (source) => !visibleSources.has(source),
  ).length;

  const ready = stage.status === "ready";
  const newSources = ready
    ? stage.parsed.sources.filter((source) => !known.has(source))
    : [];
  const saved = Boolean(result?.ok);

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="space-y-2">
          <Label htmlFor="leads-file">Meritto export (.xlsx)</Label>
          <Input
            id="leads-file"
            ref={fileInput}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="h-11 py-2"
            onChange={handleFile}
            disabled={saving}
            aria-describedby="leads-file-hint"
          />
          <p id="leads-file-hint" className="text-muted-foreground text-xs">
            The leads sheet is found by its column headings, whichever tab it&rsquo;s on. The file itself is never uploaded or stored — only the rows are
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
                {stage.parsed.rows.length.toLocaleString("en-IN")}{" "}
                {stage.parsed.rows.length === 1 ? "lead" : "leads"} ·{" "}
                {stage.parsed.sources.length}{" "}
                {stage.parsed.sources.length === 1 ? "source" : "sources"}
                {newSources.length > 0 && ` · ${newSources.length} new`}
              </p>
              <p className="text-muted-foreground text-xs">
                From {stage.parsed.fileName}
                {stage.parsed.skipped > 0 &&
                  ` · ${stage.parsed.skipped} empty ${stage.parsed.skipped === 1 ? "row" : "rows"} skipped`}
              </p>
            </div>

            {/*
              The per-source mask, decided HERE rather than on the mapping
              table below, because the tick belongs to THIS UPLOAD: the admin
              is answering "does this batch of leads get its contact detail
              hidden", and the answer is stored on the snapshot's rows rather
              than on the persistent source. The mapping panel shows what the
              CURRENT snapshot ended up with; this sets what the next one will.
            */}
            <div className="space-y-2">
              <p className="text-sm font-medium">Hide contact detail for</p>
              <p className="text-muted-foreground text-xs">
                A ticked source&rsquo;s leads reach its reps with the phone and
                email withheld. The rest of the row is unchanged.
              </p>
              {/*
                ⚠ THE SEARCH AND THE TWO BUTTONS ARE SHARED WITH THE REP PICKER
                (`option-search-controls.tsx`), AND THIS LIST STAYS INLINE. A
                popover would be the wrong shape here for the reason the two
                steps are separate at all: this is the last screen before an
                irreversible Replace, so what the admin is about to hide has to
                be readable WITHOUT opening anything. The shared piece is the
                header strip and the "which options am I looking at" question —
                not the shell around it.

                Below eight sources none of the three controls render, which is
                the same threshold `filter-multi-select.tsx` uses and is imported
                from the same constant.
              */}
              {search.searchable && (
                <OptionSearchControls
                  label="sources"
                  listId="leads-mask-list"
                  query={search.query}
                  setQuery={search.setQuery}
                  onSelectAll={maskAllVisible}
                  onDeselectAll={unmaskAll}
                  selectAllDisabled={everyVisibleMasked}
                  deselectAllDisabled={masked.size === 0}
                  disabled={saving}
                />
              )}
              <ul
                id="leads-mask-list"
                className="border-border divide-border divide-y rounded-md border"
              >
                {search.visible.map((source) => (
                  <li key={source}>
                    <label className="hover:bg-accent flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm">
                      <Checkbox
                        checked={masked.has(source)}
                        disabled={saving}
                        onCheckedChange={(checked) => {
                          setMasked((current) => {
                            const next = new Set(current);
                            if (checked === true) next.add(source);
                            else next.delete(source);
                            return next;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate">{source}</span>
                      {/*
                        ⚠ THE "New" BADGE SURVIVES THE SEARCH UNCHANGED. It is
                        read from `known`, which is the CATALOGUE the server sent
                        — not from anything the search touches — so a filtered
                        row is still marked new. A badge computed from the
                        visible list would have quietly stopped appearing the
                        moment somebody typed.
                      */}
                      {!known.has(source) && (
                        <Badge variant="warning">New</Badge>
                      )}
                    </label>
                  </li>
                ))}
                {search.visible.length === 0 && (
                  <li className="text-muted-foreground px-3 py-6 text-center text-sm">
                    No source matches that.
                  </li>
                )}
              </ul>
              {/*
                ⚠ WHAT IS TICKED OUT OF SIGHT IS SAID OUT LOUD, because this
                list is one button away from an irreversible write and the ticks
                are what decide whether four hundred phone numbers reach a rep.
                A search that hides a masked source would otherwise make the
                Replace button's own count the only honest thing on screen.
              */}
              {search.searching && hiddenMaskedCount > 0 && (
                <p role="status" className="text-muted-foreground text-xs">
                  {hiddenMaskedCount}{" "}
                  {hiddenMaskedCount === 1 ? "ticked source is" : "ticked sources are"}{" "}
                  hidden by the search and will still be masked.
                </p>
              )}
            </div>

            {/*
              ⚠ THE WORD "REPLACE" IS DOING WORK. This is not an "add leads"
              button: it deletes every lead currently in the system and puts
              these in their place, which is the client's requirement and is
              not reversible from the app. The sentence under it says so
              plainly, because a count on screen is not a warning.
            */}
            <div className="space-y-2">
              <Button
                type="button"
                className="h-11 w-full"
                disabled={saving || saved}
                onClick={() =>
                  startSaving(async () => {
                    setResult(
                      await replaceLeads(stage.parsed.rows, [...masked]),
                    );
                  })
                }
              >
                <UploadIcon className="size-4" aria-hidden />
                {saving
                  ? "Replacing…"
                  : `Replace all leads with these ${stage.parsed.rows.length.toLocaleString("en-IN")}`}
              </Button>
              <p className="text-muted-foreground text-xs">
                Every lead currently in KUbeats is removed and these take their
                place. Sources and their rep mapping are kept.
              </p>
            </div>
          </div>
        )}

        {result?.error && <FormNotice message={result.error} fieldErrors={result.fieldErrors} />}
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
