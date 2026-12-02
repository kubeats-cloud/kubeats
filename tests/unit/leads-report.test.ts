import { describe, expect, it } from "vitest";
import {
  shapeLeadsReport,
  type LeadsReportRow,
} from "@/lib/leads-report";

/**
 * The staff leads report's shaping.
 *
 * `leads_report()` (migration 0079) returns one flat row per rep-and-source;
 * the screen renders a block per rep with a subtotal, over an overall total. So
 * everything worth getting wrong here is arithmetic and grouping, and all of it
 * is pure — `shapeLeadsReport()` takes rows and returns a model with no
 * database anywhere near it.
 *
 * WHAT THIS DOES NOT COVER, deliberately: that an admin sees every rep, that a
 * team lead sees only their own, that a rep sees nothing, and that the counts
 * match real data. All four are properties of the RPC's `supervises()` clause
 * and of SQL `count(... ) filter (...)`, so they are proven with real sessions
 * in tests/integration/leads.test.ts. A unit test asserting them here could
 * only re-state its own fixture.
 */

const row = (
  over: Partial<LeadsReportRow> & Pick<LeadsReportRow, "rep_id" | "source_name">,
): LeadsReportRow => ({
  rep_name: "Asha Rao",
  total: 0,
  approved: 0,
  pending: 0,
  ...over,
});

describe("shapeLeadsReport", () => {
  it("groups flat rows into one block per rep", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", rep_name: "Asha Rao", source_name: "Google Ads", total: 10, approved: 4, pending: 6 }),
      row({ rep_id: "r1", rep_name: "Asha Rao", source_name: "Website", total: 5, approved: 1, pending: 4 }),
      row({ rep_id: "r2", rep_name: "Binod Kumar", source_name: "Walk-in", total: 3, approved: 3, pending: 0 }),
    ]);

    expect(model.reps).toHaveLength(2);
    expect(model.reps[0].repName).toBe("Asha Rao");
    expect(model.reps[0].sources.map((s) => s.sourceName)).toEqual([
      "Google Ads",
      "Website",
    ]);
    expect(model.reps[1].repName).toBe("Binod Kumar");
    expect(model.reps[1].sources).toHaveLength(1);
  });

  it("sums each rep's sources into their own subtotal", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 10, approved: 4, pending: 6 }),
      row({ rep_id: "r1", source_name: "Website", total: 5, approved: 1, pending: 4 }),
    ]);

    const rep = model.reps[0];
    expect(rep.total).toBe(15);
    expect(rep.approved).toBe(5);
    expect(rep.pending).toBe(10);
  });

  it("sums every rep into the overall total", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 10, approved: 4, pending: 6 }),
      row({ rep_id: "r2", source_name: "Walk-in", total: 3, approved: 3, pending: 0 }),
    ]);

    expect(model.total).toBe(13);
    expect(model.approved).toBe(7);
    expect(model.pending).toBe(6);
  });

  /*
   * ⚠ THE THIRD PAYMENT STATUS, WHICH IS THE CASE THAT ACTUALLY TURNS UP.
   *
   * The RPC counts `ilike 'Payment Approved'` and `ilike 'Payment Pending'` and
   * nothing else, so a lead carrying a third status — or a blank cell, or a
   * value their report author renamed — is in `total` and in NEITHER of the
   * other two. Without `other` the screen would show 10 / 4 / 3 and a reader
   * would be left wondering where the other three went; worse, somebody would
   * eventually "fix" it by folding the unknowns into pending, which overstates
   * the chase list.
   */
  it("accounts for a payment status that is neither approved nor pending", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 10, approved: 4, pending: 3 }),
    ]);

    const source = model.reps[0].sources[0];
    expect(source.total).toBe(10);
    expect(source.approved).toBe(4);
    expect(source.pending).toBe(3);
    expect(source.other).toBe(3);
    // And it rolls up both levels, or the rep line and the overall line would
    // each fail to add up on their own.
    expect(model.reps[0].other).toBe(3);
    expect(model.other).toBe(3);
  });

  it("reports zero other when the two statuses account for everything", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 7, approved: 5, pending: 2 }),
    ]);
    expect(model.reps[0].sources[0].other).toBe(0);
    expect(model.other).toBe(0);
  });

  /*
   * A mapped source with nothing in it is a real row and must survive. The RPC
   * LEFT JOINs `leads` and counts `l.id` for exactly this: "you have this
   * source and this upload brought you nothing from it" is information, and an
   * INNER JOIN would make it indistinguishable from a mapping nobody made.
   */
  it("keeps a mapped source that has no leads, as a zero row", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Dormant Source", total: 0, approved: 0, pending: 0 }),
    ]);
    expect(model.reps).toHaveLength(1);
    expect(model.reps[0].sources[0]).toMatchObject({
      sourceName: "Dormant Source",
      total: 0,
      approved: 0,
      pending: 0,
      other: 0,
    });
  });

  /*
   * ⚠ NEVER RE-SORTED. `leads_report()` already orders by
   * `rep_name nulls last, source_name`; re-sorting here would mean the screen
   * and the RPC each hold an opinion about order, and the day one changed the
   * other would silently disagree. A Map preserves insertion order, so this
   * function regroups and never reorders — asserted with rows deliberately out
   * of alphabetical order.
   */
  it("preserves the RPC's order rather than imposing its own", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r2", rep_name: "Zara Khan", source_name: "Zebra" }),
      row({ rep_id: "r2", rep_name: "Zara Khan", source_name: "Alpha" }),
      row({ rep_id: "r1", rep_name: "Asha Rao", source_name: "Beta" }),
    ]);

    expect(model.reps.map((rep) => rep.repName)).toEqual([
      "Zara Khan",
      "Asha Rao",
    ]);
    expect(model.reps[0].sources.map((s) => s.sourceName)).toEqual([
      "Zebra",
      "Alpha",
    ]);
  });

  /* A profile row with no name, not a missing rep: the RPC inner-joins
     profiles, so a row exists for every rep_id here. */
  it("labels a nameless profile the way the team list does", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", rep_name: null, source_name: "Google Ads" }),
      row({ rep_id: "r2", rep_name: "   ", source_name: "Website" }),
    ]);
    expect(model.reps[0].repName).toBe("Unnamed member");
    expect(model.reps[1].repName).toBe("Unnamed member");
  });

  it("returns an empty model for no rows", () => {
    const model = shapeLeadsReport([]);
    expect(model).toEqual({
      reps: [],
      total: 0,
      approved: 0,
      pending: 0,
      other: 0,
    });
  });

  /*
   * Defensive, and worth the two lines: these numbers come from another
   * process. `approved + pending` cannot exceed `total` while the RPC's
   * filtered counts are subsets of it — but a negative count rendered on a
   * client's report is a worse failure than a zero, so the remainder is
   * clamped.
   */
  it("clamps the remainder at zero rather than rendering a negative count", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Impossible", total: 2, approved: 2, pending: 2 }),
    ]);
    expect(model.reps[0].sources[0].other).toBe(0);
    expect(model.other).toBe(0);
  });
});
