import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  ADMIN_NAV,
  REP_NAV,
  TEAM_LEAD_NAV,
  isAdminOnlyPath,
  isRepOnlyPath,
  isStaffOnlyPath,
} from "@/lib/nav";
import {
  MAX_TARGET_DIGITS,
  blankDraftRow,
  currentAdmissionYear,
  digitsOnly,
  draftFrom,
  nextDraftKey,
  parseAdmissionYear,
  programSuggestions,
  toSaveRows,
  type TargetDraftRow,
} from "@/lib/lead-target-form";
import {
  MAX_ADMISSION_YEAR,
  MIN_ADMISSION_YEAR,
  MAX_PROGRAM_LENGTH,
  noTargetSheetMessage,
  parseTargetSheet,
  sheetIsTargetSheet,
  type TargetProgramTotal,
} from "@/lib/validation/lead-target";
import { readSheetGrid } from "@/lib/xlsx-read";

/**
 * The Manage Targets screen.
 *
 * ⚠ WHAT THIS SUITE DEFENDS, which is not the sheet parser — that is
 * `lead-target-parse.test.ts`'s job and it is thorough. This is about the two
 * things the SHEET CANNOT SAY and the screen therefore has to: WHICH REP and
 * WHICH YEAR. Four failures are possible in that join and every one of them is
 * silent:
 *
 *   1. targets saved under no rep, or under a year outside 2000-2100, which
 *      Postgres refuses with a message about a uuid or a 23514 — true, and
 *      unactionable for an admin who was never asked;
 *   2. the same programme listed twice, which the UPSERT writes and then
 *      overwrites, so the receipt says two and the table shows one;
 *   3. a cleared number field read as a target of 0 rather than as a blank,
 *      which is a commitment nobody made;
 *   4. the upload half and the hand-typed half drifting apart, so a rule the
 *      table enforces the spreadsheet route does not.
 *
 * All four live in `toSaveRows()`, which is pure, which is why they are askable
 * here at all — this project has no DOM test environment (`vitest.config.mts`
 * states the split) so a rule inside a component is a rule no test can reach.
 * The last block in this file is the `capture-fields.test.ts` bargain for the
 * parts that genuinely cannot leave the components.
 */

const REP = "11111111-2222-4333-8444-555555555555";
const OTHER_REP = "99999999-8888-4777-8666-555555555555";

const draft = (
  rows: readonly (readonly [string, string, string])[],
): TargetDraftRow[] =>
  rows.map(([program, formTarget, admissionTarget], index) => ({
    key: `row-${index}`,
    program,
    formTarget,
    admissionTarget,
  }));

const savedRows = (
  rows: readonly TargetDraftRow[],
  repId: string | null = REP,
  year = "2026",
) => {
  const result = toSaveRows(rows, repId, year);
  if (!result.ok) throw new Error(`expected a save, got: ${result.error}`);
  return result.rows;
};

const refusal = (
  rows: readonly TargetDraftRow[],
  repId: string | null = REP,
  year = "2026",
) => {
  const result = toSaveRows(rows, repId, year);
  if (result.ok) throw new Error("expected a refusal, got rows");
  return result.error;
};

/* ------------------------------------------------------------------ */
/* The two things the sheet cannot say                                 */
/* ------------------------------------------------------------------ */

