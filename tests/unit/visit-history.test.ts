import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  readVisitHistoryRows,
  shapeVisitHistory,
  type VisitHistoryRow,
} from "@/lib/visit-history";

/**
 * The Visit History list — the two halves a unit test can see.
 *
 * ⚠ THE INVARIANT THIS FEATURE EXISTS FOR IS NOT HERE, and cannot be: "the list
 * has exactly as many rows as the Total visits count beside it" is a statement
 * about RLS, and proving it needs three authenticated sessions and a real
 * database. That is `tests/integration/field-activity.test.ts`, which calls
 * `readVisitHistoryRows()` itself — the same function the server action uses —
 * for an admin, a team lead and a rep.
 *
 * What IS here is everything that is decided in TypeScript: which visit per plan
 * row is kept, which column wins when three hold the same fact, and the two
 * derived labels a single row cannot know on its own.
 */

/** A row with only the fields the shaping actually reads. */
const row = (over: Partial<VisitHistoryRow> = {}): VisitHistoryRow => ({
  planId: crypto.randomUUID(),
  visitId: crypto.randomUUID(),
  date: "2026-03-01",
  repName: "Asha",
  purpose: "First meeting",
  statusSetTo: "First meeting done",
  remarks: null,
  visitOutcome: null,
  followUpDate: null,
  checkinAt: "2026-03-01T04:00:00Z",
  checkoutAt: "2026-03-01T05:00:00Z",
  minutes: 60,
  ...over,
});

