import { z } from "zod";

/**
 * The leads import's shared contract.
 *
 * Imported by the upload form (which parses in the browser) and by the server
 * action behind it, so the two judge a spreadsheet by identical rules — the
 * same split `src/lib/validation/material.ts` describes for a file upload.
 * `public.replace_leads()` (migration 0078) is the third layer and the one that
 * holds against a forged request: every field is read out of the JSON with
 * `->>`, so a client that sends a number, an object or a boolean gets its text
 * rendering stored rather than an error.
 *
 * ⚠ NOTHING HERE REJECTS A ROW FOR BEING UGLY, and that is the requirement
 * rather than an oversight. This is somebody else's CRM export: a malformed
 * mobile, a missing email, an empty programme and a blank SOU are all things a
 * real file contains, and the client's rule is that an upload must never be
 * blocked by one. So the schema's job is to NORMALISE and to CAP LENGTH, never
 * to refuse. The only thing that can fail a whole upload is a file whose header
 * row cannot be understood at all — because then every row would be mapped to
 * the wrong columns, which is far worse than refusing.
 */

/* ------------------------------------------------------------------ */
/* The header row                                                      */
/* ------------------------------------------------------------------ */

/**
 * The client's own column names, mapped to our column names.
 *
 * ⚠ MATCHED BY NORMALISED HEADER TEXT, NOT BY POSITION. A Meritto export's
 * column ORDER is not ours to rely on — a report rebuilt in their UI comes out
 * in whatever order the person building it dragged the fields into — and
 * reading by position would mean a silently shuffled import: emails under
 * State, mobiles under City, every row plausible and every row wrong. Matching
 * on the header is the difference between a visible failure and an invisible
 * one.
 *
 * `normaliseHeader()` below is what makes the match survive the things that
 * actually differ between two exports of the same report: case, the
 * non-breaking spaces a web UI emits, a trailing colon, and the single/double
 * spacing of a header someone edited by hand.
 *
 * SOU IS THE SOURCE, and the two names are both kept. The client's file says
 * "SOU"; everything downstream of here says "source", because "SOU" means
 * nothing to the next person to read this code. This table is the one place the
 * translation happens.
 *
 * ⚠ TWO SPELLINGS MAP TO `registration_date`, AND THE WRONG ONE IS THE
 * CLIENT'S. Their export's heading reads "Registation Date" — no `r` in the
 * middle — and we do not own that spelling: it is produced by their report
 * builder, and asking them to correct it would make every file exported before
 * they did so unreadable. So both are recognised and the misspelling is listed
 * FIRST, because it is the one every real file carries. The COLUMN is spelled
 * correctly; the typo lives only here, which is exactly where the SOU ->
 * `source_name` translation lives and for the same reason.
 *
 * `headerColumnsIn()` is first-wins per FIELD, so a sheet that somehow carried
 * both headings takes the leftmost and the second is ignored rather than
 * overriding it.
 */
export const LEAD_COLUMNS = {
  "registered name": "name",
  "registered email": "email",
  "registered mobile": "mobile",
  state: "state",
  city: "city",
  "user id": "user_id",
  sou: "source_name",
  "payment status": "payment_status",
  "candidate id": "candidate_id",
  programs: "programs",
  "admission status": "admission_status",
  // The eight Format columns (migration 0081). Additive: every heading above
  // keeps its exact key, so a file that carries none of these imports as it
  // always did, with eight nulls.
  "registation date": "registration_date",
  "registration date": "registration_date",
  "verification status": "verification_status",
  "form initiated": "form_initiated",
  "application id": "application_id",
  "counsellor status": "counsellor_status",
  "counsellor name": "counsellor_name",
  "exam given": "exam_given",
  "interview given": "interview_given",
} as const satisfies Record<string, keyof LeadRow>;

export type LeadField = (typeof LEAD_COLUMNS)[keyof typeof LEAD_COLUMNS];

