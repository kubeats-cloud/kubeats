import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
/*
 * ⚠ THE REAL SHAPING AND THE REAL EXPORT BUILDER, IMPORTED ON PURPOSE. Every one
 * of these TAKES a Supabase client and creates none of its own, so handing them
 * one of this suite's authenticated sessions exercises the real RPC, the real
 * server paging and the real four-sheet writer end to end. `server-only` is
 * aliased to an empty module under vitest; vitest.config.mts explains why that
 * does not weaken the guard.
 *
 * It matters here more than it would for a smaller feature: the chain between
 * "what Postgres counted" and "what the client reads on a card" is exactly where
 * a null Class 12 count quietly becomes a zero, and hand-written literals would
 * prove only that the RPC works on literals.
 */
import {
  buildRepSummary,
  getAllRegisteredInstituteRows,
  getRegisteredInstituteRows,
  getRegisteredInstitutesBreakdown,
  getRegisteredInstitutesSummary,
  registeredInstitutesReconcile,
  splitBoards,
  REGISTERED_INSTITUTE_COLUMNS,
} from "@/lib/registered-institutes";
import {
  emptyRegisteredInstitutesFilters,
  readRegisteredInstitutesFilters,
  registeredInstitutesRpcArgs,
} from "@/lib/validation/registered-institutes-filters";
import { buildRegisteredInstitutesExport } from "@/lib/exports/registered-institutes-export";

/**
 * Migration 0102's behavioural half — the Registered Institutes Report.
 *
 * ⚠ WHAT THIS SUITE IS FOR, AND WHY IT CANNOT BE A UNIT TEST. 0102's own
 * DO-block proves the SHAPE — that all three functions are DEFINER and STABLE,
 * that each still calls `supervises()`, that the search_path is pinned, that the
 * head count is never coalesced. None of that proves the BEHAVIOUR, because
 * behaviour needs four authenticated sessions in three different roles asking
 * the same questions and getting different answers. These are the guarantees the
 * client's section 10 and Step 3 of the brief ask to be proved:
 *
 *   1. an admin sees every campus and every representative;
 *   2. a team lead sees their own team's institutes and is SQL-DENIED the rest;
 *   3. a representative sees only their own, and is SQL-DENIED the rest;
 *   4. the cards and the rep-wise counts equal the row data under the same
 *      filters, the Grand Total reconciles, and Unassigned is separate;
 *   5. a drill-down opens exactly the matching institutes, server-paginated;
 *   6. no duplicate institute rows;
 *   7. reassignment — including CROSS-CAMPUS — moves the institute between two
 *      representatives' counts;
 *   8. a null Class 12 count is never summed as a confirmed zero.
 *
 * ⚠ "SQL-DENIED, NOT HIDDEN IN THE UI" IS THE POINT OF HALF OF THESE. The
 * functions are SECURITY DEFINER, so RLS is not in the way and `supervises()` is
 * the only boundary there is. A test that asserted a component rendered nothing
 * would pass against a function that returned everything.
 *
 * SELF-SKIPPING, like `leads.test.ts`: without the three environment variables
 * there is no project to talk to, so the suite skips rather than failing. That
 * is what keeps CI honest — `SUPABASE_SERVICE_ROLE_KEY` is deliberately absent
 * there, so these never run against a real project from a pipeline.
 *
 * ⚠ IT CREATES ITS OWN INSTITUTES AND DELETES THEM AGAIN, and unlike
 * `leads.test.ts` it replaces NOTHING: this report is read-only, so there is no
 * destructive path to guard against. Every row it makes is tagged and removed in
 * `afterAll`.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:ri:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/** Narrow every read to THIS run's institutes. The report's own search bar. */
const onlyOurs = () =>
  registeredInstitutesRpcArgs(
    readRegisteredInstitutesFilters({ q: tag }),
  );

