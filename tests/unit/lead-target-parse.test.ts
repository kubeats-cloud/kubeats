import { describe, expect, it } from "vitest";
import {
  BAND_WIDTH,
  MAX_CELL_TARGET,
  MAX_PROGRAM_LENGTH,
  bandsIn,
  findTargetBandRow,
  leadTargetRowSchema,
  leadTargetUploadSchema,
  looksLikeSubHeader,
  noTargetSheetMessage,
  parseTargetSheet,
  readTargetCell,
  sheetIsTargetSheet,
  toTargetRows,
} from "@/lib/validation/lead-target";

/**
 * The annual programme-target parser.
 *
 * ⚠ WHAT THIS SUITE IS ACTUALLY DEFENDING, which is not the arithmetic. Summing
 * a column is not where a matrix parser goes wrong; it goes wrong by reading the
 * matrix one column to the left. Three failures are possible here and all three
 * are SILENT — the file imports, the totals look plausible, and a client's
 * report carries numbers nobody typed:
 *
 *   1. the band row is misidentified, so every programme is shifted;
 *   2. a band's two columns are found by the words "Forms"/"Admission" in the
 *      sub-header, which the client's real export has a TYPO in — so one
 *      programme silently loses its forms column;
 *   3. a "-" is read as NaN and the whole file is refused, or worse, NaN is
 *      summed into a total that then renders as "NaN".
 *
 * Each has its own block below. `parseTargetSheet()` is pure and takes a grid,
 * so every one of them is askable without a .xlsx — the fixtures here are the
 * grid `readSheetGrid()` would hand it on, which is where the leads suite draws
 * the same line.
 */

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

/**
 * The client's real shape, in miniature.
 *
 * ⚠ THE EMPTY CELL AFTER EACH PROGRAMME NAME IS THE MERGE, AND IT IS THE WHOLE
 * FIXTURE. In a .xlsx a cell merged across two columns is written ONCE, at its
 * top-left, and `gridFrom()` pads the hole it leaves with "". So "B.Tech" at
 * column 3 with "" at column 4 is exactly what a two-column merged band looks
 * like by the time it reaches this parser — and it is the only thing that
 * distinguishes a band from the three adjacent leading labels beside it.
 *
 * ⚠ AND ROW 1 CARRIES THE CLIENT'S TYPO: "Bsc (IT)" sits where BBA's "Forms"
 * should be, because somebody dragged the wrong field into their report
 * builder. It is in the fixture rather than described in a comment so that a
 * parser which started trusting that row would fail here rather than in
 * production.
 */
const BAND_ROW = ["Connect", "Channel", "Location", "B.Tech", "", "BBA", "", "MBA", ""];
const SUB_ROW = ["", "", "", "Forms", "Admission", "Bsc (IT)", "Admission", "Forms", "Admission"];

/*
 * Three channels. The column totals are worked out by hand here so the test
 * asserts an independently known number rather than whatever the code produces:
 *
 *            B.Tech            BBA              MBA
 *   row 2    10 / 3            4 / 1            0 / 0   (both dashes)
 *   row 3     5 / 2            -  / 2           7 / 1
 *   row 4     0 / 0 (blank)    6 / 0 (blank)    1 / 1
 *   -----------------------------------------------------------------
 *   forms    15                10               8
 *   adms      5                 3               2
 */
const CHANNELS = [
  ["Agent", "Walk-in", "Delhi", "10", "3", "4", "1", "-", "-"],
  ["Agent", "Phone", "Mumbai", "5", "2", "-", "2", "7", "1"],
  ["Direct", "Web", "Pune", "", "", "6", "", "1", "1"],
];

const GRID = [BAND_ROW, SUB_ROW, ...CHANNELS];

const ok = (grid: readonly (readonly string[])[]) => {
  const result = parseTargetSheet(grid);
  if (!result.ok) throw new Error(`expected a parse, got: ${result.error}`);
  return result;
};

const totalsFor = (
  grid: readonly (readonly string[])[],
  program: string,
) => {
  const found = ok(grid).programs.find((entry) => entry.program === program);
  if (!found) throw new Error(`no programme called ${program}`);
  return found;
};

/* ------------------------------------------------------------------ */
/* Consolidation                                                       */
/* ------------------------------------------------------------------ */

