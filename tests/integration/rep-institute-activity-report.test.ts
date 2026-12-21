import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
/*
 * ⚠ THE REAL MODEL AND THE REAL SHEET BUILDER, IMPORTED ON PURPOSE. Both take a
 * Supabase client or plain rows and create no client of their own, so handing
 * them one of this suite's authenticated sessions exercises the real RPC, the
 * real place-cache join and the real twenty-five-column sheet end to end.
 * `server-only` is aliased to an empty module under vitest; vitest.config.mts
 * explains why that does not weaken the guard.
 *
 * It matters more here than it would for a smaller change: the chain between
 * "what Postgres counted" and "what a cell says" is exactly where an absent
 * check-in quietly becomes a zero, and hand-written literals would prove only
 * that the sheet builder works on literals.
 */
import { repActivityReportSheetRows } from "@/lib/exports/institute-activity-export";
import type { RepActivityReportRow } from "@/lib/institute-activity-report";

/**
 * Migration 0103's behavioural half — the consolidated institute-wise
 * Download Activity report.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0103's own
 * DO-block proves the SHAPE — that the function is still INVOKER and STABLE,
 * that `registered_by = v_me` and `member = v_me` are still there, that the
 * payload is behind the export branch, that the duration CTE still requires a
 * check-out. None of that proves the BEHAVIOUR, because behaviour needs two
 * reps in one campus asking the same question and getting different answers.
 * These are the failure modes the brief asks to be proved:
 *
 *   1. a rep's export contains ONLY their own institutes and their own
 *      activity, and another rep's is SQL-DENIED rather than merely unlisted;
 *   2. First Check-in is the earliest and Last Check-out the latest INSIDE the
 *      From/To window, and activity outside it is excluded entirely;
 *   3. Total Visit Duration sums COMPLETED visits only — an arrival still open
 *      adds nothing;
 *   4. nothing is double-counted: one visit, one call, one session, counted
 *      once each however many aggregates read them;
 *   5. "Not Recorded" appears exactly where a measurement is absent, and a real
 *      zero stays 0;
 *   6. one row per institute, and "one institute" and "all institutes" are both
 *      right;
 *   7. the five columns the nine-column export carried still hold.
 *
 * SELF-SKIPPING, like `registered-institutes.test.ts`: without the three
 * environment variables there is no project to talk to, so the suite skips
 * rather than failing. `SUPABASE_SERVICE_ROLE_KEY` is deliberately absent in
 * CI, so these never run against a real project from a pipeline.
 *
 * ⚠ IT CREATES ITS OWN ROWS AND DELETES THEM AGAIN, and replaces nothing: this
 * report is read-only, so there is no destructive path to guard against.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:ria:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/** The window every assertion below is about. */
const FROM = "2026-03-02";
const TO = "2026-03-08";
/** Deliberately OUTSIDE it, one day either side. */
const BEFORE = "2026-03-01";
const AFTER = "2026-03-09";

