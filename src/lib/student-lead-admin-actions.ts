"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, type AdminGate } from "@/lib/admin";
import { campusIsActiveOrAll } from "@/lib/campuses";
import { logError, toFriendlyMessage } from "@/lib/errors";
import { CHECK_FIELD, CHECK_FIELDS } from "@/lib/visit-form-state";
import { fieldErrorsFrom, textOf } from "@/lib/validation/admin";
import type { AdminState } from "@/lib/admin-form-state";
import {
  leadCampusScopeSchema,
  leadStatusFlagsSchema,
  leadStatusRenameSchema,
  leadStatusSchema,
  leadStatusUpdateSchema,
  leadSubStatusRenameSchema,
  leadSubStatusSchema,
  leadSubStatusUpdateSchema,
  programRenameSchema,
  programSchema,
  programUpdateSchema,
} from "@/lib/student-lead-config";

/**
 * Every write the Lead Management Settings screen makes, and nothing a rep can.
 *
 * ⚠ ONLY `export async function` IN THIS FILE. Next registers every RUNTIME
 * export of a `"use server"` module as a server-function reference, so a
 * constant or a schema exported from here would arrive at a client component as
 * something callable rather than as itself — and `useActionState` handed one as
 * its initial state throws during render, on every page the importer reaches.
 * `tests/unit/use-server-exports.test.ts` is what fails rather than explains;
 * the types, the labels and all eleven schemas live in `student-lead-config.ts`,
 * which the panels import directly.
 *
 * Every action starts with `requireAdmin()`. That is NOT the only defence —
 * every policy and both RPCs in migration 0087 are keyed on `is_admin()`
 * underneath, and the three catalogues grant no DELETE to anybody — but it
 * means a rep who reaches one gets a sentence instead of a policy rejection,
 * and the two disagree loudly if they ever drift rather than silently opening
 * up. The same arrangement `admin-actions.ts` and `material-actions.ts` both
 * describe.
 *
 * ⚠ NO SERVICE-ROLE CLIENT ANYWHERE IN THIS FILE. `gate.supabase` is the
 * admin's own, so both scope RPCs run SECURITY INVOKER as them and every policy
 * on the junctions still applies inside. A service-role call would bypass all
 * of it to save nothing — the admin is already allowed to do this — and
 * `createMember()` (which has no other way to create an auth user) is the one
 * shape in this repo that genuinely needs the key. This is not that shape.
 *
 * ⚠ THREE PATTERNS, AND WHICH ONE EACH WRITE USES IS NOT ARBITRARY:
 *
 *   add / rename / activate   a direct `.insert()` or `.update()`, exactly as
 *                             `addStatus()` and `setStatusActive()` do. There
 *                             is no second table to keep in step, so a
 *                             function would buy nothing.
 *   campus scope              `.rpc()`, because the junction and the
 *                             `is_global` flag are two tables and must move
 *                             together or not at all — the rule CLAUDE.md
 *                             states for any write touching more than one.
 *   the two report flags      a direct `.update()` of those columns ALONE, so
 *                             re-flagging a status cannot carry a stale name,
 *                             category or colour back over the row. Same
 *                             reasoning `setStatusCampuses()` gives for not
 *                             resending the asks_* flags.
 *
 * ⚠ RENAMING IS AN ORDINARY UPDATE HERE, which is the opposite of
 * `renameStatus()`. That function attempts the update and translates a 23503,
 * because `institute_statuses.status` IS the primary key and three tables
 * reference it `on update restrict` — so renaming a used status is refused by
 * the database. 0087 gives all three catalogues a uuid primary key and makes
 * the NAME merely unique, precisely so a rename stays a rename: nothing points
 * at the text, so there is nothing to restrict and no "add the corrected one
 * and retire this" to explain. The only refusal is 23505, a duplicate name.
 */

/** Admin screens use one state shape; this is theirs. */
const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const CHECK_VIOLATION = "23514";

const CHOOSE_LISTED_CAMPUS = "Choose one of the listed campuses.";

