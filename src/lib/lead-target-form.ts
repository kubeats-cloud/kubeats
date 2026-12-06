import { todayISO } from "@/lib/dates";
import {
  MAX_ADMISSION_YEAR,
  MAX_PROGRAM_LENGTH,
  MIN_ADMISSION_YEAR,
  leadTargetUploadSchema,
  toTargetRows,
  type LeadTargetRow,
  type TargetProgramTotal,
} from "@/lib/validation/lead-target";

/**
 * The Manage Targets screen's model — everything it decides, with no React and
 * no database anywhere near it.
 *
 * ⚠ IT EXISTS BECAUSE THIS PROJECT HAS NO DOM TEST ENVIRONMENT, which
 * `vitest.config.mts` states as a deliberate split: pure logic in `tests/unit`,
 * Postgres rules in `tests/integration`, and nothing in between. So a rule that
 * lives inside a component is a rule no test can ask about —
 * `capture-fields.test.ts` records the bargain that leaves, which is asserting
 * against the component's SOURCE TEXT. Every decision on this screen that could
 * be wrong is therefore here instead: what a draft row is, what a blank cell
 * means, which rows become a save, and the two refusals.
 * `lead-targets.ts` makes the same argument for `buildTargetAchievementModel()`.
 *
 * ⚠ ONE SAVE PATH FOR BOTH HALVES OF THE SCREEN. The admin can type targets in
 * by hand OR upload the client's channel x programme sheet, and the obvious
 * build is two flows: the table calling `toTargetRows()` on its own state and
 * the upload calling it on the parser's output. That is two implementations of
 * "stamp the rep and the year onto these programmes" and therefore two places
 * to forget the rep/year guard — on the upload side especially, because the
 * SHEET CARRIES NEITHER (see `validation/lead-target.ts`'s header) and a save
 * with no rep would be refused by Postgres with a message about a uuid. So the
 * upload's consolidated totals become DRAFT ROWS (`draftFrom()`) and go through
 * `toSaveRows()` exactly as hand-typed ones do.
 *
 * ⚠ NUMBERS ARE HELD AS TEXT, and that is not laziness. An `<input>` holds a
 * string; `useState<number>` forces a parse on every keystroke, and the two
 * values a parse cannot represent are the ones a half-typed field is always
 * passing through — "" and a lone "-". Storing `Number("")` as 0 means a field
 * the admin has just CLEARED reads 0, which is a real target ("not chasing this
 * programme") rather than an absence, and it cannot then be told apart from one
 * they typed. `targets-form.tsx` holds the weekly metrics as text for the same
 * reason. The conversion happens once, in `toSaveRows()`.
 */

/** One row of the editable table, exactly as the inputs hold it. */
export interface TargetDraftRow {
  /**
   * React's key, and it must NOT be the programme name.
   *
   * The name is editable, so keying on it remounts the input on every
   * keystroke — which loses focus, loses the caret position and makes the
   * field impossible to type in. Keyed on an opaque id instead, handed out by
   * `nextDraftKey()` and never reused.
   */
  key: string;
  program: string;
  formTarget: string;
  admissionTarget: string;
}

/**
 * How many digits a target field accepts.
 *
 * ⚠ DELIBERATELY NOT `MAX_CELL_TARGET`, which bounds one CELL OF A SPREADSHEET
 * at 20,000 and is a sanity check against an Excel date serial pasted into a
 * target column. This bounds a CONSOLIDATED FIGURE, which is legitimately
 * larger — the client's sheet sums forty-one channels into each programme — so
 * borrowing the cell cap here would refuse a total the upload path computes and
 * stores quite happily. Six digits is past any plausible annual intake and
 * still stops a phone number being typed into the wrong box.
 */
export const MAX_TARGET_DIGITS = 6;

/**
 * Keep an input to digits.
 *
 * Applied on CHANGE rather than on save, so the field cannot hold a value that
 * would be refused later — the same stripping `targets-form.tsx` does on the
 * weekly metrics. A minus sign is stripped with everything else: there is no
 * negative target, `leadTargetRowSchema` refuses one and so does
 * `lead_program_targets_non_negative`.
 */
export const digitsOnly = (value: string): string =>
  value.replace(/\D/g, "").slice(0, MAX_TARGET_DIGITS);

