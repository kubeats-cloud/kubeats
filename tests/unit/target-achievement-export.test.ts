import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildWorkbook } from "@/lib/xlsx";
import {
  buildTargetAchievementModel,
  type LeadTargetAchievementRow,
} from "@/lib/lead-targets";
import {
  TARGET_CELLS,
  TARGET_PARAM,
  describeTargetScope,
} from "@/lib/lead-target-report";
import {
  buildTargetAchievementSheet,
  targetExportFilename,
} from "@/lib/exports/target-achievement-export";

/**
 * The Target-vs-Achievement .xlsx, and its route.
 *
 * ⚠ WHAT THIS SUITE DEFENDS. A spreadsheet is read away from the screen that
 * produced it, by somebody who cannot check it against anything — so every way
 * it can be wrong is silent, and three of them are specific to this file:
 *
 *   1. the two-level header's merges drifting out of step with the columns, so
 *      a band heading detaches the moment anybody sorts the sheet;
 *   2. a subtotal row that is a SUM OF THE ROWS ABOVE rather than the model's
 *      own total — which for a percentage is a number that is not a fact about
 *      anything (`sealTotals()` has the worked example);
 *   3. a percentage written as a blank or a 0 where the screen shows "—",
 *      because an empty cell in a numeric column reads as zero to anyone who
 *      sums it.
 *
 * The builder is pure and takes a model, so all three are askable here without
 * a database — the same line `field-activity-export.test.ts` draws. The route
 * block at the foot is the `capture-fields.test.ts` bargain: no DOM and no
 * Supabase under vitest, so its invariants are asserted against its source.
 */

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const row = (
  over: Partial<LeadTargetAchievementRow> = {},
): LeadTargetAchievementRow => ({
  rep_id: "rep-a",
  rep_name: "Asha Rao",
  campus_id: "campus-1",
  program: "B.Tech",
  form_target: 20,
  admission_target: 10,
  form_achieved: 15,
  admission_achieved: 5,
  leads_total: 40,
  ...over,
});

/**
 * Two reps, worked out by hand so the assertions know the answers
 * independently of anything the code produces.
 *
 *   Asha   B.Tech   15/20 forms (75%)   5/10 adms (50%)   40 leads
 *          BBA       5/20 forms (25%)   0/0  adms (—)     10 leads
 *          Law       0/6  forms ( 0%)   0/2  adms ( 0%)    0 leads  <- No leads
 *          ----------------------------------------------------------
 *          Total    20/46 = 43%         5/12 = 42%
 *
 *   Vikram MBA      14/10 forms (140%)  3/4  adms (75%)    9 leads
 *          ----------------------------------------------------------
 *          Total    14/10 = 140%        3/4  = 75%
 *
 *   All     34/56 = 61%                 8/16 = 50%
 */
const MODEL = buildTargetAchievementModel([
  row(),
  row({
    program: "BBA",
    form_target: 20,
    admission_target: 0,
    form_achieved: 5,
    admission_achieved: 0,
    leads_total: 10,
  }),
  row({
    program: "Law",
    form_target: 6,
    admission_target: 2,
    form_achieved: 0,
    admission_achieved: 0,
    leads_total: 0,
  }),
  row({
    rep_id: "rep-b",
    rep_name: "Vikram Shah",
    program: "MBA",
    form_target: 10,
    admission_target: 4,
    form_achieved: 14,
    admission_achieved: 3,
    leads_total: 9,
  }),
]);

const SHEET = buildTargetAchievementSheet(MODEL);
const at = (rowIndex: number) => SHEET.rows[rowIndex];
/** The cell text of one row, from the first numeric column onwards. */
const numbers = (rowIndex: number) => at(rowIndex).slice(2);

/* ------------------------------------------------------------------ */
/* The grouped header                                                  */
/* ------------------------------------------------------------------ */

