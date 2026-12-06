import { z } from "zod";

/**
 * What a rep may type into a student lead, checked identically in the browser
 * and on the server.
 *
 * ⚠ A FACTORY, AND IT HAS TO BE — `makeVisitSchema()`'s rule (visit.ts:372-397)
 * applied to this module's vocabulary. The statuses, sub-statuses and
 * programmes live in `public.lead_statuses`, `public.lead_sub_statuses` and
 * `public.programs` (0087), which an admin extends from Settings — so a schema
 * holding a hard-coded list would refuse the very status the database just
 * accepted, and would go on refusing it until somebody shipped a deploy.
 *
 * Three of the rules below need the catalogue rather than a shape:
 *   * which statuses, sub-statuses and programmes exist at all;
 *   * whether the chosen sub-status BELONGS to the chosen status;
 *   * whether the chosen status is OPEN, and therefore owes a follow-up date.
 *
 * Built once per request on the server from the loaded catalogue, and once in
 * the browser from the same list handed down as props, so both ends judge one
 * submission by one set of rules. That is the arrangement `feedback.ts` and
 * `visit.ts` already use.
 *
 * ⚠ NOTHING HERE IS "server-only" AND NOTHING IS "use server". The form imports
 * it directly; `student-lead-actions.ts` is where the actions live, and a
 * `"use server"` module may export nothing but async functions
 * (`use-server-exports.test.ts`).
 */

/* ------------------------------------------------------------------ */
/* The catalogue a schema is built against                             */
/* ------------------------------------------------------------------ */

/**
 * The three lists, narrowed to what a RULE needs.
 *
 * Deliberately NOT `LeadStatusAdminRow` from `student-lead-config.ts`: that
 * shape carries `tone`, `isGlobal`, `campusIds`, `sortOrder` and
 * `subStatusCount`, none of which decides whether a submission is valid, and
 * handing all of it to a client component would ship an admin's view of the
 * vocabulary to a rep's browser. `category` is here because it is the one
 * field a rule reads.
 */
export interface StudentLeadStatusOption {
  id: string;
  name: string;
  category: "open" | "closed";
}

export interface StudentLeadSubStatusOption {
  id: string;
  statusId: string;
  name: string;
}

export interface StudentLeadProgramOption {
  id: string;
  name: string;
}

export interface StudentLeadCatalogue {
  statuses: readonly StudentLeadStatusOption[];
  subStatuses: readonly StudentLeadSubStatusOption[];
  programs: readonly StudentLeadProgramOption[];
}

export const EMPTY_STUDENT_LEAD_CATALOGUE: StudentLeadCatalogue = {
  statuses: [],
  subStatuses: [],
  programs: [],
};

/* ------------------------------------------------------------------ */
/* The questions a screen and a schema both ask                        */
/* ------------------------------------------------------------------ */

/**
 * Does this status leave the lead open?
 *
 * ⚠ THE ONLY PLACE THE APP ANSWERS IT, and it asks the CATALOGUE rather than
 * holding a list — the same arrangement `followUpRequired()` has with
 * `enforce_follow_up_when_open()`. The database's half is
 * `enforce_student_follow_up_when_open()` (FO048, migration 0088), which reads
 * `lead_statuses.category`; this reads the same column through the loaded
 * catalogue. Neither side keeps its own copy, so an admin adding an open status
 * gets the rule on both ends for free.
 *
 * Unknown id returns false, which is the fail-OPEN direction for a DATE and
 * the right one: a status the catalogue has never heard of is refused by
 * `status_id` above long before this is consulted, and reporting "a follow-up
 * date is needed" for a status that does not exist would name the wrong field.
 */
export function studentStatusIsOpen(
  catalogue: StudentLeadCatalogue,
  statusId: string | null,
): boolean {
  if (!statusId) return false;
  return (
    catalogue.statuses.find((row) => row.id === statusId)?.category === "open"
  );
}

/** The chosen status's name, for a message that says which one. */
export function studentStatusName(
  catalogue: StudentLeadCatalogue,
  statusId: string | null,
): string | null {
  if (!statusId) return null;
  return catalogue.statuses.find((row) => row.id === statusId)?.name ?? null;
}

