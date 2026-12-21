import { describe, expect, it } from "vitest";

import {
  COUNSELLOR_BUCKETS,
  LEADS_REPORT_GROUPS,
  LEAD_DRILL_FIELDS,
  NOT_SET_KEY,
  NOT_SET_LABEL,
  counsellorColumnsFrom,
  countsFromRow,
  dynamicColumnsFrom,
  leadsReportColumnCount,
  leadsReportColumns,
  leadsReportGroups,
  reconcilesVerification,
  shapeLeadsReportSummary,
  shapeLeadsReportV2,
  type LeadsReportSummaryRow,
  type LeadsReportV2Row,
} from "@/lib/leads-report-v2";

/**
 * The leads report v2's shaping layer.
 *
 * ⚠ EVERYTHING HERE IS ARITHMETIC A SIGNATURE CANNOT SEE, which is the whole
 * reason the module is pure and this suite exists. Migration 0099 §8 proves the
 * SQL's shape and `tests/integration/leads.test.ts` proves its behaviour in
 * three roles; what neither can reach is what happens between the RPC row and
 * the cell:
 *
 *   - the dynamic column set is the UNION across ALL rows, not per rep, so two
 *     cards carry identical columns and can be read side by side;
 *   - Total Verified is DERIVED and never a sixth count;
 *   - the five verification buckets reconcile to the row total;
 *   - the headline is DISTINCT leads and is therefore <= the rep cards summed;
 *   - Admissions renders "Data Not Available" off a BOOLEAN rather than off a
 *     zero;
 *   - the grouped header's colSpans add up to the body's cell count.
 *
 * The last one is the colSpan-agrees check the activity grid's export carries,
 * and it matters more here: two of this grid's bands are sized by the DATA, so
 * a hard-coded span would shear the header away from the body the week the
 * client's report author adds a counsellor status.
 */

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const row = (over: Partial<LeadsReportV2Row> = {}): LeadsReportV2Row => ({
  rep_id: "rep-a",
  rep_name: "Asha",
  source_name: "Source A",
  total: 0,
  approved: 0,
  pending: 0,
  mobile_verified: 0,
  email_verified: 0,
  both_verified: 0,
  not_verified: 0,
  verification_not_set: 0,
  counsellor_statuses: {},
  form_initiations: {},
  ...over,
});

const summaryRow = (
  over: Partial<LeadsReportSummaryRow> = {},
): LeadsReportSummaryRow => ({
  total_leads: 0,
  approved: 0,
  pending: 0,
  mobile_verified: 0,
  email_verified: 0,
  both_verified: 0,
  not_verified: 0,
  verification_not_set: 0,
  admission: 0,
  admission_available: false,
  reps: 0,
  sources: 0,
  multi_rep_leads: 0,
  filter_options: {},
  ...over,
});

/**
 * Two reps, one SHARED source, one solo — the fixture the whole distinct-vs-sum
 * question needs, and the same shape the integration suite seeds in SQL.
 */
const SHARED = {
  source_name: "Shared",
  total: 4,
  approved: 2,
  pending: 1,
  mobile_verified: 1,
  email_verified: 1,
  both_verified: 1,
  not_verified: 0,
  verification_not_set: 1,
  // ⚠ BUCKET-KEYED, as `leads_report_v2()` returns it since 0105. The blanks
  // and anything unrecognised are already inside "Other / Not Set"; the RPC
  // sends no `(not set)` key on this band any more.
  counsellor_statuses: {
    Interested: 1,
    "Not Interested": 1,
    "Other / Not Set": 2,
  },
  form_initiations: { "FORM INITIATED": 2, [NOT_SET_KEY]: 2 },
} satisfies Partial<LeadsReportV2Row>;

const rows: LeadsReportV2Row[] = [
  row({ rep_id: "rep-a", rep_name: "Asha", ...SHARED }),
  row({
    rep_id: "rep-a",
    rep_name: "Asha",
    source_name: "Solo",
    total: 2,
    approved: 1,
    pending: 1,
    not_verified: 2,
    // ⚠ A KEY NO OTHER ROW CARRIES, which is what makes the union test able to
    // FAIL. With rep A and rep B holding identical key sets the assertion that
    // the column set is not per-rep would pass against a per-rep implementation.
    // It sits on `form_initiations` because that is the band still built from
    // the data; the counsellor band is the fixed allowlist either way.
    counsellor_statuses: { Interested: 1, "Follow-up": 1 },
    form_initiations: { "NOT INITIATED": 2 },
  }),
  row({ rep_id: "rep-b", rep_name: "Binod", ...SHARED }),
];

