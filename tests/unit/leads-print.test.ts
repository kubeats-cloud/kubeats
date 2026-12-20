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
   * `leads_report_v2()` and `leads_report_summary()` (migration 0099), which
   * return identifiers, integers and jsonb COUNT MAPS — no contact detail in
   * either shape, which is the entire reason a team lead may be on that screen.
   * 0099 §8b asserts the negative in SQL for both, exactly as 0079 §3b and 0082
   * §4c did for the report this replaced.
   *
   * ⚠ `getLeadsReportV2`, NAMED IN FULL, BECAUSE THE OLD ASSERTION PASSED BY
   * ACCIDENT. It read `toContain("getLeadsReport")`, and "getLeadsReportV2"
   * contains that string — so the rework would have gone green here whether or
   * not the page had been changed at all. A substring check on a name that is a
   * prefix of its own successor proves nothing, which is worth a sentence
   * because the next rename will be in the same shape.
   *
   * The drill-down IS a lead read and is deliberately not on this page: it
   * lives behind `lead_rows()`, which masks email and mobile in SQL for a
   * masked row or a non-admin caller.
   */
  it("builds the staff report from counts only", () => {
    expect(staffReport).toContain("getLeadsReportV2");
    expect(staffReport).not.toContain("myLeads");
    expect(staffReport).not.toContain('from("leads")');
    // The report this replaced, by its exact call, so a revert is visible here.
    expect(staffReport).not.toMatch(/getLeadsReport\(/);
  });

  /*
   * ⚠ ADMISSIONS RENDER A SENTENCE, NOT A ZERO. The client's fourteen-column
   * export carries no Admission Status column, so the count is 0 on every row
   * and no predicate could change that — migration 0098 refused to point it at
   * `payment_status` to make the zero go away, and recorded that what it needed
   * was a SCREEN change. This is that change, and it reads the BOOLEAN: a
   * populated column with nobody admitted is a true 0 and must still print as
   * one, which `admission > 0` could not tell apart.
   */
  it("prints Data Not Available for Admissions off the availability flag", () => {
    expect(staffReport).toContain("Data Not Available");
    expect(staffReport).toContain("admissionAvailable");
    expect(staffReport).not.toContain("admission > 0");
  });

  /*
   * ⚠ THE PAGE HOLDS NO TABLE AT ALL. It renders `LeadsReportView`, the client
   * boundary that owns the open drill-down, and that renders the grid and the
   * grand total — both wrapped in `TableFrame`, which is what makes the
   * printout release its height cap. See the first block of this file and the
   * inventory in table-frame.test.ts.
   *
   * ⚠ THE BOUNDARY IS DRAWN AT THE VIEW AND NOT AT THE PAGE. The header, the
   * tiles and the notes stay server-rendered; only the two tables and the sheet
   * ship as client code. A `"use client"` on the page itself would pull the
   * whole report — `requireStaff()` included — across the boundary.
   */
  it("renders the grid through the client view and holds no table itself", () => {
    expect(staffReport).toContain("LeadsReportView");
    expect(staffReport).not.toContain("<table");
    expect(staffReport).not.toContain('"use client"');

    const view = src("components/report/leads-report-view.tsx");
    expect(view).toContain("LeadsReportGrid");
    expect(view).toContain("LeadsReportTotals");
    expect(view).toContain("LeadsDrilldownPanel");
  });

  /*
   * ⚠ THE DRILL-DOWN IS THE ONE PLACE A LEAD ROW EXISTS, AND IT NEVER UN-MASKS.
   * `lead_rows()` nulls email and mobile in SQL for a masked row OR a non-admin
   * caller, so there is no value in the payload to reveal — the panel's job is
   * to say WHY a field is empty. A dash would read as "this lead has no
   * number", which is a different fact.
   */
  it("keeps the drill-down's mask in SQL and says Withheld rather than blank", () => {
    const panel = src("components/report/leads-drilldown-panel.tsx");
    expect(panel).toContain("Withheld");
    // No second read of `leads`, and nothing that could re-derive a contact
    // field the RPC withheld.
    expect(panel).not.toContain('from("leads")');
    expect(panel).toContain("getLeadRows");
  });


  /*
   * ⚠ A MINIMISED REP CARD MUST NOT VANISH FROM THE PRINTOUT.
   * `CollapsibleSection` hides its children with the `hidden` ATTRIBUTE, which
   * is `display: none`, and a printer honours that exactly as a screen does —
   * so a reader who minimises a rep and then prints gets the rep's NAME and no
   * table, with nothing on the sheet to say a table was ever there. That is the
   * worst kind of missing data, because it looks like a finished document.
   *
   * The grid therefore opts into `[data-print-expand]`, the same rule the
   * Target-vs-Achievement report uses. Both halves are asserted, because
   * either alone is silent: the attribute with no rule, or the rule with no
   * attribute, both print the same wrong sheet.
   */
  it("un-hides a minimised rep card on paper, by attribute and by rule", () => {
    expect(src("components/report/leads-report-grid.tsx")).toContain(
      "data-print-expand",
    );
    expect(print).toContain("[data-print-expand] [hidden]");
    expect(print).toContain("display: revert !important");
  });

  /*
   * ⚠ LANDSCAPE IS NO LONGER ENOUGH ON ITS OWN. The staff report was SEVEN
   * columns when it opted into `leads-landscape`; the v2 grid is Source,
   * Total, three payment columns, six verification columns and then one per
   * counsellor status and per form-initiation value — twenty-plus on the
   * client's data. 277mm does not stretch, so the print block tightens the
   * type and releases the two frozen columns' reserved widths, which are spent
   * for nothing on a sheet where nothing is sticky.
   */
  it("tightens the wide grid on paper and releases the frozen columns' widths", () => {
    const dense = print.slice(print.indexOf("[data-print-landscape] .table-frame"));
    expect(dense).toContain("font-size: 9px");
    // The frozen cells are `p-0` with an inner span carrying the width, so the
    // cell padding rule cannot reach them and this one must.
    expect(dense).toContain("width: auto !important");
  });

  /*
   * ⚠ AND THE SHEET SAYS SO, BECAUSE THE CSS CANNOT PROMISE. There is no column
   * count at which the tightening stops working gracefully and starts cutting
   * columns off — it simply gets tighter until it does, silently, because a
   * printer has no scrollbar. A print-only line naming the Excel download is
   * the honest answer, and it must be `print-only` rather than always visible:
   * on screen the frame scrolls and there is nothing to warn about.
   */
  it("names the Excel download on the printed sheet, print-only", () => {
    expect(staffReport).toContain('className="print-only mt-4 text-xs"');
    expect(staffReport).toContain("Download Excel");
    expect(staffReport).toContain("columnCount");
  });

  it("gates the staff report on requireStaff and the rep's print on a rep", () => {
    expect(staffReport).toContain("requireStaff()");
    // The rep page's own second layer, behind REP_ONLY_PATHS at the edge.
    expect(repPrint).toContain("isStaff(user)");
  });
});

