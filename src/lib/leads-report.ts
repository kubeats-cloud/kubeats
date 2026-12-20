import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

/**
 * The staff leads summary: per rep, per source, how many and what split.
 *
 * ⚠ THIS FILE NEVER SEES A LEAD. `leads_report()` (migration 0079, widened by
 * 0082, one predicate corrected by 0098) returns eight columns — two
 * identifiers and six integers — and there is no contact detail anywhere in the
 * shape to withhold, mask or forget to withhold. That is the whole reason a team
 * lead may read this at all, and it is why the report is a separate RPC rather
 * than a grouping applied to `my_leads()` or to a widened policy on `leads`:
 * either of those would have put four hundred and eighty phone numbers into the
 * payload of a screen that renders counts. 0082 widened the shape by two
 * INTEGERS and 0098 changed one predicate inside it, so that property is
 * unchanged throughout — 0082 §4c and 0098 §4d each re-assert the negative check
 * 0079 wrote.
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
   * 0078's) and `verified` counts the three positive values of
   * `leads.verification_status` (0081's). Neither predicate mentions
   * `payment_status`: a lead may be Admitted with payment still pending, so
   * these are different questions about the same person and neither is
   * derivable from `approved`.
   *
   * ⚠ THE TWO NO LONGER BEHAVE ALIKE, AND MIGRATION 0098 IS WHY. 0082 wrote
   * both as `ilike` on a bare literal and predicted both would read 0 —
   * truthfully, against the 480-row sample of the day. The client's real export
   * then arrived carrying `verification_status` on all 80,012 rows, and the
   * word it carries is never "Verified" on its own:
   *
   *     NOT VERIFIED   67,842 · BOTH VERIFIED 4,804
   *     MOBILE VERIFIED 4,528 · EMAIL VERIFIED 2,838
   *
   * So `ilike 'Verified'` matched nothing and the screen read 0 while 12,170
   * leads were verified — a wrong figure wearing an empty one's clothes, which
   * is why it survived: 0082's header had already supplied a reason to expect
   * the zero. 0098 counts the three POSITIVE values instead, folded with
   * `upper(btrim(...))` and compared as an `in` list. They do not overlap —
   * the client's own rule emits `BOTH VERIFIED` when both channels are — so the
   * sum is "at least one channel verified", which is what the tile says.
   *
   * ⚠ `admission` STILL READS 0, AND THAT ZERO IS HONEST. The client's
   * fourteen-column export has no Admission Status column at all, so the field
   * is null on every row and no predicate could make the count non-zero. It is
   * not a sibling bug to fix here: what it needs is to render as "Data Not
   * Available" rather than as a figure, which is a screen change. 0098 §4h
   * asserts in SQL that nobody "finished the job" by widening it too, and both
   * 0082 §4e and 0098 §4h assert that neither count has been pointed at
   * `payment_status` — the tempting fix for a column of zeros, because that
   * column has data, and the one that answers a different question under this
   * one's name.
   *
   * Nothing unrecognised is counted by either, so `admission <= total` and
   * `verified <= total` always. Unlike the payment pair the remainder is NOT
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

/**
 * How many rows one `leads_report()` request asks for.
 *
 * ⚠ THIS IS POSTGREST'S OWN CAP, NOT A CHOICE, and it is the same cap and the
 * same reasoning as `MY_LEADS_PAGE` in `lib/leads.ts`. A set-returning RPC is
 * capped at `max_rows` (1,000 on Supabase and in `supabase/config.toml`) and
 * the cap is SILENT — no error, no header this client inspects, just a thousand
 * rows. So the page size is not something to tune: asking for more than the cap
 * gets the cap, and asking for less wastes a round trip.
 *
 * `.range(from, to)` is INCLUSIVE at both ends, which is why the arithmetic
 * below is `from + PAGE - 1` and the "short page" test is `< PAGE`.
 */
const REPORT_PAGE = 1_000;