describe("the two-level header", () => {
  it("names the leading columns and the three bands", () => {
    expect(at(0)).toEqual([
      "Rep Name",
      "Program",
      "Target",
      null,
      "Achievement",
      null,
      "% of Achievement",
      null,
    ]);
    expect(at(1)).toEqual([
      null,
      null,
      "Form",
      "Admission",
      "Form",
      "Admission",
      "Form",
      "Admission",
    ]);
  });

  /*
   * ⚠ MERGES, NOT BLANK CELLS. The spanned cells ARE null above — that is what
   * a merged region looks like in the grid — but without the merge records the
   * sheet only LOOKS right: sort or filter it and every band heading detaches
   * from the columns it describes. `field-activity-export.ts` records the same
   * trap.
   */
  it("merges the leading pair down and each band across", () => {
    expect(SHEET.merges).toEqual([
      { row: 0, col: 0, rowSpan: 2, colSpan: 1 },
      { row: 0, col: 1, rowSpan: 2, colSpan: 1 },
      { row: 0, col: 2, rowSpan: 1, colSpan: 2 },
      { row: 0, col: 4, rowSpan: 1, colSpan: 2 },
      { row: 0, col: 6, rowSpan: 1, colSpan: 2 },
    ]);
  });

  /*
   * ⚠ DERIVED FROM `TARGET_CELLS`, NOT WRITTEN OUT — asserted by arithmetic
   * rather than by restating the numbers, so a seventh cell added to that list
   * cannot leave a colSpan covering the wrong range here. That failure renders
   * as two header rows offset from each other and from the body, and it is
   * exactly what a hand-written merge list produces.
   */
  it("covers every numeric column exactly once, whatever the cell list holds", () => {
    const bands = SHEET.merges!.filter((merge) => merge.rowSpan === 1);
    const covered = bands.reduce((sum, merge) => sum + merge.colSpan, 0);
    expect(covered).toBe(TARGET_CELLS.length);
    // Contiguous, starting right after the two leading columns.
    expect(bands[0].col).toBe(2);
    for (const [index, band] of bands.entries()) {
      if (index === 0) continue;
      const previous = bands[index - 1];
      expect(band.col).toBe(previous.col + previous.colSpan);
    }
    // Every row is the full width, so nothing is padded into a merged cell.
    for (const sheetRow of SHEET.rows) {
      expect(sheetRow).toHaveLength(2 + TARGET_CELLS.length);
    }
  });

  it("freezes both header rows", () => {
    expect(SHEET.freezeRows).toBe(2);
    // Eight columns need no column freeze, unlike the 95-column field grid.
    expect(SHEET.freezeCols).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* The body, the subtotals and the grand total                          */
/* ------------------------------------------------------------------ */

describe("one row per rep and programme", () => {
  it("repeats the rep's name on every row rather than merging it down", () => {
    // Repeating is what makes the sheet filterable and pivotable, which is why
    // somebody asked for Excel rather than the PDF.
    expect(at(2)[0]).toBe("Asha Rao");
    expect(at(3)[0]).toBe("Asha Rao");
    expect(at(4)[0]).toBe("Asha Rao");
    expect(at(5)[0]).toBe("Asha Rao"); // her Total row
    expect(at(6)[0]).toBe("Vikram Shah");
  });

  it("writes the six figures in the header's own order", () => {
    // B.Tech: target 20/10, achieved 15/5, 75% and 50%.
    expect(numbers(2)).toEqual(["20", "10", "15", "5", "75%", "50%"]);
  });

  /*
   * ⚠ THE DASH, NOT A BLANK AND NOT A ZERO. BBA has no admission target, so
   * there is nothing to measure against — and an empty cell in a numeric
   * column reads as zero to anyone who sums the sheet, while a literal 0%
   * would say "this rep delivered none of what they promised" about a promise
   * nobody made.
   */
  it("writes an em dash where there is no target", () => {
    expect(numbers(3)).toEqual(["20", "0", "5", "0", "25%", "—"]);
    expect(numbers(3)).not.toContain(null);
    expect(numbers(3)).not.toContain("0%");
  });

  /*
   * ⚠ OVER 100% GOES IN AS IT STANDS. The bar on screen is capped and the
   * number is not; a file that clamped it would delete the single most
   * interesting figure in the report.
   */
  it("writes a figure over 100% unclamped", () => {
    expect(numbers(6)).toEqual(["10", "4", "14", "3", "140%", "75%"]);
  });

  /*
   * ⚠ THE UNMATCHED-PROGRAMME FLAG TRAVELS WITH THE FILE. It is the only
   * surfacing of the one failure 0084's header says the schema cannot prevent —
   * a target spelled differently from the leads export matches nothing and
   * reports zero for ever — and a spreadsheet is exactly where somebody sits
   * down to reconcile two spellings.
   */
  it("marks a targeted programme with no leads behind it", () => {
    expect(at(4)[1]).toBe("Law (No leads)");
    // An ordinary row carries the bare programme name.
    expect(at(2)[1]).toBe("B.Tech");
  });

  /*
   * ⚠ A SUBTOTAL IS THE MODEL'S OWN TOTAL, NEVER A SUM OF THE ROWS ABOVE, and
   * the percentage is where that distinction bites. Asha's three form
   * percentages are 75, 25 and 0; their mean is 33 and their sum is 100,
   * neither of which is a fact about anything. She has delivered 20 of 46,
   * which is 43%.
   */
  it("subtotals each rep by dividing the summed counts", () => {
    expect(at(5)[1]).toBe("Total");
    expect(numbers(5)).toEqual(["46", "12", "20", "5", "43%", "42%"]);
    expect(numbers(5)[4]).not.toBe("33%");
    expect(numbers(5)[4]).not.toBe("100%");
  });

  it("ends with a grand total across every rep", () => {
    const last = SHEET.rows.length - 1;
    expect(at(last)[0]).toBe("All reps");
    expect(at(last)[1]).toBe("All programmes");
    // 34 of 56 forms = 61%; 8 of 16 admissions = 50%.
    expect(numbers(last)).toEqual(["56", "16", "34", "8", "61%", "50%"]);
  });

  it("is exactly two header rows, four programmes, two subtotals and a total", () => {
    expect(SHEET.rows).toHaveLength(2 + 4 + 2 + 1);
  });

  /*
   * Bold is the only thing distinguishing a subtotal from another programme
   * row, since the writer has no borders or fills — so a missing entry here is
   * a sheet where the last line reads as the last rep on the team.
   */
  it("bolds both header rows and every total row", () => {
    // 0,1 the header; 5 Asha's Total; 7 Vikram's; 8 the grand total.
    expect(SHEET.boldRows).toEqual([0, 1, 5, 7, 8]);
    expect(SHEET.rows.length - 1).toBe(8);
  });

  it("gives the two text columns room and the numbers a uniform width", () => {
    expect(SHEET.widths).toHaveLength(2 + TARGET_CELLS.length);
    expect(SHEET.widths!.slice(2)).toEqual(TARGET_CELLS.map(() => 13));
  });

  it("names the sheet for what it holds", () => {
    expect(SHEET.name).toBe("Target vs Achievement");
  });
});

/* ------------------------------------------------------------------ */
/* The bytes a reader actually opens                                   */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE SPEC OBJECT IS NOT THE FILE, AND THIS IS THE DIFFERENCE. Every
 * assertion above reads `SheetSpec` — what the builder ASKED for. A merge the
 * writer silently dropped, or a pane it emitted with the wrong axis, would
 * leave all of them passing and still hand the client a sheet whose band
 * headings sit over the wrong columns. `xlsx.ts` is dependency-free and
 * synchronous precisely so this round trip costs nothing: build the workbook,
 * unzip it, read the one part that matters.
 *
 * It is the same argument `lead-target-screen.test.ts` makes for building a
 * real .xlsx to parse rather than a grid: the format is where a reader and the
 * code stop agreeing.
 */
describe("the generated workbook", () => {
  const files = unzipSync(buildWorkbook(SHEET));
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);

  it("is a real xlsx, with the parts Excel needs to open it", () => {
    for (const part of [
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
    ]) {
      expect(Object.keys(files), part).toContain(part);
    }
  });

  /*
   * The two leading columns merged DOWN (A1:A2, B1:B2) and the three bands
   * merged ACROSS two each (C1:D1, E1:F1, G1:H1). Asserted as the refs Excel
   * reads, not as the spec's row/col numbers — an off-by-one in the writer's
   * `cellRef()` would be invisible from the spec side.
   */
  it("emits all five merges as cell references", () => {
    expect(sheet).toContain('<mergeCells count="5">');
    for (const ref of ["A1:A2", "B1:B2", "C1:D1", "E1:F1", "G1:H1"]) {
      expect(sheet, ref).toContain(`<mergeCell ref="${ref}"/>`);
    }
  });

  it("freezes the two header rows on the right axis", () => {
    // ySplit, not xSplit: freezing the wrong axis pins two COLUMNS and lets the
    // headings scroll away, which is the failure TableFrame exists to prevent
    // on screen.
    expect(sheet).toContain('ySplit="2"');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).not.toContain("xSplit");
  });

  it("carries the grand total and the em dash into the file", () => {
    // The figures a client reads last, and the one cell that must not be blank.
    expect(sheet).toContain("All programmes");
    expect(sheet).toContain("61%");
    expect(sheet).toContain("—");
    expect(sheet).toContain("Law (No leads)");
  });
});

/* ------------------------------------------------------------------ */
/* The filename and the printed scope                                  */
/* ------------------------------------------------------------------ */

describe("the filename", () => {
  it("always names the year and only names a chosen rep", () => {
    expect(targetExportFilename({ year: 2026, rep: "" })).toBe(
      "target-achievement_2026.xlsx",
    );
    expect(
      targetExportFilename({
        year: 2031,
        rep: "11111111-2222-4333-8444-555555555555",
      }),
    ).toBe("target-achievement_2031_11111111.xlsx");
  });

  /*
   * ⚠ THE REP IS AN ID, NOT A NAME, and that is the safer choice rather than an
   * unfriendly one: a name is free text out of `profiles`, so it can carry a
   * quote, a slash or a non-ASCII character — and `Content-Disposition` with an
   * unescaped filename is how a download arrives named "attachment".
   */
  it("cannot be made to carry a character a header would break on", () => {
    const name = targetExportFilename({ year: 2026, rep: "abc-def" });
    expect(name).toMatch(/^target-achievement_\d{4}(_[A-Za-z0-9]+)?\.xlsx$/);
  });
});

describe("the printed scope line", () => {
  /*
   * A sheet of paper has no filter bar, so a printout that cannot be told apart
   * from a wider one is worse than no printout — it will be read as the wider
   * one.
   */
  it("always says all four narrowings, set or not", () => {
    expect(
      describeTargetScope(
        { program: "" },
        { rep: null, campus: null, teamLead: null },
      ),
    ).toBe("All representatives · All campuses · All team leads · All programmes");
  });

  it("names what is set", () => {
    expect(
      describeTargetScope(
        { program: "B.Tech" },
        { rep: "Asha Rao", campus: "KU Bangalore Campus", teamLead: null },
      ),
    ).toBe("Asha Rao · KU Bangalore Campus · All team leads · B.Tech");
  });
});

/* ------------------------------------------------------------------ */
/* The route                                                           */
/* ------------------------------------------------------------------ */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

const route = read("src/app/api/export/target-achievement/route.ts");
const lib = read("src/lib/exports/target-achievement-export.ts");
const page = read("src/app/(app)/leads/report/targets/page.tsx");

/**
 * ⚠ SOURCE-LEVEL, WHICH IS THE `field-activity-export-route.test.ts` BARGAIN:
 * no DOM and no Supabase under vitest (vitest.config.mts documents the split),
 * so this reads the real source and asserts the route's structural invariants.
 * "A team lead's file contains only their own reps" is `supervises()`'s
 * property and is proved in `tests/integration/leads.test.ts`; this only proves
 * the route does not reach around it.
 */
describe("/api/export/target-achievement", () => {
  it("gates on requireStaff(), not requireAdmin() — a team lead may download", () => {
    expect(route).toContain("const gate = await requireStaff();");
    expect(route).not.toMatch(
      /import\s*\{[^}]*requireAdmin[^}]*\}\s*from\s*"@\/lib\/admin"/,
    );
  });

  it("answers a failed gate with 403, not a redirect", () => {
    // An API: a signed-out caller following a stale bookmark should see why
    // rather than get an HTML login page saved as a .xlsx.
    const gateCheck = route.slice(
      route.indexOf("const gate"),
      route.indexOf("const params"),
    );
    expect(gateCheck).toContain("status: 403");
    expect(route).not.toContain("redirect(");
  });

  /**
   * ⚠ THE GATE FAILING OPEN MUST STILL LEAVE `supervises()` AS THE ONLY THING
   * DECIDING ROWS. `lead_target_achievement()` is SECURITY DEFINER, so it reads
   * `public.leads` whoever asks — WHO asks is the entire narrowing, and an
   * elevated key here would hand a team lead the whole company's numbers in a
   * file.
   */
  it("never widens the key the query runs under", () => {
    expect(route).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(route).not.toContain("supabase/admin");
    expect(route).toContain("gate.supabase");
    expect(lib).not.toContain("createAdminClient");
  });

  it("sends the xlsx content type, a filename and no-store", () => {
    expect(route).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(route).toContain("Content-Disposition");
    expect(route).toContain('"Cache-Control": "no-store"');
  });

  it("copies the buffer rather than sending the writer's backing store", () => {
    expect(route).toContain("result.bytes.slice().buffer");
  });

  it("is a dynamic GET, and writes nothing", () => {
    expect(route).toContain('export const dynamic = "force-dynamic"');
    expect(route).toContain("export async function GET(");
    for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(route).not.toContain(`export async function ${verb}(`);
    }
  });

  /*
   * ⚠ THE SAME FIVE PARAMETERS THE SCREEN READS, SPELLED FROM THE SAME
   * CONSTANT. The file is downloaded from a table somebody is looking at, so a
   * name that drifted would silently cover a different selection — and a
   * literal here instead of `TARGET_PARAM` is how it would drift.
   */
  it("reads every t_ parameter through TARGET_PARAM", () => {
    for (const key of Object.keys(TARGET_PARAM)) {
      expect(route, key).toContain(`TARGET_PARAM.${key}`);
    }
    expect(route).not.toMatch(/params\.get\("t_/);
  });

  it("resolves the year and the campus the way the page does", () => {
    // A preset or a typo has to resolve identically in both places, or the file
    // covers a different year from the table it came from.
    expect(route).toContain("parseAdmissionYear(");
    expect(route).toContain("currentAdmissionYear()");
    expect(route).toContain("permittedCampuses(gate.user)");
    expect(route).toContain("resolveCampusFilter(");
  });

  it("builds from the same model function the screen renders", () => {
    expect(lib).toContain("buildTargetAchievementModel(");
    expect(lib).toContain("targetCellText(");
    expect(lib).toContain("targetColumnGroups(");
    // And formats nothing itself: no second percentage path.
    expect(lib).not.toMatch(/Math\.round\(/);
  });

  /*
   * ⚠ AN EMPTY SELECTION IS REFUSED RATHER THAN WRITTEN. A workbook holding two
   * header rows and an "All reps / 0 / 0" line is a file that looks like an
   * answer; the screen says "Nothing to report for this selection" in the same
   * case and a download has nowhere to put that sentence except the error.
   */
  it("refuses an empty model with a sentence, not an empty workbook", () => {
    expect(lib).toContain("model.reps.length === 0");
    expect(route).toContain("status: 422");
  });

  it("is reached from the report by a link carrying the screen's filters", () => {
    expect(page).toContain("/api/export/target-achievement?");
    // The SAME builder the report's own URLs use — a parameter the href forgot
    // would quietly widen the file past the table.
    expect(page).toContain("targetFilterParams(filters)");
    expect(page).toContain("<DownloadButton");
  });
});

/* ------------------------------------------------------------------ */
/* Print                                                               */
/* ------------------------------------------------------------------ */

describe("the printed report", () => {
  const css = read("src/app/globals.css");
  const print = css.slice(css.indexOf("@media print {"));
  const list = read("src/components/leads/target-rep-list.tsx");

  it("offers Print beside Download, and prints landscape", () => {
    expect(page).toContain("<PrintButton />");
    // Eight columns do not fit across portrait's 190mm, and a printer has no
    // scrollbar — the percentage band would simply be cut off the sheet.
    expect(page).toContain("data-print-landscape");
  });

  /*
   * ⚠ THE RULE THAT MAKES A COLLAPSED CARD PRINT AT ALL.
   * `CollapsibleSection` hides its children with the `hidden` ATTRIBUTE, which
   * is `display: none` to a printer exactly as to a screen — so Collapse All
   * followed by Print produced rep names and no tables, with nothing on the
   * sheet to say a table was ever there. Both halves are needed: the attribute
   * on the card, and the rule that selects it.
   */
  it("force-expands a collapsed rep card on paper", () => {
    expect(list).toContain("data-print-expand");
    expect(print).toMatch(
      /\[data-print-expand\]\s*\[hidden\]\s*\{[\s\S]*?display:\s*revert\s*!important/,
    );
  });

  /*
   * ⚠ SCOPED, NEVER A BARE `[hidden]` OVERRIDE. The `hidden` attribute is how
   * half the app says "not now" — a closed dialog, an inactive tab's panel,
   * the second shell of every Combobox — and un-hiding all of it on paper would
   * print every one of those over the content.
   */
  it("does not un-hide every hidden element in the app", () => {
    expect(print).not.toMatch(/^\s*\[hidden\]\s*\{/m);
  });

  it("keeps each rep's card off a page break", () => {
    expect(list).toContain("data-print-block");
    expect(print).toMatch(/\[data-print-block\]\s*\{[\s\S]*?break-inside:\s*avoid/);
  });

  /*
   * The printout's own header. A screen has the filter bar three inches above
   * the table; a forwarded PDF has nothing to say whether a figure is the whole
   * company or one rep in one programme.
   */
  it("names the year, the scope and the snapshot's date on paper", () => {
    const block = page.slice(page.indexOf('className="print-only'));
    expect(block).toContain("target vs achievement");
    expect(block).toContain("{scope}");
    expect(block).toContain("Latest leads upload");
    expect(page).toContain("describeTargetScope(");
  });
});