describe("a save is refused without a rep or a year", () => {
  const ONE_ROW = draft([["B.Tech", "15", "5"]]);

  /*
   * ⚠ THE WHOLE REASON THIS GATE EXISTS. The targets file is one rep's and says
   * so nowhere in its cells — `validation/lead-target.ts`'s header states it —
   * so an upload with no rep chosen would post `rep_id: ""`. That is refused
   * eventually, by zod with "That rep could not be identified", which is a
   * sentence about a field the admin never saw.
   */
  it("names the rep when there is none", () => {
    expect(refusal(ONE_ROW, null)).toMatch(/Choose a representative/i);
    expect(refusal(ONE_ROW, "")).toMatch(/Choose a representative/i);
    expect(refusal(ONE_ROW, "   ")).toMatch(/Choose a representative/i);
  });

  it("names the year when the field is empty", () => {
    expect(refusal(ONE_ROW, REP, "")).toMatch(/admission year/i);
    expect(refusal(ONE_ROW, REP, "   ")).toMatch(/admission year/i);
  });

  /*
   * ⚠ THE 2000 GUARD, WHICH IS `lead_program_targets_year_valid` ASKED EARLY.
   * The CHECK is the rule that actually holds; this is so the admin is told
   * "that is not a year we can report on" by the form rather than by a 23514.
   * 0 and 202 are the two typos that matter: both are integers, neither is a
   * year, and a target stored under 202 is invisible to every report for ever.
   */
  it("refuses a year below 2000 and above 2100, and accepts both ends", () => {
    expect(refusal(ONE_ROW, REP, "1999")).toMatch(/between 2000 and 2100/);
    expect(refusal(ONE_ROW, REP, "202")).toMatch(/between 2000 and 2100/);
    expect(refusal(ONE_ROW, REP, "0")).toMatch(/between 2000 and 2100/);
    expect(refusal(ONE_ROW, REP, "2101")).toMatch(/between 2000 and 2100/);

    expect(savedRows(ONE_ROW, REP, String(MIN_ADMISSION_YEAR))[0].admission_year).toBe(2000);
    expect(savedRows(ONE_ROW, REP, String(MAX_ADMISSION_YEAR))[0].admission_year).toBe(2100);
  });

  it("refuses a year that is not a plain whole number", () => {
    for (const bad of ["20x6", "2026.5", "-2026", "2026 ", "02026", "two thousand"]) {
      // "2026 " is the one that must still PASS: a trailing space is how a
      // field reads after a paste, and trimming it is not a correction.
      if (bad === "2026 ") {
        expect(savedRows(ONE_ROW, REP, bad)[0].admission_year).toBe(2026);
        continue;
      }
      expect(() => savedRows(ONE_ROW, REP, bad), bad).toThrow();
    }
  });

  it("agrees with parseAdmissionYear, which is what greys the table out", () => {
    // The picker and the save must not hold two opinions about one string.
    expect(parseAdmissionYear("2026")).toBe(2026);
    expect(parseAdmissionYear("1999")).toBeNull();
    expect(parseAdmissionYear("2101")).toBeNull();
    expect(parseAdmissionYear("")).toBeNull();
    expect(parseAdmissionYear("2026.0")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* The hand-typed table                                               */
/* ------------------------------------------------------------------ */

describe("the editable table's rows become a save", () => {
  it("stamps the chosen rep and year onto every row", () => {
    const rows = savedRows(
      draft([
        ["B.Tech", "15", "5"],
        ["BBA", "10", "3"],
      ]),
      REP,
      "2031",
    );
    expect(rows).toEqual([
      { rep_id: REP, admission_year: 2031, program: "B.Tech", form_target: 15, admission_target: 5 },
      { rep_id: REP, admission_year: 2031, program: "BBA", form_target: 10, admission_target: 3 },
    ]);
  });

  /*
   * THE EDIT FLOW. A stored target is read into the table, the admin changes
   * one number, and the save carries the new one — with the row it was NOT
   * asked about unchanged. Written against `draftFrom()` rather than against a
   * hand-built draft, because that function is the half of the round trip the
   * screen actually uses.
   */
  it("carries an edit through and leaves the untouched row alone", () => {
    const stored: TargetProgramTotal[] = [
      { program: "B.Tech", form_target: 15, admission_target: 5 },
      { program: "BBA", form_target: 10, admission_target: 3 },
    ];
    const edited = draftFrom(stored).map((row) =>
      row.program === "B.Tech" ? { ...row, formTarget: "99" } : row,
    );

    expect(savedRows(edited)).toEqual([
      { rep_id: REP, admission_year: 2026, program: "B.Tech", form_target: 99, admission_target: 5 },
      { rep_id: REP, admission_year: 2026, program: "BBA", form_target: 10, admission_target: 3 },
    ]);
  });

  it("round-trips a stored zero as a zero and not as a blank", () => {
    /*
     * 0084 §1: an absent row means "nobody has said", a row holding zero means
     * "this rep is not chasing this programme this year". Blanking it on the
     * way into the form would turn the second quietly back into the first.
     */
    const rows = draftFrom([
      { program: "Law", form_target: 0, admission_target: 0 },
    ]);
    expect(rows[0].formTarget).toBe("0");
    expect(rows[0].admissionTarget).toBe("0");
    expect(savedRows(rows)[0]).toMatchObject({ form_target: 0, admission_target: 0 });
  });

  /* THE ADD-ROW FLOW, exactly as the button does it. */
  it("appends a blank row that saves once it is filled in", () => {
    const existing = draftFrom([
      { program: "B.Tech", form_target: 15, admission_target: 5 },
    ]);
    const added = [...existing, blankDraftRow(existing)];

    // Still one row: a wholly blank row is not a target, so an admin who adds a
    // row and then saves without typing anything is not refused.
    expect(savedRows(added)).toHaveLength(1);

    const filled = added.map((row, index) =>
      index === 1 ? { ...row, program: "MBA", formTarget: "8" } : row,
    );
    expect(savedRows(filled)).toEqual([
      { rep_id: REP, admission_year: 2026, program: "B.Tech", form_target: 15, admission_target: 5 },
      // The admission box was never touched, which means none — not "leave this
      // row out", which is what an empty row is for.
      { rep_id: REP, admission_year: 2026, program: "MBA", form_target: 8, admission_target: 0 },
    ]);
  });

  it("hands out a fresh key for every added row and never reuses one", () => {
    let rows: TargetDraftRow[] = [];
    for (let index = 0; index < 4; index += 1) rows = [...rows, blankDraftRow(rows)];
    expect(rows.map((row) => row.key)).toEqual(["row-0", "row-1", "row-2", "row-3"]);

    // A row removed from the middle must not have its key handed out again:
    // React would then mount the new row with the removed one's state.
    const afterRemoval = rows.filter((row) => row.key !== "row-1");
    expect(nextDraftKey(afterRemoval)).toBe("row-4");
  });

  it("drops a wholly empty row and refuses numbers with no programme name", () => {
    expect(
      savedRows(
        draft([
          ["B.Tech", "1", "1"],
          ["", "", ""],
          ["  ", "", ""],
        ]),
      ),
    ).toHaveLength(1);

    // Numbers typed into a row whose name was never filled in is the one case
    // that must not be silently dropped: the admin typed a commitment.
    expect(refusal(draft([["", "12", ""]]))).toMatch(/Row 1 has targets but no programme name/);
    expect(
      refusal(
        draft([
          ["B.Tech", "1", "1"],
          ["", "", "3"],
        ]),
      ),
    ).toMatch(/Row 2 has targets but no programme name/);
  });

  it("refuses a save with nothing in it", () => {
    expect(refusal([])).toBe("There are no targets to save.");
    expect(refusal(draft([["", "", ""]]))).toBe("There are no targets to save.");
  });

  it("trims a programme name but keeps the admin's capitals", () => {
    // The spelling is what labels every report row; matching is
    // lower(btrim(...)) in SQL, so folding here would gain nothing and would
    // make every target read "b.tech" on screen.
    expect(savedRows(draft([["  B.Tech  ", "1", "1"]]))[0].program).toBe("B.Tech");
  });

  it("refuses a programme name too long for the column", () => {
    const tooLong = "x".repeat(MAX_PROGRAM_LENGTH + 1);
    expect(refusal(draft([[tooLong, "1", "1"]]))).toMatch(/longer than 200 characters/);
  });

  /*
   * ⚠ THE SCREEN'S WORST FAILURE MODE IF IT WERE SILENT.
   * `save_lead_program_targets()` loops and UPSERTS on
   * (rep, year, programme), so two rows reading "B.Tech" and "b.tech" write
   * the first and then overwrite it with the second: the receipt says two
   * targets saved, the table reloads showing ONE row holding only the second
   * row's numbers, and the first row's figures are gone with nothing on screen
   * to say so.
   */
  it("refuses the same programme twice, however it is capitalised", () => {
    expect(
      refusal(
        draft([
          ["B.Tech", "15", "5"],
          ["B.Tech", "1", "1"],
        ]),
      ),
    ).toMatch(/listed twice/);

    const mixedCase = refusal(
      draft([
        ["B.Tech", "15", "5"],
        ["b.tech", "1", "1"],
      ]),
    );
    expect(mixedCase).toMatch(/listed twice/);
    // Both spellings are named, because "B.Tech is listed twice" is confusing
    // in front of a table that visibly shows two different strings.
    expect(mixedCase).toContain("B.Tech");
    expect(mixedCase).toContain("b.tech");

    // Trailing space is the same programme too — the database trims.
    expect(
      refusal(
        draft([
          ["MBA", "1", "1"],
          [" MBA ", "2", "2"],
        ]),
      ),
    ).toMatch(/listed twice/);
  });
});

/* ------------------------------------------------------------------ */
/* The number fields                                                   */
/* ------------------------------------------------------------------ */

describe("a target field holds digits and nothing else", () => {
  it("strips everything that is not a digit", () => {
    expect(digitsOnly("12")).toBe("12");
    expect(digitsOnly("1,200")).toBe("1200");
    expect(digitsOnly("-5")).toBe("5");
    expect(digitsOnly("2.5")).toBe("25");
    expect(digitsOnly("abc")).toBe("");
    expect(digitsOnly("")).toBe("");
  });

  it("caps the length, which a date serial would otherwise clear", () => {
    expect(digitsOnly("1".repeat(20))).toHaveLength(MAX_TARGET_DIGITS);
  });

  /*
   * ⚠ NOT `MAX_CELL_TARGET`, and this is the assertion that says so. That
   * constant bounds one SPREADSHEET CELL at 20,000 as a guard against an Excel
   * date serial; this bounds a CONSOLIDATED total, which the upload path
   * legitimately computes larger by summing forty-one channels. Borrowing the
   * cell cap here would refuse a figure the other half of the same screen
   * stores happily.
   */
  it("accepts a consolidated total larger than one cell may be", () => {
    expect(savedRows(draft([["B.Tech", "45000", "0"]]))[0].form_target).toBe(45000);
  });
});

/* ------------------------------------------------------------------ */
/* The year the picker mounts on                                       */
/* ------------------------------------------------------------------ */

describe("the default admission year", () => {
  /*
   * ⚠ IT IS READ IN ASIA/KOLKATA, NOT IN THE PROCESS'S TIMEZONE, which is
   * CLAUDE.md's dates rule applied to an integer. The server renders in UTC and
   * the admin's browser in UTC+5:30, so for five and a half hours either side
   * of a new year `new Date().getFullYear()` gives the two ends DIFFERENT
   * answers — and a number that differs between the server render and the
   * hydration is React #418 on the control the screen opens on.
   */
  it("turns over at midnight in India, not at midnight UTC", () => {
    // 20:00 UTC on 31 December is 01:30 IST on 1 January.
    expect(currentAdmissionYear(new Date("2026-12-31T20:00:00Z"))).toBe(2027);
    // 18:00 UTC on 31 December is still 23:30 IST on 31 December.
    expect(currentAdmissionYear(new Date("2026-12-31T18:00:00Z"))).toBe(2026);
  });

  it("is a year the form will accept", () => {
    const year = currentAdmissionYear();
    expect(parseAdmissionYear(String(year))).toBe(year);
  });
});

/* ------------------------------------------------------------------ */
/* The programme suggestions                                           */
/* ------------------------------------------------------------------ */

describe("what is offered under the programme input", () => {
  /*
   * The point of the list is the MISSPELLING SIGNAL 0084's header describes: a
   * target's programme is matched to `leads.programs` by `lower(btrim(...))`
   * and by nothing else, so "B.Tech." against an export saying "B.Tech" reports
   * zero achievement for ever. Offering the export's own spellings is the
   * cheapest defence there is.
   */
  it("puts the targets' spellings first, then the leads'", () => {
    expect(programSuggestions(["B.Tech", "MBA"], ["BBA", "Law"])).toEqual([
      "B.Tech",
      "MBA",
      "BBA",
      "Law",
    ]);
  });

  it("de-duplicates case-insensitively, keeping the first spelling seen", () => {
    // Two entries that select the same rows are worse than one —
    // `listTargetPrograms()` makes the same call.
    expect(programSuggestions(["B.Tech"], ["b.tech", "B.TECH", "BBA"])).toEqual([
      "B.Tech",
      "BBA",
    ]);
  });

  it("offers nothing for a blank, a space or an absent value", () => {
    expect(programSuggestions([], [])).toEqual([]);
    expect(programSuggestions(["", "   "], ["  "])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* A real .xlsx, through the screen's own call                          */
/* ------------------------------------------------------------------ */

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
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type SheetSpec = { name: string; rows: (string | null)[][]; path: string };

/**
 * The smallest workbook that is still a real one — `lead-parse.test.ts`'s
 * builder, kept local rather than exported from a test file.
 *
 * `null` in a row means the cell is ABSENT from the file, which is how Excel
 * writes a blank; a merged band's second column is exactly that.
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
      const body = sheet.rows
        .map((cells, rowIndex) => {
          const row = cells
            .map((value, column) =>
              value === null
                ? /*
                   * ⚠ A STYLED SELF-CLOSING CELL, WHICH IS WHAT EXCEL ACTUALLY
                   * WRITES FOR THE SPANNED HALF OF A MERGE — and what this
                   * builder used to omit entirely.
                   *
                   * That omission is why this suite passed while the client's
                   * real target sheet imported its eleven programmes as the
                   * numbers 4 to 13: `gridFrom()` tried the paired-tag
                   * alternative first, so a self-closing `<c>` never closed and
                   * ran on to the next cell's `</c>`, swallowing it. A fixture
                   * with no empty cells in it cannot express that, so the one
                   * shape this importer is built around was the one shape never
                   * tested. Writing them makes the assertions below a real
                   * regression test — they fail against the old reader.
                   */
                  `<c r="${columnName(column)}${rowIndex + 1}" s="3"/>`
                : `<c r="${columnName(column)}${rowIndex + 1}" t="s"><v>${indexOf(value)}</v></c>`,
            )
            .join("");
          return `<row r="${rowIndex + 1}">${row}</row>`;
        })
        .join("");
      parts[`xl/${sheet.path}`] = strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${body}</sheetData></worksheet>`,
      );
      return `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
    })
    .join("");

  parts["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0"?><workbook><sheets>${sheetTags}</sheets></workbook>`,
  );
  parts["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0"?><Relationships>${sheets
      .map(
        (sheet, index) =>
          `<Relationship Id="rId${index + 1}" Type="worksheet" Target="${sheet.path}"/>`,
      )
      .join("")}</Relationships>`,
  );
  parts["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
      .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
      .join("")}</sst>`,
  );

  return zipSync(parts);
}

/**
 * The client's own eleven programmes, in their own order.
 *
 * ⚠ ELEVEN, WITH THE LEADING COLUMNS, IS WHAT MAKES THIS WORTH BUILDING. The
 * grid fixtures in `lead-target-parse.test.ts` use three bands, which cannot
 * fail the way a real file does: 3 leading labels plus 11 merged pairs is
 * twenty-five columns, so a band detected one column out shifts every
 * programme after it and the totals stay perfectly plausible.
 */
const PROGRAMS = [
  "Law",
  "Btech",
  "BBA",
  "BCA",
  "B.Com",
  "B.Sc",
  "BA",
  "MCA",
  "M.Tech",
  "M.Com",
  "MBA",
];

/** A channel row: three labels, then a Forms/Admission pair per programme. */
const channelRow = (
  name: string,
  pairs: readonly (readonly [string, string])[],
): (string | null)[] => ["Agent", name, "Delhi", ...pairs.flatMap(([f, a]) => [f, a])];

/**
 * Worked out by hand, so the assertion knows the answer independently of the
 * code: each programme's forms total is its 1-based position times ten, its
 * admissions total its position — spread over three channel rows plus one
 * blank spacer and one channel with nothing against it.
 */
const TARGET_SHEET: (string | null)[][] = [
  ["KU Admissions — Target 2026", null, null, null],
  // Row 1 of the file proper: the merged band row. The empty second column of
  // each band is `null`, i.e. the hole a merge leaves.
  ["Connect", "Channel", "Location", ...PROGRAMS.flatMap((name) => [name, null])],
  // The sub-header, with one deliberately wrong cell — the client's real export
  // has "Bsc (IT)" where a "Forms" belongs, and nothing load-bearing may be
  // derived from this row.
  [null, null, null, ...PROGRAMS.flatMap((_, index) => [index === 2 ? "Bsc (IT)" : "Forms", "Admission"])],
  channelRow(
    "Walk-in",
    PROGRAMS.map((_, index) => [String((index + 1) * 5), String(index + 1)] as const),
  ),
  channelRow(
    "Phone",
    PROGRAMS.map((_, index) => [String((index + 1) * 5), "-"] as const),
  ),
  // A spacer, which a hand-touched sheet almost always has.
  [null, null, null],
  // A channel with a name and no numbers at all: not blank, contributes zeroes.
  ["Direct", "Web", "Pune"],
];

describe("a real .xlsx, read exactly as the upload screen reads it", () => {
  /*
   * ⚠ THE DECOY TAB IS THE POINT OF USING A WORKBOOK AT ALL. The client's real
   * exports put the wanted sheet SECOND — `readSheetGrid()`'s header records
   * the pivot-tab failure that taught us — so a reader that took tab one would
   * pass every grid-level test in the other suite and fail on every real file.
   */
  const bytes = workbookOf([
    {
      name: "Pivot",
      path: "worksheets/sheet9.xml",
      rows: [["Count of Payment Status", "Total"], ["Approved", "12"]],
    },
    { name: "Target 2026", path: "worksheets/sheet1.xml", rows: TARGET_SHEET },
  ]);

  const parsed = () => {
    const grid = readSheetGrid(bytes, sheetIsTargetSheet, noTargetSheetMessage);
    const result = parseTargetSheet(grid);
    if (!result.ok) throw new Error(`expected a parse, got: ${result.error}`);
    return result;
  };

  it("finds the targets tab past the pivot and consolidates to eleven programmes", () => {
    const result = parsed();
    expect(result.programs.map((entry) => entry.program)).toEqual(PROGRAMS);
    expect(result.programCount).toBe(11);
    // Three channel rows: two with numbers, one named with nothing against it.
    // The blank spacer is skipped and counted separately.
    expect(result.channelsCollapsed).toBe(3);
    expect(result.skipped).toBe(1);
  });

  it("sums each programme's own two columns and no neighbour's", () => {
    const result = parsed();
    for (const [index, entry] of result.programs.entries()) {
      // 5n + 5n from the two numeric channels; the dash and the empty channel
      // contribute zero.
      expect(entry.form_target, entry.program).toBe((index + 1) * 10);
      expect(entry.admission_target, entry.program).toBe(index + 1);
    }
  });

  /*
   * ⚠ THE WHOLE SCREEN'S PATH IN ONE ASSERTION: bytes -> grid -> programme
   * totals -> draft rows -> save rows. The upload's confirm button runs exactly
   * this, which is the "one save path" rule in `lead-target-form.ts` — the
   * spreadsheet's numbers go through the same rep/year gate and the same
   * duplicate check as hand-typed ones.
   */
  it("becomes save rows carrying the admin's rep and year", () => {
    const rows = savedRows(draftFrom(parsed().programs), REP, "2026");
    expect(rows).toHaveLength(11);
    expect(rows.every((row) => row.rep_id === REP)).toBe(true);
    expect(rows.every((row) => row.admission_year === 2026)).toBe(true);
    expect(rows[0]).toEqual({
      rep_id: REP,
      admission_year: 2026,
      program: "Law",
      form_target: 10,
      admission_target: 1,
    });
    expect(rows.at(-1)).toEqual({
      rep_id: REP,
      admission_year: 2026,
      program: "MBA",
      form_target: 110,
      admission_target: 11,
    });
  });

  it("refuses the very same file when no rep has been chosen", () => {
    // The file carries no rep, so this is the ONLY thing standing between an
    // upload and a save with an empty rep_id.
    expect(refusal(draftFrom(parsed().programs), null)).toMatch(
      /Choose a representative/i,
    );
  });

  it("saves one rep's sheet without naming another", () => {
    const rows = savedRows(draftFrom(parsed().programs), OTHER_REP, "2026");
    expect(new Set(rows.map((row) => row.rep_id))).toEqual(new Set([OTHER_REP]));
  });
});

/* ------------------------------------------------------------------ */
/* The route, and the bar it is deliberately not on                    */
/* ------------------------------------------------------------------ */

describe("/leads/manage/targets is an admin's and inherits its gate", () => {
  /*
   * ⚠ IT ADDS NO ENTRY TO ANY PATH LIST, and that is the claim worth pinning.
   * `matches()` in `nav.ts` is prefix-based with a `/` boundary and
   * ADMIN_ONLY_PATHS holds `/leads/manage`, so this child is gated by
   * `proxy.ts` for free. The failure this rules out is the reverse: the leads
   * subtree is split four ways, and a new leaf reaching the REP-only matcher
   * would hand a rep an admin screen.
   */
  it("answers the admin matcher and neither of the others", () => {
    expect(isAdminOnlyPath("/leads/manage/targets")).toBe(true);
    expect(isRepOnlyPath("/leads/manage/targets")).toBe(false);
    expect(isStaffOnlyPath("/leads/manage/targets")).toBe(false);
  });

  it("is not a nav tab for anybody", () => {
    // `TEAM_LEAD_NAV` is pinned at six in nav.test.ts and a team lead cannot
    // reach this screen at all; `ADMIN_NAV` is at its eight-tab ceiling. The
    // screen is reached from a button on /leads/manage instead.
    for (const nav of [REP_NAV, ADMIN_NAV, TEAM_LEAD_NAV]) {
      expect(nav.map((item) => item.href)).not.toContain("/leads/manage/targets");
    }
  });
});

/* ------------------------------------------------------------------ */
/* What cannot leave the components                                    */
/* ------------------------------------------------------------------ */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

const EDITOR = "src/components/leads/lead-target-editor.tsx";
const UPLOAD = "src/components/leads/lead-target-upload-form.tsx";
const PAGE = "src/app/(app)/leads/manage/targets/page.tsx";

/**
 * ⚠ SOURCE-LEVEL ASSERTIONS, WHICH IS THE `capture-fields.test.ts` BARGAIN.
 * Proving these properly needs a DOM — render, choose a file, press Save — and
 * this project has no DOM test environment by design. So these check the two
 * things that are checkable from Node and that actually prevent the regression.
 */
describe("the screen's two halves share one save path", () => {
  it("sends both the table and the upload through toSaveRows", () => {
    for (const [name, source] of [
      [EDITOR, read(EDITOR)],
      [UPLOAD, read(UPLOAD)],
    ] as const) {
      expect(source, name).toContain("toSaveRows(");
      expect(source, name).toContain("saveLeadProgramTargets(prepared.rows)");
      // Never the parser's own joiner directly: that is the half of the rule
      // that would let one entry point skip the rep/year gate.
      expect(source, name).not.toContain("toTargetRows(");
    }
  });

  /*
   * ⚠ THE DEFAULT SHEET PICKER IS THE LEADS ONE. `readSheetGrid(bytes)` hunts
   * for a leads header, so calling it bare here would refuse a perfectly good
   * targets workbook with a message about SOU columns. Both arguments have to
   * be passed, and the client's real files put the wanted tab second, so this
   * is not a theoretical tidiness point.
   */
  it("reads the workbook with the TARGET sheet picker and its own message", () => {
    const source = read(UPLOAD);
    expect(source).toContain(
      "readSheetGrid(bytes, sheetIsTargetSheet, noTargetSheetMessage)",
    );
  });

  it("parses in the browser and posts rows, never the file", () => {
    const source = read(UPLOAD);
    // The CSP and the 1 MB Server Action limit, both recorded in the component.
    expect(source).toContain("file.arrayBuffer()");
    expect(source).not.toMatch(/new FormData|\.storage\./);
  });

  it("reloads the table from the database after either save", () => {
    for (const [name, source] of [
      [EDITOR, read(EDITOR)],
      [UPLOAD, read(UPLOAD)],
    ] as const) {
      expect(source, name).toContain("router.refresh()");
    }
  });

  it("gates the page with requireAdmin and no service-role client", () => {
    const source = read(PAGE);
    expect(source).toContain("requireAdmin()");
    expect(source).not.toContain("createAdminClient");
    expect(source).not.toContain("SERVICE_ROLE");
  });
});
