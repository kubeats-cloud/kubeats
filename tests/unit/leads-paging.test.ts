import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * `myLeads()` after the 1,000-row truncation fix.
 *
 * WHAT BROKE, so these assertions read as something other than trivia:
 * `my_leads()` is a SET-RETURNING RPC, and PostgREST caps a response at
 * `max_rows` — 1,000 on Supabase and in `supabase/config.toml`. The cap is
 * SILENT: no error, no header this client inspects, just a thousand rows. So a
 * rep with 1,667 leads mapped to them got exactly 1,000, and because `/leads`
 * filters, sorts and pages the array this function returns, EVERYTHING
 * downstream inherited the truncation — the "N matching leads" count, the
 * twelve filter pickers (whose options come from the rows), the search, and
 * both PDFs, which claim to be the rep's whole list and leave the building.
 *
 * The premise that made it invisible was written down: `src/lib/leads.ts` said
 * "RETURNS THE WHOLE SET, UNPAGED … the snapshot is one spreadsheet, ~480 rows
 * for the whole company", and migration 0092's chunked upload retired it.
 *
 * ⚠ THE RPC KEEPS ITS EMPTY SIGNATURE. The window is pushed through
 * PostgREST's own `Range` header with `.range()`, NOT through a new parameter
 * on a SECURITY DEFINER function — so the scoping and the mask stay entirely in
 * SQL and there is no knob to tamper with. These tests therefore assert on the
 * `.range()` calls, because that IS the mechanism.
 *
 * Mocking the client rather than talking to a database, for the reason
 * `open-follow-ups-paging.test.ts` does: what is being pinned is the LOOP —
 * how many requests, with which bounds, and when it stops — and 1,667 real rows
 * in an integration test would prove only that one number came out right.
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
          return (
            mocks.answers.shift() ?? { data: [], error: null }
          );
        },
      };
    },
  }),
}));

import { myLeads } from "@/lib/leads";

/** The page size `myLeads()` asks for, which is PostgREST's cap, not a choice. */
const PAGE = 1_000;

