import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPEND_ATTEMPTS,
  APPEND_BACKOFF_MS,
  APPEND_YIELD_MS,
  stageWithRetry,
} from "@/lib/lead-upload-retry";
import {
  appendFailureIsRetryable,
  type LeadAppendState,
} from "@/lib/lead-upload-receipt";

/**
 * The resilient append, which is the whole of the 0101 change on this side.
 *
 * ⚠ WHAT WENT WRONG, AND WHY IT IS A RESILIENCE PROBLEM AND NOT A SIZE ONE. The
 * chunked upload held every promise it made — ~125 KB slices, 12% of the Server
 * Action body limit, a commit whose source resolution is bounded by how many
 * SOURCES exist rather than by how many rows arrived — and the client's
 * 80,000-row export still stopped part way. At 7,999 rows, then at 53,646, then
 * at 80,012, then at 54,496 (part 220 of 322). ⚠ THE POSITION MOVES. A data wall
 * fails at the same row every time; a position that wanders across attempts on
 * one unchanged file means there is no bad row and no ceiling, only one request
 * out of three hundred-odd that met a Worker isolate being recycled. Nothing was
 * behind that one request, so the whole upload died with it.
 *
 * ⚠ AND A RETRY WAS NOT SAFE TO ADD UNTIL MIGRATION 0101. `lead_upload_append()`
 * numbered each slice `max(seq) + 1` itself (0092 §4c), so a re-sent slice
 * arrived as the NEXT number, inserted cleanly, and the unique
 * `(batch_id, seq)` constraint had nothing to refuse — the commit would write
 * those rows twice with a receipt that agreed with itself. 0101 moves the number
 * to the caller and inserts `on conflict do nothing`, so a re-send of slice 219
 * writes nothing. That is what this file's retry rests on, and
 * `tests/integration/leads.test.ts` proves it against a real database.
 *
 * ⚠ TESTABLE AT ALL ONLY BECAUSE THE POLICY MOVED OUT OF THE COMPONENT. It was a
 * loop inside `leads-upload-form.tsx`, which this project has no DOM to render —
 * so the most a test could say was that certain lines were present in the file,
 * which is the bargain `leads-mask-per-upload.test.ts` strikes and the wrong one
 * for logic whose entire point is "it recovers". `stageWithRetry()` takes `post`
 * and `sleep` as arguments: a fake `post` fails on whichever attempt a test
 * chooses, and a fake `sleep` records the gap and resolves at once, so the
 * backoff is asserted as the numbers it asked to wait rather than as seven
 * seconds of this suite's life.
 */

const ok = (): LeadAppendState => ({ error: null, fieldErrors: {}, ok: true });

/** A failure the action classified as worth another go. */
const transient = (error = "We could not send part of that upload."): LeadAppendState => ({
  error,
  fieldErrors: {},
  retryable: true,
});

/** A failure no number of attempts can change. */
const permanent = (error = "An upload slice may carry at most 250 rows."): LeadAppendState => ({
  error,
  fieldErrors: {},
  retryable: false,
});

/** A harness that records every attempt and every gap waited. */
function harness(answers: readonly (LeadAppendState | Error)[]) {
  const slept: number[] = [];
  let calls = 0;

  const post = async (): Promise<LeadAppendState> => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };

  return {
    post,
    slept,
    sleep: async (ms: number) => {
      slept.push(ms);
    },
    get calls() {
      return calls;
    },
  };
}

/* ------------------------------------------------------------------ */
/* A transient failure heals                                           */
/* ------------------------------------------------------------------ */

