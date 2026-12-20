import { readFileSync, existsSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  UPLOAD_CHUNK_BYTES,
  parseLeadSheet,
  sliceLeadRows,
} from "@/lib/validation/lead";
import { readSheetGrid } from "@/lib/xlsx-read";

/**
 * The large-file measurement: does one request actually stay under 1 MB?
 *
 * ⚠ THIS IS THE ONE CLAIM THE WHOLE CHANGE RESTS ON, and it is a NUMBER rather
 * than an argument. Migration 0092 and the chunked form exist because the rows
 * used to travel as a single Server Action body and Next caps one at 1 MB — so
 * "the slices are comfortably under the limit" is either measured or it is a
 * hope. `lead-parse.test.ts` measures the slicer against synthetic rows; this
 * measures it against a REAL .xlsx of the size the client has asked for,
 * through the real reader and the real parser, and then puts the result through
 * the real RPCs.
 *
 * ⚠ SELF-SKIPPING ON TWO COUNTS, and both are deliberate. It needs the Supabase
 * credentials every integration suite needs, AND it needs a generated fixture
 * that is NOT in the repository: a 100,000-row .xlsx is 8 MiB, which has no
 * business in git when the generator is twenty lines. So it skips unless the
 * files are there, which keeps `npm test` honest for everybody else while
 * leaving the measurement repeatable on demand:
 *
 *   node scripts/make-large-leads-file.mjs tmp 40000,100000
 *   LEADS_FIXTURE_DIR=tmp npx vitest run tests/integration/upload-measure.test.ts
 *
 * ⚠ WHAT IT CANNOT MEASURE is the Server Action envelope React wraps the
 * arguments in — that exists only in a browser. The slice bytes below are the
 * payload; the envelope adds an action id, the batch uuid and framing, which is
 * hundreds of bytes against a budget with hundreds of kilobytes spare.
 *
 * ⚠ AND WHAT IT CANNOT MEASURE AT ALL IS THE THING THAT ACTUALLY BROKE. The
 * 500 KB budget this suite was written to defend held its promise perfectly —
 * every append measured ~488 KB, comfortably inside 1 MB — and the client's
 * 81,381-row file failed anyway, stopping after eight or nine appends every
 * time. The limit it met was MEMORY: a 488 KB body is buffered, decoded into
 * ~862 row objects, cloned again by the server's re-validation and re-serialised
 * for PostgREST, against the 128 MB one Cloudflare Worker isolate gets. Nothing
 * in a Node test process can see that ceiling, and nothing here ever will.
 *
 * So the budget is now 128 KB — set by what one request may ALLOCATE rather than
 * by what it may post — and what this suite is for has narrowed accordingly. It
 * proves the slicing, the staging, the receipt and the timings on a real file of
 * the real size; it does not prove the memory fix, and the figure to watch in its
 * output is the slice COUNT against 0092's 2,000-slice backstop as much as the
 * largest slice against the body limit.
 *
 * ⚠ AND SINCE MIGRATION 0101 IT ALSO PROVES IDEMPOTENCY AT FULL SCALE. The
 * budget held and the client's file still stopped part way — at 7,999 rows, then
 * 53,646, then 80,012, then 54,496 — with the position MOVING between attempts,
 * which is a transient request rather than a wall. The fix is a retry, and a
 * retry is only safe because a re-sent slice now writes nothing. So the append
 * loop below deliberately sends one slice TWICE, and the row count at the foot
 * is what proves it: a doubled slice would read as `rows + 250`. That is the one
 * thing this suite CAN prove about the failure, as against the memory ceiling it
 * still cannot see.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

/** Where `scripts/make-large-leads-file.mjs` was told to write. */
const fixtureDir = process.env.LEADS_FIXTURE_DIR ?? "";

/**
 * The sizes to measure, smallest first.
 *
 * 81,381 is the client's ACTUAL export — the one that stopped after eight or
 * nine appends every time it was tried, which is what shrank
 * `UPLOAD_CHUNK_BYTES` from 500 KB to 128 KB. It earns its place here over the
 * other two because it is the only size anybody has watched fail. 100,000 is
 * what they have asked to be able to send; 40,000 was the file they had when
 * this suite was written.
 *
 * Each is measured only if its fixture exists, so generating one of the three is
 * a useful run.
 */
