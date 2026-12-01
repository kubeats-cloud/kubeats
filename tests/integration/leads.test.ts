import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
    lead = leadUser.client;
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
  it("takes a deleted member's mappings with them", async () => {
    const spare = await makeUser("rep", campus);
    const mapped = await admin
      .from("lead_source_reps")
      .insert({ source_name: SOURCE_B, rep_id: spare.id });
    expect(mapped.error).toBeNull();

    await service.auth.admin.deleteUser(spare.id);
    users.splice(users.indexOf(spare.id), 1);

    const orphaned = await service
      .from("lead_source_reps")
      .select("rep_id")
      .eq("rep_id", spare.id);
    expect(orphaned.data ?? []).toHaveLength(0);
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