describe("consolidating channels into programme totals", () => {
  it("sums every channel row into one row per programme", () => {
    const result = ok(GRID);

    expect(result.programs).toEqual([
      { program: "B.Tech", form_target: 15, admission_target: 5 },
      { program: "BBA", form_target: 10, admission_target: 3 },
      { program: "MBA", form_target: 8, admission_target: 2 },
    ]);
  });

  /*
   * The collapse is REPORTED, which is the point of carrying the count at all.
   * An admin who handed over a 41-row sheet and is shown 11 programmes needs to
   * see that 41 rows were deliberately added together — `parseLeadSheet()`
   * reports `skipped` for the same reason, so that 489 rows becoming 480 is
   * never something to wonder about.
   */
  it("reports how many channels were collapsed, and into how many programmes", () => {
    const result = ok(GRID);
    expect(result.channelsCollapsed).toBe(3);
    expect(result.programCount).toBe(3);
  });

  it("keeps the programmes in the order they sit on the sheet", () => {
    // Left to right, which is what the admin is looking at. A Map preserves
    // insertion order; a sort here would be a second opinion about order.
    expect(ok(GRID).programs.map((entry) => entry.program)).toEqual([
      "B.Tech",
      "BBA",
      "MBA",
    ]);
  });

  /*
   * ⚠ CONSOLIDATED CASE-INSENSITIVELY, BECAUSE THE DATABASE MATCHES THAT WAY.
   * `lead_target_achievement()` joins a target to a lead on
   * `lower(btrim(program))`, so two bands reading "B.Tech" and "B.TECH" are ONE
   * programme downstream. Left as two rows here, the UPSERT would write two
   * rows that the report then adds together anyway — so the number the admin
   * confirmed on screen would not be the number stored, which is the one
   * discrepancy a targets feature cannot have.
   */
  it("folds two spellings of one programme into a single row, keeping the leftmost", () => {
    const result = ok([
      ["Channel", "B.Tech", "", "B.TECH", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "4", "1", "6", "2"],
    ]);

    expect(result.programs).toEqual([
      { program: "B.Tech", form_target: 10, admission_target: 3 },
    ]);
    expect(result.programCount).toBe(1);
  });

  /*
   * A programme with no numbers anywhere is still a programme: it is a band on
   * the sheet, and dropping it would mean the admin's 11 bands silently became
   * 10 rows. Zero is a real target — "not chasing this one" — and the UPSERT
   * stores it as one.
   */
  it("keeps a programme whose every cell is blank or a dash, as zero", () => {
    const result = ok([
      ["Channel", "B.Tech", "", "Ignored", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "4", "1", "-", ""],
    ]);

    expect(result.programs).toEqual([
      { program: "B.Tech", form_target: 4, admission_target: 1 },
      { program: "Ignored", form_target: 0, admission_target: 0 },
    ]);
    expect(result.programCount).toBe(2);
  });

  /* A spacer row between channel groups is normal in this shape. Counted, not
     hidden, and NOT counted as a collapsed channel — it is not one. */
  it("skips a wholly blank row and counts it separately from the channels", () => {
    const result = ok([BAND_ROW, SUB_ROW, CHANNELS[0], ["", "", "", "", "", "", "", "", ""], CHANNELS[1]]);
    expect(result.channelsCollapsed).toBe(2);
    expect(result.skipped).toBe(1);
  });

  /*
   * A channel row with a name and no numbers is NOT blank. It contributes
   * zeroes and is counted, because "this channel has nothing against it" is a
   * row the admin wrote on purpose and the count has to match the sheet they
   * are looking at.
   */
  it("counts a named channel with no numbers as a collapsed channel", () => {
    const result = ok([
      ["Channel", "B.Tech", "", "BBA", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "4", "1", "2", "0"],
      ["Dormant agent", "-", "-", "-", "-"],
    ]);
    expect(result.channelsCollapsed).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.programs[0]).toEqual({
      program: "B.Tech",
      form_target: 4,
      admission_target: 1,
    });
  });
});

/* ------------------------------------------------------------------ */
/* The "Bsc (IT)" typo — failure 2                                     */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE ONE BLOCK THAT DEFENDS AGAINST A SILENTLY WRONG TOTAL.
 *
 * The client's real export has "Bsc (IT)" in a cell where "Forms" should be.
 * The obvious way to write this parser — scan the sub-header row for "Forms"
 * and "Admission", pair them up — reads that file as having one fewer forms
 * column than it has, so BBA's forms target comes out as 0 for every channel
 * and the programme looks untargeted. Nothing errors. The only visible symptom
 * is a total that is a bit low, on a report nobody cross-checks against the
 * spreadsheet.
 *
 * So the rule is: a programme is its BAND, the band is two columns, and the
 * first is Forms. These tests assert the parser gets BBA right DESPITE the
 * typo, and then assert the stronger thing — that it gets it right even if the
 * sub-header words are gone entirely.
 */
