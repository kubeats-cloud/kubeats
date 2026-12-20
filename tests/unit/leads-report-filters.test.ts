import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  LEADS_REPORT_FILTERS,
  LEADS_REPORT_REP_KEY,
  LEADS_REPORT_TEAM_LEAD_KEY,
  NO_SOURCE_SENTINEL,
  describeLeadsReportFilters,
  emptyLeadsReportFilters,
  leadsReportFilterParams,
  leadsReportFiltersActive,
  leadsReportFiltersActiveCount,
  leadsReportFiltersFrom,
  leadsReportHref,
  leadsReportRangeActive,
  leadsReportRpcArgs,
  readLeadsReportFilters,
} from "@/lib/validation/leads-report-filters";

/**
 * The leads report's filters, and the derivations that must not drift.
 *
 * ⚠ THE GUARD TEST IS THE POINT OF THIS FILE. Every filter has to reach four
 * places — the URL, the two report RPCs, the drill-down RPC, and both export
 * routes — and the failure when one does not is SILENT: a filter that narrows
 * the screen and not the download hands a client a file that disagrees with the
 * page it came from, and nothing says which is right. So the first block below
 * walks the field table and asserts each derivation covers all of it, rather
 * than checking any one filter by hand.
 */

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)), "utf8");

const full = () => {
  const filters = emptyLeadsReportFilters();
  for (const def of LEADS_REPORT_FILTERS) filters[def.key] = [`${def.key}-value`];
  filters.reps = ["11111111-1111-4111-8111-111111111111"];
  filters.teamLead = "22222222-2222-4222-8222-222222222222";
  filters.from = "2026-09-01";
  filters.to = "2026-09-30";
  return filters;
};

/* ------------------------------------------------------------------ */
/* The derivation guard                                                */
/* ------------------------------------------------------------------ */

