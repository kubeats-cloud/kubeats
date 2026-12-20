"use client";

import { Fragment } from "react";
import { TableFrame } from "@/components/ui/table-frame";
import { COUNT_LINK_CLASS, COUNT_ZERO_CLASS } from "@/components/ui/count-link";
import { cn } from "@/lib/utils";
import {
  leadsReportColumnCount,
  type LeadsReportColumn,
  type LeadsReportColumnGroup,
  type LeadsReportV2Counts,
  type LeadsReportV2Rep,
} from "@/lib/leads-report-v2";
import type { LeadDrillScope } from "@/lib/leads-drilldown";

/**
 * One rep's sources, as a grouped grid.
 *
 * ⚠ IT REUSES `TableFrame`'s GROUPED-HEADER SYSTEM RATHER THAN HAND-ROLLING
 * STICKY CLASSES, which is the whole reason this component is as short as it
 * is. The `.table-frame` rules in globals.css already pin a two-row header
 * (`table-head-row-1` / `table-head-row-2`), hold row 2's offset at row 1's
 * exact height rather than a guess, give every header cell an OPAQUE background
 * — a translucent one lets scrolled rows show through, which the Rep Activity
 * grid learned the hard way — and order the four layers through
 * `--tf-corner-z` > `--tf-head-row-1-z` > `--tf-head-row-2-z` > `--tf-col-z`.
 * Re-deriving any of that here would be a second, drifting copy.
 *
 * ⚠ BOTH FROZEN COLUMNS ARE THE FRAME's. `stickyFirstColumn` freezes Source —
 * header corner, body and footer — and `stickySecondColumn` freezes Total
 * beside it. Neither is pinned here, and the frozen cells carry NO padding of
 * their own: an inner span of exactly `--tf-col-1-w` / `--tf-col-2-w` instead,
 * because the frame derives the second column's `left` from the first's WIDTH.
 * Put padding back on either cell and the two columns overlap. That recipe and
 * the reason for it are `FieldActivityTable`'s, which is the other table in the
 * app wide enough to need both.
 *
 * ⚠ EVERY COUNT IS A DOOR, AND A ZERO IS NOT. A zero has nothing behind it, so
 * it renders as muted text with no tab stop: the count and the panel it opens
 * must agree, and for zero the only honest panel is none. That is `CountLink`'s
 * rule, stated in its own header; this table reuses the CLASS rather than the
 * component because these open STATE, not a URL.
 *
 * ⚠ AND "Total verified" IS NOT A DOOR EITHER, which is the one exception and
 * not an oversight. It is DERIVED — mobile + email + both — and `lead_rows()`
 * has no bucket selecting the three together, so there is no predicate for a
 * panel to run and no honest list to show. `LeadsReportColumn.field` carries
 * the null that says so; the three columns beside it are each a door.
 *
 * ⚠ A BUTTON, NOT A LINK, AND NOT A ROUTE. Closing the panel must leave the
 * report's filters and scroll position untouched, so the drill-down is React
 * state owned above. An `<a href>` here would navigate, rebuild a 25-column
 * grid server-side and drop the reader at the top of it.
 *
 * NO LEAD NAME, EMAIL OR MOBILE APPEARS HERE AND NONE IS IN THE PAYLOAD.
 * `leads_report_v2()` returns identifiers, integers and count maps; the
 * question cannot arise. The drill-down is the only place a lead row exists.
 */

/**
 * The frozen columns' widths, read from the frame rather than restated.
 *
 * ⚠ THE SAME VARIABLES THE FRAME OFFSETS THE SECOND COLUMN BY.
 * `--tf-col-2-left` is defined as `--tf-col-1-w` in globals.css, so this span's
 * width and that column's `left` are one number with one definition. The
 * responsive step lives there too.
 */
const SOURCE_W = "w-[var(--tf-col-1-w)]";
const TOTAL_W = "w-[var(--tf-col-2-w)]";

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";

/** `en-IN` everywhere a figure is printed, so the grouping never drifts. */
const figure = (value: number) => value.toLocaleString("en-IN");

