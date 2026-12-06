import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * 0089's behavioural half: the additive import, and the retired-row read fix.
 *
 * WHAT ONLY A LIVE SESSION CAN PROVE, and therefore what is here:
 *   * the import ADDS — existing leads are untouched, which is the whole
 *     difference from replace_leads();
 *   * a bad row fails ALONE, with a named reason, and the good rows beside it
 *     still land;
 *   * names resolve against the ACTIVE catalogues only, so a retired status
 *     cannot be imported against even though Part A now lets it be READ;
 *   * an open-status row gets its pending follow-up and a closed one does not;
 *   * every imported lead gets its history row;
 *   * the campus is the rep's own, whatever the payload claims;
 *   * PART A: a lead sitting at a RETIRED status still displays that status to
 *     its owner — the bug this migration exists to fix.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:lead-import:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

suite("0089 bulk import and the retired-row read", () => {
  const users: string[] = [];
  const statusIds: string[] = [];
  let admin: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repAId = "";
  let campusA = "";
  let campusB = "";
  let openStatus = "";
  let closedStatus = "";
  let retiredStatus = "";
  let openSubName = "";
  let closedSubName = "";
  let programName = "";
  let programId = "";

  const OPEN_NAME = `${tag} open`;
  const CLOSED_NAME = `${tag} closed`;
  const RETIRED_NAME = `${tag} retired`;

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
    return { client, id };
  };

  /** One payload row, with every field a string as the browser sends them. */
  const row = (over: Record<string, string | null> = {}) => ({
    student_name: `${tag} student`,
    mobile: null,
    email: null,
    program: null,
    status: CLOSED_NAME,
    sub_status: null,
    follow_up_date: null,
    remarks: null,
    is_duplicate: "false",
    ...over,
  });

  const leadsOf = async (rep: string) => {
    const { data, error } = await service
      .from("student_leads")
      .select("id, student_name, campus_id, status_id, follow_up_date, program_id, sub_status_id")
      .eq("rep_id", rep);
    if (error) throw error;
    return data ?? [];
  };

  beforeAll(async () => {
    const campuses = await service
      .from("campuses")
      .select("id")
      .eq("active", true)
      .limit(2);
    if (campuses.error || !campuses.data || campuses.data.length < 2) {
      throw new Error("0089 integration coverage needs two active campuses");
    }
    [campusA, campusB] = campuses.data.map((r) => r.id);

    admin = (await makeUser("admin", null)).client;
    const madeA = await makeUser("rep", campusA);
    repA = madeA.client;
    repAId = madeA.id;
    repB = (await makeUser("rep", campusB)).client;

    const statuses = await service
      .from("lead_statuses")
      .insert([
        { name: OPEN_NAME, category: "open", tone: "warning" },
        { name: CLOSED_NAME, category: "closed", tone: "neutral" },
        // Created ACTIVE and retired later, so the leads that point at it were
        // filed legitimately — which is exactly how this happens in practice.
        { name: RETIRED_NAME, category: "closed", tone: "neutral" },
      ])
      .select("id, name");
    if (statuses.error) throw statuses.error;
    openStatus = statuses.data.find((r) => r.name === OPEN_NAME)!.id;
    closedStatus = statuses.data.find((r) => r.name === CLOSED_NAME)!.id;
    retiredStatus = statuses.data.find((r) => r.name === RETIRED_NAME)!.id;
    statusIds.push(openStatus, closedStatus, retiredStatus);

    openSubName = `${tag} open child`;
    closedSubName = `${tag} closed child`;
    const subs = await service.from("lead_sub_statuses").insert([
      { status_id: openStatus, name: openSubName },
      { status_id: closedStatus, name: closedSubName },
    ]);
    if (subs.error) throw subs.error;

    programName = `${tag} programme`;
    const program = await service
      .from("programs")
      .insert({ name: programName })
      .select("id")
      .single();
    if (program.error) throw program.error;
    programId = program.data.id;
  });

  afterAll(async () => {
    /*
     * The leads go, which takes their follow-ups with them by cascade. The
     * HISTORY cannot go and is not attempted: `student_lead_history_immutable`
     * refuses DELETE for every role including the service role, which is the
     * point of an append-only audit table. Orphan rows are unreadable — the
     * select policy reaches through `student_leads` — and are left on purpose.
     */
    await service.from("student_leads").delete().eq("rep_id", repAId);
    await service.from("programs").delete().eq("id", programId);
    for (const id of statusIds) {
      await service.from("lead_statuses").delete().eq("id", id);
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* PART A — the retired-row read                                     */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE BUG 0089 EXISTS TO FIX, proven from a rep's own session.
   *
   * Under 0087's policy a non-admin could not read a row with
   * `is_active = false`, so a lead sitting at a since-retired status came back
   * with a null embed and the rep's own list showed "Status unavailable"
   * against data that was perfectly well recorded.
   */
  it("still shows a lead's status to its owner after an admin retires it", async () => {
    const created = await repA.rpc("create_student_lead", {
      p_student_name: `${tag} at retired`,
      p_status_id: retiredStatus,
    });
    expect(created.error).toBeNull();
    const leadId = created.data as string;

    const before = await repA
      .from("student_leads")
      .select("id, lead_statuses(name)")
      .eq("id", leadId)
      .single();
    expect(
      (before.data as { lead_statuses: { name: string } | null } | null)
        ?.lead_statuses?.name,
    ).toBe(RETIRED_NAME);

    const retired = await admin
      .from("lead_statuses")
      .update({ is_active: false })
      .eq("id", retiredStatus);
    expect(retired.error).toBeNull();

    // THE ASSERTION THIS MIGRATION IS FOR. Before 0089 this came back null.
    const after = await repA
      .from("student_leads")
      .select("id, lead_statuses(name)")
      .eq("id", leadId)
      .single();
    expect(
      (after.data as { lead_statuses: { name: string } | null } | null)
        ?.lead_statuses?.name,
    ).toBe(RETIRED_NAME);

    // And the row itself is readable directly, not only through the embed.
    const direct = await repA
      .from("lead_statuses")
      .select("id")
      .eq("id", retiredStatus);
    expect(direct.data).toHaveLength(1);
  });

  /**
   * ⚠ THE LINE MOVED, IT DID NOT DISAPPEAR. `is_active` still governs what a
   * PICKER offers — asked in-query now rather than by the policy — so the
   * retired status must be absent from the catalogue read the form uses.
   */
  it("keeps a retired status out of the picker, which now filters in-query", async () => {
    const offered = await repA
      .from("lead_statuses")
      .select("id")
      .eq("is_active", true)
      .eq("id", retiredStatus);
    expect(offered.data).toHaveLength(0);

    // Restored, so the import tests below are not affected by it.
    await admin.from("lead_statuses").update({ is_active: true }).eq("id", retiredStatus);
  });

  /** The campus scope is UNCHANGED — that half was never the problem. */
  it("still hides a status scoped to another campus", async () => {
    const scoped = await admin.rpc("set_lead_status_campuses", {
      p_status_id: retiredStatus,
      p_is_global: false,
      p_campus_ids: [campusB],
    });
    expect(scoped.error).toBeNull();

    const seenByA = await repA.from("lead_statuses").select("id").eq("id", retiredStatus);
    const seenByB = await repB.from("lead_statuses").select("id").eq("id", retiredStatus);
    expect(seenByA.data).toHaveLength(0);
    expect(seenByB.data).toHaveLength(1);

    await admin.rpc("set_lead_status_campuses", {
      p_status_id: retiredStatus,
      p_is_global: true,
      p_campus_ids: [],
    });
  });

  /* ---------------------------------------------------------------- */
  /* PART B — the import                                               */
  /* ---------------------------------------------------------------- */

  it("refuses a caller who is neither a rep nor an admin", async () => {
    // A team lead has a campus, so without the explicit gate they would pass
    // the campus clause. Proven by the RPC's own refusal rather than assumed.
    const lead = await makeUser("admin", null);
    await service.from("profiles").update({ role: "team_lead", campus_id: campusA }).eq("id", lead.id);
    const refused = await lead.client.rpc("bulk_insert_student_leads", {
      p_rows: [row()],
    });
    expect(refused.error?.code).toBe("42501");
  });

  /**
   * ⚠ ADDITIVE, WHICH IS THE WHOLE POINT. A lead created before the import is
   * still there afterwards — the property that separates this from
   * `replace_leads()`, which deletes every row before inserting.
   */
  it("adds rows and leaves existing leads untouched", async () => {
    const existing = await repA.rpc("create_student_lead", {
      p_student_name: `${tag} already here`,
      p_status_id: closedStatus,
    });
    expect(existing.error).toBeNull();
    const before = (await leadsOf(repAId)).length;

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} imported one` }),
        row({ student_name: `${tag} imported two` }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 2, failed: 0, duplicates: 0 });

    const after = await leadsOf(repAId);
    expect(after).toHaveLength(before + 2);
    expect(after.some((r) => r.id === existing.data)).toBe(true);
  });

  /**
   * ⚠ ONE BAD ROW FAILS ALONE. A single INSERT ... SELECT would have failed
   * the file; the loop's per-row subtransaction is what makes a receipt
   * possible.
   */
  it("refuses a bad row by itself and still imports the good ones", async () => {
    const before = (await leadsOf(repAId)).length;

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} good a` }),
        row({ student_name: `${tag} bad`, status: "No such status" }),
        row({ student_name: `${tag} good b` }),
      ],
    });
    expect(result.error).toBeNull();

    const receipt = result.data as {
      inserted: number;
      failed: number;
      errors: { row: number; reason: string }[];
    };
    expect(receipt.inserted).toBe(2);
    expect(receipt.failed).toBe(1);
    expect(receipt.errors).toHaveLength(1);
    expect(receipt.errors[0]?.row).toBe(2);
    expect(receipt.errors[0]?.reason).toContain("No such status");

    expect(await leadsOf(repAId)).toHaveLength(before + 2);
  });

  it("names the reason for each kind of bad row", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: "" }),
        row({ status: null }),
        row({ program: "No such programme" }),
        row({ status: OPEN_NAME, follow_up_date: null }),
        row({ status: OPEN_NAME, follow_up_date: "2026-12-20", sub_status: closedSubName }),
      ],
    });
    expect(result.error).toBeNull();

    const receipt = result.data as {
      inserted: number;
      failed: number;
      errors: { reason: string }[];
    };
    expect(receipt.inserted).toBe(0);
    expect(receipt.failed).toBe(5);

    const reasons = receipt.errors.map((e) => e.reason);
    expect(reasons[0]).toContain("Student Name is required");
    expect(reasons[1]).toContain("Status is required");
    expect(reasons[2]).toContain("No such programme");
    expect(reasons[3]).toContain("Follow-up Date is needed");
    expect(reasons[4]).toContain("does not belong");
  });

  /**
   * ⚠ ACTIVE CATALOGUES ONLY, which is where Part A and Part B meet. Part A
   * makes a retired row READABLE so an existing lead still displays; that must
   * not become a way to file NEW leads against something an admin withdrew.
   */
  it("refuses a row naming a retired status, even though it can now be read", async () => {
    await admin.from("lead_statuses").update({ is_active: false }).eq("id", retiredStatus);

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [row({ student_name: `${tag} via retired`, status: RETIRED_NAME })],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 0, failed: 1 });

    await admin.from("lead_statuses").update({ is_active: true }).eq("id", retiredStatus);
  });

  it("resolves names case- and padding-insensitively, as the preview does", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} folded`,
          status: `  ${CLOSED_NAME.toUpperCase()} `,
          program: `  ${programName.toUpperCase()} `,
        }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const saved = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} folded`,
    );
    expect(saved?.program_id).toBe(programId);
  });

  it("creates a pending follow-up for an open row and none for a closed one", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} owes one`,
          status: OPEN_NAME,
          sub_status: openSubName,
          follow_up_date: "2027-01-09",
        }),
        row({ student_name: `${tag} owes nothing`, status: CLOSED_NAME }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 2 });

    const all = await leadsOf(repAId);
    const owing = all.find((r) => r.student_name === `${tag} owes one`)!;
    const quiet = all.find((r) => r.student_name === `${tag} owes nothing`)!;

    const follow = await service
      .from("student_follow_ups")
      .select("due_date, state")
      .eq("lead_id", owing.id);
    expect(follow.data).toHaveLength(1);
    expect(follow.data?.[0]).toMatchObject({ due_date: "2027-01-09", state: "pending" });
    expect(owing.follow_up_date).toBe("2027-01-09");
    expect(owing.sub_status_id).not.toBeNull();

    const none = await service
      .from("student_follow_ups")
      .select("id")
      .eq("lead_id", quiet.id);
    expect(none.data).toHaveLength(0);
    expect(quiet.follow_up_date).toBeNull();
  });

  it("writes a history row for every imported lead", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [row({ student_name: `${tag} historied` })],
    });
    expect(result.error).toBeNull();

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} historied`,
    )!;
    const history = await service
      .from("student_lead_history")
      .select("change_type, new_value")
      .eq("lead_id", lead.id);
    expect(history.data).toHaveLength(1);
    expect(history.data?.[0]?.change_type).toBe("created");
    // The NAME, resolved at write time, not the uuid.
    expect(history.data?.[0]?.new_value).toBe(CLOSED_NAME);
  });

  /** The campus is `my_campus()`'s, never the payload's. */
  it("files every row on the rep's own campus", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [row({ student_name: `${tag} campus check` })],
    });
    expect(result.error).toBeNull();

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} campus check`,
    )!;
    expect(lead.campus_id).toBe(campusA);
  });

  /** Echoed into the receipt, never acted on — two students may share a name. */
  it("counts the duplicates it was told about and imports them anyway", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} dupe`, is_duplicate: "true" }),
        row({ student_name: `${tag} dupe`, is_duplicate: "true" }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 2, failed: 0, duplicates: 2 });
  });

  it("refuses a payload that is not an array", async () => {
    const refused = await repA.rpc("bulk_insert_student_leads", {
      p_rows: { student_name: "nope" },
    });
    expect(refused.error).not.toBeNull();
  });

  /** Another rep cannot see what this one imported. RLS, not the RPC. */
  it("keeps imported leads private to the rep who imported them", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [row({ student_name: `${tag} private import` })],
    });
    expect(result.error).toBeNull();

    const theirs = await repB
      .from("student_leads")
      .select("id")
      .eq("student_name", `${tag} private import`);
    expect(theirs.data).toHaveLength(0);

    const mine = await repA
      .from("student_leads")
      .select("id")
      .eq("student_name", `${tag} private import`);
    expect(mine.data).toHaveLength(1);
  });
});
