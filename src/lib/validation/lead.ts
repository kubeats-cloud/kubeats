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
 * ⚠ AND SO IS "SOURCE", WHICH WAS A BLOCKER RATHER THAN A CONVENIENCE. Until
 * this was added, "sou" was the ONLY heading that mapped to `source_name` — so
 * a file whose column read "Source" had no source column at all, failed
 * `identifiesLeadSheet()`, and was reported as "couldn't find the leads sheet
 * in that file". The admin was holding a perfectly good export and the only fix
 * was to rename a column in Excel, which nothing on screen told them to do.
 * Their report builder emits whichever of the two the person who built the
 * report picked, and we own neither spelling. "Source Name" and "Lead Source"
 * are the same label with the noun restored and are recognised for the same
 * reason the misspelled "Registation Date" is: it costs a line, and refusing a
 * file over a heading we could simply read is the expensive half.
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
  // The same column under the names a Meritto report builder actually emits.
  // Four spellings, one field: `headerColumnsIn()` is first-wins per FIELD, so
  // a sheet carrying both "SOU" and "Source" takes the leftmost and ignores the
  // other rather than mapping two columns onto one.
  source: "source_name",
  "source name": "source_name",
  "lead source": "source_name",
  "payment status": "payment_status",
  "candidate id": "candidate_id",
  programs: "programs",
  /*
   * ⚠ THE SINGULAR, AND IT WAS THE CLIENT'S ACTUAL COMPLAINT. "Programs" was
   * the ONLY spelling accepted, and `programs` is not in `REQUIRED_COLUMNS` —
   * so a file headed "Program" had that column mapped to nothing, imported with
   * every Program cell empty, and reported no error of any kind. The upload
   * succeeded, the receipt agreed with itself, and the Program column was blank
   * on the rep's list and on both PDFs.
   *
   * The same line, for the same reason, as "source"/"source name"/"lead source"
   * beside "sou" and "registation date" beside "registration date": we do not
   * own the heading, their report builder emits whatever the person who built
   * the report picked, and refusing — or worse, silently dropping — a file over
   * a heading we could simply read is the expensive half.
   *
   * ⚠ AND THE REAL FIX IS NOT THIS LINE. An alias can only ever be added for a
   * spelling somebody has already been bitten by. `parseLeadSheet()` now
   * RETURNS the headings it did not recognise and the upload form prints them
   * on the confirm screen, so the next unknown spelling is visible to the admin
   * holding the file instead of arriving here as a bug report weeks later. That
   * is what makes this list extendable from evidence rather than from guesswork.
   */
  program: "programs",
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
  /*
   * ⚠ THE CLIENT'S OWN EXPORT, HEADING FOR HEADING, AND THIS IS THE WHOLE FIX.
   *
   * Their real file — 80,013 rows, one sheet named "Format", fourteen columns —
   * spells four of its headings differently from every entry above:
   *
   *     Mobile Number · Email ID · Program · Application status
   *
   * "Program" was already aliased (0095, see the singular above). The other
   * three were not, so three of their fourteen columns resolved to nothing: the
   * contact pair — which is most of what a rep needs — and the payment column.
   *
   * ⚠ "APPLICATION STATUS" IS THEIR PAYMENT COLUMN, not an admission one, and
   * this is the entry to read twice. Its cells hold "PAYMENT PENDING" and
   * "#N/A"; the heading is simply what their report builder wrote above them.
   * Mapping it to `admission_status` on the strength of the word "application"
   * would put payment values under an admission filter and leave Payment Status
   * empty — the exact failure the Program alias exists to stop, pointed at a
   * second field. "Application Id" above is a DIFFERENT column in the same file
   * and keeps its own exact key; neither normalises to the other.
   *
   * ⚠ THEIR EXPORT HAS NO ADMISSION STATUS, EXAM GIVEN OR INTERVIEW GIVEN
   * COLUMN AT ALL. Those three fields arrive null on every row, and that is
   * correct rather than a gap to be filled by guessing which heading means
   * them: there is nothing in the file to map. `REQUIRED_COLUMNS` is Registered
   * Name and SOU, so the file imports.
   *
   * With these, all fourteen of their headings resolve by EXACT alias, which is
   * what `identifiesLeadSheet()`, `findLeadHeader()` and `REQUIRED_COLUMNS` all
   * read — and what makes `unrecognisedHeadings` come back empty, so the
   * confirm screen shows no warning panel and the admin confirms and replaces.
   */
  "mobile number": "mobile",
  "email id": "email",
  "application status": "payment_status",
} as const satisfies Record<string, keyof LeadRow>;

/**
 * The two OPTIONAL attendance columns (migration 0108), written by LeadOps.
 *
 * ⚠ A SECOND TABLE BECAUSE IT IS MATCHED MORE LOOSELY, and only these two are.
 * The keys are the heading with every separator removed, so "DAAT Attendance",
 * "DAAT_Attendance", "daat-attendance" and "DAATAttendance" are one entry. It is
 * still an exact match on the whole folded heading and never a prefix: "DAAT
 * Score" matches nothing and is reported as unrecognised like any other column.
 *
 * `LEAD_COLUMNS` above keeps its exact aliases. Folding those too would change
 * which columns every existing export maps, which is not this feature's to do.
 *
 * Neither is in `REQUIRED_COLUMNS`: a file without them imports as it always did.
 */
