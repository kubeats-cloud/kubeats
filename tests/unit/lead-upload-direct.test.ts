import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  countStagedSlicesDirect,
  stageSliceDirect,
} from "@/lib/lead-upload-direct";
import { stageWithRetry } from "@/lib/lead-upload-retry";
import {
  LEAD_COLUMNS,
  UPLOAD_CHUNK_ROWS,
  type LeadField,
  type LeadRow,
} from "@/lib/validation/lead";

/**
 * The browser's direct insert into `lead_upload_chunks`, with the Cloudflare
 * Worker out of the data path.
 *
 * ⚠ TESTABLE AT ALL ONLY BECAUSE THE CLIENT IS AN ARGUMENT, which is the whole
 * reason `lead-upload-direct.ts` is a plain module that takes one rather than a
 * "use client" helper that calls `createClient()` itself. The same bargain
 * `lead-upload-retry.ts` struck with its `post` and its `sleep`: a fake stands
 * in, so "a re-sent slice is an ignore-duplicates upsert" and "an RLS refusal is
 * not retried" are ASSERTED rather than argued from the source text. The
 * source-level half — that no server action carries rows any more — is in
 * `lead-upload-retry.test.ts`, where the rest of this feature's wiring lives.
 *
 * ⚠ WHAT A FAKE CANNOT PROVE is that Postgres honours the conflict target, that
 * the policy refuses a rep, or that a 768 KB body is accepted. Those are
 * `tests/integration/leads.test.ts` and `upload-measure.test.ts`, against a real
 * database. What it proves is the half that lives in TypeScript: the request
 * that goes out, and the decision taken on what comes back.
 */

/*
 * The nineteen field names, taken from `LEAD_COLUMNS` rather than written out,
 * so a twentieth column added to the import is covered here without anybody
 * remembering to add it — the same bargain `lead-parse.test.ts` strikes.
 */
const LEAD_FIELDS = [...new Set(Object.values(LEAD_COLUMNS))] as LeadField[];

/** A row with every one of the nineteen fields set, so nothing is incidental. */
const row = (overrides: Partial<LeadRow> = {}): LeadRow =>
  ({
    ...Object.fromEntries(LEAD_FIELDS.map((field) => [field, "x"])),
    ...overrides,
  }) as LeadRow;

type Call = {
  table: string;
  values: unknown;
  options: { onConflict?: string; ignoreDuplicates?: boolean } | undefined;
};

/**
 * A Supabase client that records what it was asked to insert and answers with
 * whatever the test told it to.
 *
 * Shaped as the two chains the module actually uses — `.from().upsert()` and
 * `.from().select().eq()` — and nothing else, so a future call that reaches for
 * a third fails loudly here rather than silently doing nothing.
 */
function fakeClient(answers: { error?: unknown; count?: number | null } = {}) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      return {
        upsert(values: unknown, options?: Call["options"]) {
          calls.push({ table, values, options });
          return Promise.resolve({ error: answers.error ?? null, data: null });
        },
        select() {
          return {
            eq() {
              return Promise.resolve({
                error: answers.error ?? null,
                count: answers.count ?? null,
                data: null,
              });
            },
          };
        },
      };
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const BATCH = "11111111-2222-3333-4444-555555555555";

