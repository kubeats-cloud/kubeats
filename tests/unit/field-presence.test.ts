import { describe, expect, it } from "vitest";

import { splitFieldPresence, type FieldPresenceVisit } from "@/lib/field-presence";

/**
 * The arithmetic behind the member hub's "Field presence" block.
 *
 * ASSERTED WITHOUT RENDERING ANYTHING, which is the whole reason the split and
 * the totals were pulled out of the component. The numbers an admin judges a
 * rep by — how many arrivals, how much time on site, when the day started —
 * are now provable against a plain array, so a change to the markup cannot
 * quietly move one of them.
 */

/** A planned visit, with only the fields the helper actually reads. */
function plan(
  id: string,
  overrides: Partial<FieldPresenceVisit & { id: string }> = {},
): FieldPresenceVisit & { id: string } {
  return {
    id,
    date: "2026-11-12",
    instituteName: "Rajkot Science Academy",
    checkinAt: null,
    checkoutAt: null,
    minutes: null,
    cancelledAt: null,
    ...overrides,
  };
}

/** 2026-11-12, as a timestamp with the app's own offset. */
const ist = (clock: string) => `2026-11-12T${clock}+05:30`;

const ids = (visits: readonly { id: string }[]) => visits.map((v) => v.id);

describe("splitFieldPresence — which half a plan belongs to", () => {
  it("splits on the arrival, and on nothing else", () => {
    const split = splitFieldPresence([
      plan("arrived", { checkinAt: ist("09:00:00") }),
      plan("never-arrived"),
      // Checked in and still inside: recorded, because the arrival happened.
      plan("still-inside", { checkinAt: ist("14:00:00"), checkoutAt: null }),
    ]);

    expect(ids(split.recorded.map((r) => r.visit))).toEqual(["arrived", "still-inside"]);
    expect(ids(split.notRecorded)).toEqual(["never-arrived"]);
  });

  it("drops a cancelled plan from both halves", () => {
    // A plan that was called off is not a visit the rep failed to make. The
    // query filters these out too; this is the guard that holds if it stops.
    const split = splitFieldPresence([
      plan("kept", { checkinAt: ist("09:00:00") }),
      plan("called-off", { cancelledAt: "2026-11-11T18:00:00+05:30" }),
      plan("owed"),
    ]);

    expect(ids(split.recorded.map((r) => r.visit))).toEqual(["kept"]);
    expect(ids(split.notRecorded)).toEqual(["owed"]);
    expect(split.summary.recorded).toBe(1);
    expect(split.summary.notRecorded).toBe(1);
  });

  it("treats an absent cancelledAt as not cancelled", () => {
    // The field is optional on the input type, so a caller holding a narrower
    // row must not have every one of its visits swallowed.
    const bare = { date: "2026-11-12", instituteName: "A", checkinAt: ist("09:00:00"), checkoutAt: null, minutes: null };
    expect(splitFieldPresence([bare]).recorded).toHaveLength(1);
  });
});

describe("splitFieldPresence — the recorded sequence", () => {
  it("orders by check-in and numbers 1..N in that order", () => {
    const split = splitFieldPresence([
      plan("third", { checkinAt: ist("15:30:00") }),
      plan("first", { checkinAt: ist("09:05:00") }),
      plan("second", { checkinAt: ist("11:45:00") }),
    ]);

    expect(split.recorded.map((r) => [r.sequence, r.visit.id])).toEqual([
      [1, "first"],
      [2, "second"],
      [3, "third"],
    ]);
  });

  it("compares instants, not strings", () => {
    /*
     * THE BUG THIS RULES OUT. The same two moments written from different
     * offsets sort the wrong way round lexicographically: "2026-11-12T04:30"
     * (UTC, = 10:00 IST) is a smaller string than "2026-11-12T09:00+05:30"
     * (= 09:00 IST) while being the LATER instant.
     */
    const split = splitFieldPresence([
      plan("ten-utc", { checkinAt: "2026-11-12T04:30:00Z" }),
      plan("nine-ist", { checkinAt: "2026-11-12T09:00:00+05:30" }),
    ]);

    expect(split.recorded.map((r) => r.visit.id)).toEqual(["nine-ist", "ten-utc"]);
  });

  it("breaks a tie on the institute name rather than on query order", () => {
    const split = splitFieldPresence([
      plan("zeta", { checkinAt: ist("09:00:00"), instituteName: "Zeta School" }),
      plan("alpha", { checkinAt: ist("09:00:00"), instituteName: "Alpha School" }),
    ]);
    expect(split.recorded.map((r) => r.visit.id)).toEqual(["alpha", "zeta"]);
  });

  it("numbers nothing in the unrecorded half", () => {
    // It is a backlog, not a sequence: there is no scheduled-time column on
    // daily_plans, so these rows have no order to be the Nth of.
    const split = splitFieldPresence([plan("owed")]);
    expect(split.notRecorded).toEqual([plan("owed")]);
    expect(split.recorded).toEqual([]);
  });
});

