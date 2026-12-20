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
 * ⚠ THE POSITION MOVES, AND THAT IS THE WHOLE DIAGNOSIS. A data wall fails at
 * the same row every time — that repeatability is exactly what made the old
 * 500 KB budget look like a bad row at position 8,000 until somebody measured
 * it. A position that wanders across attempts on one unchanged file is the
 * opposite finding: there is no bad row and no ceiling. One append out of three
 * hundred-odd met a Worker isolate that was recycled or briefly under memory
 * pressure and came back 500. The staging and the commit are both fine; what was
 * missing was the ability to survive a single bad request.
 *
 * ⚠ FIVE, BECAUSE THREE WERE NOT ENOUGH IN PRACTICE AND BECAUSE A RETRY IS NOW
 * FREE. Migration 0101 made an append idempotent — the caller numbers the slice
 * and a re-send of the same number is `on conflict do nothing` — so an extra
 * attempt cannot double a row however many times it fires. The only cost of a
 * longer chain is the delay before an admin reads the sentence, which the
 * backoff below caps at about seven and a half seconds on the one slice that is
 * genuinely doomed.
 */
export const APPEND_ATTEMPTS = 5;

/**
 * How long to wait before each RETRY — so FOUR gaps for five attempts, which is
 * why there are four numbers here and not five. A fifth would be a pause with
 * nothing after it.
 *
 * Doubling from half a second: long enough that a recycled isolate has been
 * replaced, short enough that a file of 370 slices does not visibly stall on the
 * one that blipped.
 */
export const APPEND_BACKOFF_MS: readonly number[] = [500, 1_000, 2_000, 4_000];

/**
 * A breath between appends.
 *
 * ⚠ CHEAP INSURANCE, NOT THE FIX, AND IT IS HERE TO BE HONEST ABOUT THAT. The
 * failure this change addresses is a Worker isolate under memory pressure part
 * way through ~370 back-to-back requests; spacing them by a few milliseconds
 * gives whatever is holding the previous append's heap a chance to let go of it.
 * Whether it helps is not something the browser can measure, so it is set small
 * enough to cost nothing worth noticing — ten milliseconds across 370 slices is
 * under four seconds on an upload that takes minutes — and the retry is what the
 * guarantee actually rests on.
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
 * such answer is permanent: `appendLeadUpload()` composes a sentence out of
 * whatever the RPC said, and what the RPC said may well have been a dropped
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
