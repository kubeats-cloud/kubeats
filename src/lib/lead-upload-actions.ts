"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import {
  appendFailureIsRetryable,
  leadUploadMessage,
  readLeadUploadSummary,
  type LeadAppendState,
  type LeadUploadState,
} from "@/lib/lead-upload-receipt";
import {
  leadChunkSchema,
  leadFieldErrors,
  leadUploadSchema,
  type LeadRow,
} from "@/lib/validation/lead";

/**
 * The staged, chunked leads upload — four thin wrappers over migration 0092,
 * plus one read of its staging table.
 *
 * ⚠ WHY THIS EXISTS AT ALL, because `replaceLeads()` next door looks like it
 * already does the job. It does, for a small file, and it is kept for one. What
 * it cannot do is carry a large one: the rows travel as a SINGLE Server Action
 * body, Next's default limit for one is 1 MB, and the nineteen-column shape
 * reaches that at roughly 2,200 rows. Past it the request comes back HTTP 500
 * with "Body exceeded 1 MB limit", which renders as a button that does nothing
 * — the "it just won't upload" the client reported. `MAX_UPLOAD_ROWS` was
 * 10,000 and was therefore never reachable; the transport gave out first.
 *
 * ⚠ AND WHY NOT SIMPLY RAISE THE LIMIT. Two reasons, and the second is the
 * hard one. `serverActions.bodySizeLimit` would move the wall rather than
 * remove it; and this app deploys to a Cloudflare Worker, whose 128 MB of
 * memory is FIXED on every plan — the request body, the parsed JSON and the
 * array handed to PostgREST all live in it at once, so a 100,000-row file
 * would come back as an OOM with no message at a size nobody can predict.
 * Slices are the only shape that bounds the per-request cost by construction.
 *
 * ⚠ THE ATOMIC SNAPSHOT IS UNCHANGED, which is the whole reason these are
 * `begin`/`append`/`commit` and not "insert as you go". Nothing in
 * `public.leads` is touched until `commitLeadUpload()`, and that one call does
 * the lock, the delete and the insert in ONE transaction — so the previous
 * snapshot stands, complete and readable, right up to the moment the new one
 * replaces it, and survives untouched if anything fails. A cancelled or
 * abandoned upload never reaches `leads` at all.
 *
 * ⚠ NO SERVICE-ROLE CLIENT ANYWHERE IN THIS FILE, and a bulk path is exactly
 * where somebody would reach for one. `gate.supabase` is the admin's own
 * client, so every RPC here runs SECURITY INVOKER as them and every policy on
 * `leads`, `lead_sources` and 0092's two staging tables still applies inside
 * it. The same rule, for the same reason, as `lead-actions.ts`.
 *
 * ⚠ `requireAdmin()` ON ALL FIVE, including the ones that look harmless.
 * `cancelLeadUpload()` deletes somebody's batch and `appendLeadUpload()` is the
 * one that writes a payload, so neither is a read. `countStagedSlices()` IS a
 * read, and is gated anyway: it reports how far somebody else's upload has got,
 * which is theirs and not a visitor's. All four RPCs are also
 * admin-gated and owner-scoped underneath (0092 §5), which is what actually
 * holds — the gate here is what turns a policy rejection into a sentence, and
 * what makes the two disagree loudly if they ever drift.
 */

/** Admin screens use one state shape; this is theirs. */
const denied = (error: string): LeadUploadState => ({ error, fieldErrors: {} });

/**
 * The batch id's shape, checked here rather than left to Postgres, so a
 * malformed id reads as a refusal instead of a 22P02 the admin cannot
 * interpret. Same regex as `lead-actions.ts`'s rep-id check.
 */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What every one of the five says when the id it was handed is not one. */
const NO_BATCH = "That upload could not be identified. Start it again.";

/**
 * Open a staged upload and return its id.
 *
 * The id is a plain string rather than an opaque handle because it is no use to
 * anybody else: 0092's policies and all four RPC bodies ask
 * `admin = auth.uid()`, so a batch id in the wrong hands opens nothing. That is
 * deliberate — `is_admin()` alone would have let one admin's slices land in
 * another admin's snapshot, under their name and on their receipt.
 */
export async function beginLeadUpload(): Promise<
  LeadUploadState & { batchId?: string }
> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const { data, error } = await gate.supabase.rpc("lead_upload_begin");

  if (error) {
    logError("leads:upload-begin", error);
    return denied(toFriendlyMessage(error, "We could not start that upload."));
  }

  const batchId = typeof data === "string" ? data : "";
  if (!UUID.test(batchId)) {
    // Unreachable unless the RPC's return type changes under us. Reported
    // rather than passed on, because every later call would fail on the id and
    // name the wrong step.
    logError("leads:upload-begin", new Error("lead_upload_begin returned no id"));
    return denied("We could not start that upload.");
  }

  return { error: null, fieldErrors: {}, ok: true, batchId };
}

/**
 * Stage one slice of rows.
 *
 * ⚠ THE SLICE IS RE-VALIDATED HERE even though the same schema ran in the
 * browser, for the reason `replaceLeads()` re-checks its payload: a server
 * action is a JSON body that never went near a form, and a forged one is the
 * case this is for. `leadChunkSchema` caps a slice at `UPLOAD_CHUNK_ROWS` — the
 * same constant the form slices by — so the per-request bound the whole design
 * rests on is enforced on this side of the wire too, not merely respected by
 * the caller.
 *
 * ⚠ IT RETURNS NOTHING ABOUT PROGRESS, AND THE FORM MUST NOT INFER ANY. The
 * count on screen is the browser's own tally of rows it has SENT; the only
 * figure that means anything about what was WRITTEN is the commit's receipt.
 * Conflating the two is how a progress bar comes to report a total the database
 * never agreed to.
 *
 * ⚠ THE CALLER NUMBERS THE SLICE NOW, AND `seq` IS THE WHOLE OF MIGRATION 0101.
 * It used to be computed in the database as `max(seq) + 1`, deliberately, so
 * that a client could not renumber one — and the cost of that was that a
 * re-sent slice arrived as the NEXT number, inserted cleanly, and was written
 * into the snapshot twice. With the index travelling with the rows, a re-send
 * is a genuine `(batch_id, seq)` duplicate and the RPC's `on conflict do
 * nothing` makes it a NO-OP. That is what lets `stageOneSlice()` simply try
 * again, with no read-back and nothing to infer.
 *
 * ⚠ AND IT IS THE PART'S INDEX, NOT A COUNTER OF ITS OWN. The form posts slice
 * `i` with `seq = i`, so the number means the same thing on both sides and a
 * retry of part 219 is always `seq` 219. A counter kept here would be a second
 * opinion about the same fact, which is what 0092 was right to avoid.
 *
 * ⚠ `retryable` IS SET ON EVERY REFUSAL, FROM THE ERROR'S CODE. See
 * `appendFailureIsRetryable()`: the browser cannot classify a failure once it
 * has become a sentence, and a retry policy that matched on sentences would
 * change the next time somebody reworded one. Our own three refusals — not an
 * admin, a malformed id, a slice the schema rejected — are permanent by
 * construction and say so explicitly.
 */
