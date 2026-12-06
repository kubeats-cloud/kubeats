import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import {
  bySortOrderThenName,
  type LeadStatusAdminRow,
  type LeadStatusCategory,
  type LeadStatusTone,
  type LeadSubStatusAdminRow,
  type ProgramAdminRow,
} from "@/lib/student-lead-config";

/**
 * The Student Lead configuration layer's READS — the three catalogues migration
 * 0087 creates, as the admin panels need them.
 *
 * ITS OWN FILE RATHER THAN THREE MORE FUNCTIONS IN `admin.ts`, which is the
 * same split `target-statuses.ts` and `status-fields.ts` already took: that
 * file is 814 lines of the VISIT vocabulary, the team and the locations, and
 * this module shares not one column with any of them. `admin-actions.ts` is the
 * write half's model in the same way.
 *
 * ⚠ EVERY READ RETURNS RETIRED ROWS TOO, and that is the point of it being an
 * admin read. A panel that hid what an admin retired would offer no way to
 * restore it and no explanation for why a programme they remember is not in the
 * picker — the argument `listStatusRows()` makes at length against being
 * `listStatusCatalogue()`. The POLICIES in 0087 are what let an admin see them:
 * `programs_select` and `lead_statuses_select` short-circuit on `is_admin()`
 * before testing `is_active`, so these three functions apply no role filter of
 * their own and would correctly return only the active, in-scope rows to anyone
 * else.
 *
 * ⚠ AND NONE OF THEM FILTERS BY CAMPUS. Which rows come back is
 * `programs_select` / `lead_statuses_select`'s answer and nobody else's — the
 * stance `listStatusRows()` and `getInstituteActivityModel()` both take. An
 * app-side campus filter here would be a second, weaker copy of a rule the
 * database already enforces, and the two would drift.
 *
 * EACH ONE DEGRADES TO AN EMPTY LIST rather than throwing, so one unreachable
 * catalogue empties its own panel instead of taking the other two down with it.
 * `/settings/student-leads` wraps all three in `settled()` as well, which is
 * belt and braces for the same reason `/settings` does it for its six.
 */

/**
 * PostgREST types a one-to-many embed as an array and a one-to-one as an
 * object, and which one it decides on depends on how it reads the foreign key —
 * so both shapes are handled rather than trusted, exactly as `campusIdsOf()` in
 * `admin.ts` does for `status_campuses` and `purpose_campuses`.
 */
function campusIdsOf(
  links: { campus_id: string }[] | { campus_id: string } | null | undefined,
): string[] {
  if (!links) return [];
  return (Array.isArray(links) ? links : [links]).map((link) => link.campus_id);
}

/**
 * Every programme, retired ones included.
 *
 * Ordered in SQL AND re-sorted in TypeScript, which looks redundant and is not:
 * `order("sort_order", { nullsFirst: false })` gets the rows off the wire in
 * roughly the right order, and `bySortOrderThenName` is the one definition the
 * three panels and (from Pass 4) the report all share. If the two ever
 * disagreed, the shared comparator is the one that wins — which is what stops a
 * reader seeing one order on the panel and another in a picker.
 */
export async function listProgramRows(): Promise<ProgramAdminRow[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("programs")
    .select("id, name, is_active, is_global, sort_order, program_campuses(campus_id)")
    .order("sort_order", { nullsFirst: false })
    .order("name");

  if (error) {
    logError("student-leads:programs", error);
    return [];
  }

  return (data ?? [])
    .map((row) => ({
      id: row.id,
      name: row.name,
      // Defaulted like every other nullable read in `listStatusRows()`, so a
      // page rendered against a database without 0087's later columns shows the
      // list rather than emptying the panel.
      isActive: row.is_active ?? true,
      isGlobal: row.is_global ?? true,
      sortOrder: row.sort_order ?? null,
      campusIds: campusIdsOf(row.program_campuses),
    }))
    .sort(bySortOrderThenName);
}

/**
 * Every lead status, retired ones included, with its campus scope and how many
 * sub-statuses hang off it.
 *
 * THE SUB-STATUS COUNT IS COUNTED HERE RATHER THAN QUERIED, for the reason
 * `listStatusRows()` counts its own usage in the app: the volumes are a few
 * dozen rows an admin is already loading, and an admin needs "does this have
 * children" rather than an exact census. It is what tells the panel whether
 * retiring a status will take working sub-statuses out of a picker with it.
 *
 * `sort_order` is NOT NULL on this table (default 100), unlike `programs`', so
 * the comparator's null branch is unreachable here — passed through the same
 * shared comparator anyway, because two orderings for one list is how the panel
 * and the picker end up disagreeing.
 */
export async function listLeadStatusRows(): Promise<LeadStatusAdminRow[]> {
  const supabase = await createClient();

  const [statuses, subStatuses] = await Promise.all([
    supabase
      .from("lead_statuses")
      .select(
        "id, name, category, is_active, is_global, sort_order, tone, is_admission_confirmed, is_interested, lead_status_campuses(campus_id)",
      )
      .order("sort_order")
      .order("name"),
    supabase.from("lead_sub_statuses").select("status_id"),
  ]);

  if (statuses.error) {
    logError("student-leads:statuses", statuses.error);
    return [];
  }

  // A failed sub-status read is NOT a reason to empty the status panel: the
  // count is a hint beside a row, and an admin can still add, rename, re-scope
  // and retire a status without it. Logged and treated as zero.
  if (subStatuses.error) {
    logError("student-leads:status-child-count", subStatuses.error);
  }

  const children = new Map<string, number>();
  for (const row of subStatuses.data ?? []) {
    children.set(row.status_id, (children.get(row.status_id) ?? 0) + 1);
  }

  return (statuses.data ?? [])
    .map((row) => ({
      id: row.id,
      name: row.name,
      category: (row.category ?? "open") as LeadStatusCategory,
      isActive: row.is_active ?? true,
      isGlobal: row.is_global ?? true,
      sortOrder: row.sort_order ?? 100,
      tone: (row.tone ?? "neutral") as LeadStatusTone,
      isAdmissionConfirmed: row.is_admission_confirmed ?? false,
      isInterested: row.is_interested ?? false,
      campusIds: campusIdsOf(row.lead_status_campuses),
      subStatusCount: children.get(row.id) ?? 0,
    }))
    .sort(bySortOrderThenName);
}

/**
 * Every sub-status across every parent, retired ones included.
 *
 * ALL OF THEM IN ONE READ, not one read per parent. The panel's parent picker
 * filters this set client-side through `subStatusesOf()`, which is
 * `DynamicStatusFields`' pattern — a round trip per selection would make the
 * picker feel broken on a phone, and the whole catalogue is a few dozen rows.
 *
 * A sub-status whose parent the reader cannot see still comes back here for an
 * admin (who can see every parent) and is simply never rendered for anybody
 * else, because the panel only ever lists children under a parent the reader
 * has already been given. That is 0087's difference 4 in practice: the scope is
 * the parent's, and this table has none of its own.
 */
export async function listLeadSubStatusRows(): Promise<LeadSubStatusAdminRow[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("lead_sub_statuses")
    .select("id, status_id, name, is_active, sort_order")
    .order("sort_order", { nullsFirst: false })
    .order("name");

  if (error) {
    logError("student-leads:sub-statuses", error);
    return [];
  }

  return (data ?? [])
    .map((row) => ({
      id: row.id,
      statusId: row.status_id,
      name: row.name,
      isActive: row.is_active ?? true,
      sortOrder: row.sort_order ?? null,
    }))
    .sort(bySortOrderThenName);
}