/**
 * The columns an upload cannot proceed without.
 *
 * Deliberately short. A file missing Programs or Admission Status is still
 * perfectly importable — both arrive EMPTY in the client's current exports, so
 * requiring them would refuse every file they have — and a file missing
 * Payment Status merely loses a filter. What cannot be absent is the SOU, which
 * is the entire basis of who sees a lead, and the name, which is the only thing
 * that makes a row identifiable on screen.
 *
 * Note that "required" here means THE COLUMN must exist, never that every cell
 * in it must be filled. A blank SOU is expected and goes to Unassigned.
 */
export const REQUIRED_COLUMNS: readonly LeadField[] = ["name", "source_name"];

/**
 * Our column name -> the client's, for an error message a person can act on.
 *
 * ⚠ `Record<LeadField, …>`, SO TYPESCRIPT FORCES AN ENTRY FOR EVERY COLUMN.
 * That is the point of the type and not a formality: a field added to
 * `LEAD_COLUMNS` with no heading here would compile only if this were partial,
 * and `REQUIRED_COLUMNS`' error message and `LEAD_SHEET_HEADINGS` both index
 * into it — so the gap would surface as "that file is missing the “undefined”
 * column" in front of an admin holding the file.
 *
 * `registration_date` is given the client's own misspelling, "Registation
 * Date", because this map exists to tell a person which column to look for in
 * THEIR spreadsheet. Printing the corrected spelling here would send them
 * hunting for a heading their export does not contain.
 */
const CLIENT_HEADINGS: Record<LeadField, string> = {
  name: "Registered Name",
  email: "Registered Email",
  mobile: "Registered Mobile",
  state: "State",
  city: "City",
  user_id: "User Id",
  source_name: "SOU",
  payment_status: "Payment Status",
  candidate_id: "Candidate id",
  programs: "Programs",
  admission_status: "Admission Status",
  registration_date: "Registation Date",
  verification_status: "Verification Status",
  form_initiated: "Form Initiated",
  application_id: "Application Id",
  counsellor_status: "Counsellor Status",
  counsellor_name: "Counsellor Name",
  exam_given: "Exam Given",
  interview_given: "Interview Given",
};

/**
 * The headings that IDENTIFY the leads sheet among a workbook's several tabs.
 *
 * ⚠ A DIFFERENT QUESTION FROM `REQUIRED_COLUMNS` ABOVE, and conflating the two
 * is the mistake to avoid. `REQUIRED_COLUMNS` answers "can this sheet be
 * imported?", and its answer is a message naming a missing column. This answers
 * "is this the sheet?" — asked of every tab in the file, where a wrong answer
 * means reading somebody's pivot table as though it were four hundred and eighty
 * people.
 *
 * THE CLIENT'S REAL EXPORT IS THE WORKED EXAMPLE. It has two tabs and the data
 * is the SECOND one: their report writer builds a pivot of payment status in
 * front of it, so the workbook's own tab order is ["Sheet2", "Sheet1"] with the
 * leads under the name "Sheet1". Reading the FIRST sheet therefore reads the
 * pivot — whose header row is "Count of Payment Status" — and refuses a file
 * that is perfectly good. So the sheet is chosen by what its headings SAY.
 *
 * SOU PLUS A NAME OR AN EMAIL, and each half of that is deliberate:
 *
 *   - SOU is non-negotiable. It is the whole basis of who sees a lead, and it is
 *     also the heading a pivot is least likely to carry verbatim — a pivot of
 *     lead counts labels its own column "Row Labels" or "Count of ...".
 *   - Name OR email rather than both, so a NEAR-MISS file is still CHOSEN and
 *     then refused by `REQUIRED_COLUMNS` with a message naming the column it
 *     lacks. An export carrying SOU and Registered Email but no Registered Name
 *     deserves "that file is missing the Registered Name column", not "we could
 *     not find your leads sheet".
 */
function identifiesLeadSheet(columns: ReadonlyMap<number, LeadField>): boolean {
  const present = new Set(columns.values());
  return (
    present.has("source_name") && (present.has("name") || present.has("email"))
  );
}