/* ------------------------------------------------------------------ */

/**
 * The rep's filter panel and the Program column, on both of the rep's screens.
 *
 * ⚠ THE FILTERS' BEHAVIOUR IS TESTED IN `leads-filter.test.ts`, by calling
 * them — including the structural guard that a filter cannot reach the screen
 * without reaching the PDF, which is what the hand-written assertions this
 * block used to carry were standing in for. What is left over, and what is
 * asserted here against the files the way this suite asserts everything else,
 * is the WIRING THAT IS NOT CALLABLE: which module each page reads its
 * parameters through, and which columns each table renders. Both fail silently
 * — a parameter the printout never reads is a PDF that quietly carries rows the
 * screen had filtered out, and a column added to one table and not the other
 * makes the printout a different document from the screen it was launched from.
 *
 * ⚠ WHAT CHANGED IN PASS 1 OF THE ADVANCED FILTERS, AND WHY THESE ASSERTIONS
 * MOVED RATHER THAN RELAXED. The old block pinned five strings that no longer
 * exist, and each was a proxy for something now held in a better place:
 *
 *   `searchParams.program` in both files      the two pages each picked their
 *                                             three parameters apart by hand,
 *                                             so "both screens read the same
 *                                             set" was a promise kept by
 *                                             matching literals. Both now call
 *                                             `readLeadFilters()`, which
 *                                             iterates `LEAD_FILTER_FIELDS` —
 *                                             so they cannot read different
 *                                             sets even in principle, and the
 *                                             assertion is that both call it.
 *   `params.program = filters.program`        one line per filter in
 *                                             `leadFilterParams()`. The builder
 *                                             now loops the table, and
 *                                             `leads-filter.test.ts`'s "emits a
 *                                             parameter for every single field
 *                                             it filters by" is that guard,
 *                                             asserted by CALLING it for all
 *                                             twelve rather than by grepping
 *                                             for one.
 *   `by program` on the printed header        one hand-written clause per
 *                                             filter. `describeLeadFilters()`
 *                                             builds them all from the table.
 *   `All programs`, `aria-label="Program"`,   the Radix Select's sentinel and
 *   `disabled={programs.length === 0}`,       its disabled-when-empty state.
 *   `nextProgram !== ALL`                     Both go with the Selects: a
 *                                             multi-select has a real empty
 *                                             state, so `__all__` has nothing
 *                                             to stand in for, and a field with
 *                                             no values renders NO control
 *                                             rather than a disabled one.
 *
 * None of the column, heading, order, "Hidden", `myLeads()` or `filterLeads()`
 * assertions in this file moved, and the Program COLUMN case below is unchanged.
 */