/**
 * The most rows `getLeadsReport()` will assemble before it stops asking.
 *
 * ⚠ A CEILING, NOT A BUDGET. One row here is one `(source, rep)` MAPPING, not
 * one lead — `leads_report()` groups by rep and source, so the row count is
 * `lead_source_reps` narrowed by `supervises()`, however many leads sit behind
 * it. The client's current catalogue is about 500 sources; at twenty reps and a
 * source each that is ~500 rows, and it would take every source mapped to forty
 * reps apiece to reach this. So hitting it means a mapping mistake, not a large
 * company, and 20,000 is ten pages — far enough away to be unreachable in
 * practice and near enough to stop a pathological mapping turning one page
 * render into a hundred sequential requests.
 */
const REPORT_CEILING = 20_000;

/**
 * Every row of `leads_report()` the caller is allowed to read.
 *
 * ⚠ PAGED, BECAUSE A SET-RETURNING RPC IS SILENTLY TRUNCATED AT 1,000 ROWS.
 * This used to be one bare `rpc("leads_report")` on the premise — never stated,
 * but implied by the 480-row snapshot the feature was built against — that the
 * mapping table was small. `lead_source_reps` is MANY-TO-MANY (0078 §2: a
 * source may be worked by several reps, and `set_source_reps()` writes one row
 * per rep in one call), so its row count is sources × reps-per-source and has
 * nothing to do with how many leads were uploaded.
 *
 * Past 1,000 of those, PostgREST returns exactly 1,000 with no error and no
 * header, and because this screen groups the array below, EVERYTHING
 * downstream inherits the truncation: whole reps vanish from the page, the
 * summary tiles and the grand total are short by whatever was cut, and the
 * printout agrees with the screen while both disagree with the database. There
 * is nothing on the page that could say so.
 *
 * This is the same bug `myLeads()` was fixed for (`lib/leads.ts:147-180`) and
 * the fix is deliberately the same shape, down to the constants' names, so the
 * two read as one pattern rather than two solutions.
 *
 * ⚠ AND `leads_report()` KEEPS ITS EMPTY SIGNATURE. The RPC still takes no
 * arguments: a limit or an offset parameter on a SECURITY DEFINER function is
 * the one knob this schema is better off without, and `.range()` pushes the
 * window into PostgREST's own `Range` header instead — outside the function,
 * where it can narrow what comes back and cannot widen what the function would
 * return. The `supervises()` scoping stays entirely in SQL.
 *
 * ⚠ SEQUENTIAL, NOT PARALLEL, and the RPC's own `order by` is what makes that
 * safe. Each page's bound depends on whether the previous one was short, so
 * there is no count to fan out against — and `leads_report()` ends with
 * `order by p.name nulls last, m.source_name`, which is a TOTAL order over the
 * grouping key, so consecutive windows cannot overlap or skip a row. An
 * unordered paged read is the classic way to assemble a list with duplicates in
 * it and holes where rows used to be.
 *
 * The loop stops on the first SHORT page, so the common case — a few hundred
 * mappings — is exactly one request, as it always was.
 */
export async function getLeadsReport(): Promise<LeadsReportResult> {
  const supabase = await createClient();

  const rows: LeadsReportRow[] = [];

  for (let from = 0; from < REPORT_CEILING; from += REPORT_PAGE) {
    const { data, error } = await supabase
      .rpc("leads_report")
      .range(from, from + REPORT_PAGE - 1);

    if (error) {
      logError("leads:report", error);
      return {
        ok: false,
        error:
          "We could not load the leads report just now. Please try again in a moment.",
      };
    }

    const page = (data ?? []) as LeadsReportRow[];
    rows.push(...page);

    // A short page is the end of the set. An EMPTY page ends it too and is the
    // ordinary case when the total is an exact multiple of the page size.
    if (page.length < REPORT_PAGE) {
      return { ok: true, model: shapeLeadsReport(rows) };
    }
  }

  /*
   * The ceiling. Reported as a successful read of what was assembled, because
   * the alternative — an error — would take a supervisor's whole report away
   * over a tail that can only exist if the mapping is wrong. Logged so it is a
   * fact somebody can go and look at rather than a silent truncation of exactly
   * the kind this function was rewritten to stop being.
   */
  logError(
    "leads:report",
    new Error(
      `leads_report() returned at least ${REPORT_CEILING} rows; stopped paging. That is ${REPORT_CEILING} (source, rep) mappings in scope — check lead_source_reps.`,
    ),
  );
  return { ok: true, model: shapeLeadsReport(rows) };
}
