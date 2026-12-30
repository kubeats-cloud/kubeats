import { describe, expect, it } from "vitest";

import {
  LEAD_DRILL_EXPORT_CAP,
  leadDrillArgs,
  leadDrillExportHref,
  leadDrillScopeFrom,
  type LeadDrillRow,
  type LeadDrillScope,
} from "@/lib/leads-drilldown";
import {
  LEAD_DETAIL_HEADERS,
  buildLeadsDetailSheet,
} from "@/lib/exports/leads-detail-export";

/**
 * The leads drill-down: the scope, the arguments it becomes, and the sheet.
 *
 * ⚠ THE WHOLE FEATURE RESTS ON THE PANEL AND THE FIGURE AGREEING, and the three
 * ways that can break are all here rather than in SQL:
 *
 *   - a dynamic column sending its LABEL instead of its raw value, or sending
 *     the sentinel as a value instead of raising the null flag;
 *   - the download and the screen building different arguments;
 *   - a withheld contact field printing as blank, which reads as "no number"
 *     rather than as "not shown".
 *
 * Migration 0099 §8 proves the SQL's shape and §8g asserts that every bucket
 * predicate appears in both the grid's body and the drill-down's; what neither
 * can reach is what the browser sends.
 */

const scope = (over: Partial<LeadDrillScope> = {}): LeadDrillScope => ({
  title: "Rep One · Smoke Shared",
  rep: "rep-a",
  source: "Smoke Shared",
  field: null,
  value: null,
  valueNull: false,
  expected: 80,
  ...over,
});

const drillRow = (over: Partial<LeadDrillRow> = {}): LeadDrillRow => ({
  id: "lead-1",
  name: "Asha",
  email: "asha@example.test",
  mobile: "9876500001",
  city: "Ahmedabad",
  state: "Gujarat",
  source_name: "Smoke Shared",
  programs: "B.Tech",
  payment_status: "PAYMENT PENDING",
  verification_status: "BOTH VERIFIED",
  form_initiated: "FORM INITIATED",
  counsellor_status: "Interested",
  counsellor_name: "Nisha",
  registration_date: "05/09/2026",
  application_id: "APP1",
  admission_status: null,
  daat_attendance: null,
  kuat_attendance: null,
  masked: false,
  total_count: 80,
  ...over,
});

/* ------------------------------------------------------------------ */
/* The arguments                                                       */
/* ------------------------------------------------------------------ */

