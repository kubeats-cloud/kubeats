import type { LeadAppendState } from "@/lib/lead-upload-receipt";

/**
 * Posting one slice of a lead upload until it lands, or until trying again
 * cannot help.
 *
 * ⚠ A MODULE OF ITS OWN SO THE POLICY CAN BE TESTED RATHER THAN REASONED ABOUT.
 * It lived inside `leads-upload-form.tsx` as a loop around `appendLeadUpload()`,
 * which is a "use client" component this project has no DOM to render — so the
 * only thing that could be checked about it was that certain lines were present
 * in the file. That is what `leads-mask-per-upload.test.ts` and
 * `capture-fields.test.ts` both settle for, and it is the right bargain when the
 * logic is a one-line edit. It is the wrong bargain here: "an append that fails
 * once is retried and the slice lands exactly once" is the entire point of the
 * change, and a source-level assertion cannot say whether it is true.
 *
 * Taking `post` and `sleep` as arguments is what makes it provable. A fake
 * `post` can fail on whichever attempt a test chooses; a fake `sleep` resolves
 * immediately, so the backoff is asserted as the numbers it was asked to wait
 * rather than as seven seconds of a test suite's life.
 *
 * ⚠ A PLAIN MODULE — neither "use client" nor "use server". It is imported by a
 * client component and by a test, and a "use server" directive here would
 * register every export as a server-function reference, which is the bug
 * `use-server-exports.test.ts` exists to catch and the reason
 * `admin-form-state.ts` and `lead-upload-receipt.ts` are plain modules too.
 */

/**
 * How many times one slice is posted before the upload gives up.
 *
 * ⚠ THIS IS THE FIX, NOT A SAFETY NET, WHICH IS WHAT ITS PREDECESSOR SAID. The
 * three attempts this replaces were written as insurance against a failure that
 * "should no longer happen" — and then it kept happening. With ~125 KB slices
 * the client's 80,000-row export stopped at 7,999 rows, then at 53,646, then at
 * 80,012, then at 54,496 (part 220 of 322).
 *
 * ⚠ THE POSITION MOVES, AND THAT WAS THE WHOLE DIAGNOSIS. A data wall fails at
 * the same row every time — that repeatability is exactly what made the old
 * 500 KB budget look like a bad row at position 8,000 until somebody measured
 * it. A position that wanders across attempts on one unchanged file is the
 * opposite finding: there is no bad row and no ceiling, just one request in
 * three hundred-odd that did not come back.
 *
 * ⚠ AND THE REQUEST THAT DID NOT COME BACK TURNED OUT TO BE A 403, WHICH THIS
 * COULD NOT SURVIVE AND NO RETRY COULD. The browser console showed each failing
 * slice attempted 1/5 … 5/5 with **every attempt answering HTTP 403** — the
 * Cloudflare edge refusing a burst of ~322 rapid POSTs at one Next endpoint, not
 * a transient blip. Retrying a refusal that is caused by retrying is the one
 * shape this policy cannot win: the fix was architectural, and the slices now go
 * straight from the browser to PostgREST (`lead-upload-direct.ts`), ~81 requests
 * instead of ~322, with our own Worker out of the data path entirely.
 *
 * ⚠ SO WHY KEEP FIVE ATTEMPTS AT ALL. Because the thing this was built for is
 * still real and is now the ONLY thing left: a single request, out of eighty,
 * that meets a dropped pooler connection or a statement killed under load. That
 * is what a retry is for, and migration 0101 made it free — the caller numbers
 * the slice and a re-send of the same number writes nothing, however many times
 * it fires. The only cost of a longer chain is the delay before an admin reads
 * the sentence, which the backoff below caps at about seven and a half seconds
 * on the one slice that is genuinely doomed.
 */
export const APPEND_ATTEMPTS = 5;

/**
 * How long to wait before each RETRY — so FOUR gaps for five attempts, which is
 * why there are four numbers here and not five. A fifth would be a pause with
 * nothing after it.
 *
 * Doubling from half a second: long enough that whatever was briefly unwell has
 * had a moment, short enough that a file of eighty slices does not visibly stall
 * on the one that blipped.
 */
export const APPEND_BACKOFF_MS: readonly number[] = [500, 1_000, 2_000, 4_000];

/**
 * A breath between slices.
 *
 * ⚠ CHEAP INSURANCE, NOT THE FIX, AND IT IS HERE TO BE HONEST ABOUT THAT. It
 * was added against a Worker isolate under memory pressure part way through
 * ~370 back-to-back requests. Both halves of that have since gone: the isolate
 * is not in the data path and there are ~81 requests rather than ~370. What it
 * still buys is that the inserts are paced rather than fired as fast as a `for`
 * loop can issue them, which is the shape that drew the edge's attention in the
 * first place — so it stays, set small enough to cost nothing worth noticing
 * (ten milliseconds across eighty slices is under a second on an upload that
 * takes a minute) and claiming nothing. The retry is what the guarantee rests
 * on, and the direct insert is what the upload finishing rests on.
 */
export const APPEND_YIELD_MS = 10;

/** The default clock. Replaced in tests, which is the whole reason it is a hole. */
export const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What became of one slice. */
export type StageOutcome =
  /** It is staged. `attempts` is how many requests that took. */
  | { kind: "staged"; attempts: number }
  /** The server ANSWERED no, and trying again cannot change it. Show its sentence. */
  | { kind: "refused"; state: LeadAppendState; attempts: number }
  /** Every attempt threw. There is no sentence, only a position. */
  | { kind: "stopped"; attempts: number };