/**
 * What an admin is told when the partial unique index refuses a second
 * admission-confirmed status.
 *
 * 23505 on `lead_statuses_one_admission_confirmed` does not mean "that name is
 * taken" — it means the flag is already somewhere else, which is a different
 * problem with a different fix. `errors.ts`'s generic wording for the code
 * would be true and useless here, so this says the actionable half, the way
 * `STATUS_IN_USE` does for 23503 in `admin-actions.ts`.
 */
const ADMISSION_FLAG_TAKEN =
  "Another status is already marked as the confirmed-admission one, and there " +
  "can only be one. Clear that flag on the other status first.";

/**
 * Which 23505 just happened — the name, or the admission flag.
 *
 * Both constraints are unique indexes on the same table, so the CODE alone
 * cannot tell them apart and the app would otherwise report "that name already
 * exists" to an admin whose name was perfectly fine. The index NAME is in
 * PostgREST's `message`/`details`, which is the one place this file reads
 * database text at all — and only to CHOOSE between two sentences it owns, never
 * to show it. No database string reaches a screen from here.
 */
function isAdmissionFlagClash(error: { message?: string; details?: string | null }): boolean {
  const haystack = `${error.message ?? ""} ${error.details ?? ""}`;
  return haystack.includes("lead_statuses_one_admission_confirmed");
}

/**
 * The scope half of an add form, checked and then applied.
 *
 * Shared by `addProgram` and `addLeadStatus` because the sequence is identical
 * and getting it wrong is silent: read the posted scope, ask the live campus
 * question the schema cannot, then call the RPC. The ORDER of the two writes is
 * the caller's decision and differs between them — see each one.
 *
 * Returns null on success, or the state to hand straight back.
 */
async function applyScope(
  supabase: AdminGate["supabase"],
  rpc: "set_program_campuses" | "set_lead_status_campuses",
  idParam: "p_program_id" | "p_status_id",
  id: string,
  scope: { is_global: boolean; campus_ids: string[] },
): Promise<AdminState | null> {
  /*
   * ACTIVE campuses only, asked of every id rather than of one.
   *
   * `leadCampusScopeSchema` can only check that each value looks like a uuid,
   * and the campus foreign keys only catch a campus that does not exist at all
   * — not one that exists and has been deactivated, since `campuses.active` is
   * not part of either key. Both RPCs ask the same existence question the FKs
   * do, so this is the only place the LIVE question gets asked.
   */
  for (const campusId of scope.campus_ids) {
    if (!(await campusIsActiveOrAll(supabase, campusId))) {
      return { error: CHECK_FIELDS, fieldErrors: { campus_ids: CHOOSE_LISTED_CAMPUS } };
    }
  }

  const { error } = await supabase.rpc(rpc, {
    [idParam]: id,
    p_is_global: scope.is_global,
    p_campus_ids: scope.campus_ids,
  });

  if (error) {
    logError(`student-leads:${rpc}`, error);
    if (error.code === FOREIGN_KEY_VIOLATION) return denied(CHOOSE_LISTED_CAMPUS);
    return denied(toFriendlyMessage(error, "We could not save those campuses."));
  }

  return null;
}

/**
 * Both Settings surfaces, after any write.
 *
 * `/settings/student-leads` is the panel itself. `/settings` is revalidated too
 * because its Lead Management card reports what is configured, and a stale
 * count there is the kind of wrong number nobody re-checks. Deliberately NOT
 * `revalidatePath("/", "layout")`, which `addStatus()` needs because a visit
 * status changes every rep's badge and picker — nothing in Pass 1 is read by a
 * rep-facing screen yet, so widening the invalidation would cost every
 * dashboard a re-render for a list nobody is showing. Pass 2 is where that
 * line changes, and it will have to.
 */
function revalidateSettings() {
  revalidatePath("/settings/student-leads");
  revalidatePath("/settings");
}

/* ------------------------------------------------------------------ */
/* Programmes                                                          */
/* ------------------------------------------------------------------ */