describe("the rep's filter panel and the Program column", () => {
  const page = src("app/(app)/leads/page.tsx");
  /*
   * ⚠ `list` IS THE TABLE COMPONENT NOW, NOT THE PAGE, AND EVERY ASSERTION
   * BELOW MEANS WHAT IT ALWAYS MEANT. Pass 2 moved the rep's table out of
   * `app/(app)/leads/page.tsx` into `components/leads/leads-table.tsx`, because
   * the column picker remembers what a reader folded away in their own
   * browser's localStorage — so the table had to become a client component,
   * while the page kept the rows, the filtering, the sorting and the paging.
   *
   * The assertions that read "the screen's table" therefore read that file, and
   * the ones about what the PAGE does — which reader it uses, which builder
   * its links come from — read `page`. Nothing was weakened to accommodate
   * the move: the heading, order and Mobile-Email-last checks are character for
   * character what they were, pointed at the file that now renders them, which
   * is why `leads-table.tsx` keeps its sixteen `<th>`s written out literally
   * instead of mapping `LEAD_COLUMNS`.
   */
  const list = src("components/leads/leads-table.tsx");
  const repPrint = src("app/(app)/leads/print/page.tsx");
  const controls = src("components/leads/leads-filters.tsx");
  const picker = src("components/leads/filter-multi-select.tsx");

  /*
   * ⚠ COMMENTS STRIPPED FOR THE NEGATIVE ASSERTIONS, AND ONLY FOR THOSE. Both
   * of those components' headers EXPLAIN why there is no `__all__` sentinel any
   * more and why the mask lives in `my_leads()` rather than in TypeScript — so
   * they quote both strings verbatim, and a `not.toContain` over the raw text
   * fails on the very documentation that exists to prevent the thing being
   * asserted against. `lead-parse.test.ts` hit this first, against
   * `xlsx-read.ts`'s blob-worker note, and solved it the same way: the checks
   * that say "this must NOT appear" look at code, the checks that say "this
   * must appear" look at the file.
   */
  const code = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  /*
   * ⚠ THE ONE ASSERTION THAT REPLACES "read on both screens". Both pages read
   * their filters through the SAME function, so a parameter the list writes is
   * a parameter the printout reads — by construction rather than by a pair of
   * literals somebody has to keep matching. A page that went back to picking
   * parameters apart itself is what this catches.
   */
  it("reads every filter through the one shared reader, on both screens", () => {
    expect(page).toContain("readLeadFilters(searchParams)");
    expect(repPrint).toContain("readLeadFilters(searchParams)");
  });

  /* Carried into the Download PDF link and the "back to the list" link by the
     SHARED builder, not by a query string either screen writes for itself. */
  /*
   * ⚠ `leadViewParams()` RATHER THAN `leadFilterParams()` SINCE PASS 2, and
   * the widening is the point: it carries the filters AND the sort. A link built
   * from the filters alone silently drops a reader's order — which is the
   * same class of failure as a filter the printout ignores, one step subtler,
   * because the document then has the right rows in the wrong sequence with
   * nothing on the paper to say so.
   */
  it("rides between the screens on the one shared builder", () => {
    expect(page).toContain("leadViewParams(filters, sort)");
    expect(repPrint).toContain("leadViewParams(filters, sort)");
    // And the panel pushes through it too, so ticking a filter keeps the sort.
    expect(controls).toContain("leadViewHref(next, sort)");
  });

  /*
   * ⚠ UNCHANGED FROM PASS 3. The Program COLUMN is not the Program FILTER, and
   * this pass touched only the second of them.
   */
  it("renders a Program column on the screen and on paper", () => {
    expect(list).toMatch(/>\s*Program\s*</);
    expect(repPrint).toMatch(/>\s*Program\s*</);
    expect(list).toContain("lead.programs");
    expect(repPrint).toContain("lead.programs");
  });

  /*
   * WHICH FILTERS PRODUCED THE SHEET, still named on the sheet. The clause per
   * filter is gone; what replaced it must actually be rendered, or a narrowed
   * printout goes out with nothing on the paper to say so — which is the whole
   * point of that line.
   */
  it("names the filters on the printed header, from the shared describer", () => {
    expect(repPrint).toContain("describeLeadFilters(filters)");
    expect(repPrint).toContain("filterSummary");
    expect(repPrint).toContain("filtered by");
  });

  /* The printout stays unpaginated and still says "Hidden" — this pass changed
     the filters and must not have disturbed either. */
  it("leaves the printout unpaginated and the mask intact", () => {
    expect(repPrint).not.toContain("auditWindow");
    expect(repPrint).toContain("Hidden");
    expect(repPrint).toContain("myLeads");
    expect(repPrint).not.toContain('from("leads")');
  });

  /*
   * ⚠ THE PANEL IS DERIVED FROM THE TABLE, NOT TYPED OUT. Twelve hand-written
   * blocks would be twelve places for a label or a parameter name to drift,
   * which is exactly the problem the three-filter version had and solved with a
   * comment asking the next person to keep two of them identical.
   */
  it("builds its controls by mapping the field table", () => {
    expect(controls).toContain("LEAD_FILTER_FIELDS");
    expect(controls).toContain("options[def.key].length > 0");
    expect(controls).toContain("FilterMultiSelect");
  });

  /*
   * ⚠ A FIELD WITH NO VALUES GETS NO CONTROL, which is this pass's dynamic half
   * and replaces the disabled-picker answer. Every export the client has sent
   * carries none of migration 0081's eight Format headings, so a static panel
   * would be eight dead dropdowns above four live ones. The option lists come
   * from the rows, so each control appears on its own the first time an upload
   * carries its column.
   */
  it("renders a control only for a field that has values", () => {
    expect(page).toContain("leadFilterOptions(leads)");
    // `live` is the filtered list of fields; the empty case has its own copy.
    expect(controls).toContain("live.length === 0");
    expect(controls).not.toContain("disabled={programs.length === 0}");
  });

  /*
   * ⚠ THE RADIX SENTINEL IS GONE AND MUST NOT COME BACK. `__all__` existed only
   * because a Radix `Select` cannot hold an empty string, so "any" had to be a
   * magic value the panel translated back into an absent parameter. A
   * multi-select has a real empty state — the empty array — so a reappearance
   * of the sentinel would mean somebody had put a single-select back.
   */
  it("needs no all-values sentinel any more", () => {
    expect(code(controls)).not.toContain("__all__");
    expect(code(picker)).not.toContain("__all__");
    // And the strip did not simply delete the files, which would make the two
    // assertions above pass for the wrong reason.
    expect(code(controls)).toContain("export function LeadsFilters");
    expect(code(picker)).toContain("export function FilterMultiSelect");
  });

  /* Clear all, and the total match count that was already there. The count is
     the page's, not the panel's — no per-option counts were asked for. */
  it("offers Clear all and keeps the total match count", () => {
    expect(controls).toContain("Clear all");
    /*
     * ⚠ CLEARS THE FILTERS AND KEEPS THE ORDER. This was
     * `router.push("/leads")` in Pass 1, when there was no sort to lose. A bare
     * push to `/leads` would now throw away a reader's column order as well
     * — a second, unasked-for change they cannot see has happened, from a
     * button that sits among the filters and is labelled about them.
     */
    expect(controls).toContain("leadViewHref(emptyLeadFilters(), sort)");
    // The count is the page's, not the panel's — no per-option counts.
    expect(page).toContain("matching");
  });

  /*
   * ⚠ NO MOBILE OR EMAIL FILTER, ON EITHER SIDE. `my_leads()` returns both as
   * NULL for a masked row, so the values are absent from the payload rather
   * than withheld from the screen — and `leads-filter.test.ts` asserts the same
   * two absences by calling the model. This is the file-level half: a panel
   * that grew a Mobile control would be reading a column that is blank for some
   * readers and not others.
   */
  it("offers no filter over the masked pair", () => {
    expect(controls).not.toContain('label="Mobile"');
    expect(controls).not.toContain('label="Email"');
    expect(controls).not.toContain("lead.mobile");
    expect(controls).not.toContain("lead.email");
  });

  /*
   * ⚠ AND NO SECOND READ PATH. The panel filters nothing itself — it writes the
   * URL and the server filters the array `my_leads()` returned — so neither it
   * nor the picker may reach a client or a table. A masking rule applied in
   * TypeScript is a masking rule that has already travelled
   * (`leads.ts:20-26`).
   */
  it("keeps the panel, the picker and the table away from any read", () => {
    for (const file of [controls, picker, list]) {
      expect(code(file)).not.toContain("createClient");
      expect(code(file)).not.toContain('from("leads")');
      expect(code(file)).not.toContain("my_leads");
    }
    /*
     * ⚠ `lead.masked` IS FORBIDDEN IN THE FILTERS AND REQUIRED IN THE TABLE,
     * and the asymmetry is the whole masking rule rather than an exception to
     * it. A FILTER that branched on the flag would be deciding which rows a
     * reader may narrow to from a property of the mask — the kind of
     * mask-aware logic `leads.ts:20-26` rules out, because by then the values
     * have already travelled. The TABLE reads it for the opposite reason: the
     * values are already gone, and the flag is the only thing that lets a cell
     * say "Hidden" rather than an em dash — which is how a rep tells "the
     * admin withheld this" from "we have no number for them". Asserting its
     * presence here, not just permitting it, is what stops the three-state
     * cell quietly collapsing into two.
     */
    for (const file of [controls, picker]) {
      expect(code(file)).not.toContain("lead.masked");
    }
    expect(code(list)).toContain("lead.masked");
    // None is a server module either, which is the other half of "it writes
    // the URL and the server does the filtering".
    expect(code(controls)).toContain('"use client"');
    expect(code(picker)).toContain('"use client"');
    expect(code(list)).toContain('"use client"');
  });

  /*
   * ⚠ THE PANEL TAKES THE FILTER MODEL FROM `validation/lead-filters.ts`, NEVER
   * FROM `lib/leads.ts`, AND THAT IS THE WHOLE REASON THE MODULE WAS SPLIT OUT.
   * `lib/leads.ts` carries `import "server-only"`, so a client component
   * importing it is a BUILD error — and the error names the marker package
   * rather than the line that caused it, which is a confusing half-hour for
   * whoever hits it. The panel needs the field table (twelve keys, headings and
   * columns) and nothing else from that layer, so the pure half lives on its own
   * and `lib/leads.ts` re-exports it for the two server pages.
   *
   * Asserted here rather than left to the build for two reasons: `vitest.config`
   * aliases `server-only` to its own empty module, so this suite would NOT catch
   * it, and a `next build` takes minutes against this file's milliseconds.
   */
  it("takes the filter model from the pure module, not the server-only one", () => {
    // The table joined the two client components in Pass 2, for the same
    // reason and under the same constraint.
    for (const file of [controls, picker, list]) {
      expect(code(file)).not.toContain('from "@/lib/leads"');
    }
    expect(code(controls)).toContain('from "@/lib/validation/lead-filters"');
    expect(code(list)).toContain('from "@/lib/validation/lead-filters"');
  });

  /* And the two server pages go on importing it through `lib/leads.ts`, so
     there is one place a page asks for anything leads-shaped. */
  it("leaves the server pages importing through lib/leads.ts", () => {
    for (const file of [page, repPrint]) {
      expect(code(file)).toContain('from "@/lib/leads"');
    }
  });
});

