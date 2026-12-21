import {
  normaliseHeader,
  type SheetParse as LeadSheetParse,
} from "@/lib/validation/lead";
import {
  studentStatusIsOpen,
  subStatusesForStatus,
  type StudentLeadCatalogue,
  type StudentLeadStatusOption,
} from "@/lib/validation/student-lead";

/**
 * The student-lead importer's vocabulary: which headings it recognises, which
 * sheet it wants, and what makes one row importable.
 *
 * ⚠ IT TAKES A REP'S OWN FILE, NOT OUR TEMPLATE, AND THAT IS THE WHOLE POINT
 * OF THE REWRITE. The first version of this module asked a rep to reshape
 * their spreadsheet into the template before it would read it, and the client's
 * real file — fifty rows, their own headings, programmes spelled their way,
 * no Status column and no Follow-up Date column — detected fifty rows and
 * imported NONE of them. Three rules did it, and all three were defensible on
 * their own:
 *
 *   "Status is required."            a sheet with no Status column refused
 *                                    every row in it.
 *   "Program X is not on the list."  exact lower(btrim()) equality against
 *                                    public.programs, so "B.Tech CSE" against
 *                                    a catalogue holding "B.Tech Computer
 *                                    Science" was a refusal rather than a
 *                                    match.
 *   "...so a Follow-up Date is       FO048's browser half. "New Lead" is
 *    needed."                        seeded category='open' (0087 section 8),
 *                                    so the status a dateless row defaults to
 *                                    is itself a status that demands a date.
 *
 * Together they are a template validator wearing an importer's clothes. What
 * replaces them:
 *
 *   THE ONLY HARD REQUIREMENTS ARE A NAME AND ONE WAY TO REACH THE PERSON.
 *   Everything else — programme, status, sub-status, follow-up date — is
 *   optional, and a row missing all four imports.
 *
 *   NOTHING IS REFUSED FOR BEING UNRECOGNISED; IT IS PRESERVED AND FLAGGED.
 *   An unmatched programme keeps its text in `unmapped_program`, an unmatched
 *   status in `unmapped_status`, and every column we do not have a field for
 *   in `extra_fields` — so the rep can map it afterwards from the lead's own
 *   page instead of editing a spreadsheet and uploading it again.
 *
 *   FO048 IS NOT BYPASSED. An open status with no date in the file gets a
 *   follow-up due TODAY rather than no follow-up at all, which keeps the
 *   database rule intact for both paths (the manual one still demands a date
 *   from the rep, and must) and puts fifty new leads on the rep's own list
 *   instead of nowhere. `bulk_insert_student_leads()` writes that date from
 *   `app_today()`; this module only flags the rows it will apply to.
 *
 * ⚠ A THIRD IMPORTER, AND THE READER WAS ALREADY PARAMETERISED FOR IT.
 * `readSheetGrid()` (xlsx-read.ts:435) takes `isWantedSheet` and
 * `noSheetMessage`, defaulting to the leads pair — and its own header records
 * that the parameter exists precisely because a second importer arrived:
 *
 *     "It used to read 'a second importer would turn `sheetIsLeadSheet` into a
 *      parameter — there is one, so it is not'. There are now two ... So the
 *      test is a parameter, and it DEFAULTS to the leads pair — every existing
 *      caller passes nothing and gets byte-for-byte the behaviour it had."
 *
 * This is the third. NOTHING in `xlsx-read.ts`, `validation/lead.ts` or
 * `validation/lead-target.ts` is touched; the two functions at the foot of
 * this file are passed in, and the Meritto and programme-target importers go
 * on behaving exactly as they did.
 *
 * ⚠ IT IS A PLAIN MODULE. The upload form imports it directly, and the server
 * action imports it to re-validate — the same arrangement
 * `validation/student-lead.ts` has, and for the same reason: a `"use server"`
 * file may export nothing but async functions.
 */

/* ------------------------------------------------------------------ */
/* The columns                                                         */
/* ------------------------------------------------------------------ */

export type StudentLeadField =
  | "student_name"
  | "mobile"
  | "email"
  | "program"
  | "status"
  | "sub_status"
  | "follow_up_date"
  | "remarks";

/**
 * Heading as it appears in the spreadsheet -> the field it fills.
 *
 * ⚠ KEYS ARE ALREADY `normaliseHeader()`d — lower case, collapsed whitespace,
 * no trailing colon or asterisk. That function is `validation/lead.ts`'s and
 * is REUSED rather than copied, because it carries a year of hard-won
 * knowledge about what a real export's header actually contains: U+00A0
 * instead of a space (a header copied out of a web table), U+2007, U+202F, and
 * the zero-width family which is invisible even in rendered text. A second
 * copy of that regex set would drift the first time one of them was found
 * again.
 *
 * SEVERAL SPELLINGS PER FIELD, because the template this app hands out is not
 * the only file that will be uploaded to it. A rep who types their own sheet
 * writes "Mobile", the template says "Mobile Number", and a counsellor
 * exporting from somewhere else writes "Contact Number". All three mean the
 * column. `headerColumnsIn()` below is first-wins per FIELD, so a sheet
 * carrying two of them takes the leftmost.
 *
 * ⚠ AN UNRECOGNISED HEADING IS NOT A PROBLEM ANY MORE. It falls through to
 * `STUDENT_LEAD_EXTRA_COLUMNS` and then to its own heading text, and the cell
 * is kept on the lead. So adding a spelling here is about putting a value in
 * the RIGHT FIELD, never about whether the column survives the import.
 */