/**
 * The year the picker mounts on.
 *
 * ⚠ FROM `todayISO()` AND NOT FROM `new Date().getFullYear()`, which is the
 * whole of CLAUDE.md's dates rule applied to an integer: the server renders in
 * UTC and the admin's browser renders in UTC+5:30, so for five and a half hours
 * either side of a new year the two disagree about which year it is, and a
 * number that differs between the server render and the hydration is React
 * error #418 on the control the screen opens on. `todayISO()` is the app's one
 * definition of the current day in Asia/Kolkata, and slicing its year off is
 * the cheapest way to be sure both ends say the same thing.
 *
 * It is the CALENDAR year rather than an intake-season guess. The client's file
 * is named for its year and the admin is holding it; offering next year in
 * December would be this module inventing a policy nobody stated.
 */
export function currentAdmissionYear(now?: Date): number {
  // `todayISO`'s own parameter defaults to `new Date()`, so passing undefined
  // through is the same call as making none.
  return Number(todayISO(now).slice(0, 4));
}

/** A fresh key, never one already in the table. */
export function nextDraftKey(draft: readonly TargetDraftRow[]): string {
  let highest = -1;
  for (const row of draft) {
    const found = /^row-(\d+)$/.exec(row.key);
    if (found) highest = Math.max(highest, Number(found[1]));
  }
  return `row-${highest + 1}`;
}

/** An empty row for the admin to type into. */
export function blankDraftRow(
  draft: readonly TargetDraftRow[],
  program = "",
): TargetDraftRow {
  return {
    key: nextDraftKey(draft),
    program,
    formTarget: "",
    admissionTarget: "",
  };
}

/**
 * Stored targets — or a spreadsheet's consolidated totals — as draft rows.
 *
 * A stored ZERO is rendered as "0" and not as a blank, because the two mean
 * different things in this schema and 0084 §1 says so: an absent row means
 * "nobody has said", a row holding zero means "this rep is not chasing this
 * programme this year". Blanking it on the way into the form would quietly
 * turn the second back into the first the next time the admin saved.
 */
export function draftFrom(
  programs: readonly TargetProgramTotal[],
): TargetDraftRow[] {
  return programs.map((entry, index) => ({
    key: `row-${index}`,
    program: entry.program,
    formTarget: String(entry.form_target),
    admissionTarget: String(entry.admission_target),
  }));
}

/** Has the admin typed anything into this row at all? */
const rowIsEmpty = (row: TargetDraftRow): boolean =>
  row.program.trim() === "" &&
  row.formTarget.trim() === "" &&
  row.admissionTarget.trim() === "";

/**
 * A blank number field is zero.
 *
 * The sheet's own convention, where `readTargetCell()` reads "-" and "" as 0
 * for the reason stated there. A row only reaches this function because it has
 * a programme name on it, so the admin has already said "this programme
 * counts"; leaving one of its two boxes empty means "none of those", which is
 * zero. It does NOT mean "leave this row out" — that is what an empty row is
 * for, and `rowIsEmpty()` has already removed those.
 */
const numberFrom = (text: string): number => {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : Number(trimmed);
};

export type SaveRowsResult =
  | { ok: true; rows: LeadTargetRow[] }
  | { ok: false; error: string };

/**
 * The year a text field holds, or null when it does not hold one.
 *
 * Exported because the picker greys the table out until the year is valid, and
 * it must make that judgement with exactly the same rule the save uses.
 */
export function parseAdmissionYear(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const year = Number(trimmed);
  if (year < MIN_ADMISSION_YEAR || year > MAX_ADMISSION_YEAR) return null;
  return year;
}

/**
 * The table (or the upload's preview) as rows `saveLeadProgramTargets()` takes.
 *
 * ⚠ THE SCREEN'S ONLY GATE, and every refusal it can make is here rather than
 * spread across a disabled button, a required attribute and an action. The two
 * that matter are the ones the SHEET cannot answer:
 *
 *   - NO REP. The file is one rep's targets and says so nowhere in its cells,
 *     so the rep comes from the combobox. Saving without one would post
 *     `rep_id: ""`, which `leadTargetRowSchema` refuses with "That rep could
 *     not be identified" — true, and useless to an admin who was never asked
 *     for a rep in the first place.
 *   - NO YEAR, or one outside 2000-2100. The same pair as
 *     `lead_program_targets_year_valid`, asked here so the admin is told "that
 *     is not a year we can report on" by the form rather than by a 23514. Zero
 *     and 202 are the typos this catches: both parse as integers, neither is a
 *     year, and a target stored under year 202 is invisible to every report.
 *
 * ⚠ A DUPLICATE PROGRAMME IS REFUSED RATHER THAN SUMMED, and silence here would
 * be the screen's worst failure mode. `save_lead_program_targets()` loops and
 * UPSERTS, so two rows reading "B.Tech" and "b.tech" write the first and then
 * overwrite it with the second: the receipt says two targets saved, the table
 * reloads showing one row holding only the second row's numbers, and the first
 * row's figures are gone with nothing on screen to say so. Compared
 * case-insensitively because that is how the database matches —
 * `lead_target_achievement()` joins on `lower(btrim(program))` — and because
 * `parseTargetSheet()` consolidates its bands the same way for the same reason.
 *
 * ⚠ AND IT STILL RUNS THE SCHEMA. Everything above names the row it is
 * complaining about, which zod cannot do as well; `leadTargetUploadSchema` is
 * then the last word on the shape, so a field this function forgot to check
 * cannot reach the action unvalidated. The action re-validates regardless — a
 * browser is not a boundary — and the RPC is the third look.
 */
