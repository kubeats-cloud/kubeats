import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * `getLeadsReport()` after the 1,000-row truncation fix.
 *
 * WHAT BROKE, so these assertions read as something other than trivia:
 * `leads_report()` is a SET-RETURNING RPC, and PostgREST caps a response at
 * `max_rows` — 1,000 on Supabase and in `supabase/config.toml`. The cap is
 * SILENT: no error, no header this client inspects, just a thousand rows. Past
 * that, whole reps simply vanish from /leads/report, the summary tiles and the
 * grand total are short by whatever was cut, and the printout agrees with the
 * screen while both disagree with the database. Nothing on the page could say
 * so.
 *
 * ⚠ ONE ROW IS ONE MAPPING, NOT ONE LEAD, and that is why this was easy to
 * miss. `leads_report()` groups by rep and source, so the row count is
 * `lead_source_reps` narrowed by `supervises()` — sources × reps-per-source —
 * and has nothing to do with how many leads were uploaded. The mapping is
 * MANY-TO-MANY (0078 §2; `set_source_reps()` writes one row per rep in one
 * call), and the client's catalogue is around 500 sources, so a handful of reps
 * per source crosses the cap on a snapshot of any size at all.
 *
 * This is the same bug `myLeads()` was fixed for, so these tests are
 * deliberately `leads-paging.test.ts`'s, re-pointed: the same mock, the same
 * loop properties, the same names. Two solutions to one problem would be the
 * thing to avoid.
 *
 * ⚠ THE RPC KEEPS ITS EMPTY SIGNATURE. The window is pushed through
 * PostgREST's own `Range` header with `.range()`, NOT through a new parameter
 * on a SECURITY DEFINER function — so the `supervises()` scoping stays entirely
 * in SQL and there is no knob to tamper with. These tests therefore assert on
 * the `.range()` calls, because that IS the mechanism.
 *
 * Mocking the client rather than talking to a database, for the reason
 * `leads-paging.test.ts` and `open-follow-ups-paging.test.ts` both do: what is
 * being pinned is the LOOP — how many requests, with which bounds, and when it
 * stops — and a thousand real mapping rows in an integration test would prove
 * only that one number came out right.
 */

type Answer = { data: unknown[] | null; error: { message: string } | null };

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  range: vi.fn(),
  /** Successive answers, one per `.range()` call. */
  answers: [] as Answer[],
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: (...args: unknown[]) => {
      mocks.rpc(...args);
      return {
        range: (...bounds: unknown[]) => {
          mocks.range(...bounds);
          return mocks.answers.shift() ?? { data: [], error: null };
        },
      };
    },
  }),
}));

import { getLeadsReport } from "@/lib/leads-report";

/**
 * The page size `getLeadsReport()` asks for, which is PostgREST's cap and not a
 * choice. Same constant, same reason, as `leads-paging.test.ts`'s.
 */
const PAGE = 1_000;

/**
 * One report row.
 *
 * ⚠ THE REP ID VARIES WITH `n`, SO PAGING AND GROUPING ARE TESTED TOGETHER.
 * `shapeLeadsReport()` groups by `rep_id`, so a loop that lost a page would show
 * up here as missing REPS rather than as missing rows — which is exactly how the
 * bug presented on screen. Four sources per rep, which is about the client's own
 * shape.
 */
function row(n: number) {
  return {
    rep_id: `rep-${Math.floor((n - 1) / 4)}`,
    rep_name: `Rep ${String(Math.floor((n - 1) / 4)).padStart(4, "0")}`,
    source_name: `Source ${String(n).padStart(6, "0")}`,
    total: 10,
    approved: 2,
    pending: 3,
    admission: 0,
    verified: 4,
  };
}

/** One answer of `count` rows, numbered from `offset` so order can be checked. */
const page = (count: number, offset = 0): Answer => ({
  data: Array.from({ length: count }, (_, i) => row(offset + i + 1)),
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.answers = [];
});

