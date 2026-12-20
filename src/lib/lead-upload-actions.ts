"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import {
  leadUploadMessage,
  readLeadUploadSummary,
  type LeadUploadState,
} from "@/lib/lead-upload-receipt";
import { leadFieldErrors, leadUploadSchema } from "@/lib/validation/lead";

/**
 * The staged leads upload's THREE CONTROL CALLS - begin, commit, cancel.
 *
 * ⚠ THE BULK IS NO LONGER HERE, AND THAT IS THE WHOLE POINT OF THIS FILE'S
 * CURRENT SHAPE. `appendLeadUpload()` and `countStagedSlices()` used to sit
 * between these three; the browser now inserts each slice straight into
 * `public.lead_upload_chunks` and counts them itself, under the admin's own
 * session and 0092 §2's RLS policy. `lead-upload-direct.ts` holds that code and
 * the three-wall history behind it - 500 KB slices died on the Worker isolate's
 * fixed 128 MB, 128 KB slices turned the upload into a ~322-request burst that
 * Cloudflare's edge answered with HTTP 403 from about part 220, and no chunk
 * size satisfies both. Taking the rows off this path removes both walls at once.
 *
 * ⚠ WHAT STAYS SERVER-SIDE IS EXACTLY WHAT CANNOT BURST. Each of the three
 * below is ONE small request per upload - a uuid, and for the commit a tick list
 * - so there is no burst to rate-limit and no payload to buffer. The commit in
 * particular MUST stay here: it is the irreversible swap, it needs
 * `requireAdmin()` in front of it, it carries `lead_upload_commit()`'s 120s
 * `statement_timeout`, and `revalidatePath()` is a thing only a server action
 * can do.
 *
 * ⚠ WHY THE STAGING EXISTS AT ALL, because `replaceLeads()` next door looks
 * like it already does the job. It does, for a small file, and it is kept for
 * one. What it cannot do is carry a large one: its rows travel as a SINGLE
 * Server Action body, Next's default limit for one is 1 MB, and the
 * nineteen-column shape reaches that at roughly 2,200 rows. Past it the request
 * came back HTTP 500 with "Body exceeded 1 MB limit", which renders as a button
 * that does nothing - the "it just won't upload" the client reported.
 *
 * ⚠ THE ATOMIC SNAPSHOT IS UNCHANGED, which is the whole reason this is
 * `begin`/stage/`commit` and not "insert as you go". Nothing in `public.leads`
 * is touched until `commitLeadUpload()`, and that one call does the lock, the
 * delete and the insert in ONE transaction - so the previous snapshot stands,
 * complete and readable, right up to the moment the new one replaces it, and
 * survives untouched if anything fails. A cancelled or abandoned upload never
 * reaches `leads` at all.
 *
 * ⚠ NO SERVICE-ROLE CLIENT ANYWHERE IN THIS FILE, and a bulk path is exactly
 * where somebody would reach for one. `gate.supabase` is the admin's own
 * client, so every RPC here runs SECURITY INVOKER as them and every policy on
 * `leads`, `lead_sources` and 0092's two staging tables still applies inside
 * it. The same rule, for the same reason, as `lead-actions.ts` - and the same
 * rule the browser's direct insert keeps, with the ANON key and nothing
 * elevated.
 *
 * ⚠ `requireAdmin()` ON ALL THREE, including the one that looks harmless.
 * `cancelLeadUpload()` deletes somebody's batch, so it is not a read. All three
 * RPCs are also admin-gated and owner-scoped underneath (0092 §5), which is what
 * actually holds - the gate here is what turns a policy rejection into a
 * sentence, and what makes the two disagree loudly if they ever drift.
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

/** What all three say when the id they were handed is not one. */
const NO_BATCH = "That upload could not be identified. Start it again.";

/**
 * Open a staged upload and return its id.
 *
 * The id is a plain string rather than an opaque handle because it is no use to
 * anybody else: 0092's policies and every RPC body ask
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
 * was checked by `stageSliceDirect()` on the way in, and `replace_leads()`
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
