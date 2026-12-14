"use server";

import { z } from "zod";

import { getCurrentUser, isStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import { listCallStatusCatalogue, listStatusCatalogue } from "@/lib/statuses";
import {
  readVisitHistoryRows,
  shapeVisitHistory,
  type ShapedVisitHistoryRow,
} from "@/lib/visit-history";
import type { StatusCatalogue } from "@/lib/validation/institute";

/**
 * One institute's VISITS, fetched for a client component.
 *
 * ⚠ IT IS THE LIST BEHIND "TOTAL VISITS", AND THAT IS A PROMISE. The two
 * surfaces that render it — the Daily Field Activity drill-down and the
 * Complete Visit Report — both print a lifetime count of completed arrivals
 * beside it, and `readVisitHistoryRows()` is that count's own query with the
 * rows asked for instead of the number. See `visit-history.ts` for why the
 * query lives there and not here: one function, shared with the integration
 * test that asserts `rows.length === institute_visit_count` for an admin, a
 * team lead and a rep.
 *
 * ⚠ IT REPLACED A STATUS JOURNEY, deliberately. This section used to render
 * `institute_status_history` — a second door onto `/institutes/[id]`'s
 * timeline. It answered a question nobody on these two screens had asked
 * ("when did this school go cold?") and could not answer the one they had
 * ("what happened on the other four visits?"): a visit that set the same
 * status twice left no line at all, so the journey was always shorter than the
 * count above it and there was nothing on screen to explain the gap. Worse, the
 * history table's select policy is owner-scoped through
 * `institutes.registered_by` (0042), so a team lead reading a supervised rep's
 * arrival at a school somebody else registered saw an EMPTY journey beside a
 * non-zero count. The visits are the thing both screens are about.
 *
 * ⚠ WHICH IS WHY THE CURRENT STATUS IS STILL CARRIED. The timeline had a
 * "Current" marker and the list has no natural place for one — the newest
 * VISIT's status is not the same claim as where the school stands today, since
 * a call can move it (0072) and another rep's visit can supersede it. So
 * `institutes.status` and `call_status` come back separately and are rendered
 * above the list, labelled for what they are.
 *
 * ⚠ IT IS FETCHED LAZILY, PER RECORD, AND THAT IS A REQUIREMENT. The panel
 * shows 25 records at a time; reading a history for each of them on open would
 * be 25 round trips to fill a section nobody has expanded. The component only
 * calls this when a reader opens that record's section, and keeps the answer.
 *
 * ⚠ THE GATE IS "SIGNED IN", NOT "STAFF", and the difference is deliberate —
 * the same reasoning the action this replaces carried. `fetchVisitReport()`
 * beside it is `requireStaff()` because the activity report is a supervisor's
 * screen, but this also feeds the Complete Visit Report, which a REP opens for
 * their own visit from `/pending/[id]`. Every read below goes through RLS as
 * the caller, so "signed in" is the only gate that is this action's to apply:
 * `daily_plans_select` and `visits_select` are both `supervises(member)`,
 * which is what makes an admin's list, a lead's list and a rep's list three
 * different and three correct answers — and the reason none of this may ever
 * become a service-role or SECURITY DEFINER read.
 *
 * A refusal comes back as a sentence rather than a throw: these sections sit
 * inside two nested overlays on the activity report, and a reader who expanded
 * a disclosure must not lose the drill-down to an error boundary.
 */
export interface InstituteVisitHistoryView {
  /** Newest first. Numbered ascending — see `shapeVisitHistory()`. */
  visits: ShapedVisitHistoryRow[];
  /** Where the VISIT track stands now. Null when nobody has set one. */
  currentStatus: string | null;
  /** The same question for the CALL track (0072). */
  currentCallStatus: string | null;
  catalogue: StatusCatalogue;
  /** A second list since 0070, not an alias — see `CallHistory`. */
  callCatalogue: StatusCatalogue;
  /**
   * Whether the reader is an admin or a team lead, so a row's link to the full
   * report can point at `/review/[id]` rather than `/pending/[id]`.
   *
   * ⚠ IT TRAVELS WITH THE ANSWER RATHER THAN AS A PROP. `ReportView` is a
   * shared component — rendered by two server pages AND by a client dialog —
   * so it has no `user` of its own to pass down, and the one place that
   * already knows is this action, which had to ask for the session anyway.
   * It decides a DESTINATION and nothing else: both pages gate themselves and
   * `getVisitReport()` only ever returns a visit RLS allows.
   */
  readerIsStaff: boolean;
}

export type InstituteVisitHistoryResult =
  | { ok: true; history: InstituteVisitHistoryView }
  | { ok: false; error: string };

export async function fetchInstituteVisitHistory(
  instituteId: string,
): Promise<InstituteVisitHistoryResult> {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: "Your session has expired. Please sign in again." };
  }

  /*
   * Shape-checked before it reaches the query. A malformed id would otherwise
   * become a Postgres 22P02, logged as if something had gone wrong, to answer
   * a question that could be settled here for nothing.
   */
  if (!z.uuid().safeParse(instituteId).success) {
    return { ok: false, error: "That is not an institute we can look up." };
  }

  const supabase = await createClient();

  /*
   * All four at once. The two catalogues are ten rows each and deliberately
   * uncached (see statuses.ts), so a status an admin added this morning
   * colours correctly here too.
   */
  const [rows, current, catalogue, callCatalogue] = await Promise.all([
    readVisitHistoryRows(supabase, instituteId),
    supabase
      .from("institutes")
      .select("status, call_status")
      .eq("id", instituteId)
      .maybeSingle(),
    listStatusCatalogue(),
    listCallStatusCatalogue(),
  ]);

  if (!rows.ok) {
    return { ok: false, error: "We could not load this institute's visit history." };
  }

  /*
   * A null row here is NOT an error and must not read as one. `institutes` is
   * campus-scoped (0065's three doors), so an institute outside the reader's
   * campus comes back as null data with no error — and the VISITS are still
   * readable, because `daily_plans_select` asks about the member rather than
   * the place. The list then renders in full with no "Current status" line,
   * which is the honest answer: we know what happened, not where it stands.
   */
  if (current.error) logError("visit-history:current", current.error);

  return {
    ok: true,
    history: {
      visits: shapeVisitHistory(rows.rows),
      currentStatus: current.data?.status ?? null,
      currentCallStatus: current.data?.call_status ?? null,
      catalogue,
      callCatalogue,
      readerIsStaff: isStaff(user),
    },
  };
}