export function toSaveRows(
  draft: readonly TargetDraftRow[],
  repId: string | null,
  yearText: string,
): SaveRowsResult {
  if (!repId || repId.trim() === "") {
    return {
      ok: false,
      error: "Choose a representative before saving these targets.",
    };
  }

  const trimmedYear = yearText.trim();
  if (trimmedYear === "") {
    return {
      ok: false,
      error: "Enter the admission year these targets are for.",
    };
  }
  const year = parseAdmissionYear(trimmedYear);
  if (year === null) {
    return {
      ok: false,
      error: `An admission year is a whole number between ${MIN_ADMISSION_YEAR} and ${MAX_ADMISSION_YEAR}.`,
    };
  }

  const totals: TargetProgramTotal[] = [];
  const seen = new Map<string, string>();

  for (const [index, row] of draft.entries()) {
    if (rowIsEmpty(row)) continue;

    const program = row.program.trim();
    // Numbered as the admin reads the table, so "row 3" is the third row they
    // can see rather than the third element of an array.
    const where = `Row ${index + 1}`;

    if (program === "") {
      return {
        ok: false,
        error: `${where} has targets but no programme name. Name the programme, or clear the numbers.`,
      };
    }
    if (program.length > MAX_PROGRAM_LENGTH) {
      return {
        ok: false,
        error: `${where}'s programme name is longer than ${MAX_PROGRAM_LENGTH} characters.`,
      };
    }

    const key = program.toLowerCase();
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      return {
        ok: false,
        error: `“${earlier}” is listed twice${
          earlier === program ? "" : ` (also as “${program}”)`
        }. Give each programme one row — the two would overwrite each other.`,
      };
    }
    seen.set(key, program);

    totals.push({
      program,
      form_target: numberFrom(row.formTarget),
      admission_target: numberFrom(row.admissionTarget),
    });
  }

  if (totals.length === 0) {
    return { ok: false, error: "There are no targets to save." };
  }

  const rows = toTargetRows(totals, repId, year);
  const parsed = leadTargetUploadSchema.safeParse({ rows });
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Those targets could not be saved.",
    };
  }

  return { ok: true, rows: parsed.data.rows };
}

/**
 * What to offer under the programme input.
 *
 * ⚠ THE LEADS' OWN SPELLINGS ARE THE POINT OF THIS LIST, not a convenience. A
 * target's programme is free text matched to `leads.programs` — itself free
 * text out of Meritto — by `lower(btrim(...))` equality and by nothing else, so
 * a target typed "B.Tech." against an export saying "B.Tech" matches no lead
 * and reports zero achievement for ever, with nothing wrong on the face of it.
 * 0084's header and `LeadTargetProgramRow.targetWithoutLeads` both record that
 * there is no foreign key which could prevent it. Offering the spellings the
 * snapshot actually uses is the cheapest defence available: the admin picks
 * rather than types, and the two sides match by construction.
 *
 * The targets' own spellings come first because they are what this rep's table
 * and every report row are already labelled with, so choosing one of those
 * cannot introduce a second spelling of a programme that is already committed
 * to. De-duplicated case-insensitively, keeping the first spelling seen, for
 * `listTargetPrograms()`'s reason: two entries that select the same rows are
 * worse than one.
 */
export function programSuggestions(
  targetPrograms: readonly string[],
  leadPrograms: readonly string[],
): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const raw of [...targetPrograms, ...leadPrograms]) {
    const label = (raw ?? "").trim();
    const key = label.toLowerCase();
    if (label === "" || seen.has(key)) continue;
    seen.add(key);
    options.push(label);
  }
  return options;
}
