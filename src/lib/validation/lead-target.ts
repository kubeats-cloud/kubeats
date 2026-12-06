import { z } from "zod";

import { normaliseHeader, stripLeadingBacktick } from "@/lib/validation/lead";

/**
 * The annual programme-target import's shared contract.
 *
 * ⚠ THIS SHEET IS NOT A LIST OF ROWS. Every other importer in this app reads a
 * table: one header row naming the fields, one row per thing. The client's
 * target sheet is a MATRIX — channels down the side, programmes across the top,
 * two numbers in each intersection — so "parse the sheet" here means reading a
 * two-dimensional grid and collapsing one of its dimensions away. That is why
 * this is a module of its own rather than a second `LEAD_COLUMNS` table: there
 * is no column-name-to-field mapping to write, because the field names ARE the
 * programme names and they arrive in the file.
 *
 * THE SHAPE, as the client's file has it:
 *
 *       0        1        2        3       4          5       6
 *   0  Connect  Channel  Location  B.Tech  ‹merged›   BBA     ‹merged›   …
 *   1                              Forms   Admission  Forms   Admission  …
 *   2  …a channel…                 12      3          -       1          …
 *   3  …a channel…                 5       -          8       2          …
 *
 * Row 0 carries one programme name per BAND, each band merged across its two
 * columns. Row 1 carries the Forms/Admission sub-headers. Rows 2 onwards are
 * the channels. A merged cell is written once in the file, at its top-left, so
 * `readSheetGrid()` hands this module the band name in the band's FIRST column
 * and an empty string in its second — which is what makes a band detectable at
 * all, and what the detection below keys on.
 *
 * ⚠ A PROGRAMME IS IDENTIFIED BY ITS BAND IN ROW 0, NEVER BY ROW 1's TEXT, AND
 * THE CLIENT'S OWN FILE IS WHY. One of its row-1 cells reads "Bsc (IT)" where
 * "Forms" should be — somebody dragged a field into the wrong box in their
 * report builder and the export carries it. A parser that found its columns by
 * looking for the words "Forms" and "Admission" would miss that pair entirely,
 * silently dropping one programme's forms target from every channel, and the
 * only symptom would be a total that is a bit low. So row 1 is not read for
 * meaning at all: each band is its two columns, [Forms, Admission], IN ORDER,
 * and row 1 is skipped as the sub-header it is.
 *
 * ⚠ AND IT REFUSES A BAD CELL RATHER THAN ZEROING IT — the opposite of
 * `validation/lead.ts`, deliberately. That module's whole stance is that a
 * malformed cell must never block an upload, because a leads export is a list
 * of real people and losing one row to a bad phone number is worse than storing
 * the bad phone number. This file is a list of NUMBERS AN ADMIN IS COMMITTING
 * TO, and a target silently read as 0 — or as 3 when the cell said 2.6 — is a
 * wrong figure on a report a client reads and nobody re-checks. The file is
 * also two orders of magnitude smaller, so refusing it costs the admin one
 * look at one cell. Visible failure is the right trade here and silent
 * tolerance is the right trade there; the two modules disagree on purpose.
 *
 * REP AND YEAR ARE NOT IN THE FILE. The sheet says which programmes and how
 * many; WHOSE targets they are and for WHICH intake comes from the admin's own
 * pickers on the upload screen. So this module returns programme totals and
 * nothing else, and `leadTargetRowSchema` below — the contract with
 * `public.save_lead_program_targets()` — is what the two halves are combined
 * into.
 */

/* ------------------------------------------------------------------ */
/* Cells                                                               */
/* ------------------------------------------------------------------ */

/**
 * The band is two columns wide: Forms, then Admission.
 *
 * A constant rather than a literal 2, because it appears in the detection, the
 * reading and the error messages, and a band that grew a third sub-column
 * (a conversion rate, say) would otherwise need the number found in five
 * places. `FORMS_OFFSET`/`ADMISSION_OFFSET` name which is which so neither
 * reading site repeats the ordering decision.
 */
export const BAND_WIDTH = 2;
const FORMS_OFFSET = 0;
const ADMISSION_OFFSET = 1;

