import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";

import {
  MISSING,
  VISIT_ACTIVITY_COLUMNS,
  dateText,
  dateTimeText,
  typeText,
  visitActivityRpcArgs,
  visitDatesText,
  type VisitActivityRow,
} from "@/lib/visit-activity-report";
import {
  buildVisitActivityExport,
  buildVisitActivitySheet,
  visitActivityHeader,
  visitActivitySheetRows,
} from "@/lib/exports/visit-activity-export";
import {
  EMPTY_VISIT_ACTIVITY_FILTERS,
  describeVisitActivityFilters,
  readVisitActivityFilters,
  visitActivityExportHref,
  visitActivityFiltersActive,
  visitActivityFiltersActiveCount,
  visitActivityHref,
} from "@/lib/validation/visit-activity-filters";
import { TYPE_LABELS } from "@/lib/validation/institute";

/**
 * The Visit Activity Report's pure half: the ten columns, the wording, the
 * filters and the sheet.
 *
 * ⚠ WHAT THIS SUITE CANNOT PROVE IS THE SCOPING AND THE COUNTING, and it does
 * not try. "A rep sees only their own institutes", "a call does not add to Total
 * Visits" and "two visits on one date count as two" are properties of migration
 * 0106's SQL, and proving them needs two reps in one campus asking the same
 * question of a real database —
 * `tests/integration/visit-activity-report.test.ts` is where that happens. What
 * is here is everything that can go wrong between "what Postgres counted" and
 * "what a cell says", which is exactly where an absent check-in quietly becomes
 * a blank and a renamed column quietly leaves the .xlsx behind.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

const ROW: VisitActivityRow = {
  id: "11111111-1111-4111-8111-111111111111",
  repName: "Asha Mehta",
  name: "Sunrise Public School",
  type: "school",
  visitDates: ["2026-03-02", "2026-03-05", "2026-03-05", "2026-03-07"],
  totalVisits: 4,
  lastVisitDate: "2026-03-07",
  lastVisitStatus: "Session done",
  firstCheckinAt: "2026-03-02T04:00:00Z",
  lastCheckoutAt: "2026-03-07T11:45:00Z",
  nextFollowUpDate: "2026-04-01",
};

/** Everything a rep might not have recorded, all at once. */
const BARE: VisitActivityRow = {
  id: "22222222-2222-4222-8222-222222222222",
  repName: null,
  name: "Hilltop Coaching",
  type: "coaching",
  visitDates: ["2026-03-04"],
  totalVisits: 1,
  lastVisitDate: "2026-03-04",
  lastVisitStatus: null,
  firstCheckinAt: null,
  lastCheckoutAt: null,
  nextFollowUpDate: null,
};

describe("the ten columns", () => {
  /**
   * ⚠ THE COUNT AND THE ORDER ARE THE BRIEF'S, AND THIS IS MEANT TO FAIL WHEN
   * EITHER MOVES. The client asked for exactly these ten in exactly this order;
   * an eleventh column, or a swapped pair, changes the table, the .xlsx header
   * and every width in the sheet at once, so it is a decision somebody writes a
   * sentence about rather than a diff nobody notices.
   */
  it("are exactly the brief's ten, in the brief's order", () => {
    expect(VISIT_ACTIVITY_COLUMNS.map((column) => column.label)).toEqual([
      "Rep Name",
      "Institute Name",
      "Institute Type",
      "All Visit Dates",
      "Total Visits",
      "Last Visit Date",
      "Last Visit Status",
      "First Check-in Date & Time",
      "Last Check-out Date & Time",
      "Next Follow-up Date",
    ]);
    expect(VISIT_ACTIVITY_COLUMNS).toHaveLength(10);
  });

  it("marks Total Visits as the only numeric column", () => {
    expect(
      VISIT_ACTIVITY_COLUMNS.filter((column) => column.numeric).map((c) => c.key),
    ).toEqual(["totalVisits"]);
  });

  it("renders a populated row in full", () => {
    expect(VISIT_ACTIVITY_COLUMNS.map((column) => column.text(ROW))).toEqual([
      "Asha Mehta",
      "Sunrise Public School",
      "School",
      "2 Mar 2026, 5 Mar 2026, 5 Mar 2026, 7 Mar 2026",
      "4",
      "7 Mar 2026",
      "Session done",
      "2 Mar 2026, 09:30",
      "7 Mar 2026, 17:15",
      "1 Apr 2026",
    ]);
  });
});

