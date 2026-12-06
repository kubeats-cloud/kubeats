import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";

import {
  STUDENT_LEAD_COLUMNS,
  STUDENT_LEAD_HEADINGS,
  STUDENT_LEAD_REQUIRED_COLUMNS,
  findStudentLeadHeader,
  importPayload,
  noStudentLeadSheetMessage,
  parseSheetDate,
  parseStudentLeadSheet,
  sheetIsStudentLeadSheet,
} from "@/lib/validation/student-lead-import";
import { readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";
import type { StudentLeadCatalogue } from "@/lib/validation/student-lead";
import {
  buildStudentLeadErrorReport,
  buildStudentLeadTemplate,
} from "@/lib/student-lead-import-files";

/**
 * The student-lead import, from bytes to classified rows.
 *
 * Two halves, tested separately — `lead-parse.test.ts`'s division and for its
 * reason:
 *
 *   readSheetGrid()           bytes -> a grid. Fed REAL .xlsx bytes built here
 *                             with fflate, because the bugs worth catching in
 *                             a reader are all about what the FILE FORMAT does
 *                             and a fixture array cannot express any of them.
 *   parseStudentLeadSheet()   grid -> classified rows. Pure, so it is fed
 *                             arrays.
 *
 * ⚠ NO FIXTURE HERE IS NAMED "Leads", deliberately. The point of the
 * sheet-picker tests below is that this importer finds ITS sheet in a workbook
 * that may also contain somebody else's, so a fixture borrowing the other
 * importer's tab name would prove nothing about either.
 *
 * Nothing here touches a database. That the RPC refuses an unknown status and
 * creates a follow-up is tests/integration/student-lead-import.test.ts's,
 * because it needs real sessions.
 */

/* ------------------------------------------------------------------ */
/* Fixtures — real .xlsx bytes                                         */
/* ------------------------------------------------------------------ */

const xmlEscape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** "A" -> 1 so a cell reference can be written from a column index. */
function columnName(index: number): string {
  let name = "";
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

type SheetSpec = {
  name: string;
  rows: (string | null)[][];
  path: string;
};

/**
 * A workbook of one or more sheets — `lead-parse.test.ts`'s `workbookOf()`,
 * carried across rather than imported because a test helper shared between two
 * suites is a third thing to keep in step. A null cell is OMITTED entirely,
 * which is how Excel writes a blank and the one thing a naive reader gets
 * wrong.
 */
function workbookOf(sheets: readonly SheetSpec[]): Uint8Array {
  const shared: string[] = [];
  const indexOf = (value: string) => {
    const existing = shared.indexOf(value);
    if (existing !== -1) return existing;
    shared.push(value);
    return shared.length - 1;
  };

  const parts: Record<string, Uint8Array> = {};

  const sheetTags = sheets
    .map((sheet, index) => {
      const sheetRows = sheet.rows
        .map((cells, rowIndex) => {
          const body = cells
            .map((value, columnIndex) =>
              value === null
                ? ""
                : `<c r="${columnName(columnIndex)}${rowIndex + 1}" t="s"><v>${indexOf(value)}</v></c>`,
            )
            .join("");
          return `<row r="${rowIndex + 1}">${body}</row>`;
        })
        .join("");

      parts[`xl/${sheet.path}`] = strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
      );

      return `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
    })
    .join("");

  const relationships = sheets
    .map(
      (sheet, index) =>
        `<Relationship Id="rId${index + 1}" Type="worksheet" Target="${sheet.path}"/>`,
    )
    .join("");

  parts["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0"?><workbook><sheets>${sheetTags}</sheets></workbook>`,
  );
  parts["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0"?><Relationships>${relationships}</Relationships>`,
  );
  parts["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
      .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
      .join("")}</sst>`,
  );

  return zipSync(parts);
}

/* ------------------------------------------------------------------ */
/* The catalogue every row is judged against                           */
/* ------------------------------------------------------------------ */

const OPEN = "11111111-1111-4111-8111-111111111111";
const CLOSED = "22222222-2222-4222-8222-222222222222";
const SUB_OF_OPEN = "33333333-3333-4333-8333-333333333333";
const SUB_OF_CLOSED = "44444444-4444-4444-8444-444444444444";
const PROGRAM = "55555555-5555-4555-8555-555555555555";

const catalogue: StudentLeadCatalogue = {
  statuses: [
    { id: OPEN, name: "Counselling Pending", category: "open" },
    { id: CLOSED, name: "Not Interested", category: "closed" },
  ],
  subStatuses: [
    { id: SUB_OF_OPEN, statusId: OPEN, name: "Fees Discussion Pending" },
    { id: SUB_OF_CLOSED, statusId: CLOSED, name: "Financial Issue" },
  ],
  programs: [{ id: PROGRAM, name: "B.Tech Computer Science" }],
};

const HEADER = [
  "Student Name",
  "Mobile Number",
  "Email ID",
  "Program",
  "Status",
  "Sub Status",
  "Follow-up Date",
  "Remarks",
];

/** One good row, as the template would have it. */
const GOOD = [
  "Asha Mehta",
  "9876543210",
  "asha@example.com",
  "B.Tech Computer Science",
  "Counselling Pending",
  "Fees Discussion Pending",
  "2026-12-20",
  "Walked in",
];

const parse = (
  rows: (string | null)[][],
  existing: { name: string; mobile: string | null }[] = [],
) => parseStudentLeadSheet(rows.map((r) => r.map((c) => c ?? "")), catalogue, existing);

/* ------------------------------------------------------------------ */

describe("the heading alias map", () => {
  /**
   * ⚠ KEYS MUST BE PRE-NORMALISED, because `headerColumnsIn()` looks a cell up
   * by `normaliseHeader(raw)` — lower case, collapsed whitespace, no trailing
   * colon. A key with a capital in it could never match and the column would
   * be silently unrecognised, which is the kind of bug that looks like "the
   * importer ignored my Mobile column".
   */
  it("holds only normalised keys", () => {
    for (const key of Object.keys(STUDENT_LEAD_COLUMNS)) {
      expect(key, key).toBe(key.toLowerCase().trim());
      expect(key, key).not.toMatch(/\s{2,}/);
      expect(key, key).not.toMatch(/[:*]$/);
    }
  });

  /** Every field the parser can fill has a heading to print in a message. */
  it("names every field for a person", () => {
    for (const field of Object.values(STUDENT_LEAD_COLUMNS)) {
      expect(STUDENT_LEAD_HEADINGS[field], field).toBeTruthy();
    }
  });

  it("accepts the spellings a hand-typed sheet actually uses", () => {
    const found = findStudentLeadHeader([
      ["Name", "Phone", "Email", "Course", "Status", "Sub-Status", "Follow Up Date", "Notes"],
      ["Asha", "9876543210", "", "", "Counselling Pending", "", "2026-12-20", ""],
    ]);
    expect(found).not.toBeNull();
    expect([...(found?.columns.values() ?? [])]).toEqual([
      "student_name",
      "mobile",
      "email",
      "program",
      "status",
      "sub_status",
      "follow_up_date",
      "remarks",
    ]);
  });

  /**
   * `normaliseHeader()` is REUSED from validation/lead.ts rather than copied,
   * and this is what that buys: a header carrying U+00A0 instead of a space,
   * which is what a heading pasted out of a web table contains and is
   * invisible in every editor.
   */
  it("matches a heading carrying non-breaking spaces and a trailing colon", () => {
    const found = findStudentLeadHeader([
      ["Student Name", "Status:"],
      ["Asha", "Counselling Pending"],
    ]);
    expect([...(found?.columns.values() ?? [])]).toEqual([
      "student_name",
      "status",
    ]);
  });

  /** First wins per FIELD, so a sheet with two spellings takes the leftmost. */
  it("takes the leftmost of two spellings of one field", () => {
    const found = findStudentLeadHeader([["Mobile", "Student Name", "Phone"]]);
    expect(found?.columns.get(0)).toBe("mobile");
    expect(found?.columns.get(2)).toBeUndefined();
  });

  /**
   * ⚠ STATUS IS NOT REQUIRED, which looks wrong and is not. A sheet without
   * it is importable and every row is refused per row with a named reason —
   * strictly more useful than one message about a missing column, because it
   * is the same information plus the rows.
   */
  it("requires the name column and nothing else", () => {
    expect([...STUDENT_LEAD_REQUIRED_COLUMNS]).toEqual(["student_name"]);
  });
});

describe("finding the sheet in a workbook", () => {
  /**
   * The whole reason `readSheetGrid()` takes a predicate. The leads importer's
   * own fixture puts a pivot first; this one puts a summary tab first, and the
   * student sheet must still be the one chosen.
   */
  it("picks the student sheet past a summary tab, by its headings", () => {
    const bytes = workbookOf([
      {
        name: "Summary",
        rows: [["Count of Status", "Total"], ["Open", "12"]],
        path: "worksheets/sheet1.xml",
      },
      {
        name: "Data",
        rows: [HEADER, GOOD],
        path: "worksheets/sheet2.xml",
      },
    ]);

    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    expect(grid[0]?.[0]).toBe("Student Name");
    expect(grid[1]?.[0]).toBe("Asha Mehta");
  });

  /**
   * ⚠ AND IT THROWS RATHER THAN FALLING BACK TO THE FIRST TAB, which is the
   * worst outcome available: a summary's row labels imported as people.
   */
  it("refuses a workbook with no student sheet, and names the tabs", () => {
    const bytes = workbookOf([
      {
        name: "Pivot",
        rows: [["Count of Status"], ["Open"]],
        path: "worksheets/sheet1.xml",
      },
    ]);

    expect(() =>
      readSheetGrid(bytes, sheetIsStudentLeadSheet, noStudentLeadSheetMessage),
    ).toThrow(XlsxReadError);

    try {
      readSheetGrid(bytes, sheetIsStudentLeadSheet, noStudentLeadSheetMessage);
    } catch (error) {
      expect((error as Error).message).toContain("Pivot");
      expect((error as Error).message).toContain("Student Name");
    }
  });

  /**
   * A NAME ALONE IS NOT ENOUGH to identify the sheet — "Name" is a column in
   * almost anything, including a pivot's row labels.
   */
  it("does not claim a sheet that only has a Name column", () => {
    expect(sheetIsStudentLeadSheet([["Name"], ["Asha"]])).toBe(false);
    expect(sheetIsStudentLeadSheet([["Name", "Status"], ["Asha", "x"]])).toBe(true);
    expect(sheetIsStudentLeadSheet([["Name", "Phone"], ["Asha", "x"]])).toBe(true);
  });

  /**
   * A row carrying the identifying columns beats an earlier one that merely
   * has something recognisable — `findLeadHeader()`'s rule, closing the same
   * shadowing hole.
   */
  it("prefers the real header over a title line that says Name", () => {
    // `findStudentLeadHeader()` takes a GRID of strings — the shape
    // `readSheetGrid()` returns, where a missing cell is "" rather than null.
    // The null-cell fixtures above are for `workbookOf()`, which writes the
    // .xlsx; this function is past that.
    const found = findStudentLeadHeader([
      ["Name of report", "", ""],
      ["Student Name", "Status", "Follow-up Date"],
    ]);
    expect(found?.index).toBe(1);
  });

  it("reads the header past blank rows above it", () => {
    const bytes = workbookOf([
      {
        name: "Data",
        rows: [[null], [null], HEADER, GOOD],
        path: "worksheets/sheet1.xml",
      },
    ]);
    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    const parsed = parseStudentLeadSheet(grid, catalogue);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.rows).toHaveLength(1);
  });
});

describe("parseSheetDate", () => {
  it("reads the ISO the template prints", () => {
    expect(parseSheetDate("2026-12-20")).toBe("2026-12-20");
  });

  /**
   * ⚠ THE EXCEL SERIAL, WHICH `xlsx-read.ts` DELIBERATELY DOES NOT DECODE —
   * its header says date serials are "exactly the complexity a real library is
   * for" and that the leads import has no date column. This one does, so the
   * number arrives and has to be read.
   *
   * 46011 is 2025-12-20 under the 1899-12-30 anchor, which is the one that
   * absorbs both Excel's off-by-one and its phantom 1900 leap day.
   */
  it("decodes a 1900-epoch serial, leap-year bug and all", () => {
    expect(parseSheetDate("46011")).toBe("2025-12-20");
    // 2026-12-20, a year later.
    expect(parseSheetDate("46376")).toBe("2026-12-20");
    // A date with a time floors to the day — all this column stores.
    expect(parseSheetDate("46376.75")).toBe("2026-12-20");
  });

  /**
   * ⚠ D/M/Y IS READ AND M/D/Y IS NOT GUESSED. 07/12/2026 is valid under both,
   * so guessing would silently file a lead five months out. Indian users write
   * D/M/Y; anything that does not parse that way is refused and the row says
   * which column to fix.
   */
  it("reads D/M/Y and never guesses M/D/Y", () => {
    expect(parseSheetDate("20/12/2026")).toBe("2026-12-20");
    expect(parseSheetDate("7/12/2026")).toBe("2026-12-07");
    // 13 is not a month, so under D/M/Y this is simply invalid — it is NOT
    // silently re-read as 12 January.
    expect(parseSheetDate("12/13/2026")).toBeNull();
  });

  it("refuses a date that does not exist, and one out of range", () => {
    // Would roll forward into March if built as a bare string.
    expect(parseSheetDate("2026-02-31")).toBeNull();
    expect(parseSheetDate("1899-12-31")).toBeNull();
    expect(parseSheetDate("2200-01-01")).toBeNull();
    expect(parseSheetDate("not a date")).toBeNull();
    expect(parseSheetDate("")).toBeNull();
    expect(parseSheetDate("0")).toBeNull();
  });
});

describe("classifying a row", () => {
  it("accepts a complete, correct row", () => {
    const parsed = parse([HEADER, GOOD]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.counts).toEqual({ valid: 1, duplicate: 0, invalid: 0 });
    expect(parsed.rows[0]?.verdict).toBe("valid");
    expect(parsed.rows[0]?.follow_up_date).toBe("2026-12-20");
  });

  it("refuses a row with no name, and says so", () => {
    const parsed = parse([HEADER, ["", "", "", "", "Not Interested", "", "", ""]]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows[0]?.verdict).toBe("invalid");
    expect(parsed.rows[0]?.reason).toContain("Student Name is required");
  });

  it("refuses a malformed mobile and email, and accepts absent ones", () => {
    const bad = parse([
      HEADER,
      ["Asha", "98765", "not-an-email", "", "Not Interested", "", "", ""],
    ]);
    if (!bad.ok) throw new Error("expected a parse");
    expect(bad.rows[0]?.verdict).toBe("invalid");
    expect(bad.rows[0]?.reason).toContain("ten digits");
    expect(bad.rows[0]?.reason).toContain("email address");

    const fine = parse([HEADER, ["Asha", "", "", "", "Not Interested", "", "", ""]]);
    if (!fine.ok) throw new Error("expected a parse");
    expect(fine.rows[0]?.verdict).toBe("valid");
  });

  /**
   * Names are resolved against the ACTIVE catalogue by the same
   * `lower(btrim(...))` fold the RPC uses — so the preview cannot promise a
   * match the server then refuses.
   */
  it("matches a status and programme case- and padding-insensitively", () => {
    const parsed = parse([
      HEADER,
      [
        "Asha",
        "",
        "",
        "  b.tech COMPUTER science ",
        " counselling PENDING ",
        "",
        "2026-12-20",
        "",
      ],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("valid");
  });

  it("refuses an unknown programme, status and sub-status by name", () => {
    const parsed = parse([
      HEADER,
      ["Asha", "", "", "BBA", "Counselling Pending", "", "2026-12-20", ""],
      ["Bina", "", "", "", "Thinking about it", "", "", ""],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.reason).toContain("“BBA” is not on the list");
    expect(parsed.rows[1]?.reason).toContain("“Thinking about it” is not on the list");
  });

  /** FO047's browser half: the pair, not either field alone. */
  it("refuses a sub-status belonging to another status", () => {
    const parsed = parse([
      HEADER,
      [
        "Asha",
        "",
        "",
        "",
        "Counselling Pending",
        "Financial Issue",
        "2026-12-20",
        "",
      ],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("invalid");
    expect(parsed.rows[0]?.reason).toContain("does not belong to status");
  });

  /** FO048's browser half, and only asked once the status has resolved. */
  it("requires a date on an open status and not on a closed one", () => {
    const missing = parse([
      HEADER,
      ["Asha", "", "", "", "Counselling Pending", "", "", ""],
    ]);
    if (!missing.ok) throw new Error("expected a parse");
    expect(missing.rows[0]?.verdict).toBe("invalid");
    expect(missing.rows[0]?.reason).toContain("Follow-up Date is needed");

    const closed = parse([
      HEADER,
      ["Bina", "", "", "", "Not Interested", "", "", ""],
    ]);
    if (!closed.ok) throw new Error("expected a parse");
    expect(closed.rows[0]?.verdict).toBe("valid");
  });

  it("does not ask for a date against a status that does not exist", () => {
    const parsed = parse([HEADER, ["Asha", "", "", "", "Nonsense", "", "", ""]]);
    if (!parsed.ok) throw new Error("expected a parse");
    // One mistake, one reason. "A date is needed" against a status nobody has
    // heard of would be a second error about the same thing.
    expect(parsed.rows[0]?.reason).not.toContain("Follow-up Date is needed");
  });

  it("normalises a serial date into the row it hands on", () => {
    const parsed = parse([
      HEADER,
      ["Asha", "", "", "", "Counselling Pending", "", "46376", ""],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("valid");
    // What the preview shows is what goes up.
    expect(parsed.rows[0]?.follow_up_date).toBe("2026-12-20");
  });

  it("skips wholly blank rows and counts them", () => {
    const parsed = parse([HEADER, GOOD, ["", "", "", "", "", "", "", ""], GOOD]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.skipped).toBe(1);
    expect(parsed.rows).toHaveLength(2);
    // Numbered from the first row UNDER the header, so "row 2" is findable.
    expect(parsed.rows.map((r) => r.rowNumber)).toEqual([1, 2]);
  });

  it("refuses a sheet with a header and no data", () => {
    const parsed = parse([HEADER]);
    expect(parsed.ok).toBe(false);
  });

  it("refuses a sheet with no recognisable header at all", () => {
    const parsed = parse([["Total", "Count"], ["12", "4"]]);
    expect(parsed.ok).toBe(false);
  });
});

describe("duplicate detection", () => {
  /**
   * ⚠ A WARNING, NEVER AN AUTOMATIC EXCLUSION. Two students can share a name
   * and a blank mobile; `student_leads` has no unique key on either, on
   * purpose. The rep is the one who knows.
   */
  it("flags a row matching an existing lead, and keeps it importable", () => {
    const parsed = parse([HEADER, GOOD], [
      { name: "asha mehta", mobile: "9876543210" },
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("duplicate");
    expect(parsed.counts).toEqual({ valid: 0, duplicate: 1, invalid: 0 });

    // Included when the rep says so, excluded when they do not. Never dropped
    // by the parser.
    expect(importPayload(parsed.rows, true)).toHaveLength(1);
    expect(importPayload(parsed.rows, false)).toHaveLength(0);
  });

  /**
   * ⚠ IT LOOKS WITHIN THE FILE TOO, which is the half people forget and the
   * commoner mistake: a sheet pasted together from two sources has the same
   * student twice and nothing in the database can catch it, because neither
   * row exists yet.
   */
  it("flags the SECOND of two identical rows in one file", () => {
    const parsed = parse([HEADER, GOOD, GOOD]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("valid");
    expect(parsed.rows[1]?.verdict).toBe("duplicate");
  });

  it("matches on name AND mobile, so a namesake with another number is not one", () => {
    const parsed = parse([HEADER, GOOD], [
      { name: "asha mehta", mobile: "9000000000" },
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("valid");
  });

  /** An INVALID row is never also a duplicate: one verdict, the actionable one. */
  it("reports a broken row as invalid rather than as a duplicate", () => {
    const parsed = parse(
      [HEADER, ["Asha Mehta", "9876543210", "", "", "Nonsense", "", "", ""]],
      [{ name: "asha mehta", mobile: "9876543210" }],
    );
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("invalid");
  });
});

describe("the payload posted to the server", () => {
  it("sends only the chosen rows, never the invalid ones", () => {
    const parsed = parse(
      [
        HEADER,
        GOOD,
        ["Bina", "", "", "", "Nonsense", "", "", ""],
        ["Chandni", "", "", "", "Not Interested", "", "", ""],
      ],
      [{ name: "asha mehta", mobile: "9876543210" }],
    );
    if (!parsed.ok) throw new Error("expected a parse");

    const withDupes = importPayload(parsed.rows, true);
    expect(withDupes.map((r) => r.student_name)).toEqual(["Asha Mehta", "Chandni"]);
    expect(withDupes[0]?.is_duplicate).toBe("true");
    expect(withDupes[1]?.is_duplicate).toBe("false");

    expect(importPayload(parsed.rows, false).map((r) => r.student_name)).toEqual([
      "Chandni",
    ]);
  });

  /**
   * Every field crosses as text, because the RPC reads the whole row with
   * `->>`. `is_duplicate` is the string "true"/"false" for that reason.
   */
  it("sends is_duplicate as a string", () => {
    const parsed = parse([HEADER, GOOD]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(typeof importPayload(parsed.rows, true)[0]?.is_duplicate).toBe("string");
  });
});

describe("the workbooks this feature hands out", () => {
  /**
   * ⚠ THE TEMPLATE MUST BE IMPORTABLE BY ITS OWN IMPORTER, which is the one
   * property worth proving and the one most easily broken by renaming a
   * heading. It is round-tripped: built, read back through `readSheetGrid()`
   * with this importer's own sheet test, and parsed.
   */
  it("produces a template its own parser accepts", () => {
    const bytes = buildStudentLeadTemplate(catalogue);
    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    const parsed = parseStudentLeadSheet(grid, catalogue);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // The example row is valid, and every "# ..." note is a row with a name
    // and no status — refused, reported, and never imported. Documented in
    // `buildStudentLeadTemplate()`'s header rather than hidden.
    expect(parsed.rows[0]?.verdict).toBe("valid");
    expect(parsed.rows[0]?.student_name).toBe("Asha Mehta");
    expect(parsed.rows.slice(1).every((row) => row.verdict === "invalid")).toBe(true);
  });

  /**
   * The example row is built from the READER'S OWN catalogue, not a literal —
   * a template printing a status this installation does not have would be a
   * file that fails on its own example.
   */
  it("builds its example from the live catalogue", () => {
    const bytes = buildStudentLeadTemplate(catalogue);
    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    expect(grid[1]).toContain("Counselling Pending");
    expect(grid[1]).toContain("B.Tech Computer Science");
  });

  it("survives a catalogue with no open status and no programmes", () => {
    const bare: StudentLeadCatalogue = {
      statuses: [{ id: CLOSED, name: "Not Interested", category: "closed" }],
      subStatuses: [],
      programs: [],
    };
    expect(() => buildStudentLeadTemplate(bare)).not.toThrow();
  });

  /**
   * ⚠ THE ERROR REPORT IS THE TEMPLATE'S SHAPE PLUS TWO COLUMNS, which is the
   * property that makes it a tool rather than a receipt: a rep fixes the
   * Reason, deletes Row and Reason, and re-uploads the same file.
   */
  it("writes an error report in the template's column order", () => {
    const parsed = parse([HEADER, ["Asha", "", "", "", "Nonsense", "", "", ""]]);
    if (!parsed.ok) throw new Error("expected a parse");

    const bytes = buildStudentLeadErrorReport(parsed.rows);
    // Read back with the student sheet test: the report carries the same
    // headings, so its own importer recognises it.
    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    expect(grid[0]?.[0]).toBe("Row");
    expect(grid[0]?.[1]).toBe("Student Name");
    expect(grid[0]?.[grid[0].length - 1]).toBe("Reason");
    expect(grid[1]?.[grid[1].length - 1]).toContain("not on the list");
  });
});
