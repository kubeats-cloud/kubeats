import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPORT_MODE,
  MIN_REPORT_YEAR,
  REPORT_MODE_LABELS,
  REPORT_RANGE_MODES,
  isGriddedMode,
  isReportRangeMode,
  parseReportDate,
  resolveReportRange,
} from "@/lib/report-range";
import { REPORT_PERIODS, periodRange, periodStartOf } from "@/lib/periods";

/**
 * `/report`'s five range modes.
 *
 * TWO THINGS THIS FILE EXISTS TO PROVE, in order of importance:
 *
 *   1. The three EXISTING modes are untouched. Daily, Monthly and Yearly still
 *      resolve to exactly `periodRange(period, periodStart)`, still snap a
 *      hand-edited `?start=` onto their grid, and still ignore `?from=`/`?to=`
 *      entirely. Every assertion about them is written against `periods.ts`
 *      rather than against a literal, so it cannot pass by coincidence.
 *   2. The two NEW modes are not periods. `REPORT_PERIODS` must stay at three —
 *      `periods.test.ts` pins that list and this file pins the reason: Custom
 *      and All time have no grid to snap to and no unit to step by.
 */

const TODAY = "2026-12-06";

describe("the mode vocabulary", () => {
  it("is the three periods plus Custom and All time, in that order", () => {
    expect(REPORT_RANGE_MODES).toEqual([
      "daily",
      "monthly",
      "yearly",
      "custom",
      "all",
    ]);
  });

  /**
   * THE CONTAINMENT, asserted rather than assumed.
   *
   * The modes are built by spreading `REPORT_PERIODS`, so a period added there
   * becomes a mode here for free. This is what catches the reverse mistake —
   * somebody retyping the three literals and letting the two lists drift.
   */
  it("contains every report period", () => {
    for (const period of REPORT_PERIODS) {
      expect(REPORT_RANGE_MODES as readonly string[], period).toContain(period);
    }
  });

  /**
   * THE WHOLE POINT OF THE MODULE. If Custom or All time were ever added to
   * `REPORT_PERIODS`, `periods.test.ts:248` would fail — but somebody "fixing"
   * that test would break this one instead, and this one says why.
   */
  it("keeps Custom and All time OUT of the period vocabulary", () => {
    expect(REPORT_PERIODS as readonly string[]).not.toContain("custom");
    expect(REPORT_PERIODS as readonly string[]).not.toContain("all");
    expect(REPORT_PERIODS).toHaveLength(3);
  });

  it("knows which modes have a period grid", () => {
    for (const period of REPORT_PERIODS) expect(isGriddedMode(period), period).toBe(true);
    expect(isGriddedMode("custom")).toBe(false);
    expect(isGriddedMode("all")).toBe(false);
  });

  it("accepts the five and refuses everything else", () => {
    for (const mode of REPORT_RANGE_MODES) expect(isReportRangeMode(mode), mode).toBe(true);
    for (const bad of ["weekly", "quarterly", "", null, undefined, 7, "CUSTOM"]) {
      expect(isReportRangeMode(bad), String(bad)).toBe(false);
    }
  });

  it("labels every mode", () => {
    for (const mode of REPORT_RANGE_MODES) {
      expect(REPORT_MODE_LABELS[mode], mode).toBeTruthy();
    }
    expect(REPORT_MODE_LABELS.all).toBe("All time");
  });

  /** The default is a GRIDDED period — see the constant's own comment. */
  it("defaults to monthly, and the default is a period the helpers can grid", () => {
    expect(DEFAULT_REPORT_MODE).toBe("monthly");
    expect(isGriddedMode(DEFAULT_REPORT_MODE)).toBe(true);
  });
});

