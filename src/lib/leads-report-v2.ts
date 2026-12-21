import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/errors";
import type { LeadsReportFilters } from "@/lib/validation/leads-report-filters";

/**
 * The leads report, rep-wise x source-wise: shaping, and the two reads.
 *
 * ⚠ THIS FILE NEVER SEES A LEAD, exactly as `leads-report.ts` never did.
 * `leads_report_v2()` and `leads_report_summary()` (migration 0099) return
 * identifiers, integers and jsonb COUNT MAPS, and there is no contact detail
 * anywhere in either shape to withhold, mask or forget to withhold. That is the
 * whole reason a team lead may read this screen at all, and 0099 §8b asserts
 * the negative in SQL for both functions — an `email` column added to either
 * would be handed straight to a supervisor with no screen, action or policy in
 * the way.
 *
 * The drill-down is the one place a lead row exists, and it lives behind
 * `lead_rows()`, which masks in SQL. See `leads-drilldown.ts`.
 *
 * ⚠ NO `server-only`, AND THAT IS DELIBERATE — the pattern is
 * `field-activity-report.ts`'s and not `leads-report.ts`'s. Every function here
 * TAKES a `SupabaseClient` rather than creating one, because the drill-down
 * panel fetches from the BROWSER and shares this module's types and sentinel.
 * A `server-only` import here would make the panel unbuildable, and a second
 * copy of `NOT_SET_KEY` on the client is exactly how a dynamic column stops
 * opening. The server page passes `gate.supabase`; nothing is elevated either
 * way, because scoping is the RPC's.
 *
 * SCOPING IS THE RPC's, AND NOTHING HERE RE-FILTERS. Both functions are
 * SECURITY DEFINER with `supervises(m.rep_id)` and `not public.is_rep()` as
 * their only boundary: an admin matches every rep, a team lead matches the reps
 * whose `team_lead_id` is them, and a rep matches nothing. So this module does
 * not know or care which role is reading, and `/leads/report`'s `requireStaff()`
 * gate decides who may be on the screen rather than which rows they get — the
 * same division `/activity` and the old report both state.
 *
 * THE SHAPING IS PURE AND IS TESTED AS SUCH. `shapeLeadsReportV2()` takes rows
 * and returns a model with no database anywhere near it, which is what lets
 * `tests/unit/leads-report-v2.test.ts` pin the key union, the derived Total
 * Verified, the bucket reconciliation and the distinct-vs-sum relation.
 */

/* ------------------------------------------------------------------ */
/* The RPC rows, exactly as they arrive                                 */
/* ------------------------------------------------------------------ */

/** One row of `leads_report_v2()` — one (rep, source) pair. */
export interface LeadsReportV2Row {
  rep_id: string;
  rep_name: string | null;
  source_name: string;
  total: number;
  approved: number;
  pending: number;
  mobile_verified: number;
  email_verified: number;
  both_verified: number;
  not_verified: number;
  verification_not_set: number;
  /**
   * {counsellor BUCKET: count}. At most five keys, and they are the five names
   * in `COUNSELLOR_BUCKETS` — `public.lead_counsellor_bucket()` (migration
   * 0105) folds the 25+ raw spellings in the client's export into them, and the
   * remainder "Other / Not Set" claims a blank and a null, so the keys PARTITION
   * the row's `total`.
   *
   * ⚠ NOT THE RAW VALUE ANY MORE, AND NOT KEYED `(not set)` EITHER. 0099 keyed
   * the raw trimmed spelling and gave a blank the sentinel; both of those moved
   * with 0105. `form_initiations` below still does exactly what this used to.
   *
   * Typed as nullable even though the RPC `coalesce`s it to `{}`, because this
   * is JSON arriving over the wire from a function that could be redefined
   * underneath a deployed build — and `Object.keys(null)` throws, which would
   * take the whole report down rather than lose one column.
   */
  counsellor_statuses: Record<string, number> | null;
  /** {form initiated: count}. Same key rule, for the same reason. */
  form_initiations: Record<string, number> | null;
}

/** `leads_report_summary()`'s single row. */
export interface LeadsReportSummaryRow {
  total_leads: number;
  approved: number;
  pending: number;
  mobile_verified: number;
  email_verified: number;
  both_verified: number;
  not_verified: number;
  verification_not_set: number;
  admission: number;
  admission_available: boolean;
  reps: number;
  sources: number;
  multi_rep_leads: number;
  filter_options: Record<string, string[]> | null;
}

/* ------------------------------------------------------------------ */
/* The sentinel                                                         */
/* ------------------------------------------------------------------ */

/**
 * The key `leads_report_v2()` gives a blank dynamic value.
 *
 * ⚠ ONE DEFINITION IN TypeScript AND ONE IN SQL, AND THEY MUST AGREE. Migration
 * 0099 §4 writes `coalesce(nullif(btrim(...), ''), '(not set)')` and its §8e
 * asserts the string is still in that body. This constant is the other half:
 * the UI needs to know which column is the blank one, because that column opens
 * its drill-down on `p_value_null` rather than by sending this string as a
 * value.
 *
 * ⚠ AND IT IS NOT COLLISION-PROOF, WHICH IS WHY THE FLAG EXISTS. A counsellor
 * status literally spelled "(not set)" would share a column with the blanks.
 * `isNotSet` below is therefore carried on the column rather than recomputed
 * from the label wherever it is needed, and the drill-down asks the PREDICATE
 * (`p_value_null`) rather than the label — so the column and its panel agree
 * whatever the data contains.
 */
export const NOT_SET_KEY = "(not set)";

/** What a blank column is called on screen. The sentinel is the KEY, not this. */
export const NOT_SET_LABEL = "Not set";