/**
 * Add a programme.
 *
 * ⚠ THE ROW GOES IN CARRYING ITS FINAL `is_global`, AND THE RPC FOLLOWS — which
 * is `addStatus()`'s order and NOT `addPurpose()`'s, and the difference is worth
 * being deliberate about because this file could have had either.
 *
 * `addPurpose()` inserts inactive, scopes, then activates, and DELETES the row
 * if either step fails — it can, because `purposes` grants DELETE. 0087 grants
 * none on `programs`, exactly as 0027 grants none on `institute_statuses`, so
 * there is no compensating delete available and the insert has to be safe on its
 * own. It is, because `is_global` travels with it: a programme created
 * non-global has no junction rows until the RPC commits, and `programs_select`
 * therefore shows it to NOBODY but an admin in that window — the fail-closed
 * direction. The opposite ordering (insert global, narrow afterwards) would put
 * one campus's programme in every campus's picker if the RPC failed.
 *
 * A global programme needs no RPC call at all.
 */
export async function addProgram(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = programSchema.safeParse({ name: textOf(formData, "name") });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const scope = leadCampusScopeSchema.safeParse({
    is_global: textOf(formData, "is_global") === "true",
    campus_ids: formData.getAll("campus_ids").map(String),
  });
  if (!scope.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(scope.error) };
  }

  const { data: created, error } = await gate.supabase
    .from("programs")
    .insert({ name: parsed.data.name, is_global: scope.data.is_global })
    .select("id")
    .single();

  if (error) {
    logError("student-leads:program-add", error);
    if (error.code === UNIQUE_VIOLATION) {
      // `programs_name_unique` is on lower(btrim(name)), so this fires on a
      // difference of case or padding too — which is the whole point of the
      // index, and worth saying rather than leaving an admin staring at a name
      // that looks new to them.
      return denied("A programme with that name already exists.");
    }
    return denied(toFriendlyMessage(error, "We could not add that programme."));
  }

  if (!scope.data.is_global) {
    const failed = await applyScope(
      gate.supabase,
      "set_program_campuses",
      "p_program_id",
      created.id,
      scope.data,
    );
    if (failed) {
      // The row stands, non-global and with no campuses, so it is visible to no
      // rep. Say so, and name the one tap that finishes the job — the row is
      // already in the list above the form with its own campus editor.
      return denied(
        `“${parsed.data.name}” was added but its campuses were not saved, so no rep can see it yet. Set them on the row above.`,
      );
    }
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Added “${parsed.data.name}”.`,
  };
}

/**
 * Rename a programme — an ordinary UPDATE; see this file's header for why that
 * is not `renameStatus()`'s dance.
 */
export async function renameProgram(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = programRenameSchema.safeParse({
    id: textOf(formData, "id"),
    renameTo: textOf(formData, "rename_to"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELD, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const { error } = await gate.supabase
    .from("programs")
    .update({ name: parsed.data.renameTo })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:program-rename", error);
    if (error.code === UNIQUE_VIOLATION) {
      return denied("A programme with that name already exists.");
    }
    return denied(toFriendlyMessage(error, "We could not rename that programme."));
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Renamed to “${parsed.data.renameTo}”.`,
  };
}

/**
 * Retire a programme, or bring one back.
 *
 * RETIRING IS THE ONLY REMOVAL PATH, which is a design decision and not a
 * limitation — 0087 grants no DELETE on this table to anybody, exactly as 0027
 * does for `institute_statuses`. From Pass 2 a lead will point at a programme,
 * and deleting one would erase what that lead said it was for.
 *
 * Restoring is the same UPDATE pointed the other way. Without it, retiring by
 * mistake would be a dead end.
 */
export async function setProgramActive(
  id: string,
  isActive: boolean,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = programUpdateSchema.safeParse({ id });
  if (!parsed.success) return denied("That programme could not be identified.");

  const { error } = await gate.supabase
    .from("programs")
    .update({ is_active: isActive })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:program-retire", error);
    return denied(
      toFriendlyMessage(
        error,
        isActive
          ? "We could not restore that programme."
          : "We could not retire that programme.",
      ),
    );
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: isActive
      ? "That programme is available again."
      : "Retired. Leads that already name it are unchanged.",
  };
}

