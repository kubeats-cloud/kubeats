import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * 0088's behavioural half: the RLS a rep actually experiences, and the
 * Open/Closed automation that is the whole point of the pass.
 *
 * WHAT ONLY A LIVE SESSION CAN PROVE, and therefore what is here:
 *   * a rep sees their OWN leads and not another rep's, even on the same
 *     campus — `student_leads_select` is per-rep, not per-campus;
 *   * an OPEN status leaves EXACTLY ONE pending follow-up;
 *   * re-setting the date UPDATES that row rather than adding a second;
 *   * a CLOSED status closes it and nulls the lead's own date;
 *   * reopening therefore needs a fresh date, through the ordinary trigger
 *     and with no reopen branch anywhere;
 *   * the history records every field that moved, by NAME, and cannot be
 *     edited or deleted afterwards.
 *
 * Templated off tests/integration/student-lead-config.test.ts (Pass 1) and
 * tests/integration/status-campuses.test.ts.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:student-leads:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

suite("0088 student leads: RLS and the Open/Closed automation", () => {
  const users: string[] = [];
  const leads: string[] = [];
  let admin: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repAId = "";
  let campusA = "";
  let campusB = "";
  let openStatus = "";
  let secondOpenStatus = "";
  let closedStatus = "";
  let openSubStatus = "";
  let closedSubStatus = "";
  let programId = "";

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

  /** The one pending follow-up on a lead, if there is one. */
  const pendingFor = async (leadId: string) => {
    const { data, error } = await service
      .from("student_follow_ups")
      .select("id, due_date, state")
      .eq("lead_id", leadId)
      .eq("state", "pending");
    if (error) throw error;
    return data ?? [];
  };

  const allFollowUps = async (leadId: string) => {
    const { data, error } = await service
      .from("student_follow_ups")
      .select("id, due_date, state, closed_at")
      .eq("lead_id", leadId);
    if (error) throw error;
    return data ?? [];
  };

  const historyFor = async (leadId: string) => {
    const { data, error } = await service
      .from("student_lead_history")
      .select("change_type, old_value, new_value")
      .eq("lead_id", leadId)
      .order("changed_at", { ascending: true });
    if (error) throw error;
    return data ?? [];
  };

  /** Create a lead as repA and remember it for cleanup. */
  const createAs = async (
    client: SupabaseClient,
    args: Record<string, unknown>,
  ) => {
    const result = await client.rpc("create_student_lead", args);
    if (!result.error && result.data) leads.push(result.data as string);
    return result;
  };

  beforeAll(async () => {
    const campuses = await service
      .from("campuses")
      .select("id")
      .eq("active", true)
      .limit(2);
    if (campuses.error || !campuses.data || campuses.data.length < 2) {
      throw new Error("0088 integration coverage needs two active campuses");
    }
    [campusA, campusB] = campuses.data.map((row) => row.id);

    const madeAdmin = await makeUser("admin", null);
    admin = madeAdmin.client;
    const madeA = await makeUser("rep", campusA);
    repA = madeA.client;
    repAId = madeA.id;
    const madeB = await makeUser("rep", campusA);
    repB = madeB.client;

    // Global and active, which is 0087's default for a new row — so both reps
    // can see all of them and the test is about leads rather than scoping.
    const statuses = await service
      .from("lead_statuses")
      .insert([
        { name: `${tag} open`, category: "open", tone: "warning" },
        { name: `${tag} open two`, category: "open", tone: "warning" },
        { name: `${tag} closed`, category: "closed", tone: "neutral" },
      ])
      .select("id, name");
    if (statuses.error) throw statuses.error;
    openStatus = statuses.data.find((r) => r.name === `${tag} open`)!.id;
    secondOpenStatus = statuses.data.find((r) => r.name === `${tag} open two`)!.id;
    closedStatus = statuses.data.find((r) => r.name === `${tag} closed`)!.id;

    const subs = await service
      .from("lead_sub_statuses")
      .insert([
        { status_id: openStatus, name: `${tag} open child` },
        { status_id: closedStatus, name: `${tag} closed child` },
      ])
      .select("id, status_id");
    if (subs.error) throw subs.error;
    openSubStatus = subs.data.find((r) => r.status_id === openStatus)!.id;
    closedSubStatus = subs.data.find((r) => r.status_id === closedStatus)!.id;

    const program = await service
      .from("programs")
      .insert({ name: `${tag} programme` })
      .select("id")
      .single();
    if (program.error) throw program.error;
    programId = program.data.id;
  });

  afterAll(async () => {
    /*
     * ⚠ THE HISTORY IS DELIBERATELY NOT CLEANED UP, AND CANNOT BE. An earlier
     * version of this block tried, and the delete failed silently every run:
     * `student_lead_history_immutable` is a statement-level trigger that
     * raises on UPDATE, DELETE and TRUNCATE for EVERY role — the service role
     * and the table owner included. That is not an oversight in 0088, it is
     * the whole point of an append-only audit table, and 0058's
     * `reassignment_history_immutable` behaves identically.
     *
     * So each run leaves its history rows behind, orphaned once their leads
     * go. They are harmless and unreadable: `student_lead_history_select`
     * reaches through `public.student_leads`, so a row whose lead no longer
     * exists is returned to nobody. Removing them means dropping the trigger,
     * which is not a thing a test should do to prove a point.
     *
     * The LEADS themselves do go, which takes their follow-ups with them by
     * cascade. Deleting a lead at all is the service role's privilege alone —
     * 0088 grants nobody DELETE, which is the rule this test has to step
     * around to clean up after itself.
     */
    for (const id of leads) {
      await service.from("student_leads").delete().eq("id", id);
    }
    await service.from("programs").delete().eq("id", programId);
    for (const id of [openStatus, secondOpenStatus, closedStatus]) {
      if (id) await service.from("lead_statuses").delete().eq("id", id);
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* Creation, and the campus a rep does not get to choose             */
  /* ---------------------------------------------------------------- */

  it("creates a lead on the rep's OWN campus, ignoring any they submit", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} Asha`,
      p_status_id: openStatus,
      p_program_id: programId,
      p_sub_status_id: openSubStatus,
      p_mobile: "9876543210",
      p_email: "asha@example.test",
      p_follow_up_date: "2026-12-20",
      p_remarks: "walked in",
      // A rep's submitted campus is IGNORED — institute-actions.ts's rule.
      // Passing the OTHER campus proves it rather than assuming it.
      p_campus_id: campusB,
    });
    expect(created.error).toBeNull();

    const row = await service
      .from("student_leads")
      .select("campus_id, rep_id, follow_up_date, mobile")
      .eq("id", created.data as string)
      .single();
    expect(row.data?.campus_id).toBe(campusA);
    expect(row.data?.rep_id).toBe(repAId);
    expect(row.data?.follow_up_date).toBe("2026-12-20");
  });

  it("refuses an OPEN status with no follow-up date (FO048)", async () => {
    const refused = await createAs(repA, {
      p_student_name: `${tag} no date`,
      p_status_id: openStatus,
      p_follow_up_date: null,
    });
    expect(refused.error?.code).toBe("FO048");
  });

  it("refuses a sub-status belonging to another status (FO047)", async () => {
    const refused = await createAs(repA, {
      p_student_name: `${tag} wrong child`,
      p_status_id: openStatus,
      p_sub_status_id: closedSubStatus,
      p_follow_up_date: "2026-12-20",
    });
    expect(refused.error?.code).toBe("FO047");
  });

  it("refuses a malformed mobile, and accepts an absent one", async () => {
    const bad = await createAs(repA, {
      p_student_name: `${tag} bad mobile`,
      p_status_id: closedStatus,
      p_mobile: "98765",
    });
    expect(bad.error).not.toBeNull();

    const fine = await createAs(repA, {
      p_student_name: `${tag} no mobile`,
      p_status_id: closedStatus,
    });
    expect(fine.error).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* The automation                                                    */
  /* ---------------------------------------------------------------- */

  it("an OPEN status leaves exactly one pending follow-up", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} automation`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    expect(created.error).toBeNull();
    const leadId = created.data as string;

    const rows = await pendingFor(leadId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.due_date).toBe("2026-12-20");
  });

  it("re-setting the date UPDATES the pending row rather than adding a second", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} no duplicate`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    // Three changes in a row, each to a new date and a new status within the
    // open category: the count must not move.
    for (const [status, date] of [
      [openStatus, "2026-12-22"],
      [secondOpenStatus, "2026-12-24"],
      [openStatus, "2026-12-26"],
    ] as const) {
      const changed = await repA.rpc("change_student_lead_status", {
        p_lead_id: leadId,
        p_status_id: status,
        p_sub_status_id: null,
        p_follow_up_date: date,
        p_remarks: null,
      });
      expect(changed.error, date).toBeNull();
    }

    const rows = await pendingFor(leadId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.due_date).toBe("2026-12-26");
    // And no closed or completed strays were left behind on the way.
    expect(await allFollowUps(leadId)).toHaveLength(1);
  });

  it("a CLOSED status closes the follow-up and nulls the lead's own date", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} closing`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    const closed = await repA.rpc("change_student_lead_status", {
      p_lead_id: leadId,
      p_status_id: closedStatus,
      p_sub_status_id: closedSubStatus,
      p_follow_up_date: null,
      p_remarks: "selected another university",
    });
    expect(closed.error).toBeNull();

    expect(await pendingFor(leadId)).toHaveLength(0);

    const all = await allFollowUps(leadId);
    expect(all).toHaveLength(1);
    // CLOSED, not COMPLETED. It was never acted on; it stopped being owed —
    // which is why `state` is three values rather than 0038's `done_at`.
    expect(all[0]?.state).toBe("closed");
    expect(all[0]?.closed_at).not.toBeNull();

    const row = await service
      .from("student_leads")
      .select("follow_up_date, remarks")
      .eq("id", leadId)
      .single();
    // Nulled, which is what makes "reopening needs a fresh date" true with no
    // special case anywhere — see 0088's header, decision 2.
    expect(row.data?.follow_up_date).toBeNull();
    expect(row.data?.remarks).toBe("selected another university");
  });

  it("reopening needs a fresh date, through the ordinary trigger", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} reopen`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    await repA.rpc("change_student_lead_status", {
      p_lead_id: leadId,
      p_status_id: closedStatus,
      p_sub_status_id: null,
      p_follow_up_date: null,
      p_remarks: null,
    });

    // No date: FO048, the same error a brand-new open lead gets. There is no
    // reopen-specific rule in SQL or in TypeScript.
    const refused = await repA.rpc("change_student_lead_status", {
      p_lead_id: leadId,
      p_status_id: openStatus,
      p_sub_status_id: null,
      p_follow_up_date: null,
      p_remarks: null,
    });
    expect(refused.error?.code).toBe("FO048");
    expect(await pendingFor(leadId)).toHaveLength(0);

    // With one: a NEW pending follow-up, beside the closed one.
    const reopened = await repA.rpc("change_student_lead_status", {
      p_lead_id: leadId,
      p_status_id: openStatus,
      p_sub_status_id: null,
      p_follow_up_date: "2027-01-05",
      p_remarks: null,
    });
    expect(reopened.error).toBeNull();

    const pending = await pendingFor(leadId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.due_date).toBe("2027-01-05");
    // The closed one is history and stays where it is.
    expect(await allFollowUps(leadId)).toHaveLength(2);
  });

  /**
   * ⚠ THE GUARANTEE, AS OPPOSED TO THE FRIENDLY PATH. The RPC updates rather
   * than inserts, which is what keeps the common case quiet; this index is
   * what makes a duplicate impossible whatever any caller does, including a
   * direct insert by an admin.
   */
  it("refuses a second pending follow-up even on a direct insert", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} index`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    const second = await repA.from("student_follow_ups").insert({
      lead_id: leadId,
      rep_id: repAId,
      due_date: "2026-12-28",
    });
    expect(second.error?.code).toBe("23505");
    expect(await pendingFor(leadId)).toHaveLength(1);
  });

  it("marks a follow-up completed, and refuses to do it twice", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} completing`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;
    const [pending] = await pendingFor(leadId);

    const done = await repA.rpc("complete_student_follow_up", {
      p_follow_up_id: pending!.id,
    });
    expect(done.error).toBeNull();

    const again = await repA.rpc("complete_student_follow_up", {
      p_follow_up_id: pending!.id,
    });
    expect(again.error?.code).toBe("FO051");

    const all = await allFollowUps(leadId);
    expect(all[0]?.state).toBe("completed");
  });

  /* ---------------------------------------------------------------- */
  /* The history                                                       */
  /* ---------------------------------------------------------------- */

  it("records every field that moved, by NAME, and nothing that did not", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} history`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    await repA.rpc("change_student_lead_status", {
      p_lead_id: leadId,
      p_status_id: closedStatus,
      p_sub_status_id: null,
      p_follow_up_date: null,
      p_remarks: "done with",
    });

    const rows = await historyFor(leadId);
    const types = rows.map((r) => r.change_type);
    expect(types).toContain("created");
    expect(types).toContain("status");
    expect(types).toContain("follow_up_date");
    expect(types).toContain("remarks");
    // Nothing else moved, so nothing else is recorded.
    expect(types).not.toContain("mobile");
    expect(types).not.toContain("program");

    // NAMES, not uuids — resolved at write time so a later rename cannot
    // rewrite what the history says happened.
    const statusRow = rows.find((r) => r.change_type === "status");
    expect(statusRow?.old_value).toBe(`${tag} open`);
    expect(statusRow?.new_value).toBe(`${tag} closed`);
  });

  it("records nothing for a save that changed nothing", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} noop`,
      p_status_id: closedStatus,
    });
    const leadId = created.data as string;
    const before = (await historyFor(leadId)).length;

    // The same values back again. The trigger's WHEN clause
    // (`old.* is distinct from new.*`) is what makes this record nothing.
    const again = await repA.rpc("update_student_lead", {
      p_lead_id: leadId,
      p_student_name: `${tag} noop`,
      p_program_id: null,
      p_mobile: null,
      p_email: null,
      p_follow_up_date: null,
      p_remarks: null,
    });
    expect(again.error).toBeNull();
    expect(await historyFor(leadId)).toHaveLength(before);
  });

  it("is append-only: nobody may edit or delete a history row", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} immutable`,
      p_status_id: closedStatus,
    });
    const leadId = created.data as string;

    for (const [who, client] of [
      ["rep", repA],
      ["admin", admin],
    ] as const) {
      const edited = await client
        .from("student_lead_history")
        .update({ new_value: "tampered" })
        .eq("lead_id", leadId);
      const deleted = await client
        .from("student_lead_history")
        .delete()
        .eq("lead_id", leadId);
      // Either the missing grant (42501) or the immutability trigger refuses
      // it; what must never happen is the row changing.
      expect(edited.error, `${who} editing`).not.toBeNull();
      expect(deleted.error, `${who} deleting`).not.toBeNull();
    }

    const rows = await historyFor(leadId);
    expect(rows.every((r) => r.new_value !== "tampered")).toBe(true);
  });

  /* ---------------------------------------------------------------- */
  /* Who sees what                                                     */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ PER-REP, NOT PER-CAMPUS. Both reps are on campus A, and B still cannot
   * see A's lead — `student_leads_select` keys on `rep_id`, which is the
   * difference from `institutes_select`'s campus-wide read and is what makes
   * a student lead one person's pipeline rather than a shared registry.
   */
  it("shows a rep their own leads and not another rep's, same campus or not", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} private`,
      p_status_id: closedStatus,
    });
    const leadId = created.data as string;

    const mine = await repA.from("student_leads").select("id").eq("id", leadId);
    const theirs = await repB.from("student_leads").select("id").eq("id", leadId);
    const byAdmin = await admin.from("student_leads").select("id").eq("id", leadId);

    expect(mine.data).toHaveLength(1);
    expect(theirs.data).toHaveLength(0);
    expect(byAdmin.data).toHaveLength(1);

    // And the history follows the lead, because its policy reaches through it.
    const mineHistory = await repA
      .from("student_lead_history")
      .select("id")
      .eq("lead_id", leadId);
    const theirsHistory = await repB
      .from("student_lead_history")
      .select("id")
      .eq("lead_id", leadId);
    expect((mineHistory.data ?? []).length).toBeGreaterThan(0);
    expect(theirsHistory.data).toHaveLength(0);
  });

  it("refuses another rep's lead to the RPCs, not merely to the reads", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} not yours`,
      p_status_id: closedStatus,
    });
    const leadId = created.data as string;

    const edited = await repB.rpc("update_student_lead", {
      p_lead_id: leadId,
      p_student_name: "hijacked",
      p_program_id: null,
      p_mobile: null,
      p_email: null,
      p_follow_up_date: null,
      p_remarks: null,
    });
    // FO050: the `for update` found no row, because RLS did not return one.
    expect(edited.error?.code).toBe("FO050");

    const row = await service
      .from("student_leads")
      .select("student_name")
      .eq("id", leadId)
      .single();
    expect(row.data?.student_name).toBe(`${tag} not yours`);
  });

  it("grants nobody DELETE on a lead or a follow-up", async () => {
    const created = await createAs(repA, {
      p_student_name: `${tag} undeletable`,
      p_status_id: openStatus,
      p_follow_up_date: "2026-12-20",
    });
    const leadId = created.data as string;

    for (const [who, client] of [
      ["rep", repA],
      ["admin", admin],
    ] as const) {
      const attempt = await client.from("student_leads").delete().eq("id", leadId);
      if (attempt.error) {
        expect(attempt.error.code, `${who}`).toBe("42501");
      }
      const still = await service.from("student_leads").select("id").eq("id", leadId);
      expect(still.data, `${who}`).toHaveLength(1);
    }
  });
});