export const STUDENT_LEAD_COLUMNS = {
  "student name": "student_name",
  "name": "student_name",
  "full name": "student_name",
  "candidate name": "student_name",
  "mobile number": "mobile",
  "mobile": "mobile",
  "mobile no": "mobile",
  "phone": "mobile",
  "phone number": "mobile",
  "contact number": "mobile",
  "contact no": "mobile",
  "contact": "mobile",
  "email id": "email",
  "email": "email",
  "email address": "email",
  "e-mail": "email",
  "program": "program",
  "programme": "program",
  "course": "program",
  "program applied": "program",
  "course applied": "program",
  "status": "status",
  "lead status": "status",
  "current status": "status",
  "sub status": "sub_status",
  "sub-status": "sub_status",
  "substatus": "sub_status",
  "sub stage": "sub_status",
  "sub-stage": "sub_status",
  "lead sub status": "sub_status",
  "follow-up date": "follow_up_date",
  "follow up date": "follow_up_date",
  "followup date": "follow_up_date",
  "follow up": "follow_up_date",
  "follow-up": "follow_up_date",
  "next follow-up": "follow_up_date",
  "next follow up": "follow_up_date",
  "remarks": "remarks",
  "remark": "remarks",
  "notes": "remarks",
  "comments": "remarks",
} as const satisfies Record<string, StudentLeadField>;

/**
 * The columns that are KEPT rather than mapped, under a canonical label.
 *
 * ⚠ THIS TABLE IS ABOUT THE LABEL, NOT ABOUT SURVIVAL. Every heading we cannot
 * place is preserved either way — see `extrasIn()` — so the only thing an
 * entry here buys is that two files spelling one thing differently land under
 * ONE key on the lead, rather than "Pin Code" on today's import and "PIN" on
 * next month's. The named set is the client's list; anything else keeps the
 * rep's own wording, which is better than a label we invented for it.
 *
 * ⚠ AND NOTHING HERE MAY COLLIDE WITH `STUDENT_LEAD_COLUMNS`. A heading in
 * both would be ambiguous between filling a field and being kept beside it;
 * `headerColumnsIn()` resolves it in the mapped field's favour and
 * `student-lead-parse.test.ts` asserts the two key sets are disjoint, so the
 * question cannot arise by accident.
 */
export const STUDENT_LEAD_EXTRA_COLUMNS: Record<string, string> = {
  "institute": "Institute",
  "institute name": "Institute",
  "school": "Institute",
  "school name": "Institute",
  "college": "Institute",
  "college name": "Institute",
  "address": "Address",
  "full address": "Address",
  "city": "City",
  "district": "City",
  "state": "State",
  "pin": "PIN",
  "pin code": "PIN",
  "pincode": "PIN",
  "postal code": "PIN",
  "zip": "PIN",
  "zip code": "PIN",
  "interested program": "Interested Programme",
  "interested programme": "Interested Programme",
  "interested course": "Interested Programme",
  "program interested": "Interested Programme",
  "program interested in": "Interested Programme",
  "parent contact": "Parent Contact",
  "parent mobile": "Parent Contact",
  "parent number": "Parent Contact",
  "parent phone": "Parent Contact",
  "guardian contact": "Parent Contact",
  "guardian mobile": "Parent Contact",
  "father mobile": "Parent Contact",
  "source": "Source",
  "lead source": "Source",
  "source name": "Source",
  "registration date": "Registration Date",
  "registered on": "Registration Date",
  "registation date": "Registration Date",
  "enquiry date": "Registration Date",
  "enquiry on": "Registration Date",
};

/**
 * Our field -> the heading the TEMPLATE prints, for a message a person can act
 * on.
 *
 * ⚠ `Record<StudentLeadField, string>`, SO TYPESCRIPT FORCES AN ENTRY FOR
 * EVERY FIELD — the reason `CLIENT_HEADINGS` in `validation/lead.ts` is typed
 * the same way. A field added above with no heading here would compile only if
 * this were partial, and the gap would surface as "that file is missing the
 * “undefined” column" in front of a rep holding the file.
 */
export const STUDENT_LEAD_HEADINGS: Record<StudentLeadField, string> = {
  student_name: "Student Name",
  mobile: "Mobile Number",
  email: "Email ID",
  program: "Program",
  status: "Status",
  sub_status: "Sub Status",
  follow_up_date: "Follow-up Date",
  remarks: "Remarks",
};

/**
 * The columns an import cannot proceed without.
 *
 * "Required" here means THE COLUMN must exist, never that every cell in it is
 * filled. `validation/lead.ts` makes the same distinction.
 *
 * ⚠ IT IS THE NAME AND NOTHING ELSE, and it is now the ONLY column-level
 * requirement in the module. Status was never on this list; what has gone is
 * the per-ROW refusal that made its absence fatal anyway. A sheet with a Name
 * column and nothing else recognisable still needs a mobile or an email
 * SOMEWHERE — that is `contactOf()`'s rule, asked per row, because a file may
 * carry mobiles for some students and emails for others.
 */
export const STUDENT_LEAD_REQUIRED_COLUMNS: readonly StudentLeadField[] = [
  "student_name",
];

/* ------------------------------------------------------------------ */
/* Finding the sheet                                                   */
/* ------------------------------------------------------------------ */

/** How far down a sheet a header row is looked for. `validation/lead.ts`'s 20. */
const HEADER_SCAN_ROWS = 20;

/** The recognised headings in ONE row, by the column index each sits at. */
function headerColumnsIn(
  row: readonly string[],
): Map<number, StudentLeadField> {
  const found = new Map<number, StudentLeadField>();
  row.forEach((raw, column) => {
    const field = (STUDENT_LEAD_COLUMNS as Record<string, StudentLeadField>)[
      normaliseHeader(raw)
    ];
    // First wins per FIELD: a file carrying both "Mobile" and "Mobile Number"
    // takes the leftmost, and the second — usually empty — does not override
    // it. `validation/lead.ts` states the same rule for merged-cell copies.
    if (field && ![...found.values()].includes(field)) found.set(column, field);
  });
  return found;
}

/**
 * The columns that are not a field, by the label each will be kept under.
 *
 * A heading we can name gets its canonical label; one we cannot keeps its own
 * wording, collapsed and trimmed but otherwise as the rep wrote it. A BLANK
 * heading is skipped — a column with no name and no field is a spacer, and
 * "" is not a label anybody can read on a lead's page.
 *
 * A LATER COLUMN WITH THE SAME LABEL IS SKIPPED, not merged: two columns
 * folding to one key would make the value depend on which was read last.
 */
