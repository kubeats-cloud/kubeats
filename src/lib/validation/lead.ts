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

/** Our column name -> the client's, for an error message a person can act on. */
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
};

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

/**
 * Turns the grid `readSheetGrid()` returns into rows this module's schema
 * accepts.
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
  const headerLimit = Math.min(grid.length, 20);
  let headerIndex = -1;
  let columns: Map<number, LeadField> = new Map();

  for (let index = 0; index < headerLimit; index += 1) {
    const found = new Map<number, LeadField>();
    grid[index].forEach((raw, column) => {
      const field = (LEAD_COLUMNS as Record<string, LeadField>)[
        normaliseHeader(raw)
      ];
      // First wins: a file with the same heading twice (a merged cell leaves a
      // copy behind) must not have the second, usually empty, column override
      // the first.
      if (field && ![...found.values()].includes(field)) found.set(column, field);
    });
    if (found.size > 0) {
      headerIndex = index;
      columns = found;
      break;
    }
  }

  if (headerIndex === -1) {
    return {
      ok: false,
      error:
        "That file's column headings could not be recognised. The first sheet needs a header row with Registered Name and SOU on it.",
    };
  }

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
