"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELDS } from "@/lib/visit-form-state";
import type { AdminState } from "@/lib/admin-form-state";
import {
  leadUploadMessage,
  readLeadUploadSummary,
  type LeadUploadState,
} from "@/lib/lead-upload-receipt";
import {
  leadFieldErrors,
  leadUploadSchema,
  type LeadRow,
} from "@/lib/validation/lead";

/**
 * The leads module's writes.
 *
 * Every action starts with `requireAdmin()`. That is not the only defence —
 * every policy and both RPCs in migration 0078 are keyed on `is_admin()`
 * underneath — but it means a rep who reaches one of these gets a sentence
 * rather than a policy rejection, and the two disagree loudly if they ever
 * drift. The same arrangement `material-actions.ts` describes.
 *
 * ⚠ NO SERVICE-ROLE CLIENT ANYWHERE IN THIS FILE, and the bulk insert is
 * exactly where somebody would reach for one. `gate.supabase` is the admin's
 * own client, so `replace_leads()` runs SECURITY INVOKER as them and every
 * policy on `leads` and `lead_sources` still applies inside it. A service-role
 * call would bypass all of it to save nothing: the admin is already allowed to
 * do this, and the one path in the app that genuinely needs the key
 * (`createMember()`, because there is no other way to create an auth user) is
 * the shape to compare against — this is not that shape.
 *
 * ⚠ THE ROWS GO UP AS JSON, NOT AS A FILE. The .xlsx is parsed in the browser
 * and never uploaded, never stored, and never reaches a bucket: there is no
 * "raw file" to protect, retain or flush. `leadRowSchema` has already reduced
 * each row to nineteen short strings by the time it is posted.
 *
 * ⚠ AND THAT DOES NOT SIDESTEP THE 1 MB SERVER ACTION BODY LIMIT, WHICH IS
 * WHAT THIS COMMENT USED TO CLAIM. It said the JSON avoided the limit a 1–2 MB
 * spreadsheet would hit, and for the client's ~480-row file that was true by
 * accident of size. The limit applies to the BODY, whatever is in it: the
 * nineteen-column shape reaches 1 MB at roughly 2,200 rows, past which this
 * action answers HTTP 500 with "Body exceeded 1 MB limit" and the admin sees a
 * button that does nothing. `MAX_UPLOAD_ROWS` could not save them — the
 * transport gave out long before the cap was reached.
 *
 * SO THE SCREEN NO LONGER CALLS THIS ONE. `leads-upload-form.tsx` goes through
 * `lead-upload-actions.ts` for EVERY file, a 300-row one included — one path,
 * always exercised. A branch at "2,200 rows" would have meant the common case
 * in development took the short route and the client's real files took the
 * other, which is the precise asymmetry that lets a bug live in the half nobody
 * runs.
 *
 * ⚠ `replace_leads()` IS STILL THE ONLY THING THAT WRITES A SNAPSHOT, THOUGH —
 * on both paths. `public.lead_upload_commit()` (migration 0092) reassembles the
 * staged slices in the database and then CALLS it; there is no second copy of
 * the nineteen-column insert anywhere, which is what makes "the two paths agree"
 * true by construction rather than by discipline.
 *
 * `replaceLeads()` IS KEPT AND IS NOT DEAD. It is the single-request entry
 * point to that same RPC — still what the integration suite exercises, still
 * the shape every pre-0092 caller used, and still the right thing for anything
 * that genuinely holds all its rows at once. What it must not become again is
 * the screen's path for a file of unknown size.
 */

/** Admin screens use one state shape; this is theirs. */
const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * A rep id's shape, checked here rather than left to the foreign key, so a
 * malformed id reads as a refusal instead of a 22P02 the admin cannot
 * interpret. Same regex as `materialSchema`'s campus check.
 */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Replace the whole leads snapshot from rows the browser has already parsed.
 *
 * TAKES PARSED ROWS RATHER THAN FormData, which is why it is a plain async
 * function called from a transition instead of a `useActionState` form. The
 * payload is a nested array of objects; putting it through FormData would mean
 * serialising it to a hidden field and parsing it back, and the schema below is
 * what validates it either way.
 *
 * ⚠ THE ROWS ARE RE-VALIDATED HERE even though the same schema ran in the
 * browser, for the reason `createMaterial()` re-checks a file's type and size:
 * a form can be forged, and this one is a JSON body that never went near a
 * form. `replace_leads()` is the third look and the one that cannot be
 * skipped — it reads every field with `->>`, so a client sending a number or a
 * nested object gets its text rendering stored rather than an error.
 *
 * ⚠ THE MASK LIST IS SENT AS SOURCE NAMES, NOT AS A PER-ROW FLAG. Resolving
 * which rows that covers is `replace_leads()`'s job, in SQL, against the source
 * each row actually resolved to. A per-row flag computed in the browser would
 * be a mask the browser could simply omit for one row — and the whole point of
 * masking is that it is not the client's decision to honour.
 */
export async function replaceLeads(
  rows: LeadRow[],
  maskedSources: string[],
): Promise<LeadUploadState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadUploadSchema.safeParse({ rows, maskedSources });
  if (!parsed.success) {
    const fieldErrors = leadFieldErrors(parsed.error);
    return {
      // The array-level messages ("no data rows", "more than 200,000 rows")
      // are the ones an admin can act on, so one is surfaced rather than the
      // generic sentence when there is one to show.
      error: parsed.error.issues[0]?.message ?? CHECK_FIELDS,
      fieldErrors,
    };
  }

  const { data, error } = await gate.supabase.rpc("replace_leads", {
    p_rows: parsed.data.rows,
    p_masked_sources: parsed.data.maskedSources,
  });

  if (error) {
    logError("leads:replace", error);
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
    /*
     * ⚠ THE SENTENCE IS BUILT IN `lead-upload-receipt.ts`, SHARED WITH THE
     * CHUNKED PATH, and it was moved there rather than copied. Both paths end
     * in this same RPC and come back with the same three numbers, so an admin
     * must not be able to tell from the wording which route their file took.
     * Two copies would drift invisibly: each one reads perfectly well on its
     * own.
     */
    message: leadUploadMessage(summary),
    summary,
  };
}