describe("the RPC arguments one scope becomes", () => {
  it("sends the whole scope, the window and the search", () => {
    expect(
      leadDrillArgs(scope(), {}, { limit: 25, offset: 50, q: " asha " }),
    ).toEqual({
      p_rep: "rep-a",
      p_source: "Smoke Shared",
      p_field: null,
      p_value: null,
      p_value_null: false,
      p_q: "asha",
      p_limit: 25,
      p_offset: 50,
    });
  });

  it("sends a blank search as null rather than as an empty string", () => {
    // `p_q` is `nullif(btrim(...), '')` in SQL too, so either would work —
    // but an empty string in the argument reads as a search for nothing.
    const args = leadDrillArgs(scope(), {}, { limit: 25, offset: 0, q: "   " });
    expect(args.p_q).toBeNull();
  });

  /*
   * ⚠ NULL IS "EVERY REP IN SCOPE" AND NOT "NO REP FILTER". `lead_rows()` reads
   * an absent `p_rep` as every rep the caller supervises — exactly the set the
   * grand total was summed over. It must travel as null and never be dropped or
   * defaulted, or a grand-total download becomes a different question.
   */
  it("keeps a null rep and a null source as nulls", () => {
    const args = leadDrillArgs(
      scope({ rep: null, source: null }),
      {},
      { limit: 25, offset: 0 },
    );
    expect(args).toMatchObject({ p_rep: null, p_source: null });
    expect("p_rep" in args).toBe(true);
  });

  /*
   * ⚠ THE RAW VALUE, NEVER THE LABEL. A dynamic column's header may be the
   * relabelled sentinel; sending "Not set" — or even "(not set)" — as `p_value`
   * would match a counsellor status literally spelled that way and nothing else.
   */
  it("sends a dynamic column's raw value and leaves the flag down", () => {
    const args = leadDrillArgs(
      scope({ field: "counsellor_status", value: "Not Interested" }),
      {},
      { limit: 25, offset: 0 },
    );
    expect(args).toMatchObject({
      p_field: "counsellor_status",
      p_value: "Not Interested",
      p_value_null: false,
    });
  });

  it("opens the blank column on the flag, with no value at all", () => {
    const args = leadDrillArgs(
      scope({ field: "counsellor_status", value: null, valueNull: true }),
      {},
      { limit: 25, offset: 0 },
    );
    expect(args).toMatchObject({ p_value: null, p_value_null: true });
  });

  /*
   * ⚠ THE REPORT's FILTERS RIDE ALONG, OR THE PANEL CONTRADICTS ITS OWN FIGURE.
   * A drill-down opened under a filter must list the rows that filter COUNTED.
   */
  it("carries the report's filters through to the drill-down", () => {
    const args = leadDrillArgs(
      scope(),
      { p_programs: ["MBA"], p_from: "2026-09-01" },
      { limit: 25, offset: 0 },
    );
    expect(args).toMatchObject({ p_programs: ["MBA"], p_from: "2026-09-01" });
  });

  /*
   * ⚠ AND THE SCOPE WINS OVER A FILTER OF THE SAME NAME. The filters spread
   * FIRST so a stray `p_rep` in the filter bag — which Pass 4 must never
   * produce, but which a future Rep filter makes thinkable — cannot override
   * the cell that was clicked.
   */
  it("lets the clicked scope override a filter of the same name", () => {
    const args = leadDrillArgs(
      scope({ rep: "rep-a" }),
      { p_rep: "rep-z" } as Record<string, unknown>,
      { limit: 25, offset: 0 },
    );
    expect(args.p_rep).toBe("rep-a");
  });
});

/* ------------------------------------------------------------------ */
/* The download's URL, and reading it back                             */
/* ------------------------------------------------------------------ */

describe("the download's URL", () => {
  it("round-trips a dynamic column's raw value", () => {
    const original = scope({
      field: "counsellor_status",
      value: "Not Interested",
    });
    const url = new URL(leadDrillExportHref(original), "http://x");
    const parsed = leadDrillScopeFrom(url.searchParams);

    expect(parsed).toMatchObject({
      rep: "rep-a",
      source: "Smoke Shared",
      field: "counsellor_status",
      value: "Not Interested",
      valueNull: false,
    });
  });

  it("round-trips the blank column as the flag and not as a value", () => {
    const url = new URL(
      leadDrillExportHref(
        scope({ field: "form_initiated", value: null, valueNull: true }),
      ),
      "http://x",
    );
    expect(url.searchParams.get("valueNull")).toBe("1");
    expect(url.searchParams.get("value")).toBeNull();
    expect(leadDrillScopeFrom(url.searchParams)).toMatchObject({
      valueNull: true,
      value: null,
    });
  });

  it("round-trips a grand total as absent rep and source", () => {
    const url = new URL(
      leadDrillExportHref(scope({ rep: null, source: null })),
      "http://x",
    );
    expect(url.searchParams.get("rep")).toBeNull();
    expect(leadDrillScopeFrom(url.searchParams)).toMatchObject({
      rep: null,
      source: null,
      field: null,
    });
  });

  it("omits the flag when it is false, so the URL stays readable", () => {
    const url = new URL(leadDrillExportHref(scope()), "http://x");
    expect(url.searchParams.has("valueNull")).toBe(false);
  });

  it("carries the report's filter pairs onto the download", () => {
    // One builder, two forms — the screen's URL and the download's are built
    // from the same list, so a filtered download cannot diverge from a filtered
    // screen.
    const url = new URL(
      leadDrillExportHref(scope(), [
        ["program", "MBA"],
        ["program", "B.Tech"],
      ]),
      "http://x",
    );
    expect(url.searchParams.getAll("program")).toEqual(["MBA", "B.Tech"]);
  });

  /*
   * ⚠ A FIELD THE RPC DOES NOT KNOW IS REFUSED BEFORE THE DATABASE SEES IT.
   * 0099 §6 raises on one rather than falling through to the unfiltered set, so
   * this is not the only defence — but a 400 naming the bad field beats a 422
   * carrying a Postgres error.
   */
  it("refuses a forged field", () => {
    const params = new URLSearchParams({ field: "admission_status" });
    expect(leadDrillScopeFrom(params)).toBeNull();
  });

  it("accepts an absent field as the whole-row Total", () => {
    expect(leadDrillScopeFrom(new URLSearchParams())).toMatchObject({
      field: null,
    });
  });
});

