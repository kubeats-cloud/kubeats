import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  LEAD_COLUMNS,
  LEAD_SHEET_HEADINGS,
  MAX_CELL_LENGTH,
  MAX_CHUNK_BYTES,
  MAX_UPLOAD_ROWS,
  UPLOAD_CHUNK_BYTES,
  UPLOAD_CHUNK_ROWS,
  findLeadHeader,
  hasUnstorableCharacters,
  leadChunkSchema,
  leadRowSchema,
  leadUploadSchema,
  leadFieldFor,
  normaliseHeader,
  oversizedRowIn,
  parseLeadSheet,
  rowBytes,
  rowIsOversized,
  sheetIsLeadSheet,
  sliceLeadRows,
  stagedBatchIsComplete,
  stripLeadingBacktick,
  stripUnstorableCharacters,
  type LeadField,
  type LeadRow,
} from "@/lib/validation/lead";
import { columnIndex, readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";

/**
 * The leads import, from bytes to rows.
 *
 * Two halves, deliberately tested separately:
 *
 *   readSheetGrid()   bytes -> a rectangular grid of strings. Fed REAL .xlsx
 *                     bytes built here with fflate, not a hand-written array,
 *                     because the bugs worth catching in a reader are all about
 *                     what the FILE FORMAT does — sparse cells, shared strings,
 *                     runs — and a fixture array cannot express any of them.
 *   parseLeadSheet()  grid -> LeadRow[]. Pure, so it is fed arrays.
 *
 * Nothing here touches a database. The RLS and masking guarantees are
 * tests/integration/leads.test.ts's, because they need real sessions.
 */

/* ------------------------------------------------------------------ */
/* The CSP constraint, pinned                                          */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE PARSER MUST STAY ON THE MAIN THREAD, AND THIS IS THE ONLY THING
 * STOPPING THAT FROM SILENTLY REGRESSING.
 *
 * `src/proxy.ts` sets neither `worker-src` nor `child-src`, so both fall back
 * to `default-src 'self'` and a blob-URL Web Worker cannot be constructed at
 * all. fflate's ASYNC api (`unzip`, `inflate`, `decompress`) does exactly that;
 * its SYNC api (`unzipSync`) never does.
 *
 * The two differ by four characters at the import, the async one is the
 * more obvious name, and swapping them would break NOTHING in this suite and
 * NOTHING in a small-file manual test — fflate only reaches for a worker on
 * archives over about 512 KB. The failure would appear on the client's real
 * 1–2 MB export, in production, as a parse that silently never finishes. That
 * is why this is asserted against the source text rather than left to a
 * comment.
 */
describe("the parser's CSP constraint", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../../src/lib/xlsx-read.ts", import.meta.url)),
    "utf8",
  );

  /*
   * ⚠ COMMENTS STRIPPED FIRST, because that module's header EXPLAINS the
   * blob-worker trap and therefore quotes `new Worker(URL.createObjectURL(…))`
   * verbatim. Asserting against the raw text failed on the very documentation
   * that exists to prevent the bug — so the check has to look at code.
   */
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("imports only fflate's synchronous api", () => {
    const importLine = /import \{([^}]*)\} from "fflate";/.exec(code)?.[1];
    expect(importLine).toBeTruthy();
    const named = (importLine ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
    // Add to this list only after checking the new export against
    // fflate/esm/browser.js for a `new Worker(URL.createObjectURL(...))`.
    expect(named).toEqual(["strFromU8", "unzipSync"]);
  });

  it("constructs no worker of its own either", () => {
    expect(code).not.toContain("new Worker");
    expect(code).not.toContain("createObjectURL");
    // And the strip did not simply delete the whole file, which would make the
    // two assertions above pass for the wrong reason.
    expect(code).toContain("export function readSheetGrid");
  });
});

/* ------------------------------------------------------------------ */
/* A real .xlsx, built in memory                                       */
/* ------------------------------------------------------------------ */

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

const xmlEscape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/**
 * The smallest workbook that is still a real one: a shared-string table, a
 * sheet whose cells carry `r` references, and the two parts needed to find the
 * sheet through its relationship.
 *
 * `null` in a row means the cell is ABSENT from the file rather than empty,
 * which is how Excel writes a blank and is the one thing a naive reader gets
 * wrong.
 */
type SheetSpec = {
  /** The name on the TAB, which is what an error message quotes. */
  name: string;
  rows: (string | null)[][];
  /** The zip entry, relative to xl/. Deliberately free of the tab name. */
  path: string;
};

/**
 * A workbook of one or more sheets.
 *
 * ⚠ THE TAB ORDER IS THE ORDER OF THE `<sheet>` ELEMENTS, AND IS INDEPENDENT OF
 * BOTH THE ZIP ENTRY NAMES AND THE RELATIONSHIP ORDER — which is exactly the
 * shape of the client's real export and the reason a positional reader failed on
 * it. So this builder writes the relationships in REVERSE, and lets a caller
 * pair any tab name with any entry name. A builder that kept all three in step
 * could not express the bug.
 *
 * One shared-string table serves every sheet, as Excel writes it.
 */
function workbookOf(
  sheets: readonly SheetSpec[],
  options: { level?: 0 | 6 } = {},
): Uint8Array {
  const level = options.level ?? 6;

  // Every distinct non-null value becomes a shared string, which is what Excel
  // does and what exercises the `t="s"` path.
  const shared: string[] = [];
  const indexOf = (value: string) => {
    const existing = shared.indexOf(value);
    if (existing !== -1) return existing;
    shared.push(value);
    return shared.length - 1;
  };

  const parts: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};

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

      parts[`xl/${sheet.path}`] = [
        strToU8(
          `<?xml version="1.0"?><worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
        ),
        { level },
      ];

      return `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
    })
    .join("");

  // Reversed, because the order of these has nothing to do with the tab order
  // and the real file lists them out of step.
  const relationships = sheets
    .map(
      (sheet, index) =>
        `<Relationship Id="rId${index + 1}" Type="worksheet" Target="${sheet.path}"/>`,
    )
    .reverse()
    .join("");

  const sst = `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
    .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
    .join("")}</sst>`;

  parts["xl/workbook.xml"] = [
    strToU8(
      `<?xml version="1.0"?><workbook><sheets>${sheetTags}</sheets></workbook>`,
    ),
    { level },
  ];
  parts["xl/_rels/workbook.xml.rels"] = [
    strToU8(`<?xml version="1.0"?><Relationships>${relationships}</Relationships>`),
    { level },
  ];
  parts["xl/sharedStrings.xml"] = [strToU8(sst), { level }];

  return zipSync(parts);
}

/** The one-sheet case, which is every test written before the sheet picker. */
function buildWorkbook(
  rows: (string | null)[][],
  options: { sheetPath?: string; level?: 0 | 6 } = {},
): Uint8Array {
  return workbookOf(
    [{ name: "Sheet1", rows, path: options.sheetPath ?? "worksheets/sheet1.xml" }],
    { level: options.level },
  );
}

/**
 * The client's header row as every export they have actually sent spells it.
 *
 * ⚠ DELIBERATELY STILL ELEVEN COLUMNS AFTER 0081, AND THAT IS THE POINT. The
 * eight Format columns are ADDITIVE: a file carrying none of their headings —
 * which is every file the client has sent to date — must import exactly as it
 * always did, with eight nulls and no error anywhere. So every test below that
 * uses this constant is now ALSO a regression test for that, and
 * `FORMAT_HEADER` is the nineteen-column case.
 */
const HEADER = [
  "Registered Name",
  "Registered Email",
  "Registered Mobile",
  "State",
  "City",
  "User Id",
  "SOU",
  "Payment Status",
  "Candidate id",
  "Programs",
  "Admission Status",
];

/**
 * The same file with migration 0081's eight Format columns on the end.
 *
 * ⚠ NOTE "Registation Date", WHICH IS NOT A TYPO IN THIS FILE. It is the
 * client's own spelling, missing the `r`, produced by their report builder — so
 * it is the spelling a real file carries and the one that has to be recognised.
 * `LEAD_COLUMNS` maps both it and the correct "Registration Date" to
 * `registration_date`; the corrected spelling is covered separately below, so a
 * future export that fixes the typo keeps working.
 */
const FORMAT_HEADER = [
  ...HEADER,
  "Registation Date",
  "Verification Status",
  "Form Initiated",
  "Application Id",
  "Counsellor Status",
  "Counsellor Name",
  "Exam Given",
  "Interview Given",
];

/** The eight keys 0081 added, as `parseLeadSheet()` spells them. */
const FORMAT_FIELDS = [
  "registration_date",
  "verification_status",
  "form_initiated",
  "application_id",
  "counsellor_status",
  "counsellor_name",
  "exam_given",
  "interview_given",
] as const;

/** All eight as null, which is what a file without their headings produces. */
const NO_FORMAT = Object.fromEntries(
  FORMAT_FIELDS.map((field) => [field, null]),
) as Record<(typeof FORMAT_FIELDS)[number], null>;

/**
 * The client's real pivot tab, transcribed from
 * "Kislay Sir Report 28th Nov edited meeting sumit.xlsx".
 *
 * ⚠ NOTE THE SECOND ROW. "Payment Status" is a LEAD COLUMN, and a reader that
 * took the first row with any recognised heading as a header row would be close
 * to matching here — "Count of Payment Status" does not normalise to it, but a
 * pivot built one field differently would. Requiring SOU plus a name or an email
 * is what keeps this tab from ever being chosen.
 */
const PIVOT = [
  ["Count of Payment Status", "Column Labels"],
  ["Row Labels", "Payment Approved", "Payment Pending", "Grand Total"],
  ["COAPR1161", "2", null, "2"],
  ["COHGS1153", "1", "3", "4"],
  ["Grand Total", "3", "3", "6"],
];

/**
 * A builder fixture as `readSheetGrid()` would hand it on.
 *
 * `null` in a fixture means the cell is ABSENT from the FILE, which is what the
 * workbook builder needs; a grid coming back out of the reader is dense — every
 * row the same width, every gap an empty string. The predicates take a grid, so
 * they are fed one of those rather than a fixture.
 */
const dense = (rows: readonly (readonly (string | null)[])[]): string[][] =>
  rows.map((row) => row.map((cell) => cell ?? ""));

/** One data row, eleven wide, as the real export writes one. */
const DATA_ROW = [
  "AKIL A",
  "BALAARUN196@GMAIL.COM",
  "`+91-7397507941",
  "TAMIL NADU",
  "KARUR",
  "396782",
  "COHGS1153",
  "Payment Pending",
];

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Which sheet                                                         */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE BLOCKER THIS SUITE EXISTS FOR. The reader read the FIRST sheet. The
 * client's real Meritto export puts a pivot of payment status first and the four
 * hundred and eighty leads second, so every real upload read the pivot and was
 * refused — with a message about unrecognisable headings, on a file that was
 * perfectly good.
 *
 * Every case below is written against the real file's shape, including the part
 * that looks like a typo and is not: the tab NAMED "Sheet2" is stored as
 * `worksheets/sheet1.xml`, and the tab named "Sheet1" — the leads — is
 * `worksheets/sheet2.xml`. Sorting entries, trusting a name, or reading
 * sheet1.xml each lands on the pivot.
 */
