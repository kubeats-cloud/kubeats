import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/report`'s custom range and institute search, end to end through the data
 * layer — plus the two things about the SCREEN that have to stay true.
 *
 * WHAT IS MOCKED AND WHY. There is no database in this suite, so
 * `@/lib/supabase/server` hands back a builder that RECORDS every filter it is
 * given and then returns canned rows. That makes the assertions about which
 * queries were narrowed, and by what, provable without a server — which is the
 * only way to catch the specific failure this work could cause: one of the five
 * reads quietly missing the institute filter and reporting the whole registry's
 * numbers under a filtered heading.
 */

interface RecordedCall {
  table: string;
  filters: [string, unknown][];
}

const mocks = vi.hoisted(() => ({
  calls: [] as RecordedCall[],
  rows: {} as Record<string, unknown[]>,
  rpc: vi.fn(),
  sheet: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: mocks.rpc,
    from(table: string) {
      const record: RecordedCall = { table, filters: [] };
      mocks.calls.push(record);
      const note = (op: string, ...args: unknown[]) => {
        record.filters.push([op, args.length === 1 ? args[0] : args]);
        return builder;
      };
      const builder: Record<string, unknown> = {
        select: (...a: unknown[]) => note("select", ...a),
        eq: (c: string, v: unknown) => note(`eq:${c}`, v),
        is: (c: string, v: unknown) => note(`is:${c}`, v),
        gte: (c: string, v: unknown) => note(`gte:${c}`, v),
        lte: (c: string, v: unknown) => note(`lte:${c}`, v),
        in: (c: string, v: unknown) => note(`in:${c}`, v),
        order: (...a: unknown[]) => note("order", ...a),
        then: (resolve: (value: unknown) => unknown) =>
          resolve({
            data: mocks.rows[table] ?? [],
            // `head: true` counts; the meetings read is the only one that does.
            count: (mocks.rows[`${table}:count`] as unknown as number) ?? 0,
            error: null,
          }),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/place-cache", () => ({ areasFor: async () => new Map() }));
vi.mock("@/lib/xlsx", () => ({ buildWorkbook: mocks.sheet }));

import { getActivityReport } from "@/lib/activity-report";
import { getInstituteActivityModel } from "@/lib/institute-activity-report";
import { buildInstituteActivityExport } from "@/lib/exports/institute-activity-export";

const MEMBER = "11111111-1111-1111-1111-111111111111";

/** Three of the rep's institutes, one of which the search below will match. */
const REGISTRY = [
  { id: "inst-raj", name: "Rajkot Science Academy", city: "Rajkot", area: null },
  { id: "inst-ahd", name: "Alpha Public School", city: "Ahmedabad", area: "Paldi" },
  { id: "inst-sur", name: "Surat Consultants", city: "Surat", area: null },
];

function visit(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-11-12",
    activity: "meeting",
    lifecycle_status: null,
    closed_at: null,
    reported_at: "2026-11-12T10:00:00Z",
    institute_id: "inst-raj",
    daily_plan_id: null,
    institutes: { name: "Rajkot Science Academy", type: "school" },
    ...overrides,
  };
}

/** Every `in:institute_id` filter any query received, flattened. */
const instituteFilters = () =>
  mocks.calls.flatMap((call) =>
    call.filters
      .filter(([op]) => op === "in:institute_id")
      .map(([, value]) => ({ table: call.table, ids: value as string[] })),
  );

const dateBounds = () =>
  mocks.calls.flatMap((call) =>
    call.filters
      .filter(([op]) => op === "gte:date" || op === "lte:date")
      .map(([op, value]) => `${call.table} ${op}=${String(value)}`),
  );

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.rows = { institutes: REGISTRY, visits: [visit()], daily_plans: [] };
  mocks.rpc.mockReset();
  mocks.sheet.mockReset();
  mocks.sheet.mockReturnValue(new Uint8Array());
});

describe("getActivityReport — the existing period path is untouched", () => {
  it("counts over periodRange() when no scope is given", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.range).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(result.report.allTime).toBe(false);
    expect(result.report.search).toBe("");
    // NULL, not 0 — "no search ran" is a different answer from "nothing matched".
    expect(result.report.searchMatches).toBeNull();
    // No institute read, and no institute filter on anything.
    expect(mocks.calls.some((c) => c.table === "institutes")).toBe(false);
    expect(instituteFilters()).toEqual([]);
  });

  it("still reads the month rollup across the one year the range sits in", async () => {
    await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01");
    expect(dateBounds()).toContain("visits gte:date=2026-01-01");
    expect(dateBounds()).toContain("visits lte:date=2026-12-31");
  });

  it("keeps the twelve bare month labels for a single-year range", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01");
    if (!result.ok) return;
    expect(result.report.byMonth).toHaveLength(12);
    expect(result.report.byMonth[0]).toMatchObject({ key: "2026-01", label: "Jan" });
    expect(result.report.byMonth[11]).toMatchObject({ key: "2026-12", label: "Dec" });
  });
});

describe("getActivityReport — a custom range", () => {
  it("uses the given range instead of the period grid", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      range: { start: "2026-11-03", end: "2026-11-19" },
    });
    if (!result.ok) return;
    expect(result.report.range).toEqual({ start: "2026-11-03", end: "2026-11-19" });
    expect(dateBounds()).toContain("visits gte:date=2026-11-03");
    expect(dateBounds()).toContain("visits lte:date=2026-11-19");
    expect(dateBounds()).toContain("daily_plans gte:date=2026-11-03");
    expect(dateBounds()).toContain("daily_plans lte:date=2026-11-19");
  });

  /**
   * ⚠ THE BUG THE OLD CODE HAD. The month rollup read its year off
   * `periodStart.slice(0, 4)` — ONE year — so a range from December into
   * January reported December's visits under January's column and lost a whole
   * year of buckets. The span now comes from the range itself.
   */
  it("derives the month buckets from the RANGE, across a year boundary", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      range: { start: "2026-12-20", end: "2027-01-10" },
    });
    if (!result.ok) return;
    // Twelve per year, both years.
    expect(result.report.byMonth).toHaveLength(24);
    expect(result.report.byMonth[0].key).toBe("2026-01");
    expect(result.report.byMonth.at(-1)!.key).toBe("2027-12");
    // Labelled with the year, or there would be two indistinguishable "Dec"s.
    expect(result.report.byMonth[11].label).toBe("Dec 26");
    expect(result.report.byMonth[23].label).toBe("Dec 27");
    // And the rollup query covers the whole span, not one year of it.
    expect(dateBounds()).toContain("visits gte:date=2026-01-01");
    expect(dateBounds()).toContain("visits lte:date=2027-12-31");
  });
});

describe("getActivityReport — all time", () => {
  /**
   * NO BOUND, NOT A WIDE ONE. A fabricated window would drop any row outside it
   * and would print dates nobody chose into the heading.
   */
  it("sends no date bound on any read", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      allTime: true,
    });
    if (!result.ok) return;
    expect(result.report.allTime).toBe(true);
    expect(result.report.range).toEqual({ start: "", end: "" });
    expect(dateBounds()).toEqual([]);
  });

  it("derives the month buckets from the data when there is no range", async () => {
    mocks.rows.visits = [
      visit({ date: "2025-03-04" }),
      visit({ date: "2026-11-12" }),
    ];
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      allTime: true,
    });
    if (!result.ok) return;
    expect(result.report.byMonth[0].key).toBe("2025-01");
    expect(result.report.byMonth.at(-1)!.key).toBe("2026-12");
    expect(result.report.byMonth).toHaveLength(24);
  });

  it("still produces readable buckets for a rep who has logged nothing", async () => {
    mocks.rows.visits = [];
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      allTime: true,
    });
    if (!result.ok) return;
    expect(result.report.byMonth).toHaveLength(12);
    expect(result.report.totalVisits).toBe(0);
  });
});

describe("getActivityReport — the institute search", () => {
  /**
   * ⚠ THE SET IS RESOLVED FROM THE REP'S OWN REGISTRY, with the same predicate
   * the RPC uses — see `institute-search.test.ts` for the predicate itself.
   */
  it("resolves the matching institutes and narrows every counting read", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      search: "rajkot",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.report.search).toBe("rajkot");
    expect(result.report.searchMatches).toBe(1);

    // The registry read is scoped to this rep's own undeleted institutes —
    // the same rows the RPC's `registry` CTE selects.
    const registryRead = mocks.calls.find((c) => c.table === "institutes");
    expect(registryRead).toBeDefined();
    expect(registryRead!.filters).toEqual(
      expect.arrayContaining([
        ["eq:registered_by", MEMBER],
        ["is:deleted_at", null],
      ]),
    );

    /*
     * ALL FIVE READS NARROWED. Four `visits`/`daily_plans` queries plus the
     * all-time year rollup — the one that is deliberately NOT date-bounded but
     * IS institute-bounded, because with a search applied it would otherwise be
     * the single card on the screen still counting the whole registry.
     */
    const narrowed = instituteFilters();
    expect(narrowed).toHaveLength(5);
    for (const entry of narrowed) expect(entry.ids).toEqual(["inst-raj"]);
    expect(narrowed.filter((e) => e.table === "visits")).toHaveLength(3);
    expect(narrowed.filter((e) => e.table === "daily_plans")).toHaveLength(2);
  });

  it("matches on city as well as name, like the SQL does", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      search: "ahmedabad",
    });
    if (!result.ok) return;
    expect(result.report.searchMatches).toBe(1);
    expect(instituteFilters()[0].ids).toEqual(["inst-ahd"]);
  });

  /**
   * NOTHING MATCHED IS A ZEROED REPORT AND NO QUERY AT ALL.
   *
   * `.in("institute_id", [])` is a filter PostgREST renders as `in.()` — at
   * best an empty result, at worst a 400, and either way five round trips to
   * learn what is already known. `searchMatches === 0` is what lets the screen
   * say WHY every figure is zero, instead of it reading as a quiet month.
   */
  it("returns a zeroed report, and sends no counting query, when nothing matches", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      search: "zzzz-no-such-school",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.report.searchMatches).toBe(0);
    expect(result.report.totalVisits).toBe(0);
    expect(result.report.institutesCovered).toBe(0);
    expect(result.report.meetingsHeld).toBe(0);
    expect(result.report.pending).toBe(0);
    expect(result.report.reported).toBe(0);
    expect(result.report.byInstitute).toEqual([]);
    expect(result.report.plannedVisits).toEqual([]);
    // Every activity still gets its row, at zero — an absent row would read as
    // "not an activity" rather than "nothing happened".
    expect(result.report.byActivity).toHaveLength(6);
    expect(result.report.byActivity.every((a) => a.visits === 0)).toBe(true);
    // Only the registry was read.
    expect(mocks.calls.map((c) => c.table)).toEqual(["institutes"]);
  });

  it("a whitespace-only search is no search, and reads no registry", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      search: "   ",
    });
    if (!result.ok) return;
    expect(result.report.search).toBe("");
    expect(result.report.searchMatches).toBeNull();
    expect(mocks.calls.some((c) => c.table === "institutes")).toBe(false);
    expect(instituteFilters()).toEqual([]);
  });

  it("combines with a custom range — the two filters are independent", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      range: { start: "2026-11-03", end: "2026-11-19" },
      search: "rajkot",
    });
    if (!result.ok) return;
    expect(result.report.range).toEqual({ start: "2026-11-03", end: "2026-11-19" });
    expect(result.report.searchMatches).toBe(1);
    expect(dateBounds()).toContain("visits gte:date=2026-11-03");
    expect(instituteFilters()).toHaveLength(5);
  });

  it("combines with all time", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      allTime: true,
      search: "rajkot",
    });
    if (!result.ok) return;
    expect(result.report.allTime).toBe(true);
    expect(dateBounds()).toEqual([]);
    expect(instituteFilters()).toHaveLength(5);
  });

  /** An explicit id list skips the resolution step, for a caller that has one. */
  it("accepts pre-resolved ids without re-reading the registry", async () => {
    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01", {
      instituteIds: ["inst-sur"],
      search: "surat",
    });
    if (!result.ok) return;
    expect(result.report.searchMatches).toBe(1);
    expect(mocks.calls.some((c) => c.table === "institutes")).toBe(false);
    expect(instituteFilters()[0].ids).toEqual(["inst-sur"]);
  });
});

/**
 * The presence list reads live plans only.
 *
 * A cancelled plan would otherwise land in the hub's "Not recorded" half,
 * where it reads as a visit the rep failed to make rather than one that was
 * called off — on the single screen a rep is judged from. Filtered in the
 * QUERY, which is also what keeps a cancelled row's coordinates out of the
 * place-cache read.
 */
describe("getActivityReport — cancelled plans", () => {
  it("asks daily_plans for live rows, and carries the column onto the shape", async () => {
    mocks.rows = {
      institutes: REGISTRY,
      visits: [visit()],
      daily_plans: [
        {
          id: "plan-1",
          date: "2026-11-12",
          purpose: "First meeting",
          institute_id: "inst-raj",
          checkin_at: "2026-11-12T09:05:00+05:30",
          checkin_lat: null,
          checkin_lng: null,
          checkin_accuracy: null,
          checkin_location_manual: false,
          checkin_manual_reason: null,
          checkout_at: "2026-11-12T10:05:00+05:30",
          checkout_lat: null,
          checkout_lng: null,
          checkout_accuracy: null,
          checkout_missing: false,
          cancelled_at: null,
          institutes: { name: "Rajkot Science Academy" },
        },
      ],
    };

    const result = await getActivityReport(MEMBER, "Rep", "monthly", "2026-11-01");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const plans = mocks.calls.filter((c) => c.table === "daily_plans");
    // Two reads of the table: Rule 7's meetings count, and the presence list.
    // Only the second one selects columns, and it is the one that must filter.
    const presence = plans.find((c) =>
      c.filters.some(([op, value]) => op === "select" && String(value).includes("checkin_at")),
    );
    expect(presence).toBeDefined();
    expect(presence!.filters).toContainEqual(["is:cancelled_at", null]);
    expect(presence!.filters.find(([op]) => op === "select")![1]).toContain(
      "cancelled_at",
    );

    expect(result.report.plannedVisits[0]!.cancelledAt).toBeNull();
  });
});

/** The RPC half: the search has to reach `p_search`, not a browser filter. */
describe("getInstituteActivityModel — p_search", () => {
  const rpcPayload = (total = 2, pages = 1) => ({
    rows: [],
    statuses: [],
    visits: [],
    visitCount: 0,
    total,
    page: 1,
    pages,
    reconciliationFailed: false,
    totals: {
      meeting: { open: 0, closed: 0 },
      session: { open: 0, closed: 0 },
      campus_visit: { open: 0, closed: 0 },
      olympiad: { open: 0, closed: 0 },
      application: { open: 0, closed: 0 },
      admission: { open: 0, closed: 0 },
      totalActivities: 0,
      meetingsCompleted: 0,
      followUpsOwned: 0,
      followUpsPending: 0,
      totalVisits: 0,
    },
  });

  it("sends the search to the RPC and echoes it back on the model", async () => {
    mocks.rpc.mockResolvedValue({ data: rpcPayload(), error: null });
    const result = await getInstituteActivityModel({
      range: { from: "2026-11-01", to: "2026-11-30" },
      search: "  Rajkot  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mocks.rpc).toHaveBeenCalledWith(
      "audit_rep_institute_activity",
      expect.objectContaining({
        p_from: "2026-11-01",
        p_to: "2026-11-30",
        p_search: "Rajkot",
      }),
    );
    // Normalised, so the Excel link and the row count read what the query used.
    expect(result.model.search).toBe("Rajkot");
  });

  it("sends '' rather than omitting the parameter when there is no search", async () => {
    mocks.rpc.mockResolvedValue({ data: rpcPayload(), error: null });
    const result = await getInstituteActivityModel({});
    if (!result.ok) return;
    // '' is the RPC's own "no search" short-circuit, so there is no second code
    // path: every call sends the parameter.
    expect(mocks.rpc.mock.calls[0][1]).toHaveProperty("p_search", "");
    expect(result.model.search).toBe("");
  });

  /**
   * ⚠ WHY THIS HAD TO BE A MIGRATION. `total` and `pages` and the `totals`
   * footer are all computed in SQL over every matching institute. A filter
   * applied to `model.rows` in the browser could not move any of them.
   */
  it("takes the narrowed totals and paging from SQL, not from the rows", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        ...rpcPayload(18, 1),
        totals: { ...rpcPayload().totals, totalVisits: 91, totalActivities: 91 },
      },
      error: null,
    });
    const result = await getInstituteActivityModel({ search: "Rajkot" });
    if (!result.ok) return;
    expect(result.model.totalInstitutes).toBe(18);
    expect(result.model.pages).toBe(1);
    expect(result.model.totals.totalVisits).toBe(91);
    expect(result.model.rows).toEqual([]);
  });

  it("still carries the search in the RPC's all-rows export mode", async () => {
    mocks.rpc.mockResolvedValue({ data: rpcPayload(), error: null });
    await getInstituteActivityModel({
      range: { from: "2026-11-01", to: "2026-11-30" },
      search: "Rajkot",
      allRows: true,
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "audit_rep_institute_activity",
      expect.objectContaining({ p_page: 0, p_search: "Rajkot" }),
    );
  });
});

describe("the presence export honours the search", () => {
  it("passes it through to the same RPC the screen read", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        rows: [],
        statuses: [],
        visits: [],
        visitCount: 0,
        total: 0,
        page: 1,
        pages: 1,
        reconciliationFailed: false,
        totals: {
          meeting: { open: 0, closed: 0 },
          session: { open: 0, closed: 0 },
          campus_visit: { open: 0, closed: 0 },
          olympiad: { open: 0, closed: 0 },
          application: { open: 0, closed: 0 },
          admission: { open: 0, closed: 0 },
          totalActivities: 0,
          meetingsCompleted: 0,
          followUpsOwned: 0,
          followUpsPending: 0,
          totalVisits: 0,
        },
      },
      error: null,
    });

    const result = await buildInstituteActivityExport({
      range: { from: "2026-11-01", to: "2026-11-30" },
      sort: { key: "institute", dir: "asc" },
      search: "Rajkot",
      view: "presence",
    });
    expect(result.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "audit_rep_institute_activity",
      expect.objectContaining({ p_page: 0, p_search: "Rajkot" }),
    );
  });
});

/**
 * THE SCREEN. No DOM harness in this project, so the structural invariants are
 * asserted against the real source — the same call `daily-status-placement.test.ts`
 * and `call-activity-relocation.test.ts` make.
 */
describe("the /report filter bar", () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

  const page = read("src/app/(app)/report/page.tsx");
  const bar = read("src/components/report/report-filters.tsx");

  /**
   * The same source with its prose removed, and the same reason `roles.test.ts`
   * has this helper: ⚠ THE DIFFERENCE BETWEEN A TEST AND A WORD SEARCH.
   *
   * `report-filters.tsx` documents the two things it must NOT do — it says in
   * as many words that the institute filter is "a free-text box, never a
   * `<select>`" and that nothing here is "a `.filter()` over model.rows". A
   * guard reading the raw file fails the moment the file explains itself, which
   * is the trap this suite hit on its first run.
   */
  const code = (source: string) =>
    source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");

  const barCode = code(bar);

  it("renders the one filter bar, and no longer the bare PeriodControls", () => {
    expect(page).toContain("<ReportFilters");
    expect(page).not.toContain("<PeriodControls");
  });

  it("parses all five modes and passes the resolved range down", () => {
    expect(page).toContain("resolveReportRange");
    expect(page).toContain('mode === "custom"');
    expect(page).toContain('mode === "all"');
    expect(page).toContain("allTime: true");
  });

  it("passes the search to BOTH reads", () => {
    expect(page).toContain("normaliseInstituteSearch(first(searchParams.q))");
    // getActivityReport's scope, and getInstituteActivityModel's p_search.
    expect(page.match(/search,/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("offers Custom, All time and Clear Filters", () => {
    expect(bar).toContain('REPORT_MODE_LABELS.custom');
    expect(bar).toContain('REPORT_MODE_LABELS.all');
    expect(bar).toContain("Clear Filters");
    // Clear goes to the documented default, not to a bare path.
    expect(bar).toContain("?period=${DEFAULT_REPORT_MODE}");
  });

  it("reveals From/To only under Custom, with the year guard", () => {
    expect(bar).toContain('mode === "custom" && (');
    expect(bar).toContain("minYear={MIN_REPORT_YEAR}");
    expect(bar).toContain('paramNames={{ from: "from", to: "to" }}');
  });

  /**
   * ⚠ A FREE-TEXT BOX, NEVER A DROPDOWN — the client's standing ruling, the one
   * `CallActivityFilters` records: a `<select>` of every institute would be
   * seven hundred-odd options for a filter that narrows a handful of rows.
   */
  it("searches institutes with a text input, not a select", () => {
    expect(barCode).toContain('id="report-institute"');
    expect(barCode).toContain('name="q"');
    expect(barCode).not.toContain("<Select");
    expect(barCode).not.toContain("<select");
    // Nor by the dropdown route: no status/owner/type pickers crept in.
    expect(barCode).not.toContain("SelectTrigger");
  });

  /** Server-side: Apply is a navigation, so the file and the screen agree. */
  it("navigates rather than filtering rows in the browser", () => {
    expect(barCode).toContain("router.push");
    expect(barCode).not.toContain(".filter(");
    // And specifically not by borrowing /institutes' client-side matcher, which
    // would narrow the fifty visible rows and leave the totals, the paging and
    // the .xlsx counting the whole registry.
    expect(barCode).not.toContain("institutesMatchingQuery");
  });

  it("keeps the search visible in every mode", () => {
    // The form is NOT inside a mode branch — the two filters are independent
    // questions and the client asked for them to work separately as well as
    // together.
    const customBranch = barCode.indexOf('mode === "custom" && (');
    const form = barCode.indexOf("<form");
    expect(customBranch).toBeGreaterThan(-1);
    expect(form).toBeGreaterThan(customBranch);
    expect(barCode.slice(form)).not.toContain('mode === "custom" && (');
  });

  /** The two pre-existing dead branches this work cleared up. */
  it("drops the unreachable admin ExportExcel block", () => {
    expect(page).not.toContain("<ExportExcel");
    expect(page).not.toContain("ExportExcel }");
  });

  it("gates the presence download to a rep, which the endpoint already is", () => {
    expect(page).toContain("{isRep && instituteActivityResult.ok && (presenceExportProblem");
  });

  it("carries the search into the export link and the pager", () => {
    expect(page).toContain("search:instituteActivityResult.model.search");
    expect(page).toContain('...(search === "" ? {} : { q: search })');
  });
});

/** The three pinned invariants from the files that read this page as text. */
describe("the pinned contracts still hold", () => {
  const page = readFileSync(
    fileURLToPath(new URL("../../src/app/(app)/report/page.tsx", import.meta.url)),
    "utf8",
  );

  it("keeps the daily-status history and its read", () => {
    expect(page).toContain("<DailyStatusHistory");
    expect(page).toContain("getDailyStatusReport");
  });

  it("still has no daily-status toggle", () => {
    expect(page).not.toContain("DailyStatusToggle");
    expect(page).not.toContain("getMyTodayStatus");
  });

  it("still shows every presence row, with no preview limit", () => {
    expect(page).not.toContain("presencePreview");
  });
});