/** What `onAttemptFailed` is handed, so the caller can log with its own label. */
export type AttemptFailure = {
  attempt: number;
  attempts: number;
  /** The thrown value, when the action threw; null when it returned a refusal. */
  thrown: unknown;
  /** The returned refusal, when it returned one; null when it threw. */
  state: LeadAppendState | null;
  /** False on the last attempt — nothing follows it. */
  willRetry: boolean;
};

export type StageOptions = {
  attempts?: number;
  backoffMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /** Called once per failed attempt, retryable or not. For logging only. */
  onAttemptFailed?: (failure: AttemptFailure) => void;
};

/**
 * Post one slice, retrying anything another attempt could plausibly fix.
 *
 * ⚠ RETRYING IS SAFE BECAUSE THE SLICE CARRIES ITS OWN NUMBER. The caller posts
 * part `i` as `seq = i` and migration 0101's `lead_upload_append()` inserts
 * `on conflict on constraint lead_upload_chunks_seq_unique do nothing` — so
 * re-sending a slice that already landed writes nothing at all. Every attempt
 * here is therefore a no-op or a win, never a duplicate.
 *
 * ⚠ WHICH RETIRED THE READ-BACK, and the read-back was the previous version's
 * whole complexity. Because the database used to number its own slices
 * (`max(seq) + 1`, migration 0092 §4c), a re-sent one arrived as the NEXT number
 * and inserted cleanly — so a throw had to be followed by "how many slices are
 * staged" and a three-way decision about what that meant. An isolate killed
 * after its insert committed but before its response was written is exactly the
 * case that made it necessary, and exactly the case `on conflict do nothing`
 * absorbs. One call, one answer, nothing to infer.
 *
 * ⚠ BOTH FAILURE SHAPES ARE RETRIED, WHICH REVERSES THE PREVIOUS RULE. It read
 * "ONLY A THROW IS RETRIED" and split on "did the action return or throw". That
 * was right that a RETURN is an answer our own code reached, and wrong that every
 * such answer is permanent: `stageSliceDirect()` composes a sentence out of
 * whatever PostgREST said, and what PostgREST said may well have been a dropped
 * pooler connection or a statement killed under load. So the split moved to
 * where the information is — the action classifies its own refusal from the
 * error's CODE and returns `retryable`, and this loop reads the flag. Still no
 * matching on message text, anywhere.
 *
 *   thrown              → retry. The transport; it says nothing about the write.
 *   retryable: true     → retry. The database was briefly unwell.
 *   retryable: false    → stop, and show the sentence. A zod rejection, a schema
 *                         the database has not got, an expired batch, a lost
 *                         session. Five attempts would delay the one message
 *                         that names the problem and change nothing.
 *
 * ⚠ `retryable` IS READ AS `=== true`, NOT AS TRUTHINESS. It is OPTIONAL, and
 * absent means a path that did not think about it — see `LeadAppendState`. A
 * refusal of unknown provenance is one to report, not to hammer.
 *
 * ⚠ AND THE LAST ATTEMPT'S ANSWER IS SHOWN RATHER THAN SWALLOWED. A retryable
 * refusal that survived five attempts comes back as `refused`, carrying the most
 * specific thing anybody has said about this upload. Only a run of THROWS — which
 * produce no sentence at all — comes back as `stopped`, where the caller's part
 * numbers are the only thing there is to say.
 */
export async function stageWithRetry(
  post: () => Promise<LeadAppendState>,
  options: StageOptions = {},
): Promise<StageOutcome> {
  const attempts = options.attempts ?? APPEND_ATTEMPTS;
  const backoffMs = options.backoffMs ?? APPEND_BACKOFF_MS;
  const sleep = options.sleep ?? realSleep;
  const report = options.onAttemptFailed;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const last = attempt === attempts;
    let answered: LeadAppendState;

    try {
      answered = await post();
    } catch (thrown) {
      report?.({ attempt, attempts, thrown, state: null, willRetry: !last });
      if (last) return { kind: "stopped", attempts: attempt };
      await sleep(backoffAfter(attempt, backoffMs));
      continue;
    }

    if (answered.ok) return { kind: "staged", attempts: attempt };

    report?.({
      attempt,
      attempts,
      thrown: null,
      state: answered,
      willRetry: answered.retryable === true && !last,
    });

    if (answered.retryable !== true || last) {
      return { kind: "refused", state: answered, attempts: attempt };
    }

    await sleep(backoffAfter(attempt, backoffMs));
  }

  /*
   * Unreachable: the loop returns on every path and `attempts` is at least one
   * in every caller. Kept so the function has a total return type rather than a
   * cast, and reported as `stopped` because a caller that somehow got here has
   * no sentence to show.
   */
  return { kind: "stopped", attempts };
}

/**
 * The gap before the attempt after `attempt`.
 *
 * ⚠ THE LAST ENTRY REPEATS RATHER THAN THE LIST RUNNING OUT, so raising
 * `APPEND_ATTEMPTS` without lengthening `APPEND_BACKOFF_MS` slows the chain down
 * instead of turning the extra attempts into an immediate burst. A `?? 0` there
 * would make attempts six and seven arrive with no gap at all, which is the
 * opposite of what adding them was for.
 */
function backoffAfter(attempt: number, backoffMs: readonly number[]): number {
  if (backoffMs.length === 0) return 0;
  return backoffMs[Math.min(attempt, backoffMs.length) - 1];
}