function row(n: number) {
  return {
    id: `lead-${n}`,
    source_name: "Shiksha",
    name: `Candidate ${String(n).padStart(6, "0")}`,
    email: `c${n}@example.test`,
    mobile: `+91-90000${String(n).padStart(5, "0")}`,
    state: "Gujarat",
    city: "Surat",
    payment_status: "Payment Approved",
    admission_status: "Admitted",
    programs: "B.Tech CSE",
    registration_date: "28/11/2026",
    verification_status: "Verified",
    form_initiated: "Yes",
    application_id: `APP-${n}`,
    counsellor_status: "Contacted",
    counsellor_name: "Rahul Mehta",
    exam_given: "Yes",
    interview_given: "NA",
    masked: false,
    uploaded_at: "2026-12-17T11:52:39.437644+00:00",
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

describe("myLeads pages past PostgREST's 1,000-row cap", () => {
  it("makes ONE request for a snapshot smaller than a page", () => {
    // The common case — one spreadsheet, a few hundred rows for this rep — must
    // still be exactly one round trip, as it was before the fix.
    mocks.answers = [page(480)];
    return myLeads().then((result) => {
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.leads).toHaveLength(480);
      expect(mocks.range).toHaveBeenCalledTimes(1);
      expect(mocks.range).toHaveBeenCalledWith(0, PAGE - 1);
    });
  });

  it("assembles 1,667 rows from two requests, in order", async () => {
    /*
     * ⚠ THE REGRESSION, WITH THE AUDIT'S OWN NUMBER. 1,667 leads were mapped to
     * one rep and the screen showed 1,000.
     */
    mocks.answers = [page(PAGE), page(667, PAGE)];

    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.leads).toHaveLength(1_667);
    expect(mocks.range).toHaveBeenCalledTimes(2);
    // ⚠ INCLUSIVE AT BOTH ENDS, which is what PostgREST's Range header means —
    // off-by-one here either skips a row between pages or repeats one.
    expect(mocks.range.mock.calls[0]).toEqual([0, 999]);
    expect(mocks.range.mock.calls[1]).toEqual([1_000, 1_999]);
    // Order preserved across the join: `my_leads()` carries its own total order
    // (name, then id), so consecutive windows must concatenate, not interleave.
    expect(result.leads[0].id).toBe("lead-1");
    expect(result.leads[999].id).toBe("lead-1000");
    expect(result.leads[1_000].id).toBe("lead-1001");
    expect(result.leads[1_666].id).toBe("lead-1667");
  });

  it("stops on the first SHORT page", async () => {
    mocks.answers = [page(PAGE), page(PAGE, PAGE), page(12, 2 * PAGE)];
    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.leads).toHaveLength(2_012);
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
    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.leads).toHaveLength(PAGE);
    expect(mocks.range).toHaveBeenCalledTimes(2);
  });

  it("calls the RPC by name with no arguments, once per page", async () => {
    /*
     * ⚠ THE SIGNATURE MUST STAY EMPTY. A filter or an offset PARAMETER on a
     * SECURITY DEFINER function is the knob this schema is better off without;
     * the window belongs in the Range header, outside the function, where it
     * can narrow what comes back and cannot widen what the function returns.
     */
    mocks.answers = [page(PAGE), page(1, PAGE)];
    await myLeads();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    for (const call of mocks.rpc.mock.calls) {
      expect(call).toEqual(["my_leads"]);
    }
  });

  it("reports a failure on ANY page rather than returning a partial list", async () => {
    /*
     * A half-assembled list is the truncation again under another name — and
     * this time it would be a number nobody could predict. So an error on page
     * two fails the whole read, and the screen shows its error state instead of
     * a list that is quietly missing its tail.
     */
    mocks.answers = [
      page(PAGE),
      { data: null, error: { message: "canceling statement due to timeout" } },
    ];
    const result = await myLeads();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Never the database's words — see `logError`/`toFriendlyMessage`'s rule.
    expect(result.error).not.toContain("statement");
    expect(result.error).toMatch(/could not load your leads/i);
  });

  it("stops at the ceiling instead of paging for ever", async () => {
    /*
     * ⚠ A CEILING, NOT A BUDGET. 50,000 for ONE member is already remarkable —
     * `MAX_UPLOAD_ROWS` is 200,000 for the whole company across every source —
     * so this exists so that a pathological snapshot, or a mapping mistake that
     * pointed one rep at everything, cannot turn one page render into an
     * unbounded series of requests. What is returned is a correct PREFIX in
     * `my_leads()`'s own order, and the stop is logged rather than shown: a rep
     * with 50,000 leads has a mapping problem, not a reading problem.
     */
    mocks.answers = Array.from({ length: 60 }, (_, i) => page(PAGE, i * PAGE));

    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(mocks.range).toHaveBeenCalledTimes(50);
    expect(result.leads).toHaveLength(50_000);
    // The prefix is intact and in order, which is what makes it usable at all.
    expect(result.leads[0].id).toBe("lead-1");
    expect(result.leads[49_999].id).toBe("lead-50000");
  });

  it("drops a null-sourced row without letting it end the paging", async () => {
    /*
     * `my_leads()` already excludes a null source, so the filter in
     * `shapeMyLeads()` narrows the type rather than removing anything. But if
     * the loop had tested the SHAPED length instead of the RAW page length, a
     * page containing one such row would look short and silently end the read.
     */
    const withNull = page(PAGE);
    (withNull.data as Record<string, unknown>[])[0].source_name = null;
    mocks.answers = [withNull, page(5, PAGE)];

    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mocks.range).toHaveBeenCalledTimes(2);
    expect(result.leads).toHaveLength(PAGE - 1 + 5);
  });

  it("carries every one of the twenty columns through, masked flag included", async () => {
    // The shape `/leads` and `/leads/print` both render. Lifting the mapping
    // into its own function is where a column would get dropped.
    mocks.answers = [page(1)];
    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.leads[0]).toEqual({
      id: "lead-1",
      sourceName: "Shiksha",
      name: "Candidate 000001",
      email: "c1@example.test",
      mobile: "+91-9000000001",
      state: "Gujarat",
      city: "Surat",
      paymentStatus: "Payment Approved",
      admissionStatus: "Admitted",
      programs: "B.Tech CSE",
      registrationDate: "28/11/2026",
      verificationStatus: "Verified",
      formInitiated: "Yes",
      applicationId: "APP-1",
      counsellorStatus: "Contacted",
      counsellorName: "Rahul Mehta",
      examGiven: "Yes",
      interviewGiven: "NA",
      masked: false,
      uploadedAt: "2026-12-17T11:52:39.437644+00:00",
    });
  });

  it("leaves a masked row's blanked contact fields blank", async () => {
    /*
     * ⚠ NOT A MASKING TEST — A "THE PAGING DID NOT UNDO THE MASK" TEST. The
     * mask lives in `my_leads()`, in SQL: a masked row arrives here with
     * `email` and `mobile` ALREADY null. What this pins is that assembling
     * several pages does not reconstruct a row from anywhere else.
     */
    const masked = page(1);
    Object.assign((masked.data as Record<string, unknown>[])[0], {
      email: null,
      mobile: null,
      masked: true,
    });
    mocks.answers = [masked];

    const result = await myLeads();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.leads[0].email).toBeNull();
    expect(result.leads[0].mobile).toBeNull();
    expect(result.leads[0].masked).toBe(true);
    // The rest of the row is untouched, which is what "Hidden" rather than an
    // empty row means on screen.
    expect(result.leads[0].programs).toBe("B.Tech CSE");
  });
});
