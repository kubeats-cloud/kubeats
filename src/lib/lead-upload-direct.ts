import type { SupabaseClient } from "@supabase/supabase-js";
import { toFriendlyMessage } from "@/lib/errors";
import {
  appendFailureIsRetryable,
  type LeadAppendState,
} from "@/lib/lead-upload-receipt";
import {
  leadChunkSchema,
  leadFieldErrors,
  type LeadRow,
} from "@/lib/validation/lead";

/**
 * Staging a lead upload's slices STRAIGHT FROM THE BROWSER to PostgREST, with
 * the Cloudflare Worker out of the data path entirely.
 *
 * ⚠ THIS IS THE THIRD AND LAST ANSWER TO "THE BIG UPLOAD STOPS PART WAY", AND
 * THE FIRST TWO WERE BOTH CORRECT ABOUT A REAL WALL. Read the three together or
 * the constants in `validation/lead.ts` make no sense:
 *
 *   1. 500 KB slices → ~95 appends → the Worker isolate's FIXED 128 MB of
 *      memory was exhausted at append eight or nine, every time. So the slice
 *      budget came down to 128 KB.
 *   2. 128 KB slices → ~322 appends → a burst of three hundred-odd rapid POSTs
 *      at one Next endpoint behind Cloudflare, and from about part 220 EVERY
 *      attempt came back HTTP **403**. Not a crash, not memory, not a bad row:
 *      the edge refusing a burst (Bot Fight Mode / a rate-limit or WAF rule).
 *      Migration 0101's retry made each slice survivable and could not help,
 *      because all five attempts met the same 403.
 *
 * ⚠ SO THE TWO WALLS ARE OPPOSITE AND CHUNK SIZE CANNOT SATISFY BOTH. Bigger
 * slices run the isolate out of memory; smaller ones turn the upload into a
 * burst the edge blocks. Every tuning of `UPLOAD_CHUNK_BYTES` trades one
 * failure for the other, which is why this is an ARCHITECTURAL fix and not a
 * fourth number: the rows stop going through the Worker at all.
 *
 * ⚠ WHAT MAKES THAT SAFE IS THAT NOTHING WAS PROTECTING THEM THERE. The server
 * action's job was `requireAdmin()` and a re-validation of a forgeable JSON
 * body — neither of which is the thing that actually holds. What holds is
 * migration 0092 §2: `lead_upload_chunks_insert` is
 * `is_admin() and exists (… b.admin = auth.uid())`, evaluated by Postgres on
 * every row. A browser posting with the ANON key under the admin's own session
 * passes exactly the same policy the Worker's client did, because it IS the same
 * policy and the same `auth.uid()`. No grant is widened, no key is elevated, and
 * a rep or a second admin is refused with 42501 at the database.
 *
 * ⚠ AND THE CONTROL CALLS STAY ON THE SERVER, WHICH IS THE WHOLE POINT OF THE
 * SPLIT. `beginLeadUpload()`, `commitLeadUpload()` and `cancelLeadUpload()` are
 * each ONE tiny request per upload — a uuid and a tick list — so they cannot
 * burst and cannot be rate-limited, and the commit in particular must stay
 * server-side: it is the irreversible swap, it runs under `requireAdmin()`, and
 * `lead_upload_commit()` carries the 120s `statement_timeout` an anonymous
 * browser call has no business setting. Only the BULK moved.
 *
 * ⚠ A PLAIN MODULE — neither "use client" nor "use server" — AND IT TAKES ITS
 * CLIENT AS AN ARGUMENT. Both for the reason `lead-upload-retry.ts` gives: a
 * "use server" directive would register every export as a server-function
 * reference (the bug `use-server-exports.test.ts` catches), and a function that
 * reached for `createClient()` itself could only be tested by rendering a DOM
 * this project does not have. Handed a client, it is testable with a fake —
 * which is what proves the upsert is an `ignoreDuplicates` one and that an RLS
 * refusal is not retried. `leads-drilldown.ts` is the same shape for the same
 * reason, and it has no `server-only` for the same reason either.
 */

/** The staging table these two functions talk to, named once. */
const CHUNKS = "lead_upload_chunks";

/**
 * The unique constraint a re-sent slice conflicts against.
 *
 * ⚠ SPELLED AS THE COLUMN PAIR, NOT AS THE CONSTRAINT NAME. PostgREST's
 * `on_conflict` takes COLUMNS and infers the index; handed
 * `lead_upload_chunks_seq_unique` it would look for a column by that name and
 * answer 42703. The RPC this replaces names the constraint directly because
 * that is what SQL's `on conflict on constraint` takes — the two spellings are
 * the same index reached through two different dialects, which is worth knowing
 * before somebody "fixes" one to match the other.
 */
const ON_CONFLICT = "batch_id,seq";

