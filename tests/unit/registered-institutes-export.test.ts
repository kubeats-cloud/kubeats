import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";

import { buildWorkbookSheets } from "@/lib/xlsx";
import {
  buildCampusSummarySheet,
  buildRegisteredInstitutesSheet,
  buildRepSummarySheet,
  buildStateCitySummarySheet,
  sheetGrandTotal,
} from "@/lib/exports/registered-institutes-export";
import {
  REGISTERED_INSTITUTE_COLUMNS,
  UNASSIGNED_LABEL,
  type RegisteredInstituteRow,
  type RegisteredInstitutesBreakdownRow,
} from "@/lib/registered-institutes";

/**
 * The Registered Institutes Report's four-sheet download.
 *
 * ⚠ THE TWO THINGS THIS SUITE EXISTS FOR, both of which are silent failures in a
 * file nobody re-checks:
 *
 *   1. A NULL CLASS 12 COUNT MUST BE A BLANK CELL, NOT A ZERO AND NOT THE WORD
 *      "Not Provided". A zero is the client's rule broken; the sentence is TEXT
 *      in a numeric column, which stops Excel summing it and quietly turns a
 *      reader's `=SUM()` into something that skips the rows they care about.
 *   2. THE SHEET'S COLUMNS ARE THE SCREEN'S COLUMNS. Both read
 *      `REGISTERED_INSTITUTE_COLUMNS`, so a column cannot appear on screen and be
 *      missing from the file — and the header row cannot drift from the body.
 */

const entries = (bytes: Uint8Array) => unzipSync(bytes);
const part = (bytes: Uint8Array, name: string) =>
  strFromU8(entries(bytes)[name] as Uint8Array);

function row(over: Partial<RegisteredInstituteRow> = {}): RegisteredInstituteRow {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    sr_no: 1,
    institute_name: "Agarwal Vidya Mandir",
    institute_type: "school",
    campus_name: "Kolkata Campus",
    rep_name: "Priya Sharma",
    team_lead_name: "Rahul Nair",
    registered_by_name: "Aarav Mehta",
    reassigned: true,
    registration_date: "2026-03-12",
    address: "12 Park Street",
    pincode: "700016",
    state: "West Bengal",
    city: "Kolkata",
    area: "Park Street",
    boards: ["CBSE", "NIOS"],
    principal_name: "A Agarwal",
    principal_mobile: "9876543210",
    decision_maker_name: "B Agarwal",
    decision_maker_designation: "Director",
    decision_maker_mobile: "9876543211",
    class11_streams: "commerce, science",
    class12_streams: "commerce, science",
    class12_students: 70,
    status: "Session done",
    total_count: 2,
    ...over,
  };
}

const breakdown: RegisteredInstitutesBreakdownRow[] = [
  {
    group_key: "11111111-1111-4111-8111-111111111111",
    label: "Aarav Mehta",
    sub_label: "Kolkata Campus",
    schools: 4,
    coaching: 2,
    consultants: 1,
    total: 7,
    class12_students: 120,
  },
  {
    group_key: null,
    label: null,
    sub_label: null,
    schools: 1,
    coaching: 1,
    consultants: 0,
    total: 2,
    class12_students: null,
  },
];

/* ------------------------------------------------------------------ */

