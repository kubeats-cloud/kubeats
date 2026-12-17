import { describe, expect, it } from "vitest";
import {
  CLIENT_HEADINGS,
  LEAD_COLUMNS,
  LEAD_FIELDS,
  LEAD_FIELDS_STORED_ONLY,
  normaliseHeader,
  parseLeadSheet,
  resolveLeadColumns,
  suggestLeadField,
  type LeadField,
  type LeadHeaderOverrides,
} from "@/lib/validation/lead";

/**
 * The header-mismatch class of bug, closed.
 *
 * THE BUG THIS FILE EXISTS FOR. `headerColumnsIn()` resolves a heading through
 * `LEAD_COLUMNS` and skips anything it cannot place, and nothing downstream
 * misses a field that is not in `REQUIRED_COLUMNS` — so a file headed "Program"
 * rather than "Programs" imported cleanly with that column blank in every row,
 * the receipt agreed with itself, and the column was empty on the rep's list and
 * on both PDFs. 0095 made the next unknown spelling VISIBLE. This change makes
 * it FIXABLE by the admin holding the file, and REMEMBERED so they are asked
 * once rather than every month.
 *
 * ⚠ THE BATTERY IS A TEST FILE AND NOT A COMMENT, AND THAT IS THE POINT OF IT.
 * Two of the blocker rules in `FIELD_KEYWORDS` exist only because running this
 * found them: "Email Verified" claimed `verification_status` (it is a
 * field-level flag, not the lead's overall status) and "Contact Person" claimed
 * `mobile` (it names a human, not a number). Neither was predicted by reasoning
 * about the keyword sets; both were produced by asking 102 real headings. A
 * synonym list nobody runs against real spellings is a list of guesses.
 *
 * THREE PROPERTIES ARE PINNED HERE, and they are the whole design:
 *
 *   1. ADDITIVE. Every one of the 24 committed aliases still resolves by EXACT
 *      match, so the keyword layer cannot have changed what already worked.
 *   2. GUARDED. A qualified column never claims a primary field. "Alternate
 *      Mobile" is not the lead's mobile, and a rep must never be shown somebody
 *      else's number under a column header that says it is the student's.
 *   3. SUGGESTED, NEVER APPLIED. A keyword match does not reach a row until the
 *      admin has confirmed it on screen — proved against `parseLeadSheet()`
 *      itself at the foot of this file, not asserted in prose.
 */

/* ------------------------------------------------------------------ */
/* The vocabulary cannot drift from the database                       */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE OTHER HALF OF MIGRATION 0096's CHECK. `lead_header_overrides_field_valid`
 * is a hand-written list of nineteen field keys, and 0096 §4h asserts the list
 * in the constraint is complete. This asserts the two lists are the SAME list —
 * the guard 0010 put on its own duplicated vocabulary, for the same reason.
 *
 * Written out literally rather than imported, deliberately: this array IS the
 * SQL, transcribed, so a field added to `LEAD_COLUMNS` without a matching
 * migration fails here with a diff rather than at 23514 in front of an admin.
 */
const MIGRATION_0096_FIELD_KEYS = [
  "name", "email", "mobile", "state", "city", "user_id", "source_name",
  "payment_status", "candidate_id", "programs", "admission_status",
  "registration_date", "verification_status", "form_initiated",
  "application_id", "counsellor_status", "counsellor_name",
  "exam_given", "interview_given",
];

