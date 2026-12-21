import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";

import {
  STUDENT_LEAD_COLUMNS,
  STUDENT_LEAD_EXTRA_COLUMNS,
  STUDENT_LEAD_HEADINGS,
  STUDENT_LEAD_REQUIRED_COLUMNS,
  defaultStudentStatus,
  findStudentLeadHeader,
  importPayload,
  matchProgram,
  noStudentLeadSheetMessage,
  normaliseEmail,
  normaliseMobile,
  parseSheetDate,
  parseStudentLeadSheet,
  sheetIsStudentLeadSheet,
  type StudentImportRow,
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

const NEW = "00000000-0000-4000-8000-000000000000";
const OPEN = "11111111-1111-4111-8111-111111111111";
const CLOSED = "22222222-2222-4222-8222-222222222222";
const SUB_OF_OPEN = "33333333-3333-4333-8333-333333333333";
const SUB_OF_CLOSED = "44444444-4444-4444-8444-444444444444";
const PROGRAM = "55555555-5555-4555-8555-555555555555";
const PROGRAM_2 = "66666666-6666-4666-8666-666666666666";
const PROGRAM_3 = "77777777-7777-4777-8777-777777777777";

/**
 * ⚠ THE FIRST OPEN STATUS IS THE FALLBACK, AND IT IS FIRST HERE ON PURPOSE.
 * `listStudentLeadCatalogue()` returns active statuses ordered by `sort_order`
 * then name, and `defaultStudentStatus()` takes the first OPEN one — never a
 * row matched by the name "New Lead", because 0087's header is explicit that an
 * admin may rename every seeded row. So the fixture is ordered as the real
 * query would return it, and the test that the fallback moves when the ORDER
 * moves is below.
 */
const catalogue: StudentLeadCatalogue = {
  statuses: [
    { id: NEW, name: "New Lead", category: "open" },
    { id: OPEN, name: "Counselling Pending", category: "open" },
    { id: CLOSED, name: "Not Interested", category: "closed" },
  ],
  subStatuses: [
    { id: SUB_OF_OPEN, statusId: OPEN, name: "Fees Discussion Pending" },
    { id: SUB_OF_CLOSED, statusId: CLOSED, name: "Financial Issue" },
  ],
  programs: [
    { id: PROGRAM, name: "B.Tech Computer Science" },
    { id: PROGRAM_2, name: "B.Tech Civil Engineering" },
    { id: PROGRAM_3, name: "BBA (Aviation)" },
  ],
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
  existing: { mobile: string | null; email: string | null }[] = [],
) => parseStudentLeadSheet(rows.map((r) => r.map((c) => c ?? "")), catalogue, existing);

/** The one row of a single-row parse, or a thrown test failure. */
function only(result: ReturnType<typeof parse>): StudentImportRow {
  if (!result.ok) throw new Error(`expected a parse, got: ${result.error}`);
  const row = result.rows[0];
  if (!row) throw new Error("expected one row");
  return row;
}

/* ------------------------------------------------------------------ */

describe("the heading alias map", () => {
  /**
   * ⚠ KEYS MUST BE PRE-NORMALISED, because `headerColumnsIn()` looks a cell up
   * by `normaliseHeader(raw)` — lower case, collapsed whitespace, no trailing
   * colon. A key with a capital in it could never match and the column would
   * be silently unrecognised, which is the kind of bug that looks like "the
   * importer ignored my Mobile column".
   */
  it("holds only normalised keys, in both tables", () => {
    for (const key of [
      ...Object.keys(STUDENT_LEAD_COLUMNS),
      ...Object.keys(STUDENT_LEAD_EXTRA_COLUMNS),
    ]) {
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

  /**
   * ⚠ THE TWO TABLES MUST BE DISJOINT. A heading in both would be ambiguous
   * between filling a field and being kept beside it — `headerColumnsIn()`
   * resolves it in the field's favour, so the entry in the extras table would
   * be dead code nobody could see was dead.
   */
  it("never lists one heading as both a field and an extra", () => {
    for (const key of Object.keys(STUDENT_LEAD_EXTRA_COLUMNS)) {
      expect(
        (STUDENT_LEAD_COLUMNS as Record<string, string>)[key],
        key,
      ).toBeUndefined();
    }
  });

  /** The client's section 3, spelling by spelling. */
  it("accepts every alias the brief names", () => {
    const found = findStudentLeadHeader([
      [
        "Full Name",
        "Contact Number",
        "Email Address",
        "Course",
        "Lead Status",
        "Sub Stage",
        "Follow-up Date",
        "Notes",
      ],
    ]);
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

  it("accepts the spellings a hand-typed sheet actually uses", () => {
    const found = findStudentLeadHeader([
      ["Name", "Phone", "Email", "Programme", "Status", "Sub-Status", "Follow Up Date", "Remark"],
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
      ["Student Name", "Status:"],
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
   * ⚠ THE NAME IS THE ONLY COLUMN-LEVEL REQUIREMENT, and after the relaxation
   * that is the whole of it. Status was never on this list; what has gone is
   * the per-ROW refusal that made its absence fatal anyway.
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
   * almost anything, including a pivot's row labels. An EMAIL is now one of the
   * four that qualify, so a file carrying names and addresses and nothing else
   * is a sheet rather than a mystery.
   */
  it("does not claim a sheet that only has a Name column", () => {
    expect(sheetIsStudentLeadSheet([["Name"], ["Asha"]])).toBe(false);
    expect(sheetIsStudentLeadSheet([["Name", "Status"], ["Asha", "x"]])).toBe(true);
    expect(sheetIsStudentLeadSheet([["Name", "Phone"], ["Asha", "x"]])).toBe(true);
    expect(sheetIsStudentLeadSheet([["Name", "Email"], ["Asha", "x"]])).toBe(true);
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
   * D/M/Y; anything that does not parse that way is dropped and flagged.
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

/* ------------------------------------------------------------------ */
/* Contact details                                                     */
/* ------------------------------------------------------------------ */

describe("normalising a contact", () => {
  /**
   * ⚠ THE COLUMN IS `^[0-9]{10}$` AND A REAL FILE IS NOT. Refusing these was
   * the second commonest reason a row did not import, and every one of them is
   * the same phone number written by somebody who was not thinking about a
   * regex.
   */
  it("cleans the shapes a real sheet carries", () => {
    expect(normaliseMobile("9876543210")).toBe("9876543210");
    expect(normaliseMobile(" 98765 43210 ")).toBe("9876543210");
    expect(normaliseMobile("+91-9876543210")).toBe("9876543210");
    expect(normaliseMobile("91 9876543210")).toBe("9876543210");
    expect(normaliseMobile("09876543210")).toBe("9876543210");
    expect(normaliseMobile("(0)98765-43210")).toBe("9876543210");
    expect(normaliseMobile("+91 (987) 654-3210")).toBe("9876543210");
  });

  /**
   * ⚠ A TRAILING ".0" GOES FIRST. A numeric cell can arrive as "9876543210.0",
   * and stripping punctuation before that leaves eleven digits with a nonsense
   * one on the end — which would then be read as a trunk-zero number and
   * silently lose a digit.
   */
  it("survives a cell Excel decided was a number", () => {
    expect(normaliseMobile("9876543210.0")).toBe("9876543210");
    expect(normaliseMobile("9876543210.00")).toBe("9876543210");
  });

  /** Two numbers in one cell: the first usable one, not their concatenation. */
  it("takes the first usable number from a cell holding two", () => {
    expect(normaliseMobile("9876543210 / 9000000000")).toBe("9876543210");
    expect(normaliseMobile("na, 9000000000")).toBe("9000000000");
  });

  it("gives up rather than guessing", () => {
    expect(normaliseMobile("")).toBeNull();
    expect(normaliseMobile("98765")).toBeNull();
    expect(normaliseMobile("not a number")).toBeNull();
    // Fifteen digits is not a phone number with something in front of it.
    expect(normaliseMobile("123456789012345")).toBeNull();
  });

  it("reads an address out of the shapes a sheet carries", () => {
    expect(normaliseEmail("asha@example.com")).toBe("asha@example.com");
    expect(normaliseEmail("  asha@example.com ")).toBe("asha@example.com");
    expect(normaliseEmail("Asha <asha@example.com>")).toBe("asha@example.com");
    expect(normaliseEmail("mailto:asha@example.com")).toBe("asha@example.com");
    // One student, two addresses; the lead holds one.
    expect(normaliseEmail("asha@example.com, parent@example.com")).toBe(
      "asha@example.com",
    );
  });

  /**
   * ⚠ NOTHING IS LOWER-CASED. The local part of an address is case-sensitive
   * by the standard even though almost nobody treats it so, and this module
   * has no business deciding that on a rep's behalf.
   */
  it("does not rewrite the case of an address", () => {
    expect(normaliseEmail("Asha.Mehta@Example.com")).toBe("Asha.Mehta@Example.com");
  });

  it("gives up on something that is not an address", () => {
    expect(normaliseEmail("")).toBeNull();
    expect(normaliseEmail("not-an-email")).toBeNull();
    expect(normaliseEmail("asha@example")).toBeNull();
    expect(normaliseEmail("n/a")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Matching a programme                                                */
/* ------------------------------------------------------------------ */

describe("matching a programme", () => {
  it("matches the catalogue's own spelling exactly", () => {
    expect(matchProgram(catalogue, "B.Tech Computer Science")).toEqual({
      kind: "exact",
      name: "B.Tech Computer Science",
    });
    // Case and padding fold, which is the comparison the RPC makes.
    expect(matchProgram(catalogue, "  b.tech COMPUTER science ").kind).toBe(
      "exact",
    );
  });

  /** Punctuation and spacing stop mattering once both sides are slugged. */
  it("matches past punctuation and spacing", () => {
    expect(matchProgram(catalogue, "BTech Computer Science").name).toBe(
      "B.Tech Computer Science",
    );
    expect(matchProgram(catalogue, "bba aviation").name).toBe("BBA (Aviation)");
  });

  /**
   * ⚠ CONTAINMENT ONLY WHEN IT IS UNIQUE, and this is the pair that proves it.
   * "Computer Science" picks out one programme; "B.Tech" is the prefix of two,
   * so it has no answer at all rather than the first one.
   */
  it("matches a unique containment and refuses an ambiguous one", () => {
    expect(matchProgram(catalogue, "Computer Science")).toEqual({
      kind: "approximate",
      name: "B.Tech Computer Science",
    });
    expect(matchProgram(catalogue, "B.Tech")).toEqual({
      kind: "none",
      name: null,
    });
  });

  /**
   * ⚠ A WRONG MATCH IS WORSE THAN NO MATCH. "Not Assigned" is a visible gap a
   * rep fixes in ten seconds; a lead quietly filed under the wrong programme is
   * a reporting error nobody ever notices. So a genuinely different programme
   * does not match at any distance.
   */
  it("never matches a different programme", () => {
    expect(matchProgram(catalogue, "M.Sc Physics").kind).toBe("none");
    expect(matchProgram(catalogue, "MBA").kind).toBe("none");
    expect(matchProgram(catalogue, "").kind).toBe("none");
  });

  it("reports an approximate match as approximate", () => {
    const match = matchProgram(catalogue, "B Tech Computer Sciences");
    expect(match.name).toBe("B.Tech Computer Science");
    expect(match.kind).toBe("approximate");
  });
});

/* ------------------------------------------------------------------ */
/* The fallback status                                                 */
/* ------------------------------------------------------------------ */

describe("the status a row with no status is filed at", () => {
  /**
   * ⚠ BY POSITION, NEVER BY NAME. 0087's header: "nothing in the application
   * matches any of them by name", because an admin may rename every seeded row
   * from Settings. The first ACTIVE OPEN status in their own sort order is the
   * pipeline's entry point by construction.
   */
  it("is the first open status in the admin's order", () => {
    expect(defaultStudentStatus(catalogue)?.name).toBe("New Lead");
  });

  it("follows the order rather than the name", () => {
    const reordered: StudentLeadCatalogue = {
      ...catalogue,
      statuses: [
        { id: OPEN, name: "Counselling Pending", category: "open" },
        { id: NEW, name: "New Lead", category: "open" },
      ],
    };
    expect(defaultStudentStatus(reordered)?.name).toBe("Counselling Pending");
  });

  /** A closed-only catalogue still has to put a row somewhere. */
  it("falls back to the first status when none is open", () => {
    const closedOnly: StudentLeadCatalogue = {
      ...catalogue,
      statuses: [{ id: CLOSED, name: "Not Interested", category: "closed" }],
    };
    expect(defaultStudentStatus(closedOnly)?.name).toBe("Not Interested");
  });

  it("has no answer for an empty catalogue", () => {
    expect(
      defaultStudentStatus({ statuses: [], subStatuses: [], programs: [] }),
    ).toBeNull();
  });

  /**
   * ⚠ AND THE PARSE REFUSES THE FILE RATHER THAN EVERY ROW IN IT. With no
   * statuses there is nowhere for ANY row to go, and reporting that fifty times
   * as "that row could not be saved" would bury the one thing an admin has to
   * do about it.
   */
  it("refuses the whole file when no status is configured", () => {
    const parsed = parseStudentLeadSheet(
      [HEADER, GOOD],
      { statuses: [], subStatuses: [], programs: [] },
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain("No lead statuses");
  });
});

/* ------------------------------------------------------------------ */
/* Classifying a row                                                   */
/* ------------------------------------------------------------------ */

describe("the only two hard requirements", () => {
  /** The client's section 2, both halves. */
  it("imports a name with a mobile and nothing else", () => {
    const row = only(parse([HEADER, ["Asha", "9876543210", "", "", "", "", "", ""]]));
    expect(row.verdict).toBe("valid");
    expect(row.reason).toBe("");
  });

  it("imports a name with an email and nothing else", () => {
    const row = only(
      parse([HEADER, ["Asha", "", "asha@example.com", "", "", "", "", ""]]),
    );
    expect(row.verdict).toBe("valid");
  });

  it("refuses a row with neither a mobile nor an email", () => {
    const row = only(parse([HEADER, ["Asha", "", "", "BBA", "", "", "", "Keen"]]));
    expect(row.verdict).toBe("invalid");
    expect(row.reason).toContain("mobile number or an email address");
  });

  it("refuses a row with no name", () => {
    const row = only(
      parse([HEADER, ["", "9876543210", "", "", "Not Interested", "", "", ""]]),
    );
    expect(row.verdict).toBe("invalid");
    expect(row.reason).toContain("Student Name is required");
  });

  /** The column is 160; truncating a person's name is not a cleaning op. */
  it("refuses a name longer than the column", () => {
    const row = only(
      parse([HEADER, ["A".repeat(161), "9876543210", "", "", "", "", "", ""]]),
    );
    expect(row.verdict).toBe("invalid");
    expect(row.reason).toContain("longer than 160");
  });
});

describe("what used to refuse a row and no longer does", () => {
  /**
   * ⚠ THESE FOUR ARE THE CLIENT'S FILE. Fifty rows, no Status column, no
   * Follow-up Date column, programmes spelled their way — and under the old
   * rules each of these was a refusal, which is how "50 rows detected, 0
   * imported" happened.
   */
  it("imports a row with no status, and names where it went", () => {
    const row = only(
      parse([HEADER, ["Asha", "9876543210", "", "", "", "", "", ""]]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.status).toBeNull();
    expect(row.status_name).toBe("New Lead");
    expect(row.flags).toContain("status_defaulted");
  });

  it("imports a row whose status is not one of ours, and preserves it", () => {
    const row = only(
      parse([HEADER, ["Asha", "9876543210", "", "", "Hot Lead", "", "", ""]]),
    );
    expect(row.verdict).toBe("valid");
    // The raw text travels so the RPC can store it in unmapped_status.
    expect(row.status).toBe("Hot Lead");
    expect(row.status_name).toBe("New Lead");
    expect(row.flags).toContain("status_unmatched");
  });

  it("imports a row whose programme is not on the list, and preserves it", () => {
    const row = only(
      parse([HEADER, ["Asha", "9876543210", "", "BBA Aeronautics", "", "", "", ""]]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.program).toBe("BBA Aeronautics");
    expect(row.program_name).toBeNull();
    expect(row.flags).toContain("program_unmatched");
  });

  /**
   * ⚠ FO048 IS SATISFIED, NOT BYPASSED. The database still demands a follow-up
   * date on an open status; the IMPORT stops demanding one from the file, and
   * `bulk_insert_student_leads()` fills it from `app_today()`. All the parser
   * does is flag the rows that will be affected, so the summary can say so.
   */
  it("imports an open status with no follow-up date, and flags it", () => {
    const row = only(
      parse([
        HEADER,
        ["Asha", "9876543210", "", "", "Counselling Pending", "", "", ""],
      ]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.follow_up_date).toBeNull();
    expect(row.flags).toContain("follow_up_defaulted");
  });

  /** A closed status owes nothing, so nothing is flagged. */
  it("does not flag a closed status with no date", () => {
    const row = only(
      parse([HEADER, ["Asha", "9876543210", "", "", "Not Interested", "", "", ""]]),
    );
    expect(row.flags).not.toContain("follow_up_defaulted");
  });

  it("imports a sub status under the wrong parent, dropping it", () => {
    const row = only(
      parse([
        HEADER,
        [
          "Asha",
          "9876543210",
          "",
          "",
          "Counselling Pending",
          "Financial Issue",
          "2026-12-20",
          "",
        ],
      ]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.sub_status_name).toBeNull();
    expect(row.flags).toContain("sub_status_dropped");
    // Kept where the rep can see it rather than thrown away.
    expect(row.extra_fields["Sub Status (as in the file)"]).toBe("Financial Issue");
  });

  it("imports a mobile it cannot read, keeping the text", () => {
    const row = only(
      parse([HEADER, ["Asha", "98765", "asha@example.com", "", "", "", "", ""]]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.mobile).toBeNull();
    expect(row.flags).toContain("mobile_unreadable");
    expect(row.extra_fields["Mobile Number (as in the file)"]).toBe("98765");
  });

  it("imports a follow-up date it cannot read, keeping the text", () => {
    const row = only(
      parse([
        HEADER,
        ["Asha", "9876543210", "", "", "Not Interested", "", "next week", ""],
      ]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.follow_up_date).toBeNull();
    expect(row.flags).toContain("follow_up_unreadable");
    expect(row.extra_fields["Follow-up Date (as in the file)"]).toBe("next week");
  });

  /**
   * ⚠ AND THE WHOLE FILE, END TO END. A fifty-row sheet shaped like the
   * client's — no Status column at all, programmes spelled their way, no
   * Follow-up Date — imports fifty.
   */
  it("imports the client's shape: fifty rows, no status column, no dates", () => {
    const header = ["Full Name", "Contact Number", "Email ID", "Course"];
    const rows = Array.from({ length: 50 }, (_, i) => [
      `Student ${i + 1}`,
      `98765${String(43210 + i).padStart(5, "0")}`,
      `student${i + 1}@example.com`,
      // A mix: matched exactly, matched approximately, and not at all.
      i % 3 === 0 ? "B.Tech Computer Science" : i % 3 === 1 ? "BTech Civil" : "BBA Aeronautics",
    ]);

    const parsed = parse([header, ...rows]);
    if (!parsed.ok) throw new Error(`expected a parse, got: ${parsed.error}`);

    expect(parsed.rows).toHaveLength(50);
    expect(parsed.counts).toEqual({ valid: 50, duplicate: 0, invalid: 0 });
    expect(importPayload(parsed.rows, true)).toHaveLength(50);

    // Every row went to the pipeline's entry status, and every one of them
    // will be given a follow-up for today.
    expect(parsed.flagCounts.status_defaulted).toBe(50);
    expect(parsed.flagCounts.follow_up_defaulted).toBe(50);
    expect(parsed.defaultStatusName).toBe("New Lead");

    // 17 exact, 17 approximate ("BTech Civil" -> B.Tech Civil Engineering),
    // 16 kept as written.
    expect(parsed.flagCounts.program_unmatched).toBe(16);
    expect(parsed.flagCounts.program_approximate).toBe(17);
  });
});

describe("rows that still behave exactly as they did", () => {
  it("accepts a complete, correct row", () => {
    const parsed = parse([HEADER, GOOD]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.counts).toEqual({ valid: 1, duplicate: 0, invalid: 0 });
    expect(parsed.rows[0]?.follow_up_date).toBe("2026-12-20");
    expect(parsed.rows[0]?.sub_status_name).toBe("Fees Discussion Pending");
    // A clean row adjusts nothing, so the summary has nothing to say about it.
    expect(parsed.rows[0]?.flags).toEqual([]);
  });

  it("matches a status and programme case- and padding-insensitively", () => {
    const row = only(
      parse([
        HEADER,
        [
          "Asha",
          "9876543210",
          "",
          "  b.tech COMPUTER science ",
          " counselling PENDING ",
          "",
          "2026-12-20",
          "",
        ],
      ]),
    );
    expect(row.verdict).toBe("valid");
    expect(row.program_name).toBe("B.Tech Computer Science");
    expect(row.status_name).toBe("Counselling Pending");
  });

  it("normalises a serial date into the row it hands on", () => {
    const row = only(
      parse([
        HEADER,
        ["Asha", "9876543210", "", "", "Counselling Pending", "", "46376", ""],
      ]),
    );
    expect(row.verdict).toBe("valid");
    // What the preview shows is what goes up.
    expect(row.follow_up_date).toBe("2026-12-20");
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
    expect(parse([HEADER]).ok).toBe(false);
  });

  it("refuses a sheet with no recognisable header at all", () => {
    expect(parse([["Total", "Count"], ["12", "4"]]).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Extra columns                                                       */
/* ------------------------------------------------------------------ */

describe("preserving the columns we have no field for", () => {
  const EXTRA_HEADER = [
    "Student Name",
    "Mobile",
    "Institute Name",
    "City",
    "Pin Code",
    "Parent Mobile",
    "Lead Source",
    "Hostel Required",
  ];
  const EXTRA_ROW = [
    "Asha Mehta",
    "9876543210",
    "St Xavier's",
    "Kolkata",
    "700016",
    "9000000000",
    "Walk-in",
    "Yes",
  ];

  /** The client's section 6 — named columns under a canonical label. */
  it("keeps the named extras under one label each", () => {
    const row = only(parse([EXTRA_HEADER, EXTRA_ROW]));
    expect(row.verdict).toBe("valid");
    expect(row.extra_fields).toEqual({
      Institute: "St Xavier's",
      City: "Kolkata",
      PIN: "700016",
      "Parent Contact": "9000000000",
      Source: "Walk-in",
      // ⚠ "and others": a heading we cannot name keeps the rep's own wording,
      // which is better than a label we invented for it.
      "Hostel Required": "Yes",
    });
    expect(row.flags).toContain("extras_kept");
  });

  /** The screen lists them, so the rep knows what is being carried along. */
  it("reports the extra columns it is keeping", () => {
    const parsed = parse([EXTRA_HEADER, EXTRA_ROW]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.extraColumns).toEqual([
      "Institute",
      "City",
      "PIN",
      "Parent Contact",
      "Source",
      "Hostel Required",
    ]);
  });

  /** An empty cell is absent, not an empty string on the lead. */
  it("keeps nothing for a blank cell", () => {
    const row = only(
      parse([EXTRA_HEADER, ["Asha", "9876543210", "", "Kolkata", "", "", "", ""]]),
    );
    expect(row.extra_fields).toEqual({ City: "Kolkata" });
  });

  /** A blank heading is a spacer; "" is not a label anybody can read. */
  it("ignores a column with no heading", () => {
    const row = only(
      parse([
        ["Student Name", "Mobile", "", "City"],
        ["Asha", "9876543210", "ignored", "Kolkata"],
      ]),
    );
    expect(row.extra_fields).toEqual({ City: "Kolkata" });
  });

  /**
   * ⚠ A SECOND SPELLING OF A FIELD IS NOT AN EXTRA. A sheet carrying both
   * "Mobile" and "Phone" takes the leftmost as the field; printing the other
   * as a kept column would show the number twice on the lead, once as a field
   * and once as a note.
   */
  it("does not keep a duplicate spelling of a mapped field", () => {
    const row = only(
      parse([
        ["Student Name", "Mobile", "Phone"],
        ["Asha", "9876543210", "9000000000"],
      ]),
    );
    expect(row.extra_fields).toEqual({});
  });

  /** An extras-only row is not a lead: a city with no student is nothing. */
  it("skips a row that has nothing but extras", () => {
    const parsed = parse([EXTRA_HEADER, EXTRA_ROW, ["", "", "", "Kolkata", "", "", "", ""]]);
    if (!parsed.ok) throw new Error("expected a parse");
    // Counted as a row, because something was in it — but refused for having
    // no name and no contact rather than silently dropped.
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[1]?.verdict).toBe("invalid");
  });
});

/* ------------------------------------------------------------------ */
/* Duplicates                                                          */
/* ------------------------------------------------------------------ */

describe("duplicate detection", () => {
  /**
   * ⚠ A WARNING, NEVER AN AUTOMATIC EXCLUSION, AND NEVER AN OVERWRITE. The
   * import only ever inserts, so the worst a duplicate can do is sit beside
   * the lead it resembles. The rep is the one who knows.
   */
  it("flags a row matching an existing lead's mobile, and keeps it importable", () => {
    const parsed = parse([HEADER, GOOD], [
      { mobile: "9876543210", email: null },
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("duplicate");
    expect(parsed.counts).toEqual({ valid: 0, duplicate: 1, invalid: 0 });

    // Included by default, excluded when the rep skips them. Never dropped by
    // the parser.
    expect(importPayload(parsed.rows, true)).toHaveLength(1);
    expect(importPayload(parsed.rows, false)).toHaveLength(0);
  });

  /** ⚠ THE EMAIL IS HALF THE RULE, which is what the old name+mobile key missed. */
  it("flags a row matching an existing lead's email", () => {
    const parsed = parse([HEADER, GOOD], [
      { mobile: null, email: "ASHA@EXAMPLE.COM" },
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    // Folded on both sides: an address differing only in case is the same
    // address for this purpose.
    expect(parsed.rows[0]?.verdict).toBe("duplicate");
  });

  /**
   * ⚠ IT LOOKS WITHIN THE FILE TOO, which is the half people forget and the
   * commoner mistake: a sheet pasted together from two sources has the same
   * student twice and nothing in the database can catch it, because neither
   * row exists yet.
   */
  it("flags the SECOND of two rows sharing a number in one file", () => {
    const parsed = parse([
      HEADER,
      GOOD,
      // A different name and no email — the same person, entered twice.
      ["Asha M", "9876543210", "", "", "Not Interested", "", "", ""],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("valid");
    expect(parsed.rows[1]?.verdict).toBe("duplicate");
  });

  /**
   * ⚠ A NAME IS NOT PART OF THE KEY ANY MORE, and this is the pair that says
   * why. Two students really can share a name; one student entered under two
   * spellings of theirs really is one student. The number decides.
   */
  it("does not flag a namesake with another number", () => {
    const parsed = parse([
      HEADER,
      GOOD,
      ["Asha Mehta", "9000000000", "other@example.com", "", "Not Interested", "", "", ""],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[1]?.verdict).toBe("valid");
  });

  /** An INVALID row is never also a duplicate: one verdict, the actionable one. */
  it("reports a broken row as invalid rather than as a duplicate", () => {
    const parsed = parse([HEADER, ["", "9876543210", "", "", "", "", "", ""]], [
      { mobile: "9876543210", email: null },
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.rows[0]?.verdict).toBe("invalid");
  });
});

/* ------------------------------------------------------------------ */
/* The payload                                                         */
/* ------------------------------------------------------------------ */

describe("the payload posted to the server", () => {
  it("sends only the chosen rows, never the invalid ones", () => {
    const parsed = parse(
      [
        HEADER,
        GOOD,
        // No name and no contact: the only kinds of refusal left.
        ["", "", "", "", "", "", "", "Keen"],
        ["Chandni", "9111111111", "", "", "Not Interested", "", "", ""],
      ],
      [{ mobile: "9876543210", email: null }],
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
   * ⚠ THE RAW TEXT AND THE MATCHED NAME BOTH TRAVEL, and the pair is the whole
   * contract with `bulk_insert_student_leads()`: it resolves the NAME against
   * the live catalogue under the caller's own session, and PRESERVES the raw
   * text when nothing resolves. A payload carrying only one of the two would
   * mean either no fuzzy matching or no preservation.
   */
  it("sends both the file's text and the catalogue's spelling", () => {
    const parsed = parse([
      HEADER,
      ["Asha", "9876543210", "", "Computer Science", "Hot Lead", "", "", ""],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    const [row] = importPayload(parsed.rows, true);

    expect(row?.program).toBe("Computer Science");
    expect(row?.program_name).toBe("B.Tech Computer Science");
    expect(row?.status).toBe("Hot Lead");
    expect(row?.status_name).toBe("New Lead");
  });

  it("carries the extra columns up with the row", () => {
    const parsed = parse([
      ["Student Name", "Mobile", "City"],
      ["Asha", "9876543210", "Kolkata"],
    ]);
    if (!parsed.ok) throw new Error("expected a parse");
    expect(importPayload(parsed.rows, true)[0]?.extra_fields).toEqual({
      City: "Kolkata",
    });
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

/* ------------------------------------------------------------------ */
/* The workbooks this feature hands out                                */
/* ------------------------------------------------------------------ */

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

    expect(parsed.rows[0]?.verdict).toBe("valid");
    expect(parsed.rows[0]?.student_name).toBe("Asha Mehta");
  });

  /**
   * ⚠ THE "# ..." NOTES MUST STILL BE REFUSED, AND NOW BY A DIFFERENT RULE.
   * They used to land as invalid with "Status is required."; a status is
   * optional now, so what catches them is the one requirement that remains —
   * a note carries no mobile and no email. The relaxation could easily have
   * made the whole rules block importable, which is why this is asserted
   * rather than assumed.
   */
  it("still refuses its own rules block, for want of a contact", () => {
    const bytes = buildStudentLeadTemplate(catalogue);
    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    const parsed = parseStudentLeadSheet(grid, catalogue);
    if (!parsed.ok) throw new Error("expected a parse");

    const notes = parsed.rows.slice(1);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((row) => row.verdict === "invalid")).toBe(true);
    expect(notes[0]?.reason).toContain("mobile number or an email address");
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
    expect(grid[1]).toContain("New Lead");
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
    const parsed = parse([HEADER, ["Asha", "", "", "", "", "", "", "Keen"]]);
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
    expect(grid[1]?.[grid[1].length - 1]).toContain(
      "mobile number or an email address",
    );
  });
});
