import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_FIELD_RANGE,
  FIELD_LEADING_COLUMNS,
  FIELD_SUB_COLUMNS,
  MAX_FIELD_RANGE_DAYS,
  MIN_FIELD_YEAR,
  buildColumnGroups,
  buildFieldActivityModel,
  dateRange,
  describeCell,
  formatDuration,
  formatFieldTime,
  isFieldRangePreset,
  resolveFieldRange,
  type FieldActivityCell,
  type FieldActivityRow,
} from "@/lib/field-activity-report";

/**
 * The pure half of migration 0080's report.
 *
 * ⚠ WHAT THIS SUITE IS AND IS NOT FOR. It does not test the counting rule —
 * that is SQL, it is `cancelled_at is null and checkout_at is not null`, and
 * `tests/integration/field-activity.test.ts` proves it against real arrivals
 * in every state. This file tests the PIVOT: that flat rows become the right
 * rectangular grid, that the totals reconcile in all three directions, that
 * the summary arithmetic reproduces the number the client signed off, and that
 * a time renders the same wherever the code runs.
 *
 * The division matters because the two halves fail differently. A wrong
 * predicate gives one plausible number instead of another; a wrong pivot gives
 * a grid whose row totals, column totals and grand total do not add up to each
 * other, which is the thing a reader can actually catch — so it is the thing
 * asserted here, every time, rather than only the figure under test.
 */

/** A row with sensible defaults, so each test states only what it is about. */
function row(over: Partial<FieldActivityRow> & { rep_id: string; the_date: string }): FieldActivityRow {
  return {
    rep_name: `Rep ${over.rep_id}`,
    campus_id: "campus-1",
    meetings: 0,
    in_progress: 0,
    first_checkin: null,
    last_checkout: null,
    working_status: null,
    ...over,
  };
}

/**
 * The invariant every grid must satisfy, asserted in every test that builds
 * one: the row totals, the column totals and the grand total are three
 * summations of the same cells and must agree.
 */
function expectTotalsReconcile(model: ReturnType<typeof buildFieldActivityModel>) {
  const fromCells = model.reps.reduce(
    (sum, rep) =>
      sum + model.dates.reduce((inner, date) => inner + rep.cells[date].meetings, 0),
    0,
  );
  const fromRows = model.reps.reduce((sum, rep) => sum + rep.total, 0);
  const fromColumns = model.dates.reduce(
    (sum, date) => sum + model.columnTotals[date],
    0,
  );

  expect(fromCells, "cells vs grand total").toBe(model.grandTotal);
  expect(fromRows, "row totals vs grand total").toBe(model.grandTotal);
  expect(fromColumns, "column totals vs grand total").toBe(model.grandTotal);
  expect(model.summary.totalMeetings).toBe(model.grandTotal);
}

/* -------------------------------------------------------------------------- */