describe("the field vocabulary", () => {
  it("is the same nineteen in LEAD_COLUMNS, LEAD_FIELDS and migration 0096", () => {
    const fromColumns = [...new Set(Object.values(LEAD_COLUMNS))].sort();

    expect(fromColumns).toHaveLength(19);
    expect([...LEAD_FIELDS].sort()).toEqual(fromColumns);
    expect([...MIGRATION_0096_FIELD_KEYS].sort()).toEqual(fromColumns);
  });

  /*
   * The dropdown is built from `LEAD_FIELDS` and labelled from
   * `CLIENT_HEADINGS`, so a field with no label would render as an empty option
   * the admin could still pick.
   */
  it("gives every mapping target a label an admin can match to their file", () => {
    for (const field of LEAD_FIELDS) {
      expect(CLIENT_HEADINGS[field], field).toBeTruthy();
    }
  });

  /*
   * ⚠ STORED BUT SHOWN NOWHERE. `replace_leads()` writes both (0081) and
   * `my_leads()` returns neither, so a column mapped to one of these is kept
   * and visible in no screen. They stay OFFERED — excluding them would be the
   * only way for a file column to have nowhere legitimate to go — but they get
   * a label saying so, and no keyword rule.
   */
  it("still offers the two stored-only fields as explicit targets", () => {
    for (const field of LEAD_FIELDS_STORED_ONLY) {
      expect(LEAD_FIELDS).toContain(field);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 1. ADDITIVE — every committed alias still resolves by exact match   */
/* ------------------------------------------------------------------ */

/** The 24 headings `LEAD_COLUMNS` holds, as a spreadsheet would spell them. */
const EXACT_HEADINGS: readonly [string, LeadField][] = [
  ["Registered Name", "name"],
  ["Registered Email", "email"],
  ["Registered Mobile", "mobile"],
  ["State", "state"],
  ["City", "city"],
  ["User Id", "user_id"],
  ["SOU", "source_name"],
  ["Source", "source_name"],
  ["Source Name", "source_name"],
  ["Lead Source", "source_name"],
  ["Payment Status", "payment_status"],
  ["Candidate id", "candidate_id"],
  ["Programs", "programs"],
  ["Program", "programs"],
  ["Admission Status", "admission_status"],
  ["Registation Date", "registration_date"],
  ["Registration Date", "registration_date"],
  ["Verification Status", "verification_status"],
  ["Form Initiated", "form_initiated"],
  ["Application Id", "application_id"],
  ["Counsellor Status", "counsellor_status"],
  ["Counsellor Name", "counsellor_name"],
  ["Exam Given", "exam_given"],
  ["Interview Given", "interview_given"],
];

describe("the keyword layer is additive", () => {
  it("covers every heading in LEAD_COLUMNS and nothing more", () => {
    expect(EXACT_HEADINGS).toHaveLength(Object.keys(LEAD_COLUMNS).length);
    for (const [heading, field] of EXACT_HEADINGS) {
      expect(
        (LEAD_COLUMNS as Record<string, LeadField>)[normaliseHeader(heading)],
        heading,
      ).toBe(field);
    }
  });

  /*
   * ⚠ `source: "exact"` IS THE ASSERTION, NOT JUST THE FIELD. A keyword rule
   * that happened to produce the right answer for "Registered Mobile" would
   * pass a field-only check while having quietly taken over the resolution of a
   * heading the alias table owns — and the first heading it then got wrong
   * would be a silent mis-import. The SOURCE is what proves the layers stayed
   * in their lanes.
   */
  it("resolves all 24 by exact alias, never by keyword", () => {
    for (const [heading, field] of EXACT_HEADINGS) {
      const [column] = resolveLeadColumns([heading]);
      expect(column.field, heading).toBe(field);
      expect(column.source, heading).toBe("exact");
    }
  });

  it("keeps the normaliser's tolerances on the exact path", () => {
    const [spaced] = resolveLeadColumns(["  REGISTERED   MOBILE :"]);
    expect(spaced.field).toBe("mobile");
    expect(spaced.source).toBe("exact");
  });
});

/* ------------------------------------------------------------------ */
/* 2. The battery — 102 headings                                       */
/* ------------------------------------------------------------------ */

/**
 * Realistic Meritto and CRM export headings, with what each SHOULD resolve to.
 *
 * `null` means "no suggestion" — the column falls to the admin's dropdown and
 * shows as "Don't import" until they say otherwise. That is a PASS, not a gap:
 * for a guarded heading it is the only correct answer.
 */
const SUGGESTED: readonly [string, LeadField][] = [
  // mobile
  ["Mobile", "mobile"],
  ["Mobile No", "mobile"],
  ["Mobile Number", "mobile"],
  ["Phone", "mobile"],
  ["Phone No.", "mobile"],
  ["Contact Number", "mobile"],
  ["Contact No", "mobile"],
  ["Primary Mobile", "mobile"],
  ["Mobile/Phone", "mobile"],
  ["Phone (Primary)", "mobile"],
  // Odd casing and spacing, and "student" is not a guard word — it IS the lead.
  ["  STUDENT   MOBILE  ", "mobile"],
  // email
  ["Email", "email"],
  ["E-mail", "email"],
  ["Email Id", "email"],
  ["Email Address", "email"],
  ["Mail", "email"],
  ["Email/Mail", "email"],
  ["Student Email", "email"],
  // name
  ["Name", "name"],
  ["Student Name", "name"],
  ["Candidate Name", "name"],
  ["Full Name", "name"],
  ["Applicant Name", "name"],
  ["Name of Student", "name"],
  // programs
  ["Course", "programs"],
  ["Courses", "programs"],
  ["Programme", "programs"],
  ["Program Name", "programs"],
  ["Course Applied", "programs"],
  ["Stream", "programs"],
  ["Branch", "programs"],
  ["Specialization", "programs"],
  // the status columns
  ["Payment", "payment_status"],
  ["Payment Stage", "payment_status"],
  ["Fee Status", "payment_status"],
  ["Admission", "admission_status"],
  ["Admission Stage", "admission_status"],
  ["Exam", "exam_given"],
  ["Exam Status", "exam_given"],
  ["Interview", "interview_given"],
  ["Interview Status", "interview_given"],
  ["Interview Given?", "interview_given"],
  ["Verification", "verification_status"],
  ["Verified", "verification_status"],
  // the counsellor pair — the American spelling and the gerund
  ["Counselor Status", "counsellor_status"],
  ["Counselor Name", "counsellor_name"],
  ["Counselling Status", "counsellor_status"],
  // the compound rules
  ["Application No", "application_id"],
  ["Application Reference", "application_id"],
  ["Form Started", "form_initiated"],
  ["Application Started", "form_initiated"],
  ["Date of Registration", "registration_date"],
  ["Reg Date", "registration_date"],
  ["Created On", "registration_date"],
  ["Registered On", "registration_date"],
  ["Enquiry Date", "registration_date"],
  // source
  ["UTM Source", "source_name"],
  ["Campaign", "source_name"],
];

/**
 * The hijack cases. Each contains a primary field's own keyword and must NOT
 * claim it.
 *
 * ⚠ THIS IS THE HALF THAT PROTECTS A PERSON RATHER THAN A COLUMN. "Parent
 * Mobile" mapped to `mobile` would put a parent's number in front of a rep
 * under a heading that says it is the student's, on a field the admin may have
 * chosen to MASK — and nothing on any screen would say the number belonged to
 * somebody else.
 */
const GUARDED: readonly string[] = [
  "Alternate Mobile",
  "Alt Mobile",
  "Alternate Phone",
  "Secondary Mobile",
  "Parent Mobile",
  "Guardian Contact",
  "Father Mobile",
  "Emergency Contact",
  "Whatsapp Number",
  "Office Phone",
  "Landline",
  "Parent Email",
  "Alternate Email",
  "Counsellor Email",
  "Official Email",
  "Parent Name",
  "Father Name",
  "Guardian Name",
  "Referrer Name",
  "Agent Name",
  "School Name",
  "College Name",
  "Contact Person",
];

/** Headings that mean something we have no field for. */
const UNKNOWN: readonly string[] = [
  "Lead Score",
  "Remarks",
  "Last Activity",
  "Assigned To",
  "Sub Source",
  "Payment Mode",
  "Payment Amount",
  "Exam Date",
  "Interview Date",
  "Country Code",
  "Admission Year",
  "Email Verified",
  "Status",
  "Sub Status",
  "Counseling Remarks",
  "Contact Person Designation",
];

describe("the header battery", () => {
  /*
   * ⚠ THE COUNT IS MEANT TO FAIL WHEN THE BATTERY SHRINKS, which is the same
   * job `lead-parse.test.ts`'s "twenty-four headings" assertion does for the
   * alias table: it makes removing a case a decision somebody writes a sentence
   * about rather than a quiet deletion.
   *
   * 121, grown from the 102 the read-only investigation ran. The groups are
   * asserted individually because the TOTAL alone would let twenty guarded
   * cases be traded for twenty easy suggestions without the number moving — and
   * the guarded group is the one that protects a person rather than a column.
   */
  it("holds 121 headings, and each group keeps its own weight", () => {
    expect(EXACT_HEADINGS).toHaveLength(24);
    expect(SUGGESTED).toHaveLength(58);
    expect(GUARDED).toHaveLength(23);
    expect(UNKNOWN).toHaveLength(16);
    expect(
      EXACT_HEADINGS.length + SUGGESTED.length + GUARDED.length + UNKNOWN.length,
    ).toBe(121);
  });

  /* No heading may sit in two groups, which would make a pass meaningless. */
  it("lists every heading exactly once", () => {
    const all = [
      ...EXACT_HEADINGS.map(([h]) => normaliseHeader(h)),
      ...SUGGESTED.map(([h]) => normaliseHeader(h)),
      ...GUARDED.map(normaliseHeader),
      ...UNKNOWN.map(normaliseHeader),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it("suggests the right field for every realistic variant", () => {
    const wrong: string[] = [];
    for (const [heading, field] of SUGGESTED) {
      const got = suggestLeadField(normaliseHeader(heading));
      if (got !== field) wrong.push(`${heading} -> ${got ?? "null"} (want ${field})`);
    }
    expect(wrong).toEqual([]);
  });

  it("resolves every realistic variant through the full precedence too", () => {
    for (const [heading, field] of SUGGESTED) {
      const [column] = resolveLeadColumns([heading]);
      expect(column.field, heading).toBe(field);
      expect(column.source, heading).toBe("keyword");
    }
  });

  it("lets no qualified column claim a primary field", () => {
    const hijacked: string[] = [];
    for (const heading of GUARDED) {
      const got = suggestLeadField(normaliseHeader(heading));
      if (got !== null) hijacked.push(`${heading} -> ${got}`);
    }
    expect(hijacked).toEqual([]);
  });

  it("suggests nothing for a heading we have no field for", () => {
    const guessed: string[] = [];
    for (const heading of UNKNOWN) {
      const got = suggestLeadField(normaliseHeader(heading));
      if (got !== null) guessed.push(`${heading} -> ${got}`);
    }
    expect(guessed).toEqual([]);
  });

  /*
   * ⚠ THE TWO THE BATTERY ITSELF SURFACED, named individually so a loosened
   * blocker list fails with the story attached rather than as one of ninety-odd
   * entries in a list.
   */
  it("keeps Email Verified off both contact fields", () => {
    expect(suggestLeadField("email verified")).toBeNull();
    expect(suggestLeadField("mobile verified")).toBeNull();
  });

  it("keeps Contact Person off the mobile", () => {
    expect(suggestLeadField("contact person")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 3. Precedence                                                       */
/* ------------------------------------------------------------------ */

const overridesOf = (entries: [string, LeadField | null][]): LeadHeaderOverrides =>
  new Map(entries);

describe("precedence: exact > override > keyword > none", () => {
  /*
   * ⚠ THE ALIAS STAYS FIRST, AND THIS IS THE CASE THAT EXPLAINS WHY.
   * `identifiesLeadSheet()` picks the TAB and `findLeadHeader()` picks the ROW
   * by asking `LEAD_COLUMNS` alone. If a stored row could outrank them, a stale
   * override on "source" would make a perfectly good export unidentifiable and
   * the admin would read "couldn't find the leads sheet in that file" with
   * nothing on screen to say why.
   */
  it("lets no saved override displace an exact alias", () => {
    const [column] = resolveLeadColumns(
      ["Registered Mobile"],
      overridesOf([["registered mobile", "city"]]),
    );
    expect(column.field).toBe("mobile");
    expect(column.source).toBe("exact");
  });

  it("prefers a saved override to a keyword suggestion", () => {
    const [bare] = resolveLeadColumns(["Mobile No"]);
    expect(bare.field).toBe("mobile");
    expect(bare.source).toBe("keyword");

    const [overridden] = resolveLeadColumns(
      ["Mobile No"],
      overridesOf([["mobile no", "user_id"]]),
    );
    expect(overridden.field).toBe("user_id");
    expect(overridden.source).toBe("override");
  });

  /*
   * ⚠ A REMEMBERED "NO" IS AN ANSWER, NOT A MISS, and without this the panel
   * re-highlights "Lead Score" on every upload for ever and an admin learns to
   * click past the thing that exists to stop them.
   */
  it("remembers an ignore without re-flagging it", () => {
    const [column] = resolveLeadColumns(
      ["Lead Score"],
      overridesOf([["lead score", null]]),
    );
    expect(column.field).toBeNull();
    // `override`, NOT `none` — the screen tells those two apart.
    expect(column.source).toBe("override");
  });

  it("falls through to the keyword layer for a heading with no row at all", () => {
    const [column] = resolveLeadColumns(["Mobile No"], overridesOf([["lead score", null]]));
    expect(column.source).toBe("keyword");
  });

  /*
   * An ignore-override can also overrule a keyword suggestion: an admin who was
   * offered "Whatsapp Number -> mobile" and said no must not be asked again.
   */
  it("lets an ignore-override overrule a keyword suggestion", () => {
    const [column] = resolveLeadColumns(
      ["Mobile No"],
      overridesOf([["mobile no", null]]),
    );
    expect(column.field).toBeNull();
    expect(column.source).toBe("override");
  });

  it("reports nothing at all as source none", () => {
    const [column] = resolveLeadColumns(["Lead Score"]);
    expect(column.field).toBeNull();
    expect(column.source).toBe("none");
  });
});

/* ------------------------------------------------------------------ */
/* 4. Every column is visible, and no two take one field               */
/* ------------------------------------------------------------------ */

describe("resolveLeadColumns reports the whole file", () => {
  it("returns one entry per column, in file order, verbatim", () => {
    const columns = resolveLeadColumns([
      "Registered Name",
      "Mobile No",
      "Lead Score",
    ]);

    expect(columns.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(columns.map((c) => c.rawHeader)).toEqual([
      "Registered Name",
      "Mobile No",
      "Lead Score",
    ]);
    expect(columns.map((c) => c.normalisedHeader)).toEqual([
      "registered name",
      "mobile no",
      "lead score",
    ]);
    expect(columns.map((c) => c.source)).toEqual(["exact", "keyword", "none"]);
  });

  /*
   * A spanned merged heading is a styled EMPTY cell, which Excel and this app's
   * own writer both produce. It is not a column anybody is mapping, and putting
   * an unnameable row in the table would be noise over a file that imports
   * perfectly. The INDEX of everything after it is unaffected.
   */
  it("skips a blank heading cell without shifting the columns after it", () => {
    const columns = resolveLeadColumns(["Registered Name", "   ", "Mobile No"]);
    expect(columns).toHaveLength(2);
    expect(columns.map((c) => c.index)).toEqual([0, 2]);
  });

  /*
   * ⚠ FIRST-WINS PER FIELD IS 0078's RULE AND MUST NOT CHANGE: a sheet carrying
   * both "SOU" and "Source" imports the leftmost rather than refusing. What is
   * new is that the LOSER is reported instead of vanishing, so the screen can
   * say which column took the field.
   */
  it("gives a field to the leftmost column and names the winner to the rest", () => {
    const columns = resolveLeadColumns(["SOU", "Source", "Lead Source"]);

    expect(columns[0].field).toBe("source_name");
    expect(columns[0].clashesWith).toBeNull();

    expect(columns[1].field).toBeNull();
    expect(columns[1].source).toBe("none");
    expect(columns[1].clashesWith).toBe(0);

    expect(columns[2].field).toBeNull();
    expect(columns[2].clashesWith).toBe(0);
  });

  it("applies first-wins across sources, not only within one", () => {
    // Exact "Registered Mobile" wins; the keyword-matched "Mobile No" loses.
    const columns = resolveLeadColumns(["Registered Mobile", "Mobile No"]);
    expect(columns[0].field).toBe("mobile");
    expect(columns[1].field).toBeNull();
    expect(columns[1].clashesWith).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 5. A suggestion is NOT applied until the admin confirms it          */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE CENTRAL SAFETY PROPERTY, PROVED AGAINST `parseLeadSheet()` RATHER THAN
 * ASSERTED IN A COMMENT.
 *
 * A keyword match is a guess. If the first parse populated rows from it, a
 * wrong guess would be imported with no decision taken — which is the failure
 * mode this whole feature replaces, pointing the other way. So the first pass
 * builds rows from exact aliases and saved overrides only; the form then calls
 * back with the admin's confirmed map and THAT is what Replace uploads.
 */
const HEADER = ["Registered Name", "SOU", "Mobile No", "Lead Score"];
const ROW = ["Asha Rao", "Google Ads", "`+91-9876543210", "88"];

describe("a keyword suggestion reaches no row until it is confirmed", () => {
  it("leaves a keyword-matched column OUT of the first parse", () => {
    const result = parseLeadSheet([HEADER, ROW]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.rows[0].source_name).toBe("Google Ads");
    // Suggested, shown on screen, and deliberately NOT imported yet.
    expect(result.rows[0].mobile).toBeNull();

    const mobileColumn = result.columns.find((c) => c.index === 2);
    expect(mobileColumn?.field).toBe("mobile");
    expect(mobileColumn?.source).toBe("keyword");
  });

  it("imports it once the confirmed plan carries it", () => {
    const result = parseLeadSheet(
      [HEADER, ROW],
      new Map(),
      new Map<number, LeadField | null>([
        [0, "name"],
        [1, "source_name"],
        [2, "mobile"],
        [3, null],
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // And the backtick is still stripped — the cell pipeline is untouched.
    expect(result.rows[0].mobile).toBe("+91-9876543210");
  });

  /*
   * A SAVED override is not a guess: somebody already answered for this
   * heading, so it resolves rows on the first pass exactly as an alias does.
   * That is what makes a recurring export need no re-mapping.
   */
  it("imports a saved override on the FIRST parse, with no plan at all", () => {
    const result = parseLeadSheet(
      [HEADER, ROW],
      overridesOf([["mobile no", "mobile"]]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].mobile).toBe("+91-9876543210");
  });

  it("honours a Don't-import choice in the confirmed plan", () => {
    const result = parseLeadSheet(
      [HEADER, ROW],
      new Map(),
      new Map<number, LeadField | null>([
        [0, "name"],
        [1, "source_name"],
        [2, null],
        [3, null],
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].mobile).toBeNull();
  });

  /*
   * ⚠ THE WHOLE FILE IS ON THE CONFIRM SCREEN, including the columns that
   * resolved perfectly. `unrecognisedHeadings` answers a narrower question and
   * keeps answering it; this is what makes "nothing imports invisibly" true.
   */
  it("reports every column, mapped or not, beside the old count", () => {
    const result = parseLeadSheet([HEADER, ROW]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.columns).toHaveLength(4);
    // The old field keeps its old meaning: headings no ALIAS claimed.
    expect(result.unrecognisedHeadings).toEqual(["Mobile No", "Lead Score"]);
  });

  /*
   * A column mapped to a field whose heading is absent from the file entirely
   * is the ordinary case and must not break: `cell` is `.optional()`, so an
   * absent key is null rather than a failed parse.
   */
  it("still parses when the plan maps only some of the columns", () => {
    const result = parseLeadSheet(
      [HEADER, ROW],
      new Map(),
      new Map<number, LeadField | null>([
        [0, "name"],
        [1, "source_name"],
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].programs).toBeNull();
  });
});