describe("the sub-header row is never trusted for meaning", () => {
  it("reads the typo'd band's forms column anyway", () => {
    // SUB_ROW has "Bsc (IT)" where BBA's "Forms" belongs. 4 + 0 + 6 = 10.
    expect(totalsFor(GRID, "BBA")).toEqual({
      program: "BBA",
      form_target: 10,
      admission_target: 3,
    });
  });

  it("does not invent a programme called Bsc (IT)", () => {
    // The typo is in row 1, which carries no programme names at all. A parser
    // that read band labels from the wrong row would produce this.
    expect(ok(GRID).programs.map((entry) => entry.program)).not.toContain(
      "Bsc (IT)",
    );
  });

  /*
   * ⚠ WITH THE SUB-HEADER UNRECOGNISABLE, THE PARSER REFUSES — AND THAT IS THE
   * CORRECT ANSWER RATHER THAN A LIMITATION. The band row is still found (it is
   * a LENIENT match: three bands, nothing recognisable beneath), so the data is
   * taken to start one row earlier, which is the nonsense row itself. Its cells
   * hold "x" and "y", so the file is refused by name.
   *
   * The alternative — treating an unreadable cell as zero — is the one outcome
   * that must not happen here: it would import the sheet with a header row
   * silently counted as a channel of zeroes, and every total would be right by
   * luck rather than by construction. The BANDS are what must survive, and the
   * test below proves they do.
   */
  it("refuses rather than reading a nonsense row as data, but still finds the bands", () => {
    const nonsense = ["", "", "", "x", "y", "x", "y", "x", "y"];
    const grid = [BAND_ROW, nonsense, ...CHANNELS];

    const found = findTargetBandRow(grid);
    expect(found?.index).toBe(0);
    expect(found?.strict).toBe(false);
    expect(found?.bands.map((band) => band.program)).toEqual([
      "B.Tech",
      "BBA",
      "MBA",
    ]);

    const result = parseTargetSheet(grid);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Row 2");
  });

  it("reads the same totals when the sub-header row is absent entirely", () => {
    // No sub-header at all: data starts immediately under the band row, and
    // every programme total is identical to the fixture's.
    const result = ok([BAND_ROW, ...CHANNELS]);
    expect(result.programs).toEqual(ok(GRID).programs);
    expect(result.channelsCollapsed).toBe(3);
  });

  it("recognises the sub-header from one surviving word out of six", () => {
    const oneWord = ["", "", "", "Forms", "", "", "", "", ""];
    expect(looksLikeSubHeader(oneWord, findTargetBandRow(GRID)!.bands)).toBe(
      true,
    );
  });

  it("does not mistake a data row for the sub-header", () => {
    expect(looksLikeSubHeader(CHANNELS[0], findTargetBandRow(GRID)!.bands)).toBe(
      false,
    );
  });
});

/* ------------------------------------------------------------------ */
/* Band detection — failure 1                                          */
/* ------------------------------------------------------------------ */

