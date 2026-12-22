import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE STICKY HEADER IS ONE MECHANISM, SO IT IS TESTED AS ONE.
 *
 * A `position: sticky` header sticks to its nearest scrollport, not to the
 * page. Every table here needs horizontal scrolling, and `overflow-x: auto`
 * makes the wrapper a scrollport on both axes — so a header wrapped the old
 * way stuck to a box that never scrolled vertically and slid away with the page.
 * That was invisible in review and visible only to a reader halfway down a
 * long table.
 *
 * `TableFrame` is the fix: a bounded-height scroll box, so the box itself
 * scrolls and the header sticks inside it. These tests guard the three things
 * that make it work and are easy to undo by accident:
 *
 *   1. the height cap that turns the wrapper into a vertical scrollport;
 *   2. the z ladder — header below the Activity toolbar, corner above both rows;
 *   3. adoption — every live table renders through the frame, so a new table
 *      cannot quietly ship the old, inert behaviour.
 */

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

const read = (path: string) =>
  readFileSync(join(SRC, path), "utf8");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

/**
 * `institute-activity-table.tsx` is not imported anywhere; the Overview table
 * that replaced it is `InstituteStatusActivityTable`. It is listed here rather
 * than deleted or rewritten, because this change is about the headers readers
 * actually see.
 */
const DEAD_TABLE = "components/report/institute-activity-table.tsx";