export async function appendLeadUpload(
  batchId: string,
  rows: LeadRow[],
  seq: number,
): Promise<LeadAppendState> {
  const gate = await requireAdmin();
  if (!gate.ok) return { ...denied(gate.error), retryable: false };

  if (!UUID.test(batchId)) return { ...denied(NO_BATCH), retryable: false };

  /*
   * ⚠ CHECKED HERE TOO, for `batchId`'s reason: a server action is a JSON body
   * that never went near a form. The RPC refuses a negative or an out-of-range
   * seq itself (0101 §2) and that is the bound that holds, but a non-integer
   * would reach PostgREST as something it has to coerce, and "that upload slice
   * was numbered wrongly" is a better answer than whatever comes back from a
   * failed cast.
   */
  if (!Number.isInteger(seq) || seq < 0) {
    return {
      ...denied("That upload slice was numbered wrongly. Start it again."),
      retryable: false,
    };
  }

  const parsed = leadChunkSchema.safeParse({ rows });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "That upload slice was rejected.",
      fieldErrors: leadFieldErrors(parsed.error),
      /*
       * ⚠ NEVER RETRIED. The slice is identical on every attempt, so the schema
       * reaches the identical verdict — five attempts would delay the one
       * message that names the problem by seven seconds and change nothing.
       */
      retryable: false,
    };
  }

  const { error } = await gate.supabase.rpc("lead_upload_append", {
    p_batch: batchId,
    p_rows: parsed.data.rows,
    p_seq: seq,
  });

  if (error) {
    /*
     * ⚠ THE CONTEXT CARRIES THE BATCH, THE SLICE AND THE ROW COUNT, so a line
     * in the server log can be paired with the line the browser printed for the
     * same failure. An 80,000-row upload is hundreds of appends and they are
     * identical from the outside; "leads:upload-append" on its own says which
     * STEP failed and nothing about WHICH ONE, which is how an afternoon goes
     * into reading a log that cannot answer the question.
     *
     * ⚠ AND THE SEQ IS IN IT NOW, which it could not be before. This side used
     * genuinely not to know which slice it had just written — the RPC numbered
     * it and returned void — so the batch id was the only pairing key there
     * was. The caller names the slice now, so the log line names it too, and a
     * retry of the same part is visible as three lines carrying one number
     * rather than three identical ones.
     */
    logError(
      `leads:upload-append batch=${batchId} seq=${seq} rows=${parsed.data.rows.length}`,
      error,
    );
    return {
      ...denied(toFriendlyMessage(error, "We could not send part of that upload.")),
      retryable: appendFailureIsRetryable(error),
    };
  }

  return { error: null, fieldErrors: {}, ok: true };
}

/**
 * How many slices this batch is actually holding.
 *
 * ⚠ IT EXISTS FOR ONE CALLER AND ONE MOMENT, AND MIGRATION 0101 MOVED WHICH
 * ONE. It used to answer the form's retry — "did the append that THREW already
 * commit its insert?" — because `lead_upload_append()` numbered its own slices,
 * so a re-sent one arrived as the NEXT seq and the unique constraint could not
 * catch it. The caller numbers the slice now and a re-send is a no-op, so that
 * question is unaskable and this read is not on the retry path at all.
 *
 * What it answers instead is the ONE thing a client-assigned sequence gives up:
 * CONTIGUITY. `max(seq) + 1` could not leave a gap; a caller naming its own
 * numbers could, and a batch missing slice 140 commits as a snapshot quietly
 * short by 250 rows. So the form asks this ONCE, after the last append and
 * before the irreversible swap, and refuses to commit unless the count matches
 * the number of slices it sent. One HEAD request per upload — not per slice —
 * standing in front of the only step that cannot be undone.
 *
 * It should never fire. Every append answered `ok`, slices go up in order, and
 * the batch is freshly opened; the mismatch it guards against has no route
 * through this app's own code. That is the point — it is the check that would
 * catch a route nobody has thought of, where the alternative is an admin
 * comparing a receipt against a row count they may not have.
 *
 * ⚠ A READ, AND DELIBERATELY NOT A NEW RPC. `lead_upload_chunks` already grants
 * `select` to `authenticated` behind `lead_upload_chunks_select`, which asks
 * `is_admin()` AND `admin = auth.uid()` on the parent batch (0092 §2) — so this
 * can see nothing but the caller's own open batch, and no migration is needed
 * for it. Adding a function would mean a new grant and a new name to keep in
 * step for an aggregate PostgREST can already express.
 *
 * ⚠ AND IT RETURNS A COUNT, NOT `max(seq)`, WHICH IS NOW THE WHOLE POINT RATHER
 * THAN A CONVENIENCE. They are the same number plus one only when there is no
 * gap — which is precisely the thing being checked, so `max(seq)` would answer
 * "the last slice is numbered 369" to a question about whether all 370 are
 * there and a missing one would pass. A batch with nothing staged answers 0.
 */
export async function countStagedSlices(
  batchId: string,
): Promise<LeadUploadState & { staged?: number }> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  if (!UUID.test(batchId)) return denied(NO_BATCH);

  const { count, error } = await gate.supabase
    .from("lead_upload_chunks")
    .select("seq", { count: "exact", head: true })
    .eq("batch_id", batchId);

  if (error) {
    logError(`leads:upload-staged batch=${batchId}`, error);
    return denied(
      toFriendlyMessage(error, "We could not check that upload's progress."),
    );
  }

  /*
   * A null count with no error would leave the caller unable to tell "none
   * staged" from "could not tell", and those must lead to opposite decisions —
   * re-send versus give up. Reported as a refusal so the retry gives up, which
   * is the safe half.
   */
  if (typeof count !== "number") {
    logError(
      `leads:upload-staged batch=${batchId}`,
      new Error("lead_upload_chunks returned no count"),
    );
    return denied("We could not check that upload's progress.");
  }

  return { error: null, fieldErrors: {}, ok: true, staged: count };
}

