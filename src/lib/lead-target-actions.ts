"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELDS } from "@/lib/visit-form-state";
import type { AdminState } from "@/lib/admin-form-state";
import {
  leadTargetFieldErrors,
  leadTargetUploadSchema,
  type LeadTargetRow,
} from "@/lib/validation/lead-target";

/**
 * The annual programme-target module's one write.
 *
 * ⚠ THIS FILE MAY EXPORT ASYNC FUNCTIONS AND NOTHING ELSE. Next registers every
 * RUNTIME export of a `"use server"` module as a server-function reference, so a
 * type is fine (erased) but a constant or a pure helper is not — it arrives at
 * the importer as a callable reference rather than a value.
 * `use-server-exports.test.ts` fails on it, and `admin-form-state.ts` records
 * what it cost the two times it shipped. The model shape, the percentage
 * arithmetic and the read all live in `lead-targets.ts` for that reason.
 *
 * ⚠ NO SERVICE-ROLE CLIENT, and a bulk upsert is exactly where somebody would
 * reach for one. `gate.supabase` is the admin's own client, so
 * `save_lead_program_targets()` runs SECURITY INVOKER as them and the
 * admin-only write policies on `lead_program_targets` still apply inside it. A
 * service-role call would bypass all of it to save nothing: the admin is
 * already allowed to do this. `lead-actions.ts` makes the same argument about
 * `replace_leads()` at more length.
 *
 * ⚠ AND THE RPC UPSERTS RATHER THAN REPLACING, which is the one place this
 * feature deliberately does NOT follow the leads upload it sits beside.
 * `replaceLeads()` destroys the previous snapshot because the client's
 * requirement is a snapshot with no history. Targets are the opposite: they are
 * built by hand, one rep at a time, and saving rep B's sheet must leave rep A's
 * numbers exactly where they were. Nothing in this path deletes a row.
 */

/** Admin screens use one state shape; this is theirs. */
const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * Save a batch of (rep, admission year, programme) targets.
 *
 * TAKES PARSED ROWS RATHER THAN FormData, for `replaceLeads()`'s reason: the
 * payload is an array of objects, and putting it through FormData would mean
 * serialising it to a hidden field and parsing it back, with the schema below
 * validating it either way.
 *
 * ⚠ RE-VALIDATED HERE even though the same schema ran in the browser, because a
 * form can be forged and this one is a JSON body that never went near a form —
 * `createMaterial()` re-checks a file's type and size for the same reason.
 * `save_lead_program_targets()` is the third look and the one that cannot be
 * skipped: it re-checks the year range, re-checks that each number is whole and
 * non-negative, and is backed by three CHECK constraints that hold against a
 * direct insert.
 *
 * THE REP AND THE YEAR ARE ON EVERY ROW rather than being two parameters
 * alongside a list of programmes. That looks redundant for the one-rep upload
 * this is built for and it is what lets the same action save several reps at
 * once — a hand-entry screen, or a multi-rep sheet — without a second entry
 * point. `toTargetRows()` in `validation/lead-target.ts` is the one place the
 * UI's two pickers are stamped onto the parser's programme totals.
 */
export async function saveLeadProgramTargets(
  rows: LeadTargetRow[],
): Promise<
  AdminState & { summary?: { total: number; reps: number; programs: number } }
> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadTargetUploadSchema.safeParse({ rows });
  if (!parsed.success) {
    const fieldErrors = leadTargetFieldErrors(parsed.error);
    return {
      // The array-level messages ("no targets to save", "more than 2,000") are
      // the ones an admin can act on, so one is surfaced rather than the
      // generic sentence when there is one to show.
      error: parsed.error.issues[0]?.message ?? CHECK_FIELDS,
      fieldErrors,
    };
  }

  const { data, error } = await gate.supabase.rpc("save_lead_program_targets", {
    p_rows: parsed.data.rows,
  });

  if (error) {
    logError("lead-targets:save", error);
    return denied(
      toFriendlyMessage(error, "We could not save those targets."),
    );
  }

  const summary = (data ?? {}) as {
    total?: number;
    reps?: number;
    programs?: number;
  };
  const total = summary.total ?? 0;
  const reps = summary.reps ?? 0;
  const programs = summary.programs ?? 0;

  revalidatePath("/leads/manage");
  /*
   * ⚠ A CHILD PATH NEEDS ITS OWN LINE. `revalidatePath` invalidates exactly the
   * path it is given and not the subtree under it, so the line above does not
   * cover the Manage Targets screen that calls this action — and that screen is
   * the one whose editable table has to come back showing what landed. It is
   * belt and braces beside the `router.refresh()` both forms there already do:
   * the page is dynamic (search params plus the cookies `requireAdmin()` reads),
   * so the refresh alone would re-run it, and this is what keeps that true if it
   * ever stops being.
   */
  revalidatePath("/leads/manage/targets");
  revalidatePath("/leads/report");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    /*
     * The counts the RPC made as it went, not the ones the browser promised
     * beforehand — the same "receipt, not a promise" rule `replaceLeads()` and
     * `DeleteMemberState` both state. An admin who has just overwritten a set
     * of targets is owed what actually landed.
     */
    message: [
      `${total.toLocaleString("en-IN")} ${total === 1 ? "target" : "targets"} saved`,
      `across ${programs} ${programs === 1 ? "programme" : "programmes"}`,
      `for ${reps} ${reps === 1 ? "rep" : "reps"}.`,
    ].join(" "),
    summary: { total, reps, programs },
  };
}