/**
 * What the error below names as the headings to look for.
 *
 * Built from `CLIENT_HEADINGS` rather than written out, so a heading renamed in
 * one place cannot leave the sentence telling an admin to look for a column that
 * no longer exists.
 */
export const LEAD_SHEET_HEADINGS = `${CLIENT_HEADINGS.name}, ${CLIENT_HEADINGS.email} and ${CLIENT_HEADINGS.source_name}`;

/** How many tab names the message below lists before giving up on being exact. */
const MAX_NAMED_SHEETS = 6;

/**
 * The message for a workbook with no leads sheet anywhere in it.
 *
 * ⚠ NAMING THE TABS IT LOOKED AT IS THE POINT, not decoration. The admin is
 * holding a file they exported a minute ago; "we could not find your leads
 * sheet" and nothing more is indistinguishable from a broken upload button.
 * Told which tabs were examined and which headings were wanted, they can see in
 * one read whether they exported the wrong report or whether the data tab is
 * simply not in the file.
 *
 * NEVER SILENTLY READING THE WRONG SHEET is the rule this message serves. The
 * alternative — falling back to the first tab when nothing matches — would
 * import a pivot's row labels as people: four hundred and eighty rows that look
 * plausible and are not.
 */
export function noLeadSheetMessage(sheetNames: readonly string[]): string {
  const listed = sheetNames
    .slice(0, MAX_NAMED_SHEETS)
    .map((name) => `“${name}”`);
  if (sheetNames.length > MAX_NAMED_SHEETS) listed.push("and others");

  return (
    "Couldn't find the leads sheet in that file — no sheet in it has the " +
    `expected column headings. The leads sheet needs ${LEAD_SHEET_HEADINGS} on ` +
    "one row." +
    (listed.length > 0 ? ` Sheets looked at: ${listed.join(", ")}.` : "")
  );
}

/**
 * The space-like and invisible characters a web-exported header carries.
 *
 * ⚠ WRITTEN AS ESCAPES, NOT AS LITERALS, for the reason `src/lib/xlsx.ts`
 * builds its control-byte class from a string: a literal U+00A0 in source looks
 * exactly like a space, so a reader cannot see what the class contains and an
 * editor that "tidies whitespace" can silently delete the rule.
 *
 * U+00A0 is the one that actually bites - a header copied out of a web table
 * carries non-breaking spaces instead of ordinary ones, so "Registered Name"
 * never equals "Registered Name" however carefully the table above is written.
 * U+2007 and U+202F turn up in the same place. The zero-width family is
 * invisible even in rendered text and would defeat a trimmed comparison
 * outright.
 */
const HEADER_SPACES = new RegExp("[\u00A0\u2007\u202F]", "g");
const HEADER_INVISIBLES = new RegExp("[\u200B-\u200D\uFEFF]", "g");

/** A header cell reduced to something two exports of the same report agree on. */
export function normaliseHeader(value: string): string {
  return value
    .replace(HEADER_SPACES, " ")
    .replace(HEADER_INVISIBLES, "")
    .replace(/\s+/g, " ")
    .replace(/[:*]+$/, "")
    .trim()
    .toLowerCase();
}

/* ------------------------------------------------------------------ */
/* Cell values                                                         */
/* ------------------------------------------------------------------ */

/**
 * The leading-backtick strip, which is the one piece of Meritto-specific
 * knowledge in this file.
 *
 * Their export writes a mobile as "`+91-9876543210". The backtick is a
 * spreadsheet trick, not data: it is how you force Excel to treat a cell as
 * text so a long number is not reformatted into scientific notation or stripped
 * of its leading zero. It has no business reaching the database, and a column
 * full of values starting with a backtick would also break every "does this
 * look like a phone number" check anyone writes downstream.
 *
 * Applied to EVERY field rather than only to the mobile. The same trick appears
 * on any column their report author thought Excel might mangle — candidate ids
 * and user ids are the usual other two — and stripping it everywhere costs
 * nothing: a leading backtick is not a legitimate first character of a name, an
 * email, a city or a status.
 *
 * ⚠ ONLY THE LEADING ONE, and only one of it. A backtick mid-value is real
 * text, and stripping repeatedly would eat a value that genuinely begins with
 * two.
 */
