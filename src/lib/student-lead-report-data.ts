import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import {
  type StudentLeadGrouping,
  type StudentLeadReportFilters,
  type StudentLeadReportGroup,
} from "@/lib/student-lead-report";

/**
 * The one call that fetches the student lead report.
 *
 * ⚠ IT TAKES A CLIENT RATHER THAN MAKING ONE, so the page and the export route
 * share a function and therefore share an answer. The route passes
 * `gate.supabase` — the signed-in caller's own client, never an elevated key —
 * which is what keeps `student_lead_report()`'s `supervises()` clause the
 * boundary. `buildTargetAchievementExport()` takes its client the same way and
 * its route's header spells out the rule: "TWO LOCKS, AND THE SECOND IS THE
 * REAL ONE ... that function is SECURITY DEFINER, so it reads regardless of
 * who asks; WHO asks is the whole of what narrows it, which is exactly why
 * this route must not widen the key."
 *
 * ⚠ AND NOTHING HERE RE-SCOPES. No `.eq("rep_id", …)`, no campus filter of its
 * own: which rows the RPC counts is `supervises(sl.rep_id)`'s answer, and an
 * app-side copy would be a second, weaker version of a rule that already
 * exists and is free to drift from it. The optional filters below NARROW what
 * the caller asked for; they never widen it.
 */

interface RawGroup {
  group_id: string | null;
  group_label: string | null;
  total: number | null;
  new_leads: number | null;
  open_leads: number | null;
  closed_leads: number | null;
  interested: number | null;
  confirmed_admissions: number | null;
  pending_follow_ups: number | null;
  overdue_follow_ups: number | null;
}

export type StudentLeadReportResult =
  | { ok: true; groups: StudentLeadReportGroup[] }
  | { ok: false; error: string };

export async function getStudentLeadReport(
  supabase: SupabaseClient,
  filters: StudentLeadReportFilters,
  grouping: StudentLeadGrouping,
): Promise<StudentLeadReportResult> {
  const { data, error } = await supabase.rpc("student_lead_report", {
    p_from: filters.from,
    p_to: filters.to,
    p_campus: filters.campus,
    p_team_lead: filters.teamLead,
    p_rep: filters.rep,
    p_program: filters.program,
    p_status: filters.status,
    p_group_by: grouping,
  });

  if (error) {
    logError("student-lead-report", error);
    /*
     * 42501 is the RPC's own refusal for a caller who is neither an admin nor
     * a team lead. Mapped by CODE rather than message, so no database wording
     * reaches a screen — the rule `visit-actions.ts` states. It is only
     * reachable by a rep typing the URL, since `proxy.ts` already turns them
     * away, which is why it reads as a plain refusal rather than an apology.
     */
    if (error.code === "42501") {
      return {
        ok: false,
        error: "Only an admin or a team lead can view this report.",
      };
    }
    return { ok: false, error: "We could not load the student lead report." };
  }

  return {
    ok: true,
    groups: ((data ?? []) as RawGroup[]).map((row) => ({
      groupId: row.group_id,
      /*
       * A null label is a group whose name could not be resolved — a lead with
       * no programme is the realistic one, and 0090 already coalesces that arm
       * to "No programme". This is the backstop for the others: a rep, campus
       * or status row that has gone. It reads honestly rather than rendering
       * an empty cell nobody can interpret.
       */
      groupLabel: row.group_label ?? "Unknown",
      total: row.total ?? 0,
      newLeads: row.new_leads ?? 0,
      openLeads: row.open_leads ?? 0,
      closedLeads: row.closed_leads ?? 0,
      interested: row.interested ?? 0,
      confirmedAdmissions: row.confirmed_admissions ?? 0,
      pendingFollowUps: row.pending_follow_ups ?? 0,
      overdueFollowUps: row.overdue_follow_ups ?? 0,
    })),
  };
}

/** The page's own client, for the server component that renders it. */
export async function getStudentLeadReportForPage(
  filters: StudentLeadReportFilters,
  grouping: StudentLeadGrouping,
): Promise<StudentLeadReportResult> {
  return getStudentLeadReport(await createClient(), filters, grouping);
}
