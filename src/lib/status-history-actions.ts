"use server";

import { z } from "zod";

import { getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getInstituteStatusHistory } from "@/lib/institutes";
import { logError } from "@/lib/errors";
import { listCallStatusCatalogue, listStatusCatalogue } from "@/lib/statuses";
import type { StatusChange } from "@/lib/status-history";
import type { StatusCatalogue } from "@/lib/validation/institute";

/**
 * One institute's status journey, fetched for a client component.
 *
 * ⚠ A SECOND DOOR TO ONE ROOM, NOT A SECOND ROOM. `/institutes/[id]` already
 * renders this exact timeline from `getInstituteStatusHistory()` and the two
 * vocabularies; the Daily Field Activity drill-down and the Complete Visit
 * Report are client trees, so they cannot call a `server-only` loader
 * themselves. This wraps the SAME loader, UNCHANGED, rather than growing a
 * thinner second history that could disagree with the institute page about
 * when a school went cold.
 *
 * ⚠ IT IS FETCHED LAZILY, PER RECORD, AND THAT IS A REQUIREMENT. The panel
 * shows 25 records at a time. Reading a history for each of them on open would
 * be 25 round trips — each one two history reads plus a profiles read — to fill
 * a section nobody has asked to see. So the component that calls this only
 * calls it when a reader expands that record's section, and remembers the
 * answer afterwards.
 *
 * ⚠ THE GATE IS "SIGNED IN", NOT "STAFF", and the difference is deliberate.
 * `fetchVisitReport()` beside this one is `requireStaff()` because the Daily
 * Field Activity report is a supervisor's screen — but this action also feeds
 * the Complete Visit Report, which a REP opens for their own visit from
 * `/pending/[id]`. Both status-history tables' select policies are
 * `using (true)` (0011, 0072) and `/institutes/[id]` has always shown a rep
 * this very timeline, so a staff gate here would refuse a reader the database
 * is happy to answer and would do it on a screen they are already looking at.
 *
 * ⚠ AND NOTHING IS WIDENED. Every read below goes through RLS as the caller:
 * the two history tables, `profiles` for the changer names, `institutes` for
 * where the two tracks stand now (campus-scoped, so an institute outside the
 * reader's campus simply comes back null and no line is marked "Current"), and
 * `institute_statuses` / `call_statuses` for the vocabularies, which are
 * campus-scoped themselves since 0065.
 *
 * A refusal comes back as a sentence rather than a throw: the sections that
 * call this are inside two nested overlays, and a reader who expanded a
 * disclosure should not lose the drill-down to an error boundary.
 */
export interface InstituteStatusHistoryView {
  changes: StatusChange[];
  /** Where the VISIT track stands now. Null when nobody has set one. */
  currentStatus: string | null;
  /** The same question for the CALL track (0072). */
  currentCallStatus: string | null;
  catalogue: StatusCatalogue;
  /** A second list since 0070, not an alias. */
  callCatalogue: StatusCatalogue;
}

export type InstituteStatusHistoryResult =
  | { ok: true; history: InstituteStatusHistoryView }
  | { ok: false; error: string };

export async function fetchInstituteStatusHistory(
  instituteId: string,
): Promise<InstituteStatusHistoryResult> {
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
   * All four at once. The history is two reads plus a names read inside
   * `getInstituteStatusHistory()`; the two catalogues are ten rows each and
   * deliberately uncached (see statuses.ts), so a status an admin added this
   * morning colours correctly here too.
   */
  const [history, current, catalogue, callCatalogue] = await Promise.all([
    getInstituteStatusHistory(instituteId),
    supabase
      .from("institutes")
      .select("status, call_status")
      .eq("id", instituteId)
      .maybeSingle(),
    listStatusCatalogue(),
    listCallStatusCatalogue(),
  ]);

  if (!history.ok) {
    return { ok: false, error: "We could not load this institute's status history." };
  }

  /*
   * A null row here is NOT an error and must not read as one. `institutes` is
   * campus-scoped (0065's three doors), so an institute outside the reader's
   * campus comes back as null data with no error — and the journey itself is
   * still readable, because both history tables are `using (true)`. The
   * timeline then renders every change and marks none of them "Current", which
   * is the honest answer: we know what happened, not where it stands.
   */
  if (current.error) logError("status-history:current", current.error);

  return {
    ok: true,
    history: {
      changes: history.changes,
      currentStatus: current.data?.status ?? null,
      currentCallStatus: current.data?.call_status ?? null,
      catalogue,
      callCatalogue,
    },
  };
}
