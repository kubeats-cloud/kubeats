"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser, isAdmin, isRep } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logError, toFriendlyMessage } from "@/lib/errors";
import type { AdminState } from "@/lib/admin-form-state";
import { MAX_UPLOAD_ROWS } from "@/lib/validation/lead";
import type { StudentImportPayloadRow } from "@/lib/validation/student-lead-import";

/**
 * The bulk import's one write.
 *
 * ⚠ ONLY `export async function` IN THIS FILE — `use-server-exports.test.ts`
 * is what fails rather than explains. The schemas, the parser and the two
 * workbook builders live in `validation/student-lead-import.ts` and
 * `student-lead-import-files.ts`, which the upload form imports directly.
 *
 * ⚠ THE TRANSPORT IS `replaceLeads()`'s, RULE FOR RULE (lead-actions.ts:14-72),
 * and each of the four matters here for the same reason it does there:
 *
 *   NO SERVICE-ROLE CLIENT. The signed-in rep's own client, so
 *   `bulk_insert_student_leads()` runs SECURITY INVOKER as them and every
 *   policy in 0088 section 6 still applies inside it. A service-role call
 *   would bypass all of it to save nothing — a rep is already allowed to
 *   create their own leads.
 *
 *   ROWS GO UP AS JSON, NOT AS A FILE. The .xlsx is parsed in the browser and
 *   never uploaded, never stored, never reaches a bucket: there is no raw file
 *   to protect, retain or flush. It also sidesteps the 1 MB default Server
 *   Action body limit that a 1-2 MB spreadsheet would exceed, because by the
 *   time it is posted each row is eight short strings.
 *
 *   RE-VALIDATED HERE even though the same rules ran in the browser, for the
 *   reason `createMaterial()` re-checks a file's type and size: a form can be
 *   forged, and this one is a JSON body that never went near a form. The RPC
 *   is the third look and the one that cannot be skipped — it resolves every
 *   name against the ACTIVE catalogues under this caller's own session, so a
 *   browser that claimed a status exists gets the row refused.
 *
 *   `MAX_UPLOAD_ROWS` IS REUSED, not re-declared. A second cap would be a
 *   second number to keep in step, and the reason for the first one — the
 *   payload arrives from a browser and nothing else bounds it — is identical.
 *
 * ⚠ AND IT IS A PLAIN ASYNC FUNCTION, NOT A `useActionState` FORM, which is
 * the one shape detail copied deliberately. The payload is an array of
 * objects; putting it through FormData would mean serialising it into a hidden
 * field and parsing it back out. `replaceLeads()` made the same call.
 */

/** Admin screens and this one share a state shape. */
const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * The payload's shape, checked before it reaches the RPC.
 *
 * ⚠ DELIBERATELY LOOSE ON MEANING, STRICT ON SHAPE. It does NOT re-check that
 * a status exists or that an open one carries a date — those are questions
 * about live catalogue rows, and asking them here would mean a third copy of
 * the rule drifting from the browser's and the database's. `bulk_insert_student_leads()`
 * resolves every name itself and refuses the row with a named reason, which is
 * both authoritative and already reported per row. What this stops is a
 * malformed BODY: a nested object where a string belongs, a thousand-character
 * name, an array of the wrong thing.
 */
const importRowSchema = z.object({
  student_name: z.string().max(400),
  mobile: z.string().max(40).nullable(),
  email: z.string().max(400).nullable(),
  /*
   * ⚠ THE RAW TEXT AND THE MATCHED NAME BOTH TRAVEL, and both are checked for
   * SHAPE only. `program` is what the file said; `program_name` is the
   * catalogue spelling the browser matched it to, which the RPC re-resolves
   * against the live catalogue rather than taking on trust. Asking here
   * whether either exists would be the third copy of a rule about live rows —
   * exactly what this schema's header says it is not for.
   */
  program: z.string().max(400).nullable(),
  program_name: z.string().max(400).nullable(),
  status: z.string().max(400).nullable(),
  status_name: z.string().max(400).nullable(),
  sub_status: z.string().max(400).nullable(),
  sub_status_name: z.string().max(400).nullable(),
  follow_up_date: z.string().max(40).nullable(),
  remarks: z.string().max(4000).nullable(),
  /*
   * ⚠ A RECORD OF STRINGS, AND THE BOUNDS ARE HERE RATHER THAN ONLY IN THE
   * BROWSER. This is the one field that is open-ended by design — it holds
   * whatever columns a spreadsheet carried that we have no field for — so it
   * is also the one a forged body would use to post a megabyte. Three caps,
   * matching `validation/student-lead-import.ts`: at most 30 labels, each 80
   * characters, each value 500. `student_leads_extra_fields_shape` (0104) is
   * the floor under both, and the layer a forged request cannot reach.
   */
  extra_fields: z
    .record(z.string().max(80), z.string().max(500))
    .refine(
      (value) => Object.keys(value).length <= 30,
      "One of those rows carries too many extra columns.",
    ),
  is_duplicate: z.string().max(8),
});

const importSchema = z.object({
  rows: z
    .array(importRowSchema)
    .min(1, "There is nothing in that file to import.")
    .max(
      MAX_UPLOAD_ROWS,
      `That spreadsheet has more than ${MAX_UPLOAD_ROWS.toLocaleString("en-IN")} rows. Split it and upload in parts.`,
    ),
});

/** What the RPC counted as it went. A receipt, never a promise. */
export interface StudentImportReceipt {
  inserted: number;
  failed: number;
  duplicates: number;
  /** One per refused row, as the RPC named it. */
  errors: { row: number; student_name: string; reason: string }[];
}

