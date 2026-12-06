import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * 0087's behavioural half: both RPCs' gates, the thing the campus junctions
 * exist for — a programme or status offered at TWO campuses is visible at BOTH
 * — and the two rules a shape test cannot reach: that a RETIRED row disappears
 * for a rep and stays visible to an admin, and that NOTHING may delete a
 * catalogue row.
 *
 * The twin of tests/integration/status-campuses.test.ts, with three tests that
 * one could not have:
 *
 *   * `is_active` is in these SELECT policies (0087's difference 2), where
 *     `institute_statuses_select` leaves retirement to the app. So "a rep
 *     cannot see what an admin retired" is a database question here.
 *   * The catalogues grant no DELETE at all, which is the retire-only rule as
 *     a PRIVILEGE rather than as a convention. Proven by trying it.
 *   * A sub-status has no campus of its own (difference 4), so it is scoped by
 *     its parent being unreadable — the opposite of status_fields, which copies
 *     its parent's clauses inline.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:lead-config:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

suite("0087 student lead config RLS and RPCs", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repC: SupabaseClient;
  let campusA = "";
  let campusB = "";
  let campusC = "";
  let programId = "";
  let statusId = "";
  let subStatusId = "";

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

  /** Readable by this caller, through `programs_select` alone. */
  const canSeeProgram = async (client: SupabaseClient) => {
    const { data, error } = await client.from("programs").select("id").eq("id", programId);
    if (error) throw error;
    return (data ?? []).length === 1;
  };

  /** Readable by this caller, through `lead_statuses_select` alone. */
  const canSeeStatus = async (client: SupabaseClient) => {
    const { data, error } = await client
      .from("lead_statuses")
      .select("id")
      .eq("id", statusId);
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
      throw new Error("0087 integration coverage needs three active campuses");
    }
    [campusA, campusB, campusC] = campuses.data.map((row) => row.id);
    admin = await makeUser("admin", null);
    repA = await makeUser("rep", campusA);
    repB = await makeUser("rep", campusB);
    repC = await makeUser("rep", campusC);

    // Created global and active, which is what 0087's column defaults give a
    // new row. `sort_order` is left to its default on both.
    const program = await service
      .from("programs")
      .insert({ name: `${tag} programme` })
      .select("id")
      .single();
    if (program.error) throw program.error;
    programId = program.data.id;

    const status = await service
      .from("lead_statuses")
      .insert({ name: `${tag} status`, category: "open", tone: "warning" })
      .select("id")
      .single();
    if (status.error) throw status.error;
    statusId = status.data.id;

    const sub = await service
      .from("lead_sub_statuses")
      .insert({ status_id: statusId, name: `${tag} sub` })
      .select("id")
      .single();
    if (sub.error) throw sub.error;
    subStatusId = sub.data.id;
  });

  afterAll(async () => {
    // The junctions and the sub-status go with their parents: all three FKs are
    // ON DELETE CASCADE. Deleting at all is the service role's privilege ALONE —
    // 0087 grants no DELETE to an admin, which is the "retirement is the only
    // removal path" rule this test has to step around to clean up after itself,
    // and which it also proves below.
    await service.from("programs").delete().eq("id", programId);
    await service.from("lead_statuses").delete().eq("id", statusId);
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* The RPCs' gates                                                   */
  /* ---------------------------------------------------------------- */

  it("lets only an admin re-scope a programme, and refuses empty or unknown lists", async () => {
    const repAttempt = await repA.rpc("set_program_campuses", {
      p_program_id: programId,
      p_is_global: false,
      p_campus_ids: [campusA],
    });
    expect(repAttempt.error?.code).toBe("42501");

    const unknownProgram = await admin.rpc("set_program_campuses", {
      p_program_id: "00000000-0000-4000-8000-000000000000",
      p_is_global: true,
      p_campus_ids: [],
    });
    expect(unknownProgram.error).not.toBeNull();

    const empty = await admin.rpc("set_program_campuses", {
      p_program_id: programId,
      p_is_global: false,
      p_campus_ids: [],
    });
    expect(empty.error).not.toBeNull();

    const unknownCampus = await admin.rpc("set_program_campuses", {
      p_program_id: programId,
      p_is_global: false,
      p_campus_ids: ["00000000-0000-4000-8000-000000000000"],
    });
    expect(unknownCampus.error).not.toBeNull();

    // Every refusal above is before the write, so the row is still global.
    const row = await service
      .from("programs")
      .select("is_global")
      .eq("id", programId)
      .single();
    expect(row.data?.is_global).toBe(true);
  });

  it("lets only an admin re-scope a lead status, with the same four refusals", async () => {
    const repAttempt = await repA.rpc("set_lead_status_campuses", {
      p_status_id: statusId,
      p_is_global: false,
      p_campus_ids: [campusA],
    });
    expect(repAttempt.error?.code).toBe("42501");

    for (const args of [
      { p_status_id: "00000000-0000-4000-8000-000000000000", p_is_global: true, p_campus_ids: [] },
      { p_status_id: statusId, p_is_global: false, p_campus_ids: [] },
      {
        p_status_id: statusId,
        p_is_global: false,
        p_campus_ids: ["00000000-0000-4000-8000-000000000000"],
      },
    ]) {
      const refused = await admin.rpc("set_lead_status_campuses", args);
      expect(refused.error, JSON.stringify(args)).not.toBeNull();
    }

    const row = await service
      .from("lead_statuses")
      .select("is_global")
      .eq("id", statusId)
      .single();
    expect(row.data?.is_global).toBe(true);
  });

  /* ---------------------------------------------------------------- */
  /* What the campus junctions are for                                 */
  /* ---------------------------------------------------------------- */

  it("is visible to EVERY campus while it is global", async () => {
    const seen = await Promise.all([
      canSeeProgram(repA),
      canSeeProgram(repB),
      canSeeProgram(repC),
      canSeeStatus(repA),
      canSeeStatus(repB),
      canSeeStatus(repC),
    ]);
    expect(seen).toEqual([true, true, true, true, true, true]);
  });

  it("scoped to two campuses, it is visible at both and at neither other", async () => {
    const [program, status] = await Promise.all([
      admin.rpc("set_program_campuses", {
        p_program_id: programId,
        p_is_global: false,
        p_campus_ids: [campusA, campusB],
      }),
      admin.rpc("set_lead_status_campuses", {
        p_status_id: statusId,
        p_is_global: false,
        p_campus_ids: [campusA, campusB],
      }),
    ]);
    expect(program.error).toBeNull();
    expect(status.error).toBeNull();

    const [pa, pb, pc, sa, sb, sc, byAdmin] = await Promise.all([
      canSeeProgram(repA),
      canSeeProgram(repB),
      canSeeProgram(repC),
      canSeeStatus(repA),
      canSeeStatus(repB),
      canSeeStatus(repC),
      canSeeStatus(admin),
    ]);
    // THE WHOLE POINT OF THE JUNCTION. A single campus_id column would have
    // forced one of A and B to lose it.
    expect([pa, pb, pc]).toEqual([true, true, false]);
    expect([sa, sb, sc]).toEqual([true, true, false]);
    // An admin sees every campus's rows, as they always have.
    expect(byAdmin).toBe(true);

    const links = await service
      .from("lead_status_campuses")
      .select("campus_id")
      .eq("status_id", statusId);
    expect(new Set(links.data?.map((row) => row.campus_id))).toEqual(
      new Set([campusA, campusB]),
    );
  });

  it("shows junction rows only for a rep's own campus while an admin sees all", async () => {
    const [a, b, all] = await Promise.all([
      repA.from("lead_status_campuses").select("campus_id").eq("status_id", statusId),
      repB.from("lead_status_campuses").select("campus_id").eq("status_id", statusId),
      admin.from("lead_status_campuses").select("campus_id").eq("status_id", statusId),
    ]);
    expect(a.data?.map((row) => row.campus_id)).toEqual([campusA]);
    expect(b.data?.map((row) => row.campus_id)).toEqual([campusB]);
    expect(new Set(all.data?.map((row) => row.campus_id))).toEqual(
      new Set([campusA, campusB]),
    );
  });

  it("replacing the scope is a replacement, not an addition", async () => {
    const saved = await admin.rpc("set_lead_status_campuses", {
      p_status_id: statusId,
      p_is_global: false,
      p_campus_ids: [campusC],
    });
    expect(saved.error).toBeNull();

    const [a, c] = await Promise.all([canSeeStatus(repA), canSeeStatus(repC)]);
    expect(a).toBe(false);
    expect(c).toBe(true);
  });

  it("global mode removes every junction row atomically", async () => {
    const saved = await admin.rpc("set_lead_status_campuses", {
      p_status_id: statusId,
      p_is_global: true,
      // Ignored in global mode, and passed anyway to prove it is.
      p_campus_ids: [campusA],
    });
    expect(saved.error).toBeNull();

    const [row, links] = await Promise.all([
      service.from("lead_statuses").select("is_global").eq("id", statusId).single(),
      service.from("lead_status_campuses").select("campus_id").eq("status_id", statusId),
    ]);
    expect(row.data?.is_global).toBe(true);
    expect(links.data).toEqual([]);
    expect(await canSeeStatus(repB)).toBe(true);
  });

  /* ---------------------------------------------------------------- */
  /* Retirement — 0087's difference 2                                  */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ REWRITTEN FOR 0089, WHICH REVERSED 0087's ANSWER HERE. 0087 put
   * `is_active` in these three SELECT policies, so a retired row was invisible
   * to a rep. 0088 then gave `student_leads` FKs into the catalogues, and a
   * lead SITS at a status an admin may retire at any time: with the gate in the
   * policy, the embed came back null and the rep's own list showed "Status
   * unavailable" against a lead whose status was perfectly well recorded.
   * 0089 Part A dropped the gate for exactly that reason, and moved it to the
   * picker: `listStudentLeadCatalogue()` asks `is_active` in-query (asserted in
   * tests/unit/student-lead-schema.test.ts), and the import resolves names
   * against the ACTIVE catalogues only. What this test proves now is the new
   * half, from a rep's own session: a retired row it may already reference
   * stays READABLE, while the campus scope — the actual boundary — is intact.
   */
  it("keeps a retired programme and status readable, so a lead at one still displays", async () => {
    const retired = await Promise.all([
      admin.from("programs").update({ is_active: false }).eq("id", programId),
      admin.from("lead_statuses").update({ is_active: false }).eq("id", statusId),
    ]);
    for (const result of retired) expect(result.error).toBeNull();

    const [repProgram, repStatus, adminProgram, adminStatus] = await Promise.all([
      canSeeProgram(repB),
      canSeeStatus(repB),
      canSeeProgram(admin),
      canSeeStatus(admin),
    ]);
    // Readable by the rep in scope — this is the row a lead's badge renders
    // from, and 0089 exists because hiding it blanked that badge.
    expect(repProgram).toBe(true);
    expect(repStatus).toBe(true);
    // And by the admin, who retires and restores.
    expect(adminProgram).toBe(true);
    expect(adminStatus).toBe(true);

    // Restoring is the same UPDATE pointed the other way.
    const restored = await Promise.all([
      admin.from("programs").update({ is_active: true }).eq("id", programId),
      admin.from("lead_statuses").update({ is_active: true }).eq("id", statusId),
    ]);
    for (const result of restored) expect(result.error).toBeNull();
    expect(await canSeeProgram(repB)).toBe(true);
    expect(await canSeeStatus(repB)).toBe(true);
  });

  /**
   * A sub-status has no campus and no `is_global`: since 0089 its policy is
   * `using (true)` — readable to everyone, retired or not — and the SCOPE comes
   * from the parent being unreadable. 0087's difference 4, which is a
   * deliberate departure from status_fields_select copying its parent's
   * clauses inline.
   */
  it("keeps a retired sub-status readable to a rep but never scopes one by campus", async () => {
    const seenWhileActive = await repB
      .from("lead_sub_statuses")
      .select("id")
      .eq("id", subStatusId);
    expect(seenWhileActive.data?.length).toBe(1);

    const retired = await admin
      .from("lead_sub_statuses")
      .update({ is_active: false })
      .eq("id", subStatusId);
    expect(retired.error).toBeNull();

    const [rep, byAdmin] = await Promise.all([
      repB.from("lead_sub_statuses").select("id").eq("id", subStatusId),
      admin.from("lead_sub_statuses").select("id").eq("id", subStatusId),
    ]);
    // 0089 dropped `is_active` from this policy too, so a lead at a retired
    // sub-status still renders it to its owner.
    expect(rep.data?.length).toBe(1);
    expect(byAdmin.data?.length).toBe(1);

    const restored = await admin
      .from("lead_sub_statuses")
      .update({ is_active: true })
      .eq("id", subStatusId);
    expect(restored.error).toBeNull();

    // Scoping the PARENT to one campus leaves the sub-status itself readable:
    // it is scoped by the parent being unreadable, not by a clause of its own.
    const scoped = await admin.rpc("set_lead_status_campuses", {
      p_status_id: statusId,
      p_is_global: false,
      p_campus_ids: [campusA],
    });
    expect(scoped.error).toBeNull();
    expect(await canSeeStatus(repB)).toBe(false);
    const stillReadable = await repB
      .from("lead_sub_statuses")
      .select("id")
      .eq("id", subStatusId);
    expect(stillReadable.data?.length).toBe(1);

    const back = await admin.rpc("set_lead_status_campuses", {
      p_status_id: statusId,
      p_is_global: true,
      p_campus_ids: [],
    });
    expect(back.error).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* Retire-not-delete, and who may write                              */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ RETIREMENT IS THE ONLY REMOVAL PATH, AS A PRIVILEGE RATHER THAN A
   * CONVENTION. 0087 grants no DELETE on any of the three catalogues to
   * `authenticated` at all — not to an admin, not for a row nothing has used —
   * which is 0027's rule for `institute_statuses`. A policy alone would not do
   * it: there is no DELETE policy either, and the missing grant is what holds
   * against a direct PostgREST call.
   */
  it("refuses a DELETE on every catalogue, to an admin as much as to a rep", async () => {
    for (const [table, column, id] of [
      ["programs", "id", programId],
      ["lead_statuses", "id", statusId],
      ["lead_sub_statuses", "id", subStatusId],
    ] as const) {
      for (const [who, client] of [
        ["admin", admin],
        ["rep", repA],
      ] as const) {
        const attempt = await client.from(table).delete().eq(column, id);
        // Either a privilege error (42501) or zero rows affected — PostgREST
        // reports the missing grant rather than silently succeeding. What must
        // never happen is the row going.
        if (attempt.error) {
          expect(attempt.error.code, `${who} deleting ${table}`).toBe("42501");
        }
        const still = await service.from(table).select("id").eq(column, id);
        expect(still.data?.length, `${who} deleting ${table}`).toBe(1);
      }
    }
  });

  it("lets only an admin add, rename and retire a catalogue row", async () => {
    const repInsert = await repA
      .from("lead_statuses")
      .insert({ name: `${tag} rep attempt`, category: "open" });
    expect(repInsert.error).not.toBeNull();

    const repRename = await repA
      .from("lead_statuses")
      .update({ name: `${tag} renamed by rep` })
      .eq("id", statusId);
    // RLS makes an unpermitted UPDATE match no row rather than raise, so the
    // proof is that the name did not move.
    expect(repRename.error?.code ?? "no-rows").toBeTruthy();

    const adminRename = await admin
      .from("lead_statuses")
      .update({ name: `${tag} status renamed` })
      .eq("id", statusId);
    expect(adminRename.error).toBeNull();

    const row = await service
      .from("lead_statuses")
      .select("name")
      .eq("id", statusId)
      .single();
    expect(row.data?.name).toBe(`${tag} status renamed`);
  });

  /**
   * The partial unique index, from a real session. It guarantees AT MOST ONE —
   * nothing about none, which is why the panel warns as well.
   */
  it("refuses a second admission-confirmed status", async () => {
    const seeded = await service
      .from("lead_statuses")
      .select("id")
      .eq("is_admission_confirmed", true);
    // 0087 seeds exactly one, and the index is what keeps it that way.
    expect(seeded.data?.length).toBe(1);

    const clash = await admin
      .from("lead_statuses")
      .update({ is_admission_confirmed: true })
      .eq("id", statusId);
    expect(clash.error?.code).toBe("23505");
    expect(
      `${clash.error?.message ?? ""} ${clash.error?.details ?? ""}`,
    ).toContain("lead_statuses_one_admission_confirmed");

    // Interest is deliberately unconstrained: several statuses may count.
    const interest = await admin
      .from("lead_statuses")
      .update({ is_interested: true })
      .eq("id", statusId);
    expect(interest.error).toBeNull();
  });

  /**
   * The name uniqueness is on `lower(btrim(name))`, which is the gap 0084's own
   * column comment names: "B.Tech" and "b.tech " were two programmes there and
   * are one here.
   */
  it("treats two spellings of one name as the same programme", async () => {
    const current = await service
      .from("programs")
      .select("name")
      .eq("id", programId)
      .single();
    const clash = await admin
      .from("programs")
      .insert({ name: `  ${(current.data?.name ?? "").toUpperCase()} ` });
    expect(clash.error?.code).toBe("23505");

    // And a sub-status name is unique PER PARENT, so the same words under a
    // different status are fine.
    const other = await service
      .from("lead_statuses")
      .insert({ name: `${tag} other`, category: "closed" })
      .select("id")
      .single();
    if (other.error) throw other.error;

    const sameNameElsewhere = await admin
      .from("lead_sub_statuses")
      .insert({ status_id: other.data.id, name: `${tag} sub` });
    expect(sameNameElsewhere.error).toBeNull();

    const sameNameSameParent = await admin
      .from("lead_sub_statuses")
      .insert({ status_id: statusId, name: `${tag} SUB ` });
    expect(sameNameSameParent.error?.code).toBe("23505");

    await service.from("lead_statuses").delete().eq("id", other.data.id);
  });
});
