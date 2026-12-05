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
  const list = src("app/(app)/leads/page.tsx");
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