/**
 * Reassemble the staged slices and replace the snapshot — the irreversible one.
 *
 * ⚠ THE ROWS ARE NOT SENT AGAIN, AND THAT IS THE POINT. They are already in
 * the database; this call carries a uuid and a list of source names, so it is a
 * few hundred bytes however large the file was. The reassembly happens inside
 * `lead_upload_commit()` with `jsonb_agg` over the slices in `seq` order, which
 * is the one place in this stack sized to hold a 100,000-row payload at once.
 *
 * ⚠ AND THE SWAP ITSELF IS `public.replace_leads()` — the same RPC
 * `replaceLeads()` next door calls, invoked from inside the commit's
 * transaction rather than copied. So the lock, the add-only source learning,
 * the delete, the nineteen-column insert and the receipt are 0081's code on
 * both paths, and a column added to the import has one place to go.
 *
 * ⚠ THE MASK LIST IS SENT AS SOURCE NAMES, NOT AS A PER-ROW FLAG — the rule
 * `replaceLeads()` states, and it matters more here. Resolving which rows a
 * tick covers is the RPC's job, in SQL, against the source each row actually
 * resolved to. A per-row flag computed in the browser would be a mask the
 * browser could omit for one row out of a hundred thousand, which is precisely
 * the kind of omission nobody would ever find.
 *
 * ⚠ ONLY `maskedSources` IS VALIDATED, and the asymmetry is deliberate rather
 * than an oversight: there are no rows in this request to validate. Each slice
 * was checked by `appendLeadUpload()` on the way in, and `replace_leads()`
 * reads every field with `->>` regardless, so a staged value that is somehow
 * not a string gets its text rendering stored rather than failing the swap.
 * `leadUploadSchema.shape.maskedSources` is reused rather than restated so the
 * two paths cannot come to disagree about a tick list.
 */
export async function commitLeadUpload(
  batchId: string,
  maskedSources: string[],
): Promise<LeadUploadState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  if (!UUID.test(batchId)) return denied(NO_BATCH);

  const parsed = leadUploadSchema.shape.maskedSources.safeParse(maskedSources);
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ??
        "Those masking choices could not be read.",
      fieldErrors: leadFieldErrors(parsed.error),
    };
  }

  const { data, error } = await gate.supabase.rpc("lead_upload_commit", {
    p_batch: batchId,
    p_masked_sources: parsed.data,
  });

  if (error) {
    logError("leads:upload-commit", error);
    return denied(
      toFriendlyMessage(error, "We could not replace the leads list."),
    );
  }

  const summary = readLeadUploadSummary(data);

  revalidatePath("/leads");
  revalidatePath("/leads/manage");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: leadUploadMessage(summary),
    summary,
  };
}

/**
 * Throw a staged upload away.
 *
 * ⚠ IT NEVER REPORTS A FAILURE OF ITS OWN TO THE SCREEN, and that is the whole
 * design of this one. It is called on an error path — the form calls it when an
 * append or a commit has already failed — so the message the admin needs is the
 * one that is already on screen. A second message about cleanup would replace
 * it with something they can do nothing about. The RPC is silent on a batch
 * that is already gone for the same reason.
 *
 * A failure here costs nothing anyway: an unclaimed batch is swept by the next
 * `lead_upload_begin()` (0092 §5b), and nothing reads a staged slice except a
 * commit for that same batch. So the error is LOGGED, where it is a fact
 * somebody can go and look at, and the caller is told it is done.
 */
export async function cancelLeadUpload(batchId: string): Promise<LeadUploadState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  if (!UUID.test(batchId)) return denied(NO_BATCH);

  const { error } = await gate.supabase.rpc("lead_upload_cancel", {
    p_batch: batchId,
  });

  if (error) logError("leads:upload-cancel", error);

  return { error: null, fieldErrors: {}, ok: true };
}