describe("sheet 1 — the complete list", () => {
  it("heads every one of the screen's twenty-four columns, in order", () => {
    const sheet = buildRegisteredInstitutesSheet([row()]);
    expect(sheet.rows[0]).toEqual(
      REGISTERED_INSTITUTE_COLUMNS.map((column) => column.label),
    );
    expect(sheet.rows[0]).toHaveLength(24);
  });

  it("writes one row per institute, as wide as the header", () => {
    const sheet = buildRegisteredInstitutesSheet([row(), row({ id: "b", sr_no: 2 })]);
    expect(sheet.rows).toHaveLength(3);
    for (const line of sheet.rows) {
      expect(line).toHaveLength(24);
    }
  });

  /**
   * ⚠ A BLANK, NOT A ZERO AND NOT A SENTENCE. See the suite header. `null` is
   * what `buildWorkbook` writes as an empty cell; a 0 would be a figure the
   * client's rule forbids and "Not Provided" would be text in a numeric column.
   */
  it("leaves a missing Class 12 count blank rather than writing 0", () => {
    const index = REGISTERED_INSTITUTE_COLUMNS.findIndex(
      (column) => column.key === "class12Students",
    );
    const sheet = buildRegisteredInstitutesSheet([
      row({ class12_students: null }),
      row({ id: "b", sr_no: 2, class12_students: 0 }),
      row({ id: "c", sr_no: 3, class12_students: 70 }),
    ]);
    expect(sheet.rows[1]?.[index]).toBeNull();
    // A counted zero is a real figure and stays one.
    expect(sheet.rows[2]?.[index]).toBe(0);
    expect(sheet.rows[3]?.[index]).toBe(70);
  });

  it("leaves every other missing optional field blank too", () => {
    const sheet = buildRegisteredInstitutesSheet([
      row({
        campus_name: null,
        team_lead_name: null,
        address: null,
        pincode: null,
        boards: [],
        principal_mobile: null,
        class11_streams: null,
        class12_streams: null,
        class12_students: null,
        status: null,
      }),
    ]);
    const body = sheet.rows[1] as (string | number | null)[];
    const at = (key: string) =>
      body[REGISTERED_INSTITUTE_COLUMNS.findIndex((c) => c.key === key)];
    for (const key of [
      "campus",
      "teamLead",
      "address",
      "pincode",
      "board",
      "otherBoard",
      "principalMobile",
      "class11",
      "class12",
      "class12Students",
      "status",
    ]) {
      expect(at(key)).toBeNull();
    }
    // The words never reach the spreadsheet.
    expect(JSON.stringify(sheet.rows)).not.toContain("Not Provided");
  });

  it("splits Board and Other Board exactly as the screen does", () => {
    const sheet = buildRegisteredInstitutesSheet([
      row({ boards: ["CBSE", "NIOS", "ICSE"] }),
    ]);
    const body = sheet.rows[1] as (string | number | null)[];
    const at = (key: string) =>
      body[REGISTERED_INSTITUTE_COLUMNS.findIndex((c) => c.key === key)];
    expect(at("board")).toBe("CBSE, ICSE");
    expect(at("otherBoard")).toBe("NIOS");
  });

  it("freezes the header row and both frozen columns", () => {
    const sheet = buildRegisteredInstitutesSheet([row()]);
    expect(sheet.freezeRows).toBe(1);
    // Sr. No. and Institute Name, matching the screen.
    expect(sheet.freezeCols).toBe(2);
  });

  /**
   * ⚠ A TITLE ROW WHEN A FILTER IS APPLIED, AND ONLY THEN. A filtered export is
   * otherwise indistinguishable from one of the whole registry, and an
   * unfiltered file does not need a line saying so.
   */
  it("names the applied filters above the header, and shifts the freeze", () => {
    const plain = buildRegisteredInstitutesSheet([row()]);
    expect(plain.rows[0]?.[0]).toBe("Sr. No.");
    expect(plain.freezeRows).toBe(1);

    const filtered = buildRegisteredInstitutesSheet([row()], {
      appliedFilters: ['city “Kolkata”', "unassigned only"],
    });
    expect(filtered.rows[0]?.[0]).toBe(
      'Filtered by city “Kolkata”; unassigned only',
    );
    expect(filtered.rows[1]?.[0]).toBe("Sr. No.");
    expect(filtered.freezeRows).toBe(2);
  });

  /**
   * ⚠ A DOWNLOAD THAT SILENTLY STOPS SHORT IS THE WORST OF THE THREE POSSIBLE
   * BEHAVIOURS. The client asked for "all matching records, not just the current
   * page"; when the row cap is reached the sheet says so rather than handing
   * back a short file that looks complete.
   */
  it("says so on the sheet when the export was capped", () => {
    const sheet = buildRegisteredInstitutesSheet([row()], { truncated: true });
    expect(String(sheet.rows[0]?.[0])).toContain("INCOMPLETE");
    expect(sheet.freezeRows).toBe(2);
  });

  it("is empty but well-formed with no rows", () => {
    const sheet = buildRegisteredInstitutesSheet([]);
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]).toHaveLength(24);
  });
});

/* ------------------------------------------------------------------ */

