"use client";

import { TableFrame } from "@/components/ui/table-frame";
import { cn } from "@/lib/utils";
import {
  MISSING,
  VISIT_ACTIVITY_COLUMNS,
  type VisitActivityRow,
} from "@/lib/visit-activity-report";

/**
 * The Visit Activity Report's ten-column table: one row per visited institute.
 *
 * ⚠ IT REUSES `TableFrame`'s STICKY SYSTEM RATHER THAN HAND-ROLLING STICKY
 * CLASSES, which is why this component is as short as it is. The `.table-frame`
 * rules in globals.css already pin the header, give every header cell an OPAQUE
 * background — a translucent one lets scrolled rows show through, which the Rep
 * Activity grid learned the hard way — and order the layers through
 * `--tf-corner-z` > `--tf-head-row-1-z` > `--tf-col-2-z` > `--tf-col-z`.
 * Re-deriving any of that here would be a second, drifting copy.
 *
 * ⚠ BOTH FROZEN COLUMNS, BECAUSE THE CLIENT'S ORDER PUTS THE CONSTANT FIRST.
 * Rep Name is column 1 and is the same name on every row — on its own it would
 * be a strange thing to freeze. But the column that MUST stay put under a
 * sideways scroll is the Institute Name, and the frame derives the second
 * column's `left` from the first's WIDTH, so freezing column 2 means freezing
 * column 1 as well. The answer is to freeze both and make the first one narrow:
 * `stickyWidths` gives Rep Name 6.5rem and the name `min(12rem, 38vw)`, which is
 * about 210px of a 390px phone for the pair rather than the frame's default
 * 16rem.
 *
 * ⚠ THE FROZEN CELLS CARRY NO PADDING OF THEIR OWN — an inner span of exactly
 * `--tf-col-1-w` / `--tf-col-2-w` instead, because the frame derives the second
 * column's offset from the first's width. Put padding back on either cell and
 * the two columns overlap. That recipe is `RegisteredInstitutesTable`'s and
 * `FieldActivityTable`'s, which are the other tables wide enough to need both.
 *
 * ⚠ THE HEADINGS ARE PLAIN TEXT AND THERE IS NO SORTING, DELIBERATELY. The brief
 * asks for a frozen header, a search, three filters and a drill-down, and asks
 * for the rows as one row per institute — it does not ask for re-ordering, and
 * every other sortable table in this app pays for it with a sort key in the URL,
 * a sort vocabulary in SQL and an `aria-sort` on each `<th>`. Alphabetical by
 * institute is decided once, in migration 0106, so the screen and the .xlsx list
 * the same rows in the same order with nothing to keep in step.
 *
 * ⚠ TOTAL VISITS IS A BUTTON AND THE OTHER NINE CELLS ARE NOT. It is the one
 * figure with something behind it — the individual visit records — and a button
 * is what says so to a keyboard and to a screen reader. It is NOT a link: the
 * panel is React state over this page, because opening it must leave the
 * filters, the scroll position and the page exactly as they were. `onOpen`
 * carries the row's own count so the panel can say so when the list it fetches
 * disagrees with the figure that opened it.
 */

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";

/** Narrow: a rep's name is the same on every row — see the header. */
const REP_W = "w-[var(--tf-col-1-w)]";
const NAME_W = "w-[var(--tf-col-2-w)]";

export function VisitActivityTable({
  rows,
  caption,
  onOpen,
}: {
  rows: readonly VisitActivityRow[];
  caption: string;
  onOpen: (row: VisitActivityRow) => void;
}) {
  // Columns 3 onwards: the two frozen ones are rendered by hand above.
  const scrolling = VISIT_ACTIVITY_COLUMNS.slice(2);

  return (
    <>
      <p className="text-muted-foreground mb-2 text-xs">
        Scroll sideways for the rest — Rep Name and Institute Name stay put. Tap
        a Total Visits count to see the individual visits behind it.
      </p>

      <TableFrame
        tone="secondary"
        stickyFirstColumn
        stickySecondColumn
        framed={false}
        className="bg-card"
        /*
          `min()` rather than a fixed width, for the reason globals.css records:
          inline style carries no media query, and the defaults it replaces are
          responsive because 10rem + 6rem ate 256px of a 390px viewport.
        */
        stickyWidths={{ first: "6.5rem", second: "min(12rem, 38vw)" }}
      >
        <table className="w-max min-w-full border-collapse text-left">
          <caption className="sr-only">{caption}</caption>

          <thead>
            <tr className="table-head-row-1 text-muted-foreground border-border border-b">
              <th
                scope="col"
                className="p-0 font-semibold tracking-wide uppercase"
              >
                <span className={cn("block", REP_W, headCell)}>
                  {VISIT_ACTIVITY_COLUMNS[0]?.label}
                </span>
              </th>
              <th
                scope="col"
                className="border-border bg-secondary border-l p-0 font-semibold tracking-wide uppercase"
              >
                <span className={cn("block", NAME_W, headCell)}>
                  {VISIT_ACTIVITY_COLUMNS[1]?.label}
                </span>
              </th>

              {scrolling.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    headCell,
                    "border-border border-l font-semibold tracking-wide whitespace-nowrap uppercase",
                    column.numeric && "text-right",
                  )}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={VISIT_ACTIVITY_COLUMNS.length}
                  className="text-muted-foreground px-3 py-8 text-center text-sm"
                >
                  No institute matches these filters.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="group border-border hover:bg-accent/40 border-b transition-colors last:border-0"
                >
                  <td className="bg-card group-hover:bg-accent/40 p-0">
                    <span
                      className={cn("block truncate", REP_W, cell)}
                      title={row.repName ?? MISSING}
                    >
                      {row.repName ?? MISSING}
                    </span>
                  </td>
                  {/*
                    ⚠ A `<th scope="row">`, NOT A `<td>`. The institute's name is
                    what every other cell in the row is ABOUT, and that is what a
                    row header means to a screen reader reading across ten
                    columns. `RegisteredInstitutesTable` marks its name cell and
                    `LeadsReportTable` its Source cell the same way.
                  */}
                  <th
                    scope="row"
                    className="border-border bg-card group-hover:bg-accent/40 border-l p-0 text-left font-medium"
                  >
                    <span
                      className={cn("block truncate", NAME_W, cell)}
                      title={row.name}
                    >
                      {row.name}
                    </span>
                  </th>

                  {scrolling.map((column) => {
                    const text = column.text(row);
                    const missing = text === MISSING;

                    if (column.key === "totalVisits") {
                      return (
                        <td
                          key={column.key}
                          className={cn(
                            cell,
                            "border-border border-l text-right align-top tabular-nums",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onOpen(row)}
                            className="text-primary focus-visible:ring-ring min-h-[24px] min-w-[32px] rounded font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
                            aria-label={`Show the ${row.totalVisits} ${
                              row.totalVisits === 1 ? "visit" : "visits"
                            } logged at ${row.name}`}
                          >
                            {text}
                          </button>
                        </td>
                      );
                    }

                    return (
                      <td
                        key={column.key}
                        className={cn(
                          cell,
                          "border-border border-l align-top",
                          column.numeric
                            ? "text-right tabular-nums"
                            : "whitespace-normal",
                          // Muted and italic, so an absence reads as an absence
                          // rather than as a value somebody typed.
                          missing && "text-muted-foreground italic",
                          // The one column that holds a list, and the only one
                          // that needs room to wrap onto several lines.
                          column.key === "visitDates" && "min-w-[18rem]",
                        )}
                        title={text}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableFrame>
    </>
  );
}