describe("finding the programme bands", () => {
  /*
   * ⚠ THE RULE IS "NON-EMPTY FOLLOWED BY EMPTY", and this is the test that says
   * why that separates the bands from the leading columns without this module
   * knowing they are called Connect, Channel and Location. Three adjacent
   * non-empty cells are leading labels; one non-empty cell beside the hole a
   * merge left is a band.
   */
  it("treats adjacent non-empty cells as leading labels, not bands", () => {
    expect(bandsIn(BAND_ROW)).toEqual([
      { program: "B.Tech", formColumn: 3, admissionColumn: 4 },
      { program: "BBA", formColumn: 5, admissionColumn: 6 },
      { program: "MBA", formColumn: 7, admissionColumn: 8 },
    ]);
  });

  it("works with a different number of leading columns", () => {
    // A file that grows a Region column needs no change here, which is the
    // whole reason the rule is structural rather than a list of label names.
    const fourLeading = ["Connect", "Channel", "Location", "Region", "B.Tech", "", "BBA", ""];
    expect(bandsIn(fourLeading)).toEqual([
      { program: "B.Tech", formColumn: 4, admissionColumn: 5 },
      { program: "BBA", formColumn: 6, admissionColumn: 7 },
    ]);
  });

  it("does not read a band's own empty second column as another band", () => {
    expect(bandsIn(["A", "", "B", ""])).toHaveLength(2);
  });

  /*
   * A single merged banner across the top of a sheet reads as exactly one band,
   * and one is below the threshold — so the scan passes over it and finds the
   * real band row underneath. Without the threshold, every file with a title
   * line would have its programmes read from that line.
   */
  it("passes over a title line and finds the real band row below it", () => {
    const titled = [
      ["Admission targets 2026-27", "", "", "", "", "", "", "", ""],
      ["", "", "", "", "", "", "", "", ""],
      BAND_ROW,
      SUB_ROW,
      ...CHANNELS,
    ];
    const found = findTargetBandRow(titled);
    expect(found?.index).toBe(2);
    expect(found?.bands).toHaveLength(3);
    expect(ok(titled).programs).toEqual(ok(GRID).programs);
  });

  /*
   * A header whose programme names are NOT merged — two names in adjacent
   * cells — yields no bands, and the file is refused by name. That is the right
   * way round: a non-merged header is a different sheet from the one this
   * parses, and reading it with every column shifted by one is the silent
   * failure this whole module is arranged to prevent.
   */
  it("refuses a sheet whose programme headings are not merged", () => {
    const unmerged = [
      ["Channel", "B.Tech", "BBA", "MBA"],
      ["", "Forms", "Forms", "Forms"],
      ["Agent", "1", "2", "3"],
    ];
    expect(bandsIn(unmerged[0])).toEqual([
      // Only the last cell has an empty neighbour (off the end of the row).
      { program: "MBA", formColumn: 3, admissionColumn: 4 },
    ]);
    const result = parseTargetSheet(unmerged);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/merged across two columns/);
  });

  it("refuses a sheet with no recognisable band row at all", () => {
    const result = parseTargetSheet([
      ["Registered Name", "Registered Email", "SOU"],
      ["Asha Rao", "asha@example.test", "Google Ads"],
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/programme columns/);
  });

  it("gives up past the twenty-row scan window", () => {
    const padding = Array.from({ length: 21 }, () => ["", "", ""]);
    expect(findTargetBandRow([...padding, BAND_ROW, SUB_ROW])).toBeNull();
  });

  it("refuses a sheet whose band row has no channels under it", () => {
    const result = parseTargetSheet([BAND_ROW, SUB_ROW]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/no channel rows/);
  });

  it("refuses a band label too long to be a programme name", () => {
    const long = "x".repeat(MAX_PROGRAM_LENGTH + 1);
    const result = parseTargetSheet([
      ["Channel", long, "", "BBA", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "1", "1", "1", "1"],
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/too long to be a programme/);
  });

  it("holds BAND_WIDTH at two, since every offset above is derived from it", () => {
    expect(BAND_WIDTH).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* Cell reading — failure 3                                            */
/* ------------------------------------------------------------------ */

describe("reading one target cell", () => {
  it("reads a plain whole number", () => {
    expect(readTargetCell("12")).toBe(12);
    expect(readTargetCell(" 12 ")).toBe(12);
    expect(readTargetCell("0")).toBe(0);
  });

  it("treats a blank, an absent cell and every dash as zero", () => {
    expect(readTargetCell("")).toBe(0);
    expect(readTargetCell("   ")).toBe(0);
    expect(readTargetCell(undefined)).toBe(0);
    expect(readTargetCell("-")).toBe(0);
    // ⚠ The en dash and the em dash too. A cell someone let Word autocorrect
    // carries one, and read as a number it is NaN — which would refuse a file
    // whose author thought they had written a blank.
    expect(readTargetCell("–")).toBe(0);
    expect(readTargetCell("—")).toBe(0);
    expect(readTargetCell("−")).toBe(0);
  });

  /*
   * ⚠ A FRACTION IS REFUSED, NOT TRUNCATED. `Number.parseInt("2.6")` is 2, so
   * the obvious implementation stores a target of 2 that nobody typed and
   * nothing flags. `save_weekly_targets()` (0075) makes the same `trunc`
   * comparison in SQL, and `save_lead_program_targets()` repeats it as the last
   * line of defence.
   */
  it("refuses a fraction rather than rounding or truncating it", () => {
    expect(readTargetCell("2.6")).toBeNull();
    expect(readTargetCell("2.0")).toBe(2);
  });

  it("refuses a negative, a word and a formula error", () => {
    expect(readTargetCell("-5")).toBeNull();
    expect(readTargetCell("none")).toBeNull();
    expect(readTargetCell("#REF!")).toBeNull();
  });

  it("strips a thousands separator a human typed", () => {
    expect(readTargetCell("1,200")).toBe(1200);
  });

  /* Meritto's text-forcing trick, stripped by the leads module's own helper. */
  it("strips the leading backtick", () => {
    expect(readTargetCell("`12")).toBe(12);
  });

  /*
   * ⚠ THE DATE-SERIAL GUARD. `xlsx-read.ts` returns a date cell as its raw
   * serial on purpose, and a 2026 date is about 46,000 — a perfectly
   * well-formed non-negative integer that would be stored as a target of
   * forty-six thousand forms. No per-channel target is near 100,000, so the cap
   * separates the two without this reader having to parse a cell format it
   * never read.
   */
  it("refuses a value large enough to be an Excel date serial", () => {
    expect(readTargetCell(String(MAX_CELL_TARGET))).toBe(MAX_CELL_TARGET);
    expect(readTargetCell(String(MAX_CELL_TARGET + 1))).toBeNull();
    /*
     * The serials that matter, as 1900-epoch day numbers: 2026-12-06 is about
     * 46,370 and 2000-01-01 is 36,526, so every date a modern spreadsheet
     * could hold is well over the cap and is refused. 1955-01-01 (20,090) is
     * the earliest one that still is — which is where the cap's own comment
     * gets its "1955 onwards" from, and the first draft of this test asserted
     * 1954 and was simply wrong about the arithmetic.
     */
    expect(readTargetCell("46370")).toBeNull();
    expect(readTargetCell("36526")).toBeNull();
    expect(readTargetCell("20090")).toBeNull();
  });
});

describe("a bad cell refuses the file", () => {
  /*
   * ⚠ THE OPPOSITE OF `validation/lead.ts`, DELIBERATELY. That module never
   * refuses a row for being ugly, because a leads export is a list of real
   * people and losing one to a malformed phone number is worse than storing the
   * malformed number. This is a list of numbers an admin is COMMITTING TO, and a
   * target silently read as 0 is a wrong figure on a client's report. The file
   * is also two orders of magnitude smaller, so refusing costs one look at one
   * cell.
   */
  it("names the programme and the spreadsheet row", () => {
    const result = parseTargetSheet([
      ["Channel", "B.Tech", "", "BBA", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "4", "1", "2", "1"],
      ["Direct", "4", "1", "oops", "1"],
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("BBA");
      // 1-based, because the admin is about to go and look at the sheet.
      expect(result.error).toContain("Row 4");
    }
  });

  it("refuses rather than summing a fraction into a plausible total", () => {
    const result = parseTargetSheet([
      ["Channel", "B.Tech", "", "BBA", ""],
      ["", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "2.6", "1", "3", "1"],
    ]);
    expect(result.ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Choosing the sheet                                                  */
/* ------------------------------------------------------------------ */

describe("choosing the target sheet out of a workbook", () => {
  it("recognises the target matrix", () => {
    expect(sheetIsTargetSheet(GRID)).toBe(true);
  });

  /*
   * ⚠ IT MUST NOT CLAIM A LEADS SHEET, which is the collision that matters: the
   * two importers now share one reader, and a workbook containing both would
   * otherwise have its targets read off the leads tab or vice versa.
   */
  it("does not claim a leads sheet", () => {
    expect(
      sheetIsTargetSheet([
        ["Registered Name", "Registered Email", "Registered Mobile", "SOU"],
        ["Asha Rao", "asha@example.test", "9876543210", "Google Ads"],
      ]),
    ).toBe(false);
  });

  /* Bands alone are too weak a test: any tab with two merged headings would
     match. Bands PLUS a Forms/Admission row under them is the real shape. */
  it("does not claim a sheet with merged bands but no Forms/Admission row", () => {
    expect(
      sheetIsTargetSheet([
        ["Q1", "", "Q2", ""],
        ["Revenue", "Cost", "Revenue", "Cost"],
        ["12", "4", "9", "3"],
      ]),
    ).toBe(false);
  });

  it("names the tabs it looked at, which is what an admin can act on", () => {
    const message = noTargetSheetMessage(["Sheet1", "Pivot"]);
    expect(message).toContain("“Sheet1”");
    expect(message).toContain("“Pivot”");
    expect(message).toMatch(/merged across two columns/);
  });

  it("says so rather than listing nothing when there were no readable tabs", () => {
    expect(noTargetSheetMessage([])).toContain("no readable sheets");
  });

  it("stops naming tabs past six and says there are others", () => {
    const message = noTargetSheetMessage([
      "a", "b", "c", "d", "e", "f", "g",
    ]);
    expect(message).toContain("and others");
    expect(message).not.toContain("“g”");
  });
});

/* ------------------------------------------------------------------ */
/* The payload                                                         */
/* ------------------------------------------------------------------ */

describe("the rows posted to save_lead_program_targets", () => {
  const REP = "11111111-2222-4333-8444-555555555555";

  /*
   * ⚠ REP AND YEAR COME FROM THE UI, NOT FROM THE FILE, and `toTargetRows()` is
   * the one place the two halves are joined — so there is exactly one
   * implementation of that rule rather than one per call site.
   */
  it("stamps the admin's rep and year onto the parser's programme totals", () => {
    expect(toTargetRows(ok(GRID).programs, REP, 2026)).toEqual([
      { rep_id: REP, admission_year: 2026, program: "B.Tech", form_target: 15, admission_target: 5 },
      { rep_id: REP, admission_year: 2026, program: "BBA", form_target: 10, admission_target: 3 },
      { rep_id: REP, admission_year: 2026, program: "MBA", form_target: 8, admission_target: 2 },
    ]);
  });

  it("accepts a well-formed row", () => {
    expect(
      leadTargetRowSchema.safeParse({
        rep_id: REP,
        admission_year: 2026,
        program: "B.Tech",
        form_target: 15,
        admission_target: 5,
      }).success,
    ).toBe(true);
  });

  it("refuses a blank programme, a bad rep and a year outside the range", () => {
    const base = {
      rep_id: REP,
      admission_year: 2026,
      program: "B.Tech",
      form_target: 1,
      admission_target: 1,
    };
    expect(leadTargetRowSchema.safeParse({ ...base, program: "   " }).success).toBe(false);
    expect(leadTargetRowSchema.safeParse({ ...base, rep_id: "nope" }).success).toBe(false);
    expect(leadTargetRowSchema.safeParse({ ...base, admission_year: 1999 }).success).toBe(false);
    expect(leadTargetRowSchema.safeParse({ ...base, admission_year: 2101 }).success).toBe(false);
    // The same pair the CHECK constraint holds, so the form answers before
    // Postgres has to.
    expect(leadTargetRowSchema.safeParse({ ...base, admission_year: 2000 }).success).toBe(true);
    expect(leadTargetRowSchema.safeParse({ ...base, admission_year: 2100 }).success).toBe(true);
  });

  it("refuses a negative or fractional target", () => {
    const base = {
      rep_id: REP,
      admission_year: 2026,
      program: "B.Tech",
      form_target: 1,
      admission_target: 1,
    };
    expect(leadTargetRowSchema.safeParse({ ...base, form_target: -1 }).success).toBe(false);
    expect(leadTargetRowSchema.safeParse({ ...base, admission_target: 2.5 }).success).toBe(false);
    // Zero is a real target — "not chasing this programme" — not an absence.
    expect(leadTargetRowSchema.safeParse({ ...base, form_target: 0 }).success).toBe(true);
  });

  it("trims the programme but does not case-fold it", () => {
    const parsed = leadTargetRowSchema.parse({
      rep_id: REP,
      admission_year: 2026,
      program: "  B.Tech  ",
      form_target: 1,
      admission_target: 1,
    });
    // The admin's spelling is what labels the report row; matching is
    // lower(btrim(...)) in SQL, so folding here would only make every target
    // read "b.tech" on screen.
    expect(parsed.program).toBe("B.Tech");
  });

  it("refuses an empty save and a save over the row cap", () => {
    expect(leadTargetUploadSchema.safeParse({ rows: [] }).success).toBe(false);
    const row = {
      rep_id: REP,
      admission_year: 2026,
      program: "B.Tech",
      form_target: 1,
      admission_target: 1,
    };
    expect(
      leadTargetUploadSchema.safeParse({
        rows: Array.from({ length: 2001 }, () => row),
      }).success,
    ).toBe(false);
  });
});