/**
 * How many bands a row must carry before it is believed to be the band row.
 *
 * ⚠ TWO, AND IT MEANS A ONE-PROGRAMME SHEET IS REFUSED. That is a deliberate
 * trade and it is worth knowing which way it was made, because loosening it to
 * one looks like a free improvement and is not.
 *
 * The threshold is doing two jobs. The first is skipping a title line: a single
 * merged banner across the top of a sheet ("Admission targets 2026-27") is one
 * non-empty cell followed by empties, i.e. indistinguishable in shape from one
 * programme band.
 *
 * The second is the one that matters. A sheet whose programme headings are NOT
 * merged — "Channel | B.Tech | BBA | MBA" in four adjacent cells — has exactly
 * one cell with an empty neighbour: the LAST one, because the row ends there.
 * So `bandsIn()` finds a single band called "MBA" sitting over the column that
 * actually holds B.Tech's numbers, and if one band were enough this parser
 * would import that file, silently, with every figure under the wrong
 * programme. A row of three programme names would become one programme with a
 * plausible-looking total. Requiring two is what makes that file a loud
 * refusal, which `noTargetSheetMessage()` then explains.
 *
 * The cost is that a genuine single-programme sheet cannot be imported. It is
 * refused with a message naming the shape expected, so an admin can see why -
 * and the client's sheet carries eleven. Refusing loudly over reading the wrong
 * column is the same call `readSheetGrid()` makes when no tab matches.
 */
const MIN_BANDS = 2;

/** How far down the sheet the band row is looked for. `findLeadHeader()`'s 20. */
const HEADER_SCAN_ROWS = 20;

/**
 * The widest a single channel x programme cell may be before the file is
 * refused.
 *
 * ⚠ IT IS HERE TO CATCH AN EXCEL DATE SERIAL, which is the one wrong value in
 * this file that would look entirely plausible. `xlsx-read.ts` returns a date
 * cell as its raw serial number on purpose (its header explains why guessing
 * the 1900/1904 epoch is a real library's job), so a cell someone formatted as
 * a date arrives here as a perfectly well-formed non-negative integer and would
 * be stored as a target of tens of thousands of forms with nothing to say it
 * was a date.
 *
 * ⚠ TWENTY THOUSAND, AND THE NUMBER IS LOAD-BEARING RATHER THAN ROUND. As a
 * 1900-epoch day count, 20,000 is the middle of 1954 — so this cap refuses any
 * cell that could be a date from 1955 onwards, which is every date a real
 * spreadsheet holds (2000-01-01 is 36,526 and 2026 is around 46,370). A first
 * draft used 100,000, a comfortable-looking ceiling that catches no real date
 * serial at all and therefore did nothing; the test asserting a 2026 serial is
 * refused is what found it. Twenty thousand is still two orders of magnitude
 * above any plausible target for ONE channel against ONE programme.
 *
 * The CONSOLIDATED total is not capped: 20,000 across even a thousand channels
 * stays well inside int4, which is what `lead_program_targets.form_target` is.
 */
export const MAX_CELL_TARGET = 20_000;

/**
 * How long a programme name may be.
 *
 * `lead_sources_name_length`'s 200 (0078), for consistency rather than because
 * a programme name is ever near it. A band label this long means the band row
 * was misidentified — a title line, a note, a merged banner — and refusing is
 * how that gets noticed rather than becoming a 200-character primary key.
 */
export const MAX_PROGRAM_LENGTH = 200;

/**
 * The characters a spreadsheet author writes to mean "none".
 *
 * ⚠ ALL THREE DASHES, NOT JUST THE HYPHEN. The client's file uses "-", but a
 * cell someone typed in Word or let Excel autocorrect carries an en dash
 * (U+2013) or an em dash (U+2212's cousin U+2014), and "–" read as a number is
 * NaN, which would refuse a file whose author thought they had written a blank.
 * Written as escapes for the reason `HEADER_SPACES` in `validation/lead.ts` is:
 * a literal en dash in source is indistinguishable from a hyphen.
 */
const DASHES = new Set(["-", "–", "—", "−"]);

/**
 * One target cell as a whole non-negative number, or null when it is not one.
 *
 * ⚠ `trunc` COMPARISON RATHER THAN A `parseInt`, and the difference is the bug
 * it avoids: `Number.parseInt("2.6")` is 2, so a cell holding 2.6 would be
 * stored as a target of 2 that nobody typed and nothing flagged.
 * `save_weekly_targets()` (0075 §4) makes the same check in SQL for the same
 * reason, and `save_lead_program_targets()` repeats it as the last line of
 * defence.
 *
 * Commas are stripped: a text cell holding "1,200" is one an author typed by
 * hand, and a thousands separator is formatting rather than data. (A cell Excel
 * FORMATTED with separators stores the raw number, so this path only ever sees
 * the hand-typed kind.)
 *
 * The leading backtick goes too — `stripLeadingBacktick()` from the leads
 * module, where its full reasoning lives. It is Meritto's trick for forcing a
 * cell to text, it turns up on any column a report author thought Excel might
 * mangle, and a number is exactly such a column.
 */
