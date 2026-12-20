"use client";

import { Fragment } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { COUNT_LINK_CLASS, COUNT_ZERO_CLASS } from "@/components/ui/count-link";
import { cn } from "@/lib/utils";
import {
  leadsReportGroups,
  type LeadsReportV2Counts,
  type LeadsReportV2Model,
} from "@/lib/leads-report-v2";
import type { LeadDrillScope } from "@/lib/leads-drilldown";

/**
 * The grand total, at the foot of the report.
 *
 * ⚠ IT PRINTS TWO ROWS BECAUSE THERE ARE GENUINELY TWO ANSWERS, AND THIS IS THE
 * PARAGRAPH TO READ BEFORE SIMPLIFYING IT TO ONE.
 *
 * A lead whose SOURCE is worked by two reps is in BOTH reps' cards — that is
 * what the mapping means, and it is why each rep's own subtotal is exact. So:
 *
 *   ALL LEADS (DISTINCT) is `count(distinct l.id)`, from
 *   `leads_report_summary()`. It is the number of leads that exist in scope,
 *   and it is the figure a client reads first.
 *
 *   SUM OF REP CARDS adds the cards up. It is larger, by one extra count per
 *   extra rep on a shared source, and it is the number a reader who works down
 *   the page with a calculator will arrive at.
 *
 * Printing only the first makes the page look wrong to anyone who checks it;
 * printing only the second overstates how many leads there are. Printing both
 * in ONE row would be worse than either — two arithmetics under one label. So
 * they are two labelled rows with the note between them, and
 * `summary.multiRepLeads` says how many leads account for the gap.
 *
 * ⚠ THE DISTINCT ROW HAS NO DYNAMIC FIGURES, AND THE DASHES ARE HONEST.
 * `leads_report_summary()` returns distinct-lead counts for the fixed columns
 * and nothing per counsellor status or form-initiation value — there is no such
 * figure to print. A dash says "not available here" where a number copied from
 * the sum row would be a double count wearing a distinct count's label, in the
 * one row whose whole purpose is being the un-double-counted one.
 *
 * ⚠ AND ONLY THE DISTINCT ROW IS A DOOR. `lead_rows()` selects from `leads`
 * once per lead, so a drill-down with `rep: null` returns exactly the distinct
 * set and its `total_count` equals this row's figure. The SUM row has no query
 * behind it that could produce its number, so it is plain text — the same rule
 * that keeps a zero from being a link, applied to a figure that is a sum of
 * answers rather than an answer.
 *
 * ⚠ A SEPARATE CARD RATHER THAN A ROW IN THE LAST REP's TABLE, which is the
 * thing that looks like a tidier implementation and is not: each rep is their
 * own `<table>`, so "one more row" would land inside whichever rep happens to
 * sort last and read as part of their figures. A card of its own cannot be
 * mistaken for anybody's. The old report made the same choice for the same
 * reason.
 */

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";
const DASH = "—";

const figure = (value: number) => value.toLocaleString("en-IN");

const SOURCE_W = "w-[var(--tf-col-1-w)]";
const TOTAL_W = "w-[var(--tf-col-2-w)]";