/* ------------------------------------------------------------------ */
/* One row                                                             */
/* ------------------------------------------------------------------ */

describe("one RPC row's counts", () => {
  it("derives Total Verified as mobile + email + both, never as a count of its own", () => {
    const counts = countsFromRow(
      row({ total: 10, mobile_verified: 2, email_verified: 3, both_verified: 4 }),
    );
    expect(counts.totalVerified).toBe(9);
  });

  /*
   * ⚠ AND IT IS NOT "EVERYTHING THAT IS NOT `NOT VERIFIED`". The client's own
   * BR-06 truth table emits BOTH VERIFIED when both channels are, so the three
   * positive values do not overlap — but a fifth value their report author
   * invents lands in `verification_not_set`, which is NOT verified and must not
   * be counted as such. 0098's header makes the same argument against a
   * wildcard.
   */
  it("leaves an unrecognised verification value out of Total Verified", () => {
    const counts = countsFromRow(
      row({
        total: 5,
        both_verified: 1,
        not_verified: 1,
        // "PARTIALLY VERIFIED" and the like.
        verification_not_set: 3,
      }),
    );
    expect(counts.totalVerified).toBe(1);
    expect(reconcilesVerification(counts)).toBe(true);
  });

  it("derives the payment remainder and clamps it at zero", () => {
    expect(countsFromRow(row({ total: 5, approved: 2, pending: 1 })).other).toBe(2);
    /*
     * Cannot happen while the RPC's filtered counts are subsets of `total` —
     * but this is arithmetic on numbers from another process, and a negative
     * count rendered on a client's report is a worse failure than a zero.
     */
    expect(countsFromRow(row({ total: 1, approved: 2, pending: 2 })).other).toBe(0);
  });

  it("survives a null jsonb map rather than taking the report down", () => {
    // 0099 coalesces both to `{}`; this is the wire, not the function. A
    // redefined RPC under a deployed build must cost one column, not the page.
    const counts = countsFromRow(
      row({ total: 1, counsellor_statuses: null, form_initiations: null }),
    );
    expect(counts.counsellorStatuses).toEqual({});
    expect(counts.formInitiations).toEqual({});
  });
});

/* ------------------------------------------------------------------ */
/* The dynamic column set                                              */
/* ------------------------------------------------------------------ */

