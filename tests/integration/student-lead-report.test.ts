import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * 0090's behavioural half: the report's metrics, its scoping, and the
 * admin-only reassignment.
 *
 * WHAT ONLY A LIVE DATABASE CAN PROVE, and therefore what is here:
 *
 *   * ⚠ THE METRICS FOLLOW THE FLAGS, NOT THE NAMES. This is the headline
 *     assertion of the whole pass, and it is written as the one experiment a
 *     literal-matching implementation could not survive: tick
 *     `is_interested` on a status whose name contains no such word, and
 *     Interested rises; untick it, and it falls. `leads_report()` matches
 *     Meritto's own strings because that vocabulary is somebody else's and
 *     arrives spelled however they spell it; this module OWNS its vocabulary,
 *     an admin edits it from Settings, and a report keyed on the spelling
 *     would silently go to zero the first time somebody renamed a row.
 *   * `supervises()` scoping: a team lead sees their reps and not a stranger's,
 *     with no campus clause anywhere — a lead's campus is not what decides
 *     whether its supervisor may count it.
 *   * the range applies to `created_at`, and `p_to` is INCLUSIVE of its whole
 *     day — the `< p_to + 1` arithmetic, which a `<= p_to` would get wrong by
 *     one day for every lead created after midnight.
 *   * the follow-up counts are AS OF TODAY rather than range-bound, and
 *     overdue turns over on India's calendar day (`app_today()`).
 *   * every optional filter narrows, and the four groupings each resolve a
 *     label.
 *   * FO052: a rep cannot move a lead to another rep, not through the RPC and
 *     not by writing the column directly — the guard trigger is what closes
 *     the second door.
 *   * an admin's reassignment carries the PENDING follow-ups and leaves the
 *     closed ones alone.
 *
 * Templated off tests/integration/student-leads.test.ts (Pass 2).
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:slr:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/** One row of the report, as PostgREST returns it. */
interface ReportRow {
  group_id: string | null;
  group_label: string | null;
  total: number;
  new_leads: number;
  open_leads: number;
  closed_leads: number;
  interested: number;
  confirmed_admissions: number;
  pending_follow_ups: number;
  overdue_follow_ups: number;
}