export function readTargetCell(raw: string | undefined): number | null {
  const text = stripLeadingBacktick((raw ?? "").trim()).trim();
  if (text === "" || DASHES.has(text)) return 0;

  const value = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  if (value < 0) return null;
  if (value !== Math.trunc(value)) return null;
  if (value > MAX_CELL_TARGET) return null;
  return value;
}

/* ------------------------------------------------------------------ */
/* Finding the bands                                                   */
/* ------------------------------------------------------------------ */

/** One programme and the two columns its numbers sit in. */
export interface TargetBand {
  program: string;
  formColumn: number;
  admissionColumn: number;
}

const at = (row: readonly string[] | undefined, column: number): string =>
  (row?.[column] ?? "").trim();

/**
 * The programme bands in one candidate band row.
 *
 * ⚠ A BAND IS A NON-EMPTY CELL FOLLOWED BY AN EMPTY ONE, and that rule is what
 * separates the programme bands from the leading columns without this module
 * having to know that they are called Connect, Channel and Location. The
 * leading labels are three ADJACENT non-empty cells; a merged band is one
 * non-empty cell and then the hole the merge left. So walking left to right and
 * asking "is my neighbour empty?" partitions the row correctly whatever the
 * leading columns are named, and a file that adds a fourth leading column
 * (Region, say) needs no change here.
 *
 * It also means a band row whose labels are NOT merged — two programme names in
 * adjacent cells — yields no bands at all and the file is refused by name
 * rather than read with its columns shifted by one. That is the right way round:
 * a non-merged header is a different sheet from the one this parses.
 */
export function bandsIn(row: readonly string[]): TargetBand[] {
  const bands: TargetBand[] = [];
  for (let column = 0; column < row.length; column += 1) {
    const label = at(row, column);
    if (label === "") continue;
    // The neighbour decides. Non-empty means this is a leading label sitting
    // beside another one; empty means this is a merged band.
    if (at(row, column + 1) !== "") continue;
    bands.push({
      program: label,
      formColumn: column + FORMS_OFFSET,
      admissionColumn: column + ADMISSION_OFFSET,
    });
    // Skip the hole, so a band's own empty second column is never considered
    // as the start of another band.
    column += BAND_WIDTH - 1;
  }
  return bands;
}

/**
 * The band row of a sheet, or null if it has none.
 *
 * Only the first twenty rows are searched, `findLeadHeader()`'s window and for
 * its stated reason: past that a file has no header and saying so is better
 * than finding a coincidence.
 *
 * ⚠ A ROW WITH A SUB-HEADER UNDER IT BEATS AN EARLIER ONE WITHOUT, which is
 * `findLeadHeader()`'s strict-beats-lenient structure and it is here for the
 * same reason: so that CHOOSING a sheet and PARSING it cannot be two different
 * decisions. `sheetIsTargetSheet()` below is exactly "did this find a STRICT
 * match?", so the row the choice was made on is the row the data is read under.
 * A sheet chosen on one rule and parsed on another is how a reader ends up
 * importing the row below the one it matched.
 *
 * The lenient match is still RETURNED when no strict one exists, and that is
 * what keeps a sheet with no sub-header row at all readable — the bands are
 * there, the data simply starts one row earlier. It just is not enough to
 * CHOOSE a sheet on, because merged pairs of headings are not rare and the
 * leads export has a tab that would qualify.
 *
 * Both kinds need `MIN_BANDS`; see that constant for why one band is not
 * enough even with a sub-header under it.
 */
export function findTargetBandRow(
  grid: readonly (readonly string[])[],
): { index: number; bands: TargetBand[]; strict: boolean } | null {
  const limit = Math.min(grid.length, HEADER_SCAN_ROWS);
  let lenient: { index: number; bands: TargetBand[]; strict: boolean } | null =
    null;

  for (let index = 0; index < limit; index += 1) {
    const bands = bandsIn(grid[index] ?? []);
    if (bands.length < MIN_BANDS) continue;
    if (looksLikeSubHeader(grid[index + 1], bands)) {
      return { index, bands, strict: true };
    }
    if (!lenient) lenient = { index, bands, strict: false };
  }

  return lenient;
}