const TABLES = [
  "app/(app)/assign/page.tsx",
  /*
   * ⚠ THE TWO PRINT SURFACES ARE ON THIS LIST ON PURPOSE, and the instinct to
   * leave them off is worth naming. `.table-frame` is a bounded scroll box, and
   * a printer has no scrollbar — so the obvious move is to render a print page's
   * table outside the frame. That is the wrong fix twice over: it would make the
   * table push the page sideways on screen, and it would duplicate the header
   * rules this frame exists to hold in one place. The `@media print` block in
   * globals.css releases the height cap and the sticky header instead, which is
   * the one change that makes every table in the app printable rather than two
   * of them.
   */
  "app/(app)/leads/print/page.tsx",
  /*
   * ⚠ `/leads/report` IS NO LONGER ON THIS LIST, AND THAT IS THE v2 REWORK
   * RATHER THAN A TABLE ESCAPING THE FRAME. The staff report used to render its
   * `<table>` inline; the grid is now `components/report/leads-report-table.tsx`
   * (one card per rep) and `components/report/leads-report-totals.tsx` (the
   * grand total), both below, both wrapped. The page itself holds no table at
   * all, which is why it has to come OFF the list — the first assertion in this
   * block is an exact match against every file containing `<table`, so a stale
   * entry fails just as loudly as a missing one. The print surface it still is
   * loses nothing: `@media print` releases the frame's height cap wherever the
   * frame is.
   */
  "app/(app)/missed/page.tsx",
  "app/(app)/pending/follow-ups/page.tsx",
  "components/admin/visit-review.tsx",
  "components/dashboard/team-snapshot.tsx",
  "components/institutes/institutes-browser.tsx",
  /*
   * The per-rep programme table on the Target-vs-Achievement report. TWO header
   * rows — three bands of Form/Admission over a Program column that spans both
   * — so it is the second table in the app after the activity grid to need the
   * `table-head-row-1` / `table-head-row-2` pinning, and the frame is the only
   * scrollbox it has.
   */
  "components/leads/target-program-table.tsx",
  /*
   * The targets-sheet upload PREVIEW (Manage Targets). It is on this list for
   * the reason the list exists rather than for any special property: it is a
   * new table, and a new table must not quietly ship the old inert header.
   */
  "components/leads/lead-target-upload-form.tsx",
  "components/leads/source-mapping-panel.tsx",
  /*
   * The rep's own leads table. It MOVED HERE from `app/(app)/leads/page.tsx`,
   * which is why that page is no longer on this list and no longer has a
   * `<table>` in it: the column picker remembers what a reader folded away in
   * their own browser's localStorage, so the table had to become a client
   * component (see `leads-table.tsx` and `table-view.ts`). The page kept the
   * data — the rows, the filtering, the sorting and the pagination are all
   * still server-side.
   *
   * It is on this list for the reason the list exists, and the move is exactly
   * the moment the rule earns its keep: a table relocated into a new file is
   * indistinguishable, to everything except this check, from a table that
   * quietly shipped the old inert header. It also freezes its first column, so
   * it needs `stickyFirstColumn` as well as the frame.
   */
  "components/leads/leads-table.tsx",
  /*
   * The rep's own student-lead pipeline (0088). On this list for the reason
   * the list exists — a new table must not quietly ship the old inert header —
   * and it freezes its first column, so it needs `stickyFirstColumn` as well
   * as the frame.
   *
   * ⚠ IT IS NOT `leads-table.tsx`'S TWIN, however similar the markup reads.
   * That table holds one Meritto snapshot and filters it in memory; this one
   * is paged and filtered in Postgres, because `student_leads` grows for ever
   * and a filter computed from the fifteen rows on screen cannot find the rows
   * that are not on it. What the two genuinely share is this frame, the `p-0`
   * plus inner-span width recipe for the frozen cell, and the column picker.
   *
   * (The entry itself sits below, after the two newer files — this array is
   * `.sort()`ed, so a comment stays with the entry it describes rather than
   * with the line that happens to follow it.)
   */
  /*
   * The bulk import's preview (0089) — the rows and their verdicts, shown
   * BEFORE anything is written. On this list for the reason the list exists.
   *
   * It does NOT freeze a column, unlike the listing beside it: five columns
   * of a few dozen rows, read top to bottom once and then acted on, so there
   * is nothing to scroll sideways past and nothing to keep anchored. The
   * `stickyFirstColumn` list below is deliberately not widened for it.
   */
  "components/student-leads/student-lead-import-form.tsx",
  /*
   * The student lead report's breakdown (0090). One row per group plus a
   * grand total — a server component, since the grouping and the filters live
   * in the URL rather than in state.
   *
   * No frozen column: ten numeric columns against one short group name, and
   * the name is the leftmost thing a reader is already looking at. It also
   * PRINTS, which is why the route carries `data-print-landscape` — the
   * `@media print` block releases this frame's height cap and unsticks its
   * header, so the whole table reaches the paper.
   */
  "components/student-leads/student-lead-report-table.tsx",
  "components/student-leads/student-leads-table.tsx",
  "components/report/activity-grid-table.tsx",
  "components/report/daily-status-history.tsx",
  "components/report/daily-status-report-table.tsx",
  /*
   * The Daily Field Activity grid (the Activity tab's fifth card). It has the
   * widest body of any table here — three sub-columns per day, so 95 of them
   * over a month — and TWO frozen columns rather than one.
   *
   * ⚠ BOTH ARE THE FRAME'S NOW. It used to hand-pin Total Meetings with
   * `sticky left-28 md:left-40`, paired by hand against `w-28 md:w-40` on the
   * cell beside it — two independent literals that agreed only because
   * somebody checked — and it never froze the BODY's Rep Name cell at all,
   * because `stickyFirstColumn` only pinned the header corner and left
   * `sticky left-0` to each table. `stickySecondColumn` and the central body
   * freeze replace both halves; see the suite at the foot of this file.
   */
  "components/report/field-activity-table.tsx",
  "components/report/institute-presence-table.tsx",
  /*
   * The leads report v2's two tables, and the SECOND AND THIRD in the app to
   * need BOTH frozen columns — Source and Total, pinned beside each other while
   * twenty-plus count columns scroll past, which is `FieldActivityTable`'s
   * problem with Rep Name and Total Meetings pointed at a different grid. Both
   * take the frame's two flags and hand-pin nothing, and both keep the frozen
   * cells `p-0` with an inner span of `--tf-col-1-w` / `--tf-col-2-w`: the
   * second column's offset is measured from the first's WIDTH, so padding on
   * either cell makes the two overlap.
   *
   * Two files rather than one because a total is not one of the rows it sums.
   * See `leads-report-totals.tsx` for why the grand total is a card of its own
   * rather than a last row inside whichever rep happens to sort last.
   */
  "components/report/leads-report-table.tsx",
  "components/report/leads-report-totals.tsx",
  "components/report/institute-status-activity-table.tsx",
  /*
   * ⚠ THE REGISTERED INSTITUTES REPORT'S TWO TABLES, AND THE FIRST ONE IS THE
   * FIRST IN THE APP TO OVERRIDE THE FROZEN COLUMNS' WIDTHS.
   *
   * `registered-institutes-table.tsx` is twenty-four columns with BOTH flags
   * set — Sr. No. and Institute Name stay put, which is the client's own
   * requirement — and it is the one table whose wide frozen column is the
   * SECOND. The frame's defaults were sized for Daily Field Activity, whose
   * wide column is first, so with them an institute name would be frozen into
   * 6rem while a serial number sat in 10rem. `stickyWidths` is the additive
   * opt-out and that prop's own note records why the value must be a `min()`
   * rather than a fixed rem: inline style carries no media query, and globals.css
   * records that 10rem + 6rem ate 256px of a 390px viewport.
   *
   * `registered-institutes-rep-summary.tsx` is the ordinary single-frozen-column
   * case and is here for the same reason every other table is.
   *
   * Both keep the frozen cells `p-0` with an inner span of `--tf-col-1-w` /
   * `--tf-col-2-w`, for the reason the leads grid's entry above gives.
   */
  "components/report/registered-institutes-rep-summary.tsx",
  "components/report/registered-institutes-table.tsx",
  "components/report/rep-institute-table.tsx",
  /*
   * 0106. The rep's Visit Activity Report: ten columns, with Rep Name and
   * Institute Name both frozen. The pair is the same shape the Registered
   * Institutes Report uses and is here for the same reason — the column that
   * must stay put is the NAME, and the frame measures the second column's
   * offset from the first's width, so freezing column 2 means freezing column 1
   * too. Its `stickyWidths` makes the first one narrow, because a rep's own name
   * is the same on every row.
   */
  "components/report/visit-activity-table.tsx",
  "components/settings/team-panel.tsx",
  "components/weekly/admin-target-roster.tsx",
].sort();

