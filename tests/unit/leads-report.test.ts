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
  // Migration 0082's two counts. Defaulted to zero like the rest, so every
  // test written before they existed still describes the case it meant to.
  admission: 0,
  verified: 0,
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
      admission: 0,
      verified: 0,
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

/* ------------------------------------------------------------------ */

/**
 * Migration 0082's Admission and Verified counts, through all three levels.
 *
 * ⚠ WHAT IS BEING TESTED HERE IS ADDITION, AND NOTHING ELSE. The counts
 * themselves are `count(l.id) filter (where l.admission_status ilike
 * 'Admitted')` inside a SECURITY DEFINER function, so WHICH leads they count —
 * and that they are independent of `payment_status` — is proven against real
 * rows in tests/integration/leads.test.ts. `shapeLeadsReport()` only sums what
 * arrives, so that is what these assert: per source, per rep, and across reps.
 *
 * The three levels are asserted separately rather than once at the top, because
 * they are three separate pieces of code — the per-source object, the
 * accumulation onto an existing rep, and the final `reduce` — and the screen
 * renders all three. A figure that is right overall and wrong on one rep's line
 * is the failure a reader would spot first and trust least.
 */
describe("shapeLeadsReport — admission and verified", () => {
  it("passes both counts through onto each source", () => {
    const model = shapeLeadsReport([
      row({
        rep_id: "r1",
        source_name: "Google Ads",
        total: 10,
        approved: 4,
        pending: 6,
        admission: 3,
        verified: 7,
      }),
    ]);

    expect(model.reps[0].sources[0]).toMatchObject({
      sourceName: "Google Ads",
      total: 10,
      admission: 3,
      verified: 7,
    });
  });

  it("sums both counts into the rep's own subtotal", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 10, admission: 3, verified: 7 }),
      row({ rep_id: "r1", source_name: "Website", total: 5, admission: 2, verified: 1 }),
    ]);

    const rep = model.reps[0];
    expect(rep.total).toBe(15);
    expect(rep.admission).toBe(5);
    expect(rep.verified).toBe(8);
  });

  it("sums both counts across every rep into the grand total", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", rep_name: "Asha Rao", source_name: "Google Ads", total: 10, admission: 3, verified: 7 }),
      row({ rep_id: "r1", rep_name: "Asha Rao", source_name: "Website", total: 5, admission: 2, verified: 1 }),
      row({ rep_id: "r2", rep_name: "Binod Kumar", source_name: "Walk-in", total: 4, admission: 4, verified: 0 }),
    ]);

    expect(model.total).toBe(19);
    expect(model.admission).toBe(9);
    expect(model.verified).toBe(8);
    // And the per-rep lines the grand total is made of, so a failure says which
    // of the two sums went wrong.
    expect(model.reps.map((rep) => rep.admission)).toEqual([5, 4]);
    expect(model.reps.map((rep) => rep.verified)).toEqual([8, 0]);
  });

  /*
   * ⚠ THE TWO COUNTS ARE INDEPENDENT OF THE PAYMENT SPLIT, AND THIS IS THE
   * ASSERTION THAT SAYS SO IN TYPESCRIPT.
   *
   * A lead may be Admitted with payment still pending, or verified with no
   * payment at all. So the figures legitimately cross: here every one of the
   * eight leads is Admitted while only one has paid, and none is verified.
   * Nothing in the model may reconcile the two — the wrong change this guards
   * against is somebody "fixing" a column of zeros by deriving it from
   * `approved`, which is exactly the shape of mistake that reads plausible on a
   * screen. Migrations 0082 §4e and 0098 §4h both assert the same thing against
   * the SQL body — 0098 because it rewrote that body and so had to re-declare
   * every property 0082 had checked.
   */
  it("does not reconcile either count against the payment split", () => {
    const model = shapeLeadsReport([
      row({
        rep_id: "r1",
        source_name: "Google Ads",
        total: 8,
        approved: 1,
        pending: 7,
        admission: 8,
        verified: 0,
      }),
    ]);

    const source = model.reps[0].sources[0];
    expect(source.admission).toBe(8);
    expect(source.verified).toBe(0);
    // Untouched by admission being higher than approved.
    expect(source.approved).toBe(1);
    expect(source.pending).toBe(7);
    expect(model.admission).toBe(8);
    expect(model.approved).toBe(1);
  });

  /*
   * ⚠ `other` IS STILL THE PAYMENT REMAINDER AND THE TWO NEW COUNTS MUST NOT
   * ENTER IT. `other` is `total - approved - pending`; if either new count ever
   * found its way into that expression the remainder would go wrong — and would
   * go wrong QUIETLY, as a number that still looks like a number. Here the
   * payment remainder is 3 while admission is 8 and verified is 5, so any
   * contamination changes the answer.
   */
  it("keeps the payment remainder free of both new counts", () => {
    const model = shapeLeadsReport([
      row({
        rep_id: "r1",
        source_name: "Google Ads",
        total: 10,
        approved: 4,
        pending: 3,
        admission: 8,
        verified: 5,
      }),
    ]);

    expect(model.reps[0].sources[0].other).toBe(3);
    expect(model.reps[0].other).toBe(3);
    expect(model.other).toBe(3);
  });

  /*
   * ⚠ ZERO MUST COME THROUGH AS THE NUMBER 0, NOT AS NULL OR UNDEFINED. The
   * page formats these with `toLocaleString` and `undefined` renders "NaN" —
   * which is how a correct zero would reach a client's PDF looking like a bug.
   *
   * The two columns no longer read zero for the same reason, and the difference
   * is worth knowing while reading this:
   *
   *   `verified`   USED to read 0 everywhere because 0082's predicate compared
   *                against the bare word "Verified", which no Meritto export
   *                contains. Migration 0098 corrected it, and on the client's
   *                real file it now reads 12,170 of 80,012. So a zero here is a
   *                fixture choice, not a description of production.
   *   `admission`  still reads 0, and honestly: the client's fourteen-column
   *                export has no Admission Status column at all, so the field
   *                is null on every row. No predicate could change that; what
   *                it needs is "Data Not Available" on the screen.
   *
   * Either way the SHAPING is the same arithmetic, which is all this file
   * tests — it never sees a predicate.
   */
  it("carries a genuine zero rather than a missing figure", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Google Ads", total: 480, approved: 300, pending: 180 }),
    ]);

    const source = model.reps[0].sources[0];
    expect(source.admission).toBe(0);
    expect(source.verified).toBe(0);
    expect(model.admission).toBe(0);
    expect(model.verified).toBe(0);
    expect(Number.isNaN(model.admission)).toBe(false);
    expect(Number.isNaN(model.verified)).toBe(false);
  });

  /* A mapped source with no leads at all reports zero on all six counts, for
     the reason the LEFT JOIN exists. */
  it("reports zero on both counts for a mapped source with no leads", () => {
    const model = shapeLeadsReport([
      row({ rep_id: "r1", source_name: "Dormant Source" }),
    ]);

    expect(model.reps[0].sources[0]).toMatchObject({
      sourceName: "Dormant Source",
      total: 0,
      approved: 0,
      pending: 0,
      admission: 0,
      verified: 0,
      other: 0,
    });
  });
});
