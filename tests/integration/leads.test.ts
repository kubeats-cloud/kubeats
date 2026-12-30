import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
/*
 * ⚠ THE REAL PARSER, IMPORTED ON PURPOSE. The 0081 block at the foot of this
 * file drives a real header row through it rather than hand-writing a row
 * object, because the header mapping is a link in the chain that can drop a
 * column as silently as either SQL half can — and it is where the client's
 * misspelled "Registation Date" lives. `validation/lead.ts` is pure and imports
 * only zod, so it costs this suite nothing.
 */
import {
  parseLeadSheet,
  sliceLeadRows,
  type LeadRow,
} from "@/lib/validation/lead";
/*
 * ⚠ THE SCREEN'S OWN TWO STEPS, IMPORTED FOR THE SAME REASON `parseLeadSheet`
 * is. The "Manage Targets' own path" block at the foot of this file drives a
 * real sheet grid through the real parser and the real `toSaveRows()` gate
 * rather than hand-writing the row objects — because the join between "what the
 * spreadsheet said" and "which rep and which year the admin chose" is a link in
 * the chain that can go wrong as silently as either SQL half, and hand-written
 * literals would prove only that the RPC works on literals. Both modules are
 * pure: one imports zod, the other that and `dates.ts`.
 */
import { parseTargetSheet } from "@/lib/validation/lead-target";
import { draftFrom, toSaveRows } from "@/lib/lead-target-form";
/*
 * ⚠ PASS 3's PRESENTATION LAYER, FOR THE SAME REASON THE TWO ABOVE ARE HERE.
 * The "report page's model" block drives the RPC's rows through the real
 * grouping, the real column list and the real summary cards, because the chain
 * between Postgres and the two figures a client reads first is where a
 * percentage quietly becomes an average of the reps' instead of total ÷ total.
 * `buildTargetAchievementModel()` is pure; `lead-target-report.ts` imports only
 * its types.
 */
import {
  buildTargetAchievementModel,
  type LeadTargetAchievementRow,
} from "@/lib/lead-targets";
import {
  TARGET_CELLS,
  programFlagOf,
  repSummaryLine,
  summaryCards,
  targetCellText,
  type TargetReportFilterValues,
} from "@/lib/lead-target-report";
/*
 * ⚠ PASS 4's BUILDER, AND IT IS IMPORTABLE HERE ONLY BECAUSE IT TAKES A
 * CLIENT. `buildTargetAchievementExport(supabase, filters)` creates no Supabase
 * client of its own — that is the route's job — so handing it one of this
 * suite's authenticated sessions exercises the real RPC, the real model and the
 * real .xlsx writer end to end. `server-only` is aliased to an empty module
 * under vitest; vitest.config.mts explains why that does not weaken the guard.
 */
import { buildTargetAchievementExport } from "@/lib/exports/target-achievement-export";
/*
 * ⚠ PASS 3's DRILL-DOWN LAYER, AND IT IS IMPORTABLE HERE FOR THE SAME REASON
 * the export builder above is: every one of these TAKES a Supabase client and
 * creates none of its own. `leads-drilldown.ts` has no `server-only` at all —
 * the panel fetches from the browser — so handing it one of this suite's
 * authenticated sessions exercises the real RPC, the real server paging and the
 * real .xlsx writer end to end.
 */
import {
  getAllLeadRows,
  getLeadRows,
  type LeadDrillScope,
} from "@/lib/leads-drilldown";
import { stageSliceDirect } from "@/lib/lead-upload-direct";
import { buildLeadsDetailExport } from "@/lib/exports/leads-detail-export";
import { buildLeadsReportExport } from "@/lib/exports/leads-report-export";
import {
  emptyLeadsReportFilters,
  leadsReportRpcArgs,
} from "@/lib/validation/leads-report-filters";

/**
 * Migration 0078's behavioural half.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0078's own
 * DO-block proves the SHAPE — that `leads_select` is `is_admin()`, that
 * `my_leads()` is DEFINER, that anon holds nothing. None of that proves the
 * BEHAVIOUR, because behaviour needs three authenticated sessions in three
 * different roles asking the same questions and getting different answers.
 * These are the four guarantees the whole feature rests on:
 *
 *   1. masking actually nulls email and mobile for a rep — in the DATABASE,
 *      not in a component;
 *   2. a rep cannot read another rep's leads;
 *   3. a team lead cannot read a raw contact row at all;
 *   4. an admin can read everything, including the Unassigned bucket.
 *
 * SELF-SKIPPING, like `purpose-campuses.test.ts`: without the three environment
 * variables there is no project to talk to, so the suite skips rather than
 * failing. That is what keeps CI honest — `SUPABASE_SERVICE_ROLE_KEY` is
 * deliberately absent there, so these never run against a real project from a
 * pipeline.
 *
 * ⚠ RUN IT AGAINST A LOCAL SUPABASE ONLY. It replaces the ENTIRE leads
 * snapshot, which is what `replace_leads()` does by design — pointing it at a
 * database anyone is using would delete their list. Everything else it creates
 * is tagged and cleaned up in `afterAll`.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:leads:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/**
 * What `replace_leads()` and `lead_upload_commit()` both return.
 *
 * ⚠ ONE TYPE FOR BOTH, because "the two paths report the same receipt" is one
 * of the things 0092's block below asserts — two shapes here would let the
 * comparison typecheck while comparing different things.
 */
type LeadReceipt = { total: number; unassigned: number; new_sources: number };

/** Two sources, so "a rep sees theirs and not the other's" is askable. */
const SOURCE_A = `${tag} source A`;
const SOURCE_B = `${tag} source B`;