/* ------------------------------------------------------------------ */

/**
 * The registration-date range, on the screen and on the paper.
 *
 * ⚠ IT IS IN THIS FILE RATHER THAN ONLY IN `leads-filter.test.ts` FOR THE
 * REASON THAT FILE EXISTS AT ALL: the model being right is one thing, and both
 * screens going through it is another. `filterLeads()` honouring a range proves
 * nothing if `/leads/print` never reads `?from=` — the rep then gets a sheet
 * headed "filtered by registration date 1-30 November" with the whole year
 * printed underneath, and nothing fails anywhere.
 *
 * ⚠ AND THE CONTROL IS THE REVIEW PAGE'S PLAIN `type="date"` PAIR, NOT
 * `RangeControls`. That component takes `extraParams: Record<string, string>`,
 * which cannot express `?city=Surat&city=Rajkot` — a record's second value for
 * a key overwrites the first — so wiring these two dates through it would have
 * silently collapsed every multi-select on this panel to its last value the
 * moment a reader picked a date. The repeated keys survive because the panel
 * pushes through `leadViewHref()`, whose params are ENTRIES. The negative
 * assertion below is the one that would catch somebody "reusing the existing
 * range control".
 */
describe("the rep's registration-date range", () => {
  const page = src("app/(app)/leads/page.tsx");
  const repPrint = src("app/(app)/leads/print/page.tsx");
  const controls = src("components/leads/leads-filters.tsx");
  const list = src("components/leads/leads-table.tsx");
  const model = src("lib/validation/lead-filters.ts");

  const code = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  /*
   * ⚠ ONE READER, SO THE RANGE CANNOT BE READ ON ONE SCREEN AND NOT THE OTHER.
   * Both pages already call `readLeadFilters(searchParams)` — asserted in the
   * filter-panel block above — and the range is inside `LeadFilters`, so this
   * pins the half that could still have gone wrong: that the two ends are read
   * THERE rather than picked apart by either page for itself.
   */
  it("reads from and to in the one shared reader, not in either page", () => {
    expect(page).toContain("readLeadFilters(searchParams)");
    expect(repPrint).toContain("readLeadFilters(searchParams)");
    expect(model).toContain("filters.from = readBound(");
    expect(model).toContain("filters.to = readBound(");
    for (const file of [page, repPrint]) {
      expect(code(file)).not.toContain("searchParams.from");
      expect(code(file)).not.toContain("searchParams.to");
    }
  });

  /* And it rides between the two on the SAME builder every other filter uses,
     so the Download PDF link carries the range and the printout reads it back. */
  it("rides to the printout on the one shared builder", () => {
    expect(page).toContain("leadViewParams(filters, sort)");
    expect(repPrint).toContain("leadViewParams(filters, sort)");
    expect(model).toContain('params.push(["from", from])');
    expect(model).toContain('params.push(["to", to])');
  });

  /*
   * ⚠ NAMED ON THE PRINTED HEADER, through the shared describer rather than a
   * clause the print page writes. A date range is the one narrowing invisible
   * in the rows themselves, so a sheet that is filtered by it and does not say
   * so is indistinguishable from an unfiltered one.
   */
  it("is named on the printed header by the shared describer", () => {
    expect(repPrint).toContain("describeLeadFilters(filters)");
    expect(repPrint).toContain("filtered by");
    expect(model).toContain("registration date");
  });

  /* ⚠ A PLAIN FROM/TO PAIR ON THE PANEL — and NOT `RangeControls`, whose
     record-shaped extraParams would drop every repeated multi-select key. */
  it("renders a plain From/To date pair and never RangeControls", () => {
    expect(controls).toContain('type="date"');
    expect(controls).toContain('htmlFor="leads-from"');
    expect(controls).toContain('htmlFor="leads-to"');
    expect(controls).toContain('setBound("from"');
    expect(controls).toContain('setBound("to"');
    expect(code(controls)).not.toContain("RangeControls");
    expect(code(controls)).not.toContain("extraParams");
  });

  /* It pushes through the shared href like every other control on the panel,
     so picking a date keeps the sort, the search and the ticked values. */
  it("pushes through the shared view href, keeping the other filters", () => {
    expect(controls).toContain("leadViewHref(next, sort)");
    expect(controls).toContain("push({ ...filters, [key]: value })");
  });

  /*
   * ⚠ THE RANGE IS A SCALAR, NOT A THIRTEENTH CATEGORICAL FILTER. A row in
   * `LEAD_FILTER_FIELDS` means a `string[]` of values a rep ticked from a list
   * of what their own rows contain — so a range added there would have been
   * handed an option list it cannot fill, and `leadFilterOptions()` would have
   * started offering four hundred dates as a dropdown.
   */
  it("keeps the range out of the categorical field table", () => {
    expect(model).toContain("export type LeadScalarFilters");
    expect(model).toContain('export const LEAD_SCALAR_FILTER_KEYS = ["q", "from", "to"]');
    expect(model).not.toContain('key: "from", label:');
    expect(model).not.toContain('key: "registrationDate", label: "Registration Date", field:');
  });

  /*
   * ⚠ NO SERVER-ONLY DATE PARSER IN THE CLIENT PANEL. `dates.ts` is the app's
   * one date FORMATTER and `lead-filters.ts` is the pure module both the server
   * pages and this client panel import — it reads nothing and imports nothing
   * from the app, which is what lets the panel have it at all. A `dates.ts`
   * import here would also be the wrong tool: formatting is not parsing, and
   * `formatDate()` handed "28/11/2026" prints "Invalid Date".
   */
  it("parses the column in the pure module, with no app import anywhere near it", () => {
    expect(model).toContain("export function parseLeadRangeDate");
    for (const file of [model, controls]) {
      expect(code(file)).not.toContain('from "@/lib/dates"');
      expect(code(file)).not.toContain('from "@/lib/weeks"');
      expect(code(file)).not.toContain("server-only");
    }
    expect(code(controls)).not.toContain('from "@/lib/leads"');
    expect(code(controls)).toContain('from "@/lib/validation/lead-filters"');
    // And the parse is day-first and never hands the string to `new Date`.
    expect(model).toContain("const DMY_DATE = /^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})$/");
    expect(code(model)).not.toMatch(/new Date\((?!Date\.UTC)/);
  });

  /*
   * ⚠ THE COLUMN ITSELF IS UNTOUCHED: still printed exactly as the spreadsheet
   * wrote it, through no formatter, on both screens. Filtering by a date is not
   * a reason to start RE-SPELLING one — 0081 stores the column as text because
   * Meritto writes whatever their report author's locale produced, and a
   * formatter handed a string it cannot parse prints "Invalid Date" onto paper
   * where a readable value had been.
   */
  it("leaves the Registration Date column rendering as the sheet wrote it", () => {
    for (const file of [list, repPrint]) {
      expect(file).toMatch(/>\s*Registration Date\s*</);
      expect(file).toContain('lead.registrationDate ?? "—"');
      expect(file).not.toContain("formatDate(lead.registrationDate");
    }
    // And it still does not sort — the values are text in somebody else's
    // locale's spelling, so a string order is an order by day of month.
    expect(model).toContain(
      '{ key: "registrationDate", label: "Registration Date", fields: ["registrationDate"], sortField: null, hideable: true }',
    );
  });

  /* The printout is still unpaginated and the mask is still intact: this pass
     added a filter and must not have disturbed either. */
  it("leaves the printout unpaginated and the mask intact", () => {
    expect(repPrint).not.toContain("auditWindow");
    expect(repPrint).toContain("Hidden");
    expect(code(controls)).not.toContain("lead.masked");
  });
});

/* ------------------------------------------------------------------ */

/**
 * Migration 0081's eight Format columns, on both of the rep's screens.
 *
 * ⚠ THE SAME DIVISION OF LABOUR AS THE PROGRAM BLOCK ABOVE. What the eight
 * columns CONTAIN and how they survive a parse is `lead-parse.test.ts`'s; that
 * they reach a rep unmasked is the integration suite's, because that is a
 * property of `my_leads()` in SQL. What is left — and what fails SILENTLY, so
 * is asserted here against the files — is the WIRING:
 *
 *   - a column added to the list and not the printout makes the PDF a different
 *     document from the screen it was launched from, and nobody notices until a
 *     rep compares the two;
 *   - sixteen columns with no horizontal scroll are sixteen columns squeezed
 *     into 1152px, each wrapping onto three lines, which renders and is
 *     unreadable;
 *   - sixteen columns on a PORTRAIT sheet are cut off at the right-hand edge
 *     with nothing on the paper to say the rest existed — the same failure the
 *     `.table-frame` height rule above exists to prevent, in the other axis.
 */
describe("the eight Format columns", () => {
  /*
   * ⚠ THE SCREEN'S TABLE IS `components/leads/leads-table.tsx` SINCE PASS 2
   * — see the note in the filter-panel block above for why it moved. Every
   * assertion in this block is unchanged in substance and in wording; only the
   * file they read has moved, with the markup they are about.
   *
   * ⚠ AND THE MOVE IS WHY `leads-table.tsx` DOES NOT MAP A COLUMN TABLE.
   * These checks read HEADINGS and their POSITIONS out of source text, which is
   * the only way to catch the screen and the printout drifting into two
   * different documents; a mapped `{column.label}` would satisfy none of them
   * and would move the printed column ORDER out of the files that render it.
   * The conditional rendering Pass 2 added — `{shows("examGiven") && …}`
   * — disturbs none of it: the heading is still a literal in the markup,
   * still in render order, and `leads-table.test.ts` is what proves a hidden
   * column is a display choice rather than a column that left.
   */
  const list = src("components/leads/leads-table.tsx");
  const repPrint = src("app/(app)/leads/print/page.tsx");

  /** Heading text, and the `MyLead` field each cell reads, in render order. */
  const COLUMNS: readonly [string, string][] = [
    ["Registration Date", "lead.registrationDate"],
    ["Form Initiated", "lead.formInitiated"],
    ["Verification", "lead.verificationStatus"],
    ["Application ID", "lead.applicationId"],
    ["Counsellor Status", "lead.counsellorStatus"],
    ["Counsellor Name", "lead.counsellorName"],
    ["Exam Given", "lead.examGiven"],
    ["Interview Given", "lead.interviewGiven"],
  ];

  it("renders every one of the eight on the screen and on paper", () => {
    for (const [heading, field] of COLUMNS) {
      for (const page of [list, repPrint]) {
        expect(page).toMatch(new RegExp(`>\\s*${heading}\\s*<`));
        expect(page).toContain(`${field} ?? "—"`);
      }
    }
  });

  /*
   * ⚠ THE ORDER IS THE SAME ON BOTH, which is the rule rather than a
   * coincidence: a printout is read away from the screen that produced it, so
   * differently-ordered columns would be a second layout to learn with nothing
   * to compare against. Asserted by the POSITION of each heading in the file,
   * which is the render order for a table written out as literal markup.
   */
  it("renders them in the same order on both screens", () => {
    for (const page of [list, repPrint]) {
      // The rendered heading cell, not any mention of the words — a heading
      // named in a comment above the table would otherwise be found first and
      // the order read off prose rather than markup.
      const positions = COLUMNS.map(([heading]) =>
        page.search(new RegExp(`>\\s*${heading}\\s*<`)),
      );
      expect(positions.every((at) => at > -1)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    }
  });

  /*
   * ⚠ AND THE CONTACT PAIR STAYS LAST ON BOTH. They are the two that can read
   * "Hidden", and a rep finds them in one look only while they are at the end;
   * buried in the middle of sixteen columns, a withheld number is something to
   * hunt for.
   */
  it("keeps Mobile and Email after all eight", () => {
    for (const page of [list, repPrint]) {
      const lastFormat = Math.max(
        ...COLUMNS.map(([heading]) =>
          page.search(new RegExp(`>\\s*${heading}\\s*<`)),
        ),
      );
      expect(page.search(/>\s*Mobile\s*</)).toBeGreaterThan(lastFormat);
      expect(page.search(/>\s*Email\s*</)).toBeGreaterThan(lastFormat);
    }
  });

  /*
   * THE SCROLL BOX. `TableFrame` is already `overflow: auto` with a capped
   * height — see the `.table-frame` block in globals.css — so the scrolling
   * exists; what sixteen columns needed is for the TABLE to stop being pinned
   * to the frame's width. `w-full` squeezed them in and wrapped every cell;
   * `min-w-full` plus `whitespace-nowrap` lets the table size to its content
   * and overflow, so the frame scrolls.
   *
   * ⚠ A SECOND `overflow-x-auto` DIV INSIDE THE FRAME WOULD BE A REGRESSION,
   * not an improvement: it would become the nearest scrollport, it has no
   * height cap, so its vertical axis computes to `auto` too and the sticky
   * header sticks to a box that never scrolls vertically — i.e. it scrolls away
   * with the page, which is the whole reason TableFrame caps its height.
   */
  it("lets the table overflow the frame rather than squeezing sixteen columns", () => {
    for (const page of [list, repPrint]) {
      expect(page).toContain("min-w-full");
      expect(page).not.toContain('<table className="w-full');
      expect(page).toContain("whitespace-nowrap");
      expect(page).toContain("TableFrame");
    }
  });

  /*
   * ⚠ THE LANDSCAPE PAIR, AND NEITHER HALF WORKS ALONE. globals.css declares a
   * NAMED `@page` rule and the print page's root carries the attribute that
   * selects it. Delete either and the printout silently reverts to portrait
   * with its right-hand columns cut off — silently, because nothing on screen
   * changes and no test of the component tree would notice.
   */
  it("prints the rep's leads landscape, by a named page rule and an attribute", () => {
    expect(print).toContain("@page leads-landscape");
    expect(print).toContain("size: landscape");
    expect(print).toMatch(/\[data-print-landscape\]\s*\{[\s\S]*?page:\s*leads-landscape/);
    expect(repPrint).toContain("data-print-landscape");
  });

  /*
   * ⚠ AND SO DOES THE STAFF REPORT, SINCE MIGRATION 0082 TOOK ITS TABLE TO
   * SEVEN COLUMNS — Source plus Total, Approved, Pending, Other, Admission and
   * Verified. This assertion used to say the opposite: the report was this
   * suite's example of a screen that did NOT want landscape, back when its
   * table carried four numbers. It opted in by growing, which is the mechanism
   * working rather than the rule breaking — so what changed is the list of
   * opted-in routes and not the opt-in itself, and the test below still holds
   * the line that matters.
   *
   * Seven columns against portrait's 190mm is where this stops being a
   * preference: a printer has no scrollbar, so the two new columns would simply
   * be cut off the right-hand edge of the PDF with nothing to say they existed.
   */
  it("prints the staff report landscape too, by the same attribute", () => {
    expect(src("app/(app)/leads/report/page.tsx")).toContain(
      "data-print-landscape",
    );
  });

  /*
   * ⚠ AND IT IS NAMED RATHER THAN APPLIED TO `@page` AT LARGE. The `@media
   * print` block is deliberately global — every screen in the app prints
   * through it — so rotating the bare `@page` would rotate the activity
   * exports, the institute tables, a visit report and every other printed
   * screen, none of which asked for it. The unnamed rule must therefore still
   * be the portrait 14mm one, and a screen that did not opt in must not carry
   * the attribute.
   *
   * `/leads` is the example now that the report has opted in: it is the widest
   * screen in the app on paper and still prints portrait, because a rep prints
   * their leads from `/leads/print` and not from the list.
   */
  it("leaves every other printed screen portrait", () => {
    expect(print).toMatch(/@page\s*\{\s*margin:\s*14mm/);
    expect(src("app/(app)/leads/page.tsx")).not.toContain(
      "data-print-landscape",
    );
  });

  /*
   * ON PAPER THE NOWRAP AND THE MIN-WIDTH ARE RELEASED, which is the half
   * specific to the printout: a printer has no scrollbar, so what does not fit
   * is cut off rather than scrolled. Landscape makes the fit comfortable; these
   * two are what make it a fit at all.
   */
  it("releases the screen's nowrap and min-width for paper", () => {
    expect(repPrint).toContain("print:min-w-0");
    expect(repPrint).toContain("print:whitespace-normal");
  });

  /* 0081 added columns and must not have disturbed any of the guarantees the
     rest of this file exists for. */
  it("leaves the mask, the single read path and the unpaginated printout intact", () => {
    expect(repPrint).toContain("myLeads");
    expect(repPrint).not.toContain('from("leads")');
    expect(repPrint).not.toContain("createClient");
    expect(repPrint).toContain("Hidden");
    expect(repPrint).not.toContain("auditWindow");
    // ⚠ And no mask is applied in a component for any of the eight. The mask
    // lives in `my_leads()`; a `lead.masked ?` around a Format column here
    // would be a NEW rule invented in the view layer.
    for (const [, field] of COLUMNS) {
      expect(list).not.toContain(`lead.masked ? "Hidden" : (${field}`);
      expect(repPrint).not.toContain(`lead.masked ? "Hidden" : (${field}`);
    }
  });
});
