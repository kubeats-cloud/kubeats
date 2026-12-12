import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The two Daily Field Activity export routes — admin OR team lead, never a rep.
 *
 * Same shape as `activity-export-route.test.ts`, and the same division of
 * labour: NO DOM, NO SUPABASE here (vitest.config.mts documents the split), so
 * this reads the real source and asserts the route's structural invariants.
 * "A team lead's file contains only their own reps" is RLS's and
 * `supervises()`'s property, proved in `tests/integration/field-activity.test.ts`
 * — this file only proves neither route reaches around them.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

const grid = read("src/app/api/export/field-activity/route.ts");
const detail = read("src/app/api/export/field-activity-detail/route.ts");
const lib = read("src/lib/exports/field-activity-export.ts");
const box = read("src/components/activity/field-activity-box.tsx");
const panel = read("src/components/report/field-activity-panel.tsx");

const ROUTES: [string, string][] = [
  ["/api/export/field-activity", grid],
  ["/api/export/field-activity-detail", detail],
];

describe.each(ROUTES)("%s", (_name, route) => {
  it("gates on requireStaff(), not requireAdmin() — a rep is refused, a team lead is not", () => {
    expect(route).toContain("const gate = await requireStaff();");
    expect(route).not.toMatch(
      /import\s*\{[^}]*requireAdmin[^}]*\}\s*from\s*"@\/lib\/admin"/,
    );
  });

  it("answers a failed gate with 403", () => {
    const gateCheck = route.slice(route.indexOf("const gate"), route.indexOf("const params"));
    expect(gateCheck).toContain("status: 403");
  });

  /**
   * ⚠ THE GATE FAILING OPEN MUST STILL LEAVE RLS AS THE ONLY THING DECIDING
   * ROWS. An elevated key here would hand a team lead the whole company's
   * numbers instead of their own reps'.
   */
  it("never widens the key the queries run under", () => {
    expect(route).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(route).not.toContain("supabase/admin");
    expect(route).toContain("gate.supabase");
  });

  it("sends the xlsx content type, a filename and no-store", () => {
    expect(route).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(route).toContain("Content-Disposition");
    // A report of live data; a cached copy would quietly be yesterday's.
    expect(route).toContain('"Cache-Control": "no-store"');
  });

  it("copies the buffer rather than sending the writer's backing store", () => {
    expect(route).toContain("result.bytes.slice().buffer");
  });

  it("is a dynamic GET, and writes nothing", () => {
    expect(route).toContain('export const dynamic = "force-dynamic"');
    expect(route).toContain("export async function GET(");
    for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(route).not.toContain(`export async function ${verb}(`);
    }
  });
});

describe("the grid export honours the same filters as the screen", () => {
  it("reads every fa_ parameter the report uses", () => {
    for (const key of ["fa_range", "fa_from", "fa_to", "fa_campus", "fa_tl", "fa_rep"]) {
      expect(grid, key).toContain(key);
    }
  });

  /**
   * ⚠ THE SAME RESOLUTION FUNCTION THE PAGE CALLS. A preset has to produce the
   * same dates in both places, and a mistyped two-digit year has to fall back
   * to this month in both — otherwise the file silently covers a different
   * range from the table it was downloaded from.
   */
  it("resolves the range through resolveFieldRange(), not by re-parsing", () => {
    expect(grid).toContain("resolveFieldRange(");
    expect(grid).toContain("const today = todayISO();");
  });

  /**
   * ⚠ `fa_rep` IS A COMMA LIST AND `params.get()` ALONE IS NOT ENOUGH. The
   * Representative filter is a multi-select since 0093, so the screen's href
   * carries `fa_rep=a,b,c`; reading that as one value would send the whole
   * string to a `uuid[]` parameter and get 22P02 back — a 422 on the download
   * for a filter the reader applied correctly. And a file covering one rep out
   * of three ticked would quietly disagree with the table it came from, which
   * is worse than an error.
   *
   * THE SAME PARSER THE PAGE USES, for the same reason the range goes through
   * `resolveFieldRange()` in both places: two implementations are two chances
   * to disagree about what an empty or malformed selection means, and one of
   * those answers blanks the grid.
   */
  it("parses fa_rep as the whole comma list, through the shared parser", () => {
    expect(grid).toContain('parseRepIds(params.get("fa_rep"))');
    expect(grid).toContain("repIds:");
    // Never the single-value read it replaced.
    expect(grid).not.toMatch(/rep:\s*params\.get\("fa_rep"\)/);
    // And the array reaches the RPC as p_reps, not as a filtered-after list.
    expect(lib).toContain("buildFieldActivityExport(");
    expect(read("src/lib/field-activity-report.ts")).toContain("p_reps: repsParam(");
  });

  it("resolves the campus against the caller's own permitted list", () => {
    // So a hand-edited campus id belonging to somebody else is dropped rather
    // than passed to the RPC.
    expect(grid).toContain("permittedCampuses(gate.user)");
    expect(grid).toContain("resolveCampusFilter(");
  });

  it("builds from the same model function the screen renders", () => {
    expect(lib).toContain("getFieldActivityModel(");
    expect(lib).toContain("describeCell(");
    expect(lib).toContain("buildColumnGroups(");
  });
});

