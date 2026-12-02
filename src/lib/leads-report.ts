import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

/**
 * The staff leads summary: per rep, per source, how many and what payment split.
 *
 * ⚠ THIS FILE NEVER SEES A LEAD. `leads_report()` (migration 0079) returns six
 * columns — two identifiers and four integers — and there is no contact detail
 * anywhere in the shape to withhold, mask or forget to withhold. That is the
 * whole reason a team lead may read this at all, and it is why the report is a
 * separate RPC rather than a grouping applied to `my_leads()` or to a widened
 * policy on `leads`: either of those would have put four hundred and eighty
 * phone numbers into the payload of a screen that renders counts.
 *
 * SCOPING IS THE RPC's, AND NOTHING HERE RE-FILTERS. `leads_report()` is
 * SECURITY DEFINER with `where public.supervises(m.rep_id)` as its only
 * boundary: an admin matches every rep, a team lead matches the reps whose
 * `team_lead_id` is them, and a rep matches only themselves — which returns
 * nothing, because `lead_source_reps` maps sources to reps and a rep has no
 * mapping of their own to a lead. So this module does not know or care which
 * role is reading, and `/leads/report`'s `requireStaff()` gate decides who may
 * be on the screen rather than which rows they get. The same division
 * `/activity` states.
 *
 * THE SHAPING IS PURE AND IS TESTED AS SUCH. `shapeLeadsReport()` takes rows
 * and returns groups with no database anywhere near it, which is what lets
 * `tests/unit/leads-report.test.ts` pin the grouping, the subtotals and the
 * third-payment-status case. `getLeadsReport()` is the thin read around it.
 */

/** One row of `leads_report()`, exactly as the RPC returns it. */
export interface LeadsReportRow {
  rep_id: string;
  rep_name: string | null;
  source_name: string;
  total: number;
  approved: number;
  pending: number;
}

export interface LeadsReportSource {
  sourceName: string;
  total: number;
  approved: number;
  pending: number;
  /**
   * Everything that is neither approved nor pending.
   *
   * Derived rather than returned by the RPC, and that is the honest way round:
   * the database counts the two statuses the client named and `total`, so this
   * is arithmetic on figures that already reconcile. A third column in SQL
   * would be a bucket the client never asked for and a second place for the
   * vocabulary to drift.
   */
  other: number;
}

export interface LeadsReportRep {
  repId: string;
  repName: string;
  sources: LeadsReportSource[];
  /** The rep's own line: their sources summed. */
  total: number;
  approved: number;
  pending: number;
  other: number;
}

export interface LeadsReportModel {
  reps: LeadsReportRep[];
  /** Every rep summed — the figure the client reads first. */
  total: number;
  approved: number;
  pending: number;
  other: number;
}

export type LeadsReportResult =
  | { ok: true; model: LeadsReportModel }
  | { ok: false; error: string };

/**
 * Rows into per-rep groups, with a subtotal on each and an overall total.
 *
 * ⚠ GROUPED IN ORDER OF ARRIVAL, NOT RE-SORTED. `leads_report()` already orders
 * by `rep_name nulls last, source_name`, and re-sorting here would mean the
 * screen and the RPC each hold an opinion about order — so the day somebody
 * changes one, the other silently disagrees and nobody can tell which is
 * right. A `Map` preserves insertion order, which is exactly the RPC's order,
 * so this function is a regrouping and never a reordering.
 *
 * `other` IS WHERE AN UNRECOGNISED PAYMENT STATUS GOES. The RPC counts the two
 * values the client named; anything else — a third status, a blank cell, a
 * value their report author renamed — is in `total` and in neither of the
 * other two. Surfacing the remainder as its own number is what stops the
 * screen looking broken when `approved + pending` does not add up to `total`,
 * which it frequently will not.
 *
 * A NULL `rep_name` becomes "Unnamed member", the same fallback
 * `listTeamMembers()` uses. It means a profile row with no name, not a missing
 * rep — `leads_report()` inner-joins `profiles`, so a row exists for every
 * `rep_id` here.
 */
export function shapeLeadsReport(
  rows: readonly LeadsReportRow[],
): LeadsReportModel {
  const byRep = new Map<string, LeadsReportRep>();

  for (const row of rows) {
    const other = row.total - row.approved - row.pending;
    const source: LeadsReportSource = {
      sourceName: row.source_name,
      total: row.total,
      approved: row.approved,
      pending: row.pending,
      // Clamped at zero. It cannot go negative while the RPC's two filtered
      // counts are subsets of `total` — but this is arithmetic on numbers from
      // another process, and a negative count rendered on a client's report is
      // a worse failure than a zero.
      other: other > 0 ? other : 0,
    };

    const existing = byRep.get(row.rep_id);
    if (existing) {
      existing.sources.push(source);
      existing.total += source.total;
      existing.approved += source.approved;
      existing.pending += source.pending;
      existing.other += source.other;
      continue;
    }

    byRep.set(row.rep_id, {
      repId: row.rep_id,
      repName: row.rep_name?.trim() || "Unnamed member",
      sources: [source],
      total: source.total,
      approved: source.approved,
      pending: source.pending,
      other: source.other,
    });
  }

  const reps = [...byRep.values()];

  return {
    reps,
    total: reps.reduce((sum, rep) => sum + rep.total, 0),
    approved: reps.reduce((sum, rep) => sum + rep.approved, 0),
    pending: reps.reduce((sum, rep) => sum + rep.pending, 0),
    other: reps.reduce((sum, rep) => sum + rep.other, 0),
  };
}

export async function getLeadsReport(): Promise<LeadsReportResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leads_report");

  if (error) {
    logError("leads:report", error);
    return {
      ok: false,
      error:
        "We could not load the leads report just now. Please try again in a moment.",
    };
  }

  return { ok: true, model: shapeLeadsReport((data ?? []) as LeadsReportRow[]) };
}
