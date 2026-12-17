"use client";

import { useMemo, useRef, useState } from "react";
import { FileSpreadsheetIcon, UploadIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { FormNotice } from "@/components/form-notice";
import {
  OptionSearchControls,
  identityText,
  useOptionSearch,
} from "@/components/leads/option-search-controls";
import {
  ColumnMappingTable,
  mappingProblems,
} from "@/components/leads/column-mapping-table";
import {
  appendLeadUpload,
  beginLeadUpload,
  cancelLeadUpload,
  commitLeadUpload,
} from "@/lib/lead-upload-actions";
import { saveLeadHeaderOverrides } from "@/lib/lead-header-actions";
import type { AdminState } from "@/lib/admin-form-state";
import {
  CLIENT_HEADINGS,
  MAX_UPLOAD_ROWS,
  TOO_MANY_ROWS_MESSAGE,
  UPLOAD_CHUNK_ROWS,
  parseLeadSheet,
  sliceLeadRows,
  type LeadField,
  type LeadRow,
  type ResolvedColumn,
} from "@/lib/validation/lead";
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
 * ⚠ IT DOES NOT, HOWEVER, SIDESTEP THE SERVER ACTION BODY LIMIT, which is what
 * this comment used to claim. Next's default limit for one Server Action body
 * is 1 MB and this repo does not raise it — and the limit applies to the body
 * whatever is in it, so posting the PARSED rows in one call hits the same wall
 * a 1–2 MB .xlsx would, just later: the nineteen-column shape reaches 1 MB at
 * roughly 2,200 rows. Past that the request answered HTTP 500 with "Body
 * exceeded 1 MB limit", the button did nothing, and `MAX_UPLOAD_ROWS` — then
 * 10,000 — never got to say a word.
 *
 * SO THE ROWS GO UP IN SLICES, AND THE ADMIN STILL PICKS ONE FILE. The loop in
 * `replaceAll()` below is the whole of the change on this side: open a batch,
 * post a slice at a time while a bar fills, then one small commit
 * that swaps the snapshot in a single transaction inside the database
 * (migration 0092). No manual splitting, and no raised body limit — which would
 * only have moved the failure onto the Worker's FIXED 128 MB of memory, where
 * it comes back as an OOM with no message.
 *
 * ⚠ PARSED ON THE MAIN THREAD, AND THAT IS A CSP REQUIREMENT, NOT A
 * PREFERENCE. `src/proxy.ts` sets neither `worker-src` nor `child-src`, so both
 * fall back to `default-src 'self'` and a blob-URL Web Worker cannot be
 * constructed at all. `readSheetGrid()`'s header records which parser packages
 * that ruled out and why. 480 rows parse in well under a frame budget's worth
 * of noticeable time; this is not work that needed a worker.
 *
 * ⚠ WHICH IS WHY `handleFile()` YIELDS BEFORE IT PARSES. At 100,000 rows that
 * main-thread parse is seconds, not a frame — and a `setStage()` immediately
 * followed by synchronous work in the same task paints nothing, so the admin
 * got a frozen tab with the old screen still on it and no way to tell a slow
 * parse from a dead one. One `setTimeout(…, 0)` between the two gives the
 * browser its chance to paint "Reading the spreadsheet…" first. It is the
 * cheapest honest fix available under the CSP above: the parse still blocks,
 * but it blocks with something on screen that says so.
 *
 * THE TWO STEPS ARE SEPARATE ON PURPOSE. Choosing a file only PARSES it and
 * shows what was found; nothing is written until the admin presses Replace.
 * That matters because Replace destroys the previous snapshot — so the admin
 * sees the row count, the source list, which sources are new and which they are
 * about to mask BEFORE anything is irreversible.
 *
 * ⚠ AND THE CONFIRM SCREEN NOW SHOWS WHERE EVERY COLUMN IS GOING, which is the
 * whole of migration 0096's reason for existing. 0095 printed the headings it
 * could not place — that made the next unknown spelling VISIBLE, and it is why
 * the client's "Program comes up empty after upload" could be diagnosed at all.
 * What it could not do was let the admin holding the file FIX it: the only
 * remedy was a developer adding an alias, which is a deploy per spelling. The
 * mapping table below is the fix, and the three layers behind it are:
 *
 *   1. a KEYWORD matcher, so "Mobile No" is suggested as the mobile rather than
 *      silently dropped (`suggestLeadField()` in validation/lead.ts);
 *   2. this TABLE, where every column of the file is a row with a dropdown, so
 *      nothing imports that is not on screen and nothing drops unseen;
 *   3. a REMEMBERED answer (`public.lead_header_overrides`, 0096), so a
 *      recurring export is mapped once rather than every month.
 *
 * ⚠ THE GRID IS KEPT NOW, IN A REF, AND IT USED TO BE THROWN AWAY. `handleFile`
 * parsed the grid and let it go, which was right when the mapping was fixed at
 * parse time. It is not right when the admin can change a column's field, because
 * the rows have to be REBUILT from the file against the new map — and the only
 * other way to get the grid back is to re-unzip and re-parse the whole workbook
 * on every dropdown change, which on a large file is seconds of frozen tab per
 * click. A ref rather than state because nothing renders from it; see
 * `gridRef` for what that costs in memory and why it is released on Replace.
 */

/** Stable empty list, so the search hook's memo survives a render with no file. */
const EMPTY_SOURCES: readonly string[] = [];

type Parsed = {
  rows: LeadRow[];
  sources: string[];
  skipped: number;
  /** Headings in that file that matched no column of ours. See `SheetParse`. */
  unrecognisedHeadings: string[];
  /**
   * Every column in the file with what it resolved to — the mapping table's
   * input, and the thing that makes "nothing imports invisibly" true.
   */
  columns: ResolvedColumn[];
  /** Rows identical to an earlier row in the same file. Counted, never removed. */
  duplicates: number;
  fileName: string;
};

type Stage =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; parsed: Parsed }
  | { status: "failed"; message: string };