describe("stageWithRetry recovers from a transient failure", () => {
  it("posts once when the first attempt lands", async () => {
    const h = harness([ok()]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome).toEqual({ kind: "staged", attempts: 1 });
    expect(h.calls).toBe(1);
    // Nothing failed, so nothing waited. A gap on the happy path would be
    // APPEND_ATTEMPTS seconds added to every one of ~370 slices.
    expect(h.slept).toEqual([]);
  });

  /*
   * ⚠ THE CASE THE WHOLE CHANGE IS FOR: one append throws — a 500 from a
   * terminated isolate, a dropped connection — and the upload carries on.
   */
  it("recovers when one attempt THROWS and the next lands", async () => {
    const h = harness([new Error("500 Internal Server Error"), ok()]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome).toEqual({ kind: "staged", attempts: 2 });
    expect(h.calls).toBe(2);
    expect(h.slept).toEqual([APPEND_BACKOFF_MS[0]]);
  });

  /* The same case where the action RETURNED the failure instead of throwing. */
  it("recovers when one attempt returns a retryable refusal", async () => {
    const h = harness([transient(), ok()]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome).toEqual({ kind: "staged", attempts: 2 });
    expect(h.slept).toEqual([APPEND_BACKOFF_MS[0]]);
  });

  it("recovers on the last attempt of five", async () => {
    const h = harness([
      new Error("boom"),
      transient(),
      new Error("boom"),
      transient(),
      ok(),
    ]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome).toEqual({ kind: "staged", attempts: 5 });
    expect(h.calls).toBe(APPEND_ATTEMPTS);
    // Four gaps for five attempts — the backoff list exactly, in order.
    expect(h.slept).toEqual([...APPEND_BACKOFF_MS]);
  });
});

/* ------------------------------------------------------------------ */
/* A permanent failure fails fast                                      */
/* ------------------------------------------------------------------ */

describe("stageWithRetry does not retry what a retry cannot fix", () => {
  /*
   * ⚠ THE ZOD CASE. The slice is identical on every attempt, so the schema
   * reaches the identical verdict; five attempts would delay the one message
   * that names the problem by seven seconds and change nothing.
   */
  it("stops after ONE attempt on a non-retryable refusal", async () => {
    const h = harness([permanent()]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome.kind).toBe("refused");
    expect(outcome.attempts).toBe(1);
    expect(h.calls).toBe(1);
    expect(h.slept).toEqual([]);
    if (outcome.kind === "refused") {
      // The action's own sentence, carried through unchanged.
      expect(outcome.state.error).toBe("An upload slice may carry at most 250 rows.");
    }
  });

  /*
   * ⚠ ABSENT IS NOT TRUE. `retryable` is optional, so an omission is a path that
   * did not think about it — reported, never hammered. Read as `=== true` in
   * `stageWithRetry()` for exactly this.
   */
  it("treats a refusal with no retryable flag as permanent", async () => {
    const h = harness([{ error: "Something went wrong.", fieldErrors: {} }]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome.kind).toBe("refused");
    expect(h.calls).toBe(1);
    expect(h.slept).toEqual([]);
  });

  it("stops immediately on a permanent refusal that follows a transient one", async () => {
    const h = harness([transient(), permanent()]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome.kind).toBe("refused");
    expect(outcome.attempts).toBe(2);
    expect(h.calls).toBe(2);
    expect(h.slept).toEqual([APPEND_BACKOFF_MS[0]]);
  });
});

/* ------------------------------------------------------------------ */
/* When it gives up                                                    */
/* ------------------------------------------------------------------ */

