import {
  normaliseHeader,
  type SheetParse as LeadSheetParse,
} from "@/lib/validation/lead";
import {
  studentStatusIsOpen,
  subStatusesForStatus,
  type StudentLeadCatalogue,
} from "@/lib/validation/student-lead";

/**
 * The student-lead importer's vocabulary: which headings it recognises, which
 * sheet it wants, and what makes one row importable.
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
 * exporting from somewhere else writes "Phone". All three mean the column.
 * `headerColumnsIn()` below is first-wins per FIELD, so a sheet carrying two
 * of them takes the leftmost.
 */
export const STUDENT_LEAD_COLUMNS = {
  "student name": "student_name",
  "name": "student_name",
  "mobile number": "mobile",
  "mobile": "mobile",
  "phone": "mobile",
  "email id": "email",
  "email": "email",
  "program": "program",
  "programme": "program",
  "course": "program",
  "status": "status",
  "sub status": "sub_status",
  "sub-status": "sub_status",
  "substatus": "sub_status",
  "follow-up date": "follow_up_date",
  "follow up date": "follow_up_date",
  "followup date": "follow_up_date",
  "next follow-up": "follow_up_date",
  "remarks": "remarks",
  "remark": "remarks",
  "notes": "remarks",
} as const satisfies Record<string, StudentLeadField>;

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
 * ⚠ DELIBERATELY SHORT, AND `status` IS NOT ON IT, which looks wrong and is
 * not. A sheet with no Status column is importable: every row in it will be
 * refused by the per-row check for a missing status, and the rep gets an error
 * report naming each one — which is strictly more useful than "that file is
 * missing the Status column", because it is the same information plus the
 * rows. What cannot be absent is the NAME, because without it there is nothing
 * to identify a row by and nothing to put in the report either.
 *
 * "Required" here means THE COLUMN must exist, never that every cell in it is
 * filled. `validation/lead.ts` makes the same distinction.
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
 * ⚠ THE HEADINGS THAT IDENTIFY THIS SHEET AMONG A WORKBOOK'S TABS, which is a
 * DIFFERENT QUESTION from "can it be imported" and conflating the two is the
 * mistake `validation/lead.ts` warns about at length. That one is answered by
 * `STUDENT_LEAD_REQUIRED_COLUMNS` with a message naming a missing column; this
 * is asked of EVERY tab, where a wrong answer means reading somebody's summary
 * table as though it were people.
 *
 * NAME PLUS ONE OF STATUS, PROGRAM OR MOBILE. The name alone is far too weak —
 * "Name" is a column in almost any sheet, including a pivot's row labels — so
 * a second recognisable heading is required. Any of three rather than Status
 * specifically, so a NEAR-MISS file is still CHOSEN and then refused with a
 * precise per-row reason: a sheet with Name and Mobile but no Status deserves
 * "row 4: Status is required", not "we could not find your student leads
 * sheet".
 */