describe("TableFrame — the bounded scroll box that makes a header stick", () => {
  const css = read("app/globals.css");
  const start = css.indexOf(".table-frame {");
  const block = css.slice(start, css.indexOf("\n  }", start));

  it("caps the box's height — without that the wrapper never scrolls vertically", () => {
    expect(block).toContain("position: relative");
    expect(block).toContain("overflow: auto");
    expect(block).toContain(
      "max-height: max(18rem, min(70vh, calc(100dvh - 18rem)))",
    );
    // Chained scrolling in a long report would trap the page under the cursor.
    expect(block).toContain("overscroll-behavior: contain");
  });

  it("sticks every header cell, with an opaque background", () => {
    const rule = css.slice(css.indexOf(".table-frame thead th {"));
    expect(rule.slice(0, 160)).toContain("position: sticky");
    expect(rule.slice(0, 160)).toContain("top: 0");
    expect(rule.slice(0, 160)).toContain("background-color: var(--tf-head-bg)");

    /*
     * The old tints were translucent (`bg-muted/60`), which lets scrolled rows
     * show through a stuck header. The tone backgrounds are mixed against the
     * card colour so they stay opaque while looking the same.
     */
    expect(block).toContain(
      "--tf-head-bg: color-mix(in oklab, var(--muted) 60%, var(--card))",
    );
    expect(css).toContain(".table-frame[data-tone=\"secondary\"]");
    expect(css).toContain(".table-frame[data-tone=\"secondary-soft\"]");
    expect(css).toContain(".table-frame[data-tone=\"card\"]");
  });

  it("pins the second header row at the first row's constrained height", () => {
    expect(block).toContain("--tf-head-row-1-h: 2rem");
    expect(block).toContain(
      "--tf-head-row-2-top: calc(var(--tf-head-row-1-h) + 0.5px)",
    );
    expect(css).toContain(
      ".table-frame thead tr.table-head-row-1 > th {",
    );
    expect(css).toContain("white-space: nowrap");
    expect(css).toContain(".table-frame thead tr.table-head-row-2 th");
  });

  it("puts the header below the Activity toolbar and the corner above both rows", () => {
    const z = (token: string) => {
      const match = block.match(new RegExp(`${token}:\\s*(\\d+)`));
      if (!match) throw new Error(`${token} is missing from .table-frame`);
      return Number(match[1]);
    };

    // Body first column < sub-column header < band header < corner.
    expect(z("--tf-col-z")).toBeLessThan(z("--tf-head-row-2-z"));
    expect(z("--tf-head-row-2-z")).toBeLessThan(z("--tf-head-row-1-z"));
    expect(z("--tf-head-row-1-z")).toBeLessThan(z("--tf-corner-z"));

    // The toolbar is z-20 and the top bar z-30; a header must lose to both.
    expect(z("--tf-corner-z")).toBeLessThan(20);
    expect(read("components/activity/activity-toolbar.tsx")).toContain("z-20");
    expect(read("components/layout/top-bar.tsx")).toContain("z-30");
  });

  it("pins only the first header cell of the first row — not the second row's label", () => {
    // Row 2's first cell is a sub-column ("Closed", "In-Field"), not column A.
    expect(css).toContain(
      ".table-frame[data-sticky-first-column] thead tr:first-child > th:first-child",
    );
  });

  it("leaves the height override open, as the compact dashboard card needs", () => {
    const frame = read("components/ui/table-frame.tsx");
    expect(frame).toContain("export function TableFrame");
    expect(frame).toContain("maxHeight?: string");
    expect(frame).toContain("data-tone={tone}");
    expect(frame).toContain("data-sticky-first-column");
  });

  /**
   * ⚠ THE FLAG FREEZES THE BODY, NOT ONLY THE CORNER — and this is the half
   * that was missing.
   *
   * `data-sticky-first-column` used to pin the header corner and set a
   * z-index on the body's first cell, leaving `position: sticky; left: 0` to
   * every table that wanted it. Eight remembered. Daily Field Activity did
   * not, so its Rep Name column scrolled out from under a heading that stayed
   * put — which is worse than no freeze at all, because the heading then
   * labels the wrong data. Asserted here rather than in that one table's
   * suite, because the fix is the shared recipe's.
   */
  it("freezes the body and footer first column, not just the header corner", () => {
    expect(css).toContain(
      ".table-frame[data-sticky-first-column] :is(tbody, tfoot) tr > :first-child",
    );
    const rule = css.slice(
      css.indexOf(".table-frame[data-sticky-first-column] :is(tbody, tfoot)"),
    );
    const body = rule.slice(0, rule.indexOf("}"));
    expect(body).toContain("position: sticky");
    expect(body).toContain("left: 0");

    // And the z-index still applies to EVERY frame, frozen or not, so an
    // unfrozen table's first cell keeps its place on the shared ladder.
    expect(css).toContain(".table-frame :is(tbody, tfoot) tr > :first-child");
  });

  /**
   * ⚠ THE SECOND FROZEN COLUMN'S OFFSET IS DERIVED, NOT RESTATED.
   *
   * `--tf-col-2-left` is `--tf-col-1-w`, so the offset and the width it must
   * match are one number with one definition. The pair it replaces —
   * `w-28 md:w-40` on one cell and `left-28 md:left-40` on another — could
   * only ever agree by hand, and the responsive step is where that failed.
   */
  it("derives the second frozen column's offset from the first one's width", () => {
    expect(block).toContain("--tf-col-1-w:");
    expect(block).toContain("--tf-col-2-w:");
    expect(block).toMatch(/--tf-col-2-left:\s*var\(--tf-col-1-w\)/);

    // The responsive step is a variable override, because a Tailwind `md:`
    // utility cannot set a custom property on a cell the markup never names.
    const media = css.slice(css.indexOf("@media (min-width: 48rem)"));
    expect(media).toContain("--tf-col-1-w: 10rem");
    expect(media).toContain("--tf-col-2-w: 6rem");
  });

  it("pins the second column on both axes, under every header row", () => {
    expect(css).toContain(
      '.table-frame[data-sticky-columns="2"] thead tr:first-child > th:nth-child(2)',
    );
    expect(css).toContain(
      '.table-frame[data-sticky-columns="2"] :is(tbody, tfoot) tr > :nth-child(2)',
    );

    const z = (token: string) => {
      const match = block.match(new RegExp(`${token}:\\s*(\\d+)`));
      if (!match) throw new Error(`${token} is missing from .table-frame`);
      return Number(match[1]);
    };
    // Above the scrolling body, below every header row — so a frozen count
    // paints over the dates it scrolls past and under the dates' heading.
    expect(z("--tf-col-z")).toBeLessThan(z("--tf-col-2-z"));
    expect(z("--tf-col-2-z")).toBeLessThan(z("--tf-head-row-2-z"));

    // Opt-in, and only alongside the first column: the offset is measured
    // from it, so a second frozen column without a first is nonsense.
    const frame = read("components/ui/table-frame.tsx");
    expect(frame).toContain("stickySecondColumn");
    expect(frame).toContain("stickyFirstColumn && stickySecondColumn");
  });
});