suite("0103 the consolidated institute-wise activity report", () => {
  const users: string[] = [];
  const institutes: string[] = [];
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let adminClient: SupabaseClient;
  let repAId = "";
  let repBId = "";
  let campusOne = "";
  /** Rep A's two institutes: one worked, one held and never visited. */
  let workedId = "";
  /** Rep B's, at the same campus — the one A must not be able to reach. */
  let foreignId = "";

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
      name: `${tag} ${role} ${id.slice(0, 4)}`,
      role,
      campus_id: campusId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  const makeInstitute = async (owner: string, name: string) => {
    const inserted = await service
      .from("institutes")
      .insert({
        name: `${tag} ${name}`,
        type: "school",
        campus_id: campusOne,
        registered_by: owner,
        address: "12 Synthetic Road",
        area: "Salt Lake",
        city: "Kolkata",
        state: "West Bengal",
        pincode: "700091",
        boards: ["CBSE"],
        class11: [],
        class12: {},
      })
      .select("id")
      .single();
    if (inserted.error) throw inserted.error;
    institutes.push(inserted.data.id as string);
    return inserted.data.id as string;
  };

  /**
   * An arrival, and optionally the visit filed from it.
   *
   * ⚠ DELIBERATELY NOT THROUGH log_visit()/close_visit(). Those are the rep's
   * own path and are tested elsewhere; what this suite needs is arrivals and
   * visits in SHAPES a rep cannot easily produce to order — one still open, one
   * on a day outside the window, one belonging to somebody else. Every column
   * written here is a column those functions write, and every trigger on
   * `visits` still fires: the plan row comes first so the presence guarantee
   * (FO009) and the meeting gate are satisfied, `photo_url` is set for Rule 12,
   * and `status_set_to` is set for FO024. A CLOSED status, so no follow-up date
   * is required (FO016) and the row needs no next action.
   */
  const makeArrival = async (opts: {
    member: string;
    institute: string;
    date: string;
    checkinAt: string;
    checkoutAt?: string;
    purpose?: string;
    meetingsActual?: 1 | null;
    visit?: {
      activity: string;
      lifecycle?: string | null;
      students?: number | null;
      remarks?: string | null;
      recordedAt?: string;
    };
  }) => {
    const plan = await service
      .from("daily_plans")
      .insert({
        member: opts.member,
        institute_id: opts.institute,
        date: opts.date,
        purpose: opts.purpose ?? "First meeting",
        meetings_actual: opts.meetingsActual ?? null,
        checkin_at: opts.checkinAt,
        checkout_at: opts.checkoutAt ?? null,
        checkin_lat: 22.5726,
        checkin_lng: 88.3639,
        checkout_lat: 22.5726,
        checkout_lng: 88.3639,
      })
      .select("id")
      .single();
    if (plan.error) throw plan.error;
    if (!opts.visit) return plan.data.id as string;

    const visit = await service.from("visits").insert({
      institute_id: opts.institute,
      member: opts.member,
      daily_plan_id: plan.data.id,
      activity: opts.visit.activity,
      lifecycle_status: opts.visit.lifecycle ?? null,
      date: opts.date,
      photo_url: "synthetic/photo.jpg",
      status_set_to: "Session done",
      students_attended: opts.visit.students ?? null,
      employee_remarks: opts.visit.remarks ?? null,
      reported_at: opts.visit.recordedAt ?? opts.checkinAt,
    });
    if (visit.error) throw visit.error;
    return plan.data.id as string;
  };

  /** A FILED call: 0064's definition, which is what column 6 counts. */
  const makeCall = async (opts: {
    member: string;
    institute: string;
    reportedAt: string;
    notes?: string;
    dueDate?: string;
    doneAt?: string | null;
  }) => {
    const inserted = await service.from("follow_up_tasks").insert({
      member: opts.member,
      institute_id: opts.institute,
      kind: "call",
      due_date: opts.dueDate ?? FROM,
      status_set_to: "Session done",
      reported_at: opts.reportedAt,
      call_notes: opts.notes ?? null,
      done_at: opts.doneAt ?? opts.reportedAt,
    });
    if (inserted.error) throw inserted.error;
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(1);
    if (campuses.error) throw campuses.error;
    campusOne = campuses.data?.[0]?.id ?? "";

    const a = await makeUser("rep", campusOne);
    repA = a.client;
    repAId = a.id;
    const b = await makeUser("rep", campusOne);
    repB = b.client;
    repBId = b.id;
    const admin = await makeUser("admin", null);
    adminClient = admin.client;

    workedId = await makeInstitute(repAId, "worked school");
    // Held and never visited: the row of zeros and "Not Recorded" below.
    await makeInstitute(repAId, "untouched school");
    foreignId = await makeInstitute(repBId, "foreign school");

    /*
     * Rep A at the worked institute, inside the window:
     *   2 Mar  09:30 -> 11:00  a meeting, 90 minutes, COMPLETED
     *   5 Mar  14:00 -> 15:00  a session Done, 60 minutes, 40 students
     *   7 Mar  10:00 -> open   STILL CHECKED IN: no duration, but a real visit
     * and two outside it, which nothing may count:
     *   1 Mar  08:00 -> 18:00  ten hours the day BEFORE From
     *   9 Mar  08:00 -> 18:00  ten hours the day AFTER To
     */
    await makeArrival({
      member: repAId, institute: workedId, date: FROM,
      checkinAt: `${FROM}T04:00:00Z`, checkoutAt: `${FROM}T05:30:00Z`,
      meetingsActual: 1,
      visit: { activity: "meeting", remarks: "Met the principal." },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: "2026-03-05",
      checkinAt: "2026-03-05T08:30:00Z", checkoutAt: "2026-03-05T09:30:00Z",
      purpose: "Complete a session",
      visit: {
        activity: "session", lifecycle: "Done", students: 40,
        remarks: "Ran the session for class 12.",
      },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: BEFORE,
      checkinAt: `${BEFORE}T02:30:00Z`, checkoutAt: `${BEFORE}T12:30:00Z`,
      visit: { activity: "meeting", students: 999, remarks: "Before the window." },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: AFTER,
      checkinAt: `${AFTER}T02:30:00Z`, checkoutAt: `${AFTER}T12:30:00Z`,
      visit: { activity: "meeting", students: 999, remarks: "After the window." },
    });
    /*
     * ⚠ THE OPEN ARRIVAL GOES IN LAST, because `daily_plans_one_open_visit` is
     * keyed on (member) ALONE and partial on the open predicate — a rep holds
     * one open visit at a time, whatever the date or the institute (FO013). So
     * there can be exactly one of these per rep in the whole fixture, and
     * anything inserted after it is refused.
     */
    await makeArrival({
      member: repAId, institute: workedId, date: "2026-03-07",
      checkinAt: "2026-03-07T04:30:00Z",
      purpose: "Other",
      visit: { activity: "campus_visit", lifecycle: "Done", remarks: "Took them round." },
    });

    // Two calls inside the window, one outside it.
    await makeCall({ member: repAId, institute: workedId, reportedAt: "2026-03-03T06:00:00Z" });
    await makeCall({
      member: repAId, institute: workedId, reportedAt: "2026-03-08T06:00:00Z",
      notes: "Rang to confirm the session.",
    });
    await makeCall({ member: repAId, institute: workedId, reportedAt: `${AFTER}T06:00:00Z` });

    /*
     * ⚠ REP B, AT THE SAME CAMPUS, AT THEIR OWN INSTITUTE — and also a visit of
     * B's own at A's institute, which `institutes_select` permits them to see.
     * That second one is the sharp case: the institute is A's, so it appears in
     * A's report, and the VISIT is B's, so none of A's figures may move.
     */
    await makeArrival({
      member: repBId, institute: foreignId, date: FROM,
      checkinAt: `${FROM}T04:00:00Z`, checkoutAt: `${FROM}T07:00:00Z`,
      meetingsActual: 1,
      visit: { activity: "meeting", students: 500, remarks: "B's own school." },
    });
    await makeCall({ member: repBId, institute: foreignId, reportedAt: "2026-03-04T06:00:00Z" });
  });

  afterAll(async () => {
    if (!configured) return;
    for (const id of institutes) {
      await service.from("visits").delete().eq("institute_id", id);
      await service.from("follow_up_tasks").delete().eq("institute_id", id);
      await service.from("institute_status_history").delete().eq("institute_id", id);
      await service.from("daily_plans").delete().eq("institute_id", id);
      await service.from("institutes").delete().eq("id", id);
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ------------------------------------------------------------------ */
  /* The RPC, called with each session directly                          */
  /* ------------------------------------------------------------------ */

  const rpc = (
    client: SupabaseClient,
    over: Record<string, unknown> = {},
  ) =>
    client.rpc("audit_rep_institute_activity", {
      p_from: FROM, p_to: TO, p_sort: "institute", p_desc: false,
      p_page: 0, p_search: tag, p_institute: null,
      ...over,
    });

  type ReportRow = Record<string, unknown>;
  const rowsOf = (payload: unknown) =>
    ((payload as { reportRows?: ReportRow[] }).reportRows ?? []) as ReportRow[];
  const byName = (rows: ReportRow[], needle: string) =>
    rows.find((row) => String(row.name).includes(needle));

  it("1a. gives a rep their own institutes and nobody else's", async () => {
    const { data, error } = await rpc(repA);
    expect(error).toBeNull();
    const rows = rowsOf(data);
    expect(rows.map((row) => String(row.name).replace(`${tag} `, "")).sort()).toEqual([
      "untouched school",
      "worked school",
    ]);
    expect(byName(rows, "foreign school")).toBeUndefined();
  });

  /**
   * ⚠ SQL-DENIED, NOT HIDDEN. Naming another rep's institute id explicitly is
   * the attack the `p_institute` parameter opens, and `registered_by = v_me`
   * sits above it in the same WHERE clause — so the answer is no rows, not that
   * institute's rows. A test that only checked the picker would pass against a
   * function that happily returned it.
   */
  it("1b. returns nothing when a rep names another rep's institute", async () => {
    const { data, error } = await rpc(repA, { p_institute: foreignId });
    expect(error).toBeNull();
    expect(rowsOf(data)).toHaveLength(0);
  });

  it("1c. refuses a non-rep outright, with 42501", async () => {
    const { error } = await rpc(adminClient);
    expect(error?.code).toBe("42501");
  });

  it("1d. does not let rep B see rep A's institutes either", async () => {
    const { data, error } = await rpc(repB);
    expect(error).toBeNull();
    const rows = rowsOf(data);
    expect(rows.map((row) => String(row.name).replace(`${tag} `, ""))).toEqual([
      "foreign school",
    ]);
  });

  /* ------------------------------------------------------------------ */
  /* The figures                                                         */
  /* ------------------------------------------------------------------ */

  it("2. takes First Check-in and Last Check-out from inside the window", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    // The 1 March arrival is earlier and the 9 March one later; neither counts.
    expect(row.firstVisitDate).toBe(FROM);
    expect(row.firstCheckinAt).toContain("2026-03-02T04:00:00");
    // The last ARRIVAL is 7 March (still open); the last CHECK-OUT is 5 March.
    expect(row.lastVisitDate).toBe("2026-03-07");
    expect(row.lastCheckoutAt).toContain("2026-03-05T09:30:00");
  });

  it("2b. excludes activity outside the window from every count", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    // Five visits exist; three are in range. The two outside carried 999
    // students each, so a leak would be unmistakable.
    expect(row.totalVisits).toBe(3);
    expect(row.studentsParticipated).toBe(40);
    // Three calls exist; the 9 March one is out.
    expect(row.totalCalls).toBe(2);
  });

  it("3. sums COMPLETED visit durations only", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    // 90 + 60. The 7 March arrival is still open and adds nothing; the two
    // ten-hour days outside the window add nothing either.
    expect(row.durationMinutes).toBe(150);
  });

  it("4. counts one visit, one call and one session exactly once", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    expect(row.sessionsCompleted).toBe(1);
    expect(row.campusVisitsCompleted).toBe(1);
    expect(row.meetingsCompleted).toBe(1);
    // Total Visits is the same aggregate the screen's own column reads, so the
    // file and the table cannot disagree about it.
    const paged = await rpc(repA, { p_page: 1 });
    const screenRow = (
      (paged.data as { rows: Record<string, unknown>[] }).rows
    ).find((candidate) => String(candidate.name).includes("worked school"))!;
    expect(row.totalVisits).toBe(screenRow.totalVisits);
  });

  /**
   * ⚠ THE INSTITUTE IS A's AND THE VISIT IS B's. `institutes_select` is
   * campus-scoped, so B could log at A's school; every CTE in the report is
   * `member = v_me`, so none of A's figures may move when they do.
   */
  it("4b. ignores a colleague's call at the rep's own institute", async () => {
    /*
     * ⚠ THE ARRIVAL HALF OF THIS CASE IS IMPOSSIBLE, AND THAT IS WORTH SAYING
     * RATHER THAN WORKING AROUND. `daily_plans` refuses a plan row at an
     * institute owned by somebody else outright, so B cannot check in at A's
     * school at all — which makes `member = v_me` on `ranged_plans` belt to
     * that rule's braces rather than the only guard. Asserted, so a future
     * loosening of the plan rule is caught here and not in a rep's download.
     */
    const refused = await service.from("daily_plans").insert({
      member: repBId, institute_id: workedId, date: "2026-03-06",
      purpose: "First meeting", checkin_at: "2026-03-06T04:00:00Z",
    });
    expect(refused.error).not.toBeNull();

    // A FILED CALL is reachable, and must not move a single one of A's figures.
    await makeCall({ member: repBId, institute: workedId, reportedAt: "2026-03-06T06:00:00Z",
      notes: "B's call at A's school." });
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    expect(row.totalVisits).toBe(3);
    expect(row.totalCalls).toBe(2);
    expect(row.durationMinutes).toBe(150);
    expect(row.studentsParticipated).toBe(40);
    expect(row.lastRemarks).not.toBe("B's call at A's school.");
    // And A's open follow-up count must not have picked up B's task either.
    expect(row.followUpsOwned).toBe(0);
  });

  it("5. holds an institute the rep has never visited, at zero", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "untouched school")!;
    expect(row.totalVisits).toBe(0);
    expect(row.totalCalls).toBe(0);
    expect(row.durationMinutes).toBe(0);
    // Absences are NULL in SQL and become "Not Recorded" in the sheet — never 0.
    expect(row.firstCheckinAt).toBeNull();
    expect(row.lastCheckoutAt).toBeNull();
    expect(row.firstCheckinLat).toBeNull();
  });

  it("6. narrows to one institute without changing its figures", async () => {
    const all = rowsOf((await rpc(repA)).data);
    const one = rowsOf((await rpc(repA, { p_institute: workedId })).data);
    expect(one).toHaveLength(1);
    expect(one[0]).toEqual(byName(all, "worked school"));
  });

  it("7. reports the latest activity's purpose and remark", async () => {
    const { data } = await rpc(repA);
    const row = byName(rowsOf(data), "worked school")!;
    /*
     * The latest recorded activity in the window is the 8 March CALL, which is
     * later than the 7 March visit — so the purpose is "Call" and the remark is
     * the call's own note. A report that read visits alone would say "Other".
     */
    expect(row.lastPurpose).toBe("Call");
    expect(row.lastRemarks).toBe("Rang to confirm the session.");
  });

  /**
   * THE WHOLE CHAIN, from Postgres to the cells.
   *
   * The model's only remaining job between the two is resolving the captured
   * coordinates into area names through `place_cache`, which this suite has not
   * populated — so the areas are null here, which is the commoner case in real
   * life anyway (nobody has opened that square yet) and is exactly the case
   * where the sheet must print the coordinates rather than go quiet.
   */
  it("9. builds the twenty-five cells from the real SQL payload", async () => {
    const { data } = await rpc(repA);
    const rows: RepActivityReportRow[] = rowsOf(data).map((row) => ({
      ...(row as unknown as RepActivityReportRow),
      firstCheckinArea: null,
      lastCheckoutArea: null,
    }));
    const sheet = repActivityReportSheetRows(rows);

    expect(sheet[0]).toHaveLength(25);
    // Header, two institutes, Total.
    expect(sheet).toHaveLength(4);

    const worked = sheet.find((row) => String(row[1]).includes("worked school"))!;
    expect(worked[0]).toContain("rep");
    expect(worked[2]).toBe("School");
    expect(worked[3]).toBe("12 Synthetic Road, Salt Lake, Kolkata, West Bengal, 700091");
    expect(worked[4]).toBe(3);
    expect(worked[5]).toBe(2);
    // 2 Mar 2026, 09:30 IST (04:00Z) — a real Excel date and time, not wording.
    expect(worked[6]).toEqual({ value: 46083, format: "date" });
    expect(worked[7]).toEqual({ value: 570 / 1440, format: "time" });
    expect(worked[8]).toBe("22.5726, 88.3639");
    // 150 minutes, as a summable span.
    expect(worked[12]).toEqual({ value: 150 / 1440, format: "duration" });
    expect(worked[15]).toBe(40);

    const untouched = sheet.find((row) => String(row[1]).includes("untouched"))!;
    expect(untouched[4]).toBe(0);
    expect(untouched[6]).toBe("Not Recorded");
    expect(untouched[8]).toBe("Not Recorded");
    expect(untouched[11]).toBe("Not Recorded");
    expect(untouched[12]).toEqual({ value: 0, format: "duration" });
  });

  it("8. still answers the paged screen exactly as before", async () => {
    const { data, error } = await rpc(repA, { p_page: 1 });
    expect(error).toBeNull();
    const payload = data as { rows: unknown[]; reportRows: unknown[]; total: number };
    expect(payload.total).toBe(2);
    expect(payload.rows).toHaveLength(2);
    // ⚠ EXPORT ONLY: the screen's call must not pay for the consolidated
    // aggregates, and an empty array is how that is visible from outside.
    expect(payload.reportRows).toEqual([]);
  });
});
