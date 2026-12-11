import type { AdminState } from "@/lib/admin-form-state";

/**
 * What a finished leads upload reports, and the sentence it reports it in.
 *
 * ⚠ A PLAIN MODULE, NOT "use server", and that is load-bearing rather than
 * tidiness. Every runtime export of a "use server" file is registered as a
 * server-function reference, so a constant or a helper exported from one is
 * *called* rather than read — the bug `use-server-exports.test.ts` exists to
 * catch, and the reason `admin-form-state.ts` is a plain module too.
 *
 * ⚠ IT IS SHARED BECAUSE THERE ARE NOW TWO WAYS IN AND ONE RECEIPT. A small
 * file can go up as one `replaceLeads()` call; the screen stages every file in
 * slices and swaps with `commitLeadUpload()`. Both end in the SAME RPC —
 * `public.replace_leads()`, which migration 0092's commit calls rather than
 * copies — so both come back with the same {total, unassigned, new_sources},
 * and the sentence an admin reads must not depend on which path their file
 * took. Written twice it would drift, and the drift would be invisible: each
 * path reads perfectly well on its own.
 */

/** The three numbers `replace_leads()` counts as it writes. */
export type LeadUploadSummary = {
  total: number;
  unassigned: number;
  newSources: number;
};

/** The shape both upload paths return to the form. */
export type LeadUploadState = AdminState & { summary?: LeadUploadSummary };

/**
 * The RPC's jsonb receipt, read defensively.
 *
 * `rpc()` is typed as returning whatever the generated types say, and this
 * object crosses a JSON boundary, so each field is read with a fallback rather
 * than asserted. A zero reported where the database wrote rows would be a
 * confusing receipt; a crash on a missing key would be worse, after an
 * irreversible swap has already succeeded.
 */
export function readLeadUploadSummary(data: unknown): LeadUploadSummary {
  const receipt = (data ?? {}) as {
    total?: number;
    unassigned?: number;
    new_sources?: number;
  };
  return {
    total: receipt.total ?? 0,
    unassigned: receipt.unassigned ?? 0,
    newSources: receipt.new_sources ?? 0,
  };
}

/**
 * The receipt as a sentence.
 *
 * THE NUMBERS THE DATABASE COUNTED, not the ones the browser promised
 * beforehand — the same "receipt, not a promise" rule `DeleteMemberState`
 * states. An admin who has just destroyed the previous snapshot is owed what
 * actually landed, and on the chunked path that is the only honest figure
 * available: the browser knows how many rows it SENT, and only the commit knows
 * how many were written.
 */
export function leadUploadMessage({
  total,
  unassigned,
  newSources,
}: LeadUploadSummary): string {
  return [
    `${total.toLocaleString("en-IN")} ${total === 1 ? "lead" : "leads"} uploaded.`,
    unassigned > 0
      ? `${unassigned.toLocaleString("en-IN")} had no source and went to Unassigned.`
      : null,
    newSources > 0
      ? `${newSources} new ${newSources === 1 ? "source" : "sources"} added to the catalogue — map ${newSources === 1 ? "it" : "them"} to a rep below.`
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}