describe("every filter reaches every derivation", () => {
  it("puts each field table entry into the URL", () => {
    const params = new URLSearchParams(leadsReportFilterParams(full()));
    for (const def of LEADS_REPORT_FILTERS) {
      expect(params.getAll(def.key), `${def.key} is missing from the URL`).toEqual(
        [`${def.key}-value`],
      );
    }
    expect(params.getAll(LEADS_REPORT_REP_KEY)).toHaveLength(1);
    expect(params.get(LEADS_REPORT_TEAM_LEAD_KEY)).not.toBeNull();
    expect(params.get("from")).toBe("2026-09-01");
    expect(params.get("to")).toBe("2026-09-30");
  });

  it("puts each field table entry into the RPC arguments, by its own param name", () => {
    const args = leadsReportRpcArgs(full());
    for (const def of LEADS_REPORT_FILTERS) {
      expect(args[def.param], `${def.key} does not reach ${def.param}`).toEqual([
        `${def.key}-value`,
      ]);
    }
    expect(args.p_from).toBe("2026-09-01");
    expect(args.p_to).toBe("2026-09-30");
  });

  /*
   * ⚠ EVERY `param` IS A PARAMETER MIGRATION 0099 ACTUALLY DECLARES. A typo
   * here would be a PGRST202 on the first call — loud, but only once somebody
   * applied the filter. This reads the migration and refuses a name it does not
   * contain, which is the same shape as the schema checks elsewhere in this
   * suite and is what makes the field table safe to extend.
   */
  it("names only parameters the 0099 RPCs declare", () => {
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../supabase/migrations/0099_leads_report_v2.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    for (const def of LEADS_REPORT_FILTERS) {
      expect(
        migration.includes(`${def.param} `),
        `${def.param} is not declared in migration 0099`,
      ).toBe(true);
    }
    for (const param of ["p_from", "p_to"]) {
      expect(migration.includes(`${param} `)).toBe(true);
    }
  });

  /*
   * ⚠ AND EVERY `key` IS ONE `filter_options` CARRIES. The pickers read the
   * payload by these names, so a rename on either side is a silently EMPTY
   * control — not an error anywhere, just a filter nobody can use.
   */
  it("names only option keys leads_report_summary returns", () => {
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../supabase/migrations/0099_leads_report_v2.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    for (const def of LEADS_REPORT_FILTERS) {
      expect(
        migration.includes(`'${def.key}',`),
        `filter_options has no "${def.key}" key`,
      ).toBe(true);
    }
  });

  it("round-trips the whole model through the URL and back", () => {
    const before = full();
    const url = new URL(leadsReportHref(before), "http://x");
    expect(leadsReportFiltersFrom(url.searchParams)).toEqual(before);
  });

  it("describes every applied filter for the printed header", () => {
    const clauses = describeLeadsReportFilters(full(), {
      reps: { "11111111-1111-4111-8111-111111111111": "Rep One" },
      teamLeads: { "22222222-2222-4222-8222-222222222222": "Lead One" },
    });
    for (const def of LEADS_REPORT_FILTERS) {
      expect(
        clauses.some((clause) => clause.includes(`${def.key}-value`)),
        `${def.key} is not named on the printed header`,
      ).toBe(true);
    }
    expect(clauses.some((c) => c.includes("Rep One"))).toBe(true);
    expect(clauses.some((c) => c.includes("Lead One"))).toBe(true);
  });

  it("counts every applied filter, with the range counting once", () => {
    // The range is one control with two inputs; counting it twice would make
    // "Clear 7 filters" on a bar showing six.
    expect(leadsReportFiltersActiveCount(full())).toBe(
      LEADS_REPORT_FILTERS.length + 3,
    );
    const onlyFrom = { ...emptyLeadsReportFilters(), from: "2026-09-01" };
    expect(leadsReportFiltersActiveCount(onlyFrom)).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* Reading the URL                                                     */
/* ------------------------------------------------------------------ */

describe("reading a URL", () => {
  it("reads nothing as no filters at all", () => {
    const filters = readLeadsReportFilters({});
    expect(leadsReportFiltersActive(filters)).toBe(false);
    expect(leadsReportFilterParams(filters)).toEqual([]);
    expect(leadsReportHref(filters)).toBe("/leads/report");
  });

  it("accepts one value or many for a categorical filter", () => {
    expect(readLeadsReportFilters({ program: "MBA" }).program).toEqual(["MBA"]);
    expect(
      readLeadsReportFilters({ program: ["MBA", "B.Tech"] }).program,
    ).toEqual(["MBA", "B.Tech"]);
  });

  /*
   * ⚠ A REP ID IS VALIDATED AS A uuid BEFORE IT CAN REACH A `uuid` COLUMN. A
   * comma list or a typo would be 22P02 from PostgREST — an error page rather
   * than a filter — and a stale shared link is exactly how one arrives.
   */
  it("drops a rep id that is not a uuid, and de-duplicates the rest", () => {
    const filters = readLeadsReportFilters({
      rep: [
        "11111111-1111-4111-8111-111111111111",
        "11111111-1111-4111-8111-111111111111",
        "not-a-uuid",
        "a,b,c",
      ],
    });
    expect(filters.reps).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("drops a team lead that is not a uuid", () => {
    expect(readLeadsReportFilters({ tl: "nope" }).teamLead).toBe("");
  });

  /*
   * ⚠ THE CALENDAR IS CHECKED, NOT ONLY THE SHAPE. `2026-02-31` matches the
   * regex and is not a date; passed to Postgres as a `date` it is a 22008
   * rather than a filter, and the screen shows an error where it should show a
   * month.
   */
  it("refuses an impossible bound while accepting a real leap day", () => {
    expect(readLeadsReportFilters({ from: "2026-02-31" }).from).toBe("");
    expect(readLeadsReportFilters({ from: "2024-02-29" }).from).toBe(
      "2024-02-29",
    );
    expect(readLeadsReportFilters({ to: "01/09/2026" }).to).toBe("");
  });

  it("ignores a key it does not know rather than refusing the URL", () => {
    // A stale or hand-edited link should narrow by what it can read; refusing
    // would turn a shared link into an error page long after the sharer has
    // gone.
    const filters = readLeadsReportFilters({ campus: "anything", program: "MBA" });
    expect(filters.program).toEqual(["MBA"]);
    expect(leadsReportFilterParams(filters)).toEqual([["program", "MBA"]]);
  });
});

/* ------------------------------------------------------------------ */
/* The RPC arguments                                                   */
/* ------------------------------------------------------------------ */

describe("the RPC arguments", () => {
  /*
   * ⚠ AN UNAPPLIED FILTER IS `null`, NOT `[]`. `x = any('{}')` is false in
   * Postgres, so an empty array left to mean itself would match NOTHING and
   * blank the report. 0099's bodies test for both, so either works today —
   * sending null is the belt to that braces.
   */
  it("sends an unapplied filter as null", () => {
    const args = leadsReportRpcArgs(emptyLeadsReportFilters());
    for (const def of LEADS_REPORT_FILTERS) {
      expect(args[def.param]).toBeNull();
    }
    expect(args.p_from).toBeNull();
    expect(args.p_to).toBeNull();
  });

  it("leaves p_sources alone when no rep filter is resolved", () => {
    const filters = { ...emptyLeadsReportFilters(), source: ["A"] };
    expect(leadsReportRpcArgs(filters, null).p_sources).toEqual(["A"]);
  });

  /*
   * ⚠ THE REP FILTER BECOMES SOURCES, because neither rep nor team lead is a
   * column on `leads` and 0099 declares no `p_rep` on either report function.
   */
  it("replaces p_sources with the chosen reps' sources", () => {
    const args = leadsReportRpcArgs(emptyLeadsReportFilters(), ["A", "B"]);
    expect(args.p_sources).toEqual(["A", "B"]);
  });

  it("intersects the reps' sources with an explicit Source choice", () => {
    const filters = { ...emptyLeadsReportFilters(), source: ["B", "C"] };
    // The reader asked for B and C; the reps work A and B. Only B is both.
    expect(leadsReportRpcArgs(filters, ["A", "B"]).p_sources).toEqual(["B"]);
  });

  /*
   * ⚠ THE SENTINEL, AND IT IS THE ASSERTION THAT MATTERS MOST HERE. A rep with
   * no mapped source — or a Source choice that does not overlap the chosen
   * reps' — must produce an EMPTY report, not an unfiltered one. `null` means
   * "no source filter" and `[]` hits 0099's `cardinality = 0` branch, which
   * means the same thing: BOTH would show the whole company under a filter
   * that matched nobody, which is the worst possible answer.
   */
  it("narrows to nothing when the rep filter resolves to no source", () => {
    expect(leadsReportRpcArgs(emptyLeadsReportFilters(), []).p_sources).toEqual([
      NO_SOURCE_SENTINEL,
    ]);

    const noOverlap = { ...emptyLeadsReportFilters(), source: ["C"] };
    expect(leadsReportRpcArgs(noOverlap, ["A", "B"]).p_sources).toEqual([
      NO_SOURCE_SENTINEL,
    ]);
  });

  it("uses a sentinel no real source could equal", () => {
    // `lead_sources_name_present` (0078) refuses a blank name and
    // `replace_leads()` btrims every cell, so a leading space cannot be stored.
    expect(NO_SOURCE_SENTINEL).toMatch(/^\s/);
    expect(NO_SOURCE_SENTINEL.trim().length).toBeGreaterThan(0);
  });

  it("knows when a registration range is applied", () => {
    expect(leadsReportRangeActive(emptyLeadsReportFilters())).toBe(false);
    expect(
      leadsReportRangeActive({ ...emptyLeadsReportFilters(), to: "2026-09-30" }),
    ).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* What is deliberately absent                                         */
/* ------------------------------------------------------------------ */

describe("what the report does not filter by", () => {
  /*
   * ⚠ NO CAMPUS. A lead carries no campus, and a source's reps may sit on
   * several — the mapping is many-to-many — so "this campus's leads" has no
   * single answer and a filter that quietly picked one would be a wrong figure
   * wearing a right one's clothes.
   */
  it("offers no campus filter anywhere", () => {
    expect(LEADS_REPORT_FILTERS.map((d) => d.key)).not.toContain("campus");
    // Not `module` — Next refuses that identifier (no-assign-module-variable).
    const filterModule = src("lib/validation/leads-report-filters.ts");
    expect(filterModule).not.toContain("p_campus");
    expect(src("components/report/leads-report-filters.tsx")).not.toContain(
      "Campus",
    );
  });

  /*
   * ⚠ NO "LEAD DISPOSITION". It is `leads.counsellor_status` under a second
   * name — one column, one dynamic band, one filter. Two controls over one
   * column would let a reader set them to contradict each other.
   */
  it("offers no Lead Disposition filter beside Counsellor Status", () => {
    const keys = LEADS_REPORT_FILTERS.map((d) => d.key);
    expect(keys).toContain("counsellorStatus");
    expect(keys).not.toContain("leadDisposition");
    expect(
      LEADS_REPORT_FILTERS.filter((d) => d.param === "p_counsellor_status"),
    ).toHaveLength(1);
  });

  /*
   * ⚠ AND NO FILTER OVER THE CONTACT PAIR. There is no email or mobile column
   * on this report at all, and a filter over one would be a way to probe for a
   * value the mask exists to withhold — the same argument the rep's own list
   * makes for its own absent control.
   */
  it("offers no filter over email or mobile", () => {
    const params = LEADS_REPORT_FILTERS.map((d) => d.param);
    expect(params).not.toContain("p_email");
    expect(params).not.toContain("p_mobile");
  });
});