describe('"—" where something is absent', () => {
  /**
   * The brief: missing info reads as "—". These are the five places a value can
   * legitimately be absent — a rep whose profile name is unreadable, a visit
   * logged before FO024, an arrival with no stamped check-in or check-out, and
   * an institute with nothing owed next.
   */
  it("shows the dash for every absent value and nothing else", () => {
    expect(VISIT_ACTIVITY_COLUMNS.map((column) => column.text(BARE))).toEqual([
      MISSING,
      "Hilltop Coaching",
      "Coaching",
      "4 Mar 2026",
      "1",
      "4 Mar 2026",
      MISSING,
      MISSING,
      MISSING,
      MISSING,
    ]);
  });

  /**
   * ⚠ THE DASH IS ALSO THE FALLBACK FOR AN UNREADABLE VALUE, not only for null.
   * `formatDate` answers "" for a date it cannot parse, and an empty cell is the
   * silent absence the dash exists to avoid — so the fallback is on the OUTPUT.
   */
  it("falls back on an unreadable date rather than rendering an empty cell", () => {
    expect(dateText("not-a-date")).toBe(MISSING);
    expect(dateTimeText("not-a-date")).toBe(MISSING);
    expect(dateText(null)).toBe(MISSING);
    expect(dateTimeText(undefined)).toBe(MISSING);
  });

  /** A real count is never dashed: Total Visits is at least 1 by construction. */
  it("never stands in for a number", () => {
    const column = VISIT_ACTIVITY_COLUMNS.find((c) => c.key === "totalVisits")!;
    expect(column.text({ ...BARE, totalVisits: 0 })).toBe("0");
  });
});

describe("column 4, every visit date in one cell", () => {
  it("keeps SQL's chronological order and keeps repeats", () => {
    expect(visitDatesText(["2026-03-02", "2026-03-05", "2026-03-05"])).toBe(
      "2 Mar 2026, 5 Mar 2026, 5 Mar 2026",
    );
  });

  /**
   * ⚠ IT DOES NOT RE-SORT. The order is `jsonb_agg(… order by date, id)`'s, and
   * sorting again here would be a second definition of it — the day the two
   * disagreed, the cell and the drill-down would list the same visits
   * differently. So an out-of-order array is rendered out of order, which is the
   * honest signal that something upstream changed.
   */
  it("renders the array as given rather than sorting it again", () => {
    expect(visitDatesText(["2026-03-05", "2026-03-02"])).toBe(
      "5 Mar 2026, 2 Mar 2026",
    );
  });

  it("dashes an empty or absent list", () => {
    expect(visitDatesText([])).toBe(MISSING);
    expect(visitDatesText(null)).toBe(MISSING);
  });
});

describe("the type labels", () => {
  it("are the app's own three, and an unknown value is passed through", () => {
    expect(typeText("school")).toBe(TYPE_LABELS.school);
    expect(typeText("coaching")).toBe(TYPE_LABELS.coaching);
    expect(typeText("consultant")).toBe(TYPE_LABELS.consultant);
    expect(typeText("something-new")).toBe("something-new");
  });
});

