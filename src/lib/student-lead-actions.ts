"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, isAdmin, isRep } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELDS } from "@/lib/visit-form-state";
import { fieldErrorsFrom, textOf } from "@/lib/validation/admin";
import type { AdminState } from "@/lib/admin-form-state";
import { listStudentLeadCatalogue } from "@/lib/student-leads";
import {
  makeStudentLeadSchema,
  makeStudentStatusChangeSchema,
} from "@/lib/validation/student-lead";

/**
 * Every write a rep makes to a student lead.
 *
 * ⚠ ONLY `export async function` IN THIS FILE — `use-server-exports.test.ts`
 * is what fails rather than explains, and the two outages it records are why.
 * The schemas, the column list and every type live in
 * `validation/student-lead.ts` and `student-lead-table.ts`, which the client
 * components import directly.
 *
 * ⚠ EVERY ACTION RE-BUILDS THE SCHEMA FROM THE LOADED CATALOGUE, and never
 * from a hard-coded list. `makeStudentLeadSchema(catalogue)` is a factory for
 * `makeVisitSchema()`'s reason: the statuses live in a table an admin extends,
 * so a schema holding a list would refuse the very status the database just
 * accepted. Re-reading the catalogue here rather than trusting what the form
 * was rendered with also closes the stale-page case — a status retired while a
 * rep had the form open is refused with a sentence rather than a 23503.
 *
 * ⚠ AND EVERY WRITE GOES THROUGH AN RPC, never a bare `.insert()`. Creating a
 * lead touches `student_leads` and `student_follow_ups`; changing a status
 * touches both plus the history the trigger writes. "A write that touches more
 * than one table goes through a Postgres function so it is one transaction" is
 * CLAUDE.md's rule, and the RPCs are SECURITY INVOKER so section 6's policies
 * still apply inside them.
 *
 * ⚠ NO SERVICE-ROLE CLIENT ANYWHERE. A rep writing their own row is exactly
 * what RLS is for.
 */

const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * The FO codes 0088's RPCs raise, mapped by CODE and never by message text —
 * the rule `visit-actions.ts` states, so no database wording ever reaches a
 * rep's screen. FO047 and FO048 come from the two triggers and are the two a
 * rep can actually cause.
 */
const STUDENT_LEAD_RPC: Record<string, string> = {
  FO004: "Your session has expired. Please sign in again.",
  FO047: "That sub-status belongs to a different status. Pick one from the chosen status.",
  FO048: "That status leaves this lead open, so a follow-up date is needed.",
  FO049:
    "Your account has no campus, so a lead cannot be filed against one. Ask an admin to set it.",
  FO050: "That lead could not be found, or it is not yours to change.",
  FO051: "That follow-up is not open any more. Reload the page.",
};

function fromRpc(error: { code?: string } | null, fallback: string): string {
  const code = error?.code ?? "";
  return STUDENT_LEAD_RPC[code] ?? toFriendlyMessage(error, fallback);
}

/**
 * The gate every action starts with.
 *
 * A rep or an admin, and `profileStatus === "ready"` through `isRep()` /
 * `isAdmin()` — an unreadable profile degrades to "rep" in `getCurrentUser()`,
 * and both helpers require the row to have loaded, so a failed lookup denies
 * rather than admits. A team lead is turned away here AND by every policy and
 * RPC underneath: they have a campus, so without the explicit refusal they
 * would pass the campus clause and Pass 4's per-rep report would start
 * counting a supervisor's desk work.
 */
async function gate(): Promise<
  | { ok: true; userId: string }
  | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: "Your session has expired. Please sign in again." };
  }
  if (!isRep(user) && !isAdmin(user)) {
    return { ok: false, error: "Only a rep or an admin can manage student leads." };
  }
  return { ok: true, userId: user.id };
}

/**
 * Both surfaces a write can show up on.
 *
 * `/student-leads` is the list, `/` is the dashboard's Student Follow-Ups
 * section — a status change moves a row between its buckets, and a dashboard
 * still showing yesterday's bucket after the rep just changed it reads as a
 * failed save. Deliberately NOT `revalidatePath("/", "layout")`: nothing in
 * the shell or the nav depends on a lead, and invalidating the layout would
 * re-render every screen for a row on two of them.
 */
function revalidateStudentLeads() {
  revalidatePath("/student-leads");
  revalidatePath("/");
}

/* ------------------------------------------------------------------ */
/* Create and edit                                                     */
/* ------------------------------------------------------------------ */

/**
 * Add a student lead.
 *
 * REDIRECTS ON SUCCESS rather than returning a message, which is the one place
 * this differs from the Settings actions. A rep who has just filled in six
 * fields wants the lead, not a green strip above an empty form — and the
 * redirect is what makes the back button behave, since re-submitting a
 * creation form is how a duplicate person ends up in the pipeline.
 *
 * ⚠ `redirect()` THROWS, so it is called OUTSIDE the try/catch-shaped error
 * handling above it and after every write has committed. Next implements it as
 * a control-flow exception; swallowing that would turn a successful save into
 * "something went wrong".
 */