describe("dateRange — the columns come from the request, not the rows", () => {
  it("is inclusive at both ends and ascending", () => {
    expect(dateRange("2026-12-01", "2026-12-03")).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  it("gives a single day for a one-day range", () => {
    expect(dateRange("2026-12-01", "2026-12-01")).toEqual(["2026-12-01"]);
  });

  it("crosses a month and a year boundary without losing a day", () => {
    expect(dateRange("2026-12-30", "2027-01-02")).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
  });

  /*
   * 2028 is a leap year. The 29th of February is the day a range built by
   * incrementing a month-and-day pair loses, and it is also the day a report
   * would silently go one column short.
   */
  it("keeps 29 February in a leap year", () => {
    expect(dateRange("2028-02-28", "2028-03-01")).toEqual([
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
    ]);
  });

  it("returns nothing for a reversed or unparseable range rather than looping", () => {
    expect(dateRange("2026-12-03", "2026-12-01")).toEqual([]);
    expect(dateRange("not-a-date", "2026-12-01")).toEqual([]);
    expect(dateRange("2026-12-01", "")).toEqual([]);
  });

  /**
   * The regression `dates.test.ts` exists for, asked of this function. The
   * range is stepped in UTC, so a runtime a whole day behind India must not
   * shift a column.
   */
  it("gives the same columns whatever timezone the code runs in", async () => {
    const original = process.env.TZ;
    const rendered = new Set<string>();
    try {
      for (const tz of [
        "UTC",
        "Asia/Kolkata",
        "America/Los_Angeles",
        "Pacific/Kiritimati",
        "Australia/Adelaide",
      ]) {
        process.env.TZ = tz;
        vi.resetModules();
        const mod = await import("@/lib/field-activity-report");
        rendered.add(mod.dateRange("2026-12-30", "2027-01-02").join(","));
      }
    } finally {
      process.env.TZ = original;
      vi.resetModules();
    }
    expect(rendered.size).toBe(1);
    expect([...rendered][0]).toBe("2026-12-30,2026-12-31,2027-01-01,2027-01-02");
  });
});

/* -------------------------------------------------------------------------- */

describe("buildFieldActivityModel — the dense grid", () => {
  it("fills a cell for every rep on every date in the range", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 3 }),
        row({ rep_id: "b", the_date: "2026-12-02", meetings: 1 }),
      ],
      "2026-12-01",
      "2026-12-03",
    );

    expect(model.dates).toHaveLength(3);
    expect(model.reps).toHaveLength(2);
    for (const rep of model.reps) {
      expect(Object.keys(rep.cells).sort()).toEqual(model.dates);
    }
    expectTotalsReconcile(model);
  });

  /*
   * The mockup's Rep C: on the team, present in the grid, zero on a date. The
   * RPC is dense so the row arrives with meetings = 0; the pivot must keep it
   * rather than treat an all-zero rep as absent.
   */
  it("keeps a rep whose every cell is zero", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 4 }),
        row({ rep_id: "c", the_date: "2026-12-01", meetings: 0 }),
        row({ rep_id: "c", the_date: "2026-12-02", meetings: 0 }),
      ],
      "2026-12-01",
      "2026-12-02",
    );

    const c = model.reps.find((rep) => rep.repId === "c");
    expect(c).toBeDefined();
    expect(c!.total).toBe(0);
    expect(c!.cells["2026-12-01"].meetings).toBe(0);
    expect(c!.cells["2026-12-02"].meetings).toBe(0);
    expect(model.grandTotal).toBe(4);
    expectTotalsReconcile(model);
  });

  it("keeps a date on which nobody held anything", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 2 }),
        row({ rep_id: "a", the_date: "2026-12-02", meetings: 0 }),
        row({ rep_id: "a", the_date: "2026-12-03", meetings: 5 }),
      ],
      "2026-12-01",
      "2026-12-03",
    );

    expect(model.columnTotals).toEqual({
      "2026-12-01": 2,
      "2026-12-02": 0,
      "2026-12-03": 5,
    });
    expect(model.summary.activeDays).toBe(2);
    expectTotalsReconcile(model);
  });

  it("is a range with no columns of its own when no rep is in scope", () => {
    const model = buildFieldActivityModel([], "2026-12-01", "2026-12-03");
    expect(model.dates).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(model.reps).toEqual([]);
    expect(model.columnTotals).toEqual({
      "2026-12-01": 0,
      "2026-12-02": 0,
      "2026-12-03": 0,
    });
    expect(model.grandTotal).toBe(0);
    expect(model.summary.activeDays).toBe(0);
  });

  it("keeps the RPC's order rather than imposing its own", () => {
    // Deliberately not alphabetical: the RPC orders by rep_name and the pivot
    // must not re-sort, or the screen and the RPC each hold an opinion.
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "z", rep_name: "Aarav", the_date: "2026-12-01", meetings: 1 }),
        row({ rep_id: "a", rep_name: "Zoya", the_date: "2026-12-01", meetings: 1 }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    expect(model.reps.map((rep) => rep.repName)).toEqual(["Aarav", "Zoya"]);
  });

  it("ignores a row outside the requested range rather than growing a column", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-02", meetings: 3 }),
        row({ rep_id: "a", the_date: "2026-11-30", meetings: 99 }),
      ],
      "2026-12-01",
      "2026-12-03",
    );
    expect(model.dates).not.toContain("2026-11-30");
    expect(model.grandTotal).toBe(3);
    expectTotalsReconcile(model);
  });

  it("names an unnamed profile rather than rendering a blank", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", rep_name: null, the_date: "2026-12-01" }),
        row({ rep_id: "b", rep_name: "   ", the_date: "2026-12-01" }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    expect(model.reps.map((rep) => rep.repName)).toEqual([
      "Unnamed member",
      "Unnamed member",
    ]);
  });

  it("carries in_progress and the two timestamps onto the cell", () => {
    const model = buildFieldActivityModel(
      [
        row({
          rep_id: "a",
          the_date: "2026-12-01",
          meetings: 2,
          in_progress: 1,
          first_checkin: "2026-12-01T03:45:00.000Z",
          last_checkout: "2026-12-01T12:30:00.000Z",
        }),
      ],
      "2026-12-01",
      "2026-12-01",
    );

    const cell = model.reps[0].cells["2026-12-01"];
    expect(cell).toEqual({
      meetings: 2,
      inProgress: 1,
      firstCheckin: "2026-12-01T03:45:00.000Z",
      lastCheckout: "2026-12-01T12:30:00.000Z",
      workingStatus: null,
    });
    // An open arrival is NOT a meeting and is never added to one.
    expect(model.grandTotal).toBe(2);
  });

  it("leaves a quiet day's timestamps null rather than coalescing them", () => {
    const model = buildFieldActivityModel(
      [row({ rep_id: "a", the_date: "2026-12-01", meetings: 1 })],
      "2026-12-01",
      "2026-12-02",
    );
    expect(model.reps[0].cells["2026-12-02"]).toEqual({
      meetings: 0,
      inProgress: 0,
      firstCheckin: null,
      lastCheckout: null,
      workingStatus: null,
    });
  });

  /*
   * The RPC returns one row per (rep, date), so this cannot arrive. Asserted
   * anyway because the alternative implementation — assigning the cell rather
   * than adding to it — silently halves a rep's day, and nothing on the
   * screen would say so.
   */
  it("totals a duplicated (rep, date) pair rather than overwriting it", () => {
    const model = buildFieldActivityModel(
      [
        row({
          rep_id: "a",
          the_date: "2026-12-01",
          meetings: 2,
          first_checkin: "2026-12-01T05:00:00.000Z",
          last_checkout: "2026-12-01T09:00:00.000Z",
        }),
        row({
          rep_id: "a",
          the_date: "2026-12-01",
          meetings: 3,
          first_checkin: "2026-12-01T03:30:00.000Z",
          last_checkout: "2026-12-01T13:00:00.000Z",
        }),
      ],
      "2026-12-01",
      "2026-12-01",
    );

    const cell = model.reps[0].cells["2026-12-01"];
    expect(cell.meetings).toBe(5);
    // The wider span, not the last one seen.
    expect(cell.firstCheckin).toBe("2026-12-01T03:30:00.000Z");
    expect(cell.lastCheckout).toBe("2026-12-01T13:00:00.000Z");
    expectTotalsReconcile(model);
  });
});