export function stripLeadingBacktick(value: string): string {
  return value.startsWith("`") ? value.slice(1) : value;
}

/**
 * How long a cell may be before it is truncated rather than refused.
 *
 * No column in the client's file comes close. The cap exists because this is an
 * untrusted file: a megabyte pasted into one cell would otherwise travel
 * through the action, the JSON payload and into a `text` column that has no
 * length limit of its own, and the only symptom would be a screen that stops
 * rendering. Truncating is the right failure here — refusing would block an
 * upload over one cell, which is what this module exists not to do.
 */
export const MAX_CELL_LENGTH = 500;

/**
 * One cell, normalised: backtick stripped, whitespace collapsed at the ends,
 * capped, and empty collapsed to null.
 *
 * NULL AND "" ARE THE SAME THING HERE, deliberately. A spreadsheet has three
 * ways to say "nothing" — an absent cell, an empty one, and one holding only
 * spaces — and they must all mean the same, or "blank SOU goes to Unassigned"
 * would be true for some blanks and not others. `replace_leads()` applies the
 * identical `nullif(btrim(...), '')` on its side so the two cannot disagree.
 */
const cell = z
  .unknown()
  /*
   * ⚠ `.optional()` IS LOAD-BEARING, and leaving it off was a real bug rather
   * than a style point. Without it zod requires the KEY to be present, so a
   * file with no "Programs" column — which is every export the client has, both
   * that and Admission Status arrive empty — produced a row object missing that
   * key, failed the parse, and was silently skipped and counted. The symptom
   * was a file of 480 rows importing as zero with the message "that spreadsheet
   * has a header row but no data rows under it", which names the wrong problem
   * entirely. An ABSENT column and an EMPTY cell must mean the same thing, for
   * the same reason the three spellings of blank below do.
   */
  .optional()
  .transform((value) => {
    if (value === null || value === undefined) return null;
    const text = stripLeadingBacktick(String(value).trim()).trim();
    if (text === "") return null;
    return text.length > MAX_CELL_LENGTH ? text.slice(0, MAX_CELL_LENGTH) : text;
  });

/**
 * One parsed row, as it is posted to the action and handed to the RPC.
 *
 * Every field nullable, including the source — see the module header. The key
 * names are the RPC's `->>` keys, which is why they are snake_case here rather
 * than following the app's usual camelCase for a TypeScript shape: this object
 * IS the JSON contract with `public.replace_leads()`, and a rename on either
 * side would silently null a column.
 */
export const leadRowSchema = z.object({
  source_name: cell,
  name: cell,
  email: cell,
  mobile: cell,
  state: cell,
  city: cell,
  user_id: cell,
  payment_status: cell,
  candidate_id: cell,
  programs: cell,
  admission_status: cell,
  /*
   * The eight Format columns (migration 0081). Same `cell` as every field above
   * — which means the SAME `.optional()`, and that is the half that matters
   * here more than anywhere: every file the client has sent so far carries NONE
   * of these eight headings, so `parseLeadSheet()` builds a row object missing
   * all eight keys. Without `.optional()` zod would require them, fail the
   * parse, skip the row and count it — and a 480-row file would import as zero
   * under the message "that spreadsheet has a header row but no data rows under
   * it", which is the exact bug `cell`'s own comment records for Programs.
   *
   * `registration_date` is text, not a date, all the way down: the column in
   * 0081 is `text` because Meritto writes whatever the report author's locale
   * produced, and parsing it here would mean deciding that "28/11/2026" is the
   * 28th rather than refusing — a guess we would then store as fact.
   */
  registration_date: cell,
  verification_status: cell,
  form_initiated: cell,
  application_id: cell,
  counsellor_status: cell,
  counsellor_name: cell,
  exam_given: cell,
  interview_given: cell,
});