describe("the detail export is the clicked scope, and nothing else", () => {
  /**
   * ⚠ AN ABSENT `rep` SELECTS THE MULTI-REP MODE — it is a different
   * drill-down, not a missing filter. Defaulting it would turn a Total
   * download into a different question.
   */
  it("passes rep through as null when it is absent", () => {
    expect(detail).toContain('rep: params.get("rep") || null');
    expect(detail).toContain('params.get("tl")');
    expect(detail).toContain('params.get("campus")');
  });

  /**
   * ⚠ AND A TOTAL CARRIES THE REP SELECTION IT WAS SUMMED OVER. The grand
   * total on screen is summed over the TICKED reps; a Total download holding
   * only the campus and the team lead would hand back every rep in scope — a
   * file that contradicts the figure it was downloaded from, which is the one
   * failure this drill-down is built to avoid. Parsed as a comma list, through
   * the same `parseRepIds()` the page and the grid route use.
   *
   * ⚠ THE KEY IS `reps`, NOT `fa_rep`, and that is the namespace rather than a
   * drift: `fa_` exists because five reports share one URL on `/activity`, and
   * this route has a URL of its own where `rep`, `campus` and `tl` are already
   * unprefixed. The VALUE is the same comma-joined shape read by the same
   * parser, which is the half that has to match.
   */
  it("parses the Total's rep selection as a comma list", () => {
    expect(detail).toContain('parseRepIds(params.get("reps"))');
    expect(detail).toContain("repIds:");
    // One builder of this URL, so the key cannot drift from the reader.
    const lib2 = read("src/lib/field-activity-report.ts");
    expect(lib2).toMatch(/params\.set\("reps", reps\)/);
    expect(lib2).toContain("joinRepIds(filters.repIds)");
  });

  /**
   * NOT run through `resolveFieldRange()`, unlike the grid route: a panel is
   * opened from a cell whose date the grid already settled, so re-resolving
   * would be a second chance to disagree with it. Validated instead, and a
   * bad pair is a 400 rather than a quietly different month.
   */
  it("validates the dates rather than re-resolving them", () => {
    // Asserted as "does not import it": the route EXPLAINS in prose why it
    // does not re-resolve, and a substring check cannot tell a comment from a
    // call. The import is what would have to exist for it to.
    expect(detail).not.toMatch(
      /import\s*\{[^}]*resolveFieldRange[^}]*\}\s*from/,
    );
    expect(detail).toContain("status: 400");
    expect(detail).toContain("ISO_DATE");
  });

  it("builds from the same shaping the panel renders", () => {
    expect(lib).toContain("describeDetailRow");
    expect(lib).toContain("getFieldActivityDetail(");
  });
});

describe("the screen points at its own routes and no other report's", () => {
  it("the grid's Download Excel calls /api/export/field-activity only", () => {
    expect(box).toContain("/api/export/field-activity?");
    for (const other of [
      "/api/export/activity?",
      "/api/export/call-activity",
      "/api/export/pipeline",
      "/api/export/institute-activity",
    ]) {
      expect(box, other).not.toContain(other);
    }
  });

  it("the panel's Download Excel calls the detail route only", () => {
    expect(panel).toContain("fieldDetailExportHref(");
    expect(panel).not.toContain("/api/export/field-activity?");
  });

  /**
   * ⚠ THE RESOLVED RANGE, NOT THE RAW URL. The screen may be showing this
   * month because a mistyped year fell back; the file has to be the table on
   * screen, so the href restates the dates that were settled on.
   */
  it("the grid href carries the already-resolved dates", () => {
    expect(box).toContain('fa_range: "custom"');
    expect(box).toContain("fa_from: state.from");
    expect(box).toContain("fa_to: state.to");
  });

  /**
   * ⚠ AND THE WHOLE REP SELECTION, COMMA-JOINED, OMITTED WHEN EMPTY. An
   * absent `fa_rep` is "All Representatives"; `fa_rep=` would be a second
   * spelling of the default for the route to get wrong.
   */
  it("the grid href carries every ticked rep, and nothing when none are", () => {
    expect(box).toContain("joinRepIds(state.repIds)");
    expect(box).toMatch(/if \(reps\) params\.set\("fa_rep", reps\)/);
  });

  /**
   * ⚠ THE PANEL'S DOWNLOAD IS THE CLICKED SCOPE, SELECTION INCLUDED. Opened
   * from a Total under three ticked reps, the file has to hold those three.
   */
  it("the panel's download carries the rep selection too", () => {
    expect(panel).toContain("fieldDetailExportHref(scope, filters)");
    expect(panel).toContain("repIds: filters.repIds");
  });

  /**
   * ⚠ THE DOWNLOAD IS THE CLICKED SCOPE, NOT THE SEARCH RESULT. The search box
   * narrows what is on screen; the file is the number the reader clicked.
   */
  it("the panel's download ignores its own search box", () => {
    const href = panel.indexOf("fieldDetailExportHref(scope, filters)");
    expect(href).toBeGreaterThan(-1);
    // The query is never passed to the href builder.
    expect(panel).not.toMatch(/fieldDetailExportHref\([^)]*query/);
  });
});