describe("splitFieldPresence — the unrecorded backlog", () => {
  it("puts the newest day first, then sorts by institute", () => {
    const split = splitFieldPresence([
      plan("old-zeta", { date: "2026-11-10", instituteName: "Zeta School" }),
      plan("new", { date: "2026-11-12", instituteName: "Mid School" }),
      plan("old-alpha", { date: "2026-11-10", instituteName: "Alpha School" }),
    ]);

    expect(ids(split.notRecorded)).toEqual(["new", "old-alpha", "old-zeta"]);
  });

  it("never interrupts the recorded sequence", () => {
    const split = splitFieldPresence([
      plan("owed-later", { date: "2026-11-13" }),
      plan("arrived", { checkinAt: ist("09:00:00") }),
    ]);
    expect(split.recorded).toHaveLength(1);
    expect(split.recorded[0]!.sequence).toBe(1);
    expect(ids(split.notRecorded)).toEqual(["owed-later"]);
  });
});

describe("splitFieldPresence — the six summary values", () => {
  it("reads first check-in, last check-out, both counts, total and span", () => {
    const split = splitFieldPresence([
      plan("a", {
        checkinAt: ist("09:05:00"),
        checkoutAt: ist("10:05:00"),
        minutes: 60,
      }),
      plan("b", {
        checkinAt: ist("11:45:00"),
        checkoutAt: ist("12:15:00"),
        minutes: 30,
      }),
      // Latest arrival, latest departure — and the one that makes the span
      // longer than the two durations put together.
      plan("c", {
        checkinAt: ist("15:30:00"),
        checkoutAt: ist("17:05:00"),
        minutes: 95,
      }),
      plan("owed-1"),
      plan("owed-2", { instituteName: "Alpha School" }),
    ]);

    expect(split.summary).toEqual({
      firstCheckinAt: ist("09:05:00"),
      lastCheckoutAt: ist("17:05:00"),
      recorded: 3,
      notRecorded: 2,
      totalMinutes: 185,
      // 09:05 → 17:05 is eight hours of being out, holding 3h 5m on site.
      spanMinutes: 480,
    });
  });

  it("excludes an unrecorded plan from the duration sum", () => {
    // It contributes null minutes by construction — there is no arrival for a
    // duration to be measured from — so this is a guard against a future
    // caller handing the helper a figure it should not trust.
    const split = splitFieldPresence([
      plan("arrived", { checkinAt: ist("09:00:00"), checkoutAt: ist("10:00:00"), minutes: 60 }),
      plan("owed", { minutes: 999 }),
    ]);
    expect(split.summary.totalMinutes).toBe(60);
  });

  it("totals a day of nothing but unrecorded plans at zero", () => {
    const split = splitFieldPresence([plan("owed-1"), plan("owed-2")]);
    expect(split.summary).toEqual({
      firstCheckinAt: null,
      lastCheckoutAt: null,
      recorded: 0,
      notRecorded: 2,
      totalMinutes: 0,
      spanMinutes: null,
    });
  });

  it("has no span, and no last check-out, while the rep is still inside", () => {
    // A first check-in with no last check-out is a true and common state, not
    // a gap to be filled from the arrival or from another visit.
    const split = splitFieldPresence([
      plan("open", { checkinAt: ist("09:00:00"), checkoutAt: null, minutes: null }),
    ]);
    expect(split.summary.firstCheckinAt).toBe(ist("09:00:00"));
    expect(split.summary.lastCheckoutAt).toBeNull();
    expect(split.summary.spanMinutes).toBeNull();
    expect(split.summary.totalMinutes).toBe(0);
  });

  it("takes the last check-out from whichever visit holds it, not the last arrival", () => {
    /*
     * A rep can finish a long afternoon visit and then check in somewhere else
     * without checking out. Reading the departure off the LAST row would then
     * report "Not recorded" for a day that has a perfectly good last
     * check-out, and lose the span with it.
     */
    const split = splitFieldPresence([
      plan("long", { checkinAt: ist("13:00:00"), checkoutAt: ist("16:30:00"), minutes: 210 }),
      plan("open", { checkinAt: ist("17:00:00"), checkoutAt: null, minutes: null }),
    ]);
    expect(split.summary.lastCheckoutAt).toBe(ist("16:30:00"));
    expect(split.summary.spanMinutes).toBe(210);
    expect(split.summary.totalMinutes).toBe(210);
  });

  it("empties cleanly", () => {
    const split = splitFieldPresence([]);
    expect(split.recorded).toEqual([]);
    expect(split.notRecorded).toEqual([]);
    expect(split.summary.spanMinutes).toBeNull();
    expect(split.summary.totalMinutes).toBe(0);
  });

  it("never reports a negative span", () => {
    // Impossible from the database; a clock-skewed row would otherwise print
    // "-12h 0m" on a client's report, and zero is the less wrong of the two.
    const split = splitFieldPresence([
      plan("skewed", { checkinAt: ist("09:00:00"), checkoutAt: ist("08:00:00"), minutes: 0 }),
    ]);
    expect(split.summary.spanMinutes).toBe(0);
  });
});