describe("the three existing modes are unchanged", () => {
  it("resolves each to exactly periodRange(period, periodStart)", () => {
    for (const period of REPORT_PERIODS) {
      const resolved = resolveReportRange({ period, start: "2026-09-16" }, TODAY);
      const expectedStart = periodStartOf(period, "2026-09-16");
      expect(resolved.mode, period).toBe(period);
      expect(resolved.periodStart, period).toBe(expectedStart);
      expect(resolved.range, period).toEqual(periodRange(period, expectedStart));
      expect(resolved.notice, period).toBeNull();
    }
  });

  it("still snaps a hand-edited ?start= onto the grid", () => {
    expect(resolveReportRange({ period: "monthly", start: "2026-09-16" }, TODAY).range)
      .toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(resolveReportRange({ period: "yearly", start: "2026-09-16" }, TODAY).range)
      .toEqual({ start: "2026-01-01", end: "2026-12-31" });
    expect(resolveReportRange({ period: "daily", start: "2026-09-16" }, TODAY).range)
      .toEqual({ start: "2026-09-16", end: "2026-09-16" });
  });

  it("still falls back to the current period for a nonsense ?start=", () => {
    for (const bad of [undefined, "", "not-a-date", "2026-13-45", "2026-02-31"]) {
      const resolved = resolveReportRange({ period: "monthly", start: bad }, TODAY);
      expect(/^\d{4}-\d{2}-01$/.test(resolved.periodStart), String(bad)).toBe(true);
      expect(resolved.notice, String(bad)).toBeNull();
    }
  });

  /**
   * ⚠ A STALE `?from=` MUST NOT LEAK INTO A GRIDDED MODE. A reader who searches
   * a custom range and then taps Monthly carries `from`/`to` in the URL for one
   * navigation; if those were read here, "Monthly" would quietly show the custom
   * range under a tab saying otherwise. `resolveFieldRange()` states the same
   * rule for the same reason.
   */
  it("ignores ?from= and ?to= entirely", () => {
    const resolved = resolveReportRange(
      { period: "monthly", start: "2026-09-16", from: "2026-01-01", to: "2026-03-31" },
      TODAY,
    );
    expect(resolved.range).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(resolved.from).toBe("");
    expect(resolved.to).toBe("");
  });

  it("an unparameterised URL is this month, as it always was", () => {
    const resolved = resolveReportRange({}, TODAY);
    expect(resolved.mode).toBe("monthly");
    expect(resolved.range).toEqual({ start: "2026-12-01", end: "2026-12-31" });
  });

  it("an unrecognised ?period= falls back without an apology", () => {
    const resolved = resolveReportRange({ period: "weekly" }, TODAY);
    expect(resolved.mode).toBe("monthly");
    expect(resolved.notice).toBeNull();
  });
});

describe("custom", () => {
  it("takes the two dates exactly as given", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "2026-11-03", to: "2026-11-19" },
      TODAY,
    );
    expect(resolved.mode).toBe("custom");
    expect(resolved.range).toEqual({ start: "2026-11-03", end: "2026-11-19" });
    expect(resolved.from).toBe("2026-11-03");
    expect(resolved.to).toBe("2026-11-19");
    expect(resolved.notice).toBeNull();
  });

  /** A single day, which is the "single day" half of the client's ask. */
  it("accepts a one-day range", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "2026-11-03", to: "2026-11-03" },
      TODAY,
    );
    expect(resolved.range).toEqual({ start: "2026-11-03", end: "2026-11-03" });
  });

  /**
   * CROSSING A YEAR IS THE CASE THE OLD CODE COULD NOT EXPRESS. `/report` read
   * its month rollup off `periodStart.slice(0, 4)` — one year — so a range like
   * this had nowhere to put December.
   */
  it("accepts a range that crosses a year boundary", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "2026-12-20", to: "2027-01-10" },
      TODAY,
    );
    expect(resolved.range).toEqual({ start: "2026-12-20", end: "2027-01-10" });
  });

  it("carries a period start, so the three tabs still have somewhere to go", () => {
    // A reader on Custom who taps Monthly should land on the month they were
    // last looking at rather than being thrown to today.
    const resolved = resolveReportRange(
      { period: "custom", start: "2026-08-01", from: "2026-11-03", to: "2026-11-19" },
      TODAY,
    );
    expect(resolved.periodStart).toBe("2026-08-01");
  });

  it("falls back to this month, with no notice, while the form is empty", () => {
    const resolved = resolveReportRange({ period: "custom" }, TODAY);
    expect(resolved.mode).toBe("monthly");
    expect(resolved.range).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    // Nothing was refused — the control is simply not finished.
    expect(resolved.notice).toBeNull();
  });

  it("asks for both ends when only one is given", () => {
    const resolved = resolveReportRange({ period: "custom", from: "2026-11-03" }, TODAY);
    expect(resolved.mode).toBe("monthly");
    expect(resolved.notice).toBe(
      "Choose both a From and a To date. Showing this month instead.",
    );
  });

  it("refuses an inverted range and says so", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "2026-11-19", to: "2026-11-03" },
      TODAY,
    );
    expect(resolved.mode).toBe("monthly");
    expect(resolved.range).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(resolved.notice).toBe(
      "The From date has to be on or before the To date. Showing this month instead.",
    );
  });
});

