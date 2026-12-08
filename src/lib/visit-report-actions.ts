"use server";

import { z } from "zod";

import { requireStaff } from "@/lib/admin";
import { getVisitReport, type VisitReport } from "@/lib/closing-report";

/**
 * One filed visit report, fetched for a client component.
 *
 * ⚠ WHY AN ACTION AND NOT A BROWSER QUERY. The drill-down beside this one
 * (`getFieldActivityDetail`) reads straight from the browser client, and that
 * is fine because it is one RPC over plain columns. A report is not: it signs
 * the photo URL, reads `place_cache` for the area name and lifts the arrival
 * and departure off the plan row, and `closing-report.ts` is `server-only` for
 * exactly those reasons. So the panel asks the server for the same thing
 * `/review/[id]` renders, rather than growing a second, thinner report.
 *
 * ⚠ NOTHING IS WIDENED HERE. `requireStaff()` is the gate `/review/[id]`
 * already uses — admin or team lead — and `getVisitReport()` is called
 * UNCHANGED, so RLS still decides which visits come back and a lead still sees
 * only the reps `supervises()` lets them read. This action is a second door to
 * one room, not a second room.
 *
 * A refusal comes back as a sentence rather than a throw: the dialog that calls
 * this prints it inline, because a reader who clicked a row in a drill-down
 * should not lose the drill-down to an error boundary.
 */
export type VisitReportResult =
  | { ok: true; report: VisitReport }
  | { ok: false; error: string };

export async function fetchVisitReport(visitId: string): Promise<VisitReportResult> {
  const gate = await requireStaff();
  if (!gate.ok) return { ok: false, error: gate.error };

  /*
   * Shape-checked before it reaches the query. A malformed id would otherwise
   * become a Postgres 22P02, logged as if something had gone wrong, to answer
   * a question that could be settled here for nothing.
   */
  if (!z.uuid().safeParse(visitId).success) {
    return { ok: false, error: "That is not a visit we can look up." };
  }

  const report = await getVisitReport(visitId);
  if (!report) {
    // Missing, or readable by somebody else — deliberately one sentence for
    // both, so the dialog is not an existence oracle for visits out of scope.
    return { ok: false, error: "We could not load that visit report." };
  }
  return { ok: true, report };
}
