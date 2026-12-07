"use client";

import { Fragment } from "react";
import { TableFrame } from "@/components/ui/table-frame";
import { COUNT_LINK_CLASS, COUNT_ZERO_CLASS } from "@/components/ui/count-link";
import { cn } from "@/lib/utils";
import {
  FIELD_SUB_COLUMNS,
  buildColumnGroups,
  describeCell,
  type FieldActivityModel,
  type FieldDetailScope,
} from "@/lib/field-activity-report";

/**
 * Daily Field Activity — one row per rep, one column group per day.
 *
 * ⚠ IT REUSES `TableFrame`'s GROUPED-HEADER SYSTEM RATHER THAN HAND-ROLLING
 * STICKY CLASSES, and that is the whole reason this component is short. The
 * `.table-frame` rules in globals.css already pin a two-row header
 * (`table-head-row-1` / `table-head-row-2`), hold row 2's offset at row 1's
 * exact height rather than a guess, give every header cell an OPAQUE
 * background — a translucent one lets scrolled rows show through, which the
 * Rep Activity grid learned the hard way — and order the four layers through
 * `--tf-corner-z` > `--tf-head-row-1-z` > `--tf-head-row-2-z` > `--tf-col-z`.
 * Re-deriving any of that here would be a second, drifting copy.
 *
 * ⚠ BOTH FROZEN COLUMNS ARE THE FRAME'S NOW. `stickyFirstColumn` freezes Rep
 * Name — header corner, body and footer — and `stickySecondColumn` freezes
 * Total Meetings beside it. Neither is pinned here.
 *
 * It used to be: this file hand-pinned the second column with
 * `sticky left-28 md:left-40` and paired it BY HAND against `w-28 md:w-40` on
 * the first, two independent literals that agreed only because somebody
 * checked. It also never froze the BODY's Rep Name cell at all — the frame's
 * flag pinned the header corner and nothing else, so the name column scrolled
 * out from under its own heading while the heading stayed put.
 *
 * What survives of that recipe is the part that is still load-bearing: the
 * frozen cells carry NO padding of their own and an inner span of exactly
 * `--tf-col-1-w` / `--tf-col-2-w` instead, so each cell is that width whatever
 * the rep is called. The frame derives the second column's `left` from
 * `--tf-col-1-w`, so the offset follows the width — including across the
 * responsive step, which is one media query in globals.css rather than four
 * literals here. Put padding back on either cell and the columns overlap.
 *
 * ⚠ EVERY MEETINGS FIGURE IS A DOOR, AND A ZERO IS NOT. Four kinds of number
 * open the drill-down — a rep's Total, a rep × date cell, the grand total and
 * a date column total — and all four go through `<Count>` below so the
 * affordance and the zero rule cannot drift between them. A zero has nothing
 * behind it, so it renders as muted text with no tab stop: the count and the
 * panel it opens must agree, and for zero the only honest panel is none. That
 * is `CountLink`'s rule, stated in its own header; this table reuses the
 * class rather than the component because these open STATE, not a URL.
 *
 * ⚠ A BUTTON, NOT A LINK, AND NOT A ROUTE. Closing the panel must leave the
 * report's filters and scroll position untouched, so the drill-down is React
 * state owned by `FieldActivityGrid` above. An `<a href>` here would navigate,
 * rebuild a 95-column grid server-side and drop the reader at the top of it.
 *
 * INSTITUTE NAMES NEVER APPEAR HERE. The detail RPC joins `institutes` LEFT
 * and can return a null name for an institute the caller cannot read — that
 * belongs to the drill-down, and this grid counts arrivals rather than naming
 * them, so the question cannot arise.
 */

/**
 * The frozen columns' widths, read from the frame rather than restated.
 *
 * ⚠ THE SAME VARIABLE THE FRAME OFFSETS THE SECOND COLUMN BY. `--tf-col-2-left`
 * is defined as `--tf-col-1-w` in globals.css, so this span's width and that
 * column's `left` are one number with one definition — which is what the old
 * `w-28 md:w-40` / `left-28 md:left-40` pair could never be.
 *
 * The responsive step lives there too: at 10rem + 6rem the two frozen columns
 * ate 256px of a 390px viewport and left room for barely one sub-column, which
 * makes a date group unreadable, so the phone gets 7rem + 4rem and about 214px
 * to scroll through. One media query, both widths, and the offset follows.
 */
