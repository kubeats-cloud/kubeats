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
 *
 * `source_name` NAMES BOTH ACCEPTED SPELLINGS for the same reason pointed the
 * other way. One heading per field is the rule here, and the source is the one
 * field where the client's own exports genuinely carry either — so printing
 * only "SOU" would send an admin holding a "Source"-headed file off to rename a
 * column that this parser reads perfectly well. Both messages this map feeds
 * are read by somebody comparing it against a spreadsheet, and "SOU (or
 * Source)" is what they need to see.
 */
export const CLIENT_HEADINGS: Record<LeadField, string> = {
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
/* Resolving a heading we do NOT recognise by name                     */
/* ------------------------------------------------------------------ */

/**
 * The nineteen fields an upload may import into, in the order the mapping
 * dropdown offers them.
 *
 * ⚠ DERIVED FROM `CLIENT_HEADINGS`, NOT WRITTEN OUT. That map is
 * `Record<LeadField, string>`, so TypeScript already forces an entry for every
 * field — and taking the list from its keys means a twentieth field cannot
 * exist in `LEAD_COLUMNS` and be missing from this picker. A hand-written array
 * here would be a fourth copy of the vocabulary and the one nobody would think
 * to update.
 *
 * The ORDER is `CLIENT_HEADINGS`' own, which is roughly the order the columns
 * appear in the client's export — so an admin reading down the dropdown is
 * reading down their own spreadsheet rather than hunting an alphabetical list.
 */
export const LEAD_FIELDS = Object.keys(CLIENT_HEADINGS) as LeadField[];

/**
 * The two fields that are STORED and reach no screen.
 *
 * `replace_leads()` writes `user_id` and `candidate_id` (migration 0081), and
 * `my_leads()` does not return either — so a column mapped to one of them is
 * imported, kept, and visible nowhere in the app.
 *
 * They are still OFFERED in the dropdown, because excluding them would be the
 * only way for a file column to have nowhere legitimate to go, which is the
 * silence this whole feature exists to remove. What they get instead is a
 * label, so an admin choosing one is told what they are choosing.
 *
 * And they get no KEYWORD rule: see `FIELD_KEYWORDS`. A suggestion that routes
 * data into a field no screen shows would be imported in name only.
 */
export const LEAD_FIELDS_STORED_ONLY: readonly LeadField[] = [
  "user_id",
  "candidate_id",
];

/** Where a column's field came from. Shown on the confirm screen, per column. */
export type HeaderMatchSource = "exact" | "override" | "keyword" | "none";

/**
 * One column of the uploaded file, and what it was resolved to.
 *
 * ⚠ ONE ENTRY PER COLUMN, NOT PER FIELD AND NOT PER DISTINCT HEADING. This is
 * what the confirm screen renders, and the guarantee is that every column in
 * the file appears on it — so two columns that happen to share a heading are
 * two rows, and a column resolved to nothing is a row reading "Don't import"
 * rather than an absence.
 */
export type ResolvedColumn = {
  /** The spreadsheet column index, so the row build can read the right cell. */
  index: number;
  /**
   * The heading VERBATIM, as the sheet spells it. The admin is comparing this
   * against the file open beside them, so it has to read the way their header
   * reads — the same split `unrecognisedHeadings` already makes.
   */
  rawHeader: string;
  /** `normaliseHeader(rawHeader)` — the key an override is stored under. */
  normalisedHeader: string;
  /** The field this column imports into, or null for "not imported". */
  field: LeadField | null;
  source: HeaderMatchSource;
  /**
   * The column that already took this column's field, if one did.
   *
   * ⚠ WHY A LOSER IS REPORTED RATHER THAN DROPPED. First-wins per field is
   * 0078's behaviour and is correct — a sheet carrying both "SOU" and "Source"
   * must import the leftmost rather than refusing — but until now the loser was
   * invisible. Naming the winner lets the screen say "Registered Mobile
   * (column C) already maps to Mobile" instead of an unexplained "Don't
   * import", which is the difference between a decision and a mystery.
   */
  clashesWith: number | null;
};

/** The remembered mapping, keyed as `normaliseHeader()` produces it. */
export type LeadHeaderOverrides = ReadonlyMap<string, LeadField | null>;

/**
 * The words that mean a field, for a heading no alias claims.
 *
 * ⚠ A SUGGESTION LAYER, NEVER AN AUTO-APPLY. Nothing here reaches a stored row
 * without passing through the mapping table on the confirm screen, where it is
 * badged "suggested" and carries an open dropdown. That is the whole bargain:
 * the matcher is allowed to guess because a wrong guess is always catchable
 * before the irreversible Replace.
 *
 * `any` — at least one token must hit. `all` — every listed group must hit, so
 * `form_initiated` needs both a form-ish word AND a started-ish word.
 * `not` — a blocker kills the match outright.
 *
 * ⚠ `guarded` MARKS THE THREE FIELDS A QUALIFIER CAN STEAL. "Alternate
 * Mobile", "Parent Email" and "Counsellor Name" all contain the primary field's
 * own keyword, and mapping any of them to the primary field would put the wrong
 * person's contact detail in front of a rep under a column header that says it
 * is the lead's. So a guard word (see `GUARD_WORDS`) blocks a guarded field
 * unless that word is one of the field's own keywords — which is what lets
 * "Counselling Status" reach `counsellor_status` while "Counsellor Email"
 * reaches nothing at all.
 *
 * ⚠ NO RULE FOR `user_id` OR `candidate_id`, deliberately. Both keep their
 * exact aliases and both stay in the dropdown, but the suggestion layer never
 * routes a column into a field no screen shows — "Lead ID" auto-filling
 * `candidate_id` would be data imported in name only.
 *
 * ⚠ TWO OF THE BLOCKERS BELOW ONLY EXIST BECAUSE THE BATTERY FOUND THEM.
 * `person` on `mobile` ("Contact Person" is a human, not a number) and the
 * contact words on `verification_status` ("Email Verified" is a field-level
 * flag, not the lead's overall verification status) were both wrong on the
 * first run of `tests/unit/lead-header-mapping.test.ts`. That is the argument
 * for the battery being a test file rather than a comment.
 */
type KeywordRule = {
  field: LeadField;
  guarded?: true;
  any: readonly string[];
  all?: readonly (readonly string[])[];
  not?: readonly string[];
};

const FIELD_KEYWORDS: readonly KeywordRule[] = [
  {
    field: "mobile",
    guarded: true,
    any: ["mobile", "phone", "contact", "cell", "msisdn"],
    not: ["code", "country", "email", "verified", "verification", "person"],
  },
  {
    field: "email",
    guarded: true,
    any: ["email", "mail", "emailid"],
    not: ["verified", "verification", "otp"],
  },
  {
    field: "name",
    guarded: true,
    any: ["name"],
    not: [
      "source", "program", "programme", "course", "file", "user", "login",
      "company", "institute", "college", "school", "city", "state", "status",
      "campaign",
    ],
  },
  {
    field: "counsellor_name",
    any: ["counsellor", "counselor", "counselling", "counseling"],
    all: [["name"]],
  },
  {
    field: "counsellor_status",
    any: ["counsellor", "counselor", "counselling", "counseling"],
    all: [["status", "stage", "state", "disposition"]],
  },
  {
    field: "programs",
    any: [
      "program", "programs", "programme", "programmes", "course", "courses",
      "stream", "specialisation", "specialization", "branch",
    ],
    not: ["fee", "fees", "duration", "code"],
  },
  {
    field: "payment_status",
    any: ["payment", "fee", "fees", "paid"],
    not: [
      "mode", "method", "amount", "date", "id", "link", "ref", "reference",
      "gateway", "txn", "transaction", "plan",
    ],
  },
  {
    field: "admission_status",
    any: ["admission", "admitted", "enrolment", "enrollment", "enrolled"],
    not: ["date", "year", "number", "no", "id"],
  },
  {
    field: "verification_status",
    any: ["verification", "verified", "verify"],
    not: ["date", "by", "email", "mobile", "phone", "otp", "document", "kyc"],
  },
  {
    field: "exam_given",
    any: ["exam", "test", "entrance"],
    not: ["date", "centre", "center", "city", "score", "marks", "name", "id"],
  },
  {
    field: "interview_given",
    any: ["interview"],
    not: ["date", "time", "slot", "panel", "by", "link"],
  },
  {
    field: "form_initiated",
    any: ["form", "application"],
    all: [["initiated", "started", "start", "began", "begun", "initiation"]],
  },
  {
    field: "application_id",
    any: ["application", "app", "form"],
    all: [["id", "no", "number", "code", "ref", "reference"]],
  },
  {
    field: "registration_date",
    /*
     * "registation" is the CLIENT'S OWN MISSPELLING and is in here for the same
     * reason it is in `LEAD_COLUMNS`: their report builder emits it, we do not
     * own the spelling, and a variant of it ("Registation Date (Lead)") should
     * resolve without anybody having to add a twenty-fifth alias.
     */
    any: [
      "registration", "registation", "registered", "register", "reg",
      "created", "signup", "enquiry", "lead",
    ],
    all: [["date", "on", "at", "datetime", "timestamp"]],
  },
  {
    field: "source_name",
    any: ["source", "sou", "utm", "campaign", "channel", "medium"],
    not: ["id", "date", "detail", "details", "sub"],
  },
  { field: "city", any: ["city", "town"], not: ["id", "code"] },
  {
    field: "state",
    any: ["state", "province"],
    not: ["id", "code", "payment", "admission", "verification"],
  },
];

/**
 * The qualifiers that stop a column claiming a PRIMARY field.
 *
 * Every one of these says the column is about somebody or something OTHER than
 * the lead: a parent, a counsellor, an agent, a second number, an office line.
 * A rep looking at the Phone column must be looking at the student's phone.
 *
 * ⚠ "whatsapp" IS IN HERE AND THAT IS THE CONSERVATIVE CALL, not an oversight.
 * A WhatsApp number probably IS the lead's mobile, and a looser list would
 * suggest it. It is guarded anyway because a wrong auto-suggestion on a MASKED
 * field is the expensive direction — and the memory means an admin who maps it
 * once is never asked again. The guards can afford to be strict precisely
 * because being strict costs one click, once.
 */
const GUARD_WORDS = new Set([
  "alternate", "alternative", "alt", "secondary", "second", "other", "another",
  "spare", "parent", "parents", "guardian", "father", "fathers", "mother",
  "mothers", "family", "counsellor", "counselor", "counselling", "counseling",
  "agent", "referrer", "referral", "referred", "staff", "employee", "owner",
  "assigned", "emergency", "office", "official", "whatsapp", "telegram",
  "landline", "work", "spouse", "sibling", "friend", "school", "college",
  "institute", "previous", "old", "backup", "cc", "alias", "nominee",
]);

/**
 * A normalised heading, split into the words a rule matches against.
 *
 * Split on anything that is not a letter or a digit, so "Mobile/Phone",
 * "Phone (Primary)", "E-mail" and "Phone No." all reduce to the same tokens as
 * their spaced equivalents. `normaliseHeader()` has already lower-cased and
 * collapsed whitespace, so this only has to deal with punctuation.
 */
function headerTokens(normalised: string): Set<string> {
  return new Set(normalised.split(/[^a-z0-9]+/).filter(Boolean));
}

/**
 * The field a heading MEANS, when no alias claims it by name.
 *
 * Returns null — never a guess — when nothing matches, when a guard blocks a
 * primary field, or when two fields tie on specificity. A tie is deliberately
 * not broken: two equally plausible answers is exactly the case the admin
 * should be shown rather than decided for.
 *
 * Specificity is the number of required groups a rule satisfied, so
 * `counsellor_name` ("counsellor" AND "name", two groups) beats `name`
 * ("name", one group) on "Counselor Name" without either needing to know the
 * other exists.
 */
export function suggestLeadField(normalisedHeader: string): LeadField | null {
  const tokens = headerTokens(normalisedHeader);
  if (tokens.size === 0) return null;

  let best = 0;
  let winner: LeadField | null = null;
  let tied = false;

  for (const rule of FIELD_KEYWORDS) {
    if (rule.guarded) {
      const own = new Set([...rule.any, ...(rule.all ?? []).flat()]);
      let blocked = false;
      for (const token of tokens) {
        if (GUARD_WORDS.has(token) && !own.has(token)) blocked = true;
      }
      if (blocked) continue;
    }

    if (rule.not?.some((token) => tokens.has(token))) continue;
    if (!rule.any.some((token) => tokens.has(token))) continue;
    if (rule.all && !rule.all.every((group) => group.some((t) => tokens.has(t)))) {
      continue;
    }

    const score = 1 + (rule.all?.length ?? 0);
    if (score > best) {
      best = score;
      winner = rule.field;
      tied = false;
    } else if (score === best) {
      tied = true;
    }
  }

  return tied ? null : winner;
}

/**
 * Every column of a header row, resolved to a field.
 *
 * ⚠ THE PRECEDENCE, AND THE ORDER IS LOAD-BEARING:
 *
 *   1. EXACT alias (`LEAD_COLUMNS`)
 *   2. SAVED OVERRIDE (what an admin answered last time)
 *   3. KEYWORD suggestion
 *   4. nothing — shown as "Don't import"
 *
 * The alias stays FIRST, ahead of a stored answer, and that is not an arbitrary
 * tie-break. Three things run on the alias resolution and only on it —
 * `identifiesLeadSheet()` picks the TAB, `findLeadHeader()` picks the ROW, and
 * `REQUIRED_COLUMNS` decides whether the file can be imported at all. If a
 * stored row could outrank them, a stale override on "source" would make a
 * perfectly good export unidentifiable and the admin would read "couldn't find
 * the leads sheet in that file" with nothing on screen to say why. An override
 * for a heading an alias already claims is refused when it is SAVED
 * (`lead-header-actions.ts`), so this precedence and that refusal are two
 * statements of one rule.
 *
 * ⚠ AN OVERRIDE OF `null` IS AN ANSWER, NOT A MISS. It means an admin looked at
 * this heading and said "do not import it", so the column resolves to nothing
 * with `source: "override"` — and the screen can therefore stop flagging it,
 * which is the difference between memory and a panel somebody learns to click
 * past. A heading with NO row at all is a different thing and still falls
 * through to the keyword layer.
 *
 * ⚠ FIRST-WINS PER FIELD, ACROSS ALL THREE SOURCES. A sheet carrying both "SOU"
 * and "Source" must import the leftmost rather than refusing — 0078's rule,
 * pinned by `lead-parse.test.ts` — so a column whose field is already taken
 * resolves to null and records WHICH column took it. Nothing is silently
 * dropped: the loser is a row on the confirm screen that can say why.
 *
 * A blank heading cell is skipped entirely. It is the spanned half of a merged
 * heading or trailing emptiness, not a column anybody is mapping, and putting
 * an unnameable row in the table would be noise over a file that imports
 * perfectly.
 */
export function resolveLeadColumns(
  headerRow: readonly string[],
  overrides: LeadHeaderOverrides = new Map(),
): ResolvedColumn[] {
  const resolved: ResolvedColumn[] = [];
  const takenBy = new Map<LeadField, number>();

  headerRow.forEach((raw, index) => {
    const rawHeader = (raw ?? "").trim();
    if (rawHeader === "") return;

    const normalisedHeader = normaliseHeader(raw);
    if (normalisedHeader === "") return;

    const exact = (LEAD_COLUMNS as Record<string, LeadField>)[normalisedHeader];

    let field: LeadField | null = null;
    let source: HeaderMatchSource = "none";

    if (exact) {
      field = exact;
      source = "exact";
    } else if (overrides.has(normalisedHeader)) {
      field = overrides.get(normalisedHeader) ?? null;
      source = "override";
    } else {
      const suggested = suggestLeadField(normalisedHeader);
      if (suggested) {
        field = suggested;
        source = "keyword";
      }
    }

    let clashesWith: number | null = null;
    if (field !== null) {
      const already = takenBy.get(field);
      if (already !== undefined) {
        clashesWith = already;
        field = null;
        source = "none";
      } else {
        takenBy.set(field, index);
      }
    }

    resolved.push({ index, rawHeader, normalisedHeader, field, source, clashesWith });
  });

  return resolved;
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
 * 1,500 of them is 928 KB. That is 7% under the 1 MB Server Action body limit,
 * which is to say it is the SAME BUG with a higher threshold: it would work on
 * the client's current sparse export and fail the first time somebody sent a
 * file whose columns were all filled in. `lead-parse.test.ts` measures exactly
 * that and is what caught it.
 *
 * So the slicer packs to a measured byte budget and the row count below is only
 * a backstop. 500 KB leaves a 2x margin for everything else in the body — the
 * action id, the RSC envelope, the batch uuid — and the margin is the point:
 * the failure this replaces was an HTTP 500 that renders as a dead button, so
 * being well clear of the limit is worth a few more round trips. At 500 KB a
 * 100,000-row file is roughly a hundred requests either way, dense or sparse.
 */
export const UPLOAD_CHUNK_BYTES = 500_000;

/**
 * How many rows go up in one request, at most.
 *
 * The backstop on `UPLOAD_CHUNK_BYTES` rather than the control: with the
 * client's current export — where Programs, Admission Status and all eight
 * Format columns arrive empty — a row is nearer 250 bytes, so the byte budget
 * alone would put 2,000 of them in a slice and there is no reason to go that
 * far. It also bounds the number of ROWS one `lead_upload_append()` has to
 * validate, which is work done per request rather than per byte.
 *
 * ⚠ `appendLeadUpload()` CAPS A SLICE AT THIS SAME CONSTANT, so the browser's
 * slicing and the server's bound are one number. Two would drift: a server
 * bound below it refuses every upload past the first slice, and one above it
 * lets a forged caller reintroduce the body-limit failure.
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
 * always carries at least one row even if that row alone exceeds the budget —
 * it cannot, since a row is capped at 19 × `MAX_CELL_LENGTH` ≈ 9.5 KB, but a
 * loop that could emit an empty slice would never terminate, and "cannot
 * happen" is not a reason to write one that would.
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

export function sliceLeadRows(
  rows: readonly LeadRow[],
  budget = UPLOAD_CHUNK_BYTES,
  maxRows = UPLOAD_CHUNK_ROWS,
): LeadRow[][] {
  const slices: LeadRow[][] = [];
  let current: LeadRow[] = [];
  let bytes = 0;

  for (const row of rows) {
    // +1 for the comma that joins it to the one before, which is the only part
    // of the array's own syntax that scales with the row count.
    const size = encoder.encode(JSON.stringify(row)).length + 1;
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

/** One slice of a staged upload, as `appendLeadUpload()` validates it. */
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
       * EVERY column in the file, in file order, with what it resolved to.
       *
       * ⚠ THIS IS THE "NOTHING IMPORTS INVISIBLY" GUARANTEE, and it is a
       * different question from `unrecognisedHeadings` above rather than a
       * replacement for it. That field answers "which headings matched no ALIAS"
       * and is what decides which rows the confirm screen highlights. This one
       * answers "where is every column going", including the ones that
       * matched perfectly — so the screen can show the whole file and an
       * unmapped column is a visible row reading "Don't import" rather than an
       * absence nobody can see.
       *
       * Read off the SAME header row the fields were taken from, so it cannot
       * describe a different line than the one that was parsed — the rule
       * `unrecognisedHeadings` already follows and for the same reason.
       */
      columns: ResolvedColumn[];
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
    }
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
export function parseLeadSheet(
  grid: readonly (readonly string[])[],
  /**
   * What an admin has already taught us about headings we do not recognise by
   * name, keyed as `normaliseHeader()` produces them. Read at confirm time from
   * `public.lead_header_overrides` (migration 0096).
   *
   * Defaulted, so every existing caller — the upload form and three test files
   * — keeps working unchanged, and so a database that has not had 0096 applied
   * yet simply resolves by alias and keyword as it would have done anyway.
   */
  overrides: LeadHeaderOverrides = new Map(),
  /**
   * The mapping the ADMIN CONFIRMED, column index to field, used to build the
   * rows.
   *
   * ⚠ ABSENT MEANS "ONLY WHAT RESOLVED BY ITSELF", AND THAT IS THE WHOLE
   * SUGGESTION/AUTO-APPLY DISTINCTION. On the first parse there is no confirmed
   * mapping, so the rows are built from the EXACT aliases and the SAVED
   * OVERRIDES alone — both of which are facts somebody has already established.
   * A keyword match is a guess, and a guess does not reach a row until it has
   * been shown on the confirm screen and left or changed. The form then calls
   * this again with the admin's final map, and THAT is what Replace uploads.
   *
   * `null` in the map means "do not import this column", which is how the
   * screen's "Don't import" travels back in.
   */
  plan?: ReadonlyMap<number, LeadField | null>,
): SheetParse {
  const header = findLeadHeader(grid);

  if (!header) {
    return {
      ok: false,
      error:
        `That file's column headings could not be recognised. The leads sheet needs a header row with ${CLIENT_HEADINGS.name} and ${CLIENT_HEADINGS.source_name} on it.`,
    };
  }

  /*
   * ⚠ `aliasColumns` IS THE EXACT-ALIAS RESOLUTION AND NOTHING ELSE, and the
   * two checks below must keep running on it rather than on the fuller
   * resolution further down. `findLeadHeader()` chose this row — and
   * `readSheetGrid()` chose this SHEET — by asking `LEAD_COLUMNS` alone, so
   * answering "can this file be imported?" from a map that an override or a
   * keyword guess had contributed to would mean the sheet was chosen on one
   * rule and judged on another. That is how a reader ends up importing the row
   * below the one it matched.
   */
  const { index: headerIndex, columns: aliasColumns } = header;

  const present = new Set(aliasColumns.values());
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
    if ((LEAD_COLUMNS as Record<string, LeadField>)[key]) return;
    // One mention per distinct heading, so a sheet with six blank-but-styled
    // "Unnamed: 7"-style columns does not print six lines of the same thing.
    if (seenHeading.has(key)) return;
    seenHeading.add(key);
    unrecognised.push(text);
  });

  /*
   * ⚠ EVERY COLUMN, RESOLVED — the confirm screen's whole input. Built off the
   * SAME header row as the sweep above, so the two cannot describe different
   * lines.
   */
  const resolvedColumns = resolveLeadColumns(grid[headerIndex] ?? [], overrides);

  /*
   * ⚠ WHAT THE ROWS ARE ACTUALLY BUILT FROM, and the branch is the
   * suggestion/auto-apply line this whole feature turns on.
   *
   * With a confirmed `plan` — the form calls back with one once the admin has
   * seen the mapping table — the rows are built from exactly what is on that
   * screen, a "Don't import" (null) included. Without one, only the columns
   * that resolved BY THEMSELVES contribute: an exact alias, or an override an
   * admin wrote down on a previous upload. A `keyword` column is deliberately
   * left out of the first pass, because a guess that silently populated a
   * column would be the very failure mode this replaces, just pointing the
   * other way.
   */
  const fieldByColumn = new Map<number, LeadField>();
  if (plan) {
    for (const [column, field] of plan) {
      if (field !== null) fieldByColumn.set(column, field);
    }
  } else {
    for (const column of resolvedColumns) {
      if (column.field !== null && column.source !== "keyword") {
        fieldByColumn.set(column.index, column.field);
      }
    }
  }

  const rows: LeadRow[] = [];
  const sources = new Set<string>();
  let skipped = 0;
  /*
   * ⚠ KEYED ON THE PARSED ROW, NOT ON THE SPREADSHEET CELLS. Two rows that
   * differ only in trailing whitespace, or in a leading backtick, ARE the same
   * lead once `cell` has normalised them — and it is the normalised form that
   * reaches the database, so that is the form a duplicate has to be judged in.
   * `JSON.stringify` over an object built from `fieldByColumn` in map order
   * gives the same key ordering for every row of one file, which is what makes
   * the comparison sound; it is not a cross-file identity and is never stored.
   * (It is therefore not stable across a RE-MAP either — change a column's
   * field and the count is recomputed from the new shape, which is correct: two
   * rows identical under one mapping need not be identical under another.)
   */
  const seenRow = new Set<string>();
  let duplicates = 0;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const raw = grid[index];
    const values: Record<string, unknown> = {};
    for (const [column, field] of fieldByColumn) values[field] = raw[column] ?? "";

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

    // Counted and then KEPT — see `duplicates` on `SheetParse`.
    const fingerprint = JSON.stringify(row);
    if (seenRow.has(fingerprint)) duplicates += 1;
    else seenRow.add(fingerprint);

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
    columns: resolvedColumns,
    duplicates,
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