describe("the dynamic column set", () => {
  /*
   * ⚠ THE UNION ACROSS EVERY ROW, NEVER PER REP. Built per rep, two reps'
   * tables would carry different columns and could not be read side by side —
   * and on paper, where a rep may land on a sheet of their own, a reader
   * comparing two cards would be comparing two column sets without being told.
   */
  it("is the union across ALL rows and not any one rep's keys", () => {
    const columns = dynamicColumnsFrom(rows, (r) => r.form_initiations);

    // Rep B's row carries no "Solo" source and so no grouping of its own for
    // that source's values, yet every key in the report is a column.
    expect(columns.map((c) => c.key).sort()).toEqual(
      ["FORM INITIATED", "NOT INITIATED", NOT_SET_KEY].sort(),
    );

    // And the model agrees — this is what every card is handed.
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    expect(model.formColumns.map((c) => c.key).sort()).toEqual(
      columns.map((c) => c.key).sort(),
    );

    // The proof it is not per-rep: the two reps hold different key sets, but
    // the column list either table renders is the same object.
    const perRepKeys = model.reps.map((rep) =>
      Object.keys(rep.formInitiations).sort(),
    );
    expect(perRepKeys[0]).not.toEqual(perRepKeys[1]);
  });

  /*
   * ⚠ DESCENDING BY TOTAL IS WHAT MAKES 25+ COLUMNS READABLE: the statuses that
   * carry leads sit beside the frozen Source and Total, and the long tail
   * scrolls off to the right. The label tie-break makes the order TOTAL, so two
   * equal columns cannot swap places between renders — which reads as a bug.
   */
  it("sorts descending by total, tie-broken by label so the order is stable", () => {
    const columns = dynamicColumnsFrom(
      [
        row({ counsellor_statuses: { Zebra: 5, Apple: 5, Busy: 9 } }),
        row({ counsellor_statuses: { Apple: 1 } }),
      ],
      (r) => r.counsellor_statuses,
    );
    expect(columns.map((c) => [c.key, c.total])).toEqual([
      ["Busy", 9],
      ["Apple", 6],
      ["Zebra", 5],
    ]);
  });

  /*
   * ⚠ THE SENTINEL IS RELABELLED, CARRIES THE FLAG, AND SENDS NO VALUE. The
   * drill-down opens the blank column on `p_value_null` because "(not set)" is
   * a LABEL — a counsellor status literally spelled that way would be the only
   * thing it matched as a value.
   */
  it("relabels the blank column and gives it the null flag, not a raw value", () => {
    const [column] = dynamicColumnsFrom(
      [row({ counsellor_statuses: { [NOT_SET_KEY]: 3 } })],
      (r) => r.counsellor_statuses,
    );
    expect(column.key).toBe(NOT_SET_KEY);
    expect(column.label).toBe(NOT_SET_LABEL);
    expect(column.isNotSet).toBe(true);
    expect(column.rawValue).toBeNull();
  });

  it("gives a named column its raw value verbatim", () => {
    const [column] = dynamicColumnsFrom(
      [row({ counsellor_statuses: { "Not Interested": 1 } })],
      (r) => r.counsellor_statuses,
    );
    expect(column.rawValue).toBe("Not Interested");
    expect(column.isNotSet).toBe(false);
  });

  it("does not pin the sentinel last — on real data it is often the largest", () => {
    const columns = dynamicColumnsFrom(
      [row({ counsellor_statuses: { [NOT_SET_KEY]: 90, Interested: 1 } })],
      (r) => r.counsellor_statuses,
    );
    // Burying the biggest column at the right-hand end of a 25-column scroll
    // would hide the most useful figure on the screen.
    expect(columns[0].key).toBe(NOT_SET_KEY);
  });

  it("keeps a counsellor bucket and a form value spelled alike apart", () => {
    const model = shapeLeadsReportV2(
      [
        row({
          total: 3,
          counsellor_statuses: { "Follow-up": 3 },
          form_initiations: { "Follow-up": 1, Done: 2 },
        }),
      ],
      shapeLeadsReportSummary(summaryRow()),
    );
    const groups = leadsReportGroups(model);
    const counsellor = groups.find((g) => g.key === "counsellor");
    const form = groups.find((g) => g.key === "form");

    // Different React keys — a key is unique per TABLE, not per band. A
    // "Follow-up" bucket and a Lead Disposition value spelled identically is not
    // far-fetched: both vocabularies come out of the same report writer.
    expect(counsellor?.columns.map((c) => c.key)).toContain(
      "counsellor:Follow-up",
    );
    expect(form?.columns.map((c) => c.key)).toContain("form:Follow-up");

    // And each accessor reads its OWN map, so they cannot read each other's.
    const rep = model.reps[0];
    expect(
      counsellor?.columns.find((c) => c.key === "counsellor:Follow-up")?.value(rep),
    ).toBe(3);
    expect(
      form?.columns.find((c) => c.key === "form:Follow-up")?.value(rep),
    ).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* The counsellor-status allowlist                                     */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE BAND IS AN ALLOWLIST AND THE FOLD IS IN SQL. `public.lead_counsellor_bucket()`
 * (migration 0105) is the only normaliser, and its own proof block exercises it
 * against the client's spellings, Meritto's uppercase, the separator variants
 * and the junk the client named. What THIS suite owns is the other half: that
 * the grid renders exactly those five buckets as columns, in a fixed order,
 * whatever the map happens to carry — which is the thing no signature can see
 * and no SQL assertion can reach.
 */
describe("the counsellor-status allowlist", () => {
  it("is the four kept statuses plus a remainder, in that order", () => {
    // The spec's four, each its own column, and the remainder LAST. "Interested
    // Lead" and "Not Interested" are columns of their own and are never merged
    // into "Interested" — the SQL matches the WHOLE normalised value for
    // exactly that reason.
    expect([...COUNSELLOR_BUCKETS]).toEqual([
      "Interested",
      "Not Interested",
      "Follow-up",
      "Interested Lead",
      "Other / Not Set",
    ]);
  });

  /*
   * ⚠ ALL FIVE, ALWAYS, EVEN THE ONES WITH NO LEADS. The RPC's map carries
   * only the buckets a source actually has, so building the list from the keys
   * PRESENT would make the column set move as the filters move — and a client
   * cannot read this month's printout against last month's if the columns
   * shuffle. A missing bucket reads 0 through the accessor.
   */
  it("renders all five columns even when the data carries only one", () => {
    const columns = counsellorColumnsFrom([
      row({ total: 2, counsellor_statuses: { "Other / Not Set": 2 } }),
    ]);
    expect(columns.map((c) => c.key)).toEqual([...COUNSELLOR_BUCKETS]);
    expect(columns.map((c) => c.total)).toEqual([0, 0, 0, 0, 2]);
  });

  /*
   * ⚠ AND THE ORDER IS FIXED, NOT SORTED BY TOTAL. `dynamicColumnsFrom()`
   * sorts descending because 25 columns are only readable with the big ones at
   * the left; five are readable in any order, and the stable one is worth more.
   */
  it("does not reorder by total the way the dynamic band does", () => {
    const columns = counsellorColumnsFrom([
      row({
        total: 100,
        counsellor_statuses: { "Other / Not Set": 90, Interested: 10 },
      }),
    ]);
    expect(columns.map((c) => c.key)).toEqual([...COUNSELLOR_BUCKETS]);
    expect(columns[0].key).toBe("Interested");
  });

  /*
   * ⚠ NO SENTINEL AND NO NULL FLAG ON THIS BAND. A blank counsellor status is
   * INSIDE "Other / Not Set" since 0105, so that column opens its drill-down on
   * its NAME — `p_value`, never `p_value_null`. Sending the flag would ask
   * `lead_rows()` about `form_initiated`'s blank predicate instead, and the
   * panel would disagree with the figure that opened it.
   */
  it("opens every column on its bucket name and never on the null flag", () => {
    for (const column of counsellorColumnsFrom(rows)) {
      expect(column.isNotSet).toBe(false);
      expect(column.rawValue).toBe(column.key);
      expect(column.label).toBe(column.key);
    }
  });

  /*
   * ⚠ THE RECONCILIATION, WHICH IS THE WHOLE POINT OF THE REMAINDER. The five
   * buckets partition the row — the SQL's `else` claims every unrecognised
   * value, a blank and a null — so the band adds up to `total` at every level
   * the screen prints one: a source, a rep's All-sources row, and the grand
   * total card.
   */
  it("adds up to the row total per source, per rep and in the grand total", () => {
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    const sumOf = (counts: { counsellorStatuses: Record<string, number> }) =>
      COUNSELLOR_BUCKETS.reduce(
        (total, key) => total + (counts.counsellorStatuses[key] ?? 0),
        0,
      );

    for (const rep of model.reps) {
      for (const source of rep.sources) {
        expect(sumOf(source)).toBe(source.total);
      }
      expect(sumOf(rep)).toBe(rep.total);
    }
    expect(sumOf(model.cardSum)).toBe(model.cardSum.total);
  });

  /*
   * ⚠ A KEY THE ALLOWLIST DOES NOT NAME GETS NO COLUMN, which is the guard
   * against the two halves drifting. The RPC cannot emit one — 0105 §5b asserts
   * the fold produces exactly these five — so a sixth key arriving here means
   * the function was edited and this constant was not, and the honest failure is
   * a visible gap in the reconciliation rather than a column nobody specified.
   */
  it("gives no column to a key outside the allowlist", () => {
    const columns = counsellorColumnsFrom([
      row({ total: 3, counsellor_statuses: { "Prospect 2027": 3 } }),
    ]);
    expect(columns.map((c) => c.key)).toEqual([...COUNSELLOR_BUCKETS]);
    expect(columns.every((c) => c.total === 0)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* The model                                                           */
/* ------------------------------------------------------------------ */

describe("the shaped model", () => {
  it("groups by rep in the RPC's order, without re-sorting", () => {
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    expect(model.reps.map((r) => r.repName)).toEqual(["Asha", "Binod"]);
    expect(model.reps[0].sources.map((s) => s.sourceName)).toEqual([
      "Shared",
      "Solo",
    ]);
  });

  it("sums a rep's sources into their card, maps included", () => {
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    const asha = model.reps[0];
    expect(asha.total).toBe(6);
    expect(asha.approved).toBe(3);
    // Shared's one plus Solo's one.
    expect(asha.counsellorStatuses.Interested).toBe(2);
    expect(asha.counsellorStatuses["Follow-up"]).toBe(1);
    expect(asha.formInitiations[NOT_SET_KEY]).toBe(2);
    expect(asha.formInitiations["NOT INITIATED"]).toBe(2);
  });

  it("reconciles the five verification buckets on every row and every card", () => {
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    for (const rep of model.reps) {
      expect(reconcilesVerification(rep)).toBe(true);
      for (const source of rep.sources) {
        expect(reconcilesVerification(source)).toBe(true);
      }
    }
    expect(reconcilesVerification(model.cardSum)).toBe(true);
  });

  it("makes the dynamic maps add up to their row's own total", () => {
    const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
    for (const rep of model.reps) {
      for (const source of rep.sources) {
        const sum = Object.values(source.counsellorStatuses).reduce(
          (a, b) => a + b,
          0,
        );
        expect(sum).toBe(source.total);
      }
    }
  });

  /*
   * ⚠ THE RELATION THE WHOLE GRAND-TOTAL CARD IS BUILT ON. A lead on a source
   * two reps work is in both cards — that is what the mapping means — so the
   * cards summed EXCEED the number of leads that exist, and the headline is
   * `count(distinct l.id)`. A `count(*)` in the summary would make the headline
   * the larger figure and `multiRepLeads` would then explain a gap that is no
   * longer there.
   */
  it("keeps the distinct headline at or below the sum of the rep cards", () => {
    const model = shapeLeadsReportV2(
      rows,
      // Six distinct leads: Shared's four and Solo's two.
      shapeLeadsReportSummary(summaryRow({ total_leads: 6, multi_rep_leads: 4 })),
    );
    // The cards: Asha's six plus Binod's four.
    expect(model.cardSum.total).toBe(10);
    expect(model.summary.totalLeads).toBeLessThanOrEqual(model.cardSum.total);
    expect(model.summary.multiRepLeads).toBe(4);
  });

  it("falls back to Unnamed member for a profile row with no name", () => {
    const model = shapeLeadsReportV2(
      [row({ rep_name: "   ", total: 1 })],
      shapeLeadsReportSummary(summaryRow()),
    );
    expect(model.reps[0].repName).toBe("Unnamed member");
  });

  it("shapes an empty report rather than refusing it", () => {
    const model = shapeLeadsReportV2([], shapeLeadsReportSummary(null));
    expect(model.reps).toEqual([]);
    // ⚠ THE DYNAMIC BAND IS EMPTY AND THE ALLOWLIST BAND IS NOT. Lead
    // Disposition has no keys to discover; the counsellor band is the fixed
    // five whatever the data holds, which is what keeps the column set stable
    // between an empty report and a full one.
    expect(model.formColumns).toEqual([]);
    expect(model.counsellorColumns.map((c) => c.key)).toEqual([
      ...COUNSELLOR_BUCKETS,
    ]);
    expect(model.counsellorColumns.every((c) => c.total === 0)).toBe(true);
    expect(model.cardSum.total).toBe(0);
    expect(model.summary.admissionAvailable).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* The summary                                                         */
/* ------------------------------------------------------------------ */

describe("the summary", () => {
  it("derives Total Verified the same way a row does, so a tile and a column agree", () => {
    const summary = shapeLeadsReportSummary(
      summaryRow({
        total_leads: 20,
        mobile_verified: 2,
        email_verified: 3,
        both_verified: 4,
        not_verified: 10,
        verification_not_set: 1,
      }),
    );
    expect(summary.totalVerified).toBe(9);
    // And the five still partition the headline.
    expect(
      summary.mobileVerified +
        summary.emailVerified +
        summary.bothVerified +
        summary.notVerified +
        summary.verificationNotSet,
    ).toBe(summary.totalLeads);
  });

  /*
   * ⚠ LOCKED DECISION 2, AND IT READS THE BOOLEAN RATHER THAN THE COUNT. A zero
   * that means "no data" and a zero that means "nobody was admitted" are
   * indistinguishable on a tile — which is exactly how 0082's broken Verified
   * predicate read a wrong figure for two migrations.
   */
  it("says Admissions are unavailable off the flag, not off a zero count", () => {
    const absent = shapeLeadsReportSummary(
      summaryRow({ admission: 0, admission_available: false }),
    );
    expect(absent.admissionAvailable).toBe(false);

    // ⚠ A POPULATED COLUMN WITH NOBODY ADMITTED IS A TRUE 0 AND MUST RENDER AS
    // ONE. This is the case the boolean exists to tell apart, and the reason
    // the tile cannot just test `admission > 0`.
    const populated = shapeLeadsReportSummary(
      summaryRow({ admission: 0, admission_available: true }),
    );
    expect(populated.admissionAvailable).toBe(true);
    expect(populated.admission).toBe(0);
  });

  it("treats a missing row or a null flag as unavailable rather than as true", () => {
    expect(shapeLeadsReportSummary(null).admissionAvailable).toBe(false);
    expect(
      shapeLeadsReportSummary({
        ...summaryRow(),
        // A database behind the code, or a key that never arrived.
        admission_available: null as unknown as boolean,
      }).admissionAvailable,
    ).toBe(false);
  });

  it("defaults the filter options to an object rather than null", () => {
    // An absent key is a crash in a component; an empty object is an empty
    // picker. Pass 4 reads this.
    expect(shapeLeadsReportSummary(summaryRow({ filter_options: null })).filterOptions).toEqual(
      {},
    );
  });
});

/* ------------------------------------------------------------------ */
/* The column layout                                                   */
/* ------------------------------------------------------------------ */

describe("the grouped column layout", () => {
  const model = shapeLeadsReportV2(rows, shapeLeadsReportSummary(summaryRow()));
  const groups = leadsReportGroups(model);

  /*
   * ⚠ THE colSpan-AGREES CHECK. Row 1 of the `<thead>` is two `rowSpan={2}`
   * cells plus one `colSpan` per band; row 2 is one cell per column; a body row
   * is two frozen cells plus one per column. All three have to come to the same
   * width, or the header shears away from the body and every heading sits over
   * the wrong figures — silently, and worst of all on a printout.
   */
  it("makes the bands' colSpans add up to the body's cell count", () => {
    const bandSpan = groups.reduce((sum, g) => sum + g.columns.length, 0);
    const row2 = leadsReportColumns(groups).length;

    expect(row2).toBe(bandSpan);
    expect(leadsReportColumnCount(groups)).toBe(2 + bandSpan);
  });

  it("puts the dynamic bands last, so no existing column ever moves", () => {
    // A band inserted between Application Status and Verification would shift
    // every column after it on a client's PDF the week their report author adds
    // a counsellor status.
    expect(groups.map((g) => g.key)).toEqual([
      "payment",
      "verification",
      "counsellor",
      "form",
    ]);
  });

  it("omits an empty band rather than rendering a colSpan of zero", () => {
    // Invalid markup, and it happens on a fresh database — which is the first
    // thing anybody sees. Since 0105 only Lead Disposition can BE empty: the
    // counsellor band is the fixed five whatever the data holds.
    const empty = shapeLeadsReportV2([], shapeLeadsReportSummary(null));
    expect(leadsReportGroups(empty).map((g) => g.key)).toEqual([
      "payment",
      "verification",
      "counsellor",
    ]);
    // And the header still agrees with the body, which is what the guard is for.
    expect(leadsReportColumnCount(leadsReportGroups(empty))).toBe(
      2 + leadsReportColumns(leadsReportGroups(empty)).length,
    );
  });

  /*
   * ⚠ "Total verified" HAS NO BUCKET AND SO OPENS NOTHING. It is derived, and
   * `lead_rows()` has no `p_field` selecting mobile + email + both together —
   * so there is no predicate for a panel to run. A count and the page it opens
   * must agree, and where they cannot the only honest panel is none.
   */
  it("gives Total Verified no drill-down field, and every other fixed column one", () => {
    const columns = leadsReportColumns(LEADS_REPORT_GROUPS);
    const derived = columns.filter((c) => c.field === null);
    expect(derived.map((c) => c.key)).toEqual(["verified_total"]);
    // Seven, not eight: the Verification "Not set" column came off the grid in
    // the same release as the counsellor allowlist. Its COUNT did not — see
    // below.
    expect(columns.length - derived.length).toBe(7);
  });

  /*
   * ⚠ THE VERIFICATION "Not set" COLUMN IS GONE AND ITS COUNT IS NOT, and the
   * second half is what this pins. `verificationNotSet` is the REMAINDER that
   * makes the other four partition `total` — 0099 writes it as a `not in` so it
   * holds whatever arrives in the column, `reconcilesVerification()` asserts it
   * and the page prints a notice when it fails. Drop the count with the column
   * and the day their report emits a fifth value the four remaining figures
   * silently stop adding up, with nothing on screen to account for the gap.
   */
  it("has no Verification Not-set column, and still reconciles without one", () => {
    const keys = leadsReportColumns(LEADS_REPORT_GROUPS).map((c) => c.key);
    expect(keys).not.toContain("verified_unset");
    expect(keys.filter((k) => k.startsWith("verified_"))).toEqual([
      "verified_total",
      "verified_mobile",
      "verified_email",
      "verified_both",
      "verified_not",
    ]);

    // The count is still shaped, and the partition still holds, with one of the
    // five buckets now carrying leads nothing on the grid links to.
    const counts = countsFromRow(
      row({
        total: 10,
        mobile_verified: 1,
        email_verified: 1,
        both_verified: 1,
        not_verified: 5,
        verification_not_set: 2,
      }),
    );
    expect(counts.verificationNotSet).toBe(2);
    expect(reconcilesVerification(counts)).toBe(true);
    // And the four printed columns deliberately do NOT come to the total — the
    // missing two are the remainder, which is why the band's first column reads
    // "Total verified" rather than anything suggesting a subtotal.
    expect(
      counts.mobileVerified +
        counts.emailVerified +
        counts.bothVerified +
        counts.notVerified,
    ).toBe(counts.total - counts.verificationNotSet);
  });

  /*
   * ⚠ EVERY FIELD THE LAYOUT NAMES IS ONE `lead_rows()` ACCEPTS. 0099 §6 raises
   * on a name it does not know rather than falling through to the unfiltered
   * set, so a typo here is an error in a panel rather than a wrong list — but it
   * is still a panel that does not open, and this is cheaper than finding out
   * from a client.
   */
  it("names only drill-down fields the RPC accepts", () => {
    for (const column of leadsReportColumns(groups)) {
      if (column.field === null) continue;
      expect(LEAD_DRILL_FIELDS).toContain(column.field);
    }
  });

  it("points both dynamic bands at their own field", () => {
    expect(
      groups.find((g) => g.key === "counsellor")?.columns.every(
        (c) => c.field === "counsellor_status",
      ),
    ).toBe(true);
    expect(
      groups.find((g) => g.key === "form")?.columns.every(
        (c) => c.field === "form_initiated",
      ),
    ).toBe(true);
  });

  it("reads every fixed column off the counts it was given", () => {
    const counts = countsFromRow(
      row({
        total: 10,
        approved: 4,
        pending: 3,
        mobile_verified: 1,
        email_verified: 1,
        both_verified: 1,
        not_verified: 6,
        verification_not_set: 1,
      }),
    );
    const byKey = Object.fromEntries(
      leadsReportColumns(LEADS_REPORT_GROUPS).map((c) => [c.key, c.value(counts)]),
    );
    expect(byKey).toEqual({
      approved: 4,
      pending: 3,
      other: 3,
      verified_total: 3,
      verified_mobile: 1,
      verified_email: 1,
      verified_both: 1,
      verified_not: 6,
    });
  });

  /*
   * ⚠ "OTHER" IS UNCONDITIONAL, unlike the old report's `onlyWithRemainder`.
   * That flag existed because a column of zeros among six is noise; among twenty
   * it is a column, and dropping it would make approved + pending fail to add up
   * to Total with nothing on screen to account for the gap — on a grid whose
   * whole point is that the bands reconcile.
   */
  it("keeps the payment remainder as a column even when it is empty", () => {
    expect(
      leadsReportColumns(LEADS_REPORT_GROUPS).map((c) => c.key),
    ).toContain("other");
  });
});