/* ------------------------------------------------------------------ */
/* The counsellor-status allowlist                                      */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE COUNSELLOR STATUS COLUMN SET. THIS IS THE CONSTANT TO EDIT.
 *
 * Five columns, in this order, left to right. The client's export carries 25+
 * distinct `counsellor_status` values and 0099 gave every one of them a column;
 * four of those values are the pipeline and the rest are data-entry noise
 * (Invalid, Duplicate Lead, Prospect 2027, Lateral Entry), so the band now
 * shows the four and folds everything else into one remainder.
 *
 * ⚠ THE FOLDING ITSELF IS IN SQL AND IS NOT HERE. `public.lead_counsellor_bucket()`
 * (migration 0105) is the only normaliser: the grid returns a map already keyed
 * by these five names, and the drill-down sends one of them back as `p_value`
 * and matches through the same function. So this list is a COLUMN ORDER, not a
 * second copy of the rule — there is nothing here to drift from the predicate,
 * which is the whole reason the bucketing went into the database rather than
 * into a `.filter()` in a React render.
 *
 * ⚠ "Other / Not Set" IS A REMAINDER AND MUST STAY LAST. It claims every value
 * the four do not, a blank and a null included, which is what makes the band
 * partition the row total — Interested + Not Interested + Follow-up +
 * Interested Lead + Other / Not Set = Total, per source, per rep and in the
 * grand total.
 *
 * ⚠ "Interested" AND "Interested Lead" ARE SEPARATE COLUMNS AND ARE NEVER
 * MERGED, and so is "Not Interested". The SQL matches the WHOLE normalised
 * value for exactly this reason; 0105 §5b asserts that "Interested Lead" and
 * "Interested in KU Course" do not land under "Interested".
 *
 * TO ADD A STATUS THE CLIENT PROMOTES FROM NOISE TO PIPELINE: add a `when` to
 * `public.lead_counsellor_bucket()` in a new migration, add the same bucket
 * name to this array BEFORE the remainder, and extend that migration's
 * five-bucket assertion. Three lines, deliberately in two places that a
 * migration ties together — a bucket is a column on a report the client prints,
 * not a setting.
 */
export const COUNSELLOR_BUCKETS = [
  "Interested",
  "Not Interested",
  "Follow-up",
  "Interested Lead",
  /** The remainder. Everything not above, blank and null included. Last. */
  "Other / Not Set",
] as const;

/* ------------------------------------------------------------------ */
/* The shaped model                                                     */
/* ------------------------------------------------------------------ */

/**
 * Every figure a numeric cell can be read off — a source, a rep's subtotal, or
 * the grand total. All three carry the same shape, which is what lets one
 * column list drive every table on the page.
 */
export interface LeadsReportV2Counts {
  total: number;
  approved: number;
  pending: number;
  /**
   * The payment remainder: everything that is neither approved nor pending.
   *
   * ⚠ DERIVED HERE, NEVER RETURNED BY THE RPC, and that is the honest way round
   * — the same argument `leads-report.ts` makes for the old report's `other`.
   * The database counts the two statuses the client named plus `total`, so this
   * is arithmetic on figures that already reconcile. A third column in SQL
   * would be a bucket the client never asked for and a second place for the
   * vocabulary to drift.
   */
  other: number;

  /*
   * The five verification buckets. 0099 writes "not set" as a `not in`
   * REMAINDER, so these PARTITION `total` whatever arrives in the column — a
   * fifth value their report author invents lands in `verificationNotSet` and
   * not outside all five. `reconcilesVerification()` is the assertion.
   */
  mobileVerified: number;
  emailVerified: number;
  bothVerified: number;
  notVerified: number;
  verificationNotSet: number;
  /**
   * ⚠ DERIVED — mobile + email + both — AND NOT A SIXTH COUNT.
   *
   * The client's own rule (BR-06, quoted in full in migration 0098) emits
   * `BOTH VERIFIED` when both channels are, so `MOBILE VERIFIED` already means
   * "mobile and NOT email": the three do not overlap and summing them is a
   * count of LEADS with at least one channel verified, never of channels.
   *
   * A count of its own in SQL would be a second place for the same question to
   * be asked, and the only way for the tiles to stop reconciling with the rows.
   * 0099's header says the same thing from the other side.
   */
  totalVerified: number;

  /** {counsellor BUCKET: count} for this row. Five keys at most — see `COUNSELLOR_BUCKETS`. */
  counsellorStatuses: Record<string, number>;
  /** {form initiated: count} for this row. */
  formInitiations: Record<string, number>;
}

export interface LeadsReportV2Source extends LeadsReportV2Counts {
  sourceName: string;
}

export interface LeadsReportV2Rep extends LeadsReportV2Counts {
  repId: string;
  repName: string;
  sources: LeadsReportV2Source[];
}

/**
 * One column of a dynamic group.
 *
 * `rawValue` is what the drill-down sends as `p_value`; `isNotSet` is what
 * makes it send `p_value_null` instead. `total` is the column's figure across
 * every row in scope and exists only to ORDER the columns — see
 * `dynamicColumnsFrom()`.
 */
export interface LeadsReportDynamicColumn {
  /** The jsonb key. Unique within the group, and what every row is read by. */
  key: string;
  /** What the header prints. The sentinel is relabelled; nothing else is. */
  label: string;
  /** True for the blank column, whose drill-down asks the predicate. */
  isNotSet: boolean;
  /** The raw value for `p_value`. Null when `isNotSet`. */
  rawValue: string | null;
  /** Summed across every row, for ordering. Not a distinct-lead figure. */
  total: number;
}

/** The distinct-lead figures, plus what the snapshot can and cannot answer. */
export interface LeadsReportV2Summary {
  totalLeads: number;
  approved: number;
  pending: number;
  other: number;
  mobileVerified: number;
  emailVerified: number;
  bothVerified: number;
  notVerified: number;
  verificationNotSet: number;
  totalVerified: number;
  admission: number;
  /**
   * ⚠ WHETHER THE ADMISSION COUNT MEANS ANYTHING, AND THE WHOLE OF DECISION 2.
   *
   * False when not one in-scope lead carries a non-blank `admission_status`,
   * which is the state of every row of the client's fourteen-column export —
   * their report has no such column, which `validation/lead.ts` records and
   * 0098 refused to paper over. The tile reads THIS and prints "Data Not
   * Available" rather than `0`, because a zero that means "no data" and a zero
   * that means "nobody was admitted" are indistinguishable on a screen. That is
   * not a hypothetical distinction: it is exactly how 0082's broken Verified
   * predicate survived for two migrations.
   */
  admissionAvailable: boolean;
  reps: number;
  sources: number;
  /**
   * How many in-scope leads sit on a source worked by MORE THAN ONE supervised
   * rep — the sentence that explains why `totalLeads` is smaller than the rep
   * cards added up.
   *
   * See `LeadsReportV2Model.cardSum` for the relation itself.
   */
  multiRepLeads: number;
  /** The filter OPTION universe, UNFILTERED. Pass 4 reads it; see the RPC. */
  filterOptions: Record<string, string[]>;
}