/**
 * Is the row under the band row the Forms/Admission sub-header?
 *
 * ⚠ ASKED ONLY TO DECIDE WHERE THE DATA STARTS — never to find a column, and
 * never to decide which of a band's two columns is which. That is the whole
 * point of the "Bsc (IT)" note in this file's header: the sub-header row is
 * known to be wrong in at least one cell of the client's real export, so
 * nothing load-bearing may be derived from it.
 *
 * `some` rather than `every`, for exactly that reason. One typo'd cell out of
 * twenty-two must not make the row unrecognisable; a DATA row, whose band cells
 * hold numbers and dashes, matches neither word and so is never mistaken for
 * one. A sheet with no sub-header row at all is handled by this returning false
 * and the data starting one row earlier.
 */
export function looksLikeSubHeader(
  row: readonly string[] | undefined,
  bands: readonly TargetBand[],
): boolean {
  if (!row) return false;
  for (const band of bands) {
    for (const column of [band.formColumn, band.admissionColumn]) {
      const word = normaliseHeader(at(row, column));
      if (word === "forms" || word === "form" || word === "admission" || word === "admissions") {
        return true;
      }
    }
  }
  return false;
}

/**
 * Is this sheet the programme-target matrix? Asked of every tab in a workbook
 * by `readSheetGrid()`, which owns which parts a file has and in what order and
 * leaves the vocabulary question here.
 *
 * ⚠ IT ASKS FOR THE SUB-HEADER AS WELL AS THE BANDS, which is the one place
 * that row IS consulted — and consulting it here is safe for the reason
 * `looksLikeSubHeader()` gives: one recognisable word anywhere under any band
 * is enough. The bands alone would be too weak a test to choose a sheet on: any
 * tab with two merged headings across it would match, and a workbook that also
 * contains the leads export has such a tab. Bands PLUS a Forms/Admission row
 * under them is a shape no other sheet in these files has.
 *
 * Equivalent to "did `findTargetBandRow()` find a STRICT match?" — that
 * function returns one whenever the window holds one, so the two cannot
 * disagree about which row is the band row. `sheetIsLeadSheet()` is written the
 * same way against `findLeadHeader()`, for the reason stated there.
 */
export function sheetIsTargetSheet(
  grid: readonly (readonly string[])[],
): boolean {
  return findTargetBandRow(grid)?.strict === true;
}

/** How many tab names the message below lists before giving up on being exact. */
const MAX_NAMED_SHEETS = 6;

/**
 * The message for a workbook with no target matrix anywhere in it.
 *
 * ⚠ NAMING THE TABS IT LOOKED AT IS THE POINT, which is `noLeadSheetMessage()`'s
 * reasoning transplanted: the admin is holding a file they exported a minute
 * ago, and "we could not find your targets sheet" and nothing more is
 * indistinguishable from a broken upload button. Told which tabs were examined
 * and what shape was wanted, they can see in one read whether they picked the
 * wrong file or whether the sheet is simply laid out differently.
 */
export function noTargetSheetMessage(sheetNames: readonly string[]): string {
  const named = sheetNames.slice(0, MAX_NAMED_SHEETS);
  const listed =
    named.length === 0
      ? "no readable sheets"
      : named.map((name) => `“${name}”`).join(", ") +
        (sheetNames.length > named.length ? ", and others" : "");

  return `We could not find a programme-target sheet in that file. We looked at ${listed}. The targets sheet needs a row of programme names, each merged across two columns, with “Forms” and “Admission” on the row beneath.`;
}

/* ------------------------------------------------------------------ */
/* The sheet -> programme totals step                                  */
/* ------------------------------------------------------------------ */

/** One programme's consolidated target, which is what the admin is shown. */
export interface TargetProgramTotal {
  program: string;
  form_target: number;
  admission_target: number;
}

export type TargetSheetParse =
  | {
      ok: true;
      programs: TargetProgramTotal[];
      /**
       * How many channel rows were summed into the programme totals.
       *
       * Reported for the reason `parseLeadSheet()` reports `skipped`: an admin
       * who gave us a 41-row sheet and is shown 11 programmes needs to see that
       * the collapse was deliberate arithmetic rather than 30 rows going
       * missing. The upload screen renders it as "41 channels → 11 programmes".
       */
      channelsCollapsed: number;
      programCount: number;
      /** Wholly blank rows passed over, counted not hidden. */
      skipped: number;
    }
  | { ok: false; error: string };

