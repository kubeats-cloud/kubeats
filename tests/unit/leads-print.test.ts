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
   * `leads_report()` (0079, widened to eight columns by 0082), none of which
   * carry contact detail — which is the entire reason a team lead may be on
   * that screen. 0082 added two integers and §4c of it re-asserts that in SQL.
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
