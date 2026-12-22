import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
/*
 * ⚠ THE REAL MODEL AND THE REAL SHEET BUILDER, IMPORTED ON PURPOSE. Both take a
 * Supabase client or plain rows and create none of their own, so handing them
 * one of this suite's authenticated sessions exercises the real RPC and the real
 * ten-column sheet end to end. It matters more here than it would for a smaller
 * change: the chain between "what Postgres counted" and "what a cell says" is
 * exactly where a call quietly becomes a visit and an absent check-in quietly
 * becomes a blank, and hand-written literals would prove only that the sheet
 * builder works on literals.
 */
import {
  MISSING,
  VISIT_ACTIVITY_COLUMNS,
  getVisitActivityReport,
  type VisitActivityRow,
} from "@/lib/visit-activity-report";
import { visitActivitySheetRows } from "@/lib/exports/visit-activity-export";
import {
  EMPTY_VISIT_ACTIVITY_FILTERS,
  type VisitActivityFilters,
} from "@/lib/validation/visit-activity-filters";

/**
 * Migration 0106's behavioural half — the rep's Visit Activity Report.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0106's own
 * DO-block proves the SHAPE — that the function is INVOKER and STABLE, that
 * `registered_by = v_me` and `member = v_me` are both there, that neither join
 * is a left one, that the drill-down is behind its branch, that the body never
 * matches `kind = 'call'`. None of that proves the BEHAVIOUR, because behaviour
 * needs two reps in one campus asking the same question and getting different
 * answers. These are the failure modes the brief asks to be proved:
 *
 *   1. a rep's report and export contain ONLY their own institutes and their own
 *      visits, and another rep's is SQL-DENIED rather than merely unlisted;
 *   2. COMPLETED ONLY: a call and a planned-or-unlogged visit add nothing to
 *      Total Visits and put no date in column 4;
 *   3. two completed visits on ONE DATE count as 2 and the date appears twice;
 *   4. column 4 is chronological; Last Visit Date and Status are the most recent
 *      completed visit's; First Check-in is the earliest and Last Check-out the
 *      latest;
 *   5. a date range narrows, and All Time — the default — shows the full
 *      history;
 *   6. the drill-down lists exactly those visits and its count matches the cell;
 *   7. "—" appears where a measurement is absent;
 *   8. one row per institute, and the export matches the on-screen ten columns.
 *
 * SELF-SKIPPING, like `rep-institute-activity-report.test.ts`: without the three
 * environment variables there is no project to talk to, so the suite skips
 * rather than failing. `SUPABASE_SERVICE_ROLE_KEY` is deliberately absent in CI,
 * so these never run against a real project from a pipeline.
 *
 * ⚠ IT CREATES ITS OWN ROWS AND DELETES THEM AGAIN, and replaces nothing: this
 * report is read-only, so there is no destructive path to guard against.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:vis:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/** The window the range assertions are about. */
const FROM = "2026-05-04";
const TO = "2026-05-10";
/** Deliberately OUTSIDE it, one day either side. */
const BEFORE = "2026-05-01";
const AFTER = "2026-05-14";

/** All time: the report's own default, and two nulls on the wire. */
const ALL_TIME: VisitActivityFilters = { ...EMPTY_VISIT_ACTIVITY_FILTERS };
const RANGED: VisitActivityFilters = {
  ...EMPTY_VISIT_ACTIVITY_FILTERS,
  from: FROM,
  to: TO,
};