/**
 * Re-scope a programme to several campuses, or back to every campus.
 *
 * THE RPC IS THE ONLY WRITER, for 0077's reason: it replaces the whole scope in
 * one transaction, so an admin never sees half a selection, and it re-asks the
 * admin question in the database rather than trusting this check alone.
 *
 * Nothing else about the row moves — `set_program_campuses()` writes
 * `is_global` and the junction and nothing else — so re-scoping cannot silently
 * rename a programme or flip whether it is retired.
 */
export async function setProgramCampuses(
  id: string,
  isGlobal: boolean,
  campusIds: string[],
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const named = programUpdateSchema.safeParse({ id });
  const scope = leadCampusScopeSchema.safeParse({
    is_global: isGlobal,
    campus_ids: campusIds,
  });
  if (!named.success || !scope.success) {
    return denied(
      scope.success
        ? "That programme could not be identified."
        : (scope.error.issues[0]?.message ?? "Choose valid campuses."),
    );
  }

  const failed = await applyScope(
    gate.supabase,
    "set_program_campuses",
    "p_program_id",
    named.data.id,
    scope.data,
  );
  if (failed) return failed;

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: scope.data.is_global
      ? "That programme is available at every campus again."
      : `Now available at ${scope.data.campus_ids.length} campus${scope.data.campus_ids.length === 1 ? "" : "es"}.`,
  };
}

/* ------------------------------------------------------------------ */
/* Lead statuses                                                       */
/* ------------------------------------------------------------------ */

/**
 * Add a lead status.
 *
 * Same insert-then-scope order, and the same fail-closed reasoning, as
 * `addProgram` above — 0087 grants no DELETE here either.
 *
 * THE TWO FLAGS TRAVEL WITH THE INSERT, which matters for the admission one:
 * `lead_statuses_one_admission_confirmed` is what refuses a second, and getting
 * that refusal on the INSERT means the row never exists. Setting it afterwards
 * would leave a status created and unflagged with an error beside it, and an
 * admin with no way to tell whether the add had worked.
 */
export async function addLeadStatus(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadStatusSchema.safeParse({
    name: textOf(formData, "name"),
    category: textOf(formData, "category"),
    tone: textOf(formData, "tone"),
    is_admission_confirmed: textOf(formData, "is_admission_confirmed") === "yes",
    is_interested: textOf(formData, "is_interested") === "yes",
  });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const scope = leadCampusScopeSchema.safeParse({
    is_global: textOf(formData, "is_global") === "true",
    campus_ids: formData.getAll("campus_ids").map(String),
  });
  if (!scope.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(scope.error) };
  }

  const { data: created, error } = await gate.supabase
    .from("lead_statuses")
    .insert({
      name: parsed.data.name,
      category: parsed.data.category,
      tone: parsed.data.tone,
      is_admission_confirmed: parsed.data.is_admission_confirmed,
      is_interested: parsed.data.is_interested,
      is_global: scope.data.is_global,
    })
    .select("id")
    .single();

  if (error) {
    logError("student-leads:status-add", error);
    if (error.code === UNIQUE_VIOLATION) {
      return isAdmissionFlagClash(error)
        ? denied(ADMISSION_FLAG_TAKEN)
        : denied("A status with that name already exists.");
    }
    if (error.code === CHECK_VIOLATION) {
      // `lead_statuses_category_valid` or `lead_statuses_tone_valid` — both of
      // which the schema above already refuses, so reaching here means a forged
      // post rather than a mistake worth a field error.
      return denied("That status's category or colour is not one we accept.");
    }
    return denied(toFriendlyMessage(error, "We could not add that status."));
  }

  if (!scope.data.is_global) {
    const failed = await applyScope(
      gate.supabase,
      "set_lead_status_campuses",
      "p_status_id",
      created.id,
      scope.data,
    );
    if (failed) {
      return denied(
        `“${parsed.data.name}” was added but its campuses were not saved, so no rep can see it yet. Set them on the row above.`,
      );
    }
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Added “${parsed.data.name}”.`,
  };
}

/** Rename a lead status. An ordinary UPDATE; see the header. */
export async function renameLeadStatus(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadStatusRenameSchema.safeParse({
    id: textOf(formData, "id"),
    renameTo: textOf(formData, "rename_to"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELD, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const { error } = await gate.supabase
    .from("lead_statuses")
    .update({ name: parsed.data.renameTo })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:status-rename", error);
    if (error.code === UNIQUE_VIOLATION) {
      return denied("A status with that name already exists.");
    }
    return denied(toFriendlyMessage(error, "We could not rename that status."));
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Renamed to “${parsed.data.renameTo}”.`,
  };
}