/**
 * A figure: a door when it is non-zero and openable, muted text when it is not.
 *
 * ONE DEFINITION FOR EVERY SITE — a source cell, a rep's Total, a rep's
 * subtotal and the grand total — so the zero rule and the affordance cannot
 * differ between them. `aria-label` is required rather than optional for the
 * reason `CountLink` gives: the visible text is a bare numeral, and "3" tells a
 * screen-reader user nothing about what they are about to open.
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
    return (
      <span className={cn(COUNT_ZERO_CLASS, className)}>{figure(value)}</span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={cn(COUNT_LINK_CLASS, "cursor-pointer", className)}
    >
      {figure(value)}
    </button>
  );
}

/**
 * What a clicked cell asks for, built in ONE place.
 *
 * ⚠ THE RAW VALUE AND THE NULL FLAG TRAVEL, NEVER THE LABEL. A dynamic column's
 * header may be the relabelled sentinel, and sending "Not set" — or even
 * "(not set)" — as `p_value` would match a counsellor status literally spelled
 * that way and nothing else. `column.dynamic` carries both halves and this
 * function is the only thing that reads them, so there is one place the two
 * could ever be confused.
 */
function scopeFor(
  column: LeadsReportColumn,
  where: { repId: string | null; repName: string; sourceName: string | null },
  expected: number,
): LeadDrillScope {
  const dynamic = column.dynamic;
  return {
    title: [where.repName, where.sourceName ?? "All sources", column.label]
      .filter(Boolean)
      .join(" · "),
    rep: where.repId,
    source: where.sourceName,
    field: column.field,
    value: dynamic?.rawValue ?? null,
    valueNull: dynamic?.isNotSet ?? false,
    expected,
  };
}

export function LeadsReportTable({
  rep,
  groups,
  caption,
  onOpen,
  className,
}: {
  rep: LeadsReportV2Rep;
  /** The grid's bands — THE SAME OBJECT every rep's table is given. */
  groups: readonly LeadsReportColumnGroup[];
  caption: string;
  /**
   * Open the drill-down for what was clicked.
   *
   * Null disables every count, which is what a print-only or read-only view
   * would pass — the table stays correct and simply offers no doors.
   */
  onOpen: ((scope: LeadDrillScope) => void) | null;
  className?: string;
}) {
  const columnCount = leadsReportColumnCount(groups);

  return (
    <TableFrame
      tone="secondary"
      stickyFirstColumn
      stickySecondColumn
      framed={false}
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
              <span className={cn("block", SOURCE_W, headCell)}>Source</span>
            </th>
            <th
              scope="col"
              rowSpan={2}
              className="border-border bg-secondary border-l p-0 font-semibold tracking-wide uppercase"
            >
              <span className={cn("block text-right", TOTAL_W, headCell)}>
                Total
              </span>
            </th>

            {groups.map((group) => (
              <th
                key={group.key}
                scope="col"
                /*
                  ⚠ READ OFF THE BAND, NEVER WRITTEN DOWN. A literal here would
                  be a second opinion about how wide a band is, and the dynamic
                  bands' widths are decided by the DATA — so a hard-coded span
                  would shear the header away from the body the week their
                  report author adds a counsellor status.
                  `leadsReportColumnCount()` is the other half of the same sum
                  and `leads-report-v2.test.ts` checks the two agree.
                */
                colSpan={group.columns.length}
                className={cn(
                  headCell,
                  "border-border border-l text-center font-semibold tracking-wide uppercase",
                )}
              >
                {group.label}
              </th>
            ))}
          </tr>

          <tr className="table-head-row-2 text-muted-foreground border-border border-b">
            {/* The two frozen columns are covered by the rowSpan above. */}
            {groups.map((group) => (
              <Fragment key={group.key}>
                {group.columns.map((column, index) => (
                  <th
                    key={column.key}
                    scope="col"
                    className={cn(
                      headCell,
                      "text-right font-medium whitespace-nowrap",
                      index === 0 && "border-border border-l",
                    )}
                  >
                    {column.label}
                  </th>
                ))}
              </Fragment>
            ))}
          </tr>
        </thead>

        <tbody>
          {rep.sources.length === 0 ? (
            <tr>
              <td
                colSpan={columnCount}
                className="text-muted-foreground px-3 py-8 text-center text-sm"
              >
                No sources mapped to this representative.
              </td>
            </tr>
          ) : (
            rep.sources.map((source) => (
              <tr
                key={source.sourceName}
                className="group border-border hover:bg-accent/40 border-b transition-colors last:border-0"
              >
                <th scope="row" className="bg-card group-hover:bg-accent/40 p-0">
                  <span
                    className={cn("block truncate font-medium", SOURCE_W, cell)}
                    title={source.sourceName}
                  >
                    {source.sourceName}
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
                    {/* The whole cell: every lead of this source, no bucket. */}
                    <Count
                      value={source.total}
                      label={`${source.total} leads from ${source.sourceName} for ${rep.repName} — open the list`}
                      onOpen={
                        onOpen &&
                        (() =>
                          onOpen({
                            title: `${rep.repName} · ${source.sourceName}`,
                            rep: rep.repId,
                            source: source.sourceName,
                            field: null,
                            value: null,
                            valueNull: false,
                            expected: source.total,
                          }))
                      }
                    />
                  </span>
                </td>

                <Cells
                  counts={source}
                  groups={groups}
                  onOpen={onOpen}
                  where={{
                    repId: rep.repId,
                    repName: rep.repName,
                    sourceName: source.sourceName,
                  }}
                  tone
                />
              </tr>
            ))
          )}
        </tbody>

        {/*
          THE REP's SUBTOTAL, IN A <tfoot> AND NOT IN <tbody> — structural
          rather than decorative. A total is not one of the rows it sums, and
          <tfoot> is the element that says so to a screen reader, to a print
          stylesheet and to anybody reading the markup.

          `bg-secondary` SOLID on both frozen cells, not a tint: they are
          sticky, so a translucent background would let a stray count from the
          middle of the table render underneath the word "All sources".
        */}
        <tfoot>
          <tr className="border-border bg-secondary border-t-2 font-semibold">
            <th scope="row" className="bg-secondary p-0 text-left">
              <span className={cn("block whitespace-nowrap", SOURCE_W, cell)}>
                All sources
              </span>
            </th>
            <td className="border-border bg-secondary border-l p-0">
              <span
                className={cn("block text-right tabular-nums", TOTAL_W, cell)}
              >
                {/*
                  ⚠ `source: null`, WHICH THE RPC READS AS "EVERY SOURCE OF THIS
                  REP" AND NOT AS "NO SOURCE FILTER". That is what makes the
                  panel's row count equal this figure: `lead_rows()`' scope CTE
                  admits only the sources the named rep works.
                */}
                <Count
                  value={rep.total}
                  label={`${rep.total} leads across every source for ${rep.repName} — open the list`}
                  onOpen={
                    onOpen &&
                    (() =>
                      onOpen({
                        title: `${rep.repName} · all sources`,
                        rep: rep.repId,
                        source: null,
                        field: null,
                        value: null,
                        valueNull: false,
                        expected: rep.total,
                      }))
                  }
                />
              </span>
            </td>

            <Cells
              counts={rep}
              groups={groups}
              onOpen={onOpen}
              where={{
                repId: rep.repId,
                repName: rep.repName,
                sourceName: null,
              }}
            />
          </tr>
        </tfoot>
      </table>
    </TableFrame>
  );
}

