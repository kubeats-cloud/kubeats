import { describe, expect, it } from "vitest";

import {
  FIELD_DETAIL_HEADERS,
  buildFieldActivityGridSheet,
  buildFieldDetailSheet,
} from "@/lib/exports/field-activity-export";
import {
  NOT_IN_CAMPUS,
  buildFieldActivityModel,
  describeDetailRow,
  fieldDetailExportHref,
  searchDetailRows,
  type FieldActivityDetailRow,
  type FieldActivityRow,
} from "@/lib/field-activity-report";
import { buildWorkbook, type CellValue, type SheetCell } from "@/lib/xlsx";

/**
 * Pass 3's pure half: the two Excel sheets, the panel's row shaping, and the
 * `freezeCols` the grid sheet needed from the writer.
 *
 * ⚠ THE PROPERTY UNDER TEST IS "THE FILE IS THE SCREEN". Both sheets are built
 * from the same helpers the components render from — `describeCell()` for the
 * grid, `describeDetailRow()` for the panel — so these tests mostly check that
 * the SHAPE around those helpers is right: the merges line up with the bands,
 * the total row sums what the grid summed, and the detail sheet has exactly as
 * many rows as the number that was clicked.
 */

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

function gridRow(
  over: Partial<FieldActivityRow> & { rep_id: string; the_date: string },
): FieldActivityRow {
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

function detailRow(
  over: Partial<FieldActivityDetailRow> & { plan_id: string },
): FieldActivityDetailRow {
  return {
    rep_id: "rep-a",
    rep_name: "Aarav Mehta",
    visit_id: null,
    the_date: "2026-12-01",
    institute_name: "Cygnus School",
    purpose: "First meeting",
    checkin_at: "2026-12-01T03:45:00.000Z",
    checkout_at: "2026-12-01T05:30:00.000Z",
    duration_mins: 105,
    visit_status: "Completed",
    status_set_to: "Session done",
    remarks: "Principal was positive",
    follow_up_date: null,
    // 0094's eleven. Present in the fixture because the RPC returns them; the
    // "absent column" case has a test of its own below, which is the state a
    // build running against a 0093 database is actually in.
    institute_id: "inst-1",
    institute_type: "school",
    checkin_lat: 23.0225,
    checkin_lng: 72.5714,
    checkin_accuracy: 12,
    checkin_location_manual: false,
    checkin_manual_reason: null,
    checkout_lat: 23.0231,
    checkout_lng: 72.572,
    checkout_accuracy: 40,
    institute_visit_count: 7,
    ...over,
  };
}

/** A two-rep, three-day model with one In-Office zero day. */
const MODEL = buildFieldActivityModel(
  [
    gridRow({ rep_id: "a", rep_name: "Aarav", the_date: "2026-12-01", meetings: 3 }),
    gridRow({ rep_id: "a", rep_name: "Aarav", the_date: "2026-12-02", meetings: 1 }),
    gridRow({
      rep_id: "a",
      rep_name: "Aarav",
      the_date: "2026-12-03",
      meetings: 0,
      working_status: "in_office",
    }),
    gridRow({ rep_id: "b", rep_name: "Diya", the_date: "2026-12-01", meetings: 2 }),
    gridRow({ rep_id: "b", rep_name: "Diya", the_date: "2026-12-02", meetings: 0 }),
    gridRow({ rep_id: "b", rep_name: "Diya", the_date: "2026-12-03", meetings: 4 }),
  ],
  "2026-12-01",
  "2026-12-03",
);

// `SheetCell`, not `CellValue`: a sheet row may now carry a formatted
// date/time/duration cell. None of this grid's do, so every assertion below
// is unchanged — the helper just reads the wider type the spec declares.
const cellAt = (rows: SheetCell[][], r: number, c: number) => rows[r]?.[c];

/* -------------------------------------------------------------------------- */
/* Step D — freezeCols                                                         */
/* -------------------------------------------------------------------------- */

/** The <pane .../> element, or "" when the sheet has no frozen panes. */
function paneOf(spec: Parameters<typeof buildWorkbook>[0]): string {
  const text = new TextDecoder().decode(buildWorkbook(spec));
  const sheet = text.slice(text.indexOf("<worksheet"), text.indexOf("</worksheet>"));
  return /<pane [^>]*\/>/.exec(sheet)?.[0] ?? "";
}

describe("xlsx freezeCols — additive, and absent means unchanged", () => {
  const rows: CellValue[][] = [["a", "b", "c"], [1, 2, 3]];

  /**
   * ⚠ THE REGRESSION THIS WHOLE FIELD HAS TO AVOID. Four exports already ship
   * from this writer and two of them are compared by checksum; a changed byte
   * in the rows-only pane would break them for a reason nothing on screen
   * would explain.
   */
  it("emits nothing at all when neither freeze is asked for", () => {
    expect(paneOf({ name: "S", rows })).toBe("");
    const text = new TextDecoder().decode(buildWorkbook({ name: "S", rows }));
    expect(text).not.toContain("<sheetViews>");
  });

  it("leaves the rows-only pane byte-for-byte what it was", () => {
    expect(paneOf({ name: "S", rows, freezeRows: 2 })).toBe(
      '<pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/>',
    );
    // And explicitly: passing freezeCols: 0 is the same as not passing it.
    expect(paneOf({ name: "S", rows, freezeRows: 2, freezeCols: 0 })).toBe(
      paneOf({ name: "S", rows, freezeRows: 2 }),
    );
    expect(buildWorkbook({ name: "S", rows, freezeRows: 2, freezeCols: 0 })).toEqual(
      buildWorkbook({ name: "S", rows, freezeRows: 2 }),
    );
  });

  it("emits xSplit alone, with the topRight active pane", () => {
    expect(paneOf({ name: "S", rows, freezeCols: 2 })).toBe(
      '<pane xSplit="2" topLeftCell="C1" activePane="topRight" state="frozen"/>',
    );
  });

  /**
   * ⚠ `activePane` IS VALIDATED BY EXCEL against which splits are present, and
   * the wrong value makes the file unreadable rather than merely unfrozen —
   * so the combination is asserted exactly, not just "contains xSplit".
   */
  it("emits both splits with the corner pane and the first unfrozen cell", () => {
    expect(paneOf({ name: "S", rows, freezeRows: 2, freezeCols: 2 })).toBe(
      '<pane xSplit="2" ySplit="2" topLeftCell="C3" activePane="bottomRight" state="frozen"/>',
    );
    // One row, one column -> B2.
    expect(paneOf({ name: "S", rows, freezeRows: 1, freezeCols: 1 })).toContain(
      'topLeftCell="B2"',
    );
  });

  it("names the first unfrozen column past Z correctly", () => {
    expect(paneOf({ name: "S", rows, freezeCols: 26 })).toContain(
      'topLeftCell="AA1"',
    );
  });

  it("is still byte-identical for the same input", () => {
    const spec = { name: "S", rows, freezeRows: 2, freezeCols: 2 };
    expect(buildWorkbook(spec)).toEqual(buildWorkbook(spec));
  });
});

/* -------------------------------------------------------------------------- */
/* The grid sheet                                                              */
/* -------------------------------------------------------------------------- */

describe("buildFieldActivityGridSheet — the file is the table", () => {
  const sheet = buildFieldActivityGridSheet(MODEL, "2026-12-02");

  it("builds a two-level header whose merges match the bands", () => {
    expect(sheet.rows[0].slice(0, 2)).toEqual(["Rep Name", "Total Meetings"]);
    expect(sheet.rows[0].slice(2)).toEqual(["1 Dec", null, null, "2 Dec", null, null, "3 Dec", null, null]);
    expect(sheet.rows[1].slice(0, 2)).toEqual([null, null]);
    expect(sheet.rows[1].slice(2, 5)).toEqual([
      "Meetings",
      "First Check-in",
      "Last Check-out",
    ]);

    // Rep Name and Total Meetings merge DOWN two rows; each date merges ACROSS
    // its three sub-columns. Anything else and a sorted sheet detaches the
    // date headings from their columns.
    expect(sheet.merges).toEqual([
      { row: 0, col: 0, rowSpan: 2, colSpan: 1 },
      { row: 0, col: 1, rowSpan: 2, colSpan: 1 },
      { row: 0, col: 2, rowSpan: 1, colSpan: 3 },
      { row: 0, col: 5, rowSpan: 1, colSpan: 3 },
      { row: 0, col: 8, rowSpan: 1, colSpan: 3 },
    ]);
  });

  it("writes one row per rep, with meetings as numbers", () => {
    // Two header rows, two reps, one total row.
    expect(sheet.rows).toHaveLength(5);
    expect(cellAt(sheet.rows, 2, 0)).toBe("Aarav");
    expect(cellAt(sheet.rows, 2, 1)).toBe(4);
    expect(typeof cellAt(sheet.rows, 2, 1)).toBe("number");
    expect(cellAt(sheet.rows, 2, 2)).toBe(3);
    expect(cellAt(sheet.rows, 3, 0)).toBe("Diya");
    expect(cellAt(sheet.rows, 3, 1)).toBe(6);
  });

  /**
   * ⚠ THE FILE MAKES THE SAME SUBSTITUTION THE SCREEN DOES. "Missing meeting
   * activity must not be read as absence" is a rule about the report, not
   * about the HTML — a spreadsheet printing two dashes where the screen says
   * In-Office would be the one place it did not hold.
   */
  it("shows the working-status label where the screen shows it", () => {
    // Aarav's 3 Dec: 0 meetings, in_office.
    expect(cellAt(sheet.rows, 2, 8)).toBe(0);
    expect(cellAt(sheet.rows, 2, 9)).toBe("In-Office");
    expect(cellAt(sheet.rows, 2, 10)).toBe("—");

    // Diya's 2 Dec: 0 meetings, no status — a genuine zero, dashes.
    expect(cellAt(sheet.rows, 3, 5)).toBe(0);
    expect(cellAt(sheet.rows, 3, 6)).toBe("—");
    expect(cellAt(sheet.rows, 3, 7)).toBe("—");
  });

  it("writes times as the same 12-hour strings the screen shows", () => {
    const withTimes = buildFieldActivityGridSheet(
      buildFieldActivityModel(
        [
          gridRow({
            rep_id: "a",
            rep_name: "Aarav",
            the_date: "2026-12-01",
            meetings: 2,
            first_checkin: "2026-12-01T03:45:00.000Z",
            last_checkout: "2026-12-01T12:30:00.000Z",
          }),
        ],
        "2026-12-01",
        "2026-12-01",
      ),
      "2026-12-01",
    );
    expect(cellAt(withTimes.rows, 2, 3)).toBe("09:15 AM");
    expect(cellAt(withTimes.rows, 2, 4)).toBe("06:00 PM");
  });

  it("ends with a bold total row that sums what the grid summed", () => {
    const total = sheet.rows[sheet.rows.length - 1];
    expect(total[0]).toBe("All reps");
    expect(total[1]).toBe(MODEL.grandTotal);
    expect(total[1]).toBe(10);
    // Per-date Meetings totals, each followed by two dashes: the earliest
    // check-in across reps is one rep's morning, not a team fact.
    expect(total.slice(2)).toEqual([5, "—", "—", 1, "—", "—", 4, "—", "—"]);
    expect(sheet.boldRows).toEqual([0, 1, 4]);
  });

  it("freezes both header rows AND both identity columns", () => {
    expect(sheet.freezeRows).toBe(2);
    expect(sheet.freezeCols).toBe(2);
    expect(paneOf(sheet)).toContain('topLeftCell="C3"');
  });

  it("gives Rep Name room and keeps the counts compact", () => {
    expect(sheet.widths).toEqual([26, 14, 10, 14, 14, 10, 14, 14, 10, 14, 14]);
    // One width per column actually emitted.
    expect(sheet.widths).toHaveLength(
      Math.max(...sheet.rows.map((row) => row.length)),
    );
  });

  it("is a real .xlsx with the merges in it", () => {
    const text = new TextDecoder().decode(buildWorkbook(sheet));
    expect([...buildWorkbook(sheet).slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(text).toContain('<mergeCell ref="A1:A2"/>');
    expect(text).toContain('<mergeCell ref="C1:E1"/>');
  });

  it("survives a range with no reps rather than emitting a broken header", () => {
    const empty = buildFieldActivityGridSheet(
      buildFieldActivityModel([], "2026-12-01", "2026-12-02"),
      "2026-12-01",
    );
    // Two header rows and the total row; no body.
    expect(empty.rows).toHaveLength(3);
    expect(empty.rows[2]).toEqual(["All reps", 0, 0, "—", "—", 0, "—", "—"]);
  });
});

/* -------------------------------------------------------------------------- */
/* The detail sheet and the panel's shaping                                    */
/* -------------------------------------------------------------------------- */

describe("describeDetailRow — one shaping for the panel and the file", () => {
  it("formats every field the way the panel prints it", () => {
    expect(describeDetailRow(detailRow({ plan_id: "p1" }))).toEqual({
      planId: "p1",
      visitId: null,
      repName: "Aarav Mehta",
      instituteName: "Cygnus School",
      date: "1 Dec 2026",
      purpose: "First meeting",
      checkin: "09:15 AM",
      checkout: "11:00 AM",
      duration: "1h 45m",
      status: "Session done",
      remarks: "Principal was positive",
      followUp: "",
      instituteId: "inst-1",
      instituteTypeLabel: "School",
      totalVisits: 7,
      checkinLocation: {
        latitude: 23.0225,
        longitude: 72.5714,
        accuracy: 12,
        // Nothing passed, so nobody looked that square up — which is also what
        // a cache miss means. One rendering path, not two.
        area: null,
        manualReason: null,
      },
      checkoutLocation: {
        latitude: 23.0231,
        longitude: 72.572,
        accuracy: 40,
        area: null,
        manualReason: null,
      },
    });
  });

  /* ---- 0094: the institute behind the arrival ---------------------------- */

  /**
   * ⚠ THE AREA NAMES ARE AN ARGUMENT, not something this function can derive.
   * An area is a `place_cache` read; `describeDetailRow` is pure so the panel,
   * the Excel sheet and this test all get the same row out of it.
   * `getFieldActivityDetailView()` does one batched read for the whole page and
   * hands each row its pair.
   */
  it("takes the two area names from its caller", () => {
    const view = describeDetailRow(detailRow({ plan_id: "p1" }), {
      checkin: "Bopal, Ahmedabad",
      checkout: "Shela, Ahmedabad",
    });
    expect(view.checkinLocation.area).toBe("Bopal, Ahmedabad");
    expect(view.checkoutLocation.area).toBe("Shela, Ahmedabad");
  });

  /**
   * ⚠ NULL, NOT ZERO. A zero would be a claim — "nobody has ever been here" —
   * about a row the reader is looking at BECAUSE somebody went there, so it can
   * only ever be wrong. Null is "the column is absent", which is a real state:
   * the app and its schema ship separately, so a build can run against a
   * database still at 0093.
   */
  it("reads an absent 0094 column as null rather than as zero or a badge", () => {
    const view = describeDetailRow(
      detailRow({
        plan_id: "p1",
        institute_id: undefined,
        institute_type: undefined,
        institute_visit_count: undefined,
        checkin_lat: undefined,
        checkin_lng: undefined,
        checkout_lat: undefined,
        checkout_lng: undefined,
      }),
    );
    expect(view.totalVisits).toBeNull();
    expect(view.instituteId).toBeNull();
    expect(view.instituteTypeLabel).toBeNull();
    expect(view.checkinLocation.latitude).toBeNull();
    expect(view.checkoutLocation.longitude).toBeNull();
  });

  it("labels the three institute types and keeps an unknown one readable", () => {
    const labelFor = (type: string) =>
      describeDetailRow(detailRow({ plan_id: "p1", institute_type: type }))
        .instituteTypeLabel;
    expect(labelFor("school")).toBe("School");
    expect(labelFor("coaching")).toBe("Coaching");
    expect(labelFor("consultant")).toBe("Consultant");
    // A fourth type could only arrive from a migration this build predates; a
    // badge reading "tuition" beats a badge that silently is not there.
    expect(labelFor("tuition")).toBe("tuition");
    expect(labelFor("   ")).toBeNull();
  });

  /**
   * ⚠ THE REASON ONLY COUNTS WHEN THE FLAG IS SET, and it is never allowed to
   * disappear when it is. The column keeps whatever a rep once typed;
   * `checkin_location_manual` is what says THIS arrival took the escape (FO012).
   * Reading the text alone would print a stale sentence under a perfectly
   * located check-in, and an empty string under a set flag would hide the
   * override — which is the thing CLAUDE.md calls a bypass.
   */
  it("shows the manual-location reason only when the flag says so", () => {
    expect(
      describeDetailRow(
        detailRow({
          plan_id: "p1",
          checkin_location_manual: false,
          checkin_manual_reason: "stale text from another arrival",
        }),
      ).checkinLocation.manualReason,
    ).toBeNull();

    expect(
      describeDetailRow(
        detailRow({
          plan_id: "p1",
          checkin_location_manual: true,
          checkin_manual_reason: "No signal in the staff room",
        }),
      ).checkinLocation.manualReason,
    ).toBe("No signal in the staff room");

    expect(
      describeDetailRow(
        detailRow({
          plan_id: "p1",
          checkin_location_manual: true,
          checkin_manual_reason: "   ",
        }),
      ).checkinLocation.manualReason,
    ).toBe("No reason given");
  });

  /** There is no manual check-OUT path: FO012 gates the arrival only. */
  it("never puts a manual reason on a check-out", () => {
    expect(
      describeDetailRow(
        detailRow({
          plan_id: "p1",
          checkin_location_manual: true,
          checkin_manual_reason: "No signal",
        }),
      ).checkoutLocation.manualReason,
    ).toBeNull();
  });

  /**
   * ⚠ "Not in your campus", NOT "Unknown institute". The RPC joins institutes
   * LEFT so an arrival survives when its institute was reassigned to another
   * team — dropping it would make the panel shorter than the clicked number.
   * A null name is a SCOPING fault and has to read as one.
   */
  it("names an unreadable institute as a scoping fault, not a deletion", () => {
    expect(
      describeDetailRow(detailRow({ plan_id: "p1", institute_name: null }))
        .instituteName,
    ).toBe(NOT_IN_CAMPUS);
    expect(NOT_IN_CAMPUS).toBe("Not in your campus");
  });

  it("falls back from status_set_to to visit_status, then to a dash", () => {
    expect(
      describeDetailRow(detailRow({ plan_id: "p1", status_set_to: null })).status,
    ).toBe("Completed");
    expect(
      describeDetailRow(
        detailRow({ plan_id: "p1", status_set_to: null, visit_status: null }),
      ).status,
    ).toBe("—");
  });

  it("shows a follow-up only when there is one", () => {
    expect(describeDetailRow(detailRow({ plan_id: "p1" })).followUp).toBe("");
    expect(
      describeDetailRow(detailRow({ plan_id: "p1", follow_up_date: "2026-12-20" }))
        .followUp,
    ).toBe("20 Dec 2026");
  });

  it("names an unnamed profile and dashes a missing duration", () => {
    const view = describeDetailRow(
      detailRow({ plan_id: "p1", rep_name: null, duration_mins: null }),
    );
    expect(view.repName).toBe("Unnamed member");
    expect(view.duration).toBe("—");
  });
});

describe("searchDetailRows — view-only, and it never changes the count", () => {
  const rows = [
    detailRow({ plan_id: "p1", institute_name: "Cygnus School" }),
    detailRow({
      plan_id: "p2",
      institute_name: "Delhi Public School",
      purpose: "Follow-up",
      rep_name: "Diya Patel",
      remarks: "Awaiting approval",
    }),
  ].map((row) => describeDetailRow(row));

  it("returns everything for an empty or blank query", () => {
    expect(searchDetailRows(rows, "")).toHaveLength(2);
    expect(searchDetailRows(rows, "   ")).toHaveLength(2);
  });

  it("matches institute, rep, purpose, status, remarks and date, case-insensitively", () => {
    expect(searchDetailRows(rows, "cygnus").map((r) => r.planId)).toEqual(["p1"]);
    expect(searchDetailRows(rows, "DIYA").map((r) => r.planId)).toEqual(["p2"]);
    expect(searchDetailRows(rows, "follow-up").map((r) => r.planId)).toEqual(["p2"]);
    expect(searchDetailRows(rows, "approval").map((r) => r.planId)).toEqual(["p2"]);
    expect(searchDetailRows(rows, "session done")).toHaveLength(2);
    expect(searchDetailRows(rows, "1 Dec 2026")).toHaveLength(2);
  });

  /**
   * ⚠ IT DOES NOT MATCH TIMES. "9" matching every 09:xx arrival is noise, not
   * a result — and a search box that returned everything would read as broken.
   */
  it("does not match on the times or the duration", () => {
    expect(searchDetailRows(rows, "09:15")).toHaveLength(0);
    expect(searchDetailRows(rows, "1h 45m")).toHaveLength(0);
  });

  it("returns nothing for a miss, and never mutates the input", () => {
    expect(searchDetailRows(rows, "zzz")).toEqual([]);
    expect(rows).toHaveLength(2);
  });
});

describe("buildFieldDetailSheet — one row per arrival, and exactly that many", () => {
  /**
   * ⚠ THE ROW COUNT IS THE CONTRACT. The panel shows N records because the
   * grid counted N, and the file is that same scope — so the sheet is always
   * the header plus exactly the rows it was given, with nothing filtered,
   * grouped or deduplicated on the way.
   */
  it.each([0, 1, 7, 85])("writes a header plus exactly %i rows", (n) => {
    const rows = Array.from({ length: n }, (_, i) =>
      describeDetailRow(detailRow({ plan_id: `p${i}` })),
    );
    const sheet = buildFieldDetailSheet(rows);
    expect(sheet.rows).toHaveLength(n + 1);
    expect(sheet.rows[0]).toEqual([...FIELD_DETAIL_HEADERS]);
  });

  it("puts every field in its header's column", () => {
    const sheet = buildFieldDetailSheet([
      describeDetailRow(
        detailRow({ plan_id: "p1", follow_up_date: "2026-12-20" }),
      ),
    ]);
    expect(sheet.rows[1]).toEqual([
      "Aarav Mehta",
      "Cygnus School",
      "1 Dec 2026",
      "First meeting",
      "09:15 AM",
      "11:00 AM",
      "1h 45m",
      "Session done",
      "Principal was positive",
      "20 Dec 2026",
    ]);
    expect(sheet.rows[1]).toHaveLength(FIELD_DETAIL_HEADERS.length);
    expect(sheet.widths).toHaveLength(FIELD_DETAIL_HEADERS.length);
  });

  it("carries the Rep column even for a single-rep download", () => {
    // So the two modes produce one shape and a client can concatenate two
    // files without reconciling headers.
    expect(FIELD_DETAIL_HEADERS[0]).toBe("Rep");
  });

  it("leaves a blank remark blank rather than dashing it", () => {
    const sheet = buildFieldDetailSheet([
      describeDetailRow(detailRow({ plan_id: "p1", remarks: null })),
    ]);
    // A sheet full of em dashes is harder to filter than one full of blanks.
    expect(sheet.rows[1][8]).toBe("");
  });

  it("bolds and freezes only the header row", () => {
    const sheet = buildFieldDetailSheet([]);
    expect(sheet.boldRows).toEqual([0]);
    expect(sheet.freezeRows).toBe(1);
    expect(sheet.freezeCols).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* The panel's download URL                                                    */
/* -------------------------------------------------------------------------- */

describe("fieldDetailExportHref — the clicked scope, as a URL", () => {
  it("carries a rep when one was clicked", () => {
    expect(
      fieldDetailExportHref(
        { rep: "rep-a", from: "2026-12-01", to: "2026-12-03" },
        {},
      ),
    ).toBe(
      "/api/export/field-activity-detail?from=2026-12-01&to=2026-12-03&rep=rep-a",
    );
  });

  /**
   * ⚠ A TOTAL OMITS `rep` ENTIRELY, which the route reads as the multi-rep
   * mode — not as a missing filter. Sending an empty `rep=` would be a
   * different question.
   */
  it("omits rep for a total and carries the report's own filters", () => {
    const href = fieldDetailExportHref(
      { rep: null, from: "2026-12-02", to: "2026-12-02" },
      { campus: "campus-1", teamLead: "lead-1" },
    );
    expect(href).not.toContain("rep=");
    expect(href).toContain("campus=campus-1");
    expect(href).toContain("tl=lead-1");
  });

  it("drops empty filters rather than sending blanks", () => {
    const href = fieldDetailExportHref(
      { rep: null, from: "2026-12-01", to: "2026-12-01" },
      { campus: "", teamLead: null },
    );
    expect(href).toBe(
      "/api/export/field-activity-detail?from=2026-12-01&to=2026-12-01",
    );
  });
});