const SIZES = [40_000, 81_381, 100_000];

const fixtureFor = (rows: number) =>
  fixtureDir ? `${fixtureDir}/leads-${rows}.xlsx` : "";

const present = SIZES.filter(
  (rows) => fixtureFor(rows) && existsSync(fixtureFor(rows)),
);

const configured = Boolean(url && anon && serviceKey) && present.length > 0;
const suite = configured ? describe : describe.skip;
const tag = `test:upload-measure:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

type LeadReceipt = { total: number; unassigned: number; new_sources: number };

suite("a real large file, measured end to end", () => {
  let admin: SupabaseClient;
  let adminId = "";

  /** Sources the fixture introduces, so they can be cleaned up afterwards. */
  let learned: string[] = [];

  beforeAll(async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const password = `Test-${crypto.randomUUID()}-aA1!`;
    const created = await service.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) throw created.error;
    adminId = created.data.user.id;

    // An admin has no campus (FO021).
    const profile = await service
      .from("profiles")
      .upsert({ id: adminId, name: `${tag} admin`, role: "admin", campus_id: null });
    if (profile.error) throw profile.error;

    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    admin = client;
  });

  afterAll(async () => {
    if (!configured) return;
    /*
     * ⚠ THE SNAPSHOT GOES FIRST, because leads_source_fk is ON DELETE RESTRICT
     * and the catalogue cannot go while a lead still points at it — the same
     * order leads.test.ts's teardown explains.
     *
     * This suite REPLACES the whole leads snapshot, which is what
     * `replace_leads()` does by design, so it must only ever be pointed at a
     * local database. Emptying it afterwards is the honest end state: whatever
     * was there before was destroyed by the first commit, and inventing rows to
     * put back would be worse than leaving it empty.
     */
    await service.from("leads").delete().not("id", "is", null);
    if (learned.length > 0) {
      await service.from("lead_sources").delete().in("name", learned);
    }
    await service.auth.admin.deleteUser(adminId);
    await service.from("profiles").delete().eq("id", adminId);
  });

  it.each(present)(
    "parses, slices and commits %i rows with no slice over the budget",
    async (rows) => {
      const file = fixtureFor(rows);

      /* ---- the browser's half: read, parse, slice ------------------- */
      const parseStart = Date.now();
      const grid = readSheetGrid(new Uint8Array(readFileSync(file)));
      const parsed = parseLeadSheet(grid);
      const parseMs = Date.now() - parseStart;

      // The fixture's header says "Source", not "SOU" — so a failure here is
      // the alias, not the size.
      expect(parsed.ok, parsed.ok ? "" : `parse failed: ${parsed.error}`).toBe(
        true,
      );
      if (!parsed.ok) return;
      expect(parsed.rows).toHaveLength(rows);

      const slices = sliceLeadRows(parsed.rows);
      const encoder = new TextEncoder();
      const sliceBytes = slices.map(
        (slice) => encoder.encode(JSON.stringify(slice)).length,
      );
      const largest = Math.max(...sliceBytes);

      /*
       * ⚠ THE MEASUREMENT, AND THE ASSERTION IS AGAINST THE REAL LIMIT, not
       * against the budget. Checking `largest <= UPLOAD_CHUNK_BYTES` would only
       * re-test the slicer, which `lead-parse.test.ts` already does; what
       * matters here is the headroom under the 1 MB that actually refuses a
       * request. Both are asserted, because they fail for different reasons.
       */
      const ONE_MB = 1_048_576;
      expect(largest).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
      expect(largest).toBeLessThan(ONE_MB / 2);

      /* ---- the server's half: begin, append, commit ----------------- */
      const begun = await admin.rpc("lead_upload_begin");
      expect(begun.error).toBeNull();
      const batch = begun.data as string;

      /*
       * ⚠ EVERY SLICE CARRIES ITS OWN NUMBER, as the form posts it since
       * migration 0101 — `p_seq: index`. Measured on the path that actually
       * ships: the two-argument compatibility branch is exercised by
       * `leads.test.ts`'s 0092 block, and measuring one while shipping the
       * other is how a timing becomes a number about nothing.
       *
       * ⚠ AND ONE SLICE IS SENT TWICE, which is what makes this a test of the
       * RESILIENCE fix rather than only of the slicing. The client's upload kept
       * stopping on one request out of three hundred-odd; the retry that now
       * covers that is only safe because a re-send writes nothing. Doing it here
       * at full scale proves the `on conflict do nothing` holds against a real
       * file, and the row count at the foot proves it wrote nothing — a doubled
       * slice would show up as `rows + 250` in the snapshot.
       */
      const resentAt = Math.floor(slices.length / 2);

      const uploadStart = Date.now();
      for (let index = 0; index < slices.length; index += 1) {
        const attempts = index === resentAt ? 2 : 1;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const appended = await admin.rpc("lead_upload_append", {
            p_batch: batch,
            p_rows: slices[index],
            p_seq: index,
          });
          expect(appended.error).toBeNull();
        }
      }
      const appendMs = Date.now() - uploadStart;

      // The re-sent slice staged nothing extra, so the batch holds exactly one
      // row per part and the commit reassembles the file rather than the file
      // plus 250 rows.
      const stagedCount = await service
        .from("lead_upload_chunks")
        .select("*", { count: "exact", head: true })
        .eq("batch_id", batch);
      expect(stagedCount.error).toBeNull();
      expect(stagedCount.count).toBe(slices.length);

      const maskedSource = parsed.sources[0];
      learned = [...new Set([...learned, ...parsed.sources])];

      const commitStart = Date.now();
      const committed = await admin.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [maskedSource],
      });
      const commitMs = Date.now() - commitStart;
      expect(committed.error).toBeNull();

      const receipt = committed.data as LeadReceipt;

      /* ---- and the count in the database matches the file ----------- */
      const counted = await service
        .from("leads")
        .select("*", { count: "exact", head: true });
      expect(counted.error).toBeNull();
      expect(receipt.total).toBe(rows);
      expect(counted.count).toBe(rows);

      // The masking still applies at this scale, and Unassigned still exists —
      // the two behaviours a bulk path would be most likely to lose.
      const maskedCount = await service
        .from("leads")
        .select("*", { count: "exact", head: true })
        .eq("source_name", maskedSource);
      const maskedTrue = await service
        .from("leads")
        .select("*", { count: "exact", head: true })
        .eq("source_name", maskedSource)
        .eq("masked", true);
      expect(maskedTrue.count).toBe(maskedCount.count);
      expect(maskedCount.count).toBeGreaterThan(0);

      const unassigned = await service
        .from("leads")
        .select("*", { count: "exact", head: true })
        .is("source_name", null);
      expect(unassigned.count).toBe(receipt.unassigned);
      expect(receipt.unassigned).toBeGreaterThan(0);

      // Staging is empty again: the batch took its slices with it.
      const leftover = await service
        .from("lead_upload_chunks")
        .select("*", { count: "exact", head: true });
      expect(leftover.count).toBe(0);

      /*
       * Printed rather than only asserted — the numbers are the point of this
       * suite, and a reviewer wants to see them rather than infer them.
       *
       * ⚠ `process.stdout.write`, NOT `console.log`. Vitest intercepts console
       * calls and attaches them to the test's own report, which its default
       * reporter does not print on a PASSING test — so the measurement was
       * invisible exactly when it had something good to say. Writing to stdout
       * directly goes past the interception.
       */
      process.stdout.write(
        [
          `\n${rows.toLocaleString("en-IN")} rows from ${file}`,
          `  parse (read + map):   ${parseMs} ms`,
          `  slices:               ${slices.length}`,
          `  largest slice:        ${(largest / 1024).toFixed(1)} KiB` +
            ` (${((largest / ONE_MB) * 100).toFixed(1)}% of the 1 MB body limit)`,
          `  median slice:         ${(
            sliceBytes.slice().sort((a, b) => a - b)[
              Math.floor(sliceBytes.length / 2)
            ] / 1024
          ).toFixed(1)} KiB`,
          `  appends:              ${appendMs} ms` +
            ` (${slices.length + 1} requests — part ${resentAt + 1} sent twice)`,
          `  commit:               ${commitMs} ms`,
          `  receipt:              ${JSON.stringify(receipt)}`,
          `  rows in the database: ${counted.count}` +
            ` (a re-sent slice added none)`,
        ].join("\n"),
      );
    },
    600_000,
  );
});
