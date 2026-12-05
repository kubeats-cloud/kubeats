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
 * ⚠ WHAT IT ADDS IS THE SECOND FROZEN COLUMN. `stickyFirstColumn` pins Rep
 * Name; Total Meetings has to be pinned by hand because the frame knows about
 * one column, not two. That is what `NAME_W` and `STICKY_TOTAL` below are for,
 * and they are a PAIR: the name cell carries NO padding of its own and an
 * inner span of exactly `NAME_W` instead, so the cell is that width whatever
 * the rep is called — and `STICKY_TOTAL`'s matching `left-` offset therefore
 * lands flush against it rather than one character-width out. Put the padding
 * back on the cell, or change one of the two without the other, and the
 * columns overlap on every long name.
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
 * The frozen name column's exact width. See the header.
 *
 * ⚠ NARROWER ON A PHONE, AND `STICKY_TOTAL` HAS TO MOVE WITH IT. At 10rem the
 * two frozen columns ate 256px of a 390px viewport and left room for barely
 * one sub-column, which makes a date group unreadable. 7rem + 4rem leaves
 * about 214px to scroll through instead. The `md:` variants restore the roomy
 * desktop widths.
 */
const NAME_W = "w-28 md:w-40";
/** Total Meetings' own width, and where the frozen pair ends. */
const TOTAL_W = "w-16 md:w-24";
/** Exactly `NAME_W`, as a left offset. Change one and you must change both. */
const STICKY_TOTAL = "sticky left-28 md:left-40";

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
}) {
  const groups = buildColumnGroups(model, today);
  const columnCount = 2 + groups.length * FIELD_SUB_COLUMNS.length;

  return (
    <TableFrame tone="secondary" stickyFirstColumn className="bg-card">
      <table className="w-max min-w-full border-collapse text-left">
        <caption className="sr-only">{caption}</caption>

        <thead>
          <tr className="table-head-row-1 text-muted-foreground border-border border-b">
            {/*
              rowSpan 2, so the two frozen columns span both header rows and
              read as one heading rather than a heading over a blank cell. The
              frame's own rule gives this first one `left: 0` and the corner
              z-index; the next one is pinned here.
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
              className={cn(
                STICKY_TOTAL,
                "border-border bg-secondary z-[18] border-l p-0 font-semibold tracking-wide uppercase",
              )}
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
                <td
                  className={cn(
                    STICKY_TOTAL,
                    "border-border bg-card group-hover:bg-accent/40 z-10 border-l p-0",
                  )}
                >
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
            <td
              className={cn(
                STICKY_TOTAL,
                "border-border bg-secondary z-10 border-l p-0",
              )}
            >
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