export interface StudentImportState extends AdminState {
  receipt?: StudentImportReceipt;
}

/**
 * Import the rows the rep chose.
 *
 * Returns the RPC's own counts rather than the ones the browser promised
 * beforehand — the "receipt, not a promise" rule `DeleteMemberState` and
 * `replaceLeads()` both state. A rep who has just imported two hundred rows is
 * owed what actually landed, and the two can legitimately differ: a status
 * retired between the preview and the submit refuses its rows here and is
 * reported.
 */
export async function importStudentLeads(
  rows: StudentImportPayloadRow[],
): Promise<StudentImportState> {
  const user = await getCurrentUser();
  if (!user) {
    return denied("Your session has expired. Please sign in again.");
  }
  /*
   * ⚠ A REP OR AN ADMIN, AND A TEAM LEAD IS TURNED AWAY HERE AS WELL AS BY THE
   * RPC. They have a campus, so without the explicit refusal they would pass
   * the campus clause and Pass 4's per-rep report would start counting a
   * supervisor's desk work. `isRep()` and `isAdmin()` both require
   * `profileStatus === "ready"`, so an unreadable profile denies rather than
   * admits.
   */
  if (!isRep(user) && !isAdmin(user)) {
    return denied("Only a rep or an admin can import student leads.");
  }

  const parsed = importSchema.safeParse({ rows });
  if (!parsed.success) {
    return denied(
      parsed.error.issues[0]?.message ??
        "Those rows could not be read. Try the upload again.",
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("bulk_insert_student_leads", {
    p_rows: parsed.data.rows,
  });

  if (error) {
    logError("student-leads:import", error);
    // FO049 is the one a rep can actually cause: an account with no campus.
    // Mapped by CODE rather than by message, so no database text reaches a
    // screen — the rule `visit-actions.ts` states.
    if (error.code === "FO049") {
      return denied(
        "Your account has no campus, so leads cannot be filed against one. Ask an admin to set it.",
      );
    }
    // FO053 (0104): there is no status to file a lead at, which is an admin's
    // to fix and not something a rep can do anything about from this screen.
    if (error.code === "FO053") {
      return denied(
        "No lead statuses are configured for your campus, so there is nothing to file these leads at. Ask an admin to add one.",
      );
    }
    return denied(toFriendlyMessage(error, "We could not import those leads."));
  }

  const receipt = (data ?? {}) as Partial<StudentImportReceipt>;
  const inserted = receipt.inserted ?? 0;
  const failed = receipt.failed ?? 0;
  const duplicates = receipt.duplicates ?? 0;

  // Both surfaces a new lead shows up on: the list, and the dashboard's
  // Student follow-ups — an imported open-status lead owes one from the
  // moment it lands.
  revalidatePath("/student-leads");
  revalidatePath("/");

  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: [
      `${inserted.toLocaleString("en-IN")} ${inserted === 1 ? "lead" : "leads"} imported.`,
      duplicates > 0
        ? `${duplicates} of them ${duplicates === 1 ? "was" : "were"} flagged as a possible duplicate.`
        : null,
      failed > 0
        ? `${failed} ${failed === 1 ? "row" : "rows"} could not be saved — download the report below.`
        : null,
    ]
      .filter(Boolean)
      .join(" "),
    receipt: {
      inserted,
      failed,
      duplicates,
      errors: Array.isArray(receipt.errors) ? receipt.errors : [],
    },
  };
}

/**
 * The rep's existing leads, for the duplicate check — the mobile and the email,
 * and nothing else at all.
 *
 * ⚠ IT IS AN ACTION RATHER THAN A PAGE READ, because the import screen needs
 * it at the moment a file is PARSED rather than at render: a rep may sit on
 * the page, add a lead in another tab, then upload. Fetching it with the
 * parse means the check is against what exists now.
 *
 * ⚠ IT RETURNS EXACTLY WHAT IT COMPARES ON AND NOT ONE FIELD MORE. The rule is
 * "same mobile or same email", so those two cross and nothing else does — no
 * name, no remarks, no ids. Scoped entirely by `student_leads_select` (0088),
 * so a rep gets their own and a team lead their reps'.
 *
 * ⚠ THE NAME USED TO BE PART OF THE KEY AND IS NOT ANY MORE. The old rule was
 * `lower(name) + mobile`, which missed the case that actually matters: one
 * student entered twice as "Asha Mehta" and "Asha M" with one phone number.
 * A number or an address identifies a person; a name does not — which is also
 * why two students who share one are no longer flagged at all. Dropping the
 * name from the SELECT is the privacy half of the same change.
 *
 * CAPPED. A rep with tens of thousands of leads would otherwise pull all of
 * them into a browser to check fifty rows. Beyond the cap the check is
 * incomplete rather than absent — which is honest, because the duplicate
 * verdict is a WARNING a rep may override anyway, not a constraint, and the
 * import never overwrites an existing lead whichever way they decide.
 */
const DUPLICATE_CHECK_LIMIT = 5_000;

export async function listStudentLeadKeys(): Promise<
  { mobile: string | null; email: string | null }[]
> {
  const user = await getCurrentUser();
  if (!user) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("student_leads")
    .select("mobile, email")
    .order("created_at", { ascending: false })
    .limit(DUPLICATE_CHECK_LIMIT);

  if (error) {
    // A failed read makes the check incomplete, not the import impossible:
    // every row simply comes back "valid" and the rep imports as they would
    // have. Logged, and deliberately not surfaced as an error on a screen
    // whose main job still works.
    logError("student-leads:duplicate-keys", error);
    return [];
  }

  return (data ?? []).map((row) => ({
    mobile: row.mobile,
    email: row.email,
  }));
}