export interface LeadsReportV2Model {
  reps: LeadsReportV2Rep[];
  /**
   * Every rep's card summed.
   *
   * ⚠ THIS IS NOT THE HEADLINE AND MUST NEVER BE PRINTED AS ONE. A lead on a
   * source two reps work is in both cards, so this counts it twice — which is
   * what the mapping MEANS, and is why the per-rep arithmetic is right. The
   * figure a reader sees first is `summary.totalLeads`, which is
   * `count(distinct l.id)`.
   *
   * It is carried rather than recomputed in the view so the grand-total row and
   * the "counted under more than one rep" note read the same number: the
   * failure worth preventing is a footer that re-sums `reps` itself and drifts.
   */
  cardSum: LeadsReportV2Counts;
  /**
   * The counsellor band: the FIXED five-bucket allowlist, in order, always all
   * five. See `COUNSELLOR_BUCKETS` and `counsellorColumnsFrom()`.
   */
  counsellorColumns: LeadsReportDynamicColumn[];
  /** Lead Disposition: still one column per distinct value, from the UNION of keys across ALL rows. */
  formColumns: LeadsReportDynamicColumn[];
  summary: LeadsReportV2Summary;
}

/* ------------------------------------------------------------------ */
/* Shaping                                                              */
/* ------------------------------------------------------------------ */

const asMap = (value: Record<string, number> | null | undefined) => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    // Guards the wire, not the function: jsonb numbers arrive as numbers, but a
    // string here would make every total `NaN` and render the whole grid blank.
    const n = Number(count);
    if (Number.isFinite(n)) out[key] = n;
  }
  return out;
};

/** Add `from`'s counts into `into`, maps included. Mutates `into`. */
function addInto(into: LeadsReportV2Counts, from: LeadsReportV2Counts): void {
  into.total += from.total;
  into.approved += from.approved;
  into.pending += from.pending;
  into.other += from.other;
  into.mobileVerified += from.mobileVerified;
  into.emailVerified += from.emailVerified;
  into.bothVerified += from.bothVerified;
  into.notVerified += from.notVerified;
  into.verificationNotSet += from.verificationNotSet;
  into.totalVerified += from.totalVerified;
  for (const [key, n] of Object.entries(from.counsellorStatuses)) {
    into.counsellorStatuses[key] = (into.counsellorStatuses[key] ?? 0) + n;
  }
  for (const [key, n] of Object.entries(from.formInitiations)) {
    into.formInitiations[key] = (into.formInitiations[key] ?? 0) + n;
  }
}

const emptyCounts = (): LeadsReportV2Counts => ({
  total: 0,
  approved: 0,
  pending: 0,
  other: 0,
  mobileVerified: 0,
  emailVerified: 0,
  bothVerified: 0,
  notVerified: 0,
  verificationNotSet: 0,
  totalVerified: 0,
  counsellorStatuses: {},
  formInitiations: {},
});

/** One RPC row's counts, with `other` and `totalVerified` derived. */
export function countsFromRow(row: LeadsReportV2Row): LeadsReportV2Counts {
  const total = Number(row.total) || 0;
  const approved = Number(row.approved) || 0;
  const pending = Number(row.pending) || 0;
  const mobileVerified = Number(row.mobile_verified) || 0;
  const emailVerified = Number(row.email_verified) || 0;
  const bothVerified = Number(row.both_verified) || 0;
  const other = total - approved - pending;

  return {
    total,
    approved,
    pending,
    // Clamped at zero. It cannot go negative while the RPC's two filtered
    // counts are subsets of `total` — but this is arithmetic on numbers from
    // another process, and a negative count rendered on a client's report is a
    // worse failure than a zero.
    other: other > 0 ? other : 0,
    mobileVerified,
    emailVerified,
    bothVerified,
    notVerified: Number(row.not_verified) || 0,
    verificationNotSet: Number(row.verification_not_set) || 0,
    // ⚠ DERIVED, and the one place it is computed. See LeadsReportV2Counts.
    totalVerified: mobileVerified + emailVerified + bothVerified,
    counsellorStatuses: asMap(row.counsellor_statuses),
    formInitiations: asMap(row.form_initiations),
  };
}

/**
 * The COUNSELLOR band's columns: the allowlist, fixed, in order.
 *
 * ⚠ FIXED RATHER THAN DISCOVERED, WHICH IS THE OPPOSITE OF `dynamicColumnsFrom()`
 * BELOW. That function reads the UNION of keys in the data and sorts descending
 * by total, because 25 columns are only readable with the big ones at the left.
 * Five are readable in any order, and a FIXED order is worth more than a sorted
 * one: the client prints this grid, and a band whose columns reorder between
 * two filtered views — or between two weeks — cannot be read against last
 * month's copy. That is also why the remainder is pinned last here while the
 * sentinel deliberately is not pinned anywhere in the dynamic band.
 *
 * ⚠ AND A BUCKET WITH NO LEADS STILL GETS A COLUMN. The SQL map carries only
 * the buckets a source actually has, so a sparse map reads 0 through the
 * accessor — `dynamicGroup()`'s is `mapOf(counts)[column.key] ?? 0`. Building
 * the list from the keys PRESENT would mean the column set moving as the
 * filters move; "exactly the four plus Other / Not Set, always" is what the
 * client asked for and what a reader can check a total against.
 *
 * `total` is summed across every row, for parity with the dynamic columns. It
 * orders nothing here and is not a distinct-lead figure.
 *
 * ⚠ `isNotSet` IS FALSE ON ALL FIVE, THE REMAINDER INCLUDED, and that is not an
 * oversight. There is no blank column any more: a blank counsellor status is
 * INSIDE "Other / Not Set", which opens its drill-down on its NAME like the
 * other four. `p_value_null` stays the blank door for Lead Disposition, which
 * is still fully dynamic. See `COUNSELLOR_BUCKETS`.
 */
export function counsellorColumnsFrom(
  rows: readonly LeadsReportV2Row[],
): LeadsReportDynamicColumn[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    for (const [key, n] of Object.entries(asMap(row.counsellor_statuses))) {
      totals.set(key, (totals.get(key) ?? 0) + n);
    }
  }

  return COUNSELLOR_BUCKETS.map((key) => ({
    key,
    label: key,
    isNotSet: false,
    rawValue: key,
    total: totals.get(key) ?? 0,
  }));
}