describe("the filters", () => {
  it("default to all time with nothing applied", () => {
    const filters = readVisitActivityFilters({});
    expect(filters).toEqual(EMPTY_VISIT_ACTIVITY_FILTERS);
    expect(visitActivityFiltersActive(filters)).toBe(false);
    // ⚠ ALL TIME IS TWO NULLS, not a pair of sentinel dates. See the module head.
    expect(visitActivityRpcArgs(filters)).toEqual({
      p_from: null,
      p_to: null,
      p_search: null,
      p_type: null,
      p_status: null,
      p_institute: null,
    });
  });

  it("reads every filter the bar can set", () => {
    const filters = readVisitActivityFilters({
      q: " Sunrise ",
      type: "coaching",
      status: "Session scheduled",
      from: "2026-03-01",
      to: "2026-03-31",
    });
    expect(filters).toEqual({
      q: " Sunrise ",
      type: "coaching",
      status: "Session scheduled",
      from: "2026-03-01",
      to: "2026-03-31",
    });
    expect(visitActivityRpcArgs(filters)).toEqual({
      p_from: "2026-03-01",
      p_to: "2026-03-31",
      // Trimmed on the way to SQL, so " Sunrise " and "Sunrise" are one query.
      p_search: "Sunrise",
      p_type: "coaching",
      p_status: "Session scheduled",
      p_institute: null,
    });
  });

  /**
   * ⚠ AN UNREADABLE VALUE IS DROPPED, NOT REJECTED. A hand-edited URL must not
   * produce an error page where a report should be, so an unknown type and a
   * nonsense date simply are not applied — and the applied-filters line then
   * says what the report actually did.
   */
  it("drops an unknown type and an impossible date rather than failing", () => {
    const filters = readVisitActivityFilters({
      type: "university",
      from: "2026-02-31",
      to: "yesterday",
    });
    expect(filters.type).toBe("");
    expect(filters.from).toBe("");
    expect(filters.to).toBe("");
  });

  /**
   * ⚠ THE STATUS IS DELIBERATELY NOT CHECKED AGAINST A LIST. An admin maintains
   * `public.institute_statuses`, so a list here would be a second copy of a
   * table that changes — and the day a status was added the filter would
   * silently drop it. An unknown one matches nothing in SQL and can do nothing
   * else.
   */
  it("passes a status through without knowing the vocabulary", () => {
    expect(readVisitActivityFilters({ status: "Invited to open day" }).status).toBe(
      "Invited to open day",
    );
  });

  it("counts a date range as one filter however many ends it has", () => {
    expect(
      visitActivityFiltersActiveCount({
        ...EMPTY_VISIT_ACTIVITY_FILTERS,
        from: "2026-03-01",
        to: "2026-03-31",
      }),
    ).toBe(1);
    expect(
      visitActivityFiltersActiveCount({
        q: "a",
        type: "school",
        status: "Session done",
        from: "2026-03-01",
        to: "",
      }),
    ).toBe(4);
  });

  /**
   * ⚠ THE DOWNLOAD IS THE SCREEN'S QUERY STRING WITH THE PATH SWAPPED. That is
   * what makes "the file reflects the active search and filters" structural: one
   * builder, one reader, and the route parses back exactly what the page built.
   */
  it("builds the screen and the export from one query string", () => {
    const filters = readVisitActivityFilters({
      q: "Sunrise",
      type: "school",
      from: "2026-03-01",
    });
    expect(visitActivityHref(filters)).toBe(
      "/visit-activity?q=Sunrise&type=school&from=2026-03-01",
    );
    expect(visitActivityExportHref(filters)).toBe(
      "/api/export/visit-activity?q=Sunrise&type=school&from=2026-03-01",
    );
    // And the route's reader gets the same filters back out of it.
    const query = visitActivityExportHref(filters).split("?")[1]!;
    expect(readVisitActivityFilters(new URLSearchParams(query))).toEqual(filters);
  });

  it("omits an empty filter rather than sending it blank", () => {
    expect(visitActivityHref(EMPTY_VISIT_ACTIVITY_FILTERS)).toBe("/visit-activity");
    expect(visitActivityExportHref(EMPTY_VISIT_ACTIVITY_FILTERS)).toBe(
      "/api/export/visit-activity",
    );
  });

  it("says all time when no range is applied, and names the range when one is", () => {
    expect(
      describeVisitActivityFilters(EMPTY_VISIT_ACTIVITY_FILTERS, TYPE_LABELS),
    ).toEqual(["all time"]);
    expect(
      describeVisitActivityFilters(
        {
          q: "Sunrise",
          type: "school",
          status: "Session done",
          from: "2026-03-01",
          to: "2026-03-31",
        },
        TYPE_LABELS,
      ),
    ).toEqual([
      'institute name contains "Sunrise"',
      "type School",
      "last visit status Session done",
      "visits from 2026-03-01 to 2026-03-31",
    ]);
  });
});