/* ------------------------------------------------------------------ */
/* The sheet                                                           */
/* ------------------------------------------------------------------ */

describe("the drill-down sheet", () => {
  it("writes a title row, then the headers, then the leads", () => {
    const sheet = buildLeadsDetailSheet([drillRow()], { title: "Smoke Shared" });
    expect(sheet.rows[0]).toEqual(["Smoke Shared"]);
    expect(sheet.rows[1]).toEqual([...LEAD_DETAIL_HEADERS]);
    expect(sheet.rows).toHaveLength(3);
    // Both the title and the headers stay put when the sheet is scrolled.
    expect(sheet.freezeRows).toBe(2);
    expect(sheet.boldRows).toEqual([0, 1]);
  });

  it("gives every header a width, so no column opens collapsed", () => {
    const sheet = buildLeadsDetailSheet([]);
    expect(sheet.widths).toHaveLength(LEAD_DETAIL_HEADERS.length);
  });

  /*
   * ⚠ "Withheld", NOT A BLANK CELL, AND THIS IS THE ASSERTION THAT MATTERS MOST
   * IN THIS FILE. A blank means "this lead has no mobile number"; a null from
   * `lead_rows()` means "you are not being shown it" — because the row was
   * masked for this upload, or because the reader is a team lead and CLAUDE.md's
   * rule is that a supervisor sees figures and never a phone number. Printing
   * the same empty cell for both would quietly teach a reader that the client's
   * list is emptier than it is, in the one artefact that outlives the session
   * and gets forwarded.
   */
  it("prints Withheld for a masked contact field and never a blank", () => {
    const sheet = buildLeadsDetailSheet([
      drillRow({ masked: true, mobile: null, email: null }),
    ]);
    const row = sheet.rows[2];
    expect(row[row.length - 2]).toBe("Withheld");
    expect(row[row.length - 1]).toBe("Withheld");
  });

  it("prints a real contact field as itself when it was not withheld", () => {
    const row = buildLeadsDetailSheet([drillRow()]).rows[2];
    expect(row[row.length - 2]).toBe("9876500001");
    expect(row[row.length - 1]).toBe("asha@example.test");
  });

  it("prints an empty optional field as blank, which is a different claim", () => {
    // `admission_status` is null on every row of the client's export because
    // their file has no such column — that is "nothing recorded", not
    // "withheld", and the two must not look alike.
    const row = buildLeadsDetailSheet([drillRow({ admission_status: null })])
      .rows[2];
    expect(row[12]).toBe("");
  });

  /*
   * ⚠ A SHORT FILE SAYS SO, IN THE SHEET. `getAllLeadRows()` stops at the cap
   * and reports it; a download that silently stopped would be the worst of the
   * three possible behaviours — worse than refusing, and far worse than a wait.
   */
  it("writes the truncation into the title row when the cap was hit", () => {
    const sheet = buildLeadsDetailSheet([drillRow()], {
      title: "All representatives",
      truncated: true,
    });
    expect(String(sheet.rows[0][0])).toContain("TRUNCATED");
    expect(String(sheet.rows[0][0])).toContain(
      LEAD_DRILL_EXPORT_CAP.toLocaleString("en-IN"),
    );
  });

  it("says nothing about truncation when the whole scope fitted", () => {
    const sheet = buildLeadsDetailSheet([drillRow()], { title: "Smoke Shared" });
    expect(String(sheet.rows[0][0])).not.toContain("TRUNCATED");
  });

  it("puts the contact pair last, where an absence leaves no hole", () => {
    expect(LEAD_DETAIL_HEADERS.slice(-2)).toEqual(["Mobile", "Email"]);
  });
});
