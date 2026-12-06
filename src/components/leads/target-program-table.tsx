import { Badge } from "@/components/ui/badge";
import { TableFrame } from "@/components/ui/table-frame";
import { cn } from "@/lib/utils";
import {
  TARGET_CELLS,
  pctTone,
  programFlagOf,
  targetCellText,
  targetColumnGroups,
  type TargetTone,
} from "@/lib/lead-target-report";
import type { LeadTargetRep } from "@/lib/lead-targets";

/**
 * One rep's programmes: target, achievement and the percentage between them.
 *
 * ⚠ ONE COLUMN LIST DRIVES ALL FIVE RENDER SITES. `TARGET_CELLS` in
 * `lead-target-report.ts` is the six numeric cells in order; the group row's
 * colSpans are DERIVED from it by `targetColumnGroups()`, the sub-header row is
 * its labels, and both the programme rows and the Total row read its accessors.
 * Written out by hand that is five copies of one ordering, and the failure is
 * not a crash — it is a column of admission figures under a Forms heading, on a
 * report a client reads and nobody re-checks. `/leads/report`'s
 * `NUMERIC_COLUMNS` makes the identical argument.
 *
 * ⚠ THE TOTAL ROW READS THE REP, NOT A SUM TAKEN HERE. `LeadTargetRep` extends
 * `LeadTargetTotals`, so the same six accessors that fill a programme row fill
 * the bottom line — and that line's percentages are
 * `buildTargetAchievementModel()`'s, which are total ÷ total rather than an
 * average of the rows above. Adding the row percentages here would produce a
 * figure that is not a fact about anything; `sealTotals()` has the worked
 * example.
 *
 * ⚠ `TableFrame` IS THE ONLY SCROLLBOX, and a second horizontally-scrolling
 * wrapper inside it would be a regression rather than a safety net.
 * `.table-frame` caps its height, so it genuinely scrolls vertically and the
 * sticky header sticks inside it; a nested wrapper becomes the nearest
 * scrollport, has no height cap, so its vertical axis computes to `auto` too —
 * and the header then sticks to a box that never scrolls and slides away with
 * the page. `leads-print.test.ts` records the same trap at length, and
 * `table-frame.test.ts` enforces it by scanning this file for the class name,
 * which is why the name is not written out here.
 */

/** The percentage cell's colour, per band. Bold either way — see below. */
const TONE_TEXT: Record<TargetTone, string> = {
  done: "text-success-subtle-foreground",
  mid: "text-warning-subtle-foreground",
  low: "text-danger-subtle-foreground",
  none: "text-muted-foreground",
};

const cell = "px-3 py-2 text-sm";

export function TargetProgramTable({ rep }: { rep: LeadTargetRep }) {
  const groups = targetColumnGroups();

  return (
    <TableFrame tone="secondary">
      {/*
        `min-w-full` rather than `w-full`, with `whitespace-nowrap` on the
        cells: seven columns pinned to the frame's width wrap every heading onto
        three lines. Sizing to content and letting the frame scroll is what
        `leads-print.test.ts` pins for the sixteen-column leads tables, for the
        same reason. `print:` releases both — a printer has no scrollbar, so
        what does not fit is cut off rather than scrolled.
      */}
      <table className="min-w-full print:min-w-0">
        <thead className="text-muted-foreground">
          <tr className="table-head-row-1 border-border border-b">
            {/*
              Programme spans BOTH header rows: it is a column, not a band.
              `activity-grid-table.tsx` does the same for its column A, which
              is why every index in the second row below is offset by one.
            */}
            <th
              scope="col"
              rowSpan={2}
              className={cn(
                cell,
                "text-left font-semibold tracking-wide uppercase",
              )}
            >
              Program
            </th>
            {groups.map((group) => (
              <th
                key={group.label}
                scope="col"
                colSpan={group.span}
                className={cn(
                  cell,
                  "border-border border-l text-center font-semibold tracking-wide uppercase whitespace-nowrap",
                )}
              >
                {group.label}
              </th>
            ))}
          </tr>
          <tr className="table-head-row-2 border-border border-b">
            {TARGET_CELLS.map((column, index) => (
              <th
                key={`${column.group}-${column.label}`}
                scope="col"
                className={cn(
                  cell,
                  "text-right font-medium whitespace-nowrap",
                  // The left rule marks where each band starts, so three pairs
                  // of Form/Admission stay visually three pairs.
                  index % 2 === 0 && "border-border border-l",
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>

        <tbody>
          {rep.programs.map((row) => {
            const flag = programFlagOf(row);
            return (
              <tr key={row.program} className="border-border border-t">
                <td className={cn(cell, "font-medium")}>
                  <span className="whitespace-nowrap">{row.program}</span>
                  {/*
                    ⚠ SUBTLE, AND WORDED AS AN OBSERVATION. Neither flag proves
                    a misspelling — a programme nobody has enquired about looks
                    identical — so this is a neutral badge with the explanation
                    on its `title`, not an error colour. `programFlagOf()`
                    carries both strings and the reasoning.
                  */}
                  {flag && (
                    <Badge
                      variant="neutral"
                      title={flag.title}
                      className="ml-2 align-middle font-normal"
                    >
                      {flag.label}
                    </Badge>
                  )}
                </td>
                {TARGET_CELLS.map((column, index) => {
                  const tone = column.percent
                    ? pctTone(column.value(row))
                    : "none";
                  return (
                    <td
                      key={`${column.group}-${column.label}`}
                      className={cn(
                        cell,
                        "text-right tabular-nums whitespace-nowrap",
                        index % 2 === 0 && "border-border border-l",
                        // ⚠ THE PERCENTAGE IS THE COLUMN THE READER CAME FOR,
                        // so it is bold in every band — the colour says how it
                        // is going, the weight says where to look.
                        column.percent && "font-semibold",
                        column.percent && TONE_TEXT[tone],
                      )}
                    >
                      {targetCellText(column, row)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>

        <tfoot>
          <tr className="bg-secondary border-border border-t-2 font-semibold">
            <td className={cn(cell, "text-left")}>Total</td>
            {TARGET_CELLS.map((column, index) => (
              <td
                key={`${column.group}-${column.label}`}
                className={cn(
                  cell,
                  "text-right tabular-nums whitespace-nowrap",
                  index % 2 === 0 && "border-border border-l",
                )}
              >
                {/*
                  ⚠ NO TONE COLOUR ON THIS ROW, which is `/leads/report`'s rule
                  for its own subtotals: the cells are already bold on a filled
                  background, and a coloured bold cell on a tint is where the
                  semantic palette stops being legible.
                */}
                {targetCellText(column, rep)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </TableFrame>
  );
}