describe("the .xlsx", () => {
  /**
   * ⚠ THE FILE'S HEADER IS THE TABLE'S COLUMN LIST, not a second list. A column
   * renamed on screen is renamed in the file by the same edit, which is what
   * "the export matches the on-screen ten columns" means.
   */
  it("takes its header straight from the column list", () => {
    expect(visitActivityHeader()).toEqual(
      VISIT_ACTIVITY_COLUMNS.map((column) => column.label),
    );
  });

  it("writes one row per institute under the header", () => {
    const { rows, headerRow } = visitActivitySheetRows([ROW, BARE], ["all time"]);
    expect(rows[headerRow]).toEqual(visitActivityHeader());
    expect(rows).toHaveLength(headerRow + 3);
    expect(rows[headerRow + 1]?.[1]).toBe("Sunrise Public School");
    expect(rows[headerRow + 2]?.[1]).toBe("Hilltop Coaching");
  });

  /**
   * ⚠ THREE KINDS OF CELL, AND WHICH IS WHICH IS THE DECISION THE EXPORT MAKES.
   * Total Visits is a real number so the column sums; the two pure dates are
   * real Excel dates so they sort; and the two "Date & Time" columns are
   * zero-padded text, because none of `xlsx.ts`'s three formats renders a date
   * AND a time in one cell and adding a fourth would change the bytes of every
   * other export in the app.
   */
  it("writes numbers as numbers, dates as serials and instants as sortable text", () => {
    const { rows, headerRow } = visitActivitySheetRows([ROW]);
    const row = rows[headerRow + 1]!;
    expect(row[4]).toBe(4);
    expect(row[5]).toEqual({ value: expect.any(Number), format: "date" });
    expect(row[9]).toEqual({ value: expect.any(Number), format: "date" });
    // IST, zero-padded, and therefore chronologically sortable as text.
    expect(row[7]).toBe("2026-03-02 09:30");
    expect(row[8]).toBe("2026-03-07 17:15");
  });

  it("dashes an absent instant in the file too", () => {
    const { rows, headerRow } = visitActivitySheetRows([BARE]);
    const row = rows[headerRow + 1]!;
    expect(row[7]).toBe(MISSING);
    expect(row[8]).toBe(MISSING);
    expect(row[9]).toBe(MISSING);
  });

  /**
   * ⚠ THE AUTOFILTER MUST NOT REACH PAST THE LAST BODY ROW, and the notes above
   * the header are not data — a filter that included them would offer "Visit
   * Activity Report" as a value of the Rep Name column.
   */
  it("covers exactly the header and the body with the autofilter", () => {
    const sheet = buildVisitActivitySheet([ROW, BARE], ["all time"]);
    // Three note rows — the title, the "Filtered by" line and a blank — so the
    // header is row 3 and the two body rows are 4 and 5.
    expect(sheet.autoFilter).toEqual({
      fromRow: 3,
      toRow: 5,
      fromCol: 0,
      toCol: 9,
    });
    expect(sheet.freezeRows).toBe(4);
    expect(sheet.freezeCols).toBe(2);
  });

  it("asks for no autofilter when there is nothing to filter", () => {
    expect(buildVisitActivitySheet([]).autoFilter).toBeUndefined();
  });

  it("is one sheet, named, with the frozen header Excel can read", () => {
    const { bytes, filename } = buildVisitActivityExport([ROW], ["all time"], "2026-12-22");
    expect(filename).toBe("visit-activity-report_2026-12-22.xlsx");

    const parts = unzipSync(bytes);
    expect(Object.keys(parts)).toContain("xl/worksheets/sheet1.xml");
    expect(Object.keys(parts)).not.toContain("xl/worksheets/sheet2.xml");

    const workbook = strFromU8(parts["xl/workbook.xml"] as Uint8Array);
    expect(workbook).toContain('name="Visit Activity"');

    const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"] as Uint8Array);
    // The pane, and the autofilter in the one position Excel accepts.
    expect(sheet).toContain("<pane");
    expect(sheet).toContain("</sheetData><autoFilter");
    // The institute's name, and the dates list, both present as written.
    expect(sheet).toContain("Sunrise Public School");
    expect(sheet).toContain("2 Mar 2026, 5 Mar 2026");
  });

  it("names the applied filters in the file, because the file outlives the URL", () => {
    const { rows } = visitActivitySheetRows([ROW], [
      'institute name contains "Sunrise"',
      "all time",
    ]);
    expect(rows[1]?.[0]).toBe(
      'Filtered by: institute name contains "Sunrise"; all time',
    );
  });
});