export async function createStudentLead(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  const catalogue = await listStudentLeadCatalogue();
  const parsed = makeStudentLeadSchema(catalogue).safeParse({
    student_name: textOf(formData, "student_name"),
    mobile: textOf(formData, "mobile"),
    email: textOf(formData, "email"),
    program_id: textOf(formData, "program_id"),
    status_id: textOf(formData, "status_id"),
    sub_status_id: textOf(formData, "sub_status_id"),
    follow_up_date: textOf(formData, "follow_up_date"),
    remarks: textOf(formData, "remarks"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_student_lead", {
    p_student_name: parsed.data.student_name,
    p_status_id: parsed.data.status_id,
    p_program_id: parsed.data.program_id,
    p_sub_status_id: parsed.data.sub_status_id,
    p_mobile: parsed.data.mobile,
    p_email: parsed.data.email,
    /*
     * A CLOSED status sends no date even if the hidden field still carries
     * one. The control is hidden the moment a closed status is picked, but a
     * rep who filled it in first leaves a value behind in the DOM — and 0088
     * nulls it anyway, so sending it would make the history record a date
     * being set and immediately cleared.
     */
    p_follow_up_date: isOpen(catalogue.statuses, parsed.data.status_id)
      ? parsed.data.follow_up_date
      : null,
    p_remarks: parsed.data.remarks,
    // A rep's campus comes from my_campus() inside the RPC. Null here is not
    // an omission: for an admin the RPC requires it and raises FO049, which is
    // the honest refusal until Pass 3 gives them a campus picker.
    p_campus_id: null,
  });

  if (error) {
    logError("student-leads:create", error);
    return denied(fromRpc(error, "We could not add that lead."));
  }

  revalidateStudentLeads();
  redirect("/student-leads");
}

/** The catalogue's own answer, without importing the whole validation module's surface twice. */
function isOpen(
  statuses: readonly { id: string; category: string }[],
  statusId: string,
): boolean {
  return statuses.find((row) => row.id === statusId)?.category === "open";
}

/**
 * Edit a lead's details.
 *
 * ⚠ IT DOES NOT TOUCH THE STATUS, matching `update_student_lead()`'s own
 * split. Changing a status opens or closes a follow-up; folding it in here
 * would mean every correction of a misspelled name ran the automation and took
 * the advisory lock. `changeStudentLeadStatus()` below is the one path.
 */
export async function updateStudentLead(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  const leadId = textOf(formData, "lead_id");
  if (!leadId) return denied("That lead could not be identified.");

  const catalogue = await listStudentLeadCatalogue();
  /*
   * ⚠ THE STATUS IS POSTED AND VALIDATED BUT NOT WRITTEN, and that is on
   * purpose rather than an oversight. The schema's follow-up-date rule needs
   * to know whether the lead's CURRENT status is open — a rep editing an open
   * lead must not be able to clear its date — so the form carries the status
   * it was rendered with, the schema judges the pair, and
   * `update_student_lead()` ignores it. Writing it here would be a second
   * status writer, which is exactly what the RPC split exists to prevent.
   */
  const parsed = makeStudentLeadSchema(catalogue).safeParse({
    student_name: textOf(formData, "student_name"),
    mobile: textOf(formData, "mobile"),
    email: textOf(formData, "email"),
    program_id: textOf(formData, "program_id"),
    status_id: textOf(formData, "status_id"),
    sub_status_id: textOf(formData, "sub_status_id"),
    follow_up_date: textOf(formData, "follow_up_date"),
    remarks: textOf(formData, "remarks"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_student_lead", {
    p_lead_id: leadId,
    p_student_name: parsed.data.student_name,
    p_program_id: parsed.data.program_id,
    p_mobile: parsed.data.mobile,
    p_email: parsed.data.email,
    p_follow_up_date: parsed.data.follow_up_date,
    p_remarks: parsed.data.remarks,
  });

  if (error) {
    logError("student-leads:update", error);
    return denied(fromRpc(error, "We could not save that lead."));
  }

  revalidateStudentLeads();
  revalidatePath(`/student-leads/${leadId}`);
  return { error: null, fieldErrors: {}, ok: true, message: "Saved." };
}

/* ------------------------------------------------------------------ */
/* The status change, which is the automation                          */
/* ------------------------------------------------------------------ */

/**
 * Move a lead to another status, with the follow-up that follows from it.
 *
 * All of the behaviour is `change_student_lead_status()`'s: an OPEN status
 * leaves exactly one pending follow-up carrying the given date, a CLOSED one
 * closes any pending follow-up and nulls the lead's date, and every change
 * lands in the history through the trigger. This validates and reports.
 *
 * THE REOPEN CASE NEEDS NOTHING SPECIAL HERE, which is the point of 0088
 * nulling the date on close: the schema's ordinary open-status rule asks for a
 * date, and FO048 is the backstop. There is no "is this a reopen" branch
 * anywhere, in TypeScript or in SQL.
 */
export async function changeStudentLeadStatus(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  const catalogue = await listStudentLeadCatalogue();
  const parsed = makeStudentStatusChangeSchema(catalogue).safeParse({
    lead_id: textOf(formData, "lead_id"),
    status_id: textOf(formData, "status_id"),
    sub_status_id: textOf(formData, "sub_status_id"),
    follow_up_date: textOf(formData, "follow_up_date"),
    remarks: textOf(formData, "remarks"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("change_student_lead_status", {
    p_lead_id: parsed.data.lead_id,
    p_status_id: parsed.data.status_id,
    p_sub_status_id: parsed.data.sub_status_id,
    p_follow_up_date: isOpen(catalogue.statuses, parsed.data.status_id)
      ? parsed.data.follow_up_date
      : null,
    p_remarks: parsed.data.remarks,
  });

  if (error) {
    logError("student-leads:status", error);
    return denied(fromRpc(error, "We could not change that lead's status."));
  }

  revalidateStudentLeads();
  revalidatePath(`/student-leads/${parsed.data.lead_id}`);
  return { error: null, fieldErrors: {}, ok: true, message: "Status updated." };
}

/**
 * Update just the remarks, from a dashboard row.
 *
 * ⚠ IT GOES THROUGH `update_student_lead()` WITH THE LEAD'S CURRENT VALUES
 * RATHER THAN A BARE `.update({ remarks })`, which looks like the long way
 * round and is not. A bare update would be a second writer on a table whose
 * every other change is recorded and serialised; going through the RPC keeps
 * the `for update` lock, the history trigger and the follow-up sync in one
 * place. The values are read here rather than posted, so a dashboard row — a
 * single textarea — cannot carry a stale name or date back over the lead.
 */
export async function updateStudentLeadRemarks(
  leadId: string,
  remarks: string,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("student_leads")
    .select("student_name, program_id, mobile, email, follow_up_date")
    .eq("id", leadId)
    .maybeSingle();

  if (readError || !current) {
    if (readError) logError("student-leads:remarks-read", readError);
    return denied("That lead could not be found, or it is not yours to change.");
  }

  const trimmed = remarks.trim().slice(0, 2000);
  const { error } = await supabase.rpc("update_student_lead", {
    p_lead_id: leadId,
    p_student_name: current.student_name,
    p_program_id: current.program_id,
    p_mobile: current.mobile,
    p_email: current.email,
    p_follow_up_date: current.follow_up_date,
    p_remarks: trimmed === "" ? null : trimmed,
  });

  if (error) {
    logError("student-leads:remarks", error);
    return denied(fromRpc(error, "We could not save those remarks."));
  }

  revalidateStudentLeads();
  revalidatePath(`/student-leads/${leadId}`);
  return { error: null, fieldErrors: {}, ok: true, message: "Remarks saved." };
}

/* ------------------------------------------------------------------ */
/* The follow-up itself                                                */
/* ------------------------------------------------------------------ */

/**
 * Mark one follow-up done.
 *
 * Through `complete_student_follow_up()` rather than a bare UPDATE, because
 * `student_follow_ups_update` permits a rep to set ANY state on their own
 * rows — including reopening one a closed status closed, behind the status's
 * back. The RPC refuses anything not currently pending, which is also what
 * makes a double tap report honestly instead of silently doing nothing.
 */
export async function completeStudentFollowUp(
  followUpId: string,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  const supabase = await createClient();
  const { error } = await supabase.rpc("complete_student_follow_up", {
    p_follow_up_id: followUpId,
  });

  if (error) {
    logError("student-leads:complete-follow-up", error);
    return denied(fromRpc(error, "We could not close that follow-up."));
  }

  revalidateStudentLeads();
  return { error: null, fieldErrors: {}, ok: true, message: "Follow-up closed." };
}

/**
 * Move a pending follow-up to another day, without changing the status.
 *
 * "Schedule next" from a dashboard row. It writes the LEAD's date through
 * `update_student_lead()`, which carries the pending follow-up with it — so
 * the lead and the row a rep is looking at cannot end up on different days.
 * Rescheduling a follow-up by writing `student_follow_ups.due_date` directly
 * would do exactly that.
 */
export async function rescheduleStudentFollowUp(
  leadId: string,
  dueDate: string,
): Promise<AdminState> {
  const allowed = await gate();
  if (!allowed.ok) return denied(allowed.error);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return denied("Choose a valid date.");
  }

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("student_leads")
    .select("student_name, program_id, mobile, email, remarks")
    .eq("id", leadId)
    .maybeSingle();

  if (readError || !current) {
    if (readError) logError("student-leads:reschedule-read", readError);
    return denied("That lead could not be found, or it is not yours to change.");
  }

  const { error } = await supabase.rpc("update_student_lead", {
    p_lead_id: leadId,
    p_student_name: current.student_name,
    p_program_id: current.program_id,
    p_mobile: current.mobile,
    p_email: current.email,
    p_follow_up_date: dueDate,
    p_remarks: current.remarks,
  });

  if (error) {
    logError("student-leads:reschedule", error);
    return denied(fromRpc(error, "We could not move that follow-up."));
  }

  revalidateStudentLeads();
  revalidatePath(`/student-leads/${leadId}`);
  return { error: null, fieldErrors: {}, ok: true, message: "Follow-up moved." };
}