function identifiesStudentLeadSheet(
  columns: ReadonlyMap<number, StudentLeadField>,
): boolean {
  const present = new Set(columns.values());
  return (
    present.has("student_name") &&
    (present.has("status") || present.has("program") || present.has("mobile"))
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
  `${STUDENT_LEAD_HEADINGS.status}, ${STUDENT_LEAD_HEADINGS.program} or ` +
  `${STUDENT_LEAD_HEADINGS.mobile}`;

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
 *   file a lead five months out. Ambiguous input is refused and the row says
 *   which column to fix.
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
/* One row, classified                                                 */
/* ------------------------------------------------------------------ */

export type StudentImportVerdict = "valid" | "duplicate" | "invalid";

export interface StudentImportRow {
  /** 1-based, counted from the first row UNDER the header, for the report. */
  rowNumber: number;
  verdict: StudentImportVerdict;
  /** Why it is invalid, or why it looks like a duplicate. Empty when valid. */
  reason: string;

  student_name: string;
  mobile: string | null;
  email: string | null;
  /** The NAME as typed, which is what the RPC resolves and the report prints. */
  program: string | null;
  status: string | null;
  sub_status: string | null;
  follow_up_date: string | null;
  remarks: string | null;
}

export interface StudentImportParse {
  ok: true;
  rows: StudentImportRow[];
  /** Blank rows dropped. Reported, so 49 rows becoming 47 is explained. */
  skipped: number;
  counts: Record<StudentImportVerdict, number>;
}

export type StudentImportResult =
  | StudentImportParse
  | { ok: false; error: string };

/** An existing lead, for the duplicate check. Names are pre-lowered. */
export interface ExistingStudentLead {
  name: string;
  mobile: string | null;
}

/** lower(name) + mobile, which is the pair the duplicate rule compares. */
function duplicateKey(name: string, mobile: string | null): string {
  return `${name.trim().toLowerCase()}|${(mobile ?? "").trim()}`;
}

const MOBILE = /^[0-9]{10}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The whole sheet, classified row by row.
 *
 * ⚠ EVERY ROW COMES BACK, INCLUDING THE BROKEN ONES, which is the difference
 * from `parseLeadSheet()` — that function skips what it cannot use and reports
 * a count. Here the invalid rows ARE the product: they populate the preview so
 * a rep sees what is wrong BEFORE submitting, and they populate the
 * downloadable error report afterwards. A row that is silently dropped is a
 * student nobody knows was missed.
 *
 * THE THREE VERDICTS, and what each one means for the submit:
 *
 *   valid      goes up.
 *   duplicate  goes up IF THE REP TICKS IT. A warning, never an automatic
 *              exclusion — two students can share a name, and `student_leads`
 *              has no unique key on one, deliberately. Refusing it outright
 *              would make the importer wrong about real people; the rep is the
 *              one who knows.
 *   invalid    never goes up, and is what the error report is made of.
 *
 * ⚠ THE DUPLICATE CHECK LOOKS BOTH WAYS: at the rep's EXISTING leads, and at
 * the rows ABOVE this one in the same file. The second is the one people
 * forget, and it is the commoner mistake — a sheet pasted together from two
 * sources has the same student twice, and nothing in the database can catch it
 * because neither row exists yet.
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

  // Lowered once. `lower(btrim(...))` is the comparison the RPC uses to
  // resolve a name, so the browser has to fold the same way or the preview
  // would promise a match the server then refuses.
  const programByName = new Map(
    catalogue.programs.map((row) => [row.name.trim().toLowerCase(), row]),
  );
  const statusByName = new Map(
    catalogue.statuses.map((row) => [row.name.trim().toLowerCase(), row]),
  );

  const seen = new Set(existing.map((row) => duplicateKey(row.name, row.mobile)));

  const rows: StudentImportRow[] = [];
  const counts: Record<StudentImportVerdict, number> = {
    valid: 0,
    duplicate: 0,
    invalid: 0,
  };
  let skipped = 0;
  let rowNumber = 0;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const raw = grid[index] ?? [];
    const cell = (field: StudentLeadField): string => {
      for (const [column, mapped] of columns) {
        if (mapped === field) return (raw[column] ?? "").trim();
      }
      return "";
    };

    const name = cell("student_name");
    const mobile = cell("mobile");
    const email = cell("email");
    const program = cell("program");
    const status = cell("status");
    const subStatus = cell("sub_status");
    const dateRaw = cell("follow_up_date");
    const remarks = cell("remarks");

    // A wholly blank row is dropped and counted. Trailing blanks are nearly
    // universal in a hand-touched sheet, and importing them would create
    // nameless leads nobody could identify.
    if (
      [name, mobile, email, program, status, subStatus, dateRaw, remarks].every(
        (value) => value === "",
      )
    ) {
      skipped += 1;
      continue;
    }

    rowNumber += 1;

    const reasons: string[] = [];
    const statusRow = statusByName.get(status.trim().toLowerCase());
    let followUp: string | null = null;

    if (name === "") {
      reasons.push("Student Name is required.");
    }

    if (mobile !== "" && !MOBILE.test(mobile)) {
      reasons.push("Mobile Number must be ten digits.");
    }
    if (email !== "" && !EMAIL.test(email)) {
      reasons.push("Email ID does not look like an email address.");
    }

    if (program !== "" && !programByName.has(program.trim().toLowerCase())) {
      reasons.push(`Program “${program}” is not on the list.`);
    }

    if (status === "") {
      reasons.push("Status is required.");
    } else if (!statusRow) {
      reasons.push(`Status “${status}” is not on the list.`);
    }

    if (subStatus !== "") {
      if (!statusRow) {
        // Said separately rather than folded into the status reason: a rep who
        // fixes the status spelling needs to know the sub-status is still
        // unchecked against it.
        reasons.push("Sub Status cannot be checked until the Status is valid.");
      } else {
        const children = subStatusesForStatus(catalogue, statusRow.id);
        const match = children.find(
          (child) =>
            child.name.trim().toLowerCase() === subStatus.trim().toLowerCase(),
        );
        if (!match) {
          reasons.push(
            `Sub Status “${subStatus}” does not belong to status “${statusRow.name}”.`,
          );
        }
      }
    }

    if (dateRaw !== "") {
      followUp = parseSheetDate(dateRaw);
      if (followUp === null) {
        reasons.push(
          `Follow-up Date “${dateRaw}” is not a date we can read. Use YYYY-MM-DD.`,
        );
      }
    }

    /*
     * The open-status rule, FO048's browser half. Only asked once the status
     * has actually resolved — "a date is needed" against a status that does
     * not exist would be a second error about the same mistake.
     */
    if (statusRow && studentStatusIsOpen(catalogue, statusRow.id) && !followUp) {
      reasons.push(
        `Status “${statusRow.name}” leaves the lead open, so a Follow-up Date is needed.`,
      );
    }

    const key = duplicateKey(name, mobile === "" ? null : mobile);
    const isDuplicate = reasons.length === 0 && name !== "" && seen.has(key);

    const verdict: StudentImportVerdict =
      reasons.length > 0 ? "invalid" : isDuplicate ? "duplicate" : "valid";

    rows.push({
      rowNumber,
      verdict,
      reason: reasons.length > 0
        ? reasons.join(" ")
        : isDuplicate
          ? "A lead with this name and mobile already exists, or appears earlier in this file."
          : "",
      student_name: name,
      mobile: mobile === "" ? null : mobile,
      email: email === "" ? null : email,
      program: program === "" ? null : program,
      status: status === "" ? null : status,
      sub_status: subStatus === "" ? null : subStatus,
      // The NORMALISED date, so what the preview shows is what goes up.
      follow_up_date: followUp,
      remarks: remarks === "" ? null : remarks,
    });
    counts[verdict] += 1;

    // Registered whatever the verdict, so two invalid copies of one student do
    // not both arrive as "valid" once the rep fixes the spreadsheet — and so
    // the SECOND of two identical rows in this file is the one flagged.
    if (name !== "") seen.add(key);
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: "That spreadsheet has a header row but no data rows under it.",
    };
  }

  return { ok: true, rows, skipped, counts };
}

/**
 * What actually gets posted: the valid rows, plus the duplicates the rep
 * chose to keep.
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
  status: string | null;
  sub_status: string | null;
  follow_up_date: string | null;
  remarks: string | null;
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
      status: row.status,
      sub_status: row.sub_status,
      follow_up_date: row.follow_up_date,
      remarks: row.remarks,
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