/**
 * Every numeric cell of one row, from the one column list.
 *
 * ⚠ SHARED BY THE BODY AND THE FOOTER SO THE TWO CANNOT DRIFT. A footer that
 * iterated its own copy of the columns is how a subtotal ends up under the
 * wrong heading — the failure `LEADS_REPORT_GROUPS` exists to make impossible,
 * carried one level further down.
 *
 * `tone` is opt-in and the footer does not pass it: see `LEADS_REPORT_GROUPS`
 * for why a bold cell on a tint is left uncoloured.
 */
function Cells({
  counts,
  groups,
  onOpen,
  where,
  tone = false,
}: {
  counts: LeadsReportV2Counts;
  groups: readonly LeadsReportColumnGroup[];
  onOpen: ((scope: LeadDrillScope) => void) | null;
  where: { repId: string | null; repName: string; sourceName: string | null };
  tone?: boolean;
}) {
  return (
    <>
      {groups.map((group) => (
        <Fragment key={group.key}>
          {group.columns.map((column, index) => {
            const value = column.value(counts);
            return (
              <td
                key={column.key}
                className={cn(
                  cell,
                  "text-right tabular-nums",
                  index === 0 && "border-border border-l",
                  tone && column.tone,
                )}
              >
                <Count
                  value={value}
                  label={`${value} ${column.label} leads for ${where.repName}${
                    where.sourceName ? ` from ${where.sourceName}` : ""
                  } — open the list`}
                  onOpen={
                    // A column with no bucket behind it is not a door, whatever
                    // its figure. See the header: "Total verified" is the one.
                    onOpen && column.field !== null
                      ? () => onOpen(scopeFor(column, where, value))
                      : null
                  }
                />
              </td>
            );
          })}
        </Fragment>
      ))}
    </>
  );
}