export function LeadsReportTotals({
  model,
  onOpen,
  repFiltered = false,
}: {
  model: LeadsReportV2Model;
  /** Open the drill-down. Null disables every count. */
  onOpen?: ((scope: LeadDrillScope) => void) | null;
  /**
   * Whether a rep or team-lead filter is narrowing which cards are on screen.
   *
   * ⚠ IT SUPPRESSES THE COUNT IN THE NOTE, AND THAT IS A CORRECTNESS FIX RATHER
   * THAN A TIDY-UP. `multi_rep_leads` counts how many in-scope leads sit on a
   * source worked by more than one SUPERVISED rep. A rep filter narrows the
   * report through `p_sources` and by dropping rows — it does not narrow that
   * count, because the other reps are still supervised and still on the source.
   * So under a rep filter the figure counts reps whose cards are not on screen,
   * and printing it would explain a gap the reader cannot see. The GAP itself
   * is always true, so that is what the note falls back to.
   */
  repFiltered?: boolean;
}) {
  const groups = leadsReportGroups(model);
  const { summary, cardSum } = model;
  /*
   * ⚠ THE NOTE BRANCHES ON THE GAP THAT IS ACTUALLY ON SCREEN, never on
   * `multiRepLeads` alone. The two agree exactly when no rep filter is applied;
   * under one they do not, and a note claiming a discrepancy a reader cannot
   * see is worse than no note. See `repFiltered`.
   */
  const gap = cardSum.total - summary.totalLeads;
  // Normalised once: the prop is optional so pass 2 can omit it, and `Count`
  // takes `null` rather than `undefined` so a missing handler and a column with
  // no bucket are the same state at the cell.
  const open = onOpen ?? null;

  /*
   * The distinct row's fixed figures, in the shape the column accessors read.
   *
   * ⚠ A `LeadsReportV2Counts` WITH EMPTY MAPS, which is what makes every dynamic
   * accessor return 0 — and 0 is precisely what must NOT be printed here, so the
   * row below dashes them by asking the column whether it is dynamic rather than
   * by looking at its value. A zero and "no such figure" are different claims,
   * and this report has already been bitten once by a zero that meant the
   * second thing (0082's Verified count, corrected in 0098).
   */
  const distinct: LeadsReportV2Counts = {
    total: summary.totalLeads,
    approved: summary.approved,
    pending: summary.pending,
    other: summary.other,
    mobileVerified: summary.mobileVerified,
    emailVerified: summary.emailVerified,
    bothVerified: summary.bothVerified,
    notVerified: summary.notVerified,
    verificationNotSet: summary.verificationNotSet,
    totalVerified: summary.totalVerified,
    counsellorStatuses: {},
    formInitiations: {},
  };

  return (
    <Card className="border-primary/30 bg-primary/5 mt-6" data-print-block>
      <CardContent className="p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
          <p className="text-[15px] font-semibold tracking-tight">
            All representatives — grand total
          </p>
          <p className="text-muted-foreground text-xs tabular-nums">
            {figure(summary.totalLeads)}{" "}
            {summary.totalLeads === 1 ? "lead" : "leads"} · {summary.reps}{" "}
            {summary.reps === 1 ? "rep" : "reps"} · {summary.sources}{" "}
            {summary.sources === 1 ? "source" : "sources"}
          </p>
        </div>

        <TableFrame tone="card" stickyFirstColumn stickySecondColumn framed={false}>
          <table className="w-max min-w-full border-collapse text-left text-sm">
            <caption className="sr-only">
              The whole report summed: distinct leads, and the sum of the
              per-representative cards
            </caption>

            {/*
              The same two-row header the rep tables carry, repeated rather than
              omitted: this card can land on a sheet of its own, and a row of
              twenty bare numbers with no headings above them is unreadable on
              paper. `sr-only` would be wrong for the same reason — the printout
              IS the screen.
            */}
            <thead>
              <tr className="table-head-row-1 text-muted-foreground border-border border-b">
                <th
                  scope="col"
                  rowSpan={2}
                  className="p-0 font-semibold tracking-wide uppercase"
                >
                  <span className={cn("block", SOURCE_W, headCell)}>
                    Across all sources
                  </span>
                </th>
                <th
                  scope="col"
                  rowSpan={2}
                  className="border-border bg-card border-l p-0 font-semibold tracking-wide uppercase"
                >
                  <span className={cn("block text-right", TOTAL_W, headCell)}>
                    Total
                  </span>
                </th>
                {groups.map((group) => (
                  <th
                    key={group.key}
                    scope="col"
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
              {/* ROW 1 — the headline. Distinct leads, and a door. */}
              <tr className="border-border border-t text-base font-semibold">
                <th scope="row" className="bg-card p-0 text-left">
                  <span className={cn("block whitespace-nowrap", SOURCE_W, cell)}>
                    All leads
                  </span>
                </th>
                <td className="border-border bg-card border-l p-0">
                  <span
                    className={cn("block text-right tabular-nums", TOTAL_W, cell)}
                  >
                    <Count
                      value={summary.totalLeads}
                      label={`${summary.totalLeads} leads across every rep and source — open the list`}
                      onOpen={
                        open &&
                        (() =>
                          open({
                            title: "All representatives · all sources",
                            // ⚠ NULL IS "EVERY REP IN SCOPE", not "no filter".
                            rep: null,
                            source: null,
                            field: null,
                            value: null,
                            valueNull: false,
                            expected: summary.totalLeads,
                          }))
                      }
                    />
                  </span>
                </td>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    {group.columns.map((column, index) => {
                      // Dynamic bands have no distinct figure — see the header.
                      const dashed = column.dynamic !== undefined;
                      const value = column.value(distinct);
                      return (
                        <td
                          key={column.key}
                          className={cn(
                            cell,
                            "text-right tabular-nums",
                            index === 0 && "border-border border-l",
                          )}
                        >
                          {dashed ? (
                            <span className="text-muted-foreground">{DASH}</span>
                          ) : (
                            <Count
                              value={value}
                              label={`${value} ${column.label} leads across every rep and source — open the list`}
                              onOpen={
                                open && column.field !== null
                                  ? () =>
                                      open({
                                        title: `All representatives · ${column.label}`,
                                        rep: null,
                                        source: null,
                                        field: column.field,
                                        value: null,
                                        valueNull: false,
                                        expected: value,
                                      })
                                  : null
                              }
                            />
                          )}
                        </td>
                      );
                    })}
                  </Fragment>
                ))}
              </tr>

              {/*
                ROW 2 — the sum of the cards. Every column, no doors.

                Rendered second and in muted weight so the distinct row above is
                read as the answer and this one as the reconciliation. It exists
                because a reader WILL add the cards up, and a page that does not
                acknowledge their number looks wrong rather than explained.
              */}
              <tr className="border-border text-muted-foreground border-t">
                <th scope="row" className="bg-card p-0 text-left">
                  <span className={cn("block whitespace-nowrap", SOURCE_W, cell)}>
                    Sum of rep cards
                  </span>
                </th>
                <td className="border-border bg-card border-l p-0">
                  <span
                    className={cn("block text-right tabular-nums", TOTAL_W, cell)}
                  >
                    {figure(cardSum.total)}
                  </span>
                </td>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    {group.columns.map((column, index) => (
                      <td
                        key={column.key}
                        className={cn(
                          cell,
                          "text-right tabular-nums",
                          index === 0 && "border-border border-l",
                        )}
                      >
                        {figure(column.value(cardSum))}
                      </td>
                    ))}
                  </Fragment>
                ))}
              </tr>
            </tbody>
          </table>
        </TableFrame>

        {/*
          ⚠ THE NOTE IS NOT OPTIONAL AND IS NOT `no-print`. Two different totals
          on one card with no explanation is the single most alarming thing a
          client can find on a report, and on paper it is the only place the
          explanation could live.

          It is rendered even when the two agree — `multiRepLeads` is then 0 and
          the sentence says the two figures match, which is information too: it
          tells a reader checking the arithmetic that nothing is shared, rather
          than leaving them to wonder whether the note failed to render.
        */}
        <p className="text-muted-foreground px-4 py-3 text-xs">
          {gap > 0 && !repFiltered && summary.multiRepLeads > 0 ? (
            <>
              <strong className="text-foreground font-medium">
                {figure(summary.multiRepLeads)}
              </strong>{" "}
              {summary.multiRepLeads === 1 ? "lead is" : "leads are"} counted
              under more than one representative, because their source is worked
              by more than one of them. That is why{" "}
              <strong className="text-foreground font-medium">All leads</strong>{" "}
              ({figure(summary.totalLeads)}) is smaller than{" "}
              <strong className="text-foreground font-medium">
                Sum of rep cards
              </strong>{" "}
              ({figure(cardSum.total)}). Each figure is correct for its own
              question: how many leads there are, and how many each
              representative is working.
            </>
          ) : gap > 0 ? (
            /*
              The filtered case. The gap is real and visible; the COUNT behind
              it is not something this payload can give under a rep filter, so
              the sentence states what is certainly true and no more.
            */
            <>
              <strong className="text-foreground font-medium">All leads</strong>{" "}
              ({figure(summary.totalLeads)}) is smaller than{" "}
              <strong className="text-foreground font-medium">
                Sum of rep cards
              </strong>{" "}
              ({figure(cardSum.total)}) because some leads&rsquo; sources are
              worked by more than one of the representatives shown. Each figure
              is correct for its own question.
            </>
          ) : (
            <>
              No lead is counted under more than one representative shown here,
              so <strong className="text-foreground font-medium">All leads</strong>{" "}
              and <strong className="text-foreground font-medium">Sum of
              rep cards</strong> agree at {figure(summary.totalLeads)}.
            </>
          )}{" "}
          Counsellor Status and Form Initiated have no distinct-lead figure, so
          they are shown only as the sum of the cards.
        </p>
      </CardContent>
    </Card>
  );
}

/** The same count-or-plain-text rule the rep tables use. */
function Count({
  value,
  label,
  onOpen,
}: {
  value: number;
  label: string;
  onOpen: (() => void) | null;
}) {
  if (value === 0 || !onOpen) {
    return <span className={COUNT_ZERO_CLASS}>{figure(value)}</span>;
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={cn(COUNT_LINK_CLASS, "cursor-pointer")}
    >
      {figure(value)}
    </button>
  );
}