const NAME_W = "w-[var(--tf-col-1-w)]";
/** Total Meetings' own width, and where the frozen pair ends. */
const TOTAL_W = "w-[var(--tf-col-2-w)]";

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";

/** The em dash the report uses for "nothing to show". */
const DASH = "—";

/**
 * A meetings figure: a door when it is non-zero, muted text when it is not.
 *
 * ONE DEFINITION FOR ALL FOUR SITES — rep total, cell, grand total, column
 * total — so the zero rule and the affordance cannot differ between them.
 * `aria-label` is required rather than optional for the reason `CountLink`
 * gives: the visible text is a bare numeral, and "3" tells a screen-reader
 * user nothing about what they are about to open.
 */
function Count({
  value,
  label,
  onOpen,
  className,
}: {
  value: number;
  label: string;
  onOpen: (() => void) | null;
  className?: string;
}) {
  if (value === 0 || !onOpen) {
    return <span className={cn(COUNT_ZERO_CLASS, className)}>{value}</span>;
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={cn(COUNT_LINK_CLASS, "cursor-pointer", className)}
    >
      {value}
    </button>
  );
}

export function FieldActivityTable({
  model,
  today,
  caption,
  onOpen,
  className,
}: {
  model: FieldActivityModel;
  /**
   * The Asia/Kolkata calendar day, resolved on the SERVER.
   *
   * A `todayISO()` call inside this component would read the viewer's own
   * timezone, so a reader in another zone would see a different column
   * highlighted from the one the server rendered — the hydration mismatch
   * `dates.ts` exists to prevent, in its quietest form.
   */
  today: string;
  caption: string;
  /**
   * Open the drill-down for what was clicked.
   *
   * Null disables every count, which is what a future read-only or print view
   * would pass — the table stays correct and simply offers no doors.
   */
  onOpen: ((scope: FieldDetailScope) => void) | null;
  /**
   * Passed to the frame, and used for one thing: letting the box above size
   * this table to the viewport so the FRAME is what the reader scrolls. See
   * `field-activity-box.tsx` — a frame carried up the page by page-scroll
   * takes its own pinned header under the toolbar with it.
   */
  className?: string;
}) {
  const groups = buildColumnGroups(model, today);
  const columnCount = 2 + groups.length * FIELD_SUB_COLUMNS.length;

  return (
    <TableFrame
      tone="secondary"
      stickyFirstColumn
      stickySecondColumn
      className={cn("bg-card", className)}
    >
      <table className="w-max min-w-full border-collapse text-left">
        <caption className="sr-only">{caption}</caption>

        <thead>
          <tr className="table-head-row-1 text-muted-foreground border-border border-b">
            {/*
              rowSpan 2, so the two frozen columns span both header rows and
              read as one heading rather than a heading over a blank cell. The
              frame pins BOTH — `left: 0` and the corner z-index on the first,
              `left: var(--tf-col-2-left)` and the same layer on the second.
            */}
            <th
              scope="col"
              rowSpan={2}
              className="p-0 font-semibold tracking-wide uppercase"
            >
              <span className={cn("block", NAME_W, headCell)}>Rep Name</span>
            </th>
            <th
              scope="col"
              rowSpan={2}
              className="border-border bg-secondary border-l p-0 font-semibold tracking-wide uppercase"
            >
              <span className={cn("block text-right", TOTAL_W, headCell)}>
                Total Meetings
              </span>
            </th>

            {groups.map((group) => (
              <th
                key={group.date}
                scope="col"
                colSpan={FIELD_SUB_COLUMNS.length}
                className={cn(
                  headCell,
                  "border-border border-l text-center font-semibold tracking-wide uppercase",
                  // Today is marked in BRAND COLOUR rather than with a tinted
                  // background: this cell is sticky, and a translucent tint on
                  // a sticky cell lets the rows scrolling beneath it show
                  // through. The body cells below carry the tint instead.
                  group.isToday && "text-primary border-primary border-l-2",
                )}
              >
                {group.label}
                {group.isToday && (
                  <span className="text-primary ml-1.5 text-[10px] font-medium normal-case">
                    today
                  </span>
                )}
              </th>
            ))}
          </tr>

          <tr className="table-head-row-2 text-muted-foreground border-border border-b">
            {/* The two frozen columns are covered by the rowSpan above. */}
            {groups.map((group) => (
              <Fragment key={group.date}>
                {FIELD_SUB_COLUMNS.map((label, index) => (
                  <th
                    key={label}
                    scope="col"
                    className={cn(
                      headCell,
                      "font-medium whitespace-nowrap",
                      index === 0 ? "text-right" : "text-left",
                      index === 0 && "border-border border-l",
                      index === 0 && group.isToday && "border-primary border-l-2",
                      group.isToday && "text-primary",
                    )}
                  >
                    {label}
                  </th>
                ))}
              </Fragment>
            ))}
          </tr>
        </thead>

        <tbody>
          {model.reps.length === 0 ? (
            <tr>
              <td
                colSpan={columnCount}
                className="text-muted-foreground px-3 py-8 text-center text-sm"
              >
                No representatives in scope for these filters.
              </td>
            </tr>
          ) : (
            model.reps.map((rep) => (
              <tr
                key={rep.repId}
                className="group border-border hover:bg-accent/40 border-b transition-colors last:border-0"
              >
                <th scope="row" className="bg-card group-hover:bg-accent/40 p-0">
                  <span
                    className={cn(
                      "block truncate font-medium",
                      NAME_W,
                      cell,
                    )}
                    title={rep.repName}
                  >
                    {rep.repName}
                  </span>
                </th>
                <td className="border-border bg-card group-hover:bg-accent/40 border-l p-0">
                  <span
                    className={cn(
                      "block text-right font-semibold tabular-nums",
                      TOTAL_W,
                      cell,
                    )}
                  >
                    <Count
                      value={rep.total}
                      label={`${rep.total} visits by ${rep.repName} over the whole range — open the list`}
                      onOpen={
                        onOpen &&
                        (() =>
                          onOpen({
                            title: `${rep.repName} · ${model.dates.length} day${model.dates.length === 1 ? "" : "s"}`,
                            rep: rep.repId,
                            from: model.dates[0],
                            to: model.dates[model.dates.length - 1],
                            expected: rep.total,
                            // One rep, so the row's name would be the heading
                            // repeated on every line.
                            multiRep: false,
                          }))
                      }
                    />
                  </span>
                </td>

                {groups.map((group) => {
                  const view = describeCell(rep.cells[group.date]);
                  const tint = group.isToday && "bg-primary/5";
                  const edge = group.isToday
                    ? "border-primary border-l-2"
                    : "border-border border-l";

                  return (
                    <Fragment key={`${rep.repId}-${group.date}`}>
                      <td
                        className={cn(
                          cell,
                          edge,
                          tint,
                          "text-right tabular-nums",
                        )}
                      >
                        <Count
                          value={view.meetings}
                          label={`${view.meetings} visits by ${rep.repName} on ${group.label} — open the list`}
                          onOpen={
                            onOpen &&
                            (() =>
                              onOpen({
                                title: `${rep.repName} · ${group.label}`,
                                rep: rep.repId,
                                // One day at both ends — the cell IS a day.
                                from: group.date,
                                to: group.date,
                                expected: view.meetings,
                                multiRep: false,
                              }))
                          }
                        />
                      </td>

                      {view.context ? (
                        /*
                          ⚠ THE CELL THAT STOPS A ZERO READING AS AN ABSENCE.
                          "Missing meeting activity must not be read as
                          absence" — so on a day with no meetings whose
                          recorded status is In-Office or On-Leave, the two
                          dashes are replaced by the status. One cell spanning
                          both time columns, because the statement is about the
                          day rather than about an arrival or a departure.
                        */
                        <td
                          colSpan={2}
                          className={cn(
                            cell,
                            tint,
                            "text-muted-foreground text-xs whitespace-nowrap",
                          )}
                        >
                          {view.context}
                        </td>
                      ) : (
                        <>
                          <td
                            className={cn(
                              cell,
                              tint,
                              "text-xs whitespace-nowrap tabular-nums",
                            )}
                          >
                            {view.firstCheckin}
                          </td>
                          <td
                            className={cn(
                              cell,
                              tint,
                              "text-xs whitespace-nowrap tabular-nums",
                            )}
                          >
                            {view.lastCheckout}
                            {/*
                              ADDITIVE, never a replacement: a rep can finish
                              two visits and still be inside a third, so this
                              sits beside the departure rather than over it.
                            */}
                            {view.pendingCheckout && (
                              <span className="text-warning-subtle-foreground mt-0.5 block text-[10px] font-medium">
                                • pending check-out
                              </span>
                            )}
                          </td>
                        </>
                      )}
                    </Fragment>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>

        {/*
          THE TOTAL ROW, IN A <tfoot> AND NOT IN <tbody> — structural rather
          than decorative. A total is not one of the rows it sums, and <tfoot>
          is the element that says so to a screen reader, to a print
          stylesheet and to anybody reading the markup. The same reasoning
          `ActivityGridTable` gives for its own.

          `bg-secondary` SOLID on both frozen cells, not a tint: they are
          sticky, so a translucent background would let a stray count from the
          middle of the table render underneath the word "Total".
        */}
        <tfoot>
          <tr className="border-border bg-secondary border-t-2 font-semibold">
            <th scope="row" className="bg-secondary p-0 text-left">
              <span className={cn("block whitespace-nowrap", NAME_W, cell)}>
                All reps
              </span>
            </th>
            <td className="border-border bg-secondary border-l p-0">
              <span className={cn("block text-right tabular-nums", TOTAL_W, cell)}>
                {/*
                  ⚠ A TOTAL OPENS A MULTI-REP PANEL — `rep: null`, which the
                  RPC reads as "every rep in scope under the report's own
                  campus and team-lead filters", not as "no rep filter". That
                  is what makes the panel's row count equal this figure.
                */}
                <Count
                  value={model.grandTotal}
                  label={`${model.grandTotal} visits by all reps over the whole range — open the list`}
                  onOpen={
                    onOpen &&
                    (() =>
                      onOpen({
                        title: `All reps · ${model.dates.length} day${model.dates.length === 1 ? "" : "s"}`,
                        rep: null,
                        from: model.dates[0],
                        to: model.dates[model.dates.length - 1],
                        expected: model.grandTotal,
                        multiRep: true,
                      }))
                  }
                />
              </span>
            </td>

            {groups.map((group) => (
              <Fragment key={`total-${group.date}`}>
                <td
                  className={cn(
                    cell,
                    group.isToday
                      ? "border-primary border-l-2"
                      : "border-border border-l",
                    "text-right tabular-nums",
                  )}
                >
                  <Count
                    value={group.total}
                    label={`${group.total} visits by all reps on ${group.label} — open the list`}
                    onOpen={
                      onOpen &&
                      (() =>
                        onOpen({
                          title: `All reps · ${group.label}`,
                          rep: null,
                          from: group.date,
                          to: group.date,
                          expected: group.total,
                          multiRep: true,
                        }))
                    }
                  />
                </td>
                {/*
                  The two time sub-columns have no total to show: the earliest
                  check-in ACROSS REPS is not a fact about the team, it is one
                  rep's morning. A dash says there is nothing to add up rather
                  than inventing a figure.
                */}
                <td className={cn(cell, "text-muted-foreground text-xs")}>
                  {DASH}
                </td>
                <td className={cn(cell, "text-muted-foreground text-xs")}>
                  {DASH}
                </td>
              </Fragment>
            ))}
          </tr>
        </tfoot>
      </table>
    </TableFrame>
  );
}