/**
 * ⚠ THE MISTYPED YEAR, which is the whole reason `MIN_REPORT_YEAR` exists.
 *
 * A `type="date"` input hands back `0026-11-02` when somebody types "26" into
 * the year box. It is a real calendar date and passes every pattern check, and
 * the report it produces is empty — which looks exactly like a quiet month. So
 * it has to be refused AND the reader has to be told, or they draw the wrong
 * conclusion from a screen that looks fine.
 */
describe("the year guard", () => {
  it("is the year 2000", () => {
    expect(MIN_REPORT_YEAR).toBe(2000);
  });

  it("rejects the 0026-style date a date input really produces", () => {
    expect(parseReportDate("0026-11-02")).toBeNull();
    expect(parseReportDate("0226-11-02")).toBeNull();
    expect(parseReportDate("1999-12-31")).toBeNull();
  });

  it("accepts the floor itself and anything above it", () => {
    expect(parseReportDate("2000-01-01")).toBe("2000-01-01");
    expect(parseReportDate("2026-11-02")).toBe("2026-11-02");
  });

  it("still rejects a date-shaped non-date", () => {
    // The refinement `exportRangeSchema` and `pipelineRangeSchema` both carry.
    expect(parseReportDate("2026-02-31")).toBeNull();
    expect(parseReportDate("2026-13-01")).toBeNull();
    expect(parseReportDate("not-a-date")).toBeNull();
    expect(parseReportDate("")).toBeNull();
    expect(parseReportDate(undefined)).toBeNull();
    expect(parseReportDate(null)).toBeNull();
  });

  it("trims, because a date input can hand back padded text", () => {
    expect(parseReportDate("  2026-11-02  ")).toBe("2026-11-02");
  });

  /** Named in the notice, so the reader can see what they actually typed. */
  it("names the offending value when it refuses one in a range", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "0026-11-02", to: "2026-11-19" },
      TODAY,
    );
    expect(resolved.mode).toBe("monthly");
    expect(resolved.notice).toContain("0026-11-02");
    expect(resolved.notice).toContain("Showing this month instead");
  });

  it("refuses it on either end", () => {
    const resolved = resolveReportRange(
      { period: "custom", from: "2026-11-03", to: "0026-11-19" },
      TODAY,
    );
    expect(resolved.notice).toContain("0026-11-19");
  });
});

describe("all time", () => {
  /**
   * NULL, NOT A WIDE RANGE. A fabricated "0001-01-01 to 9999-12-31" would drop
   * nothing today but would appear in a heading and in an export filename as a
   * range nobody chose — and `getActivityReport` branches on this null to OMIT
   * the bound rather than widen it.
   */
  it("resolves to no range at all", () => {
    const resolved = resolveReportRange({ period: "all" }, TODAY);
    expect(resolved.mode).toBe("all");
    expect(resolved.range).toBeNull();
    expect(resolved.notice).toBeNull();
  });

  it("still carries a period start, so the three tabs have somewhere to go", () => {
    const resolved = resolveReportRange({ period: "all", start: "2026-08-01" }, TODAY);
    expect(resolved.periodStart).toBe("2026-08-01");
  });

  it("ignores from/to — there is nothing for them to bound", () => {
    const resolved = resolveReportRange(
      { period: "all", from: "2026-01-01", to: "2026-03-31" },
      TODAY,
    );
    expect(resolved.range).toBeNull();
    expect(resolved.from).toBe("");
    expect(resolved.to).toBe("");
  });
});
