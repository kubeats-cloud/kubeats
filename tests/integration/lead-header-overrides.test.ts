import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
/*
 * ⚠ THE REAL PARSER, IMPORTED FOR THE REASON `leads.test.ts` IMPORTS IT. The
 * last block of this file takes the overrides OUT of the database the app reads
 * them from and drives them through the actual `parseLeadSheet()`, because
 * "a saved mapping is applied on the next upload" is a claim about the join
 * between a table and a parser — and two halves that are each proved alone can
 * still fail to meet. `validation/lead.ts` is pure and imports only zod.
 */
import {
  parseLeadSheet,
  type LeadField,
  type LeadHeaderOverrides,
} from "@/lib/validation/lead";

/**
 * Migration 0096's behavioural half.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY 0096's OWN DO-BLOCK IS NOT ENOUGH. That
 * block proves the SHAPE — the table, its primary key, both CHECKs, RLS on, one
 * `is_admin()` SELECT policy and no write policy, the function DEFINER and
 * guarded — and it proves the table's merge semantics by round trip. What it
 * structurally CANNOT prove is anything about the FUNCTION's behaviour, because
 * `auth.uid()` is NULL during a migration: `public.is_admin()` is therefore
 * false, and `set_lead_header_overrides()` raises its own guard before reaching
 * a line worth testing. 0096 §4 says so in those words.
 *
 * So the five things only a real session can establish:
 *
 *   1. an admin can save a mapping, and read it back;
 *   2. a REP cannot read the table at all, and cannot write through the RPC;
 *   3. the save MERGES — a second call naming one heading leaves the others;
 *   4. the CHECK refuses a field_key that is not a lead field, even though the
 *      dropdown could never produce one;
 *   5. a saved override is applied by `parseLeadSheet()` on the next upload,
 *      which is the whole user-visible point of the feature.
 *
 * SELF-SKIPPING, like every suite in this directory: without the three
 * environment variables there is no project to talk to, so it skips rather than
 * failing a pipeline that was never given credentials.
 *
 * ⚠ IT TOUCHES NO LEAD AND NO SOURCE. Unlike `leads.test.ts`, nothing here
 * calls `replace_leads()`, so this suite does NOT destroy a snapshot and is
 * safe against any database the three variables point at. Its own override rows
 * are tagged and removed in `afterAll`.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:hdr:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/*
 * ⚠ TAGGED HEADINGS, so this suite cannot collide with a real mapping or with
 * a parallel run of itself. They are lower-cased and space-collapsed because
 * `lead_header_overrides_key_normalised` refuses anything else — which is the
 * CHECK doing its job on the test's own fixture.
 */
const H_MOBILE = `${tag} mobile no`;
const H_PROGRAM = `${tag} course`;
const H_IGNORED = `${tag} lead score`;
const ALL_HEADINGS = [H_MOBILE, H_PROGRAM, H_IGNORED];

