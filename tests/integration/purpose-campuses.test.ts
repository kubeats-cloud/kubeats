import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:purpose-campus:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

suite("0077 purpose campus RLS and RPC", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let campusA = "";
  let campusB = "";
  let purposeId = "";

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

  beforeAll(async () => {
    const campuses = await service
      .from("campuses")
      .select("id")
      .eq("active", true)
      .limit(2);
    if (campuses.error || !campuses.data || campuses.data.length < 2) {
      throw new Error("0077 integration coverage needs two active campuses");
    }
    [campusA, campusB] = campuses.data.map((row) => row.id);
    admin = await makeUser("admin", null);
    repA = await makeUser("rep", campusA);
    repB = await makeUser("rep", campusB);

    const created = await service
      .from("purposes")
      .insert({
        label: tag,
        activity: "meeting",
        lifecycle: null,
        is_global: true,
      })
      .select("id")
      .single();
    if (created.error) throw created.error;
    purposeId = created.data.id;
  });

  afterAll(async () => {
    if (purposeId) await service.from("purposes").delete().eq("id", purposeId);
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  it("lets only an admin replace the scope and rejects empty or unknown campus lists", async () => {
    const repAttempt = await repA.rpc("set_purpose_campuses", {
      p_purpose_id: purposeId,
      p_is_global: false,
      p_campus_ids: [campusA],
    });
    expect(repAttempt.error?.code).toBe("42501");

    const empty = await admin.rpc("set_purpose_campuses", {
      p_purpose_id: purposeId,
      p_is_global: false,
      p_campus_ids: [],
    });
    expect(empty.error).not.toBeNull();

    const unknown = await admin.rpc("set_purpose_campuses", {
      p_purpose_id: purposeId,
      p_is_global: false,
      p_campus_ids: ["00000000-0000-4000-8000-000000000000"],
    });
    expect(unknown.error).not.toBeNull();

    const saved = await admin.rpc("set_purpose_campuses", {
      p_purpose_id: purposeId,
      p_is_global: false,
      p_campus_ids: [campusA, campusB],
    });
    expect(saved.error).toBeNull();
  });

  it("shows junction rows only for a rep's own campus while an admin sees all", async () => {
    const [a, b, all] = await Promise.all([
      repA.from("purpose_campuses").select("campus_id").eq("purpose_id", purposeId),
      repB.from("purpose_campuses").select("campus_id").eq("purpose_id", purposeId),
      admin.from("purpose_campuses").select("campus_id").eq("purpose_id", purposeId),
    ]);
    expect(a.data?.map((row) => row.campus_id)).toEqual([campusA]);
    expect(b.data?.map((row) => row.campus_id)).toEqual([campusB]);
    expect(new Set(all.data?.map((row) => row.campus_id))).toEqual(new Set([campusA, campusB]));
  });

  it("global mode removes every junction row atomically", async () => {
    const saved = await admin.rpc("set_purpose_campuses", {
      p_purpose_id: purposeId,
      p_is_global: true,
      p_campus_ids: [campusA],
    });
    expect(saved.error).toBeNull();
    const [purpose, links] = await Promise.all([
      service.from("purposes").select("is_global").eq("id", purposeId).single(),
      service.from("purpose_campuses").select("campus_id").eq("purpose_id", purposeId),
    ]);
    expect(purpose.data?.is_global).toBe(true);
    expect(links.data).toEqual([]);
  });
});