/**
 * The channel x programme matrix, collapsed to one target per programme.
 *
 * ⚠ CHANNEL IS SUMMED AWAY, AND THAT IS THE REQUIREMENT RATHER THAN A
 * SIMPLIFICATION. `public.lead_program_targets` is keyed on
 * (rep, admission year, programme) and has no channel column, because the
 * achievement side cannot be split by channel: a lead's channel is its SOU, and
 * a rep's SOUs are whatever an admin mapped to them in `lead_source_reps`, which
 * is a different partition of the same leads. A per-channel target would
 * therefore have nothing to be compared against. So the channel dimension is
 * the admin's working detail and the programme total is the commitment.
 *
 * ⚠ CONSOLIDATED CASE-INSENSITIVELY, because the database matches that way.
 * `lead_target_achievement()` joins a target to a lead on
 * `lower(btrim(program))`, so two bands reading "B.Tech" and "B.TECH" are one
 * programme downstream and must be one row here too — otherwise the UPSERT
 * writes two rows whose targets the report then adds together anyway, and the
 * number the admin confirmed on screen is not the number stored. The FIRST
 * spelling encountered is the one kept and sent, because it is the one at the
 * leftmost band and therefore the one the admin reads first.
 *
 * A WHOLLY BLANK ROW IS SKIPPED AND COUNTED, `parseLeadSheet()`'s rule: a
 * hand-touched sheet almost always has trailing blanks, and a spacer row
 * between channel groups is common in this shape. A row with a channel name and
 * no numbers is NOT blank — it is a channel with nothing against it, which
 * contributes zeroes and is counted as a collapsed channel, because it is one.
 */
export function parseTargetSheet(
  grid: readonly (readonly string[])[],
): TargetSheetParse {
  const header = findTargetBandRow(grid);

  if (!header) {
    return {
      ok: false,
      error:
        "That file's programme columns could not be recognised. The targets sheet needs a row of programme names, each merged across two columns, above a row of “Forms” and “Admission” headings.",
    };
  }

  const { index: bandRow, bands, strict } = header;

  // Every band must carry a usable programme name. Checked before any
  // arithmetic, so a misidentified band row is reported as such rather than as
  // forty bad cells.
  for (const band of bands) {
    if (band.program.length > MAX_PROGRAM_LENGTH) {
      return {
        ok: false,
        error: `One of the programme headings is too long to be a programme name (over ${MAX_PROGRAM_LENGTH} characters). Check that row ${bandRow + 1} of the sheet is the programme row.`,
      };
    }
  }

  /*
   * ⚠ `strict` IS THE SAME ANSWER `findTargetBandRow()` CHOSE THE ROW ON, not a
   * second look at the sub-header. Re-asking `looksLikeSubHeader()` here would
   * be a second opinion about one thing, and the day the two differ the data
   * starts on the wrong row with every total silently including a header.
   */
  const dataStart = strict ? bandRow + 2 : bandRow + 1;

  /*
   * Insertion-ordered, so the programmes come out left-to-right as they sit on
   * the sheet. A `Map` preserves that, which is what lets the upload screen
   * list them in the order the admin is looking at — the same argument
   * `shapeLeadsReport()` makes for not re-sorting the RPC's rows.
   */
  const totals = new Map<string, TargetProgramTotal>();
  for (const band of bands) {
    const key = band.program.trim().toLowerCase();
    if (!totals.has(key)) {
      totals.set(key, {
        program: band.program.trim(),
        form_target: 0,
        admission_target: 0,
      });
    }
  }

  let channelsCollapsed = 0;
  let skipped = 0;

  for (let index = dataStart; index < grid.length; index += 1) {
    const row = grid[index] ?? [];
    if (row.every((value) => (value ?? "").trim() === "")) {
      skipped += 1;
      continue;
    }

    for (const band of bands) {
      const form = readTargetCell(row[band.formColumn]);
      const admission = readTargetCell(row[band.admissionColumn]);

      /*
       * ⚠ REFUSED BY NAME, NOT ZEROED. See this module's header for why this
       * importer is strict where the leads one is forgiving. The message names
       * the programme and the SPREADSHEET row — `index + 1`, because a
       * spreadsheet's rows are 1-based and the admin is going to go and look at
       * it — so the admin can find the cell rather than hunt the sheet.
       */
      if (form === null || admission === null) {
        return {
          ok: false,
          error: `Row ${index + 1} of the sheet has a value under “${band.program}” that is not a whole number of 0 or more. Use a number, or “-” for none.`,
        };
      }

      const total = totals.get(band.program.trim().toLowerCase());
      // Unreachable: every band seeded the map above. Guarded rather than
      // asserted because a null here would silently drop a programme's column.
      if (!total) continue;
      total.form_target += form;
      total.admission_target += admission;
    }

    channelsCollapsed += 1;
  }

  if (channelsCollapsed === 0) {
    return {
      ok: false,
      error:
        "That sheet has a programme row but no channel rows with targets under it.",
    };
  }

  const programs = [...totals.values()];

  return {
    ok: true,
    programs,
    channelsCollapsed,
    programCount: programs.length,
    skipped,
  };
}