describe("every live table renders inside the frame", () => {
  it("finds every <table> in src, and all but the unused module are on the list", () => {
    const found = tsxFiles(SRC)
      .filter((file) => readFileSync(file, "utf8").includes("<table"))
      .map((file) => relative(SRC, file).replace(/\\/g, "/"))
      .filter((file) => file !== DEAD_TABLE)
      .sort();

    expect(found).toEqual(TABLES);
  });

  it.each(TABLES)("%s wraps its table and keeps no inert header classes", (path) => {
    const source = read(path);
    expect(source).toMatch(/from ['"]@\/components\/ui\/table-frame['"]/);
    expect(source).toContain("<TableFrame");
    expect(source).toContain("</TableFrame>");

    /*
     * The old pattern: a bare `overflow-x-auto` wrapper with a `sticky top-0`
     * header inside it. `top-0` there sticks to a box that never scrolls
     * vertically, so it did nothing — which is the bug, and which would come
     * back if both patterns were left side by side.
     */
    expect(source).not.toContain("overflow-x-auto");
    expect(source).not.toContain("sticky top-0");
  });

  it("keeps the sticky first column where it was, on the frame's own flag", () => {
    for (const path of [
      "components/report/activity-grid-table.tsx",
      "components/report/institute-status-activity-table.tsx",
      "components/report/institute-presence-table.tsx",
      "components/report/daily-status-report-table.tsx",
      "components/report/rep-institute-table.tsx",
      "components/weekly/admin-target-roster.tsx",
      // 0088. Ten columns of a growing pipeline, so Student Name is frozen —
      // and the body cell carries its own OPAQUE background, because a
      // translucent one lets the rows scrolling underneath show through the
      // frozen column. The Rep Activity grid learned that the hard way.
      "components/student-leads/student-leads-table.tsx",
    ]) {
      const source = read(path);
      expect(source, path).toMatch(/<TableFrame[^>]*stickyFirstColumn/);
      /*
       * ⚠ STILL ASSERTED, THOUGH THE FRAME NOW SUPPLIES IT. These eight carry
       * their own `sticky left-0` and the shared rule declares exactly the
       * same thing, so the two cannot disagree — and each cell also needs an
       * OPAQUE background that varies per row (card, muted, secondary, plus
       * the group hover tint), which no shared rule can choose for them. The
       * utility is what keeps the pair of declarations together on the cell
       * that needs both.
       */
      expect(source, path).toContain("sticky left-0");
    }
  });

  /**
   * ⚠ AND THE NINTH TABLE CARRIES NEITHER LITERAL, which is the point of the
   * recipe. Daily Field Activity freezes two columns and hand-writes no
   * offset, no width pair and no z-index: the frame's two flags do all of it.
   */
  it("leaves Daily Field Activity with no hand-written freeze at all", () => {
    const source = read("components/report/field-activity-table.tsx");
    expect(source).toMatch(/<TableFrame[\s\S]{0,160}stickyFirstColumn/);
    expect(source).toMatch(/<TableFrame[\s\S]{0,160}stickySecondColumn/);

    // Comments explain what was removed and why, so the absences are checked
    // against the CODE rather than against the prose describing them.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toContain("STICKY_TOTAL");
    expect(code).not.toContain("left-28");
    expect(code).not.toContain("md:left-40");
    expect(code).not.toContain("z-[18]");
    expect(code).not.toMatch(/\bz-10\b/);

    // The widths come from the frame's variables, so the offset follows them.
    expect(code).toContain("w-[var(--tf-col-1-w)]");
    expect(code).toContain("w-[var(--tf-col-2-w)]");
    // The p-0 cell plus inner span survives: it is what makes the first
    // column exactly --tf-col-1-w wide, which the offset is measured from.
    expect(code).toContain("p-0");
  });
});

describe("the grouped header in the shared grid", () => {
  const grid = read("components/report/activity-grid-table.tsx");

  it("marks both header rows so the second can pin below the first", () => {
    expect(grid).toContain("table-head-row-1");
    expect(grid).toContain("table-head-row-2");
  });

  it("keeps column A spanning both rows, with the frame owning its paint", () => {
    expect(grid).toContain("rowSpan={index === 0 ? 2 : 1}");
    // The corner used to carry its own sticky/z/background; it no longer does.
    expect(grid).not.toContain('cn(sticky, "bg-secondary")');
  });

  it("reaches all six grid instances through the one component", () => {
    expect(read("components/report/customisable-grid.tsx")).toContain(
      "<ActivityGridTable",
    );
    for (const page of [
      "app/(app)/page.tsx",
      "app/(app)/team/report/page.tsx",
      "app/(app)/institutes/report/page.tsx",
      "components/activity/rep-activity-box.tsx",
      "components/activity/call-activity-box.tsx",
      "components/activity/pipeline-box.tsx",
    ]) {
      expect(read(page), page).toContain("<CustomisableGrid");
    }
  });
});
