import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildFieldActivityModel } from "@/lib/field-activity-report";
import { readVisitHistoryRows, shapeVisitHistory } from "@/lib/visit-history";

/**
 * Migrations 0080 and 0093 — their behavioural half.
 *
 * ⚠ 0093 MOVED THE REP FILTER FROM ONE ID TO A SET, which is why the grid is
 * called with `p_reps: [...]` throughout rather than `p_rep:`. The five points
 * below are 0080's and are unchanged; the `p_reps` describe block adds a sixth,
 * and it is the one whose failure is silent in both directions — an empty array
 * that matches nothing blanks the whole report, and a Total drill-down that
 * ignores the selection contradicts the figure it opened from. Neither raises
 * anywhere, which is what this suite is for.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0080's own
 * DO-block proves the SHAPE — that both functions are INVOKER and STABLE, that
 * the predicate text is still in both bodies, that anon holds nothing. None of
 * that proves the BEHAVIOUR, and the behaviour is the whole feature:
 *
 *   1. THE COUNTING RULE, against real arrivals in every state a daily_plans
 *      row can be in. Option A counts one row per arrival where
 *      `cancelled_at is null and checkout_at is not null`, which must agree
 *      exactly with `countHeldVisits()` on the Dashboard — including the part
 *      that is easy to get wrong, that `checkout_missing = true` does NOT
 *      count even though `plan_visit_status()` calls it "Completed".
 *
 *   2. THE DENSE GRID. A rep with no arrivals on a date still has a row. That
 *      cannot be seen from a unit test because it is `cross join` behaviour,
 *      and it is the cell a supervisor most wants to see.
 *
 *   3. SCOPE. A team lead sees their own reps and nobody else's; an admin sees
 *      everyone; a rep is refused outright. Three authenticated sessions in
 *      three roles asking the same question and getting three answers — the
 *      reason this file exists at all.
 *
 *   4. THE COUNT-MATCH INVARIANT. `field_activity_detail()` must return
 *      EXACTLY as many rows as the grid counted. One arrival carrying TWO
 *      visits is seeded specifically to break a plain join, which is what the
 *      LATERAL is there to prevent.
 *
 * SELF-SKIPPING, like `leads.test.ts` and `purpose-campuses.test.ts`: without
 * the three environment variables there is no project to talk to, so the suite
 * skips rather than failing. That is what keeps CI honest.
 *
 * ⚠ RUN IT AGAINST A LOCAL SUPABASE ONLY. Everything it creates is tagged and
 * removed in `afterAll`, and it reads nothing it did not write — every
 * assertion is filtered to this run's own rep ids, because an admin's grid
 * legitimately contains every rep in the database and a previous suite's
 * leftovers must not be able to move a number here.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:fieldact:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/**
 * Three consecutive days, fixed rather than relative to today.
 *
 * A range anchored on `todayISO()` would make the suite's meaning depend on
 * when it runs, and the one thing worse than a flaky test is a flaky test
 * about dates. Nothing here reads "today" — `daily_plans.date` is written
 * explicitly and 0080 buckets on that column.
 */
const D1 = "2026-11-02";
const D2 = "2026-11-03";
const D3 = "2026-11-04";
const DATES = [D1, D2, D3];

/** Outside the range, to prove `between` is doing something. */
const D0 = "2026-11-01";

const BOARDS = ["CBSE"];
/**
 * A CLOSED status, so `enforce_follow_up_when_open` (FO016) does not demand a
 * follow-up date on a fixture that is not about follow-ups. The same choice
 * and the same reasoning as `SETUP_STATUS` in rules.test.ts.
 */
const SETUP_STATUS = "Session done";

/** An IST wall-clock time on a given day, as the instant it actually is. */
const ist = (date: string, hhmm: string) => `${date}T${hhmm}:00+05:30`;

interface GridRow {
  rep_id: string;
  rep_name: string | null;
  campus_id: string | null;
  the_date: string;
  meetings: number;
  in_progress: number;
  first_checkin: string | null;
  last_checkout: string | null;
  working_status: string | null;
}

interface DetailRow {
  /** Present in both modes, so a panel never branches on which opened it. */
  rep_id: string;
  rep_name: string | null;
  plan_id: string;
  visit_id: string | null;
  the_date: string;
  institute_name: string | null;
  purpose: string;
  checkin_at: string | null;
  checkout_at: string | null;
  duration_mins: number | null;
  visit_status: string | null;
  status_set_to: string | null;
  remarks: string | null;
  follow_up_date: string | null;
  /* ---- Migration 0094: the institute behind the arrival ------------------ */
  institute_id: string | null;
  institute_type: string | null;
  checkin_lat: number | null;
  checkin_lng: number | null;
  checkin_accuracy: number | null;
  checkin_location_manual: boolean | null;
  checkin_manual_reason: string | null;
  checkout_lat: number | null;
  checkout_lng: number | null;
  checkout_accuracy: number | null;
  institute_visit_count: number | null;
}

