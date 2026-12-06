import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  conversionLabel,
  conversionOf,
  DEFAULT_STUDENT_LEAD_GROUPING,
  describeRange,
  emptyStudentLeadReportFilters,
  readStudentLeadGrouping,
  readStudentLeadReportFilters,
  SLR_PARAM,
  STUDENT_LEAD_METRICS,
  studentLeadReportFiltersActive,
  studentLeadReportHref,
  studentLeadReportParams,
  totalOf,
  type StudentLeadReportGroup,
} from "@/lib/student-lead-report";

/**
 * The student lead report's print rules and its pure model.
 *
 * The print half mirrors `leads-print.test.ts`, which exists because the
 * landscape mechanism has TWO halves in two files and neither works alone —
 * "delete either and the printout silently reverts to portrait with its
 * right-hand columns missing, silently, because nothing on screen changes and
 * no test of the component tree would notice".
 *
 * The behavioural half — that the metrics follow a status's FLAGS rather than
 * its name — needs real sessions and lives in
 * tests/integration/student-lead-report.test.ts.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

const print = read("src/app/globals.css");
const page = read("src/app/(app)/student-leads/report/page.tsx");

describe("the student lead report prints landscape", () => {
  /**
   * ⚠ A NAMED `@page`, NOT THE BARE ONE. The `@media print` block is global,
   * so rotating the unnamed page would rotate the activity exports, the
   * institute tables and every visit report somebody prints — none of which
   * asked for it, and all of which read better portrait.
   */
  it("opts in through the named page rule the leads report already uses", () => {
    expect(print).toMatch(/@page leads-landscape\s*\{[^}]*size:\s*landscape/);
    expect(print).toMatch(/\[data-print-landscape\]\s*\{\s*page:\s*leads-landscape/);
    // And the BARE @page is still portrait, with only a margin.
    expect(print).toMatch(/@page\s*\{\s*margin:\s*14mm;?\s*\}/);
    expect(print).not.toMatch(/@page\s*\{[^}]*size:\s*landscape/);
  });

  /** The other half: the attribute on this route's own root. */
  it("carries data-print-landscape on the page root", () => {
    expect(page).toContain("data-print-landscape");
  });

  /**
   * The controls must not print. A filter row and two buttons on the sheet are
   * dead furniture, and `PrintButton` would print the button that produced the
   * page.
   */
  it("keeps the controls off the paper", () => {
    expect(page).toContain("no-print");
    expect(read("src/components/student-leads/student-lead-report-filters.tsx"))
      .toContain("no-print");
    expect(print).toMatch(/\.no-print\s*\{[\s\S]{0,80}display:\s*none/);
  });

  /**
   * ⚠ THE SCOPE IS PRINTED ON THE PAGE. A PDF outlives its URL: forwarded on,
   * it shows numbers with no visible scope unless the scope is on the sheet.
   * `/leads/report` prints its own filter summary for the same reason.
   */
  it("prints the date range and the grouping in the header", () => {
    expect(page).toContain("describeRange(filters, formatDate)");
    expect(page).toContain("GROUPING_LABEL[");
  });

  /** `window.print()` and the stylesheet, not a second print implementation. */
  it("reuses PrintButton rather than rolling its own", () => {
    expect(page).toContain("PrintButton");
    expect(page).not.toContain("window.print");
  });
});

describe("the report's export route", () => {
  const route = read("src/app/api/export/student-lead-report/route.ts");

  /**
   * `proxy.ts` returns early for `/api/*`, so nothing under it is behind the
   * page gate — every route authenticates itself or it is public.
   */
  it("gates itself on requireStaff and answers 403 rather than redirecting", () => {
    expect(route).toContain("await requireStaff()");
    expect(route).toMatch(/status:\s*403/);
  });

  /**
   * ⚠ THE CALLER'S OWN CLIENT, NEVER AN ELEVATED KEY. `student_lead_report()`
   * is SECURITY DEFINER, so it reads regardless of who asks; WHO asks is the
   * whole of what narrows it through `supervises()`.
   */
  it("passes the signed-in caller's client to the builder", () => {
    expect(route).toContain("gate.supabase");
    expect(route).not.toContain("createAdminClient");
    expect(route).not.toContain("SERVICE_ROLE");
  });

  /** The file has to BE the table on screen, so it reads the same parameters. */
  it("reads the same filters and grouping the page does", () => {
    expect(route).toContain("readStudentLeadReportFilters(");
    expect(route).toContain("readStudentLeadGrouping(");
    expect(route).toContain("resolveCampusFilter(");
  });

  it("sends an attachment with no-store", () => {
    expect(route).toContain("Content-Disposition");
    expect(route).toContain("attachment; filename=");
    expect(route).toContain("no-store");
  });
});