/**
 * The sub-statuses of one status.
 *
 * The dependent picker's filter, run over the PRELOADED set —
 * `DynamicStatusFields`' pattern (dynamic-status-fields.tsx:28-30). A round
 * trip per selection would make the control feel broken on a phone, and the
 * whole catalogue is a few dozen rows the page already holds.
 */
export function subStatusesForStatus(
  catalogue: StudentLeadCatalogue,
  statusId: string | null,
): StudentLeadSubStatusOption[] {
  if (!statusId) return [];
  return catalogue.subStatuses.filter((row) => row.statusId === statusId);
}

/* ------------------------------------------------------------------ */
/* The schema                                                          */
/* ------------------------------------------------------------------ */

/** 0088's `student_leads_mobile_valid`, character for character. */
const MOBILE = /^[0-9]{10}$/;
/** 0088's `student_leads_email_valid`, deliberately loose for its reason. */
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * "" from an untouched control means ABSENT, not invalid.
 *
 * Every optional text field on this form posts an empty string when a rep has
 * not filled it in, and a `.optional()` would not see one — so each is
 * normalised to null first and validated only when something is actually
 * there. "Optional means may be absent, never may be wrong" is the rule
 * `visits_met_phone_valid` states and 0088 repeats.
 */
const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .refine((v) => v === null || v.length <= max, `${label} is too long.`);

const optionalUuid = (message: string) =>
  z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .refine(
      (v) =>
        v === null ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
      message,
    );

const optionalDate = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .refine((v) => v === null || DATE.test(v), "Choose a valid date.");

/**
 * The follow-up date rule, in one function because two schemas will eventually
 * share it and because it is the half most likely to be reimplemented wrongly.
 *
 * ⚠ THE SHAPE IS `refineStatusDrivenDates()`'s (visit.ts:402-431): the
 * requirement is driven by the chosen STATUS rather than by anything the rep
 * typed, and the message names the status so a rep knows which choice asked for
 * it. The database's backstop is FO048 — this is what tells them before the
 * trip, and what stops a tampered form posting an open status with no date.
 *
 * A CLOSED status does not merely "not require" a date — 0088's
 * `change_student_lead_status()` NULLS it, because a lead with no pending
 * follow-up must not show one as due. So a date sent alongside a closed status
 * is accepted here and discarded there, rather than being refused: a rep who
 * picks a date and then changes their mind about the status should not have to
 * clear a field that is about to be hidden.
 */
export function refineStudentFollowUpDate(
  catalogue: StudentLeadCatalogue,
  value: { status_id: string; follow_up_date: string | null },
  ctx: z.RefinementCtx,
) {
  if (studentStatusIsOpen(catalogue, value.status_id) && !value.follow_up_date) {
    const name = studentStatusName(catalogue, value.status_id);
    ctx.addIssue({
      code: "custom",
      path: ["follow_up_date"],
      message: name
        ? `“${name}” leaves this lead open, so a follow-up date is needed.`
        : "That status leaves this lead open, so a follow-up date is needed.",
    });
  }
}

