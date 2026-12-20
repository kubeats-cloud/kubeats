"use client";

import { useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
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
  beginLeadUpload,
  cancelLeadUpload,
  commitLeadUpload,
} from "@/lib/lead-upload-actions";
import {
  countStagedSlicesDirect,
  stageSliceDirect,
} from "@/lib/lead-upload-direct";
import { createClient } from "@/lib/supabase/client";
import type { AdminState } from "@/lib/admin-form-state";
import {
  APPEND_YIELD_MS,
  stageWithRetry,
  type StageOutcome,
} from "@/lib/lead-upload-retry";
import {
  MAX_UPLOAD_ROWS,
  TOO_MANY_ROWS_MESSAGE,
  UPLOAD_CHUNK_ROWS,
  parseLeadSheet,
  sliceBytes,
  sliceLeadRows,
  stagedBatchIsComplete,
  type LeadRow,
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
 * `replaceAll()` below is the whole of it on this side: open a batch, stage a
 * slice at a time while a bar fills, then one small commit that swaps the
 * snapshot in a single transaction inside the database (migration 0092). No
 * manual splitting, and no raised body limit.
 *
 * ⚠ AND THE SLICES NO LONGER GO THROUGH THE SERVER AT ALL, WHICH IS THE LAST
 * CHANGE THIS PARAGRAPH WILL NEED. Slicing alone was not enough, because the
 * two ways it could fail pull in opposite directions:
 *
 *   500 KB a slice (~95 requests) exhausted the Cloudflare Worker isolate's
 *   FIXED 128 MB — a buffered body, decoded into ~862 row objects, cloned again
 *   by the server's re-validation, re-serialised for PostgREST — and the upload
 *   stopped after eight or nine appends, every time.
 *
 *   128 KB a slice (~322 requests) fixed the memory and met the edge: from
 *   about part 220 every POST came back HTTP **403**, which is Cloudflare
 *   refusing a burst of rapid requests at one endpoint. Migration 0101's retry
 *   was already live and could not help — all five attempts met the same 403.
 *
 * No chunk size satisfies both, so the rows stop travelling through our own
 * Worker: `stageOneSlice()` inserts each slice STRAIGHT INTO
 * `public.lead_upload_chunks` with the browser's Supabase client, under the
 * signed-in admin's session and 0092 §2's RLS policy. Begin, commit and cancel
 * stay server actions, because each is one tiny request per upload and the
 * commit is the irreversible swap. `lead-upload-direct.ts` holds the insert and
 * the argument for why it is no weaker than the action it replaces.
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
 */

/** Stable empty list, so the search hook's memo survives a render with no file. */
const EMPTY_SOURCES: readonly string[] = [];

/**
 * A pause, and the one place in this file that uses one.
 *
 * The RETRY's backoff is `lead-upload-retry.ts`'s own and uses its own clock;
 * this is only `APPEND_YIELD_MS` between appends. See that module for why the
 * retry's sleep is an injected hole and this one is not: nothing here needs to
 * be asserted, it just has to happen.
 */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * How many slices the batch is holding, or null if that could not be
 * established.
 *
 * ⚠ NULL AND ZERO MUST NOT BE CONFLATED, which is the whole reason this wrapper
 * exists. It is read once per upload — see the completeness check in
 * `replaceAll()` — and "the batch holds nothing" and "we could not ask" lead to
 * different decisions there: the first is a batch that lost every slice and must
 * not be committed, the second is a failed HEAD request that says nothing about
 * what is staged.
 *
 * ⚠ IT ASKS SUPABASE DIRECTLY NOW, like the inserts above it. The read was
 * always one `select count` over `lead_upload_chunks` and never needed to be an
 * RPC; `lead_upload_chunks_select` (0092 §2) is `is_admin()` AND
 * `admin = auth.uid()` on the parent batch, so from a browser it can see
 * nothing but the caller's own open batch. Routing it through a server action
 * only added a Worker round trip to a question Postgres was already answering.
 */
async function stagedSliceCount(
  supabase: SupabaseClient,
  batchId: string,
): Promise<number | null> {
  try {
    return await countStagedSlicesDirect(supabase, batchId);
  } catch (error) {
    console.error(`[leads:upload] could not read staged count for ${batchId}`, error);
    return null;
  }
}

/**
 * Post one slice, with the retry policy and the logging label.
 *
 * ⚠ THE SLICE GOES STRAIGHT TO SUPABASE, NOT THROUGH A SERVER ACTION, AND THAT
 * IS THE CHANGE THIS WHOLE PASS EXISTS FOR. Two walls were hit in turn and
 * neither is a chunk size that can be tuned around: 500 KB slices exhausted the
 * Cloudflare Worker isolate's fixed 128 MB at append eight or nine, and the
 * 128 KB slices that fixed that turned the upload into ~322 rapid POSTs at one
 * Next endpoint, which the edge began answering with HTTP **403** from about
 * part 220 — every attempt, which is why migration 0101's retry could not save
 * it. `stageSliceDirect()` inserts into `lead_upload_chunks` with the admin's
 * own session, so there is no body limit, no isolate and no burst at our own
 * endpoint. See `lead-upload-direct.ts` for why that is no weaker: the policy
 * doing the refusing is the same policy, asked by Postgres, on every row.
 *
 * ⚠ THE RETRY POLICY DID NOT MOVE AND DID NOT CHANGE. `stageWithRetry()` still
 * owns it, still takes its `post` and its `sleep` as arguments so a test can
 * fail a chosen attempt, and still reads `retryable` from the state it is
 * handed. What changed is only who produces that state — and
 * `appendFailureIsRetryable()` was already written against the PostgREST error
 * shape (`{code}`), which is exactly what a direct insert returns. An RLS
 * refusal is 42501 and terminal; a dropped fetch arrives as `{code: ""}` and is
 * retried.
 *
 * ⚠ THE SLICE STILL CARRIES ITS OWN NUMBER, AND THAT IS WHAT MAKES RETRYING
 * SAFE. Part `i` goes up as `seq = i`, and the insert is an `ignoreDuplicates`
 * upsert on `(batch_id, seq)` — PostgREST's spelling of the `on conflict do
 * nothing` migration 0101 put in the RPC — so re-sending a slice that already
 * landed writes nothing at all. There is no read-back and nothing to infer.
 *
 * Everything here goes to `console.error` with the batch id, the part number, the
 * slice number, the row count and the measured bytes. The admin gets a sentence;
 * whoever is sent to find out WHY gets the line that names which of eighty-odd
 * requests it was, and whether it was attempt one or attempt five.
 */
async function stageOneSlice(
  supabase: SupabaseClient,
  batchId: string,
  slice: LeadRow[],
  index: number,
  parts: number,
): Promise<StageOutcome> {
  /*
   * ⚠ A FUNCTION, NOT A STRING, BECAUSE `sliceBytes()` IS A FULL PASS OVER THE
   * SLICE. Built eagerly it would stringify and encode every row of every slice
   * a second time — the slicer's whole cost again, on the happy path, to make a
   * label that is only ever read on a failure. On an 81,000-row file that is
   * seconds of main thread for nothing.
   */
  const where = () =>
    `part ${index + 1}/${parts} seq=${index} batch=${batchId} ` +
    `rows=${slice.length} bytes=${sliceBytes(slice)}`;

  return stageWithRetry(() => stageSliceDirect(supabase, batchId, slice, index), {
    onAttemptFailed: ({ attempt, attempts, thrown, state, willRetry }) => {
      const which = `attempt ${attempt}/${attempts}`;
      if (state === null) {
        console.error(`[leads:upload] ${where()} ${which} threw`, thrown);
        return;
      }
      console.error(
        `[leads:upload] ${where()} ${which} ` +
          `${willRetry ? "failed (retrying)" : "refused"} — ` +
          `${state.error ?? "no reason given"}`,
      );
    },
  });
}

/**
 * What a stopped upload says, with its position in it.
 *
 * ⚠ THE COUNTS ARE THE POINT. This replaced "That upload did not finish", which
 * was true of every one of three hundred and seventy requests and therefore said
 * nothing: an admin reporting it could not say where it stopped, and neither
 * could anybody reading the report. "After 48,000 of 81,381 rows (part 219 of
 * 370)" is the same sentence with the one fact in it that distinguishes a file
 * that fails at the start from one that fails at the end — which is the
 * difference between a permissions problem and a size problem.
 *
 * It leaks nothing: a row count and a part number are the admin's own file,
 * described back to them. The thrown value itself still never reaches the
 * screen — it is `console.error`'d in `stageOneSlice()`, where a stack-shaped
 * string is a fact somebody can go and read rather than something a user is
 * shown.
 */
function uploadStoppedMessage(
  sent: number,
  total: number,
  part: number,
  parts: number,
): string {
  return (
    `That upload stopped after ${sent.toLocaleString("en-IN")} of ` +
    `${total.toLocaleString("en-IN")} rows (part ${part.toLocaleString("en-IN")} ` +
    `of ${parts.toLocaleString("en-IN")}). ` +
    "The previous list is unchanged — try again."
  );
}

type Parsed = {
  rows: LeadRow[];
  sources: string[];
  skipped: number;
  /** Headings in that file that matched no column of ours. See `SheetParse`. */
  unrecognisedHeadings: string[];
  /** Rows identical to an earlier row in the same file. Counted, never removed. */
  duplicates: number;
  /** Rows a character was removed from so they could be stored. See `SheetParse`. */
  cleaned: number;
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
}: {
  knownSources: string[];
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

  /*
   * ⚠ ONE CLIENT FOR THE WHOLE SCREEN, AND IT IS A `useMemo` RATHER THAN A
   * CALL INSIDE THE LOOP. `createClient()` builds a fresh browser client with
   * its own auth state and its own cookie reads; making one per slice would
   * repeat that eighty times for nothing, and - worse - a client constructed
   * mid-upload reads the session again, so a token refresh landing between two
   * slices would be two clients disagreeing about which one is current.
   *
   * ⚠ THE ANON KEY, UNDER THE ADMIN'S OWN SESSION, WHICH IS THE WHOLE SECURITY
   * ARGUMENT FOR THE DIRECT INSERT. Nothing here is elevated: every insert is
   * refused or allowed by `lead_upload_chunks_insert` (0092 §2) exactly as it
   * was when the Worker's client made the same call. See `lead-upload-direct.ts`.
   */
  const supabase = useMemo(() => createClient(), []);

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
      const parsed = parseLeadSheet(grid);

      if (!parsed.ok) {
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
        setStage({ status: "failed", message: TOO_MANY_ROWS_MESSAGE });
        event.target.value = "";
        return;
      }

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
          duplicates: parsed.duplicates,
          cleaned: parsed.cleaned,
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
    setProgress(null);
    search.reset();
    if (fileInput.current) fileInput.current.value = "";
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
   * ⚠ AND ANY FAILURE CANCELS THE BATCH — INCLUDING A THROWN ONE, WHICH IT DID
   * NOT USED TO. The previous snapshot is untouched whatever happens here —
   * nothing has been written to `public.leads` until the commit — so the only
   * thing a failure leaves behind is staged rows, and cancelling takes them with
   * it. `cancelLeadUpload()` never reports a problem of its own, so the message
   * the admin reads is always the one that actually went wrong.
   *
   * The batch id is therefore declared OUTSIDE the try. It used to be a `const`
   * inside it, which meant the catch could not see it: a thrown append left a
   * batch with a hundred staged slices in it, uncancelled, for 0092's sweep to
   * find an hour later. Harmless but untidy, and the comment that stood here
   * described the limitation as if it were a decision.
   */
  async function replaceAll(rows: LeadRow[], maskedNow: string[]) {
    setResult(null);
    setSaving(true);
    setProgress({ sent: 0, total: rows.length });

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
     *
     * Sliced BEFORE the batch is opened, so the part count is known for every
     * message below and the 1-hour claim window is not spent measuring.
     */
    const slices = sliceLeadRows(rows);
    let batchId = "";
    let sent = 0;
    let part = 0;

    try {
      const begun = await beginLeadUpload();
      if (!begun.ok || !begun.batchId) {
        setResult(begun);
        return;
      }
      batchId = begun.batchId;

      for (let index = 0; index < slices.length; index += 1) {
        part = index + 1;
        const outcome = await stageOneSlice(
          supabase,
          batchId,
          slices[index],
          index,
          slices.length,
        );

        /*
         * ⚠ THE CANCELS BELOW SWALLOW THEIR OWN FAILURE, and on this path that
         * is not belt-and-braces — it is the difference between the right
         * message and the wrong one. A `stopped` outcome means the transport is
         * already failing, so the cancel is the next thing likely to throw; left
         * unguarded it would fall through to the outer catch and REPLACE the
         * sentence naming which part stopped with one about the commit. The
         * batch is swept by 0092 within the hour either way, so there is nothing
         * here worth losing a diagnosis over.
         */
        if (outcome.kind === "refused") {
          await cancelLeadUpload(batchId).catch(() => {});
          setResult(outcome.state);
          return;
        }
        if (outcome.kind === "stopped") {
          await cancelLeadUpload(batchId).catch(() => {});
          setResult({
            error: uploadStoppedMessage(sent, rows.length, part, slices.length),
            fieldErrors: {},
          });
          return;
        }

        sent += slices[index].length;
        setProgress({ sent, total: rows.length });

        // See APPEND_YIELD_MS. Not after the last slice — the commit follows it.
        if (index + 1 < slices.length) await wait(APPEND_YIELD_MS);
      }

      /*
       * ⚠ THE COMPLETENESS CHECK, AND IT STANDS IN FRONT OF THE ONE STEP THAT
       * CANNOT BE UNDONE.
       *
       * Migration 0101 moved the slice NUMBER from the database to the browser,
       * which is what makes a retry a no-op instead of a duplicate. The one
       * thing it gives up is contiguity: `max(seq) + 1` could not leave a gap
       * and a caller naming its own numbers could. `lead_upload_commit()`
       * aggregates whatever is staged in `seq` order, so a batch missing slice
       * 140 commits as a snapshot quietly SHORT by 250 rows, with a receipt the
       * admin would have to check against a row count they may not have — the
       * worst shape a failure can take, because it looks like a success.
       *
       * Every append above answered `ok` and slices go up strictly in order, so
       * after N of them the batch must hold exactly N. Asked once, here, for a
       * few hundred bytes.
       *
       * ⚠ IT SHOULD NEVER FIRE, AND IS WORTH ITS LINE ANYWAY. There is no route
       * through this file that produces a gap — a retry re-sends the same index
       * and never skips one. It is the check that would catch a route nobody has
       * thought of, at a moment when catching it still costs nothing.
       *
       * ⚠ AND A FAILED READ IS NOT A FAILED CHECK. `null` means the HEAD request
       * did not come back, which says nothing about what is staged; refusing on
       * it would throw away a whole upload every time one trivial read blips, at
       * the very end, after every slice has already landed. Logged and allowed
       * through — the evidence that matters (every append said ok) is already in
       * hand.
       */
      const staged = await stagedSliceCount(supabase, batchId);
      if (staged !== null && !stagedBatchIsComplete(staged, slices.length)) {
        console.error(
          `[leads:upload] batch=${batchId} staged ${staged} slices, sent ${slices.length} — ` +
            "refusing to commit an incomplete batch",
        );
        await cancelLeadUpload(batchId).catch(() => {});
        setResult({
          error:
            `That upload sent all ${rows.length.toLocaleString("en-IN")} rows but the server ` +
            `is holding ${staged.toLocaleString("en-IN")} of ${slices.length.toLocaleString("en-IN")} parts, ` +
            "so it was not applied. The previous list is unchanged — try again.",
          fieldErrors: {},
        });
        return;
      }
      if (staged === null) {
        console.error(
          `[leads:upload] batch=${batchId} could not confirm the staged count before committing ` +
            `${slices.length} parts — every append reported ok, so committing anyway`,
        );
      }

      const committed = await commitLeadUpload(batchId, maskedNow);
      // Guarded for the reason above: the commit's own sentence is the one the
      // admin needs, and a cleanup failure must not displace it.
      if (!committed.ok) await cancelLeadUpload(batchId).catch(() => {});
      setResult(committed);
    } catch (error) {
      /*
       * Only `begin` and `commit` can reach this now — every staged slice has
       * its own handling in `stageOneSlice()`, with the part number and the byte
       * count this one cannot know. A throw here is a dropped connection or a
       * Next-level refusal on one of the two remaining server actions, rather
       * than anything an RPC said — and since the slices no longer travel
       * through either of them, it is a throw on a few hundred bytes.
       *
       * ⚠ THE ERROR IS BOUND AND LOGGED, AND THAT IS THE CHANGE. It is still
       * never SHOWN — a thrown value can be a stack-shaped string — but
       * "not even bound" meant the one thing that could explain a failed upload
       * was discarded by the only code that ever held it. `console.error` is
       * where a stack belongs: in front of whoever is looking, not on an
       * admin's screen.
       */
      console.error(
        `[leads:upload] ${part === 0 ? "begin" : "commit"} threw — ` +
          `batch=${batchId || "none"} sent=${sent}/${rows.length} parts=${slices.length}`,
        error,
      );
      if (batchId) await cancelLeadUpload(batchId).catch(() => {});
      setResult({
        error:
          part === 0
            ? "That upload could not be started. The previous list is unchanged — try again."
            : `That upload staged all ${rows.length.toLocaleString("en-IN")} rows but could not replace the list. The previous list is unchanged — try again.`,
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
                {/*
                  ⚠ CLEANED AND KEPT, WHICH IS WHY IT SITS WITH THE OTHER TWO
                  RATHER THAN IN A WARNING. A cell holding a character the
                  database cannot store — a NUL from a `&#x0;` in their export is
                  the real case — used to make the slice it travelled in fail,
                  and with it the whole upload. The character is removed and the
                  row imports; this is the line that says so, because an edit
                  nobody is told about is the kind that gets found months later
                  by someone comparing a name against the spreadsheet.
                */}
                {stage.parsed.cleaned > 0 &&
                  ` · ${stage.parsed.cleaned} ${stage.parsed.cleaned === 1 ? "row" : "rows"} cleaned`}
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
                  not recognised and will import empty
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
                <p className="mt-1.5 text-xs">
                  Everything else imports normally. If one of these is a column
                  you need on the Leads screen, send the heading to your
                  developer — it only needs adding to the list of names we read.
                </p>
              </div>
            )}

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
                disabled={saving || saved}
                onClick={() => void replaceAll(stage.parsed.rows, [...masked])}
              >
                <UploadIcon className="size-4" aria-hidden />
                {saving
                  ? "Replacing…"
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