function extrasIn(
  row: readonly string[],
  mapped: ReadonlyMap<number, StudentLeadField>,
): Map<number, string> {
  const found = new Map<number, string>();
  const used = new Set<string>();

  row.forEach((raw, column) => {
    if (mapped.has(column)) return;
    const key = normaliseHeader(raw);
    if (key === "") return;
    // A heading that maps to a field we already took from an earlier column
    // is a duplicate spelling, not an extra — keeping it would print "Mobile"
    // twice on the lead, once as the field and once as a note.
    if ((STUDENT_LEAD_COLUMNS as Record<string, StudentLeadField>)[key]) return;

    const label =
      STUDENT_LEAD_EXTRA_COLUMNS[key] ?? raw.replace(/\s+/g, " ").trim();
    if (label === "" || used.has(label)) return;
    used.add(label);
    found.set(column, label);
  });

  return found;
}

/**
 * ⚠ THE HEADINGS THAT IDENTIFY THIS SHEET AMONG A WORKBOOK'S TABS, which is a
 * DIFFERENT QUESTION from "can it be imported" and conflating the two is the
 * mistake `validation/lead.ts` warns about at length. That one is answered by
 * `STUDENT_LEAD_REQUIRED_COLUMNS` with a message naming a missing column; this
 * is asked of EVERY tab, where a wrong answer means reading somebody's summary
 * table as though it were people.
 *
 * NAME PLUS ONE OF STATUS, PROGRAM, MOBILE OR EMAIL. The name alone is far too
 * weak — "Name" is a column in almost any sheet, including a pivot's row
 * labels — so a second recognisable heading is required. Any of four rather
 * than Status specifically, so a NEAR-MISS file is still CHOSEN: a sheet with
 * Name and Email but no Status is a perfectly good import now, and used to be
 * rejected sheet-and-all.
 */
function identifiesStudentLeadSheet(
  columns: ReadonlyMap<number, StudentLeadField>,
): boolean {
  const present = new Set(columns.values());
  return (
    present.has("student_name") &&
    (present.has("status") ||
      present.has("program") ||
      present.has("mobile") ||
      present.has("email"))
  );
}

/**
 * The header row of a sheet, or null.
 *
 * A row carrying the IDENTIFYING columns wins over an earlier one that merely
 * has something recognisable — `findLeadHeader()`'s rule, and it closes the
 * same shadowing hole: a sheet whose title line happens to read "Name" would
 * otherwise be taken as the header and the real one below it read as data. The
 * lenient match is still returned when no strict one exists, which is what
 * keeps the error messages precise.
 */
export function findStudentLeadHeader(
  grid: readonly (readonly string[])[],
): { index: number; columns: Map<number, StudentLeadField> } | null {
  const limit = Math.min(grid.length, HEADER_SCAN_ROWS);
  let lenient: { index: number; columns: Map<number, StudentLeadField> } | null =
    null;

  for (let index = 0; index < limit; index += 1) {
    const columns = headerColumnsIn(grid[index] ?? []);
    if (columns.size === 0) continue;
    if (identifiesStudentLeadSheet(columns)) return { index, columns };
    if (!lenient) lenient = { index, columns };
  }

  return lenient;
}

/**
 * Is this the student-leads sheet? Asked of every tab by `readSheetGrid()`.
 *
 * Equivalent to "did `findStudentLeadHeader()` find a STRICT match?" — so the
 * two cannot disagree about which row is the header. A sheet chosen on one
 * rule and then parsed on another is how a reader ends up importing the row
 * below the one it matched.
 */
export function sheetIsStudentLeadSheet(
  grid: readonly (readonly string[])[],
): boolean {
  const header = findStudentLeadHeader(grid);
  return header !== null && identifiesStudentLeadSheet(header.columns);
}

const MAX_NAMED_SHEETS = 6;

export const STUDENT_LEAD_SHEET_HEADINGS =
  `${STUDENT_LEAD_HEADINGS.student_name} plus one of ` +
  `${STUDENT_LEAD_HEADINGS.status}, ${STUDENT_LEAD_HEADINGS.program}, ` +
  `${STUDENT_LEAD_HEADINGS.mobile} or ${STUDENT_LEAD_HEADINGS.email}`;

/**
 * What a workbook with no student-leads sheet is told.
 *
 * ⚠ NAMING THE TABS IT LOOKED AT IS THE POINT, not decoration — a rep is
 * holding a file they made a minute ago, and "we could not find your sheet"
 * and nothing more is indistinguishable from a broken upload button.
 */
