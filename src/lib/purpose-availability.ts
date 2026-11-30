import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

export interface PurposeScopeRow {
  id: string;
  label: string;
  activity: string | null;
  lifecycle: string | null;
  requires_note: boolean | null;
  is_global: boolean;
  is_active: boolean;
  purpose_campuses:
    | { campus_id: string }[]
    | { campus_id: string }
    | null;
}

export interface AvailablePurpose {
  id: string;
  label: string;
  activity: string | null;
  lifecycle: string | null;
  requiresNote: boolean;
}

const campusIdsOf = (row: PurposeScopeRow): string[] => {
  if (!row.purpose_campuses) return [];
  const links = Array.isArray(row.purpose_campuses)
    ? row.purpose_campuses
    : [row.purpose_campuses];
  return links.map((link) => link.campus_id);
};

/**
 * The one availability rule used by pickers and writes.
 *
 * A null campus is deliberately not a wildcard. It represents a member whose
 * profile has no campus, so only explicitly global purposes are safe to offer.
 */
export function purposeIsAvailableToCampus(
  row: PurposeScopeRow,
  campusId: string | null,
): boolean {
  return row.is_active && (
    row.is_global ||
    (campusId !== null && campusIdsOf(row).includes(campusId))
  );
}

export function purposesAvailableToCampus(
  rows: readonly PurposeScopeRow[],
  campusId: string | null,
): AvailablePurpose[] {
  return rows.filter((row) => purposeIsAvailableToCampus(row, campusId)).map((row) => ({
    id: row.id,
    label: row.label,
    activity: row.activity,
    lifecycle: row.lifecycle,
    requiresNote: row.requires_note ?? false,
  }));
}

type DatabaseClient = Awaited<ReturnType<typeof createClient>>;

async function activePurposeRows(
  supabase: DatabaseClient,
): Promise<PurposeScopeRow[]> {
  const { data, error } = await supabase
    .from("purposes")
    .select(
      "id, label, activity, lifecycle, requires_note, is_global, is_active, purpose_campuses(campus_id)",
    )
    .eq("is_active", true)
    .order("label");

  if (error) {
    logError("purposes:availability", error);
    return [];
  }
  return (data ?? []) as PurposeScopeRow[];
}

export async function listPurposesForCampus(
  campusId: string | null,
): Promise<AvailablePurpose[]> {
  const supabase = await createClient();
  return purposesAvailableToCampus(await activePurposeRows(supabase), campusId);
}

/**
 * Purpose options for several target reps, fetched in one catalogue/profile
 * pass. Staff assignment screens key this by the target member, never by the
 * staff member's own campus.
 */
export async function listPurposesForMembers(
  memberIds: readonly string[],
): Promise<Record<string, AvailablePurpose[]>> {
  const ids = [...new Set(memberIds.filter(Boolean))];
  if (ids.length === 0) return {};

  const supabase = await createClient();
  const [{ data: profiles, error }, purposes] = await Promise.all([
    supabase.from("profiles").select("id, campus_id").in("id", ids),
    activePurposeRows(supabase),
  ]);

  if (error) {
    logError("purposes:member-campuses", error);
    return Object.fromEntries(ids.map((id) => [id, []]));
  }

  const campusByMember = new Map(
    (profiles ?? []).map((profile) => [profile.id, profile.campus_id ?? null]),
  );
  return Object.fromEntries(
    ids.map((id) => [
      id,
      purposesAvailableToCampus(purposes, campusByMember.get(id) ?? null),
    ]),
  );
}

export async function campusIdForMember(
  supabase: DatabaseClient,
  memberId: string,
): Promise<{ campusId: string | null; error: unknown | null }> {
  const { data, error } = await supabase
    .from("profiles")
    .select("campus_id")
    .eq("id", memberId)
    .maybeSingle();
  return { campusId: data?.campus_id ?? null, error };
}

/**
 * Re-resolves a submitted label and applies the same campus predicate on the
 * server. A label hidden by the picker is therefore still refused if crafted.
 */
export async function resolveAvailablePurpose(
  supabase: DatabaseClient,
  label: string,
  campusId: string | null,
): Promise<{ row: PurposeScopeRow | null; error: unknown | null }> {
  const { data, error } = await supabase
    .from("purposes")
    .select(
      "id, label, activity, lifecycle, requires_note, is_global, is_active, purpose_campuses(campus_id)",
    )
    .eq("label", label)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !data) return { row: null, error };
  const row = data as PurposeScopeRow;
  return purposeIsAvailableToCampus(row, campusId)
    ? { row, error: null }
    : { row: null, error: null };
}