/**
 * Retire a lead status, or bring one back.
 *
 * ⚠ RETIRING THE ADMISSION-CONFIRMED STATUS IS ALLOWED AND IS NOT SILENT. The
 * partial unique index guarantees at most one row carries the flag; it has
 * nothing to say about none, and retiring the flagged row is the realistic way
 * to reach zero — at which point Pass 4's Confirmed-admissions count and
 * conversion rate read a flat zero for ever. So the refusal is NOT here: an
 * admin is entitled to retire a status, and blocking it would be the wrong
 * trade. `hasActiveAdmissionStatus()` is what the panel asks, and the warning
 * it renders is the honest half of this.
 */
export async function setLeadStatusActive(
  id: string,
  isActive: boolean,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadStatusUpdateSchema.safeParse({ id });
  if (!parsed.success) return denied("That status could not be identified.");

  const { error } = await gate.supabase
    .from("lead_statuses")
    .update({ is_active: isActive })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:status-retire", error);
    return denied(
      toFriendlyMessage(
        error,
        isActive
          ? "We could not restore that status."
          : "We could not retire that status.",
      ),
    );
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: isActive
      ? "That status is available again."
      : "Retired. Leads that already carry it are unchanged.",
  };
}

/**
 * Set or clear the two report-metric flags on an existing status.
 *
 * THESE TWO COLUMNS ALONE. Name, category, tone, `is_global` and `is_active`
 * are untouched, so turning a flag on cannot carry a stale name back over the
 * row — the reasoning `setStatusCampuses()` gives for not resending the asks_*
 * flags, pointed the other way.
 *
 * The 23505 here is almost always the admission flag rather than a name, since
 * no name is being written at all — but it is still disambiguated rather than
 * assumed, because an UPDATE that touches neither name column cannot produce a
 * name clash and reporting one would be nonsense an admin could not act on.
 */
export async function setLeadStatusFlags(
  id: string,
  isAdmissionConfirmed: boolean,
  isInterested: boolean,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadStatusFlagsSchema.safeParse({
    id,
    is_admission_confirmed: isAdmissionConfirmed,
    is_interested: isInterested,
  });
  if (!parsed.success) return denied("That status could not be identified.");

  const { error } = await gate.supabase
    .from("lead_statuses")
    .update({
      is_admission_confirmed: parsed.data.is_admission_confirmed,
      is_interested: parsed.data.is_interested,
    })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:status-flags", error);
    if (error.code === UNIQUE_VIOLATION && isAdmissionFlagClash(error)) {
      return denied(ADMISSION_FLAG_TAKEN);
    }
    return denied(toFriendlyMessage(error, "We could not save those settings."));
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: "Report settings saved.",
  };
}

/** Re-scope a lead status. The status twin of `setProgramCampuses`. */
export async function setLeadStatusCampuses(
  id: string,
  isGlobal: boolean,
  campusIds: string[],
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const named = leadStatusUpdateSchema.safeParse({ id });
  const scope = leadCampusScopeSchema.safeParse({
    is_global: isGlobal,
    campus_ids: campusIds,
  });
  if (!named.success || !scope.success) {
    return denied(
      scope.success
        ? "That status could not be identified."
        : (scope.error.issues[0]?.message ?? "Choose valid campuses."),
    );
  }

  const failed = await applyScope(
    gate.supabase,
    "set_lead_status_campuses",
    "p_status_id",
    named.data.id,
    scope.data,
  );
  if (failed) return failed;

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: scope.data.is_global
      ? "That status is visible to every campus again."
      : `Now available at ${scope.data.campus_ids.length} campus${scope.data.campus_ids.length === 1 ? "" : "es"}.`,
  };
}