/**
 * Set which reps work one source — the many-to-many mapping, replaced whole.
 *
 * REPLACE RATHER THAN ADD/REMOVE, which is `setPurposeCampuses()`'s shape and
 * is chosen for the same reason: the screen holds a multi-select whose value IS
 * the complete answer, so sending a diff would mean the browser working out
 * what changed and the server trusting it. Two statements rather than one RPC
 * is the one place this departs from 0077 — there is no parent row to lock and
 * no cross-table invariant to keep, so the delete and the insert are
 * independent writes under `lead_source_reps`'s own admin-only policies.
 *
 * ⚠ THE DELETE GOES FIRST, AND A FAILED INSERT THEREFORE UNMAPS A SOURCE
 * rather than leaving a stale mapping. That is the safe direction: an unmapped
 * source shows up flagged at the top of the admin screen and its leads are
 * simply unreachable until somebody maps it again. The other order could leave
 * a rep reading leads the admin had just taken off them, which is a visibility
 * fault rather than an inconvenience.
 */
export async function setSourceReps(
  source: string,
  repIds: string[],
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const name = source.trim();
  if (!name) return denied("That source could not be identified.");

  // De-duplicated, because the primary key would refuse a repeat with a 23505
  // that reads like a real failure. A picker cannot produce one; a forged call
  // can.
  const unique = [...new Set(repIds.map((id) => id.trim()).filter(Boolean))];
  if (unique.some((id) => !UUID.test(id))) {
    return denied("One of those reps could not be identified.");
  }

  /*
   * ⚠ ONE RPC, BECAUSE THIS USED TO BE TWO REQUESTS AND COULD ORPHAN A SOURCE.
   * It ran `.delete().eq("source_name", name)` and then `.insert(...)` as two
   * separate PostgREST calls, which is two transactions. A failure between them
   * — a dropped connection, a rep deleted underneath the screen, a policy
   * change — left the source mapped to NOBODY: its leads invisible to every
   * rep, while the admin read "We could not update that source's reps." and
   * reasonably took that to mean nothing had changed. The mapping is the one
   * thing in this module an admin builds by hand (0078 §2), so losing it
   * silently is the worst available outcome.
   *
   * `set_source_reps()` (migration 0095 §B) does the delete and the insert in
   * ONE transaction, so the mapping either moves to the new list or stays
   * exactly as it was. CLAUDE.md's rule — a write touching more than one table
   * goes through a Postgres function — applied here for the same reason even
   * though it is one table twice.
   *
   * ⚠ STILL THE ADMIN'S OWN CLIENT, SO STILL SECURITY INVOKER UNDERNEATH. The
   * RPC runs as them and `lead_source_reps`' admin-only write policies apply
   * inside it; its own `is_admin()` guard and `requireAdmin()` above are the
   * two layers that turn a policy rejection into a sentence. No service-role
   * client, for the reason this file's header gives.
   */
  const { data, error } = await gate.supabase.rpc("set_source_reps", {
    p_source: name,
    p_rep_ids: unique,
  });

  if (error) {
    logError("leads:source-reps-set", error);
    return denied(
      toFriendlyMessage(error, "We could not update that source's reps."),
    );
  }

  revalidatePath("/leads");
  revalidatePath("/leads/manage");

  /*
   * ⚠ THE COUNT THE DATABASE WROTE, NOT THE COUNT WE ASKED FOR. The RPC skips
   * an id that is not an existing profile with `role = 'rep'` — the realistic
   * cause being a rep deleted between this screen rendering and Save being
   * pressed — so `unique.length` can be larger than what landed. Reporting the
   * request rather than the result is how a message comes to say "4 reps
   * mapped" over a table showing three.
   */
  const written = typeof data === "number" ? data : unique.length;

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message:
      written === 0
        ? `No rep sees “${name}” now.`
        : `${written} ${written === 1 ? "rep" : "reps"} mapped to “${name}”.`,
  };
}

/**
 * Retire a source, or bring one back.
 *
 * RETIRING IS THE ONLY REMOVAL PATH, the same rule the status vocabulary and
 * the purposes list both follow — and here the foreign keys enforce it without
 * any code: `leads_source_fk` and `lead_source_reps_source_fk` are both
 * ON DELETE RESTRICT, so a source with leads or a mapping cannot be deleted at
 * all, and 0078 offers no delete path in the UI for one that has neither.
 *
 * What retiring does NOT do is hide existing leads. The flag takes a source out
 * of the admin's working list; the leads under it stay readable and stay mapped,
 * because a rep part-way through a source that has been retired still has those
 * people to call. A fresh upload mentioning a retired source does not un-retire
 * it either — `replace_leads()` is `on conflict do nothing` for exactly that
 * reason.
 */
export async function setSourceActive(
  source: string,
  isActive: boolean,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const name = source.trim();
  if (!name) return denied("That source could not be identified.");

  const { error } = await gate.supabase
    .from("lead_sources")
    .update({ is_active: isActive })
    .eq("name", name);

  if (error) {
    logError("leads:source-active", error);
    return denied(toFriendlyMessage(error, "We could not update that source."));
  }

  revalidatePath("/leads/manage");
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: isActive ? `Restored “${name}”.` : `Retired “${name}”.`,
  };
}