describe("it is a separate feature", () => {
  /**
   * ⚠ THE GUARDRAIL, ASSERTED RATHER THAN REMEMBERED. This report was asked for
   * as a NEW feature that leaves the rep activity report and its 0103 download
   * alone. The cheapest way for that to stop being true is an import: a shared
   * row type, a borrowed sheet builder, a "while I am here" edit to the
   * twenty-five-column export. So none of the new modules may reach for either.
   */
  const NEW_FILES = [
    "src/lib/visit-activity-report.ts",
    "src/lib/validation/visit-activity-filters.ts",
    "src/lib/exports/visit-activity-export.ts",
    "src/components/report/visit-activity-table.tsx",
    "src/components/report/visit-activity-view.tsx",
    "src/components/report/visit-activity-drilldown.tsx",
    "src/components/report/visit-activity-filters.tsx",
    "src/app/(app)/visit-activity/page.tsx",
    "src/app/api/export/visit-activity/route.ts",
  ];

  it("imports nothing from the rep activity report or its export", () => {
    for (const file of NEW_FILES) {
      /*
       * IMPORT STATEMENTS, NOT MENTIONS. These modules NAME the report beside
       * them in their own comments — that is the documentation doing its job —
       * and a bare `toContain` would forbid explaining the distinction. What is
       * forbidden is a dependency.
       */
      const imports = read(file)
        .split(/\r?\n/)
        .filter((line) => /^\s*(import\b|}?\s*from\s)/.test(line))
        .join("\n");
      expect(imports, file).not.toContain("institute-activity-report");
      expect(imports, file).not.toContain("institute-activity-export");
      // A CALL, not a mention: the modules may explain which RPC they are not.
      expect(read(file), file).not.toContain('rpc("audit_rep_institute_activity"');
    }
  });

  it("reads only its own RPC", () => {
    const source = read("src/lib/visit-activity-report.ts");
    expect(source).toContain("rep_visit_activity_report");
    // One call site for the RPC, so the screen, the panel and the file cannot
    // ask it different questions.
    expect(source.match(/\.rpc\(/g)).toHaveLength(1);
  });

  /**
   * ⚠ AND THE EXISTING EXPORT'S OWN BUILDER IS NOT TOUCHED BY THIS FEATURE. A
   * grep rather than a diff, because the thing to catch is a heading quietly
   * added to the twenty-five-column sheet while "working nearby".
   */
  it("leaves the consolidated institute-activity export's columns alone", () => {
    const source = read("src/lib/exports/institute-activity-export.ts");
    expect(source).toContain('"Representative Name"');
    expect(source).toContain('"Total Visit Duration"');
    expect(source).not.toContain("visit-activity");
  });
});