const ATTENDANCE_COLUMNS = new Map([
  ["daatattendance", "daat_attendance"],
  ["daat", "daat_attendance"],
  ["kuatattendance", "kuat_attendance"],
  ["kuat", "kuat_attendance"],
] as const);

export type LeadField =
  | (typeof LEAD_COLUMNS)[keyof typeof LEAD_COLUMNS]
  | "daat_attendance"
  | "kuat_attendance";

/** The field a heading means, or undefined. The one lookup both readers use. */
export function leadFieldFor(heading: string): LeadField | undefined {
  const key = normaliseHeader(heading);
  return (
    (LEAD_COLUMNS as Record<string, LeadField>)[key] ??
    (ATTENDANCE_COLUMNS as ReadonlyMap<string, LeadField>).get(
      key.replace(/[^a-z0-9]+/g, ""),
    )
  );
}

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
 *
 * `source_name` NAMES BOTH ACCEPTED SPELLINGS for the same reason pointed the
 * other way. One heading per field is the rule here, and the source is the one
 * field where the client's own exports genuinely carry either — so printing
 * only "SOU" would send an admin holding a "Source"-headed file off to rename a
 * column that this parser reads perfectly well. Both messages this map feeds
 * are read by somebody comparing it against a spreadsheet, and "SOU (or
 * Source)" is what they need to see.
 */