export type LeadRow = {
  source_name: string | null;
  name: string | null;
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  user_id: string | null;
  payment_status: string | null;
  candidate_id: string | null;
  programs: string | null;
  admission_status: string | null;
  registration_date: string | null;
  verification_status: string | null;
  form_initiated: string | null;
  application_id: string | null;
  counsellor_status: string | null;
  counsellor_name: string | null;
  exam_given: string | null;
  interview_given: string | null;
};

/**
 * How many rows one upload may carry.
 *
 * The client's file is ~480. Ten thousand is roughly twenty times that, which
 * leaves room for a year's growth and still bounds the JSON a single action can
 * be made to swallow. Stated as a schema limit rather than a comment because
 * the payload arrives from a browser and nothing else caps it.
 */
export const MAX_UPLOAD_ROWS = 10_000;

export const leadUploadSchema = z.object({
  rows: z
    .array(leadRowSchema)
    .min(1, "That spreadsheet has no data rows in it.")
    .max(
      MAX_UPLOAD_ROWS,
      `That spreadsheet has more than ${MAX_UPLOAD_ROWS.toLocaleString("en-IN")} rows. Split it and upload in parts.`,
    ),
  /**
   * The sources whose contact detail this upload hides.
   *
   * A plain list of names rather than a flag on each row: the admin ticks a
   * SOURCE, and resolving that to a per-row boolean is `replace_leads()`'s job,
   * in SQL, against the source each row actually resolved to. Doing it here
   * would mean trusting the browser to have applied the mask correctly to 480
   * rows — and a mask the client computes is a mask the client can omit.
   */
  maskedSources: z.array(z.string().trim().min(1).max(200)).max(500),
});

export type LeadUpload = z.infer<typeof leadUploadSchema>;

/* ------------------------------------------------------------------ */
/* The sheet -> rows step                                              */
/* ------------------------------------------------------------------ */

export type SheetParse =
  | { ok: true; rows: LeadRow[]; sources: string[]; skipped: number }
  | { ok: false; error: string };

/** How far down a sheet a header row is looked for before giving up. */
const HEADER_SCAN_ROWS = 20;

/** The recognised headings in ONE row, by the column index each sits at. */
function headerColumnsIn(row: readonly string[]): Map<number, LeadField> {
  const found = new Map<number, LeadField>();
  row.forEach((raw, column) => {
    const field = (LEAD_COLUMNS as Record<string, LeadField>)[
      normaliseHeader(raw)
    ];
    // First wins: a file with the same heading twice (a merged cell leaves a
    // copy behind) must not have the second, usually empty, column override
    // the first.
    if (field && ![...found.values()].includes(field)) found.set(column, field);
  });
  return found;
}

/**
 * The header row of a sheet, or null if it has none.
 *
 * ⚠ A ROW CARRYING THE IDENTIFYING COLUMNS WINS OVER AN EARLIER ONE THAT MERELY
 * HAS SOMETHING RECOGNISABLE, which is the one behavioural change here and it
 * closes a real shadowing hole. The scan used to stop at the first row with ANY
 * recognised heading, so a sheet whose title line happened to read "State" — or
 * a pivot whose row labels read "Payment Status" — had that line taken as its
 * header and the real one below it read as data. Preferring the complete row
 * costs one extra pass over at most twenty rows and makes this same function
 * usable for CHOOSING a sheet, which `sheetIsLeadSheet()` below does.
 *
 * The lenient match is still RETURNED when no strict one exists, and that is
 * what keeps the error messages precise: a file whose header has Registered
 * Name but no SOU is found here and refused by `REQUIRED_COLUMNS` naming SOU,
 * rather than being reported as unrecognisable.
 *
 * Only the first twenty rows are searched. Past that, a file has no header and
 * saying so is better than finding a coincidence.
 */