/**
 * The column set for one dynamic group: the UNION of keys across ALL rows.
 *
 * ⚠ LEAD DISPOSITION ONLY, SINCE 0105. The counsellor band was the other caller
 * and is now a FIXED allowlist — see `counsellorColumnsFrom()` above. This is
 * still a general function and is still exported, because `form_initiated` is
 * deliberately unchanged: the client asked for the counsellor band and only the
 * counsellor band.
 *
 * ⚠ THE UNION ACROSS EVERY ROW, NEVER PER REP. Built per rep, two reps' tables
 * would carry different columns and could not be read side by side — and on
 * paper, where each rep may land on its own sheet, a reader comparing two
 * cards would be comparing two different column sets without being told. One
 * column set, every table, whatever any individual rep happens to have.
 *
 * ⚠ SORTED DESCENDING BY THE GROUP TOTAL, which is what makes 25+ columns
 * readable: the statuses that actually carry leads are at the left-hand edge,
 * beside the frozen Source and Total, and the long tail of ones nobody uses
 * scrolls off to the right. The tie-break is the label, ascending, so the order
 * is TOTAL and therefore stable between renders — two columns with equal totals
 * swapping places on every reload is the kind of thing that reads as a bug.
 *
 * `total` here is summed across rows and so counts a shared source once per
 * rep. It is used for ORDERING and for each rep's own footer, never as a
 * distinct-lead figure — see `LeadsReportV2Model.cardSum`.
 *
 * ⚠ THE SENTINEL IS RELABELLED AND SORTS WITH EVERYTHING ELSE. It is not pinned
 * last: on the client's data "(not set)" can be the largest column in the group,
 * and burying the largest column at the right-hand end of a 25-column scroll
 * would hide the most useful figure on the screen. What it carries instead is
 * `isNotSet`, so the drill-down opens on the predicate rather than the label.
 */