/**
 * How far the staged upload has got — rows the browser has SENT, out of the
 * rows it parsed.
 *
 * ⚠ "SENT", NOT "WRITTEN", AND THE DIFFERENCE IS THE WHOLE HONESTY OF THIS
 * BAR. Nothing is in `public.leads` until the commit; every appended slice is
 * sitting in staging and would vanish on a cancel. So this counts what has gone
 * up, the receipt under it counts what landed, and the two are deliberately
 * different numbers from different sources — the one case where they could
 * disagree is a commit that writes fewer rows than were sent, which is exactly
 * the thing a progress bar must not be able to hide.
 */
type Progressing = { sent: number; total: number };

export function LeadsUploadForm({
  /** Sources already in the catalogue, so "new" can be shown before the write. */
  knownSources,
  /**
   * What an admin has already taught the importer about headings we do not
   * recognise by name (migration 0096), keyed as `normaliseHeader()` produces
   * them. A null value is a remembered "do not import".
   *
   * ⚠ A PROP, NOT A FETCH FROM INSIDE THE FORM, and the timing is the reason.
   * The overrides have to be known at PARSE time — `resolveLeadColumns()` uses
   * them to decide each column's field before a single row is built — so
   * fetching them on mount would race the admin choosing a file, and fetching
   * them in `handleFile` would put a round trip in front of the parse. The
   * manage page already loads the admin model; this rides along with it.
   *
   * ⚠ AND IT IS A PLAIN OBJECT, NOT A Map. A Map does not survive the
   * server-to-client boundary; it is turned into one here, once, by `overrides`
   * below. This is the OPPOSITE call from `maskedSources`, which was removed as
   * a prop because masking is a decision about THIS upload and seeding it from
   * stored state made it sticky. A header mapping is the reverse: it is a fact
   * about the export's spelling, which is exactly the kind of thing that SHOULD
   * persist, and it is shown on screen with a dropdown beside it every time.
   */
  savedOverrides,
}: {
  knownSources: string[];
  savedOverrides: Record<string, LeadField | null>;
}) {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  /*
   * ⚠ ALWAYS EMPTY, AND NEVER SEEDED FROM THE CURRENT SNAPSHOT. Masking is a
   * decision about THIS upload, not a setting that persists, so every upload
   * starts from nothing masked and the only way a row comes back hidden is a
   * tick the admin put there on this screen, this time.
   *
   * It used to mount from a `maskedSources` prop — the sources the LIVE
   * snapshot had masked — and `handleFile()` pruned rather than cleared, so a
   * source present in both files kept its tick. That made masking sticky: once
   * masked, every later upload silently re-masked it, and an admin who ticked
   * nothing still hid four hundred phone numbers. The list is scrolled and
   * capped, so the carried ticks were not necessarily even on screen.
   */
  const [masked, setMasked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<AdminState | null>(null);
  /*
   * ⚠ A PLAIN BOOLEAN RATHER THAN `useTransition`, AND THAT IS FOR THE BAR.
   * The upload is now a sequence of awaits with a `setProgress()` after each
   * one; inside a transition those updates are low priority and React is free
   * to coalesce them, so the bar would jump from 0 to done on a fast connection
   * and tell the admin nothing on a slow one — which is the only connection on
   * which it matters. Ordinary state renders each step. Nothing was lost:
   * `useTransition` was here for a pending flag, and this is that flag.
   */
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<Progressing | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  /**
   * The admin's chosen field per COLUMN INDEX. `null` is "don't import".
   *
   * ⚠ KEYED ON THE COLUMN INDEX, NOT ON THE HEADING, because two columns in one
   * file can carry the same heading (a merged cell leaves a copy behind) and
   * they are two separate decisions. The heading is what the OVERRIDE is stored
   * under, which is a different question asked at a different time.
   */
  const [mapping, setMapping] = useState<Map<number, LeadField | null>>(
    new Map(),
  );
  /**
   * Whether the mapping has been re-applied to the rows since it last changed.
   *
   * The rebuild is synchronous and can be seconds on a large file, so it gets
   * the same `setTimeout(…, 0)` courtesy `handleFile` gives the first parse —
   * and this is what puts something honest on screen while it blocks.
   */
  const [remapping, setRemapping] = useState(false);
  /** Set when the memory could not be written but the upload went ahead. */
  const [memoryWarning, setMemoryWarning] = useState<string | null>(null);

  /**
   * The parsed grid, kept so a mapping change can rebuild the rows.
   *
   * ⚠ A REF, NOT STATE: nothing renders from it, and putting a 200,000-row
   * array of string arrays into state would make every keystroke anywhere in
   * this component carry it through React's update path for no reason.
   *
   * ⚠ WHAT IT COSTS, MEASURED RATHER THAN GUESSED. While the confirm screen is
   * up, the file is in memory twice — once as the grid of raw cell text, once
   * as the parsed `LeadRow[]` on `stage.parsed`. On the client's real ~480-row
   * export that is tenths of a megabyte and not worth a sentence. At
   * `MAX_UPLOAD_ROWS` it is the dominant allocation in the tab, which is why it
   * is RELEASED the moment `replaceAll()` starts: by then the rows are final,
   * nothing can be re-mapped, and the upload itself needs the slices rather
   * than the grid. See the measurement in the commit message.
   *
   * The grid was already materialised here before this change — `handleFile`
   * built it, parsed it and dropped it — so this extends a lifetime rather than
   * adding an allocation.
   */
  const gridRef = useRef<string[][] | null>(null);

  const known = new Set(knownSources);

  /**
   * The saved overrides as the parser wants them.
   *
   * Memoised on the prop's identity so it is rebuilt when the server sends a
   * new set — after a save — and not on every render.
   */
  const overrides = useMemo(
    () => new Map(Object.entries(savedOverrides)),
    [savedOverrides],
  );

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
    setMemoryWarning(null);
    setStage({ status: "reading" });
    // A new file is a new source list, so last file's search term must not
    // narrow it — and a term that matches nothing in the new list would look
    // like an upload that found no sources.
    search.reset();

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      /*
       * The yield the header describes. `readSheetGrid()` and
       * `parseLeadSheet()` are both synchronous and together are seconds of
       * main thread on a 100,000-row file, so the "Reading the spreadsheet…"
       * line has to be given a frame to paint in before they start. `await`ing
       * the file's bytes above is not enough on its own: React flushes the
       * state update, but a paint is not guaranteed before more synchronous
       * work in the same task.
       */
      await new Promise((resolve) => setTimeout(resolve, 0));
      const grid = readSheetGrid(bytes);
      /*
       * ⚠ THE SAVED OVERRIDES GO IN HERE, AT THE PARSE, and that is the only
       * place they can go. `resolveLeadColumns()` needs them to decide each
       * column's field BEFORE a row is built — see validation/lead.ts:835,
       * which is the single point where a column index becomes a field key.
       */
      const parsed = parseLeadSheet(grid, overrides);

      if (!parsed.ok) {
        gridRef.current = null;
        setStage({ status: "failed", message: parsed.error });
        event.target.value = "";
        return;
      }

      /*
       * ⚠ THE ROW CAP IS ASKED HERE, AND IT HAS TO BE ASKED SOMEWHERE ON THIS
       * SIDE NOW. `leadUploadSchema` still enforces it on the single-request
       * path, but no single request on the staged path ever sees the whole
       * file — so without this an absurd spreadsheet would upload a slice at a
       * time until it met 0092's 2,000-slice backstop (`v_max_chunks` in
       * `lead_upload_append()`), which is set to stop abuse and says so in
       * those terms. Asked BEFORE the mask list renders, because
       * refusing a file after the admin has ticked twenty sources is a worse
       * screen than refusing it on the way in.
       */
      if (parsed.rows.length > MAX_UPLOAD_ROWS) {
        gridRef.current = null;
        setStage({ status: "failed", message: TOO_MANY_ROWS_MESSAGE });
        event.target.value = "";
        return;
      }

      /*
       * ⚠ KEPT FOR THE RE-MAP, AND ONLY ONCE THE FILE IS ACCEPTED. Set after
       * both refusals above so a rejected file does not leave its grid behind.
       */
      gridRef.current = grid;

      /*
       * ⚠ THE MAPPING STARTS AS WHAT THE PARSE RESOLVED, SUGGESTIONS INCLUDED.
       * A keyword match is PRE-FILLED but badged "Suggested" on the table, which
       * is the whole suggestion/auto-apply distinction: the admin sees the guess
       * and can change it, and it reaches no row until Replace reads this map.
       * Pre-filling is what makes the common case one glance rather than
       * thirteen dropdowns — a table that started empty would be a form, and an
       * admin faced with a form on every upload would stop reading it.
       */
      setMapping(
        new Map(parsed.columns.map((column) => [column.index, column.field])),
      );

      /*
       * ⚠ EVERY SOURCE STARTS UNMASKED, ON EVERY FILE. A new file is a new
       * decision, so this CLEARS rather than carries anything forward — the
       * previous file's ticks, and the live snapshot's, are both irrelevant to
       * what this upload should hide. A tick nobody set on this screen would
       * hide contact detail from the rep who needs it while looking, on screen,
       * exactly like a decision somebody made.
       */
      setMasked(new Set());

      setStage({
        status: "ready",
        parsed: {
          rows: parsed.rows,
          sources: parsed.sources,
          skipped: parsed.skipped,
          unrecognisedHeadings: parsed.unrecognisedHeadings,
          columns: parsed.columns,
          duplicates: parsed.duplicates,
          fileName: file.name,
        },
      });
    } catch (error) {
      gridRef.current = null;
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
    setProgress(null);
    setMapping(new Map());
    setMemoryWarning(null);
    gridRef.current = null;
    search.reset();
    if (fileInput.current) fileInput.current.value = "";
  }

  /**
   * One column re-mapped: record it, then rebuild the rows from the file.
   *
   * ⚠ THE REBUILD IS WHAT MAKES THE TABLE MEAN ANYTHING. Without it the counts
   * above the table — leads, sources, new sources, duplicates — would still
   * describe the ORIGINAL mapping while the dropdowns described a different
   * one, which is a screen that lies about an irreversible action. The source
   * list in particular has to move: re-map the SOU column and the whole "which
   * sources are new, which will be masked" section below is about different
   * values.
   *
   * ⚠ IT GOES THROUGH `parseLeadSheet()` AGAIN RATHER THAN PATCHING THE ROWS,
   * so there is exactly one implementation of "grid plus a field map becomes
   * rows". Patching would mean a second one, and the skipped-row and duplicate
   * counts would have to be re-derived by hand — the two numbers most likely to
   * drift and least likely to be noticed.
   *
   * The clash and required-field guards are NOT applied here: a half-finished
   * mapping is a normal intermediate state while somebody swaps two columns
   * over, and refusing to recount would freeze the screen mid-edit. The guard
   * lives on the Replace button, which is the only place it matters.
   */
  async function remap(index: number, field: LeadField | null) {
    const next = new Map(mapping);
    next.set(index, field);
    setMapping(next);

    const grid = gridRef.current;
    if (!grid || stage.status !== "ready") return;
    const parsedFrom = stage.parsed;

    setRemapping(true);
    // The same yield `handleFile` takes, and for the same reason: the rebuild
    // is synchronous and blocks, so "Recounting…" needs a frame to paint in.
    await new Promise((resolve) => setTimeout(resolve, 0));

    try {
      const reparsed = parseLeadSheet(grid, overrides, next);
      if (!reparsed.ok) {
        /*
         * ⚠ REPORTED, NOT APPLIED, AND THE FILE IS NOT THROWN AWAY. The only
         * way a re-map fails is the admin un-mapping a required column, which
         * `parseLeadSheet()` refuses with a sentence naming it — and the honest
         * response is to say so while leaving the table exactly as they left
         * it, so the fix is the dropdown they are already looking at. Clearing
         * the stage here would dump a 480-row file over one mis-click.
         */
        setResult({ error: reparsed.error, fieldErrors: {} });
        return;
      }

      setResult(null);
      setStage({
        status: "ready",
        parsed: {
          ...parsedFrom,
          rows: reparsed.rows,
          sources: reparsed.sources,
          skipped: reparsed.skipped,
          duplicates: reparsed.duplicates,
          /*
           * ⚠ `columns` IS NOT REFRESHED, deliberately. It carries how each
           * heading RESOLVED — matched, remembered, suggested — which is a fact
           * about the file and the stored overrides, not about what the admin
           * has since chosen. Overwriting it would make every row read "Matched"
           * the moment it was touched, and the "Changed" badge (which compares
           * the choice against this) would never appear again.
           */
        },
      });

      /*
       * A source that is no longer in the file cannot stay ticked for masking.
       * Pruning rather than clearing, because the admin's other ticks are still
       * about sources that are still there — this is a re-map, not a new file.
       */
      const present = new Set(reparsed.sources);
      setMasked((current) => {
        const kept = [...current].filter((source) => present.has(source));
        return kept.length === current.size ? current : new Set(kept);
      });
    } finally {
      setRemapping(false);
    }
  }

  /**
   * The irreversible step: stage every row, then swap the snapshot.
   *
   * ⚠ EVERY FILE TAKES THIS PATH, a 300-row one included. A size branch — one
   * call under 2,000 rows, slices above — would mean the route exercised in
   * development is not the route the client's real files take, which is the
   * precise asymmetry that leaves a bug living in the half nobody runs. Three
   * round trips instead of one for a small file is milliseconds.
   *
   * ⚠ THE APPENDS ARE SEQUENTIAL, AND THAT IS REQUIRED RATHER THAN CAUTIOUS.
   * `lead_upload_append()` numbers each slice `max(seq) + 1` under a UNIQUE
   * (batch_id, seq) constraint, so two in flight at once race for the same
   * number and one comes back 23505 — the constraint is doing its job, and the
   * upload would fail for a reason no admin could act on. Posting them in order
   * is also what makes the bar's count true at every point.
   *
   * ⚠ AND ANY FAILURE CANCELS THE BATCH. The previous snapshot is untouched
   * whatever happens here — nothing has been written to `public.leads` until
   * the commit — so the only thing a failure leaves behind is staged rows, and
   * cancelling takes them with it. `cancelLeadUpload()` never reports a problem
   * of its own, so the message the admin reads is always the one that actually
   * went wrong.
   */
  /**
   * Remember what the admin answered, so the next upload of this report needs
   * no mapping at all.
   *
   * ⚠ BEST-EFFORT, AND IT NEVER STOPS THE UPLOAD. The admin has a file to load
   * and a mapping they have just reviewed on screen; refusing the import
   * because a convenience table could not be written would trade the thing they
   * came for against the thing that saves them a click next month. A failure
   * sets a warning that renders beside the receipt and the upload proceeds.
   *
   * ⚠ EVERY NON-EXACT COLUMN IS SENT, INCLUDING THE ONES SET TO "DON'T IMPORT".
   * A remembered "no" is the half that stops the panel re-flagging "Lead Score"
   * on every upload for ever — which is how an admin learns to click past the
   * thing that exists to stop them. Exact aliases are skipped because
   * `resolveLeadColumns()` puts `LEAD_COLUMNS` ahead of a stored row anyway, so
   * a row for one could never change what imports; the action drops them too.
   *
   * ⚠ DEDUPED BY HEADING ON THE WAY OUT. The table has one row per COLUMN and
   * two columns can carry one heading, so without this the payload could hold
   * the same key twice and 0096's upsert would raise a 21000. The action and
   * the RPC both dedupe as well — three lines of the same defence, because the
   * failure is a save that fails for a reason no admin could act on.
   */
  async function rememberMapping(columns: readonly ResolvedColumn[]) {
    const choices = new Map<string, LeadField | null>();
    for (const column of columns) {
      if (column.source === "exact") continue;
      const chosen = mapping.get(column.index) ?? null;
      // Last row wins for a repeated heading, matching the action's own rule.
      choices.set(column.normalisedHeader, chosen);
    }
    if (choices.size === 0) return;

    const saved = await saveLeadHeaderOverrides(
      [...choices.entries()].map(([header, field]) => ({ header, field })),
    );
    if (!saved.ok) {
      setMemoryWarning(
        "The leads were uploaded, but we could not remember this column mapping — you may have to set it again next time.",
      );
    }
  }

  async function replaceAll(rows: LeadRow[], maskedNow: string[]) {
    setResult(null);
    setMemoryWarning(null);
    setSaving(true);
    setProgress({ sent: 0, total: rows.length });

    /*
     * ⚠ THE GRID GOES HERE. From this point the rows are final — the mapping
     * table is disabled for the rest of the upload — so the only thing holding
     * the file in memory twice is a re-map that can no longer happen. On a
     * 200,000-row file this is the single largest allocation in the tab.
     */
    gridRef.current = null;

    try {
      /*
       * BEFORE the upload, not after, so a commit that succeeds and then loses
       * its connection still leaves the mapping learned. It is awaited rather
       * than fired off, because an unawaited action in a page that is about to
       * do sixty round trips is a promise nobody is watching.
       */
      if (stage.status === "ready") await rememberMapping(stage.parsed.columns);

      const begun = await beginLeadUpload();
      if (!begun.ok || !begun.batchId) {
        setResult(begun);
        return;
      }
      const batchId = begun.batchId;

      /*
       * ⚠ SLICED BY MEASURED BYTES, NOT BY A ROW COUNT, and that was a real
       * correction rather than a refinement. A flat 1,500 rows a slice is 928 KB
       * once every one of the nineteen columns is populated — 7% under the 1 MB
       * body limit, which is the same bug at a higher threshold: fine on the
       * client's current sparse export, broken the first time a full file
       * arrived. `sliceLeadRows()` packs to `UPLOAD_CHUNK_BYTES` with the row
       * count as a backstop, so the guarantee holds on a file nobody has seen
       * yet. It is pure and `lead-parse.test.ts` drives pathological rows
       * through it.
       */
      let sent = 0;
      for (const slice of sliceLeadRows(rows)) {
        const appended = await appendLeadUpload(batchId, slice);
        if (!appended.ok) {
          await cancelLeadUpload(batchId);
          setResult(appended);
          return;
        }
        sent += slice.length;
        setProgress({ sent, total: rows.length });
      }

      const committed = await commitLeadUpload(batchId, maskedNow);
      if (!committed.ok) await cancelLeadUpload(batchId);
      setResult(committed);
    } catch {
      /*
       * A thrown action is a dropped connection or a Next-level refusal rather
       * than anything the RPC said, so there is no message of its own worth
       * showing — and the thrown value could be a stack-shaped string, which
       * must never reach a user, so it is not even bound. The batch is left to 0092's sweep: there is no
       * batch id in scope on every path through this catch, and an abandoned
       * one costs a few staged rows that the next upload clears.
       */
      setResult({
        error:
          "That upload did not finish. The previous list is unchanged — try again.",
        fieldErrors: {},
      });
    } finally {
      setSaving(false);
      setProgress(null);
    }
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
   * file — `handleFile()` empties it before each one — so there is no stale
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

  /**
   * What stops Replace: two columns on one field, or a required one un-mapped.
   *
   * ⚠ ASKED OF THE SAME FUNCTION THE TABLE ASKS, so the button and the rows the
   * admin is looking at cannot disagree about whether there is a problem. A
   * guard computed twice is a guard that eventually says "fix the clash" over a
   * table showing none.
   *
   * ⚠ AND IT IS THE ONE THING ON THIS SCREEN THAT DOES BLOCK. The module's rule
   * is that an upload is never refused over a column — see validation/lead.ts's
   * header — and this does not break it: an unrecognised column still imports
   * the file, as a column that is simply not imported. What is blocked is an
   * INCOHERENT mapping, which is not a property of the file at all but of an
   * edit the admin has half-finished, with both offending rows on screen and
   * the fix one dropdown away.
   */
  const problems = ready
    ? mappingProblems(stage.parsed.columns, mapping)
    : { duplicated: [], missingRequired: [] };
  const blocked =
    problems.duplicated.length > 0 || problems.missingRequired.length > 0;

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
          <p role="status" className="text-muted-foreground text-sm">
            Reading the spreadsheet… a large file can take a few seconds.
          </p>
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
                {/*
                  ⚠ COUNTED, NOT REMOVED. The snapshot mirrors the export, so
                  two identical rows are two leads; what was wrong was that
                  nothing said so, and an accidentally duplicated block inflated
                  every count on every screen with no way to tell that from real
                  volume. Beside "skipped" because it answers the same shape of
                  question about the same file.
                */}
                {stage.parsed.duplicates > 0 &&
                  ` · ${stage.parsed.duplicates} duplicate ${stage.parsed.duplicates === 1 ? "row" : "rows"}`}
              </p>
            </div>

            {/*
              ⚠ THE COLUMNS WE COULD NOT PLACE, ON THE LAST SCREEN BEFORE THE
              IRREVERSIBLE REPLACE. This is the fix for the whole CLASS of bug
              behind the client's "Program comes up empty after upload": a
              heading that matches no column of ours is skipped by
              `headerColumnsIn()`, and nothing downstream misses a field that is
              not in `REQUIRED_COLUMNS` — so a file headed "Program" rather than
              "Programs" imported cleanly, with that column blank in every row
              and no error anywhere. An alias can only ever be added for a
              spelling somebody has already been bitten by; this is what turns
              the next unknown spelling into something the admin holding the file
              can SEE and report, instead of a bug that surfaces weeks later as
              "a field comes up empty".

              ⚠ A WARNING, NOT A BLOCK. The Replace button below is untouched.
              The client's exports legitimately carry columns we have no use for,
              and this module's rule is that an upload is never refused over one
              — see `validation/lead.ts`'s header. So it informs and gets out of
              the way.

              `warning`, not `danger`: nothing is broken, and a red panel over a
              file that is about to import correctly would train an admin to
              click past it.
            */}
            {stage.parsed.unrecognisedHeadings.length > 0 && (
              <div className="bg-warning-subtle text-warning-subtle-foreground rounded-md px-3 py-2.5 text-sm">
                <p className="font-medium">
                  {stage.parsed.unrecognisedHeadings.length}{" "}
                  {stage.parsed.unrecognisedHeadings.length === 1
                    ? "column was"
                    : "columns were"}{" "}
                  not recognised by name
                </p>
                {/*
                  The headings VERBATIM, so they read the way the spreadsheet
                  reads — the admin is comparing this against the file open
                  beside them. Quoted individually rather than joined into one
                  string so a heading with a comma in it is still legible.
                */}
                <p className="mt-1 text-xs">
                  {stage.parsed.unrecognisedHeadings
                    .map((heading) => `“${heading}”`)
                    .join(", ")}
                </p>
                {/*
                  ⚠ "AND WILL IMPORT EMPTY" IS GONE, AND SO IS "SEND THE HEADING
                  TO YOUR DEVELOPER". Both were true in 0095 and neither is true
                  now: the table below gives every one of these columns a
                  resolved field and a dropdown, so an unrecognised heading is
                  something the admin settles in a click rather than a bug
                  report that waits for a deploy. What survives is the COUNT,
                  which is still worth saying — it is the difference between a
                  file that needs a glance and one that needs reading.
                */}
                <p className="mt-1.5 text-xs">
                  Check where each one is going in the table below, then change
                  anything that looks wrong. What you choose is remembered for
                  the next upload.
                </p>
              </div>
            )}

            {/*
              ⚠ WHERE EVERY COLUMN IS GOING — THE SCREEN THIS WHOLE CHANGE
              EXISTS FOR. Placed after the counts and before the mask list, so
              the reading order is "how much is in this file", then "where is it
              going", then "who should not see the contact detail", then the
              irreversible button. Every one of those is above the button, which
              is the rule the two-step design has followed since 0078.
            */}
            <div className="space-y-2">
              <p className="text-sm font-medium">Column mapping</p>
              <p className="text-muted-foreground text-xs">
                Every column in the file is listed. Nothing imports unless it is
                shown here with a field beside it.
              </p>
              <ColumnMappingTable
                columns={stage.parsed.columns}
                mapping={mapping}
                onChange={(index, field) => void remap(index, field)}
                disabled={saving || remapping}
              />
              {/*
                ⚠ THE RE-COUNT IS NARRATED, because it blocks. On a large file
                the rebuild is seconds of main thread, and a dropdown that
                appears to do nothing for four seconds is indistinguishable from
                a broken one — the same reasoning that put the yield in
                `handleFile`.
              */}
              {remapping && (
                <p role="status" className="text-muted-foreground text-xs">
                  Recounting the rows with the new mapping…
                </p>
              )}
              {problems.missingRequired.length > 0 && (
                <p
                  role="alert"
                  className="bg-danger-subtle text-danger-subtle-foreground rounded-md px-3 py-2 text-xs font-medium"
                >
                  {problems.missingRequired
                    .map((field) => `“${CLIENT_HEADINGS[field]}”`)
                    .join(" and ")}{" "}
                  {problems.missingRequired.length > 1 ? "are" : "is"} needed to
                  import a file at all. Map{" "}
                  {problems.missingRequired.length > 1 ? "those columns" : "that column"}{" "}
                  before replacing.
                </p>
              )}
              {problems.duplicated.length > 0 && (
                <p
                  role="alert"
                  className="bg-danger-subtle text-danger-subtle-foreground rounded-md px-3 py-2 text-xs font-medium"
                >
                  Two columns are mapped to{" "}
                  {problems.duplicated
                    .map((field) => `“${CLIENT_HEADINGS[field]}”`)
                    .join(" and ")}
                  . Set one of each pair to “Don’t import” before replacing.
                </p>
              )}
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
              {/*
                ⚠ FIXED HEIGHT, SCROLLED INTERNALLY — roughly ten of the 44px
                rows. Uncapped, a Meritto export's two dozen sources pushed the
                irreversible "Replace all leads" button off the bottom of the
                page, so the admin had to scroll past everything they were
                deciding to reach the thing that acts on it. The cap is purely
                visual: `masked` is keyed on the source NAME and `search.visible`
                is computed from the parsed list, so nothing here measures the
                DOM and a tick survives both scrolling and searching. The
                `max-h-*` + `overflow-y-auto` pair is the rep picker's own idiom
                (`rep-multi-select.tsx`).
              */}
              <ul
                id="leads-mask-list"
                className="border-border divide-border max-h-[28rem] divide-y overflow-y-auto rounded-md border"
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
              {/*
                ⚠ THE TOTAL, ALWAYS ON SCREEN — the one thing the list itself
                cannot say. It is capped and scrolled, so a tick ten rows down
                is a fact the admin cannot see; the warning above only fires
                while a SEARCH is hiding one. This states the whole decision in
                a sentence, including the common case of none, so "I ticked
                nothing" and "nothing is ticked" can be told apart before the
                irreversible button underneath.
              */}
              <p role="status" className="text-sm font-medium">
                {masked.size === 0
                  ? "No sources will be masked."
                  : `${masked.size} ${masked.size === 1 ? "source" : "sources"} will be masked.`}
              </p>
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
                disabled={saving || saved || blocked || remapping}
                onClick={() => void replaceAll(stage.parsed.rows, [...masked])}
              >
                <UploadIcon className="size-4" aria-hidden />
                {saving
                  ? "Replacing…"
                  : blocked
                    ? "Fix the column mapping above first"
                    : `Replace all leads with these ${stage.parsed.rows.length.toLocaleString("en-IN")}`}
              </Button>
              {/*
                ⚠ THE BAR EXISTS BECAUSE A LARGE UPLOAD IS NOW MINUTES OF
                ROUND TRIPS, NOT ONE REQUEST. With a single call there was
                nothing to report and "Replacing…" was the whole truth; a
                100,000-row file is ~67 of them, and a disabled button for two
                minutes is indistinguishable from the dead button this change
                exists to fix.

                It counts rows SENT, which is what the browser actually knows —
                see `Progressing`. The last slice landing is NOT the end: the
                commit is still to come and is the step that can take longest on
                a big file, so the line says "Finishing" at 100% rather than
                leaving a full bar sitting there looking stuck.
              */}
              {progress && (
                <div className="space-y-1.5" aria-live="polite">
                  <Progress
                    value={
                      progress.total > 0
                        ? Math.round((progress.sent / progress.total) * 100)
                        : 0
                    }
                    className="h-1.5"
                  />
                  <p className="text-muted-foreground text-xs">
                    {progress.sent >= progress.total
                      ? `Finishing — replacing the list with ${progress.total.toLocaleString("en-IN")} ${progress.total === 1 ? "lead" : "leads"}…`
                      : `Uploading… ${progress.sent.toLocaleString("en-IN")} / ${progress.total.toLocaleString("en-IN")} rows (${Math.round((progress.sent / progress.total) * 100)}%)`}
                  </p>
                </div>
              )}
              <p className="text-muted-foreground text-xs">
                Every lead currently in KUbeats is removed and these take their
                place. Sources and their rep mapping are kept.
                {stage.parsed.rows.length > UPLOAD_CHUNK_ROWS &&
                  " A file this size is sent in parts and replaces the list in one step at the end, so nothing changes until it has all arrived."}
              </p>
            </div>
          </div>
        )}

        {result?.error && <FormNotice message={result.error} fieldErrors={result.fieldErrors} />}
        {/*
          ⚠ BESIDE THE RECEIPT, NOT INSTEAD OF IT. The memory is best-effort:
          the leads DID land, and saying so is the more important half. This is
          `warning` rather than `danger` because nothing is broken — the admin
          simply has one more mapping to do next month, which is where the
          feature started.
        */}
        {memoryWarning && (
          <p
            role="status"
            className="bg-warning-subtle text-warning-subtle-foreground rounded-md px-3 py-2 text-sm"
          >
            {memoryWarning}
          </p>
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
