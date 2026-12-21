import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { buildWorkbook, buildWorkbookSheets, type SheetSpec } from "@/lib/xlsx";

/**
 * `buildWorkbookSheets()` — the multi-sheet writer the Registered Institutes
 * Report's four-sheet download needed, and the byte-identity its arrival must
 * not disturb.
 *
 * ⚠ THE FIRST BLOCK IS THE WHOLE REASON THIS SUITE EXISTS. `buildWorkbook` is
 * now `buildWorkbookSheets([spec])`, and two existing suites
 * (`activity-export.test.ts`, `activity-grid-bands.test.ts`) compare exports
 * BYTE FOR BYTE rather than opening them. Those would catch a regression, but
 * they would report it as "the activity export changed", which is the wrong
 * place to go looking. This says it where the change is.
 */

const entries = (bytes: Uint8Array) => unzipSync(bytes);
const part = (bytes: Uint8Array, name: string) =>
  strFromU8(entries(bytes)[name] as Uint8Array);

const SHEET: SheetSpec = {
  name: "One",
  rows: [
    ["Heading", "Count"],
    ["Alpha", 1],
    ["Beta", null],
  ],
  boldRows: [0],
  widths: [20, 10],
  freezeRows: 1,
};

describe("buildWorkbook is the n=1 case and is byte-identical", () => {
  it("emits exactly what buildWorkbookSheets emits for one sheet", () => {
    expect(buildWorkbook(SHEET)).toEqual(buildWorkbookSheets([SHEET]));
  });

  it("still names the single worksheet sheet1.xml on rId1, styles on rId2", () => {
    const bytes = buildWorkbook(SHEET);
    const rels = part(bytes, "xl/_rels/workbook.xml.rels");
    expect(rels).toContain('Id="rId1"');
    expect(rels).toContain("Target=\"worksheets/sheet1.xml\"");
    expect(rels).toContain('Id="rId2"');
    expect(rels).toContain('Target="styles.xml"');
    expect(Object.keys(entries(bytes))).toContain("xl/worksheets/sheet1.xml");
  });

  it("is still deterministic for the same input", () => {
    expect(buildWorkbook(SHEET)).toEqual(buildWorkbook(SHEET));
  });
});

describe("buildWorkbookSheets", () => {
  const four: SheetSpec[] = [
    { name: "Rows", rows: [["a"]] },
    { name: "Reps", rows: [["b"]] },
    { name: "Campus", rows: [["c"]] },
    { name: "State", rows: [["d"]] },
  ];

  it("writes one worksheet part per sheet", () => {
    const names = Object.keys(entries(buildWorkbookSheets(four)));
    expect(names).toContain("xl/worksheets/sheet1.xml");
    expect(names).toContain("xl/worksheets/sheet2.xml");
    expect(names).toContain("xl/worksheets/sheet3.xml");
    expect(names).toContain("xl/worksheets/sheet4.xml");
    expect(names).not.toContain("xl/worksheets/sheet5.xml");
  });

  it("lists every sheet in workbook.xml, in order, with its own sheetId", () => {
    const book = part(buildWorkbookSheets(four), "xl/workbook.xml");
    expect(book).toContain('<sheet name="Rows" sheetId="1" r:id="rId1"/>');
    expect(book).toContain('<sheet name="Reps" sheetId="2" r:id="rId2"/>');
    expect(book).toContain('<sheet name="Campus" sheetId="3" r:id="rId3"/>');
    expect(book).toContain('<sheet name="State" sheetId="4" r:id="rId4"/>');
    // Order, not just presence: Excel shows the tabs in this order and the
    // client's brief numbers the four sheets.
    expect(book.indexOf("Rows")).toBeLessThan(book.indexOf("Reps"));
    expect(book.indexOf("Reps")).toBeLessThan(book.indexOf("Campus"));
    expect(book.indexOf("Campus")).toBeLessThan(book.indexOf("State"));
  });

  it("declares a content-type Override for every worksheet part", () => {
    const types = part(buildWorkbookSheets(four), "[Content_Types].xml");
    for (const n of [1, 2, 3, 4]) {
      expect(types).toContain(`PartName="/xl/worksheets/sheet${n}.xml"`);
    }
    // Excel refuses the whole file when a part has no declared type, so this is
    // all-or-nothing rather than a per-sheet failure.
    expect(types).toContain('PartName="/xl/styles.xml"');
  });

  it("puts styles AFTER the worksheets in the relationship ids", () => {
    const rels = part(buildWorkbookSheets(four), "xl/_rels/workbook.xml.rels");
    expect(rels).toContain(
      'Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"',
    );
  });

  it("keeps each sheet's own rows, freezes and merges", () => {
    const bytes = buildWorkbookSheets([
      { name: "A", rows: [["first"]], freezeRows: 1 },
      {
        name: "B",
        rows: [["band", null], ["x", "y"]],
        merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }],
      },
    ]);
    expect(part(bytes, "xl/worksheets/sheet1.xml")).toContain("first");
    expect(part(bytes, "xl/worksheets/sheet1.xml")).toContain("<pane");
    expect(part(bytes, "xl/worksheets/sheet2.xml")).toContain("<mergeCell");
    // Sheet 1 has no merge of its own and must not inherit sheet 2's.
    expect(part(bytes, "xl/worksheets/sheet1.xml")).not.toContain("<mergeCell");
  });

  /**
   * ⚠ A COLLISION IS REACHABLE FROM ORDINARY INPUT, not only from a mistake:
   * `sheetName()` truncates at 31 characters, so two distinct long names become
   * one. Excel refuses the WHOLE FILE for a duplicate sheet name — the same
   * all-or-nothing failure as an illegal character — so this must not be left
   * to chance.
   */
  it("makes duplicate sheet names unique rather than emitting an unopenable file", () => {
    const book = part(
      buildWorkbookSheets([
        { name: "Summary", rows: [["a"]] },
        { name: "Summary", rows: [["b"]] },
        { name: "Summary", rows: [["c"]] },
      ]),
      "xl/workbook.xml",
    );
    expect(book).toContain('name="Summary"');
    expect(book).toContain('name="Summary 2"');
    expect(book).toContain('name="Summary 3"');
  });

  it("keeps a de-duplicated name inside Excel's 31-character limit", () => {
    const long = "Representative-Wise Summary For Everyone";
    const book = part(
      buildWorkbookSheets([
        { name: long, rows: [["a"]] },
        { name: long, rows: [["b"]] },
      ]),
      "xl/workbook.xml",
    );
    const names = [...book.matchAll(/name="([^"]+)"/g)].map((m) => m[1] as string);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(31);
  });

  it("refuses a workbook with no sheets rather than writing a broken one", () => {
    expect(() => buildWorkbookSheets([])).toThrow(/at least one sheet/i);
  });
});
