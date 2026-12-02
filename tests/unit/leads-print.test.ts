import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The print surfaces, and the CSS that is load-bearing for them.
 *
 * ⚠ THERE IS NO PDF LIBRARY IN THIS FEATURE. The rep's "Download PDF" and the
 * staff report's "Print" both open the browser's own print dialog, where
 * Save-as-PDF is a destination. That makes the `@media print` block in
 * globals.css the whole of the formatting — which means a rule removed from it
 * is not a cosmetic regression, it is a broken download, and nothing else in
 * the suite would notice.
 *
 * Asserted against the files rather than rendered, for the reason
 * `table-frame.test.ts` asserts its own adoption that way: this is about which
 * rules EXIST and which components reach them, not about computed style, and
 * jsdom does not apply print media anyway.
 */

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)), "utf8");

const css = src("app/globals.css");
const print = css.slice(css.indexOf("@media print {"));

describe("the print stylesheet", () => {
  it("exists at all", () => {
    expect(css).toContain("@media print {");
    expect(print.length).toBeGreaterThan(200);
  });

  /*
   * ⚠ THE ONE THAT ACTUALLY BREAKS A DOWNLOAD. `.table-frame` caps its height
   * (`max-height: min(70vh, …)`) and scrolls — correct on a screen, and on
   * paper it CUTS the table off after the first screenful with no indication
   * the rest existed. A rep printing 180 leads would get about 20 of them and
   * no error. Both halves are needed: releasing the height without the overflow
   * leaves a clipped box.
   */
  it("releases the table frame's height cap and its overflow", () => {
    const frame = print.slice(print.indexOf(".table-frame {"));
    expect(frame).toContain("max-height: none");
    expect(frame).toContain("overflow: visible");
  });

  /* A sticky header sticks to a scrollport that no longer exists and lands
     mid-table; `display: table-header-group` repeats it per sheet instead. */
  it("unsticks the table header and repeats it on every sheet", () => {
    expect(print).toContain("position: static");
    expect(print).toContain("display: table-header-group");
  });

  it("hides the app shell, which nobody wants on paper", () => {
    expect(print).toContain('nav[aria-label="Primary"]');
    expect(print).toContain("header[data-app-bar]");
    expect(print).toContain(".no-print");
  });

  /*
   * ⚠ BOTH HALVES OF THE `.print-only` PAIR. The screen half lives in
   * `@layer base` and the print half inside the media block; with only the
   * second, the paper-only headers — whose list is who the leads belong to and
   * how current they are — would render on screen as well, and with only the
   * first they would never render at all.
   */
  it("declares .print-only on both sides", () => {
    expect(css).toMatch(/\.print-only\s*\{\s*display:\s*none/);
    expect(print).toMatch(/\.print-only\s*\{[\s\S]*?display:\s*revert/);
  });

  it("marks the selector the app bar is hidden by", () => {
    // The CSS addresses `header[data-app-bar]`; the component has to carry it.
    expect(src("components/layout/top-bar.tsx")).toContain("data-app-bar");
  });
});

describe("the print pages", () => {
  const repPrint = src("app/(app)/leads/print/page.tsx");
  const staffReport = src("app/(app)/leads/report/page.tsx");

  /*
   * ⚠ THE REP'S PRINTOUT MUST READ `myLeads()` AND NOTHING ELSE. That function
   * calls `my_leads()` (0078), which is where BOTH the scoping and the masking
   * live, in SQL. A print route that queried `leads` directly — or called any
   * other read — would be exactly the hole the masking requirement exists to
   * close: a second path to the same rows with none of the rules on it.
   */
  it("reads the rep's leads only through myLeads()", () => {
    expect(repPrint).toContain("myLeads");
    expect(repPrint).not.toContain('from("leads")');
    expect(repPrint).not.toContain("createClient");
  });

  /* The same filter function the list uses, or "filter then download" is an
     approximation rather than a promise. */
  it("filters with the same function the list screen uses", () => {
    expect(repPrint).toContain("filterLeads");
    expect(src("app/(app)/leads/page.tsx")).toContain("filterLeads");
  });

  it("is unpaginated — a printout that stopped at fifteen rows would be worse than none", () => {
    expect(repPrint).not.toContain("auditWindow");
  });

  it("renders Hidden for a masked contact field on paper too", () => {
    expect(repPrint).toContain("Hidden");
  });

  /*
   * ⚠ AND THE STAFF REPORT MUST NOT READ LEADS AT ALL. It goes through
   * `leads_report()` (0079), whose six columns carry no contact detail — which
   * is the entire reason a team lead may be on that screen.
   */
  it("builds the staff report from counts only", () => {
    expect(staffReport).toContain("getLeadsReport");
    expect(staffReport).not.toContain("myLeads");
    expect(staffReport).not.toContain('from("leads")');
  });

  it("gates the staff report on requireStaff and the rep's print on a rep", () => {
    expect(staffReport).toContain("requireStaff()");
    // The rep page's own second layer, behind REP_ONLY_PATHS at the edge.
    expect(repPrint).toContain("isStaff(user)");
  });
});

/* ------------------------------------------------------------------ */

/**
 * Pass 3's Program filter and column, on both of the rep's screens.
 *
 * ⚠ THE FILTER'S BEHAVIOUR IS TESTED IN `leads-filter.test.ts`, by calling it.
 * What is left over — and what is asserted here, against the files, the way
 * this suite asserts everything else — is the WIRING, which is the half that
 * fails silently: a parameter the printout never reads is a PDF that quietly
 * carries rows the screen had filtered out, and a column added to one table and
 * not the other makes the printout a different document from the screen it was
 * launched from. Neither shows up in a test of `filterLeads()`.
 */
describe("the program filter and column", () => {
  const list = src("app/(app)/leads/page.tsx");
  const repPrint = src("app/(app)/leads/print/page.tsx");
  const controls = src("components/leads/leads-filters.tsx");
  const lib = src("lib/leads.ts");

  /* Read on BOTH screens, the same way `source` is. The printout reading one
     filter and not the other is the failure this exists to catch. */
  it("is read from the query string by the list and by the printout", () => {
    expect(list).toContain("searchParams.program");
    expect(repPrint).toContain("searchParams.program");
    expect(list).toContain("searchParams.source");
    expect(repPrint).toContain("searchParams.source");
  });

  /* Carried into the Download PDF link by the SHARED builder, not by a query
     string either screen writes for itself. */
  it("rides into the printout on leadFilterParams()", () => {
    expect(list).toContain("leadFilterParams");
    expect(lib).toContain("params.program = filters.program");
  });

  it("renders a Program column on the screen and on paper", () => {
    expect(list).toMatch(/>\s*Program\s*</);
    expect(repPrint).toMatch(/>\s*Program\s*</);
    expect(list).toContain("lead.programs");
    expect(repPrint).toContain("lead.programs");
  });

  it("names the program filter on the printed header", () => {
    expect(repPrint).toContain("filters.program");
    expect(repPrint).toContain("by program");
  });

  /* The printout stays unpaginated and still says "Hidden" — Pass 3 added a
     column and must not have disturbed either. */
  it("leaves the printout unpaginated and the mask intact", () => {
    expect(repPrint).not.toContain("auditWindow");
    expect(repPrint).toContain("Hidden");
    expect(repPrint).toContain("myLeads");
    expect(repPrint).not.toContain('from("leads")');
  });

  /*
   * ⚠ THE EMPTY OPTION SET IS THE NORMAL CASE, not an edge one: every export
   * the client has sent has the Programs column blank throughout, so
   * `leadProgramOptions()` returns `[]` and the picker has nothing but its own
   * "All programs" to show. Disabled rather than open onto a one-item list,
   * and present rather than hidden — see the component's header.
   */
  it("offers an All programs default and disables the picker when there is nothing to pick", () => {
    expect(controls).toContain("All programs");
    expect(controls).toContain('aria-label="Program"');
    expect(controls).toContain("disabled={programs.length === 0}");
  });

  /* The Radix sentinel is turned back into an absent parameter in the control
     and nowhere else, so `filterLeads()` only ever sees "" for "all". */
  it("writes the parameter only for a real program", () => {
    expect(controls).toContain('params.set("program", nextProgram)');
    expect(controls).toContain("nextProgram !== ALL");
  });
});
