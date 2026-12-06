"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELD } from "@/lib/visit-form-state";
import { fieldErrorsFrom, reassignSchema, textOf } from "@/lib/validation/admin";
import type { AdminState } from "@/lib/admin-form-state";

/**
 * Moving a student lead to another rep.
 *
 * ⚠ ONLY `export async function` IN THIS FILE — `use-server-exports.test.ts`
 * is what fails rather than explains.
 *
 * ⚠ THIS IS A PERMISSIONS CHANGE, NOT BOOKKEEPING, and it is worth being as
 * blunt about it here as `reassignInstitute()` is about `registered_by`.
 * `student_leads.rep_id` is the column `student_leads_select` (0088) keys on,
 * so moving it GRANTS one rep sight of the lead, its history and its row on
 * their dashboard, and TAKES all three from another.
 *
 * FOUR THINGS HAVE TO HAPPEN TOGETHER, which is why this calls an RPC rather
 * than issuing an UPDATE: the lead moves, its CAMPUS moves with it, its
 * PENDING follow-ups move, and the history records it. 0090's header carries
 * the argument for each; the one worth repeating is the follow-ups, because
 * `student_follow_ups` holds its own `rep_id` and a lead moved without them
 * would be listed by one person and chased by another.
 *
 * ⚠ AND THE DATABASE IS THE CONTROL, NOT THIS FILE. `guard_student_lead_owner()`
 * (FO052) refuses any `rep_id` change by a non-admin whatever the caller, so
 * the `requireAdmin()` below is there to produce a sentence rather than a
 * policy rejection — and so the two disagree loudly if they ever drift,
 * rather than silently opening up.
 */

const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * The FO codes 0090 and 0088 raise here, mapped by CODE and never by message
 * text — so no database wording reaches a screen.
 */
const REASSIGN_RPC: Record<string, string> = {
  FO004: "Your session has expired. Please sign in again.",
  FO050: "That lead could not be found.",
  FO052: "Only an admin can change who a student lead belongs to.",
};

export async function reassignStudentLead(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  /*
   * ⚠ `reassignSchema` IS REUSED FROM `validation/admin.ts`, not re-declared.
   * It is `{ institute_id: uuid, member: uuid }` — two ids, which is exactly
   * this shape — and a second copy would be a second place for the same
   * two-uuid rule to drift. The field is named `institute_id` in that schema
   * and carries a lead id here, which is the one awkwardness of the reuse and
   * is cheaper than a near-identical twin; the FORM posts `institute_id` so
   * the two agree.
   */
  const parsed = reassignSchema.safeParse({
    institute_id: textOf(formData, "institute_id"),
    member: textOf(formData, "member"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELD, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const { error } = await gate.supabase.rpc("reassign_student_lead", {
    p_lead_id: parsed.data.institute_id,
    p_new_rep: parsed.data.member,
  });

  if (error) {
    logError("student-leads:reassign", error);
    const mapped = REASSIGN_RPC[error.code ?? ""];
    if (mapped) return denied(mapped);
    if (error.code === "23503") {
      return denied("That is not a rep this lead can be given to.");
    }
    return denied(toFriendlyMessage(error, "We could not reassign that lead."));
  }

  /*
   * Three surfaces. The list and the lead's own page are obvious; "/" is the
   * DASHBOARD, and it matters because the pending follow-up has just moved
   * between two reps' Student follow-ups sections. Deliberately not
   * `revalidatePath("/", "layout")` — nothing in the shell depends on a lead.
   */
  revalidatePath("/student-leads");
  revalidatePath(`/student-leads/${parsed.data.institute_id}`);
  revalidatePath("/");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message:
      "Reassigned. It now belongs to that rep, and any follow-up still owed moved with it.",
  };
}