export function findLeadHeader(
  grid: readonly (readonly string[])[],
): { index: number; columns: Map<number, LeadField> } | null {
  const limit = Math.min(grid.length, HEADER_SCAN_ROWS);
  let lenient: { index: number; columns: Map<number, LeadField> } | null = null;

  for (let index = 0; index < limit; index += 1) {
    const columns = headerColumnsIn(grid[index] ?? []);
    if (columns.size === 0) continue;
    if (identifiesLeadSheet(columns)) return { index, columns };
    if (!lenient) lenient = { index, columns };
  }

  return lenient;
}

/**
 * Is this sheet the leads sheet? Asked of every tab in a workbook by
 * `readSheetGrid()` (src/lib/xlsx-read.ts), which owns WHICH parts a file has
 * and in what order and leaves the vocabulary question here, where the
 * vocabulary lives.
 *
 * Equivalent to "did `findLeadHeader()` find a STRICT match?" — that function
 * returns one whenever the window holds one, so the two cannot disagree about
 * which row is the header. A sheet chosen on one rule and then parsed on another
 * is how a reader ends up importing the row below the one it matched.
 */
export function sheetIsLeadSheet(grid: readonly (readonly string[])[]): boolean {
  const header = findLeadHeader(grid);
  return header !== null && identifiesLeadSheet(header.columns);
}

/**
 * Turns the grid `readSheetGrid()` returns into rows this module's schema
 * accepts.
 *
 * THE SHEET WAS ALREADY CHOSEN by `readSheetGrid()`, using `sheetIsLeadSheet()`
 * above — so this function is never handed a pivot tab, and the header it finds
 * here is the same row that choice was made on.
 *
 * ⚠ THE HEADER IS FOUND, NOT ASSUMED TO BE ROW 1. Exports routinely carry a
 * title line, a filter summary or a blank row above the real header, and a
 * reader that took row 1 on faith would treat the real header as data and map
 * every column wrongly. So the first row that contains at least one recognised
 * heading wins, and only the first twenty rows are searched — past that, a file
 * has no header and saying so is better than finding a coincidence.
 *
 * A ROW WITH NOTHING IN IT IS SKIPPED AND COUNTED. Trailing blank rows are
 * almost universal in a hand-touched spreadsheet; importing them would create
 * four hundred and eighty leads plus nine ghosts with no name and no source,
 * all landing in Unassigned where an admin would have to work out what they
 * were. The count is reported so the admin sees that something was dropped
 * rather than wondering why 489 rows became 480.
 */
export function parseLeadSheet(grid: readonly (readonly string[])[]): SheetParse {
  const header = findLeadHeader(grid);

  if (!header) {
    return {
      ok: false,
      error:
        "That file's column headings could not be recognised. The leads sheet needs a header row with Registered Name and SOU on it.",
    };
  }

  const { index: headerIndex, columns } = header;

  const present = new Set(columns.values());
  const missing = REQUIRED_COLUMNS.filter((field) => !present.has(field));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `That file is missing the ${missing
        .map((field) => `“${CLIENT_HEADINGS[field]}”`)
        .join(" and ")} column${missing.length > 1 ? "s" : ""}.`,
    };
  }

  const rows: LeadRow[] = [];
  const sources = new Set<string>();
  let skipped = 0;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const raw = grid[index];
    const values: Record<string, unknown> = {};
    for (const [column, field] of columns) values[field] = raw[column] ?? "";

    const parsed = leadRowSchema.safeParse(values);
    // Unreachable in practice — every field is `unknown` and transforms rather
    // than refusing — but a row that somehow did not parse is skipped and
    // counted rather than failing the file, which is this module's whole stance.
    if (!parsed.success) {
      skipped += 1;
      continue;
    }

    const row = parsed.data;
    if (Object.values(row).every((value) => value === null)) {
      skipped += 1;
      continue;
    }

    rows.push(row);
    if (row.source_name) sources.add(row.source_name);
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
    // Sorted so the mapping screen's order is stable between two uploads of the
    // same report, which is what makes "is this source new?" readable at a
    // glance rather than something to hunt for.
    sources: [...sources].sort((a, b) => a.localeCompare(b)),
    skipped,
  };
}

/** Collapses zod issues into one message per field, for inline display. */
export function leadFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".");
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return fieldErrors;
}
