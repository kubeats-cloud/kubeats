"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { logError, toFriendlyMessage } from "@/lib/errors";
import type { AdminState } from "@/lib/admin-form-state";
import {
  LEAD_COLUMNS,
  LEAD_FIELDS,
  normaliseHeader,
  type LeadField,
} from "@/lib/validation/lead";

/**
 * Remembering what an admin answered on the leads upload's mapping table.
 *
 * ⚠ BEST-EFFORT BY DESIGN, AND THE CALLER TREATS IT THAT WAY. The form calls
 * this immediately before the chunked upload, and a failure here must NOT stop
 * the import: the admin has a file to load and a mapping they have already
 * reviewed on screen, and refusing the upload because we could not write a
 * convenience table would be trading the thing they came for against the thing
 * that saves them a click next month. The memory is the optimisation; the
 * import is the point.
 *
 * ⚠ NO SERVICE-ROLE CLIENT, the rule `lead-upload-actions.ts` states.
 * `gate.supabase` is the admin's own client, so the RPC is invoked as them.
 * `set_lead_header_overrides()` is SECURITY DEFINER — forced, because migration
 * 0096 gives the table no write policy at all — and carries its own
 * `is_admin()` guard, so the gate here is what turns a policy rejection into a
 * sentence rather than being the boundary itself.
 */

/** Admin screens use one state shape; this is theirs. */
const denied = (error: string): AdminState => ({ error, fieldErrors: {} });

/**
 * One answer from the mapping table: a heading, and what it imports into.
 *
 * `field: null` means "don't import", and it is SAVED rather than skipped —
 * that is what stops the confirm screen re-flagging the same column on every
 * upload until the admin learns to click past the panel.
 */
export type LeadHeaderChoice = {
  header: string;
  field: LeadField | null;
};

/** How many answers one save may carry, matching 0096's own cap. */
const MAX_CHOICES = 500;

/**
 * Save the admin's column mapping so the next upload needs none.
 *
 * ⚠ AN EXACT ALIAS IS REFUSED, AND THE REASON IS PRECEDENCE RATHER THAN
 * TIDINESS. `resolveLeadColumns()` puts `LEAD_COLUMNS` ahead of a stored row,
 * because `identifiesLeadSheet()` picks the TAB and `findLeadHeader()` picks
 * the ROW by asking the alias table alone — so an override on "source" could
 * otherwise sit in the database making a good export unidentifiable, with the
 * admin reading "couldn't find the leads sheet in that file" and nothing on
 * screen to explain it.
 *
 * It is dropped SILENTLY rather than raising, and that is deliberate: the form
 * sends every non-exact column and an alias-headed one can only arrive here
 * from a race or a forged body, neither of which is worth failing an admin's
 * whole save over. The precedence above makes such a row INERT in any case —
 * it could never change what imports — so this is belt and braces that costs
 * nothing.
 *
 * ⚠ DEDUPED BY NORMALISED HEADING BEFORE IT IS SENT. Two columns in one file
 * can carry the same heading (a merged cell leaves a copy behind), and the
 * mapping table has one row per COLUMN. Two entries under one key would make
 * 0096's upsert raise 'ON CONFLICT DO UPDATE command cannot affect row a second
 * time', which is a 21000 an admin can do nothing with. The RPC dedupes too —
 * this is the first of the two lines of that defence, and it keeps the payload
 * honest rather than relying on the database to tidy it.
 */
export async function saveLeadHeaderOverrides(
  choices: LeadHeaderChoice[],
): Promise<AdminState> {
  const gate = await requireAdmin();
  if (!gate.ok) return denied(gate.error);

  if (!Array.isArray(choices)) return denied("Those column choices could not be read.");

  const allowed = new Set<string>(LEAD_FIELDS);
  const aliases = LEAD_COLUMNS as Record<string, LeadField>;
  const byHeader = new Map<string, string | null>();

  for (const choice of choices) {
    const header = normaliseHeader(String(choice?.header ?? ""));
    if (header === "") continue;
    // An alias owns this heading; see the note above.
    if (aliases[header]) continue;

    const field = choice?.field ?? null;
    /*
     * An unknown field is DROPPED rather than sent. 0096's CHECK would refuse
     * it with a 23514, which is the honest answer to a forged payload — but it
     * would take the admin's other twelve good answers down with it, and the
     * dropdown cannot produce one, so there is nothing to tell them.
     */
    if (field !== null && !allowed.has(field)) continue;

    // Last answer wins for a repeated heading: the admin edited it twice.
    byHeader.set(header, field);
  }

  if (byHeader.size === 0) {
    /*
     * Nothing worth remembering, and that is not a failure. A file whose every
     * column resolved by exact alias has no answer to store, and the form calls
     * this on every Replace.
     */
    return { error: null, fieldErrors: {}, ok: true };
  }

  if (byHeader.size > MAX_CHOICES) {
    return denied(
      "That file has more columns than one mapping can be saved for.",
    );
  }

  const payload = [...byHeader.entries()].map(([header, field]) => ({
    header,
    field,
  }));

  const { error } = await gate.supabase.rpc("set_lead_header_overrides", {
    p_overrides: payload,
  });

  if (error) {
    logError("leads:header-overrides", error);
    return denied(
      toFriendlyMessage(error, "We could not save that column mapping."),
    );
  }

  /*
   * The confirm screen reads the overrides through the manage page's loader, so
   * the next visit has to see what was just written. Only `/leads/manage` — no
   * rep-facing screen reads this table, and nothing on `/leads` changes.
   */
  revalidatePath("/leads/manage");

  return { error: null, fieldErrors: {}, ok: true };
}