describe("choosing the leads sheet", () => {
  /* The real case, exactly: pivot first, leads second, names inverted. */
  it("reads the DATA sheet when the pivot is the first tab", () => {
    const grid = readSheetGrid(
      workbookOf([
        { name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" },
        { name: "Sheet1", rows: [HEADER, DATA_ROW], path: "worksheets/sheet2.xml" },
      ]),
    );
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("AKIL A");
    // And emphatically not the pivot, whose first cell is this.
    expect(grid[0][0]).not.toBe("Count of Payment Status");
  });

  it("still reads the data sheet when it is the first tab", () => {
    const grid = readSheetGrid(
      workbookOf([
        { name: "Leads", rows: [HEADER, DATA_ROW], path: "worksheets/sheet1.xml" },
        { name: "Pivot", rows: PIVOT, path: "worksheets/sheet2.xml" },
      ]),
    );
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("AKIL A");
  });

  /*
   * A file with only the data sheet is the shape every test written before the
   * picker uses, and it must keep working — the picker matches it on the first
   * try, which is the only path that ever existed.
   */
  it("reads a single-sheet file exactly as it always did", () => {
    const grid = readSheetGrid(buildWorkbook([HEADER, DATA_ROW]));
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("AKIL A");
  });

  it("skips any number of unrelated tabs to find the leads", () => {
    const grid = readSheetGrid(
      workbookOf([
        { name: "Read me", rows: [["Exported by", "Kislay"]], path: "worksheets/sheet4.xml" },
        { name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" },
        { name: "Chart data", rows: [["Month", "Count"], ["Nov", "480"]], path: "worksheets/sheet3.xml" },
        { name: "Sheet1", rows: [HEADER, DATA_ROW], path: "worksheets/sheet2.xml" },
      ]),
    );
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("AKIL A");
  });

  /*
   * ⚠ NO FALLBACK TO THE FIRST TAB. A workbook of nothing but a pivot has to be
   * REFUSED: importing a pivot's row labels as people would create hundreds of
   * rows that look like data and are not, with nothing on screen to say so.
   */
  it("refuses a workbook whose only sheet is the pivot, naming what it wanted", () => {
    expect(() =>
      readSheetGrid(
        workbookOf([{ name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" }]),
      ),
    ).toThrow(XlsxReadError);

    let message = "";
    try {
      readSheetGrid(
        workbookOf([{ name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" }]),
      );
    } catch (error) {
      message = (error as Error).message;
    }

    // The headings it wanted, taken from the source of truth rather than
    // restated, and the tab it looked at so an admin can act on the sentence.
    expect(message).toContain(LEAD_SHEET_HEADINGS);
    expect(message).toContain("Registered Name");
    expect(message).toContain("SOU");
    expect(message).toContain("Sheet2");
    // Never a stack-shaped string or an entry name.
    expect(message).not.toContain("sheet1.xml");
  });

  it("names every tab it looked at when none of several matches", () => {
    let message = "";
    try {
      readSheetGrid(
        workbookOf([
          { name: "Summary", rows: PIVOT, path: "worksheets/sheet1.xml" },
          { name: "Notes", rows: [["Exported by", "Kislay"]], path: "worksheets/sheet2.xml" },
        ]),
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("Summary");
    expect(message).toContain("Notes");
  });

  /*
   * The near-miss, which is why the picker asks for SOU plus a name OR an email
   * rather than all three. A file like this is CHOSEN, so parseLeadSheet can
   * name the one column it lacks — far more useful than "we could not find your
   * leads sheet".
   */
  it("chooses a near-miss sheet so the missing column can be named", () => {
    const header = ["Registered Email", "SOU"];
    const grid = readSheetGrid(
      workbookOf([
        { name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" },
        { name: "Sheet1", rows: [header, ["asha@example.com", "Google Ads"]], path: "worksheets/sheet2.xml" },
      ]),
    );
    expect(grid[0]).toEqual(header);

    const parsed = parseLeadSheet(grid);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain("Registered Name");
  });

  /* The whole chain on the real file's shape, which is what the browser does. */
  it("parses a pivot-first workbook end to end", () => {
    const result = parseLeadSheet(
      readSheetGrid(
        workbookOf([
          { name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" },
          {
            name: "Sheet1",
            rows: [HEADER, DATA_ROW, ["TANVI SONI", "KOMALSONI6138@GMAIL.COM", "`+91-7046518827", "GUJARAT", "AHMEDABAD", "396679", "COHGS1153", "Payment Approved", "UID202704848"]],
            path: "worksheets/sheet2.xml",
          },
        ]),
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].name).toBe("AKIL A");
    expect(result.rows[0].mobile).toBe("+91-7397507941");
    expect(result.rows[0].source_name).toBe("COHGS1153");
    expect(result.rows[1].candidate_id).toBe("UID202704848");
    expect(result.sources).toEqual(["COHGS1153"]);
  });
});

/* ------------------------------------------------------------------ */

/**
 * The two predicates the picker is built on, tested directly: one decides
 * WHETHER a sheet is the leads sheet, the other WHICH row its header is, and
 * they must agree.
 */
describe("sheetIsLeadSheet and findLeadHeader", () => {
  it("wants SOU and a name or an email, and nothing less", () => {
    expect(sheetIsLeadSheet([HEADER])).toBe(true);
    expect(sheetIsLeadSheet([["Registered Name", "SOU"]])).toBe(true);
    expect(sheetIsLeadSheet([["Registered Email", "SOU"]])).toBe(true);
    // No SOU: not the leads sheet, however much else it carries.
    expect(sheetIsLeadSheet([["Registered Name", "Registered Email", "City"]])).toBe(
      false,
    );
    // SOU alone could be a pivot's row label.
    expect(sheetIsLeadSheet([["SOU", "Grand Total"]])).toBe(false);
    expect(sheetIsLeadSheet(dense(PIVOT))).toBe(false);
    expect(sheetIsLeadSheet([])).toBe(false);
  });

  /*
   * ⚠ A COMPLETE HEADER ROW BEATS AN EARLIER PARTIAL ONE. The scan used to stop
   * at the first row with ANY recognised heading, so a title line reading
   * "Payment Status" was taken as the header and the real one below it was read
   * as data — every column mapped wrongly, every row plausible.
   */
  it("prefers the row that carries the identifying columns to an earlier one", () => {
    const grid = [["Payment Status"], [], HEADER, DATA_ROW];
    expect(findLeadHeader(grid)?.index).toBe(2);
    expect(sheetIsLeadSheet(grid)).toBe(true);

    const parsed = parseLeadSheet(grid);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].name).toBe("AKIL A");
  });

  /* And the lenient match is still returned, so the error can name a column. */
  it("falls back to a partial header so the missing column can be named", () => {
    const found = findLeadHeader([["Registered Name", "City"]]);
    expect(found?.index).toBe(0);
    expect(sheetIsLeadSheet([["Registered Name", "City"]])).toBe(false);
  });

  it("finds nothing in a sheet whose headings mean nothing", () => {
    expect(findLeadHeader([["Column A", "Column B"]])).toBeNull();
  });
});

/* ------------------------------------------------------------------ */

/**
 * A sheet written cell by cell, so a test can control the exact XML.
 *
 * `workbookOf()` above deliberately OMITS a null cell, because that is one of
 * the two ways Excel writes a blank and the harder one for a reader to get
 * right. This writes the OTHER way — a styled-but-empty self-closing `<c>` —
 * which `workbookOf()` cannot express and which no fixture in this repo
 * produced until migration-era files were read back.
 */
function workbookOfRawCells(cells: string[], shared: string[]): Uint8Array {
  const parts: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(
      '<?xml version="1.0"?><workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    "xl/sharedStrings.xml": strToU8(
      `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
        .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
        .join("")}</sst>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0"?><worksheet><sheetData><row r="1">${cells.join("")}</row></sheetData></worksheet>`,
    ),
  };
  return zipSync(parts);
}

/**
 * ⚠ THE SELF-CLOSING CELL, WHICH IS HOW EXCEL WRITES THE SPANNED HALF OF A
 * MERGED CELL — AND WHICH THIS READER SWALLOWED FOR THE WHOLE OF ITS LIFE.
 *
 * `gridFrom()` matched cells with `<c[\s>][\s\S]*?<\/c>` FIRST and the
 * self-closing form second. JavaScript alternation is first-match-wins at each
 * position, so a `<c r="B1" s="3"/>` never closed and the lazy body ran on to
 * the NEXT cell's `</c>`, taking both into one match. `attribute()` reads only
 * the first open tag, so the blob reported the EMPTY cell's column and no `t`
 * — which defaults to numeric — and then returned the neighbour's `<v>`
 * verbatim. For a shared-string cell that value is an INDEX, so the sheet came
 * back holding a small integer where a word belonged, with every later column
 * shifted one to the left and no error anywhere.
 *
 * It never showed up because `workbookOf()` omits blank cells entirely, while
 * Excel writes them with their style. The client's programme-target sheet is
 * eleven two-column merges, so every one of its headings was a swallowed cell:
 * the eleven names arrived as the numbers 4 to 13.
 */
describe("a styled-but-empty self-closing cell", () => {
  const SHARED = ["Alpha", "Beta", "Gamma"];

  it("is its own empty cell and does not swallow the next one", () => {
    const grid = readSheetGrid(
      workbookOfRawCells(
        [
          '<c r="A1" s="2" t="s"><v>0</v></c>',
          // The merge hole: styled, self-closing, no value.
          '<c r="B1" s="3"/>',
          '<c r="C1" s="4" t="s"><v>1</v></c>',
          '<c r="D1" s="3"/>',
          '<c r="E1" s="5" t="s"><v>2</v></c>',
        ],
        SHARED,
      ),
      () => true,
      () => "none",
    );

    // Before the fix this read ["Alpha", "1", "", "2", ""] — the neighbour's
    // shared-string INDEX, one column to the left, twice over.
    expect(grid[0]).toEqual(["Alpha", "", "Beta", "", "Gamma"]);
  });

  it("keeps a run of them from shifting everything after it", () => {
    const grid = readSheetGrid(
      workbookOfRawCells(
        [
          '<c r="A1" s="1"/>',
          '<c r="B1" s="1"/>',
          '<c r="C1" s="2" t="s"><v>2</v></c>',
        ],
        SHARED,
      ),
      () => true,
      () => "none",
    );
    expect(grid[0]).toEqual(["", "", "Gamma"]);
  });

  it("still reads a paired cell that follows nothing unusual", () => {
    // The ordinary path has to be untouched: the fix is a reorder, and the
    // paired alternative must still win for a normal `<c …>…</c>`.
    const grid = readSheetGrid(
      workbookOfRawCells(
        ['<c r="A1" t="s"><v>0</v></c>', '<c r="B1" t="s"><v>1</v></c>'],
        SHARED,
      ),
      () => true,
      () => "none",
    );
    expect(grid[0]).toEqual(["Alpha", "Beta"]);
  });

  /*
   * An inline-string cell beside a merge hole: the other `t` the reader
   * handles, and the one our OWN writer emits — `xlsx.ts` writes every cell as
   * `t="inlineStr"`. So this is the shape of our exports read back, which the
   * bug also corrupted (the activity grids lost their band headings).
   */
  it("does not swallow an inline-string neighbour either", () => {
    const grid = readSheetGrid(
      workbookOfRawCells(
        [
          '<c r="A1" s="1"/>',
          '<c r="B1" s="2" t="inlineStr"><is><t>CLOSED STATUS</t></is></c>',
        ],
        [],
      ),
      () => true,
      () => "none",
    );
    expect(grid[0]).toEqual(["", "CLOSED STATUS"]);
  });
});

describe("readSheetGrid", () => {
  it("reads a real .xlsx through shared strings", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Asha Rao", "asha@example.com"]]),
    );
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("Asha Rao");
    expect(grid[1][1]).toBe("asha@example.com");
  });

  /*
   * ⚠ THE ONE THAT MATTERS MOST. Excel omits an empty cell entirely, so reading
   * cells in document order shifts every value after a blank one column left —
   * a Mobile landing under State, which looks like plausible data rather than a
   * bug. Each cell's own `r` attribute is what decides where it goes.
   */
  it("places a cell by its reference, so a missing one does not shift the rest", () => {
    // State (index 3) is absent from the file; City must stay in column 4.
    const grid = readSheetGrid(
      buildWorkbook([
        HEADER,
        ["Asha Rao", "asha@example.com", "9876543210", null, "Ahmedabad"],
      ]),
    );
    expect(grid[1][3]).toBe("");
    expect(grid[1][4]).toBe("Ahmedabad");
    expect(grid[1][2]).toBe("9876543210");
  });

  it("pads short rows so every row has the same width", () => {
    const grid = readSheetGrid(buildWorkbook([HEADER, ["Asha Rao"]]));
    expect(grid[1]).toHaveLength(grid[0].length);
    expect(grid[1].slice(1).every((cell) => cell === "")).toBe(true);
  });

  it("decodes XML entities rather than returning them raw", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Shah & Sons <Trust>"]]),
    );
    expect(grid[1][0]).toBe("Shah & Sons <Trust>");
  });

  /* Both compression methods: Meritto writes deflated, src/lib/xlsx.ts stores. */
  it("reads a stored (uncompressed) archive as well as a deflated one", () => {
    for (const level of [0, 6] as const) {
      const grid = readSheetGrid(buildWorkbook([HEADER, ["Asha Rao"]], { level }));
      expect(grid[1][0]).toBe("Asha Rao");
    }
  });

  /*
   * The first sheet is followed through the relationships rather than assumed
   * to be sheet1.xml — a workbook that has had sheets added and deleted can
   * have no sheet1.xml at all.
   */
  it("follows the relationship to a sheet that is not sheet1.xml", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Asha Rao"]], { sheetPath: "worksheets/sheet7.xml" }),
    );
    expect(grid[1][0]).toBe("Asha Rao");
  });

  it("refuses something that is not a zip with a sentence, not a crash", () => {
    expect(() => readSheetGrid(strToU8("Registered Name,SOU\nAsha,Google"))).toThrow(
      XlsxReadError,
    );
  });

  it("maps column letters past Z", () => {
    expect(columnIndex("A")).toBe(0);
    expect(columnIndex("Z")).toBe(25);
    expect(columnIndex("AA")).toBe(26);
    expect(columnIndex("AB")).toBe(27);
  });
});

/* ------------------------------------------------------------------ */
/* A file taller than an argument list                                 */
/* ------------------------------------------------------------------ */

/**
 * A tall workbook, built as cheaply as one can be.
 *
 * ⚠ NOT `buildWorkbook()`, AND THE REASON IS ITS SHARED-STRING TABLE.
 * `workbookOf()` interns every distinct value with `shared.indexOf(value)` — a
 * linear scan — which is exactly right for an eleven-row fixture and quadratic
 * at a hundred thousand. `inlineStr` cells carry their text in the cell, so this
 * writes no `sharedStrings.xml` at all and the reader's `t="inlineStr"` branch
 * handles them. The subject is how many ROWS the grid assembler can be handed,
 * so the columns are the two minimum the sheet picker needs and no more.
 */
function tallWorkbook(rowCount: number): Uint8Array {
  /*
   * TWO columns, because `sheetIsLeadSheet()` chooses a tab on SOU plus a name
   * or an email. One column would be a workbook the sheet picker refuses, and
   * the failure would look like the thing being tested.
   */
  const rows: string[] = [
    '<row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>Registered Name</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>SOU</t></is></c>' +
      "</row>",
  ];
  for (let n = 2; n <= rowCount + 1; n += 1) {
    rows.push(
      `<row r="${n}">` +
        `<c r="A${n}" t="inlineStr"><is><t>Lead ${n}</t></is></c>` +
        `<c r="B${n}" t="inlineStr"><is><t>Google</t></is></c>` +
        "</row>",
    );
  }

  return zipSync({
    "xl/workbook.xml": [
      strToU8(
        '<?xml version="1.0"?><workbook><sheets>' +
          '<sheet name="Sheet1" sheetId="1" r:id="rId1"/>' +
          "</sheets></workbook>",
      ),
      { level: 0 },
    ],
    "xl/_rels/workbook.xml.rels": [
      strToU8(
        '<?xml version="1.0"?><Relationships>' +
          '<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/>' +
          "</Relationships>",
      ),
      { level: 0 },
    ],
    "xl/worksheets/sheet1.xml": [
      strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`,
      ),
      { level: 0 },
    ],
  });
}

/**
 * ⚠ THE PARSER HAD A CLIFF AT ABOUT 125,000 ROWS AND NOTHING ANYWHERE SAID SO.
 *
 * `readSheetGrid()` assembled its grid from `Math.max(...rows.keys())`. A spread
 * into a call turns every element into a separate ARGUMENT and an engine's
 * argument list is bounded by its call stack, so somewhere around 125,000 of
 * them V8 throws `RangeError: Maximum call stack size exceeded` — with the exact
 * figure depending on how much stack the frame below happens to be using, which
 * is why it is not a number anything can be pinned to.
 *
 * ⚠ AND THE CEILING SAT BELOW THE APP'S OWN CAP, which is what made it a bug
 * rather than a curiosity. `MAX_UPLOAD_ROWS` is 200,000 and a file over it is
 * refused by a sentence that names the limit; between ~125,000 and 200,000 this
 * threw first, with a message about a call stack and no mention of a
 * spreadsheet. The client's export is ~80,000 today and the ask is 100,000, so
 * growth would have reached it, not abuse.
 *
 * ⚠ 130,000 IS CHOSEN TO BE PAST THE CLIFF AND INSIDE THE CAP. Below ~125,000
 * the old code passed; above 200,000 the row cap would refuse the file for a
 * different and legitimate reason, so the assertion would pass either way and
 * prove nothing.
 */
describe("readSheetGrid at 130,000 rows", () => {
  it("builds the grid without a RangeError", () => {
    const rows = 130_000;
    const grid = readSheetGrid(tallWorkbook(rows));

    // The header plus every data row, and the last one is the last one.
    expect(grid).toHaveLength(rows + 1);
    expect(grid[0][0]).toBe("Registered Name");
    expect(grid[1][0]).toBe("Lead 2");
    expect(grid[rows][0]).toBe(`Lead ${rows + 1}`);
  }, 60_000);
});

/* ------------------------------------------------------------------ */

describe("normaliseHeader", () => {
  it("survives the things that differ between two exports of one report", () => {
    expect(normaliseHeader("Registered Name")).toBe("registered name");
    expect(normaliseHeader("  REGISTERED   NAME  ")).toBe("registered name");
    expect(normaliseHeader("Registered Name:")).toBe("registered name");
    // A non-breaking space, which is what a header copied out of a web table
    // carries. This is the one that actually bites.
    expect(normaliseHeader("Registered Name")).toBe("registered name");
    // And a zero-width joiner, invisible even in rendered text.
    expect(normaliseHeader("SOU​")).toBe("sou");
  });

  it("maps every one of the client's eleven columns", () => {
    const mapped = HEADER.map(
      (heading) => (LEAD_COLUMNS as Record<string, string>)[normaliseHeader(heading)],
    );
    expect(mapped).toEqual([
      "name",
      "email",
      "mobile",
      "state",
      "city",
      "user_id",
      "source_name",
      "payment_status",
      "candidate_id",
      "programs",
      "admission_status",
    ]);
  });

  /*
   * ⚠ AND 0081's EIGHT, WHICH MUST NOT HAVE DISTURBED THE ELEVEN ABOVE. Both
   * assertions matter: the first proves the addition is additive, this one
   * proves the addition arrived. A header key reused by accident — "state" for
   * "verification status", say — would pass one and fail the other.
   */
  it("maps every one of 0081's eight Format columns", () => {
    const mapped = FORMAT_HEADER.slice(HEADER.length).map(
      (heading) => (LEAD_COLUMNS as Record<string, string>)[normaliseHeader(heading)],
    );
    expect(mapped).toEqual([...FORMAT_FIELDS]);
  });

  /*
   * ⚠ BOTH SPELLINGS OF THE REGISTRATION DATE, AND THE CLIENT'S IS THE WRONG
   * ONE. Their export says "Registation Date" with no `r`; we do not own that
   * spelling and cannot correct it in their report builder, so both map to the
   * same column. Dropping the misspelling would silently lose the column from
   * every file they have; dropping the correct one would lose it from the day
   * they fix their report.
   */
  it("recognises the client's misspelled Registation Date and the correct spelling", () => {
    const columns = LEAD_COLUMNS as Record<string, string>;
    expect(columns[normaliseHeader("Registation Date")]).toBe("registration_date");
    expect(columns[normaliseHeader("Registration Date")]).toBe("registration_date");
    // And through the normaliser's own tolerances, which the eight get for
    // free by being matched the same way as the eleven: case, repeated spaces,
    // a trailing colon, and the non-breaking space a header copied out of a web
    // table carries.
    expect(columns[normaliseHeader("  REGISTATION   DATE:")]).toBe(
      "registration_date",
    );
    expect(columns[normaliseHeader("Counsellor Name")]).toBe("counsellor_name");
    expect(columns[normaliseHeader("INTERVIEW GIVEN")]).toBe("interview_given");
  });

  /*
   * No heading may map to two columns and no column may be reachable by a
   * heading that is not in this list — i.e. the table is exactly the eleven
   * plus the eight plus the one extra spelling, and nothing crept in.
   */
  it("holds exactly the nineteen fields, by twenty-seven headings", () => {
    const fields = new Set(Object.values(LEAD_COLUMNS));
    expect(fields.size).toBe(19);
    /*
     * Twenty-seven headings: nineteen fields, plus the second spelling of
     * "Registration Date", the three extra spellings of the source column, the
     * singular "Program", and the three the client's real export turned out to
     * use — "Mobile Number", "Email ID" and "Application status".
     *
     * ⚠ THE COUNT IS MEANT TO FAIL WHEN AN ALIAS IS ADDED, and this is the
     * third time it has done its job. It is not a number to keep in step with
     * the table — it is the thing that makes adding a heading a decision
     * somebody writes a sentence about, so a field cannot quietly become
     * reachable by two names or by a name nobody meant. The three added here
     * were each written about: see LEAD_COLUMNS' own block and "the aliases
     * their export needs" below. NINETEEN IS THE NUMBER THAT MUST NOT MOVE —
     * a twentieth field needs a column on public.leads, a key in
     * leadRowSchema, a `->>` read in replace_leads() and an out-column in
     * my_leads(), which is a migration by construction.
     */
    expect(Object.keys(LEAD_COLUMNS)).toHaveLength(27);
  });

  /*
   * ⚠ THE SINGULAR "Program", WHICH WAS THE CLIENT'S ACTUAL COMPLAINT —
   * "Program comes up empty after upload".
   *
   * `programs` is not in `REQUIRED_COLUMNS`, so a file headed "Program" had
   * that column mapped to nothing, imported with every Program cell empty, and
   * reported NO error: the upload succeeded, the receipt agreed with itself,
   * and the column was blank on the rep's list and on both PDFs.
   *
   * The pair is asserted together so neither can be removed on the assumption
   * that the other covers it.
   */
  it("recognises both Program and Programs", () => {
    const columns = LEAD_COLUMNS as Record<string, string>;
    expect(columns[normaliseHeader("Programs")]).toBe("programs");
    expect(columns[normaliseHeader("Program")]).toBe("programs");
    // And through the normaliser's tolerances, like every other heading.
    expect(columns[normaliseHeader("  PROGRAM :")]).toBe("programs");
  });
});

/* ------------------------------------------------------------------ */

describe("stripLeadingBacktick", () => {
  /*
   * Meritto writes a mobile as "`+91-...". The backtick is the spreadsheet
   * trick that forces Excel to treat the cell as text; it is not data.
   */
  it("takes the leading backtick off a Meritto mobile", () => {
    expect(stripLeadingBacktick("`+91-9876543210")).toBe("+91-9876543210");
  });

  it("leaves a backtick that is not leading alone, and strips only one", () => {
    expect(stripLeadingBacktick("O`Brien")).toBe("O`Brien");
    expect(stripLeadingBacktick("``odd")).toBe("`odd");
    expect(stripLeadingBacktick("")).toBe("");
  });
});

/* ------------------------------------------------------------------ */

describe("leadRowSchema", () => {
  it("strips the backtick, trims, and collapses blank to null", () => {
    const parsed = leadRowSchema.parse({
      name: "  Asha Rao  ",
      mobile: "`+91-9876543210",
      email: "   ",
      source_name: "Google Ads",
      state: undefined,
      city: null,
    });
    expect(parsed.name).toBe("Asha Rao");
    expect(parsed.mobile).toBe("+91-9876543210");
    // All three ways a spreadsheet says "nothing" must mean the same thing.
    expect(parsed.email).toBeNull();
    expect(parsed.state).toBeNull();
    expect(parsed.city).toBeNull();
  });

  /*
   * ⚠ NOTHING IS REJECTED FOR BEING UGLY. This is somebody else's CRM export,
   * and the client's rule is that one bad cell must never block an upload of
   * four hundred and eighty rows.
   */
  it("accepts a malformed mobile and a missing email rather than refusing", () => {
    const parsed = leadRowSchema.parse({
      name: "Asha Rao",
      mobile: "not a number at all",
      email: null,
      source_name: "Google Ads",
    });
    expect(parsed.mobile).toBe("not a number at all");
    expect(parsed.email).toBeNull();
  });

  it("never trusts a client type - a number or an object becomes text", () => {
    const parsed = leadRowSchema.parse({
      name: 12345,
      mobile: { toString: () => "9876543210" },
      source_name: true,
    });
    expect(parsed.name).toBe("12345");
    expect(parsed.mobile).toBe("9876543210");
    expect(parsed.source_name).toBe("true");
  });

  it("truncates an absurd cell rather than refusing the row", () => {
    const parsed = leadRowSchema.parse({ name: "x".repeat(5000) });
    expect(parsed.name).toHaveLength(MAX_CELL_LENGTH);
  });
});

/* ------------------------------------------------------------------ */

describe("parseLeadSheet", () => {
  const row = (name: string, source: string | null) => [
    name,
    `${name.split(" ")[0].toLowerCase()}@example.com`,
    "`+91-9876543210",
    "Gujarat",
    "Ahmedabad",
    "U1",
    source ?? "",
    "Approved",
    "C1",
    "",
    "",
  ];

  it("maps the client's header row and returns its rows", () => {
    const result = parseLeadSheet([HEADER, row("Asha Rao", "Google Ads")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toEqual({
      name: "Asha Rao",
      email: "asha@example.com",
      mobile: "+91-9876543210",
      state: "Gujarat",
      city: "Ahmedabad",
      user_id: "U1",
      source_name: "Google Ads",
      payment_status: "Approved",
      candidate_id: "C1",
      // Both arrive empty in the client's current exports, so both are null
      // rather than "" — and neither is required.
      programs: null,
      admission_status: null,
      /*
       * ⚠ AND 0081's EIGHT ARE NULL, FROM A FILE THAT HAS NO SUCH COLUMNS AT
       * ALL. This is the "a file WITHOUT them still imports fine" half of the
       * brief, and it is asserted here rather than in a test of its own because
       * `toEqual` on the whole row is the only thing that would catch the eight
       * keys going MISSING from the object rather than arriving null — which is
       * what would happen if `cell`'s `.optional()` were ever dropped, and
       * which would then be skipped and counted as a blank row.
       */
      ...NO_FORMAT,
      daat_attendance: null,
      kuat_attendance: null,
    });
    expect(result.sources).toEqual(["Google Ads"]);
  });

  /*
   * ⚠ COLUMN ORDER IS NOT OURS TO RELY ON. A report rebuilt in Meritto's UI
   * comes out in whatever order the fields were dragged into. Reading by
   * position would put emails under State and look entirely plausible.
   */
  it("maps by heading, not by position", () => {
    const shuffled = ["SOU", "Registered Mobile", "Registered Name"];
    const result = parseLeadSheet([
      shuffled,
      ["Google Ads", "`9876543210", "Asha Rao"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.rows[0].mobile).toBe("9876543210");
    expect(result.rows[0].source_name).toBe("Google Ads");
  });

  /* A title line or a filter summary above the real header is commonplace. */
  it("finds the header row below a title line", () => {
    const result = parseLeadSheet([
      ["Leads report — generated 1 Dec 2026", "", ""],
      [],
      HEADER,
      row("Asha Rao", "Google Ads"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
  });

  /*
   * ⚠ A BLANK SOU IS AN EXPECTED VALUE AND MUST NEVER BLOCK THE UPLOAD. It
   * becomes a null source, which replace_leads() resolves to the admin-only
   * Unassigned bucket — and it must not appear in the source list, or the
   * mapping screen would offer a row for "".
   */
  it("sends a blank source to Unassigned without failing the file", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Google Ads"),
      row("Binod Kumar", null),
      row("Chandni Shah", "   "),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(3);
    expect(result.rows[1].source_name).toBeNull();
    expect(result.rows[2].source_name).toBeNull();
    expect(result.sources).toEqual(["Google Ads"]);
  });

  it("skips and counts a wholly empty row rather than importing a ghost", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Google Ads"),
      ["", "", "", "", "", "", "", "", "", "", ""],
      ["   "],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.skipped).toBe(2);
  });

  it("returns distinct sources, sorted, for the mapping screen", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Website"),
      row("Binod Kumar", "Google Ads"),
      row("Chandni Shah", "Website"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sources).toEqual(["Google Ads", "Website"]);
  });

  it("refuses a file whose headings mean nothing, naming what it needs", () => {
    const result = parseLeadSheet([
      ["Column A", "Column B"],
      ["Asha Rao", "Google Ads"],
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/column headings could not be recognised/i);
  });

  it("refuses a file missing SOU, which is the whole basis of who sees a lead", () => {
    const result = parseLeadSheet([
      ["Registered Name", "Registered Email"],
      ["Asha Rao", "asha@example.com"],
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SOU");
  });

  it("refuses a header row with nothing under it", () => {
    const result = parseLeadSheet([HEADER]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/no data rows/i);
  });

  /* ---------------------------------------------------------------- */
  /* 0081's eight Format columns                                       */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ ADDITIVE MEANS TWO THINGS HAVE TO BE TRUE AT ONCE, and these are the
   * tests of both halves:
   *
   *   a file WITH the eight headings    captures all eight, and still captures
   *                                     the eleven;
   *   a file WITHOUT them               imports exactly as it did, with eight
   *                                     nulls and no error.
   *
   * The second is covered by every test above that uses `HEADER`, and by the
   * `toEqual` in "maps the client's header row" in particular — which is why
   * `HEADER` deliberately stayed at eleven columns rather than being widened.
   */
  const formatRow = (name: string, source: string) => [
    name,
    `${name.split(" ")[0].toLowerCase()}@example.com`,
    "`+91-9876543210",
    "Gujarat",
    "Ahmedabad",
    "U1",
    source,
    "Payment Approved",
    "C1",
    "B.Tech",
    "Admitted",
    "28/11/2026",
    "Verified",
    "Yes",
    "`APP-1001",
    "Contacted",
    "Priya Nair",
    "Yes",
    "No",
  ];

  it("captures all eight Format columns from a file that carries them", () => {
    const result = parseLeadSheet([
      FORMAT_HEADER,
      formatRow("Asha Rao", "Google Ads"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows[0]).toEqual({
      name: "Asha Rao",
      email: "asha@example.com",
      mobile: "+91-9876543210",
      state: "Gujarat",
      city: "Ahmedabad",
      user_id: "U1",
      source_name: "Google Ads",
      payment_status: "Payment Approved",
      candidate_id: "C1",
      programs: "B.Tech",
      admission_status: "Admitted",
      registration_date: "28/11/2026",
      verification_status: "Verified",
      form_initiated: "Yes",
      // The backtick strip applies to every field, not only the mobile — their
      // report author puts it on anything Excel might mangle, and an id is the
      // usual other case.
      application_id: "APP-1001",
      counsellor_status: "Contacted",
      counsellor_name: "Priya Nair",
      exam_given: "Yes",
      interview_given: "No",
      daat_attendance: null,
      kuat_attendance: null,
    });
  });

  /*
   * ⚠ THE DATE STAYS TEXT, EXACTLY AS THE SHEET WROTE IT. 0081's column is
   * `text` and nothing in the chain parses it: Meritto writes whatever the
   * report author's locale produced, so deciding that "28/11/2026" is the 28th
   * rather than refusing would be a guess stored as fact — and the same string
   * read as a US date is a different day. Asserted across three spellings one
   * real export or another has used.
   */
  it("stores a registration date verbatim rather than parsing it", () => {
    for (const written of ["28/11/2026", "2026-11-28", "28-Nov-2026 10:42"]) {
      const row = [...formatRow("Asha Rao", "Google Ads")];
      row[HEADER.length] = written;
      const result = parseLeadSheet([FORMAT_HEADER, row]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.rows[0].registration_date).toBe(written);
    }
  });

  /* The corrected spelling, for the day the client fixes their report. */
  it("reads the corrected Registration Date heading too", () => {
    const corrected = [...FORMAT_HEADER];
    corrected[HEADER.length] = "Registration Date";
    const result = parseLeadSheet([corrected, formatRow("Asha Rao", "Google Ads")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].registration_date).toBe("28/11/2026");
  });

  /*
   * ⚠ A FILE CARRYING ONLY SOME OF THE EIGHT. A Meritto report is rebuilt by
   * dragging fields in, so a half-set is the likely real case rather than an
   * edge one — and the columns that ARE there must land while the ones that are
   * not come back null, per column, not all-or-nothing.
   */
  it("takes the Format columns a file has and nulls the ones it has not", () => {
    const result = parseLeadSheet([
      ["SOU", "Registered Name", "Counsellor Name", "Exam Given"],
      ["Google Ads", "Asha Rao", "Priya Nair", "Yes"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows[0].counsellor_name).toBe("Priya Nair");
    expect(result.rows[0].exam_given).toBe("Yes");
    expect(result.rows[0].registration_date).toBeNull();
    expect(result.rows[0].verification_status).toBeNull();
    expect(result.rows[0].application_id).toBeNull();
    expect(result.rows[0].interview_given).toBeNull();
  });

  /*
   * ⚠ NONE OF THE EIGHT IS REQUIRED, which is the one way this change could
   * have broken every existing import. `REQUIRED_COLUMNS` is still name + SOU;
   * if any of the eight had been added to it, the client's real export — which
   * carries none of them — would be refused outright with a message naming a
   * column they have never had.
   */
  it("imports a file with none of the eight, which is every file the client has", () => {
    const result = parseLeadSheet([HEADER, row("Asha Rao", "Google Ads")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    for (const field of FORMAT_FIELDS) {
      expect(result.rows[0][field]).toBeNull();
    }
  });

  /*
   * A row with values ONLY in the Format columns is still a row. The blank-row
   * skip asks whether EVERY field is null, so a sheet whose name and SOU cells
   * are empty but whose counsellor is filled in must not be dropped as a ghost
   * — it goes to Unassigned instead, which is an admin's to look at.
   */
  it("does not treat a row with only Format values as a blank row", () => {
    const sparse = new Array(FORMAT_HEADER.length).fill("");
    sparse[HEADER.length + 5] = "Priya Nair";
    const result = parseLeadSheet([FORMAT_HEADER, sparse]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toBe(0);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].counsellor_name).toBe("Priya Nair");
    expect(result.rows[0].source_name).toBeNull();
  });

  /* And the eight do not make the sheet identifiable on their own: the picker
     rule is unchanged at SOU plus name-or-email, so a pivot of counsellor
     names is still not mistaken for the leads tab. */
  it("still needs SOU plus a name or an email to identify the sheet", () => {
    expect(
      sheetIsLeadSheet([
        ["Counsellor Name", "Exam Given", "Interview Given"],
        ["Priya Nair", "Yes", "No"],
      ]),
    ).toBe(false);
    expect(
      sheetIsLeadSheet([FORMAT_HEADER, formatRow("Asha Rao", "Google Ads")]),
    ).toBe(true);
  });

  /* The whole chain, from real bytes, which is what the browser actually does. */
  it("reads real .xlsx bytes end to end", () => {
    const bytes = buildWorkbook([
      HEADER,
      // State absent from the file, exactly as Excel writes a blank.
      ["Asha Rao", "asha@example.com", "`+91-9876543210", null, "Ahmedabad", "U1", "Google Ads"],
    ]);
    const result = parseLeadSheet(readSheetGrid(bytes));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.rows[0].mobile).toBe("+91-9876543210");
    expect(result.rows[0].state).toBeNull();
    expect(result.rows[0].city).toBe("Ahmedabad");
    expect(result.rows[0].source_name).toBe("Google Ads");
  });
});

/* ------------------------------------------------------------------ */

/**
 * The source column under every name the client's report builder emits.
 *
 * ⚠ THIS WAS A BLOCKER, NOT A NICETY, AND THE FAILURE WAS AT THE WRONG LAYER.
 * "sou" was the only heading mapped to `source_name`, so a file headed "Source"
 * had no source column at all — which means it failed `identifiesLeadSheet()`
 * rather than `REQUIRED_COLUMNS`, and the admin was told "couldn't find the
 * leads sheet in that file" while holding a perfectly good export. The only fix
 * available to them was renaming a column in Excel, which nothing on screen
 * suggested.
 *
 * So all four spellings are driven through the REAL parser rather than asserted
 * against `LEAD_COLUMNS`: the map having the right key proves nothing if the
 * sheet-choosing rule above it still refuses the file.
 */
describe("the source heading, in all four spellings", () => {
  const sourceHeadings = ["SOU", "Source", "Source Name", "Lead Source"];

  it.each(sourceHeadings)("reads %s as the source column", (heading) => {
    const result = parseLeadSheet([
      ["Registered Name", heading],
      ["Asha Rao", "Google Ads"],
    ]);
    expect(result.ok, `${heading} was not recognised`).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].source_name).toBe("Google Ads");
    expect(result.sources).toEqual(["Google Ads"]);
  });

  /*
   * The half that actually broke: choosing the sheet. A workbook whose data tab
   * is headed "Source" has to be IDENTIFIED as the leads sheet, not merely
   * parsed once somebody has pointed at it.
   */
  it.each(sourceHeadings)("identifies a %s-headed sheet as the leads sheet", (heading) => {
    expect(sheetIsLeadSheet([["Registered Name", heading]])).toBe(true);
    expect(sheetIsLeadSheet([["Registered Email", heading]])).toBe(true);
  });

  it("survives the case and whitespace a web export carries", () => {
    // Lower case, a non-breaking space and a trailing colon — the three things
    // normaliseHeader() exists for, on the new headings rather than the old.
    expect(normaliseHeader("lead source:")).toBe("lead source");
    const result = parseLeadSheet([
      ["Registered Name", "  LEAD  SOURCE "],
      ["Asha Rao", "Google Ads"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].source_name).toBe("Google Ads");
  });

  /*
   * ⚠ FOUR SPELLINGS, ONE COLUMN. `headerColumnsIn()` is first-wins per FIELD,
   * so a sheet carrying two of them must take the leftmost and IGNORE the
   * other — not map both onto `source_name`, which would make the rightmost
   * one's cells overwrite the real source for every row.
   */
  it("takes the leftmost when a sheet carries two of them", () => {
    const result = parseLeadSheet([
      ["Registered Name", "SOU", "Source"],
      ["Asha Rao", "Google Ads", "ignore me"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].source_name).toBe("Google Ads");
  });

  /*
   * And the messages name both, because they are read by somebody comparing
   * them against a spreadsheet. Told only "SOU", an admin whose file says
   * "Source" goes off to rename a column this parser reads perfectly well.
   */
  it("names both accepted spellings in the messages that ask for it", () => {
    expect(LEAD_SHEET_HEADINGS).toContain("SOU");
    expect(LEAD_SHEET_HEADINGS).toContain("Source");

    const missing = parseLeadSheet([
      ["Registered Name", "City"],
      ["Asha Rao", "Ahmedabad"],
    ]);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error).toContain("SOU");
    expect(missing.error).toContain("Source");
  });
});

/* ------------------------------------------------------------------ */
/* The client's real export, heading for heading                       */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE FOURTEEN HEADINGS THEIR REPORT BUILDER ACTUALLY EMITS, pinned.
 *
 * Confirmed against the real file: 80,013 rows, a single sheet named "Format",
 * these fourteen columns and no others. This is the fixture that decides
 * whether an upload needs a human in the middle of it, which is why it is a
 * verbatim copy of their header row rather than a tidied version of it —
 * "Registation date" keeps Meritto's own misspelling, "verification status" and
 * "Counsellor status" keep their lower-case initials, and "Email ID" keeps its
 * capitals.
 *
 * Three of these had no alias before this change and resolved to NOTHING:
 * "Mobile Number", "Email ID" and "Application status". The first two are most
 * of what a rep needs off a lead, and all three imported silently blank, which
 * is the failure class `unrecognisedHeadings` exists to make visible and this
 * block exists to make impossible for this particular file.
 */
const CLIENT_EXPORT_HEADINGS = [
  "Registation date",
  "Registered Name",
  "Mobile Number",
  "Email ID",
  "Program",
  "verification status",
  "Form initiated",
  "Application ID",
  "City",
  "State",
  "Counsellor status",
  "Counsellor name",
  "Application status",
  "Source",
] as const;

describe("the aliases their export needs", () => {
  /*
   * The four as a table, because what is being asserted is a MAPPING and the
   * table is the clearest way to read one. Written against `LEAD_COLUMNS`
   * through `normaliseHeader()` rather than against the literal keys, so a
   * heading whose key was typed with a capital — which would sit in the table
   * for ever matching nothing — fails here rather than in production.
   */
  const aliases: ReadonlyArray<readonly [string, LeadField]> = [
    ["Mobile Number", "mobile"],
    ["Email ID", "email"],
    ["Program", "programs"],
    ["Application status", "payment_status"],
  ];

  it.each(aliases)("maps %s to %s", (heading, field) => {
    expect(
      (LEAD_COLUMNS as Record<string, LeadField>)[normaliseHeader(heading)],
    ).toBe(field);
  });

  /*
   * ⚠ "APPLICATION STATUS" IS THEIR PAYMENT COLUMN AND "APPLICATION ID" IS A
   * DIFFERENT COLUMN IN THE SAME FILE. Both words appear in both headings, and
   * the expensive mistake is either collapsing them or sending the payment one
   * to `admission_status` on the strength of the word "application". Their
   * cells hold "PAYMENT PENDING" and "#N/A".
   */
  it("keeps Application status and Application ID apart", () => {
    const result = parseLeadSheet([
      ["Registered Name", "Source", "Application ID", "Application status"],
      ["Asha Rao", "Google Ads", "APP-9912", "PAYMENT PENDING"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].application_id).toBe("APP-9912");
    expect(result.rows[0].payment_status).toBe("PAYMENT PENDING");
    expect(result.rows[0].admission_status).toBeNull();
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  /*
   * The older spellings are additive, not replaced. A file exported before
   * their report was rebuilt still carries "Registered Mobile" and "Registered
   * Email", and both must keep working — adding an alias has never been allowed
   * to cost an existing one.
   */
  it("still reads the older contact headings", () => {
    const result = parseLeadSheet([
      ["Registered Name", "Source", "Registered Mobile", "Registered Email"],
      ["Asha Rao", "Google Ads", "9876543210", "asha@example.com"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].mobile).toBe("9876543210");
    expect(result.rows[0].email).toBe("asha@example.com");
  });
});

describe("the client's fourteen-column export", () => {
  const row = [
    "28/11/2026",
    "Asha Rao",
    "9876543210",
    "asha@example.com",
    "B.Tech CSE",
    "Verified",
    "Yes",
    "APP-9912",
    "Ahmedabad",
    "Gujarat",
    "Contacted",
    "Nikhil Shah",
    "PAYMENT PENDING",
    "Google Ads",
  ];

  /*
   * ⚠ THE WHOLE POINT OF THE CHANGE, IN ONE ASSERTION. Zero unrecognised
   * headings is what keeps the confirm screen's warning panel off the screen,
   * so an admin uploading their monthly export confirms and replaces without
   * being asked a question nobody has an answer to.
   */
  it("recognises every one of the fourteen headings", () => {
    const result = parseLeadSheet([[...CLIENT_EXPORT_HEADINGS], row]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("lands all fourteen values in their own field", () => {
    const result = parseLeadSheet([[...CLIENT_EXPORT_HEADINGS], row]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      registration_date: "28/11/2026",
      name: "Asha Rao",
      mobile: "9876543210",
      email: "asha@example.com",
      programs: "B.Tech CSE",
      verification_status: "Verified",
      form_initiated: "Yes",
      application_id: "APP-9912",
      city: "Ahmedabad",
      state: "Gujarat",
      counsellor_status: "Contacted",
      counsellor_name: "Nikhil Shah",
      payment_status: "PAYMENT PENDING",
      source_name: "Google Ads",
    });
    expect(result.sources).toEqual(["Google Ads"]);
    expect(result.skipped).toBe(0);
  });

  /*
   * ⚠ THE FIVE FIELDS WITH NOTHING TO MAP STAY NULL, and that is CORRECT rather
   * than a gap to be closed by guessing. Their export carries no Admission
   * Status, Exam Given, Interview Given, Candidate id or User Id column at all,
   * so there is nothing in the file for those fields to come from. Asserted so
   * that a future "helpful" alias — Application status reaching
   * `admission_status`, say — fails here rather than putting payment values
   * under an admission filter.
   */
  it("leaves the five fields their export has no column for null", () => {
    const result = parseLeadSheet([[...CLIENT_EXPORT_HEADINGS], row]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].admission_status).toBeNull();
    expect(result.rows[0].exam_given).toBeNull();
    expect(result.rows[0].interview_given).toBeNull();
    expect(result.rows[0].candidate_id).toBeNull();
    expect(result.rows[0].user_id).toBeNull();
  });

  /*
   * The sheet has to be CHOSEN as well as parsed — their workbook is a single
   * tab now, but it has had a pivot in front of the data before, and
   * `sheetIsLeadSheet()` reads the exact-alias resolution alone.
   */
  it("is identified as the leads sheet, and all fourteen columns placed", () => {
    expect(sheetIsLeadSheet([[...CLIENT_EXPORT_HEADINGS], row])).toBe(true);

    const header = findLeadHeader([[...CLIENT_EXPORT_HEADINGS], row]);
    expect(header).not.toBeNull();
    expect(header?.index).toBe(0);
    // One column index per heading, so none of the fourteen was skipped and no
    // two of them collapsed onto one field.
    expect(header?.columns.size).toBe(CLIENT_EXPORT_HEADINGS.length);
  });
});

describe("leadUploadSchema", () => {
  const one = {
    source_name: "Google Ads",
    name: "Asha Rao",
    email: null,
    mobile: null,
    state: null,
    city: null,
    user_id: null,
    payment_status: null,
    candidate_id: null,
    programs: null,
    admission_status: null,
    ...NO_FORMAT,
  };

  it("accepts rows plus the masked source names", () => {
    const parsed = leadUploadSchema.parse({
      rows: [one],
      maskedSources: ["Google Ads"],
    });
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.maskedSources).toEqual(["Google Ads"]);
  });

  it("refuses an empty upload, which would silently wipe the list", () => {
    expect(
      leadUploadSchema.safeParse({ rows: [], maskedSources: [] }).success,
    ).toBe(false);
  });

  /*
   * ⚠ THE CAP IS NOW A BOUND ON A WHOLE FILE, NOT ON ONE REQUEST, and at 10,000
   * it was neither: the rows travelled as a single Server Action body, which
   * Next caps at 1 MB, and the nineteen-column shape reaches that at about
   * 2,200 rows. The transport gave out at a fifth of the cap, so the message
   * this schema holds was unreachable and the admin got an HTTP 500 instead.
   * `UPLOAD_CHUNK_ROWS` is what bounds a request now; this bounds the file.
   *
   * ASSERTED AGAINST THE CONSTANT, NEVER AGAINST A LITERAL 200,000, so raising
   * it again is one edit rather than two that can disagree.
   */
  it("bounds a whole file at MAX_UPLOAD_ROWS", () => {
    const rows = Array.from({ length: MAX_UPLOAD_ROWS + 1 }, () => one);
    const parsed = leadUploadSchema.safeParse({ rows, maskedSources: [] });
    expect(parsed.success).toBe(false);
  });

  it("accepts a file right on the cap", () => {
    // The boundary in the other direction, which an off-by-one in `.max()`
    // would otherwise turn into "your 200,000-row file is too big".
    const rows = Array.from({ length: MAX_UPLOAD_ROWS }, () => one);
    expect(leadUploadSchema.safeParse({ rows, maskedSources: [] }).success).toBe(
      true,
    );
  });

  /*
   * ⚠ AND THE SENTENCE MUST NOT SAY "SPLIT IT AND UPLOAD IN PARTS" AGAIN. Every
   * upload is a snapshot SWAP — each one deletes every lead — so a file taken in
   * parts leaves only the LAST part. That advice did not merely go stale when
   * chunking arrived; it destroyed data for anyone who followed it, and this is
   * the assertion that stops it coming back in a tidy-up.
   */
  it("never tells an admin to split the file", () => {
    const rows = Array.from({ length: MAX_UPLOAD_ROWS + 1 }, () => one);
    const parsed = leadUploadSchema.safeParse({ rows, maskedSources: [] });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const message = parsed.error.issues[0]?.message ?? "";
    expect(message).not.toMatch(/split/i);
    expect(message).not.toMatch(/in parts/i);
    expect(message).toContain(MAX_UPLOAD_ROWS.toLocaleString("en-IN"));
  });

  /*
   * ⚠ THE MASK TRAVELS AS SOURCE NAMES, NOT AS A PER-ROW FLAG. Resolving which
   * rows that covers is replace_leads()'s job, in SQL — a per-row flag computed
   * in the browser would be one the browser could omit for a single row.
   */
  it("has no per-row masked field for a client to set", () => {
    const parsed = leadUploadSchema.parse({
      rows: [{ ...one, masked: false } as typeof one],
      maskedSources: [],
    });
    expect("masked" in parsed.rows[0]).toBe(false);
  });
});

/**
 * One slice, as `appendLeadUpload()` judges it.
 *
 * ⚠ THE CAP HERE IS THE ONE THAT ACTUALLY PREVENTS THE ORIGINAL BUG, which is
 * why it is tested against the same constant the form slices by. A slice is a
 * whole Server Action body; if the server let through more rows than the browser
 * sends, a forged caller could reintroduce the 1 MB failure, and if the browser
 * sent more than the server allowed, every upload past one slice would be
 * refused. One constant, both sides.
 */
describe("leadChunkSchema", () => {
  const one = {
    source_name: "Google Ads",
    name: "Asha Rao",
    email: null,
    mobile: null,
    state: null,
    city: null,
    user_id: null,
    payment_status: null,
    candidate_id: null,
    programs: null,
    admission_status: null,
    ...NO_FORMAT,
  };

  it("accepts a full slice and refuses one row more", () => {
    const full = Array.from({ length: UPLOAD_CHUNK_ROWS }, () => one);
    expect(leadChunkSchema.safeParse({ rows: full }).success).toBe(true);
    expect(leadChunkSchema.safeParse({ rows: [...full, one] }).success).toBe(
      false,
    );
  });

  it("refuses an empty slice", () => {
    expect(leadChunkSchema.safeParse({ rows: [] }).success).toBe(false);
  });

});

/**
 * The slicer, and the guarantee the whole chunked upload rests on.
 *
 * ⚠ THIS SUITE IS WHY THE SLICER COUNTS BYTES AND NOT ROWS. The first version
 * of this feature cut slices at a flat 1,500 rows on the reasoning that a
 * nineteen-column row is "250–300 bytes". It is, on the client's CURRENT export,
 * where Programs, Admission Status and all eight Format columns arrive empty.
 * Populate them — a real name, a real email, a programme title, a counsellor —
 * and the row is about 620 bytes, so 1,500 of them is 928 KB: seven per cent
 * under the 1 MB Server Action body limit, which is the ORIGINAL BUG with a
 * higher threshold. It would have passed every test written against the
 * client's own file and failed the first full one.
 *
 * So the bound is measured, and these tests measure it on rows far worse than
 * any real file: the point is a guarantee that holds on a spreadsheet nobody
 * has seen yet.
 */
describe("sliceLeadRows", () => {
  /*
   * The nineteen field names, taken from `LEAD_COLUMNS` rather than written
   * out, so a twentieth column added to the import is covered by the
   * pathological case below without anybody remembering to add it here.
   */
  const LEAD_FIELDS = [
    ...new Set(Object.values(LEAD_COLUMNS)),
    "daat_attendance",
    "kuat_attendance",
  ] as LeadField[];

  const fill = (over: Partial<Record<LeadField, string | null>> = {}): LeadRow =>
    ({
    source_name: "Google Ads - Performance Max - Nov",
    name: "Ashalatha Ramchandra Rao",
    email: "ashalatha.ramchandra.rao@example.com",
    mobile: "+91-9876543210",
    state: "Gujarat",
    city: "Ahmedabad",
    user_id: "USR-00481927",
    payment_status: "Approved",
    candidate_id: "CAND-2026-00481927",
    programs: "B.Tech Computer Science and Engineering",
    admission_status: "Application Submitted",
    registration_date: "28/11/2026",
    verification_status: "Verified",
    form_initiated: "Yes",
    application_id: "APP-2026-0048192",
    counsellor_status: "Contacted",
    counsellor_name: "Priyanka Deshmukh",
    exam_given: "Yes",
    interview_given: "No",
    daat_attendance: "Present",
    kuat_attendance: "Absent",
    ...over,
  });

  const bytesOf = (slice: readonly LeadRow[]) =>
    new TextEncoder().encode(JSON.stringify(slice)).length;

  it("keeps every slice under the byte budget, on a densely populated file", () => {
    const rows = Array.from({ length: 20_000 }, () => fill());
    const slices = sliceLeadRows(rows);

    expect(slices.flat()).toHaveLength(rows.length);
    for (const slice of slices) {
      expect(bytesOf(slice)).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
    }
  });

  /*
   * The worst case the schema actually permits: every one of the nineteen cells
   * at MAX_CELL_LENGTH. No spreadsheet contains this, which is exactly why a
   * row-count slicer would never have been caught by a realistic fixture — at
   * 1,000 rows a slice this is 9.5 MB, nine times over the limit.
   */
  it("keeps every slice under the budget on pathological rows too", () => {
    const long = "x".repeat(MAX_CELL_LENGTH);
    const rows = Array.from({ length: 2_000 }, () =>
      fill(Object.fromEntries(LEAD_FIELDS.map((field) => [field, long]))),
    );
    const slices = sliceLeadRows(rows);

    expect(slices.flat()).toHaveLength(rows.length);
    for (const slice of slices) {
      expect(bytesOf(slice)).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
      // And it still makes progress rather than emitting empty slices.
      expect(slice.length).toBeGreaterThan(0);
    }
  });

  it("caps a slice at UPLOAD_CHUNK_ROWS when the rows are small", () => {
    // The client's real shape: nearly every column empty, so the byte budget
    // alone would pack thousands into one request.
    const sparse = Array.from({ length: UPLOAD_CHUNK_ROWS * 3 }, () =>
      fill(
        Object.fromEntries(
          LEAD_FIELDS.filter((f) => f !== "name" && f !== "source_name").map(
            (field) => [field, null],
          ),
        ),
      ),
    );
    const slices = sliceLeadRows(sparse);

    for (const slice of slices) {
      expect(slice.length).toBeLessThanOrEqual(UPLOAD_CHUNK_ROWS);
    }
    expect(slices.flat()).toHaveLength(sparse.length);
  });

  /*
   * ⚠ THE BUDGET IS IN BYTES AND `String.length` IS NOT, which on this app's
   * own data is a factor of three: one code unit per Devanagari character,
   * three bytes each on the wire. A slicer measuring `.length` would cut a
   * 500 KB slice that posts 1.5 MB — straight back over the limit, and only on
   * the files most likely to carry Hindi or Gujarati names. This is the test
   * that fails if the measurement ever goes back to counting characters.
   */
  it("measures UTF-8 bytes, not characters", () => {
    const devanagari = "अशलता रामचंद्र राव".repeat(8);
    const rows = Array.from({ length: 4_000 }, () =>
      fill({ name: devanagari, city: devanagari, programs: devanagari }),
    );
    const slices = sliceLeadRows(rows);

    expect(slices.flat()).toHaveLength(rows.length);
    for (const slice of slices) {
      expect(bytesOf(slice)).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
    }
    // And it really is the multi-byte text doing the work: these slices must be
    // far shorter than the same count of ASCII rows would give.
    const ascii = sliceLeadRows(Array.from({ length: 4_000 }, () => fill()));
    expect(slices.length).toBeGreaterThan(ascii.length);
  });

  it("loses nothing and reorders nothing", () => {
    // Identity, in order: the snapshot's rows are the spreadsheet's rows, and a
    // slicer that dropped the last partial slice would be invisible in a count
    // of slices.
    const rows = Array.from({ length: 2_345 }, (_, index) =>
      fill({ candidate_id: `C${index}` }),
    );
    const flat = sliceLeadRows(rows).flat();
    expect(flat).toHaveLength(rows.length);
    expect(flat.map((row) => row.candidate_id)).toEqual(
      rows.map((row) => row.candidate_id),
    );
  });

  it("returns nothing for no rows, rather than one empty slice", () => {
    // An empty slice would be an append the RPC refuses with a check_violation,
    // reported to an admin as a failed upload of a file that had no rows in it.
    expect(sliceLeadRows([])).toEqual([]);
  });

  /*
   * ⚠ THE BUDGET IS NOT SET BY THE BODY LIMIT ANY MORE, AND THIS IS WHERE THAT
   * IS WRITTEN DOWN. The number has been set by three different limits in turn
   * and each one was real:
   *
   *   500 KB kept every append inside Next's 1 MB Server Action cap and the
   *   client's 81,381-row file failed anyway, after eight or nine requests every
   *   time — a 488 KB body is buffered, expanded into ~862 objects of nineteen
   *   strings, cloned again by the server's re-validation and re-serialised for
   *   PostgREST, against the 128 MB a Cloudflare Worker isolate gets on every
   *   plan.
   *
   *   128 KB fixed that and met the opposite wall: ~322 rapid POSTs at one Next
   *   endpoint is a BURST, and from about part 220 Cloudflare's edge answered
   *   every attempt with HTTP 403. Migration 0101's retry was already live and
   *   could not help.
   *
   *   768 KB is this one, and it is not a fourth guess at the same trade-off.
   *   The rows no longer pass through the Worker at all — the browser inserts
   *   each slice straight into `lead_upload_chunks` under 0092 §2's RLS policy
   *   (`lead-upload-direct.ts`) — so the body limit, the isolate and the burst
   *   are all gone and the only thing left to balance is round trips.
   *
   * These assertions are the shape of that decision, so that a change which
   * re-introduced either wall fails HERE rather than three hundred requests into
   * somebody's afternoon.
   */
  it("keeps the slice count low enough that no burst reaches the edge", () => {
    /*
     * ⚠ THE SECOND WALL, IN ARITHMETIC. ~322 requests drew a 403; this holds the
     * count for the client's real export inside a hundred, which is the same
     * order as the ~95 that never drew one. Measured on their file's shape — a
     * sparse export where only the first columns are populated — because that is
     * the file that failed.
     */
    const sparse = Array.from({ length: 80_000 }, () =>
      fill(
        Object.fromEntries(
          LEAD_FIELDS.filter((f) => f !== "name" && f !== "source_name").map(
            (f) => [f, null],
          ),
        ) as Partial<Record<LeadField, string | null>>,
      ),
    );
    expect(sliceLeadRows(sparse).length).toBeLessThanOrEqual(100);

    /*
     * ⚠ AND THE ROW CAP IS WHAT BINDS, WHICH IS DELIBERATE. The byte budget is
     * the guarantee; the row count is the control. If the budget ever drops
     * below a thousand dense rows the bound silently becomes the byte one and
     * the slice count doubles, which is the direction the 403 lies in.
     */
    expect(
      bytesOf(Array.from({ length: UPLOAD_CHUNK_ROWS }, () => fill())),
    ).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
  });

  it("keeps the ceiling a ceiling, in step with the budget", () => {
    // Twice the budget: a slice carrying one oversized row is larger than
    // intended but still a request the database will take.
    expect(MAX_CHUNK_BYTES).toBeGreaterThanOrEqual(UPLOAD_CHUNK_BYTES * 2);
    /*
     * ⚠ AND THE SINGLE-REQUEST PATH'S LIMIT IS STILL REAL, which is why 1 MB is
     * named here rather than deleted. `replaceLeads()` next door posts its rows
     * as ONE Server Action body and is still capped by it; what changed is that
     * the STAGED path no longer goes anywhere near a Server Action. A budget
     * above the body limit would therefore be fine for staging and is pinned
     * anyway, because the two paths share this slicer.
     */
    const BODY_LIMIT = 1_048_576;
    expect(UPLOAD_CHUNK_BYTES).toBeLessThan(BODY_LIMIT);
  });

  /*
   * ⚠ THE ONE-ROW EXCEPTION, WHICH THE SLICER'S COMMENT USED TO WAVE AWAY. A
   * slice must carry at least one row or the loop never terminates, so a row
   * bigger than the whole budget goes up alone in a slice that exceeds it. The
   * old reasoning for why that was fine — "a row is capped at 19 ×
   * MAX_CELL_LENGTH ≈ 9.5 KB" — counted CHARACTERS and called them bytes, on a
   * file whose whole point is text that is three bytes a character.
   *
   * Driven with an explicit small budget, because at the real one no row the
   * schema permits can trigger it — which is the next test.
   */
  it("puts a row larger than the budget in a slice of its own", () => {
    const long = "x".repeat(MAX_CELL_LENGTH);
    const fat = fill(Object.fromEntries(LEAD_FIELDS.map((f) => [f, long])));
    const rows = [fill(), fat, fill(), fill()];

    // A budget below one fat row but above two thin ones.
    const slices = sliceLeadRows(rows, 2_000, UPLOAD_CHUNK_ROWS);

    expect(slices.flat()).toHaveLength(rows.length);
    const alone = slices.find((slice) => slice.includes(fat));
    expect(alone).toHaveLength(1);
  });

  /*
   * ⚠ THE GUARANTEE THAT MAKES THE PARSE-TIME CHECK UNREACHABLE, AND IT IS THE
   * ASSERTION TO KEEP. `parseLeadSheet()` refuses a file carrying a row larger
   * than `MAX_CHUNK_BYTES`; nothing the schema can produce is that large, so
   * that branch cannot fire today. This is what holds it that way: raise
   * `MAX_CELL_LENGTH` far enough and THIS fails, here, instead of an admin
   * meeting an unpostable request part-way through a replace.
   *
   * The widest conceivable row is every one of the nineteen cells at the cap in
   * three-byte characters — worse than any real file, since a cell that long is
   * already pathological and one in Devanagari throughout is not a thing.
   */
  it("cannot be handed a row too large for the ceiling, by construction", () => {
    // U+0905 is three bytes in UTF-8 and one UTF-16 code unit — the exact shape
    // the byte budget's own comment warns about.
    const widest = "अ".repeat(MAX_CELL_LENGTH);
    const row = fill(Object.fromEntries(LEAD_FIELDS.map((f) => [f, widest])));

    expect(rowBytes(row)).toBeLessThan(MAX_CHUNK_BYTES);
    expect(rowIsOversized(row)).toBe(false);
    expect(oversizedRowIn([fill(), row, fill()])).toBe(-1);
  });

  it("finds the first unpostable row, and only measures the suspicious ones", () => {
    const long = "x".repeat(MAX_CELL_LENGTH);
    const fat = fill(Object.fromEntries(LEAD_FIELDS.map((f) => [f, long])));

    // Against a ceiling smaller than that row, it is the second one that fails.
    expect(oversizedRowIn([fill(), fat, fat], 2_000)).toBe(1);
    expect(rowIsOversized(fat, 2_000)).toBe(true);
    expect(rowIsOversized(fill(), 2_000)).toBe(false);
    // Nothing at all is oversized against the real ceiling.
    expect(oversizedRowIn([fill(), fat, fat])).toBe(-1);
  });

  /*
   * ⚠ AND IT STILL FITS 0092'S SLICE BACKSTOP, WHICH IS WHY THIS NEEDED NO
   * MIGRATION. `v_max_chunks` in `lead_upload_append()` is 2,000; shrinking the
   * budget multiplies the slice count, so "no migration needed" is an arithmetic
   * claim and arithmetic claims are the ones that quietly stop being true.
   * Measured on DENSE rows — the worst realistic case — and extrapolated to the
   * app's own `MAX_UPLOAD_ROWS`.
   */
  it("cannot produce more slices than 0092's backstop allows", () => {
    const V_MAX_CHUNKS = 2_000;
    const sample = Array.from({ length: 20_000 }, () => fill());
    const slices = sliceLeadRows(sample);

    const atTheCap = Math.ceil((slices.length / sample.length) * MAX_UPLOAD_ROWS);
    expect(atTheCap).toBeLessThan(V_MAX_CHUNKS);
  });
});

/* ------------------------------------------------------------------ */
/* What the file said that we could not read, and what it said twice     */
/* ------------------------------------------------------------------ */

/**
 * One data row under `HEADER`, for the two suites below.
 *
 * Declared here rather than reusing the `row()` inside the earlier describe
 * block, which is scoped to it — and deliberately not hoisted into a shared
 * fixture, because these two suites care about the SHAPE of the row (its
 * identity, and the header above it) rather than about any particular value in
 * it, and a shared builder would invite a later test to change a value and
 * silently move a duplicate count.
 */
const ELEVEN_ROW = [
  "Asha Rao",
  "asha@example.com",
  "`+91-9876543210",
  "Gujarat",
  "Ahmedabad",
  "U1",
  "Google Ads",
  "Payment Approved",
  "C1",
  "B.Tech CSE",
  "Admitted",
];

/**
 * ⚠ THE CLASS OF BUG BEHIND "PROGRAM COMES UP EMPTY AFTER UPLOAD".
 *
 * `headerColumnsIn()` skips a heading that matches no entry in `LEAD_COLUMNS`,
 * and nothing downstream misses a field that is not in `REQUIRED_COLUMNS` — so
 * before this, a file headed "Program" rather than "Programs" imported cleanly
 * with that column blank in every row and reported no error of any kind. The
 * alias is there now, but an alias can only ever be added for a spelling
 * somebody has already been bitten by; what closes the CLASS is that the parse
 * reports what it could not place, so the next unknown heading is visible to
 * the admin holding the file, on the screen before the irreversible replace.
 */
describe("parseLeadSheet: unrecognised headings", () => {
  it("names a heading it could not place, verbatim", () => {
    const result = parseLeadSheet([
      [...HEADER, "Counselor Status", "Lead Score"],
      [...ELEVEN_ROW, "Contacted", "88"],
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // VERBATIM, because the admin is comparing this against the spreadsheet
    // open beside them — the normalised form is for matching, not for showing.
    expect(result.unrecognisedHeadings).toEqual([
      "Counselor Status",
      "Lead Score",
    ]);
    // ⚠ AND THE UPLOAD STILL PROCEEDS. This module never refuses a file over a
    // column it has no use for; the warning informs and gets out of the way.
    expect(result.rows).toHaveLength(1);
  });

  it("is empty when every heading is recognised", () => {
    const result = parseLeadSheet([HEADER, ELEVEN_ROW]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("is empty for the nineteen-column file, Format columns and all", () => {
    const result = parseLeadSheet([
      FORMAT_HEADER,
      [
        ...ELEVEN_ROW,
        "28/11/2026",
        "Verified",
        "Yes",
        "APP-1",
        "Contacted",
        "Rahul Mehta",
        "Yes",
        "NA",
      ],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("says nothing about a blank cell in the header row", () => {
    /*
     * The spanned half of a merged heading is a styled EMPTY cell, which Excel
     * and this app's own writer both produce. It is not a column anybody
     * dropped, so naming it would send an admin hunting for a problem that does
     * not exist.
     */
    const result = parseLeadSheet([
      [...HEADER, "", "   "],
      [...ELEVEN_ROW, "", ""],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("says nothing about a RECOGNISED heading that lost the first-wins contest", () => {
    /*
     * ⚠ THE DISTINCTION THAT MAKES THIS USEFUL RATHER THAN NOISY. A merged cell
     * can leave a second copy of a heading behind, and `headerColumnsIn()` is
     * first-wins per FIELD — so the duplicate column is NOT in `columns`. But
     * nothing was dropped: the leftmost "Programs" was read. The test has to be
     * "does this text map to a field at all", not "is this column in
     * `columns`", and getting it backwards would print a warning over a file
     * that imported perfectly.
     */
    const result = parseLeadSheet([
      [...HEADER, "Programs"],
      [...ELEVEN_ROW, ""],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("mentions a repeated unknown heading once", () => {
    const result = parseLeadSheet([
      [...HEADER, "Lead Score", "Lead Score"],
      [...ELEVEN_ROW, "88", "91"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual(["Lead Score"]);
  });

  it("reads the heading list off the SAME row the columns came from", () => {
    /*
     * A title line above the real header is routine. If the headings were read
     * off row 0 while the columns were taken from row 2, the warning would
     * describe a different line than the one that was parsed — and would
     * reliably name the title itself as an unrecognised column.
     */
    const result = parseLeadSheet([
      ["Meritto Lead Export", "", ""],
      [],
      [...HEADER, "Lead Score"],
      [...ELEVEN_ROW, "88"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual(["Lead Score"]);
  });

  it("no longer names Program, which is the heading that caused this", () => {
    const header = [...HEADER];
    header[9] = "Program";
    const result = parseLeadSheet([header, ELEVEN_ROW]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.unrecognisedHeadings).toEqual([]);
    // And the value lands, which is the whole complaint.
    expect(result.rows[0].programs).toBe("B.Tech CSE");
  });
});

/**
 * ⚠ COUNTED, NEVER REMOVED. The snapshot mirrors the export and
 * `candidate_id`/`application_id` are deliberately not keys (0081), so two
 * identical rows are two leads exactly as the spreadsheet says them. What was
 * wrong was that nothing SAID so: an accidentally duplicated block inflated
 * every count on every screen with no way to tell that from real volume.
 */
describe("parseLeadSheet: duplicate rows", () => {
  it("counts an identical row and keeps both", () => {
    const result = parseLeadSheet([HEADER, ELEVEN_ROW, ELEVEN_ROW, ELEVEN_ROW]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicates).toBe(2);
    // ⚠ KEPT. Three rows in, three rows out.
    expect(result.rows).toHaveLength(3);
  });

  it("is zero when every row differs", () => {
    const second = [...ELEVEN_ROW];
    second[8] = "C2";
    const result = parseLeadSheet([HEADER, ELEVEN_ROW, second]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicates).toBe(0);
  });

  it("judges a duplicate in the NORMALISED form, not the spreadsheet's", () => {
    /*
     * Two rows differing only in trailing whitespace, or in the leading
     * backtick Meritto writes to force a cell to text, ARE the same lead once
     * `cell` has normalised them — and it is the normalised form that reaches
     * the database, so that is the form a duplicate has to be judged in.
     */
    const spaced = ELEVEN_ROW.map((value) => `${value}  `);
    const result = parseLeadSheet([HEADER, ELEVEN_ROW, spaced]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicates).toBe(1);
    expect(result.rows).toHaveLength(2);
  });

  it("does not count a blank row as a duplicate of another blank row", () => {
    // A row of nothing is SKIPPED, not duplicated — it never reaches the
    // fingerprint — so the two counts stay about different things.
    const blank = HEADER.map(() => "");
    const result = parseLeadSheet([HEADER, ELEVEN_ROW, blank, blank]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toBe(2);
    expect(result.duplicates).toBe(0);
  });

  it("counts a duplicate of an UNASSIGNED row too", () => {
    // Two blank-SOU rows for the same person are two Unassigned leads, and the
    // admin has no mapping screen to notice them on — so the receipt is the
    // only place it can be said.
    const orphan = [...ELEVEN_ROW];
    orphan[6] = "";
    const result = parseLeadSheet([HEADER, orphan, orphan]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicates).toBe(1);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((row) => row.source_name === null)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Characters the database cannot store                                 */
/* ------------------------------------------------------------------ */

/**
 * The cell cleaner, and the one way a cell's CONTENT could still fail a file.
 *
 * ⚠ EVERY OTHER GUARD IN THE SCHEMA TRUNCATES OR NORMALISES. This was the hole:
 * Postgres `text` cannot hold a NUL, so `jsonb` refuses one, so a single
 * invisible byte anywhere in an 80,000-row export failed the slice it travelled
 * in — and with it the whole upload, reported as "We could not send part of that
 * upload" with no row named and nothing to act on.
 *
 * ⚠ AND IT ARRIVES FROM A REAL FILE RATHER THAN A FORGED ONE. `decodeXml()`
 * expands numeric character references with `String.fromCodePoint`, so a cell
 * written `&#x0;` in the sheet XML becomes an actual U+0000 — which is why the
 * end-to-end case below goes through `readSheetGrid()` on real bytes rather than
 * poking the string in by hand.
 */
describe("stripUnstorableCharacters", () => {
  it("removes a NUL, which is the character jsonb refuses outright", () => {
    expect(stripUnstorableCharacters("Asha\u0000Rao")).toBe("AshaRao");
    expect(hasUnstorableCharacters("Asha\u0000Rao")).toBe(true);
  });

  it("removes the other C0 controls, DEL and C1", () => {
    expect(
      stripUnstorableCharacters("A\u0001B\u0008C\u001FD\u007FE\u009FF"),
    ).toBe("ABCDEF");
  });

  it("keeps tab, newline and carriage return", () => {
    // Real whitespace, storable, and a multi-line address cell is a thing the
    // client's exports contain. Removing them would change data, not clean it.
    const address = "12 MG Road\r\n\tAhmedabad";
    expect(stripUnstorableCharacters(address)).toBe(address);
    expect(hasUnstorableCharacters(address)).toBe(false);
  });

  it("keeps a well-formed surrogate pair and drops a lone one", () => {
    // The alternation order is the whole algorithm: a valid pair matches first
    // and survives. Written the other way round it would halve every emoji.
    expect(stripUnstorableCharacters("Asha 🎓 Rao")).toBe("Asha 🎓 Rao");
    expect(hasUnstorableCharacters("Asha 🎓 Rao")).toBe(false);

    expect(stripUnstorableCharacters("Asha\uD800Rao")).toBe("AshaRao");
    expect(stripUnstorableCharacters("Asha\uDC00Rao")).toBe("AshaRao");
    expect(hasUnstorableCharacters("Asha\uD800Rao")).toBe(true);
  });

  it("leaves ordinary text, Devanagari included, exactly as it was", () => {
    const name = "अशलता रामचंद्र राव";
    expect(stripUnstorableCharacters(name)).toBe(name);
    expect(hasUnstorableCharacters(name)).toBe(false);
  });
});

describe("cell: cleaning and the length cap", () => {
  const parseOne = (values: Record<string, unknown>) => {
    const parsed = leadRowSchema.safeParse(values);
    expect(parsed.success).toBe(true);
    return parsed.success ? parsed.data : null;
  };

  it("cleans and keeps the row rather than refusing it", () => {
    // The module's whole stance: normalise, never refuse. A control character
    // must not be the thing that costs somebody an 80,000-row upload.
    const row = parseOne({ name: "Asha\u0000 Rao", source_name: "Website" });
    expect(row?.name).toBe("Asha Rao");
  });

  it("collapses a cell of nothing but control characters to null", () => {
    // `trim()` does not remove a NUL, so without the strip running BEFORE the
    // final trim this would be a string of invisible bytes: neither blank nor
    // useful, and stored.
    expect(parseOne({ name: "\u0000\u0001\u0002" })?.name).toBeNull();
  });

  it("strips before the cap, so the cap spends its budget on real text", () => {
    // 20 NULs then 500 real characters. Capping first would keep 480 of them.
    const value = "\u0000".repeat(20) + "x".repeat(MAX_CELL_LENGTH);
    expect(parseOne({ name: value })?.name).toBe("x".repeat(MAX_CELL_LENGTH));
  });

  it("never leaves half a surrogate pair behind at the cap", () => {
    /*
     * ⚠ THE CUT CAN MANUFACTURE THE VERY THING THE STRIP REMOVES.
     * `MAX_CELL_LENGTH` counts UTF-16 code units and an emoji is two of them, so
     * a cell whose 500th and 501st units are one character's pair is cut through
     * the middle — leaving a lone high surrogate as the last unit, which is
     * unstorable for exactly the reason `&#xD800;` is. This arrives from an
     * ordinary name with an emoji in it, not from a malformed file.
     */
    const value = "x".repeat(MAX_CELL_LENGTH - 1) + "🎓" + "y".repeat(10);
    const name = parseOne({ name: value })?.name ?? "";

    expect(name).toHaveLength(MAX_CELL_LENGTH - 1);
    expect(hasUnstorableCharacters(name)).toBe(false);
    expect(name.endsWith("x")).toBe(true);
  });
});

describe("parseLeadSheet: rows that were cleaned", () => {
  const withName = (name: string) => {
    const row = Array(HEADER.length).fill("");
    row[0] = name;
    row[6] = "Website";
    return row;
  };

  it("imports a row with a NUL in it, cleaned, and says it did", () => {
    const result = parseLeadSheet([HEADER, withName("Asha\u0000 Rao")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.cleaned).toBe(1);
    expect(result.skipped).toBe(0);
  });

  it("counts a row once however many of its cells were dirty", () => {
    const row = withName("Asha\u0000 Rao");
    row[4] = "Ahmed\u0001abad";
    const result = parseLeadSheet([HEADER, row]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cleaned).toBe(1);
  });

  it("counts nothing at all for an emoji", () => {
    // A well-formed pair is KEPT, so reporting it would invent a problem: the
    // admin would read "1 row cleaned" about a file nothing was done to.
    const result = parseLeadSheet([HEADER, withName("Asha 🎓 Rao")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cleaned).toBe(0);
  });

  it("does not count a row it skipped for being blank", () => {
    // Otherwise `skipped` and `cleaned` would add up to more than the file, and
    // the two numbers sit in the same sentence on the confirm screen.
    const blank = Array(HEADER.length).fill("");
    blank[0] = "\u0000";
    const result = parseLeadSheet([HEADER, withName("Asha Rao"), blank]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toBe(1);
    expect(result.cleaned).toBe(0);
  });

  it("reports nothing cleaned for an ordinary file", () => {
    const result = parseLeadSheet([HEADER, withName("Asha Rao")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cleaned).toBe(0);
  });

  /*
   * ⚠ THE END-TO-END HALF, FROM REAL .xlsx BYTES, because a test that pokes the
   * character straight into a string proves the cleaner works and nothing about
   * whether the character can get that far. `readSheetGrid()` is a regex reader
   * over the sheet XML with no character filtering of its own, so whatever a
   * shared string holds reaches the grid verbatim — this is the route, taken.
   *
   * Two ways in, and only one of them can be built from this helper: a control
   * character sitting in the shared string as itself (asserted here), and
   * `&#x0;` written as an entity, which `decodeXml()` expands with
   * `String.fromCodePoint` into exactly the same U+0000. `buildWorkbook()`
   * escapes its cell values, so the entity form cannot be injected through it —
   * it would arrive as the literal text — and faking it by hand-writing the XML
   * would test this file's own escaping rather than the reader.
   */
  it("cleans a NUL that arrived in the spreadsheet's own bytes", () => {
    const bytes = buildWorkbook([
      HEADER,
      ["Asha\u0000 Rao", "", "", "", "", "", "Website"],
    ]);
    const grid = readSheetGrid(bytes);

    // The reader really did hand it over uncleaned — otherwise the rest of this
    // test would pass for the wrong reason.
    expect(grid[1][0]).toContain("\u0000");

    const result = parseLeadSheet(grid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.cleaned).toBe(1);
  });

  /*
   * ⚠ AND THE ROW HAS TO BE ONE AN APPEND WILL TAKE, which is the whole point of
   * the exercise. `leadChunkSchema` is what `appendLeadUpload()` re-validates a
   * slice with, so a row that passes it is a row that reaches the RPC — and the
   * assertion that no value still carries an unstorable character is the nearest
   * a unit test can honestly get to "and Postgres accepted it".
   */
  it("produces a slice the append schema accepts, with nothing unstorable left", () => {
    const dirty = withName("Asha\u0000 Rao");
    dirty[4] = "Ahmed\uD800abad";
    const result = parseLeadSheet([HEADER, dirty]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    for (const slice of sliceLeadRows(result.rows)) {
      expect(leadChunkSchema.safeParse({ rows: slice }).success).toBe(true);
      for (const row of slice) {
        for (const value of Object.values(row)) {
          if (value !== null) expect(hasUnstorableCharacters(value)).toBe(false);
        }
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* A staged batch is complete before it is committed                    */
/* ------------------------------------------------------------------ */

/**
 * The one thing migration 0101 gives up, and the check that covers it.
 *
 * ⚠ THIS REPLACES `resumeDecision()`, WHOSE PROBLEM 0101 DELETED RATHER THAN
 * SOLVED. That guard answered "did the append that threw already commit its
 * insert?", because `lead_upload_append()` numbered each slice `max(seq) + 1`
 * ITSELF (0092 §4c) — so a re-sent slice arrived as the NEXT number, inserted
 * cleanly, and the unique `(batch_id, seq)` constraint had nothing to refuse.
 * An isolate terminated AFTER its insert committed and BEFORE its response was
 * written would be staged twice and written twice into the snapshot, with a
 * receipt that agreed with itself.
 *
 * 0101 moves the number to the CALLER and inserts `on conflict on constraint
 * lead_upload_chunks_seq_unique do nothing`, so a re-send of slice 219 writes
 * nothing whatever has happened before it. The question is unaskable, the
 * read-back is gone from the retry path, and the retry is a plain loop.
 *
 * ⚠ WHAT IT GIVES UP IS CONTIGUITY. `max(seq) + 1` could not leave a GAP; a
 * caller naming its own numbers can, and `lead_upload_commit()` aggregates
 * whatever is staged in `seq` order — so a batch missing slice 140 commits as a
 * snapshot quietly SHORT by 250 rows. That is the worst shape a failure can
 * take, because it looks like a success. The form asks once, after the last
 * append and before the irreversible swap.
 *
 * Tested rather than reasoned about for `resumeDecision()`'s reason: the failure
 * cannot be reproduced by hand, and a guard nobody can exercise is a guard
 * nobody can trust.
 */
describe("stagedBatchIsComplete", () => {
  it("accepts a batch holding exactly what was sent", () => {
    expect(stagedBatchIsComplete(0, 0)).toBe(true);
    expect(stagedBatchIsComplete(1, 1)).toBe(true);
    expect(stagedBatchIsComplete(370, 370)).toBe(true);
  });

  it("refuses a batch missing a slice", () => {
    // The gap a client-assigned sequence makes possible, and the whole reason
    // this is asked before the commit rather than after it.
    expect(stagedBatchIsComplete(369, 370)).toBe(false);
    expect(stagedBatchIsComplete(0, 1)).toBe(false);
    expect(stagedBatchIsComplete(0, 370)).toBe(false);
  });

  it("refuses a batch holding more than was sent", () => {
    // Two uploads sharing a batch, or a slice counted that we never posted.
    // There is no safe reading of it, and committing would write somebody
    // else's rows into this snapshot.
    expect(stagedBatchIsComplete(371, 370)).toBe(false);
    expect(stagedBatchIsComplete(5, 0)).toBe(false);
  });

  it("refuses a count that is not a whole number of slices", () => {
    // A NaN must never be read as a match: "could not tell" and "all there"
    // lead to opposite decisions about an irreversible replace.
    expect(stagedBatchIsComplete(Number.NaN, 0)).toBe(false);
    expect(stagedBatchIsComplete(0, Number.NaN)).toBe(false);
    expect(stagedBatchIsComplete(-1, -1)).toBe(false);
    expect(stagedBatchIsComplete(1.5, 1.5)).toBe(false);
  });

  /*
   * ⚠ THE WHOLE POINT, AS A SEQUENCE: an append fails on part k, is retried,
   * and the slice lands exactly once however many attempts it took — so the
   * count at the end equals the number of parts and the check passes. Walked
   * end to end because "idempotent append" and "complete batch" are only
   * correct together.
   */
  it("passes after a run of retried appends that each landed once", () => {
    const parts = 6;
    const staged = new Set<number>();
    let requests = 0;

    for (let index = 0; index < parts; index += 1) {
      // Every other part "fails" twice before succeeding. Each attempt posts
      // the SAME seq, and 0101's `on conflict do nothing` makes a repeat a
      // no-op — modelled here by a Set, which is exactly what a unique
      // constraint is.
      const attempts = index % 2 === 0 ? 3 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        requests += 1;
        staged.add(index);
      }
    }

    // Twelve requests, six slices: three parts took three attempts each and
    // three took one. The six repeats wrote nothing.
    expect(requests).toBe(3 * 3 + 3 * 1);
    expect(staged.size).toBe(parts);
    expect(stagedBatchIsComplete(staged.size, parts)).toBe(true);
  });

  /*
   * ⚠ AND THE SAME WALK WITH ONE SLICE LOST — the gap this check exists for.
   * Nothing in the form produces it, which is why it is modelled here rather
   * than waited for.
   */
  it("refuses when one slice of the run never landed", () => {
    const parts = 6;
    const staged = new Set<number>();
    for (let index = 0; index < parts; index += 1) {
      if (index !== 3) staged.add(index);
    }
    expect(staged.size).toBe(parts - 1);
    expect(stagedBatchIsComplete(staged.size, parts)).toBe(false);
  });
});

/**
 * Migration 0108. Two OPTIONAL columns from LeadOps: present is carried
 * verbatim, absent is null, and neither ever refuses or changes a file.
 */
describe("DAAT and KUAT attendance", () => {
  it("matches the heading whatever its case, spacing or separators", () => {
    for (const exam of ["DAAT", "KUAT"] as const) {
      const field = `${exam.toLowerCase()}_attendance`;
      for (const heading of [
        `${exam} Attendance`,
        `${exam.toLowerCase()} attendance`,
        `  ${exam}   ATTENDANCE : `,
        `${exam}_Attendance`,
        `${exam}-attendance`,
        `${exam} - Attendance`,
        `${exam}Attendance`,
        `${exam}\u00A0Attendance`,
        exam,
      ]) {
        expect(leadFieldFor(heading), heading).toBe(field);
      }
    }
  });

  it("matches the whole heading and never a part of one", () => {
    for (const heading of [
      "DAAT Score",
      "KUAT Attendance Date",
      "Attendance",
      "Pre DAAT",
      "",
    ]) {
      expect(leadFieldFor(heading), heading).toBeUndefined();
    }
    // The looser match is these two columns' alone.
    expect(leadFieldFor("Registered_Name")).toBeUndefined();
    expect(leadFieldFor("Payment-Status")).toBeUndefined();
  });

  it("carries each value as-is, on its own row, and leaves the other null", () => {
    const result = parseLeadSheet([
      [...HEADER, "DAAT Attendance", "KUAT_Attendance"],
      [...ELEVEN_ROW, "Present", ""],
      [...ELEVEN_ROW, "", "absent (Slot 2)"],
      [...ELEVEN_ROW, "", ""],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.rows.map((row) => [row.daat_attendance, row.kuat_attendance]),
    ).toEqual([
      ["Present", null],
      [null, "absent (Slot 2)"],
      [null, null],
    ]);
    expect(result.unrecognisedHeadings).toEqual([]);
  });

  it("changes nothing about a file that has neither column", () => {
    const without = parseLeadSheet([HEADER, ELEVEN_ROW]);
    const withBoth = parseLeadSheet([
      [...HEADER, "DAAT Attendance", "KUAT Attendance"],
      [...ELEVEN_ROW, "", ""],
    ]);
    expect(without.ok).toBe(true);
    if (!without.ok) return;
    expect(without.rows[0].daat_attendance).toBeNull();
    expect(without.rows[0].kuat_attendance).toBeNull();
    expect(without).toEqual(withBoth);
  });
});