suite("0096 lead_header_overrides: RLS, the merge and the next parse", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let rep: SupabaseClient;
  let adminId = "";

  const makeUser = async (
    role: "admin" | "rep",
    campusId: string | null,
  ) => {
    const email = `${crypto.randomUUID()}@example.test`;
    const password = `Test-${crypto.randomUUID()}-aA1!`;
    const created = await service.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) throw created.error;
    const id = created.data.user.id;
    users.push(id);
    const profile = await service.from("profiles").upsert({
      id,
      name: `${tag} ${role}`,
      role,
      campus_id: campusId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    const campus = campuses.data?.[0]?.id ?? "";
    if (!campus) throw new Error("No campus to put the test rep on.");

    // An admin has no campus (FO021); a rep has one.
    const adminUser = await makeUser("admin", null);
    const repUser = await makeUser("rep", campus);
    admin = adminUser.client;
    adminId = adminUser.id;
    rep = repUser.client;
  });

  afterAll(async () => {
    if (!configured) return;
    await service.from("lead_header_overrides").delete().in("normalised_header", ALL_HEADINGS);

    /*
     * The profile row as well as the auth user, through `delete_member()` —
     * `leads.test.ts`'s teardown records at length why a direct delete from
     * `profiles` cannot work (0063's statement-level append-only trigger fires
     * on the cascade) and why one profile per run survives: the RPC refuses the
     * caller themselves.
     */
    for (const id of users) {
      if (id === adminId) continue;
      const removed = await admin.rpc("delete_member", { p_member: id });
      if (removed.error) {
        console.warn(
          `[lead-header-overrides.test] delete_member(${id}) failed: ${removed.error.message}`,
        );
      }
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* 1. An admin saves and reads back                                   */
  /* ---------------------------------------------------------------- */

  it("saves a mapping and reports how many rows it wrote", async () => {
    const saved = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [
        { header: H_MOBILE, field: "mobile" },
        { header: H_PROGRAM, field: "programs" },
        // ⚠ A REMEMBERED "DO NOT IMPORT", which is an ANSWER and not an
        // absence — without it the confirm screen re-flags this column on every
        // upload until the admin learns to click past the panel.
        { header: H_IGNORED, field: null },
      ],
    });

    expect(saved.error).toBeNull();
    expect(saved.data).toBe(3);
  });

  it("reads its own mapping back, nulls and all", async () => {
    const read = await admin
      .from("lead_header_overrides")
      .select("normalised_header, field_key, updated_by")
      .in("normalised_header", ALL_HEADINGS)
      .order("normalised_header");

    expect(read.error).toBeNull();
    const rows = read.data ?? [];
    expect(rows).toHaveLength(3);

    const byHeader = new Map(rows.map((r) => [r.normalised_header, r.field_key]));
    expect(byHeader.get(H_MOBILE)).toBe("mobile");
    expect(byHeader.get(H_PROGRAM)).toBe("programs");
    // Present, and null — the two are different facts and the parser needs both.
    expect(byHeader.get(H_IGNORED)).toBeNull();

    // Stamped with whoever answered, so a mapping can be traced to a person.
    for (const row of rows) expect(row.updated_by).toBe(adminId);
  });

  /* ---------------------------------------------------------------- */
  /* 2. A rep reaches none of it                                        */
  /* ---------------------------------------------------------------- */

  /*
   * ⚠ ZERO ROWS, NOT AN ERROR, AND THAT IS WHAT RLS DOES. The SELECT policy is
   * a bare `is_admin()`, so a rep's query matches nothing and comes back empty
   * rather than refused — the same shape `leads_select` produces for a rep in
   * 0078. An empty result is the assertion.
   */
  it("shows a rep nothing at all", async () => {
    const read = await rep
      .from("lead_header_overrides")
      .select("normalised_header, field_key")
      .in("normalised_header", ALL_HEADINGS);

    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
  });

  /*
   * ⚠ AND THE RPC REFUSES THEM TOO, which is the half that actually matters.
   * `set_lead_header_overrides()` is SECURITY DEFINER — forced, because the
   * table has no write policy for an INVOKER function to pass through — so RLS
   * is NOT what stops a rep here: the `is_admin()` guard in the body is. If
   * that guard were ever dropped, the read test above would still pass and this
   * one would not, which is exactly why both are here.
   */
  it("refuses a rep's attempt to write through the RPC", async () => {
    const attempt = await rep.rpc("set_lead_header_overrides", {
      p_overrides: [{ header: `${tag} smuggled`, field: "mobile" }],
    });

    expect(attempt.error).not.toBeNull();
    expect(attempt.error?.message).toContain("Only an admin");

    // And nothing landed.
    const check = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .eq("normalised_header", `${tag} smuggled`);
    expect(check.data).toEqual([]);
  });

  it("gives a rep no direct write either, policy or grant", async () => {
    const direct = await rep
      .from("lead_header_overrides")
      .insert({ normalised_header: `${tag} direct`, field_key: "mobile" });
    expect(direct.error).not.toBeNull();

    const check = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .eq("normalised_header", `${tag} direct`);
    expect(check.data).toEqual([]);
  });

  /*
   * ⚠ NOT EVEN AN ADMIN MAY WRITE DIRECTLY. The table has NO write policy of
   * any kind (0096 §2), so the RPC is the only door — which is what makes the
   * function's validation and its `updated_by` stamp unavoidable rather than
   * merely conventional. An admin-only write policy would have let a client
   * bypass both.
   */
  it("gives even an admin no direct write, so the RPC is the only door", async () => {
    const direct = await admin
      .from("lead_header_overrides")
      .insert({ normalised_header: `${tag} admin direct`, field_key: "mobile" });
    expect(direct.error).not.toBeNull();

    const check = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .eq("normalised_header", `${tag} admin direct`);
    expect(check.data).toEqual([]);
  });

  /* ---------------------------------------------------------------- */
  /* 3. The save MERGES                                                 */
  /* ---------------------------------------------------------------- */

  /*
   * ⚠ THE BUG SHAPE THIS REPLACES. The obvious implementation is "clear the
   * table, insert what was sent", which is 0095 §B's delete-then-insert failure
   * with a wider blast radius: a payload carrying ONE column's answer would
   * forget every heading the system had ever been taught, and the admin would
   * be told the save succeeded. 0096 §4g asserts there is no DELETE in the body
   * at all; this proves the consequence.
   */
  it("leaves headings the payload does not name alone", async () => {
    const again = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [{ header: H_MOBILE, field: "city" }],
    });
    expect(again.error).toBeNull();
    expect(again.data).toBe(1);

    const read = await admin
      .from("lead_header_overrides")
      .select("normalised_header, field_key")
      .in("normalised_header", ALL_HEADINGS);
    expect(read.error).toBeNull();

    const byHeader = new Map(
      (read.data ?? []).map((r) => [r.normalised_header, r.field_key]),
    );
    // Re-answered.
    expect(byHeader.get(H_MOBILE)).toBe("city");
    // Untouched, which is the whole assertion.
    expect(byHeader.get(H_PROGRAM)).toBe("programs");
    expect(byHeader.has(H_IGNORED)).toBe(true);
    expect(byHeader.get(H_IGNORED)).toBeNull();
  });

  it("re-answers a heading in place rather than duplicating it", async () => {
    const restored = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [{ header: H_MOBILE, field: "mobile" }],
    });
    expect(restored.error).toBeNull();

    const read = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .eq("normalised_header", H_MOBILE);
    expect(read.data).toHaveLength(1);
  });

  /*
   * ⚠ TWO COLUMNS CAN CARRY ONE HEADING — a merged cell leaves a copy behind,
   * and the mapping table has one row per COLUMN. Without the `distinct on` in
   * 0096 §3 this payload raises 'ON CONFLICT DO UPDATE command cannot affect
   * row a second time', a 21000 no admin could act on. The RPC prefers a real
   * field to a "do not import", so mapping either copy is what gets remembered.
   */
  it("survives the same heading twice in one payload", async () => {
    const saved = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [
        { header: H_PROGRAM, field: null },
        { header: H_PROGRAM, field: "programs" },
      ],
    });

    expect(saved.error).toBeNull();
    expect(saved.data).toBe(1);

    const read = await service
      .from("lead_header_overrides")
      .select("field_key")
      .eq("normalised_header", H_PROGRAM);
    expect(read.data).toHaveLength(1);
    expect(read.data?.[0]?.field_key).toBe("programs");
  });

  /* ---------------------------------------------------------------- */
  /* 4. The CHECK holds against a forged payload                        */
  /* ---------------------------------------------------------------- */

  /*
   * ⚠ REFUSED, NOT SKIPPED, AND THAT IS DELIBERATE. The dropdown offers the
   * nineteen fields, so an unknown `field_key` can only mean a forged call —
   * and 23514 naming the constraint is the honest answer to one. Swallowing it
   * would let a forged payload look like a successful save. (The server action
   * drops such an entry before it ever gets here, which is why a real admin can
   * never see this error.)
   */
  it("refuses a field_key that is not a lead field", async () => {
    const bad = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [{ header: `${tag} bad`, field: "lead_score" }],
    });

    expect(bad.error).not.toBeNull();

    const check = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .eq("normalised_header", `${tag} bad`);
    expect(check.data).toEqual([]);
  });

  /*
   * ⚠ AND THE WHOLE PAYLOAD GOES WITH IT. One statement, so a batch containing
   * one bad entry writes none of it — which is the transactional half of
   * "set_lead_header_overrides is ONE statement" and the reason it is not a
   * loop.
   */
  it("writes none of a payload when one entry is invalid", async () => {
    const bad = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [
        { header: `${tag} good one`, field: "city" },
        { header: `${tag} bad two`, field: "not_a_field" },
      ],
    });
    expect(bad.error).not.toBeNull();

    const check = await service
      .from("lead_header_overrides")
      .select("normalised_header")
      .in("normalised_header", [`${tag} good one`, `${tag} bad two`]);
    expect(check.data).toEqual([]);
  });

  it("refuses a payload that is not an array", async () => {
    const bad = await admin.rpc("set_lead_header_overrides", {
      p_overrides: { header: H_MOBILE, field: "mobile" },
    });
    expect(bad.error).not.toBeNull();
    expect(bad.error?.message).toContain("could not be read");
  });

  it("accepts an empty payload as a no-op rather than a failure", async () => {
    // The confirm screen calls this on every Replace, and a file whose every
    // column resolved by exact alias has nothing worth remembering.
    const none = await admin.rpc("set_lead_header_overrides", { p_overrides: [] });
    expect(none.error).toBeNull();
    expect(none.data).toBe(0);
  });

  it("skips a blank heading instead of failing the save around it", async () => {
    const saved = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [
        { header: "   ", field: "city" },
        { header: H_IGNORED, field: null },
      ],
    });
    expect(saved.error).toBeNull();
    // One written, not two — and the admin's good answer was not lost to the
    // stray entry beside it.
    expect(saved.data).toBe(1);
  });

  /* ---------------------------------------------------------------- */
  /* 5. The next upload needs no mapping                                */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE JOIN, END TO END: the table the app reads, through the parser the app
   * parses with.
   *
   * Everything above proves the database half. This proves the thing a client
   * would actually notice — that having answered once, the same export imports
   * its Mobile column without being asked again. The overrides are READ OUT of
   * Postgres as the manage page reads them, turned into the Map the parser
   * takes, and driven through the real `parseLeadSheet()`.
   *
   * ⚠ AND IT IS A FIRST PARSE, WITH NO CONFIRMED PLAN. That is the point: a
   * saved override resolves rows immediately, exactly as an exact alias does,
   * because somebody has already answered for it. A keyword SUGGESTION would
   * not — it waits for the confirm screen. The two cases are side by side below
   * so the distinction cannot be quietly collapsed.
   */
  it("applies a saved override on the next parse, with no plan", async () => {
    // Re-assert the fixture: earlier cases in this file have moved H_MOBILE
    // around, and a test that depends on another test's last write is a test
    // that breaks when somebody reorders the file.
    const saved = await admin.rpc("set_lead_header_overrides", {
      p_overrides: [
        { header: H_MOBILE, field: "mobile" },
        { header: H_IGNORED, field: null },
      ],
    });
    expect(saved.error).toBeNull();

    const read = await admin
      .from("lead_header_overrides")
      .select("normalised_header, field_key")
      .in("normalised_header", ALL_HEADINGS);
    expect(read.error).toBeNull();

    const overrides: LeadHeaderOverrides = new Map(
      (read.data ?? []).map((row) => [
        row.normalised_header,
        (row.field_key ?? null) as LeadField | null,
      ]),
    );

    const grid = [
      ["Registered Name", "SOU", H_MOBILE, H_IGNORED],
      ["Asha Rao", "Google Ads", "`+91-9876543210", "88"],
    ];

    const parsed = parseLeadSheet(grid, overrides);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // The remembered mapping imported the column, on the first pass.
    expect(parsed.rows[0].mobile).toBe("+91-9876543210");
    expect(parsed.rows[0].name).toBe("Asha Rao");

    const columns = new Map(parsed.columns.map((c) => [c.normalisedHeader, c]));
    expect(columns.get(H_MOBILE)?.source).toBe("override");
    expect(columns.get(H_MOBILE)?.field).toBe("mobile");

    // And the remembered "no" is still a remembered no: unmapped, but marked as
    // an ANSWER, so the confirm screen does not flag it again.
    expect(columns.get(H_IGNORED)?.field).toBeNull();
    expect(columns.get(H_IGNORED)?.source).toBe("override");
  });

  /*
   * The contrast case, in the same file so neither can drift: with NO override
   * stored, a heading the keyword layer can place is SUGGESTED and imports
   * nothing until the admin confirms it.
   */
  it("still withholds a keyword suggestion that nobody has answered for", async () => {
    const grid = [
      ["Registered Name", "SOU", "Mobile No"],
      ["Asha Rao", "Google Ads", "`+91-9876543210"],
    ];

    const parsed = parseLeadSheet(grid, new Map());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const column = parsed.columns.find((c) => c.normalisedHeader === "mobile no");
    expect(column?.source).toBe("keyword");
    expect(column?.field).toBe("mobile");
    // Suggested on screen, and deliberately not imported yet.
    expect(parsed.rows[0].mobile).toBeNull();
  });
});