suite("0078 leads RLS, masking and the two RPCs", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repAId = "";
  let leadId = "";
  let adminId = "";
  let repBId = "";
  let campus = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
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
    campus = campuses.data?.[0]?.id ?? "";
    if (!campus) throw new Error("No campus to put the test members on.");

    // An admin has no campus (FO021); a rep and a team lead each have one.
    const adminUser = await makeUser("admin", null);
    const leadUser = await makeUser("team_lead", campus);
    const aUser = await makeUser("rep", campus);
    const bUser = await makeUser("rep", campus);
    admin = adminUser.client;
    adminId = adminUser.id;
    lead = leadUser.client;
    leadId = leadUser.id;
    repA = aUser.client;
    repB = bUser.client;
    repAId = aUser.id;
    repBId = bUser.id;

    /*
     * The upload, through the RPC rather than by direct insert — the point is
     * to exercise the path the app uses. Source A is masked, source B is not,
     * and one row has no source at all so the Unassigned bucket exists.
     */
    const replaced = await admin.rpc("replace_leads", {
      p_rows: [
        {
          source_name: SOURCE_A,
          name: "Masked Asha",
          email: "asha@example.test",
          mobile: "9876500001",
          city: "Ahmedabad",
          state: "Gujarat",
          payment_status: "Approved",
        },
        {
          source_name: SOURCE_B,
          name: "Visible Binod",
          email: "binod@example.test",
          mobile: "9876500002",
          city: "Surat",
          state: "Gujarat",
          payment_status: "Pending",
        },
        {
          source_name: "",
          name: "Orphan Chandni",
          email: "chandni@example.test",
          mobile: "9876500003",
        },
      ],
      p_masked_sources: [SOURCE_A],
    });
    if (replaced.error) throw replaced.error;

    // Rep A works both sources; rep B works neither. Mapped AFTER the upload,
    // which is the real order of events and proves the mapping is independent
    // of the snapshot.
    const mapped = await admin.from("lead_source_reps").insert([
      { source_name: SOURCE_A, rep_id: repAId },
      { source_name: SOURCE_B, rep_id: repAId },
    ]);
    if (mapped.error) throw mapped.error;
  });

  afterAll(async () => {
    if (!configured) return;
    // The snapshot first: leads_source_fk is ON DELETE RESTRICT, so the
    // catalogue cannot go while any lead still points at it.
    await service.from("leads").delete().in("source_name", [SOURCE_A, SOURCE_B]);
    await service.from("leads").delete().is("source_name", null);
    await service
      .from("lead_source_reps")
      .delete()
      .in("source_name", [SOURCE_A, SOURCE_B]);
    await service.from("lead_sources").delete().in("name", [SOURCE_A, SOURCE_B]);

    /*
     * ⚠ THE PROFILE ROW AS WELL AS THE AUTH USER, AND THE FIRST VERSION OF
     * THIS TEARDOWN FORGOT THE FIRST HALF — the same mistake the cascade test
     * further down was built on, in the one place where it leaves a mess
     * instead of a failure.
     *
     * `auth.admin.deleteUser()` removes the row in `auth.users` and nothing in
     * `public.profiles`. So every run left four synthetic members behind, and
     * they ACCUMULATE: a local database used for screenshots ends up with a
     * dozen fake reps and admins on the Team screen and in this feature's own
     * report.
     *
     * ⚠ AND `delete from profiles` AS THE SERVICE CLIENT DOES NOT WORK, which
     * was the obvious fix and is worth recording so nobody tries it again:
     *
     *   ERROR: Call report edit history is append-only
     *   CONTEXT: ... UPDATE ONLY "call_report_edits" SET "edited_by" = NULL
     *
     * `call_report_edits.edited_by` is ON DELETE SET NULL, and 0063's
     * append-only trigger is STATEMENT-level — so it fires on the cascade even
     * when the member has no edit history at all, and bypassing RLS with the
     * service key does not help because this is a trigger, not a policy.
     * `delete_member()` (0068) is the only thing that gets past it: it sets the
     * `kubeats.deleting_member` GUC around exactly that window, which is not
     * reachable through PostgREST.
     *
     * So the production path is the teardown too, for everyone it will accept.
     * It refuses two cases by design — the caller themselves, and the last
     * admin — so the fixture's own admin cannot remove itself and ONE profile
     * row per run survives. That is a known residue rather than a silent one;
     * clear it on a local database with:
     *
     *   delete from public.profiles where name like 'test:leads:%';
     *
     * run as a superuser in psql, where the GUC can be set, or simply left:
     * these rows are harmless beyond cluttering a screenshot.
     */
    for (const id of users) {
      if (id === adminId) continue;
      const removed = await admin.rpc("delete_member", { p_member: id });
      // Reported rather than swallowed. A teardown that fails quietly is how
      // the litter above accumulated unnoticed in the first place.
      if (removed.error) {
        console.warn(
          `[leads.test] delete_member(${id}) failed: ${removed.error.message}`,
        );
      }
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* replace_leads()                                                   */
  /* ---------------------------------------------------------------- */

  it("learns the new sources and reports what it wrote", async () => {
    const sources = await service
      .from("lead_sources")
      .select("name, is_active")
      .in("name", [SOURCE_A, SOURCE_B]);
    expect(sources.error).toBeNull();
    expect(sources.data).toHaveLength(2);
    expect(sources.data?.every((row) => row.is_active)).toBe(true);
  });

  it("sends a blank source to Unassigned instead of refusing the row", async () => {
    const orphan = await service
      .from("leads")
      .select("name, source_name")
      .is("source_name", null);
    expect(orphan.error).toBeNull();
    expect(orphan.data?.map((row) => row.name)).toContain("Orphan Chandni");
  });

  it("flags only the masked source's rows", async () => {
    const rows = await service
      .from("leads")
      .select("source_name, masked")
      .in("source_name", [SOURCE_A, SOURCE_B]);
    expect(rows.error).toBeNull();
    const bySource = new Map(
      (rows.data ?? []).map((row) => [row.source_name, row.masked]),
    );
    expect(bySource.get(SOURCE_A)).toBe(true);
    expect(bySource.get(SOURCE_B)).toBe(false);
  });

  it("refuses a rep and a team lead calling replace_leads at all", async () => {
    for (const [who, client] of [
      ["rep", repA],
      ["team lead", lead],
    ] as const) {
      const attempt = await client.rpc("replace_leads", {
        p_rows: [{ source_name: SOURCE_B, name: "Smuggled" }],
        p_masked_sources: [],
      });
      expect(attempt.error, `${who} was allowed to replace the leads`).not.toBeNull();
    }
    // And nothing landed.
    const smuggled = await service
      .from("leads")
      .select("id")
      .eq("name", "Smuggled");
    expect(smuggled.data ?? []).toHaveLength(0);
  });

  /*
   * ⚠ A SECOND UPLOAD REPLACES RATHER THAN APPENDS, and the previous snapshot
   * is gone. This is the client's requirement stated as a test, because
   * "replace" is the one behaviour a future "merge the new rows in" refactor
   * would quietly break — and the symptom would be a doubling nobody notices
   * until a rep rings the same person twice.
   */
  it("replaces the whole snapshot on a second upload and never un-retires a source", async () => {
    const retired = await admin
      .from("lead_sources")
      .update({ is_active: false })
      .eq("name", SOURCE_B);
    expect(retired.error).toBeNull();

    const again = await admin.rpc("replace_leads", {
      p_rows: [
        { source_name: SOURCE_A, name: "Second Asha", mobile: "9876500009" },
        { source_name: SOURCE_B, name: "Second Binod", mobile: "9876500010" },
      ],
      p_masked_sources: [SOURCE_A],
    });
    expect(again.error).toBeNull();

    const remaining = await service.from("leads").select("name");
    expect(remaining.error).toBeNull();
    const names = (remaining.data ?? []).map((row) => row.name);
    expect(names).toContain("Second Asha");
    // Every row of the first upload is gone, Unassigned included.
    expect(names).not.toContain("Masked Asha");
    expect(names).not.toContain("Orphan Chandni");

    // `on conflict do nothing` rather than an upsert: a fresh upload mentioning
    // a retired source must not silently bring it back. That is the admin's
    // decision, made on the admin screen.
    const stillRetired = await service
      .from("lead_sources")
      .select("is_active")
      .eq("name", SOURCE_B)
      .single();
    expect(stillRetired.data?.is_active).toBe(false);

    // Put the fixture back for the read tests below.
    await admin.from("lead_sources").update({ is_active: true }).eq("name", SOURCE_B);
    const restore = await admin.rpc("replace_leads", {
      p_rows: [
        {
          source_name: SOURCE_A,
          name: "Masked Asha",
          email: "asha@example.test",
          mobile: "9876500001",
        },
        {
          source_name: SOURCE_B,
          name: "Visible Binod",
          email: "binod@example.test",
          mobile: "9876500002",
        },
        { source_name: "", name: "Orphan Chandni", mobile: "9876500003" },
      ],
      p_masked_sources: [SOURCE_A],
    });
    expect(restore.error).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* Reading the table directly                                        */
  /* ---------------------------------------------------------------- */

  /*
   * ⚠ THE LOAD-BEARING ONE. If a rep or a team lead can SELECT any row of
   * public.leads, `my_leads()`'s mask is decoration: they read the table and
   * get the phone number the function withheld.
   *
   * ⚠ AND THIS IS THE ONLY PLACE THAT CAN PROVE IT. The table GRANT is held by
   * `authenticated` and has to be — PostgREST connects as that role for the
   * admin too — so the narrowing is entirely `leads_select`, a policy whose
   * text 0078's DO-block inspects but whose EFFECT only a real rep session can
   * demonstrate. RLS hides a row and never a column, which is why there is no
   * rep policy at all rather than a narrow one: a policy letting a rep see
   * their mapped rows would hand over every column of them.
   */
  it("lets nobody but an admin read a raw contact row", async () => {
    for (const [who, client] of [
      ["rep A", repA],
      ["rep B", repB],
      ["team lead", lead],
    ] as const) {
      const direct = await client.from("leads").select("name, email, mobile");
      // Either refused outright (no privilege) or an empty set (no policy
      // match). Both are acceptable; a row with an email in it is not.
      const rows = direct.data ?? [];
      expect(
        rows.length,
        `${who} read ${rows.length} raw lead rows directly`,
      ).toBe(0);
    }
  });

  it("lets an admin read every lead, Unassigned included and unmasked", async () => {
    const all = await admin.from("leads").select("name, email, mobile, source_name");
    expect(all.error).toBeNull();
    const asha = all.data?.find((row) => row.name === "Masked Asha");
    // An admin sees the real contact detail even for a masked source: they are
    // the one who decided to mask it.
    expect(asha?.email).toBe("asha@example.test");
    expect(all.data?.some((row) => row.source_name === null)).toBe(true);
  });

  it("refuses a rep writing the mapping or the catalogue", async () => {
    const mapping = await repA
      .from("lead_source_reps")
      .insert({ source_name: SOURCE_B, rep_id: repBId });
    expect(mapping.error).not.toBeNull();

    const catalogue = await repA
      .from("lead_sources")
      .insert({ name: `${tag} smuggled source` });
    expect(catalogue.error).not.toBeNull();
  });

  it("shows a rep only their own mapping rows", async () => {
    const mine = await repA.from("lead_source_reps").select("source_name, rep_id");
    expect(mine.error).toBeNull();
    expect(mine.data?.every((row) => row.rep_id === repAId)).toBe(true);
    expect(mine.data).toHaveLength(2);

    // Rep B is mapped to nothing, so sees nothing — not even that A exists.
    const theirs = await repB.from("lead_source_reps").select("source_name");
    expect(theirs.data ?? []).toHaveLength(0);

    // A team lead reads the whole mapping: the Pass-2 summary needs it, and it
    // carries no contact detail.
    const supervisor = await lead
      .from("lead_source_reps")
      .select("source_name")
      .in("source_name", [SOURCE_A, SOURCE_B]);
    expect(supervisor.data).toHaveLength(2);
  });

  /* ---------------------------------------------------------------- */
  /* my_leads()                                                        */
  /* ---------------------------------------------------------------- */

  it("gives a rep the leads of their mapped sources and no others", async () => {
    const mine = await repA.rpc("my_leads");
    expect(mine.error).toBeNull();
    const names = (mine.data ?? []).map((row: { name: string }) => row.name);
    expect(names).toContain("Masked Asha");
    expect(names).toContain("Visible Binod");
    // Never the Unassigned bucket: my_leads() excludes a null source, and a
    // null joins to no mapping anyway. Belt and braces, asserted.
    expect(names).not.toContain("Orphan Chandni");
  });

  /* ⚠ THE MASK, IN THE DATABASE. This is the assertion the feature exists for. */
  it("nulls email and mobile for a masked source, and only for that source", async () => {
    const mine = await repA.rpc("my_leads");
    expect(mine.error).toBeNull();
    const rows = (mine.data ?? []) as {
      name: string;
      email: string | null;
      mobile: string | null;
      masked: boolean;
    }[];

    const asha = rows.find((row) => row.name === "Masked Asha");
    expect(asha?.masked).toBe(true);
    expect(asha?.email).toBeNull();
    expect(asha?.mobile).toBeNull();

    const binod = rows.find((row) => row.name === "Visible Binod");
    expect(binod?.masked).toBe(false);
    expect(binod?.email).toBe("binod@example.test");
    expect(binod?.mobile).toBe("9876500002");
  });

  it("gives a rep with no mapping nothing at all", async () => {
    const theirs = await repB.rpc("my_leads");
    expect(theirs.error).toBeNull();
    expect(theirs.data ?? []).toHaveLength(0);
  });

  /*
   * A team lead gets nothing from my_leads() and correctly so: the mapping maps
   * SOURCES TO REPS, and a lead is not mapped to a supervisor. `supervises()`
   * is deliberately absent from the function — using it there would hand a team
   * lead every contact detail of every rep they supervise, which is exactly
   * what the client asked not to happen. Their summary (Pass 2) is counts.
   */
  it("gives a team lead no raw rows through my_leads either", async () => {
    const supervisor = await lead.rpc("my_leads");
    expect(supervisor.error).toBeNull();
    expect(supervisor.data ?? []).toHaveLength(0);
  });

  it("follows the mapping as it changes, with no re-upload", async () => {
    const mapped = await admin
      .from("lead_source_reps")
      .insert({ source_name: SOURCE_B, rep_id: repBId });
    expect(mapped.error).toBeNull();

    const theirs = await repB.rpc("my_leads");
    expect((theirs.data ?? []).map((row: { name: string }) => row.name)).toEqual([
      "Visible Binod",
    ]);

    // And taking it away takes the leads away, which is what makes the mapping
    // panel's "no reps" state meaningful rather than cosmetic.
    const removed = await admin
      .from("lead_source_reps")
      .delete()
      .eq("source_name", SOURCE_B)
      .eq("rep_id", repBId);
    expect(removed.error).toBeNull();
    const after = await repB.rpc("my_leads");
    expect(after.data ?? []).toHaveLength(0);
  });

  /* ---------------------------------------------------------------- */
  /* The foreign keys, which carry the editing rules with no code       */
  /* ---------------------------------------------------------------- */

  it("refuses deleting a source that is still in use, and renames one cleanly", async () => {
    // ON DELETE RESTRICT, so a source with leads cannot go. Retiring is the
    // only removal path — the same rule the status vocabulary follows.
    const deleted = await admin.from("lead_sources").delete().eq("name", SOURCE_A);
    expect(deleted.error).not.toBeNull();

    // ON UPDATE CASCADE, so a rename carries both the leads and the mapping
    // with it rather than stranding either.
    const renamed = `${SOURCE_A} renamed`;
    const updated = await admin
      .from("lead_sources")
      .update({ name: renamed })
      .eq("name", SOURCE_A);
    expect(updated.error).toBeNull();

    const carried = await service
      .from("leads")
      .select("name")
      .eq("source_name", renamed);
    expect(carried.data?.map((row) => row.name)).toContain("Masked Asha");

    const mappingCarried = await service
      .from("lead_source_reps")
      .select("rep_id")
      .eq("source_name", renamed);
    expect(mappingCarried.data).toHaveLength(1);

    // Rep A still sees it, still masked, under its new name.
    const mine = await repA.rpc("my_leads");
    const asha = ((mine.data ?? []) as { name: string; email: string | null }[]).find(
      (row) => row.name === "Masked Asha",
    );
    expect(asha?.email).toBeNull();

    // Put it back so afterAll's cleanup finds what it expects.
    await admin.from("lead_sources").update({ name: SOURCE_A }).eq("name", renamed);
  });

  /*
   * A deleted member takes their mappings with them — ON DELETE CASCADE on
   * `lead_source_reps_rep_fk`. That is what keeps `delete_member()`
   * (0032/0068) working unchanged: it walks a fixed list of tables and does not
   * know this one exists.
   */
  /*
   * ⚠ DELETED THROUGH `delete_member()`, WHICH IS THE PRODUCTION PATH, AND THE
   * FIRST VERSION OF THIS TEST WAS WRONG ABOUT THAT.
   *
   * It called `service.auth.admin.deleteUser()` and asserted the mapping had
   * gone. It had not, and the test failed — correctly, for a reason that had
   * nothing to do with the foreign key. `auth.users` and `public.profiles` are
   * two tables, and removing the auth user does not remove the profile row on
   * this stack; `lead_source_reps_rep_fk` references `public.profiles`, so
   * nothing it cascades from had been deleted at all. The test was asserting a
   * cascade it had never triggered.
   *
   * `deleteMember()` in src/lib/admin-actions.ts does it in the real order:
   * `delete_member(p_member)` (0068) runs the whole teardown in one
   * transaction and its step (g) is `delete from public.profiles where id =
   * p_member` — THAT is the delete the cascade hangs off — and only afterwards
   * does the action remove the auth user. This test does the same two steps in
   * the same order, so it exercises the path a real deletion takes rather than
   * a shortcut that happens to leave the row alone.
   *
   * It also proves something the FK alone does not: `delete_member()` walks a
   * FIXED LIST of eight tables and has never heard of `lead_source_reps`.
   * 0078's comment on the FK says the cascade is what keeps that function
   * working unchanged; this is the assertion behind that claim, and it would
   * fail the day somebody converted the FK to `on delete restrict` — which
   * would make every member deletion fail with 23503 for a rep who happened to
   * work a lead source.
   */
  it("takes a deleted member's mappings with them, through delete_member()", async () => {
    const spare = await makeUser("rep", campus);
    const mapped = await admin
      .from("lead_source_reps")
      .insert({ source_name: SOURCE_B, rep_id: spare.id });
    expect(mapped.error).toBeNull();

    // Present before, so the assertion after it is about the delete and not
    // about an insert that silently failed.
    const before = await service
      .from("lead_source_reps")
      .select("rep_id")
      .eq("rep_id", spare.id);
    expect(before.data).toHaveLength(1);

    // The production path, as the admin — `delete_member()` is SECURITY
    // DEFINER with `is_admin()` as its first statement, so this also proves the
    // teardown is reachable for a rep who works a lead source.
    const removed = await admin.rpc("delete_member", { p_member: spare.id });
    expect(removed.error).toBeNull();
    // It reports what it removed, by table. `lead_source_reps` is deliberately
    // absent from that receipt: the function does not know about the table, and
    // the cascade is what cleared it.
    expect(removed.data).toMatchObject({ profiles: 1 });

    const orphaned = await service
      .from("lead_source_reps")
      .select("rep_id")
      .eq("rep_id", spare.id);
    expect(orphaned.data ?? []).toHaveLength(0);

    // The auth user second, exactly as the action does it — see the ordering
    // note at the head of 0032.
    await service.auth.admin.deleteUser(spare.id);
    users.splice(users.indexOf(spare.id), 1);
  });

  /* ---------------------------------------------------------------- */
  /* leads_report() — migrations 0079 and 0082                         */
  /* ---------------------------------------------------------------- */

  /**
   * The staff summary. Five things are being proved here and only the first two
   * are about arithmetic:
   *
   *   - the counts and the payment split are right;
   *   - the Admission and Verified counts (0082) are right, and are INDEPENDENT
   *     of the payment split — a lead may be Admitted with payment pending;
   *   - `supervises()` scopes it — admin sees every rep, a team lead sees only
   *     the reps whose team_lead_id is them, a rep sees nothing;
   *   - the ROW SHAPE carries no contact column, which is what makes it safe to
   *     hand a team lead unfiltered;
   *   - masking does not move a count, because `masked` hides a lead's contact
   *     detail and not the lead.
   *
   * ⚠ The fixture is re-seeded in this block's own `beforeAll`-equivalent step
   * rather than relying on the state the tests above leave behind: several of
   * them replace the snapshot and one renames a source, so depending on their
   * order would make a count assertion here fail for a reason that has nothing
   * to do with the report.
   */
  describe("leads_report", () => {
    /**
     * Rep A: SOURCE_A (masked, 2 leads) + SOURCE_B (unmasked, 3 leads).
     *
     * ⚠ THE ADMISSION AND VERIFICATION VALUES ARE CHOSEN TO CROSS THE PAYMENT
     * SPLIT, NOT TO AGREE WITH IT. `B one` has paid and is NOT admitted;
     * `B two` has not paid and IS admitted; `B three` paid under a third status
     * entirely and is verified. So no admission or verified figure below can be
     * arrived at from `approved`, `pending` or `total` — which is the point,
     * because deriving one from the other is the plausible-looking wrong change
     * these counts exist to be protected from.
     *
     * ⚠ THE VERIFICATION VALUES ARE THE CLIENT'S OWN, SINCE MIGRATION 0098.
     * They used to be the bare word "Verified", which is what 0082's predicate
     * compared against and what no Meritto export has ever contained. Measured
     * on their real file — 80,012 rows — the column holds exactly four values:
     * `NOT VERIFIED`, `BOTH VERIFIED`, `MOBILE VERIFIED`, `EMAIL VERIFIED`.
     * `ilike 'Verified'` matched none of them, so the report read 0 while
     * 12,170 leads were verified. 0098 counts the three POSITIVE values,
     * folded with `upper(btrim(...))`, and this fixture is now written in that
     * vocabulary — one row per positive value, plus the negative that must not
     * count.
     *
     * ⚠ THE FIGURES ARE UNCHANGED ON PURPOSE: 1 for SOURCE_A, 2 for SOURCE_B,
     * 3 in total, exactly as before. Every assertion around this seed therefore
     * still describes the same fixture, and a diff of this file shows the
     * VOCABULARY moving and not the arithmetic — which is what a predicate fix
     * should look like.
     *
     * Four properties of the predicates ride along in the data rather than in
     * tests of their own:
     *
     *   - CASE IS FOLDED ON BOTH SIDES. `B two` carries a lowercase "admitted"
     *     for `ilike`, `A one` a mixed-case "Mobile Verified" and `B three` a
     *     lowercase "email verified" for 0098's `upper(btrim(...))`. The
     *     client's CRM is free text and their report author may type anything.
     *   - NEITHER PREDICATE IS A SUBSTRING MATCH. "Not Admitted" and
     *     "NOT VERIFIED" must NOT count — `%Admitted%` and `%VERIFIED%` would
     *     each match both sides and silently report the opposite of the truth,
     *     which is the single worst way this could be wrong. `NOT VERIFIED` is
     *     85% of the client's real file, so a wildcard here would report every
     *     lead as verified.
     *   - ALL THREE POSITIVE VALUES COUNT, AND THEY DO NOT OVERLAP. The
     *     client's own rule emits `BOTH VERIFIED` when both channels are, so
     *     `MOBILE VERIFIED` already means "mobile and not email" and summing
     *     the three is a count of leads, never of channels.
     *   - `replace_leads()` BTRIMS EVERY CELL. `B three`'s verification arrives
     *     padded with spaces and must still count.
     *
     * The payment figures are untouched by any of it: every row keeps the
     * `payment_status` it had before 0082, so the assertions above this seed
     * still describe the same fixture.
     */
    const seed = async () => {
      const replaced = await admin.rpc("replace_leads", {
        p_rows: [
          // SOURCE_A — masked. One approved, one pending. Both admitted; one
          // verified, by MOBILE and in mixed case. Masking must move none of
          // the four.
          { source_name: SOURCE_A, name: "A one", mobile: "9000000001", payment_status: "Payment Approved", admission_status: "Admitted", verification_status: "Mobile Verified" },
          { source_name: SOURCE_A, name: "A two", mobile: "9000000002", payment_status: "Payment Pending", admission_status: "Admitted" },
          // SOURCE_B — not masked. One approved, one pending, and one with a
          // THIRD status, which must land in total and in neither split.
          // Verification covers the other two positives and the negative.
          { source_name: SOURCE_B, name: "B one", mobile: "9000000003", payment_status: "Payment Approved", admission_status: "Not Admitted", verification_status: "BOTH VERIFIED" },
          { source_name: SOURCE_B, name: "B two", mobile: "9000000004", payment_status: "Payment Pending", admission_status: "admitted", verification_status: "NOT VERIFIED" },
          { source_name: SOURCE_B, name: "B three", mobile: "9000000005", payment_status: "Refund Initiated", verification_status: "   email verified   " },
          // No source at all. It belongs to nobody, so it must appear in NO
          // rep's row — the report joins through the mapping, and a null
          // source joins to nothing. Admitted AND verified, so a broken join
          // would overstate both new counts and not just `total`.
          { source_name: "", name: "Orphan", mobile: "9000000006", payment_status: "Payment Approved", admission_status: "Admitted", verification_status: "BOTH VERIFIED" },
        ],
        p_masked_sources: [SOURCE_A],
      });
      if (replaced.error) throw replaced.error;

      // Rep A works both; rep B works neither.
      await service
        .from("lead_source_reps")
        .delete()
        .in("source_name", [SOURCE_A, SOURCE_B]);
      const mapped = await admin.from("lead_source_reps").insert([
        { source_name: SOURCE_A, rep_id: repAId },
        { source_name: SOURCE_B, rep_id: repAId },
      ]);
      if (mapped.error) throw mapped.error;
    };

    type ReportRow = {
      rep_id: string;
      rep_name: string;
      source_name: string;
      total: number;
      approved: number;
      pending: number;
      admission: number;
      verified: number;
    };

    const mine = (rows: ReportRow[]) =>
      rows.filter((r) => r.source_name === SOURCE_A || r.source_name === SOURCE_B);

    beforeAll(seed);

    it("gives an admin the per-source counts with the payment split", async () => {
      const report = await admin.rpc("leads_report");
      expect(report.error).toBeNull();

      const rows = mine((report.data ?? []) as ReportRow[]);
      const bySource = new Map(rows.map((r) => [r.source_name, r]));

      expect(bySource.get(SOURCE_A)).toMatchObject({
        rep_id: repAId,
        total: 2,
        approved: 1,
        pending: 1,
      });
      // The third status counts in `total` only, so approved + pending < total.
      expect(bySource.get(SOURCE_B)).toMatchObject({
        rep_id: repAId,
        total: 3,
        approved: 1,
        pending: 1,
      });
    });

    /*
     * ⚠ THE TWO COUNTS MIGRATION 0082 ADDED, FROM THE LEADS' OWN FIELDS.
     *
     *   SOURCE_A  2 leads, both "Admitted", one "Verified"   -> 2 and 1
     *   SOURCE_B  3 leads: "Not Admitted", "admitted",
     *             (none); "Verified", "Not Verified",
     *             "   Verified   "                           -> 1 and 2
     *
     * Every one of those six values is doing a job — see the seed's header for
     * which. The figures are asserted per source rather than only in total,
     * because the screen renders a row per source and a count that is right
     * overall and wrong on one line is the failure a client spots.
     */
    it("counts Admitted and Verified from the leads' own status fields", async () => {
      const report = await admin.rpc("leads_report");
      expect(report.error).toBeNull();

      const bySource = new Map(
        mine((report.data ?? []) as ReportRow[]).map((r) => [r.source_name, r]),
      );

      expect(bySource.get(SOURCE_A)).toMatchObject({
        total: 2,
        admission: 2,
        // "Mobile Verified" counts, folded for case by 0098's
        // upper(btrim(...)); the row with no verification value does not.
        verified: 1,
      });
      expect(bySource.get(SOURCE_B)).toMatchObject({
        total: 3,
        // "admitted" counts (ilike is case-insensitive); "Not Admitted" does
        // NOT (ilike with no wildcard is equality, not a substring match).
        admission: 1,
        // "BOTH VERIFIED" and "   email verified   " both count — 0098 folds
        // case and replace_leads() btrims every cell — and "NOT VERIFIED"
        // does not, because the predicate is an `in` list and never a
        // wildcard.
        verified: 2,
      });
    });

    /*
     * ⚠ THE REGRESSION MIGRATION 0098 EXISTS FOR, STATED AS ITS OWN TEST.
     *
     * 0082 compared `verification_status` against the bare word "Verified",
     * which matches NONE of the four values the client's export holds — so the
     * report read 0 for every rep while 12,170 of their 80,012 leads were
     * verified. A zero that means "wrong predicate" and a zero that means "no
     * data" look identical on a screen, and 0082's own header had supplied a
     * reason to expect the second, which is how it survived.
     *
     * So this asserts the count is non-zero on a fixture whose verification
     * values are all written in the client's vocabulary and none of which is
     * the bare word. Written separately from the figures above because THOSE
     * would still pass if somebody restored the old predicate and changed the
     * fixture back to match it; this one says what the fixture is for.
     */
    it("counts the verification values the client's export actually holds", async () => {
      const report = await admin.rpc("leads_report");
      const rows = mine((report.data ?? []) as ReportRow[]);

      // Not one row of the fixture carries the bare word "Verified", so a
      // report that still compared against it would read 0 everywhere.
      expect(rows.reduce((sum, r) => sum + r.verified, 0)).toBe(3);
      expect(rows.every((r) => r.verified === 0)).toBe(false);

      // ⚠ AND THE NEGATIVE, WHICH IS THE WORSE HALF. "NOT VERIFIED" ends with
      // the word, so `like '%VERIFIED%'` — the tempting one-character fix —
      // would match it too. SOURCE_B has three leads and exactly one of them
      // is NOT VERIFIED, so a wildcard would report 3 here rather than 2.
      expect(rows.find((r) => r.source_name === SOURCE_B)?.verified).toBe(2);
    });

    /*
     * ⚠ INDEPENDENT OF THE PAYMENT SPLIT, WHICH IS THE WHOLE REASON THESE ARE
     * SEPARATE COLUMNS. A lead may be Admitted with payment still pending, and
     * paid without being admitted — so the two pairs must be able to disagree,
     * and on SOURCE_B they do in both directions at once:
     *
     *   B one   Payment Approved   Not Admitted    paid, not admitted
     *   B two   Payment Pending    admitted        admitted, not paid
     *
     * Asserted as "the figures are not equal and not derivable" rather than by
     * inspecting SQL, because the wrong implementation this guards against —
     * counting `payment_status ilike 'Payment Approved'` into `admission`
     * because that column actually has data — produces a number that looks
     * entirely plausible on a screen. Migration 0082 §4e is the same assertion
     * made against the function body.
     */
    it("does not derive either count from payment_status", async () => {
      const report = await admin.rpc("leads_report");
      const bySource = new Map(
        mine((report.data ?? []) as ReportRow[]).map((r) => [r.source_name, r]),
      );

      const b = bySource.get(SOURCE_B)!;
      // One paid, one admitted, and they are not the same lead.
      expect(b.approved).toBe(1);
      expect(b.admission).toBe(1);
      expect(b.verified).toBe(2);
      // `verified` exceeds both payment counts, so it cannot be either of them
      // or any subset of them.
      expect(b.verified).toBeGreaterThan(b.approved);
      expect(b.verified).toBeGreaterThan(b.pending);

      // And on SOURCE_A admission exceeds approved, the other way round from
      // what a payment-derived figure could ever produce.
      const a = bySource.get(SOURCE_A)!;
      expect(a.admission).toBeGreaterThan(a.approved);
    });

    /*
     * Both counts are bounded by `total` for the same reason the payment pair
     * is: `ilike` on a bare literal, so an unrecognised value is in `total` and
     * in neither new column. There is deliberately no "not admitted"
     * remainder — see LeadsReportSource in src/lib/leads-report.ts for why the
     * screen derives one for payment and not for these.
     */
    it("keeps both counts within the total", async () => {
      const report = await admin.rpc("leads_report");
      for (const row of (report.data ?? []) as ReportRow[]) {
        expect(row.admission).toBeLessThanOrEqual(row.total);
        expect(row.verified).toBeLessThanOrEqual(row.total);
        expect(row.admission).toBeGreaterThanOrEqual(0);
        expect(row.verified).toBeGreaterThanOrEqual(0);
      }
    });

    /*
     * ⚠ MASKING MUST NOT MOVE A COUNT. SOURCE_A is masked and SOURCE_B is not;
     * if the report ever started reading `masked`, a supervisor comparing two
     * reps would see one of them apparently doing less work for a reason that
     * has nothing to do with them.
     */
    it("counts a masked source exactly as an unmasked one", async () => {
      const report = await admin.rpc("leads_report");
      const rows = mine((report.data ?? []) as ReportRow[]);

      const maskedRow = rows.find((r) => r.source_name === SOURCE_A);
      expect(maskedRow?.total).toBe(2);
      expect(maskedRow?.approved).toBe(1);
      // ⚠ AND NOT THE NEW COUNTS EITHER. 0081's comment on `my_leads()` is
      // explicit that masking hides how to CONTACT a lead and not what stage
      // their application is at, so a masked source's admission and
      // verification figures are exactly as readable as any other's.
      expect(maskedRow?.admission).toBe(2);
      expect(maskedRow?.verified).toBe(1);

      // And the masking itself is still in force on the rep's own read, so
      // this is not passing because somebody turned the mask off.
      const repView = await repA.rpc("my_leads");
      const masked = ((repView.data ?? []) as { name: string; mobile: string | null }[])
        .find((row) => row.name === "A one");
      expect(masked?.mobile).toBeNull();
    });

    /*
     * ⚠ THE ASSERTION THE WHOLE FEATURE RESTS ON. A team lead is handed every
     * row of this function with no filtering above it, so the shape has to be
     * incapable of carrying contact detail. Asserted against the KEYS of what
     * actually came back, not against the migration's text.
     */
    it("returns counts only — no contact column exists in the shape", async () => {
      const report = await admin.rpc("leads_report");
      const rows = (report.data ?? []) as Record<string, unknown>[];
      expect(rows.length).toBeGreaterThan(0);

      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual([
          "admission",
          "approved",
          "pending",
          "rep_id",
          "rep_name",
          "source_name",
          "total",
          "verified",
        ]);
      }
    });

    it("never attributes an unassigned lead to anybody", async () => {
      const report = await admin.rpc("leads_report");
      const rows = (report.data ?? []) as ReportRow[];
      // Six leads were seeded, one with no source. The two mapped sources
      // account for five; the orphan is in no rep's row.
      expect(mine(rows).reduce((sum, r) => sum + r.total, 0)).toBe(5);
      expect(rows.every((r) => r.source_name !== null && r.source_name !== "")).toBe(
        true,
      );
      // ⚠ AND NOT INTO THE NEW COUNTS EITHER. The orphan is Admitted and
      // Verified, so a join that picked it up would read 4 and 4 here rather
      // than 3 and 3 — and would do it without moving `total` if somebody ever
      // counted the two new columns off a different join.
      expect(mine(rows).reduce((sum, r) => sum + r.admission, 0)).toBe(3);
      expect(mine(rows).reduce((sum, r) => sum + r.verified, 0)).toBe(3);
    });

    /*
     * ⚠ THE SCOPING, BOTH WAYS ROUND. `leads_report()` is SECURITY DEFINER, so
     * RLS is bypassed inside it and `where public.supervises(m.rep_id)` is the
     * ONLY boundary. A team lead with no reps under them must therefore get
     * NOTHING — and the same lead, once rep A is put on their team, must get
     * exactly rep A.
     */
    it("scopes a team lead to their own reps and nobody else's", async () => {
      // Before: the lead supervises nobody, so supervises() matches no rep.
      const before = await lead.rpc("leads_report");
      expect(before.error).toBeNull();
      expect(mine((before.data ?? []) as ReportRow[])).toHaveLength(0);

      // Put rep A under them. Written as the service client because the
      // promotion path is 0043's own RPC and is not what this test is about.
      const assigned = await service
        .from("profiles")
        .update({ team_lead_id: leadId })
        .eq("id", repAId);
      expect(assigned.error).toBeNull();

      try {
        const after = await lead.rpc("leads_report");
        expect(after.error).toBeNull();
        const rows = mine((after.data ?? []) as ReportRow[]);
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.rep_id === repAId)).toBe(true);
        // The same counts the admin saw — the scope narrows which REPS, never
        // which leads of theirs. All six, so a count that only an admin can
        // see correctly would fail here rather than on a team lead's screen.
        expect(rows.find((r) => r.source_name === SOURCE_B)).toMatchObject({
          total: 3,
          approved: 1,
          pending: 1,
          admission: 1,
          verified: 2,
        });

        // ⚠ And rep B, who is NOT on their team, is still absent. This is the
        // half that would break if the WHERE clause were dropped.
        expect(rows.some((r) => r.rep_id === repBId)).toBe(false);
      } finally {
        await service
          .from("profiles")
          .update({ team_lead_id: null })
          .eq("id", repAId);
      }
    });

    /*
     * A rep gets NOTHING from this report. `supervises()` would match a rep
     * against themselves, and the join through `lead_source_reps` would find
     * their own mapping rows — so the body now also requires `not is_rep()`,
     * refusing a rep who calls the RPC directly. The report is admin +
     * team-lead only; the screen is staff-gated, and this is the function-level
     * guarantee underneath that.
     */
    it("gives a rep nothing from the report", async () => {
      const report = await repB.rpc("leads_report");
      expect(report.error).toBeNull();
      const rows = (report.data ?? []) as ReportRow[];
      // Rep B is mapped to nothing, so there is nothing of their own either.
      expect(mine(rows)).toHaveLength(0);
      // And whatever came back, none of it is somebody else's.
      expect(rows.every((r) => r.rep_id === repBId)).toBe(true);

      // Rep A IS mapped, yet gets nothing: the report refuses a rep outright.
      const own = await repA.rpc("leads_report");
      expect(own.error).toBeNull();
      const ownRows = (own.data ?? []) as ReportRow[];
      expect(ownRows.every((r) => r.rep_id === repAId)).toBe(true);
      expect(mine(ownRows)).toHaveLength(0);
    });

    it("refuses an unauthenticated caller", async () => {
      const stranger = createClient(url!, anon!, {
        auth: { persistSession: false },
      });
      const attempt = await stranger.rpc("leads_report");
      expect(attempt.error).not.toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* The eight Format columns — migration 0081                         */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE WHOLE CHAIN, BECAUSE EVERY LINK IN IT CAN DROP A COLUMN SILENTLY.
   *
   * 0081 added eight columns in four places that have to agree — the header
   * table in `validation/lead.ts`, `replace_leads()`'s `parsed` CTE, the same
   * function's INSERT column list, and `my_leads()`'s row shape. Get any one
   * wrong and nothing errors: the value simply is not there, and the screens
   * render "—" for data the spreadsheet carried. So this drives the real
   * `parseLeadSheet()` over a real header row, pushes the result through the
   * real RPC, and reads it back as the rep.
   *
   *   - a file WITH the eight headings reaches the rep carrying all eight;
   *   - a file WITHOUT them still imports, with the eight null and the eleven
   *     intact, which is every export the client has sent to date;
   *   - the eight are NOT masked, while email and mobile still are — the one
   *     thing about 0081 that is a policy decision rather than plumbing.
   *
   * ⚠ `parseLeadSheet()` IS IMPORTED RATHER THAN HAND-ROLLED. A literal row
   * object here would prove the two SQL halves and skip the header mapping
   * entirely — and the header mapping is where the client's misspelled
   * "Registation Date" lives, which is the single likeliest thing in this
   * feature to be "corrected" by a future reader and quietly broken.
   */
  describe("0081 Format columns", () => {
    /** The client's eleven headings, in their export's order. */
    const BASE_HEADER = [
      "Registered Name",
      "Registered Email",
      "Registered Mobile",
      "State",
      "City",
      "User Id",
      "SOU",
      "Payment Status",
      "Candidate id",
      "Programs",
      "Admission Status",
    ];

    /* ⚠ "Registation Date" is the CLIENT'S spelling, missing the `r`, and is
       not a typo to fix here: it is what a real file carries. */
    const FORMAT_HEADER = [
      ...BASE_HEADER,
      "Registation Date",
      "Verification Status",
      "Form Initiated",
      "Application Id",
      "Counsellor Status",
      "Counsellor Name",
      "Exam Given",
      "Interview Given",
    ];

    type MyLeadRow = Record<string, string | boolean | null>;

    /** The eight, as `my_leads()` returns them, with the values seeded below. */
    const EXPECTED: Record<string, string> = {
      registration_date: "28/11/2026",
      // ⚠ ONE OF THE CLIENT'S OWN FOUR VALUES, SINCE 0098. It was the bare
      // word "Verified" — which `my_leads()` round-trips happily, but which the
      // report's `verified` count can no longer match, because no Meritto
      // export has ever contained it. See the leads_report fixture above.
      verification_status: "BOTH VERIFIED",
      form_initiated: "Yes",
      application_id: "APP-1001",
      counsellor_status: "Contacted",
      counsellor_name: "Priya Nair",
      exam_given: "Yes",
      interview_given: "No",
    };

    beforeAll(async () => {
      /*
       * SOURCE_A is MASKED, and the Format-column row is deliberately put on
       * it rather than on the unmasked source: "the eight survive masking" is
       * the assertion with a decision behind it, and putting them on SOURCE_B
       * would have proved nothing about it.
       */
      const parsed = parseLeadSheet([
        FORMAT_HEADER,
        [
          "Format Asha",
          "format.asha@example.test",
          "`+91-9876500011",
          "Gujarat",
          "Ahmedabad",
          "U-11",
          SOURCE_A,
          "Payment Approved",
          "C-11",
          "B.Tech",
          "Admitted",
          EXPECTED.registration_date,
          EXPECTED.verification_status,
          EXPECTED.form_initiated,
          // The backtick Meritto puts on anything Excel might mangle. Stripped
          // by `cell`, so what reaches the database is the bare id.
          `\`${EXPECTED.application_id}`,
          EXPECTED.counsellor_status,
          EXPECTED.counsellor_name,
          EXPECTED.exam_given,
          EXPECTED.interview_given,
        ],
      ]);
      if (!parsed.ok) throw new Error(`the fixture sheet did not parse: ${parsed.error}`);

      // The ELEVEN-column file, on the unmasked source, so "a file without the
      // eight still imports" is in the same snapshot rather than a second one.
      const legacy = parseLeadSheet([
        BASE_HEADER,
        [
          "Legacy Binod",
          "legacy.binod@example.test",
          "`+91-9876500012",
          "Gujarat",
          "Surat",
          "U-12",
          SOURCE_B,
          "Payment Pending",
          "C-12",
          "",
          "",
        ],
      ]);
      if (!legacy.ok) throw new Error(`the legacy sheet did not parse: ${legacy.error}`);

      const replaced = await admin.rpc("replace_leads", {
        p_rows: [...parsed.rows, ...legacy.rows],
        p_masked_sources: [SOURCE_A],
      });
      if (replaced.error) throw replaced.error;

      // Rep A works both sources. Re-stated rather than inherited: the block
      // above renames a source and re-seeds the mapping, so depending on the
      // order would make a failure here mean something else entirely.
      await service
        .from("lead_source_reps")
        .delete()
        .in("source_name", [SOURCE_A, SOURCE_B]);
      const mapped = await admin.from("lead_source_reps").insert([
        { source_name: SOURCE_A, rep_id: repAId },
        { source_name: SOURCE_B, rep_id: repAId },
      ]);
      if (mapped.error) throw mapped.error;
    });

    it("surfaces every Format column to the rep it belongs to", async () => {
      const mine = await repA.rpc("my_leads");
      expect(mine.error).toBeNull();

      const rows = (mine.data ?? []) as MyLeadRow[];
      const asha = rows.find((row) => row.name === "Format Asha");
      expect(asha, "the Format-column lead did not reach the rep").toBeDefined();

      for (const [column, value] of Object.entries(EXPECTED)) {
        expect(asha?.[column], column).toBe(value);
      }
    });

    /*
     * ⚠ THE ASSERTION WITH A POLICY BEHIND IT. Masking hides how to CONTACT a
     * lead, not what stage their application is at: a rep working a masked
     * source still has to see that a form was initiated and an interview was
     * given, and `counsellor_name` names a member of STAFF rather than the
     * lead. So `my_leads()` wraps its `case when masked` around email and
     * mobile and around nothing else — and this row is on the MASKED source, so
     * a mask that had crept onto the eight would show up here and nowhere else.
     */
    it("does not mask any of the eight, while still masking email and mobile", async () => {
      const mine = await repA.rpc("my_leads");
      const rows = (mine.data ?? []) as MyLeadRow[];
      const asha = rows.find((row) => row.name === "Format Asha");

      expect(asha?.masked).toBe(true);
      expect(asha?.email).toBeNull();
      expect(asha?.mobile).toBeNull();

      /*
       * And every one of the eight came through anyway — asserted against its
       * VALUE, not with `not.toBeNull()`. That weaker form passes when the key
       * is ABSENT, because `undefined` is not null, so it would go green
       * against a database where 0081 has never been applied — i.e. against
       * exactly the state this test exists to rule out. Checked by running the
       * suite with 0081 rolled back, where this now fails and did not before.
       */
      for (const [column, value] of Object.entries(EXPECTED)) {
        expect(asha?.[column], column).toBe(value);
      }
    });

    /*
     * ⚠ THE OTHER HALF OF "ADDITIVE". The client's real export carries none of
     * the eight headings, so this is the normal case rather than an edge one: it
     * must import, keep all eleven of its own values, and come back with eight
     * nulls — never an error, and never a row dropped.
     */
    it("imports a file with none of the eight, nulling them and keeping the eleven", async () => {
      const mine = await repA.rpc("my_leads");
      const rows = (mine.data ?? []) as MyLeadRow[];
      const binod = rows.find((row) => row.name === "Legacy Binod");
      expect(binod, "the eleven-column lead did not import").toBeDefined();

      for (const column of Object.keys(EXPECTED)) {
        expect(binod?.[column], column).toBeNull();
      }

      // The eleven are untouched, and the contact pair is visible because this
      // source is not masked — so the nulls above are the absent columns and
      // not a mask.
      expect(binod?.masked).toBe(false);
      expect(binod?.email).toBe("legacy.binod@example.test");
      expect(binod?.mobile).toBe("+91-9876500012");
      expect(binod?.city).toBe("Surat");
      expect(binod?.payment_status).toBe("Payment Pending");
    });

    /*
     * The row shape, asked of what actually came back rather than of the
     * migration's text. Twenty columns: 0078's twelve plus 0081's eight, and
     * nothing else — a nineteenth spreadsheet column arriving by accident would
     * show up here.
     */
    it("returns exactly twenty columns, 0078's twelve plus 0081's eight", async () => {
      const mine = await repA.rpc("my_leads");
      const rows = (mine.data ?? []) as MyLeadRow[];
      expect(rows.length).toBeGreaterThan(0);

      expect(Object.keys(rows[0]).sort()).toEqual([
        "admission_status",
        "application_id",
        "city",
        "counsellor_name",
        "counsellor_status",
        "email",
        "exam_given",
        "form_initiated",
        "id",
        "interview_given",
        "masked",
        "mobile",
        "name",
        "payment_status",
        "programs",
        "registration_date",
        "source_name",
        "state",
        "uploaded_at",
        "verification_status",
      ]);
    });

    /*
     * ⚠ AND THE COUNTS-ONLY REPORT IS UNMOVED. `leads_report()` is what a TEAM
     * LEAD reads, and it is safe for them precisely because its row shape
     * cannot carry contact detail. 0081 rewrote two functions over the same
     * table; this is the assertion that it did not widen the third.
     *
     * ⚠ 0082 LATER DID WIDEN IT, BY TWO INTEGERS, SO THE EXPECTED LIST IS
     * EIGHT. What this test is actually about has not changed and is worth
     * stating because the number did: none of the eight FORMAT columns may
     * appear in the shape. `verification_status` is one of them and `verified`
     * is a COUNT OF IT — a different thing, which is exactly why the loop below
     * checks `Object.keys(EXPECTED)` rather than trusting the sorted list
     * above to catch it.
     */
    it("leaves leads_report counts-only and unaffected", async () => {
      const report = await admin.rpc("leads_report");
      expect(report.error).toBeNull();

      const rows = (report.data ?? []) as Record<string, unknown>[];
      const ours = rows.filter(
        (r) => r.source_name === SOURCE_A || r.source_name === SOURCE_B,
      );
      expect(ours).toHaveLength(2);

      for (const row of ours) {
        expect(Object.keys(row).sort()).toEqual([
          "admission",
          "approved",
          "pending",
          "rep_id",
          "rep_name",
          "source_name",
          "total",
          "verified",
        ]);
        for (const column of Object.keys(EXPECTED)) {
          expect(column in row, column).toBe(false);
        }
      }

      // One lead each, and the payment split still reads the same column it
      // always did — so adding eight columns moved no count.
      const bySource = new Map(ours.map((r) => [r.source_name, r]));
      expect(bySource.get(SOURCE_A)).toMatchObject({ total: 1, approved: 1, pending: 0 });
      expect(bySource.get(SOURCE_B)).toMatchObject({ total: 1, approved: 0, pending: 1 });

      /*
       * ⚠ AND THE REPORT'S `verified` READS THE SAME COLUMN `my_leads()` JUST
       * RETURNED. This block's own fixture puts `verification_status:
       * "BOTH VERIFIED"` on SOURCE_A's single lead and nothing on SOURCE_B's,
       * so one and zero is the only pair of answers that can come from 0081's
       * column. It is the one place in the suite where the format column and
       * the count of it are asserted against the same seeded row, which is what
       * would catch 0082 having been pointed at the wrong column entirely —
       * and, since 0098, the count being pointed at the right column with a
       * predicate that cannot match anything in it.
       */
      expect(bySource.get(SOURCE_A)).toMatchObject({ verified: 1 });
      expect(bySource.get(SOURCE_B)).toMatchObject({ verified: 0 });
    });
  });

  /* ---------------------------------------------------------------- */
  /* 0092 - the staged, chunked upload                                 */
  /* ---------------------------------------------------------------- */

  /**
   * Migration 0092's behavioural half.
   *
   * ⚠ WHAT THE DO BLOCK CANNOT PROVE, which is everything that matters here.
   * 0092 §6 proves the SHAPE - the tables exist, the four RPCs are INVOKER with
   * a pinned search_path, the chunks carry no DELETE grant. None of that says
   * the chunked path produces the SAME LEADS as the direct one, and that is the
   * only claim the feature actually rests on: if the two ever disagree, a large
   * file imports slightly wrongly and nothing errors anywhere.
   *
   * THE FIVE GUARANTEES:
   *
   *   1. a staged upload yields exactly what one replace_leads() of the same
   *      rows yields - every column, the masking, and Unassigned;
   *   2. nothing reaches public.leads until the commit, so a cancel or a
   *      refusal leaves the PREVIOUS snapshot whole;
   *   3. one admin cannot touch another admin's batch, and no rep or team lead
   *      can touch any of it;
   *   4. a committed batch takes its slices with it, through a cascade that
   *      reaches a table the caller holds no DELETE on;
   *   5. a slice cannot be sent twice and silently doubled.
   */
  describe("0092 staged chunked upload", () => {
    /** Two fresh sources, so "which are new" is answerable within the block. */
    const CHUNK_A = `${tag} chunk A`;
    const CHUNK_B = `${tag} chunk B`;

    /** A second admin, for the ownership half. The fixture only has one. */
    let other: SupabaseClient;

    /**
     * The header row both paths are fed through.
     *
     * ⚠ IT SAYS "Source", NOT "SOU", ON PURPOSE - that is the second blocker
     * this change fixes, and driving a real header through `parseLeadSheet()`
     * is what proves the alias reaches the database rather than merely existing
     * in a lookup table. Hand-written row objects would skip the link that was
     * actually broken.
     *
     * ALL NINETEEN COLUMNS ARE POPULATED below, because a column that is null
     * on both paths proves nothing about either.
     */
    const HEADED = [
      "Registered Name",
      "Source",
      "Registered Email",
      "Registered Mobile",
      "State",
      "City",
      "User Id",
      "Payment Status",
      "Candidate id",
      "Programs",
      "Admission Status",
      "Registation Date",
      "Verification Status",
      "Form Initiated",
      "Application Id",
      "Counsellor Status",
      "Counsellor Name",
      "Exam Given",
      "Interview Given",
    ];

    const sheetRow = (index: number) => {
      // Three sources in rotation: A (masked), B (not), and blank, so the
      // Unassigned bucket exists on both paths.
      const source = index % 3 === 0 ? CHUNK_A : index % 3 === 1 ? CHUNK_B : "";
      return [
        `Chunked Person ${index}`,
        source,
        `person.${index}@example.test`,
        `98765${String(index).padStart(5, "0")}`,
        "Gujarat",
        "Ahmedabad",
        `USR-${index}`,
        index % 2 === 0 ? "Approved" : "Payment Pending",
        `CAND-${String(index).padStart(6, "0")}`,
        "B.Tech Computer Science and Engineering",
        "Application Submitted",
        "28/11/2026",
        index % 2 === 0 ? "Verified" : "Pending",
        "Yes",
        `APP-${index}`,
        "Contacted",
        "Priyanka Deshmukh",
        "Yes",
        "No",
      ];
    };

    /*
     * ⚠ ENOUGH ROWS TO NEED SEVERAL SLICES AT THE REAL BUDGET, which is the
     * whole point of the number. A count that fitted in one slice would
     * exercise begin -> append -> commit and prove nothing about reassembly,
     * ordering or the `seq` the commit sorts by - and reassembly is exactly
     * where a chunked upload goes wrong. These rows are fully populated, so at
     * `UPLOAD_CHUNK_BYTES` they come out as several slices; the first test
     * asserts that rather than assuming it.
     */
    const ROW_COUNT = 2_400;

    const GRID = [
      HEADED,
      ...Array.from({ length: ROW_COUNT }, (_, i) => sheetRow(i)),
    ];

    /**
     * Every written column of the snapshot, in a comparable order.
     *
     * ⚠ PAGED, BECAUSE PostgREST CAPS A RESPONSE AT 1,000 ROWS. That cap
     * (`max_rows` in supabase/config.toml, and the hosted default) is per
     * REQUEST and silent: the first version of this helper asked for the lot and
     * got exactly 1,000 back with no error, so a 2,400-row fixture "failed" with
     * a length mismatch that said nothing about the upload. Worth recording
     * because the same trap is waiting for anything else in this repo that reads
     * a whole table over REST.
     *
     * `order` is needed for the paging to be stable - without it two ranges can
     * overlap or skip - and the result is re-sorted here anyway, so the
     * comparison is of CONTENT rather than of whatever order Postgres returned.
     */
    const PAGE = 1_000;
    const snapshot = async () => {
      const columns =
        "source_name, name, email, mobile, state, city, user_id, payment_status, candidate_id, programs, admission_status, registration_date, verification_status, form_initiated, application_id, counsellor_status, counsellor_name, exam_given, interview_given, masked";
      const all: Record<string, unknown>[] = [];
      for (let from = 0; ; from += PAGE) {
        const page = await service
          .from("leads")
          .select(columns)
          .order("candidate_id", { ascending: true, nullsFirst: true })
          .order("name", { ascending: true })
          .range(from, from + PAGE - 1);
        expect(page.error).toBeNull();
        const rows = (page.data ?? []) as Record<string, unknown>[];
        all.push(...rows);
        if (rows.length < PAGE) break;
      }
      return all.sort((a, b) => `${a.name}`.localeCompare(`${b.name}`));
    };

    /** The whole chunked upload, as the form performs it. */
    const stagedUpload = async (
      client: SupabaseClient,
      rows: LeadRow[],
      masked: string[],
    ) => {
      const begun = await client.rpc("lead_upload_begin");
      if (begun.error) throw begun.error;
      const batch = begun.data as string;

      const slices = sliceLeadRows(rows);
      for (const slice of slices) {
        const appended = await client.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: slice,
        });
        if (appended.error) throw appended.error;
      }

      const committed = await client.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: masked,
      });
      if (committed.error) throw committed.error;
      return {
        batch,
        slices: slices.length,
        receipt: committed.data as LeadReceipt,
      };
    };

    let parsedRows: LeadRow[] = [];
    let stagedReceipt: LeadReceipt | null = null;
    let stagedSnapshot: Awaited<ReturnType<typeof snapshot>> = [];
    let sliceCount = 0;

    beforeAll(async () => {
      const otherAdmin = await makeUser("admin", null);
      other = otherAdmin.client;

      /*
       * ⚠ THE PARSE IS PART OF WHAT IS UNDER TEST. A "Source"-headed sheet had
       * to be RENAMED in Excel before this change, because "sou" was the only
       * heading that mapped to the source column - so the sheet was not
       * IDENTIFIED at all and the admin was told their leads sheet could not be
       * found. If this throws, that blocker is back.
       */
      const parsed = parseLeadSheet(GRID);
      if (!parsed.ok) {
        throw new Error(`a "Source"-headed sheet was refused: ${parsed.error}`);
      }
      parsedRows = parsed.rows;

      const staged = await stagedUpload(admin, parsedRows, [CHUNK_A]);
      stagedReceipt = staged.receipt;
      sliceCount = staged.slices;
      stagedSnapshot = await snapshot();
    });

    afterAll(async () => {
      if (!configured) return;
      // This block's own sources, cleaned up here rather than left to the
      // suite's teardown, which only knows about SOURCE_A and SOURCE_B.
      await service.from("leads").delete().in("source_name", [CHUNK_A, CHUNK_B]);
      await service.from("leads").delete().is("source_name", null);
      await service.from("lead_sources").delete().in("name", [CHUNK_A, CHUNK_B]);
    });

    /* ---- 1. the same leads as a direct replace --------------------- */

    it("accepts a Source-headed sheet and stages it in several slices", () => {
      expect(parsedRows).toHaveLength(ROW_COUNT);
      // The alias reached the ROWS, not merely the lookup table.
      expect(parsedRows[0].source_name).toBe(CHUNK_A);
      expect(parsedRows[1].source_name).toBe(CHUNK_B);
      expect(parsedRows[2].source_name).toBeNull();

      /*
       * Several slices, which is what makes the reassembly assertions below
       * mean anything. Asserted rather than assumed: if the slicer's budget
       * were ever raised past this fixture's size, these tests would silently
       * stop testing reassembly and nothing would fail.
       */
      expect(sliceCount).toBeGreaterThan(1);
    });

    it("reports the same totals a direct replace of the same rows reports", async () => {
      /*
       * ⚠ `new_sources` IS DELIBERATELY NOT COMPARED, AND THE REASON IS THE
       * BEHAVIOUR ITSELF. Source learning is ADD-ONLY: the staged upload in
       * `beforeAll` introduced both sources, so a direct replace of the same
       * rows a moment later finds them already in the catalogue and correctly
       * reports zero new. Asserting the two were equal would be asserting that
       * the add-only rule is broken. Both halves are checked explicitly.
       */
      const direct = await admin.rpc("replace_leads", {
        p_rows: parsedRows,
        p_masked_sources: [CHUNK_A],
      });
      expect(direct.error).toBeNull();
      const receipt = direct.data as LeadReceipt;

      expect(stagedReceipt?.total).toBe(ROW_COUNT);
      expect(receipt.total).toBe(stagedReceipt?.total);
      expect(receipt.unassigned).toBe(stagedReceipt?.unassigned);
      // Every third row carries a blank source: indices 2, 5, 8 ...
      expect(stagedReceipt?.unassigned).toBe(Math.floor((ROW_COUNT + 1) / 3));

      // The staged path learned both sources; the direct one found them.
      expect(stagedReceipt?.new_sources).toBe(2);
      expect(receipt.new_sources).toBe(0);
    });

    /*
     * ⚠ THE ASSERTION THE WHOLE MIGRATION EXISTS FOR. `lead_upload_commit()`
     * and `replace_leads()` call the SAME extracted core, and this proves it
     * rather than taking the migration's word for it: a copy of the
     * nineteen-column insert that had drifted by one column would show up here
     * as a column null on one path and populated on the other, which is
     * otherwise invisible - both paths "work".
     */
    it("writes exactly the same leads as a direct replace, column for column", async () => {
      const direct = await admin.rpc("replace_leads", {
        p_rows: parsedRows,
        p_masked_sources: [CHUNK_A],
      });
      expect(direct.error).toBeNull();

      const directSnapshot = await snapshot();

      expect(directSnapshot).toHaveLength(ROW_COUNT);
      expect(stagedSnapshot).toHaveLength(ROW_COUNT);
      expect(directSnapshot).toEqual(stagedSnapshot);

      // And the three behaviours a drifted copy would lose first: masking by
      // source, Unassigned, and the eight Format columns.
      const byName = new Map(directSnapshot.map((row) => [row.name, row]));
      expect(byName.get("Chunked Person 0")).toMatchObject({
        source_name: CHUNK_A,
        masked: true,
        counsellor_name: "Priyanka Deshmukh",
        registration_date: "28/11/2026",
        interview_given: "No",
      });
      expect(byName.get("Chunked Person 1")).toMatchObject({
        source_name: CHUNK_B,
        masked: false,
      });
      expect(byName.get("Chunked Person 2")).toMatchObject({
        source_name: null,
        /*
         * ⚠ An unsourced row is never masked, because there is no source to
         * have ticked. `r.source_name is not null and ... = any (v_masked)` is
         * what holds that, and dropping the null test would mask every
         * Unassigned lead the moment the array was non-empty.
         */
        masked: false,
      });
    });

    /* ---- 2. nothing is written before the commit ------------------- */

    /*
     * ⚠ THE PREVIOUS SNAPSHOT SURVIVES EVERY WAY AN UPLOAD CAN FAIL, which is
     * the guarantee the client cares about most: the old list is the one their
     * reps are working from, and a half-replaced one is worse than no upload.
     *
     * WHY THERE IS NO "FAILS HALFWAY THROUGH THE INSERT" CASE HERE, stated
     * plainly rather than left as a gap: `public.leads` has no CHECK
     * constraint, no NOT NULL the swap does not fill, and its only foreign key
     * is satisfied by the source-learning step that runs BEFORE the delete - so
     * a post-delete failure is not reachable through the API at all. What is
     * reachable is every refusal below, including the two that get inside the
     * function, and each is asserted to leave the snapshot whole. The rollback
     * itself is plpgsql's: the delete and the insert are statements in one
     * function body, inside the caller's transaction.
     */
    it("leaves the previous snapshot standing when a batch is cancelled", async () => {
      const before = await snapshot();
      expect(before.length).toBeGreaterThan(0);

      const begun = await admin.rpc("lead_upload_begin");
      expect(begun.error).toBeNull();
      const batch = begun.data as string;

      const appended = await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Never Committed" }],
      });
      expect(appended.error).toBeNull();

      // Staged, and NOT in the leads table - which is the half that makes the
      // atomic snapshot true rather than merely likely.
      const stagedOnly = await service
        .from("leads")
        .select("id")
        .eq("name", "Never Committed");
      expect(stagedOnly.data ?? []).toHaveLength(0);

      const cancelled = await admin.rpc("lead_upload_cancel", {
        p_batch: batch,
      });
      expect(cancelled.error).toBeNull();

      expect(await snapshot()).toEqual(before);
    });

    it("refuses to commit a cancelled batch and leaves the snapshot standing", async () => {
      const before = await snapshot();

      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;
      await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Also Never Committed" }],
      });
      await admin.rpc("lead_upload_cancel", { p_batch: batch });

      const committed = await admin.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [],
      });
      expect(committed.error).not.toBeNull();
      expect(await snapshot()).toEqual(before);
    });

    /*
     * An empty batch is the one refusal an admin could reach by accident - a
     * browser that lost its connection before the first slice landed. It must
     * not replace the snapshot with nothing, which is what `jsonb_agg` over no
     * rows would otherwise invite: it returns NULL, and a core that took NULL
     * for "no rows" would have emptied the table.
     */
    it("refuses to commit a batch with no slices, rather than emptying the list", async () => {
      const before = await snapshot();
      expect(before.length).toBeGreaterThan(0);

      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;

      const committed = await admin.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [],
      });
      expect(committed.error).not.toBeNull();
      expect(await snapshot()).toEqual(before);

      await admin.rpc("lead_upload_cancel", { p_batch: batch });
    });

    /* ---- 3. ownership and role gating ----------------------------- */

    /*
     * ⚠ `is_admin()` ALONE WOULD NOT HAVE BEEN ENOUGH, and this is the test
     * that says so. Without the owner clause, admin B could append rows to
     * admin A's open batch and have them land in A's snapshot, under A's name,
     * with A's receipt reporting a total they never uploaded.
     */
    it("stops another admin appending to, committing or cancelling someone else's batch", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;
      await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Mine Alone" }],
      });

      const smuggled = await other.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Smuggled In" }],
      });
      expect(
        smuggled.error,
        "another admin appended to the batch",
      ).not.toBeNull();

      const hijacked = await other.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [],
      });
      expect(hijacked.error, "another admin committed the batch").not.toBeNull();

      // Nor can they see it.
      const peeked = await other
        .from("lead_upload_batches")
        .select("id")
        .eq("id", batch);
      expect(peeked.data ?? []).toHaveLength(0);

      // Cancel is SILENT by design - it is called on an error path, where a
      // second error would hide the first - so the proof is that the batch
      // SURVIVES, not that an error came back.
      const sabotaged = await other.rpc("lead_upload_cancel", {
        p_batch: batch,
      });
      expect(sabotaged.error).toBeNull();
      const still = await admin
        .from("lead_upload_batches")
        .select("id")
        .eq("id", batch);
      expect(
        still.data ?? [],
        "another admin cancelled the batch",
      ).toHaveLength(1);

      // And the owner's own commit still works, with only their own row in it.
      const committed = await admin.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [],
      });
      expect(committed.error).toBeNull();
      expect((committed.data as LeadReceipt).total).toBe(1);

      const after = await service.from("leads").select("name");
      expect((after.data ?? []).map((row) => row.name)).toEqual(["Mine Alone"]);

      // Put the comparison snapshot back for the tests that follow.
      const restored = await admin.rpc("replace_leads", {
        p_rows: parsedRows,
        p_masked_sources: [CHUNK_A],
      });
      expect(restored.error).toBeNull();
      expect(await snapshot()).toEqual(stagedSnapshot);
    });

    it("refuses a rep and a team lead at every one of the four RPCs", async () => {
      const before = await snapshot();

      // A real open batch of the admin's, so "refused" cannot be confused with
      // "no such batch".
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;

      for (const [who, client] of [
        ["rep", repA],
        ["team lead", lead],
      ] as const) {
        const started = await client.rpc("lead_upload_begin");
        expect(started.error, `${who} opened a batch`).not.toBeNull();

        const appended = await client.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: `Smuggled by ${who}` }],
        });
        expect(appended.error, `${who} appended a slice`).not.toBeNull();

        const committed = await client.rpc("lead_upload_commit", {
          p_batch: batch,
          p_masked_sources: [],
        });
        expect(committed.error, `${who} committed a batch`).not.toBeNull();

        const cancelled = await client.rpc("lead_upload_cancel", {
          p_batch: batch,
        });
        expect(cancelled.error, `${who} cancelled a batch`).not.toBeNull();

        // And they can read neither staging table.
        for (const table of ["lead_upload_batches", "lead_upload_chunks"]) {
          const read = await client.from(table).select("*");
          expect((read.data ?? []).length, `${who} read ${table}`).toBe(0);
        }
      }

      await admin.rpc("lead_upload_cancel", { p_batch: batch });
      expect(await snapshot()).toEqual(before);
    });

    /* ---- 4 and 5. the slices themselves --------------------------- */

    /*
     * ⚠ THE CASCADE REACHES A TABLE THE CALLER HOLDS NO DELETE ON, which is the
     * one thing in 0092's design that is a claim about Postgres rather than
     * about this schema: a referential action is performed by the system and is
     * not subject to the caller's privileges or to row security. The header says
     * so; this checks it. If it were wrong, every committed batch would leave
     * its slices behind for ever and the staging table would grow without bound.
     */
    it("takes a committed batch's slices with it", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;

      await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Slice Reaper" }],
      });

      const staged = await admin
        .from("lead_upload_chunks")
        .select("seq")
        .eq("batch_id", batch);
      expect(staged.data ?? []).toHaveLength(1);

      const committed = await admin.rpc("lead_upload_commit", {
        p_batch: batch,
        p_masked_sources: [],
      });
      expect(committed.error).toBeNull();

      // Read as the SERVICE role, so "gone" cannot be RLS hiding them.
      const leftoverBatches = await service
        .from("lead_upload_batches")
        .select("id")
        .eq("id", batch);
      expect(leftoverBatches.data ?? []).toHaveLength(0);
      const leftoverChunks = await service
        .from("lead_upload_chunks")
        .select("seq")
        .eq("batch_id", batch);
      expect(
        leftoverChunks.data ?? [],
        "the slices outlived their batch",
      ).toHaveLength(0);

      await admin.rpc("replace_leads", {
        p_rows: parsedRows,
        p_masked_sources: [CHUNK_A],
      });
    });

    /*
     * ⚠ AND A CLIENT CANNOT REMOVE A SLICE BETWEEN THE APPEND AND THE COMMIT.
     * That is what the missing DELETE grant on `lead_upload_chunks` is for: a
     * caller who could drop one would get a snapshot silently short of what
     * they uploaded, with a receipt that agreed with itself.
     */
    it("will not let even an admin delete a staged slice by hand", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;
      await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Undeletable" }],
      });

      const attempt = await admin
        .from("lead_upload_chunks")
        .delete()
        .eq("batch_id", batch);
      expect(attempt.error, "an admin deleted a staged slice").not.toBeNull();

      const survived = await admin
        .from("lead_upload_chunks")
        .select("seq")
        .eq("batch_id", batch);
      expect(survived.data ?? []).toHaveLength(1);

      await admin.rpc("lead_upload_cancel", { p_batch: batch });
    });

    /*
     * ⚠ A RE-SENT SLICE IS A 23505, NOT A SILENT DOUBLING. `seq` is computed by
     * the RPC rather than taken from the client precisely so a retry cannot
     * number two slices the same - but the thing that HOLDS is the unique
     * constraint, so this inserts a duplicate directly to prove the constraint
     * rather than the arithmetic.
     */
    it("refuses a second slice at the same seq", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;
      await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Once" }],
      });

      const duplicate = await admin.from("lead_upload_chunks").insert({
        batch_id: batch,
        seq: 0,
        rows: [{ source_name: CHUNK_B, name: "Twice" }],
      });
      expect(duplicate.error?.code, "a slice could be sent twice").toBe("23505");

      // The RPC keeps counting up, so a genuine next slice is still fine.
      const next = await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: [{ source_name: CHUNK_B, name: "Properly Second" }],
      });
      expect(next.error).toBeNull();

      const seqs = await admin
        .from("lead_upload_chunks")
        .select("seq")
        .eq("batch_id", batch)
        .order("seq");
      expect((seqs.data ?? []).map((row) => row.seq)).toEqual([0, 1]);

      await admin.rpc("lead_upload_cancel", { p_batch: batch });
    });

    /*
     * ⚠ AND THE STAGED COUNT, WHICH MIGRATION 0101 REPURPOSED RATHER THAN
     * RETIRED. It used to be the retry's read-back, and it had to be: a re-sent
     * slice did NOT arrive at the same seq, because the RPC numbered it
     * `max(seq) + 1`, so it inserted cleanly as the next one and the snapshot
     * silently carried those rows twice. 0101 moves the number to the caller and
     * adds `on conflict do nothing`, so a re-send is a no-op and the read-back
     * is gone from that path — see the 0101 block below. What this count answers
     * NOW is the other half: whether every slice the browser sent is actually
     * there, asked once before the irreversible commit, because a caller naming
     * its own numbers is a caller that could leave a GAP.
     *
     * ⚠ THE QUERY SHAPE IS `countStagedSlices()`'S, VERBATIM, and that is the
     * point of testing it here rather than trusting the action. It is a
     * `head: true` exact count on `lead_upload_chunks`, which reaches the rows
     * only through `lead_upload_chunks_select` — a policy asking `is_admin()`
     * AND `admin = auth.uid()` on the parent batch. If that policy hid the rows,
     * the count would come back 0 or null and the guard would read every append
     * as "never landed": the retry would either stop dead on every blip or, far
     * worse, re-send a slice that was already there. Neither failure announces
     * itself, so it is asserted against a real session rather than assumed.
     */
    it("reports how many slices a batch holds, to its owner and to nobody else", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;

      const countFor = async (client: SupabaseClient) =>
        client
          .from("lead_upload_chunks")
          .select("seq", { count: "exact", head: true })
          .eq("batch_id", batch);

      // Nothing staged yet reads as 0, NOT as null — "none" and "cannot tell"
      // lead the guard to opposite decisions, so they must be distinguishable.
      const empty = await countFor(admin);
      expect(empty.error).toBeNull();
      expect(empty.count).toBe(0);

      for (const name of ["First", "Second", "Third"]) {
        const appended = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name }],
        });
        expect(appended.error).toBeNull();
      }

      // Three staged. Since migration 0101 that answers the COMPLETENESS check
      // rather than the retry: `stagedBatchIsComplete(3, 3)` lets a three-slice
      // upload commit and `stagedBatchIsComplete(2, 3)` refuses one missing a
      // slice. See the 0101 block below for why the retry no longer asks.
      const counted = await countFor(admin);
      expect(counted.error).toBeNull();
      expect(counted.count).toBe(3);

      // Another admin sees none of it, so they can never resume it either.
      const peeked = await countFor(other);
      expect(peeked.count ?? 0).toBe(0);

      await admin.rpc("lead_upload_cancel", { p_batch: batch });

      // And a cancelled batch is empty again, which is what makes an abandoned
      // upload safe to walk away from.
      const afterCancel = await countFor(admin);
      expect(afterCancel.count).toBe(0);
    });

    /* ---- 5b. 0101: an idempotent append --------------------------- */

    /**
     * Migration 0101's behavioural half.
     *
     * ⚠ WHAT IT IS FOR. The upload kept stopping part way through the client's
     * 80,000-row export — at 7,999 rows, then at 53,646, then at 80,012, then at
     * 54,496 (part 220 of 322). The position MOVES, which is the whole
     * diagnosis: a data wall fails at the same row every time, so a position
     * that wanders across attempts on one unchanged file means one request out
     * of three hundred-odd met a Worker isolate being recycled. Nothing was
     * behind that request, so the whole upload died with it.
     *
     * ⚠ AND A RETRY COULD NOT SAFELY BE ADDED, which is what the migration
     * fixes. `lead_upload_append()` numbered each slice `max(seq) + 1` ITSELF
     * (0092 §4c) — so a re-sent slice arrived as the NEXT number, inserted
     * cleanly, and `lead_upload_chunks_seq_unique` had nothing to refuse. The
     * commit wrote those rows TWICE with a receipt that agreed with itself. The
     * app worked around it by reading the staged count back and inferring; 0101
     * makes the caller name the slice and inserts `on conflict on constraint
     * lead_upload_chunks_seq_unique do nothing`, so the question is unaskable.
     *
     * ⚠ THE 0092 BLOCK ABOVE IS NOW ALSO THE BACKWARD-COMPATIBILITY TEST, and
     * deliberately left alone for that. `stagedUpload()` and every append in
     * section 5 call the RPC with TWO arguments, exactly as the build that is
     * live today does, and they pass — which is the whole of 0101's claim to be
     * migration-first safe. If `p_seq`'s default were ever dropped, or a second
     * overload added, those tests go red before any of this block does.
     */
    describe("0101 lead_upload_append is idempotent", () => {
      /*
       * ⚠ THE TWO END-TO-END TESTS BELOW COMMIT, SO THEY REPLACE THE SNAPSHOT,
       * and section 6 reads the one `beforeAll` staged. `replace_leads()` is a
       * full replace by design — that is the feature — so the only honest
       * cleanup is to put the fixture back rather than to delete what these
       * wrote. Restored here rather than in the block's own teardown so the
       * order is explicit: these tests run, then the snapshot is the fixture's
       * again, then section 6 counts it.
       */
      afterAll(async () => {
        if (!configured) return;
        await stagedUpload(admin, parsedRows, [CHUNK_A]);
      });

      const seqsIn = async (batch: string) => {
        const rows = await admin
          .from("lead_upload_chunks")
          .select("seq")
          .eq("batch_id", batch)
          .order("seq");
        expect(rows.error).toBeNull();
        return (rows.data ?? []).map((row) => row.seq as number);
      };

      /*
       * ⚠ THE CALLER'S NUMBER IS THE SLICE'S NUMBER, which is the change. Posted
       * out of order on purpose: `max(seq) + 1` would have renumbered them 0, 1,
       * 2 and the assertion would pass for the wrong reason.
       */
      it("stages a slice at the sequence the caller named", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        for (const seq of [2, 0, 1]) {
          const appended = await admin.rpc("lead_upload_append", {
            p_batch: batch,
            p_rows: [{ source_name: CHUNK_B, name: `Slice ${seq}` }],
            p_seq: seq,
          });
          expect(appended.error).toBeNull();
        }

        expect(await seqsIn(batch)).toEqual([0, 1, 2]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ THE ASSERTION THE MIGRATION EXISTS FOR. An isolate terminated after
       * its insert committed and before its response was written looks exactly
       * like a request that never arrived, so the browser posts the same slice
       * again. It must write nothing, and it must not report an error either —
       * a 23505 here would stop the upload just as surely as the duplicate
       * would corrupt it.
       */
      it("makes a re-sent slice a no-op rather than a second copy", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const send = () =>
          admin.rpc("lead_upload_append", {
            p_batch: batch,
            p_rows: [{ source_name: CHUNK_B, name: "Sent Once" }],
            p_seq: 0,
          });

        const first = await send();
        expect(first.error).toBeNull();

        // Four more times, as a retry chain would. Every one a no-op.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const again = await send();
          expect(again.error, "a re-sent slice was refused").toBeNull();
        }

        expect(await seqsIn(batch)).toEqual([0]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ AND THE ROWS OF A RE-SENT SLICE ARE NOT MERGED. `do nothing` keeps the
       * row that is already there, so a retry carrying different rows at the
       * same seq leaves the FIRST ones staged. That is the correct behaviour for
       * this caller — the browser re-sends the identical slice — and it is
       * asserted so that a future `do update` could not be mistaken for a
       * refinement.
       */
      it("keeps the slice already staged rather than overwriting it", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "The Original" }],
          p_seq: 0,
        });
        const overwrite = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "The Impostor" }],
          p_seq: 0,
        });
        expect(overwrite.error).toBeNull();

        const stored = await admin
          .from("lead_upload_chunks")
          .select("rows")
          .eq("batch_id", batch)
          .eq("seq", 0)
          .single();
        expect(stored.error).toBeNull();
        const staged = stored.data?.rows as { name: string }[];
        expect(staged).toHaveLength(1);
        expect(staged[0].name).toBe("The Original");

        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ BOTH CALL SHAPES RESOLVE, WHICH IS THE PGRST203 CHECK. A second
       * overload beside the defaulted one would make a two-argument call
       * ambiguous and break the build that is live today on its first append.
       * The two are mixed in ONE batch here, which also proves the compatibility
       * branch's arithmetic still counts from what the named slices left behind.
       */
      it("still accepts the two-argument call the previous build makes", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const old = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Unmigrated Caller" }],
        });
        expect(old.error, "the two-argument call was refused").toBeNull();
        expect(await seqsIn(batch)).toEqual([0]);

        // A null p_seq spelled out explicitly — what a client would send if it
        // passed the parameter without a value — takes the same branch.
        const explicitNull = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Null Sequence" }],
          p_seq: null,
        });
        expect(explicitNull.error).toBeNull();
        expect(await seqsIn(batch)).toEqual([0, 1]);

        // And a named slice after them, at the next number, which is what a
        // browser mid-upload across a deploy would do.
        const named = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Migrated Caller" }],
          p_seq: 2,
        });
        expect(named.error).toBeNull();
        expect(await seqsIn(batch)).toEqual([0, 1, 2]);

        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ p_seq IS CHECKED, NOT TRUSTED, and both bounds raise a
       * `check_violation` rather than a raw constraint name from inside the
       * insert. The upper bound is the one 0092 could not supply on this branch:
       * it bounded `max(seq)`, which a caller naming 50,000 never goes near.
       */
      it("refuses a sequence outside the slice bounds", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const negative = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Below Zero" }],
          p_seq: -1,
        });
        expect(negative.error?.code).toBe("23514");

        // v_max_chunks is 2,000, so 2,000 is the first refused number.
        const past = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Past The Backstop" }],
          p_seq: 2_000,
        });
        expect(past.error?.code).toBe("23514");

        // And 1,999 is fine, so the bound is where it says it is.
        const last = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "The Last Slice" }],
          p_seq: 1_999,
        });
        expect(last.error).toBeNull();

        expect(await seqsIn(batch)).toEqual([1_999]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ EVERY 0092 GATE STILL FIRES ON THE NEW BRANCH. The migration promises
       * it reproduced them; a `create function` that lost one would be invisible
       * until somebody who should not have been able to upload did.
       */
      it("keeps 0092's gates on the client-assigned branch", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        // Not the batch's owner.
        const stranger = await other.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "Smuggled In" }],
          p_seq: 0,
        });
        expect(stranger.error, "another admin appended to this batch").not.toBeNull();

        // Not an array.
        const notAnArray = await admin.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: { source_name: CHUNK_B, name: "Not A List" },
          p_seq: 0,
        });
        expect(notAnArray.error?.code).toBe("23514");

        // Not a batch at all.
        const noBatch = await admin.rpc("lead_upload_append", {
          p_batch: crypto.randomUUID(),
          p_rows: [{ source_name: CHUNK_B, name: "Nowhere" }],
          p_seq: 0,
        });
        expect(
          noBatch.error,
          "a slice landed in a batch that does not exist",
        ).not.toBeNull();

        // A rep cannot append at all.
        const asRep = await repA.rpc("lead_upload_append", {
          p_batch: batch,
          p_rows: [{ source_name: CHUNK_B, name: "By A Rep" }],
          p_seq: 0,
        });
        expect(asRep.error, "a rep staged a slice").not.toBeNull();

        expect(await seqsIn(batch)).toEqual([]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ AND THE WHOLE THING END TO END: an upload in which one slice is sent
       * twice commits exactly once. This is the assertion the client's failure
       * needed — not that the append returns cleanly, but that the SNAPSHOT
       * carries each row once after a retry chain has run through it.
       *
       * It replaces the snapshot, like every other test in this block, which is
       * why the suite's header says to point it at a local Supabase only.
       */
      it("commits each row exactly once after a slice was re-sent", async () => {
        const rows = Array.from({ length: 12 }, (_, index) => ({
          source_name: index % 2 === 0 ? CHUNK_A : CHUNK_B,
          name: `Retry Row ${index}`,
          candidate_id: `retry-${index}`,
        }));

        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        // Four slices of three, and slice 1 goes up three times — once for the
        // attempt whose response was "lost", twice for the retries.
        const slices = [
          rows.slice(0, 3),
          rows.slice(3, 6),
          rows.slice(6, 9),
          rows.slice(9),
        ];
        let requests = 0;
        for (let index = 0; index < slices.length; index += 1) {
          const attempts = index === 1 ? 3 : 1;
          for (let attempt = 0; attempt < attempts; attempt += 1) {
            requests += 1;
            const appended = await admin.rpc("lead_upload_append", {
              p_batch: batch,
              p_rows: slices[index],
              p_seq: index,
            });
            expect(appended.error).toBeNull();
          }
        }

        // Six requests for four slices, and the batch holds four.
        expect(requests).toBe(6);
        expect(await seqsIn(batch)).toEqual([0, 1, 2, 3]);

        const committed = await admin.rpc("lead_upload_commit", {
          p_batch: batch,
          p_masked_sources: [],
        });
        expect(committed.error).toBeNull();
        expect((committed.data as LeadReceipt).total).toBe(rows.length);

        /*
         * ⚠ AND THE RECEIPT IS NOT THE PROOF — THE ROWS ARE. A receipt counts
         * what the insert said it wrote, which is exactly the number a doubled
         * slice would make agree with itself. So the snapshot is read back and
         * every name checked for uniqueness.
         */
        const stored = await service
          .from("leads")
          .select("candidate_id, name")
          .like("candidate_id", "retry-%");
        expect(stored.error).toBeNull();
        const names = (stored.data ?? []).map((row) => row.name as string).sort();
        expect(names).toHaveLength(rows.length);
        expect(new Set(names).size).toBe(rows.length);
      });

      /*
       * ⚠ AND THE ONE THING A CLIENT-ASSIGNED SEQUENCE GIVES UP, proved rather
       * than argued: a batch with a GAP commits SHORT, with a receipt that looks
       * like a success. `max(seq) + 1` could not produce this. It is why
       * `replaceAll()` asks `stagedBatchIsComplete()` once, after the last
       * append and before the irreversible swap — nothing in the database will
       * refuse it.
       */
      it("commits a gapped batch short, which is what the form's check prevents", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        for (const seq of [0, 2]) {
          const appended = await admin.rpc("lead_upload_append", {
            p_batch: batch,
            p_rows: [
              {
                source_name: CHUNK_B,
                name: `Gapped ${seq}`,
                candidate_id: `gap-${seq}`,
              },
            ],
            p_seq: seq,
          });
          expect(appended.error).toBeNull();
        }

        // Two slices staged where the caller meant three — and the database is
        // perfectly happy, which is the point.
        expect(await seqsIn(batch)).toEqual([0, 2]);

        const committed = await admin.rpc("lead_upload_commit", {
          p_batch: batch,
          p_masked_sources: [],
        });
        expect(committed.error).toBeNull();
        expect((committed.data as LeadReceipt).total).toBe(2);
      });
    });

    /* ---- 5b. the browser's own insert, with the Worker out of the way --- */

    /*
     * ⚠ THIS IS THE PATH THAT NOW SHIPS, AND IT HAS TO BE PROVED AGAINST THE
     * REAL POLICIES RATHER THAN A FAKE CLIENT. Two walls were met in turn and
     * neither is a chunk size anybody can tune around:
     *
     *   500 KB a slice (~95 requests) exhausted the Cloudflare Worker isolate's
     *   FIXED 128 MB and the upload stopped after eight or nine appends, every
     *   time, on three attempts.
     *
     *   128 KB a slice (~322 requests) fixed the memory and met the edge: from
     *   about part 220 EVERY attempt came back HTTP 403 — Cloudflare refusing a
     *   burst of rapid POSTs at one Next endpoint. Migration 0101's retry was
     *   already live and could not help, because all five attempts met the same
     *   403.
     *
     * So the rows stop travelling through our Worker: the browser inserts each
     * slice straight into `lead_upload_chunks` with its own authenticated
     * client, and only `begin`/`commit`/`cancel` — one tiny request each —
     * remain server-side. `src/lib/lead-upload-direct.ts` holds that code.
     *
     * ⚠ AND IT NEEDED NO MIGRATION, WHICH IS WHAT THIS BLOCK CHECKS FIRST. 0092
     * §2 already granted `insert` and `select` on `lead_upload_chunks` to
     * `authenticated` behind policies asking `is_admin()` AND
     * `admin = auth.uid()` on the parent batch — because the append ALWAYS ran
     * as the admin's own session, just one hop further away. Moving the hop does
     * not change who Postgres thinks is asking.
     */
    describe("the browser's direct insert into lead_upload_chunks", () => {
      /*
       * These commit, so they replace the snapshot — the same bargain the 0101
       * block makes, and the same restoration, so section 6 still counts the
       * fixture.
       */
      afterAll(async () => {
        if (!configured) return;
        await stagedUpload(admin, parsedRows, [CHUNK_A]);
      });

      const seqsIn = async (batch: string) => {
        const rows = await admin
          .from("lead_upload_chunks")
          .select("seq")
          .eq("batch_id", batch)
          .order("seq");
        expect(rows.error).toBeNull();
        return (rows.data ?? []).map((row) => row.seq as number);
      };

      /** Exactly what `stageSliceDirect()` posts, including the conflict target. */
      const insertSlice = (
        client: SupabaseClient,
        batch: string,
        rows: unknown,
        seq: number,
      ) =>
        client
          .from("lead_upload_chunks")
          .upsert(
            { batch_id: batch, seq, rows },
            { onConflict: "batch_id,seq", ignoreDuplicates: true },
          );

      it("stages a slice the admin inserts directly, at the seq they named", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        expect(begun.error).toBeNull();
        const batch = begun.data as string;

        // Out of order on purpose: nothing renumbers them now, so 2, 0, 1 must
        // come back as 0, 1, 2 by VALUE rather than by arrival.
        for (const seq of [2, 0, 1]) {
          const inserted = await insertSlice(
            admin,
            batch,
            [{ source_name: CHUNK_B, name: `Direct ${seq}` }],
            seq,
          );
          expect(inserted.error).toBeNull();
        }

        expect(await seqsIn(batch)).toEqual([0, 1, 2]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ THE IDEMPOTENCY, AGAINST A REAL UNIQUE INDEX. `ignoreDuplicates` is
       * PostgREST's `on conflict do nothing`, and it only does anything because
       * `lead_upload_chunks_seq_unique` is there to conflict against. A re-send
       * must write NOTHING — not error, not overwrite.
       */
      it("makes a re-sent slice a no-op rather than a second row", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const slice = [{ source_name: CHUNK_B, name: "Sent Once" }];
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const inserted = await insertSlice(admin, batch, slice, 0);
          expect(inserted.error, `attempt ${attempt + 1} was refused`).toBeNull();
        }

        expect(await seqsIn(batch)).toEqual([0]);

        /*
         * ⚠ AND IT IGNORED THE DUPLICATE RATHER THAN MERGING IT, which is the
         * difference between `resolution=ignore-duplicates` and
         * `merge-duplicates`. A merge would need an UPDATE grant 0092
         * deliberately withheld — so the FIRST payload must be the one that
         * stands, and a re-send carrying different rows must change nothing.
         */
        const overwrite = await insertSlice(
          admin,
          batch,
          [{ source_name: CHUNK_B, name: "Sent Twice" }],
          0,
        );
        expect(overwrite.error).toBeNull();

        const stored = await admin
          .from("lead_upload_chunks")
          .select("rows")
          .eq("batch_id", batch)
          .eq("seq", 0)
          .single();
        expect(stored.error).toBeNull();
        expect((stored.data?.rows as { name: string }[])[0].name).toBe("Sent Once");

        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ THE WHOLE POINT OF NOT NEEDING A MIGRATION: the policies that refused
       * a rep through the RPC refuse them through the table too, because it is
       * the same `is_admin()` evaluated by Postgres on the row. A rep who learns
       * a batch id must be able to do NOTHING with it.
       */
      it("refuses a rep, on both the insert and the read", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const repInsert = await insertSlice(
          repA,
          batch,
          [{ source_name: CHUNK_B, name: "By A Rep" }],
          0,
        );
        expect(repInsert.error, "a rep inserted a slice directly").not.toBeNull();
        expect(repInsert.error?.code).toBe("42501");

        const repRead = await repA
          .from("lead_upload_chunks")
          .select("seq")
          .eq("batch_id", batch);
        // RLS hides rather than errors on a read: an empty list, never a row.
        expect(repRead.data ?? []).toEqual([]);

        const repBatches = await repA.from("lead_upload_batches").select("id");
        expect(repBatches.data ?? []).toEqual([]);

        expect(await seqsIn(batch)).toEqual([]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ AND A SECOND ADMIN IS REFUSED TOO, WHICH `is_admin()` ALONE WOULD NOT
       * DO. The ownership half of the policy is what stops one admin's slices
       * landing in another admin's snapshot, under their name and on their
       * receipt — 0092's header gives that as the reason both clauses are on
       * every policy.
       */
      it("refuses another admin reaching into this batch", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const smuggled = await insertSlice(
          other,
          batch,
          [{ source_name: CHUNK_B, name: "Smuggled In" }],
          0,
        );
        expect(smuggled.error, "another admin inserted a slice").not.toBeNull();
        expect(smuggled.error?.code).toBe("42501");

        const peeked = await other
          .from("lead_upload_chunks")
          .select("seq")
          .eq("batch_id", batch);
        expect(peeked.data ?? []).toEqual([]);

        expect(await seqsIn(batch)).toEqual([]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ THE TABLE'S OWN CHECKS STILL HOLD WITHOUT THE RPC BODY IN FRONT OF
       * THEM, which is the one thing a direct insert genuinely changes. The RPC
       * raised a sentence for a non-array and a negative seq; the constraints
       * `lead_upload_chunks_rows_array` and `lead_upload_chunks_seq_positive`
       * are what actually refuse them, and they are still there.
       */
      it("still refuses a non-array payload and a negative seq", async () => {
        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const notAnArray = await insertSlice(
          admin,
          batch,
          { source_name: CHUNK_B, name: "Not A List" },
          0,
        );
        expect(notAnArray.error?.code).toBe("23514");

        const negative = await insertSlice(
          admin,
          batch,
          [{ source_name: CHUNK_B, name: "Below Zero" }],
          -1,
        );
        expect(negative.error?.code).toBe("23514");

        /*
         * ⚠ A BATCH THAT DOES NOT EXIST IS THE POLICY'S ANSWER, NOT THE FOREIGN
         * KEY'S, and this was measured rather than assumed — the expectation
         * here read 23503 and the database said 42501. The INSERT policy's
         * `exists (select 1 from lead_upload_batches b where b.id = batch_id
         * and b.admin = auth.uid())` cannot be satisfied by a row whose parent
         * is absent, and `with check` is evaluated before the referential
         * action, so the row never reaches `lead_upload_chunks_batch_id_fkey`.
         *
         * It matters only for the retry, and it is safe either way: 42501 and
         * 23503 are BOTH on `appendFailureIsRetryable()`'s permanent list, so a
         * batch swept between `begin` and an insert is terminal whichever of the
         * two answers — which is right, because the upload has to be started
         * again and no number of attempts will un-sweep it.
         */
        const noBatch = await insertSlice(
          admin,
          crypto.randomUUID(),
          [{ source_name: CHUNK_B, name: "Nowhere" }],
          0,
        );
        expect(noBatch.error?.code).toBe("42501");

        expect(await seqsIn(batch)).toEqual([]);
        await admin.rpc("lead_upload_cancel", { p_batch: batch });
      });

      /*
       * ⚠ AND THE WHOLE THING END TO END ON THE SHIPPING PATH: direct inserts,
       * one slice deliberately re-sent, the completeness read the form makes,
       * then the server-side commit. The receipt is not the proof — the ROWS
       * are, because a doubled slice is exactly the failure a receipt agrees
       * with itself about.
       */
      it("commits each row exactly once after a direct slice was re-sent", async () => {
        const rows = Array.from({ length: 12 }, (_, index) => ({
          source_name: index % 2 === 0 ? CHUNK_A : CHUNK_B,
          name: `Direct Row ${index}`,
          candidate_id: `direct-${index}`,
        }));

        const begun = await admin.rpc("lead_upload_begin");
        const batch = begun.data as string;

        const slices = [
          rows.slice(0, 3),
          rows.slice(3, 6),
          rows.slice(6, 9),
          rows.slice(9),
        ];
        let requests = 0;
        for (let index = 0; index < slices.length; index += 1) {
          const attempts = index === 1 ? 3 : 1;
          for (let attempt = 0; attempt < attempts; attempt += 1) {
            requests += 1;
            const inserted = await insertSlice(admin, batch, slices[index], index);
            expect(inserted.error).toBeNull();
          }
        }

        expect(requests).toBe(6);

        /*
         * The completeness check `replaceAll()` makes, in the shape
         * `countStagedSlicesDirect()` makes it — a head request for a count,
         * from the admin's own session, standing in front of the irreversible
         * swap.
         */
        const staged = await admin
          .from("lead_upload_chunks")
          .select("seq", { count: "exact", head: true })
          .eq("batch_id", batch);
        expect(staged.error).toBeNull();
        expect(staged.count).toBe(slices.length);

        const committed = await admin.rpc("lead_upload_commit", {
          p_batch: batch,
          p_masked_sources: [CHUNK_A],
        });
        expect(committed.error).toBeNull();
        expect((committed.data as LeadReceipt).total).toBe(rows.length);

        const stored = await service
          .from("leads")
          .select("candidate_id, name, masked, source_name")
          .like("candidate_id", "direct-%");
        expect(stored.error).toBeNull();
        const names = (stored.data ?? []).map((row) => row.name as string).sort();
        expect(names).toHaveLength(rows.length);
        expect(new Set(names).size).toBe(rows.length);

        // The masking a direct insert cannot compute still applied, because the
        // commit resolves it in SQL against the source each row landed on.
        const maskedRows = (stored.data ?? []).filter(
          (row) => row.source_name === CHUNK_A,
        );
        expect(maskedRows.length).toBeGreaterThan(0);
        expect(maskedRows.every((row) => row.masked === true)).toBe(true);

        // Staging is empty again: the batch took its slices with it.
        expect(await seqsIn(batch)).toEqual([]);
      });
    });

    /* ---- 6. the counts the admin screen reads --------------------- */

    /*
     * ⚠ THE OTHER HALF OF "A LARGE FILE WORKS", AND IT IS A READ. `/leads/manage`
     * used to build its summary by reading EVERY lead row and counting them in
     * TypeScript, on a premise `getLeadsAdminModel()` stated out loud - "the
     * volume is one spreadsheet ... a few kilobytes". The chunked upload made
     * that false, and PostgREST's 1,000-row cap is SILENT: an admin who had
     * just uploaded 40,000 leads saw the receipt say 40,000 and the card above
     * it say "1,000 leads in the current list", which reads exactly like a
     * failed upload. Seen in a browser against a real file.
     *
     * So this block asserts the figures come out of ONE grouped answer and that
     * they agree with the receipt - the comparison an admin makes on screen.
     */
    it("counts every source exactly, past PostgREST's 1,000-row cap", async () => {
      const counts = await admin.rpc("lead_source_counts");
      expect(counts.error).toBeNull();

      const rows = (counts.data ?? []) as {
        source_name: string | null;
        total: number;
        masked_total: number;
      }[];

      /*
       * ⚠ THE FIXTURE IS 2,400 ROWS AND THE CAP IS 1,000, WHICH IS THE WHOLE
       * POINT OF THAT NUMBER. A grouped answer is five rows however large the
       * snapshot, so the cap cannot bite - but a regression that went back to
       * counting rows in the client would read 1,000 here and this total would
       * be wrong by 1,400.
       */
      const total = rows.reduce((sum, row) => sum + Number(row.total), 0);
      expect(total).toBe(ROW_COUNT);

      const bySource = new Map(rows.map((row) => [row.source_name, row]));

      // One row per source, PLUS the null row - which IS the Unassigned bucket,
      // out of the same answer rather than asked for separately.
      expect(bySource.get(null)?.total).toBe(Math.floor((ROW_COUNT + 1) / 3));
      expect(bySource.get(CHUNK_A)?.total).toBe(Math.ceil(ROW_COUNT / 3));
      expect(bySource.get(CHUNK_B)?.total).toBe(Math.floor(ROW_COUNT / 3));

      // And masking, which is what the screen's tick state is computed from:
      // all of A's rows, none of B's, and never an unsourced row.
      expect(bySource.get(CHUNK_A)?.masked_total).toBe(
        bySource.get(CHUNK_A)?.total,
      );
      expect(bySource.get(CHUNK_B)?.masked_total).toBe(0);
      expect(bySource.get(null)?.masked_total).toBe(0);
    });

    /*
     * ⚠ SECURITY INVOKER IS ITS ONLY ACCESS CONTROL, so this is not a
     * formality. `leads_select` is a bare `is_admin()` (0078 §4c) and that is
     * what empties the function for everybody else. A DEFINER rewrite - the
     * shape `leads_report()` next door deliberately uses, for a reason that
     * does not apply here - would hand every signed-in user a per-source census
     * of the leads table.
     */
    it("gives a rep and a team lead no counts at all", async () => {
      for (const [who, client] of [
        ["rep", repA],
        ["team lead", lead],
      ] as const) {
        const counts = await client.rpc("lead_source_counts");
        // Not an error: RLS empties it rather than refusing it, which is the
        // same thing `leads_select` does to a direct select.
        expect(counts.error, who).toBeNull();
        expect((counts.data ?? []).length, `${who} read the lead counts`).toBe(0);
      }
    });

    /*
     * ⚠ 0092 ADDED NO SECOND WAY TO WRITE A SNAPSHOT, which is what makes the
     * column-for-column test above true by construction rather than by luck:
     * `lead_upload_commit()` CALLS `public.replace_leads()`. An earlier draft
     * extracted a shared `replace_leads_from()` core instead - and could not
     * work, because SECURITY INVOKER runs a body as the CALLER and the core was
     * granted to nobody. This test is what remains of it: a stray core left
     * behind by that draft, or a new one added later "to share the logic", is a
     * second copy of the nineteen-column insert waiting to drift.
     */
    it("adds no second snapshot-writing RPC beside replace_leads", async () => {
      const direct = await admin.rpc("replace_leads_from", {
        p_rows: [{ source_name: CHUNK_B, name: "Through The Back Door" }],
        p_masked_sources: [],
      });
      expect(
        direct.error,
        "replace_leads_from exists and is callable - 0092 calls replace_leads() rather than extracting a core",
      ).not.toBeNull();

      const smuggled = await service
        .from("leads")
        .select("id")
        .eq("name", "Through The Back Door");
      expect(smuggled.data ?? []).toHaveLength(0);
    });

    /*
     * ⚠ A PAYLOAD THAT IS NOT AN ARRAY IS REFUSED BY THE TABLE, NOT BY THE
     * FUNCTION, and the difference matters: the CHECK is what holds against a
     * forged call, and it fires at the append rather than inside the commit -
     * where the same bad data would have raised AFTER the delete, on a path
     * whose whole promise is that the previous snapshot survives.
     */
    it("refuses a staged slice that is not a JSON array", async () => {
      const begun = await admin.rpc("lead_upload_begin");
      const batch = begun.data as string;

      const notAnArray = await admin.rpc("lead_upload_append", {
        p_batch: batch,
        p_rows: { source_name: CHUNK_B, name: "Not An Array" },
      });
      expect(notAnArray.error).not.toBeNull();

      const nothing = await admin
        .from("lead_upload_chunks")
        .select("seq")
        .eq("batch_id", batch);
      expect(nothing.data ?? []).toHaveLength(0);

      await admin.rpc("lead_upload_cancel", { p_batch: batch });
    });
  });

  /* ---------------------------------------------------------------- */
  /* anon                                                              */
  /* ---------------------------------------------------------------- */

  it("gives an unauthenticated caller nothing anywhere", async () => {
    const stranger = createClient(url!, anon!, {
      auth: { persistSession: false },
    });
    for (const table of ["leads", "lead_sources", "lead_source_reps"]) {
      const attempt = await stranger.from(table).select("*");
      expect((attempt.data ?? []).length, table).toBe(0);
    }
    const rpc = await stranger.rpc("my_leads");
    expect(rpc.error).not.toBeNull();
  });
});


/* ================================================================== */
/* 0084 - the annual programme targets and the achievement report      */
/* ================================================================== */

/**
 * ⚠ THIS SUITE LIVES IN THIS FILE, AND NOT IN ONE OF ITS OWN, FOR ONE REASON:
 * `replace_leads()` DELETES EVERY LEAD. It is `delete from public.leads where
 * true` followed by an insert (0078 §5, 0081 §2c) — the snapshot swap the whole
 * leads feature is built on — so any two test FILES that both call it destroy
 * each other's fixture. Vitest runs files in parallel across workers and suites
 * within one file in order, each with its own `beforeAll`, so same-file is the
 * serialisation.
 *
 * It was written as `tests/integration/lead-targets.test.ts` first and passed
 * on its own, 35 for 35. In the full run it failed nine tests, because the
 * suite above had replaced the snapshot underneath it. That is the whole
 * argument: a suite that reads `public.leads` cannot be in a file of its own
 * while another file replaces it.
 *
 * The alternatives were weighed and rejected: `fileParallelism: false` makes
 * 121 innocent files serial to fix one conflict, and `sequence.groupOrder` is
 * project-level config, so per-file ordering would mean restructuring
 * `vitest.config.ts` for every suite in the repo.
 *
 * WHAT IT PROVES, which 0084's own DO-block structurally cannot:
 *
 *   1. the save UPSERTS — twice does not duplicate, and saving one rep's sheet
 *      does not touch another rep's numbers;
 *   2. achievement is counted from `form_initiated` and `admission_status` and
 *      is INDEPENDENT of `payment_status`, in the DATABASE;
 *   3. a rep is REFUSED outright and a team lead sees only their own reps;
 *   4. the rows are the UNION of targeted programmes and programmes with
 *      leads, so an unmet commitment and an unmatched programme name are both
 *      visible rather than dropped;
 *   5. the programme filter folds case on both sides.
 *
 * Its sources and member names carry the same `tag` as the suite above, so one
 * teardown query pattern clears either.
 */
/**
 * This suite's own two sources, kept apart from the ones above.
 *
 * Both suites share one `tag`, so the teardown pattern
 * `like 'test:leads:%'` clears either — but the NAMES have to differ, because
 * `lead_sources` is a primary key on the name and the suite above deletes its
 * two in `afterAll`. Sharing them would have each teardown pulling the other's
 * catalogue row out from under it.
 */
const T_SOURCE_A = `${tag} target source A`;
const T_SOURCE_B = `${tag} target source B`;

const YEAR = 2031;
/** A year nothing is written under, so "the year filter bites" is askable. */
const OTHER_YEAR = 2032;

interface TargetReportRow {
  rep_id: string;
  rep_name: string;
  campus_id: string | null;
  program: string;
  form_target: number;
  admission_target: number;
  form_achieved: number;
  admission_achieved: number;
  leads_total: number;
}

suite("0084 lead programme targets, the save and the achievement report", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let adminId = "";
  let repAId = "";
  let repBId = "";
  let leadId = "";
  let otherLeadId = "";
  let campus = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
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
      name: `${tag} tgt ${role}`,
      role,
      campus_id: campusId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  const report = async (
    client: SupabaseClient,
    args: Record<string, unknown> = {},
  ) => {
    const result = await client.rpc("lead_target_achievement", {
      p_admission_year: YEAR,
      ...args,
    });
    return result;
  };

  const rowsFor = async (
    client: SupabaseClient,
    args: Record<string, unknown> = {},
  ): Promise<TargetReportRow[]> => {
    const result = await report(client, args);
    expect(result.error).toBeNull();
    return (result.data ?? []) as TargetReportRow[];
  };

  const find = (rows: TargetReportRow[], repId: string, program: string) =>
    rows.find(
      (row) =>
        row.rep_id === repId &&
        row.program.toLowerCase() === program.toLowerCase(),
    );

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    campus = campuses.data?.[0]?.id ?? "";
    if (!campus) throw new Error("No campus to put the test members on.");

    // An admin has no campus (FO021); a rep and a team lead each have one.
    const adminUser = await makeUser("admin", null);
    const leadUser = await makeUser("team_lead", campus);
    const otherLeadUser = await makeUser("team_lead", campus);
    const aUser = await makeUser("rep", campus);
    const bUser = await makeUser("rep", campus);
    admin = adminUser.client;
    adminId = adminUser.id;
    lead = leadUser.client;
    leadId = leadUser.id;
    otherLeadId = otherLeadUser.id;
    repA = aUser.client;
    repAId = aUser.id;
    repB = bUser.client;
    repBId = bUser.id;

    // Rep A reports to our team lead; rep B reports to a DIFFERENT one. That
    // is what makes guarantee 3 askable: the lead must see A and never B.
    const reporting = await service
      .from("profiles")
      .update({ team_lead_id: leadId })
      .eq("id", repAId);
    if (reporting.error) throw reporting.error;
    const otherReporting = await service
      .from("profiles")
      .update({ team_lead_id: otherLeadId })
      .eq("id", repBId);
    if (otherReporting.error) throw otherReporting.error;

    /*
     * The snapshot, through the RPC rather than by direct insert — the point is
     * to exercise the path the app uses.
     *
     * ⚠ THE PAYMENT STATUSES ARE DELIBERATELY ADVERSARIAL. Every lead that
     * COUNTS towards an achievement has `payment_status: "Payment Pending"`,
     * and the one lead that counts towards NOTHING is "Payment Approved". So a
     * report that had been pointed at `payment_status` — the tempting fix the
     * day both counts read zero, because that is the column with data in it —
     * produces exactly the wrong numbers here rather than coincidentally right
     * ones.
     *
     * B.Tech for rep A: 3 leads, 2 with form_initiated Yes, 1 Admitted.
     * BBA for rep A:    1 lead, 0 forms, 0 admissions (the unconverted case).
     * MBA for rep B:    1 lead, 1 form, 1 admission.
     * A blank-programme lead, which must be excluded from every programme row.
     */
    const replaced = await admin.rpc("replace_leads", {
      p_rows: [
        {
          source_name: T_SOURCE_A,
          name: `${tag} tgt one`,
          programs: "B.Tech",
          form_initiated: "Yes",
          admission_status: "Admitted",
          payment_status: "Payment Pending",
        },
        {
          source_name: T_SOURCE_A,
          name: `${tag} tgt two`,
          programs: "b.tech",
          form_initiated: "yes",
          admission_status: "Enquiry",
          payment_status: "Payment Pending",
        },
        {
          source_name: T_SOURCE_A,
          name: `${tag} tgt three`,
          programs: "B.Tech",
          form_initiated: "No",
          admission_status: "Enquiry",
          payment_status: "Payment Approved",
        },
        {
          source_name: T_SOURCE_A,
          name: `${tag} tgt four`,
          programs: "BBA",
          form_initiated: "No",
          admission_status: "Enquiry",
          payment_status: "Payment Pending",
        },
        {
          source_name: T_SOURCE_A,
          name: `${tag} tgt blank programme`,
          programs: "",
          form_initiated: "Yes",
          admission_status: "Admitted",
          payment_status: "Payment Pending",
        },
        {
          source_name: T_SOURCE_B,
          name: `${tag} tgt five`,
          programs: "MBA",
          form_initiated: "Yes",
          admission_status: "Admitted",
          payment_status: "Payment Pending",
        },
      ],
      p_masked_sources: [],
    });
    if (replaced.error) throw replaced.error;

    // Source A to rep A, source B to rep B. Mapped AFTER the upload, which is
    // the real order of events.
    const mapped = await admin.from("lead_source_reps").insert([
      { source_name: T_SOURCE_A, rep_id: repAId },
      { source_name: T_SOURCE_B, rep_id: repBId },
    ]);
    if (mapped.error) throw mapped.error;

    /*
     * The targets.
     *
     * B.Tech 15/5 — matches leads, so an ordinary row.
     * BBA     8/2 — matches a lead that has not converted.
     * B.Tech. 4/1 — note the trailing stop: it matches NO lead, which is the
     *               misspelling case the report has to make visible.
     * MBA     3/1 — rep B's, so the scoping tests have something to not see.
     */
    const saved = await admin.rpc("save_lead_program_targets", {
      p_rows: [
        { rep_id: repAId, admission_year: YEAR, program: "B.Tech", form_target: 15, admission_target: 5 },
        { rep_id: repAId, admission_year: YEAR, program: "BBA", form_target: 8, admission_target: 2 },
        { rep_id: repAId, admission_year: YEAR, program: "B.Tech.", form_target: 4, admission_target: 1 },
        { rep_id: repBId, admission_year: YEAR, program: "MBA", form_target: 3, admission_target: 1 },
      ],
    });
    if (saved.error) throw saved.error;
  });

  afterAll(async () => {
    if (!configured) return;
    // Targets first: the FK to profiles is ON DELETE CASCADE, so this is
    // belt-and-braces, but it keeps the table clean when delete_member()
    // refuses the fixture's own admin below.
    await service
      .from("lead_program_targets")
      .delete()
      .in("rep_id", [repAId, repBId]);

    // The snapshot before the catalogue: leads_source_fk is ON DELETE RESTRICT.
    await service.from("leads").delete().in("source_name", [T_SOURCE_A, T_SOURCE_B]);
    await service.from("leads").delete().is("source_name", null);
    await service
      .from("lead_source_reps")
      .delete()
      .in("source_name", [T_SOURCE_A, T_SOURCE_B]);
    await service.from("lead_sources").delete().in("name", [T_SOURCE_A, T_SOURCE_B]);

    /*
     * `delete_member()` rather than a direct delete, for the reason
     * `leads.test.ts`'s teardown records at length: `profiles` cannot be
     * deleted through PostgREST at all, because `call_report_edits.edited_by`
     * is ON DELETE SET NULL and 0063's append-only trigger is STATEMENT-level,
     * so it fires on the cascade even for a member with no edit history — and
     * the service key does not help, because that is a trigger and not a
     * policy. `delete_member()` sets the `kubeats.deleting_member` GUC around
     * exactly that window.
     *
     * It refuses the caller themselves, so ONE profile row per run survives.
     * Known residue rather than silent; clear a local database with
     * `delete from public.profiles where name like 'test:leads:%';` as a
     * superuser.
     */
    for (const id of users) {
      if (id === adminId) continue;
      const removed = await admin.rpc("delete_member", { p_member: id });
      if (removed.error) {
        console.warn(
          `[lead-targets.test] delete_member(${id}) failed: ${removed.error.message}`,
        );
      }
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* save_lead_program_targets()                                       */
  /* ---------------------------------------------------------------- */

  describe("save_lead_program_targets", () => {
    it("returns a receipt counting what it actually wrote", async () => {
      const saved = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "B.Tech", form_target: 15, admission_target: 5 },
          { rep_id: repAId, admission_year: YEAR, program: "BBA", form_target: 8, admission_target: 2 },
        ],
      });
      expect(saved.error).toBeNull();
      expect(saved.data).toEqual({ total: 2, reps: 1, programs: 2 });
    });

    /*
     * ⚠ THE ONE GUARANTEE THIS FEATURE WOULD BE UNUSABLE WITHOUT. The admin
     * uploads one rep's sheet at a time, so a save that replaced the table —
     * which is what `replace_leads()` does, sitting one screen away — would
     * wipe every other rep's targets on every upload, silently, and the only
     * symptom would be a report that went blank for everyone but the last rep
     * touched.
     */
    it("upserts rather than duplicating when the same key is saved twice", async () => {
      const before = await service
        .from("lead_program_targets")
        .select("id, form_target")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "B.Tech");
      expect(before.error).toBeNull();
      expect(before.data).toHaveLength(1);

      const again = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "B.Tech", form_target: 99, admission_target: 9 },
        ],
      });
      expect(again.error).toBeNull();

      const after = await service
        .from("lead_program_targets")
        .select("id, form_target, admission_target")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "B.Tech");
      expect(after.error).toBeNull();
      // Still ONE row, with the new numbers on it.
      expect(after.data).toHaveLength(1);
      expect(after.data?.[0]?.form_target).toBe(99);
      expect(after.data?.[0]?.admission_target).toBe(9);
      // And the SAME row — an upsert, not a delete and an insert, so anything
      // that ever references a target by id keeps pointing at it.
      expect(after.data?.[0]?.id).toBe(before.data?.[0]?.id);

      // Put it back, so the report tests below read the fixture's numbers.
      const restored = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "B.Tech", form_target: 15, admission_target: 5 },
        ],
      });
      expect(restored.error).toBeNull();
    });

    it("leaves another rep's targets untouched", async () => {
      const before = await service
        .from("lead_program_targets")
        .select("program, form_target, admission_target")
        .eq("rep_id", repBId)
        .eq("admission_year", YEAR);
      expect(before.error).toBeNull();

      const saved = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "B.Tech", form_target: 15, admission_target: 5 },
        ],
      });
      expect(saved.error).toBeNull();

      const after = await service
        .from("lead_program_targets")
        .select("program, form_target, admission_target")
        .eq("rep_id", repBId)
        .eq("admission_year", YEAR);
      expect(after.error).toBeNull();
      expect(after.data).toEqual(before.data);
    });

    it("stamps updated_at on the update branch, which a column default cannot", async () => {
      const first = await service
        .from("lead_program_targets")
        .select("created_at, updated_at")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "BBA")
        .single();
      expect(first.error).toBeNull();

      const again = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "BBA", form_target: 8, admission_target: 2 },
        ],
      });
      expect(again.error).toBeNull();

      const second = await service
        .from("lead_program_targets")
        .select("created_at, updated_at")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "BBA")
        .single();
      expect(second.error).toBeNull();
      // created_at is untouched; updated_at has moved.
      expect(second.data?.created_at).toBe(first.data?.created_at);
      expect(
        new Date(second.data!.updated_at as string).getTime(),
      ).toBeGreaterThanOrEqual(
        new Date(first.data!.updated_at as string).getTime(),
      );
    });

    /* ADMIN-ONLY, and the body check is what turns a bare policy rejection
       into a sentence. Both a rep and a team lead are refused. */
    it("refuses a rep and a team lead", async () => {
      for (const [who, client] of [
        ["rep", repA],
        ["team lead", lead],
      ] as const) {
        const attempt = await client.rpc("save_lead_program_targets", {
          p_rows: [
            { rep_id: repAId, admission_year: YEAR, program: "Sneaky", form_target: 1, admission_target: 1 },
          ],
        });
        expect(attempt.error, who).not.toBeNull();
        expect(attempt.error?.message, who).toMatch(/only an admin/i);
      }

      const none = await service
        .from("lead_program_targets")
        .select("program")
        .eq("program", "Sneaky");
      expect(none.data).toEqual([]);
    });

    it("refuses a payload that is not an array", async () => {
      const attempt = await admin.rpc("save_lead_program_targets", {
        p_rows: { rep_id: repAId },
      });
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message).toMatch(/JSON array/i);
    });

    it("refuses a blank programme, a bad year and a fractional target", async () => {
      const base = {
        rep_id: repAId,
        admission_year: YEAR,
        program: "Refused",
        form_target: 1,
        admission_target: 1,
      };
      const cases: [string, Record<string, unknown>][] = [
        ["blank programme", { ...base, program: "   " }],
        ["year too early", { ...base, admission_year: 1999 }],
        ["year too late", { ...base, admission_year: 2101 }],
        ["negative target", { ...base, form_target: -1 }],
        // ⚠ A FRACTION IS REFUSED, NOT ROUNDED. A bare ::integer cast rounds,
        // so 2.6 would be stored as a target of 3 that nobody typed.
        ["fractional target", { ...base, admission_target: 2.6 }],
        ["not a number", { ...base, form_target: "lots" }],
      ];

      for (const [label, row] of cases) {
        const attempt = await admin.rpc("save_lead_program_targets", {
          p_rows: [row],
        });
        expect(attempt.error, label).not.toBeNull();
      }

      const none = await service
        .from("lead_program_targets")
        .select("program")
        .eq("program", "Refused");
      expect(none.data).toEqual([]);
    });

    /* The whole batch is one transaction, so a bad row at the end rolls the
       good ones at the start back. A half-applied targets upload would leave
       the admin with no way to tell which half landed. */
    it("applies the whole batch or none of it", async () => {
      const attempt = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "Atomic good", form_target: 5, admission_target: 1 },
          { rep_id: repAId, admission_year: YEAR, program: "Atomic bad", form_target: -1, admission_target: 1 },
        ],
      });
      expect(attempt.error).not.toBeNull();

      const none = await service
        .from("lead_program_targets")
        .select("program")
        .like("program", "Atomic%");
      expect(none.data).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------- */
  /* lead_target_achievement() — the counting                          */
  /* ---------------------------------------------------------------- */

  describe("lead_target_achievement counting", () => {
    it("counts a form from form_initiated and an admission from admission_status", async () => {
      const rows = await rowsFor(admin);
      const btech = find(rows, repAId, "B.Tech");

      expect(btech).toBeDefined();
      expect(btech).toMatchObject({
        form_target: 15,
        admission_target: 5,
        // Two of the three B.Tech leads say Yes — and one of them says "yes"
        // in lower case, which `ilike` is what catches.
        form_achieved: 2,
        admission_achieved: 1,
        leads_total: 3,
      });
    });

    /*
     * ⚠ THE ADVERSARIAL CHECK, AND THE REASON THE FIXTURE'S PAYMENT STATUSES
     * ARE ARRANGED AS THEY ARE. Every lead that counts here is "Payment
     * Pending" and the one that counts for nothing is "Payment Approved". So a
     * report pointed at `payment_status` would return 1 form for B.Tech instead
     * of 2 — a wrong number rather than a coincidentally right one.
     */
    it("is independent of payment_status", async () => {
      const rows = await rowsFor(admin);
      const btech = find(rows, repAId, "B.Tech")!;

      const approved = await service
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("source_name", T_SOURCE_A)
        .eq("payment_status", "Payment Approved");
      expect(approved.error).toBeNull();
      expect(approved.count).toBe(1);

      // If either count were reading payment_status it would be 1, not 2.
      expect(btech.form_achieved).toBe(2);
      expect(btech.form_achieved).not.toBe(approved.count);
    });

    it("folds case when matching a target's programme to a lead's", async () => {
      // One B.Tech lead is spelled "b.tech" in the snapshot and still counts.
      const rows = await rowsFor(admin);
      expect(find(rows, repAId, "B.Tech")!.leads_total).toBe(3);
    });

    /*
     * ⚠ A LEAD WITH A BLANK PROGRAMME BELONGS TO NO PROGRAMME, so it is counted
     * nowhere — the one piece of information this report drops, deliberately.
     * The fixture includes such a lead WITH form_initiated Yes and Admitted, so
     * a function that grouped it under a NULL key would show up here as either
     * an extra row or an inflated total.
     */
    it("excludes a lead whose Programs cell is blank", async () => {
      const rows = await rowsFor(admin);
      const mine = rows.filter((row) => row.rep_id === repAId);

      // No row with an empty or null programme name.
      expect(mine.every((row) => (row.program ?? "").trim() !== "")).toBe(true);
      // And its form does not land on any of this rep's rows: B.Tech 2 + BBA 0
      // + B.Tech. 0 is 2, not 3.
      expect(mine.reduce((sum, row) => sum + row.form_achieved, 0)).toBe(2);
    });

    it("reports a targeted programme that has not converted as a real zero", async () => {
      const bba = find(await rowsFor(admin), repAId, "BBA");
      expect(bba).toMatchObject({
        form_target: 8,
        admission_target: 2,
        form_achieved: 0,
        admission_achieved: 0,
        // ⚠ AND leads_total IS 1, WHICH IS WHAT SEPARATES THIS ROW FROM THE
        // ONE BELOW. Both show zero achievement; only this one has a pipeline.
        leads_total: 1,
      });
    });

    it("reports a target whose programme matches no lead with leads_total 0", async () => {
      // "B.Tech." with the trailing stop — the misspelling case, which this
      // schema has no foreign key to prevent and which would otherwise look
      // exactly like the unconverted row above.
      const typo = find(await rowsFor(admin), repAId, "B.Tech.");
      expect(typo).toMatchObject({
        form_target: 4,
        admission_target: 1,
        form_achieved: 0,
        admission_achieved: 0,
        leads_total: 0,
      });
    });

    it("carries the rep's name and campus on every row", async () => {
      const rows = await rowsFor(admin);
      const mine = rows.filter((row) => row.rep_id === repAId);
      expect(mine.length).toBeGreaterThan(0);
      for (const row of mine) {
        expect(row.rep_name).toBe(`${tag} tgt rep`);
        expect(row.campus_id).toBe(campus);
      }
    });

    it("orders by rep name then programme", async () => {
      const rows = await rowsFor(admin);
      const mine = rows
        .filter((row) => row.rep_id === repAId)
        .map((row) => row.program);
      expect(mine).toEqual([...mine].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    });
  });

  /* ---------------------------------------------------------------- */
  /* The union of targeted and lead-bearing programmes                 */
  /* ---------------------------------------------------------------- */

  describe("the union of programmes", () => {
    /*
     * A rep's rows are the programmes that have a TARGET or have LEADS. A join
     * from either side alone would drop one of the two rows worth looking at:
     * from the targets side, a programme the rep is working with no commitment
     * behind it; from the leads side, a commitment nothing has been delivered
     * against.
     */
    it("includes a programme with a target and no leads", async () => {
      const programs = (await rowsFor(admin))
        .filter((row) => row.rep_id === repAId)
        .map((row) => row.program);
      expect(programs).toContain("B.Tech.");
    });

    it("includes a programme with leads and no target", async () => {
      // Give rep A a lead under a programme nobody targeted, by mapping a
      // source whose leads carry it. Simpler: the fixture has none, so add the
      // target-free programme by re-reading after a targeted one is removed.
      const removed = await service
        .from("lead_program_targets")
        .delete()
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "BBA");
      expect(removed.error).toBeNull();

      const rows = await rowsFor(admin);
      const bba = find(rows, repAId, "BBA");
      // Still present — it has a lead — with no target behind it.
      expect(bba).toMatchObject({
        form_target: 0,
        admission_target: 0,
        leads_total: 1,
      });

      // Put it back for the tests that follow.
      const restored = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repAId, admission_year: YEAR, program: "BBA", form_target: 8, admission_target: 2 },
        ],
      });
      expect(restored.error).toBeNull();
    });

    it("leaves only lead-bearing programmes in a year nothing is targeted for", async () => {
      // Nothing is targeted for OTHER_YEAR, and the year filter applies to the
      // TARGETS only — so every row that remains came from the achievement
      // side alone, which is exactly the "leads but no target" shape.
      const rows = (await rowsFor(admin, { p_admission_year: OTHER_YEAR }))
        .filter((row) => row.rep_id === repAId || row.rep_id === repBId);

      // Not vacuous: the fixture's leads are still there, so there ARE rows.
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.form_target === 0)).toBe(true);
      expect(rows.every((row) => row.admission_target === 0)).toBe(true);
      // And the typo'd target's programme is gone from this year entirely: it
      // had no leads, so with its target filtered out there is nothing left to
      // put it on the sheet.
      expect(rows.map((row) => row.program)).not.toContain("B.Tech.");
    });
  });

  /* ---------------------------------------------------------------- */
  /* Scoping                                                          */
  /* ---------------------------------------------------------------- */

  describe("who may read it, and what they get", () => {
    /*
     * ⚠ RAISED, NOT EMPTY. A rep reaching this RPC must get a visible error a
     * developer can see rather than an empty grid that reads like a quiet year.
     * It matters more here than on the sibling report because this function is
     * SECURITY DEFINER: a rep who got past the gate would see every rep's
     * numbers.
     */
    it("refuses a rep outright", async () => {
      const attempt = await report(repA);
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message).toMatch(/only an admin or team lead/i);
    });

    it("gives an admin every rep", async () => {
      const rows = await rowsFor(admin);
      const reps = new Set(rows.map((row) => row.rep_id));
      expect(reps.has(repAId)).toBe(true);
      expect(reps.has(repBId)).toBe(true);
    });

    /*
     * ⚠ THE BOUNDARY, AND THE ONLY ONE THIS FUNCTION HAS. DEFINER bypasses RLS,
     * so `supervises()` in the reps CTE is what narrows a team lead — on the
     * target side AND on the achievement side, because every other CTE joins
     * through it. If that clause were ever deleted this test is what fails.
     */
    it("gives a team lead their own rep and never another lead's", async () => {
      const rows = await rowsFor(lead);
      const reps = new Set(rows.map((row) => row.rep_id));
      expect(reps.has(repAId)).toBe(true);
      expect(reps.has(repBId)).toBe(false);
    });

    it("does not let a team lead widen the scope by passing another lead's id", async () => {
      // The filters are display narrowing INSIDE the boundary, never the
      // boundary itself — the same thing field_activity_report()'s suite pins.
      const rows = await rowsFor(lead, { p_team_lead: otherLeadId });
      expect(rows).toEqual([]);
    });

    it("needs an admission year, and refuses one outside the range", async () => {
      const missing = await lead.rpc("lead_target_achievement", {
        p_admission_year: null,
      });
      expect(missing.error).not.toBeNull();
      expect(missing.error?.message).toMatch(/needs an admission year/i);

      const silly = await lead.rpc("lead_target_achievement", {
        p_admission_year: 1234,
      });
      expect(silly.error).not.toBeNull();
      expect(silly.error?.message).toMatch(/not one we can report on/i);
    });
  });

  /* ---------------------------------------------------------------- */
  /* The filters                                                      */
  /* ---------------------------------------------------------------- */

  describe("the filters", () => {
    it("narrows to one rep", async () => {
      const rows = await rowsFor(admin, { p_rep: repBId });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.rep_id === repBId)).toBe(true);
    });

    it("narrows to one campus, and an admin's own campus-less-ness is not a filter", async () => {
      const rows = await rowsFor(admin, { p_campus: campus });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.campus_id === campus)).toBe(true);
    });

    it("narrows to one team lead", async () => {
      const rows = await rowsFor(admin, { p_team_lead: leadId });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.rep_id === repAId)).toBe(true);
    });

    /*
     * ⚠ THE PROGRAMME FILTER FOLDS CASE ON BOTH SIDES, which is what makes it
     * usable at all: the picker offers the TARGET's spelling, and the leads it
     * has to match may be spelled any way Meritto's export happens to.
     */
    it("narrows to one programme, whatever the case", async () => {
      for (const spelling of ["B.Tech", "b.tech", "  B.TECH  "]) {
        const rows = await rowsFor(admin, { p_program: spelling });
        expect(rows.length, spelling).toBeGreaterThan(0);
        expect(
          rows.every((row) => row.program.toLowerCase() === "b.tech"),
          spelling,
        ).toBe(true);
        expect(find(rows, repAId, "B.Tech")?.leads_total, spelling).toBe(3);
      }
    });

    it("treats a blank programme filter as no filter", async () => {
      const unfiltered = await rowsFor(admin);
      const blank = await rowsFor(admin, { p_program: "   " });
      expect(blank).toEqual(unfiltered);
    });

    /* The year filter applies to the TARGETS, not to the leads: there is no
       intake year on a lead, so achievement is always the current snapshot. */
    it("filters the targets by year and leaves the leads alone", async () => {
      const thisYear = find(await rowsFor(admin), repAId, "B.Tech")!;
      const nextYear = find(
        await rowsFor(admin, { p_admission_year: OTHER_YEAR }),
        repAId,
        "B.Tech",
      )!;

      expect(thisYear.form_target).toBe(15);
      expect(nextYear.form_target).toBe(0);
      // Same achievement both times — it is one snapshot, not a year's worth.
      expect(nextYear.form_achieved).toBe(thisYear.form_achieved);
      expect(nextYear.leads_total).toBe(thisYear.leads_total);
    });
  });

  /* ---------------------------------------------------------------- */
  /* RLS on the table itself                                          */
  /* ---------------------------------------------------------------- */

  describe("lead_program_targets RLS", () => {
    it("lets a rep read their own targets and not another rep's", async () => {
      const mine = await repA
        .from("lead_program_targets")
        .select("rep_id, program");
      expect(mine.error).toBeNull();
      expect(mine.data?.length).toBeGreaterThan(0);
      expect(mine.data?.every((row) => row.rep_id === repAId)).toBe(true);

      const theirs = await repB
        .from("lead_program_targets")
        .select("rep_id")
        .eq("rep_id", repAId);
      expect(theirs.error).toBeNull();
      expect(theirs.data).toEqual([]);
    });

    it("lets a team lead read their own rep's and not another lead's", async () => {
      const rows = await lead.from("lead_program_targets").select("rep_id");
      expect(rows.error).toBeNull();
      const reps = new Set(rows.data?.map((row) => row.rep_id));
      expect(reps.has(repAId)).toBe(true);
      expect(reps.has(repBId)).toBe(false);
    });

    /* Writes are admin-only, all three of them. A rep setting their own target
       is the thing this policy exists to stop. */
    it("refuses a rep's direct insert, update and delete", async () => {
      const inserted = await repA.from("lead_program_targets").insert({
        rep_id: repAId,
        admission_year: YEAR,
        program: "Self-set",
        form_target: 1,
        admission_target: 1,
      });
      expect(inserted.error).not.toBeNull();

      const updated = await repA
        .from("lead_program_targets")
        .update({ form_target: 1 })
        .eq("rep_id", repAId);
      expect(updated.error).toBeNull();
      // PostgREST reports no error for an update that matches no row under the
      // USING clause — so the proof is that the value did not move.
      const after = await service
        .from("lead_program_targets")
        .select("form_target")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "B.Tech")
        .single();
      expect(after.data?.form_target).toBe(15);

      await repA.from("lead_program_targets").delete().eq("rep_id", repAId);
      const still = await service
        .from("lead_program_targets")
        .select("program")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR);
      expect(still.data?.length).toBeGreaterThan(0);
    });

    it("holds anon out of the table entirely", async () => {
      const anonClient = createClient(url!, anon!, {
        auth: { persistSession: false },
      });
      const attempt = await anonClient
        .from("lead_program_targets")
        .select("program");
      // Either a policy refusal or an empty set; what must not happen is rows.
      expect(attempt.data ?? []).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------- */
  /* Manage Targets' own path                                          */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ WHAT THIS BLOCK ADDS OVER THE ONE AT THE TOP OF THIS SUITE, which already
   * proves the RPC upserts and leaves other reps alone. Those tests post row
   * LITERALS. This one posts what the SCREEN posts: a sheet grid through
   * `parseTargetSheet()`, its consolidated totals through `draftFrom()`, and the
   * admin's rep and year stamped on by `toSaveRows()`. Three things can be wrong
   * in that join and none of them is visible from either end alone — the keys
   * could be camelCase (every `->>` in the RPC would read NULL, which is not an
   * error), the year could arrive as a string the cast silently accepts, or the
   * programme order could be lost. A test on literals cannot see any of it.
   *
   * ⚠ IT WORKS IN ITS OWN YEAR, AND THAT IS NOT TIDINESS. `YEAR` carries the
   * fixture every report test above asserts exact numbers against, and vitest
   * runs these blocks in declaration order within one file — so writing this
   * sheet into it would be this block deciding whether the ones above pass.
   * 2033 is written by nothing else, and `afterAll` clears by `rep_id` so it is
   * swept with the rest.
   */
  describe("the Manage Targets screen's save path", () => {
    /** A year of this block's own. NOT `OTHER_YEAR`, which must stay empty. */
    const SCREEN_YEAR = 2033;

    /*
     * The client's shape in miniature: three merged bands over a Forms /
     * Admission row, two channel rows under it. The programme ORDER is
     * deliberately not alphabetical — Law, MBA, BBA — so the "sorted by
     * programme" assertion below has something to bite on, and the names carry
     * no punctuation so no collation can disagree about the answer.
     *
     * Totals by hand, independently of anything the code produces:
     *            Law        MBA        BBA
     *   row 1    10 / 3     7 / 1      4 / 1
     *   row 2     5 / 2     -  / -     -  / 2
     *   -------------------------------------
     *   forms    15          7          4
     *   adms      5          1          3
     */
    const SHEET: readonly (readonly string[])[] = [
      ["Connect", "Channel", "Location", "Law", "", "MBA", "", "BBA", ""],
      ["", "", "", "Forms", "Admission", "Forms", "Admission", "Forms", "Admission"],
      ["Agent", "Walk-in", "Delhi", "10", "3", "7", "1", "4", "1"],
      ["Agent", "Phone", "Mumbai", "5", "2", "-", "-", "-", "2"],
    ];

    /** The sheet's consolidated totals, as the upload preview shows them. */
    const sheetTotals = () => {
      const parsed = parseTargetSheet(SHEET);
      if (!parsed.ok) throw new Error(`fixture does not parse: ${parsed.error}`);
      return parsed.programs;
    };

    /** Exactly the payload the confirm button posts. */
    const screenRows = (repId: string, year = String(SCREEN_YEAR)) => {
      const prepared = toSaveRows(draftFrom(sheetTotals()), repId, year);
      if (!prepared.ok) throw new Error(`the screen refused: ${prepared.error}`);
      return prepared.rows;
    };

    /** `getRepProgramTargets()`'s query, run as whoever is asking. */
    const storedFor = async (
      client: SupabaseClient,
      repId: string,
      year = SCREEN_YEAR,
    ) =>
      client
        .from("lead_program_targets")
        .select("program, form_target, admission_target")
        .eq("rep_id", repId)
        .eq("admission_year", year)
        .order("program");

    it("saves what the screen posts, parsed sheet and all", async () => {
      const rows = screenRows(repAId);
      // The shape the RPC reads with `->>`. Asserted before the call, because a
      // renamed key would store NULLs rather than failing.
      expect(rows).toHaveLength(3);
      expect(Object.keys(rows[0]).sort()).toEqual([
        "admission_target",
        "admission_year",
        "form_target",
        "program",
        "rep_id",
      ]);

      const saved = await admin.rpc("save_lead_program_targets", { p_rows: rows });
      expect(saved.error).toBeNull();
      expect(saved.data).toEqual({ total: 3, reps: 1, programs: 3 });

      const stored = await service
        .from("lead_program_targets")
        .select("program, form_target, admission_target, admission_year")
        .eq("rep_id", repAId)
        .eq("admission_year", SCREEN_YEAR)
        .order("program");
      expect(stored.error).toBeNull();
      // The hand-computed totals, under the year the PICKER chose — the sheet
      // itself carries no year at all.
      expect(stored.data).toEqual([
        { program: "BBA", form_target: 4, admission_target: 3, admission_year: SCREEN_YEAR },
        { program: "Law", form_target: 15, admission_target: 5, admission_year: SCREEN_YEAR },
        { program: "MBA", form_target: 7, admission_target: 1, admission_year: SCREEN_YEAR },
      ]);
    });

    it("updates in place when the same sheet is uploaded again", async () => {
      const before = await service
        .from("lead_program_targets")
        .select("id, program")
        .eq("rep_id", repAId)
        .eq("admission_year", SCREEN_YEAR)
        .order("program");
      expect(before.error).toBeNull();
      expect(before.data).toHaveLength(3);

      const again = await admin.rpc("save_lead_program_targets", {
        p_rows: screenRows(repAId),
      });
      expect(again.error).toBeNull();
      expect(again.data).toEqual({ total: 3, reps: 1, programs: 3 });

      const after = await service
        .from("lead_program_targets")
        .select("id, program")
        .eq("rep_id", repAId)
        .eq("admission_year", SCREEN_YEAR)
        .order("program");
      expect(after.error).toBeNull();
      // Three rows, the SAME three rows. A second upload of the same file is
      // what an admin does when they are not sure the first one worked.
      expect(after.data).toEqual(before.data);
    });

    it("carries an edited figure through and leaves the others", async () => {
      // The admin changes one number in the table and saves — which is the
      // hand-typed half of the screen, on rows that arrived from a sheet.
      const edited = draftFrom(sheetTotals()).map((row) =>
        row.program === "Law" ? { ...row, formTarget: "42" } : row,
      );
      const prepared = toSaveRows(edited, repAId, String(SCREEN_YEAR));
      if (!prepared.ok) throw new Error(prepared.error);

      const saved = await admin.rpc("save_lead_program_targets", {
        p_rows: prepared.rows,
      });
      expect(saved.error).toBeNull();

      const stored = await storedFor(service, repAId);
      expect(stored.error).toBeNull();
      expect(stored.data).toEqual([
        { program: "BBA", form_target: 4, admission_target: 3 },
        { program: "Law", form_target: 42, admission_target: 5 },
        { program: "MBA", form_target: 7, admission_target: 1 },
      ]);
    });

    it("leaves another rep's year alone, which is the whole point of the UPSERT", async () => {
      const seeded = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          {
            rep_id: repBId,
            admission_year: SCREEN_YEAR,
            program: "Law",
            form_target: 1,
            admission_target: 1,
          },
        ],
      });
      expect(seeded.error).toBeNull();

      // Now save rep A's whole sheet over the top. `replace_leads()` sits one
      // screen away and destroys its table; this must not.
      const resaved = await admin.rpc("save_lead_program_targets", {
        p_rows: screenRows(repAId),
      });
      expect(resaved.error).toBeNull();

      const theirs = await storedFor(service, repBId);
      expect(theirs.error).toBeNull();
      expect(theirs.data).toEqual([
        { program: "Law", form_target: 1, admission_target: 1 },
      ]);
    });

    it("leaves the rep's OTHER years alone too", async () => {
      // 2031's fixture is what every report test above asserts against. A save
      // keyed on (rep, year, programme) must not have touched it.
      const fixtureYear = await service
        .from("lead_program_targets")
        .select("program, form_target, admission_target")
        .eq("rep_id", repAId)
        .eq("admission_year", YEAR)
        .eq("program", "B.Tech")
        .single();
      expect(fixtureYear.error).toBeNull();
      expect(fixtureYear.data?.form_target).toBe(15);
    });

    /*
     * ⚠ THIS IS THE TEST THAT JUSTIFIES THE CLIENT-SIDE DUPLICATE GUARD, and it
     * asserts the DAMAGE rather than the protection. `toSaveRows()` refuses two
     * rows naming one programme, and the reason is only visible here: the RPC
     * loops and upserts, so the two rows write and then overwrite, the receipt
     * says TWO targets saved, and the table holds ONE carrying only the second
     * row's numbers. Nothing errors. Nothing is logged. The first row's figures
     * are simply gone.
     */
    it("would report two and store one if a duplicate ever reached the RPC", async () => {
      const slipped = await admin.rpc("save_lead_program_targets", {
        p_rows: [
          { rep_id: repBId, admission_year: SCREEN_YEAR, program: "Dup", form_target: 11, admission_target: 1 },
          { rep_id: repBId, admission_year: SCREEN_YEAR, program: "Dup", form_target: 22, admission_target: 2 },
        ],
      });
      expect(slipped.error).toBeNull();
      // Two counted...
      expect(slipped.data).toMatchObject({ total: 2, programs: 1 });

      const stored = await service
        .from("lead_program_targets")
        .select("form_target, admission_target")
        .eq("rep_id", repBId)
        .eq("admission_year", SCREEN_YEAR)
        .eq("program", "Dup");
      expect(stored.error).toBeNull();
      // ...one stored, holding the SECOND row. The first is unrecoverable, which
      // is why the screen refuses the pair before it ever gets here.
      expect(stored.data).toEqual([{ form_target: 22, admission_target: 2 }]);

      // Cleared, so the editor's read below sees only this block's own rows.
      await service
        .from("lead_program_targets")
        .delete()
        .eq("rep_id", repBId)
        .eq("admission_year", SCREEN_YEAR)
        .eq("program", "Dup");
    });

    /*
     * `getRepProgramTargets()` itself cannot be called here: it builds its
     * client with `createClient()` from `@/lib/supabase/server`, which reads
     * `cookies()` and so needs a request. Every integration suite in this repo
     * draws the line the same way — it imports PURE modules from `src/` and
     * replicates a data-access function's QUERY against a real session. So
     * these assert the three properties of that query that could be wrong:
     * which rows, in which order, and under whose authority.
     */
    describe("the editor's read", () => {
      it("returns one rep's year, sorted by programme, in the editor's shape", async () => {
        /*
         * ⚠ SEEDED HERE RATHER THAN INHERITED FROM THE TEST ABOVE, AND THE
         * FIRST VERSION OF THIS TEST GOT THAT WRONG. Vitest runs a block's
         * tests in declaration order and three of the ones above write rep A's
         * 2033 targets — the last being the whole-sheet re-save in "leaves
         * another rep's year alone", which legitimately puts Law back to the
         * SHEET's 15. This test asserted 42, the value the EDIT test happens to
         * leave behind, so it passed only while nothing was ever added between
         * the two. It failed the moment the suite first ran against a real
         * database, and it was the TEST that was wrong: the feature had done
         * exactly what an UPSERT should, last write wins.
         *
         * A read test that depends on which write ran last is a test of the
         * ORDER and not of the read. So this one establishes the state it
         * asserts, which also makes it runnable on its own with `-t`.
         */
        const seeded = await admin.rpc("save_lead_program_targets", {
          p_rows: [
            { rep_id: repAId, admission_year: SCREEN_YEAR, program: "BBA", form_target: 4, admission_target: 3 },
            { rep_id: repAId, admission_year: SCREEN_YEAR, program: "Law", form_target: 42, admission_target: 5 },
            { rep_id: repAId, admission_year: SCREEN_YEAR, program: "MBA", form_target: 7, admission_target: 1 },
          ],
        });
        expect(seeded.error).toBeNull();
        expect(seeded.data).toEqual({ total: 3, reps: 1, programs: 3 });

        const rows = await storedFor(admin, repAId);
        expect(rows.error).toBeNull();
        expect(rows.data).toEqual([
          { program: "BBA", form_target: 4, admission_target: 3 },
          { program: "Law", form_target: 42, admission_target: 5 },
          { program: "MBA", form_target: 7, admission_target: 1 },
        ]);
        // ⚠ ORDERED IN SQL, and the sheet's own order was Law, MBA, BBA. A plain
        // select has whatever order the heap gives it, so without the `order by`
        // the table would shuffle between two reads of the same rep.
        expect(rows.data?.map((row) => row.program)).toEqual(["BBA", "Law", "MBA"]);
        // Three columns and no more: `TargetProgramTotal` is the shape
        // `toTargetRows()` consumes, so an extra column here would be one the
        // editor would have to decide what to do with.
        expect(Object.keys(rows.data?.[0] ?? {}).sort()).toEqual([
          "admission_target",
          "form_target",
          "program",
        ]);
      });

      it("returns nothing for a year nobody has set, which is the editor's empty state", async () => {
        const rows = await storedFor(admin, repAId, OTHER_YEAR);
        expect(rows.error).toBeNull();
        expect(rows.data).toEqual([]);
      });

      it("is scoped by supervises(), not by anything the screen does", async () => {
        // The screen is admin-gated three times over, so this is the layer that
        // holds if the other two ever fail to.
        const asRepB = await storedFor(repB, repAId);
        expect(asRepB.error).toBeNull();
        expect(asRepB.data).toEqual([]);

        // Rep A reports to our team lead, so the lead reads the same rows.
        const asLead = await storedFor(lead, repAId);
        expect(asLead.error).toBeNull();
        expect(asLead.data?.map((row) => row.program)).toEqual(["BBA", "Law", "MBA"]);

        // And rep B is somebody else's, so the lead sees none of theirs.
        const notTheirs = await storedFor(lead, repBId);
        expect(notTheirs.error).toBeNull();
        expect(notTheirs.data).toEqual([]);
      });
    });
  });

  /* ---------------------------------------------------------------- */
  /* The Target-vs-Achievement REPORT's read path                      */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ WHAT THIS BLOCK ADDS OVER THE `lead_target_achievement counting` ONE
   * ABOVE, which already pins the RPC's own numbers. This one asks what the
   * PAGE gets: the RPC's rows through `buildTargetAchievementModel()` and on
   * into `summaryCards()`, which is the whole chain between Postgres and the
   * two figures a client reads first. Three things can be wrong in it and none
   * is visible from either end alone — the rows could group onto the wrong rep,
   * the overall percentage could be an average of the reps' instead of
   * total ÷ total, and a filter could narrow the tables while the cards kept
   * describing everybody.
   *
   * ⚠ `getLeadTargetAchievement()` ITSELF CANNOT BE CALLED HERE. It builds its
   * client with `createClient()` from `@/lib/supabase/server`, which reads
   * `cookies()` and so needs a request. Every integration suite in this repo
   * draws the line the same way: import the PURE modules from `src/` and drive
   * them with a real session's RPC result, which is exactly what that function
   * is minus the client construction.
   */
  describe("the report page's model", () => {
    const achievementRows = async (
      client: SupabaseClient,
      args: Record<string, unknown> = {},
    ): Promise<LeadTargetAchievementRow[]> => {
      const result = await client.rpc("lead_target_achievement", {
        p_admission_year: YEAR,
        ...args,
      });
      expect(result.error).toBeNull();
      return (result.data ?? []) as LeadTargetAchievementRow[];
    };

    /*
     * ⚠ NARROWED TO ONE REP FOR THE EXACT-TOTAL ASSERTIONS, deliberately. The
     * unfiltered report's grand total is a figure about whatever else is in the
     * database, so pinning it here would make this test a statement about the
     * project rather than about the fixture. Rep A's own totals are arithmetic
     * on four rows this suite created.
     *
     * Worked out by hand from the fixture seeded in `beforeAll`:
     *
     *   B.Tech   target 15/5   achieved 2/1   leads 3
     *   BBA      target  8/2   achieved 0/0   leads 1
     *   B.Tech.  target  4/1   achieved 0/0   leads 0  <- the misspelling
     *   ---------------------------------------------------
     *   total    target 27/8   achieved 2/1
     *            forms 2/27 = 7.4%  -> 7
     *            adms  1/8  = 12.5% -> 13 (rounded, not truncated)
     */
    it("groups one rep's rows with the subtotals the screen prints", async () => {
      const model = buildTargetAchievementModel(
        await achievementRows(admin, { p_rep: repAId }),
      );

      expect(model.reps).toHaveLength(1);
      const rep = model.reps[0];
      expect(rep.repId).toBe(repAId);
      expect(rep.programs).toHaveLength(3);

      expect(rep.formTarget).toBe(27);
      expect(rep.formAchieved).toBe(2);
      expect(rep.formPct).toBe(7);
      expect(rep.admissionTarget).toBe(8);
      expect(rep.admissionAchieved).toBe(1);
      expect(rep.admissionPct).toBe(13);

      // The summary line the folded card shows, from the same figures.
      expect(repSummaryLine(rep)).toBe(
        "3 Programs · Forms 2/27 · Admissions 1/8",
      );
    });

    /*
     * ⚠ THE TABLE'S SIX CELLS, READ THROUGH THE SHARED COLUMN LIST. This is the
     * assertion that would catch a column of admission figures sitting under a
     * Forms heading, which is the failure `TARGET_CELLS` exists to prevent and
     * the one nobody re-checks on a PDF.
     */
    it("fills the grouped table from the RPC's own rows", async () => {
      const model = buildTargetAchievementModel(
        await achievementRows(admin, { p_rep: repAId }),
      );
      const rep = model.reps[0];
      const bTech = rep.programs.find((row) => row.program === "B.Tech");
      if (!bTech) throw new Error("no B.Tech row");

      expect(TARGET_CELLS.map((cell) => targetCellText(cell, bTech))).toEqual([
        "15",
        "5",
        "2",
        "1",
        "13%",
        "20%",
      ]);

      // And the Total row, through the identical six accessors.
      expect(TARGET_CELLS.map((cell) => targetCellText(cell, rep))).toEqual([
        "27",
        "8",
        "2",
        "1",
        "7%",
        "13%",
      ]);
    });

    /*
     * ⚠ THE MISSPELLING SIGNAL, END TO END. `B.Tech.` — with the trailing stop
     * — is seeded as a target and matches no lead, which 0084's header says the
     * schema cannot prevent: the programme is free text matched to
     * `leads.programs` by `lower(btrim(...))` and there is no catalogue either
     * side can reference. Without the flag it reads as an ordinary unmet target
     * for ever.
     */
    it("flags the targeted programme no lead is under", async () => {
      const model = buildTargetAchievementModel(
        await achievementRows(admin, { p_rep: repAId }),
      );
      const rows = model.reps[0].programs;

      const misspelled = rows.find((row) => row.program === "B.Tech.");
      if (!misspelled) throw new Error("no B.Tech. row");
      expect(misspelled.leadsTotal).toBe(0);
      expect(programFlagOf(misspelled)?.kind).toBe("no-leads");

      // The correctly-spelled one, with leads behind it, is not flagged —
      // however far behind its target it is.
      const ordinary = rows.find((row) => row.program === "B.Tech");
      expect(programFlagOf(ordinary!)).toBeNull();
    });

    /*
     * ⚠ THE CARDS ARE total ÷ total AND NEVER THE MEAN OF THE REPS', which is
     * the one piece of arithmetic on this screen that is easy to get wrong and
     * hard to notice. Rep A is at 7% on forms and rep B at 33%; the mean is 20%,
     * which is not a fact about anything — it weights a 27-form commitment
     * equally with a 3-form one.
     */
    it("summarises the whole selection by dividing the summed counts", async () => {
      const model = buildTargetAchievementModel(await achievementRows(admin));
      const reps = new Map(model.reps.map((rep) => [rep.repId, rep]));
      // Both reps are in an unfiltered admin read; other rows may be too, which
      // is why the totals below are asserted on the two-rep arithmetic rather
      // than on the model's grand total.
      expect(reps.has(repAId)).toBe(true);
      expect(reps.has(repBId)).toBe(true);
      expect(reps.get(repAId)?.formPct).toBe(7);
      expect(reps.get(repBId)?.formPct).toBe(33);

      const narrowed = buildTargetAchievementModel(
        (await achievementRows(admin)).filter((row) =>
          [repAId, repBId].includes(row.rep_id),
        ),
      );
      const [form, admission] = summaryCards(narrowed);
      // Forms: 2 + 1 of 27 + 3 = 3/30 = 10%.
      expect(form.headline).toBe("3 / 30");
      expect(form.pct).toBe(10);
      expect(form.pct).not.toBe(Math.round((7 + 33) / 2));
      // Admissions: 1 + 1 of 8 + 1 = 2/9 = 22.2% -> 22.
      expect(admission.headline).toBe("2 / 9");
      expect(admission.pct).toBe(22);
    });

    it("narrows the cards with the rep filter, not just the tables", async () => {
      const [onlyB] = summaryCards(
        buildTargetAchievementModel(
          await achievementRows(admin, { p_rep: repBId }),
        ),
      );
      // Rep B alone: 1 of 3 forms.
      expect(onlyB.headline).toBe("1 / 3");
      expect(onlyB.pct).toBe(33);
      expect(onlyB.width).toBe(33);
    });

    /*
     * The programme filter folds case on BOTH sides in SQL, so the option list
     * needs only one spelling — which is what `programSuggestions()` relies on
     * and why the page resolves a URL's programme case-insensitively.
     */
    it("takes a programme filter in any capitalisation", async () => {
      for (const spelling of ["B.Tech", "b.tech", "B.TECH"]) {
        const model = buildTargetAchievementModel(
          await achievementRows(admin, { p_rep: repAId, p_program: spelling }),
        );
        const programs = model.reps[0]?.programs ?? [];
        expect(programs.map((row) => row.program), spelling).toEqual(["B.Tech"]);
      }
    });

    it("gives a team lead their own rep and the same shape", async () => {
      const model = buildTargetAchievementModel(await achievementRows(lead));
      // Rep A reports to this lead; rep B reports to another.
      expect(model.reps.map((rep) => rep.repId)).toEqual([repAId]);
      expect(model.reps[0].programs).toHaveLength(3);
      // ⚠ AND THE CARDS WORK FOR THEM, which is the point of the RPC being
      // DEFINER: an INVOKER copy would hand a team lead a full target column
      // and a zero achievement column, with nothing on screen to say why.
      const [form] = summaryCards(model);
      expect(form.headline).toBe("2 / 27");
      expect(form.pct).toBe(7);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 0085 last_lead_upload_at()                                        */
  /* ---------------------------------------------------------------- */

  describe("last_lead_upload_at", () => {
    /** The max this suite's own snapshot was uploaded at, read privileged. */
    const maxUploadedAt = async () => {
      const rows = await service.from("leads").select("uploaded_at");
      expect(rows.error).toBeNull();
      const stamps = (rows.data ?? []).map((row) =>
        new Date((row as { uploaded_at: string }).uploaded_at).getTime(),
      );
      expect(stamps.length).toBeGreaterThan(0);
      return Math.max(...stamps);
    };

    it("returns max(uploaded_at) over the snapshot", async () => {
      const answer = await admin.rpc("last_lead_upload_at");
      expect(answer.error).toBeNull();
      expect(answer.data).not.toBeNull();
      expect(new Date(answer.data as string).getTime()).toBe(
        await maxUploadedAt(),
      );
    });

    /*
     * ⚠ THE TEST THE FUNCTION EXISTS FOR, and it asserts both halves: what a
     * team lead gets from the RPC, and what they get from the obvious
     * implementation it replaced. `leads_select` (0078 §4) is a bare
     * `is_admin()` and 0078 §7d forbids it growing an `or supervises(...)`, so
     * a direct `max(uploaded_at)` returns NOTHING for them — which renders as
     * "nothing has ever been uploaded": the one answer that is both wrong and
     * reassuring.
     */
    it("answers a team lead, where a direct select over leads does not", async () => {
      const viaRpc = await lead.rpc("last_lead_upload_at");
      expect(viaRpc.error).toBeNull();
      expect(viaRpc.data).not.toBeNull();
      expect(new Date(viaRpc.data as string).getTime()).toBe(
        await maxUploadedAt(),
      );

      // The implementation this replaced, run as the same team lead.
      const direct = await lead.from("leads").select("uploaded_at");
      expect(direct.error).toBeNull();
      expect(direct.data).toEqual([]);
    });

    /*
     * ⚠ A REP MAY CALL IT TOO, and that is deliberate rather than an oversight
     * in the grant. It is granted to `authenticated`, and a MAPPED rep already
     * reads `uploaded_at` on every lead `my_leads()` returns them
     * (`MyLead.uploadedAt`), so for them it is a value they could compute
     * anyway. An unmapped rep learns one timestamp and nothing else: there is
     * no parameter to pass, no column to select and no row in the return.
     * Asserted so that a future narrowing of the grant is a deliberate change
     * rather than a surprise.
     */
    it("answers a rep as well, which the grant to authenticated means", async () => {
      const asRep = await repA.rpc("last_lead_upload_at");
      expect(asRep.error).toBeNull();
      expect(new Date(asRep.data as string).getTime()).toBe(
        await maxUploadedAt(),
      );
    });

    it("holds anon out entirely", async () => {
      const anonClient = createClient(url!, anon!, {
        auth: { persistSession: false },
      });
      const attempt = await anonClient.rpc("last_lead_upload_at");
      // Revoked from public AND from anon, so this is a privilege error rather
      // than a null answer — the two must not be confusable.
      expect(attempt.error).not.toBeNull();
      expect(attempt.data).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* The .xlsx download                                                */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE ONE THING A SOURCE-LEVEL ROUTE TEST CANNOT ASK: does a team lead's
   * FILE contain only their own reps? `target-achievement-export.test.ts`
   * proves the route does not reach around `supervises()` — it reads
   * `gate.supabase`, never an elevated key — but "the boundary actually holds"
   * is a property of SQL and needs two authenticated sessions. A file is also
   * the single worst place for that to fail, because it is the artefact that
   * gets forwarded: a screen leak is seen by one person who is already logged
   * in, a spreadsheet leak is seen by everyone they send it to.
   *
   * ⚠ IT CALLS THE BUILDER DIRECTLY, WHICH IS POSSIBLE BECAUSE THE BUILDER
   * TAKES A CLIENT. `buildTargetAchievementExport(supabase, filters)` creates
   * no client of its own — that is the route's job — so handing it this suite's
   * admin or team-lead session exercises the real RPC, the real model and the
   * real writer. `server-only` is aliased to an empty module under vitest
   * (vitest.config.mts explains why that does not weaken the guard).
   */
  describe("the Target-vs-Achievement export", () => {
    /** The sheet XML of a built workbook, as Excel would read it. */
    const sheetXmlOf = (bytes: Uint8Array) =>
      strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);

    const built = async (
      client: SupabaseClient,
      over: Partial<TargetReportFilterValues> = {},
    ) => {
      const result = await buildTargetAchievementExport(client, {
        year: YEAR,
        rep: "",
        campus: "",
        teamLead: "",
        program: "",
        ...over,
      });
      if (!result.ok) throw new Error(`expected a workbook: ${result.error}`);
      return result;
    };

    it("builds a real workbook an admin can open", async () => {
      const result = await built(admin);
      expect(result.filename).toBe(`target-achievement_${YEAR}.xlsx`);
      expect(result.bytes.length).toBeGreaterThan(0);

      const files = unzipSync(result.bytes);
      // The parts Excel refuses to open a file without.
      for (const part of [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/worksheets/sheet1.xml",
      ]) {
        expect(Object.keys(files), part).toContain(part);
      }

      const sheet = sheetXmlOf(result.bytes);
      // The grouped header, as cell references rather than as spec numbers.
      expect(sheet).toContain('<mergeCells count="5">');
      expect(sheet).toContain('<mergeCell ref="C1:D1"/>');
      expect(sheet).toContain("% of Achievement");
      // A rep subtotal and the bottom line.
      expect(sheet).toContain("All programmes");
      expect(sheet).toContain("All reps");
    });

    /*
     * ⚠ THE FIXTURE'S OWN MISSPELLING, CARRIED INTO THE FILE. `B.Tech.` — with
     * the trailing stop — is seeded as a target matching no lead, which is the
     * one failure 0084's header says the schema cannot prevent. A spreadsheet
     * is exactly where somebody sits down to reconcile two spellings, so the
     * flag has to be in it; without the suffix the row reads as an ordinary
     * unmet target for ever.
     */
    it("carries the unmatched-programme flag into the sheet", async () => {
      const sheet = sheetXmlOf((await built(admin, { rep: repAId })).bytes);
      expect(sheet).toContain("B.Tech. (No leads)");
      // And the correctly-spelled one is unflagged.
      expect(sheet).toContain(">B.Tech<");
    });

    /*
     * ⚠ THE GUARANTEE THIS BLOCK EXISTS FOR. Rep A reports to our team lead and
     * rep B reports to a different one, so the lead's file must name A and
     * never B. `lead_target_achievement()` is SECURITY DEFINER with
     * `public.supervises(pr.id)` as its only boundary; the route hands it the
     * caller's own client and nothing else narrows it.
     */
    it("gives a team lead a file holding only their own reps", async () => {
      const mine = sheetXmlOf((await built(lead)).bytes);
      expect(mine).toContain(`${tag} tgt rep`);

      // The admin's file has both reps; the lead's must have one.
      const everyone = sheetXmlOf((await built(admin)).bytes);
      const countOf = (xml: string, needle: string) =>
        xml.split(needle).length - 1;
      expect(countOf(everyone, `${tag} tgt rep`)).toBeGreaterThan(
        countOf(mine, `${tag} tgt rep`),
      );

      /*
       * And rep B's numbers are absent. Asserted on a FIGURE rather than on a
       * name, because both fixture reps are named `… tgt rep`: rep B's only
       * target is MBA 3/1, so the programme is what identifies their row.
       */
      expect(mine).not.toContain(">MBA<");
      expect(everyone).toContain(">MBA<");
    });

    it("refuses a rep outright, as the screen does", async () => {
      // The RPC's staff check, not this builder's — a rep gets an error rather
      // than an empty file.
      const refused = await buildTargetAchievementExport(repA, {
        year: YEAR,
        rep: "",
        campus: "",
        teamLead: "",
        program: "",
      });
      expect(refused.ok).toBe(false);
    });

    /* "Filter, then download" has to be a promise rather than an
       approximation — the filename says which it was. */
    it("narrows to one rep, and names them in the filename", async () => {
      const result = await built(admin, { rep: repBId });
      expect(result.filename).toBe(
        `target-achievement_${YEAR}_${repBId.split("-")[0]}.xlsx`,
      );
      const sheet = sheetXmlOf(result.bytes);
      expect(sheet).toContain(">MBA<");
      // Rep A's three programmes are gone.
      expect(sheet).not.toContain(">BBA<");
      expect(sheet).not.toContain("B.Tech. (No leads)");
    });

    it("takes a programme filter in any capitalisation", async () => {
      // Folded on both sides in SQL, so the option list needs one spelling.
      const sheet = sheetXmlOf(
        (await built(admin, { rep: repAId, program: "b.tech" })).bytes,
      );
      expect(sheet).toContain(">B.Tech<");
      expect(sheet).not.toContain(">BBA<");
    });

    /*
     * ⚠ A YEAR WITH NO TARGETS STILL HAS A WORKBOOK, AND THE FIRST VERSION OF
     * THIS TEST ASSUMED OTHERWISE. `lead_target_achievement()` returns the
     * UNION of targeted programmes and programmes WITH LEADS, and the year
     * filter applies to the TARGETS only — a lead carries no intake year at
     * all. So asking for a year nobody has committed to returns every rep who
     * has leads, with zero targets against them, which the "the filters" block
     * above asserts directly and at length.
     *
     * That is the right answer rather than an awkward one: "we have 40 leads
     * under B.Tech and nobody has set a 2032 target" is exactly what an admin
     * opening next year's report needs to see. A refusal would tell them the
     * download was broken.
     */
    it("still writes a workbook for a year nobody has targeted yet", async () => {
      const result = await built(admin, { year: OTHER_YEAR, rep: repAId });
      expect(result.filename).toContain(String(OTHER_YEAR));

      const sheet = sheetXmlOf(result.bytes);
      /*
       * ⚠ MATCHED CASE-INSENSITIVELY, AND THAT IS NOT LAZINESS. For a row that
       * exists only because of LEADS, 0084 §5 labels the programme
       * `min(btrim(l.programs))` over the spellings in that group — the
       * target's spelling wins when there is one, and here the year filter has
       * removed it. The fixture's leads carry both "B.Tech" and "b.tech", so
       * which one `min()` returns is decided by the DATABASE COLLATION: C picks
       * "B.Tech" (0x42 < 0x62) and en_US.UTF-8 picks "b.tech", which is what
       * this project's local stack actually does. Pinning the case would make
       * this test a statement about the cluster's collation rather than about
       * the export — the same class of environment dependence `dates.test.ts`
       * exists to rule out. The first version of this assertion pinned it and
       * failed for exactly that reason.
       */
      expect(sheet).toMatch(/>b\.tech \(No target\)</i);
      /*
       * ⚠ AND THE OTHER HALF OF THE FLAG. A row that exists only because of
       * leads is `leadsWithoutTarget`, which the sheet carries as a
       * "(No target)" suffix — so this one assertion proves both that the
       * programme reached the file and that the signal did. On the targeted
       * year the same column reads "B.Tech. (No leads)", which is the mirror
       * case asserted above.
       */
      expect(sheet).toContain("(No target)");
      // The leads side alone, so every target column is 0 and both percentage
      // columns are the em dash rather than 0% — there is no promise to measure
      // against. `pctLabel()` makes that argument.
      expect(sheet).toContain("—");
      expect(sheet).not.toContain("0%");
      // And the typo'd target's programme is gone entirely: it had no leads, so
      // with its target filtered out by the year there is nothing to put it on
      // the sheet.
      expect(sheet).not.toContain("B.Tech. (No leads)");
    });

    /*
     * ⚠ AND A GENUINELY EMPTY SELECTION IS A SENTENCE, NOT A WORKBOOK. Two
     * header rows and an "All reps / 0 / 0" line is a file that looks like an
     * answer; the route turns this into a 422 and the browser shows the reason.
     *
     * Empty takes BOTH halves of the union being empty, which is why this asks
     * for a year nobody targeted AND a programme no lead is under — the narrower
     * premise the test above got wrong.
     */
    it("refuses to write a workbook when there is nothing on either side", async () => {
      const empty = await buildTargetAchievementExport(admin, {
        year: OTHER_YEAR,
        rep: "",
        campus: "",
        teamLead: "",
        program: `${tag} no such programme`,
      });
      expect(empty.ok).toBe(false);
      if (empty.ok) throw new Error("unreachable");
      expect(empty.error).toMatch(/nothing to download/i);
    });
  });

  /* ---------------------------------------------------------------- */
  /* The weekly target module is untouched                             */
  /* ---------------------------------------------------------------- */

  it("leaves the weekly target module standing and separate", async () => {
    /*
     * The one failure 0084 could cause outside its own objects is colliding
     * with the feature whose name it shares. `public.targets` (0013) is the
     * WEEKLY visit-metric commitment; nothing in this migration reads or writes
     * it, and nothing here should have given it a programme or a year.
     *
     * ⚠ ASSERTED BY NAMING THE COLUMNS, not by selecting `*`. A first draft of
     * this test called the new RPC as the service role and asserted
     * `error ?? data` was defined — which is true whichever happens, so it
     * could not fail. A test that cannot fail is worse than no test, because it
     * reads as coverage.
     */
    const weekly = await service
      .from("targets")
      .select("period, period_start, meetings, sessions_set, locked")
      .limit(1);
    expect(weekly.error).toBeNull();

    // And the annual dimension did NOT leak onto it: these two columns belong
    // to lead_program_targets and must not exist here.
    for (const column of ["program", "admission_year"]) {
      const leaked = await service.from("targets").select(column).limit(1);
      expect(leaked.error, column).not.toBeNull();
      // 42703 "column does not exist", surfaced by PostgREST as PGRST204/42703.
      expect(leaked.data, column).toBeNull();
    }
  });
});



/**
 * Migration 0095's behavioural half — the Leads module's A1 fixes.
 *
 * ⚠ WHY THIS IS A SUITE AND NOT MORE DO-BLOCK ASSERTS. 0095 §7 proves the
 * SHAPE: that `my_leads()` still returns twenty columns and masks two, that
 * `set_source_reps` is INVOKER and its delete is qualified, that the unique
 * index is unique over the right expression. None of that proves the
 * BEHAVIOUR, and three of the six changes are behaviour you cannot see from a
 * signature:
 *
 *   §A  a retired source's leads must stop reaching a rep, and a non-rep
 *       mapped in by hand must receive nothing. Needs two authenticated
 *       sessions in two roles asking the same question.
 *   §B  a save must be all-or-nothing and must silently skip a non-rep. Needs
 *       a real admin session, because the RPC's first statement refuses
 *       anybody else.
 *   §D  a casing variant must resolve to the EXISTING source, leaving the
 *       mapping and both foreign keys intact — and the mask tick, which the
 *       admin gives in the SPREADSHEET's spelling, must still bite. 0095's own
 *       header records why this one cannot be proved inside the migration:
 *       `replace_leads()` deletes every lead, and it refuses a caller whose
 *       `auth.uid()` is null, which is every caller during a migration.
 *
 * Same contract as `leads.test.ts`: real sessions, a `test:` prefix on every
 * name, cleaned up afterwards including on failure, and the whole suite skips
 * itself without `SUPABASE_SERVICE_ROLE_KEY` so CI stays green with no secrets.
 */

/*
 * ⚠ IN THIS FILE RATHER THAN ITS OWN, AND THAT IS NOT TIDINESS. It was a
 * separate `leads-a1.test.ts` for about ten minutes, and the two files raced:
 * vitest runs FILES in parallel, `public.leads` is a single global snapshot,
 * and `replace_leads()` DELETES EVERY LEAD — so each suite's `beforeAll` wiped
 * the other's fixture and eight assertions failed with numbers that made no
 * sense. Each file passed perfectly on its own, which is the nastiest shape
 * that failure can have.
 *
 * Tests within ONE file are sequential, so every suite that replaces the
 * snapshot has to live in one file. That is why the 0078, 0081 and 0092 blocks
 * above already share this one, and the rule for the next person is simple: if
 * it calls `replace_leads()` or `lead_upload_commit()`, it belongs here.
 *
 * The source names are distinct from the blocks above anyway, but that is not
 * what saves it — the DELETE is unqualified by source, so distinct names buy
 * nothing across files.
 */
/**
 * ⚠ MIXED CASE IN THE STORED NAME, DELIBERATELY. §D folds on
 * `lower(btrim(name))`, so a source whose canonical spelling is already all
 * lower case would make "resolved to the existing row" indistinguishable from
 * "stored what the sheet said". These have capitals to lose.
 */
const A1_SOURCE_A = `${tag} Source Alpha`;
const A1_SOURCE_B = `${tag} Source Beta`;
const A1_RETIRED = `${tag} Source Retired`;

suite("0095 leads A1 fixes", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let repA: SupabaseClient;
  let repAId = "";
  let repBId = "";
  let leadId = "";
  let campus = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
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
    const client = createClient(url!, anon!, {
      auth: { persistSession: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  /** Replace the snapshot as the admin, and return the receipt. */
  const replace = async (
    rows: Record<string, unknown>[],
    maskedSources: string[] = [],
  ): Promise<LeadReceipt> => {
    const replaced = await admin.rpc("replace_leads", {
      p_rows: rows,
      p_masked_sources: maskedSources,
    });
    if (replaced.error) throw replaced.error;
    return replaced.data as LeadReceipt;
  };

  /** Map exactly these reps to a source, through the new RPC. */
  const mapReps = async (source: string, repIds: string[]) => {
    const mapped = await admin.rpc("set_source_reps", {
      p_source: source,
      p_rep_ids: repIds,
    });
    if (mapped.error) throw mapped.error;
    return mapped.data as number;
  };

  const repsOf = async (source: string) => {
    const { data, error } = await service
      .from("lead_source_reps")
      .select("rep_id")
      .eq("source_name", source);
    if (error) throw error;
    return (data ?? []).map((row) => row.rep_id as string).sort();
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    campus = campuses.data?.[0]?.id ?? "";
    if (!campus) throw new Error("No campus to put the test members on.");

    // An admin has no campus (FO021); a rep and a team lead each have one.
    const adminUser = await makeUser("admin", null);
    const leadUser = await makeUser("team_lead", campus);
    const aUser = await makeUser("rep", campus);
    const bUser = await makeUser("rep", campus);
    admin = adminUser.client;
    lead = leadUser.client;
    leadId = leadUser.id;
    repA = aUser.client;
    repAId = aUser.id;
    repBId = bUser.id;
  });

  afterAll(async () => {
    if (!configured) return;
    const sources = [A1_SOURCE_A, A1_SOURCE_B, A1_RETIRED];
    /*
     * Snapshot first: `leads_source_fk` is ON DELETE RESTRICT, so the catalogue
     * cannot go while a lead still points at it. `.in()` and `.is()` are both
     * qualified, which is the same rule the migrations follow.
     */
    await service.from("leads").delete().in("source_name", sources);
    await service.from("leads").delete().is("source_name", null);
    await service.from("lead_source_reps").delete().in("source_name", sources);
    await service.from("lead_sources").delete().in("name", sources);

    for (const id of users) {
      await service.from("profiles").delete().eq("id", id);
      await service.auth.admin.deleteUser(id);
    }
  });

  /* ---------------------------------------------------------------- */
  /* §A — Retire hides, and the mapping must point at a rep             */
  /* ---------------------------------------------------------------- */

  describe("§A my_leads: an active source, mapped to a rep", () => {
    beforeAll(async () => {
      await replace([
        { source_name: A1_SOURCE_A, name: "A one", mobile: "9000000001" },
        { source_name: A1_SOURCE_A, name: "A two", mobile: "9000000002" },
        { source_name: A1_RETIRED, name: "R one", mobile: "9000000003" },
      ]);
      await mapReps(A1_SOURCE_A, [repAId]);
      await mapReps(A1_RETIRED, [repAId]);
    });

    it("hands a rep the rows of a source that is mapped and active", async () => {
      const { data, error } = await repA.rpc("my_leads");
      expect(error).toBeNull();
      const names = (data as { name: string }[]).map((row) => row.name).sort();
      expect(names).toEqual(["A one", "A two", "R one"]);
    });

    it("STOPS handing them a source once it is retired", async () => {
      /*
       * ⚠ THE CLIENT'S DECISION, AND THE WHOLE OF WHAT RETIRE NOW MEANS. Before
       * 0095, `is_active` was read nowhere but the admin screen's badge — so an
       * admin who clicked Retire was told "Retired “X”." and had changed
       * nothing a rep could see.
       */
      const retired = await admin
        .from("lead_sources")
        .update({ is_active: false })
        .eq("name", A1_RETIRED);
      expect(retired.error).toBeNull();

      const { data, error } = await repA.rpc("my_leads");
      expect(error).toBeNull();
      const names = (data as { name: string }[]).map((row) => row.name).sort();
      expect(names).toEqual(["A one", "A two"]);
    });

    it("hands them back the moment it is restored", async () => {
      // Retiring is reversible from the same button, so this is not a one-way
      // door and the test says so.
      const restored = await admin
        .from("lead_sources")
        .update({ is_active: true })
        .eq("name", A1_RETIRED);
      expect(restored.error).toBeNull();

      const { data, error } = await repA.rpc("my_leads");
      expect(error).toBeNull();
      expect(data as unknown[]).toHaveLength(3);
    });

    it("keeps a retired source's leads for the ADMIN and in the counts", async () => {
      /*
       * ⚠ RETIRE HIDES FROM REPS, IT DOES NOT DELETE. The rows are still in the
       * snapshot, still in `lead_source_counts()` and still in the admin's own
       * read — which is what makes Retire safe to click and reversible above.
       */
      await admin.from("lead_sources").update({ is_active: false }).eq("name", A1_RETIRED);

      const direct = await admin
        .from("leads")
        .select("name")
        .eq("source_name", A1_RETIRED);
      expect(direct.error).toBeNull();
      expect(direct.data as unknown[]).toHaveLength(1);

      const counts = await admin.rpc("lead_source_counts");
      expect(counts.error).toBeNull();
      const row = (counts.data as { source_name: string; total: number }[]).find(
        (entry) => entry.source_name === A1_RETIRED,
      );
      expect(row?.total).toBe(1);

      await admin.from("lead_sources").update({ is_active: true }).eq("name", A1_RETIRED);
    });

    it("gives a TEAM LEAD mapped in by hand nothing at all", async () => {
      /*
       * ⚠ THE OTHER HALF OF §A. `my_leads()` had no role check, so a non-rep in
       * `lead_source_reps` received full contact detail — reproduced in the
       * audit against a team lead — and the only thing standing in the way was
       * the admin picker's own `role = 'rep'` filter. The requirement that a
       * supervisor sees aggregates and never a person's number is now stated
       * where it is enforced.
       *
       * Inserted with the SERVICE ROLE on purpose: `set_source_reps()` refuses
       * to create this mapping (see §B), so the only way to reach the state
       * this condition defends against is to bypass the app entirely — which is
       * exactly the threat model for a defence-in-depth check.
       */
      const forged = await service
        .from("lead_source_reps")
        .insert({ source_name: A1_SOURCE_A, rep_id: leadId });
      expect(forged.error).toBeNull();

      const { data, error } = await lead.rpc("my_leads");
      expect(error).toBeNull();
      expect(data as unknown[]).toHaveLength(0);

      await service
        .from("lead_source_reps")
        .delete()
        .eq("source_name", A1_SOURCE_A)
        .eq("rep_id", leadId);
    });
  });

  /* ---------------------------------------------------------------- */
  /* §B — set_source_reps                                               */
  /* ---------------------------------------------------------------- */

  describe("§B set_source_reps", () => {
    it("replaces the mapping and reports what it wrote", async () => {
      const written = await mapReps(A1_SOURCE_A, [repAId, repBId]);
      expect(written).toBe(2);
      expect(await repsOf(A1_SOURCE_A)).toEqual([repAId, repBId].sort());

      // Replacing is a REPLACE, not a merge: the second save narrows it.
      const narrowed = await mapReps(A1_SOURCE_A, [repBId]);
      expect(narrowed).toBe(1);
      expect(await repsOf(A1_SOURCE_A)).toEqual([repBId]);
    });

    it("maps nobody when handed an empty list, which is a real choice", async () => {
      const written = await mapReps(A1_SOURCE_A, []);
      expect(written).toBe(0);
      expect(await repsOf(A1_SOURCE_A)).toEqual([]);
      // Put it back for the suites below.
      await mapReps(A1_SOURCE_A, [repAId]);
    });

    it("silently skips a NON-REP id rather than refusing the save", async () => {
      /*
       * ⚠ SKIPPED, NOT REFUSED, AND BOTH HALVES MATTER. The skip is what keeps
       * a team lead out of `lead_source_reps` at the only door the app uses; not
       * refusing is because the realistic cause of a bad id is a rep deleted
       * between the screen rendering and Save being pressed, and raising would
       * make an admin re-pick a whole list because one member had left.
       */
      const written = await mapReps(A1_SOURCE_A, [repAId, leadId]);
      expect(written).toBe(1);
      expect(await repsOf(A1_SOURCE_A)).toEqual([repAId]);
    });

    it("silently skips an id that is no profile at all", async () => {
      const written = await mapReps(A1_SOURCE_A, [
        repAId,
        "00000000-0000-4000-8000-0000000000ff",
      ]);
      expect(written).toBe(1);
      expect(await repsOf(A1_SOURCE_A)).toEqual([repAId]);
    });

    it("de-duplicates a repeated id instead of raising 23505", async () => {
      // The primary key would refuse a repeat with a duplicate-key error that
      // reads like a real failure. A picker cannot produce one; a forged call
      // can.
      const written = await mapReps(A1_SOURCE_A, [repAId, repAId, repBId]);
      expect(written).toBe(2);
      expect(await repsOf(A1_SOURCE_A)).toEqual([repAId, repBId].sort());
      await mapReps(A1_SOURCE_A, [repAId]);
    });

    it("is ATOMIC: a refused save leaves the previous mapping standing", async () => {
      /*
       * ⚠ THE BUG THIS RPC EXISTS FOR. The old action ran `.delete()` and then
       * `.insert()` as two PostgREST calls — two transactions — so a failure
       * between them left the source mapped to NOBODY while the admin read "We
       * could not update that source's reps." and reasonably took that to mean
       * nothing had changed.
       *
       * The failure is provoked at the only point that can fail inside the
       * function AFTER the guard: an unknown source. In one transaction the
       * delete cannot have happened without the insert, so the mapping must be
       * exactly as it was.
       */
      await mapReps(A1_SOURCE_A, [repAId, repBId]);
      const before = await repsOf(A1_SOURCE_A);

      const refused = await admin.rpc("set_source_reps", {
        p_source: `${tag} no such source`,
        p_rep_ids: [repAId],
      });
      expect(refused.error).not.toBeNull();

      expect(await repsOf(A1_SOURCE_A)).toEqual(before);
      await mapReps(A1_SOURCE_A, [repAId]);
    });

    it("refuses a rep and a team lead, whatever they pass", async () => {
      for (const client of [repA, lead]) {
        const refused = await client.rpc("set_source_reps", {
          p_source: A1_SOURCE_A,
          p_rep_ids: [repAId],
        });
        expect(refused.error).not.toBeNull();
        expect(refused.error?.message).toMatch(/only an admin/i);
      }
      // And nothing moved.
      expect(await repsOf(A1_SOURCE_A)).toEqual([repAId]);
    });

    it("refuses a blank source rather than deleting something", async () => {
      const refused = await admin.rpc("set_source_reps", {
        p_source: "   ",
        p_rep_ids: [repAId],
      });
      expect(refused.error).not.toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* §D — case-insensitive source identity                              */
  /* ---------------------------------------------------------------- */

  describe("§D a casing variant resolves to the existing source", () => {
    it("has the unique index, over lower(btrim(name))", async () => {
      /*
       * Asked through the index's own behaviour rather than through
       * `pg_indexes`: a direct insert of a casing variant must be REFUSED, and
       * that is the guarantee the app leans on. 0095 §7 checks the catalogue
       * entry; this checks that it bites.
       */
      const clash = await service
        .from("lead_sources")
        .insert({ name: A1_SOURCE_A.toUpperCase() });
      expect(clash.error).not.toBeNull();
      expect(clash.error?.code).toBe("23505");
    });

    it("reuses the catalogue's spelling and creates no second source", async () => {
      await mapReps(A1_SOURCE_A, [repAId]);
      const mappedBefore = await repsOf(A1_SOURCE_A);

      const receipt = await replace([
        // Three spellings of ONE source, plus one spelling of another.
        { source_name: A1_SOURCE_A.toUpperCase(), name: "Upper", mobile: "9000000011" },
        { source_name: `  ${A1_SOURCE_A.toLowerCase()}  `, name: "Lower", mobile: "9000000012" },
        { source_name: A1_SOURCE_A, name: "Exact", mobile: "9000000013" },
        { source_name: A1_SOURCE_B, name: "Other", mobile: "9000000014" },
      ]);

      /*
       * ⚠ `new_sources` IS ONE, NOT FOUR. A1_SOURCE_B is genuinely new; the three
       * spellings of A1_SOURCE_A are one source the catalogue already holds. Before
       * 0095 this was three new, unmapped sources whose leads no rep could see.
       */
      expect(receipt.total).toBe(4);
      expect(receipt.new_sources).toBe(1);

      const stored = await admin
        .from("leads")
        .select("name, source_name")
        .in("source_name", [A1_SOURCE_A, A1_SOURCE_B]);
      expect(stored.error).toBeNull();
      const bySource = (stored.data as { name: string; source_name: string }[])
        .filter((row) => row.source_name === A1_SOURCE_A)
        .map((row) => row.name)
        .sort();
      // All three carry the CATALOGUE's spelling, not the sheet's.
      expect(bySource).toEqual(["Exact", "Lower", "Upper"]);

      // No casing variant reached the catalogue.
      const catalogue = await admin.from("lead_sources").select("name").ilike("name", `${tag}%`);
      expect(catalogue.error).toBeNull();
      const names = (catalogue.data as { name: string }[]).map((row) => row.name);
      expect(names).not.toContain(A1_SOURCE_A.toUpperCase());
      expect(names).not.toContain(A1_SOURCE_A.toLowerCase());

      // ⚠ AND THE MAPPING SURVIVED, which is the point of resolving rather than
      // inserting: a new source would have been mapped to nobody.
      expect(await repsOf(A1_SOURCE_A)).toEqual(mappedBefore);
    });

    it("reaches the mapped rep, which is what resolving was for", async () => {
      const { data, error } = await repA.rpc("my_leads");
      expect(error).toBeNull();
      const names = (data as { name: string }[]).map((row) => row.name).sort();
      expect(names).toEqual(["Exact", "Lower", "Upper"]);
    });

    it("masks on a tick given in the SHEET's spelling, not the catalogue's", async () => {
      /*
       * ⚠ THE QUIET CONTACT LEAK THIS CLOSES. The admin ticks a source name
       * from the list the BROWSER parsed — the spreadsheet's spelling, so
       * possibly the variant — while the row now resolves to the catalogue's.
       * Compared exactly, the tick would MISS and every phone number the admin
       * asked to hide would reach the rep unmasked.
       */
      await replace(
        [
          { source_name: A1_SOURCE_A.toUpperCase(), name: "Hidden one", mobile: "9000000021", email: "h1@example.test" },
          { source_name: A1_SOURCE_B, name: "Shown one", mobile: "9000000022", email: "s1@example.test" },
        ],
        // Ticked in the SHEET's spelling.
        [A1_SOURCE_A.toUpperCase()],
      );

      const stored = await admin
        .from("leads")
        .select("name, source_name, masked")
        .in("source_name", [A1_SOURCE_A, A1_SOURCE_B]);
      expect(stored.error).toBeNull();
      const rows = stored.data as {
        name: string;
        source_name: string;
        masked: boolean;
      }[];
      expect(rows.find((row) => row.name === "Hidden one")?.masked).toBe(true);
      expect(rows.find((row) => row.name === "Shown one")?.masked).toBe(false);

      // And the rep gets the row with its contact detail actually gone.
      await mapReps(A1_SOURCE_A, [repAId]);
      await mapReps(A1_SOURCE_B, [repAId]);
      const mine = await repA.rpc("my_leads");
      expect(mine.error).toBeNull();
      const hidden = (mine.data as { name: string; email: string | null; mobile: string | null; masked: boolean }[])
        .find((row) => row.name === "Hidden one");
      expect(hidden?.masked).toBe(true);
      expect(hidden?.email).toBeNull();
      expect(hidden?.mobile).toBeNull();
    });

    it("leaves a blank source in Unassigned, exactly as before", async () => {
      // The fold must not have turned "" into a source: a blank SOU is the
      // admin-only bucket and must never block an upload.
      const receipt = await replace([
        { source_name: A1_SOURCE_A, name: "Kept", mobile: "9000000031" },
        { source_name: "   ", name: "Orphan", mobile: "9000000032" },
      ]);
      expect(receipt.total).toBe(2);
      expect(receipt.unassigned).toBe(1);
    });

    it("does not RENAME an existing source — first spelling wins", async () => {
      /*
       * Deliberate and conservative: `leads.source_name` and
       * `lead_source_reps.source_name` are both foreign keys with ON UPDATE
       * CASCADE, so renaming would WORK — and would mean an upload silently
       * changing a name an admin reads on two screens, with the last file to
       * arrive deciding. `first_seen_at` already follows the same rule.
       */
      const row = await admin
        .from("lead_sources")
        .select("name")
        .eq("name", A1_SOURCE_A)
        .maybeSingle();
      expect(row.error).toBeNull();
      expect(row.data?.name).toBe(A1_SOURCE_A);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 0097 — the same resolution, done once instead of per row           */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ WHAT CHANGED AND WHAT DID NOT. 0097 replaced 0095 §D's per-row scalar
   * subquery with one materialized read of `lead_sources` and a LEFT JOIN,
   * because the subquery ran twice per lead row — each time seq-scanning the
   * catalogue under its own RLS — and an 80,000-row upload outlived the API
   * gateway and rolled back with nothing landed.
   *
   * Every §D guarantee above is unchanged and is still asserted up there. What
   * is asserted HERE is only what the new SHAPE could get wrong and the old one
   * structurally could not, which is why these are not duplicates:
   *
   *   - a join can DOUBLE a row where a scalar subquery would have RAISED;
   *   - an INNER join would silently DROP what a subquery returned NULL for;
   *   - the catalogue is now read ONCE, so it has to be read LATE ENOUGH to
   *     see a source this very upload introduced.
   *
   * None of these can be caught by a totals check that happens to agree with
   * itself, so each one is pinned by a count that would move if it broke.
   */
  describe("0097 the set-based source resolution", () => {
    const NEW_SOURCE = `${tag} Source Gamma`;

    /**
     * ⚠ THE CATALOGUE IS READ AFTER THE SOURCES ARE LEARNED, NOT BEFORE.
     * §2b inserts a brand-new source and §2d resolves against the catalogue; in
     * 0095 that was a subquery evaluated per row, so lateness was free. Now it
     * is ONE read, and if it were hoisted or taken from a snapshot predating
     * §2b, every row of a newly-introduced source would resolve to NULL and
     * land in Unassigned — a receipt that still totals correctly and an upload
     * where nobody can see the new source's leads.
     */
    it("resolves a source it learned during this same upload", async () => {
      const receipt = await replace([
        { source_name: NEW_SOURCE, name: "Gamma one", mobile: "9000000041" },
        // The SAME new source, spelled differently, in the same payload: §2b
        // stores one row and both must resolve to it.
        { source_name: NEW_SOURCE.toUpperCase(), name: "Gamma two", mobile: "9000000042" },
      ]);

      expect(receipt.total).toBe(2);
      expect(receipt.new_sources).toBe(1);
      // ⚠ ZERO. One unassigned row here would be the hoisted-catalogue bug.
      expect(receipt.unassigned).toBe(0);

      const stored = await admin
        .from("leads")
        .select("name, source_name")
        .eq("source_name", NEW_SOURCE);
      expect(stored.error).toBeNull();
      expect(
        (stored.data as { name: string }[]).map((row) => row.name).sort(),
      ).toEqual(["Gamma one", "Gamma two"]);
    });

    /**
     * ⚠ ONE ROW IN, ONE ROW OUT. `lead_sources_name_ci_idx` is what makes the
     * catalogue key unique and so makes the join one-to-at-most-one. If that
     * index were ever dropped, a collision would emit each lead TWICE —
     * silently, with a receipt that agrees with itself — where 0095's scalar
     * subquery would have raised "more than one row returned". Many rows on one
     * source is the shape that would show it.
     */
    it("writes each row exactly once, however many share a source", async () => {
      const rows = Array.from({ length: 40 }, (_, index) => ({
        source_name: index % 2 === 0 ? A1_SOURCE_A : A1_SOURCE_A.toUpperCase(),
        name: `Dup check ${String(index).padStart(2, "0")}`,
        mobile: `90000001${String(index).padStart(2, "0")}`,
      }));

      const receipt = await replace(rows);
      expect(receipt.total).toBe(40);

      const stored = await admin
        .from("leads")
        .select("name")
        .like("name", "Dup check %");
      expect(stored.error).toBeNull();
      expect(stored.data ?? []).toHaveLength(40);

      // And the snapshot holds nothing else: the delete still ran.
      const all = await admin.from("leads").select("id");
      expect(all.error).toBeNull();
      expect(all.data ?? []).toHaveLength(40);
    });

    /**
     * ⚠ LEFT, NOT INNER, AND IN ONE PAYLOAD WITH A MATCHED ROW. §D already
     * checks a blank source alone; what an inner join would break is the MIX —
     * the matched rows import, the unmatched ones vanish, and the receipt
     * quietly reports fewer leads than the file held.
     */
    it("keeps matched and unmatched rows in the same upload", async () => {
      const receipt = await replace([
        { source_name: A1_SOURCE_A, name: "Matched", mobile: "9000000051" },
        { source_name: "   ", name: "Blank", mobile: "9000000052" },
        { name: "Absent", mobile: "9000000053" },
      ]);

      expect(receipt.total).toBe(3);
      expect(receipt.unassigned).toBe(2);

      const stored = await admin.from("leads").select("name, source_name");
      expect(stored.error).toBeNull();
      const rows = stored.data as { name: string; source_name: string | null }[];
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.name === "Blank")?.source_name).toBeNull();
      expect(rows.find((row) => row.name === "Absent")?.source_name).toBeNull();
      expect(rows.find((row) => row.name === "Matched")?.source_name).toBe(A1_SOURCE_A);
    });

    /**
     * ⚠ A NULL TICK IS "NOT MASKED", NOT AN ERROR. 0095 computed the flag with
     * `... in (select ... from unnest(v_masked))`, which yields NULL rather
     * than false when a tick is itself null — and `leads.masked` is NOT NULL,
     * so one null in the array failed the whole upload from inside the insert
     * with a 23502 no admin could act on. 0097's `exists` yields false.
     *
     * No caller sends one today (`p_masked_sources` comes from a zod-validated
     * list of strings), so this pins an edge rather than a live bug — and pins
     * it in the direction where a bad tick costs nothing instead of costing the
     * upload.
     */
    it("survives a null among the mask ticks, and still masks the real one", async () => {
      const receipt = await replace(
        [
          { source_name: A1_SOURCE_A, name: "Hide me", mobile: "9000000061", email: "hide@example.test" },
          { source_name: A1_SOURCE_B, name: "Show me", mobile: "9000000062", email: "show@example.test" },
        ],
        [null as unknown as string, A1_SOURCE_A],
      );
      expect(receipt.total).toBe(2);

      const stored = await admin.from("leads").select("name, masked");
      expect(stored.error).toBeNull();
      const rows = stored.data as { name: string; masked: boolean }[];
      expect(rows.find((row) => row.name === "Hide me")?.masked).toBe(true);
      expect(rows.find((row) => row.name === "Show me")?.masked).toBe(false);
    });
  });

  /* ---------------------------------------------------------------- */
  /* §E — lead_program_names past the 1,000-row cap                     */
  /* ---------------------------------------------------------------- */

  describe("§E lead_program_names", () => {
    /**
     * ⚠ 1,200 ROWS, WITH THE INTERESTING ONE LAST. That is the only shape that
     * can fail the way the bug failed: `listLeadProgramNames()` read
     * `select programs from leads` and PostgREST silently capped the response
     * at 1,000, so a programme appearing only beyond row 1,000 was simply
     * absent — and `lead-target-upload-form.tsx` then flagged a target naming
     * it as "appears in no lead", which is the silent zero-achievement failure
     * 0084 built the suggestions to prevent.
     */
    const NEEDLE = `${tag} Programme Beyond The Cap`;
    const COMMON = `${tag} Programme Common`;

    beforeAll(async () => {
      const rows = Array.from({ length: 1_200 }, (_, index) => ({
        source_name: A1_SOURCE_A,
        name: `Bulk ${String(index).padStart(5, "0")}`,
        mobile: `90000${String(index).padStart(5, "0")}`,
        // The needle is on the LAST row, so any truncation at 1,000 loses it.
        programs: index === 1_199 ? NEEDLE : COMMON,
      }));
      const receipt = await replace(rows);
      expect(receipt.total).toBe(1_200);
    });

    it("returns a programme that appears only beyond row 1,000", async () => {
      const { data, error } = await admin.rpc("lead_program_names");
      expect(error).toBeNull();
      const names = data as string[];
      expect(names).toContain(NEEDLE);
      expect(names).toContain(COMMON);
    });

    it("proves the direct read it replaces IS truncated, on this same data", async () => {
      /*
       * ⚠ THE CONTROL. Without it this suite would pass against a 900-row
       * snapshot and prove nothing — so the old read is run side by side and
       * must come back capped. If PostgREST's `max_rows` is ever raised, this
       * is the assertion that will say so rather than the one above quietly
       * becoming vacuous.
       */
      const direct = await admin.from("leads").select("programs");
      expect(direct.error).toBeNull();
      expect((direct.data as unknown[]).length).toBe(1_000);
      const seen = new Set(
        (direct.data as { programs: string | null }[]).map((row) => row.programs),
      );
      expect(seen.has(NEEDLE)).toBe(false);
    });

    it("is distinct, trimmed and sorted, and drops a blank", async () => {
      await replace([
        { source_name: A1_SOURCE_A, name: "P1", programs: `  ${COMMON}  ` },
        { source_name: A1_SOURCE_A, name: "P2", programs: COMMON },
        { source_name: A1_SOURCE_A, name: "P3", programs: "   " },
        { source_name: A1_SOURCE_A, name: "P4", programs: NEEDLE },
      ]);
      const { data, error } = await admin.rpc("lead_program_names");
      expect(error).toBeNull();
      const mine = (data as string[]).filter((name) => name.startsWith(tag));
      // Two spellings collapsed to one, the blank gone, and in sorted order.
      expect(mine).toEqual([COMMON, NEEDLE].sort());
    });

    it("returns nothing to a rep or a team lead, exactly as the direct select did", async () => {
      /*
       * ⚠ INVOKER, NOT DEFINER, AND THIS IS THE BEHAVIOUR THAT PINS IT.
       * `leads_select` is a bare `is_admin()`, so a non-admin gets the empty
       * set — which is byte-for-byte what `listLeadProgramNames()` returned
       * before, since its direct select was governed by the same policy. A
       * DEFINER rewrite would silently widen a team lead's view of the pipeline
       * on /leads/report/targets.
       */
      for (const client of [repA, lead]) {
        const { data, error } = await client.rpc("lead_program_names");
        expect(error).toBeNull();
        expect(data as unknown[]).toHaveLength(0);
      }
    });
  });

  /* ---------------------------------------------------------------- */
  /* §F — both payment spellings                                        */
  /* ---------------------------------------------------------------- */

  describe("§F leads_report counts both payment spellings", () => {
    beforeAll(async () => {
      await replace([
        // The client's confirmed spellings.
        { source_name: A1_SOURCE_B, name: "F1", mobile: "9000000101", payment_status: "Payment Approved" },
        { source_name: A1_SOURCE_B, name: "F2", mobile: "9000000102", payment_status: "Payment Pending" },
        // The short forms, which counted as NEITHER before 0095.
        { source_name: A1_SOURCE_B, name: "F3", mobile: "9000000103", payment_status: "Approved" },
        { source_name: A1_SOURCE_B, name: "F4", mobile: "9000000104", payment_status: "Pending" },
        // Case-insensitive, like every other `ilike` literal in this function.
        { source_name: A1_SOURCE_B, name: "F5", mobile: "9000000105", payment_status: "approved" },
        // ⚠ AND A VALUE THAT MUST COUNT AS NEITHER. `ilike` has NO wildcards:
        // "Payment Not Approved" matching would be the single worst way this
        // could be wrong, and it is the thing a `%Approved%` "fix" would do.
        { source_name: A1_SOURCE_B, name: "F6", mobile: "9000000106", payment_status: "Payment Not Approved" },
      ]);
      await mapReps(A1_SOURCE_B, [repAId]);
      await mapReps(A1_SOURCE_A, []);
    });

    it("counts the long and the short form together", async () => {
      const { data, error } = await admin.rpc("leads_report");
      expect(error).toBeNull();
      const row = (
        data as {
          source_name: string;
          total: number;
          approved: number;
          pending: number;
        }[]
      ).find((entry) => entry.source_name === A1_SOURCE_B);

      expect(row?.total).toBe(6);
      // "Payment Approved" + "Approved" + "approved"
      expect(row?.approved).toBe(3);
      // "Payment Pending" + "Pending"
      expect(row?.pending).toBe(2);
    });

    it("leaves an unrecognised value in total and in NEITHER split", async () => {
      /*
       * The invariant 0079 §2 and 0082 §2 both rest on, and the reason the
       * screen's "Other" remainder is real: `approved <= total`,
       * `pending <= total`, and the gap is accounted for.
       */
      const { data } = await admin.rpc("leads_report");
      const row = (
        data as {
          source_name: string;
          total: number;
          approved: number;
          pending: number;
        }[]
      ).find((entry) => entry.source_name === A1_SOURCE_B);

      expect(row).toBeDefined();
      if (!row) return;
      expect(row.approved + row.pending).toBe(5);
      // "Payment Not Approved" is the one left over.
      expect(row.total - row.approved - row.pending).toBe(1);
    });

    it("is still counts-only — no contact column in the row shape", async () => {
      // 0082 §4c's property, re-checked because 0095 rewrote the body it lives
      // in. It is the whole reason a team lead may read this at all.
      const { data } = await admin.rpc("leads_report");
      const row = (data as Record<string, unknown>[])[0];
      expect(row).toBeDefined();
      expect(Object.keys(row).sort()).toEqual([
        "admission",
        "approved",
        "pending",
        "rep_id",
        "rep_name",
        "source_name",
        "total",
        "verified",
      ]);
    });
  });
});


/**
 * Migration 0099's behavioural half — the rep-wise x source-wise report.
 *
 * ⚠ WHY A SUITE AND NOT MORE DO-BLOCK ASSERTS. 0099 §8 proves the SHAPE: that
 * all three readers are DEFINER and STABLE with an empty search_path, that
 * `supervises()` and `not is_rep()` are still in every body, that the grid
 * fans out from the aggregate rather than joining before it, that the mask and
 * `total_count` are still in `lead_rows`, and that the six count predicates
 * appear in all three bodies. None of that proves the BEHAVIOUR, and this
 * feature's behaviour is almost entirely arithmetic a signature cannot see:
 *
 *   - a lead on a source TWO reps work is in both rep cards and counted ONCE
 *     in the headline, and `multi_rep_leads` says how many such leads there
 *     are. This is the single thing most likely to be "simplified" into a
 *     `count(*)`, after which the headline exceeds the number of leads that
 *     exist and nothing on screen says so;
 *   - the five verification buckets PARTITION the total, including the
 *     unrecognised value that must land in "not set" and nowhere else;
 *   - `admission_available` is false when the column is empty and true when it
 *     is populated — which is the whole of the "Data Not Available" tile, and
 *     cannot be inferred from the count being zero;
 *   - a clicked number and the drill-down behind it agree, for every bucket
 *     and for a dynamic column, including the blank one;
 *   - a team lead reads figures and never a phone number, which is 0079's
 *     standing guarantee and the one thing a drill-down could quietly reverse;
 *   - a retired source is in nobody's report.
 *
 * ⚠ AND IT IS IN THIS FILE FOR THE REASON THE 0095 BLOCK ABOVE RECORDS AT
 * LENGTH: `replace_leads()` deletes every lead, vitest runs FILES in parallel,
 * and a second file would race this one's fixture. Anything that replaces the
 * snapshot belongs here.
 */

/**
 * Three sources, and each exists to make one thing askable.
 *
 * SHARED is worked by BOTH reps — that is what makes the headline differ from
 * the rep cards, and it is the only fixture in this file that does. SOLO is
 * worked by rep A alone. RETIRED is mapped to rep A and switched off, so "a
 * retired source counts for nobody" has something to be false about.
 */
const V2_SHARED = `${tag} V2 Shared`;
const V2_SOLO = `${tag} V2 Solo`;
const V2_RETIRED = `${tag} V2 Retired`;

suite("0099 the rep-wise x source-wise leads report", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let repA: SupabaseClient;
  let repAId = "";
  let repBId = "";
  let leadId = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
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
      name: `${tag} v2 ${role}`,
      role,
      campus_id: campusId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, {
      auth: { persistSession: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  /** One row of leads_report_v2(), exactly as the RPC returns it. */
  type GridRow = {
    rep_id: string;
    rep_name: string | null;
    source_name: string;
    total: number;
    approved: number;
    pending: number;
    mobile_verified: number;
    email_verified: number;
    both_verified: number;
    not_verified: number;
    verification_not_set: number;
    counsellor_statuses: Record<string, number>;
    form_initiations: Record<string, number>;
  };

  type SummaryRow = {
    total_leads: number;
    approved: number;
    pending: number;
    mobile_verified: number;
    email_verified: number;
    both_verified: number;
    not_verified: number;
    verification_not_set: number;
    admission: number;
    admission_available: boolean;
    reps: number;
    sources: number;
    multi_rep_leads: number;
    filter_options: Record<string, string[]>;
  };

  type DrillRow = {
    id: string;
    name: string | null;
    email: string | null;
    mobile: string | null;
    source_name: string;
    counsellor_status: string | null;
    masked: boolean;
    total_count: number;
  };

  /** Only this block's sources. The snapshot is global; the assertions are not. */
  const ours = (rows: GridRow[]) =>
    rows.filter((row) =>
      [V2_SHARED, V2_SOLO, V2_RETIRED].includes(row.source_name),
    );

  const grid = async (
    client: SupabaseClient,
    args: Record<string, unknown> = {},
  ) => {
    const { data, error } = await client.rpc("leads_report_v2", args);
    if (error) throw error;
    return (data ?? []) as GridRow[];
  };

  const summary = async (
    client: SupabaseClient,
    args: Record<string, unknown> = {},
  ) => {
    const { data, error } = await client.rpc("leads_report_summary", args);
    if (error) throw error;
    // `returns table` with one row still arrives as an array of one.
    return ((data ?? []) as SummaryRow[])[0];
  };

  const drill = async (
    client: SupabaseClient,
    args: Record<string, unknown>,
  ) => {
    const { data, error } = await client.rpc("lead_rows", args);
    if (error) throw error;
    return (data ?? []) as DrillRow[];
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    const campus = campuses.data?.[0]?.id ?? "";
    if (!campus) throw new Error("No campus to put the test members on.");

    const adminUser = await makeUser("admin", null);
    const leadUser = await makeUser("team_lead", campus);
    const aUser = await makeUser("rep", campus);
    const bUser = await makeUser("rep", campus);
    admin = adminUser.client;
    lead = leadUser.client;
    leadId = leadUser.id;
    repA = aUser.client;
    repAId = aUser.id;
    repBId = bUser.id;

    /*
     * The snapshot.
     *
     * ⚠ EVERY VALUE HERE IS CHOSEN TO BREAK A PLAUSIBLE WRONG IMPLEMENTATION,
     * and the comments say which:
     *
     *   VERIFICATION covers all four of the client's real values plus one their
     *   report author might invent ("PARTIALLY VERIFIED"). The invented one
     *   must land in `verification_not_set` and in no other bucket — the count
     *   is written as a `not in` remainder precisely so an unrecognised value
     *   cannot fall out of all five and break the partition.
     *
     *   CASE AND PADDING are mixed, because `replace_leads()` btrims and the
     *   counts fold with `upper(btrim(...))`. "  mobile verified " must count.
     *
     *   COUNSELLOR STATUS has two named values, one BLANK and one MISSING
     *   entirely, so the `(not set)` sentinel has two different ways to be
     *   reached and the drill-down's null-flag has to find both.
     *
     *   PAYMENT has a third status, so the screen's derived "Other" remainder
     *   is non-zero and its drill-down bucket has something to list.
     *
     *   ADMISSION STATUS IS ABSENT FROM EVERY ROW, which is the state of the
     *   client's real export and what makes `admission_available` false. One
     *   test later populates it on a single row to prove the flag turns.
     *
     *   REGISTRATION DATE is day-first and one cell is `#N/A`, which their
     *   export genuinely contains — so the range filter has an unreadable row
     *   to exclude.
     */
    const replaced = await admin.rpc("replace_leads", {
      p_rows: [
        // SHARED — four leads, and BOTH reps will work it.
        {
          source_name: V2_SHARED,
          name: "Shared Asha",
          email: "asha@example.test",
          mobile: "9111100001",
          city: "Ahmedabad",
          state: "Gujarat",
          programs: "B.Tech",
          payment_status: "Payment Approved",
          verification_status: "BOTH VERIFIED",
          form_initiated: "FORM INITIATED",
          // ⚠ MERITTO'S UPPERCASE, which is what their file actually carries.
          // The Counsellor Status band is an ALLOWLIST since 0105 and
          // `public.lead_counsellor_bucket()` case-folds, so this must land in
          // the "Interested" column rather than in the remainder.
          counsellor_status: "INTERESTED",
          counsellor_name: "Nisha",
          registration_date: "05/09/2026",
        },
        {
          source_name: V2_SHARED,
          name: "Shared Binod",
          email: "binod@example.test",
          mobile: "9111100002",
          city: "Surat",
          state: "Gujarat",
          programs: "B.Tech",
          payment_status: "Payment Pending",
          // Mixed case and padded. `replace_leads()` btrims; the count folds.
          verification_status: "  mobile verified ",
          form_initiated: "FORM INITIATED",
          // ⚠ ITS OWN COLUMN, NEVER MERGED INTO "Interested". Uppercase again,
          // and the whole-value match is what keeps the two apart.
          counsellor_status: "NOT INTERESTED",
          counsellor_name: "Nisha",
          registration_date: "15/09/2026",
        },
        {
          source_name: V2_SHARED,
          name: "Shared Chandni",
          email: "chandni@example.test",
          mobile: "9111100003",
          city: "Rajkot",
          state: "Gujarat",
          programs: "MBA",
          // A THIRD payment status: it is in `total` and in neither split, so
          // the screen's derived "Other" is 1 and `payment_other` has a row.
          payment_status: "Refund Initiated",
          verification_status: "EMAIL VERIFIED",
          form_initiated: "",
          // ⚠ JUNK THE CLIENT NAMED. Nothing allowlists it, so it folds into
          // "Other / Not Set" with no code change — which is the requirement.
          // It still appears in the FILTER picker, which lists raw values.
          counsellor_status: "Prospect 2027",
          registration_date: "#N/A",
        },
        {
          source_name: V2_SHARED,
          name: "Shared Dev",
          email: "dev@example.test",
          mobile: "9111100004",
          city: "Ahmedabad",
          state: "Gujarat",
          programs: "MBA",
          payment_status: "Payment Approved",
          // ⚠ A FIFTH VALUE NOBODY NAMED. It must be counted in
          // `verification_not_set` and nowhere else, or the five buckets stop
          // adding up to `total`.
          verification_status: "PARTIALLY VERIFIED",
          // ⚠ `counsellor_status` MISSING entirely. It reaches "Other / Not
          // Set" by the OTHER route — an absent cell rather than an
          // unrecognised value — so that one column holds both, which is what
          // its name says and what the client asked for.
          registration_date: "01/10/2026",
        },
        // SOLO — two leads, rep A only, NOT masked.
        {
          source_name: V2_SOLO,
          name: "Solo Esha",
          email: "esha@example.test",
          mobile: "9111100005",
          city: "Vadodara",
          state: "Gujarat",
          programs: "B.Sc",
          payment_status: "Payment Pending",
          verification_status: "NOT VERIFIED",
          // ⚠ MERITTO'S SPACE FORM of the client's "Follow-up". Space and
          // hyphen are equivalent to the normaliser, so this is the Follow-up
          // column and not the remainder.
          counsellor_status: "FOLLOW UP",
          registration_date: "20/09/2026",
        },
        {
          source_name: V2_SOLO,
          name: "Solo Farhan",
          email: "farhan@example.test",
          mobile: "9111100006",
          city: "Vadodara",
          state: "Gujarat",
          programs: "B.Sc",
          payment_status: "Payment Approved",
          verification_status: "NOT VERIFIED",
          // ⚠ THE PREFIX TRAP, END TO END. "Interested Lead" is a column of its
          // own; a `like 'Interested%'` match would put it under "Interested"
          // and the band would still add up, so nothing would say it was wrong.
          // SOLO's Interested column must read 0 because of this row.
          counsellor_status: "Interested Lead",
          registration_date: "25/09/2026",
        },
        // RETIRED — one lead, mapped to rep A, and the source switched off
        // below. It must appear in no figure anywhere.
        {
          source_name: V2_RETIRED,
          name: "Retired Gita",
          email: "gita@example.test",
          mobile: "9111100007",
          city: "Bhuj",
          state: "Gujarat",
          programs: "Retired Programme",
          payment_status: "Payment Approved",
          verification_status: "BOTH VERIFIED",
          counsellor_status: "Retired Status",
          registration_date: "01/09/2026",
        },
        // No source at all. Belongs to nobody, so it must be in NO rep's row
        // and in NO distinct-lead total — the report joins through the mapping
        // and a null source joins to nothing.
        {
          source_name: "",
          name: "Orphan Hari",
          email: "hari@example.test",
          mobile: "9111100008",
          payment_status: "Payment Approved",
          verification_status: "BOTH VERIFIED",
        },
      ],
      // SHARED is masked; SOLO is not. So "a masked row's contact is nulled"
      // and "an unmasked one's is not" are both askable of one drill-down.
      p_masked_sources: [V2_SHARED],
    });
    if (replaced.error) throw replaced.error;

    // ⚠ SHARED GOES TO BOTH REPS. This is the fixture's whole point: it is what
    // makes the headline smaller than the rep cards added up.
    const mapped = await admin.from("lead_source_reps").insert([
      { source_name: V2_SHARED, rep_id: repAId },
      { source_name: V2_SHARED, rep_id: repBId },
      { source_name: V2_SOLO, rep_id: repAId },
      { source_name: V2_RETIRED, rep_id: repAId },
    ]);
    if (mapped.error) throw mapped.error;

    // And retire the third. 0095 §A made this the whole meaning of Retire.
    const retired = await admin
      .from("lead_sources")
      .update({ is_active: false })
      .eq("name", V2_RETIRED);
    if (retired.error) throw retired.error;
  });

  afterAll(async () => {
    if (!configured) return;
    const sources = [V2_SHARED, V2_SOLO, V2_RETIRED];
    await service.from("leads").delete().in("source_name", sources);
    await service.from("leads").delete().is("source_name", null);
    await service.from("lead_source_reps").delete().in("source_name", sources);
    await service.from("lead_sources").delete().in("name", sources);

    for (const id of users) {
      await service.from("profiles").delete().eq("id", id);
      await service.auth.admin.deleteUser(id);
    }
  });

  /* ---------------------------------------------------------------- */
  /* The grid                                                          */
  /* ---------------------------------------------------------------- */

  it("gives an admin one row per (rep, source), retired sources excluded", async () => {
    const rows = ours(await grid(admin));

    expect(rows.map((r) => `${r.rep_id}/${r.source_name}`).sort()).toEqual(
      [
        `${repAId}/${V2_SHARED}`,
        `${repAId}/${V2_SOLO}`,
        `${repBId}/${V2_SHARED}`,
      ].sort(),
    );
    // The retired source is mapped to rep A and must still be absent: its leads
    // reach no rep, so counting it would promise leads nobody can open.
    expect(rows.some((r) => r.source_name === V2_RETIRED)).toBe(false);
  });

  it("gives both reps of a shared source the same figures", async () => {
    const rows = ours(await grid(admin)).filter(
      (r) => r.source_name === V2_SHARED,
    );
    expect(rows).toHaveLength(2);

    // ⚠ IDENTICAL, NOT SPLIT. The mapping means both reps work the source, so
    // both are credited with all four of its leads. Dividing them between reps
    // would be inventing an attribution the data does not carry.
    for (const row of rows) {
      expect(row.total).toBe(4);
      expect(row.approved).toBe(2);
      expect(row.pending).toBe(1);
    }
  });

  it("partitions the total across the five verification buckets", async () => {
    const rows = ours(await grid(admin));

    for (const row of rows) {
      const sum =
        row.mobile_verified +
        row.email_verified +
        row.both_verified +
        row.not_verified +
        row.verification_not_set;
      // ⚠ THE INVARIANT THE TILES REST ON. Total Verified is DERIVED as
      // mobile + email + both, so if the five stopped partitioning, the derived
      // figure and the row total would disagree with nothing to explain it.
      expect(sum).toBe(row.total);
    }

    const shared = rows.find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(shared).toBeDefined();
    if (!shared) return;
    expect(shared.both_verified).toBe(1);
    // Mixed case and padded — `upper(btrim(...))` is what makes this 1.
    expect(shared.mobile_verified).toBe(1);
    expect(shared.email_verified).toBe(1);
    expect(shared.not_verified).toBe(0);
    // ⚠ "PARTIALLY VERIFIED" — a value nobody named — lands HERE and nowhere
    // else. Written as a `not in` remainder for exactly this case.
    expect(shared.verification_not_set).toBe(1);
  });

  it("returns the dynamic groups as maps, keying a blank value `(not set)`", async () => {
    const rows = ours(await grid(admin));
    const shared = rows.find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(shared).toBeDefined();
    if (!shared) return;

    /*
     * ⚠ COUNSELLOR STATUS IS BUCKETED AND LEAD DISPOSITION IS NOT. Since 0105
     * the first map's keys are the five names `lead_counsellor_bucket()` emits
     * and a blank is INSIDE the remainder; the second is still one key per
     * distinct value with `(not set)` for a blank. Both are asserted here so
     * the asymmetry is deliberate rather than discovered.
     */
    expect(shared.counsellor_statuses).toEqual({
      // "INTERESTED", upper-cased in the file.
      Interested: 1,
      // "NOT INTERESTED" — its own column, never merged with the above.
      "Not Interested": 1,
      // ⚠ TWO ROWS REACH THIS ONE KEY BY DIFFERENT ROUTES: one carried the junk
      // value "Prospect 2027" and one carried no counsellor_status cell at all.
      // Both are "Other / Not Set", and no junk value has a column of its own.
      "Other / Not Set": 2,
    });
    expect(Object.keys(shared.counsellor_statuses)).not.toContain(
      "Prospect 2027",
    );

    // The map's values add up to the row's own total, always — it is a
    // partition of the same leads by a different column.
    const mapTotal = Object.values(shared.counsellor_statuses).reduce(
      (sum, n) => sum + n,
      0,
    );
    expect(mapTotal).toBe(shared.total);

    expect(shared.form_initiations).toEqual({
      "FORM INITIATED": 2,
      "(not set)": 2,
    });
  });

  /*
   * ⚠ THE FOUR KEPT BUCKETS ARE FOUR, AND "Interested" IS NOT A PREFIX. SOLO
   * carries one "FOLLOW UP" and one "Interested Lead". If the normaliser ever
   * matched a prefix, SOLO's Interested would read 1 or 2 and the band would
   * STILL add up to the total — the figures would reconcile and be wrong, which
   * is the one failure this grid is built not to have.
   */
  it("keeps Interested, Interested Lead and Follow-up as separate buckets", async () => {
    const solo = ours(await grid(admin)).find(
      (r) => r.source_name === V2_SOLO && r.rep_id === repAId,
    );
    expect(solo).toBeDefined();
    if (!solo) return;

    expect(solo.counsellor_statuses).toEqual({
      "Follow-up": 1,
      "Interested Lead": 1,
    });
    // Neither row reached "Interested", which is the assertion with teeth.
    expect(solo.counsellor_statuses.Interested).toBeUndefined();

    const mapTotal = Object.values(solo.counsellor_statuses).reduce(
      (sum, n) => sum + n,
      0,
    );
    expect(mapTotal).toBe(solo.total);
  });

  /*
   * ⚠ THE BAND RECONCILES EVERYWHERE THE SCREEN PRINTS A FIGURE. The five
   * buckets partition the leads because the fold's `else` claims everything the
   * four do not — so this holds per (rep, source), for a rep's All-sources row
   * and for the grand total, and it cannot be broken by a value nobody has seen
   * yet.
   */
  it("makes the five counsellor buckets partition every row of the grid", async () => {
    const BUCKETS = [
      "Interested",
      "Not Interested",
      "Follow-up",
      "Interested Lead",
      "Other / Not Set",
    ];
    const rows = await grid(admin);
    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      // Nothing outside the allowlist ever appears as a key, which is what lets
      // the UI render a FIXED five columns.
      for (const key of Object.keys(row.counsellor_statuses)) {
        expect(BUCKETS, `${row.source_name} key`).toContain(key);
      }
      const summed = BUCKETS.reduce(
        (total, key) => total + (row.counsellor_statuses[key] ?? 0),
        0,
      );
      expect(summed, `${row.source_name} reconciliation`).toBe(row.total);
    }
  });

  it("shows a mapped source with no leads as zero rather than dropping it", async () => {
    // The LEFT JOIN, which 0079 §2 argues for at length: "you have this source
    // and this import brought you nothing" is information a supervisor wants.
    const empty = `${tag} V2 Empty`;
    await service.from("lead_sources").insert({ name: empty });
    await service
      .from("lead_source_reps")
      .insert({ source_name: empty, rep_id: repAId });

    try {
      const row = (await grid(admin)).find((r) => r.source_name === empty);
      expect(row).toBeDefined();
      // ⚠ 0 AND NOT 1. A non-matching LEFT JOIN row carries nulls, which is why
      // every count is coalesced and the maps default to `{}` rather than null.
      expect(row?.total).toBe(0);
      expect(row?.counsellor_statuses).toEqual({});
      expect(row?.form_initiations).toEqual({});
    } finally {
      await service.from("lead_source_reps").delete().eq("source_name", empty);
      await service.from("lead_sources").delete().eq("name", empty);
    }
  });

  /* ---------------------------------------------------------------- */
  /* The summary                                                       */
  /* ---------------------------------------------------------------- */

  it("counts DISTINCT leads, so the headline is smaller than the rep cards", async () => {
    const rows = ours(await grid(admin));
    const cardSum = rows.reduce((sum, row) => sum + row.total, 0);
    const figures = await summary(admin);

    // The cards add up to 10: SHARED's four are counted under both reps, plus
    // SOLO's two. Six distinct leads of ours are in scope.
    expect(cardSum).toBe(10);

    /*
     * ⚠ THE WHOLE POINT OF THE FUNCTION. The headline is over DISTINCT leads,
     * so it is smaller than the cards and `multi_rep_leads` says by how many
     * leads. Asserted as a RELATION against the cards rather than as a bare
     * number, because the snapshot is global and another block's sources may be
     * in scope for this admin.
     */
    expect(figures.total_leads).toBeLessThan(cardSum);
    expect(figures.total_leads).toBeGreaterThanOrEqual(6);
    expect(figures.multi_rep_leads).toBeGreaterThanOrEqual(4);
  });

  it("counts both payment spellings, which leads_report() no longer does", async () => {
    /*
     * ⚠ 0095 §F's BEHAVIOUR, CARRIED FORWARD INTO v2 ON PURPOSE. §F made the
     * payment split `ilike any (array['Payment Approved', 'Approved'])` — the
     * client's own spelling first, the short form as insurance against Meritto
     * shortening the label into a silent under-count.
     *
     * ⚠ AND `leads_report()` LOST IT. Migration 0098 rewrote that function's
     * whole body from 0082's text rather than from 0095's, so the short forms
     * went with it, and 0098 §4h then ASSERTS the single-literal form — which
     * is why nothing caught the revert. The "§F leads_report counts both
     * payment spellings" block above fails on `client/main` for that reason and
     * is the evidence; it is NOT fixed on this branch, because the old function
     * is frozen until the v2 screen replaces it.
     *
     * What this test pins is that v2 does not inherit the regression, so the
     * behaviour §F asked for is the behaviour that survives the changeover.
     */
    const shortened = await service
      .from("leads")
      .update({ payment_status: "Approved" })
      .eq("source_name", V2_SOLO)
      .eq("name", "Solo Esha");
    expect(shortened.error).toBeNull();

    try {
      const row = ours(await grid(admin, { p_sources: [V2_SOLO] })).find(
        (r) => r.rep_id === repAId,
      );
      expect(row).toBeDefined();
      if (!row) return;
      // Solo Farhan's "Payment Approved" and Solo Esha's bare "Approved".
      expect(row.approved).toBe(2);
      expect(row.pending).toBe(0);
      // ⚠ AND THE REMAINDER IS STILL REAL. A wildcard "fix" would have made
      // this pass too — and would also have counted "Payment Not Approved" as
      // approved, which is why the predicate is bare literals in an array.
      expect(row.total - row.approved - row.pending).toBe(0);

      // The drill-down agrees, so the bucket's predicate moved with the count.
      const rows = await drill(admin, {
        p_rep: repAId,
        p_source: V2_SOLO,
        p_field: "payment_approved",
        p_limit: 100,
      });
      expect(rows).toHaveLength(2);
    } finally {
      await service
        .from("leads")
        .update({ payment_status: "Payment Pending" })
        .eq("source_name", V2_SOLO)
        .eq("name", "Solo Esha");
    }
  });

  it("does not count a negated spelling as its positive", async () => {
    /*
     * ⚠ THE ONE-CHARACTER "FIX" THIS PREDICATE EXISTS TO REFUSE. `ilike
     * '%Approved%'` would match "Payment Not Approved" and report the exact
     * opposite of the truth, and 85% of a real export can sit in a negated
     * value — 0098's own header makes the same argument about `%VERIFIED%`
     * matching `NOT VERIFIED`.
     */
    const negated = await service
      .from("leads")
      .update({ payment_status: "Payment Not Approved" })
      .eq("source_name", V2_SOLO)
      .eq("name", "Solo Farhan");
    expect(negated.error).toBeNull();

    try {
      const row = ours(await grid(admin, { p_sources: [V2_SOLO] })).find(
        (r) => r.rep_id === repAId,
      );
      expect(row).toBeDefined();
      if (!row) return;
      expect(row.approved).toBe(0);
      // It is in `total` and in NEITHER split, which is what makes the screen's
      // derived "Other" remainder a real figure rather than a rounding gap.
      expect(row.total).toBe(2);
      expect(row.total - row.approved - row.pending).toBe(1);
    } finally {
      await service
        .from("leads")
        .update({ payment_status: "Payment Approved" })
        .eq("source_name", V2_SOLO)
        .eq("name", "Solo Farhan");
    }
  });

  it("partitions the headline across the five verification buckets too", async () => {
    const figures = await summary(admin);
    const sum =
      figures.mobile_verified +
      figures.email_verified +
      figures.both_verified +
      figures.not_verified +
      figures.verification_not_set;
    expect(sum).toBe(figures.total_leads);
  });

  it("says Admissions are Data Not Available until the column carries something", async () => {
    // Nothing in the fixture has an admission_status, which is the state of the
    // client's real 14-column export.
    const before = await summary(admin, { p_sources: [V2_SOLO] });
    expect(before.admission).toBe(0);
    // ⚠ THE FLAG, NOT THE COUNT. A zero count and an absent column are
    // indistinguishable on a tile, which is why the screen reads this instead.
    expect(before.admission_available).toBe(false);

    const marked = await service
      .from("leads")
      .update({ admission_status: "Admitted" })
      .eq("source_name", V2_SOLO)
      .eq("name", "Solo Esha");
    expect(marked.error).toBeNull();

    try {
      const after = await summary(admin, { p_sources: [V2_SOLO] });
      // ⚠ AND IT TURNS ON ITS OWN, with no code change anywhere. The day the
      // client's export grows an Admission Status column, the tile becomes a
      // figure.
      expect(after.admission_available).toBe(true);
      expect(after.admission).toBe(1);
    } finally {
      await service
        .from("leads")
        .update({ admission_status: null })
        .eq("source_name", V2_SOLO)
        .eq("name", "Solo Esha");
    }
  });

  it("builds filter options over the UNFILTERED rows, so a picker never collapses", async () => {
    const narrowed = await summary(admin, { p_sources: [V2_SOLO] });

    // The figures ARE narrowed…
    expect(narrowed.total_leads).toBe(2);

    /*
     * ⚠ …AND THE OPTIONS ARE NOT. This is the one place the caller's filters
     * are deliberately ignored. Options computed over the filtered rows
     * collapse to the value already chosen, so a reader who picks one source
     * could never pick a second — the picker would offer exactly what is in it.
     */
    expect(narrowed.filter_options.source).toContain(V2_SOLO);
    expect(narrowed.filter_options.source).toContain(V2_SHARED);
    // MBA appears only on SHARED, which the filter excluded.
    expect(narrowed.filter_options.program).toContain("MBA");
    /*
     * ⚠ THE PICKER STILL OFFERS RAW VALUES, ALLOWLIST OR NO ALLOWLIST. 0105
     * decides which values get a COLUMN, never which values exist — so the junk
     * the band folds away is still something a reader can filter the whole
     * report to. The spellings here are the file's own, not the buckets'.
     */
    expect(narrowed.filter_options.counsellorStatus).toContain("NOT INTERESTED");
    expect(narrowed.filter_options.counsellorStatus).toContain("Prospect 2027");
    expect(narrowed.filter_options.counsellorStatus).not.toContain(
      "Other / Not Set",
    );

    // A retired source is in neither the figures nor the options: it reaches
    // nobody, so offering it would be offering an always-empty report.
    expect(narrowed.filter_options.source).not.toContain(V2_RETIRED);
    expect(narrowed.filter_options.program).not.toContain("Retired Programme");

    // Every key the UI reads is present, even when empty — an absent key is a
    // crash in a component and an empty array is merely an empty picker.
    expect(Object.keys(narrowed.filter_options).sort()).toEqual([
      "city",
      "counsellorName",
      "counsellorStatus",
      "formInitiated",
      "payment",
      "program",
      "source",
      "state",
      "verification",
    ]);
  });

  /* ---------------------------------------------------------------- */
  /* Scoping, in three roles                                           */
  /* ---------------------------------------------------------------- */

  it("scopes a team lead to their own reps, on both reads", async () => {
    const before = ours(await grid(lead));
    expect(before).toHaveLength(0);
    expect((await summary(lead)).total_leads).toBe(0);

    const assigned = await service
      .from("profiles")
      .update({ team_lead_id: leadId })
      .eq("id", repAId);
    expect(assigned.error).toBeNull();

    try {
      const rows = ours(await grid(lead));
      // Rep A's two live mappings, and not rep B's row on the shared source.
      expect(rows.map((r) => r.source_name).sort()).toEqual([
        V2_SHARED,
        V2_SOLO,
      ]);
      expect(rows.every((r) => r.rep_id === repAId)).toBe(true);
      expect(rows.some((r) => r.rep_id === repBId)).toBe(false);

      /*
       * ⚠ AND THE HEADLINE NARROWS WITH IT. Only rep A is theirs, so from where
       * this reader stands SHARED is worked by ONE supervised rep: the cards
       * and the headline agree and `multi_rep_leads` is 0. The figure is about
       * the READER's scope, not about the mapping in the abstract — which is
       * the subtlety a `count(*)` would erase.
       */
      const figures = await summary(lead);
      expect(figures.total_leads).toBe(6);
      expect(figures.reps).toBe(1);
      expect(figures.sources).toBe(2);
      expect(figures.multi_rep_leads).toBe(0);
    } finally {
      await service
        .from("profiles")
        .update({ team_lead_id: null })
        .eq("id", repAId);
    }
  });

  it("refuses a rep at all three functions", async () => {
    // The grid and the summary answer EMPTY — `not is_rep()` is in the WHERE,
    // so there is nothing to raise about.
    expect(ours(await grid(repA))).toHaveLength(0);
    expect((await summary(repA)).total_leads).toBe(0);

    // ⚠ THE DRILL-DOWN RAISES INSTEAD, and that is the right difference: a
    // panel that opened empty would read as "this cell has no leads", which is
    // a lie about a cell a rep should never have been able to click.
    const attempt = await repA.rpc("lead_rows", { p_source: V2_SOLO });
    expect(attempt.error).not.toBeNull();
  });

  it("refuses a drill-down into a rep the caller does not supervise", async () => {
    // The team lead supervises nobody at this point, so rep A is not theirs.
    const attempt = await lead.rpc("lead_rows", {
      p_rep: repAId,
      p_source: V2_SOLO,
    });
    // ⚠ RAISED, NOT NARROWED. `scope` would return nothing anyway; the raise is
    // what stops the function's correctness depending on a CTE nobody reads.
    expect(attempt.error).not.toBeNull();

    // An admin supervises everybody, so the same call succeeds for them.
    const allowed = await admin.rpc("lead_rows", {
      p_rep: repAId,
      p_source: V2_SOLO,
    });
    expect(allowed.error).toBeNull();
  });

  it("refuses an unauthenticated caller at all three", async () => {
    const stranger = createClient(url!, anon!, {
      auth: { persistSession: false },
    });
    expect((await stranger.rpc("leads_report_v2")).error).not.toBeNull();
    expect((await stranger.rpc("leads_report_summary")).error).not.toBeNull();
    expect((await stranger.rpc("lead_rows")).error).not.toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* The drill-down                                                    */
  /* ---------------------------------------------------------------- */

  it("lists exactly the leads behind a clicked Total, and says how many there are", async () => {
    const row = ours(await grid(admin)).find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(row).toBeDefined();
    if (!row) return;

    const rows = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 100,
    });
    expect(rows).toHaveLength(row.total);
    // ⚠ THE CHECK THE PANEL ITSELF MAKES. `total_count` is a window over the
    // whole matched set, so it must equal the figure that was clicked even when
    // the page is shorter than the set.
    expect(rows.every((r) => Number(r.total_count) === row.total)).toBe(true);
  });

  it("agrees with every fixed bucket it can be opened from", async () => {
    const row = ours(await grid(admin)).find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(row).toBeDefined();
    if (!row) return;

    /*
     * ⚠ ONE ENTRY PER CLICKABLE FIGURE, AND THE EXPECTED NUMBER IS READ OFF THE
     * GRID ROW RATHER THAN WRITTEN DOWN. That is what makes this a test of
     * AGREEMENT rather than two independent transcriptions of the fixture: if a
     * predicate drifts in either function the two stop matching and this fails,
     * whichever one moved.
     *
     * `payment_other` is the screen's derived remainder, so its expectation is
     * the same arithmetic the shaping layer does.
     */
    const buckets: [string, number][] = [
      ["payment_approved", row.approved],
      ["payment_pending", row.pending],
      ["payment_other", row.total - row.approved - row.pending],
      ["verified_mobile", row.mobile_verified],
      ["verified_email", row.email_verified],
      ["verified_both", row.both_verified],
      ["verified_not", row.not_verified],
      ["verification_not_set", row.verification_not_set],
    ];

    for (const [field, expected] of buckets) {
      const rows = await drill(admin, {
        p_rep: repAId,
        p_source: V2_SHARED,
        p_field: field,
        p_limit: 100,
      });
      expect(rows.length, `${field} row count`).toBe(expected);
      if (expected > 0) {
        expect(Number(rows[0].total_count), `${field} total_count`).toBe(
          expected,
        );
      }
    }
  });

  it("opens a counsellor column by its BUCKET NAME, remainder included", async () => {
    const row = ours(await grid(admin)).find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(row).toBeDefined();
    if (!row) return;

    const named = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "counsellor_status",
      p_value: "Not Interested",
      p_limit: 100,
    });
    expect(named).toHaveLength(row.counsellor_statuses["Not Interested"]);
    // The lead whose cell says "NOT INTERESTED" — the panel resolves through
    // the same fold the count did, so the two cannot disagree.
    expect(named.map((r) => r.name)).toEqual(["Shared Binod"]);

    /*
     * ⚠ "Other / Not Set" OPENS EVERY NON-ALLOWLISTED AND BLANK LEAD, which is
     * the requirement in one assertion. Chandni carries the junk value and Dev
     * carries no cell at all; both are behind this one column, and the panel's
     * length is the figure that was clicked.
     */
    const remainder = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "counsellor_status",
      p_value: "Other / Not Set",
      p_limit: 100,
    });
    expect(remainder).toHaveLength(row.counsellor_statuses["Other / Not Set"]);
    expect(remainder.map((r) => r.name).sort()).toEqual(
      ["Shared Chandni", "Shared Dev"].sort(),
    );
    expect(Number(remainder[0].total_count)).toBe(
      row.counsellor_statuses["Other / Not Set"],
    );

    /*
     * ⚠ AND A RAW SPELLING IS NOT A DOOR. The grid returns bucket names, so a
     * click can only ever carry one; sending the FILE's own value must find
     * nothing rather than quietly opening a panel the grid has no column for.
     */
    const byRaw = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "counsellor_status",
      p_value: "Prospect 2027",
      p_limit: 100,
    });
    expect(byRaw).toHaveLength(0);

    /*
     * ⚠ THE NULL FLAG IS NOT THE COUNSELLOR BAND'S DOOR ANY MORE. A blank is
     * inside the remainder, so there is no blank column left to open on the
     * predicate — and 0105 deliberately stopped consulting the flag on this
     * branch rather than leaving a second, narrower way in. It is still the
     * door for `form_initiated`, which the next test uses.
     */
    const byFlag = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "counsellor_status",
      p_value_null: true,
      p_limit: 100,
    });
    expect(byFlag).toHaveLength(0);
  });

  it("still opens the Lead Disposition blank column on the flag", async () => {
    // ⚠ UNCHANGED BY 0105, AND THAT IS THE POINT. The client asked for the
    // counsellor band and only the counsellor band; `form_initiated` keeps its
    // `(not set)` sentinel, so that column still opens on the PREDICATE and the
    // sentinel is still not a value anything matches.
    const row = ours(await grid(admin)).find(
      (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
    );
    expect(row).toBeDefined();
    if (!row) return;

    const bySentinel = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "form_initiated",
      p_value: "(not set)",
      p_limit: 100,
    });
    expect(bySentinel).toHaveLength(0);

    const byFlag = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "form_initiated",
      p_value_null: true,
      p_limit: 100,
    });
    expect(byFlag).toHaveLength(row.form_initiations["(not set)"]);
  });

  it("matches nothing when a dynamic click carries neither a value nor the flag", async () => {
    // A malformed click is honestly answered with an empty panel. Falling
    // through to the unfiltered set would list every lead under a narrow
    // heading, which is the one failure the drill-down exists to avoid.
    const rows = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "counsellor_status",
      p_limit: 100,
    });
    expect(rows).toHaveLength(0);
  });

  it("raises on a field it does not know, rather than returning everything", async () => {
    const attempt = await admin.rpc("lead_rows", {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_field: "admission_status",
    });
    expect(attempt.error).not.toBeNull();
    expect(attempt.error?.message).toContain("Unknown report field");
  });

  it("pages on the server, in a stable order, with no row repeated or skipped", async () => {
    const all = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 100,
    });
    expect(all.length).toBeGreaterThan(2);

    const pageOne = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 2,
      p_offset: 0,
    });
    const pageTwo = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 2,
      p_offset: 2,
    });

    expect(pageOne).toHaveLength(2);
    // ⚠ EVERY PAGE CARRIES THE SIZE OF THE WHOLE SET, not of the page. That is
    // what lets the panel show "page 1 of N" without a second query.
    expect(Number(pageOne[0].total_count)).toBe(all.length);
    expect(Number(pageTwo[0].total_count)).toBe(all.length);

    // The two windows are disjoint and in the same order the whole set is —
    // `order by name nulls last, id` is a TOTAL order, which is what makes a
    // paged read safe at all.
    expect([...pageOne, ...pageTwo].map((r) => r.id)).toEqual(
      all.slice(0, 4).map((r) => r.id),
    );
  });

  it("clamps a forged page size instead of honouring it", async () => {
    // A `p_limit` of 100,000 is a memory request wearing a page size.
    const rows = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 100_000,
    });
    expect(rows.length).toBeLessThanOrEqual(200);

    // And zero does not produce an empty page that reads as "no leads".
    const floored = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 0,
    });
    expect(floored).toHaveLength(1);
  });

  /* ---------------------------------------------------------------- */
  /* The mask                                                          */
  /* ---------------------------------------------------------------- */

  it("nulls the contact pair for a masked row, and keeps it for an unmasked one", async () => {
    const masked = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 100,
    });
    expect(masked.length).toBeGreaterThan(0);
    // SHARED was masked for this upload. The flag travels with the row so the
    // panel can SAY so rather than render a gap.
    expect(masked.every((r) => r.masked)).toBe(true);
    expect(masked.every((r) => r.email === null && r.mobile === null)).toBe(
      true,
    );

    const plain = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SOLO,
      p_limit: 100,
    });
    expect(plain.every((r) => !r.masked)).toBe(true);
    // An admin reading an unmasked source DOES get the contact detail — that is
    // the whole difference masking makes.
    expect(plain.some((r) => r.email !== null && r.mobile !== null)).toBe(true);
  });

  it("gives a team lead the rows and never a phone number", async () => {
    const assigned = await service
      .from("profiles")
      .update({ team_lead_id: leadId })
      .eq("id", repAId);
    expect(assigned.error).toBeNull();

    try {
      const rows = await drill(lead, {
        p_rep: repAId,
        // SOLO is the UNMASKED source, so `l.masked` cannot be what hides this.
        p_source: V2_SOLO,
        p_limit: 100,
      });

      /*
       * ⚠ 0079's STANDING GUARANTEE, HELD THROUGH THE DRILL-DOWN. CLAUDE.md:
       * "see WHO works a source, see FIGURES only for the people you supervise,
       * see a phone number NEVER". The rows are theirs to read — the names, the
       * cities, every stage field — and the two contact columns are not.
       *
       * This is the one assertion in the block that encodes a POLICY rather
       * than arithmetic, and it is the one to change if the client decides a
       * supervisor should see contact detail: `v_admin` in `lead_rows()` is the
       * single expression that does it.
       */
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.email === null)).toBe(true);
      expect(rows.every((r) => r.mobile === null)).toBe(true);
      // …and they are NOT masked rows. The nulls are about the READER.
      expect(rows.every((r) => !r.masked)).toBe(true);
      expect(rows.every((r) => (r.name ?? "") !== "")).toBe(true);
    } finally {
      await service
        .from("profiles")
        .update({ team_lead_id: null })
        .eq("id", repAId);
    }
  });

  it("searches the MASKED contact pair, so a hidden value cannot be confirmed", async () => {
    // The unmasked source: an admin can find a lead by its mobile.
    const found = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SOLO,
      p_q: "9111100005",
      p_limit: 100,
    });
    expect(found.map((r) => r.name)).toEqual(["Solo Esha"]);

    /*
     * ⚠ AND THE MASKED ONE CANNOT BE. Searching `l.email` directly would make a
     * masked row findable BY the value it is hiding — type the number, get the
     * lead, read the name beside the blank. That is a disclosure oracle wearing
     * a search box, so the predicate repeats the same `case` expression.
     */
    const hidden = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_q: "9111100001",
      p_limit: 100,
    });
    expect(hidden).toHaveLength(0);

    // The name still finds it, because a name is masked by nothing.
    const byName = await drill(admin, {
      p_rep: repAId,
      p_source: V2_SHARED,
      p_q: "Asha",
      p_limit: 100,
    });
    expect(byName.map((r) => r.name)).toEqual(["Shared Asha"]);
  });

  /* ---------------------------------------------------------------- */
  /* The registration-date range                                       */
  /* ---------------------------------------------------------------- */

  it("reads a day-first date and excludes a cell it cannot read", async () => {
    const rows = ours(
      await grid(admin, {
        p_sources: [V2_SHARED],
        p_from: "2026-09-01",
        p_to: "2026-09-30",
      }),
    ).filter((r) => r.rep_id === repAId);

    expect(rows).toHaveLength(1);
    /*
     * Of SHARED's four: 05/09 and 15/09 are in September, 01/10 is not, and
     * `#N/A` cannot be read at all. So two.
     *
     * ⚠ THE `#N/A` ROW IS EXCLUDED RATHER THAN KEPT, and that is a real,
     * visible effect on a filtered total — which is why the screen prints how
     * many rows a range dropped for being unreadable. The alternative, keeping
     * them, would put a lead with no date in every month at once.
     */
    expect(rows[0].total).toBe(2);
    expect(rows[0].approved).toBe(1);
    expect(rows[0].pending).toBe(1);
  });

  it("reads 05/09/2026 as September and refuses an impossible date", async () => {
    // The parser itself, at the boundary the day-first rule lives on. A
    // month-first reading would make this 9 May.
    const { data, error } = await admin.rpc("lead_registration_date", {
      p_raw: "05/09/2026",
    });
    expect(error).toBeNull();
    expect(data).toBe("2026-09-05");

    // ⚠ REFUSED, NOT ROLLED. `to_date()` would answer 2026-03-03 here.
    const impossible = await admin.rpc("lead_registration_date", {
      p_raw: "31/02/2026",
    });
    expect(impossible.error).toBeNull();
    expect(impossible.data).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* Filters, threaded through both reads and the drill-down           */
  /* ---------------------------------------------------------------- */

  it("applies the same filters to the grid, the summary and the drill-down", async () => {
    const filters = { p_sources: [V2_SHARED], p_programs: ["MBA"] };

    const row = ours(await grid(admin, filters)).find(
      (r) => r.rep_id === repAId,
    );
    expect(row).toBeDefined();
    if (!row) return;
    expect(row.total).toBe(2);

    const figures = await summary(admin, filters);
    // Two distinct leads, counted once even though two reps work the source.
    expect(figures.total_leads).toBe(2);
    expect(figures.multi_rep_leads).toBe(2);

    /*
     * ⚠ AND THE PANEL AGREES WITH THE CELL IT WAS OPENED FROM. A drill-down
     * that ignored the report's filters would list all four of SHARED's leads
     * under a figure of 2 — the panel would then print its own disagreement,
     * which is better than silence and still a bug.
     */
    const rows = await drill(admin, {
      ...filters,
      p_rep: repAId,
      p_source: V2_SHARED,
      p_limit: 100,
    });
    expect(rows).toHaveLength(row.total);
    expect(Number(rows[0].total_count)).toBe(row.total);
  });

  it("treats an empty filter array as no filter rather than as match-nothing", async () => {
    // `x = any('{}')` is false, so an empty array left to mean itself would
    // blank the report — the same trap 0094's `p_reps` documents.
    const unfiltered = ours(await grid(admin));
    const empty = ours(
      await grid(admin, { p_sources: [], p_programs: [], p_cities: [] }),
    );
    expect(empty).toHaveLength(unfiltered.length);
    expect(empty.reduce((s, r) => s + r.total, 0)).toBe(
      unfiltered.reduce((s, r) => s + r.total, 0),
    );
  });

  /* ---------------------------------------------------------------- */
  /* The shape, as the data layer will read it                         */
  /* ---------------------------------------------------------------- */

  it("returns exactly the columns 0099 wrote, and no contact column in the counts", async () => {
    const row = (await grid(admin))[0] as unknown as Record<string, unknown>;
    expect(row).toBeDefined();
    /*
     * ⚠ THE NEGATIVE HALF IS THE POINT, as it is in 0079 §3b. A team lead is
     * handed every row of this grid with no filtering above it, because there
     * is nothing in the shape to filter. An `email` here would be a leak with
     * no screen, action or policy anywhere in the way.
     */
    expect(Object.keys(row).sort()).toEqual([
      "approved",
      "both_verified",
      "counsellor_statuses",
      "email_verified",
      "form_initiations",
      "mobile_verified",
      "not_verified",
      "pending",
      "rep_id",
      "rep_name",
      "source_name",
      "total",
      "verification_not_set",
    ]);

    const tiles = (await summary(admin)) as unknown as Record<string, unknown>;
    expect(Object.keys(tiles).sort()).toEqual([
      "admission",
      "admission_available",
      "approved",
      "both_verified",
      "email_verified",
      "filter_options",
      "mobile_verified",
      "multi_rep_leads",
      "not_verified",
      "pending",
      "reps",
      "sources",
      "total_leads",
      "verification_not_set",
    ]);
  });


  /* ---------------------------------------------------------------- */
  /* Pass 3 — the drill-down's data layer and its download              */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE REAL BUILDERS AGAINST THE REAL RPC. `leadDrillArgs()` is unit-tested
   * for the arguments it produces and `buildLeadsDetailSheet()` for the cells it
   * writes; neither proves that the arguments a clicked cell produces actually
   * reach the right rows, which is the one thing the whole feature rests on.
   * These drive the screen's own functions through an authenticated session.
   *
   * `getAllLeadRows` and `buildLeadsDetailExport` both TAKE a client — they
   * create none of their own, which is the route's job — so handing them one of
   * this suite's sessions exercises the real RPC, the real paging and the real
   * .xlsx writer end to end.
   */
  describe("the drill-down behind a clicked figure", () => {
    it("reaches the same rows the grid counted, through the screen's own builder", async () => {
      const row = ours(await grid(admin)).find(
        (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
      );
      expect(row).toBeDefined();
      if (!row) return;

      const result = await getLeadRows(
        admin,
        {
          title: "",
          rep: repAId,
          source: V2_SHARED,
          field: null,
          value: null,
          valueNull: false,
          expected: row.total,
        },
        {},
        { limit: 100, offset: 0 },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // ⚠ THE CHECK THE PANEL ITSELF MAKES, through the same code path.
      expect(result.page.total).toBe(row.total);
      expect(result.page.rows).toHaveLength(row.total);
    });

    it("opens a counsellor column on its bucket name, through the module", async () => {
      const row = ours(await grid(admin)).find(
        (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
      );
      expect(row).toBeDefined();
      if (!row) return;

      const scope = (over: Partial<LeadDrillScope>): LeadDrillScope => ({
        title: "",
        rep: repAId,
        source: V2_SHARED,
        field: "counsellor_status",
        value: null,
        valueNull: false,
        expected: 0,
        ...over,
      });

      const named = await getLeadRows(
        admin,
        scope({ value: "Not Interested" }),
        {},
        { limit: 100, offset: 0 },
      );
      expect(named.ok && named.page.total).toBe(
        row.counsellor_statuses["Not Interested"],
      );

      /*
       * ⚠ THE REMAINDER OPENS THROUGH THE SAME PATH AS ANY OTHER COLUMN, which
       * is the whole simplification 0105 buys: `counsellorColumnsFrom()` gives
       * every bucket a `rawValue` and no `isNotSet`, so `scopeFor()` in the
       * table sends a value and never the flag. This is the assertion that
       * would fail if the panel went back to sending the flag for the blanks.
       */
      const remainder = await getLeadRows(
        admin,
        scope({ value: "Other / Not Set" }),
        {},
        { limit: 100, offset: 0 },
      );
      expect(remainder.ok && remainder.page.total).toBe(
        row.counsellor_statuses["Other / Not Set"],
      );

      /*
       * ⚠ AND A RAW FILE SPELLING FINDS NOTHING. The grid emits bucket names,
       * so that is the only thing a click can carry; this would fail if the
       * panel ever sent the lead's own `counsellor_status` instead.
       */
      const byRaw = await getLeadRows(
        admin,
        scope({ value: "Prospect 2027" }),
        {},
        { limit: 100, offset: 0 },
      );
      expect(byRaw.ok && byRaw.page.total).toBe(0);

      // The flag is `form_initiated`'s door now and not this band's.
      const byFlag = await getLeadRows(
        admin,
        scope({ valueNull: true }),
        {},
        { limit: 100, offset: 0 },
      );
      expect(byFlag.ok && byFlag.page.total).toBe(0);
    });

    it("pages on the server, carrying the whole total on every page", async () => {
      const first = await getLeadRows(
        admin,
        {
          title: "",
          rep: repAId,
          source: V2_SHARED,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
        { limit: 2, offset: 0 },
      );
      const second = await getLeadRows(
        admin,
        {
          title: "",
          rep: repAId,
          source: V2_SHARED,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
        { limit: 2, offset: 2 },
      );

      expect(first.ok && first.page.rows).toHaveLength(2);
      // The size of the SET, not of the page — which is what lets the panel
      // show "page 1 of N" without a second query.
      expect(first.ok && first.page.total).toBe(4);
      expect(second.ok && second.page.total).toBe(4);
      // Disjoint windows, because the RPC's order is TOTAL.
      const ids = [
        ...(first.ok ? first.page.rows : []),
        ...(second.ok ? second.page.rows : []),
      ].map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("assembles a whole scope for the download, across pages", async () => {
      const all = await getAllLeadRows(
        admin,
        {
          title: "",
          rep: repAId,
          source: null,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
      );
      expect(all.ok).toBe(true);
      if (!all.ok) return;
      // Rep A's six leads: SHARED's four and SOLO's two. `source: null` is
      // "every source of this rep", not "no source filter".
      expect(all.rows).toHaveLength(6);
      expect(all.total).toBe(6);
      expect(all.truncated).toBe(false);
    });

    /*
     * ⚠ THE DOWNLOAD CARRIES NO CONTACT DETAIL FOR A TEAM LEAD, and that is the
     * assertion worth having in SQL's own company rather than only as a string
     * check on a builder. A spreadsheet is the one artefact that outlives the
     * session and gets forwarded, so the rule CLAUDE.md states — a supervisor
     * sees figures, never a phone number — has to hold here or it holds
     * nowhere.
     */
    it("writes a real .xlsx whose contact columns a team lead cannot read", async () => {
      const assigned = await service
        .from("profiles")
        .update({ team_lead_id: leadId })
        .eq("id", repAId);
      expect(assigned.error).toBeNull();

      try {
        const built = await buildLeadsDetailExport(
          lead,
          {
            title: "",
            rep: repAId,
            // The UNMASKED source, so `leads.masked` cannot be what hides this.
            source: V2_SOLO,
            field: null,
            value: null,
            valueNull: false,
            expected: 0,
          },
          {},
          V2_SOLO,
        );

        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(built.filename).toMatch(/\.xlsx$/);

        // A real workbook, opened rather than trusted.
        const sheet = strFromU8(
          unzipSync(built.bytes)["xl/worksheets/sheet1.xml"],
        );
        const shared = strFromU8(unzipSync(built.bytes)["xl/sharedStrings.xml"]);
        const text = `${sheet}${shared}`;

        // The rows are theirs to read…
        expect(text).toContain("Solo Esha");
        expect(text).toContain("Vadodara");
        // …and the contact pair is not, in either column.
        expect(text).not.toContain("esha@example.test");
        expect(text).not.toContain("9111100005");
        // ⚠ "Withheld" RATHER THAN A BLANK CELL. A blank would read as "this
        // lead has no number", which is a different claim about the data.
        expect(text).toContain("Withheld");
      } finally {
        await service
          .from("profiles")
          .update({ team_lead_id: null })
          .eq("id", repAId);
      }
    });

    it("gives an admin the contact detail of an unmasked source in the same file", async () => {
      const built = await buildLeadsDetailExport(
        admin,
        {
          title: "",
          rep: repAId,
          source: V2_SOLO,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
        V2_SOLO,
      );
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const bytes = unzipSync(built.bytes);
      const text = `${strFromU8(bytes["xl/worksheets/sheet1.xml"])}${strFromU8(
        bytes["xl/sharedStrings.xml"],
      )}`;
      // The whole difference the mask makes, from the other side.
      expect(text).toContain("esha@example.test");
      expect(text).toContain("9111100005");
    });

    it("masks the contact pair for an admin too when the SOURCE was masked", async () => {
      const built = await buildLeadsDetailExport(
        admin,
        {
          title: "",
          rep: repAId,
          source: V2_SHARED,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
        V2_SHARED,
      );
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const bytes = unzipSync(built.bytes);
      const text = `${strFromU8(bytes["xl/worksheets/sheet1.xml"])}${strFromU8(
        bytes["xl/sharedStrings.xml"],
      )}`;
      expect(text).toContain("Shared Asha");
      expect(text).not.toContain("asha@example.test");
      expect(text).toContain("Withheld");
    });

    it("refuses a rep the whole drill-down, download included", async () => {
      const result = await getLeadRows(
        repA,
        {
          title: "",
          rep: null,
          source: V2_SOLO,
          field: null,
          value: null,
          valueNull: false,
          expected: 0,
        },
        {},
        { limit: 10, offset: 0 },
      );
      // The data layer turns the raise into a sentence rather than throwing —
      // but it is a FAILURE, not an empty list, which is the distinction that
      // keeps "a rep cannot open this" from reading as "this cell is empty".
      expect(result.ok).toBe(false);
    });
  });


  /* ---------------------------------------------------------------- */
  /* Pass 5 — the grid download                                        */
  /* ---------------------------------------------------------------- */

  describe("the grid export", () => {
    /*
     * ⚠ THE REAL BUILDER THROUGH A REAL SESSION. The sheet's SHAPE is
     * unit-tested against a hand-built model; what that cannot reach is
     * whether the builder, handed the same filters the screen uses, reads the
     * same rows. `buildLeadsReportExport` takes a client and creates none of
     * its own, so this is the route's whole path minus the HTTP.
     */
    it("writes a workbook of the same figures the grid shows", async () => {
      const rows = ours(await grid(admin));
      const shared = rows.find(
        (r) => r.source_name === V2_SHARED && r.rep_id === repAId,
      );
      expect(shared).toBeDefined();
      if (!shared) return;

      const built = await buildLeadsReportExport(admin, {}, [], []);
      expect(built.ok).toBe(true);
      if (!built.ok) return;
      expect(built.filename).toMatch(/^leads-report_\d{4}-\d{2}-\d{2}\.xlsx$/);

      const bytes = unzipSync(built.bytes);
      const text = `${strFromU8(bytes["xl/worksheets/sheet1.xml"])}${strFromU8(
        bytes["xl/sharedStrings.xml"],
      )}`;

      // The bands, the sources and both total rows are all in it.
      expect(text).toContain("Application Status");
      expect(text).toContain("Verification");
      expect(text).toContain(V2_SHARED);
      expect(text).toContain("All leads (distinct)");
      expect(text).toContain("Sum of rep cards");

      /*
       * ⚠ AND NO CONTACT DETAIL, WHICH IS A PROPERTY OF THE SHAPE RATHER THAN
       * OF THIS BUILDER. The sheet is built from leads_report_v2() and
       * leads_report_summary(), which return identifiers, integers and count
       * maps — there is nothing in the payload to leak. Asserted anyway,
       * because it is the one thing a future "while we are in here" change to
       * either RPC would quietly break, and this file is where it would show.
       */
      expect(text).not.toContain("asha@example.test");
      expect(text).not.toContain("9111100001");
      expect(text).not.toContain("Shared Asha");
    });

    it("narrows with the same filters the screen does, and says so in the sheet", async () => {
      const filters = leadsReportRpcArgs({
        ...emptyLeadsReportFilters(),
        source: [V2_SHARED],
        program: ["MBA"],
      });

      const built = await buildLeadsReportExport(admin, filters, [], [
        "source “" + V2_SHARED + "”",
      ]);
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const bytes = unzipSync(built.bytes);
      const text = `${strFromU8(bytes["xl/worksheets/sheet1.xml"])}${strFromU8(
        bytes["xl/sharedStrings.xml"],
      )}`;

      // ⚠ A FILTERED FILE SAYS SO. There is no filter bar inside a
      // spreadsheet, so a narrowed export is otherwise indistinguishable from
      // one of the whole snapshot.
      expect(text).toContain("Filtered by");
      expect(text).toContain(V2_SHARED);
      // SOLO was filtered out by the Source choice.
      expect(text).not.toContain(V2_SOLO);
    });

    it("gives a team lead their own reps and nobody else's", async () => {
      const assigned = await service
        .from("profiles")
        .update({ team_lead_id: leadId })
        .eq("id", repAId);
      expect(assigned.error).toBeNull();

      try {
        const built = await buildLeadsReportExport(lead, {}, [], []);
        expect(built.ok).toBe(true);
        if (!built.ok) return;

        const bytes = unzipSync(built.bytes);
        const text = `${strFromU8(bytes["xl/worksheets/sheet1.xml"])}${strFromU8(
          bytes["xl/sharedStrings.xml"],
        )}`;

        // Scoping is the RPC's and nothing above re-filters, so the download
        // inherits it: rep A is theirs, rep B is not.
        expect(text).toContain(`${tag} v2 rep`);
        expect(text).toContain(V2_SOLO);
      } finally {
        await service
          .from("profiles")
          .update({ team_lead_id: null })
          .eq("id", repAId);
      }
    });
  });

  it("leaves 0079's report standing, so the live screen keeps working", async () => {
    /*
     * ⚠ 0099 IS MIGRATION-FIRST AND THIS IS WHAT MAKES IT SO. It must be
     * applicable while the previous build is still deployed, and that build
     * calls `leads_report()`. Dropping it in 0099 — the tidy-minded change —
     * would take /leads/report down the moment the migration applied.
     */
    const old = await admin.rpc("leads_report");
    expect(old.error).toBeNull();
    const row = ((old.data ?? []) as Record<string, unknown>[])[0];
    expect(row).toBeDefined();
    expect(Object.keys(row).sort()).toEqual([
      "admission",
      "approved",
      "pending",
      "rep_id",
      "rep_name",
      "source_name",
      "total",
      "verified",
    ]);
  });
});

/**
 * Migration 0108's behavioural half: DAAT and KUAT attendance, from a sheet to
 * the drill-down panel, through the path the form really uses - parse, begin,
 * the browser's direct slice insert, commit, `lead_rows()`.
 *
 * In this file because it replaces the snapshot; see the block above.
 */
suite("0108 DAAT and KUAT attendance", () => {
  const UID = `${tag} att UID`;
  const KU = `${tag} att KU`;
  const HEAD = ["Registered Name", "Registered Email", "Registered Mobile", "SOU"];

  const users: string[] = [];
  const clients = {} as Record<"admin" | "team_lead" | "rep", SupabaseClient>;

  const upload = async (grid: string[][], masked: string[] = []) => {
    const parsed = parseLeadSheet(grid);
    if (!parsed.ok) throw new Error(parsed.error);
    const begun = await clients.admin.rpc("lead_upload_begin");
    if (begun.error) throw begun.error;
    const batch = begun.data as string;
    const slices = sliceLeadRows(parsed.rows);
    for (const [index, slice] of slices.entries()) {
      const staged = await stageSliceDirect(clients.admin, batch, slice, index);
      expect(staged.ok).toBe(true);
    }
    const committed = await clients.admin.rpc("lead_upload_commit", {
      p_batch: batch,
      p_masked_sources: masked,
    });
    if (committed.error) throw committed.error;
    return committed.data as LeadReceipt;
  };

  const panel = async (client: SupabaseClient, source: string) => {
    const result = await getLeadRows(
      client,
      {
        title: "",
        rep: null,
        source,
        field: null,
        value: null,
        valueNull: false,
        expected: 0,
      },
      leadsReportRpcArgs(emptyLeadsReportFilters(), null),
      { limit: 25, offset: 0 },
    );
    if (!result.ok) throw new Error(result.error);
    return result.page.rows;
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    const campus = campuses.data[0].id as string;
    const ids = {} as Record<keyof typeof clients, string>;

    for (const role of ["admin", "team_lead", "rep"] as const) {
      const email = `${crypto.randomUUID()}@example.test`;
      const password = `Test-${crypto.randomUUID()}-aA1!`;
      const created = await service.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (created.error || !created.data.user) throw created.error;
      ids[role] = created.data.user.id;
      users.push(ids[role]);
      const profile = await service.from("profiles").upsert({
        id: ids[role],
        name: `${tag} att ${role}`,
        role,
        campus_id: role === "admin" ? null : campus,
      });
      if (profile.error) throw profile.error;
      clients[role] = createClient(url!, anon!, {
        auth: { persistSession: false },
      });
      const signedIn = await clients[role].auth.signInWithPassword({
        email,
        password,
      });
      if (signedIn.error) throw signedIn.error;
    }

    const led = await service
      .from("profiles")
      .update({ team_lead_id: ids.team_lead })
      .eq("id", ids.rep);
    if (led.error) throw led.error;

    // First upload creates the two sources, so they can be mapped to the rep.
    await upload([HEAD, ["Seed UID", "", "", UID], ["Seed KU", "", "", KU]]);
    const mapped = await clients.admin.from("lead_source_reps").insert(
      [UID, KU].map((source_name) => ({ source_name, rep_id: ids.rep })),
    );
    if (mapped.error) throw mapped.error;
  });

  afterAll(async () => {
    if (!configured) return;
    await service.from("leads").delete().in("source_name", [UID, KU]);
    await service.from("lead_sources").delete().in("name", [UID, KU]);
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  it("lands each value on its own lead and shows it in the panel", async () => {
    const receipt = await upload(
      [
        [...HEAD, "DAAT Attendance", "kuat_attendance"],
        ["Asha", "asha@example.test", "9111100001", UID, "Present", ""],
        ["Binod", "binod@example.test", "9111100002", UID, "ABSENT - slot 2", ""],
        ["Chandni", "chandni@example.test", "9111100003", KU, "", "Present"],
      ],
      [UID],
    );
    expect(receipt).toEqual({ total: 3, unassigned: 0, new_sources: 0 });

    const seen = (rows: Awaited<ReturnType<typeof panel>>) =>
      rows.map((r) => [r.name, r.daat_attendance, r.kuat_attendance]);
    const uid = await panel(clients.admin, UID);
    expect(seen(uid)).toEqual([
      ["Asha", "Present", null],
      ["Binod", "ABSENT - slot 2", null],
    ]);
    const ku = await panel(clients.admin, KU);
    expect(seen(ku)).toEqual([["Chandni", null, "Present"]]);

    // The mask is where it was: over contact detail, and not over attendance.
    expect(uid.every((r) => r.masked && !r.email && !r.mobile)).toBe(true);
    expect(ku[0]).toMatchObject({
      email: "chandni@example.test",
      mobile: "9111100003",
    });
  });

  it("keeps the roles it had", async () => {
    // A supervisor sees attendance and still never a phone number.
    const [led] = await panel(clients.team_lead, KU);
    expect(led).toMatchObject({
      name: "Chandni",
      kuat_attendance: "Present",
      email: null,
      mobile: null,
    });
    // A rep still may not open the panel, and their own list has not moved.
    expect((await clients.rep.rpc("lead_rows")).error?.code).toBe("42501");
    const mine = await clients.rep.rpc("my_leads");
    expect(mine.error).toBeNull();
    expect(mine.data).toHaveLength(3);
    expect(Object.keys(mine.data[0]).join()).not.toContain("attendance");
  });

  it("stores nothing, and still imports, when the file has neither column", async () => {
    const receipt = await upload([
      HEAD,
      ["Asha", "asha@example.test", "9111100001", UID],
      ["Chandni", "chandni@example.test", "9111100003", KU],
    ]);
    expect(receipt).toEqual({ total: 2, unassigned: 0, new_sources: 0 });
    for (const source of [UID, KU]) {
      const [row] = await panel(clients.admin, source);
      expect(row.daat_attendance).toBeNull();
      expect(row.kuat_attendance).toBeNull();
    }
  });
});