/* ------------------------------------------------------------------ */
/* The payload                                                         */
/* ------------------------------------------------------------------ */

/**
 * The lowest and highest admission year the app will store.
 *
 * ⚠ THE SAME PAIR AS `lead_program_targets_year_valid`, deliberately
 * duplicated. The CHECK is the rule that actually holds; this is so the admin
 * is told "that is not a year we can report on" by the form rather than by a
 * 23514 from Postgres. `lead_target_achievement()` repeats the range a third
 * time for its own parameter, which is the same three-places arrangement
 * CLAUDE.md records for the photo rule.
 */
export const MIN_ADMISSION_YEAR = 2000;
export const MAX_ADMISSION_YEAR = 2100;

/**
 * One row as `public.save_lead_program_targets()` reads it.
 *
 * ⚠ THE KEYS ARE snake_case BECAUSE THIS OBJECT IS THE JSON CONTRACT WITH THAT
 * FUNCTION, which reads every field with `->>`. The same reasoning
 * `leadRowSchema` gives: a rename on either side would silently null a column
 * rather than failing, because `->>` on a missing key is NULL and not an error.
 *
 * `program` is trimmed but NOT case-folded. The admin's spelling is what the
 * report labels the row with, and the matching is `lower(btrim(...))` in SQL —
 * so lower-casing here would make every target read "b.tech" on screen for no
 * gain.
 */
export const leadTargetRowSchema = z.object({
  // `z.uuid()` rather than `z.string().uuid()`: zod 4's top-level form, which
  // is what every other schema in this directory uses (admin.ts, feedback.ts,
  // visit.ts, closing-report.ts).
  rep_id: z.uuid("That rep could not be identified."),
  admission_year: z
    .number()
    .int("An admission year is a whole number.")
    .min(MIN_ADMISSION_YEAR, "That admission year is too early.")
    .max(MAX_ADMISSION_YEAR, "That admission year is too late."),
  program: z
    .string()
    .trim()
    .min(1, "Every target needs a programme name.")
    .max(MAX_PROGRAM_LENGTH, "That programme name is too long."),
  form_target: z
    .number()
    .int("A form target is a whole number.")
    .min(0, "A form target cannot be negative."),
  admission_target: z
    .number()
    .int("An admission target is a whole number.")
    .min(0, "An admission target cannot be negative."),
});

export type LeadTargetRow = z.infer<typeof leadTargetRowSchema>;

/**
 * How many target rows one save may carry.
 *
 * Forty-seven reps times a dozen programmes is about 560; two thousand leaves a
 * lot of room and still bounds what a single action can be made to swallow.
 * Stated as a schema limit rather than a comment for `MAX_UPLOAD_ROWS`'s reason:
 * the payload arrives from a browser and nothing else caps it.
 */
export const MAX_TARGET_ROWS = 2_000;

export const leadTargetUploadSchema = z.object({
  rows: z
    .array(leadTargetRowSchema)
    .min(1, "There are no targets to save.")
    .max(
      MAX_TARGET_ROWS,
      `That is more than ${MAX_TARGET_ROWS.toLocaleString("en-IN")} targets in one save. Upload one rep at a time.`,
    ),
});

export type LeadTargetUpload = z.infer<typeof leadTargetUploadSchema>;

/**
 * Combine what the sheet said with what the admin chose.
 *
 * The one place the two halves meet, so neither the parser nor the action has
 * to know about the other's shape — and so the "rep and year come from the UI"
 * rule in this module's header has exactly one implementation.
 */
export function toTargetRows(
  programs: readonly TargetProgramTotal[],
  repId: string,
  admissionYear: number,
): LeadTargetRow[] {
  return programs.map((entry) => ({
    rep_id: repId,
    admission_year: admissionYear,
    program: entry.program,
    form_target: entry.form_target,
    admission_target: entry.admission_target,
  }));
}

/** Collapses zod issues into one message per field, for inline display. */
export function leadTargetFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".");
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return fieldErrors;
}