suite("0102 the Registered Institutes Report", () => {
  const users: string[] = [];
  let admin: SupabaseClient;
  let lead: SupabaseClient;
  let otherLead: SupabaseClient;
  let repA: SupabaseClient;
  let repB: SupabaseClient;
  let adminId = "";
  let repAId = "";
  let repBId = "";
  let repCId = "";
  let campusOne = "";
  let campusTwo = "";
  const institutes: string[] = [];

  const makeUser = async (
    role: "admin" | "team_lead" | "rep",
    campusId: string | null,
    leadId: string | null = null,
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
      team_lead_id: leadId,
    });
    if (profile.error) throw profile.error;
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { client, id };
  };

  /**
   * An institute, inserted with the SERVICE key.
   *
   * ⚠ DELIBERATELY NOT THROUGH THE REGISTRATION FORM'S ACTION. The brief forbids
   * touching that form, and this suite is about the REPORT — what it needs is
   * rows with known owners, campuses, boards and Class 12 shapes, including
   * combinations a rep could not create for themselves (an institute on another
   * campus, an unowned one). The columns written here are exactly the ones
   * `instituteSchema` writes; nothing about the form is being exercised or
   * changed.
   */
  const makeInstitute = async (over: Record<string, unknown>) => {
    const inserted = await service
      .from("institutes")
      .insert({
        name: `${tag} institute`,
        type: "school",
        campus_id: campusOne,
        boards: ["CBSE"],
        class11: [],
        class12: {},
        state: "West Bengal",
        city: "Kolkata",
        area: "Salt Lake",
        pincode: "700091",
        ...over,
      })
      .select("id")
      .single();
    if (inserted.error) throw inserted.error;
    institutes.push(inserted.data.id as string);
    return inserted.data.id as string;
  };

  beforeAll(async () => {
    const campuses = await service.from("campuses").select("id").limit(2);
    if (campuses.error) throw campuses.error;
    campusOne = campuses.data?.[0]?.id ?? "";
    campusTwo = campuses.data?.[1]?.id ?? campusOne;
    if (!campusOne) throw new Error("No campus to put the test members on.");

    // An admin has no campus (FO021); a team lead and a rep each have one.
    const adminUser = await makeUser("admin", null);
    admin = adminUser.client;
    adminId = adminUser.id;

    const leadUser = await makeUser("team_lead", campusOne);
    lead = leadUser.client;
    const otherLeadUser = await makeUser("team_lead", campusOne);
    otherLead = otherLeadUser.client;

    // Rep A and rep B report to the first team lead; rep C reports to the
    // second, on the SECOND campus — which is what makes a cross-campus
    // reassignment askable.
    const aUser = await makeUser("rep", campusOne, leadUser.id);
    const bUser = await makeUser("rep", campusOne, leadUser.id);
    const cUser = await makeUser("rep", campusTwo, otherLeadUser.id);
    repA = aUser.client;
    repB = bUser.client;
    repAId = aUser.id;
    repBId = bUser.id;
    repCId = cUser.id;

    /*
     * The fixture, chosen so every figure in the report has something to be
     * wrong about:
     *
     *   rep A   2 schools (one with a Class 12 count, one WITHOUT), 1 coaching
     *   rep B   1 consultant, no Class 12 count anywhere
     *   rep C   1 school on the OTHER campus
     *   none    1 unowned school — the Unassigned bucket
     *   deleted 1 soft-deleted school, which must appear in nothing
     */
    await makeInstitute({
      name: `${tag} A-school-counted`,
      registered_by: repAId,
      type: "school",
      class11: ["science", "commerce"],
      class12: { science: 40, commerce: 30 },
      boards: ["CBSE", "NIOS"],
    });
    await makeInstitute({
      name: `${tag} A-school-uncounted`,
      registered_by: repAId,
      type: "school",
      class11: ["science"],
      // No Class 12 stream ticked at all — the absence the client's rule is about.
      class12: {},
    });
    await makeInstitute({
      name: `${tag} A-coaching`,
      registered_by: repAId,
      type: "coaching",
      city: "Patna",
      state: "Bihar",
    });
    await makeInstitute({
      name: `${tag} B-consultant`,
      registered_by: repBId,
      type: "consultant",
    });
    await makeInstitute({
      name: `${tag} C-school-other-campus`,
      registered_by: repCId,
      campus_id: campusTwo,
      type: "school",
    });
    await makeInstitute({
      name: `${tag} unowned-school`,
      registered_by: null,
      type: "school",
    });
    /*
     * ⚠ THE SOFT-DELETED ONE IS CREATED LIVE AND THEN DELETED AS THE ADMIN, not
     * inserted with `deleted_at` already set.
     *
     * `guard_institute_deletion()` (0051) is a BEFORE INSERT OR UPDATE trigger
     * that refuses any write touching `deleted_at` unless `is_admin()` — and the
     * service key bypasses RLS but NOT triggers, while `auth.uid()` is null for
     * it, so `is_admin()` is false. The insert therefore fails with "Only an
     * admin can delete an institute", which is the rule working: a service-role
     * backfill is exactly the thing it is there to catch.
     *
     * `soft_delete_institute()` is the app's own path and takes the admin's
     * session, so this is also the more honest fixture.
     */
    const doomed = await makeInstitute({
      name: `${tag} deleted-school`,
      registered_by: repAId,
      type: "school",
    });
    const deleted = await admin.rpc("soft_delete_institute", {
      p_institute: doomed,
    });
    if (deleted.error) throw deleted.error;
  });

  afterAll(async () => {
    if (!configured) return;

    // The institutes first: nothing references them, and the report is
    // read-only, so this is a plain delete rather than a soft one.
    if (institutes.length > 0) {
      await service.from("institutes").delete().in("id", institutes);
    }

    /*
     * ⚠ THE PROFILE ROW AS WELL AS THE AUTH USER. `auth.admin.deleteUser()`
     * removes the row in `auth.users` and nothing in `public.profiles`, so every
     * run would otherwise leave six synthetic members behind — and they
     * ACCUMULATE into this very report's Representative filter.
     *
     * `delete from profiles` as the service client does NOT work: 0063's
     * append-only trigger on `call_report_edits` is STATEMENT-level and fires on
     * the cascade even when the member has no edit history. `delete_member()`
     * (0068) is the only thing that gets past it. `leads.test.ts` records the
     * full post-mortem; this is the same teardown for the same reason.
     *
     * It refuses the caller themselves, so the fixture's own admin survives as
     * one known residue per run. Clear it on a local database with
     * `delete from public.profiles where name like 'test:ri:%';` as a superuser.
     */
    for (const id of users) {
      if (id === adminId) continue;
      const removed = await admin.rpc("delete_member", { p_member: id });
      if (removed.error) {
        console.warn(
          `[registered-institutes.test] delete_member(${id}) failed: ${removed.error.message}`,
        );
      }
    }
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  /* ---------------------------------------------------------------- */
  /* 1-3. Role scoping, in SQL                                          */
  /* ---------------------------------------------------------------- */

  describe("role-based access is the SQL's, not the UI's", () => {
    it("an admin sees every representative, every campus and the unowned row", async () => {
      const summary = await getRegisteredInstitutesSummary(admin, onlyOurs());
      expect(summary.ok).toBe(true);
      if (!summary.ok) return;

      // Six live institutes; the soft-deleted one is in nothing.
      expect(summary.data.total_institutes).toBe(6);
      expect(summary.data.schools).toBe(4);
      expect(summary.data.coaching).toBe(1);
      expect(summary.data.consultants).toBe(1);
      expect(summary.data.assigned).toBe(5);
      expect(summary.data.unassigned).toBe(1);
    });

    /**
     * ⚠ THE TEAM LEAD SEES THEIR OWN TEAM AND NOT THE OTHER'S, AND THE UNOWNED
     * ROW IS NOT THEIRS EITHER. `supervises(null)` is false and the explicit
     * admin clause is what admits the unowned ones — so a team lead's Total
     * Unassigned is 0 whatever the registry holds, which is correct: an unowned
     * institute is on nobody's team.
     */
    it("a team lead sees only their own team's institutes", async () => {
      const summary = await getRegisteredInstitutesSummary(lead, onlyOurs());
      expect(summary.ok).toBe(true);
      if (!summary.ok) return;

      // Rep A's three plus rep B's one. Not rep C's, and not the unowned one.
      expect(summary.data.total_institutes).toBe(4);
      expect(summary.data.schools).toBe(2);
      expect(summary.data.coaching).toBe(1);
      expect(summary.data.consultants).toBe(1);
      expect(summary.data.assigned).toBe(4);
      expect(summary.data.unassigned).toBe(0);
    });

    it("the other team lead sees only theirs", async () => {
      const summary = await getRegisteredInstitutesSummary(otherLead, onlyOurs());
      expect(summary.ok).toBe(true);
      if (!summary.ok) return;
      expect(summary.data.total_institutes).toBe(1);
      expect(summary.data.schools).toBe(1);
    });

    /**
     * ⚠ A REPRESENTATIVE IS IN SCOPE HERE, WHICH IS THE OPPOSITE OF THE LEADS
     * REPORT. `leads_report_v2()` carries `and not public.is_rep()`; this report
     * deliberately does not, because the client's section 10 asks for a rep to
     * see their own assigned institutes. 0102 §8g asserts the absence so the
     * exclusion cannot be copied back in.
     */
    it("a representative sees their own institutes and nobody else's", async () => {
      const summary = await getRegisteredInstitutesSummary(repA, onlyOurs());
      expect(summary.ok).toBe(true);
      if (!summary.ok) return;
      expect(summary.data.total_institutes).toBe(3);
      expect(summary.data.schools).toBe(2);
      expect(summary.data.coaching).toBe(1);
      expect(summary.data.consultants).toBe(0);
      expect(summary.data.unassigned).toBe(0);

      const other = await getRegisteredInstitutesSummary(repB, onlyOurs());
      expect(other.ok).toBe(true);
      if (!other.ok) return;
      expect(other.data.total_institutes).toBe(1);
      expect(other.data.consultants).toBe(1);
    });

    it("the rows a rep reads are only their own, by name", async () => {
      const rows = await getRegisteredInstituteRows(repA, onlyOurs(), {
        limit: 50,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      expect(rows.data.total).toBe(3);
      for (const row of rows.data.rows) {
        expect(row.institute_name).not.toContain("B-consultant");
        expect(row.institute_name).not.toContain("C-school");
        expect(row.institute_name).not.toContain("unowned");
        expect(row.institute_name).not.toContain("deleted");
      }
    });

    /**
     * ⚠ SQL-DENIED, NOT MERELY EMPTY. `registered_institute_rows()` RAISES for a
     * representative the caller does not supervise rather than quietly returning
     * nothing — because a function whose correctness depends on a CTE nobody
     * reads is one edit away from being a leak. 0102 §6 records the argument.
     */
    it("refuses a representative the caller does not supervise", async () => {
      const asRep = await repA.rpc("registered_institute_rows", {
        p_rep: repBId,
        p_limit: 50,
        p_offset: 0,
      });
      expect(asRep.error).not.toBeNull();
      expect(asRep.error?.message ?? "").toMatch(/not permitted/i);

      const asOtherLead = await otherLead.rpc("registered_institute_rows", {
        p_rep: repAId,
        p_limit: 50,
        p_offset: 0,
      });
      expect(asOtherLead.error).not.toBeNull();

      // And the supervisor who DOES supervise them is let through.
      const ok = await lead.rpc("registered_institute_rows", {
        p_rep: repAId,
        p_limit: 50,
        p_offset: 0,
      });
      expect(ok.error).toBeNull();
    });

    it("refuses an unknown institute type rather than widening the answer", async () => {
      const bad = await admin.rpc("registered_institute_rows", {
        p_type: "university",
        p_limit: 50,
        p_offset: 0,
      });
      expect(bad.error).not.toBeNull();
      expect(bad.error?.message ?? "").toMatch(/unknown institute type/i);
    });

    it("refuses an unknown grouping rather than defaulting to one", async () => {
      const bad = await admin.rpc("registered_institutes_breakdown", {
        p_group: "pincode",
      });
      expect(bad.error).not.toBeNull();
      expect(bad.error?.message ?? "").toMatch(/unknown grouping/i);
    });

    /**
     * ⚠ ANONYMOUS HOLDS NOTHING. The grants are to `authenticated`; a caller with
     * no session must not reach any of the three. This is the one assertion that
     * would catch a `grant execute ... to anon` slipping in.
     */
    it("gives an anonymous caller nothing", async () => {
      const guest = createClient(url!, anon!, {
        auth: { persistSession: false },
      });
      for (const fn of [
        "registered_institutes_summary",
        "registered_institute_rows",
      ]) {
        const result = await guest.rpc(fn, {});
        expect(result.error).not.toBeNull();
      }
      const grouped = await guest.rpc("registered_institutes_breakdown", {
        p_group: "rep",
      });
      expect(grouped.error).not.toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* 4. The cards, the rep-wise counts and the Grand Total reconcile    */
  /* ---------------------------------------------------------------- */

  describe("the figures reconcile under the same filters", () => {
    it("the cards partition the total and the rep rows sum to it", async () => {
      const filters = onlyOurs();
      const [summary, breakdown] = await Promise.all([
        getRegisteredInstitutesSummary(admin, filters),
        getRegisteredInstitutesBreakdown(admin, "rep", filters),
      ]);
      expect(summary.ok && breakdown.ok).toBe(true);
      if (!summary.ok || !breakdown.ok) return;

      const { grandTotal } = buildRepSummary(breakdown.data);
      // The page's own check, run against real data.
      expect(registeredInstitutesReconcile(summary.data, grandTotal)).toBe(true);
      expect(grandTotal.total).toBe(summary.data.total_institutes);
      expect(grandTotal.schools).toBe(summary.data.schools);
      expect(grandTotal.coaching).toBe(summary.data.coaching);
      expect(grandTotal.consultants).toBe(summary.data.consultants);
    });

    it("equals the number of rows the table lists", async () => {
      const filters = onlyOurs();
      const [summary, rows] = await Promise.all([
        getRegisteredInstitutesSummary(admin, filters),
        getRegisteredInstituteRows(admin, filters, { limit: 200, offset: 0 }),
      ]);
      expect(summary.ok && rows.ok).toBe(true);
      if (!summary.ok || !rows.ok) return;
      expect(rows.data.total).toBe(summary.data.total_institutes);
      expect(rows.data.rows).toHaveLength(summary.data.total_institutes);
    });

    /**
     * ⚠ THE UNASSIGNED ROW IS SEPARATE AND IS IN THE SUM. Separate, because the
     * client asks for it shown apart from the representatives; in the sum,
     * because a Grand Total that left it out would disagree with the Total
     * Registered card by exactly its size.
     */
    it("keeps Unassigned as its own row and counts it in the total", async () => {
      const breakdown = await getRegisteredInstitutesBreakdown(
        admin,
        "rep",
        onlyOurs(),
      );
      expect(breakdown.ok).toBe(true);
      if (!breakdown.ok) return;

      const { reps, grandTotal } = buildRepSummary(breakdown.data);
      const unassigned = reps.filter((row) => row.unassigned);
      expect(unassigned).toHaveLength(1);
      expect(unassigned[0]?.total).toBe(1);
      expect(unassigned[0]?.repId).toBeNull();
      // Last, so it reads after the named representatives.
      expect(reps[reps.length - 1]?.unassigned).toBe(true);
      expect(grandTotal.total).toBe(6);
    });

    it("narrows every figure identically when a filter is applied", async () => {
      const filters = registeredInstitutesRpcArgs(
        readRegisteredInstitutesFilters({ q: tag, type: "school" }),
      );
      const [summary, breakdown, rows] = await Promise.all([
        getRegisteredInstitutesSummary(admin, filters),
        getRegisteredInstitutesBreakdown(admin, "rep", filters),
        getRegisteredInstituteRows(admin, filters, { limit: 200, offset: 0 }),
      ]);
      expect(summary.ok && breakdown.ok && rows.ok).toBe(true);
      if (!summary.ok || !breakdown.ok || !rows.ok) return;

      expect(summary.data.total_institutes).toBe(4);
      expect(summary.data.coaching).toBe(0);
      expect(summary.data.consultants).toBe(0);
      expect(rows.data.total).toBe(4);
      expect(buildRepSummary(breakdown.data).grandTotal.total).toBe(4);
      expect(
        registeredInstitutesReconcile(
          summary.data,
          buildRepSummary(breakdown.data).grandTotal,
        ),
      ).toBe(true);
    });

    it("narrows by campus, city, board and stream", async () => {
      const ask = async (over: Record<string, string | string[]>) => {
        const result = await getRegisteredInstitutesSummary(
          admin,
          registeredInstitutesRpcArgs(
            readRegisteredInstitutesFilters({ q: tag, ...over }),
          ),
        );
        if (!result.ok) throw new Error(result.error);
        return result.data.total_institutes;
      };

      // Rep C's institute is the only one on the second campus.
      if (campusTwo !== campusOne) expect(await ask({ campus: campusTwo })).toBe(1);
      expect(await ask({ city: "Patna" })).toBe(1);
      expect(await ask({ state: "Bihar" })).toBe(1);
      expect(await ask({ pincode: "700091" })).toBe(6);
      // `boards && p_boards` is array OVERLAP: the one institute carrying NIOS.
      expect(await ask({ board: "NIOS" })).toBe(1);
      expect(await ask({ board: "CBSE" })).toBe(6);
      // `class11 && p_class11`, and `class12 ?| p_class12` over the jsonb KEYS.
      expect(await ask({ class11: "science" })).toBe(2);
      expect(await ask({ class12: "commerce" })).toBe(1);
      expect(await ask({ assigned: "unassigned" })).toBe(1);
      expect(await ask({ assigned: "assigned" })).toBe(5);
      expect(await ask({ rep: repAId })).toBe(3);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 5. The drill-down                                                  */
  /* ---------------------------------------------------------------- */

  describe("a clicked count opens exactly the matching institutes", () => {
    it("matches the rep-wise figure it was opened from", async () => {
      const filters = onlyOurs();
      const breakdown = await getRegisteredInstitutesBreakdown(
        admin,
        "rep",
        filters,
      );
      expect(breakdown.ok).toBe(true);
      if (!breakdown.ok) return;

      const { reps } = buildRepSummary(breakdown.data);
      for (const rep of reps) {
        for (const [type, expected] of [
          ["school", rep.schools],
          ["coaching", rep.coaching],
          ["consultant", rep.consultants],
        ] as const) {
          const rows = await getRegisteredInstituteRows(admin, filters, {
            rep: rep.repId,
            unassigned: rep.unassigned,
            type,
            limit: 200,
            offset: 0,
          });
          expect(rows.ok).toBe(true);
          if (!rows.ok) continue;
          // The panel's own check, run against real data.
          expect(rows.data.total).toBe(expected);
        }
        // And the row's own Total.
        const all = await getRegisteredInstituteRows(admin, filters, {
          rep: rep.repId,
          unassigned: rep.unassigned,
          limit: 200,
          offset: 0,
        });
        expect(all.ok).toBe(true);
        if (all.ok) expect(all.data.total).toBe(rep.total);
      }
    });

    /**
     * ⚠ A NULL `rep` IS NOT THE SAME QUESTION AS `unassigned`. Null means every
     * representative in scope — what a Grand Total cell means — and the flag
     * means the unowned ones. If the two were collapsed, the Unassigned row
     * would open the whole report.
     */
    it("tells a Grand Total click apart from an Unassigned click", async () => {
      const filters = onlyOurs();
      const everything = await getRegisteredInstituteRows(admin, filters, {
        rep: null,
        unassigned: false,
        limit: 200,
        offset: 0,
      });
      const unowned = await getRegisteredInstituteRows(admin, filters, {
        rep: null,
        unassigned: true,
        limit: 200,
        offset: 0,
      });
      expect(everything.ok && unowned.ok).toBe(true);
      if (!everything.ok || !unowned.ok) return;
      expect(everything.data.total).toBe(6);
      expect(unowned.data.total).toBe(1);
      expect(unowned.data.rows[0]?.institute_name).toContain("unowned");
      expect(unowned.data.rows[0]?.rep_name).toBeNull();
    });

    /**
     * ⚠ THE SERIAL NUMBER IS ABSOLUTE AND THE PAGES DO NOT OVERLAP. Both are
     * windows over the whole matched set computed before the LIMIT, and the
     * `(sort, institute_name, id)` tie-break is what makes the order TOTAL. An
     * unordered paged read is the classic way to assemble a list with duplicates
     * in it and holes where rows used to be.
     */
    it("pages on the server with an absolute Sr. No. and no overlap", async () => {
      const filters = onlyOurs();
      const first = await getRegisteredInstituteRows(admin, filters, {
        limit: 2,
        offset: 0,
      });
      const second = await getRegisteredInstituteRows(admin, filters, {
        limit: 2,
        offset: 2,
      });
      const third = await getRegisteredInstituteRows(admin, filters, {
        limit: 2,
        offset: 4,
      });
      expect(first.ok && second.ok && third.ok).toBe(true);
      if (!first.ok || !second.ok || !third.ok) return;

      // `total_count` is the size of the SET, not of the page.
      expect(first.data.total).toBe(6);
      expect(second.data.total).toBe(6);
      expect(first.data.rows.map((r) => Number(r.sr_no))).toEqual([1, 2]);
      expect(second.data.rows.map((r) => Number(r.sr_no))).toEqual([3, 4]);
      expect(third.data.rows.map((r) => Number(r.sr_no))).toEqual([5, 6]);

      const ids = [
        ...first.data.rows,
        ...second.data.rows,
        ...third.data.rows,
      ].map((r) => r.id);
      expect(new Set(ids).size).toBe(6);
    });

    it("clamps a forged page size rather than honouring it", async () => {
      const huge = await admin.rpc("registered_institute_rows", {
        p_limit: 100_000,
        p_offset: 0,
        p_q: tag,
      });
      expect(huge.error).toBeNull();
      expect((huge.data as unknown[]).length).toBeLessThanOrEqual(200);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 6. No duplicates                                                   */
  /* ---------------------------------------------------------------- */

  it("lists one row per institute, never two", async () => {
    const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
      limit: 200,
      offset: 0,
    });
    expect(rows.ok).toBe(true);
    if (!rows.ok) return;
    const ids = rows.data.rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  /* ---------------------------------------------------------------- */
  /* 7. Reassignment, including cross-campus                            */
  /* ---------------------------------------------------------------- */

  describe("reassignment moves the institute between two reps' counts", () => {
    /**
     * ⚠ CROSS-CAMPUS, WHICH IS THE CASE THE CLIENT NAMES. Migration 0062 lets an
     * admin reassign to a rep on any campus and says in terms that it never
     * moves `institutes.campus_id` — so after the move the institute stays on
     * campus one while its owner sits on campus two. Both facts are reported:
     * the table's Campus column is the INSTITUTE's and the rep summary's is the
     * REP's.
     */
    it("moves ownership without moving the institute's campus", async () => {
      const moving = await makeInstitute({
        name: `${tag} to-be-reassigned`,
        registered_by: repAId,
        type: "coaching",
        campus_id: campusOne,
      });

      const before = await getRegisteredInstitutesBreakdown(
        admin,
        "rep",
        onlyOurs(),
      );
      expect(before.ok).toBe(true);
      if (!before.ok) return;
      const beforeA = before.data.find((r) => r.group_key === repAId);
      const beforeC = before.data.find((r) => r.group_key === repCId);
      expect(beforeA?.coaching).toBe(2);
      expect(beforeC?.coaching).toBe(0);

      // The admin's own reassignment path: one column, which FO025 guards.
      const moved = await admin
        .from("institutes")
        .update({ registered_by: repCId })
        .eq("id", moving);
      expect(moved.error).toBeNull();

      const after = await getRegisteredInstitutesBreakdown(
        admin,
        "rep",
        onlyOurs(),
      );
      expect(after.ok).toBe(true);
      if (!after.ok) return;
      const afterA = after.data.find((r) => r.group_key === repAId);
      const afterC = after.data.find((r) => r.group_key === repCId);
      expect(afterA?.coaching).toBe(1);
      expect(afterC?.coaching).toBe(1);

      // The institute's own campus did NOT move.
      const row = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repCId,
        type: "coaching",
        limit: 10,
        offset: 0,
      });
      expect(row.ok).toBe(true);
      if (!row.ok) return;
      expect(row.data.rows).toHaveLength(1);
      expect(row.data.rows[0]?.rep_name).toContain("rep");
      // Campus one's name, not campus two's — proved by asking the filter.
      const onCampusOne = await getRegisteredInstitutesSummary(
        admin,
        registeredInstitutesRpcArgs(
          readRegisteredInstitutesFilters({ q: tag, campus: campusOne }),
        ),
      );
      expect(onCampusOne.ok).toBe(true);
      if (onCampusOne.ok) {
        expect(onCampusOne.data.coaching).toBe(2);
      }

      /*
       * ⚠ AND "Registered By" IS STILL REP A. Reassignment REWRITES
       * `registered_by`, so the current owner is all that column remembers; the
       * original is the first `from_rep` in `institute_reassignment_history`,
       * which is what 0102 §6 recovers. This is the assertion that proves the
       * client's "show original registration info separately from current
       * assignment".
       */
      expect(row.data.rows[0]?.reassigned).toBe(true);
      expect(row.data.rows[0]?.registered_by_name).not.toBe(
        row.data.rows[0]?.rep_name,
      );
    });

    it("leaves Registered By equal to the owner for an institute never moved", async () => {
      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repBId,
        limit: 10,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      expect(rows.data.rows[0]?.reassigned).toBe(false);
      expect(rows.data.rows[0]?.registered_by_name).toBe(
        rows.data.rows[0]?.rep_name,
      );
    });
  });

  /* ---------------------------------------------------------------- */
  /* 8. The null Class 12 count                                         */
  /* ---------------------------------------------------------------- */

  describe("a missing Class 12 count is never a confirmed zero", () => {
    it("is null on the row that records none, and a figure on the one that does", async () => {
      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repAId,
        type: "school",
        limit: 10,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;

      const counted = rows.data.rows.find((r) =>
        r.institute_name.includes("A-school-counted"),
      );
      const uncounted = rows.data.rows.find((r) =>
        r.institute_name.includes("A-school-uncounted"),
      );
      expect(counted?.class12_students).toBe(70);
      expect(counted?.class12_streams).toBe("commerce, science");
      // The absence: no stream ticked at all.
      expect(uncounted?.class12_students).toBeNull();
      expect(uncounted?.class12_streams).toBeNull();
      // Class 11 is a separate array and is NOT affected.
      expect(uncounted?.class11_streams).toBe("science");
    });

    it("sums only what was recorded, and reports null when nothing was", async () => {
      // Rep A has one counted school: the card is 70, not 70 + 0 + 0.
      const withCount = await getRegisteredInstitutesSummary(
        admin,
        registeredInstitutesRpcArgs(
          readRegisteredInstitutesFilters({ q: tag, rep: repAId }),
        ),
      );
      expect(withCount.ok).toBe(true);
      if (withCount.ok) expect(withCount.data.class12_students).toBe(70);

      // Rep B records none at all: NULL, not 0.
      const withNone = await getRegisteredInstitutesSummary(
        admin,
        registeredInstitutesRpcArgs(
          readRegisteredInstitutesFilters({ q: tag, rep: repBId }),
        ),
      );
      expect(withNone.ok).toBe(true);
      if (withNone.ok) expect(withNone.data.class12_students).toBeNull();
    });

    it("keeps the per-group figure null in the breakdown too", async () => {
      const breakdown = await getRegisteredInstitutesBreakdown(
        admin,
        "rep",
        onlyOurs(),
      );
      expect(breakdown.ok).toBe(true);
      if (!breakdown.ok) return;
      expect(
        breakdown.data.find((r) => r.group_key === repAId)?.class12_students,
      ).toBe(70);
      expect(
        breakdown.data.find((r) => r.group_key === repBId)?.class12_students,
      ).toBeNull();
    });

    /** A counted ZERO is a real figure and must not become "not recorded". */
    it("tells a counted zero apart from no count at all", async () => {
      const zeroed = await makeInstitute({
        name: `${tag} zero-counted`,
        registered_by: repBId,
        type: "school",
        class12: { science: 0 },
      });
      expect(zeroed).toBeTruthy();

      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repBId,
        type: "school",
        limit: 10,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      const row = rows.data.rows.find((r) =>
        r.institute_name.includes("zero-counted"),
      );
      expect(row?.class12_students).toBe(0);
      expect(row?.class12_streams).toBe("science");

      // And the card for rep B is now a true 0 rather than null.
      const summary = await getRegisteredInstitutesSummary(
        admin,
        registeredInstitutesRpcArgs(
          readRegisteredInstitutesFilters({ q: tag, rep: repBId }),
        ),
      );
      expect(summary.ok).toBe(true);
      if (summary.ok) expect(summary.data.class12_students).toBe(0);
    });
  });

  /* ---------------------------------------------------------------- */
  /* The other groupings, the filter options, and the export            */
  /* ---------------------------------------------------------------- */

  describe("the campus and state/city groupings", () => {
    it("partitions the same filtered set", async () => {
      const filters = onlyOurs();
      const [summary, campus, places] = await Promise.all([
        getRegisteredInstitutesSummary(admin, filters),
        getRegisteredInstitutesBreakdown(admin, "campus", filters),
        getRegisteredInstitutesBreakdown(admin, "state_city", filters),
      ]);
      expect(summary.ok && campus.ok && places.ok).toBe(true);
      if (!summary.ok || !campus.ok || !places.ok) return;

      const sum = (rows: { total: number }[]) =>
        rows.reduce((acc, row) => acc + row.total, 0);
      expect(sum(campus.data)).toBe(summary.data.total_institutes);
      expect(sum(places.data)).toBe(summary.data.total_institutes);

      // Two states in the fixture: West Bengal and Bihar.
      expect(new Set(places.data.map((row) => row.label)).size).toBe(2);
    });
  });

  describe("the filter option universe", () => {
    /**
     * ⚠ THE OPTIONS IGNORE THE CALLER'S FILTERS, DELIBERATELY. Options computed
     * over the FILTERED rows collapse to the value already chosen, so a reader
     * who picks one city could never pick a second. 0102 §4 records the rule.
     */
    it("does not narrow when a filter is applied", async () => {
      const unfiltered = await getRegisteredInstitutesSummary(admin, onlyOurs());
      const filtered = await getRegisteredInstitutesSummary(
        admin,
        registeredInstitutesRpcArgs(
          readRegisteredInstitutesFilters({ q: tag, city: "Patna" }),
        ),
      );
      expect(unfiltered.ok && filtered.ok).toBe(true);
      if (!unfiltered.ok || !filtered.ok) return;

      // The city list is the same both times, even though the report narrowed.
      const cities = (data: typeof filtered.data) =>
        (data.filter_options?.city ?? []).map((o) => o.value).sort();
      expect(filtered.data.total_institutes).toBe(1);
      expect(cities(filtered.data)).toEqual(cities(unfiltered.data));
      expect(cities(filtered.data).length).toBeGreaterThan(1);
    });

    /**
     * ⚠ AND THEY ARE STILL SCOPED. A team lead must not be offered another
     * team's cities — the option universe ignores FILTERS, never SCOPE.
     */
    it("is still scoped to what the caller may see", async () => {
      const asOtherLead = await getRegisteredInstitutesSummary(
        otherLead,
        onlyOurs(),
      );
      expect(asOtherLead.ok).toBe(true);
      if (!asOtherLead.ok) return;
      const reps = (asOtherLead.data.filter_options?.rep ?? []).map(
        (o) => o.value,
      );
      expect(reps).toContain(repCId);
      expect(reps).not.toContain(repAId);
      expect(reps).not.toContain(repBId);
    });
  });

  describe("the four-sheet download", () => {
    it("carries every matching record, scoped to the caller", async () => {
      const all = await getAllRegisteredInstituteRows(admin, onlyOurs(), {});
      expect(all.ok).toBe(true);
      if (!all.ok) return;
      expect(all.truncated).toBe(false);
      expect(all.rows).toHaveLength(all.total);
      expect(new Set(all.rows.map((r) => r.id)).size).toBe(all.rows.length);

      // A representative's download is their own rows and nobody else's.
      const repRows = await getAllRegisteredInstituteRows(repB, onlyOurs(), {});
      expect(repRows.ok).toBe(true);
      if (!repRows.ok) return;
      expect(repRows.rows.length).toBeLessThan(all.rows.length);
      for (const row of repRows.rows) {
        expect(row.institute_name).not.toContain("A-school");
      }
    });

    it("builds four sheets from the same filters the screen used", async () => {
      const built = await buildRegisteredInstitutesExport(
        admin,
        onlyOurs(),
        ['search “' + tag + '”'],
      );
      expect(built.ok).toBe(true);
      if (!built.ok) return;
      expect(built.filename).toMatch(/^registered-institutes_\d{4}-\d{2}-\d{2}\.xlsx$/);
      expect(built.bytes.byteLength).toBeGreaterThan(0);

      // The sheet names, read straight out of the package.
      const { strFromU8, unzipSync } = await import("fflate");
      const book = strFromU8(
        unzipSync(built.bytes)["xl/workbook.xml"] as Uint8Array,
      );
      expect(book).toContain("Complete Registered Institutes");
      expect(book).toContain("Representative-Wise Summary");
      expect(book).toContain("Campus-Wise Summary");
      expect(book).toContain("State &amp; City-Wise Summary");
    });

    /**
     * ⚠ THE BOARD SPLIT IS THE APP'S AND THE RPC RETURNS THE ARRAY RAW. This is
     * the one column pair with no column behind it, so it is worth proving
     * against real stored data rather than against a literal.
     */
    it("splits Board and Other Board from the stored array", async () => {
      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repAId,
        type: "school",
        limit: 10,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      const withNios = rows.data.rows.find((r) =>
        (r.boards ?? []).includes("NIOS"),
      );
      expect(withNios).toBeTruthy();
      expect(splitBoards(withNios?.boards)).toEqual({
        board: "CBSE",
        otherBoard: "NIOS",
      });
    });

    it("returns every one of the twenty-four columns' values for a real row", async () => {
      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        rep: repAId,
        limit: 1,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      const row = rows.data.rows[0];
      expect(row).toBeTruthy();
      if (!row) return;
      // Every accessor runs against a real payload — a column reading a field
      // the RPC does not return would be `undefined` rather than null.
      for (const column of REGISTERED_INSTITUTE_COLUMNS) {
        const value = column.value(row);
        expect(value === null || typeof value === "string" || typeof value === "number").toBe(
          true,
        );
      }
    });
  });

  /* ---------------------------------------------------------------- */
  /* Sorting                                                            */
  /* ---------------------------------------------------------------- */

  describe("sorting", () => {
    it("orders by the chosen column in the chosen direction", async () => {
      const filters = onlyOurs();
      const asc = await getRegisteredInstituteRows(admin, filters, {
        sort: "name",
        dir: "asc",
        limit: 200,
        offset: 0,
      });
      const desc = await getRegisteredInstituteRows(admin, filters, {
        sort: "name",
        dir: "desc",
        limit: 200,
        offset: 0,
      });
      expect(asc.ok && desc.ok).toBe(true);
      if (!asc.ok || !desc.ok) return;
      expect(asc.data.rows.map((r) => r.institute_name)).toEqual(
        [...desc.data.rows.map((r) => r.institute_name)].reverse(),
      );
    });

    it("falls back to the default for a key it does not know", async () => {
      const filters = onlyOurs();
      const known = await getRegisteredInstituteRows(admin, filters, {
        sort: "name",
        dir: "asc",
        limit: 200,
        offset: 0,
      });
      const unknown = await getRegisteredInstituteRows(admin, filters, {
        sort: "no-such-column",
        dir: "asc",
        limit: 200,
        offset: 0,
      });
      expect(known.ok && unknown.ok).toBe(true);
      if (!known.ok || !unknown.ok) return;
      expect(unknown.data.rows.map((r) => r.id)).toEqual(
        known.data.rows.map((r) => r.id),
      );
    });

    /**
     * ⚠ A NULL SORTS LAST IN BOTH DIRECTIONS, which is what `nulls last` on all
     * four ORDER BY arms buys. An institute with no Class 12 count must not sort
     * as if it had zero — that would be the client's rule broken in the ORDER
     * rather than in the figure.
     */
    it("sorts the Class 12 count without treating a null as zero", async () => {
      const rows = await getRegisteredInstituteRows(admin, onlyOurs(), {
        sort: "class12_students",
        dir: "desc",
        limit: 200,
        offset: 0,
      });
      expect(rows.ok).toBe(true);
      if (!rows.ok) return;
      const counts = rows.data.rows.map((r) => r.class12_students);
      // The counted row leads; the nulls are at the end, after the counted zero.
      expect(counts[0]).toBe(70);
      const firstNull = counts.findIndex((value) => value === null);
      expect(firstNull).toBeGreaterThan(0);
      for (const value of counts.slice(firstNull)) expect(value).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* The report is read-only                                            */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ NOTHING HERE WRITES. All three functions are STABLE, which Postgres
   * enforces; this asks the question from outside, by reading the registry
   * before and after a full report render and comparing. A report that quietly
   * touched `status_updated_at` — the kind of thing a "mark as seen" feature
   * would add later — would fail here.
   */
  it("changes nothing in the registry", async () => {
    const before = await service
      .from("institutes")
      .select("id, name, type, registered_by, campus_id, status, class12, deleted_at")
      .in("id", institutes)
      .order("id");
    expect(before.error).toBeNull();

    const filters = onlyOurs();
    await Promise.all([
      getRegisteredInstitutesSummary(admin, filters),
      getRegisteredInstitutesBreakdown(admin, "rep", filters),
      getRegisteredInstitutesBreakdown(admin, "campus", filters),
      getRegisteredInstitutesBreakdown(admin, "state_city", filters),
      getRegisteredInstituteRows(admin, filters, { limit: 200, offset: 0 }),
      buildRegisteredInstitutesExport(admin, filters, []),
    ]);

    const after = await service
      .from("institutes")
      .select("id, name, type, registered_by, campus_id, status, class12, deleted_at")
      .in("id", institutes)
      .order("id");
    expect(after.error).toBeNull();
    expect(after.data).toEqual(before.data);
  });

  it("is empty and well-formed when nothing matches", async () => {
    const nothing = registeredInstitutesRpcArgs(
      readRegisteredInstitutesFilters({ q: `${tag}-no-such-thing` }),
    );
    const [summary, breakdown, rows] = await Promise.all([
      getRegisteredInstitutesSummary(admin, nothing),
      getRegisteredInstitutesBreakdown(admin, "rep", nothing),
      getRegisteredInstituteRows(admin, nothing, { limit: 50, offset: 0 }),
    ]);
    expect(summary.ok && breakdown.ok && rows.ok).toBe(true);
    if (!summary.ok || !breakdown.ok || !rows.ok) return;
    expect(summary.data.total_institutes).toBe(0);
    // ⚠ NULL, NOT 0. "Nothing is in scope" is not "nobody has Class 12 students".
    expect(summary.data.class12_students).toBeNull();
    expect(breakdown.data).toEqual([]);
    expect(rows.data.rows).toEqual([]);
    expect(rows.data.total).toBe(0);
    expect(buildRepSummary(breakdown.data).grandTotal.total).toBe(0);
    expect(
      registeredInstitutesReconcile(
        summary.data,
        buildRepSummary(breakdown.data).grandTotal,
      ),
    ).toBe(true);
  });

  it("accepts the empty filter set as no filter at all", async () => {
    const everything = registeredInstitutesRpcArgs(
      emptyRegisteredInstitutesFilters(),
    );
    const summary = await getRegisteredInstitutesSummary(admin, everything);
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    // At least this suite's own six, plus whatever else the database holds.
    expect(summary.data.total_institutes).toBeGreaterThanOrEqual(6);
  });
});