const CLIENT_HEADINGS: Record<LeadField, string> = {
  name: "Registered Name",
  email: "Registered Email",
  mobile: "Registered Mobile",
  state: "State",
  city: "City",
  user_id: "User Id",
  source_name: "SOU (or Source)",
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
  daat_attendance: "DAAT Attendance",
  kuat_attendance: "KUAT Attendance",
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
 * The characters `jsonb` cannot hold, and the one regex that finds them.
 *
 * ⚠ THIS IS NOT TIDINESS — A NUL IS THE ONE CELL VALUE THAT CAN FAIL AN
 * UPLOAD. Postgres `text` cannot store a NUL, so `jsonb` refuses one outright:
 * a slice carrying it comes back `22P05 unsupported Unicode escape sequence`
 * from inside `lead_upload_append()`, which the admin reads as "We could not
 * send part of that upload" with nothing to act on and no row named. Every
 * other guard in this module truncates or normalises; this was the single hole
 * through which a cell's CONTENT could still refuse a file.
 *
 * AND IT IS REACHABLE FROM A REAL FILE. `decodeXml()` (src/lib/xlsx-read.ts)
 * expands numeric character references with `String.fromCodePoint`, so a cell
 * written `&#x0;` arrives as an actual U+0000. Other C0 controls arrive the same
 * way and are merely invisible rather than fatal — stripped anyway, because an
 * invisible character in a name is a value nobody can search for and nothing is
 * lost by removing it.
 *
 * ⚠ TAB, NEWLINE AND CARRIAGE RETURN ARE DELIBERATELY KEPT. They are real
 * whitespace, `jsonb` stores them happily, and a multi-line address cell is a
 * thing the client's exports contain. Removing them would change data rather
 * than clean it.
 *
 * C1 (U+0080–U+009F) and DEL go too: they are control characters in Unicode
 * whatever produced them, and the usual producer is a Windows-1252 string
 * decoded as Latin-1 — in which case they stand in for punctuation that is
 * already lost, not for text we would be destroying.
 */
const UNSTORABLE_CHARACTERS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

/** The same class, global, for the replace. Two objects so neither carries `lastIndex` into the other's test. */
const UNSTORABLE_CHARACTERS_GLOBAL = new RegExp(
  UNSTORABLE_CHARACTERS.source,
  "g",
);

/**
 * A surrogate run: a WELL-FORMED PAIR FIRST, then any single surrogate.
 *
 * ⚠ THE ALTERNATION ORDER IS THE WHOLE ALGORITHM. A valid pair matches the
 * first branch and is handed back untouched; anything left matching the second
 * branch is a LONE surrogate, which is what gets dropped. Written the other way
 * round it would split every emoji in half.
 *
 * ⚠ AND IT IS WRITTEN WITHOUT LOOKBEHIND ON PURPOSE. The obvious spelling is
 * `(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]`, and lookbehind is a SYNTAX error on
 * Safari before 16.4 — which would not fail this function, it would fail to
 * PARSE the module, taking the whole app down on an older iPhone. Reps are on
 * phones. The alternation above needs neither lookbehind nor lookahead.
 *
 * WHY A LONE SURROGATE MATTERS: `JSON.stringify` escapes one as `\udXXX`
 * (well-formed stringify, ES2019), and Postgres rejects that with
 * `invalid Unicode surrogate pair` — the same shape of failure as the NUL
 * above, from the same source, `&#xD800;` in a cell.
 */
const SURROGATE_RUN = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

/**
 * Any surrogate at all, for the cheap test below.
 *
 * Hoisted to a module constant rather than written inline: a regex LITERAL
 * builds a fresh RegExp every time it is evaluated, and this one is asked about
 * every cell of every row — 1.1 million times on the client's file.
 */
const ANY_SURROGATE = /[\uD800-\uDFFF]/;

/**
 * Is there anything in this text the database could not store?
 *
 * Separate from the cleaning so `parseLeadSheet()` can COUNT the rows it
 * cleaned without comparing a before and an after — see `cleaned` on
 * `SheetParse`.
 *
 * ⚠ AN EMOJI MUST NOT COUNT, which is why the surrogate half is not simply
 * `ANY_SURROGATE`. A well-formed pair is kept by the cleaner, so answering true
 * for one would report "3 rows cleaned" about a file in which nothing was
 * cleaned — a number that invents a problem is worse than no number. The exact
 * answer is "does the strip change anything", and `ANY_SURROGATE` is the cheap
 * pre-test that keeps all but a handful of cells from ever paying for it.
 *
 * Neither regex here is global, so neither carries a `lastIndex` into the next
 * call — the trap that makes a shared `/g` regex answer differently on
 * alternate invocations.
 */
export function hasUnstorableCharacters(value: string): boolean {
  if (UNSTORABLE_CHARACTERS.test(value)) return true;
  if (!ANY_SURROGATE.test(value)) return false;
  return stripUnstorableCharacters(value) !== value;
}

/**
 * The same text with the unstorable characters removed, and nothing else
 * changed.
 *
 * ⚠ REMOVED, NOT REPLACED WITH A SPACE. A control character is not a word
 * boundary — it is noise inside a value that was already one word — and
 * substituting a space would turn a name broken by one invisible byte into
 * two names where the export meant one.
 *
 * Note the surrogate test runs on every cell: a global `replace` over a string
 * with no surrogates in it is one scan and no allocation, which is cheaper than
 * branching on a separate test first.
 */
export function stripUnstorableCharacters(value: string): string {
  return value
    .replace(UNSTORABLE_CHARACTERS_GLOBAL, "")
    .replace(SURROGATE_RUN, (run) => (run.length === 2 ? run : ""));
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
    /*
     * ⚠ THE STRIP COMES BEFORE THE LENGTH CAP, AND BEFORE THE FINAL TRIM. Both
     * orderings matter:
     *
     *   BEFORE THE CAP, so the 500 characters that survive are 500 characters
     *   of actual value rather than part of a budget spent on bytes that were
     *   about to be removed anyway.
     *
     *   BEFORE THE FINAL TRIM, so a cell holding nothing but control characters
     *   collapses to "" and then to null, rather than to a string of invisible
     *   bytes that is neither blank nor useful. `trim()` does not remove a NUL.
     */
    const text = stripUnstorableCharacters(
      stripLeadingBacktick(String(value).trim()),
    ).trim();
    if (text === "") return null;
    if (text.length <= MAX_CELL_LENGTH) return text;
    /*
     * ⚠ THE CUT CAN MANUFACTURE THE VERY THING THE STRIP JUST REMOVED.
     * `MAX_CELL_LENGTH` counts UTF-16 code units, and an emoji is two of them —
     * so a cell whose 500th and 501st units are one character's pair is cut
     * through the middle, leaving a LONE HIGH SURROGATE as the last unit. That
     * is unstorable for exactly the reason a lone surrogate from `&#xD800;` is,
     * and it would arrive from an ordinary name with an emoji in it rather than
     * from a malformed file.
     *
     * Cheaper than re-running the strip: only the final unit can ever be
     * affected, because every other pair in the slice is intact.
     */
    const capped = text.slice(0, MAX_CELL_LENGTH);
    const last = capped.charCodeAt(MAX_CELL_LENGTH - 1);
    return last >= 0xd800 && last <= 0xdbff
      ? capped.slice(0, MAX_CELL_LENGTH - 1)
      : capped;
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
  // Migration 0108. Optional like the eight above, and carried as-is.
  daat_attendance: cell,
  kuat_attendance: cell,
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
  daat_attendance: string | null;
  kuat_attendance: string | null;
};

/**
 * How many rows one upload may carry.
 *
 * ⚠ THIS IS NO LONGER THE SIZE CONTROL, AND WHEN IT WAS 10,000 IT NEVER GOT TO
 * BE ONE. The rows used to travel as a single Server Action body, and Next's
 * default limit for one of those is 1 MB — which the nineteen-column shape
 * reaches at roughly 2,200 rows. So the cap sat at 10,000 while the transport
 * gave out at a fifth of it, and the admin got an HTTP 500 ("Body exceeded 1 MB
 * limit") that renders as a dead button rather than a message naming a row
 * count. `UPLOAD_CHUNK_BYTES` below is what actually bounds a request now: the
 * rows are staged in slices packed to a measured byte budget, each slice its
 * own small POST, and the swap happens once in the database (migration 0092).
 *
 * WHAT THIS STILL DOES is bound a whole file, because an unbounded one is a
 * browser tab that parses until it dies and a database asked to hold a snapshot
 * nobody meant to upload. 200,000 is a little over four hundred times the
 * client's current ~480-row export and twice the ~100,000 they have asked to be
 * able to send — generous on purpose, since the thing it protects against is
 * abuse and accident, not growth.
 */
export const MAX_UPLOAD_ROWS = 200_000;

/**
 * How big one request's worth of rows may be, in bytes of JSON.
 *
 * ⚠ BYTES, NOT ROWS, AND THE FIRST ATTEMPT AT THIS WAS ROWS. "1,500 rows, which
 * is a few hundred KB" was the obvious reading and it is wrong on a full file:
 * a nineteen-column row with every column populated — a real name, a real
 * email, a programme title, a counsellor — serialises to about 620 bytes, so
 * 1,500 of them is 928 KB. So the slicer packs to a MEASURED byte budget and
 * the row count below is only a backstop. `lead-parse.test.ts` drives
 * pathological rows through it, which is what caught the first attempt.
 *
 * ⚠ 768 KB, AND THIS NUMBER HAS NOW BEEN SET BY THREE DIFFERENT LIMITS IN
 * TURN. Read the history or the value looks arbitrary and the next person
 * "tunes" it straight back into one of the two walls:
 *
 *   500 KB — chosen as half of Next's 1 MB Server Action body limit. It kept
 *            that promise exactly: every append measured ~488 KB. The client's
 *            81,381-row file failed anyway, after eight or nine appends, EVERY
 *            time. The limit it met was MEMORY — a buffered body, decoded into
 *            ~862 row objects, cloned again by the server's re-validation and
 *            re-serialised for PostgREST, against the **128 MB a Cloudflare
 *            Worker isolate gets on every plan**.
 *   128 KB — set by what one request may ALLOCATE rather than what it may post,
 *            which fixed the memory wall and walked into the opposite one. ~322
 *            appends is a BURST of rapid POSTs at one endpoint behind
 *            Cloudflare, and from about part 220 every attempt came back HTTP
 *            **403** — the edge refusing the burst. Migration 0101's retry
 *            could not help: all five attempts met the same 403.
 *   768 KB — this one, and it is not a fourth guess at the same trade-off. The
 *            rows no longer travel through the Worker at all: the browser
 *            inserts each slice straight into `lead_upload_chunks` under the
 *            admin's own session and 0092 §2's RLS policy, so the body limit is
 *            gone, the isolate's 128 MB is gone, and the burst is gone with
 *            them. See `lead-upload-direct.ts`.
 *
 * ⚠ SO THE BUDGET IS NOW SET BY ROUND TRIPS, AND IT IS THE ROW CAP BELOW THAT
 * ACTUALLY BINDS. 768 KB is chosen to sit just ABOVE a thousand fully-populated
 * rows (~620 KB) so that the row cap bites on a sparse export and on a dense
 * one alike, and the byte budget only takes over for a file whose cells are
 * fatter than any yet seen. What it still guarantees is the thing a budget is
 * for: one request's payload is bounded by measurement rather than by an
 * average somebody reasoned about.
 *
 * ⚠ AND IT STAYS FAR UNDER 0092'S SLICE BACKSTOP, WHICH IS WHY THIS NEEDS NO
 * MIGRATION. `v_max_chunks` is 2,000. At this pair the client's 80,013-row
 * export is ~81 slices, 100,000 rows is ~100, and a fully-populated 200,000-row
 * file — the app's own cap — is ~200. `lead-parse.test.ts` asserts the
 * extrapolation so "no migration needed" cannot quietly stop being true.
 */
export const UPLOAD_CHUNK_BYTES = 768_000;

/**
 * How many rows go up in one request, at most.
 *
 * ⚠ 1,000, UP FROM 250, AND THE REASON IS THE ONE `UPLOAD_CHUNK_BYTES` RECORDS
 * ABOVE: the slice no longer passes through a Cloudflare Worker, so neither of
 * the two things that forced it down to 250 still applies. 250 existed to bound
 * the ROWS one `lead_upload_append()` had to buffer, decode, clone and
 * re-serialise inside a 128 MB isolate — work done per request rather than per
 * byte, and the half of the per-request heap the byte budget did not bound. A
 * browser tab has no such ceiling, and the only remaining consumer of a slice is
 * Postgres, which stores it as one `jsonb` value.
 *
 * ⚠ AND RAISING IT IS THE WHOLE FIX FOR THE SECOND WALL. 250 rows a slice is
 * ~322 requests for the client's export; 1,000 is ~81. Fewer, larger requests
 * is the shape that scales — 100,000 rows is ~100 and the app's 200,000-row cap
 * is ~200, where the old pair would have been ~800.
 *
 * ⚠ WHICH BOUND BITES IS DELIBERATE AND IS THIS ONE. At ~250 bytes a row the
 * client's sparse export fills a thousand rows in ~250 KB, and even a
 * fully-populated file at ~620 bytes reaches ~620 KB — both under the budget,
 * so a slice is a round thousand rows in every file anybody has seen. The byte
 * budget is the guarantee; this is the control.
 *
 * ⚠ IT IS NO LONGER A WIRE CONTRACT WITH A SERVER ACTION, AND THAT RETIRES THE
 * ONE-DIRECTION DEPLOY RULE. It used to be two numbers that had to agree —
 * `appendLeadUpload()` capped a slice at this same constant — so LOWERING it
 * refused a cached page's larger slices by name. The browser now both slices and
 * inserts, so there is one reader and the two cannot drift. `leadChunkSchema`
 * still enforces it (`lead-upload-direct.ts` checks every slice before posting
 * it), which is what keeps the bound on the data actually sent rather than only
 * on the slicer that produced it.
 */
export const UPLOAD_CHUNK_ROWS = 1_000;

/**
 * Cut parsed rows into slices small enough for one Server Action body each.
 *
 * ⚠ PURE AND EXPORTED SO THE GUARANTEE CAN BE TESTED RATHER THAN ASSERTED IN A
 * COMMENT. "No single request exceeds the body limit" is the whole premise of
 * the chunked upload, and the only honest way to hold it is to measure what is
 * about to be sent — `lead-parse.test.ts` drives pathological rows through this
 * and checks every slice it produces, which no amount of arithmetic about
 * average row sizes could do.
 *
 * TWO BOUNDS, WHICHEVER BITES FIRST: the byte budget and the row cap. A slice
 * always carries at least one row even when that row alone exceeds the budget,
 * because a loop that could emit an empty slice would never terminate.
 *
 * ⚠ THAT ONE-ROW EXCEPTION IS THE WHOLE OF `MAX_CHUNK_BYTES` AND
 * `oversizedRowIn()` BELOW, AND IT USED TO BE WAVED AWAY HERE. This comment
 * read "it cannot happen, since a row is capped at 19 × `MAX_CELL_LENGTH` ≈
 * 9.5 KB" — which is 9.5 thousand CHARACTERS, not bytes, and the file this
 * module exists for is full of text that is three bytes a character. The real
 * worst case is nearer 28 KB, the reasoning was off by the exact factor the
 * byte budget's own comment warns about two screens up, and the only thing
 * standing between a future `MAX_CELL_LENGTH` and an unpostable slice was
 * arithmetic nobody was checking. It is checked now, at parse time, before
 * anything irreversible.
 *
 * The measurement is `JSON.stringify` on each row, which is what the action
 * body will contain. Per row rather than per candidate slice, so the cost is
 * linear in the file rather than quadratic — on a 100,000-row file the
 * difference is seconds against minutes.
 *
 * ⚠ MEASURED IN UTF-8 BYTES, NOT IN `String.length`, AND THE DIFFERENCE IS A
 * FACTOR OF THREE ON EXACTLY THE DATA THIS APP CARRIES. `.length` counts UTF-16
 * code units, so a name in Devanagari — one code unit per character, THREE
 * bytes each on the wire — would be undercounted by two thirds, and a slice
 * measured at 500 KB would post 1.5 MB. The body limit is in bytes, so the
 * budget has to be too: a leads file from an Indian university with names in
 * Hindi or Gujarati is not an edge case, it is Tuesday. `TextEncoder` is native
 * and one instance is reused; on a 100,000-row file this is a few hundred
 * milliseconds, once.
 */
const encoder = new TextEncoder();

/**
 * One row's contribution to a slice, in bytes of JSON.
 *
 * Exported so the slicer, the oversize check and the diagnostics the upload
 * form prints on a failure all measure the same way. Three readers computing a
 * size three times is how a guarantee comes to be stated in bytes and enforced
 * in characters.
 *
 * The +1 is the comma that joins this row to the one before it — the only part
 * of the array's own syntax that scales with the row count.
 */
export function rowBytes(row: LeadRow): number {
  return encoder.encode(JSON.stringify(row)).length + 1;
}

/** The whole of one slice, measured the way `rowBytes()` measures a row. */
export function sliceBytes(slice: readonly LeadRow[]): number {
  let bytes = 0;
  for (const row of slice) bytes += rowBytes(row);
  return bytes;
}

/**
 * The hard ceiling no slice may cross, whatever the budget is set to.
 *
 * ⚠ A CEILING, NOT A SECOND BUDGET, AND THE TWO DO DIFFERENT JOBS.
 * `UPLOAD_CHUNK_BYTES` is what the packer AIMS at and it binds every slice that
 * holds more than one row. This binds the one case the packer cannot: a slice
 * carrying a single row too large for the budget, which it must still emit
 * rather than loop forever. Below the ceiling such a slice is merely larger
 * than intended; above it, it is a request that cannot be served, and the
 * failure would arrive as an HTTP 500 part-way through a file.
 *
 * 1.5 MiB — twice the budget, kept in step with it. It read 256 KiB while the
 * budget was 128 KB and the slice travelled as a Server Action body; the rows
 * go straight to PostgREST now (see `lead-upload-direct.ts`), so the 1 MB body
 * limit this used to be measured against no longer applies to this path at all.
 * What has NOT changed is the ratio or the job: twice the budget, so a slice at
 * the ceiling is a request the database will still take, and deliberately not
 * set to whatever the transport's own limit happens to be — the point is to
 * catch a row that has no business being this big while there is still room to
 * report it.
 *
 * Nothing a real file produces comes near. With `MAX_CELL_LENGTH` at 500 the
 * widest conceivable row is about 28 KB, so this is a guard on the CONSTANTS
 * rather than on the client's data — see `oversizedRowIn()`.
 */
export const MAX_CHUNK_BYTES = 1_572_864;

export function sliceLeadRows(
  rows: readonly LeadRow[],
  budget = UPLOAD_CHUNK_BYTES,
  maxRows = UPLOAD_CHUNK_ROWS,
): LeadRow[][] {
  const slices: LeadRow[][] = [];
  let current: LeadRow[] = [];
  let bytes = 0;

  for (const row of rows) {
    const size = rowBytes(row);
    if (
      current.length > 0 &&
      (bytes + size > budget || current.length >= maxRows)
    ) {
      slices.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += size;
  }

  if (current.length > 0) slices.push(current);
  return slices;
}

/**
 * The widest `{"key":"value",...}` scaffolding the twenty-one fields can produce,
 * rounded up generously. Only ever ADDED to a bound that is already loose, so
 * being approximate costs nothing and being wrong in the safe direction is
 * free.
 */
const ROW_SYNTAX_BYTES = 512;

/**
 * Is this row too large for any one request to carry?
 *
 * ⚠ CHEAP BECAUSE IT DOES NOT MEASURE MOST ROWS, which is what lets it be asked
 * of every row of an 80,000-row file inside the parse loop rather than in a
 * second pass. One UTF-16 code unit cannot serialise to more than SIX bytes of
 * JSON, so a row whose cells total `n` units cannot exceed `6n` plus its own
 * fixed syntax — and for every row in a real file that bound alone answers the
 * question, so the `TextEncoder` never runs. Only a row within a factor of six
 * of the ceiling is measured exactly, and there are none.
 *
 * ⚠ SIX, NOT THREE, AND THE DIFFERENCE IS SOUNDNESS RATHER THAN CAUTION. Three
 * is the bound for TEXT — a 3-byte BMP character is one unit, an astral one is
 * four bytes across two — and it is what this was first written with. But JSON
 * escaping is the other half: a control character or a lone surrogate comes out
 * as `\uXXXX`, which is six bytes for one unit. `cell` strips both, so inside
 * this module three would in fact have held; the function is exported, though,
 * and a bound that is only correct because of what some other function
 * guarantees is a bound that breaks the day somebody calls this with a raw row.
 * Six costs nothing — a real row is 580 units against a budget of 43,000.
 *
 * ⚠ AND IT IS ASKED AT PARSE TIME, WHICH IS THE ONLY PLACE IT IS ANY USE. Such
 * a row cannot be posted at all, so the choice is between saying so when the
 * file is opened and discovering it at slice 200 of 370 — after the admin has
 * ticked their masking and pressed the irreversible button. `MAX_UPLOAD_ROWS`
 * is asked early for exactly the same reason.
 */
export function rowIsOversized(row: LeadRow, ceiling = MAX_CHUNK_BYTES): boolean {
  let units = 0;
  for (const value of Object.values(row)) units += value?.length ?? 0;
  // Certainly small enough: no exact measurement needed.
  if (units <= Math.floor((ceiling - ROW_SYNTAX_BYTES) / 6)) return false;
  return rowBytes(row) > ceiling;
}

/**
 * The first row too large for one request, or -1.
 *
 * `parseLeadSheet()` asks `rowIsOversized()` directly, inside the loop it is
 * already running, because only there does it know the SPREADSHEET row number
 * the admin is going to go and look at. This is the same question asked of a
 * finished `LeadRow[]` — for the tests that hold the slicer's guarantee, and
 * for any future caller that is handed rows rather than a grid.
 */
export function oversizedRowIn(
  rows: readonly LeadRow[],
  ceiling = MAX_CHUNK_BYTES,
): number {
  for (let index = 0; index < rows.length; index += 1) {
    if (rowIsOversized(rows[index], ceiling)) return index;
  }
  return -1;
}

/**
 * Whether a batch holding `stagedCount` slices is holding ALL of the `sent` the
 * browser posted.
 *
 * ⚠ THIS REPLACES `resumeDecision()`, AND THE REASON IS MIGRATION 0101. That
 * function answered "did the append that threw already commit its insert?",
 * because `lead_upload_append()` numbered each slice `max(seq) + 1` ITSELF
 * (0092 §4c) — so a re-sent slice arrived as the NEXT number, inserted cleanly,
 * and the unique `(batch_id, seq)` constraint had nothing to refuse. A request
 * whose insert committed and whose response was then lost, which is exactly what
 * a terminated isolate looks like, would be staged TWICE and written twice into
 * the snapshot. The only way to tell was to count what was there and infer,
 * which is what `resumeDecision()` did.
 *
 * 0101 makes the CALLER number the slice and inserts `on conflict do nothing`,
 * so a re-send of slice 219 is a no-op whatever has happened before it. The
 * question is unaskable and the three-way answer is gone with it.
 *
 * ⚠ WHAT 0101 GIVES UP IN EXCHANGE IS CONTIGUITY, WHICH IS WHAT THIS CHECKS.
 * `max(seq) + 1` could not leave a GAP; a caller naming its own numbers can, and
 * `lead_upload_commit()` aggregates whatever is staged in `seq` order — so a
 * batch missing slice 140 commits as a snapshot quietly SHORT by 250 rows, with
 * a receipt that looks like a success. The form therefore asks ONCE, after the
 * last append and before the irreversible swap, and refuses on a mismatch.
 *
 * A count rather than `max(seq)`, for the same reason: `max(seq)` would answer
 * "369" to a question about whether all 370 are there, and a missing slice 140
 * would pass.
 *
 * Pure and exported so the decision can be TESTED rather than trusted — the same
 * reason `resumeDecision()` was, and the only part of it worth keeping.
 */
export function stagedBatchIsComplete(stagedCount: number, sent: number): boolean {
  if (!Number.isInteger(stagedCount) || stagedCount < 0) return false;
  if (!Number.isInteger(sent) || sent < 0) return false;
  return stagedCount === sent;
}

/**
 * What a file carrying an unpostable row is told.
 *
 * Names the row as the spreadsheet numbers it — the admin is going to go and
 * look at it — and says what to do, which is to clear out whatever has been
 * pasted into one of its cells. It cannot name the COLUMN: by the time a row is
 * this size the schema has already normalised every cell, and reporting "one of
 * these nineteen" would be worse than reporting none.
 */
export function oversizedRowMessage(sheetRow: number): string {
  return (
    `Row ${sheetRow.toLocaleString("en-IN")} of that spreadsheet is too large to upload — ` +
    "one of its cells holds far more text than a lead field should. " +
    "Clear that cell and export the report again."
  );
}

/**
 * What an over-long file is told, in one place.
 *
 * ⚠ EXPORTED BECAUSE THE CAP IS NOW CHECKED IN THE BROWSER AND NOT ONLY IN THE
 * ACTION, and that follows from chunking. `leadUploadSchema` still enforces it
 * on the single-request path, but the staged path never hands any one request
 * the whole file — so if the form did not ask, a 300,000-row spreadsheet would
 * be accepted a slice at a time and the only thing standing in its way would be
 * 0092's deliberately-generous 2,000-slice backstop — `v_max_chunks` in
 * `lead_upload_append()` — which exists to stop abuse rather than to explain
 * itself to an admin. The sentence lives here so the two readers cannot come to
 * say different things.
 *
 * (That figure read "500" until the Leads audit checked it against 0092 and
 * found the constant is 2,000. Nothing depended on the wrong number — at
 * `UPLOAD_CHUNK_ROWS` a 200,000-row file is 200 slices either way — but a
 * backstop two readers disagree about is how a limit comes to be reasoned from
 * wrongly.)
 */
export const TOO_MANY_ROWS_MESSAGE =
  `That spreadsheet has more than ${MAX_UPLOAD_ROWS.toLocaleString("en-IN")} rows, ` +
  "which is more than one upload can replace. Check you exported the right report.";

/**
 * One slice of a staged upload, as `stageSliceDirect()` validates it before
 * inserting it.
 *
 * ⚠ THE CHECK MOVED FROM THE SERVER TO THE BROWSER WITH THE INSERT, AND ITS
 * REASON NARROWED. `appendLeadUpload()` re-ran this because a Server Action is a
 * forgeable JSON body that never went near a form. There is no such wire now —
 * the browser posts straight to PostgREST — so what is left is that the browser
 * writes the `rows` jsonb COLUMN itself and nothing downstream will strip a
 * stray key or an over-long cell: `replace_leads()` reads every field with `->>`
 * and stores whatever it finds. Same schema, same row cap, one reader.
 */
export const leadChunkSchema = z.object({
  rows: z
    .array(leadRowSchema)
    .min(1, "That upload slice had no rows in it.")
    .max(
      UPLOAD_CHUNK_ROWS,
      `An upload slice may carry at most ${UPLOAD_CHUNK_ROWS.toLocaleString("en-IN")} rows.`,
    ),
});

export const leadUploadSchema = z.object({
  rows: z
    .array(leadRowSchema)
    .min(1, "That spreadsheet has no data rows in it.")
    .max(
      MAX_UPLOAD_ROWS,
      /*
       * ⚠ "SPLIT IT AND UPLOAD IN PARTS" IS GONE, AND IT WAS NOT MERELY STALE
       * ADVICE — IT DESTROYED DATA. Every upload is a snapshot SWAP: each one
       * deletes every lead. So a file taken in parts leaves only the LAST part,
       * and an admin who followed that sentence on a 100,000-row file would end
       * up with the final 2,000 rows and a receipt that agreed with itself.
       * There is nothing to suggest instead, because the splitting is automatic
       * now; what is left is the one thing they can act on.
       */
      TOO_MANY_ROWS_MESSAGE,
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
  | {
      ok: true;
      rows: LeadRow[];
      sources: string[];
      skipped: number;
      /**
       * The headings on the header row that matched no entry in `LEAD_COLUMNS`,
       * verbatim as the spreadsheet spells them.
       *
       * ⚠ THE WHOLE POINT IS THAT AN UNRECOGNISED COLUMN USED TO BE SILENT, and
       * that silence was the client's "Program comes up empty after upload".
       * `headerColumnsIn()` skips a heading it cannot place, and a field that is
       * not in `REQUIRED_COLUMNS` is not missed by anything downstream — so a
       * file headed "Program" rather than "Programs" imported cleanly with that
       * column blank in every row, and nothing anywhere said a column had been
       * dropped.
       *
       * Reported rather than refused, because refusing would be worse: the
       * client's exports carry columns we have no use for, and an upload must
       * never be blocked by one (see this module's header). The upload form
       * prints these on the confirm screen, BEFORE the irreversible replace, so
       * an admin can see "Program" in the list and say so.
       *
       * VERBATIM, NOT NORMALISED. The admin is comparing this against the
       * spreadsheet open on the other monitor, so it has to read the way their
       * header reads — the normalised form is for matching, not for showing.
       */
      unrecognisedHeadings: string[];
      /**
       * How many rows were byte-identical to an earlier row in the same file.
       *
       * ⚠ COUNTED, NEVER REMOVED. The snapshot mirrors the export, and
       * `candidate_id` and `application_id` are deliberately not keys (0081), so
       * two identical rows are two leads exactly as the spreadsheet says. What
       * was wrong was that nothing SAID so: an export with an accidentally
       * duplicated block inflated every count on every screen with no way to
       * tell that from real volume. It sits beside `skipped` on the receipt for
       * the same reason that count does.
       */
      duplicates: number;
      /**
       * How many rows had a character removed that the database could not have
       * stored — see `stripUnstorableCharacters()`.
       *
       * ⚠ CLEANED AND KEPT, WHICH IS THE OPPOSITE OF WHAT USED TO HAPPEN TO
       * THEM. A cell holding a NUL made `jsonb` refuse the slice it travelled
       * in, so one invisible byte anywhere in an 80,000-row export failed the
       * whole upload with "We could not send part of that upload" and no row
       * named. The row imports now, with the byte gone, and the count is here
       * so that is a fact on screen rather than a silent edit: an admin who
       * sees it can go and look at their export, and an admin who does not see
       * it knows nothing was touched.
       *
       * Beside `skipped` and `duplicates` on the confirm screen, for the reason
       * both of those are: they are the three ways this file is not quite the
       * spreadsheet, and they belong in one sentence.
       */
      cleaned: number;
    }
  | { ok: false; error: string };

/** How far down a sheet a header row is looked for before giving up. */
const HEADER_SCAN_ROWS = 20;

/** The recognised headings in ONE row, by the column index each sits at. */
function headerColumnsIn(row: readonly string[]): Map<number, LeadField> {
  const found = new Map<number, LeadField>();
  row.forEach((raw, column) => {
    const field = leadFieldFor(raw);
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
        `That file's column headings could not be recognised. The leads sheet needs a header row with ${CLIENT_HEADINGS.name} and ${CLIENT_HEADINGS.source_name} on it.`,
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

  /*
   * ⚠ WHAT THE HEADER ROW SAID THAT WE COULD NOT PLACE. Read off the SAME row
   * the columns were taken from, so it cannot describe a different line than the
   * one that was parsed, and only from cells that hold something — a blank cell
   * is the spanned half of a merged heading or trailing emptiness, neither of
   * which is a column anybody dropped.
   *
   * A heading that WAS recognised but lost the first-wins contest (a merged cell
   * leaving a copy of "Programs" in the next column) is deliberately NOT listed:
   * nothing was dropped there, the leftmost column of that field was read, and
   * naming it would send an admin hunting for a problem that does not exist. So
   * the test is "does this text map to a field at all", not "is this column in
   * `columns`".
   */
  const unrecognised: string[] = [];
  const seenHeading = new Set<string>();
  (grid[headerIndex] ?? []).forEach((raw) => {
    const text = (raw ?? "").trim();
    if (text === "") return;
    const key = normaliseHeader(raw);
    if (key === "") return;
    if (leadFieldFor(raw)) return;
    // One mention per distinct heading, so a sheet with six blank-but-styled
    // "Unnamed: 7"-style columns does not print six lines of the same thing.
    if (seenHeading.has(key)) return;
    seenHeading.add(key);
    unrecognised.push(text);
  });

  const rows: LeadRow[] = [];
  const sources = new Set<string>();
  let skipped = 0;
  /*
   * ⚠ KEYED ON THE PARSED ROW, NOT ON THE SPREADSHEET CELLS. Two rows that
   * differ only in trailing whitespace, or in a leading backtick, ARE the same
   * lead once `cell` has normalised them — and it is the normalised form that
   * reaches the database, so that is the form a duplicate has to be judged in.
   * `JSON.stringify` over an object built from `columns` in map order gives the
   * same key ordering for every row of one file, which is what makes the
   * comparison sound; it is not a cross-file identity and is never stored.
   */
  const seenRow = new Set<string>();
  let duplicates = 0;
  let cleaned = 0;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const raw = grid[index];
    const values: Record<string, unknown> = {};
    /*
     * The unstorable-character test rides along on the loop that is already
     * reading every cell, rather than comparing the parsed row against its
     * input afterwards. One pass, and the expensive half of
     * `hasUnstorableCharacters()` is only reached by a cell that holds a
     * surrogate at all — see its own note.
     */
    let rowWasCleaned = false;
    for (const [column, field] of columns) {
      const text = raw[column] ?? "";
      values[field] = text;
      if (!rowWasCleaned && text !== "" && hasUnstorableCharacters(text)) {
        rowWasCleaned = true;
      }
    }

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

    /*
     * ⚠ THE ONE ROW THAT REFUSES A FILE, AND IT IS NOT ABOUT BEING UGLY. See
     * `rowIsOversized()`: a row larger than `MAX_CHUNK_BYTES` goes up in a slice
     * of its own that no request can carry, so it is not a row we would import
     * badly — it is one we could not post at all. Refused here, by the number
     * the spreadsheet gives it (`index` is the grid row, zero-based, so `+ 1` is
     * what Excel shows in the gutter), rather than skipped: dropping a lead
     * silently is the failure this module's whole header is written against, and
     * "clear that cell" is something the admin can actually do.
     *
     * At today's `MAX_CELL_LENGTH` this cannot fire — nineteen cells of 500
     * characters is about 28 KB against a 256 KiB ceiling — which is the point.
     * It guards the CONSTANTS, so raising the cell cap cannot quietly bring back
     * an unpostable request and the 500 that goes with it.
     */
    if (rowIsOversized(row)) {
      return { ok: false, error: oversizedRowMessage(index + 1) };
    }

    // Counted and then KEPT — see `duplicates` on `SheetParse`.
    const fingerprint = JSON.stringify(row);
    if (seenRow.has(fingerprint)) duplicates += 1;
    else seenRow.add(fingerprint);

    // Counted only for a row that SURVIVED: a blank row whose only content was
    // a control character is already in `skipped`, and reporting it twice would
    // make the two numbers add up to more than the file.
    if (rowWasCleaned) cleaned += 1;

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
    unrecognisedHeadings: unrecognised,
    duplicates,
    cleaned,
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