export function dynamicColumnsFrom(
  rows: readonly LeadsReportV2Row[],
  pick: (row: LeadsReportV2Row) => Record<string, number> | null,
): LeadsReportDynamicColumn[] {
  const totals = new Map<string, number>();

  for (const row of rows) {
    for (const [key, n] of Object.entries(asMap(pick(row)))) {
      totals.set(key, (totals.get(key) ?? 0) + n);
    }
  }

  return [...totals.entries()]
    .map(([key, total]) => ({
      key,
      label: key === NOT_SET_KEY ? NOT_SET_LABEL : key,
      isNotSet: key === NOT_SET_KEY,
      rawValue: key === NOT_SET_KEY ? null : key,
      total,
    }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}

/** `leads_report_summary()`'s row, with the two derived figures. */
export function shapeLeadsReportSummary(
  row: LeadsReportSummaryRow | null | undefined,
): LeadsReportV2Summary {
  const totalLeads = Number(row?.total_leads) || 0;
  const approved = Number(row?.approved) || 0;
  const pending = Number(row?.pending) || 0;
  const mobileVerified = Number(row?.mobile_verified) || 0;
  const emailVerified = Number(row?.email_verified) || 0;
  const bothVerified = Number(row?.both_verified) || 0;
  const other = totalLeads - approved - pending;

  return {
    totalLeads,
    approved,
    pending,
    other: other > 0 ? other : 0,
    mobileVerified,
    emailVerified,
    bothVerified,
    notVerified: Number(row?.not_verified) || 0,
    verificationNotSet: Number(row?.verification_not_set) || 0,
    // The same derivation as a row's, so a tile and a column cannot disagree.
    totalVerified: mobileVerified + emailVerified + bothVerified,
    admission: Number(row?.admission) || 0,
    // ⚠ `=== true`, NOT TRUTHY. A missing row, an absent key or a null from a
    // database behind the code must all read as "we cannot say", and the tile
    // then prints "Data Not Available" rather than a figure nobody can trust.
    admissionAvailable: row?.admission_available === true,
    reps: Number(row?.reps) || 0,
    sources: Number(row?.sources) || 0,
    multiRepLeads: Number(row?.multi_rep_leads) || 0,
    filterOptions: row?.filter_options ?? {},
  };
}

/**
 * Rows into per-rep groups, with a subtotal on each and the dynamic column set.
 *
 * ⚠ GROUPED IN ORDER OF ARRIVAL, NOT RE-SORTED — the same rule, for the same
 * reason, as `shapeLeadsReport()`. `leads_report_v2()` already orders by
 * `rep_name nulls last, rep_id, source_name`, and re-sorting here would mean
 * the screen and the RPC each hold an opinion about order, so the day somebody
 * changes one the other silently disagrees and nobody can tell which is right.
 * A `Map` preserves insertion order, which is exactly the RPC's order, so this
 * is a regrouping and never a reordering.
 *
 * A NULL `rep_name` becomes "Unnamed member", the same fallback
 * `listTeamMembers()` uses. It means a profile row with no name, not a missing
 * rep — the RPC inner-joins `profiles`, so a row exists for every `rep_id`.
 */
export function shapeLeadsReportV2(
  rows: readonly LeadsReportV2Row[],
  summary: LeadsReportV2Summary,
): LeadsReportV2Model {
  const byRep = new Map<string, LeadsReportV2Rep>();
  const cardSum = emptyCounts();

  for (const row of rows) {
    const counts = countsFromRow(row);
    const source: LeadsReportV2Source = { sourceName: row.source_name, ...counts };

    let rep = byRep.get(row.rep_id);
    if (!rep) {
      rep = {
        repId: row.rep_id,
        repName: row.rep_name?.trim() || "Unnamed member",
        sources: [],
        ...emptyCounts(),
      };
      byRep.set(row.rep_id, rep);
    }
    rep.sources.push(source);
    addInto(rep, counts);
    addInto(cardSum, counts);
  }

  return {
    reps: [...byRep.values()],
    cardSum,
    // ⚠ TWO DIFFERENT FUNCTIONS, DELIBERATELY. Counsellor Status is the fixed
    // five-bucket allowlist; Lead Disposition is still one column per distinct
    // value. See `counsellorColumnsFrom()` and `COUNSELLOR_BUCKETS`.
    counsellorColumns: counsellorColumnsFrom(rows),
    formColumns: dynamicColumnsFrom(rows, (row) => row.form_initiations),
    summary,
  };
}

/**
 * Do the five verification buckets add up to the row's own total?
 *
 * ⚠ THE INVARIANT THE TILES REST ON, AND IT IS EXPORTED SO THE SCREEN CAN SAY
 * SO. Total Verified is derived as mobile + email + both, so if the five ever
 * stopped partitioning, the derived figure and the row total would disagree
 * with nothing on screen to explain the gap — the exact failure mode that let
 * 0082's Verified predicate read a wrong figure for two migrations.
 *
 * 0099 writes the fifth bucket as a `not in` remainder precisely so this holds
 * whatever arrives in the column, which is why this is a cheap guard rather
 * than a real expectation. The screen prints a one-line notice when it fails
 * instead of rendering figures that do not reconcile.
 */
export function reconcilesVerification(counts: LeadsReportV2Counts): boolean {
  return (
    counts.mobileVerified +
      counts.emailVerified +
      counts.bothVerified +
      counts.notVerified +
      counts.verificationNotSet ===
    counts.total
  );
}

/* ------------------------------------------------------------------ */
/* The reads                                                            */
/* ------------------------------------------------------------------ */

export type LeadsReportV2Result =
  | { ok: true; model: LeadsReportV2Model }
  | { ok: false; error: string };

const LOAD_FAILED =
  "We could not load the leads report just now. Please try again in a moment.";

/**
 * How many rows one `leads_report_v2()` request asks for.
 *
 * ⚠ POSTGREST'S OWN CAP, NOT A CHOICE — the same cap and the same reasoning as
 * `MY_LEADS_PAGE` in `lib/leads.ts` and `REPORT_PAGE` in `lib/leads-report.ts`.
 * A set-returning RPC is capped at `max_rows` (1,000 on Supabase and in
 * `supabase/config.toml`) and the cap is SILENT — no error, no header this
 * client inspects, just a thousand rows. So the page size is not something to
 * tune: asking for more than the cap gets the cap, and asking for less wastes a
 * round trip.
 *
 * `.range(from, to)` is INCLUSIVE at both ends, which is why the arithmetic
 * below is `from + PAGE - 1` and the short-page test is `< PAGE`.
 */
const REPORT_PAGE = 1_000;

/**
 * The most rows `getLeadsReportV2()` will assemble before it stops asking.
 *
 * ⚠ A CEILING, NOT A BUDGET, and one row here is one (rep, source) MAPPING
 * rather than one lead. The client's catalogue is about 500 sources; at twenty
 * reps and a source each that is ~500 rows, and it would take every source
 * mapped to forty reps apiece to reach this. Hitting it means a mapping
 * mistake, not a large company.
 */
const REPORT_CEILING = 20_000;

/**
 * Every row of `leads_report_v2()` the caller is allowed to read.
 *
 * ⚠ PAGED, BECAUSE A SET-RETURNING RPC IS SILENTLY TRUNCATED AT 1,000 ROWS, and
 * this screen GROUPS the array — so past the cap whole reps vanish, the footer
 * is short by whatever was cut, and the printout agrees with the screen while
 * both disagree with the database, with nothing on the page that could say so.
 * It is the same bug `myLeads()` and `getLeadsReport()` were both fixed for and
 * the fix is deliberately the same shape, down to the constants' names.
 *
 * ⚠ SEQUENTIAL, NOT PARALLEL, and the RPC's own `order by` is what makes that
 * safe. Each page's bound depends on whether the previous one was short, so
 * there is no count to fan out against — and `leads_report_v2()` ends with
 * `order by rep_name nulls last, rep_id, source_name`, a TOTAL order over the
 * grouping key, so consecutive windows cannot overlap or skip a row.
 *
 * The loop stops on the first SHORT page, so the common case — a few hundred
 * mappings — is exactly one request.
 */
export async function getLeadsReportV2Rows(
  supabase: SupabaseClient,
  filters: Record<string, unknown> = {},
): Promise<{ ok: true; rows: LeadsReportV2Row[] } | { ok: false; error: string }> {
  const rows: LeadsReportV2Row[] = [];

  for (let from = 0; from < REPORT_CEILING; from += REPORT_PAGE) {
    const { data, error } = await supabase
      .rpc("leads_report_v2", filters)
      .range(from, from + REPORT_PAGE - 1);

    if (error) {
      logError("leads:report-v2", error);
      return { ok: false, error: LOAD_FAILED };
    }

    const page = (data ?? []) as LeadsReportV2Row[];
    rows.push(...page);

    // A short page is the end of the set. An EMPTY page ends it too and is the
    // ordinary case when the total is an exact multiple of the page size.
    if (page.length < REPORT_PAGE) return { ok: true, rows };
  }

  /*
   * The ceiling. Reported as a successful read of what was assembled, because
   * an error would take a supervisor's whole report away over a tail that can
   * only exist if the mapping is wrong. Logged so it is a fact somebody can go
   * and look at rather than a silent truncation of exactly the kind this
   * function is written to avoid.
   */
  logError(
    "leads:report-v2",
    new Error(
      `leads_report_v2() returned at least ${REPORT_CEILING} rows; stopped paging. That is ${REPORT_CEILING} (source, rep) mappings in scope — check lead_source_reps.`,
    ),
  );
  return { ok: true, rows };
}

/**
 * `leads_report_summary()`'s single row.
 *
 * ⚠ NOT PAGED, AND THAT IS A PROPERTY OF THE FUNCTION RATHER THAN AN OMISSION.
 * It aggregates to exactly one row — 0099 §5 explains why the tiles are a
 * second function rather than a sentinel row inside the paged grid, which could
 * land on any page and be cut off by the cap entirely. One row cannot be
 * truncated at a thousand.
 *
 * An EMPTY result is shaped rather than refused: `shapeLeadsReportSummary(null)`
 * gives zeros and `admissionAvailable: false`, which is the honest reading of a
 * report with nothing in scope.
 */
export async function getLeadsReportSummary(
  supabase: SupabaseClient,
  filters: Record<string, unknown> = {},
): Promise<
  { ok: true; summary: LeadsReportV2Summary } | { ok: false; error: string }
> {
  const { data, error } = await supabase.rpc("leads_report_summary", filters);

  if (error) {
    logError("leads:report-summary", error);
    return { ok: false, error: LOAD_FAILED };
  }

  const row = ((data ?? []) as LeadsReportSummaryRow[])[0] ?? null;
  return { ok: true, summary: shapeLeadsReportSummary(row) };
}

/**
 * The whole report: the grid and the tiles, shaped.
 *
 * ⚠ THE TWO READS ARE PARALLEL AND THE SUMMARY IS NOT DERIVED FROM THE GRID.
 * They answer different questions over the same filtered set — the grid is per
 * (rep, source) and the tiles are per LEAD — so the summary cannot be computed
 * from the rows without re-introducing the double count the mapping creates.
 * `Promise.all` because neither depends on the other.
 */
export async function getLeadsReportV2(
  supabase: SupabaseClient,
  filters: Record<string, unknown> = {},
  /**
   * A last narrowing of the rows, applied BEFORE shaping.
   *
   * ⚠ THIS IS THE REP FILTER's SECOND HALF AND IT HAS TO RUN HERE, not after
   * the model is built. The dynamic column set is discovered from the rows, so
   * narrowing afterwards would leave columns on screen that no visible card has
   * a figure in — a counsellor status nobody selected still owning a column of
   * zeros across every card.
   *
   * It is a callback rather than a parameter because the thing being filtered
   * is not a predicate over leads at all: see `narrowRowsToReps()`.
   */
  narrow: (rows: LeadsReportV2Row[]) => LeadsReportV2Row[] = (rows) => rows,
): Promise<LeadsReportV2Result> {
  const [grid, summary] = await Promise.all([
    getLeadsReportV2Rows(supabase, filters),
    getLeadsReportSummary(supabase, filters),
  ]);

  if (!grid.ok) return grid;
  if (!summary.ok) return summary;

  return {
    ok: true,
    model: shapeLeadsReportV2(narrow(grid.rows), summary.summary),
  };
}

/* ------------------------------------------------------------------ */
/* The column layout                                                    */
/* ------------------------------------------------------------------ */

/**
 * The bucket names `lead_rows()` accepts as `p_field`.
 *
 * ⚠ A BUCKET NAME, NOT A COLUMN NAME, AND THE DISTINCTION IS LOAD-BEARING.
 * "Approved" is `payment_status ilike any (array['Payment Approved',
 * 'Approved'])` and "Mobile only" is
 * `upper(btrim(verification_status)) = 'MOBILE VERIFIED'` — predicates, not
 * values. Sending a column and a value from here would mean this file holding a
 * second copy of each predicate, and the day one is edited the panel lists a
 * different set from the figure it opened. Migration 0099 §6 resolves a bucket
 * name to the predicate beside the count that uses it, and raises on a name it
 * does not know rather than falling through to the unfiltered set.
 */
export const LEAD_DRILL_FIELDS = [
  "payment_approved",
  "payment_pending",
  "payment_other",
  "verified_mobile",
  "verified_email",
  "verified_both",
  "verified_not",
  "verification_not_set",
  "counsellor_status",
  "form_initiated",
] as const;

export type LeadDrillField = (typeof LEAD_DRILL_FIELDS)[number];

/** One numeric column of the grid. */
export interface LeadsReportColumn {
  /** Unique across the whole grid; React keys and the export both use it. */
  key: string;
  label: string;
  value: (counts: LeadsReportV2Counts) => number;
  /** A semantic utility for body cells only — see `LEADS_REPORT_GROUPS`. */
  tone?: string;
  /**
   * The drill-down this column opens, or null for a column with no single
   * predicate behind it.
   *
   * ⚠ NULL IS A DELIBERATE STATE AND "Total verified" IS THE ONE THAT HAS IT.
   * That figure is DERIVED — mobile + email + both — and `lead_rows()` has no
   * bucket that selects the three together, so there is no predicate for a
   * panel to run. `CountLink`'s rule is that a count and the page it opens must
   * agree, and where they cannot the only honest panel is none: the figure
   * renders as plain text and the three columns beside it are each a door.
   * Adding a `verified_any` bucket to 0099 is the one-line migration that would
   * change this; it was not worth a migration in a code-only pass.
   */
  field: LeadDrillField | null;
  /** Present on a dynamic column — carries the raw value and the null flag. */
  dynamic?: LeadsReportDynamicColumn;
}

/** A band of columns under one grouped header. */
export interface LeadsReportColumnGroup {
  key: string;
  label: string;
  columns: LeadsReportColumn[];
}

/**
 * Every FIXED numeric column of the grid, in order, under its grouped header.
 *
 * ⚠ ONE COLUMN LIST, FIVE PLACES THAT MUST AGREE — the `<thead>`'s two rows, a
 * `<tbody>` row per source, each rep's `<tfoot>` subtotal, the grand-total card
 * and the .xlsx sheet. Written out by hand that is five copies of the same
 * list, and the failure is not a crash: it is a header that says "Mobile only"
 * over a column of Both-verified figures, on a PDF a client reads and nobody
 * re-checks. The old report's `NUMERIC_COLUMNS` made the same argument for six
 * columns; this grid has twenty or more, two of its bands are DYNAMIC, and the
 * headers are now grouped, so the argument is simply stronger.
 *
 * ⚠ `tone` IS FOR BODY ROWS ONLY and the subtotal and grand-total rows ignore
 * it: those are already `font-semibold` against a filled background, and
 * colouring a bold cell on a tint is where the semantic palette stops being
 * legible. The same rule the old report states.
 *
 * ⚠ "OTHER" IS UNCONDITIONAL HERE, unlike the old report's `onlyWithRemainder`.
 * That flag existed because a column of zeros among six is noise; among twenty
 * it is a column, and dropping it would make `approved + pending` fail to add
 * up to `total` with nothing on screen to account for the gap — on a grid whose
 * whole point is that the bands reconcile. It is also the only way a reader
 * reaches the drill-down for an unrecognised payment status.
 *
 * ⚠ VERIFICATION LEADS WITH THE DERIVED TOTAL, THEN THE FOUR THE CLIENT READS.
 * "Total verified" first because it is the figure they read, and the rest in
 * the order their own BR-06 truth table lists them. Those four do NOT sum to
 * Total verified — `Not verified` is in the partition and not in the derived
 * figure — so the band deliberately does not add up to its own first column.
 * That is why that header reads "Total verified" rather than anything
 * suggesting a subtotal of what follows it.
 *
 * ⚠ AND THE PARTITION IS FIVE BUCKETS WHILE THE BAND IS FOUR COLUMNS. The
 * client asked for the "Not set" column off the grid; the COUNT behind it stays
 * everywhere it was, because it is the remainder that makes the four add up to
 * `total`. The note where that column used to sit is the long version.
 */
export const LEADS_REPORT_GROUPS: readonly LeadsReportColumnGroup[] = [
  {
    key: "payment",
    // The client's own heading for `payment_status`: their export writes
    // "Application status" above the PAYMENT column, which
    // `validation/lead.ts` records at length. Using their word here means the
    // filter, the column and their spreadsheet all say the same thing.
    label: "Application Status",
    columns: [
      {
        key: "approved",
        label: "Approved",
        value: (c) => c.approved,
        tone: "text-success-subtle-foreground",
        field: "payment_approved",
      },
      {
        key: "pending",
        label: "Pending",
        value: (c) => c.pending,
        tone: "text-danger-subtle-foreground",
        field: "payment_pending",
      },
      {
        key: "other",
        label: "Other",
        value: (c) => c.other,
        tone: "text-muted-foreground",
        field: "payment_other",
      },
    ],
  },
  {
    key: "verification",
    label: "Verification",
    columns: [
      {
        key: "verified_total",
        label: "Total verified",
        value: (c) => c.totalVerified,
        tone: "text-success-subtle-foreground",
        // Derived, so no bucket and no door. See `LeadsReportColumn.field`.
        field: null,
      },
      {
        key: "verified_mobile",
        label: "Mobile only",
        value: (c) => c.mobileVerified,
        tone: "text-success-subtle-foreground",
        field: "verified_mobile",
      },
      {
        key: "verified_email",
        label: "Email only",
        value: (c) => c.emailVerified,
        tone: "text-success-subtle-foreground",
        field: "verified_email",
      },
      {
        key: "verified_both",
        label: "Both",
        value: (c) => c.bothVerified,
        tone: "text-success-subtle-foreground",
        field: "verified_both",
      },
      {
        key: "verified_not",
        label: "Not verified",
        value: (c) => c.notVerified,
        tone: "text-muted-foreground",
        field: "verified_not",
      },
      /*
       * ⚠ THERE IS NO "Not set" COLUMN, AND THE COUNT BEHIND IT IS STILL THERE.
       *
       * The client asked for it off the grid and off the sheet. On their data it
       * is a structural zero: BR-06 derives `verification_status` from an Email
       * flag and a Mobile flag and its truth table is exhaustive, so a blank
       * cell happens only if their report writer emits a fifth value or nothing
       * at all.
       *
       * ⚠ BUT `verificationNotSet` STAYS ON `LeadsReportV2Counts`, STAYS IN
       * `leads_report_v2()` AND STAYS IN `lead_rows()`' BUCKET LIST, and
       * removing any of those is the mistake to avoid. It is the REMAINDER that
       * makes the other four partition `total` — `reconcilesVerification()` is
       * the assertion, the page prints a notice when it fails, and 0099 writes
       * the bucket as a `not in` precisely so it holds whatever arrives in the
       * column. Drop the count as well as the column and the day their report
       * does emit a fifth value, the four remaining figures silently stop adding
       * up to Total with nothing on screen to account for the gap — which is
       * exactly how 0082's broken Verified predicate read a wrong figure for two
       * migrations.
       *
       * So the leads are still in Total, still counted, still reconciled, and
       * `verification_not_set` is still a `p_field` the RPC accepts — a
       * bookmarked drill-down URL for that bucket still opens. What changed is
       * that nothing on the grid links to it any more. Putting the column back
       * is this object literal and nothing else.
       */
    ],
  },
];

/** The two dynamic bands' headers, so the table and the sheet agree. */
export const COUNSELLOR_GROUP_LABEL = "Counsellor Status";
export const FORM_GROUP_LABEL = "Form Initiated";

/** Which map on a counts row a dynamic band reads. */
const DYNAMIC_MAP = {
  counsellor: (counts: LeadsReportV2Counts) => counts.counsellorStatuses,
  form: (counts: LeadsReportV2Counts) => counts.formInitiations,
} as const;

/**
 * One dynamic band's columns, read off the discovered key set.
 *
 * The accessor closes over the jsonb KEY rather than the label, so the
 * relabelled sentinel column still reads the right figure — and over the band's
 * own map, so a counsellor status and a form-initiation value spelled
 * identically cannot read each other's count.
 */
function dynamicGroup(
  key: keyof typeof DYNAMIC_MAP,
  label: string,
  field: LeadDrillField,
  columns: readonly LeadsReportDynamicColumn[],
): LeadsReportColumnGroup {
  const mapOf = DYNAMIC_MAP[key];
  return {
    key,
    label,
    columns: columns.map((column) => ({
      // Prefixed, because a counsellor status and a form-initiation value may
      // be spelled identically and a React key is unique per TABLE, not per
      // band.
      key: `${key}:${column.key}`,
      label: column.label,
      value: (counts) => mapOf(counts)[column.key] ?? 0,
      field,
      dynamic: column,
    })),
  };
}

/**
 * The whole grid's bands, fixed then dynamic, for one model.
 *
 * ⚠ THE DYNAMIC BANDS COME LAST AND IN THIS ORDER, so no column that already
 * existed ever moves when a new counsellor status appears in the data. A band
 * inserted between Application Status and Verification would shift every column
 * after it on a client's PDF the week their report author adds a value.
 *
 * ⚠ AN EMPTY BAND IS OMITTED, NOT RENDERED EMPTY. A group header with a
 * `colSpan` of zero is invalid markup and would collapse the header row — and
 * it happens whenever the report is empty, which is the first thing anybody
 * sees on a fresh database.
 *
 * ⚠ SINCE 0105 THAT CAN ONLY EVER FIRE FOR LEAD DISPOSITION. `COUNSELLOR_BUCKETS`
 * is a fixed five, so the counsellor band is never empty and the guard on it is
 * now a formality — kept, rather than replaced by an unconditional push,
 * because the two bands are deliberately pushed the same way and the day the
 * allowlist is read from somewhere else the guard is the thing already standing
 * there.
 */
export function leadsReportGroups(
  model: Pick<LeadsReportV2Model, "counsellorColumns" | "formColumns">,
): LeadsReportColumnGroup[] {
  const groups = [...LEADS_REPORT_GROUPS];

  if (model.counsellorColumns.length > 0) {
    groups.push(
      dynamicGroup(
        "counsellor",
        COUNSELLOR_GROUP_LABEL,
        "counsellor_status",
        model.counsellorColumns,
      ),
    );
  }
  if (model.formColumns.length > 0) {
    groups.push(
      dynamicGroup("form", FORM_GROUP_LABEL, "form_initiated", model.formColumns),
    );
  }

  return groups;
}

/** Every numeric column, flattened — what a `<tbody>` row iterates. */
export function leadsReportColumns(
  groups: readonly LeadsReportColumnGroup[],
): LeadsReportColumn[] {
  return groups.flatMap((group) => group.columns);
}

/** Source and Total: the two frozen columns, which carry no band. */
export const LEADS_REPORT_LEADING_COLUMNS = 2;

/**
 * How many cells a body row has: the two frozen columns plus every numeric one.
 *
 * ⚠ THE ASSERTION THE GROUPED HEADER RESTS ON. Row 1 of the `<thead>` is two
 * `rowSpan={2}` cells plus one `colSpan` per band; row 2 is one cell per
 * column. Those two have to come to the same width or the header shears away
 * from the body and every heading sits over the wrong figures — silently, and
 * worst of all in a printout. `tests/unit/leads-report-v2.test.ts` checks this
 * against the bands, which is the same colSpan-agrees check the activity grid's
 * export carries.
 */
export function leadsReportColumnCount(
  groups: readonly LeadsReportColumnGroup[],
): number {
  return (
    LEADS_REPORT_LEADING_COLUMNS +
    groups.reduce((sum, group) => sum + group.columns.length, 0)
  );
}

/* ------------------------------------------------------------------ */
/* The rep and team-lead filter, resolved                              */
/* ------------------------------------------------------------------ */

/** A rep the filter bar can offer, and the lead they sit under. */
export interface LeadsReportRepOption {
  id: string;
  name: string;
  teamLeadId: string | null;
}

export interface LeadsReportScope {
  /** Every rep in the caller's own scope, for the picker. */
  reps: LeadsReportRepOption[];
  /** Every team lead in it, for the other picker. */
  teamLeads: { id: string; name: string }[];
  /**
   * The sources the CHOSEN reps work, or null when no rep or team lead is
   * chosen.
   *
   * ⚠ NULL AND EMPTY MEAN DIFFERENT THINGS HERE. Null is "no rep filter"; an
   * empty array is "a rep filter that resolved to no sources", which must
   * narrow the report to nothing rather than to everything.
   * `leadsReportRpcArgs()` turns the second into an impossible source value,
   * for the reason its own comment gives.
   */
  sources: string[] | null;
  /** The chosen rep ids, for narrowing the grid's rows. Empty when none. */
  repIds: string[];
}

/**
 * Who the caller may filter by, and what the chosen reps' sources are.
 *
 * ⚠ THIS READS THE MAPPING, NOT THE LEADS, and that is what keeps it cheap and
 * keeps it inside the report's own guarantee. `lead_source_reps` is a few
 * hundred rows and carries no lead data at all; `lead_source_reps_select` is
 * `is_admin() or is_team_lead() or rep_id = auth.uid()` (0078 §4), so a staff
 * caller reads the whole mapping — which `leads-report.ts` records as
 * deliberate: a source NAME and a rep ID are the shape of the team, and the
 * FIGURES are scoped one function away.
 *
 * ⚠ AND THE REP LIST IS RLS's, NOT A ROLE CHECK HERE. `profiles` is read
 * through the caller's own session, so an admin sees every rep and a team lead
 * sees the ones their policies allow. Nothing in this function decides who is
 * visible — the same division the RPCs keep.
 *
 * ⚠ A TEAM LEAD CHOICE IS FOLDED INTO THE REP SET, not applied beside it.
 * Choosing a lead means "their reps", and choosing a lead AND one of their reps
 * means that rep — so the two intersect rather than stacking as separate
 * predicates. Choosing a lead and a rep who is NOT theirs resolves to nobody,
 * which is the honest answer and is why the empty case has to narrow to
 * nothing.
 */
export async function getLeadsReportScope(
  supabase: SupabaseClient,
  filters: Pick<LeadsReportFilters, "reps" | "teamLead">,
): Promise<LeadsReportScope> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, name, role, team_lead_id")
    .in("role", ["rep", "team_lead"])
    .order("name");

  if (error) {
    logError("leads:report-scope", error);
    // A failed read must not silently widen the report. With no rep list the
    // pickers render empty and no rep filter can be applied, which is the safe
    // failure: the figures are still the RPCs' own and still scoped.
    return { reps: [], teamLeads: [], sources: null, repIds: [] };
  }

  const rows = (data ?? []) as {
    id: string;
    name: string | null;
    role: string;
    team_lead_id: string | null;
  }[];

  const reps: LeadsReportRepOption[] = rows
    .filter((row) => row.role === "rep")
    .map((row) => ({
      id: row.id,
      name: row.name?.trim() || "Unnamed member",
      teamLeadId: row.team_lead_id,
    }));
  const teamLeads = rows
    .filter((row) => row.role === "team_lead")
    .map((row) => ({ id: row.id, name: row.name?.trim() || "Unnamed member" }));

  const chosenLead = filters.teamLead;
  const chosenReps = new Set(filters.reps);

  if (!chosenLead && chosenReps.size === 0) {
    return { reps, teamLeads, sources: null, repIds: [] };
  }

  const repIds = reps
    .filter((rep) => {
      if (chosenLead && rep.teamLeadId !== chosenLead) return false;
      if (chosenReps.size > 0 && !chosenReps.has(rep.id)) return false;
      return true;
    })
    .map((rep) => rep.id);

  if (repIds.length === 0) {
    // A filter that matches nobody narrows to nothing. See `LeadsReportScope`.
    return { reps, teamLeads, sources: [], repIds: [] };
  }

  const mapping = await supabase
    .from("lead_source_reps")
    .select("source_name, rep_id")
    .in("rep_id", repIds);

  if (mapping.error) {
    logError("leads:report-scope", mapping.error);
    return { reps, teamLeads, sources: [], repIds };
  }

  const sources = [
    ...new Set(
      ((mapping.data ?? []) as { source_name: string }[]).map(
        (row) => row.source_name,
      ),
    ),
  ];

  return { reps, teamLeads, sources, repIds };
}

/**
 * The grid's rows, narrowed to the chosen reps.
 *
 * ⚠ THE SECOND HALF OF THE REP FILTER, AND IT MUST TRAVEL WITH THE FIRST.
 * `getLeadsReportScope()` narrows `p_sources` so the TILES count the right
 * leads; this narrows the ROWS so the CARDS are the right reps'. Without it the
 * screen shows every rep who happens to share one of the chosen reps' sources,
 * under tiles that counted only those sources — and the two disagree, which is
 * the one failure this report exists to avoid.
 *
 * Applied to the raw rows, before shaping, so the dynamic column set is
 * discovered over the rows that will actually be rendered. Discovering it first
 * would leave columns on screen that no visible card has a figure in.
 */
export function narrowRowsToReps(
  rows: readonly LeadsReportV2Row[],
  repIds: readonly string[],
): LeadsReportV2Row[] {
  if (repIds.length === 0) return [...rows];
  const chosen = new Set(repIds);
  return rows.filter((row) => chosen.has(row.rep_id));
}