describe("the report model", () => {
  const group = (over: Partial<StudentLeadReportGroup> = {}): StudentLeadReportGroup => ({
    groupId: "11111111-1111-4111-8111-111111111111",
    groupLabel: "Asha",
    total: 0,
    newLeads: 0,
    openLeads: 0,
    closedLeads: 0,
    interested: 0,
    confirmedAdmissions: 0,
    pendingFollowUps: 0,
    overdueFollowUps: 0,
    ...over,
  });

  /**
   * ⚠ NULL RATHER THAN ZERO WHEN THERE IS NOTHING TO DIVIDE. A rep with no
   * leads has not converted 0% of anything; they have no rate. Printing 0%
   * beside a row of dashes invites somebody to average it into a team figure.
   */
  it("guards the divide-by-zero and says so with a dash", () => {
    expect(conversionOf(group({ total: 0, confirmedAdmissions: 0 }))).toBeNull();
    expect(conversionLabel(group({ total: 0 }))).toBe("—");
    expect(conversionOf(group({ total: 4, confirmedAdmissions: 1 }))).toBe(25);
    expect(conversionLabel(group({ total: 3, confirmedAdmissions: 1 }))).toBe("33%");
  });

  /**
   * ⚠ THE TOTAL IS SUMMED FROM THE ROWS, so the cards, the table and the
   * export cannot disagree — the property `/leads/report` has and the reason
   * its RPC returns one row per group rather than a tree.
   */
  it("sums every metric and recomputes the rate rather than averaging it", () => {
    const total = totalOf([
      group({ total: 10, confirmedAdmissions: 1, openLeads: 6, pendingFollowUps: 4 }),
      group({ total: 90, confirmedAdmissions: 9, openLeads: 40, pendingFollowUps: 11 }),
    ]);
    expect(total.total).toBe(100);
    expect(total.confirmedAdmissions).toBe(10);
    expect(total.openLeads).toBe(46);
    expect(total.pendingFollowUps).toBe(15);
    /*
     * 10/100 = 10%. Averaging the two rows' rates would give (10 + 10) / 2 =
     * 10% here by coincidence, so the asymmetric case is the one that proves
     * it: a rep with three leads must not weigh the same as one with three
     * hundred.
     */
    const lopsided = totalOf([
      group({ total: 1, confirmedAdmissions: 1 }),
      group({ total: 99, confirmedAdmissions: 0 }),
    ]);
    // Averaged it would be 50%. Summed it is 1%.
    expect(conversionLabel(lopsided)).toBe("1%");
  });

  it("sums an empty report to zero rather than throwing", () => {
    const total = totalOf([]);
    expect(total.total).toBe(0);
    expect(conversionLabel(total)).toBe("—");
  });

  /** Four groupings, clamped, because the value reaches the RPC. */
  it("clamps a hand-edited grouping to the default", () => {
    expect(readStudentLeadGrouping(undefined)).toBe(DEFAULT_STUDENT_LEAD_GROUPING);
    expect(readStudentLeadGrouping("campus")).toBe("campus");
    expect(readStudentLeadGrouping("rep_id; drop table")).toBe(
      DEFAULT_STUDENT_LEAD_GROUPING,
    );
  });

  /**
   * Every malformed value is DROPPED rather than refused: nothing is being
   * written, and the honest answer for a read is the unfiltered report rather
   * than an error about a URL somebody shared.
   */
  it("drops a malformed date and a malformed id", () => {
    const filters = readStudentLeadReportFilters({
      [SLR_PARAM.from]: "2026-12-01",
      [SLR_PARAM.to]: "not-a-date",
      [SLR_PARAM.rep]: "11111111-1111-4111-8111-111111111111",
      [SLR_PARAM.campus]: "nonsense",
    });
    expect(filters.from).toBe("2026-12-01");
    expect(filters.to).toBeNull();
    expect(filters.rep).toBe("11111111-1111-4111-8111-111111111111");
    expect(filters.campus).toBeNull();
  });

  /**
   * ⚠ THE PARAMETERS ARE PREFIXED `slr_`, so opening this report from
   * `/activity` cannot inherit that screen's own date range.
   */
  it("prefixes every parameter so it cannot collide with another report's", () => {
    for (const key of Object.values(SLR_PARAM)) {
      expect(key, key).toMatch(/^slr_/);
    }
  });

  it("round-trips its filters through the URL", () => {
    const filters = {
      ...emptyStudentLeadReportFilters(),
      from: "2026-12-01",
      rep: "11111111-1111-4111-8111-111111111111",
    };
    const href = studentLeadReportHref(
      studentLeadReportParams(filters, "campus"),
    );
    const parsed = readStudentLeadReportFilters(
      Object.fromEntries(new URLSearchParams(href.split("?")[1])),
    );
    expect(parsed.from).toBe("2026-12-01");
    expect(parsed.rep).toBe(filters.rep);
    expect(href).toContain(`${SLR_PARAM.groupBy}=campus`);
  });

  it("omits the default grouping and an empty filter set from the URL", () => {
    expect(
      studentLeadReportHref(
        studentLeadReportParams(
          emptyStudentLeadReportFilters(),
          DEFAULT_STUDENT_LEAD_GROUPING,
        ),
      ),
    ).toBe("/student-leads/report");
  });

  it("builds the export href against the route rather than the page", () => {
    const href = studentLeadReportHref(
      studentLeadReportParams(emptyStudentLeadReportFilters(), "rep"),
      "/api/export/student-lead-report",
    );
    expect(href).toBe("/api/export/student-lead-report");
  });

  it("knows when any filter is active", () => {
    expect(studentLeadReportFiltersActive(emptyStudentLeadReportFilters())).toBe(
      false,
    );
    expect(
      studentLeadReportFiltersActive({
        ...emptyStudentLeadReportFilters(),
        status: "x",
      }),
    ).toBe(true);
  });

  it("describes a one-ended range honestly", () => {
    const show = (iso: string) => iso;
    expect(describeRange(emptyStudentLeadReportFilters(), show)).toBe("All time");
    expect(
      describeRange({ ...emptyStudentLeadReportFilters(), from: "2026-01-01" }, show),
    ).toBe("From 2026-01-01");
    expect(
      describeRange({ ...emptyStudentLeadReportFilters(), to: "2026-01-31" }, show),
    ).toBe("Up to 2026-01-31");
  });

  /**
   * ⚠ ONE COLUMN LIST, FIVE RENDERINGS. The cards, the `<thead>`, a row per
   * group, the `<tfoot>` total and the .xlsx all map `STUDENT_LEAD_METRICS` —
   * which is the point of it existing. The failure it prevents is not a crash:
   * it is a header that says "Interested" over a column of Confirmed figures,
   * on a PDF a client reads and nobody re-checks.
   */
  it("drives every rendering from one metric list", () => {
    expect(STUDENT_LEAD_METRICS).toHaveLength(8);
    const table = read("src/components/student-leads/student-lead-report-table.tsx");
    const exporter = read("src/lib/exports/student-lead-report-export.ts");
    for (const source of [page, table, exporter]) {
      expect(source).toContain("STUDENT_LEAD_METRICS");
    }
    // The table maps it three times: head, body, foot.
    expect(table.match(/STUDENT_LEAD_METRICS\.map/g) ?? []).toHaveLength(3);
    // And the total row is `totalOf()`'s, not a second query.
    expect(table).toContain("totalOf(groups)");
    expect(exporter).toContain("totalOf(result.groups)");
  });

  /**
   * The conversion rate is deliberately NOT in `STUDENT_LEAD_METRICS`: it is a
   * division the caller performs, not a column the RPC returns, and keeping it
   * out is what lets the table map the list with no special case.
   */
  it("keeps the derived rate out of the metric list", () => {
    expect(
      STUDENT_LEAD_METRICS.some((metric) =>
        metric.key.toLowerCase().includes("conversion"),
      ),
    ).toBe(false);
  });
});