describe("stageWithRetry gives up after APPEND_ATTEMPTS", () => {
  it("reports `stopped` when every attempt threw", async () => {
    const h = harness([new Error("boom")]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome).toEqual({ kind: "stopped", attempts: APPEND_ATTEMPTS });
    expect(h.calls).toBe(APPEND_ATTEMPTS);
    // Four gaps, never a fifth: a pause after the last attempt waits for nothing.
    expect(h.slept).toEqual([...APPEND_BACKOFF_MS]);
    expect(h.slept).toHaveLength(APPEND_ATTEMPTS - 1);
  });

  /*
   * ⚠ A RETRYABLE REFUSAL THAT SURVIVES FIVE ATTEMPTS COMES BACK AS `refused`,
   * NOT AS `stopped`, and the difference is what the admin reads. `refused`
   * carries the most specific thing anybody said about this upload; `stopped`
   * has no sentence at all and the form falls back to part numbers. Swallowing
   * the one into the other would throw away the diagnosis.
   */
  it("reports the last answer when every attempt was refused retryably", async () => {
    const h = harness([transient("The database is briefly unavailable.")]);
    const outcome = await stageWithRetry(h.post, { sleep: h.sleep });

    expect(outcome.kind).toBe("refused");
    expect(outcome.attempts).toBe(APPEND_ATTEMPTS);
    expect(h.calls).toBe(APPEND_ATTEMPTS);
    if (outcome.kind === "refused") {
      expect(outcome.state.error).toBe("The database is briefly unavailable.");
    }
  });

  it("reports every failed attempt to onAttemptFailed, and only those", async () => {
    const seen: { attempt: number; threw: boolean; willRetry: boolean }[] = [];
    const h = harness([new Error("boom"), transient(), ok()]);

    await stageWithRetry(h.post, {
      sleep: h.sleep,
      onAttemptFailed: ({ attempt, thrown, state, willRetry }) =>
        seen.push({ attempt, threw: state === null && thrown !== null, willRetry }),
    });

    expect(seen).toEqual([
      { attempt: 1, threw: true, willRetry: true },
      { attempt: 2, threw: false, willRetry: true },
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* The backoff's shape                                                 */
/* ------------------------------------------------------------------ */

describe("the backoff", () => {
  it("has one fewer gap than there are attempts", () => {
    expect(APPEND_BACKOFF_MS).toHaveLength(APPEND_ATTEMPTS - 1);
  });

  it("rises, so a longer blip gets a longer wait", () => {
    for (let i = 1; i < APPEND_BACKOFF_MS.length; i += 1) {
      expect(APPEND_BACKOFF_MS[i]).toBeGreaterThan(APPEND_BACKOFF_MS[i - 1]);
    }
  });

  /*
   * ⚠ THE WORST CASE IS BOUNDED, AND IT IS WHAT AN ADMIN WAITS FOR THE ONE
   * DOOMED SLICE. Past about fifteen seconds a stalled upload stops reading as
   * "working on it" and starts reading as "frozen", which is the state the
   * progress bar exists to avoid.
   */
  it("costs under ten seconds on a slice that never lands", () => {
    const total = APPEND_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeLessThan(10_000);
  });

  /*
   * ⚠ RAISING APPEND_ATTEMPTS WITHOUT LENGTHENING THE LIST MUST NOT PRODUCE A
   * BURST. The last gap repeats rather than falling to zero; a `?? 0` there
   * would make attempts six and seven arrive with no pause at all, which is the
   * opposite of what adding them was for.
   */
  it("repeats its last gap rather than dropping to nothing", async () => {
    const h = harness([new Error("boom")]);
    await stageWithRetry(h.post, { sleep: h.sleep, attempts: 7 });

    expect(h.slept).toEqual([...APPEND_BACKOFF_MS, 4_000, 4_000]);
    expect(h.slept.every((ms) => ms > 0)).toBe(true);
  });

  it("gives the isolate a breath between appends", () => {
    // Small enough to cost nothing worth noticing across ~370 slices, and
    // non-zero, which is the whole of its job.
    expect(APPEND_YIELD_MS).toBeGreaterThan(0);
    expect(APPEND_YIELD_MS).toBeLessThanOrEqual(25);
  });
});

/* ------------------------------------------------------------------ */
/* Which failures are worth another attempt                            */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE CODE, NEVER THE MESSAGE. A sentence is composed for a person and gets
 * reworded; a SQLSTATE is a contract. The previous version split on "did the
 * action return or throw", which was right that a RETURN is an answer our own
 * code reached and wrong that every such answer is permanent — what the RPC said
 * may well have been a dropped pooler connection.
 *
 * ⚠ AND IT IS A DENY-LIST. The permanent failures can be named; the transient
 * ones cannot, because they come from everything between an office browser and a
 * Postgres connection. Getting the default wrong in the retry direction costs
 * four round trips and seven seconds; getting it wrong the other way abandons an
 * 80,000-row upload because nobody listed the code the pooler happened to
 * return.
 */
describe("appendFailureIsRetryable", () => {
  it("refuses to retry what lead_upload_append() raised itself", () => {
    // Not an admin; the batch is swept or not theirs; the request is malformed,
    // the seq out of range, or the slice count past the 2,000 backstop.
    expect(appendFailureIsRetryable({ code: "42501" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "P0002" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "23514" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "23503" })).toBe(false);
  });

  /*
   * ⚠ DATABASE_BEHIND IS THE ONE THIS CHANGE CAN CAUSE. Migration 0101 is
   * migration-first by design, but a deployment that ships the code first gets
   * PGRST202 on slice zero — and `errors.ts`'s own wording for it is "retrying
   * will not help", so retrying would be the app contradicting the sentence it
   * is about to print.
   */
  it("refuses to retry a database that is behind its app", () => {
    expect(appendFailureIsRetryable({ code: "PGRST202" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "PGRST204" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "42703" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "42883" })).toBe(false);
  });

  it("refuses to retry a lost session", () => {
    expect(appendFailureIsRetryable({ code: "PGRST301" })).toBe(false);
    expect(appendFailureIsRetryable({ code: "PGRST205" })).toBe(false);
  });

  it("retries the transient shapes", () => {
    // A statement killed under load, a serialization failure, a deadlock, a
    // dropped connection, a pool with nothing left, an out-of-memory.
    for (const code of [
      "57014",
      "40001",
      "40P01",
      "08006",
      "08003",
      "53300",
      "53200",
      "55P03",
      "PGRST000",
      "PGRST001",
      "PGRST504",
    ]) {
      expect(appendFailureIsRetryable({ code })).toBe(true);
    }
  });

  it("retries anything it has never heard of", () => {
    // The deny-list's whole direction. An unlisted code is far more likely to
    // be a new way for the platform to be briefly unwell than a new permanent
    // refusal, and the cost of guessing wrong is seven seconds.
    expect(appendFailureIsRetryable({ code: "XX000" })).toBe(true);
    expect(appendFailureIsRetryable({ code: "something-nobody-has-seen" })).toBe(true);
  });

  it("retries a failure carrying no code at all", () => {
    // A PostgREST error always carries one, so this is transport-shaped — which
    // is exactly the kind another attempt fixes.
    expect(appendFailureIsRetryable({})).toBe(true);
    expect(appendFailureIsRetryable(null)).toBe(true);
    expect(appendFailureIsRetryable(undefined)).toBe(true);
    expect(appendFailureIsRetryable(new Error("Failed to fetch"))).toBe(true);
    expect(appendFailureIsRetryable({ code: 500 })).toBe(true);
    expect(appendFailureIsRetryable({ code: "" })).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* The wiring the pure half cannot see                                 */
/* ------------------------------------------------------------------ */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/** Comments explain the very things the negative assertions forbid. */
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const FORM = "src/components/leads/leads-upload-form.tsx";
const ACTIONS = "src/lib/lead-upload-actions.ts";
const DIRECT = "src/lib/lead-upload-direct.ts";

/**
 * ⚠ SOURCE-LEVEL, FOR THE REASON `leads-mask-per-upload.test.ts` GIVES: proving
 * these by rendering needs a DOM and this project has none on purpose. Each one
 * is a single line whose absence would silently undo the change, and pinning the
 * line is what actually prevents that.
 */
describe("the form and the direct insert are wired to 0101", () => {
  const form = read(FORM);
  const actions = read(ACTIONS);
  const direct = read(DIRECT);

  it("posts the slice's own index as its sequence", () => {
    // seq = the part's index, so a retry of part 219 is always seq 219 and the
    // upsert's `ignoreDuplicates` recognises it. A counter of the helper's own
    // would be a second opinion about the same fact.
    expect(form).toContain("stageSliceDirect(supabase, batchId, slice, index)");
    expect(stripComments(direct)).toContain("{ batch_id: batchId, seq, rows: parsed.data.rows }");
  });

  /*
   * ⚠ THE WHOLE POINT OF THE DIRECT PATH: `on conflict do nothing`, spelled as
   * PostgREST spells it. `ignoreDuplicates: false` would be `on conflict do
   * update`, which needs an UPDATE grant 0092 deliberately did not give and
   * would make a retry REWRITE the row rather than skip it — the same answer by
   * luck rather than by construction.
   */
  it("inserts a slice as an ignore-duplicates upsert on (batch_id, seq)", () => {
    const body = stripComments(direct);
    expect(body).toContain("ignoreDuplicates: true");
    expect(body).toContain('const ON_CONFLICT = "batch_id,seq"');
    expect(body).toContain("onConflict: ON_CONFLICT");
  });

  it("classifies its own refusals rather than leaving the browser to guess", () => {
    expect(direct).toContain("retryable: appendFailureIsRetryable(error)");
    // Every other refusal path says so explicitly; absent would mean a path
    // that did not think about it.
    expect(direct).toContain("retryable: false");
  });

  /*
   * ⚠ THE WORKER IS OUT OF THE DATA PATH, AND THIS IS THE LINE THAT HOLDS IT
   * THERE. Two walls were met in turn and neither is a chunk size: 500 KB slices
   * exhausted the isolate's fixed 128 MB at append nine, and the 128 KB slices
   * that fixed it turned the upload into ~322 rapid POSTs that Cloudflare's edge
   * answered with HTTP 403 from part 220 — every attempt, which is why the retry
   * above could not save it. Re-introducing a per-slice server action would walk
   * straight back into one of the two, so the action file must hold the three
   * control calls and nothing that carries rows.
   */
  it("keeps the bulk rows off every server action", () => {
    const body = stripComments(actions);
    expect(body).not.toContain("lead_upload_append");
    expect(body).not.toContain("appendLeadUpload");
    expect(body).not.toContain("lead_upload_chunks");

    // Exactly the three tiny control calls, each one request per upload.
    const exported = [...body.matchAll(/export async function (\w+)/g)].map(
      (match) => match[1],
    );
    expect(exported.sort()).toEqual([
      "beginLeadUpload",
      "cancelLeadUpload",
      "commitLeadUpload",
    ]);

    // And the form reaches the staging table through the browser client only.
    expect(stripComments(form)).not.toContain("appendLeadUpload");
    expect(form).toContain('from "@/lib/supabase/client"');
  });

  /*
   * ⚠ THE ANON KEY, AND NOTHING ELEVATED. The direct insert is safe because the
   * policy refusing it is `lead_upload_chunks_insert` (0092 §2) under the
   * admin's own `auth.uid()`. A service-role client anywhere near this path
   * would bypass that policy entirely and is exactly what a bulk path tempts
   * somebody into.
   */
  it("never reaches for an elevated key", () => {
    for (const source of [form, direct]) {
      expect(source).not.toContain("SERVICE_ROLE");
      expect(source).not.toContain("createAdminClient");
      expect(source).not.toContain("supabase/admin");
    }
  });

  /*
   * ⚠ THE READ-BACK IS GONE FROM THE RETRY PATH, which is the simplification
   * 0101 buys. The staged count survives for a different job — the completeness
   * check below — so its presence proves nothing; what matters is that the
   * three-way decision it used to feed is gone.
   */
  it("no longer infers what landed from a staged count", () => {
    expect(stripComments(form)).not.toContain("resumeDecision");
    expect(stripComments(read("src/lib/validation/lead.ts"))).not.toContain(
      "resumeDecision",
    );
  });

  /*
   * ⚠ THE COMPLETENESS CHECK, which is the one thing a client-assigned sequence
   * gives up. `max(seq) + 1` could not leave a gap; a caller naming its own
   * numbers can, and a batch missing one slice commits as a snapshot quietly
   * short by a thousand rows — a failure that looks like a success.
   */
  it("refuses to commit a batch that is not holding every slice", () => {
    expect(form).toContain("stagedBatchIsComplete(staged, slices.length)");
    const body = stripComments(form);
    const check = body.indexOf("stagedBatchIsComplete");
    const commit = body.indexOf("commitLeadUpload(batchId, maskedNow)");
    expect(check).toBeGreaterThan(-1);
    expect(commit).toBeGreaterThan(-1);
    // Before the irreversible step, or it is not a check at all.
    expect(check).toBeLessThan(commit);
  });

  it("pauses between slices but not after the last one", () => {
    expect(form).toContain("if (index + 1 < slices.length) await wait(APPEND_YIELD_MS)");
  });
});
