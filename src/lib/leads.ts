import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

/**
 * The leads module's reads.
 *
 * TWO AUDIENCES, TWO ENTIRELY DIFFERENT PATHS, and the asymmetry is the point:
 *
 *   an admin  reads `public.leads` DIRECTLY, under `leads_select` (migration
 *             0078), which is `is_admin()`. They see every row including the
 *             Unassigned bucket, unmasked, because they are the one who decided
 *             what to mask.
 *   a rep     calls `my_leads()`. `leads_select` matches no row for them, so a
 *             direct read of the table returns the empty set; that function is
 *             SECURITY DEFINER, scopes to their own mapped sources, and returns
 *             `email` and `mobile` as NULL for a masked row.
 *
 * ⚠ THERE IS NO MASKING CODE IN THIS FILE, AND THERE MUST NEVER BE. The mask
 * lives in `my_leads()`, in SQL. A helper here that blanked two fields would
 * look like the same thing and would not be: it could be forgotten by the next
 * read path (the Pass-2 summary, the PDF), and the unmasked values would have
 * travelled into the RSC payload before any component chose not to render them.
 * If you find yourself wanting `if (row.masked) row.email = null` anywhere,
 * the row came from the wrong place.
 */

/* ------------------------------------------------------------------ */
/* The rep's own leads                                                 */
/* ------------------------------------------------------------------ */

export interface MyLead {
  id: string;
  sourceName: string;
  name: string | null;
  /** Null when hidden for this upload, which the row's `masked` tells apart. */
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  paymentStatus: string | null;
  admissionStatus: string | null;
  programs: string | null;
  /**
   * Whether the two fields above were withheld.
   *
   * Carried so the screen can say "Hidden" rather than leaving a blank cell —
   * which a rep would read as "we do not have a number for this lead" and chase
   * the admin about. It is a LABELLING aid and nothing more: the values are
   * already gone by the time this arrives.
   */
  masked: boolean;
  uploadedAt: string;
}

interface MyLeadRow {
  id: string;
  source_name: string | null;
  name: string | null;
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  payment_status: string | null;
  admission_status: string | null;
  programs: string | null;
  masked: boolean;
  uploaded_at: string;
}

export type MyLeadsResult =
  | { ok: true; leads: MyLead[] }
  | { ok: false; error: string };

/**
 * Every lead mapped to the signed-in rep.
 *
 * ⚠ RETURNS THE WHOLE SET, UNPAGED, and that is a deliberate bound rather than
 * an oversight. The snapshot is one spreadsheet — ~480 rows for the whole
 * company, so a single rep's share is a fraction of that — and `my_leads()`
 * takes no arguments on purpose: a filter or a page parameter would be a knob
 * on a SECURITY DEFINER function, which is the one place in this schema where a
 * parameter is worth not having. The screen filters and pages what it is given.
 *
 * If the snapshot ever grows to where that stops being true, the fix is a
 * second RPC with its own narrow signature, not a parameter on this one.
 */
export async function myLeads(): Promise<MyLeadsResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_leads");

  if (error) {
    logError("leads:mine", error);
    return {
      ok: false,
      error: "We could not load your leads just now. Please try again in a moment.",
    };
  }

  const rows = (data ?? []) as MyLeadRow[];
  return {
    ok: true,
    leads: rows
      // `my_leads()` already excludes a null source, so this narrows the type
      // rather than filtering anything out. Written as a guard because the
      // alternative is a non-null assertion on a value the database decides.
      .filter((row): row is MyLeadRow & { source_name: string } =>
        row.source_name !== null,
      )
      .map((row) => ({
        id: row.id,
        sourceName: row.source_name,
        name: row.name,
        email: row.email,
        mobile: row.mobile,
        state: row.state,
        city: row.city,
        paymentStatus: row.payment_status,
        admissionStatus: row.admission_status,
        programs: row.programs,
        masked: row.masked,
        uploadedAt: row.uploaded_at,
      })),
  };
}

/* ------------------------------------------------------------------ */
/* The admin's view of the snapshot and the mapping                    */
/* ------------------------------------------------------------------ */

export interface LeadSourceRow {
  name: string;
  isActive: boolean;
  firstSeenAt: string;
  /** How many rows in the CURRENT snapshot carry this source. */
  leadCount: number;
  /** Who works it. Empty is the state the screen flags at the top. */
  repIds: string[];
  /** True when every lead of this source is masked in the current snapshot. */
  masked: boolean;
}