suite("0106 the rep's visit activity report", () => {
  const users: string[] = [];
  const institutes: string[] = [];
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let adminClient: SupabaseClient;
  let repAId = "";
  let repBId = "";
  let campusOne = "";

  /** Rep A's: the one with a history, and one held but never visited. */
  let workedId = "";
  let untouchedId = "";
  /** A coaching institute of A's, for the type filter. */
  let coachingId = "";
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

  const makeInstitute = async (
    owner: string,
    name: string,
    type: "school" | "coaching" | "consultant" = "school",
  ) => {
    const inserted = await service
      .from("institutes")
      .insert({
        name: `${tag} ${name}`,
        type,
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
   * An arrival, and optionally the visit logged from it.
   *
   * ⚠ DELIBERATELY NOT THROUGH log_visit()/close_visit(). Those are the rep's
   * own path and are tested elsewhere; what this suite needs is arrivals and
   * visits in SHAPES a rep cannot easily produce to order — one checked in to
   * and never logged, two on one date, one outside the window, one belonging to
   * somebody else. Every column written here is a column those functions write,
   * and every trigger on `visits` still fires: the plan row comes first so the
   * presence guarantee (FO009) and the meeting gate are satisfied, `photo_url`
   * is set for Rule 12, and `status_set_to` is set for FO024.
   */
  const makeArrival = async (opts: {
    member: string;
    institute: string;
    date: string;
    checkinAt: string;
    checkoutAt?: string;
    purpose?: string;
    /** Absent means PLANNED-AND-ARRIVED-AT BUT NEVER LOGGED. */
    visit?: {
      activity: string;
      lifecycle?: string | null;
      status?: string;
      students?: number | null;
      remarks?: string | null;
      followUp?: string | null;
      reportedAt?: string;
    };
  }) => {
    const plan = await service
      .from("daily_plans")
      .insert({
        member: opts.member,
        institute_id: opts.institute,
        date: opts.date,
        purpose: opts.purpose ?? "First meeting",
        meetings_actual: opts.visit ? 1 : null,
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
      status_set_to: opts.visit.status ?? "Session done",
      students_attended: opts.visit.students ?? null,
      employee_remarks: opts.visit.remarks ?? null,
      follow_up_date: opts.visit.followUp ?? null,
      reported_at: opts.visit.reportedAt ?? opts.checkinAt,
    });
    if (visit.error) throw visit.error;
    return plan.data.id as string;
  };

  /** A FILED call: 0064's definition, and a thing this report must NOT count. */
  const makeCall = async (opts: {
    member: string;
    institute: string;
    reportedAt: string;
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
    untouchedId = await makeInstitute(repAId, "untouched school");
    coachingId = await makeInstitute(repAId, "hilltop coaching", "coaching");
    foreignId = await makeInstitute(repBId, "foreign school");

    /*
     * Rep A at the worked institute:
     *   1 May   08:00 -> 18:00  BEFORE the window — all-time only
     *   4 May   09:30 -> 11:00  a meeting
     *   6 May   09:00 -> 10:00  a session Done, 40 students   ┐ TWO ON ONE DATE
     *   6 May   14:00 -> 15:30  a campus visit Done           ┘
     *  10 May   10:00 -> 11:30  a meeting, the LAST in range, follow-up 1 June
     *  14 May   08:00 -> 18:00  AFTER the window — all-time only
     * plus an arrival on 8 May that was NEVER LOGGED, and two filed calls.
     */
    await makeArrival({
      member: repAId, institute: workedId, date: BEFORE,
      checkinAt: `${BEFORE}T02:30:00Z`, checkoutAt: `${BEFORE}T12:30:00Z`,
      visit: { activity: "meeting", students: 999, remarks: "Before the window." },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: FROM,
      checkinAt: `${FROM}T04:00:00Z`, checkoutAt: `${FROM}T05:30:00Z`,
      visit: { activity: "meeting", remarks: "Met the principal." },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: "2026-05-06",
      checkinAt: "2026-05-06T03:30:00Z", checkoutAt: "2026-05-06T04:30:00Z",
      purpose: "Complete a session",
      visit: {
        activity: "session", lifecycle: "Done", students: 40,
        remarks: "Ran the session for class 12.",
        reportedAt: "2026-05-06T04:30:00Z",
      },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: "2026-05-06",
      checkinAt: "2026-05-06T08:30:00Z", checkoutAt: "2026-05-06T10:00:00Z",
      purpose: "Complete a campus visit",
      visit: {
        activity: "campus_visit", lifecycle: "Done",
        remarks: "Took them round.",
        reportedAt: "2026-05-06T10:00:00Z",
      },
    });
    /*
     * ⚠ AN ARRIVAL THAT WAS NEVER LOGGED. This is the "uncompleted visit" the
     * brief says must not count: the rep checked in, checked out and never filed
     * the visit, so there is no `visits` row. Its times are deliberately the
     * EARLIEST check-in and the LATEST check-out of the whole fixture inside the
     * window, so if the report ever read arrivals instead of visits, columns 8
     * and 9 would both move and the failure would be unmistakable.
     */
    await makeArrival({
      member: repAId, institute: workedId, date: "2026-05-08",
      checkinAt: "2026-05-08T00:30:00Z", checkoutAt: "2026-05-08T18:30:00Z",
      purpose: "Other",
    });
    await makeArrival({
      member: repAId, institute: workedId, date: TO,
      checkinAt: `${TO}T04:30:00Z`, checkoutAt: `${TO}T06:00:00Z`,
      visit: {
        activity: "meeting",
        status: "Session scheduled",
        remarks: "Last one in the window.",
        followUp: "2026-06-01",
        reportedAt: `${TO}T06:00:00Z`,
      },
    });
    await makeArrival({
      member: repAId, institute: workedId, date: AFTER,
      checkinAt: `${AFTER}T02:30:00Z`, checkoutAt: `${AFTER}T12:30:00Z`,
      visit: { activity: "meeting", students: 999, remarks: "After the window." },
    });

    /*
     * ⚠ A VISIT WITH NO ARRIVAL TIMES AT ALL, at the coaching institute — which
     * is what a visit logged before the check-in columns existed looks like, and
     * the shape columns 8 and 9 must report as "—" rather than as 0 or a blank.
     *
     * ⚠ IT IS MADE IN TWO STEPS, AND THE SECOND ONE IS THE POINT.
     * `enforce_checkin_before_visit()` (FO009) refuses a visit with no check-in
     * on INSERT — it is a BEFORE INSERT trigger and it fires for the service role
     * too — so the only honest way to produce a visit with no arrival is to log
     * it properly and then DETACH the plan, which is exactly the state a row
     * predating 0018's `daily_plan_id` is in. An `olympiad`, so the meeting gate
     * (which fires on UPDATE as well) has nothing to say about it.
     */
    const bareplan = await service
      .from("daily_plans")
      .insert({
        member: repAId,
        institute_id: coachingId,
        date: "2026-05-05",
        purpose: "Olympiad",
        checkin_at: "2026-05-05T04:00:00Z",
        checkout_at: "2026-05-05T05:00:00Z",
        // FO012: `enforce_checkin_located()` wants a position or a reason, and
        // it fires for the service role too.
        checkin_lat: 22.5726,
        checkin_lng: 88.3639,
        checkout_lat: 22.5726,
        checkout_lng: 88.3639,
      })
      .select("id")
      .single();
    if (bareplan.error) throw bareplan.error;
    const bareVisit = await service
      .from("visits")
      .insert({
        institute_id: coachingId,
        member: repAId,
        daily_plan_id: bareplan.data.id,
        activity: "olympiad",
        date: "2026-05-05",
        photo_url: "synthetic/photo.jpg",
        status_set_to: "Session done",
        reported_at: "2026-05-05T05:00:00Z",
      })
      .select("id")
      .single();
    if (bareVisit.error) throw bareVisit.error;
    const detached = await service
      .from("visits")
      .update({ daily_plan_id: null })
      .eq("id", bareVisit.data.id);
    if (detached.error) throw detached.error;

    /*
     * ⚠ TWO FILED CALLS AT THE UNTOUCHED INSTITUTE, and nothing else there. A
     * call is not a visit, so that institute must be ABSENT from the report
     * entirely — not a row reading 2, and not a row of dashes.
     */
    await makeCall({ member: repAId, institute: untouchedId, reportedAt: `${FROM}T06:00:00Z` });
    await makeCall({ member: repAId, institute: untouchedId, reportedAt: "2026-05-07T06:00:00Z" });
    // And one at the worked institute, which must not move its Total Visits.
    await makeCall({ member: repAId, institute: workedId, reportedAt: "2026-05-07T06:00:00Z" });

    /*
     * ⚠ REP B, AT THE SAME CAMPUS: their own institute, and a visit of B's OWN
     * at A's institute. That second one is the sharp case — the institute is
     * A's, so it is in A's report, and the VISIT is B's, so none of A's figures
     * may move.
     */
    await makeArrival({
      member: repBId, institute: foreignId, date: FROM,
      checkinAt: `${FROM}T04:00:00Z`, checkoutAt: `${FROM}T07:00:00Z`,
      visit: { activity: "meeting", students: 500, remarks: "B's own school." },
    });
    /*
     * ⚠ AND A FILED CALL OF B's AT A's INSTITUTE, which is the sharpest shape
     * that is actually REACHABLE. An ARRIVAL is not: `daily_plans` refuses a
     * plan row at an institute owned by somebody else ("That institute belongs
     * to another rep"), and FO009 then refuses a visit with no arrival — so a
     * colleague cannot put a visit at your institute at all, which 1e asserts
     * directly. A call has no such guard, so this is the row that could leak.
     */
    await makeCall({ member: repBId, institute: workedId, reportedAt: "2026-05-09T06:00:00Z" });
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
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  /** The report through the REAL model, under one rep's own session. */
  const report = (
    client: SupabaseClient,
    filters: VisitActivityFilters = ALL_TIME,
    institute?: string | null,
  ) =>
    getVisitActivityReport(
      client,
      // The search is the fixture's tag, so a shared database's other rows
      // cannot drift into an assertion.
      { ...filters, q: filters.q || tag },
      institute,
    );

  const named = (rows: readonly VisitActivityRow[], needle: string) =>
    rows.find((row) => row.name.includes(needle));
  const shortNames = (rows: readonly VisitActivityRow[]) =>
    rows.map((row) => row.name.replace(`${tag} `, "")).sort();

  /* ------------------------------------------------------------------ */
  /* 1. Rep scoping                                                      */
  /* ------------------------------------------------------------------ */

  it("1a. gives a rep their own visited institutes and nobody else's", async () => {
    const result = await report(repA);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    /*
     * ⚠ "untouched school" IS ABSENT, AND THAT IS THE ONE-ROW-PER-VISITED-
     * INSTITUTE RULE. It is A's institute and it has two filed CALLS against it
     * — so a report that counted calls, or that left-joined the registry, would
     * show it. Neither does.
     */
    expect(shortNames(result.data.rows)).toEqual([
      "hilltop coaching",
      "worked school",
    ]);
    expect(named(result.data.rows, "foreign school")).toBeUndefined();
    expect(result.data.total).toBe(2);
  });

  /**
   * ⚠ SQL-DENIED, NOT HIDDEN. Naming another rep's institute id explicitly is
   * the only thing `p_institute` could be abused for, and `registered_by = v_me`
   * sits above it in the same WHERE clause — so the answer is no rows and no
   * visits, not that institute's. A test that only checked the on-screen list
   * would pass against a function that happily returned it to a drill-down.
   */
  it("1b. returns nothing when a rep names another rep's institute", async () => {
    const result = await report(repA, ALL_TIME, foreignId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.rows).toHaveLength(0);
    expect(result.data.visits).toHaveLength(0);
    expect(result.data.visitCount).toBe(0);
  });

  it("1c. refuses a non-rep outright, with 42501", async () => {
    const { error } = await adminClient.rpc("rep_visit_activity_report", {
      p_from: null, p_to: null, p_search: tag,
      p_type: null, p_status: null, p_institute: null,
    });
    expect(error?.code).toBe("42501");
  });

  it("1d. does not let rep B see rep A's institutes", async () => {
    const result = await report(repB);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(shortNames(result.data.rows)).toEqual(["foreign school"]);
  });

  /**
   * ⚠ THE SHARP CASE, AND IT TURNS OUT TO BE TWO RULES RATHER THAN ONE.
   * `institutes_select` lets B read A's institute, so a report scoped only by
   * the institute's owner would hand B a row for it. The mirror case — B's work
   * folding into A's figures — cannot be built as an ARRIVAL at all: `daily_plans`
   * refuses a plan row at an institute owned by somebody else, and FO009 then
   * refuses a visit with no arrival. So `member = v_me` in 0106 is belt to that
   * rule's braces, and this test asserts both: the database's refusal, and the
   * one shape that IS reachable (a filed call) moving nothing.
   */
  it("1e. cannot be given another rep's work, and is not given another rep's institute", async () => {
    // The database's own refusal, which is what makes a colleague's arrival
    // impossible rather than merely filtered out.
    const colleaguePlan = await service.from("daily_plans").insert({
      member: repBId,
      institute_id: workedId,
      date: "2026-05-09",
      purpose: "First meeting",
    });
    expect(colleaguePlan.error?.message).toContain("belongs to another rep");

    const a = await report(repA);
    const b = await report(repB);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    // B's filed call at A's institute on 9 May moves none of A's figures...
    const worked = named(a.data.rows, "worked school")!;
    expect(worked.totalVisits).toBe(6);
    expect(worked.visitDates).not.toContain("2026-05-09");
    // ...and B's own report does not list A's institute at all.
    expect(named(b.data.rows, "worked school")).toBeUndefined();
  });

  /* ------------------------------------------------------------------ */
  /* 2. Completed visits only                                            */
  /* ------------------------------------------------------------------ */

  it("2a. counts completed visits only — not calls, not an unlogged arrival", async () => {
    const result = await report(repA, RANGED);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;

    /*
     * Four logged visits in the window: 4 May, 6 May twice, 10 May. In the same
     * window there are also one filed CALL (7 May) and one ARRIVAL nobody logged
     * (8 May). Five would mean the arrival counted; six would mean the call did.
     */
    expect(worked.totalVisits).toBe(4);
    expect(worked.visitDates).toEqual([
      "2026-05-04",
      "2026-05-06",
      "2026-05-06",
      "2026-05-10",
    ]);
    // Neither the call's day nor the unlogged arrival's appears.
    expect(worked.visitDates).not.toContain("2026-05-07");
    expect(worked.visitDates).not.toContain("2026-05-08");
  });

  /**
   * ⚠ AN INSTITUTE WITH CALLS AND NO VISITS IS NOT A ROW. The brief says a call
   * must not count; the strongest form of that is that two calls and nothing
   * else produce no row at all rather than a row reading 2 — or a row of dashes
   * under a Total Visits of 0, which would open an empty drill-down.
   */
  it("2b. gives an institute with only calls no row at all", async () => {
    const result = await report(repA);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(named(result.data.rows, "untouched school")).toBeUndefined();
  });

  it("2c. counts two completed visits on one date as two, and lists the date twice", async () => {
    const result = await report(repA, RANGED);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;
    const sixth = worked.visitDates!.filter((date) => date === "2026-05-06");
    expect(sixth).toHaveLength(2);
    // And the cell on screen says it twice too.
    const cell = VISIT_ACTIVITY_COLUMNS.find((c) => c.key === "visitDates")!;
    expect(cell.text(worked)).toBe(
      "4 May 2026, 6 May 2026, 6 May 2026, 10 May 2026",
    );
  });

  /* ------------------------------------------------------------------ */
  /* 3. The figures each column claims                                   */
  /* ------------------------------------------------------------------ */

  it("3a. lists the dates chronologically", async () => {
    const result = await report(repA);
    if (!result.ok) return;
    const dates = named(result.data.rows, "worked school")!.visitDates!;
    expect([...dates]).toEqual([...dates].sort());
    // All time: the 1 May and 14 May visits are in, which the window excluded.
    expect(dates[0]).toBe(BEFORE);
    expect(dates[dates.length - 1]).toBe(AFTER);
  });

  it("3b. takes Last Visit Date and Status from the most recent completed visit", async () => {
    const result = await report(repA, RANGED);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;
    expect(worked.lastVisitDate).toBe(TO);
    // The 10 May visit set "Session scheduled"; every other one set "Session done".
    expect(worked.lastVisitStatus).toBe("Session scheduled");
  });

  /**
   * ⚠ THE EARLIEST AND THE LATEST OF THE COUNTED VISITS, NOT OF EVERY ARRIVAL.
   * The 8 May arrival nobody logged is both the earliest check-in (00:30 UTC)
   * and the latest check-out (18:30 UTC) inside the window — so if either column
   * read arrivals rather than completed visits, both would land on 8 May.
   */
  it("3c. takes First Check-in and Last Check-out from completed visits only", async () => {
    const result = await report(repA, RANGED);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;
    expect(worked.firstCheckinAt).toContain("2026-05-04T04:00:00");
    expect(worked.lastCheckoutAt).toContain("2026-05-10T06:00:00");
  });

  it("3d. reports the next follow-up without a date range narrowing it", async () => {
    const result = await report(repA, RANGED);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;
    // ⚠ 1 June is OUTSIDE the 4-10 May window. "Next" is about the future, so a
    // window over past visits must not hide it.
    expect(worked.nextFollowUpDate).toBe("2026-06-01");
  });

  /* ------------------------------------------------------------------ */
  /* 4. The range, and All Time as the default                           */
  /* ------------------------------------------------------------------ */

  it("4a. shows the full history under All Time", async () => {
    const result = await report(repA, ALL_TIME);
    if (!result.ok) return;
    const worked = named(result.data.rows, "worked school")!;
    // Six: the four in the window plus 1 May and 14 May.
    expect(worked.totalVisits).toBe(6);
    expect(worked.visitDates).toHaveLength(6);
    expect(worked.firstCheckinAt).toContain(`${BEFORE}T02:30:00`);
    expect(worked.lastCheckoutAt).toContain(`${AFTER}T12:30:00`);
  });

  it("4b. narrows every figure together when a range is applied", async () => {
    const all = await report(repA, ALL_TIME);
    const ranged = await report(repA, RANGED);
    if (!all.ok || !ranged.ok) return;
    const a = named(all.data.rows, "worked school")!;
    const r = named(ranged.data.rows, "worked school")!;

    expect(a.totalVisits).toBe(6);
    expect(r.totalVisits).toBe(4);
    expect(a.lastVisitDate).toBe(AFTER);
    expect(r.lastVisitDate).toBe(TO);
    // The dates listed and the count always agree, in both modes.
    expect(a.visitDates).toHaveLength(a.totalVisits);
    expect(r.visitDates).toHaveLength(r.totalVisits);
  });

  it("4c. drops an institute whose only visits fall outside the range", async () => {
    const result = await report(repA, {
      ...EMPTY_VISIT_ACTIVITY_FILTERS,
      from: "2026-05-09",
      to: "2026-05-11",
    });
    if (!result.ok) return;
    // The coaching institute's one visit is 5 May; only the worked school is in.
    expect(shortNames(result.data.rows)).toEqual(["worked school"]);
  });

  it("4d. refuses a reversed range with a sentence rather than an empty report", async () => {
    const result = await report(repA, {
      ...EMPTY_VISIT_ACTIVITY_FILTERS,
      from: TO,
      to: FROM,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("To date must not be before");
  });

  /* ------------------------------------------------------------------ */
  /* 5. The other filters                                                */
  /* ------------------------------------------------------------------ */

  it("5a. searches by institute name", async () => {
    const result = await report(repA, { ...ALL_TIME, q: `${tag} hilltop` });
    if (!result.ok) return;
    expect(shortNames(result.data.rows)).toEqual(["hilltop coaching"]);
  });

  it("5b. filters by institute type", async () => {
    const result = await report(repA, { ...ALL_TIME, type: "coaching" });
    if (!result.ok) return;
    expect(shortNames(result.data.rows)).toEqual(["hilltop coaching"]);
  });

  it("5c. refuses an institute type that is not one of the three", async () => {
    const { error } = await repA.rpc("rep_visit_activity_report", {
      p_from: null, p_to: null, p_search: tag,
      p_type: "university", p_status: null, p_institute: null,
    });
    expect(error?.code).toBe("22023");
  });

  /**
   * ⚠ THE STATUS FILTER NARROWS ROWS, NEVER HISTORY. The worked school's LAST
   * visit set "Session scheduled", so it survives that filter — and its Total
   * Visits must still be every visit, not just the ones that set that status.
   * Narrowing the visits themselves is how a drill-down comes to disagree with
   * the figure that opened it.
   */
  it("5d. filters on the last visit's status without changing the counts", async () => {
    const scheduled = await report(repA, { ...RANGED, status: "Session scheduled" });
    const done = await report(repA, { ...RANGED, status: "Session done" });
    if (!scheduled.ok || !done.ok) return;

    expect(shortNames(scheduled.data.rows)).toEqual(["worked school"]);
    expect(named(scheduled.data.rows, "worked school")!.totalVisits).toBe(4);
    // The coaching institute's only visit set "Session done" and is its last.
    expect(shortNames(done.data.rows)).toEqual(["hilltop coaching"]);
  });

  /* ------------------------------------------------------------------ */
  /* 6. The drill-down                                                   */
  /* ------------------------------------------------------------------ */

  it("6a. lists exactly the visits behind the Total Visits cell", async () => {
    const grid = await report(repA, RANGED);
    if (!grid.ok) return;
    const worked = named(grid.data.rows, "worked school")!;

    const panel = await report(repA, RANGED, worked.id);
    expect(panel.ok).toBe(true);
    if (!panel.ok) return;

    // ⚠ THE COUNT THE PANEL REPORTS IS THE FIGURE THAT OPENED IT. The mismatch
    // notice in the panel exists for the day this stops being true.
    expect(panel.data.visitCount).toBe(worked.totalVisits);
    expect(panel.data.visits).toHaveLength(worked.totalVisits);
    expect(panel.data.visits.map((visit) => visit.date)).toEqual(worked.visitDates);
    // Chronological, and the two on one date are both there and distinguishable.
    expect(panel.data.visits.map((visit) => visit.activity)).toEqual([
      "meeting",
      "session",
      "campus_visit",
      "meeting",
    ]);
  });

  it("6b. carries the grid's own row alongside the visits", async () => {
    const grid = await report(repA, RANGED);
    if (!grid.ok) return;
    const worked = named(grid.data.rows, "worked school")!;
    const panel = await report(repA, RANGED, worked.id);
    if (!panel.ok) return;
    expect(shortNames(panel.data.rows)).toEqual(["worked school"]);
  });

  it("6c. builds no visits payload for the grid itself", async () => {
    const grid = await report(repA, RANGED);
    if (!grid.ok) return;
    // Migration 0106 §2e: the payload is behind `p_institute is not null`, so a
    // grid read pays for none of it.
    expect(grid.data.visits).toEqual([]);
    expect(grid.data.visitCount).toBeNull();
  });

  /* ------------------------------------------------------------------ */
  /* 7. Absences, and the sheet                                          */
  /* ------------------------------------------------------------------ */

  it('7a. reads "—" where a check-in, check-out or follow-up is absent', async () => {
    const result = await report(repA);
    if (!result.ok) return;
    const coaching = named(result.data.rows, "hilltop coaching")!;

    expect(coaching.firstCheckinAt).toBeNull();
    expect(coaching.lastCheckoutAt).toBeNull();
    expect(coaching.nextFollowUpDate).toBeNull();

    const text = VISIT_ACTIVITY_COLUMNS.map((column) => column.text(coaching));
    expect(text[7]).toBe(MISSING);
    expect(text[8]).toBe(MISSING);
    expect(text[9]).toBe(MISSING);
    // And the visit it DOES have is still counted and still dated.
    expect(text[4]).toBe("1");
    expect(text[5]).toBe("5 May 2026");
  });

  it("7b. names the rep on every row", async () => {
    const result = await report(repA);
    if (!result.ok) return;
    for (const row of result.data.rows) {
      expect(row.repName).toContain(tag);
    }
  });

  /**
   * ⚠ THE EXPORT IS BUILT FROM THE SAME ROWS THE SCREEN RENDERS, so this is the
   * end-to-end check that the file and the table cannot disagree: real rows out
   * of Postgres, through the real sheet builder, compared cell for cell against
   * the real column list.
   */
  it("7c. exports the same ten columns and the same rows", async () => {
    const result = await report(repA, RANGED);
    if (!result.ok) return;

    const { rows: grid, headerRow } = visitActivitySheetRows(result.data.rows, [
      "a range",
    ]);
    expect(grid[headerRow]).toEqual(
      VISIT_ACTIVITY_COLUMNS.map((column) => column.label),
    );
    // One body row per institute, and no more.
    expect(grid).toHaveLength(headerRow + 1 + result.data.rows.length);

    const worked = result.data.rows.findIndex((row) =>
      row.name.includes("worked school"),
    );
    const line = grid[headerRow + 1 + worked]!;
    expect(line[1]).toBe(named(result.data.rows, "worked school")!.name);
    expect(line[3]).toBe("4 May 2026, 6 May 2026, 6 May 2026, 10 May 2026");
    expect(line[4]).toBe(4);
    expect(line[7]).toBe("2026-05-04 09:30");
  });
});