/* -------------------------------------------------------------------------- */

describe("the summary — pinned to the figures the client signed off", () => {
  /**
   * ⚠ THE MOCKUP, EXACTLY. 4 reps, 3 days, 49 meetings, average 4.1.
   *
   * 49 / (4 x 3) = 4.0833..., which rounds to 4.1 — and that is the number on
   * the client's own sheet. The denominator is EVERY cell, so if somebody ever
   * "fixes" the average to divide by active cells instead, this test names the
   * figure that changed rather than merely going red.
   */
  it("reproduces 4 reps x 3 days x 49 meetings -> 4.1", () => {
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
    // 49 split across four reps: 16 + 13 + 12 + 8.
    const perRep: Record<string, number[]> = {
      a: [6, 5, 5],
      b: [5, 4, 4],
      c: [4, 4, 4],
      d: [3, 3, 2],
    };

    const rows: FieldActivityRow[] = [];
    for (const [repId, counts] of Object.entries(perRep)) {
      dates.forEach((date, i) => {
        rows.push(row({ rep_id: repId, the_date: date, meetings: counts[i] }));
      });
    }

    const model = buildFieldActivityModel(rows, "2026-12-01", "2026-12-03");

    expect(model.grandTotal).toBe(49);
    expect(model.summary).toEqual({
      totalReps: 4,
      totalMeetings: 49,
      avgPerRepPerDay: 4.1,
      activeDays: 3,
    });
    expect(model.reps.map((rep) => rep.total)).toEqual([16, 13, 12, 8]);
    expectTotalsReconcile(model);
  });

  it("guards the divide by zero at both ends", () => {
    // No reps in scope.
    expect(
      buildFieldActivityModel([], "2026-12-01", "2026-12-03").summary
        .avgPerRepPerDay,
    ).toBe(0);

    // An empty range: no dates, so no cells, so no denominator.
    const reversed = buildFieldActivityModel(
      [row({ rep_id: "a", the_date: "2026-12-01", meetings: 5 })],
      "2026-12-03",
      "2026-12-01",
    );
    expect(reversed.dates).toEqual([]);
    expect(reversed.reps).toEqual([]);
    expect(reversed.summary.avgPerRepPerDay).toBe(0);
    expect(reversed.summary.totalMeetings).toBe(0);
  });

  it("rounds to one decimal and never reports floating-point noise", () => {
    // 1 meeting, 3 reps, 1 day -> 0.333... -> 0.3
    const third = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 1 }),
        row({ rep_id: "b", the_date: "2026-12-01", meetings: 0 }),
        row({ rep_id: "c", the_date: "2026-12-01", meetings: 0 }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    expect(third.summary.avgPerRepPerDay).toBe(0.3);

    // A whole number stays whole rather than becoming 4.0 or 4.000000001.
    const whole = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 4 }),
        row({ rep_id: "b", the_date: "2026-12-01", meetings: 4 }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    expect(whole.summary.avgPerRepPerDay).toBe(4);
  });

  it("counts a day active on any rep's meeting, and inactive on none", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", meetings: 0, in_progress: 2 }),
        row({ rep_id: "b", the_date: "2026-12-01", meetings: 0 }),
        row({ rep_id: "a", the_date: "2026-12-02", meetings: 0 }),
        row({ rep_id: "b", the_date: "2026-12-02", meetings: 1 }),
      ],
      "2026-12-01",
      "2026-12-02",
    );
    // Two open arrivals on the 1st and no completed one: not an active day.
    expect(model.summary.activeDays).toBe(1);
    expect(model.columnTotals["2026-12-01"]).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */

describe("formatFieldTime — IST, 12-hour, and an em dash for nothing", () => {
  it("renders an instant on the Asia/Kolkata 12-hour clock", () => {
    // 03:45 UTC is 09:15 IST.
    expect(formatFieldTime("2026-12-01T03:45:00.000Z")).toBe("09:15 AM");
    // 12:30 UTC is 18:00 IST.
    expect(formatFieldTime("2026-12-01T12:30:00.000Z")).toBe("06:00 PM");
  });

  it("gets noon and midnight the way a reader expects", () => {
    // 06:30 UTC is exactly 12:00 IST.
    expect(formatFieldTime("2026-12-01T06:30:00.000Z")).toBe("12:00 PM");
    // 18:30 UTC is exactly 00:00 IST the next day.
    expect(formatFieldTime("2026-12-01T18:30:00.000Z")).toBe("12:00 AM");
    // And one minute either side of each.
    expect(formatFieldTime("2026-12-01T06:29:00.000Z")).toBe("11:59 AM");
    expect(formatFieldTime("2026-12-01T18:29:00.000Z")).toBe("11:59 PM");
  });

  it("returns an em dash for null, undefined, empty and unusable", () => {
    expect(formatFieldTime(null)).toBe("—");
    expect(formatFieldTime(undefined)).toBe("—");
    expect(formatFieldTime("")).toBe("—");
    expect(formatFieldTime("not a timestamp")).toBe("—");
  });

  /**
   * The whole reason the formatter lives in `dates.ts`: the hydration outage.
   * The server renders in UTC and the browser in UTC+5:30, and if they
   * disagree React refuses to hydrate. One answer per instant, always.
   */
  it("renders the same instant identically in every timezone", async () => {
    const original = process.env.TZ;
    const instants = [
      "2026-12-01T03:45:00.000Z", // 09:15 IST
      "2026-12-01T20:45:00.000Z", // 02:15 IST the next day — the outage window
      "2026-12-01T18:30:00.000Z", // midnight IST exactly
    ];
    try {
      for (const instant of instants) {
        const rendered = new Set<string>();
        for (const tz of [
          "UTC",
          "Asia/Kolkata",
          "America/Los_Angeles",
          "Pacific/Kiritimati",
          "Australia/Adelaide",
        ]) {
          process.env.TZ = tz;
          vi.resetModules();
          const mod = await import("@/lib/field-activity-report");
          rendered.add(mod.formatFieldTime(instant));
        }
        expect(rendered.size, `${instant} rendered differently per timezone`).toBe(1);
      }
    } finally {
      process.env.TZ = original;
      vi.resetModules();
    }
  });

  it("pins 02:15 IST, the instant the outage was found at", async () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "America/Los_Angeles";
      vi.resetModules();
      const mod = await import("@/lib/field-activity-report");
      expect(mod.formatFieldTime("2026-12-01T20:45:00.000Z")).toBe("02:15 AM");
    } finally {
      process.env.TZ = original;
      vi.resetModules();
    }
  });
});

