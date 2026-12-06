import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * 0086's behavioural half: the RPC's gate, and the thing the whole migration
 * exists for — a status offered at TWO campuses is visible at BOTH.
 *
 * The twin of tests/integration/purpose-campuses.test.ts, with one test 0077's
 * could not have: purposes are filtered in TypeScript, so 0077 only had to
 * prove the junction's own RLS. Statuses are filtered by
 * institute_statuses_select, so what matters here is whether a REP READING THE
 * VOCABULARY sees the row at all — which is exactly what
 * listStatusCatalogue() does, with no filter of its own.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:status-campus:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

suite("0086 status campus RLS and RPC", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repC: SupabaseClient;
  let campusA = "";
  let campusB = "";
  let campusC = "";

  const makeUser = async (role: "admin" | "rep", campusId: string | null) => {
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
    return client;
  };

  /** Readable by this caller, through institute_statuses_select alone. */
  const canSee = async (client: SupabaseClient) => {
    const { data, error } = await client
      .from("institute_statuses")
      .select("status")
      .eq("status", tag);
    if (error) throw error;
    return (data ?? []).length === 1;
  };

  beforeAll(async () => {
    const campuses = await service
      .from("campuses")
      .select("id")
      .eq("active", true)
      .limit(3);
    if (campuses.error || !campuses.data || campuses.data.length < 3) {
      throw new Error("0086 integration coverage needs three active campuses");
    }
    [campusA, campusB, campusC] = campuses.data.map((row) => row.id);
    admin = await makeUser("admin", null);
    repA = await makeUser("rep", campusA);
    repB = await makeUser("rep", campusB);
    repC = await makeUser("rep", campusC);

    // Created global, which is the default and what section 1 of 0086 gives a
    // new row. sort_order is left to its default (0026).
    const created = await service.from("institute_statuses").insert({
      status: tag,
      category: "open",
      tone: "warning",
    });
    if (created.error) throw created.error;
  });

  afterAll(async () => {
    // The junction goes with it: status_campuses_status_fk is ON DELETE
    // CASCADE. Deleting is the service role's privilege alone — 0027 grants no
    // DELETE to an admin, which is the "retirement is the only removal path"
    // rule this test has to step around to clean up after itself.
    await service.from("institute_statuses").delete().eq("status", tag);
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  it("lets only an admin replace the scope, and refuses empty or unknown lists", async () => {
    const repAttempt = await repA.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: [campusA],
    });
    expect(repAttempt.error?.code).toBe("42501");

    const unknownStatus = await admin.rpc("set_status_campuses", {
      p_status: `${tag} nope`,
      p_is_global: true,
      p_campus_ids: [],
    });
    expect(unknownStatus.error).not.toBeNull();

    const empty = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: [],
    });
    expect(empty.error).not.toBeNull();

    const unknownCampus = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: ["00000000-0000-4000-8000-000000000000"],
    });
    expect(unknownCampus.error).not.toBeNull();

    // Every refusal above is before the write, so the status is still global.
    const row = await service
      .from("institute_statuses")
      .select("is_global")
      .eq("status", tag)
      .single();
    expect(row.data?.is_global).toBe(true);
  });

  it("is visible to EVERY campus while it is global", async () => {
    const [a, b, c] = await Promise.all([canSee(repA), canSee(repB), canSee(repC)]);
    expect([a, b, c]).toEqual([true, true, true]);
  });

  it("scoped to two campuses, it is visible at both and at neither other", async () => {
    const saved = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: [campusA, campusB],
    });
    expect(saved.error).toBeNull();

    const [a, b, c, byAdmin] = await Promise.all([
      canSee(repA),
      canSee(repB),
      canSee(repC),
      canSee(admin),
    ]);
    // THE WHOLE POINT OF 0086. Under 0065's single column, one of A and B had
    // to lose it.
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(c).toBe(false);
    // An admin sees every campus's statuses, as they always have.
    expect(byAdmin).toBe(true);

    const links = await service
      .from("status_campuses")
      .select("campus_id")
      .eq("status", tag);
    expect(new Set(links.data?.map((row) => row.campus_id))).toEqual(
      new Set([campusA, campusB]),
    );
  });

  it("shows junction rows only for a rep's own campus while an admin sees all", async () => {
    const [a, b, all] = await Promise.all([
      repA.from("status_campuses").select("campus_id").eq("status", tag),
      repB.from("status_campuses").select("campus_id").eq("status", tag),
      admin.from("status_campuses").select("campus_id").eq("status", tag),
    ]);
    expect(a.data?.map((row) => row.campus_id)).toEqual([campusA]);
    expect(b.data?.map((row) => row.campus_id)).toEqual([campusB]);
    expect(new Set(all.data?.map((row) => row.campus_id))).toEqual(
      new Set([campusA, campusB]),
    );
  });

  it("replacing the scope is a replacement, not an addition", async () => {
    const saved = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: [campusC],
    });
    expect(saved.error).toBeNull();

    const [a, c] = await Promise.all([canSee(repA), canSee(repC)]);
    expect(a).toBe(false);
    expect(c).toBe(true);
  });

  it("global mode removes every junction row atomically", async () => {
    const saved = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: true,
      // Ignored in global mode, and passed anyway to prove it is.
      p_campus_ids: [campusA],
    });
    expect(saved.error).toBeNull();

    const [status, links] = await Promise.all([
      service.from("institute_statuses").select("is_global").eq("status", tag).single(),
      service.from("status_campuses").select("campus_id").eq("status", tag),
    ]);
    expect(status.data?.is_global).toBe(true);
    expect(links.data).toEqual([]);
    expect(await canSee(repB)).toBe(true);
  });

  it("carries a status's dynamic fields with it (status_fields_select)", async () => {
    const field = await service.from("status_fields").insert({
      status: tag,
      field_name: `${tag} outcome`,
      options: ["Yes", "No"],
    });
    if (field.error) throw field.error;

    const scoped = await admin.rpc("set_status_campuses", {
      p_status: tag,
      p_is_global: false,
      p_campus_ids: [campusA, campusB],
    });
    expect(scoped.error).toBeNull();

    const [a, b, c] = await Promise.all([
      repA.from("status_fields").select("id").eq("status", tag),
      repB.from("status_fields").select("id").eq("status", tag),
      repC.from("status_fields").select("id").eq("status", tag),
    ]);
    // 0067 copied 0065's predicate inline, so this is the half that silently
    // drifts if only institute_statuses_select is rewritten.
    expect(a.data?.length).toBe(1);
    expect(b.data?.length).toBe(1);
    expect(c.data?.length).toBe(0);
  });
});