/* ------------------------------------------------------------------ */
/* Sub-statuses                                                        */
/* ------------------------------------------------------------------ */

/**
 * Add a sub-status under one parent status.
 *
 * NO CAMPUS SCOPE AND NO RPC, which is 0087's difference 4: a sub-status
 * inherits its parent's audience or it means nothing, so there is no second
 * table to keep in step and a direct insert is the whole of it.
 *
 * `lead_sub_statuses_name_unique` is on `(status_id, lower(btrim(name)))`, so
 * two parents may each have a "Requested Callback" and one parent may not have
 * two — and the message below says WHICH scope the clash was in, because
 * "already exists" on a name an admin can see under a different status reads
 * like a bug.
 */
export async function addLeadSubStatus(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadSubStatusSchema.safeParse({
    status_id: textOf(formData, "status_id"),
    name: textOf(formData, "name"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const { error } = await gate.supabase.from("lead_sub_statuses").insert({
    status_id: parsed.data.status_id,
    name: parsed.data.name,
  });

  if (error) {
    logError("student-leads:sub-status-add", error);
    if (error.code === UNIQUE_VIOLATION) {
      return denied("That status already has a sub-status with this name.");
    }
    if (error.code === FOREIGN_KEY_VIOLATION) {
      // The parent was retired and deleted out from under the form — which
      // cannot happen, because nothing may delete a lead status. Reachable only
      // from a forged post naming an id that never existed.
      return denied("That status no longer exists. Reload and try again.");
    }
    return denied(toFriendlyMessage(error, "We could not add that sub-status."));
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Added “${parsed.data.name}”.`,
  };
}

/**
 * Rename a sub-status. An ordinary UPDATE; see the header.
 *
 * ⚠ IT DOES NOT MOVE IT TO ANOTHER PARENT, and deliberately. `status_id` is not
 * in `leadSubStatusRenameSchema` and is not written here, so a rename cannot
 * reparent a row by accident. Moving a sub-status between statuses is a
 * different decision with a different consequence — from Pass 2, every lead
 * carrying it would change what its parent says — and it is not a thing this
 * pass offers at all.
 */
export async function renameLeadSubStatus(
  _prev: AdminState,
  formData: FormData,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadSubStatusRenameSchema.safeParse({
    id: textOf(formData, "id"),
    renameTo: textOf(formData, "rename_to"),
  });
  if (!parsed.success) {
    return { error: CHECK_FIELD, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const { error } = await gate.supabase
    .from("lead_sub_statuses")
    .update({ name: parsed.data.renameTo })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:sub-status-rename", error);
    if (error.code === UNIQUE_VIOLATION) {
      return denied("That status already has a sub-status with this name.");
    }
    return denied(toFriendlyMessage(error, "We could not rename that sub-status."));
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: `Renamed to “${parsed.data.renameTo}”.`,
  };
}

/** Retire a sub-status, or bring one back. No delete, for the usual reason. */
export async function setLeadSubStatusActive(
  id: string,
  isActive: boolean,
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  const parsed = leadSubStatusUpdateSchema.safeParse({ id });
  if (!parsed.success) return denied("That sub-status could not be identified.");

  const { error } = await gate.supabase
    .from("lead_sub_statuses")
    .update({ is_active: isActive })
    .eq("id", parsed.data.id);

  if (error) {
    logError("student-leads:sub-status-retire", error);
    return denied(
      toFriendlyMessage(
        error,
        isActive
          ? "We could not restore that sub-status."
          : "We could not retire that sub-status.",
      ),
    );
  }

  revalidateSettings();
  return {
    error: null,
    fieldErrors: {},
    ok: true,
    message: isActive
      ? "That sub-status is available again."
      : "Retired. Leads that already carry it are unchanged.",
  };
}