/* -------------------------------------------------------------------------- */

describe("formatDuration", () => {
  it("writes hours and minutes, dropping either when it is nothing", () => {
    expect(formatDuration(85)).toBe("1h 25m");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(120)).toBe("2h");
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(0)).toBe("0m");
    expect(formatDuration(1)).toBe("1m");
    expect(formatDuration(59)).toBe("59m");
    expect(formatDuration(1445)).toBe("24h 5m");
  });

  it("dashes anything it cannot render rather than printing it", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    // plan_visit_minutes() clamps at zero, so this cannot arrive — and a
    // negative duration on a client's report is worse than a dash.
    expect(formatDuration(-5)).toBe("—");
  });
});

/* -------------------------------------------------------------------------- */

describe("workingStatus — a zero is not an absence", () => {
  it("carries the recorded status onto the cell", () => {
    const model = buildFieldActivityModel(
      [
        row({ rep_id: "a", the_date: "2026-12-01", working_status: "in_office" }),
        row({ rep_id: "a", the_date: "2026-12-02", working_status: "on_leave" }),
        row({
          rep_id: "a",
          the_date: "2026-12-03",
          meetings: 4,
          working_status: "in_field",
        }),
      ],
      "2026-12-01",
      "2026-12-03",
    );
    const cells = model.reps[0].cells;
    expect(cells["2026-12-01"].workingStatus).toBe("in_office");
    expect(cells["2026-12-02"].workingStatus).toBe("on_leave");
    expect(cells["2026-12-03"].workingStatus).toBe("in_field");
  });

  /**
   * ⚠ NULL IS NOT `in_field`, and this is the assertion that keeps it so.
   * Defaulting an unrecorded day to "in the field" would turn a gap in the
   * record into a claim about where a rep was.
   */
  it("leaves an unrecorded day null rather than defaulting it to in_field", () => {
    const model = buildFieldActivityModel(
      [row({ rep_id: "a", the_date: "2026-12-01" })],
      "2026-12-01",
      "2026-12-02",
    );
    expect(model.reps[0].cells["2026-12-01"].workingStatus).toBeNull();
    // And a day with no row at all is null too, not an invented status.
    expect(model.reps[0].cells["2026-12-02"].workingStatus).toBeNull();
  });

  it("drops a status outside the vocabulary rather than rendering it raw", () => {
    const model = buildFieldActivityModel(
      [
        row({
          rep_id: "a",
          the_date: "2026-12-01",
          working_status: "on_holiday",
        }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    expect(model.reps[0].cells["2026-12-01"].workingStatus).toBeNull();
  });

  it("a status never moves a meeting count", () => {
    const model = buildFieldActivityModel(
      [
        row({
          rep_id: "a",
          the_date: "2026-12-01",
          meetings: 3,
          working_status: "on_leave",
        }),
      ],
      "2026-12-01",
      "2026-12-01",
    );
    // Contradictory data, and the COUNT is what the report counts.
    expect(model.grandTotal).toBe(3);
    expect(model.summary.activeDays).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */

describe("describeCell — what one cell actually renders", () => {
  const cell = (over: Partial<FieldActivityCell> = {}): FieldActivityCell => ({
    meetings: 0,
    inProgress: 0,
    firstCheckin: null,
    lastCheckout: null,
    workingStatus: null,
    ...over,
  });

  it("shows the two times when meetings were held, and no status label", () => {
    const view = describeCell(
      cell({
        meetings: 2,
        firstCheckin: "2026-12-01T03:45:00.000Z",
        lastCheckout: "2026-12-01T12:30:00.000Z",
        workingStatus: "in_field",
      }),
    );
    expect(view).toEqual({
      meetings: 2,
      firstCheckin: "09:15 AM",
      lastCheckout: "06:00 PM",
      context: null,
      pendingCheckout: false,
    });
  });

  /** The case `working_status` was added to the RPC for. */
  it.each([
    ["in_office", "In-Office"],
    ["on_leave", "On-Leave"],
  ] as const)(
    "a zero-meeting %s day reads as context, not absence",
    (status, label) => {
      const view = describeCell(cell({ meetings: 0, workingStatus: status }));
      expect(view.context).toBe(label);
      expect(view.meetings).toBe(0);
    },
  );

  /**
   * ⚠ THE BOUNDARY. `in_field` and null are GENUINE zeroes and must stay
   * dashes: somebody recorded that this rep was out working and nothing
   * completed, which is the one cell a supervisor should ask about. Softening
   * it would hide exactly that.
   */
  it.each(["in_field", null] as const)(
    "a zero-meeting %s day stays a plain zero with dashes",
    (status) => {
      const view = describeCell(cell({ meetings: 0, workingStatus: status }));
      expect(view.context).toBeNull();
      expect(view.meetings).toBe(0);
      expect(view.firstCheckin).toBe("—");
      expect(view.lastCheckout).toBe("—");
    },
  );

  it("never labels a day that has meetings, whatever the status says", () => {
    for (const status of ["in_office", "on_leave"] as const) {
      expect(
        describeCell(cell({ meetings: 1, workingStatus: status })).context,
      ).toBeNull();
    }
  });

  /**
   * ADDITIVE, never a replacement: a rep can finish two visits and still be
   * inside a third, so the marker sits alongside the departure it does not
   * overwrite.
   */
  it("flags an open arrival without overwriting the last check-out", () => {
    const view = describeCell(
      cell({
        meetings: 2,
        inProgress: 1,
        firstCheckin: "2026-12-01T03:45:00.000Z",
        lastCheckout: "2026-12-01T12:30:00.000Z",
      }),
    );
    expect(view.pendingCheckout).toBe(true);
    expect(view.lastCheckout).toBe("06:00 PM");
  });

  it("does not flag a day with nothing open", () => {
    expect(
      describeCell(cell({ meetings: 3, inProgress: 0 })).pendingCheckout,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

describe("buildColumnGroups — the two-level header", () => {
  const model = {
    dates: ["2026-11-30", "2026-12-01", "2026-12-02"],
    columnTotals: { "2026-11-30": 4, "2026-12-01": 0, "2026-12-02": 7 },
  };

  it("builds one group per date in the range, in order, with its own total", () => {
    const groups = buildColumnGroups(model, "2026-12-01");
    expect(groups.map((g) => g.date)).toEqual(model.dates);
    expect(groups.map((g) => g.total)).toEqual([4, 0, 7]);
    expect(groups.map((g) => g.label)).toEqual(["30 Nov", "1 Dec", "2 Dec"]);
  });

  it("highlights exactly the column that is today, and none when today is outside", () => {
    const inside = buildColumnGroups(model, "2026-12-01");
    expect(inside.filter((g) => g.isToday).map((g) => g.date)).toEqual([
      "2026-12-01",
    ]);

    const outside = buildColumnGroups(model, "2027-03-09");
    expect(outside.some((g) => g.isToday)).toBe(false);
  });

  it("is a range with no reps rather than no columns", () => {
    const groups = buildColumnGroups(
      { dates: ["2026-12-01"], columnTotals: {} },
      "2026-12-01",
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].total).toBe(0);
  });

  /**
   * The header's colSpan and the body's cell count come from one array, so a
   * misaligned two-level table is not expressible. This pins the arithmetic
   * the table's own colSpan sums depend on.
   */
  it("keeps the sub-column count and the leading columns in step", () => {
    expect(FIELD_SUB_COLUMNS).toEqual([
      "Meetings",
      "First Check-in",
      "Last Check-out",
    ]);
    expect(FIELD_LEADING_COLUMNS).toBe(2);
    const groups = buildColumnGroups(model, "2026-12-01");
    expect(
      FIELD_LEADING_COLUMNS + groups.length * FIELD_SUB_COLUMNS.length,
    ).toBe(11);
  });
});

/* -------------------------------------------------------------------------- */

describe("resolveFieldRange — the quick ranges, and never an empty report", () => {
  // A Tuesday, the 1st, so every preset is distinguishable.
  const TODAY = "2026-12-01";

  it("defaults an unparameterised URL to this month", () => {
    expect(resolveFieldRange({}, TODAY)).toEqual({
      preset: "this_month",
      from: "2026-12-01",
      to: "2026-12-31",
      notice: null,
    });
    expect(DEFAULT_FIELD_RANGE).toBe("this_month");
  });

  it("computes each preset in the Asia/Kolkata calendar", () => {
    expect(resolveFieldRange({ range: "today" }, TODAY)).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-01",
    });
    expect(resolveFieldRange({ range: "yesterday" }, TODAY)).toMatchObject({
      from: "2026-11-30",
      to: "2026-11-30",
    });
    /*
     * 2026-12-01 is a Tuesday; Monday is 30 Nov and the counting end is the
     * SUNDAY, per CLAUDE.md's weekCountEnd rule for a rollup — a Sunday's work
     * folds into the week it belongs to instead of falling out of the report.
     */
    expect(resolveFieldRange({ range: "this_week" }, TODAY)).toMatchObject({
      from: "2026-11-30",
      to: "2026-12-06",
    });
    expect(resolveFieldRange({ range: "last_month" }, TODAY)).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  it("crosses a year boundary without losing the month", () => {
    expect(resolveFieldRange({ range: "last_month" }, "2027-01-15")).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(resolveFieldRange({ range: "yesterday" }, "2027-01-01")).toMatchObject({
      from: "2026-12-31",
      to: "2026-12-31",
    });
  });

  it("gets February right in a leap year and out of one", () => {
    expect(resolveFieldRange({ range: "this_month" }, "2028-02-10")).toMatchObject({
      from: "2028-02-01",
      to: "2028-02-29",
    });
    expect(resolveFieldRange({ range: "this_month" }, "2027-02-10")).toMatchObject({
      from: "2027-02-01",
      to: "2027-02-28",
    });
  });

  it("reads from/to only under custom", () => {
    const custom = resolveFieldRange(
      { range: "custom", from: "2026-11-02", to: "2026-11-04" },
      TODAY,
    );
    expect(custom).toEqual({
      preset: "custom",
      from: "2026-11-02",
      to: "2026-11-04",
      notice: null,
    });

    // ⚠ A stale fa_from left on the URL by a previous custom search must not
    // quietly override the preset the reader just chose.
    expect(
      resolveFieldRange(
        { range: "today", from: "2020-01-01", to: "2020-01-02" },
        TODAY,
      ),
    ).toMatchObject({ from: TODAY, to: TODAY });
  });

  /**
   * ⚠ THE "0026" LESSON. A date input hands back `0026-11-02` when somebody
   * types "26" into the year box: four characters, a real calendar date, and
   * nineteen centuries early. The report it produces is EMPTY, and an empty
   * report reads as a quiet month rather than as a typo — so the fallback has
   * to be loud.
   */
  it("refuses a two-digit year and says so instead of reporting nothing", () => {
    const got = resolveFieldRange(
      { range: "custom", from: "0026-11-02", to: "0026-11-04" },
      TODAY,
    );
    expect(got.preset).toBe("this_month");
    expect(got.from).toBe("2026-12-01");
    expect(got.to).toBe("2026-12-31");
    expect(got.notice).toContain("two-digit year");
    expect(MIN_FIELD_YEAR).toBe(2000);
  });

  it.each([
    ["an unparseable value", { from: "not-a-date", to: "2026-11-04" }],
    ["a date that is not a day", { from: "2026-02-31", to: "2026-03-04" }],
    ["a missing half", { from: "2026-11-02", to: undefined }],
    ["an empty string", { from: "", to: "" }],
    ["a year below the floor", { from: "1999-12-31", to: "2026-11-04" }],
  ])("falls back with a notice for %s", (_name, dates) => {
    const got = resolveFieldRange({ range: "custom", ...dates }, TODAY);
    expect(got.preset).toBe("this_month");
    expect(got.notice).not.toBeNull();
    // Always a usable range — never an empty report.
    expect(got.from).toBe("2026-12-01");
    expect(got.to).toBe("2026-12-31");
  });

  it("falls back on a reversed range rather than returning nothing", () => {
    const got = resolveFieldRange(
      { range: "custom", from: "2026-11-04", to: "2026-11-02" },
      TODAY,
    );
    expect(got.preset).toBe("this_month");
    expect(got.notice).toContain("after the end date");
  });

  /**
   * The RPC raises above 366 days. Caught here so a hand-edited URL lands on a
   * readable report rather than an error panel.
   */
  it("clamps a range wider than the RPC's own ceiling", () => {
    const ok = resolveFieldRange(
      { range: "custom", from: "2026-01-01", to: "2027-01-01" },
      TODAY,
    );
    expect(ok.preset).toBe("custom");

    const tooWide = resolveFieldRange(
      { range: "custom", from: "2026-01-01", to: "2027-01-03" },
      TODAY,
    );
    expect(tooWide.preset).toBe("this_month");
    expect(tooWide.notice).toContain(String(MAX_FIELD_RANGE_DAYS));
  });

  it("treats an unknown preset as the default, silently — a stale link is not an error", () => {
    const got = resolveFieldRange({ range: "last_fortnight" }, TODAY);
    expect(got.preset).toBe("this_month");
    expect(got.notice).toBeNull();
    expect(isFieldRangePreset("last_fortnight")).toBe(false);
    expect(isFieldRangePreset("this_week")).toBe(true);
    expect(isFieldRangePreset(undefined)).toBe(false);
  });

  it("produces a range the grid builder can always use", () => {
    for (const range of [
      "today",
      "yesterday",
      "this_week",
      "this_month",
      "last_month",
      "custom",
      "nonsense",
    ]) {
      const got = resolveFieldRange({ range }, TODAY);
      expect(dateRange(got.from, got.to).length, range).toBeGreaterThan(0);
    }
  });
});