export function noStudentLeadSheetMessage(
  sheetNames: readonly string[],
): string {
  const listed = sheetNames
    .slice(0, MAX_NAMED_SHEETS)
    .map((name) => `“${name}”`);
  if (sheetNames.length > MAX_NAMED_SHEETS) listed.push("and others");

  return (
    "Couldn't find the student leads sheet in that file — no sheet in it has " +
    `the expected column headings. It needs ${STUDENT_LEAD_SHEET_HEADINGS} on ` +
    "one row. Download the template if you are starting from scratch." +
    (listed.length > 0 ? ` Sheets looked at: ${listed.join(", ")}.` : "")
  );
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

/**
 * A spreadsheet date cell, as `YYYY-MM-DD` — or null.
 *
 * ⚠ THIS IS THE COMPLICATION `xlsx-read.ts` DELIBERATELY DECLINED, and the
 * importer has to take it on. That module's header says so:
 *
 *     "WHAT THIS DELIBERATELY DOES NOT DO: ... date serials (a date cell comes
 *      back as the raw number — the leads import has no date column, and
 *      guessing at the 1900/1904 epoch and the cell format to avoid it is
 *      exactly the complexity a real library is for)"
 *
 * This import HAS a date column, so the number arrives and has to be read. The
 * reasoning, in order:
 *
 *   A SERIAL IS A NUMBER OF DAYS SINCE 1899-12-30. Not 1900-01-01: Excel
 *   believes 1900 was a leap year (it was not — a 1-2-3 compatibility bug
 *   enshrined in the format), so serial 60 is a date that never existed and
 *   every serial after it is one day ahead of the true count. Anchoring at
 *   1899-12-30 absorbs both the off-by-one and the phantom day for every date
 *   from 1900-03-01 onwards, which is every date anybody will ever type into
 *   this form.
 *
 *   THE 1904 EPOCH IS NOT SUPPORTED, and that is a decision rather than an
 *   omission. It is a per-workbook flag in `workbook.xml` that the reader does
 *   not surface, it has been off by default since Excel 2011, and a file
 *   carrying it would read every date four years and a day early — which the
 *   RANGE CHECK below catches as "not a sensible date" rather than importing
 *   silently. Loud and wrong beats quiet and wrong.
 *
 *   A TEXT DATE IS ACCEPTED IN THREE SHAPES because a hand-typed sheet is the
 *   normal case here, unlike the Meritto export. ISO first (what the template
 *   prints and what every browser date input emits), then D/M/Y, which is what
 *   an Indian user typing by hand means by "7/12/2026". M/D/Y IS NOT GUESSED:
 *   07/12/2026 is a valid date under both readings, so a guess would silently
 *   file a lead five months out. Ambiguous input is refused — and since the
 *   relaxation, "refused" means the date is DROPPED and flagged, never that the
 *   row is lost over it.
 */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_DATE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;

/** Excel's day zero. See the note above for why it is the 30th and not the 1st. */
const SERIAL_EPOCH_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

/** A date outside this is a misread serial or a typo, not a follow-up. */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

function isoFrom(year: number, month: number, day: number): string | null {
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Round-tripped through UTC, so 31 February is refused rather than rolling
  // forward into March — which a bare string build would accept.
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (
    stamp.getUTCFullYear() !== year ||
    stamp.getUTCMonth() !== month - 1 ||
    stamp.getUTCDate() !== day
  ) {
    return null;
  }
  return stamp.toISOString().slice(0, 10);
}

export function parseSheetDate(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return null;

  const iso = ISO_DATE.exec(value);
  if (iso) return isoFrom(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const dmy = DMY_DATE.exec(value);
  if (dmy) return isoFrom(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));

  // A serial. Fractional cells (a date with a time) are floored to the day,
  // which is all this column stores.
  if (/^\d+(\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value));
    // Serial 0 and 1 are 1899-12-30/31, which the year range refuses anyway;
    // the guard is here so a stray "0" in a cell does not reach the Date
    // constructor at all.
    if (serial <= 0) return null;
    const stamp = new Date(SERIAL_EPOCH_MS + serial * MS_PER_DAY);
    return isoFrom(
      stamp.getUTCFullYear(),
      stamp.getUTCMonth() + 1,
      stamp.getUTCDate(),
    );
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Contact details, as the database will take them                     */
/* ------------------------------------------------------------------ */

/** 0088's `student_leads_mobile_valid`, character for character. */
const MOBILE = /^[0-9]{10}$/;
/** 0088's `student_leads_email_valid`, deliberately loose for its reason. */
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** 0088's `student_leads_email_length`. */
const MAX_EMAIL = 254;
/** 0088's `student_leads_name_length`. */
const MAX_NAME = 160;
/** 0088's `student_leads_remarks_length`. */
const MAX_REMARKS = 2000;

/**
 * A mobile cell, as the ten digits the column will accept — or null.
 *
 * ⚠ THE COLUMN IS `^[0-9]{10}$` AND A REAL FILE IS NOT. "+91 98765 43210",
 * "(0)9876543210", "9876543210 / 9000000000" and a cell Excel decided was a
 * number are all the same phone number written by somebody who was not
 * thinking about a regex. Refusing them was the second commonest reason a row
 * did not import, and asking a rep to reformat a column in Excel is the
 * expensive half of that bargain.
 *
 * So the value is CLEANED rather than judged:
 *
 *   A TRAILING ".0" GOES FIRST, because a numeric cell can arrive as
 *   "9876543210.0" and stripping punctuation before that leaves eleven digits
 *   with a nonsense one on the end — which the trunk-zero rule below would
 *   then "fix" by removing a real digit.
 *   A COUNTRY CODE OR A TRUNK ZERO IS SHED — 91 at twelve digits, 0 at eleven,
 *   both at thirteen. Nothing else: a fifteen-digit run is not a phone number
 *   with something in front of it, it is a different kind of mistake.
 *
 * ⚠ THE WHOLE CELL'S DIGITS ARE TRIED BEFORE ITS PARTS, and getting that order
 * wrong is the bug this comment exists for. The first version considered each
 * DIGIT RUN separately, so "98765 43210" — which is simply how half the world
 * writes a ten-digit number — arrived as two runs of five and was reported as
 * unreadable. Joining first makes that one number; falling back to the parts
 * afterwards still handles a cell holding two whole numbers, where joining
 * would give twenty digits.
 *
 * A `/`, a comma or a semicolon DOES separate two numbers, so the cell is split
 * on those before any of it is joined. "9876543210 / 9000000000" is one
 * student with two numbers, and the lead holds one.
 *
 * Returns null when nothing in the cell can be read as ten digits, and the
 * CALLER keeps the raw text. Cleaning a value is not the same as inventing
 * one, and what we could not read has to stay readable.
 */
function tenDigitsIn(candidate: string): string | null {
  let digits = candidate.replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(3);
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return MOBILE.test(digits) ? digits : null;
}

export function normaliseMobile(raw: string): string | null {
  const value = raw.trim().replace(/\.0+$/, "");
  if (value === "") return null;

  for (const candidate of value.split(/[/,;|\n]+/)) {
    const whole = tenDigitsIn(candidate);
    if (whole) return whole;
    // Only now, the parts: a cell holding two whole numbers side by side.
    for (const token of candidate.split(/\s+/)) {
      const part = tenDigitsIn(token);
      if (part) return part;
    }
  }

  return null;
}

/**
 * An email cell, as the column will accept it — or null.
 *
 * The first address in the cell wins, because "asha@example.com,
 * parent@example.com" is one student with two addresses and the lead holds
 * one. Angle brackets are stripped — a cell pasted out of a mail client reads
 * "Asha <asha@example.com>" — and nothing is lower-cased, because the local
 * part of an address is case-sensitive by the standard even though almost
 * nobody treats it so, and this module has no business deciding that.
 */
export function normaliseEmail(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return null;

  for (const candidate of value.split(/[\s,;<>]+/)) {
    const trimmed = candidate.trim().replace(/^mailto:/i, "");
    if (trimmed !== "" && trimmed.length <= MAX_EMAIL && EMAIL.test(trimmed)) {
      return trimmed;
    }
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Matching a programme to the catalogue                               */
/* ------------------------------------------------------------------ */

/** The fold `lower(btrim(...))` makes, which is the comparison the RPC uses. */
function foldName(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The same name with everything but letters and digits removed. */
function slugName(value: string): string {
  return foldName(value).replace(/[^a-z0-9]+/g, "");
}

/** The set of bigrams in a slug, for the similarity score below. */
function bigrams(value: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < value.length - 1; i += 1) out.add(value.slice(i, i + 2));
  return out;
}

/**
 * Sørensen–Dice over character bigrams: 1 is identical, 0 shares nothing.
 *
 * Chosen over an edit distance because it is insensitive to WORD ORDER — "BA
 * Economics Honours" against "Honours Economics BA" scores high, and a
 * Levenshtein distance scores it as almost entirely different.
 */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const left = bigrams(a);
  const right = bigrams(b);
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

/**
 * ⚠ HOW CLOSE IS CLOSE ENOUGH, AND WHY IT IS THIS HIGH. A wrong match is
 * WORSE than no match: "Not Assigned" is a visible gap a rep fixes in ten
 * seconds, and a lead quietly filed under the wrong programme is a reporting
 * error nobody ever notices. At 0.82 "b.tech computer science" matches
 * "btech computer science" and does NOT match "b.tech civil engineering".
 */
const PROGRAM_SIMILARITY = 0.82;

export type ProgramMatchKind = "exact" | "approximate" | "none";

export interface ProgramMatch {
  kind: ProgramMatchKind;
  /** The catalogue's own spelling, which is what the RPC is given to resolve. */
  name: string | null;
}

/**
 * The programme a cell means, matched against the configured list.
 *
 * FOUR PASSES, EACH NARROWER THAN A GUESS:
 *
 *   1. The exact fold, which is the RPC's own comparison.
 *   2. The slug, so punctuation and spacing stop mattering: "B-Tech(CSE)"
 *      and "b tech cse" are one programme spelled by two people.
 *   3. Containment of one slug in the other, AND ONLY WHEN EXACTLY ONE
 *      programme contains it. "B.Tech" against a catalogue holding four
 *      B.Tech streams has four answers, so it has none — the row keeps its
 *      text and the rep picks. That uniqueness rule is what separates this
 *      from guessing.
 *   4. Similarity, again only when there is a unique best scorer above the
 *      threshold AND it is clear of the runner-up. Two programmes scoring
 *      0.90 and 0.89 are a coin toss, and a coin toss is not a match.
 *
 * ⚠ AN APPROXIMATE MATCH IS REPORTED AS SUCH. The caller counts them, the
 * preview says how many there were, and the raw text is preserved on the lead
 * either way — so a rep can always see what their file actually said.
 */
export function matchProgram(
  catalogue: StudentLeadCatalogue,
  raw: string,
): ProgramMatch {
  const value = raw.trim();
  if (value === "") return { kind: "none", name: null };

  const folded = foldName(value);
  const exact = catalogue.programs.find((row) => foldName(row.name) === folded);
  if (exact) return { kind: "exact", name: exact.name };

  const slug = slugName(value);
  if (slug === "") return { kind: "none", name: null };

  const bySlug = catalogue.programs.filter((row) => slugName(row.name) === slug);
  if (bySlug.length === 1) return { kind: "exact", name: bySlug[0]!.name };

  const contained = catalogue.programs.filter((row) => {
    const other = slugName(row.name);
    return other !== "" && (other.includes(slug) || slug.includes(other));
  });
  if (contained.length === 1) {
    return { kind: "approximate", name: contained[0]!.name };
  }

  const scored = catalogue.programs
    .map((row) => ({ row, score: similarity(slug, slugName(row.name)) }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  const runnerUp = scored[1];
  if (
    best &&
    best.score >= PROGRAM_SIMILARITY &&
    (!runnerUp || best.score - runnerUp.score >= 0.05)
  ) {
    return { kind: "approximate", name: best.row.name };
  }

  return { kind: "none", name: null };
}

/**
 * The status a row with no status of its own is filed at.
 *
 * ⚠ IT IS RESOLVED BY POSITION, NEVER BY NAME, and that is the one thing to
 * preserve about it. The client calls it "New Lead" and the seed does too
 * (0087 section 8), but that migration's header is explicit that "nothing in
 * the application matches any of them by name" — an admin may rename every row
 * from Settings, and a `=== "New Lead"` here would quietly stop finding it the
 * day they did.
 *
 * So: the first ACTIVE OPEN status in the admin's own sort order, which is the
 * entry point of the pipeline by construction — `listStudentLeadCatalogue()`
 * orders by `sort_order` then name, and 0087 seeds the six open statuses as
 * "the pipeline in the order a lead moves through it". A catalogue with no
 * open status at all falls back to its first status rather than to nothing,
 * because a row still has to land somewhere; a catalogue with no statuses has
 * no answer, and the parse says so rather than importing rows that cannot be
 * saved.
 *
 * `bulk_insert_student_leads()` resolves the same way in SQL, so the preview
 * and the write cannot disagree about where a status-less row goes.
 */
export function defaultStudentStatus(
  catalogue: StudentLeadCatalogue,
): StudentLeadStatusOption | null {
  return (
    catalogue.statuses.find((row) => row.category === "open") ??
    catalogue.statuses[0] ??
    null
  );
}

/* ------------------------------------------------------------------ */
/* One row, classified                                                 */
/* ------------------------------------------------------------------ */

export type StudentImportVerdict = "valid" | "duplicate" | "invalid";

/**
 * What the importer DID to a row that still imported.
 *
 * ⚠ FLAGS RATHER THAN SENTENCES, so the summary can COUNT them. The screen
 * this feeds shows "3 programmes could not be matched" once, not three
 * identical lines of red text against three rows — the client's section 7 asks
 * for a compact summary and explicitly not for row-by-row errors about missing
 * optional information. A free-text note per row could only be grouped by
 * string comparison, which is the kind of thing that works until somebody
 * interpolates a name into it.
 */
export type StudentImportFlag =
  | "program_approximate"
  | "program_unmatched"
  | "program_missing"
  | "status_defaulted"
  | "status_unmatched"
  | "sub_status_dropped"
  | "follow_up_unreadable"
  | "follow_up_defaulted"
  | "mobile_unreadable"
  | "email_unreadable"
  | "remarks_truncated"
  | "extras_kept";

export const STUDENT_IMPORT_FLAGS: readonly StudentImportFlag[] = [
  "program_approximate",
  "program_unmatched",
  "program_missing",
  "status_defaulted",
  "status_unmatched",
  "sub_status_dropped",
  "follow_up_unreadable",
  "follow_up_defaulted",
  "mobile_unreadable",
  "email_unreadable",
  "remarks_truncated",
  "extras_kept",
];

export interface StudentImportRow {
  /** 1-based, counted from the first row UNDER the header, for the report. */
  rowNumber: number;
  verdict: StudentImportVerdict;
  /** Why it cannot import, or why it looks like a duplicate. Empty when clean. */
  reason: string;
  /** What was adjusted to make it importable. Counted, never printed per row. */
  flags: StudentImportFlag[];

  student_name: string;
  /** Storable: ten digits, or null. The raw cell survives in `extra_fields`. */
  mobile: string | null;
  email: string | null;
  /** The programme text AS TYPED, which is what is preserved on an unmatched row. */
  program: string | null;
  /** The catalogue's own spelling when it matched, which is what the RPC resolves. */
  program_name: string | null;
  status: string | null;
  status_name: string | null;
  sub_status: string | null;
  sub_status_name: string | null;
  follow_up_date: string | null;
  remarks: string | null;
  /** Every column we had no field for, by the label it is kept under. */
  extra_fields: Record<string, string>;
}

export interface StudentImportParse {
  ok: true;
  rows: StudentImportRow[];
  /** Blank rows dropped. Reported, so 49 rows becoming 47 is explained. */
  skipped: number;
  counts: Record<StudentImportVerdict, number>;
  /** How many rows carry each flag, for the compact summary. */
  flagCounts: Record<StudentImportFlag, number>;
  /** The extra columns being kept, by label, in the order they appear. */
  extraColumns: string[];
  /** Where a status-less row will be filed, named so the rep can see it. */
  defaultStatusName: string | null;
}

export type StudentImportResult =
  | StudentImportParse
  | { ok: false; error: string };

/** An existing lead, for the duplicate check. */
export interface ExistingStudentLead {
  mobile: string | null;
  email: string | null;
}

const MAX_EXTRA_COLUMNS = 30;
const MAX_EXTRA_LABEL = 80;
const MAX_EXTRA_VALUE = 500;

/**
 * The whole sheet, classified row by row.
 *
 * ⚠ EVERY ROW COMES BACK, INCLUDING THE BROKEN ONES, which is the difference
 * from `parseLeadSheet()` — that function skips what it cannot use and reports
 * a count. Here the invalid rows ARE the product: they populate the summary so
 * a rep sees what is wrong BEFORE submitting, and they populate the
 * downloadable report afterwards. A row that is silently dropped is a student
 * nobody knows was missed.
 *
 * THE THREE VERDICTS, and what each one means for the submit:
 *
 *   valid      goes up.
 *   duplicate  goes up UNLESS THE REP SKIPS THEM. A warning, never an
 *              automatic exclusion — and never an overwrite either: the
 *              import only ever inserts, so an existing lead is untouched
 *              whichever way the rep decides.
 *   invalid    never goes up, and is what the report is made of. After the
 *              relaxation there are only three ways to earn it: no name, no
 *              way to contact the person, and a name longer than the column.
 *
 * ⚠ THE DUPLICATE CHECK IS BY MOBILE AND EMAIL, AND IT LOOKS BOTH WAYS: at the
 * rep's EXISTING leads, and at the rows ABOVE this one in the same file. The
 * second is the one people forget, and it is the commoner mistake — a sheet
 * pasted together from two sources has the same student twice, and nothing in
 * the database can catch it because neither row exists yet.
 *
 * It used to compare `lower(name) + mobile`, which missed the case that
 * matters: the SAME student entered twice under "Asha Mehta" and "Asha M".
 * A phone number and an address identify a person; a name does not, which is
 * also why two students sharing one are not flagged.
 */
export function parseStudentLeadSheet(
  grid: readonly (readonly string[])[],
  catalogue: StudentLeadCatalogue,
  existing: readonly ExistingStudentLead[] = [],
): StudentImportResult {
  const header = findStudentLeadHeader(grid);
  if (!header) {
    return {
      ok: false,
      error:
        `That file's column headings could not be recognised. It needs a header ` +
        `row with ${STUDENT_LEAD_SHEET_HEADINGS} on it.`,
    };
  }

  const { index: headerIndex, columns } = header;
  const present = new Set(columns.values());
  const missing = STUDENT_LEAD_REQUIRED_COLUMNS.filter(
    (field) => !present.has(field),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      error: `That file is missing the ${missing
        .map((field) => `“${STUDENT_LEAD_HEADINGS[field]}”`)
        .join(" and ")} column${missing.length > 1 ? "s" : ""}.`,
    };
  }

  const fallbackStatus = defaultStudentStatus(catalogue);
  if (!fallbackStatus) {
    // Not a row-level failure: with no statuses there is nowhere for ANY row
    // to go, and reporting it fifty times as "that row could not be saved"
    // would bury the one thing an admin has to do about it.
    return {
      ok: false,
      error:
        "No lead statuses are configured for your campus, so there is nothing " +
        "to file these leads at. Ask an admin to add one and try again.",
    };
  }

  // Lowered once. `lower(btrim(...))` is the comparison the RPC uses to
  // resolve a name, so the browser has to fold the same way or the preview
  // would promise a match the server then refuses.
  const statusByName = new Map(
    catalogue.statuses.map((row) => [foldName(row.name), row]),
  );

  const extraColumnsAt = extrasIn(grid[headerIndex] ?? [], columns);
  const extraColumns = [...extraColumnsAt.values()].slice(0, MAX_EXTRA_COLUMNS);
  const keptColumns = new Set(extraColumns);

  /*
   * ⚠ ONE INDEX PER FIELD, BUILT ONCE. The previous version walked the whole
   * column map on every cell read of every row — eight fields by fifty rows
   * is nothing, but the same shape at twenty thousand rows is a hundred and
   * sixty thousand map walks, and this importer is now meant to take a real
   * export rather than a hand-typed sheet.
   */
  const fieldAt = new Map<StudentLeadField, number>();
  for (const [column, field] of columns) {
    if (!fieldAt.has(field)) fieldAt.set(field, column);
  }

  const seenMobile = new Set(
    existing.map((row) => (row.mobile ?? "").trim()).filter((v) => v !== ""),
  );
  const seenEmail = new Set(
    existing
      .map((row) => (row.email ?? "").trim().toLowerCase())
      .filter((v) => v !== ""),
  );

  const rows: StudentImportRow[] = [];
  const counts: Record<StudentImportVerdict, number> = {
    valid: 0,
    duplicate: 0,
    invalid: 0,
  };
  const flagCounts = Object.fromEntries(
    STUDENT_IMPORT_FLAGS.map((flag) => [flag, 0]),
  ) as Record<StudentImportFlag, number>;
  let skipped = 0;
  let rowNumber = 0;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const raw = grid[index] ?? [];
    const cell = (field: StudentLeadField): string => {
      const column = fieldAt.get(field);
      return column === undefined ? "" : (raw[column] ?? "").trim();
    };

    const name = cell("student_name");
    const mobileRaw = cell("mobile");
    const emailRaw = cell("email");
    const program = cell("program");
    const status = cell("status");
    const subStatus = cell("sub_status");
    const dateRaw = cell("follow_up_date");
    const remarksRaw = cell("remarks");

    const extras: Record<string, string> = {};
    for (const [column, label] of extraColumnsAt) {
      if (!keptColumns.has(label)) continue;
      const value = (raw[column] ?? "").trim();
      if (value !== "") {
        extras[label.slice(0, MAX_EXTRA_LABEL)] = value.slice(0, MAX_EXTRA_VALUE);
      }
    }

    // A wholly blank row is dropped and counted. Trailing blanks are nearly
    // universal in a hand-touched sheet, and importing them would create
    // nameless leads nobody could identify. An extras-only row counts as
    // blank for this purpose: a city with no student is not a lead.
    if (
      [
        name,
        mobileRaw,
        emailRaw,
        program,
        status,
        subStatus,
        dateRaw,
        remarksRaw,
      ].every((value) => value === "") &&
      Object.keys(extras).length === 0
    ) {
      skipped += 1;
      continue;
    }

    rowNumber += 1;

    const flags: StudentImportFlag[] = [];
    const reasons: string[] = [];

    /* ---------------- contact ---------------- */

    const mobile = normaliseMobile(mobileRaw);
    const email = normaliseEmail(emailRaw);

    // What we could not read is KEPT, under a label that says where it came
    // from. Dropping it would lose the only copy of a number somebody wrote
    // down, which is worse than not storing it in the column.
    if (mobileRaw !== "" && mobile === null) {
      flags.push("mobile_unreadable");
      extras[`${STUDENT_LEAD_HEADINGS.mobile} (as in the file)`] =
        mobileRaw.slice(0, MAX_EXTRA_VALUE);
    }
    if (emailRaw !== "" && email === null) {
      flags.push("email_unreadable");
      extras[`${STUDENT_LEAD_HEADINGS.email} (as in the file)`] =
        emailRaw.slice(0, MAX_EXTRA_VALUE);
    }

    /* ---------------- the two hard rules ---------------- */

    if (name === "") {
      reasons.push("Student Name is required.");
    } else if (name.length > MAX_NAME) {
      // Truncating a person's name is not a cleaning operation, so this is one
      // of the three genuine refusals.
      reasons.push(`Student Name is longer than ${MAX_NAME} characters.`);
    }

    if (mobile === null && email === null) {
      reasons.push("A mobile number or an email address is needed.");
    }

    /* ---------------- programme ---------------- */

    let programName: string | null = null;
    if (program === "") {
      flags.push("program_missing");
    } else {
      const match = matchProgram(catalogue, program);
      programName = match.name;
      if (match.kind === "approximate") flags.push("program_approximate");
      if (match.kind === "none") flags.push("program_unmatched");
    }

    /* ---------------- status ---------------- */

    const matchedStatus =
      status === "" ? undefined : statusByName.get(foldName(status));
    let statusRow: StudentLeadStatusOption;
    if (status === "") {
      flags.push("status_defaulted");
      statusRow = fallbackStatus;
    } else if (!matchedStatus) {
      flags.push("status_unmatched");
      statusRow = fallbackStatus;
    } else {
      statusRow = matchedStatus;
    }

    /* ---------------- sub-status ---------------- */

    let subStatusName: string | null = null;
    if (subStatus !== "") {
      const children = subStatusesForStatus(catalogue, statusRow.id);
      const match = children.find(
        (child) => foldName(child.name) === foldName(subStatus),
      );
      if (match) {
        subStatusName = match.name;
      } else {
        // Dropped rather than refused, and kept where the rep can see it. A
        // sub-status under the wrong parent is FO047's territory, and the row
        // is not worth losing over a second-level label.
        flags.push("sub_status_dropped");
        extras[`${STUDENT_LEAD_HEADINGS.sub_status} (as in the file)`] =
          subStatus.slice(0, MAX_EXTRA_VALUE);
      }
    }

    /* ---------------- the follow-up ---------------- */

    let followUp: string | null = null;
    if (dateRaw !== "") {
      followUp = parseSheetDate(dateRaw);
      if (followUp === null) {
        flags.push("follow_up_unreadable");
        extras[`${STUDENT_LEAD_HEADINGS.follow_up_date} (as in the file)`] =
          dateRaw.slice(0, MAX_EXTRA_VALUE);
      }
    }

    /*
     * ⚠ FO048 IS NOT BYPASSED — IT IS SATISFIED. An open status needs a
     * follow-up date (`enforce_student_follow_up_when_open()`, migration
     * 0088), and the client's rule is that a file need not carry one. Those
     * two are reconciled by giving the lead a follow-up due TODAY rather than
     * by letting it have none:
     *
     *   the DATABASE rule stays intact on both paths, so the manual one still
     *   demands a date from the rep and the trigger is still the guarantee;
     *   the REP gets fifty new leads on their own due-today list instead of
     *   fifty open leads that nothing will ever remind them about.
     *
     * ⚠ THE DATE ITSELF IS THE DATABASE'S TO WRITE, not this module's.
     * `bulk_insert_student_leads()` fills it from `public.app_today()`, which
     * is the Asia/Kolkata calendar day — 0008's lockstep rule, and the reason
     * `todayISO()` is server-only. All the browser does is FLAG it, so the
     * summary can say how many leads will be due today. A date computed here
     * from the viewer's clock would be a second definition of today, off by a
     * day for anybody whose phone is set to another timezone.
     */
    if (studentStatusIsOpen(catalogue, statusRow.id) && followUp === null) {
      flags.push("follow_up_defaulted");
    }

    /* ---------------- remarks ---------------- */

    let remarks: string | null = remarksRaw === "" ? null : remarksRaw;
    if (remarks && remarks.length > MAX_REMARKS) {
      // Flagged, not copied: `MAX_EXTRA_VALUE` is shorter than the remarks
      // column, so an "in full" note would be a shorter truncation wearing a
      // longer label.
      flags.push("remarks_truncated");
      remarks = remarks.slice(0, MAX_REMARKS);
    }

    if (Object.keys(extras).length > 0) flags.push("extras_kept");

    /* ---------------- the verdict ---------------- */

    const mobileKey = mobile ?? "";
    const emailKey = (email ?? "").toLowerCase();
    const isDuplicate =
      reasons.length === 0 &&
      ((mobileKey !== "" && seenMobile.has(mobileKey)) ||
        (emailKey !== "" && seenEmail.has(emailKey)));

    const verdict: StudentImportVerdict =
      reasons.length > 0 ? "invalid" : isDuplicate ? "duplicate" : "valid";

    rows.push({
      rowNumber,
      verdict,
      reason:
        reasons.length > 0
          ? reasons.join(" ")
          : isDuplicate
            ? "That mobile number or email address is already on one of your leads, or appears earlier in this file."
            : "",
      flags,
      student_name: name,
      mobile,
      email,
      program: program === "" ? null : program,
      program_name: programName,
      status: status === "" ? null : status,
      status_name: statusRow.name,
      sub_status: subStatus === "" ? null : subStatus,
      sub_status_name: subStatusName,
      // The NORMALISED date, so what the preview shows is what goes up. A
      // missing one on an open status is filled by the RPC from app_today().
      follow_up_date: followUp,
      remarks,
      extra_fields: extras,
    });

    for (const flag of flags) flagCounts[flag] += 1;
    counts[verdict] += 1;

    /*
     * Registered whatever the verdict, so the SECOND of two identical rows in
     * this file is the one flagged — and so a row refused for having no name
     * still stakes its claim on the number, rather than letting a later copy
     * through as new.
     */
    if (mobileKey !== "") seenMobile.add(mobileKey);
    if (emailKey !== "") seenEmail.add(emailKey);
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: "That spreadsheet has a header row but no data rows under it.",
    };
  }

  return {
    ok: true,
    rows,
    skipped,
    counts,
    flagCounts,
    extraColumns,
    defaultStatusName: fallbackStatus.name,
  };
}

/* ------------------------------------------------------------------ */
/* What is posted                                                      */
/* ------------------------------------------------------------------ */

/**
 * What actually gets posted: the valid rows, plus the duplicates unless the
 * rep skipped them.
 *
 * ⚠ THE RAW TEXT AND THE MATCHED NAME BOTH TRAVEL, and the pair is the whole
 * contract with `bulk_insert_student_leads()`. The RPC resolves `*_name`
 * against the ACTIVE catalogue under the caller's own session — it is the
 * authority, and a browser claiming a match it cannot have gets the row filed
 * as unmatched rather than accepted on trust. The raw value is what it then
 * PRESERVES, in `unmapped_program` / `unmapped_status`, so nothing a rep typed
 * is lost to a spelling the catalogue does not hold.
 *
 * `is_duplicate` rides along so the RPC can count them into its receipt — it
 * does not change what is written. See 0089's note on why duplicate-ness is
 * echoed rather than detected in SQL.
 */
export interface StudentImportPayloadRow {
  student_name: string;
  mobile: string | null;
  email: string | null;
  program: string | null;
  program_name: string | null;
  status: string | null;
  status_name: string | null;
  sub_status: string | null;
  sub_status_name: string | null;
  follow_up_date: string | null;
  remarks: string | null;
  extra_fields: Record<string, string>;
  is_duplicate: string;
}

export function importPayload(
  rows: readonly StudentImportRow[],
  includeDuplicates: boolean,
): StudentImportPayloadRow[] {
  return rows
    .filter(
      (row) =>
        row.verdict === "valid" ||
        (includeDuplicates && row.verdict === "duplicate"),
    )
    .map((row) => ({
      student_name: row.student_name,
      mobile: row.mobile,
      email: row.email,
      program: row.program,
      program_name: row.program_name,
      status: row.status,
      status_name: row.status_name,
      sub_status: row.sub_status,
      sub_status_name: row.sub_status_name,
      follow_up_date: row.follow_up_date,
      remarks: row.remarks,
      extra_fields: row.extra_fields,
      // Sent as the string "true", because every other field crosses as text
      // and the RPC reads the whole row with `->>`.
      is_duplicate: row.verdict === "duplicate" ? "true" : "false",
    }));
}

/**
 * ⚠ RE-EXPORTED SO THE TYPE NAME DOES NOT COLLIDE. `validation/lead.ts`
 * exports its own `SheetParse`; this module's is `StudentImportParse`. The
 * alias is here only so a reader following the import above can see the two
 * are different shapes rather than assuming one.
 */
export type { LeadSheetParse };
