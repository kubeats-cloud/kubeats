"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELDS } from "@/lib/visit-form-state";
import type { AdminState } from "@/lib/admin-form-state";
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
 * ⚠ 480 ROWS GO UP AS JSON, NOT AS A FILE. The .xlsx is parsed in the browser
 * and never uploaded, never stored, and never reaches a bucket: there is no
 * "raw file" to protect, retain or flush. That also sidesteps the 1 MB default
 * Server Action body limit, which a 1–2 MB spreadsheet would exceed —
 * `leadRowSchema` has already reduced each row to eleven short strings by the
 * time it is posted, which for the client's file is a few hundred kilobytes of
 * JSON.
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
): Promise<AdminState & { summary?: { total: number; unassigned: number; newSources: number } }> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadUploadSchema.safeParse({ rows, maskedSources });
  if (!parsed.success) {
    const fieldErrors = leadFieldErrors(parsed.error);
    return {
      // The array-level messages ("no data rows", "more than 10,000 rows") are
      // the ones an admin can act on, so one is surfaced rather than the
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

  const summary = (data ?? {}) as {
    total?: number;
    unassigned?: number;
    new_sources?: number;
  };
  const total = summary.total ?? 0;
  const unassigned = summary.unassigned ?? 0;
  const newSources = summary.new_sources ?? 0;

  revalidatePath("/leads");
  revalidatePath("/leads/manage");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    // The three numbers the RPC counted as it went, not the ones the browser
    // promised beforehand — the same "receipt, not a promise" rule
    // `DeleteMemberState` states. An admin who has just destroyed the previous
    // snapshot is owed what actually landed.
    message: [
      `${total.toLocaleString("en-IN")} ${total === 1 ? "lead" : "leads"} uploaded.`,
      unassigned > 0
        ? `${unassigned.toLocaleString("en-IN")} had no source and went to Unassigned.`
        : null,
      newSources > 0
        ? `${newSources} new ${newSources === 1 ? "source" : "sources"} added to the catalogue — map ${newSources === 1 ? "it" : "them"} to a rep below.`
        : null,
    ]
      .filter(Boolean)
      .join(" "),
    summary: { total, unassigned, newSources },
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

  const { error: clearError } = await gate.supabase
    .from("lead_source_reps")
    .delete()
    .eq("source_name", name);

  if (clearError) {
    logError("leads:source-reps-clear", clearError);
    return denied(
      toFriendlyMessage(clearError, "We could not update that source's reps."),
    );
  }

  if (unique.length > 0) {
    const { error } = await gate.supabase.from("lead_source_reps").insert(
      unique.map((repId) => ({ source_name: name, rep_id: repId })),
    );
    if (error) {
      logError("leads:source-reps-set", error);
      return denied(
        toFriendlyMessage(error, "We could not update that source's reps."),
      );
    }
  }

  revalidatePath("/leads");
  revalidatePath("/leads/manage");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message:
      unique.length === 0
        ? `No rep sees “${name}” now.`
        : `${unique.length} ${unique.length === 1 ? "rep" : "reps"} mapped to “${name}”.`,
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