export function makeStudentLeadSchema(catalogue: StudentLeadCatalogue) {
  const statusIds = new Set(catalogue.statuses.map((row) => row.id));
  const programIds = new Set(catalogue.programs.map((row) => row.id));

  return z
    .object({
      student_name: z
        .string()
        .trim()
        .min(1, "The student's name is required.")
        .max(160, "The student's name is too long.")
        // A name made only of punctuation passes a length check and is not a
        // name. `student_leads_name_present` only asks whether something is
        // there; this is the half that asks whether it is a word.
        .refine((v) => /\p{L}|\p{N}/u.test(v), "The student's name needs some letters."),

      mobile: optionalText(10, "The mobile number").refine(
        (v) => v === null || MOBILE.test(v),
        "A mobile number is ten digits.",
      ),

      email: optionalText(254, "The email address").refine(
        (v) => v === null || EMAIL.test(v),
        "That does not look like an email address.",
      ),

      /*
       * CHECKED AGAINST THE LOADED LIST, not merely for uuid shape. A
       * programme an admin has retired is absent from the catalogue, so a
       * cached page posting it is refused here with a sentence rather than
       * reaching the foreign key and coming back as 23503.
       */
      program_id: optionalUuid("Choose one of the listed programmes.").refine(
        (v) => v === null || programIds.has(v),
        "That programme is no longer available. Reload and pick another.",
      ),

      status_id: z
        .string()
        .trim()
        .min(1, "Choose the status this lead sits at.")
        .refine(
          (v) => statusIds.has(v),
          "That status is no longer available. Reload and pick another.",
        ),

      sub_status_id: optionalUuid("Choose one of the listed sub-statuses."),

      follow_up_date: optionalDate,

      remarks: optionalText(2000, "The remarks"),
    })
    .superRefine((value, ctx) => {
      /*
       * THE SUB-STATUS MUST BELONG TO THE STATUS, which is the one rule a flat
       * field check cannot express — it is about the PAIR. 0088's
       * `enforce_student_sub_status_parent()` (FO047) is the backstop; this is
       * what catches the realistic case, which is not tampering but a rep
       * changing the status with a sub-status already chosen.
       */
      if (value.sub_status_id) {
        const child = catalogue.subStatuses.find(
          (row) => row.id === value.sub_status_id,
        );
        if (!child) {
          ctx.addIssue({
            code: "custom",
            path: ["sub_status_id"],
            message: "That sub-status is no longer available. Reload and pick another.",
          });
        } else if (child.statusId !== value.status_id) {
          ctx.addIssue({
            code: "custom",
            path: ["sub_status_id"],
            message: "That sub-status belongs to a different status.",
          });
        }
      }

      refineStudentFollowUpDate(catalogue, value, ctx);
    });
}

export type StudentLeadInput = z.infer<ReturnType<typeof makeStudentLeadSchema>>;

/**
 * The seeded-empty catalogue, for callers that genuinely have none.
 *
 * TESTS, AND NOTHING ELSE — `visitSchema`'s note, for its reason. A server
 * action MUST build its schema from the loaded catalogue; this one refuses
 * every status there is, which is correct for a catalogue with no rows and
 * useless anywhere else.
 */
export const emptyStudentLeadSchema = makeStudentLeadSchema(
  EMPTY_STUDENT_LEAD_CATALOGUE,
);

/* ------------------------------------------------------------------ */
/* The status-change form, which asks less                             */
/* ------------------------------------------------------------------ */

/**
 * Changing a status from the dashboard or the lead page.
 *
 * A SEPARATE SCHEMA RATHER THAN A PARTIAL OF THE ABOVE, for the reason
 * `statusCampusSchema` is separate from `statusSchema`: these are the only
 * fields moving, and resending the name, the mobile and the programme would
 * risk overwriting one with a stale client-side value. It is the exact shape
 * `change_student_lead_status()` takes.
 */
export function makeStudentStatusChangeSchema(catalogue: StudentLeadCatalogue) {
  const statusIds = new Set(catalogue.statuses.map((row) => row.id));

  return z
    .object({
      lead_id: z.uuid("That lead could not be identified."),
      status_id: z
        .string()
        .trim()
        .min(1, "Choose the status this lead sits at.")
        .refine(
          (v) => statusIds.has(v),
          "That status is no longer available. Reload and pick another.",
        ),
      sub_status_id: optionalUuid("Choose one of the listed sub-statuses."),
      follow_up_date: optionalDate,
      remarks: optionalText(2000, "The remarks"),
    })
    .superRefine((value, ctx) => {
      if (value.sub_status_id) {
        const child = catalogue.subStatuses.find(
          (row) => row.id === value.sub_status_id,
        );
        if (!child || child.statusId !== value.status_id) {
          ctx.addIssue({
            code: "custom",
            path: ["sub_status_id"],
            message: "That sub-status belongs to a different status.",
          });
        }
      }
      refineStudentFollowUpDate(catalogue, value, ctx);
    });
}