/**
 * Stage one slice, by inserting it.
 *
 * ⚠ AN `ignoreDuplicates` UPSERT, WHICH IS `on conflict do nothing` AND IS WHAT
 * CARRIES MIGRATION 0101'S GUARANTEE ACROSS. The caller numbers the slice —
 * part `i` goes up as `seq = i`, exactly as it did through the RPC — so a
 * re-sent slice is a genuine `(batch_id, seq)` duplicate and writes NOTHING,
 * however many times it fires. That is what lets `stageWithRetry()` simply try
 * again with no read-back and nothing to infer, and it is why the retry is still
 * safe now that the Worker is not in the way.
 *
 * ⚠ `ignore-duplicates`, NEVER `merge-duplicates`. A merge is `on conflict do
 * update`, which needs an UPDATE grant and an UPDATE policy that 0092
 * deliberately did not create — a staged slice is written once and read once.
 * It would also make a retry REWRITE the row rather than skip it, which is the
 * same answer by luck rather than by construction.
 *
 * ⚠ NO `.select()` CHAINED, AND THAT IS DELIBERATE. Without one, postgrest-js
 * sends no `return=` preference and PostgREST's `return=minimal` default
 * applies: nothing comes back, so the insert needs no SELECT policy and the
 * response is empty however many rows went up. Chaining `.select()` would ask
 * the database to serialise a 1,000-row slice straight back at us for no reason
 * at all.
 *
 * ⚠ THE SLICE IS STILL VALIDATED, and the reason has MOVED rather than gone.
 * `appendLeadUpload()` re-checked it because a server action is a forgeable JSON
 * body; there is no wire to forge here, so what is left is narrower and still
 * worth a few microseconds a slice: the browser now writes the `rows` jsonb
 * COLUMN itself, and nothing downstream will strip a stray key or an over-long
 * cell — `replace_leads()` reads every field with `->>` and stores whatever it
 * finds. `leadChunkSchema` is the same schema the server used, so the shape that
 * reaches the table is the shape that always reached it, and the row cap is
 * enforced on the data actually being sent rather than only by the slicer that
 * produced it.
 *
 * ⚠ IT RETURNS `LeadAppendState`, NOT A BOOLEAN, so `stageWithRetry()` needs no
 * change at all — it is handed the same shape the server action handed it, with
 * `retryable` set from the error's CODE by the same `appendFailureIsRetryable()`
 * the server used. That function was already written against the PostgREST error
 * shape (`{code}`), which is precisely what a direct insert returns, so the
 * classification is not reimplemented here: an RLS refusal is 42501 and
 * terminal, a check violation 23514 and terminal, a swept batch 23503 and
 * terminal, a dropped fetch arrives as `{code: ""}` and is retried.
 */
export async function stageSliceDirect(
  supabase: SupabaseClient,
  batchId: string,
  rows: LeadRow[],
  seq: number,
): Promise<LeadAppendState> {
  const parsed = leadChunkSchema.safeParse({ rows });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "That upload slice was rejected.",
      fieldErrors: leadFieldErrors(parsed.error),
      /*
       * ⚠ NEVER RETRIED. The slice is identical on every attempt, so the schema
       * reaches the identical verdict — the same reasoning, verbatim, as the
       * server action this replaces.
       */
      retryable: false,
    };
  }

  const { error } = await supabase
    .from(CHUNKS)
    .upsert(
      { batch_id: batchId, seq, rows: parsed.data.rows },
      { onConflict: ON_CONFLICT, ignoreDuplicates: true },
    );

  if (error) {
    return {
      error: toFriendlyMessage(error, "We could not send part of that upload."),
      fieldErrors: {},
      retryable: appendFailureIsRetryable(error),
    };
  }

  return { error: null, fieldErrors: {}, ok: true };
}

/**
 * How many slices this batch is actually holding, or null if that could not be
 * established.
 *
 * ⚠ THE SAME QUERY `countStagedSlices()` MADE, MOVED TO THE SAME SIDE AS THE
 * INSERTS. `lead_upload_chunks_select` (0092 §2) is `is_admin()` AND
 * `admin = auth.uid()` on the parent batch, so this can see nothing but the
 * caller's own open batch — which is why it was a read rather than an RPC when
 * the Worker made it, and why moving it needs no migration either. One HEAD
 * request per upload.
 *
 * ⚠ IT GUARDS CONTIGUITY, WHICH IS THE ONE THING A CLIENT-ASSIGNED SEQUENCE
 * GIVES UP. `max(seq) + 1` could not leave a GAP; a caller naming its own
 * numbers can, and `lead_upload_commit()` aggregates whatever is staged in `seq`
 * order — so a batch missing slice 40 commits as a snapshot quietly SHORT by a
 * thousand rows, with a receipt that looks like a success. The form therefore
 * asks ONCE, after the last insert and before the irreversible swap.
 *
 * ⚠ AND IT RETURNS A COUNT, NOT `max(seq)`. They are the same number plus one
 * only when there is no gap — which is the thing being checked, so `max(seq)`
 * would answer "the last slice is numbered 79" to a question about whether all
 * 80 are there and a missing one would pass.
 *
 * ⚠ NULL AND ZERO MUST NOT BE CONFLATED. Null means the request did not come
 * back, which says nothing about what is staged; zero means a batch that lost
 * every slice. They lead to opposite decisions at the call site, which is why
 * this returns `number | null` rather than falling back to 0 — and why it
 * swallows its own failure here rather than composing a sentence nobody would
 * read. The caller logs it.
 */
export async function countStagedSlicesDirect(
  supabase: SupabaseClient,
  batchId: string,
): Promise<number | null> {
  const { count, error } = await supabase
    .from(CHUNKS)
    .select("seq", { count: "exact", head: true })
    .eq("batch_id", batchId);

  if (error) return null;
  return typeof count === "number" ? count : null;
}
