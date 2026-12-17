import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

/**
 * The staff leads summary: per rep, per source, how many and what split.
 *
 * ⚠ THIS FILE NEVER SEES A LEAD. `leads_report()` (migration 0079, widened by
 * 0082) returns eight columns — two identifiers and six integers — and there is
 * no contact detail anywhere in the shape to withhold, mask or forget to
 * withhold. That is the whole reason a team lead may read this at all, and it is
 * why the report is a separate RPC rather than a grouping applied to
 * `my_leads()` or to a widened policy on `leads`: either of those would have put
 * four hundred and eighty phone numbers into the payload of a screen that
 * renders counts. 0082 widened the shape by two INTEGERS and that property is
 * unchanged — its §4c re-asserts the negative check 0079 wrote.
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
 *
 * ⚠ THE MAPPING TABLE IS WIDER THAN THIS REPORT, ON PURPOSE. `lead_sources_select`
 * and `lead_source_reps_select` (0078 §4) are `is_admin() or is_team_lead() or
 * …`, with no `supervises()` in either — so a team lead can read the WHOLE
 * source catalogue and the whole source-to-rep mapping, including reps they do
 * not supervise. The Leads audit raised it; it is intended and it stays.
 *
 * The distinction is between organisational metadata and figures. A source
 * NAME and a rep ID are the shape of the team — who covers which channel —
 * which every supervisor can already see on /team and which tells them nothing
 * about any lead. The FIGURES are the scoped thing, and they are scoped one
 * function away: `leads_report()`'s `where public.supervises(m.rep_id)` is what
 * decides whose totals a team lead reads, and the audit confirmed it holds (a
 * team lead saw their two reps' rows and not a third rep's). Contact detail is
 * narrower still and is not in this shape at all.
 *
 * So the asymmetry is deliberate: see WHO works a source, see FIGURES only for
 * the people you supervise, see a phone number never. Adding `supervises()` to
 * those two policies would break the Sources tab for nobody's benefit — a team
 * lead has no write path to the mapping either way, since every insert, update
 * and delete policy on both tables is a bare `is_admin()`.
 */

/** One row of `leads_report()`, exactly as the RPC returns it. */
export interface LeadsReportRow {
  rep_id: string;
  rep_name: string | null;
  source_name: string;
  total: number;
  approved: number;
  pending: number;
  /**
   * The two counts migration 0082 added, and they are NOT a payment split.
   *
   * `admission` counts `leads.admission_status ilike 'Admitted'` (the column is
   * 0078's) and `verified` counts `leads.verification_status ilike 'Verified'`
   * (0081's). Neither predicate mentions `payment_status`: a lead may be
   * Admitted with payment still pending, so these are different questions about
   * the same person and neither is derivable from `approved`.
   *
   * ⚠ BOTH READ 0 UNTIL THE CLIENT'S EXPORT CARRIES THOSE COLUMNS, and that is
   * the expected state rather than a bug — both are free text out of their CRM
   * and both are empty in every environment today. A zero means "the upload did
   * not carry that value". The one wrong fix is pointing either at
   * `payment_status` because that column has data; 0082 §4e asserts in SQL that
   * nobody has.
   *
   * Like the payment pair they are `ilike` on a bare literal with no wildcards,
   * so anything unrecognised is in `total` and in neither — `admission <= total`
   * and `verified <= total` always. Unlike the payment pair the remainder is NOT
   * surfaced: see `LeadsReportSource` for why there is no `other` twin here.
   */
  admission: number;
  verified: number;
}

export interface LeadsReportSource {
  sourceName: string;
  total: number;
  approved: number;
  pending: number;
  admission: number;
  verified: number;
  /**
   * Everything that is neither approved nor pending.
   *
   * Derived rather than returned by the RPC, and that is the honest way round:
   * the database counts the two statuses the client named and `total`, so this
   * is arithmetic on figures that already reconcile. A third column in SQL
   * would be a bucket the client never asked for and a second place for the
   * vocabulary to drift.
   *
   * ⚠ IT IS THE PAYMENT REMAINDER AND NOTHING ELSE — THERE IS NO `notAdmitted`
   * OR `notVerified` TWIN, DELIBERATELY. `other` exists because `approved` and
   * `pending` are a SPLIT: they are meant to partition the payment statuses,
   * so a leftover means an unrecognised value and the screen has to account for
   * the gap or it looks broken. `admission` and `verified` are not a split and
   * never were — each is one count of one state, and `total - admission` is
   * simply "every lead not yet Admitted", which is the normal condition of a
   * pipeline rather than a discrepancy. Deriving and rendering it would invent a
   * figure the client never asked for and imply the two were exhaustive.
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
  admission: number;
  verified: number;
  other: number;
}

export interface LeadsReportModel {
  reps: LeadsReportRep[];
  /**
   * Every rep summed — the figures the client reads first.
   *
   * Rendered twice on `/leads/report` and that is not a duplication to tidy
   * away: once as the summary tiles at the top, which are what somebody opening
   * the screen reads, and once as the grand-total row at the foot, which is
   * where a reader who has just worked down the per-rep cards expects the sum to
   * be. Both read THESE fields, so the two cannot disagree — the failure worth
   * preventing is a footer that re-sums `reps` itself and drifts from the tiles.
   */
  total: number;
  approved: number;
  pending: number;
  admission: number;
  verified: number;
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
 * `admission` AND `verified` ARE SUMMED AND NEVER DERIVED. They arrive counted
 * from the lead's own fields (migration 0082) and this function only adds them
 * up — per rep, then across reps. They are additive over a disjoint partition:
 * the RPC's rows are grouped by rep AND source, and a lead belongs to exactly
 * one source, so no lead is counted into two rows and summing cannot
 * double-count. `other` is the one figure here that is arithmetic rather than a
 * sum, and `LeadsReportSource` says why it has no twin for these two.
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
      // ⚠ PASSED THROUGH, NOT DERIVED, UNLIKE `other` BELOW. Both come straight
      // off the RPC, which counts them from the lead's own `admission_status`
      // and `verification_status`. There is no arithmetic to do and none that
      // would be correct: neither is a remainder of the other, and neither can
      // be computed from `total`, `approved` or `pending`.
      admission: row.admission,
      verified: row.verified,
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
      existing.admission += source.admission;
      existing.verified += source.verified;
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
      admission: source.admission,
      verified: source.verified,
      other: source.other,
    });
  }

  const reps = [...byRep.values()];

  return {
    reps,
    total: reps.reduce((sum, rep) => sum + rep.total, 0),
    approved: reps.reduce((sum, rep) => sum + rep.approved, 0),
    pending: reps.reduce((sum, rep) => sum + rep.pending, 0),
    admission: reps.reduce((sum, rep) => sum + rep.admission, 0),
    verified: reps.reduce((sum, rep) => sum + rep.verified, 0),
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