describe("sheets 2-4 — the three summaries", () => {
  it("gives the representative sheet the client's six columns", () => {
    const sheet = buildRepSummarySheet(breakdown);
    expect(sheet.rows[0]).toEqual([
      "Representative",
      "Campus",
      "Schools",
      "Coaching",
      "Consultants",
      "Total Institutes",
    ]);
  });

  /**
   * ⚠ THE UNASSIGNED ROW IS NAMED IN THE FILE. Dropping it would make the Grand
   * Total disagree with the Total Registered card by exactly its size, and
   * leaving it unnamed would read as a representative called nothing.
   */
  it("names the Unassigned row and keeps it in the Grand Total", () => {
    const sheet = buildRepSummarySheet(breakdown);
    const names = sheet.rows.map((line) => line[0]);
    expect(names).toContain(UNASSIGNED_LABEL);
    expect(names[names.length - 1]).toBe("Grand Total");

    const total = sheet.rows[sheet.rows.length - 1] as (string | number | null)[];
    expect(total).toEqual(["Grand Total", null, 5, 3, 1, 9]);
  });

  /** The sheet's own sum and the screen's own summer are one arithmetic. */
  it("agrees with the screen's Grand Total", () => {
    const sheet = buildRepSummarySheet(breakdown);
    const total = sheet.rows[sheet.rows.length - 1] as (string | number | null)[];
    expect(total[5]).toBe(sheetGrandTotal(breakdown));
  });

  it("gives the campus sheet one key column", () => {
    const sheet = buildCampusSummarySheet([
      { ...(breakdown[0] as RegisteredInstitutesBreakdownRow), sub_label: null },
    ]);
    expect(sheet.rows[0]).toEqual([
      "Campus",
      "Schools",
      "Coaching",
      "Consultants",
      "Total Institutes",
    ]);
    expect(sheet.freezeCols).toBe(1);
  });

  it("names an institute with no campus recorded rather than leaving it blank", () => {
    const sheet = buildCampusSummarySheet([
      {
        group_key: null,
        label: null,
        sub_label: null,
        schools: 1,
        coaching: 0,
        consultants: 0,
        total: 1,
        class12_students: null,
      },
    ]);
    expect(sheet.rows[1]?.[0]).toBe("No campus recorded");
  });

  it("gives the state and city sheet two key columns", () => {
    const sheet = buildStateCitySummarySheet([
      {
        group_key: null,
        label: "West Bengal",
        sub_label: "Kolkata",
        schools: 3,
        coaching: 1,
        consultants: 0,
        total: 4,
        class12_students: 60,
      },
    ]);
    expect(sheet.rows[0]).toEqual([
      "State",
      "City",
      "Schools",
      "Coaching",
      "Consultants",
      "Total Institutes",
    ]);
    expect(sheet.rows[1]).toEqual(["West Bengal", "Kolkata", 3, 1, 0, 4]);
    expect(sheet.freezeCols).toBe(2);
  });

  /**
   * ⚠ NO CLASS 12 COLUMN ON THE SUMMARY SHEETS, AND THAT IS SCOPE RATHER THAN AN
   * OVERSIGHT. `registered_institutes_breakdown()` returns a per-group Class 12
   * total — it would make a plausible seventh column on all three — and the
   * client's brief does not ask for one. The figure is on the screen's cards and
   * in sheet 1's own column.
   */
  it("carries the client's columns and no seventh", () => {
    for (const sheet of [
      buildRepSummarySheet(breakdown),
      buildCampusSummarySheet(breakdown),
      buildStateCitySummarySheet(breakdown),
    ]) {
      expect(JSON.stringify(sheet.rows[0])).not.toContain("Class 12");
    }
  });

  it("names the applied filters on every summary sheet too", () => {
    for (const sheet of [
      buildRepSummarySheet(breakdown, ['city “Kolkata”']),
      buildCampusSummarySheet(breakdown, ['city “Kolkata”']),
      buildStateCitySummarySheet(breakdown, ['city “Kolkata”']),
    ]) {
      expect(sheet.rows[0]?.[0]).toBe('Filtered by city “Kolkata”');
      expect(sheet.freezeRows).toBe(2);
    }
  });
});

/* ------------------------------------------------------------------ */

describe("the workbook", () => {
  const bytes = buildWorkbookSheets([
    buildRegisteredInstitutesSheet([row()]),
    buildRepSummarySheet(breakdown),
    buildCampusSummarySheet(breakdown),
    buildStateCitySummarySheet(breakdown),
  ]);

  it("is four sheets, in the client's order", () => {
    const book = part(bytes, "xl/workbook.xml");
    // Excel truncates at 31 characters; "Complete Registered Institutes" is 30.
    expect(book).toContain('name="Complete Registered Institutes" sheetId="1"');
    expect(book).toContain('name="Representative-Wise Summary" sheetId="2"');
    expect(book).toContain('name="Campus-Wise Summary" sheetId="3"');
    expect(book).toContain('name="State &amp; City-Wise Summary" sheetId="4"');
  });

  /** The ampersand in sheet 4's name has to be escaped or Excel refuses the file. */
  it("escapes the ampersand in the fourth sheet's name", () => {
    expect(part(bytes, "xl/workbook.xml")).not.toMatch(/name="State & /);
  });

  it("writes four worksheet parts and one styles part", () => {
    const names = Object.keys(entries(bytes));
    expect(names.filter((n) => n.startsWith("xl/worksheets/"))).toHaveLength(4);
    expect(names).toContain("xl/styles.xml");
  });

  it("puts the institute rows in sheet 1 and the summaries after it", () => {
    expect(part(bytes, "xl/worksheets/sheet1.xml")).toContain(
      "Agarwal Vidya Mandir",
    );
    expect(part(bytes, "xl/worksheets/sheet2.xml")).toContain("Grand Total");
    expect(part(bytes, "xl/worksheets/sheet2.xml")).toContain(UNASSIGNED_LABEL);
    expect(part(bytes, "xl/worksheets/sheet1.xml")).not.toContain("Grand Total");
  });

  it("is deterministic for the same input", () => {
    const again = buildWorkbookSheets([
      buildRegisteredInstitutesSheet([row()]),
      buildRepSummarySheet(breakdown),
      buildCampusSummarySheet(breakdown),
      buildStateCitySummarySheet(breakdown),
    ]);
    expect(bytes).toEqual(again);
  });
});
