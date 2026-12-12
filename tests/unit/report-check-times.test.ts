import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkTimesOf } from "@/lib/report-display";

/**
 * Check-in, check-out and duration on the full visit report.
 *
 * TWO HALVES, AND THE SECOND ONE IS SOURCE TEXT. The arithmetic and the
 * fallbacks are pure, so `checkTimesOf` is tested directly; the wiring is not —
 * there is no DOM environment here (vitest.config.mts documents the split), so
 * the rendering and the plan read are pinned by reading the two source files,
 * the same way call-report-edit-gate.test.ts pins its gate.
 *
 * The regression worth preventing is quiet in both halves: `row()` in
 * ReportView drops a row whose value is null or "", so a fallback that ever
 * became blank would not show a dash — it would take the row off the page with
 * nothing to say it had gone. And without `daily_plan_id` in REPORT_COLUMNS
 * the guarded plan query can never fire, so all three rows would read
 * "Not Recorded" on every report for ever.
 */

const view = readFileSync(
  fileURLToPath(new URL("../../src/components/visits/report-view.tsx", import.meta.url)),
  "utf8",
);

const data = readFileSync(
  fileURLToPath(new URL("../../src/lib/closing-report.ts", import.meta.url)),
  "utf8",
);

const display = readFileSync(
  fileURLToPath(new URL("../../src/lib/report-display.ts", import.meta.url)),
  "utf8",
);

const CHECKIN = "2026-12-08T04:05:00.000Z"; // 09:35 IST
const CHECKOUT = "2026-12-08T05:30:00.000Z"; // 11:00 IST

describe("checkTimesOf", () => {
  it("gives both times and the duration when the visit was checked out", () => {
    expect(
      checkTimesOf({
        checkin_at: CHECKIN,
        checkout_at: CHECKOUT,
        checkout_missing: false,
      }),
    ).toEqual({ checkIn: "09:35", checkOut: "11:00", duration: "1h 25m" });
  });

  it("says Not Checked Out for a visit still in progress", () => {
    expect(
      checkTimesOf({ checkin_at: CHECKIN, checkout_at: null, checkout_missing: false }),
    ).toEqual({
      checkIn: "09:35",
      checkOut: "Not Checked Out",
      duration: "Not Checked Out",
    });
  });

  /**
   * A visit the nightly sweep closed is Completed and still has no departure
   * time, so it reads exactly as an in-progress one here. `checkout_missing`
   * is in the shape because `CheckState` asks for it, not because it changes
   * this answer — see report-display.ts.
   */
  it("says the same for a visit closed without a check-out", () => {
    expect(
      checkTimesOf({ checkin_at: CHECKIN, checkout_at: null, checkout_missing: true }),
    ).toEqual({
      checkIn: "09:35",
      checkOut: "Not Checked Out",
      duration: "Not Checked Out",
    });
  });

  it("says Not Recorded for all three when there is no arrival at all", () => {
    // No plan row, a plan RLS will not show, or a plan nobody checked in
    // against: one answer that is true of every one of them.
    expect(
      checkTimesOf({ checkin_at: null, checkout_at: null, checkout_missing: null }),
    ).toEqual({
      checkIn: "Not Recorded",
      checkOut: "Not Recorded",
      duration: "Not Recorded",
    });
  });

  it("never answers with an empty string, which row() would drop", () => {
    const cases = [
      { checkin_at: CHECKIN, checkout_at: CHECKOUT, checkout_missing: false },
      { checkin_at: CHECKIN, checkout_at: null, checkout_missing: false },
      { checkin_at: null, checkout_at: null, checkout_missing: null },
      // Held but unreadable: formatTime answers "" and must not reach a row.
      { checkin_at: "not a timestamp", checkout_at: null, checkout_missing: false },
      { checkin_at: CHECKIN, checkout_at: "not a timestamp", checkout_missing: false },
    ];
    for (const input of cases) {
      const out = checkTimesOf(input);
      expect([out.checkIn, out.checkOut, out.duration], JSON.stringify(input)).not.toContain(
        "",
      );
    }
  });

  it("rounds to whole minutes and never goes negative", () => {
    // visitMinutes() owns this; asserted here so the report cannot be wired to
    // a second, disagreeing copy of the arithmetic.
    expect(
      checkTimesOf({ checkin_at: CHECKOUT, checkout_at: CHECKIN, checkout_missing: false })
        .duration,
    ).toBe("0m");
  });
});

describe("the report renders the three rows", () => {
  it("prints the three labels in the card's sentence case", () => {
    expect(view).toContain('row("Check-in time"');
    expect(view).toContain('row("Check-out time"');
    expect(view).toContain('row("Visit duration"');
  });

  it("takes all three from the shared helper, not from its own formatting", () => {
    expect(view).toContain('import { checkTimesOf, discussionOf, metPersonOf } from "@/lib/report-display";');
    expect(view).toContain("checkTimesOf(report)");
    expect(view).toContain("times.checkIn");
    expect(view).toContain("times.checkOut");
    expect(view).toContain("times.duration");
  });

  it("puts them under the GPS row and above the Photo row", () => {
    const gps = view.indexOf('"GPS location"');
    const checkIn = view.indexOf('row("Check-in time"');
    const duration = view.indexOf('row("Visit duration"');
    const photo = view.indexOf('"Photo"');
    expect(gps).toBeGreaterThan(-1);
    expect(checkIn).toBeGreaterThan(gps);
    expect(duration).toBeGreaterThan(checkIn);
    expect(photo).toBeGreaterThan(duration);
  });

  /**
   * The fallbacks are defined in the helper rather than at the call site, so
   * that is where they are pinned. Both must stay non-empty strings or the
   * rows they belong to vanish instead of reading as unknown.
   */
  it("keeps the two non-empty fallbacks the rows depend on", () => {
    expect(display).toContain('"Not Recorded"');
    expect(display).toContain('"Not Checked Out"');
  });
});

describe("getVisitReport fetches the plan's times", () => {
  it("selects daily_plan_id, the one way across to the plan row", () => {
    expect(data).toContain("daily_plan_id,");
  });

  /**
   * ⚠ THE THREE TIMES STILL LEAD THE SELECT, and that is what this asserts
   * rather than the whole string. The plan read gained the check-in and
   * check-out LOCATION columns, so pinning the literal would have to be
   * rewritten every time the report learns another plan fact — and what the
   * three rows on screen actually depend on is these three columns being
   * asked for at all.
   */
  it("reads the three times off daily_plans", () => {
    expect(data).toContain('.from("daily_plans")');
    expect(data).toContain('"checkin_at, checkout_at, checkout_missing');
  });

  /**
   * The positions at each end, which are NOT the photo's position — see
   * closing-report.ts for why all three are kept. The manual-location escape
   * travels with the check-in: an override nobody can see is a bypass.
   */
  it("reads the arrival and departure positions off the same plan row", () => {
    for (const column of [
      "checkin_lat",
      "checkin_lng",
      "checkin_accuracy",
      "checkin_location_manual",
      "checkin_manual_reason",
      "checkout_lat",
      "checkout_lng",
      "checkout_accuracy",
    ]) {
      expect(data, column).toContain(column);
    }
  });

  it("guards the query on daily_plan_id rather than querying for null", () => {
    expect(data).toContain("row.daily_plan_id");
  });

  it("carries all three onto the report", () => {
    expect(data).toContain("checkin_at: plan?.checkin_at ?? null");
    expect(data).toContain("checkout_at: plan?.checkout_at ?? null");
    expect(data).toContain("checkout_missing: plan?.checkout_missing ?? null");
  });
});