describe("shapeVisitHistory — numbering", () => {
  /**
   * ⚠ ASCENDING IN, NEWEST-FIRST OUT. Both derived facts ask what came BEFORE a
   * visit, so they can only be computed in the order the visits happened; the
   * screen reads the other way round.
   */
  it("numbers from the earliest visit and renders the latest first", () => {
    const shaped = shapeVisitHistory([
      row({ date: "2026-03-01" }),
      row({ date: "2026-03-05" }),
      row({ date: "2026-03-09" }),
    ]);

    expect(shaped.map((v) => v.date)).toEqual([
      "2026-03-09",
      "2026-03-05",
      "2026-03-01",
    ]);
    // 1 is the EARLIEST, wherever it sits on screen.
    expect(shaped.map((v) => v.number)).toEqual([3, 2, 1]);
  });

  it("numbers over the rows the caller can see, with no gaps", () => {
    const shaped = shapeVisitHistory([row(), row(), row(), row(), row()]);
    expect(shaped.map((v) => v.number).toSorted((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("formats the duration from the minutes on the row", () => {
    const [long, short, missing] = shapeVisitHistory([
      row({ minutes: null }),
      row({ minutes: 40 }),
      row({ minutes: 85 }),
    ]);
    expect(long.duration).toBe("1h 25m");
    expect(short.duration).toBe("40m");
    expect(missing.duration).toBe("Not recorded");
  });

  it("is empty for no visits rather than throwing", () => {
    expect(shapeVisitHistory([])).toEqual([]);
  });
});

describe("shapeVisitHistory — the two status labels", () => {
  /**
   * ⚠ DERIVED FROM THE LIST, NEVER FROM `institute_status_history`. That
   * table's select policy is owner-scoped through `institutes.registered_by`
   * (0042), so a team lead's answer would depend on who registered the school.
   * Against the list itself the answer is always consistent with the rows the
   * reader can see — and so with the count beside them.
   */
  it("marks a visit that repeats the previous visible status", () => {
    const shaped = shapeVisitHistory([
      row({ date: "2026-03-01", statusSetTo: "Awaiting approval" }),
      row({ date: "2026-03-02", statusSetTo: "Awaiting approval" }),
      row({ date: "2026-03-03", statusSetTo: "Session done" }),
      row({ date: "2026-03-04", statusSetTo: "Session done" }),
    ]);

    const by = Object.fromEntries(shaped.map((v) => [v.date, v]));
    expect(by["2026-03-01"].statusUnchanged).toBe(false);
    expect(by["2026-03-02"].statusUnchanged).toBe(true);
    // A status that moves is not "unchanged", even back to one seen earlier.
    expect(by["2026-03-03"].statusUnchanged).toBe(false);
    expect(by["2026-03-04"].statusUnchanged).toBe(true);
  });

  /**
   * The first status a reader can see is, for them, the status being recorded.
   * Calling it "unchanged" would be a comparison against a row they do not have.
   */
  it("never marks the earliest visible visit as unchanged", () => {
    const [only] = shapeVisitHistory([row({ statusSetTo: "Session done" })]);
    expect(only.number).toBe(1);
    expect(only.statusUnchanged).toBe(false);
  });

  /**
   * ⚠ "NOT RECORDED" IS NOT "UNCHANGED", and the component prints two different
   * sentences because they are two different facts: a visit logged before FO024
   * (0027) made a status compulsory, or an arrival with no visit row at all.
   */
  it("leaves a null status as not-recorded rather than unchanged", () => {
    const shaped = shapeVisitHistory([
      row({ date: "2026-03-01", statusSetTo: null }),
      row({ date: "2026-03-02", statusSetTo: null }),
      row({ date: "2026-03-03", statusSetTo: "Session done" }),
    ]);

    const by = Object.fromEntries(shaped.map((v) => [v.date, v]));
    // Two nulls in a row are still both "not recorded" — never a repeat.
    expect(by["2026-03-01"].statusUnchanged).toBe(false);
    expect(by["2026-03-02"].statusUnchanged).toBe(false);
    // A real status after a null one has moved, because the null never was one.
    expect(by["2026-03-03"].statusUnchanged).toBe(false);
  });

  it("does not treat a null as matching a status that follows it", () => {
    const shaped = shapeVisitHistory([
      row({ date: "2026-03-01", statusSetTo: "Session done" }),
      row({ date: "2026-03-02", statusSetTo: null }),
      row({ date: "2026-03-03", statusSetTo: "Session done" }),
    ]);
    const by = Object.fromEntries(shaped.map((v) => [v.date, v]));
    // The comparison is against the IMMEDIATELY previous visible visit, which
    // recorded nothing — so this is a status being set, not repeated.
    expect(by["2026-03-03"].statusUnchanged).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* readVisitHistoryRows — the mapping, against a stubbed client                */
/* -------------------------------------------------------------------------- */

interface Stubbed {
  plans?: { data?: unknown[]; error?: unknown };
  visits?: { data?: unknown[]; error?: unknown };
}

/**
 * A client that answers the two reads and records what it was asked.
 *
 * Every builder method returns the same thenable, so the chain's shape does not
 * matter here — only which table was selected and what filters landed on it.
 * `calls` is what the scoping assertions read.
 */
function stubClient(stub: Stubbed) {
  const calls: {
    table: string;
    filters: { op: string; args: unknown[] }[];
  }[] = [];

  const from = (table: string) => {
    const entry = { table, filters: [] as { op: string; args: unknown[] }[] };
    calls.push(entry);

    const result =
      table === "daily_plans"
        ? (stub.plans ?? { data: [] })
        : (stub.visits ?? { data: [] });

    const builder: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: null, error: null, ...result }).then(resolve),
    };
    for (const op of ["select", "eq", "is", "not", "in", "order", "limit"]) {
      builder[op] = (...args: unknown[]) => {
        entry.filters.push({ op, args });
        return builder;
      };
    }
    return builder;
  };

  return { client: { from } as unknown as SupabaseClient, calls };
}

const plan = (over: Record<string, unknown> = {}) => ({
  id: "plan-1",
  date: "2026-03-01",
  purpose: "First meeting",
  checkin_at: "2026-03-01T04:00:00Z",
  checkout_at: "2026-03-01T05:30:00Z",
  follow_up_date: null,
  member: "member-1",
  profiles: { name: "Asha" },
  ...over,
});

const visit = (over: Record<string, unknown> = {}) => ({
  id: "visit-1",
  daily_plan_id: "plan-1",
  created_at: "2026-03-01T05:00:00Z",
  status_set_to: "Session done",
  employee_remarks: null,
  notes: null,
  discussion_summary: null,
  visit_outcome: null,
  institute_interested: null,
  follow_up_date: null,
  ...over,
});

describe("readVisitHistoryRows — the counting rule", () => {
  /**
   * ⚠ THE PREDICATE IS THE COUNT'S, BOTH HALVES AND NOTHING ELSE. A date bound,
   * a member filter or a campus filter here would make the list narrower than
   * the "Total visits" figure printed above it, which is the one thing this
   * feature exists to keep true.
   */
  it("asks daily_plans for completed, uncancelled arrivals and nothing narrower", async () => {
    const { client, calls } = stubClient({ plans: { data: [] } });
    await readVisitHistoryRows(client, "inst-1");

    const plans = calls.find((c) => c.table === "daily_plans")!;
    expect(plans.filters).toContainEqual({ op: "eq", args: ["institute_id", "inst-1"] });
    expect(plans.filters).toContainEqual({ op: "is", args: ["cancelled_at", null] });
    expect(plans.filters).toContainEqual({
      op: "not",
      args: ["checkout_at", "is", null],
    });

    // No second `eq` — no member, no campus, no date. Anything else here is a
    // filter the count does not apply.
    const eqs = plans.filters.filter((f) => f.op === "eq");
    expect(eqs).toHaveLength(1);
    expect(plans.filters.some((f) => f.op === "limit")).toBe(false);
  });

  /**
   * ⚠ KEYED ON `daily_plans.institute_id`, NOT ON A JOIN TO `institutes`. An
   * inner embed drops exactly the arrivals whose institute the caller may not
   * read — the trap 0080's header names and 0094's LEFT join avoids. The count
   * has no such join; neither may this.
   */
  it("never embeds institutes", async () => {
    const { client, calls } = stubClient({ plans: { data: [] } });
    await readVisitHistoryRows(client, "inst-1");

    const select = calls
      .find((c) => c.table === "daily_plans")!
      .filters.find((f) => f.op === "select")!;
    expect(String(select.args[0])).not.toContain("institutes");
    // The rep's name comes off the member FK, named because daily_plans reaches
    // profiles through two of them.
    expect(String(select.args[0])).toContain("profiles!daily_plans_member_fkey(name)");
  });

  it("skips the visits read entirely when there are no arrivals", async () => {
    const { client, calls } = stubClient({ plans: { data: [] } });
    const result = await readVisitHistoryRows(client, "inst-1");

    expect(result).toEqual({ ok: true, rows: [] });
    expect(calls.map((c) => c.table)).toEqual(["daily_plans"]);
  });

  it("fails as a whole only when the arrivals cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = stubClient({ plans: { error: { message: "nope" } } });
    expect(await readVisitHistoryRows(client, "inst-1")).toEqual({ ok: false });
    vi.restoreAllMocks();
  });

  /**
   * A visits read that fails is a THINNER row, never a missing one: the
   * arrivals are the list, and dropping one would break the count match to save
   * a status.
   */
  it("keeps every arrival when the visits read fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = stubClient({
      plans: { data: [plan()] },
      visits: { error: { message: "nope" } },
    });

    const result = await readVisitHistoryRows(client, "inst-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].visitId).toBeNull();
    expect(result.rows[0].statusSetTo).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("readVisitHistoryRows — one row per arrival", () => {
  /**
   * ⚠ THE NEWEST VISIT PER PLAN, AND ONLY THAT ONE. Multiple visits per plan
   * row have been possible since 0033, and taking every one of them would
   * re-inflate the list past the count — the exact bug this feature fixes.
   * 0094's own detail function does it with
   * `left join lateral (… order by created_at desc limit 1)`.
   */
  it("keeps one row per arrival and attaches the newest visit", async () => {
    const { client } = stubClient({
      plans: { data: [plan()] },
      visits: {
        // Newest first, as the read orders them.
        data: [
          visit({ id: "newer", created_at: "2026-03-01T06:00:00Z", status_set_to: "Session done" }),
          visit({ id: "older", created_at: "2026-03-01T05:00:00Z", status_set_to: "Awaiting approval" }),
        ],
      },
    });

    const result = await readVisitHistoryRows(client, "inst-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].visitId).toBe("newer");
    expect(result.rows[0].statusSetTo).toBe("Session done");
  });

  it("keeps an arrival that carries no visit at all, with no report to open", async () => {
    const { client } = stubClient({
      plans: { data: [plan({ id: "plan-lonely" })] },
      visits: { data: [] },
    });

    const result = await readVisitHistoryRows(client, "inst-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].visitId).toBeNull();
    expect(result.rows[0].statusSetTo).toBeNull();
    // The facts that live on the PLAN row survive regardless.
    expect(result.rows[0].repName).toBe("Asha");
    expect(result.rows[0].minutes).toBe(90);
  });

  it("ignores a visit whose plan is not in this list", async () => {
    const { client } = stubClient({
      plans: { data: [plan({ id: "plan-1" })] },
      visits: { data: [visit({ id: "stray", daily_plan_id: null })] },
    });

    const result = await readVisitHistoryRows(client, "inst-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].visitId).toBeNull();
  });
});

describe("readVisitHistoryRows — which column wins", () => {
  /** 0094's `coalesce(v.employee_remarks, v.notes, v.discussion_summary)`. */
  it("prefers employee_remarks, then notes, then the discussion summary", async () => {
    const remarksFor = async (over: Record<string, unknown>) => {
      const { client } = stubClient({
        plans: { data: [plan()] },
        visits: { data: [visit(over)] },
      });
      const result = await readVisitHistoryRows(client, "inst-1");
      return result.ok ? result.rows[0].remarks : null;
    };

    expect(
      await remarksFor({
        employee_remarks: "remarks",
        notes: "notes",
        discussion_summary: "summary",
      }),
    ).toBe("remarks");
    expect(await remarksFor({ notes: "notes", discussion_summary: "summary" })).toBe(
      "notes",
    );
    expect(await remarksFor({ discussion_summary: "summary" })).toBe("summary");
    expect(await remarksFor({})).toBeNull();
  });

  /**
   * `visit_outcome` is collected again, so it leads; `institute_interested`
   * stands behind it for a report filed while the outcome was withdrawn — the
   * same fallback, in the same order, as `getInstituteVisits()`.
   */
  it("falls back from the outcome to the legacy interested flag", async () => {
    const outcomeFor = async (over: Record<string, unknown>) => {
      const { client } = stubClient({
        plans: { data: [plan()] },
        visits: { data: [visit(over)] },
      });
      const result = await readVisitHistoryRows(client, "inst-1");
      return result.ok ? result.rows[0].visitOutcome : null;
    };

    expect(
      await outcomeFor({ visit_outcome: "Positive", institute_interested: false }),
    ).toBe("Positive");
    expect(await outcomeFor({ institute_interested: true })).toBe("Interested");
    expect(await outcomeFor({ institute_interested: false })).toBe("Not interested");
    expect(await outcomeFor({})).toBeNull();
  });

  /**
   * 0023 moved the follow-up onto Log Visit, so `visits.follow_up_date` is
   * where a current one lives; `daily_plans.follow_up_date` (0001) is older and
   * still written on the automatic path (0053). Same order as 0094's own
   * `coalesce(v.follow_up_date, dp.follow_up_date)`.
   */
  it("prefers the visit's follow-up over the arrival's", async () => {
    const { client } = stubClient({
      plans: { data: [plan({ follow_up_date: "2026-04-01" })] },
      visits: { data: [visit({ follow_up_date: "2026-03-20" })] },
    });
    const withBoth = await readVisitHistoryRows(client, "inst-1");
    expect(withBoth.ok && withBoth.rows[0].followUpDate).toBe("2026-03-20");

    const planOnly = stubClient({
      plans: { data: [plan({ follow_up_date: "2026-04-01" })] },
      visits: { data: [visit()] },
    });
    const fallback = await readVisitHistoryRows(planOnly.client, "inst-1");
    expect(fallback.ok && fallback.rows[0].followUpDate).toBe("2026-04-01");
  });

  /**
   * PostgREST returns an embed as an object on a to-one relationship and as an
   * array on a to-many one. Both are accepted; neither is assumed.
   */
  it("reads the rep's name from either embed shape, and names the gap", async () => {
    const nameFor = async (profiles: unknown) => {
      const { client } = stubClient({
        plans: { data: [plan({ profiles })] },
        visits: { data: [] },
      });
      const result = await readVisitHistoryRows(client, "inst-1");
      return result.ok ? result.rows[0].repName : null;
    };

    expect(await nameFor({ name: "Asha" })).toBe("Asha");
    expect(await nameFor([{ name: "Asha" }])).toBe("Asha");
    expect(await nameFor(null)).toBeNull();
    expect(await nameFor({ name: null })).toBeNull();
  });
});