suite("0080/0093 field_activity_report and field_activity_detail", () => {
  const users: string[] = [];
  const campuses: string[] = [];
  const institutes: string[] = [];

  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let otherLead: SupabaseClient;
  let repAClient: SupabaseClient;

  let campusA = "";
  let campusB = "";
  let leadId = "";
  let otherLeadId = "";
  let repA = "";
  let repB = "";
  let repC = "";
  let repX = "";

  /** institute ids, keyed "<rep>:<n>". */
  const inst: Record<string, string> = {};
  /** the plan row this suite hangs its two-visit arrival off. */
  let twoVisitPlan = "";

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
    label: string,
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

    const profile = await service
      .from("profiles")
      .upsert({ id, name: `${tag} ${label}`, role, campus_id: campusId });
    if (profile.error) throw profile.error;

    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  const makeCampus = async (label: string) => {
    const { data, error } = await service
      .from("campuses")
      .insert({ name: `${tag} ${label}`, city: "Ahmedabad" })
      .select("id")
      .single();
    if (error) throw error;
    campuses.push(data.id as string);
    return data.id as string;
  };

  /**
   * An institute OWNED by the rep who will visit it.
   *
   * ⚠ NOT OPTIONAL, and not a style choice. `enforce_plan_institute_owned`
   * (FO026) refuses any plan row whose institute's `registered_by` is not the
   * planner, and the service-role client leaves the column's `default
   * auth.uid()` as null — which matches nobody. The same trap rules.test.ts
   * documents at length on its own `makeInstitute`.
   */
  const makeInstitute = async (owner: string, campusId: string, label: string) => {
    const { data, error } = await service
      .from("institutes")
      .insert({
        name: `${tag} ${label}`,
        type: "school",
        boards: BOARDS,
        campus_id: campusId,
        registered_by: owner,
      })
      .select("id")
      .single();
    if (error) throw new Error(`institute(${label}): ${error.message}`);
    institutes.push(data.id as string);
    return data.id as string;
  };

  /**
   * One arrival, inserted in its FINAL state in a single statement.
   *
   * ⚠ EVERY TIMESTAMP GOES IN AT INSERT TIME, and that is forced rather than
   * tidy. `guard_checkin_final`, `guard_checkout_final` and
   * `guard_checkout_missing` are all `before update of <that column>` and each
   * refuses to let its column be changed after the fact — so a fixture that
   * inserted a plan row and then "checked it in" would be writing the one
   * sequence the schema exists to forbid.
   *
   * `checkin_lat`/`lng` whenever there is a check-in: `enforce_checkin_located`
   * (FO012) has no service-role exception, deliberately.
   */
  const arrival = async (opts: {
    member: string;
    instituteId: string;
    date: string;
    purpose?: string;
    checkin?: string;
    checkout?: string;
    checkoutMissing?: boolean;
    cancelled?: boolean;
  }) => {
    const row: Record<string, unknown> = {
      member: opts.member,
      date: opts.date,
      institute_id: opts.instituteId,
      purpose: opts.purpose ?? `${tag} fixture`,
    };
    if (opts.checkin) {
      row.checkin_at = opts.checkin;
      row.checkin_lat = 23.0225;
      row.checkin_lng = 72.5714;
    }
    if (opts.checkout) row.checkout_at = opts.checkout;
    if (opts.checkoutMissing) row.checkout_missing = true;
    if (opts.cancelled) row.cancelled_at = new Date().toISOString();

    const { data, error } = await service
      .from("daily_plans")
      .insert(row)
      .select("id")
      .single();
    if (error) throw new Error(`arrival(${opts.date}): ${error.message}`);
    return data.id as string;
  };

  /**
   * A visit hung off an arrival. Rule 12 needs a photo, FO024 a status, FO009
   * an arrival at that (member, date, institute) — all three satisfied here.
   */
  const visit = async (opts: {
    member: string;
    instituteId: string;
    date: string;
    planId: string;
    remarks?: string;
  }) => {
    const { data, error } = await service
      .from("visits")
      .insert({
        member: opts.member,
        institute_id: opts.instituteId,
        date: opts.date,
        daily_plan_id: opts.planId,
        activity: "meeting",
        status_set_to: SETUP_STATUS,
        photo_url: `${opts.member}/${crypto.randomUUID()}.jpg`,
        employee_remarks: opts.remarks ?? `${tag} remarks`,
      })
      .select("id")
      .single();
    if (error) throw new Error(`visit(${opts.date}): ${error.message}`);
    return data.id as string;
  };

  /**
   * Put rep A's D3 arrival back in the OPEN state, if something closed it.
   *
   * ⚠ A GLOBAL SWEEP CAN REACH THIS SUITE'S FIXTURE, and that is why this
   * exists. `sweep_open_checkins()` sets `checkout_missing` on EVERY arrival
   * with `date < app_today()` — it takes no member and no range — and
   * `rules.test.ts` calls it four times. Vitest runs the two files in
   * parallel, so an open arrival seeded here on a fixed past date is closed
   * out from under the three assertions that depend on it, and the failure
   * looks like a counting bug rather than a scheduling one.
   *
   * DELETE AND RE-INSERT rather than un-setting the flag: `guard_checkin_final`
   * refuses to let `checkin_at` change and `guard_checkout_missing` (FO020)
   * owns `checkout_missing`, so re-opening a swept row is exactly what the
   * schema is built to prevent. A fresh row is the supported way, and the
   * delete keeps `enforce_one_open_visit` (FO013) satisfied.
   *
   * Idempotent: with nothing swept it deletes one open row and inserts an
   * identical one, so a serial run behaves exactly as it did before.
   */
  const reopenRepAOnD3 = async () => {
    await service
      .from("daily_plans")
      .delete()
      .eq("member", repA)
      .eq("date", D3)
      .eq("institute_id", inst["A:1"]);
    await arrival({
      member: repA,
      instituteId: inst["A:1"],
      date: D3,
      checkin: ist(D3, "09:30"),
    });
  };

  /**
   * ⚠ `p_reps`, AN ARRAY, SINCE MIGRATION 0093. The grid took one `p_rep uuid`
   * and now takes the SET the reader ticked, because the Representative filter
   * is a multi-select. Every call below that used to pass `{ p_rep: repA }`
   * passes `{ p_reps: [repA] }`; the single-rep cases are unchanged in meaning
   * and are deliberately left as one-element arrays rather than being rewritten
   * into subset cases, so what they prove is still what they proved.
   *
   * ⚠ NULL AND `[]` MUST BEHAVE IDENTICALLY — both mean "every rep in scope",
   * which is the screen's DEFAULT. `pr.id = any('{}')` is false in SQL, so the
   * RPC's `cardinality(p_reps) = 0` clause is the only thing standing between a
   * cleared filter and a completely blank grid, and it raises nothing if it is
   * ever dropped. The `p_reps` describe block below pins both.
   */
  const grid = async (
    client: SupabaseClient,
    args: Partial<{
      p_from: string;
      p_to: string;
      p_campus: string | null;
      p_team_lead: string | null;
      p_reps: string[] | null;
    }> = {},
  ) =>
    client.rpc("field_activity_report", {
      p_from: D1,
      p_to: D3,
      p_campus: null,
      p_team_lead: null,
      p_reps: null,
      ...args,
    });

  /** Only this run's reps. An admin's grid holds every rep in the database. */
  const ours = (rows: GridRow[]) =>
    rows.filter((r) => [repA, repB, repC, repX].includes(r.rep_id));

  const cellsFor = (rows: GridRow[], repId: string) =>
    Object.fromEntries(
      rows.filter((r) => r.rep_id === repId).map((r) => [r.the_date, r]),
    ) as Record<string, GridRow>;

  beforeAll(async () => {
    campusA = await makeCampus("campus A");
    campusB = await makeCampus("campus B");

    // An admin has no campus (FO021); a team lead and a rep each have one.
    const adminUser = await makeUser("admin", "admin", null);
    admin = adminUser.client;
    const leadUser = await makeUser("team_lead", "lead", campusA);
    lead = leadUser.client;
    leadId = leadUser.id;
    const otherLeadUser = await makeUser("team_lead", "other lead", campusA);
    otherLead = otherLeadUser.client;
    otherLeadId = otherLeadUser.id;

    /*
     * Three reps under `lead`, and the second is on ANOTHER CAMPUS — which is
     * what makes p_campus a question worth asking rather than a synonym for
     * p_team_lead. A team lead reaches across campuses since 0061.
     */
    const a = await makeUser("rep", "rep A", campusA);
    const b = await makeUser("rep", "rep B", campusB);
    const c = await makeUser("rep", "rep C", campusA);
    const x = await makeUser("rep", "rep X other team", campusA);
    repAClient = a.client;
    repA = a.id;
    repB = b.id;
    repC = c.id;
    repX = x.id;

    const teamed = await service
      .from("profiles")
      .update({ team_lead_id: leadId })
      .in("id", [repA, repB, repC]);
    if (teamed.error) throw teamed.error;

    const otherTeamed = await service
      .from("profiles")
      .update({ team_lead_id: otherLeadId })
      .eq("id", repX);
    if (otherTeamed.error) throw otherTeamed.error;

    inst["A:1"] = await makeInstitute(repA, campusA, "A school 1");
    inst["A:2"] = await makeInstitute(repA, campusA, "A school 2");
    inst["B:1"] = await makeInstitute(repB, campusB, "B school 1");
    inst["B:2"] = await makeInstitute(repB, campusB, "B school 2");
    inst["X:1"] = await makeInstitute(repX, campusA, "X school 1");

    /*
     * ⚠ ONE SCHOOL, TWO REPS, ACROSS A REASSIGNMENT. This is the fixture 0094's
     * `institute_visit_count` exists to be asked about, and it is the only way
     * to see that the count is RLS-SCOPED rather than a grand total: an
     * institute with arrivals by a rep `lead` supervises AND by one they do
     * not, so an admin's lifetime count for it is strictly higher than that
     * lead's. Without a shared institute the two numbers would agree by
     * accident and the test would prove nothing.
     *
     * ⚠ AND IT HAS TO GO THROUGH A REASSIGNMENT, because an institute belongs
     * to exactly one rep at a time: `guard_plan_assignment` (FO023, 0028)
     * refuses an arrival whose institute's `registered_by` is somebody else,
     * and the service role is not exempt. Two reps can only ever have arrivals
     * at the same school if the school CHANGED HANDS between them - which is an
     * ordinary, supported operation ("Reassign it to this rep first") and is
     * exactly the history that makes an admin's count and a lead's differ in
     * production.
     *
     * ⚠ BOTH ARRIVALS ON D0, OUTSIDE THE REPORT'S RANGE, and deliberately so.
     * Neither may move a single number any other assertion in this file reads -
     * every one of them is D1..D3 - while both still count towards a LIFETIME
     * figure, which has no date bound. So the pair proves the scoping and the
     * absence of a range at once.
     *
     * ⚠ AND BEFORE REP A's AND REP B's OWN ARRIVALS, because
     * `enforce_one_open_visit` (FO013) refuses a check-in while that member
     * holds any other open one. Rep B's open row does not exist yet here;
     * inserting this after their section would be refused.
     */
    inst["SHARED"] = await makeInstitute(repX, campusA, "shared school");
    await arrival({
      member: repX,
      instituteId: inst["SHARED"],
      date: D0,
      checkin: ist(D0, "08:00"),
      checkout: ist(D0, "09:00"),
    });
    const handover = await service
      .from("institutes")
      .update({ registered_by: repB })
      .eq("id", inst["SHARED"]);
    if (handover.error) throw new Error(`handover: ${handover.error.message}`);
    await arrival({
      member: repB,
      instituteId: inst["SHARED"],
      date: D0,
      checkin: ist(D0, "10:00"),
      checkout: ist(D0, "11:00"),
    });

    /*
     * ⚠ THE ORDER OF THESE INSERTS MATTERS, in one specific way.
     * `enforce_one_open_visit` (FO013) refuses a check-in while the same
     * member holds ANY other open arrival, so each rep's single open row goes
     * in LAST. The `checkout_missing` row is not "open" by that trigger's
     * definition (it tests `checkout_missing = false`) and so does not block
     * it — which is itself part of what this suite is pinning.
     */

    /* ---- rep A ------------------------------------------------------- */
    // D1: two COMPLETED arrivals, at two institutes. 0033 allows this and the
    // report must count both — one arrival, one meeting, twice.
    await arrival({
      member: repA,
      instituteId: inst["A:1"],
      date: D1,
      purpose: `${tag} first meeting`,
      checkin: ist(D1, "09:15"),
      checkout: ist(D1, "11:00"),
    });
    await arrival({
      member: repA,
      instituteId: inst["A:2"],
      date: D1,
      checkin: ist(D1, "14:00"),
      checkout: ist(D1, "15:30"),
    });

    // D2: one COMPLETED, plus one swept arrival (checkout_missing). The swept
    // one must NOT count, and must not read as still in progress either.
    twoVisitPlan = await arrival({
      member: repA,
      instituteId: inst["A:1"],
      date: D2,
      checkin: ist(D2, "10:00"),
      checkout: ist(D2, "10:45"),
    });
    await arrival({
      member: repA,
      instituteId: inst["A:2"],
      date: D2,
      checkin: ist(D2, "16:00"),
      checkoutMissing: true,
    });

    // D3: a CANCELLED arrival and an OPEN one. Neither counts; the open one
    // still starts rep A's field day, which is the asymmetry 0080 states.
    await arrival({
      member: repA,
      instituteId: inst["A:2"],
      date: D3,
      cancelled: true,
    });
    await arrival({
      member: repA,
      instituteId: inst["A:1"],
      date: D3,
      checkin: ist(D3, "09:30"),
    });

    /* ---- rep B ------------------------------------------------------- */
    await arrival({
      member: repB,
      instituteId: inst["B:1"],
      date: D1,
      checkin: ist(D1, "08:00"),
      checkout: ist(D1, "09:00"),
    });
    // D2: SCHEDULED only — planned, never arrived at. No meeting, and no
    // first_checkin, which is the difference from an open arrival.
    await arrival({ member: repB, instituteId: inst["B:1"], date: D2 });
    await arrival({
      member: repB,
      instituteId: inst["B:1"],
      date: D3,
      checkin: ist(D3, "11:00"),
      checkout: ist(D3, "12:00"),
    });
    await arrival({
      member: repB,
      instituteId: inst["B:2"],
      date: D3,
      checkin: ist(D3, "13:00"),
      checkout: ist(D3, "14:00"),
    });

    // Outside the range entirely, to prove `between` narrows.
    await arrival({
      member: repB,
      instituteId: inst["B:2"],
      date: D0,
      checkin: ist(D0, "09:00"),
      checkout: ist(D0, "10:00"),
    });

    /* ---- rep C: nothing at all. The dense-grid subject. --------------- */

    /* ---- rep X, another lead's rep ------------------------------------ */
    await arrival({
      member: repX,
      instituteId: inst["X:1"],
      date: D1,
      checkin: ist(D1, "09:00"),
      checkout: ist(D1, "10:00"),
    });


    /*
     * ⚠ TWO VISITS ON ONE ARRIVAL. This is the fixture the LATERAL exists for:
     * with a plain `left join public.visits`, rep A's D2 cell would count 1 in
     * the grid and the drill-down would return 2 rows for it, and the whole
     * report would stop being trustworthy. 0033 made this shape reachable and
     * a correction filed after the fact makes it ordinary.
     */
    await visit({
      member: repA,
      instituteId: inst["A:1"],
      date: D2,
      planId: twoVisitPlan,
      remarks: `${tag} first report`,
    });
    await visit({
      member: repA,
      instituteId: inst["A:1"],
      date: D2,
      planId: twoVisitPlan,
      remarks: `${tag} corrected report`,
    });

    /*
     * ⚠ THE WORKING STATUS, on the rep who did nothing. Rep C has no arrivals
     * at all, so without this their whole row is zeroes and dashes and reads
     * as three days of absence. `in_office` on D1 and `on_leave` on D2 are the
     * two statuses that turn a cell into context; D3 is left UNRECORDED on
     * purpose, because null is a fourth answer and the grid has to keep it
     * distinct from the other three.
     *
     * Inserted by the service role, which bypasses
     * `rep_daily_status_insert`'s "a rep may only set today's own status" —
     * that policy is about who may WRITE one, and this suite is about what the
     * grid READS.
     */
    const statuses = await service.from("rep_daily_status").insert([
      { rep_id: repC, status_date: D1, status: "in_office" },
      { rep_id: repC, status_date: D2, status: "on_leave" },
      // Rep A was out working on D3 and still completed nothing — a GENUINE
      // zero, which must not be softened into context.
      { rep_id: repA, status_date: D3, status: "in_field" },
      // The other team's rep, so "a lead sees their own statuses" is askable.
      { rep_id: repX, status_date: D2, status: "on_leave" },
    ]);
    if (statuses.error) throw new Error(`statuses: ${statuses.error.message}`);
  });

  afterAll(async () => {
    if (!configured) return;
    for (const id of institutes) {
      await service.from("visits").delete().eq("institute_id", id);
      await service.from("daily_plans").delete().eq("institute_id", id);
      await service.from("institute_status_history").delete().eq("institute_id", id);
      await service.from("institutes").delete().eq("id", id);
    }
    for (const id of users) {
      await service.from("visits").delete().eq("member", id);
      await service.from("daily_plans").delete().eq("member", id);
      await service.from("rep_daily_status").delete().eq("rep_id", id);
      await service.from("profiles").update({ team_lead_id: null }).eq("id", id);
      await service.auth.admin.deleteUser(id);
    }
    for (const id of campuses) {
      await service.from("campuses").delete().eq("id", id);
    }
  });

  /* ------------------------------------------------------------------ */
  /* The counting rule                                                   */
  /* ------------------------------------------------------------------ */

  describe("the counting rule — one arrival, cancelled_at null, checkout_at set", () => {
    it("counts every state exactly as Option A says", async () => {
      // See reopenRepAOnD3: a parallel suite's global sweep can close this
      // suite's open arrival, and in_progress is asserted below.
      await reopenRepAOnD3();
      const { data, error } = await grid(admin);
      expect(error).toBeNull();
      const rows = ours((data ?? []) as GridRow[]);

      const a = cellsFor(rows, repA);
      // D1: two completed arrivals at two institutes -> 2.
      expect(a[D1].meetings).toBe(2);
      expect(a[D1].in_progress).toBe(0);
      // D2: one completed; the swept (checkout_missing) one counts as neither.
      expect(a[D2].meetings).toBe(1);
      expect(a[D2].in_progress).toBe(0);
      // D3: one cancelled, one still open. Neither is a meeting.
      expect(a[D3].meetings).toBe(0);
      expect(a[D3].in_progress).toBe(1);

      const b = cellsFor(rows, repB);
      expect(b[D1].meetings).toBe(1);
      // Scheduled and never arrived at: not a meeting, not in progress.
      expect(b[D2].meetings).toBe(0);
      expect(b[D2].in_progress).toBe(0);
      expect(b[D3].meetings).toBe(2);
    });

    /**
     * ⚠ THE ONE THAT IS EASY TO GET WRONG. `plan_visit_status()` answers
     * "Completed" for a swept arrival, and `checkout_missing` is literally
     * named for a visit that finished — so a reasonable person writing this
     * report counts it. The Dashboard's `countHeldVisits()` does not, and the
     * two must agree or a rep's own screen contradicts their supervisor's.
     */
    it("does not count a swept arrival, matching countHeldVisits", async () => {
      const { data } = await grid(admin, { p_reps: [repA], p_from: D2, p_to: D2 });
      const rows = (data ?? []) as GridRow[];
      expect(rows).toHaveLength(1);
      expect(rows[0].meetings).toBe(1);
      // And it is not hiding in in_progress either: that explicitly excludes
      // checkout_missing, or an abandoned visit would read as a rep still on
      // site weeks later.
      expect(rows[0].in_progress).toBe(0);

      // The arrival really is there and really is swept — otherwise this test
      // would pass against a database where the fixture silently failed.
      const { data: swept } = await service
        .from("daily_plans")
        .select("id")
        .eq("member", repA)
        .eq("date", D2)
        .eq("checkout_missing", true);
      expect((swept ?? []).length).toBe(1);
    });

    /**
     * ⚠ WHY THE CANCELLED FIXTURE IS A *SCHEDULED* ROW AND NOT A CHECKED-OUT
     * ONE. The spec for this report asks for "cancelled, even if checked out"
     * to be excluded — but `guard_cancelled_plan` refuses ANY row carrying
     * both `cancelled_at` and `checkin_at`, on insert and on update alike, so
     * that shape cannot exist. Since `checkout_at` requires `checkin_at`
     * (0014's `daily_plans_checkout_needs_checkin`), `cancelled_at is null` is
     * already implied by `checkout_at is not null`.
     *
     * The predicate keeps both halves anyway, because it is a copy of
     * `countHeldVisits()` which also tests both, and because the guard is a
     * trigger rather than a CHECK — the redundancy costs nothing and the day
     * the guard is relaxed it is the only thing standing there. This test
     * pins the impossibility rather than pretending to cover the case.
     */
    it("cannot even seed a cancelled arrival that was checked out", async () => {
      const attempt = await service
        .from("daily_plans")
        .insert({
          member: repA,
          date: D3,
          institute_id: inst["A:2"],
          purpose: `${tag} impossible`,
          checkin_at: ist(D3, "07:00"),
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
          checkout_at: ist(D3, "08:00"),
          cancelled_at: new Date().toISOString(),
        })
        .select("id");
      expect(attempt.error).not.toBeNull();
      expect(attempt.data).toBeNull();
    });

    it("buckets on daily_plans.date and ignores anything outside the range", async () => {
      const { data } = await grid(admin, { p_reps: [repB] });
      const rows = (data ?? []) as GridRow[];
      expect(rows.map((r) => r.the_date)).toEqual(DATES);
      // Rep B's arrival on D0 is completed, and must not appear in any cell.
      expect(rows.reduce((sum, r) => sum + r.meetings, 0)).toBe(3);
    });
  });

  /* ------------------------------------------------------------------ */
  /* The two ends of the field day                                       */
  /* ------------------------------------------------------------------ */

  describe("first_checkin and last_checkout", () => {
    it("takes the earliest arrival and the latest departure of the day", async () => {
      const { data } = await grid(admin, { p_reps: [repA] });
      const a = cellsFor((data ?? []) as GridRow[], repA);

      // D1: arrived 09:15, left 15:30 — across two separate arrivals.
      expect(Date.parse(a[D1].first_checkin!)).toBe(Date.parse(ist(D1, "09:15")));
      expect(Date.parse(a[D1].last_checkout!)).toBe(Date.parse(ist(D1, "15:30")));
    });

    /**
     * The asymmetry 0080's header states: a rep who arrived at 09:30 and never
     * closed the visit still STARTED work at 09:30, so first_checkin counts an
     * open arrival. last_checkout only a finished one has, so it is null.
     */
    it("starts the day on an arrival that was never finished", async () => {
      const { data } = await grid(admin, { p_reps: [repA] });
      const a = cellsFor((data ?? []) as GridRow[], repA);

      expect(a[D3].meetings).toBe(0);
      expect(Date.parse(a[D3].first_checkin!)).toBe(Date.parse(ist(D3, "09:30")));
      expect(a[D3].last_checkout).toBeNull();
    });

    it("leaves both null on a day that was only ever planned", async () => {
      const { data } = await grid(admin, { p_reps: [repB] });
      const b = cellsFor((data ?? []) as GridRow[], repB);
      expect(b[D2].first_checkin).toBeNull();
      expect(b[D2].last_checkout).toBeNull();
    });

    it("leaves both null on a day with no plan row at all", async () => {
      const { data } = await grid(admin, { p_reps: [repC] });
      for (const row of (data ?? []) as GridRow[]) {
        expect(row.first_checkin).toBeNull();
        expect(row.last_checkout).toBeNull();
      }
    });
  });

  /* ------------------------------------------------------------------ */
  /* The dense grid                                                      */
  /* ------------------------------------------------------------------ */

  describe("the dense grid", () => {
    it("gives a rep with no activity a full row of zeroes", async () => {
      const { data, error } = await grid(lead);
      expect(error).toBeNull();
      const rows = ours((data ?? []) as GridRow[]);

      const c = rows.filter((r) => r.rep_id === repC);
      expect(c).toHaveLength(3);
      expect(c.map((r) => r.the_date)).toEqual(DATES);
      for (const row of c) {
        expect(row.meetings).toBe(0);
        expect(row.in_progress).toBe(0);
      }
      // And the rep is identified, not merely present.
      expect(c[0].rep_name).toContain(tag);
      expect(c[0].campus_id).toBe(campusA);
    });

    it("is exactly reps x days, with no gaps", async () => {
      const { data } = await grid(lead);
      const rows = ours((data ?? []) as GridRow[]);
      // Three reps under this lead, three days.
      expect(rows).toHaveLength(9);
      const pairs = new Set(rows.map((r) => `${r.rep_id}|${r.the_date}`));
      expect(pairs.size).toBe(9);
    });

    it("returns one row per day for a single-day range", async () => {
      const { data } = await grid(lead, { p_from: D2, p_to: D2 });
      const rows = ours((data ?? []) as GridRow[]);
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r) => r.the_date))).toEqual(new Set([D2]));
    });

    it("is ordered by rep name then date, which the pivot relies on", async () => {
      const { data } = await grid(lead);
      const rows = ours((data ?? []) as GridRow[]);
      const names = rows.map((r) => r.rep_name ?? "");
      expect([...names].sort((x, y) => x.localeCompare(y))).toEqual(names);
      // And within one rep, the dates ascend.
      for (const repId of [repA, repB, repC]) {
        const dates = rows.filter((r) => r.rep_id === repId).map((r) => r.the_date);
        expect(dates).toEqual(DATES);
      }
    });
  });

  /* ------------------------------------------------------------------ */
  /* Scope                                                               */
  /* ------------------------------------------------------------------ */

  describe("scope", () => {
    it("gives a team lead their own reps and nobody else's", async () => {
      const { data, error } = await grid(lead);
      expect(error).toBeNull();
      const rows = (data ?? []) as GridRow[];

      const seen = new Set(rows.map((r) => r.rep_id));
      expect(seen.has(repA)).toBe(true);
      expect(seen.has(repB)).toBe(true);
      expect(seen.has(repC)).toBe(true);
      // ⚠ The other lead's rep, who is on the SAME campus as rep A and C. If
      // this ever passes, the report is scoped by campus rather than by team.
      expect(seen.has(repX)).toBe(false);
      // And nothing else at all: a team lead's grid is exactly their team.
      expect(seen.size).toBe(3);
    });

    it("gives the other lead their own rep and none of the first lead's", async () => {
      const { data } = await grid(otherLead);
      const seen = new Set(((data ?? []) as GridRow[]).map((r) => r.rep_id));
      expect(seen).toEqual(new Set([repX]));
    });

    it("gives an admin every rep, this run's other team included", async () => {
      const { data, error } = await grid(admin);
      expect(error).toBeNull();
      const seen = new Set(((data ?? []) as GridRow[]).map((r) => r.rep_id));
      for (const repId of [repA, repB, repC, repX]) {
        expect(seen.has(repId), repId).toBe(true);
      }
      // Rep X's one meeting is visible to an admin and was not to the lead.
      const x = cellsFor(ours((data ?? []) as GridRow[]), repX);
      expect(x[D1].meetings).toBe(1);
    });

    /**
     * A rep is REFUSED, not given their own row. This is a supervisor's
     * report; a rep reads the same arithmetic on their own Dashboard. Raised
     * rather than returned empty so the refusal is visible rather than looking
     * like a quiet week.
     */
    it("refuses a rep outright", async () => {
      const attempt = await grid(repAClient);
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("admin or team lead");
    });

    it("refuses an unauthenticated caller", async () => {
      const stranger = createClient(url!, anon!, { auth: { persistSession: false } });
      const attempt = await grid(stranger);
      expect(attempt.error).not.toBeNull();
    });

    /**
     * ⚠ A FILTER NARROWS AND CANNOT WIDEN. `supervises(pr.id)` is tested
     * ALONGSIDE the three filters, not instead of them, so a team lead naming
     * another lead's rep gets nothing rather than that rep's week.
     */
    it("does not let a team lead widen their scope through p_reps", async () => {
      const { data, error } = await grid(lead, { p_reps: [repX] });
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    /**
     * ⚠ AND NOT BY MIXING ONE OF THEIRS IN WITH SOMEBODY ELSE'S, which is the
     * case an array makes possible and a single uuid never could. `supervises()`
     * is tested per ROW inside the reps CTE, not once per request, so the
     * out-of-team id finds no partner and drops while the in-team one is
     * returned normally. A guard written as "refuse the whole call if any id is
     * out of scope" would have been the wrong shape — a stale link carrying a
     * reassigned rep would then error instead of narrowing.
     */
    it("drops only the out-of-team ids from a mixed p_reps", async () => {
      const { data, error } = await grid(lead, { p_reps: [repA, repX] });
      expect(error).toBeNull();
      const rows = (data ?? []) as GridRow[];
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
      expect(rows).toHaveLength(3);
    });

    it("does not let a team lead widen their scope through p_team_lead", async () => {
      const { data, error } = await grid(lead, { p_team_lead: otherLeadId });
      expect(error).toBeNull();
      expect(ours((data ?? []) as GridRow[])).toHaveLength(0);
    });
  });

  /* ------------------------------------------------------------------ */
  /* Filters                                                             */
  /* ------------------------------------------------------------------ */

  describe("the three filters", () => {
    it("narrows to one campus", async () => {
      const { data, error } = await grid(lead, { p_campus: campusB });
      expect(error).toBeNull();
      const rows = ours((data ?? []) as GridRow[]);
      // Rep B is the only one of this lead's three on campus B.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repB]));
      expect(rows).toHaveLength(3);
    });

    it("narrows to one team lead", async () => {
      const { data } = await grid(admin, { p_team_lead: leadId });
      const seen = new Set(((data ?? []) as GridRow[]).map((r) => r.rep_id));
      expect(seen.has(repA)).toBe(true);
      expect(seen.has(repB)).toBe(true);
      expect(seen.has(repC)).toBe(true);
      expect(seen.has(repX)).toBe(false);
    });

    it("narrows to one rep", async () => {
      const { data } = await grid(admin, { p_reps: [repA] });
      const rows = (data ?? []) as GridRow[];
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
    });

    it("composes, and an empty intersection is empty rather than wrong", async () => {
      // Rep A is on campus A, so asking for rep A on campus B is a legal
      // request with no answer.
      const { data, error } = await grid(admin, {
        p_reps: [repA],
        p_campus: campusB,
      });
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    it("composes a campus and a team lead", async () => {
      const { data } = await grid(admin, {
        p_campus: campusA,
        p_team_lead: leadId,
      });
      const rows = ours((data ?? []) as GridRow[]);
      // Rep A and rep C are on campus A under this lead; rep B is on campus B.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA, repC]));
    });
  });

  /* ------------------------------------------------------------------ */
  /* The guards                                                          */
  /* ------------------------------------------------------------------ */

  describe("the date guards", () => {
    it("refuses a null range", async () => {
      const attempt = await grid(admin, {
        p_from: null as unknown as string,
        p_to: D3,
      });
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("from and a to date");
    });

    it("refuses a reversed range", async () => {
      const attempt = await grid(admin, { p_from: D3, p_to: D1 });
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("before the from date");
    });

    it("refuses more than 366 days, and accepts exactly 366", async () => {
      const tooLong = await grid(admin, { p_from: "2025-01-01", p_to: "2026-12-31" });
      expect(tooLong.error).not.toBeNull();
      expect(tooLong.error?.message ?? "").toContain("366 days");

      // 2026-01-01 + 366 days = 2027-01-02. The boundary is inclusive.
      const atTheEdge = await grid(admin, {
        p_from: "2026-01-01",
        p_to: "2027-01-02",
        p_reps: [repC],
      });
      expect(atTheEdge.error).toBeNull();
      expect((atTheEdge.data ?? []).length).toBe(367);
    });
  });

  /* ------------------------------------------------------------------ */
  /* The drill-down                                                      */
  /* ------------------------------------------------------------------ */

  describe("field_activity_detail", () => {
    const detail = (client: SupabaseClient, repId: string, from = D1, to = D3) =>
      client.rpc("field_activity_detail", {
        p_rep: repId,
        p_from: from,
        p_to: to,
      });

    /**
     * ⚠ THE COUNT-MATCH INVARIANT. The drill-down returns EXACTLY as many rows
     * as the grid counted, for every rep, over the same range. A report whose
     * detail disagrees with its total is worse than no detail at all: there is
     * nothing on the screen to say which of the two numbers is wrong.
     *
     * Rep A's D2 arrival carries TWO visits, seeded for this test. A plain
     * `left join public.visits` would return four rows for rep A instead of
     * three, and this is the assertion that catches it.
     */
    it("returns exactly as many rows as the grid counted, for every rep", async () => {
      const { data: gridData, error } = await grid(admin);
      expect(error).toBeNull();
      const rows = ours((gridData ?? []) as GridRow[]);

      for (const repId of [repA, repB, repC, repX]) {
        const counted = rows
          .filter((r) => r.rep_id === repId)
          .reduce((sum, r) => sum + r.meetings, 0);

        const { data: detailData, error: detailError } = await detail(admin, repId);
        expect(detailError, repId).toBeNull();
        expect((detailData ?? []).length, `detail rows for ${repId}`).toBe(counted);
      }
    });

    it("holds the invariant for the arrival that carries two visits", async () => {
      const { data } = await detail(admin, repA, D2, D2);
      const rows = (data ?? []) as DetailRow[];
      // One arrival counted on D2, two visits filed against it, one row here.
      expect(rows).toHaveLength(1);
      expect(rows[0].plan_id).toBe(twoVisitPlan);

      // There really are two visits, or this test proves nothing.
      const { data: visits } = await service
        .from("visits")
        .select("id")
        .eq("daily_plan_id", twoVisitPlan);
      expect((visits ?? []).length).toBe(2);

      // The LATEST report wins — the correction, not the original.
      expect(rows[0].remarks).toBe(`${tag} corrected report`);
    });

    it("carries the institute, the purpose, the duration and the status", async () => {
      const { data } = await detail(admin, repA, D1, D1);
      const rows = (data ?? []) as DetailRow[];
      expect(rows).toHaveLength(2);

      const first = rows[0];
      expect(first.the_date).toBe(D1);
      expect(first.institute_name).toBe(`${tag} A school 1`);
      expect(first.purpose).toBe(`${tag} first meeting`);
      // 09:15 to 11:00 is 105 minutes.
      expect(first.duration_mins).toBe(105);
      // Every row here was counted, so every row is Completed.
      expect(first.visit_status).toBe("Completed");
      // No visit was filed against this arrival.
      expect(first.visit_id).toBeNull();
      expect(first.status_set_to).toBeNull();
    });

    it("is ordered by date then arrival time", async () => {
      const { data } = await detail(admin, repA);
      const rows = (data ?? []) as DetailRow[];
      const keys = rows.map((r) => `${r.the_date} ${r.checkin_at}`);
      expect([...keys].sort()).toEqual(keys);
    });

    it("lists only the counted arrivals, not every plan row", async () => {
      const { data } = await detail(admin, repA);
      const rows = (data ?? []) as DetailRow[];
      expect(rows).toHaveLength(3);
      // Nothing open, swept, cancelled or merely scheduled is in here.
      for (const row of rows) {
        expect(row.checkout_at).not.toBeNull();
        expect(row.checkin_at).not.toBeNull();
        expect(row.duration_mins).not.toBeNull();
      }
      expect(rows.some((r) => r.the_date === D3)).toBe(false);
    });

    it("gives a rep with nothing an empty list rather than an error", async () => {
      const { data, error } = await detail(admin, repC);
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    it("lets a team lead drill into their own rep", async () => {
      const { data, error } = await detail(lead, repA);
      expect(error).toBeNull();
      expect((data ?? []).length).toBe(3);
    });

    /**
     * ⚠ THE SECOND GUARD, AND WHY THE GRID DOES NOT NEED IT. The grid
     * aggregates whatever RLS returns; this takes a rep id FROM THE CALLER, so
     * without `supervises(p_rep)` a team lead could read another team's day by
     * guessing a uuid. RLS would still hide the rows, but then the function is
     * correct only for as long as that policy is — and an empty list reads as
     * "no work" rather than "not yours".
     */
    it("refuses a rep the caller does not supervise", async () => {
      const attempt = await detail(lead, repX);
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("Not permitted for this rep");
    });

    it("refuses a rep caller, and an unauthenticated one", async () => {
      const asRep = await detail(repAClient, repA);
      expect(asRep.error).not.toBeNull();
      expect(asRep.error?.message ?? "").toContain("admin or team lead");

      const stranger = createClient(url!, anon!, { auth: { persistSession: false } });
      const asStranger = await detail(stranger, repA);
      expect(asStranger.error).not.toBeNull();
    });

    it("refuses a reversed range", async () => {
      const attempt = await detail(admin, repA, D3, D1);
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("before the from date");
    });
  });



  /* ------------------------------------------------------------------ */
  /* field_activity_detail — the multi-rep (Total) mode                  */
  /* ------------------------------------------------------------------ */

  describe("the Total drill-down (p_rep null)", () => {
    /**
     * ⚠ THE DRILL-DOWN KEEPS `p_rep` AND GAINS `p_reps` (0093), because they
     * answer two different questions. `p_rep` is the CLICKED CELL — one rep,
     * every other filter ignored, `supervises(p_rep)` enforced. `p_reps` is the
     * TOTAL under the reader's rep selection, which the grid summed over the
     * same set. Losing the second would make a Total opened from a figure of 12
     * list every rep in scope.
     */
    const detailAll = (
      client: SupabaseClient,
      args: Partial<{
        p_rep: string | null;
        p_from: string;
        p_to: string;
        p_campus: string | null;
        p_team_lead: string | null;
        p_reps: string[] | null;
      }> = {},
    ) =>
      client.rpc("field_activity_detail", {
        p_rep: null,
        p_from: D1,
        p_to: D3,
        p_campus: null,
        p_team_lead: null,
        p_reps: null,
        ...args,
      });

    it("returns rep_id and rep_name on every row, in both modes", async () => {
      const total = await detailAll(admin);
      expect(total.error).toBeNull();
      for (const row of (total.data ?? []) as DetailRow[]) {
        expect(row.rep_id, "rep_id").toBeTruthy();
        expect(row.rep_name, "rep_name").toContain(tag);
      }

      // Single-rep mode returns them too, so the panel never branches.
      const one = await detailAll(admin, { p_rep: repA });
      const rows = (one.data ?? []) as DetailRow[];
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
    });

    /**
     * ⚠ THE COUNT-MATCH INVARIANT, ACROSS REPS. This is the whole reason the
     * multi-rep mode exists: the Total row and each date column total are
     * clickable, and the panel behind them must list exactly the number that
     * was clicked. The grid and the drill-down compute it by different routes
     * — an aggregate over a cross join, and a join over the same reps CTE —
     * so agreement is a property worth proving rather than assuming.
     */
    it("sums to the grid's grand total over the same range", async () => {
      const { data: gridData } = await grid(lead);
      const gridRows = ours((gridData ?? []) as GridRow[]);
      const grandTotal = gridRows.reduce((sum, r) => sum + r.meetings, 0);

      const { data, error } = await detailAll(lead);
      expect(error).toBeNull();
      expect((data ?? []).length).toBe(grandTotal);
      expect(grandTotal).toBe(6);
    });

    it("sums to each date's column total", async () => {
      const { data: gridData } = await grid(lead);
      const gridRows = ours((gridData ?? []) as GridRow[]);

      for (const date of DATES) {
        const columnTotal = gridRows
          .filter((r) => r.the_date === date)
          .reduce((sum, r) => sum + r.meetings, 0);

        const { data, error } = await detailAll(lead, {
          p_from: date,
          p_to: date,
        });
        expect(error, date).toBeNull();
        expect((data ?? []).length, `column total for ${date}`).toBe(columnTotal);
      }
    });

    /**
     * ⚠ A FILTERED TOTAL IS A FILTERED PANEL. The screen's campus and
     * team-lead filters narrow the grid, so a Total clicked under them must
     * open the same narrowed set — otherwise the panel shows more rows than
     * the figure it came from.
     */
    it("honours the campus filter, exactly as the grid does", async () => {
      const { data: gridData } = await grid(admin, { p_campus: campusB });
      const expected = ours((gridData ?? []) as GridRow[]).reduce(
        (sum, r) => sum + r.meetings,
        0,
      );

      const { data, error } = await detailAll(admin, { p_campus: campusB });
      expect(error).toBeNull();
      const rows = (data ?? []) as DetailRow[];
      expect(rows.length).toBe(expected);
      // Rep B is the only one of this run's reps on campus B.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repB]));
    });

    it("honours the team-lead filter, exactly as the grid does", async () => {
      const { data: gridData } = await grid(admin, { p_team_lead: leadId });
      const expected = ours((gridData ?? []) as GridRow[]).reduce(
        (sum, r) => sum + r.meetings,
        0,
      );

      const { data } = await detailAll(admin, { p_team_lead: leadId });
      const rows = (data ?? []) as DetailRow[];
      expect(rows.length).toBe(expected);
      expect(rows.some((r) => r.rep_id === repX)).toBe(false);
    });

    /**
     * ⚠ p_campus AND p_team_lead ARE IGNORED WHEN A REP IS NAMED, because the
     * cell that was clicked already belongs to them. Re-applying the campus
     * filter would empty a panel opened from a visible number.
     */
    it("ignores campus and team lead when a rep is named", async () => {
      const withFilters = await detailAll(admin, {
        p_rep: repA,
        // Rep A is on campus A under `lead`, so both of these contradict.
        p_campus: campusB,
        p_team_lead: otherLeadId,
      });
      expect(withFilters.error).toBeNull();
      const bare = await detailAll(admin, { p_rep: repA });
      expect((withFilters.data ?? []).length).toBe((bare.data ?? []).length);
      expect((withFilters.data ?? []).length).toBe(3);
    });

    /**
     * ⚠ A TEAM LEAD'S TOTAL IS THEIR TEAM'S, and the Total row is the one
     * place a scoping mistake would be invisible: there is no rep id in the
     * request to check against, so the reps CTE is the entire boundary.
     */
    it("gives a team lead only their own reps, even through a Total", async () => {
      const { data, error } = await detailAll(lead);
      expect(error).toBeNull();
      const rows = (data ?? []) as DetailRow[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.some((r) => r.rep_id === repX)).toBe(false);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA, repB]));

      // The other lead sees their own rep's arrival and none of these.
      const other = await detailAll(otherLead);
      const otherRows = (other.data ?? []) as DetailRow[];
      expect(new Set(otherRows.map((r) => r.rep_id))).toEqual(new Set([repX]));
    });

    it("refuses a rep caller, and an unauthenticated one", async () => {
      const asRep = await detailAll(repAClient);
      expect(asRep.error).not.toBeNull();
      expect(asRep.error?.message ?? "").toContain("admin or team lead");

      const stranger = createClient(url!, anon!, { auth: { persistSession: false } });
      const asStranger = await detailAll(stranger);
      expect(asStranger.error).not.toBeNull();
    });

    it("still refuses a named rep the caller does not supervise", async () => {
      const attempt = await detailAll(lead, { p_rep: repX });
      expect(attempt.error).not.toBeNull();
      expect(attempt.error?.message ?? "").toContain("Not permitted for this rep");
    });

    it("keeps the date guards on the multi-rep path", async () => {
      const reversed = await detailAll(admin, { p_from: D3, p_to: D1 });
      expect(reversed.error).not.toBeNull();
      expect(reversed.error?.message ?? "").toContain("before the from date");

      const nullDate = await detailAll(admin, {
        p_from: null as unknown as string,
      });
      expect(nullDate.error).not.toBeNull();
      expect(nullDate.error?.message ?? "").toContain("from and a to date");
    });

    /**
     * The LATERAL still holds across reps: rep A's D2 arrival carries two
     * visits, and a plain join would make the Total one row too long.
     */
    it("still emits one row per arrival when an arrival has two visits", async () => {
      const { data } = await detailAll(admin, {
        p_from: D2,
        p_to: D2,
        p_team_lead: leadId,
      });
      const rows = (data ?? []) as DetailRow[];
      const forPlan = rows.filter((r) => r.plan_id === twoVisitPlan);
      expect(forPlan).toHaveLength(1);
      expect(forPlan[0].remarks).toBe(`${tag} corrected report`);
    });

    it("orders by rep name, then date, then arrival time", async () => {
      const { data } = await detailAll(lead);
      const rows = (data ?? []) as DetailRow[];
      const keys = rows.map(
        (r) => `${r.rep_name ?? ""}|${r.the_date}|${r.checkin_at ?? ""}`,
      );
      expect([...keys].sort()).toEqual(keys);
    });
  });
  /* ------------------------------------------------------------------ */
  /* p_reps — the rep multi-select (0093)                                */
  /* ------------------------------------------------------------------ */

  /**
   * ⚠ WHAT THIS BLOCK IS FOR. 0093 replaced the grid's `p_rep uuid` with
   * `p_reps uuid[]` so the Representative filter could become a multi-select,
   * and added the same array to the drill-down beside its single `p_rep`. The
   * two things that can go wrong are both silent:
   *
   *   1. AN EMPTY ARRAY MATCHING NOTHING. `pr.id = any('{}'::uuid[])` is FALSE
   *      in SQL, so without the `cardinality(p_reps) = 0` clause a CLEARED
   *      filter — the screen's default — returns a completely blank grid. No
   *      error, no row to inspect: the report simply reads as a team that did
   *      nothing. This is the single most likely way to break the migration by
   *      "simplifying" it, and the only way to notice is to ask.
   *
   *   2. A TOTAL DRILL-DOWN IGNORING THE SELECTION. The grand total on screen
   *      is summed over the ticked reps; a panel that listed every rep in scope
   *      would open from a figure of 12 and show 40 records, and nothing on the
   *      screen would say which number was right.
   *
   * Everything here is filtered to this run's own reps, because an admin's grid
   * legitimately contains every rep in the database.
   */
  describe("p_reps - a subset, and the empty-array escape", () => {
    /**
     * Its own detail helper: `detailAll` lives inside the drill-down's own
     * describe block below and is not in scope here. Same defaults, so a case
     * passing `{ p_reps: [...] }` is asking the Total question.
     */
    const detailRpc = (
      client: SupabaseClient,
      args: Partial<{
        p_rep: string | null;
        p_from: string;
        p_to: string;
        p_campus: string | null;
        p_team_lead: string | null;
        p_reps: string[] | null;
      }> = {},
    ) =>
      client.rpc("field_activity_detail", {
        p_rep: null,
        p_from: D1,
        p_to: D3,
        p_campus: null,
        p_team_lead: null,
        p_reps: null,
        ...args,
      });

    /** This run's reps that an admin can see, as the grid orders them. */
    const sumMeetings = (rows: GridRow[]) =>
      rows.reduce((total, row) => total + row.meetings, 0);

    it("returns exactly the reps in the array, and no others", async () => {
      const { data, error } = await grid(admin, { p_reps: [repA, repB] });
      expect(error).toBeNull();
      const rows = (data ?? []) as GridRow[];

      // No `ours()` filter: a subset request must come back EXACTLY as asked,
      // so an unexpected rep here is the failure rather than noise.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA, repB]));
      // Still dense — two reps x three days, every cell present.
      expect(rows).toHaveLength(6);
      expect(new Set(rows.map((r) => `${r.rep_id}|${r.the_date}`)).size).toBe(6);
    });

    /**
     * ⚠ THE SUBSET'S TOTAL IS THE SUM OF ITS MEMBERS' OWN TOTALS. This is the
     * arithmetic the four summary cards and the Total column are built on, so
     * if a subset double-counted or dropped a cell the figures on screen would
     * be wrong while every individual row looked right.
     */
    it("sums to exactly what the same reps sum to one at a time", async () => {
      const pair = await grid(admin, { p_reps: [repA, repB] });
      const a = await grid(admin, { p_reps: [repA] });
      const b = await grid(admin, { p_reps: [repB] });

      expect(sumMeetings((pair.data ?? []) as GridRow[])).toBe(
        sumMeetings((a.data ?? []) as GridRow[]) +
          sumMeetings((b.data ?? []) as GridRow[]),
      );
      // The counting-rule suite above pins these at 3 and 3.
      expect(sumMeetings((pair.data ?? []) as GridRow[])).toBe(6);
    });

    /**
     * ⚠ AN EMPTY ARRAY IS EVERY REP, NOT NONE. See the block header: this is
     * the clause whose loss raises nothing and blanks the report.
     */
    it("treats an empty array exactly as null — every rep in scope", async () => {
      const empty = await grid(admin, { p_reps: [] });
      const none = await grid(admin, { p_reps: null });
      expect(empty.error).toBeNull();

      const emptyRows = ours((empty.data ?? []) as GridRow[]);
      const noneRows = ours((none.data ?? []) as GridRow[]);

      // Four reps x three days for an admin, and not zero rows.
      expect(emptyRows).toHaveLength(12);
      expect(emptyRows.map((r) => `${r.rep_id}|${r.the_date}|${r.meetings}`)).toEqual(
        noneRows.map((r) => `${r.rep_id}|${r.the_date}|${r.meetings}`),
      );
    });

    it("gives a team lead their own team for an empty array, not everybody", async () => {
      const { data, error } = await grid(lead, { p_reps: [] });
      expect(error).toBeNull();
      const rows = ours((data ?? []) as GridRow[]);
      // Reps A, B and C are this lead's; rep X is the other lead's.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(
        new Set([repA, repB, repC]),
      );
      expect(rows.some((r) => r.rep_id === repX)).toBe(false);
    });

    /**
     * ⚠ p_reps RIDES ALONGSIDE p_campus AND p_team_lead, never instead of
     * them. All three are ANDed, so a rep ticked outside the chosen campus
     * contributes nothing — which is also why `/activity` narrows the picker by
     * both before offering it.
     */
    it("intersects with the campus filter rather than overriding it", async () => {
      // Rep A is on campus A, rep B on campus B.
      const { data, error } = await grid(admin, {
        p_reps: [repA, repB],
        p_campus: campusB,
      });
      expect(error).toBeNull();
      const rows = (data ?? []) as GridRow[];
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repB]));
    });

    it("comes back empty when the selection and the campus cannot both hold", async () => {
      const { data, error } = await grid(admin, {
        p_reps: [repA],
        p_campus: campusB,
      });
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    it("ignores an id that is not a rep at all", async () => {
      const { data, error } = await grid(admin, { p_reps: [repA, leadId] });
      expect(error).toBeNull();
      const rows = (data ?? []) as GridRow[];
      // role = 'rep' is tested alongside p_reps, so the lead simply drops.
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
    });

    /**
     * ⚠ THE COUNT-MATCH INVARIANT, UNDER A SELECTION — the whole reason the
     * drill-down gained `p_reps`. The rows a Total panel shows must number
     * exactly the figure that was clicked, and under a two-rep selection that
     * figure is the two-rep grid's grand total, not the team's.
     */
    it("scopes the Total drill-down to the same set the grid summed", async () => {
      const gridResult = await grid(admin, { p_reps: [repA, repB] });
      const expected = sumMeetings((gridResult.data ?? []) as GridRow[]);
      expect(expected).toBe(6);

      const panel = await detailRpc(admin, { p_reps: [repA, repB] });
      expect(panel.error).toBeNull();
      const rows = (panel.data ?? []) as DetailRow[];
      expect(rows.length).toBe(expected);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA, repB]));
    });

    it("narrows a Total to one rep when only one is ticked", async () => {
      const gridResult = await grid(admin, { p_reps: [repA] });
      const expected = sumMeetings((gridResult.data ?? []) as GridRow[]);

      const panel = await detailRpc(admin, { p_reps: [repA] });
      const rows = (panel.data ?? []) as DetailRow[];
      expect(rows.length).toBe(expected);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
    });

    /** The same escape on the drill-down: empty means every rep in scope. */
    it("treats an empty array on the drill-down as every rep in scope", async () => {
      const empty = await detailRpc(admin, { p_reps: [] });
      const none = await detailRpc(admin, { p_reps: null });
      expect(empty.error).toBeNull();

      const emptyRows = (empty.data ?? []) as DetailRow[];
      expect(emptyRows.length).toBeGreaterThan(0);
      expect(emptyRows.map((r) => r.plan_id).sort()).toEqual(
        ((none.data ?? []) as DetailRow[]).map((r) => r.plan_id).sort(),
      );
    });

    /**
     * ⚠ p_rep WINS OVER p_reps, AND THAT IS THE CLICKED-CELL RULE. A panel
     * opened from one cell shows that rep whatever else is on the URL — the
     * cell already belongs to them, and re-applying a selection could empty a
     * panel opened from a visible number.
     */
    it("lets p_rep override p_reps on the single-cell path", async () => {
      const { data, error } = await detailRpc(admin, {
        p_rep: repA,
        // Deliberately contradicts: rep A is not in this set.
        p_reps: [repB],
      });
      expect(error).toBeNull();
      const rows = (data ?? []) as DetailRow[];
      expect(rows.length).toBe(3);
      expect(new Set(rows.map((r) => r.rep_id))).toEqual(new Set([repA]));
    });

    /** A team lead's selection still cannot reach another team. */
    it("does not let a team lead reach another team through a Total's p_reps", async () => {
      const { data, error } = await detailRpc(lead, { p_reps: [repX] });
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    /**
     * ⚠ AND THE OLD SIGNATURES ARE GONE. PostgREST resolves an RPC by the
     * argument NAMES in the request body, so a leftover five-argument overload
     * would be invisible until a call both forms accept arrived and was
     * answered PGRST203. 0093's proof block asserts this structurally; this is
     * the same thing from the client's side, which is where it would hurt.
     */
    it("no longer answers a p_rep call on the grid", async () => {
      const attempt = await admin.rpc("field_activity_report", {
        p_from: D1,
        p_to: D3,
        p_rep: repA,
      });
      expect(attempt.error).not.toBeNull();
    });

    /** The pure model is indifferent to how the rows were scoped. */
    it("pivots a subset into a grid of exactly those reps", async () => {
      const { data } = await grid(admin, { p_reps: [repA, repB] });
      const model = buildFieldActivityModel((data ?? []) as GridRow[], D1, D3);
      expect(model.reps.map((r) => r.repId).sort()).toEqual([repA, repB].sort());
      expect(model.summary.totalReps).toBe(2);
      expect(model.grandTotal).toBe(6);
    });
  });

  /* ------------------------------------------------------------------ */
  /* working_status — a zero is not an absence                           */
  /* ------------------------------------------------------------------ */

  describe("working_status", () => {
    /**
     * ⚠ THE REASON THE COLUMN EXISTS. Rep C has no arrivals in the whole
     * range, so their row is three zeroes — and without a status beside them
     * a supervisor reads three days of absence. These two cells are the facts
     * that make the zeroes legible.
     */
    it("returns the recorded status for a supervised rep, to a team lead", async () => {
      const { data, error } = await grid(lead, { p_reps: [repC] });
      expect(error).toBeNull();
      const c = cellsFor((data ?? []) as GridRow[], repC);

      expect(c[D1].working_status).toBe("in_office");
      expect(c[D2].working_status).toBe("on_leave");
      // Still zero meetings — a status never invents activity.
      expect(c[D1].meetings).toBe(0);
      expect(c[D2].meetings).toBe(0);
    });

    it("returns the same statuses to an admin", async () => {
      const { data, error } = await grid(admin, { p_reps: [repC] });
      expect(error).toBeNull();
      const c = cellsFor((data ?? []) as GridRow[], repC);
      expect(c[D1].working_status).toBe("in_office");
      expect(c[D2].working_status).toBe("on_leave");
    });

    /**
     * ⚠ NULL IS NOT `in_field`. D3 was deliberately left unrecorded, so the
     * honest answer is "nobody said" — and defaulting it to "in the field"
     * would turn a gap in the record into a claim about where a rep was.
     */
    it("is null on a day nobody recorded a status for", async () => {
      const { data } = await grid(admin, { p_reps: [repC] });
      const c = cellsFor((data ?? []) as GridRow[], repC);
      expect(c[D3].working_status).toBeNull();

      // And on every day of a rep who has no status rows at all.
      const { data: bData } = await grid(admin, { p_reps: [repB] });
      for (const row of (bData ?? []) as GridRow[]) {
        expect(row.working_status, row.the_date).toBeNull();
      }
    });

    /**
     * `in_field` with no meetings is a GENUINE zero and comes back as itself,
     * so the UI can keep showing dashes for it. Softening this one would hide
     * the single cell a supervisor should actually ask about.
     */
    it("returns in_field as itself, on a day that completed nothing", async () => {
      const { data } = await grid(admin, { p_reps: [repA] });
      const a = cellsFor((data ?? []) as GridRow[], repA);
      expect(a[D3].working_status).toBe("in_field");
      expect(a[D3].meetings).toBe(0);
    });

    it("does not leak another team's status to a team lead", async () => {
      // Rep X has an on_leave day on D2 and is not this lead's rep.
      const { data } = await grid(lead);
      const rows = (data ?? []) as GridRow[];
      expect(rows.some((r) => r.rep_id === repX)).toBe(false);

      // The other lead sees it, which proves the row exists and is readable.
      const { data: otherData } = await grid(otherLead, { p_reps: [repX] });
      const x = cellsFor((otherData ?? []) as GridRow[], repX);
      expect(x[D2].working_status).toBe("on_leave");
    });

    /**
     * ⚠ THE JOIN MUST NOT MULTIPLY THE GRID. `rep_daily_status`'s primary key
     * is (rep_id, status_date), so one cell can match at most one status row —
     * but a join added at the wrong grain would duplicate rows and silently
     * double every meeting count. Asserted as a shape, not as a count.
     */
    it("leaves the grid exactly reps x days, statuses or not", async () => {
      const { data } = await grid(lead);
      const rows = ours((data ?? []) as GridRow[]);
      expect(rows).toHaveLength(9);
      expect(new Set(rows.map((r) => `${r.rep_id}|${r.the_date}`)).size).toBe(9);
      // And the totals are the ones the counting-rule suite already pinned.
      expect(rows.reduce((sum, r) => sum + r.meetings, 0)).toBe(6);
    });
  });
  /* ------------------------------------------------------------------ */
  /* The data layer on top of the real RPC                               */
  /* ------------------------------------------------------------------ */

  describe("buildFieldActivityModel over real rows", () => {
    /**
     * The pure pivot is covered exhaustively in
     * `tests/unit/field-activity-report.test.ts`. What that cannot check is
     * that the SHAPE the RPC actually returns is the shape the pivot expects —
     * a renamed column would be a silent `undefined` on a screen, not a type
     * error. So this runs the real rows through it once and reconciles the
     * three totals.
     */
    it("pivots the real grid and reconciles every total", async () => {
      await reopenRepAOnD3();
      const { data } = await grid(lead);
      const model = buildFieldActivityModel(
        (data ?? []) as GridRow[],
        D1,
        D3,
      );

      expect(model.dates).toEqual(DATES);
      expect(model.reps).toHaveLength(3);
      // Rep A 3 + rep B 3 + rep C 0.
      expect(model.grandTotal).toBe(6);
      expect(model.columnTotals).toEqual({ [D1]: 3, [D2]: 1, [D3]: 2 });
      expect(model.summary.totalReps).toBe(3);
      expect(model.summary.totalMeetings).toBe(6);
      // 6 / (3 reps x 3 days) = 0.666... -> 0.7
      expect(model.summary.avgPerRepPerDay).toBe(0.7);
      expect(model.summary.activeDays).toBe(3);

      const fromCells = model.reps.reduce(
        (sum, rep) =>
          sum + model.dates.reduce((inner, d) => inner + rep.cells[d].meetings, 0),
        0,
      );
      expect(fromCells).toBe(model.grandTotal);
      expect(model.reps.reduce((sum, rep) => sum + rep.total, 0)).toBe(
        model.grandTotal,
      );

      // The open arrival landed on the right cell, and is not a meeting.
      const a = model.reps.find((rep) => rep.repId === repA)!;
      expect(a.cells[D3].inProgress).toBe(1);
      expect(a.cells[D3].meetings).toBe(0);
      expect(a.cells[D3].firstCheckin).not.toBeNull();
      expect(a.cells[D3].lastCheckout).toBeNull();
    });
  });


  /* ------------------------------------------------------------------ */
  /* Migration 0094 — the institute behind the arrival                   */
  /* ------------------------------------------------------------------ */

  /**
   * ⚠ WHAT THIS BLOCK IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0094's own
   * DO-block proves the SHAPE — twenty-five OUT columns in order, INVOKER,
   * STABLE, the subquery keyed on `dp.institute_id`. None of that proves the
   * one thing the feature rests on:
   *
   *   `institute_visit_count` IS SCOPED BY RLS, so an admin and a team lead
   *   get DIFFERENT, both-correct totals for the SAME institute.
   *
   * That needs two authenticated sessions and a school both teams have been
   * to, which is what the D0 repX arrival at `A:1` in beforeAll is for. Get it
   * wrong — a DEFINER rewrite, a service-role read, a grand-total path — and
   * nothing raises anywhere: a team lead is simply shown a number built from
   * reps whose work is deliberately not theirs to see.
   */
  describe("the institute facts (0094)", () => {
    const detail = (
      client: SupabaseClient,
      args: Partial<{
        p_rep: string | null;
        p_from: string;
        p_to: string;
        p_reps: string[] | null;
      }> = {},
    ) =>
      client.rpc("field_activity_detail", {
        p_rep: repA,
        p_from: D1,
        p_to: D3,
        ...args,
      });

    const rowsAt = async (client: SupabaseClient, instituteId: string) => {
      const { data, error } = await detail(client);
      expect(error).toBeNull();
      return ((data ?? []) as DetailRow[]).filter(
        (r) => r.institute_id === instituteId,
      );
    };

    it("carries the institute's id and type on every row", async () => {
      const rows = await rowsAt(admin, inst["A:1"]);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.institute_id).toBe(inst["A:1"]);
        // makeInstitute() registers every fixture as a school.
        expect(row.institute_type).toBe("school");
      }
    });

    /**
     * The id comes from `daily_plans.institute_id`, which is NOT NULL (0001) —
     * so it is present on every row, including one whose institute the caller
     * cannot read. That is the whole reason it is not `i.id`: there, the
     * LEFT-join miss would be a null id AND a zero count.
     */
    it("never returns a null institute_id", async () => {
      const { data } = await detail(admin, { p_rep: null });
      const rows = (data ?? []) as DetailRow[];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.institute_id).not.toBeNull();
    });

    it("carries the check-in position the arrival was seeded with", async () => {
      const rows = await rowsAt(admin, inst["A:1"]);
      for (const row of rows) {
        // `arrival()` stamps these whenever there is a check-in, because
        // enforce_checkin_located (FO012) has no service-role exception.
        expect(row.checkin_lat).toBeCloseTo(23.0225, 4);
        expect(row.checkin_lng).toBeCloseTo(72.5714, 4);
        /*
         * ⚠ NOT NULL, FALSE. The column is `not null default false` (0018) and
         * the RPC coalesces it, so "was this a manual check-in?" is never a
         * question with no answer — a three-state boolean on the client would
         * make the override's absence indistinguishable from an unknown.
         */
        expect(row.checkin_location_manual).toBe(false);
        expect(row.checkin_manual_reason).toBeNull();
      }
    });

    /**
     * ⚠ NO DATE BOUND — the whole point of "lifetime". `A:1` has rep A's D1
     * arrival and their D2 one inside the range, and over all time that is all
     * it has: the D3 arrival there is OPEN and the one at `A:2` is cancelled,
     * so neither counts, which is the same two halves of the counting rule the
     * report itself uses.
     *
     * `B:2` is the one that proves the range is really absent: one completed
     * arrival inside it (D3) and one outside (D0), so the count is two where
     * the panel shows one row.
     */
    it("counts lifetime completed arrivals, not the ones in the range", async () => {
      const atA1 = await rowsAt(admin, inst["A:1"]);
      expect(atA1.length).toBe(2);
      for (const row of atA1) expect(row.institute_visit_count).toBe(2);

      const { data } = await detail(admin, { p_rep: repB });
      const atB2 = ((data ?? []) as DetailRow[]).filter(
        (r) => r.institute_id === inst["B:2"],
      );
      expect(atB2.length).toBe(1);
      expect(atB2[0].institute_visit_count).toBe(2);
    });

    /**
     * ⚠ THE ADMIN'S COUNT IS THE INSTITUTE'S TRUE LIFETIME TOTAL, AND THE
     * LEAD'S IS THEIR OWN REPS'. This is the assertion the whole of 0094's
     * scoping rests on.
     *
     * `SHARED` changed hands: rep X completed an arrival there before the
     * handover, rep B completed one after it (see beforeAll for why a shared
     * institute can only exist that way). `lead` supervises rep B and not rep
     * X, so `daily_plans_select` hides rep X's row from THEIR count and from
     * nothing else — one, where the admin sees two.
     *
     * ⚠ THIS IS WHAT FAILS IF THE FUNCTION IS EVER MADE SECURITY DEFINER,
     * given a service-role read, or given a grand-total path. All three would
     * make the lead's number two as well, and nothing on screen or in the logs
     * would say a lead had just been told about another team's work.
     *
     * Read over D0 alone, so this call touches no figure any other assertion
     * in this file reads.
     */
    it("scopes the count by RLS: an admin's total exceeds a lead's", async () => {
      const countFor = async (client: SupabaseClient) => {
        const { data, error } = await detail(client, {
          p_rep: repB,
          p_from: D0,
          p_to: D0,
        });
        expect(error).toBeNull();
        const rows = ((data ?? []) as DetailRow[]).filter(
          (r) => r.institute_id === inst["SHARED"],
        );
        // Rep B's own arrival at the shared school is in range and is theirs,
        // so both readers see the ROW. Only the COUNT differs.
        expect(rows).toHaveLength(1);
        return rows[0].institute_visit_count;
      };

      expect(await countFor(admin)).toBe(2);
      expect(await countFor(lead)).toBe(1);
      expect(await countFor(lead)).toBeLessThan((await countFor(admin))!);
    });

    /**
     * ⚠ THE COUNT DOES NOT BREAK THE COUNT MATCH, which is the one invariant
     * 0094 could plausibly have damaged: a correlated subquery that joined
     * instead of counting would multiply rows per arrival. Asserted here as
     * well as in the 0080/0093 blocks above, because this is the migration
     * that added the subquery.
     */
    it("leaves the row count exactly as the grid counted it", async () => {
      const { data: gridData } = await grid(admin);
      const gridRows = ours((gridData ?? []) as GridRow[]);

      for (const repId of [repA, repB, repC, repX]) {
        const counted = gridRows
          .filter((r) => r.rep_id === repId)
          .reduce((sum, r) => sum + r.meetings, 0);
        const { data } = await detail(admin, { p_rep: repId });
        expect((data ?? []).length, `detail rows for ${repId}`).toBe(counted);
      }
    });
  });

  /**
   * The Visit History list — THE ONE-TO-ONE WITH "Total visits".
   *
   * ⚠ THIS IS THE ASSERTION THE WHOLE SECTION RESTS ON, and it cannot be a
   * unit test: "the list has exactly as many rows as the count beside it" is a
   * statement about RLS, and the only way to prove it is three authenticated
   * sessions in three roles asking the same question of the same institute and
   * each getting a list that matches their own number.
   *
   * ⚠ IT CALLS THE APP'S OWN FUNCTION, not a re-typed copy of its query.
   * `readVisitHistoryRows()` is what `fetchInstituteVisitHistory()` runs; the
   * action adds a session gate and the status catalogues and nothing else that
   * could change a row count. A test that restated the filters here would pass
   * while the app drifted.
   *
   * ⚠ AND IT TAKES THE CALLER'S OWN CLIENT, which is the point. Hand it a
   * service-role client and every number below collapses to the admin's — the
   * failure nothing on screen or in the logs would report.
   *
   * ⚠ TWO COUNTS, NOT ONE, because the app prints two. The drill-down's is
   * `institute_visit_count` from `field_activity_detail()` (0094), which only a
   * supervisor may call; the Complete Visit Report's is `getVisitReport()`'s
   * own `head: true` count on `daily_plans`, which is what a REP sees on
   * `/pending/[id]`. The list has to match both, so both are asked here.
   */
  describe("the Visit History list matches Total visits", () => {
    const detailFor = (
      client: SupabaseClient,
      args: Partial<{ p_rep: string | null; p_from: string; p_to: string }> = {},
    ) =>
      client.rpc("field_activity_detail", {
        p_rep: repA,
        p_from: D1,
        p_to: D3,
        ...args,
      });

    /** `institute_visit_count` as a supervisor sees it, off a row they can read. */
    const panelCount = async (
      client: SupabaseClient,
      repId: string,
      instituteId: string,
      range: { p_from?: string; p_to?: string } = {},
    ) => {
      const { data, error } = await detailFor(client, { p_rep: repId, ...range });
      expect(error).toBeNull();
      const rows = ((data ?? []) as DetailRow[]).filter(
        (r) => r.institute_id === instituteId,
      );
      expect(rows.length).toBeGreaterThan(0);
      return rows[0].institute_visit_count;
    };

    /**
     * `getVisitReport()`'s count, which is the ONE query this block restates —
     * a `head: true` count sends no rows, so there is no function to call for
     * it. Both halves of the counting rule, no date bound, caller's own RLS.
     */
    const reportCount = async (client: SupabaseClient, instituteId: string) => {
      const { count, error } = await client
        .from("daily_plans")
        .select("id", { count: "exact", head: true })
        .eq("institute_id", instituteId)
        .is("cancelled_at", null)
        .not("checkout_at", "is", null);
      expect(error).toBeNull();
      return count;
    };

    const listAt = async (client: SupabaseClient, instituteId: string) => {
      const result = await readVisitHistoryRows(client, instituteId);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      return result.rows;
    };

    /**
     * ⚠ THE SHARED SCHOOL IS THE WHOLE TEST. `SHARED` changed hands: rep X
     * completed an arrival there before the handover, rep B one after it.
     * `lead` supervises rep B and not rep X, so `daily_plans_select` hides rep
     * X's row from the lead's COUNT — and must hide the same row from the
     * lead's LIST, or the two disagree on the one institute where they could.
     */
    it("agrees with the panel count for an admin and a team lead, on a shared institute", async () => {
      const range = { p_from: D0, p_to: D0 };
      const adminCount = await panelCount(admin, repB, inst["SHARED"], range);
      const leadCount = await panelCount(lead, repB, inst["SHARED"], range);
      expect(adminCount).toBe(2);
      expect(leadCount).toBe(1);

      const adminList = await listAt(admin, inst["SHARED"]);
      const leadList = await listAt(lead, inst["SHARED"]);
      expect(adminList).toHaveLength(adminCount!);
      expect(leadList).toHaveLength(leadCount!);
      // The same two numbers the Complete Visit Report prints for them.
      expect(await reportCount(admin, inst["SHARED"])).toBe(adminList.length);
      expect(await reportCount(lead, inst["SHARED"])).toBe(leadList.length);

      // And the narrowing is the same narrowing: the lead's row is rep B's.
      expect(leadList.map((r) => r.repName)).toEqual([`${tag} rep B`]);
      expect(adminList.map((r) => r.repName).toSorted()).toEqual(
        [`${tag} rep B`, `${tag} rep X other team`].toSorted(),
      );
    });

    /**
     * ⚠ A REP'S OWN COUNT, AND A REP'S OWN LIST. `/pending/[id]` is a rep
     * screen, which is why `fetchInstituteVisitHistory()` gates on "signed in"
     * rather than on staff — so a rep's list has to match a rep's number too.
     * `field_activity_detail()` refuses a rep outright, so the number compared
     * here is the report's count and not the panel's.
     *
     * `A:1` also carries the TWO-VISIT ARRIVAL, which makes this the row-count
     * assertion as well: three plan rows there (D1 completed, D2 completed with
     * two reports filed against it, D3 still open), so the answer is 2 — and 3
     * would mean the newest-per-plan pick had been lost and the list had
     * re-inflated past the count, the exact bug it replaced.
     */
    it("agrees with the report count for the rep reading their own institute", async () => {
      const count = await reportCount(repAClient, inst["A:1"]);
      expect(count).toBe(2);

      const rows = await listAt(repAClient, inst["A:1"]);
      expect(rows).toHaveLength(count!);
      // One row per ARRIVAL, however many reports were filed against it.
      expect(new Set(rows.map((r) => r.planId)).size).toBe(rows.length);
      // The newest of the two reports on the D2 arrival, not the first.
      const d2 = rows.find((r) => r.date === D2)!;
      expect(d2.remarks).toBe(`${tag} corrected report`);
      // And the supervisor above them sees the same institute the same way.
      expect(await panelCount(admin, repA, inst["A:1"])).toBe(rows.length);
      expect(await listAt(admin, inst["A:1"])).toHaveLength(rows.length);
    });

    /**
     * The open D3 arrival and the cancelled one are the two halves of the
     * counting rule, and the list has to drop both — otherwise it is a list of
     * visits that includes one nobody has finished.
     */
    it("leaves out the open and the cancelled arrivals, exactly as the count does", async () => {
      const rows = await listAt(admin, inst["A:1"]);
      expect(rows.map((r) => r.date).toSorted()).toEqual([D1, D2]);
      for (const row of rows) expect(row.checkoutAt).not.toBeNull();

      /*
       * `A:2` is the sharper half: its D2 arrival was SWEPT
       * (`checkout_missing`), which `plan_visit_status()` calls "Completed" and
       * the counting rule does not. One row there, not two.
       */
      const atA2 = await listAt(admin, inst["A:2"]);
      expect(atA2.map((r) => r.date)).toEqual([D1]);
      expect(await reportCount(admin, inst["A:2"])).toBe(1);
    });

    /**
     * ⚠ LIFETIME, NOT THE REPORT'S RANGE. `B:2` has one completed arrival
     * inside D1..D3 and one outside it, so the panel shows one row and the
     * count — and therefore the list — says two. A date bound creeping into the
     * read is the easiest way to break this, and it would break it silently.
     */
    it("has no date bound, so it reaches arrivals the panel never showed", async () => {
      expect(await panelCount(admin, repB, inst["B:2"])).toBe(2);
      const rows = await listAt(admin, inst["B:2"]);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.date).toSorted()).toEqual([D0, D3]);
    });

    /**
     * Numbering is over the reader's own visible set, ascending, and the
     * shaping renders it newest-first. On the shared school the lead sees one
     * visit and it is "Visit 1" — not "Visit 2", which would be numbering
     * against a row they cannot see and a number they cannot reconcile with the
     * count beside it.
     */
    it("numbers over the rows the reader can see, newest first", async () => {
      const adminShaped = shapeVisitHistory(await listAt(admin, inst["SHARED"]));
      expect(adminShaped.map((r) => r.number)).toEqual([2, 1]);
      // Newest at the top: rep B arrived at 10:00, rep X at 08:00.
      expect(adminShaped[0].repName).toBe(`${tag} rep B`);

      const leadShaped = shapeVisitHistory(await listAt(lead, inst["SHARED"]));
      expect(leadShaped.map((r) => r.number)).toEqual([1]);
    });

    /**
     * ⚠ AN UNREADABLE INSTITUTE IS NOT AN UNREADABLE LIST, and that is why the
     * read is keyed on `daily_plans.institute_id` rather than on a join to
     * `institutes`. An `institutes!inner` embed would return nothing for a
     * caller the registry row is hidden from and leave a non-zero count with an
     * empty list under it — the one failure this section exists to prevent.
     *
     * Asserted against the two counts rather than against an assumed null on
     * the registry read: the point is that the LIST does not depend on it.
     */
    it("lists the arrivals from daily_plans alone, never through institutes", async () => {
      const rows = await listAt(lead, inst["B:1"]);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows).toHaveLength((await reportCount(lead, inst["B:1"]))!);
      expect(rows).toHaveLength((await panelCount(lead, repB, inst["B:1"]))!);
    });

    /**
     * A stranger gets an empty list and no error — RLS answering, not the app
     * refusing. Asserted because "empty" must come from the policy rather than
     * from a thrown query the action would have turned into a sentence, and
     * because it is the same zero their count would show.
     */
    it("is empty for a signed-out caller", async () => {
      const stranger = createClient(url!, anon!, { auth: { persistSession: false } });
      expect(await listAt(stranger, inst["A:1"])).toEqual([]);
      expect(await reportCount(stranger, inst["A:1"])).toBe(0);
    });
  });
});