describe("getLeadsReport pages past PostgREST's 1,000-row cap", () => {
  it("makes ONE request for a mapping smaller than a page", async () => {
    // The common case — a few hundred mappings — must still be exactly one
    // round trip, as it was before the fix.
    mocks.answers = [page(480)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.model.reps).toHaveLength(120);
    expect(result.model.total).toBe(4_800);
    expect(mocks.range).toHaveBeenCalledTimes(1);
    expect(mocks.range).toHaveBeenCalledWith(0, PAGE - 1);
  });

  it("assembles more than 1,000 rows from two requests, in order", async () => {
    /*
     * ⚠ THE REGRESSION. At 1,420 mappings the report used to render 1,000 and
     * say nothing — 420 source rows and, because `shapeLeadsReport()` groups by
     * rep, 105 whole reps missing from the page.
     */
    mocks.answers = [page(PAGE), page(420, PAGE)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Every row arrived: 1,420 sources, 355 reps, and the total sums all of
    // them rather than the first thousand.
    expect(
      result.model.reps.reduce((sum, rep) => sum + rep.sources.length, 0),
    ).toBe(1_420);
    expect(result.model.reps).toHaveLength(355);
    expect(result.model.total).toBe(14_200);

    expect(mocks.range).toHaveBeenCalledTimes(2);
    // ⚠ INCLUSIVE AT BOTH ENDS, which is what PostgREST's Range header means —
    // off-by-one here either skips a row between pages or repeats one.
    expect(mocks.range.mock.calls[0]).toEqual([0, 999]);
    expect(mocks.range.mock.calls[1]).toEqual([1_000, 1_999]);

    /*
     * Order preserved across the join. `leads_report()` ends with
     * `order by p.name nulls last, m.source_name`, which is a total order over
     * the grouping key — so consecutive windows must concatenate rather than
     * interleave, and `shapeLeadsReport()` regroups in arrival order rather
     * than re-sorting (see its header). A page boundary inside a rep must not
     * split that rep into two blocks.
     */
    expect(result.model.reps[0].repId).toBe("rep-0");
    expect(result.model.reps[0].sources[0].sourceName).toBe("Source 000001");
    expect(result.model.reps.at(-1)?.sources.at(-1)?.sourceName).toBe(
      "Source 001420",
    );
    expect(new Set(result.model.reps.map((rep) => rep.repId)).size).toBe(355);
  });

  it("stops on the first SHORT page", async () => {
    mocks.answers = [page(PAGE), page(PAGE, PAGE), page(12, 2 * PAGE)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(
      result.model.reps.reduce((sum, rep) => sum + rep.sources.length, 0),
    ).toBe(2_012);
    // Three requests, and crucially NOT a fourth: a short page is the end.
    expect(mocks.range).toHaveBeenCalledTimes(3);
  });

  it("stops on an EMPTY page when the total is an exact multiple", async () => {
    /*
     * The one case a "short page" test alone would get wrong: at exactly 1,000
     * rows the first page is full, so the loop cannot know it is done without
     * asking again — and the answer is an empty page, which must end it rather
     * than being treated as a failure.
     */
    mocks.answers = [page(PAGE), page(0, PAGE)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(
      result.model.reps.reduce((sum, rep) => sum + rep.sources.length, 0),
    ).toBe(PAGE);
    expect(mocks.range).toHaveBeenCalledTimes(2);
  });

  it("calls the RPC by name with no arguments, once per page", async () => {
    /*
     * ⚠ THE SIGNATURE MUST STAY EMPTY. A limit or an offset PARAMETER on a
     * SECURITY DEFINER function is the knob this schema is better off without;
     * the window belongs in the Range header, outside the function, where it
     * can narrow what comes back and cannot widen what the function returns.
     */
    mocks.answers = [page(PAGE), page(1, PAGE)];

    await getLeadsReport();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    for (const call of mocks.rpc.mock.calls) {
      expect(call).toEqual(["leads_report"]);
    }
  });

  it("reports a failure on ANY page rather than returning a partial report", async () => {
    /*
     * A half-assembled report is the truncation again under another name — and
     * this time it would be a number nobody could predict. So an error on page
     * two fails the whole read and the screen shows its error state, rather
     * than a client reading a grand total that is quietly missing its tail.
     */
    mocks.answers = [
      page(PAGE),
      { data: null, error: { message: "canceling statement due to timeout" } },
    ];

    const result = await getLeadsReport();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Never the database's words — see `logError`/`toFriendlyMessage`'s rule.
    expect(result.error).not.toContain("statement");
    expect(result.error).toMatch(/could not load the leads report/i);
  });

  it("stops at the ceiling instead of paging for ever", async () => {
    /*
     * ⚠ A CEILING, NOT A BUDGET. One row is one (source, rep) mapping, so
     * 20,000 of them would mean every source in the client's ~500-strong
     * catalogue mapped to forty reps apiece. Reaching it is a mapping mistake,
     * not a large company — and this exists so that such a mistake cannot turn
     * one page render into an unbounded series of requests. What is returned is
     * a correct PREFIX in the RPC's own order, and the stop is logged rather
     * than shown.
     */
    mocks.answers = Array.from({ length: 30 }, (_, i) => page(PAGE, i * PAGE));

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(mocks.range).toHaveBeenCalledTimes(20);
    expect(
      result.model.reps.reduce((sum, rep) => sum + rep.sources.length, 0),
    ).toBe(20_000);
    // The prefix is intact and in order, which is what makes it usable at all.
    expect(result.model.reps[0].sources[0].sourceName).toBe("Source 000001");
    expect(result.model.reps.at(-1)?.sources.at(-1)?.sourceName).toBe(
      "Source 020000",
    );
  });

  it("sums the counts over every page, not just the first", async () => {
    /*
     * ⚠ THE FIGURES ARE THE POINT, NOT THE ROW COUNT. The truncation's visible
     * symptom was a grand total that was wrong by however much had been cut,
     * and `shapeLeadsReport()` derives the tiles and the footer from the same
     * fields — so if the loop lost a page, the tile and the footer would AGREE
     * with each other and both be wrong. Each fixture row carries 10/2/3/0/4,
     * so 1,500 rows is arithmetic anybody can check by hand.
     */
    mocks.answers = [page(PAGE), page(500, PAGE)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.model.total).toBe(15_000);
    expect(result.model.approved).toBe(3_000);
    expect(result.model.pending).toBe(4_500);
    expect(result.model.admission).toBe(0);
    expect(result.model.verified).toBe(6_000);
    // The payment remainder is derived per source and summed, so it has to
    // survive the paging too: 10 - 2 - 3 = 5 a row.
    expect(result.model.other).toBe(7_500);
  });

  it("returns an empty model rather than failing when there is no mapping at all", async () => {
    // A fresh database, or a team lead with no reps. One request, no rows, and
    // the screen's own empty state — not an error.
    mocks.answers = [page(0)];

    const result = await getLeadsReport();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.model.reps).toEqual([]);
    expect(result.model.total).toBe(0);
    expect(mocks.range).toHaveBeenCalledTimes(1);
  });
});
