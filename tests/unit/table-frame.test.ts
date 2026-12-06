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
  "app/(app)/leads/report/page.tsx",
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
   * over a month — and TWO frozen columns rather than one: `stickyFirstColumn`
   * pins Rep Name and the grid pins Total Meetings itself at `left-40`, which
   * the frame knows nothing about. It is on this list for the reason the list
   * exists: a new table must not quietly ship the old inert header.
   */
  "components/report/field-activity-table.tsx",
  "components/report/institute-presence-table.tsx",
  "components/report/institute-status-activity-table.tsx",
  "components/report/rep-institute-table.tsx",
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
      expect(source, path).toContain("sticky left-0");
    }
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