describe("stageSliceDirect posts one slice to the staging table", () => {
  it("inserts into lead_upload_chunks with the caller's own seq", async () => {
    const { client, calls } = fakeClient();
    const slice = [row({ candidate_id: "A" }), row({ candidate_id: "B" })];

    const state = await stageSliceDirect(client, BATCH, slice, 219);

    expect(state.ok).toBe(true);
    expect(state.error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("lead_upload_chunks");
    /*
     * ⚠ `seq` IS THE PART'S INDEX AND NOTHING ELSE. The form posts part 219 as
     * seq 219, so a retry of that part is always the same number and the
     * conflict target recognises it. The database used to compute `max(seq) + 1`
     * itself (migration 0092 §4c), which is exactly why a re-send inserted
     * cleanly as the NEXT number and doubled those rows in the snapshot.
     */
    expect(calls[0].values).toEqual({
      batch_id: BATCH,
      seq: 219,
      rows: slice,
    });
  });

  /*
   * ⚠ THE ONE LINE THAT MAKES A RETRY SAFE. `ignoreDuplicates` is PostgREST's
   * `on conflict do nothing`; without it (or with `merge-duplicates`) a re-sent
   * slice either errors or rewrites the row, and the retry stops being a no-op.
   * The conflict target must be spelled as COLUMNS — handed the constraint's
   * name PostgREST looks for a column of that name and answers 42703.
   */
  it("asks for an ignore-duplicates upsert on the (batch_id, seq) pair", async () => {
    const { client, calls } = fakeClient();
    await stageSliceDirect(client, BATCH, [row()], 0);

    expect(calls[0].options).toEqual({
      onConflict: "batch_id,seq",
      ignoreDuplicates: true,
    });
  });

  /*
   * ⚠ RE-SENDING IS THE SAME REQUEST, BYTE FOR BYTE, which is what the whole
   * idempotency argument rests on: the database decides it is a duplicate, and
   * it can only do that if the caller does not quietly renumber on the way.
   */
  it("sends an identical request when the same part is posted again", async () => {
    const { client, calls } = fakeClient();
    const slice = [row({ candidate_id: "A" })];

    await stageSliceDirect(client, BATCH, slice, 7);
    await stageSliceDirect(client, BATCH, slice, 7);

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
  });

  it("refuses a slice the schema rejects, without posting it", async () => {
    const { client, calls } = fakeClient();
    const tooMany = Array.from({ length: UPLOAD_CHUNK_ROWS + 1 }, () => row());

    const state = await stageSliceDirect(client, BATCH, tooMany, 0);

    expect(state.ok).toBeUndefined();
    expect(state.error).toContain(UPLOAD_CHUNK_ROWS.toLocaleString("en-IN"));
    /*
     * ⚠ NEVER RETRIED, and never sent. The slice is identical on every attempt,
     * so the schema reaches the identical verdict — five attempts would delay the
     * one message that names the problem and change nothing.
     */
    expect(state.retryable).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("refuses an empty slice rather than staging a row the commit cannot read", async () => {
    const { client, calls } = fakeClient();
    const state = await stageSliceDirect(client, BATCH, [], 0);

    expect(state.ok).toBeUndefined();
    expect(state.retryable).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* What comes back, and whether another attempt could change it         */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE CLASSIFICATION IS NOT REIMPLEMENTED FOR THE DIRECT PATH, AND THIS IS
 * WHAT PROVES IT DID NOT NEED TO BE. `appendFailureIsRetryable()` was written
 * against the error shape PostgREST returns — an object carrying a `code` — and
 * a direct insert returns exactly that shape, because the RPC it replaces was
 * reached through the same PostgREST. So the deny-list covers the direct path's
 * failures unchanged, and these cases pin the ones that actually occur.
 */
describe("stageSliceDirect classifies what the database said", () => {
  const cases: ReadonlyArray<[string, unknown, boolean]> = [
    // An RLS refusal — a rep, or an admin reaching for another admin's batch.
    // Will not become permitted by waiting.
    ["an RLS denial (42501)", { code: "42501" }, false],
    // The rows are not an array, or seq is negative. The request is identical
    // on every attempt.
    ["a check violation (23514)", { code: "23514" }, false],
    // The parent batch was swept between begin and this insert. Start again.
    ["a swept batch (23503)", { code: "23503" }, false],
    // The session is gone; it needs a sign-in, not a retry.
    ["an expired session (PGRST301)", { code: "PGRST301" }, false],
    // The app is newer than the database — "retrying will not help" is the
    // sentence `errors.ts` prints for it.
    ["a missing table (PGRST205)", { code: "PGRST205" }, false],
    /*
     * ⚠ AND THE DEFAULT IS RETRY, WHICH IS THE DELIBERATE DIRECTION. A dropped
     * fetch reaches postgrest-js as a rejection and comes back as an error
     * object with an EMPTY code; a pooler that dropped, a gateway that timed out
     * and a statement killed under load cannot be enumerated. Getting this
     * default wrong costs four round trips; the other default abandons an
     * 80,000-row upload because nobody listed the code the pooler returned.
     */
    ["a dropped fetch (no code)", { code: "" }, true],
    ["a gateway failure (503)", { code: "503" }, true],
    ["something with no code at all", { message: "boom" }, true],
  ];

  it.each(cases)("treats %s as retryable=%s", async (_label, error, retryable) => {
    const { client } = fakeClient({ error });
    const state = await stageSliceDirect(client, BATCH, [row()], 3);

    expect(state.ok).toBeUndefined();
    expect(state.retryable).toBe(retryable);
    // Never the raw database text. `toFriendlyMessage()` composes the sentence.
    expect(state.error).toBeTruthy();
    expect(state.error).not.toContain("row-level security");
  });
});

/* ------------------------------------------------------------------ */
/* And the two halves together                                          */
/* ------------------------------------------------------------------ */

describe("stageWithRetry over the direct insert", () => {
  /*
   * ⚠ THE CLAIM THE WHOLE CHANGE RESTS ON, ASSERTED END TO END ON THIS SIDE: a
   * slice that fails once is re-sent, and the re-send is the same request — so
   * the database's `on conflict do nothing` makes it a no-op rather than a
   * second row. Two POSTs, one slice, identical bodies.
   */
  it("re-sends the identical slice after a transient failure", async () => {
    const calls: Call[] = [];
    let attempt = 0;
    const client = {
      from(table: string) {
        return {
          upsert(values: unknown, options?: Call["options"]) {
            calls.push({ table, values, options });
            attempt += 1;
            // The first POST looks like a dropped connection; the second lands.
            return Promise.resolve({
              error: attempt === 1 ? { code: "" } : null,
              data: null,
            });
          },
        };
      },
    } as unknown as SupabaseClient;

    const slept: number[] = [];
    const outcome = await stageWithRetry(
      () => stageSliceDirect(client, BATCH, [row({ candidate_id: "A" })], 140),
      { sleep: async (ms) => void slept.push(ms) },
    );

    expect(outcome).toEqual({ kind: "staged", attempts: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(slept).toEqual([500]);
  });

  it("stops on an RLS denial instead of hammering it", async () => {
    const { client, calls } = fakeClient({ error: { code: "42501" } });
    const slept: number[] = [];

    const outcome = await stageWithRetry(
      () => stageSliceDirect(client, BATCH, [row()], 0),
      { sleep: async (ms) => void slept.push(ms) },
    );

    expect(outcome.kind).toBe("refused");
    expect(outcome.attempts).toBe(1);
    expect(calls).toHaveLength(1);
    expect(slept).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* The completeness read                                                */
/* ------------------------------------------------------------------ */

describe("countStagedSlicesDirect", () => {
  it("returns the count the database reported", async () => {
    const { client } = fakeClient({ count: 81 });
    expect(await countStagedSlicesDirect(client, BATCH)).toBe(81);
  });

  /*
   * ⚠ ZERO IS AN ANSWER AND NULL IS NOT, and conflating them is the one mistake
   * this function must not make. Zero means a batch that lost every slice and
   * must not be committed; null means the request did not come back, which says
   * nothing about what is staged. The caller takes opposite decisions on them.
   */
  it("distinguishes a batch holding nothing from a read that failed", async () => {
    const none = fakeClient({ count: 0 });
    expect(await countStagedSlicesDirect(none.client, BATCH)).toBe(0);

    const failed = fakeClient({ error: { code: "" }, count: null });
    expect(await countStagedSlicesDirect(failed.client, BATCH)).toBeNull();

    // A null count with no error is no answer either.
    const silent = fakeClient({ count: null });
    expect(await countStagedSlicesDirect(silent.client, BATCH)).toBeNull();
  });
});