export interface LeadSnapshot {
  total: number;
  /** Rows with no source — the admin-only bucket. */
  unassigned: number;
  /** When the current snapshot was uploaded, or null when there is none. */
  uploadedAt: string | null;
}

export interface LeadsAdminModel {
  snapshot: LeadSnapshot;
  sources: LeadSourceRow[];
  /** Active reps, for the mapping picker. */
  reps: { id: string; name: string }[];
}

export type LeadsAdminResult =
  | { ok: true; model: LeadsAdminModel }
  | { ok: false; error: string };

/**
 * Everything the admin screen renders: the current snapshot's shape, the
 * persistent source catalogue with its mapping, and the reps to map to.
 *
 * COUNTED IN THE APP RATHER THAN WITH A GROUPED QUERY, for the reason
 * `listStatusRows()` gives for its own three counts: the volume is one
 * spreadsheet, PostgREST has no `group by`, and an admin needs "how many, and
 * is anything unmapped", not an exact census computed server-side. One read of
 * `(source_name, masked)` over ~480 rows is a few kilobytes.
 *
 * ⚠ THE CONTACT COLUMNS ARE NOT SELECTED. This screen shows counts and
 * mapping; it never shows a lead's phone or email, so it does not ask for them.
 * An admin is entitled to read them — `leads_select` allows it — but a payload
 * that does not contain four hundred and eighty email addresses is a better
 * payload than one that does, and this is the read that would otherwise grow
 * into "while we are here, show the rows too".
 */
export async function getLeadsAdminModel(): Promise<LeadsAdminResult> {
  const supabase = await createClient();

  const [leads, sources, mapping, reps] = await Promise.all([
    supabase.from("leads").select("source_name, masked, uploaded_at"),
    supabase
      .from("lead_sources")
      .select("name, is_active, first_seen_at")
      .order("name"),
    supabase.from("lead_source_reps").select("source_name, rep_id"),
    supabase
      .from("profiles")
      .select("id, name")
      .eq("role", "rep")
      .order("name"),
  ]);

  const failure = leads.error ?? sources.error ?? mapping.error ?? reps.error;
  if (failure) {
    logError("leads:admin", failure);
    return {
      ok: false,
      error: "We could not load the leads just now. Please try again in a moment.",
    };
  }

  const leadRows = leads.data ?? [];

  const counts = new Map<string, number>();
  const maskedCounts = new Map<string, number>();
  let unassigned = 0;
  // The newest uploaded_at across the snapshot. Every row of one upload shares
  // a timestamp, so this is "when was the current snapshot taken" — taken as a
  // max rather than off the first row, because a partially-swapped table would
  // otherwise report the wrong one and say nothing about it.
  let uploadedAt: string | null = null;

  for (const row of leadRows) {
    if (row.source_name) {
      counts.set(row.source_name, (counts.get(row.source_name) ?? 0) + 1);
      if (row.masked) {
        maskedCounts.set(
          row.source_name,
          (maskedCounts.get(row.source_name) ?? 0) + 1,
        );
      }
    } else {
      unassigned += 1;
    }
    if (!uploadedAt || row.uploaded_at > uploadedAt) uploadedAt = row.uploaded_at;
  }

  const repsBySource = new Map<string, string[]>();
  for (const row of mapping.data ?? []) {
    const existing = repsBySource.get(row.source_name);
    if (existing) existing.push(row.rep_id);
    else repsBySource.set(row.source_name, [row.rep_id]);
  }

  return {
    ok: true,
    model: {
      snapshot: { total: leadRows.length, unassigned, uploadedAt },
      sources: (sources.data ?? []).map((source) => {
        const leadCount = counts.get(source.name) ?? 0;
        return {
          name: source.name,
          isActive: source.is_active,
          firstSeenAt: source.first_seen_at,
          leadCount,
          repIds: repsBySource.get(source.name) ?? [],
          // "Masked" means the whole source is hidden, which is the only state
          // the per-source tick can produce. A partial count would mean two
          // uploads' rows are both present, which replace_leads() makes
          // impossible — so `> 0 && === leadCount` is a consistency check as
          // much as a display rule.
          masked: leadCount > 0 && maskedCounts.get(source.name) === leadCount,
        };
      }),
      reps: (reps.data ?? []).map((rep) => ({
        id: rep.id,
        name: rep.name ?? "Unnamed member",
      })),
    },
  };
}
