import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildWorkbook } from "@/lib/xlsx";
import { readSheetGrid } from "@/lib/xlsx-read";
import {
  importPayload,
  noStudentLeadSheetMessage,
  parseStudentLeadSheet,
  sheetIsStudentLeadSheet,
} from "@/lib/validation/student-lead-import";
import type { StudentLeadCatalogue } from "@/lib/validation/student-lead";

/**
 * 0089's behavioural half, as 0104 left it: the additive import, the
 * retired-row read fix, and the relaxation that made the import take a rep's
 * own spreadsheet.
 *
 * WHAT ONLY A LIVE SESSION CAN PROVE, and therefore what is here:
 *   * the import ADDS — existing leads are untouched, which is the whole
 *     difference from replace_leads();
 *   * a bad row fails ALONE, with a named reason, and the good rows beside it
 *     still land — and after 0104 the RPC knows only two kinds of bad row, no
 *     name and no way to reach the person (the browser adds a third, a name
 *     longer than the column, which is `student-lead-parse.test.ts`'s);
 *   * names resolve against the ACTIVE catalogues only, and a name that does
 *     not resolve is PRESERVED rather than refused (0104 section 3c);
 *   * the fallback status is resolved BY POSITION and never by the name "New
 *     Lead" (0104 section 3d);
 *   * an open-status row with no date is given app_today() so FO048 is
 *     satisfied rather than bypassed (0104 section 3b);
 *   * extra spreadsheet columns survive the trip into `extra_fields`;
 *   * a preserved spelling retires itself once the real field is set;
 *   * every imported lead gets its history row;
 *   * the campus is the rep's own, whatever the payload claims;
 *   * PART A: a lead sitting at a RETIRED status still displays that status to
 *     its owner — the bug 0089 exists to fix.
 *
 * ⚠ SEVERAL ASSERTIONS HERE WERE INVERTED BY 0104 RATHER THAN ADDED TO, and
 * that is the shape of the change: "refuses a row naming a retired status" is
 * now "files it at the fallback and keeps the spelling". Where that has
 * happened the old expectation is named in the test, because a reader who
 * finds this file after the migration should be able to tell a deliberate
 * reversal from a regression.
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

suite("0089/0104 bulk import, relaxed, and the retired-row read", () => {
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

  /**
   * One payload row, with every field as the browser sends it.
   *
   * ⚠ IT CARRIES A MOBILE BY DEFAULT NOW, and that is 0104's one new
   * requirement rather than a convenience: a row with neither a mobile nor an
   * email is refused, because a lead nobody can contact is not a lead. Before
   * 0104 the default row had neither and imported fine.
   *
   * ⚠ EVERY `*_name` DEFAULTS TO NULL, AND THAT IS NOT AN OVERSIGHT. The RPC
   * resolves the browser's matched spelling FIRST and the raw text second, so a
   * helper that pre-filled `status_name` would silently win over a test
   * overriding `status` alone — which is exactly what happened on the first
   * run of this suite: a test asking for an OPEN status got a closed lead and
   * no follow-up, and the failure pointed at the follow-up rather than at the
   * helper. Leaving the names null makes the bare field the single knob, and a
   * test that wants the matched-name path sets both.
   */
  const MOBILE = "9876543210";

  const row = (over: Record<string, unknown> = {}) => ({
    student_name: `${tag} student`,
    mobile: MOBILE,
    email: null,
    program: null,
    program_name: null,
    status: CLOSED_NAME,
    status_name: null,
    sub_status: null,
    sub_status_name: null,
    follow_up_date: null,
    remarks: null,
    extra_fields: {},
    is_duplicate: "false",
    ...over,
  });

  const leadsOf = async (rep: string) => {
    const { data, error } = await service
      .from("student_leads")
      // ⚠ ONE STRING LITERAL, NEVER A CONCATENATION. supabase-js infers the
      // row type by parsing the select as a literal type; `"a, b" + "c, d"`
      // widens to `string` and every field comes back as GenericStringError,
      // which is twenty type errors pointing at the assertions rather than at
      // the select.
      .select("id, student_name, campus_id, status_id, follow_up_date, program_id, sub_status_id, mobile, email, extra_fields, unmapped_program, unmapped_status")
      .eq("rep_id", rep);
    if (error) throw error;
    return data ?? [];
  };

  /** `public.app_today()`, which is the date a defaulted follow-up carries. */
  const appToday = async () => {
    const { data, error } = await service.rpc("app_today");
    if (error) throw error;
    return data as unknown as string;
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
        // ⚠ THE BAD ROW USED TO BE AN UNKNOWN STATUS. That imports now, at the
        // fallback. What is left is a row nobody can contact.
        row({ student_name: `${tag} bad`, mobile: null, email: null }),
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
    expect(receipt.errors[0]?.reason).toContain("mobile number or an email address");

    expect(await leadsOf(repAId)).toHaveLength(before + 2);
  });

  /**
   * ⚠ THERE ARE TWO KINDS OF BAD ROW LEFT, down from five. The three that went
   * are the whole of 0104: an unknown programme, a missing status and an open
   * status with no date all IMPORT now. This test is the inverse of the one it
   * replaced and is the clearest statement of the change in the suite.
   */
  it("names the reason for each kind of bad row, and there are only two", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: "" }),
        row({ mobile: null, email: null }),
      ],
    });
    expect(result.error).toBeNull();

    const receipt = result.data as {
      inserted: number;
      failed: number;
      errors: { reason: string }[];
    };
    expect(receipt.inserted).toBe(0);
    expect(receipt.failed).toBe(2);

    const reasons = receipt.errors.map((e) => e.reason);
    expect(reasons[0]).toContain("Student Name is required");
    expect(reasons[1]).toContain("mobile number or an email address");
  });

  /** The three refusals 0104 removed, in one call, all landing. */
  it("imports the rows the old rules refused", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        // "Program ... is not on the list."
        row({ student_name: `${tag} was unknown prog`, program: "No such programme" }),
        // "Status is required."
        row({ student_name: `${tag} was no status`, status: null, status_name: null }),
        // "... leaves the lead open, so a Follow-up Date is needed."
        row({
          student_name: `${tag} was no date`,
          status: OPEN_NAME,
          status_name: OPEN_NAME,
          follow_up_date: null,
        }),
        // "Sub Status ... does not belong to status ..."
        row({
          student_name: `${tag} was wrong sub`,
          status: OPEN_NAME,
          status_name: OPEN_NAME,
          follow_up_date: "2027-01-09",
          sub_status: closedSubName,
          sub_status_name: closedSubName,
        }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 4, failed: 0 });

    const all = await leadsOf(repAId);

    // The unmatched programme is kept as written, and the lead has none set.
    const prog = all.find((r) => r.student_name === `${tag} was unknown prog`)!;
    expect(prog.program_id).toBeNull();
    expect(prog.unmapped_program).toBe("No such programme");

    // A status-less row goes to the fallback and keeps no spelling, because
    // the file carried none.
    const none = all.find((r) => r.student_name === `${tag} was no status`)!;
    expect(none.status_id).not.toBeNull();
    expect(none.unmapped_status).toBeNull();

    // The wrong-parent sub-status is dropped, not refused. FO047 never fires.
    const sub = all.find((r) => r.student_name === `${tag} was wrong sub`)!;
    expect(sub.sub_status_id).toBeNull();
  });

  /**
   * ⚠ FO048 IS SATISFIED, NOT BYPASSED — 0104 section 3b, and the one decision
   * in that migration worth proving from a live session rather than reading.
   * The trigger still fires on every insert; the import gives it a date to be
   * happy with, and `app_today()` is that date (0008's lockstep rule, never
   * current_date).
   */
  it("dates an open row with no follow-up from app_today(), and owes one", async () => {
    const today = await appToday();

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} due today`,
          status: OPEN_NAME,
          status_name: OPEN_NAME,
          follow_up_date: null,
        }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} due today`,
    )!;
    expect(lead.follow_up_date).toBe(today);

    // And it is on the rep's own list of what is owed, which is the whole
    // reason the date is today rather than absent.
    const follow = await service
      .from("student_follow_ups")
      .select("due_date, state")
      .eq("lead_id", lead.id);
    expect(follow.data).toHaveLength(1);
    expect(follow.data?.[0]).toMatchObject({ due_date: today, state: "pending" });
  });

  /**
   * ⚠ ACTIVE CATALOGUES ONLY, STILL — but the CONSEQUENCE has reversed. Part A
   * of 0089 makes a retired row READABLE so an existing lead still displays,
   * and that must not become a way to FILE new leads against something an admin
   * withdrew. It still is not: the lead goes to the fallback status. What
   * changed is that the row is no longer thrown away over it — the spelling is
   * kept so a rep can see what their file said.
   */
  it("does not file against a retired status, and keeps the spelling instead", async () => {
    await admin.from("lead_statuses").update({ is_active: false }).eq("id", retiredStatus);

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} via retired`,
          status: RETIRED_NAME,
          status_name: RETIRED_NAME,
        }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} via retired`,
    )!;
    expect(lead.status_id).not.toBe(retiredStatus);
    expect(lead.unmapped_status).toBe(RETIRED_NAME);

    await admin.from("lead_statuses").update({ is_active: true }).eq("id", retiredStatus);
  });

  /**
   * ⚠ THE FALLBACK IS THE FIRST ACTIVE OPEN STATUS IN SORT ORDER, AND NEVER A
   * ROW MATCHED BY THE NAME "New Lead" — 0104 section 3d, and 0087's own rule
   * that "nothing in the application matches any of them by name". Proven by
   * putting a status of this suite's own in front of every other by sort_order
   * and watching the fallback move to it.
   */
  it("resolves the fallback status by position, not by name", async () => {
    const first = await service
      .from("lead_statuses")
      .insert({
        name: `${tag} first open`,
        category: "open",
        tone: "neutral",
        sort_order: -1,
      })
      .select("id")
      .single();
    if (first.error) throw first.error;
    statusIds.push(first.data.id);

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} fell back`, status: null, status_name: null }),
      ],
    });
    expect(result.error).toBeNull();

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} fell back`,
    )!;
    expect(lead.status_id).toBe(first.data.id);

    // Retired, so the rest of the suite's fallback is whatever it was before.
    await service
      .from("lead_statuses")
      .update({ is_active: false })
      .eq("id", first.data.id);
  });

  /** The client's section 6: the columns their file carried that we have no field for. */
  it("keeps the extra spreadsheet columns on the lead", async () => {
    const extras = {
      Institute: "St Xavier's",
      City: "Kolkata",
      PIN: "700016",
      "Parent Contact": "9000000000",
      "Hostel Required": "Yes",
    };

    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [row({ student_name: `${tag} with extras`, extra_fields: extras })],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} with extras`,
    )!;
    expect(lead.extra_fields).toEqual(extras);
  });

  /**
   * ⚠ AN ARRAY OR A STRING IS DROPPED, NOT REFUSED. `extra_fields` is
   * additional information by definition, so a malformed one must not cost the
   * lead — and `student_leads_extra_fields_shape` is what stops it being
   * stored. A forged payload gets the row, minus the junk.
   */
  it("drops a malformed extra_fields rather than losing the row", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} bad extras`, extra_fields: ["not", "an", "object"] }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} bad extras`,
    )!;
    expect(lead.extra_fields).toBeNull();
  });

  /**
   * ⚠ A PRESERVED SPELLING RETIRES ITSELF — `clear_student_lead_unmapped()`
   * (0104 section 2). It is a TRIGGER rather than a line in each RPC precisely
   * so this holds for every writer, which is why this is proved through the
   * rep's own `update_student_lead()` rather than a service-role UPDATE.
   */
  it("clears the preserved programme the moment a rep sets a real one", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({ student_name: `${tag} to be mapped`, program: "No such programme" }),
      ],
    });
    expect(result.error).toBeNull();

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} to be mapped`,
    )!;
    expect(lead.unmapped_program).toBe("No such programme");

    const edited = await repA.rpc("update_student_lead", {
      p_lead_id: lead.id,
      p_student_name: `${tag} to be mapped`,
      p_program_id: programId,
    });
    expect(edited.error).toBeNull();

    const after = (await leadsOf(repAId)).find((r) => r.id === lead.id)!;
    expect(after.program_id).toBe(programId);
    expect(after.unmapped_program).toBeNull();
  });

  /** And the status half of the same trigger, through the status RPC. */
  it("clears the preserved status the moment a rep changes the status", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} status to be mapped`,
          status: "Hot Lead",
          status_name: "Hot Lead",
        }),
      ],
    });
    expect(result.error).toBeNull();

    const lead = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} status to be mapped`,
    )!;
    expect(lead.unmapped_status).toBe("Hot Lead");

    const moved = await repA.rpc("change_student_lead_status", {
      p_lead_id: lead.id,
      p_status_id: closedStatus,
    });
    expect(moved.error).toBeNull();

    const after = (await leadsOf(repAId)).find((r) => r.id === lead.id)!;
    expect(after.unmapped_status).toBeNull();
  });

  /**
   * ⚠ BOTH `*_name`s ARE NULL — the helper's default, restated here because
   * this test is specifically about the RAW path. The RPC tries the browser's
   * matched spelling first, so a pre-matched name would hit exactly and prove
   * nothing about the fold. This is the fallback, which is what a forged or
   * stale payload reaches and what carries a file whose spelling the browser
   * never matched.
   */
  it("resolves the raw text case- and padding-insensitively, as the preview does", async () => {
    const result = await repA.rpc("bulk_insert_student_leads", {
      p_rows: [
        row({
          student_name: `${tag} folded`,
          status: `  ${CLOSED_NAME.toUpperCase()} `,
          status_name: null,
          program: `  ${programName.toUpperCase()} `,
          program_name: null,
        }),
      ],
    });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ inserted: 1, failed: 0 });

    const saved = (await leadsOf(repAId)).find(
      (r) => r.student_name === `${tag} folded`,
    );
    expect(saved?.program_id).toBe(programId);
    expect(saved?.status_id).toBe(closedStatus);
    // It resolved, so nothing was preserved as unmapped.
    expect(saved?.unmapped_program).toBeNull();
    expect(saved?.unmapped_status).toBeNull();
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

  /* ---------------------------------------------------------------- */
  /* The whole chain, on a real file                                    */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE ONE TEST THAT WOULD HAVE CAUGHT "50 ROWS DETECTED, 0 IMPORTED".
   *
   * Every other test in this suite hands the RPC a payload, and every test in
   * `student-lead-parse.test.ts` stops at the payload. Neither could see the
   * failure the client actually hit, because it lived in the JOIN between
   * them: the browser read fifty rows perfectly well and then classified every
   * one of them as unimportable, so the RPC was never called at all.
   *
   * So this runs the whole chain, with nothing stubbed:
   *
   *   buildWorkbook()           real .xlsx bytes, the app's own writer
   *   readSheetGrid()           the browser's reader, with this importer's
   *                             own sheet test
   *   listStudentLeadCatalogue  the live catalogue, read through the REP's own
   *     (as a query)            session so campus scoping applies as it does
   *                             in the app
   *   parseStudentLeadSheet()   the classifier
   *   importPayload()           what the form would post
   *   bulk_insert_student_leads the write, as the rep
   *
   * The sheet is shaped like the client's: their own headings, no Status
   * column at all, no Follow-up Date column, programmes spelled their way, and
   * three extra columns of their own.
   */
  it("imports a real 50-row file end to end, from bytes to rows the rep owns", async () => {
    // The catalogue exactly as `listStudentLeadCatalogue()` builds it — active
    // only, ordered by sort_order then name, through the rep's own session.
    const [statuses, subStatuses, programs] = await Promise.all([
      repA
        .from("lead_statuses")
        .select("id, name, category")
        .eq("is_active", true)
        .order("sort_order")
        .order("name"),
      repA
        .from("lead_sub_statuses")
        .select("id, status_id, name")
        .eq("is_active", true)
        .order("sort_order", { nullsFirst: false })
        .order("name"),
      repA
        .from("programs")
        .select("id, name")
        .eq("is_active", true)
        .order("sort_order", { nullsFirst: false })
        .order("name"),
    ]);
    expect(statuses.error, statuses.error?.message).toBeNull();
    expect(programs.error, programs.error?.message).toBeNull();

    const catalogue: StudentLeadCatalogue = {
      statuses: (statuses.data ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category === "closed" ? "closed" : "open",
      })),
      subStatuses: (subStatuses.data ?? []).map((r) => ({
        id: r.id,
        statusId: r.status_id,
        name: r.name,
      })),
      programs: (programs.data ?? []).map((r) => ({ id: r.id, name: r.name })),
    };

    const marker = `${tag} e2e`;
    const bytes = buildWorkbook({
      name: "Format",
      rows: [
        // THEIR headings, in THEIR order, with no Status and no Follow-up Date.
        ["Full Name", "Contact Number", "Email ID", "Course", "City", "Parent Mobile", "Reference"],
        ...Array.from({ length: 50 }, (_, i) => [
          `${marker} ${i + 1}`,
          // Written the way a person writes a phone number, not the way a
          // regex wants one.
          `+91 98765 ${String(10000 + i).padStart(5, "0")}`,
          `${marker.replace(/[^a-z0-9]/gi, "")}${i + 1}@example.test`,
          // The programme as they spell it: the catalogue holds
          // `${tag} programme`, so a few rows will match on the fold and the
          // rest are kept as written.
          i % 2 === 0 ? programName.toUpperCase() : "BBA Aeronautics",
          "Kolkata",
          "9000000001",
          i % 5 === 0 ? "Walk-in" : "",
        ]),
      ],
      boldRows: [0],
      freezeRows: 1,
    });

    const grid = readSheetGrid(
      bytes,
      sheetIsStudentLeadSheet,
      noStudentLeadSheetMessage,
    );
    const parsed = parseStudentLeadSheet(grid, catalogue, []);
    if (!parsed.ok) throw new Error(`the browser refused the file: ${parsed.error}`);

    // ⚠ FIFTY DETECTED AND FIFTY IMPORTABLE. This is the assertion the bug
    // report was about: before 0104 the second number was nought.
    expect(parsed.rows).toHaveLength(50);
    expect(parsed.counts).toEqual({ valid: 50, duplicate: 0, invalid: 0 });

    const payload = importPayload(parsed.rows, true);
    expect(payload).toHaveLength(50);

    const result = await repA.rpc("bulk_insert_student_leads", { p_rows: payload });
    expect(result.error, result.error?.message).toBeNull();
    expect(result.data).toMatchObject({ inserted: 50, failed: 0, duplicates: 0 });

    // And they are the REP's, readable through their own session — section 10:
    // they appear in Student Leads immediately, assigned to the importer.
    const mine = await repA
      .from("student_leads")
      .select("id, student_name, rep_id, mobile, email, program_id, status_id, follow_up_date, extra_fields, unmapped_program")
      .like("student_name", `${marker}%`);
    expect(mine.error, mine.error?.message).toBeNull();
    expect(mine.data).toHaveLength(50);
    expect(mine.data?.every((r) => r.rep_id === repAId)).toBe(true);

    // The phone numbers were cleaned into the ten digits the column takes.
    expect(mine.data?.every((r) => /^[0-9]{10}$/.test(r.mobile ?? ""))).toBe(true);

    // Their three extra columns came along, on every row.
    expect(mine.data?.every((r) => (r.extra_fields as Record<string, string>)?.City === "Kolkata")).toBe(true);
    expect(
      mine.data?.every(
        (r) => (r.extra_fields as Record<string, string>)?.["Parent Contact"] === "9000000001",
      ),
    ).toBe(true);
    // "Reference" is not a heading we can name, so it keeps their wording —
    // and only on the ten rows that had a value.
    expect(
      mine.data?.filter(
        (r) => (r.extra_fields as Record<string, string>)?.Reference === "Walk-in",
      ),
    ).toHaveLength(10);

    // Half matched the programme on the fold; half are kept as written with
    // no programme set, for the rep to map.
    expect(mine.data?.filter((r) => r.program_id === programId)).toHaveLength(25);
    expect(
      mine.data?.filter((r) => r.unmapped_program === "BBA Aeronautics"),
    ).toHaveLength(25);

    // Every row had no status, so every row is at the fallback — and the
    // browser and the RPC agree about which one that is.
    const fallback = catalogue.statuses.find((s) => s.category === "open");
    expect(fallback).toBeDefined();
    expect(mine.data?.every((r) => r.status_id === fallback!.id)).toBe(true);

    // The fallback is open, so each one owes a follow-up — dated today, which
    // is what puts fifty new leads on the rep's own list rather than nowhere.
    if (fallback!.category === "open") {
      const today = await appToday();
      expect(mine.data?.every((r) => r.follow_up_date === today)).toBe(true);
    }

    // Cleaned up by name rather than by the suite's blanket delete, because
    // this one creates fifty.
    await service.from("student_leads").delete().like("student_name", `${marker}%`);
  });
});
