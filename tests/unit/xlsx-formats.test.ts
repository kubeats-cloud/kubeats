import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  buildWorkbook,
  excelDateSerial,
  excelDayFraction,
  type SheetSpec,
} from "@/lib/xlsx";

/**
 * The writer's number formats and autofilter — §6 of the consolidated
 * institute-activity report, at the level the writer is responsible for.
 *
 * ⚠ WHAT THIS SUITE IS REALLY FOR IS THE SHEETS THAT USE NEITHER. `styles.xml`
 * is a package part shared by every sheet in a workbook, so three extra
 * `numFmt` entries would have changed the bytes of every export in the app —
 * and `activity-grid-bands.test.ts` pins an exact SHA-256 precisely to catch a
 * change that was supposed to be additive and was not. The conditional in
 * `stylesXml()` is what keeps that guarantee true, and the first block here is
 * what keeps the conditional honest.
 *
 * The rest is the part Excel is unforgiving about: a cell carrying a serial has
 * to point at the right `cellXfs` index, and `<autoFilter>` has to sit between
 * `sheetData` and `mergeCells` or the whole FILE is refused rather than the
 * element ignored.
 */

const part = (bytes: Uint8Array, name: string) =>
  strFromU8(unzipSync(bytes)[name] as Uint8Array);

const PLAIN: SheetSpec = {
  name: "Plain",
  rows: [
    ["Heading", "Count"],
    ["Alpha", 1],
  ],
  boldRows: [0],
};

const FORMATTED: SheetSpec = {
  name: "Formatted",
  rows: [
    ["Date", "Time", "Duration"],
    [
      { value: excelDateSerial(2026, 10, 1), format: "date" },
      { value: excelDayFraction(630), format: "time" },
      { value: excelDayFraction(145), format: "duration" },
    ],
    ["Total", null, { value: excelDayFraction(145), format: "duration" }],
  ],
  boldRows: [0, 2],
  freezeRows: 1,
  autoFilter: { fromRow: 0, toRow: 1, fromCol: 0, toCol: 2 },
};

describe("a sheet with no formatted cell is unchanged", () => {
  it("writes the two-style sheet, with no numFmts at all", () => {
    const styles = part(buildWorkbook(PLAIN), "xl/styles.xml");
    // `<numFmts`, not "numFmt": the two unformatted styles carry `numFmtId="0"`
    // and always have, so the bare substring is in the original file too.
    expect(styles).not.toContain("<numFmts");
    expect(styles).toContain('<cellXfs count="2">');
  });

  it("writes no autoFilter element when none was asked for", () => {
    expect(part(buildWorkbook(PLAIN), "xl/worksheets/sheet1.xml")).not.toContain(
      "autoFilter",
    );
  });
});

describe("a sheet with formatted cells", () => {
  const bytes = buildWorkbook(FORMATTED);

  it("declares the three formats and the six styles that use them", () => {
    const styles = part(bytes, "xl/styles.xml");
    expect(styles).toContain('<numFmts count="3">');
    expect(styles).toContain('formatCode="d mmm yyyy"');
    expect(styles).toContain('formatCode="hh:mm"');
    // ⚠ The brackets are the point: without them 27 hours renders as 03:00.
    expect(styles).toContain('formatCode="[h]:mm"');
    expect(styles).toContain('<cellXfs count="8">');
  });

  it("points each formatted cell at its own style, by format and by weight", () => {
    const sheet = part(bytes, "xl/worksheets/sheet1.xml");
    // Body row: date 2, time 3, duration 4.
    expect(sheet).toContain('<c r="A2" s="2">');
    expect(sheet).toContain('<c r="B2" s="3">');
    expect(sheet).toContain('<c r="C2" s="4">');
    /*
     * The Total row's duration keeps the header band's font and fill — style 7,
     * not 4. A bold row dropping back to a plain cell would read as two
     * different kinds of cell in one row.
     */
    expect(sheet).toContain('<c r="C3" s="7">');
  });

  it("writes the serial, not the wording", () => {
    const sheet = part(bytes, "xl/worksheets/sheet1.xml");
    // 1 Oct 2026. A string cell would carry t="inlineStr" and the month's name.
    expect(sheet).toContain("<v>46296</v>");
    expect(sheet).not.toContain("Oct");
  });

  /**
   * ⚠ ORDER IS PART OF CT_Worksheet's SCHEMA, not a style preference: Excel
   * refuses the whole workbook for an `autoFilter` in the wrong place.
   */
  it("puts autoFilter after sheetData, over the range it was given", () => {
    const sheet = part(bytes, "xl/worksheets/sheet1.xml");
    expect(sheet).toContain('</sheetData><autoFilter ref="A1:C2"/>');
  });

  it("is still deterministic", () => {
    expect(buildWorkbook(FORMATTED)).toEqual(buildWorkbook(FORMATTED));
  });
});

describe("the serial arithmetic", () => {
  /**
   * The epoch is 1899-12-30, not 1900-01-01: Excel believes 1900 was a leap
   * year, and the two-day offset is the standard way of cancelling that out.
   *
   * ⚠ IT CANCELS OUT FROM 1 MARCH 1900 ONWARDS, which is where Excel's own
   * count rejoins the real calendar — before that its serials are one lower,
   * because the phantom 29 February 1900 has not been counted yet. Nothing in
   * this app can produce such a date (a visit, a plan and a follow-up are all
   * `app_today()`-relative), so the offset is the right one and this is the
   * note rather than a branch.
   */
  it("agrees with Excel from March 1900 onwards", () => {
    expect(excelDateSerial(1900, 3, 1)).toBe(61);
    expect(excelDateSerial(1970, 1, 1)).toBe(25569);
    expect(excelDateSerial(2026, 10, 1)).toBe(46296);
    expect(excelDateSerial(2026, 12, 22)).toBe(46378);
  });

  it("writes a time of day and an elapsed span as the same fraction", () => {
    expect(excelDayFraction(0)).toBe(0);
    expect(excelDayFraction(720)).toBe(0.5);
    // Over a day: a sum of visit durations must not wrap.
    expect(excelDayFraction(1620)).toBeCloseTo(1.125, 10);
  });
});
