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
       * ⚠ THE MEASUREMENT, AND WHAT IT IS MEASURED AGAINST HAS MOVED. It used to
       * be checked against Next's 1 MB Server Action body limit, because the
       * slice travelled as one — and that limit no longer applies to this path
       * at all: the rows go straight to PostgREST now. What is asserted instead
       * is the slicer's own budget, and the SLICE COUNT, which is the number the
       * second wall was about: ~322 requests drew an HTTP 403 from Cloudflare's
       * edge and ~95 never did, so a file of this size staying under a couple of
       * hundred is the property worth pinning.
       */
      expect(largest).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
      expect(slices.length).toBeLessThan(250);
      // And still inside 0092's 2,000-slice backstop, by a wide margin.
      expect(slices.length).toBeLessThan(2_000);

      /* ---- the database half: begin, insert, commit ----------------- */
      const begun = await admin.rpc("lead_upload_begin");
      expect(begun.error).toBeNull();
      const batch = begun.data as string;

      /*
       * ⚠ THE SLICES GO IN BY DIRECT INSERT, WHICH IS THE PATH THAT NOW SHIPS.
       * `lead_upload_append()` is still installed and still tested by
       * `leads.test.ts`, but the browser no longer calls it: the rows went
       * through a Next server action on a Cloudflare Worker, and that is the one
       * thing this upload could not survive. Measuring the RPC while shipping
       * the insert is how a timing becomes a number about nothing.
       *
       * ⚠ EVERY SLICE STILL CARRIES ITS OWN NUMBER — part `i` as `seq = i`, as
       * migration 0101 made possible and `stageSliceDirect()` keeps doing. The
       * `ignoreDuplicates` upsert is PostgREST's spelling of the RPC's
       * `on conflict on constraint … do nothing`, so the guarantee is the same
       * one reached through a different dialect.
       *
       * ⚠ AND ONE SLICE IS SENT TWICE, which is what makes this a test of the
       * RESILIENCE fix rather than only of the slicing. One request in eighty
       * can still meet a dropped pooler connection; the retry that covers it is
       * only safe because a re-send writes nothing. Doing it here at full scale
       * proves that against a real file, and the row count at the foot proves it
       * wrote nothing — a doubled slice would show up as `rows + 1,000`.
       */
      const resentAt = Math.floor(slices.length / 2);

      const uploadStart = Date.now();
      for (let index = 0; index < slices.length; index += 1) {
        const attempts = index === resentAt ? 2 : 1;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const inserted = await admin
            .from("lead_upload_chunks")
            .upsert(
              { batch_id: batch, seq: index, rows: slices[index] },
              { onConflict: "batch_id,seq", ignoreDuplicates: true },
            );
          expect(
            inserted.error,
            `part ${index + 1}/${slices.length} was refused`,
          ).toBeNull();
        }
      }
      const appendMs = Date.now() - uploadStart;

      // The re-sent slice staged nothing extra, so the batch holds exactly one
      // row per part and the commit reassembles the file rather than the file
      // plus a thousand rows.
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
            ` (${((largest / UPLOAD_CHUNK_BYTES) * 100).toFixed(1)}% of the slice budget)`,
          `  median slice:         ${(
            sliceBytes.slice().sort((a, b) => a - b)[
              Math.floor(sliceBytes.length / 2)
            ] / 1024
          ).toFixed(1)} KiB`,
          `  direct inserts:       ${appendMs} ms` +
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
