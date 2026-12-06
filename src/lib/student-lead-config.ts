import { z } from "zod";

/**
 * The Student Lead module's configuration vocabulary: the shapes, the labels
 * and the zod schemas for the three catalogues migration 0087 creates.
 *
 * ⚠ A PLAIN MODULE, AND IT HAS TO BE. `student-lead-admin-actions.ts` is a
 * `"use server"` file, and Next registers every RUNTIME export of one as a
 * server-function reference — so a constant or a schema exported from there
 * does not arrive at a client component as itself, it arrives as a callable
 * reference. `tests/unit/use-server-exports.test.ts` records what that cost the
 * last two times (every authenticated page, past the segment error boundary,
 * with `/api/health` still answering `{"ok":true}`), which is why the rule is a
 * failing test rather than a comment. Types, constants and schemas live here;
 * only async functions live there.
 *
 * It is ALSO why this file is importable by the panels: the browser needs the
 * same schemas the actions use, so the two ends judge one submission by one set
 * of rules. That is the arrangement `validation/admin.ts` already has with
 * `admin-actions.ts`, and this is deliberately its twin rather than an addition
 * to it — the student-lead vocabulary shares no column with the visit
 * vocabulary, and folding it into that file would put two unrelated modules'
 * rules in one place for the sake of saving a file.
 *
 * NOTHING HERE IS "server-only". Every export is a value a client component is
 * entitled to, which is the whole point.
 */

/* ------------------------------------------------------------------ */
/* Row shapes                                                          */
/* ------------------------------------------------------------------ */

/**
 * One programme, as the admin panel reads it.
 *
 * `campusIds` is resolved from `program_campuses`; the NAMES deliberately are
 * not, for the reason `StatusAdminRow` gives — the panel already receives the
 * campus list for its own picker, and resolving a label twice from an id it was
 * already given is the same fact kept in two places.
 */
export interface ProgramAdminRow {
  id: string;
  name: string;
  isActive: boolean;
  isGlobal: boolean;
  sortOrder: number | null;
  campusIds: string[];
}

/** One lead status, including the two flags Pass 4's report counts off. */
export interface LeadStatusAdminRow {
  id: string;
  name: string;
  category: LeadStatusCategory;
  isActive: boolean;
  isGlobal: boolean;
  sortOrder: number;
  tone: LeadStatusTone;
  isAdmissionConfirmed: boolean;
  isInterested: boolean;
  campusIds: string[];
  /** How many sub-statuses hang off it, retired ones included. */
  subStatusCount: number;
}

/** One sub-status, which belongs to exactly one parent and has no campus. */
export interface LeadSubStatusAdminRow {
  id: string;
  statusId: string;
  name: string;
  isActive: boolean;
  sortOrder: number | null;
}

/* ------------------------------------------------------------------ */
/* Vocabularies                                                        */
/* ------------------------------------------------------------------ */

/**
 * The same two-value question `institute_statuses.category` has asked since
 * 0010, mirrored here against `lead_statuses_category_valid`.
 *
 * ⚠ NOT REUSED FROM `validation/institute.ts`'s `STATUS_CATEGORIES`, and that
 * is a decision rather than an oversight. The two lists happen to hold the same
 * two strings today, and they are checked by two different CHECK constraints on
 * two tables that are free to diverge: a lead status is about one person's
 * enquiry, an institute status is about a school's pipeline, and the day one of
 * them grows a third category the other must not silently grow it too. The
 * repo's own precedent cuts both ways here — `callStatusSchema` is an ALIAS of
 * `statusSchema` because `call_statuses` was created column-for-column from
 * `institute_statuses` and 0070's whole point is that they stay
 * shape-identical. These two were not, and 0087 is where they part.
 */
export const LEAD_STATUS_CATEGORIES = ["open", "closed"] as const;
export type LeadStatusCategory = (typeof LEAD_STATUS_CATEGORIES)[number];

/** What a person is told each category means. */
export const LEAD_CATEGORY_LABELS: Record<LeadStatusCategory, string> = {
  open: "Open (still in play)",
  closed: "Closed (nothing further owed)",
};

