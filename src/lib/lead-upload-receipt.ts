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
 * What one staged slice came back with, and whether posting it again could
 * possibly help.
 *
 * ⚠ A FLAG RATHER THAN A MESSAGE TO MATCH ON, which is the whole reason this
 * type exists separately from `LeadUploadState`. The form has to decide, three
 * hundred times an upload, whether a failure is worth another attempt — and the
 * only honest way to decide is from the error's CODE, which is on this side of
 * the wire and is thrown away by the time a sentence has been composed. Matching
 * on the sentence would mean the retry policy silently changed every time
 * somebody improved the wording in `errors.ts`.
 *
 * ⚠ ABSENT MEANS "NOT RETRYABLE", not "unknown". Every refusal in
 * `appendLeadUpload()` sets it explicitly, so an omission is a path that did not
 * think about it — and a failure of unknown provenance is one the form should
 * report rather than hammer. The one place that genuinely cannot classify is a
 * THROW, which never produces a state at all and is retried on its own account.
 */
export type LeadAppendState = LeadUploadState & { retryable?: boolean };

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

/**
 * Whether an append that the DATABASE refused is worth posting again.
 *
 * ⚠ A DENY-LIST, NOT AN ALLOW-LIST, AND THAT IS THE DELIBERATE DIRECTION. The
 * failures that are definitely permanent can be named — this function's own
 * gates, the three spellings of "the app is newer than its schema", a lost
 * session — and the ones that are transient cannot, because they come from
 * everything between a browser in an office and a Postgres connection: a pooler
 * that dropped, a gateway that timed out, an isolate that was recycled, a
 * statement killed under load. Enumerating those would be a list that is wrong
 * the first time the platform grows a new way to be briefly unwell.
 *
 * So anything unrecognised is RETRYABLE. The cost of getting that wrong is
 * bounded and small: four extra round trips and about seven seconds before the
 * admin reads the same sentence they would have read immediately. The cost of
 * the other default is an 80,000-row upload abandoned at part 220 because
 * nobody had thought to list the code the pooler happened to return — which is
 * the failure this whole change exists to stop.
 *
 * ⚠ AND IT READS THE CODE, NEVER THE MESSAGE. A sentence is composed for a
 * person and gets improved; a SQLSTATE is a contract. `errors.ts` makes the
 * same split for the same reason and `visit-actions.ts` states the rule.
 */
const PERMANENT_APPEND_CODES: ReadonlySet<string> = new Set([
  /*
   * The three `lead_upload_append()` raises itself (migrations 0092 §4c and
   * 0101 §2). None of them is about the transport and none of them changes if
   * the same request is made again a second later:
   *
   *   42501 insufficient_privilege — not an admin. Will not become one.
   *   P0002 no_data_found          — the batch was swept or is not theirs. A
   *                                  retry cannot un-sweep it; the upload has
   *                                  to be started again, which is what the
   *                                  sentence says.
   *   23514 check_violation        — the rows are not an array, the seq is
   *                                  negative, or the slice count is past the
   *                                  2,000 backstop. All three are the
   *                                  REQUEST, and the request is identical on
   *                                  every attempt.
   */
  "42501",
  "P0002",
  "23514",
  /*
   * The batch's parent is gone, reported by the foreign key rather than by the
   * freshness probe — a sweep that landed between the probe and the insert.
   * Same conclusion as P0002: start again.
   */
  "23503",
  /*
   * The app is newer than the database. All four map to DATABASE_BEHIND in
   * `errors.ts`, whose own wording is "retrying will not help" — so retrying
   * would be the app contradicting the sentence it is about to print.
   *
   * ⚠ PGRST202 IS THE ONE THIS CHANGE CAN ACTUALLY CAUSE. Migration 0101 is
   * migration-first by design, but a deployment that ships the code first gets
   * "could not find the function public.lead_upload_append(p_batch, p_rows,
   * p_seq)" on slice zero. Five attempts at that would delay the one message
   * that names the real problem.
   */
  "42703",
  "42883",
  "PGRST202",
  "PGRST204",
  /*
   * The session is gone, or the project is not set up. Neither heals by
   * waiting, and the first needs a sign-in.
   */
  "PGRST301",
  "PGRST205",
]);

export function appendFailureIsRetryable(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    /*
     * No code at all. A PostgREST error always carries one, so this is a
     * transport-shaped failure that reached us as a value rather than as a
     * throw — exactly the kind another attempt fixes.
     */
    return true;
  }
  const code = (error as { code: unknown }).code;
  if (typeof code !== "string" || code === "") return true;
  return !PERMANENT_APPEND_CODES.has(code);
}