suite("0090 student lead report: flag-driven metrics and reassignment", () => {
  const users: string[] = [];
  const leads: string[] = [];
  const statusIds: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient; // a team lead, over repA only
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let repC: SupabaseClient; // another campus, nobody's report but an admin's
  let leadUserId = "";
  let repAId = "";
  let repBId = "";
  let repCId = "";
  let campusA = "";
  let campusB = "";
  /*
   * ⚠ THE NAMES ARE DELIBERATELY UNINFORMATIVE. Not one of them contains
   * "interested", "admission", "confirmed", "open" or "closed", so a report
   * that matched on the spelling would score every metric here at zero. The
   * flags are set explicitly below and the names say nothing about them.
   */
  let warmStatus = ""; // open, is_interested
  let coolStatus = ""; // open, no flags
  let sealedStatus = ""; // closed, is_admission_confirmed
  /** Which of the three are open, so `seed()` can satisfy FO048. */
  const openStatusIds = new Set<string>();
  let programId = "";
  let otherProgramId = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
    campusId: string | null,
    teamLeadId: string | null = null,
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
      name: `${tag} ${role} ${id.slice(0, 4)}`,
      role,
      campus_id: campusId,
      team_lead_id: teamLeadId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  /**
   * Run the report as somebody. Only the arguments a case cares about are
   * passed — every parameter defaults to null, so an omitted one means
   * "do not narrow on this".
   */
  const report = async (
    client: SupabaseClient,
    args: Record<string, unknown> = {},
  ) => {
    const { data, error } = await client.rpc("student_lead_report", args);
    if (error) throw new Error(`${error.code ?? "?"} ${error.message}`);
    return (data ?? []) as ReportRow[];
  };

  /** The row for one group, or undefined when the group has no leads at all. */
  const rowFor = (rows: ReportRow[], id: string) =>
    rows.find((row) => row.group_id === id);

  /**
   * Create a lead directly, so a case can choose its own `created_at`. The RPC
   * is exercised by Pass 2's suite; what is under test here is the counting.
   *
   * ⚠ FO048 REFUSES AN OPEN LEAD WITH NO DATE, even from the service role — so
   * a seed for an open status supplies one unless the case picks its own. The
   * date is deliberately far-future and meaningless: the report's follow-up
   * counts come from `student_follow_ups` (see `owe()`), not from this column.
   */
  const seed = async (args: {
    repId: string;
    campusId: string;
    statusId: string;
    programId?: string | null;
    createdAt?: string;
    followUpDate?: string | null;
  }) => {
    const row: Record<string, unknown> = {
      rep_id: args.repId,
      campus_id: args.campusId,
      status_id: args.statusId,
      // NOT `?? programId`: an explicit null means "this lead has no
      // programme", which is exactly what the grouping-label case seeds.
      program_id: args.programId === undefined ? programId : args.programId,
      student_name: `${tag} student`,
      created_by: args.repId,
    };
    if (args.createdAt) row.created_at = args.createdAt;
    if (args.followUpDate !== undefined) {
      row.follow_up_date = args.followUpDate;
    } else if (openStatusIds.has(args.statusId)) {
      row.follow_up_date = "2099-12-31";
    }
    const { data, error } = await service
      .from("student_leads")
      .insert(row)
      .select("id")
      .single();
    if (error) throw error;
    leads.push(data.id);
    return data.id as string;
  };

  /** A pending follow-up, with the due date a case needs. */
  const owe = async (leadId: string, repId: string, dueDate: string) => {
    const { error } = await service
      .from("student_follow_ups")
      .insert({ lead_id: leadId, rep_id: repId, due_date: dueDate });
    if (error) throw error;
  };

  /** Today, on the Indian calendar day — the database's own definition. */
  const appToday = async () => {
    const { data, error } = await service.rpc("app_today");
    if (error) throw error;
    return data as string;
  };

  /** Shift an ISO date by whole days, in UTC so it cannot drift. */
  const shift = (iso: string, days: number) => {
    const at = new Date(`${iso}T00:00:00Z`);
    at.setUTCDate(at.getUTCDate() + days);
    return at.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    const campuses = await service
      .from("campuses")
      .select("id")
      .eq("active", true)
      .limit(2);
    if (campuses.error || !campuses.data || campuses.data.length < 2) {
      throw new Error("0090 integration coverage needs two active campuses");
    }
    [campusA, campusB] = campuses.data.map((row) => row.id);

    admin = (await makeUser("admin", null)).client;
    const madeLead = await makeUser("team_lead", campusA);
    lead = madeLead.client;
    leadUserId = madeLead.id;

    // repA reports to the team lead; repB does not, though they share a campus.
    const madeA = await makeUser("rep", campusA, madeLead.id);
    repA = madeA.client;
    repAId = madeA.id;
    const madeB = await makeUser("rep", campusA);
    repB = madeB.client;
    repBId = madeB.id;
    const madeC = await makeUser("rep", campusB);
    repC = madeC.client;
    repCId = madeC.id;

    /*
     * ⚠ `is_admission_confirmed` IS NOT SET HERE, even though "sealed" is the
     * confirmed status for this suite's purposes. 0087's
     * `lead_statuses_one_admission_confirmed` is a partial UNIQUE index
     * guaranteeing AT MOST ONE such row in the whole table, and the seeded
     * catalogue already holds it — so inserting a second would fail with
     * 23505 and take every case in this file with it. The flag is toggled onto
     * `sealed` inside the one case that needs it, and handed back, which is
     * also the sharpest form of the flag-driven experiment: the same rows,
     * counted differently, with no name changed and no lead touched.
     */
    const statuses = await service
      .from("lead_statuses")
      .insert([
        { name: `${tag} warm`, category: "open", tone: "warning", is_interested: true },
        // PostgREST builds a bulk INSERT from the UNION of keys, so a column
        // present on one object and absent from another is inserted as NULL
        // rather than taking its DEFAULT. `is_interested` is NOT NULL, so it is
        // stated on every row.
        { name: `${tag} cool`, category: "open", tone: "neutral", is_interested: false },
        { name: `${tag} sealed`, category: "closed", tone: "success", is_interested: false },
      ])
      .select("id, name");
    if (statuses.error) throw statuses.error;
    warmStatus = statuses.data.find((r) => r.name === `${tag} warm`)!.id;
    coolStatus = statuses.data.find((r) => r.name === `${tag} cool`)!.id;
    sealedStatus = statuses.data.find((r) => r.name === `${tag} sealed`)!.id;
    statusIds.push(warmStatus, coolStatus, sealedStatus);
    openStatusIds.add(warmStatus).add(coolStatus);

    const programs = await service
      .from("programs")
      .insert([{ name: `${tag} prog one` }, { name: `${tag} prog two` }])
      .select("id, name");
    if (programs.error) throw programs.error;
    programId = programs.data.find((r) => r.name === `${tag} prog one`)!.id;
    otherProgramId = programs.data.find((r) => r.name === `${tag} prog two`)!.id;
  });

  afterAll(async () => {
    // The history is append-only and cannot be cleaned up — see the long note
    // in tests/integration/student-leads.test.ts. The leads go, which takes
    // their follow-ups with them by cascade.
    for (const id of leads) {
      await service.from("student_leads").delete().eq("id", id);
    }
    for (const id of [programId, otherProgramId]) {
      if (id) await service.from("programs").delete().eq("id", id);
    }
    for (const id of statusIds) {
      if (id) await service.from("lead_statuses").delete().eq("id", id);
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* The headline: the metrics read FLAGS, never names                 */
  /* ---------------------------------------------------------------- */

  it("counts Interested off the flag, so renaming the status cannot move it", async () => {
    await seed({ repId: repAId, campusId: campusA, statusId: warmStatus });
    await seed({ repId: repAId, campusId: campusA, statusId: coolStatus });

    const before = rowFor(await report(admin, { p_rep: repAId }), repAId);
    expect(before?.total).toBe(2);
    expect(before?.interested).toBe(1);

    /*
     * ⚠ THE EXPERIMENT. Rename the flagged status to something that could not
     * possibly match the word "interested", and rename the UNflagged one so
     * that it does. A literal-matching report would now answer 1 for the
     * wrong row, or 0. Nothing about the LEADS changes.
     */
    const renamed = await service
      .from("lead_statuses")
      .update({ name: `${tag} zzz` })
      .eq("id", warmStatus);
    expect(renamed.error).toBeNull();
    const decoy = await service
      .from("lead_statuses")
      .update({ name: `${tag} Interested` })
      .eq("id", coolStatus);
    expect(decoy.error).toBeNull();

    const after = rowFor(await report(admin, { p_rep: repAId }), repAId);
    expect(after?.interested).toBe(1);
    expect(after?.total).toBe(2);

    // Now move the FLAG rather than the name: the count follows it.
    const unticked = await service
      .from("lead_statuses")
      .update({ is_interested: false })
      .eq("id", warmStatus);
    expect(unticked.error).toBeNull();
    expect(rowFor(await report(admin, { p_rep: repAId }), repAId)?.interested).toBe(0);

    const ticked = await service
      .from("lead_statuses")
      .update({ is_interested: true })
      .eq("id", coolStatus);
    expect(ticked.error).toBeNull();
    expect(rowFor(await report(admin, { p_rep: repAId }), repAId)?.interested).toBe(1);

    // Hand both back as they were, so the cases below read the setup's names.
    await service
      .from("lead_statuses")
      .update({ name: `${tag} warm`, is_interested: true })
      .eq("id", warmStatus);
    await service
      .from("lead_statuses")
      .update({ name: `${tag} cool`, is_interested: false })
      .eq("id", coolStatus);
  });

  it("counts Open and Closed off the category, not off a list of names", async () => {
    const row = rowFor(await report(admin, { p_rep: repAId }), repAId);
    // Two leads from the case above: warm (open) and cool (open).
    expect(row?.open_leads).toBe(2);
    expect(row?.closed_leads).toBe(0);

    await seed({ repId: repAId, campusId: campusA, statusId: sealedStatus });
    const withClosed = rowFor(await report(admin, { p_rep: repAId }), repAId);
    expect(withClosed?.total).toBe(3);
    expect(withClosed?.open_leads).toBe(2);
    expect(withClosed?.closed_leads).toBe(1);

    /*
     * The category is data too: flip the closed status to open and the same
     * three leads redistribute, with nothing about them touched.
     */
    const flipped = await service
      .from("lead_statuses")
      .update({ category: "open" })
      .eq("id", sealedStatus);
    expect(flipped.error).toBeNull();
    const reread = rowFor(await report(admin, { p_rep: repAId }), repAId);
    expect(reread?.open_leads).toBe(3);
    expect(reread?.closed_leads).toBe(0);

    await service
      .from("lead_statuses")
      .update({ category: "closed" })
      .eq("id", sealedStatus);
  });

  it("counts Confirmed admissions off is_admission_confirmed", async () => {
    // Nothing in this suite's catalogue is flagged yet, so the figure is 0
    // however many closed leads there are.
    expect(
      rowFor(await report(admin, { p_rep: repAId }), repAId)?.confirmed_admissions,
    ).toBe(0);

    /*
     * ⚠ THE SEEDED FLAG IS BORROWED, NOT DUPLICATED.
     * `lead_statuses_one_admission_confirmed` permits exactly one flagged row
     * in the table, so this moves it for the length of the assertion and puts
     * it back — and the move itself is the proof, because the only thing that
     * changed is one boolean on one catalogue row.
     */
    const seeded = await service
      .from("lead_statuses")
      .select("id")
      .eq("is_admission_confirmed", true)
      .maybeSingle();
    if (seeded.error) throw seeded.error;
    const seededId = seeded.data?.id as string | undefined;

    if (seededId) {
      const cleared = await service
        .from("lead_statuses")
        .update({ is_admission_confirmed: false })
        .eq("id", seededId);
      expect(cleared.error).toBeNull();
    }
    const borrowed = await service
      .from("lead_statuses")
      .update({ is_admission_confirmed: true })
      .eq("id", sealedStatus);
    expect(borrowed.error).toBeNull();

    const row = rowFor(await report(admin, { p_rep: repAId }), repAId);
    expect(row?.confirmed_admissions).toBe(1);
    // And the conversion the app computes from it: 1 of 3.
    expect(row?.total).toBe(3);

    await service
      .from("lead_statuses")
      .update({ is_admission_confirmed: false })
      .eq("id", sealedStatus);
    if (seededId) {
      await service
        .from("lead_statuses")
        .update({ is_admission_confirmed: true })
        .eq("id", seededId);
    }
  });

  /* ---------------------------------------------------------------- */
  /* Scoping — supervises(), and nothing else                          */
  /* ---------------------------------------------------------------- */

  it("shows a team lead their own reps and not a stranger's", async () => {
    // Pinned to midday of today's IST date, so the date-range cases below do
    // not depend on the wall-clock hour this file happens to run at: before
    // 05:30 IST, "now" is the previous UTC day, and the range is UTC-day
    // arithmetic.
    await seed({
      repId: repBId,
      campusId: campusA,
      statusId: warmStatus,
      createdAt: `${await appToday()}T12:00:00Z`,
    });

    const rows = await report(lead);
    // repA reports to this team lead, so their row is here.
    expect(rowFor(rows, repAId)?.total).toBe(3);
    /*
     * ⚠ repB IS ON THE SAME CAMPUS AND IS STILL ABSENT. The scope is
     * `supervises()`, which asks who reports to whom — a campus clause would
     * have returned this row, which is the mistake the assertion exists to
     * catch.
     */
    expect(rowFor(rows, repBId)).toBeUndefined();
    expect(rowFor(rows, repCId)).toBeUndefined();
  });

  it("shows an admin every rep, across campuses", async () => {
    await seed({
      repId: repCId,
      campusId: campusB,
      statusId: coolStatus,
      createdAt: `${await appToday()}T12:00:00Z`,
    });
    const rows = await report(admin);
    expect(rowFor(rows, repAId)?.total).toBe(3);
    expect(rowFor(rows, repBId)?.total).toBe(1);
    expect(rowFor(rows, repCId)?.total).toBe(1);
  });

  /**
   * ⚠ THE REPORT IS A SUPERVISOR'S SCREEN, NOT A REP'S. `STAFF_PATHS` admits
   * only an admin and a team lead to `/student-leads/report`, and the RPC
   * enforces the same line itself rather than leaning on the route: it is
   * SECURITY DEFINER and scans every lead, so a rep who called it directly
   * would otherwise be handed their team's pipeline. Naming their own id, or
   * anybody's, does not open it either — the refusal is before the arguments.
   */
  it("refuses a rep outright — the gate, not a scoped-empty report", async () => {
    const plain = await repB.rpc("student_lead_report", {});
    expect(plain.error?.code).toBe("42501");

    const self = await repB.rpc("student_lead_report", { p_rep: repBId });
    expect(self.error?.code).toBe("42501");

    const someoneElse = await repB.rpc("student_lead_report", { p_rep: repAId });
    expect(someoneElse.error?.code).toBe("42501");
  });

  /* ---------------------------------------------------------------- */
  /* The date range, on created_at                                     */
  /* ---------------------------------------------------------------- */

  it("ranges on created_at and includes the whole of the p_to day", async () => {
    const today = await appToday();
    const yesterday = shift(today, -1);
    const lastMonth = shift(today, -40);

    // One lead created late on `yesterday`, in UTC — the 23:30 is the case a
    // `<= p_to` comparison against midnight would drop.
    await seed({
      repId: repBId,
      campusId: campusA,
      statusId: coolStatus,
      createdAt: `${yesterday}T23:30:00Z`,
    });
    await seed({
      repId: repBId,
      campusId: campusA,
      statusId: coolStatus,
      createdAt: `${lastMonth}T09:00:00Z`,
    });

    const narrow = rowFor(
      await report(admin, { p_rep: repBId, p_from: yesterday, p_to: yesterday }),
      repBId,
    );
    // ⚠ The 23:30 lead is IN. `< p_to + 1`, not `<= p_to`.
    expect(narrow?.total).toBe(1);

    const wide = rowFor(
      await report(admin, { p_rep: repBId, p_from: lastMonth, p_to: today }),
      repBId,
    );
    expect(wide?.total).toBe(3);

    // One-ended ranges narrow from one side only.
    expect(
      rowFor(await report(admin, { p_rep: repBId, p_from: yesterday }), repBId)?.total,
    ).toBe(2);
    expect(
      rowFor(await report(admin, { p_rep: repBId, p_to: lastMonth }), repBId)?.total,
    ).toBe(1);

    // With no range at all, new_leads equals total — "all time" is a range
    // that excludes nothing.
    const all = rowFor(await report(admin, { p_rep: repBId }), repBId);
    expect(all?.total).toBe(3);
    expect(all?.new_leads).toBe(3);
  });

  /* ---------------------------------------------------------------- */
  /* The follow-up counts are AS OF TODAY                              */
  /* ---------------------------------------------------------------- */

  it("counts pending and overdue follow-ups as of today, not within the range", async () => {
    const today = await appToday();
    const overdueBy = shift(today, -3);
    const soon = shift(today, 5);

    const one = await seed({
      repId: repCId,
      campusId: campusB,
      statusId: coolStatus,
      followUpDate: overdueBy,
      // Inside `today`'s UTC day whatever hour the file runs at — see the
      // pinned seed in the team-lead case.
      createdAt: `${today}T12:00:00Z`,
    });
    const two = await seed({
      repId: repCId,
      campusId: campusB,
      statusId: coolStatus,
      followUpDate: soon,
      createdAt: `${today}T12:00:00Z`,
    });
    await owe(one, repCId, overdueBy);
    await owe(two, repCId, soon);

    const row = rowFor(await report(admin, { p_rep: repCId }), repCId);
    expect(row?.pending_follow_ups).toBe(2);
    // Due before today, on India's calendar day.
    expect(row?.overdue_follow_ups).toBe(1);

    /*
     * ⚠ AND THE RANGE DOES NOT TOUCH THEM. A range that excludes BOTH leads
     * by `created_at` still reports the work owed on the leads it does
     * include — which is none here, so those leads are gone from the
     * population and the counts go with them. The case that matters is the
     * reverse: a range covering the leads but not their due dates must still
     * count the follow-ups, because "what is owed" is a question about now.
     */
    const dated = rowFor(
      await report(admin, { p_rep: repCId, p_from: today, p_to: today }),
      repCId,
    );
    expect(dated?.pending_follow_ups).toBe(2);
    expect(dated?.overdue_follow_ups).toBe(1);

    // A completed follow-up is no longer owed.
    const done = await service
      .from("student_follow_ups")
      .update({ state: "completed", closed_at: new Date().toISOString() })
      .eq("lead_id", one);
    expect(done.error).toBeNull();
    const after = rowFor(await report(admin, { p_rep: repCId }), repCId);
    expect(after?.pending_follow_ups).toBe(1);
    expect(after?.overdue_follow_ups).toBe(0);
  });

  /* ---------------------------------------------------------------- */
  /* The optional filters, and the four groupings                      */
  /* ---------------------------------------------------------------- */

  it("narrows on campus, programme, status and team lead", async () => {
    const byCampus = await report(admin, { p_campus: campusB });
    expect(rowFor(byCampus, repCId)).toBeDefined();
    expect(rowFor(byCampus, repAId)).toBeUndefined();

    await seed({
      repId: repAId,
      campusId: campusA,
      statusId: coolStatus,
      programId: otherProgramId,
    });
    const byProgram = rowFor(
      await report(admin, { p_program: otherProgramId }),
      repAId,
    );
    expect(byProgram?.total).toBe(1);

    const byStatus = rowFor(await report(admin, { p_status: warmStatus }), repAId);
    expect(byStatus?.total).toBe(1);

    /*
     * `p_team_lead` is a FILTER, distinct from the `supervises()` scope: an
     * admin uses it to look at one team lead's reps without becoming them.
     */
    const byTeamLead = await report(admin, { p_team_lead: repAId });
    expect(byTeamLead).toHaveLength(0); // repA leads nobody
    const realTeam = await report(admin, { p_team_lead: leadUserId });
    expect(rowFor(realTeam, repAId)).toBeDefined();
    // repB shares repA's campus and reports to nobody, so the filter excludes
    // them — the same distinction the scoping case above makes.
    expect(rowFor(realTeam, repBId)).toBeUndefined();
  });

  it("groups four ways and labels every group", async () => {
    for (const groupBy of ["rep", "campus", "program", "status"] as const) {
      const rows = await report(admin, { p_group_by: groupBy });
      expect(rows.length, groupBy).toBeGreaterThan(0);
      for (const row of rows) {
        // A null label would render as a blank row on a printed PDF.
        expect(row.group_label, `${groupBy}/${row.group_id}`).toBeTruthy();
        expect(row.total, groupBy).toBeGreaterThan(0);
      }
    }

    /*
     * ⚠ AN UNKNOWN GROUPING IS REFUSED HERE, NOT CLAMPED. The clamp lives in
     * the app: `readStudentLeadGrouping()` maps a hand-edited `?group_by=` to
     * "rep" before the RPC is called (tests/unit/student-lead-report-print.ts's
     * unit neighbours cover it). A DIRECT caller sending anything else gets
     * 23514 rather than a silently different report.
     */
    const refused = await admin.rpc("student_lead_report", {
      p_group_by: "nonsense",
    });
    expect(refused.error?.code).toBe("23514");
  });

  it("labels a lead with no programme rather than dropping it", async () => {
    const naked = await seed({
      repId: repBId,
      campusId: campusA,
      statusId: coolStatus,
      programId: null,
    });
    expect(naked).toBeTruthy();
    const rows = await report(admin, { p_group_by: "program" });
    const unassigned = rows.find((row) => row.group_id === null);
    expect(unassigned).toBeDefined();
    expect(unassigned?.group_label).toBe("No programme");
    expect(unassigned!.total).toBeGreaterThan(0);
  });

  /* ---------------------------------------------------------------- */
  /* Reassignment: FO052, and what travels with the lead               */
  /* ---------------------------------------------------------------- */

  it("refuses a rep's reassignment through the RPC with FO052", async () => {
    const mine = await seed({
      repId: repAId,
      campusId: campusA,
      statusId: coolStatus,
    });
    const refused = await repA.rpc("reassign_student_lead", {
      p_lead_id: mine,
      p_new_rep: repBId,
    });
    expect(refused.error?.code).toBe("FO052");

    // A team lead is refused too: supervising is not owning.
    const alsoRefused = await lead.rpc("reassign_student_lead", {
      p_lead_id: mine,
      p_new_rep: repBId,
    });
    expect(alsoRefused.error?.code).toBe("FO052");

    const still = await service
      .from("student_leads")
      .select("rep_id")
      .eq("id", mine)
      .single();
    expect(still.data?.rep_id).toBe(repAId);
  });

  it("refuses a rep writing rep_id directly — the trigger, not the RPC", async () => {
    /*
     * ⚠ THIS IS THE DOOR THE RPC'S GATE DOES NOT CLOSE. `student_leads_update`
     * is `rep_id = auth.uid() and campus_id = my_campus()`, so a rep may
     * UPDATE their own lead — including, without `guard_student_lead_owner()`,
     * its `rep_id`. A forged PATCH would hand the lead to anybody. The RPC's
     * `is_admin()` check is a courtesy to the UI; this trigger is the rule.
     */
    const mine = await seed({
      repId: repAId,
      campusId: campusA,
      statusId: coolStatus,
    });
    const refused = await repA
      .from("student_leads")
      .update({ rep_id: repBId })
      .eq("id", mine);
    expect(refused.error?.code).toBe("FO052");

    // An ordinary edit by the same rep on the same lead still works, so the
    // guard is about the column and not about the row.
    const allowed = await repA
      .from("student_leads")
      .update({ remarks: `${tag} fine` })
      .eq("id", mine);
    expect(allowed.error).toBeNull();
  });

  it("moves the lead, its campus and its PENDING follow-ups for an admin", async () => {
    const today = await appToday();
    const moving = await seed({
      repId: repAId,
      campusId: campusA,
      statusId: coolStatus,
      followUpDate: today,
    });
    await owe(moving, repAId, today);

    // A closed follow-up, which must be left alone: it records who did the work.
    const closed = await service
      .from("student_follow_ups")
      .insert({
        lead_id: moving,
        rep_id: repAId,
        due_date: shift(today, -9),
        state: "completed",
        closed_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (closed.error) throw closed.error;

    // repC is on the OTHER campus, which is the case that matters: the campus
    // has to travel or the new owner can read the lead and not save it.
    const moved = await admin.rpc("reassign_student_lead", {
      p_lead_id: moving,
      p_new_rep: repCId,
    });
    expect(moved.error).toBeNull();

    const row = await service
      .from("student_leads")
      .select("rep_id, campus_id")
      .eq("id", moving)
      .single();
    expect(row.data?.rep_id).toBe(repCId);
    expect(row.data?.campus_id).toBe(campusB);

    const followUps = await service
      .from("student_follow_ups")
      .select("id, rep_id, state")
      .eq("lead_id", moving);
    if (followUps.error) throw followUps.error;
    const pending = followUps.data!.filter((f) => f.state === "pending");
    const done = followUps.data!.filter((f) => f.state !== "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.rep_id).toBe(repCId);
    // ⚠ The completed one keeps its original rep.
    expect(done).toHaveLength(1);
    expect(done[0]!.rep_id).toBe(repAId);

    // 0088's trigger audits it, so a move is answerable for afterwards.
    const history = await service
      .from("student_lead_history")
      .select("change_type, old_value, new_value")
      .eq("lead_id", moving);
    if (history.error) throw history.error;
    const reassigned = history.data!.find((h) => h.change_type === "reassigned");
    expect(reassigned).toBeDefined();
    expect(reassigned?.new_value).toContain(`${tag} rep`);

    // And the new owner can now both see it and edit it.
    const theirs = await repC
      .from("student_leads")
      .update({ remarks: `${tag} mine now` })
      .eq("id", moving);
    expect(theirs.error).toBeNull();
  });

  it("refuses a no-op move, a missing lead and a non-rep target", async () => {
    const mine = await seed({
      repId: repAId,
      campusId: campusA,
      statusId: coolStatus,
    });

    const noop = await admin.rpc("reassign_student_lead", {
      p_lead_id: mine,
      p_new_rep: repAId,
    });
    expect(noop.error).not.toBeNull();

    const missing = await admin.rpc("reassign_student_lead", {
      p_lead_id: crypto.randomUUID(),
      p_new_rep: repAId,
    });
    expect(missing.error?.code).toBe("FO050");

    /*
     * ⚠ A TEAM LEAD IS NOT A VALID TARGET, though the foreign key would accept
     * one. `student_leads_select`'s middle clause is `rep_id = auth.uid()`, so
     * a lead parked on a supervisor is one no rep can see and nothing chases.
     */
    const wrongRole = await admin.rpc("reassign_student_lead", {
      p_lead_id: mine,
      p_new_rep: leadUserId,
    });
    expect(wrongRole.error).not.toBeNull();
    expect(wrongRole.error?.code).toBe("23503");
  });
});