/** Mirrors `lead_statuses_tone_valid`, and the four the palette actually has. */
export const LEAD_STATUS_TONES = [
  "success",
  "warning",
  "danger",
  "neutral",
] as const;
export type LeadStatusTone = (typeof LEAD_STATUS_TONES)[number];

/** What each colour is for, in the words the palette uses elsewhere. */
export const LEAD_TONE_LABELS: Record<LeadStatusTone, string> = {
  success: "Green: won or confirmed",
  warning: "Amber: in progress",
  danger: "Red: waiting on someone else",
  neutral: "Slate: no further action",
};

/**
 * The default colour, and the one place it is written.
 *
 * `lead_statuses.tone` is NOT NULL DEFAULT 'neutral' in 0087, so this is the
 * app's copy of that default rather than a second opinion — the add form mounts
 * on it, which is what keeps a new status from rendering as a Badge with no
 * colour at all. Category is deliberately NOT given one; see `leadStatusSchema`.
 */
export const LEAD_TONE_DEFAULT: LeadStatusTone = "neutral";

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

/**
 * The one definition of "is this a usable name" for this module, matching
 * `nameLooksValid()` in `validation/admin.ts` and the three
 * `*_name_present` / `*_name_length` CHECKs in 0087.
 *
 * 120 rather than admin.ts's 80, because that is what 0087's CHECK allows and a
 * schema that refused at 80 would refuse a name the database would take.
 */
export const LEAD_NAME_MAX = 120;

export function leadNameLooksValid(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= LEAD_NAME_MAX &&
    /\p{L}|\p{N}/u.test(trimmed)
  );
}

const leadName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(LEAD_NAME_MAX, `${label} is too long.`)
    // A name made only of punctuation passes a length check but is not a name.
    // `*_name_present` only checks that something is there; this is the half
    // that asks whether it is a word.
    .refine(leadNameLooksValid, `${label} needs some letters.`);

/** A programme is a name and a campus scope, and nothing else. */
export const programSchema = z.object({
  name: leadName("The programme name"),
});

/** Retiring, restoring and renaming all target one existing row, by id. */
export const programUpdateSchema = z.object({
  id: z.uuid("That programme could not be identified."),
});

export const programRenameSchema = z.object({
  id: z.uuid("That programme could not be identified."),
  renameTo: leadName("The new name"),
});

/**
 * A lead status an admin adds.
 *
 * `category` HAS NO DEFAULT and is required, for exactly the reason
 * `statusSchema` refuses to default `institute_statuses.category`: it decides
 * whether a lead keeps owing a follow-up. Pass 2's automation reads it to open
 * or close one, so pre-setting it to "open" would silently decide that every
 * status an admin adds keeps chasing somebody.
 *
 * `tone` DOES default, to 'neutral', matching 0087's column default — a colour
 * is a presentation choice with a safe answer, and a Badge with no variant is
 * worse than a slate one.
 *
 * THE TWO FLAGS DEFAULT TO FALSE, which is the only safe direction. A status
 * that wrongly carries `is_admission_confirmed` would be refused outright by
 * `lead_statuses_one_admission_confirmed` (good, loud); one that wrongly
 * carries `is_interested` would quietly inflate Pass 4's Interested count with
 * nothing on screen to say so. Off unless asked for.
 */
export const leadStatusSchema = z.object({
  name: leadName("The status name"),
  category: z.enum(LEAD_STATUS_CATEGORIES, {
    message: "Say whether this leaves the lead open or closed.",
  }),
  tone: z.enum(LEAD_STATUS_TONES, { message: "Choose a colour for the badge." }),
  is_admission_confirmed: z.boolean(),
  is_interested: z.boolean(),
});

export const leadStatusUpdateSchema = z.object({
  id: z.uuid("That status could not be identified."),
});

export const leadStatusRenameSchema = z.object({
  id: z.uuid("That status could not be identified."),
  renameTo: leadName("The new name"),
});

/**
 * Changing just the flags on an existing status.
 *
 * Separate from `leadStatusSchema` for the reason `statusCampusSchema` is
 * separate from `statusSchema`: these are the only fields being changed, and
 * resending name, category and tone would risk overwriting one with a stale
 * client-side value.
 */
export const leadStatusFlagsSchema = z.object({
  id: z.uuid("That status could not be identified."),
  is_admission_confirmed: z.boolean(),
  is_interested: z.boolean(),
});

/** A sub-status is a name under one parent. No campus; see 0087's header. */
export const leadSubStatusSchema = z.object({
  status_id: z.uuid("Choose which status this sits under."),
  name: leadName("The sub-status name"),
});

export const leadSubStatusUpdateSchema = z.object({
  id: z.uuid("That sub-status could not be identified."),
});

export const leadSubStatusRenameSchema = z.object({
  id: z.uuid("That sub-status could not be identified."),
  renameTo: leadName("The new name"),
});

/**
 * The campus scope, for both catalogues.
 *
 * AN ALIAS-SHAPED COPY OF `purposeCampusSchema`, and written out rather than
 * imported for one reason: importing it would make this module depend on
 * `validation/admin.ts`, which imports `validation/visit.ts` for
 * `ACTIVITY_KEYS` — so every panel in this module would pull the whole visit
 * activity vocabulary into its bundle to validate a list of uuids. The rule is
 * four lines and both RPCs state it in SQL anyway with the same sentence.
 */
export const leadCampusScopeSchema = z
  .object({
    is_global: z.boolean(),
    campus_ids: z.array(z.uuid("A selected campus could not be identified.")),
  })
  .superRefine((value, ctx) => {
    if (!value.is_global && value.campus_ids.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["campus_ids"],
        // Word for word what both RPCs raise, so the two ends cannot phrase one
        // refusal two ways.
        message: "Choose at least one campus, or choose All campuses.",
      });
    }
  });

/* ------------------------------------------------------------------ */
/* Derived questions the panels and the report both ask                */
/* ------------------------------------------------------------------ */

/**
 * Is there an ACTIVE status that marks a confirmed admission?
 *
 * The other half of `lead_statuses_one_admission_confirmed`, which guarantees
 * at most one and can say nothing about none — see 0087's header. Retiring the
 * flagged status is the realistic way to reach zero, and the consequence is
 * Pass 4's Confirmed-admissions count and conversion rate reading a flat zero
 * for ever with nothing on screen to explain it. So the panel warns, and this
 * is the one place the question is asked.
 *
 * ACTIVE, not merely present: a retired status is not offered to anybody, so a
 * lead can never reach it, so the metric is just as dead as if the flag had
 * never been set.
 */
export function hasActiveAdmissionStatus(
  statuses: readonly Pick<
    LeadStatusAdminRow,
    "isActive" | "isAdmissionConfirmed"
  >[],
): boolean {
  return statuses.some((row) => row.isActive && row.isAdmissionConfirmed);
}

/**
 * The sub-statuses of one parent, for the dependent picker.
 *
 * Filtered from the PRELOADED set rather than re-queried, which is
 * `DynamicStatusFields`' pattern (it filters `fields` by the chosen status) and
 * the right one here for the same reason: the whole catalogue is a few dozen
 * rows an admin is already looking at, and a round trip per selection would
 * make the picker feel broken on a phone.
 *
 * RETIRED ONES INCLUDED. This is the admin's own management list, and a retired
 * sub-status has to be visible or there is no way to restore it — the same
 * reason `listStatusRows()` is not `listStatusCatalogue()`.
 */
export function subStatusesOf(
  subStatuses: readonly LeadSubStatusAdminRow[],
  statusId: string | null,
): LeadSubStatusAdminRow[] {
  if (!statusId) return [];
  return subStatuses.filter((row) => row.statusId === statusId);
}

/**
 * How a catalogue row is ordered on screen, and in one place because three
 * reads and three panels have to agree.
 *
 * `sort_order` first with nulls last, then the name — which is the order 0087's
 * indexes are built for and the reason `programs.sort_order` is nullable: an
 * admin who has never ordered the list gets alphabetical rather than insertion
 * order dressed up as a decision.
 */
export function bySortOrderThenName<
  T extends { sortOrder: number | null; name: string },
>(a: T, b: T): number {
  const left = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const right = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
  if (left !== right) return left - right;
  return a.name.localeCompare(b.name);
}
