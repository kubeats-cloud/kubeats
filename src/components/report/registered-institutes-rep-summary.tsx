"use client";

import { TableFrame } from "@/components/ui/table-frame";
import { COUNT_LINK_CLASS, COUNT_ZERO_CLASS } from "@/components/ui/count-link";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  NOT_PROVIDED,
  UNASSIGNED_LABEL,
  figure,
  type RegisteredInstitutesDrillScope,
  type RepSummaryRow,
} from "@/lib/registered-institutes";
import { TYPE_LABELS } from "@/lib/validation/institute";

/**
 * The Representative-Wise Summary — the client's section 5.
 *
 * ⚠ EVERY COUNT IS A DOOR, AND A ZERO IS NOT. A zero has nothing behind it, so
 * it renders as muted text with no tab stop: the count and the panel it opens
 * must agree, and for zero the only honest panel is none. That is `CountLink`'s
 * rule, stated in its own header; this table reuses the CLASS rather than the
 * component because these open STATE, not a URL.
 *
 * ⚠ A BUTTON, NOT A LINK, AND NOT A ROUTE. Closing the panel must leave the
 * report's filters, its column choices, its page and both scroll positions
 * exactly as they were, so the drill-down is React state owned above. An
 * `<a href>` here would navigate, rebuild a twenty-four-column grid server-side
 * and drop the reader at the top of it. `LeadsReportTable` records the same
 * decision.
 *
 * ⚠ THE UNASSIGNED ROW IS A ROW OF THIS TABLE, LAST, AND BADGED. The client asks
 * for it "shown separately", which is not the same as shown elsewhere: it has to
 * be IN the Grand Total or the total would disagree with the Total Registered
 * card by exactly its size, and it has to be distinguishable or a reader would
 * take it for a representative called nothing. Migration 0102 orders it last by
 * giving it a null label and sorting `label nulls last`.
 *
 * ⚠ AND ITS CELLS OPEN ON A FLAG, NOT ON A NULL REP ID. A null `rep` means
 * "every representative in scope" — which is what the Grand Total row's cells
 * mean — so the Unassigned row needs `unassigned: true`. Sending null for both
 * would make a grand-total click and an unassigned click the same request, and
 * the panel would list every institute under the heading "Unassigned".
 * `RegisteredInstitutesDrillScope` carries both halves and this is the only
 * component that builds one.
 *
 * ⚠ THE GRAND TOTAL IS IN A `<tfoot>` AND NOT IN `<tbody>` — structural rather
 * than decorative. A total is not one of the rows it sums, and `<tfoot>` is the
 * element that says so to a screen reader, to a print stylesheet and to anybody
 * reading the markup.
 *
 * ⚠ CAMPUS HERE IS THE REPRESENTATIVE'S OWN, NOT THE INSTITUTE'S. Migration 0062
 * lets an admin reassign an institute to a rep on any campus and says in terms
 * that it never moves `institutes.campus_id` — so after a cross-campus
 * reassignment the institute stays on its own campus while its owner sits on
 * another. Both facts are true and both are reported: the main table's Campus
 * column is the INSTITUTE's and this one is the REP's. The note under the table
 * says so on screen, because a reader comparing the two columns would otherwise
 * find a disagreement and no explanation.
 */

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";
const REP_W = "w-[var(--tf-col-1-w)]";

/**
 * A figure: a door when it is non-zero, muted text when it is not.
 *
 * ONE DEFINITION FOR EVERY SITE — a type cell, a row total, the Unassigned row
 * and the Grand Total — so the zero rule and the affordance cannot differ
 * between them. `aria-label` is required rather than optional for the reason
 * `CountLink` gives: the visible text is a bare numeral, and "3" tells a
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

/** The four clickable columns, so the body and the footer cannot drift. */
const TYPE_COLUMNS = [
  { key: "school" as const, label: TYPE_LABELS.school, pick: (row: Counts) => row.schools },
  { key: "coaching" as const, label: TYPE_LABELS.coaching, pick: (row: Counts) => row.coaching },
  { key: "consultant" as const, label: TYPE_LABELS.consultant, pick: (row: Counts) => row.consultants },
] as const;

interface Counts {
  schools: number;
  coaching: number;
  consultants: number;
  total: number;
}

export function RegisteredInstitutesRepSummary({
  reps,
  grandTotal,
  onOpen,
}: {
  reps: readonly RepSummaryRow[];
  grandTotal: Counts;
  /**
   * Open the drill-down for what was clicked.
   *
   * Null disables every count, which is what a print-only or read-only view
   * would pass — the table stays correct and simply offers no doors. An admin's
   * and a team lead's are identical here; migration 0102 is what narrows the
   * rows behind the click, and this component does not know the caller's role.
   */
  onOpen: ((scope: RegisteredInstitutesDrillScope) => void) | null;
}) {
  return (
    <TableFrame tone="secondary" stickyFirstColumn framed={false} className="bg-card">
      <table className="w-max min-w-full border-collapse text-left">
        <caption className="sr-only">
          Registered institutes per representative, by institute type, with an
          Unassigned row and a Grand Total
        </caption>

        <thead>
          <tr className="table-head-row-1 text-muted-foreground border-border border-b">
            <th scope="col" className="p-0 font-semibold tracking-wide uppercase">
              <span className={cn("block", REP_W, headCell)}>Representative</span>
            </th>
            <th
              scope="col"
              className={cn(
                headCell,
                "border-border border-l font-semibold tracking-wide uppercase",
              )}
            >
              Campus
            </th>
            {TYPE_COLUMNS.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn(
                  headCell,
                  "border-border border-l text-right font-semibold tracking-wide whitespace-nowrap uppercase",
                )}
              >
                {column.label}
              </th>
            ))}
            <th
              scope="col"
              className={cn(
                headCell,
                "border-border border-l text-right font-semibold tracking-wide whitespace-nowrap uppercase",
              )}
            >
              Total Institutes
            </th>
          </tr>
        </thead>

        <tbody>
          {reps.length === 0 ? (
            <tr>
              <td
                colSpan={TYPE_COLUMNS.length + 3}
                className="text-muted-foreground px-3 py-8 text-center text-sm"
              >
                No representative has a registered institute under these filters.
              </td>
            </tr>
          ) : (
            reps.map((row) => (
              <tr
                key={row.repId ?? "__unassigned"}
                className="group border-border hover:bg-accent/40 border-b transition-colors last:border-0"
              >
                <th
                  scope="row"
                  className="bg-card group-hover:bg-accent/40 p-0 text-left font-medium"
                >
                  <span
                    className={cn("block truncate", REP_W, cell)}
                    title={row.name}
                  >
                    {row.unassigned ? (
                      <Badge variant="warning">{UNASSIGNED_LABEL}</Badge>
                    ) : (
                      row.name
                    )}
                  </span>
                </th>
                <td
                  className={cn(
                    cell,
                    "border-border border-l",
                    !row.campus && "text-muted-foreground italic",
                  )}
                >
                  {row.campus ?? NOT_PROVIDED}
                </td>

                {TYPE_COLUMNS.map((column) => {
                  const value = column.pick(row);
                  return (
                    <td
                      key={column.key}
                      className={cn(
                        cell,
                        "border-border border-l text-right tabular-nums",
                      )}
                    >
                      <Count
                        value={value}
                        label={`${value} ${column.label} institutes for ${row.name} — open the list`}
                        onOpen={
                          onOpen &&
                          (() =>
                            onOpen({
                              title: `${row.name} · ${column.label}`,
                              rep: row.repId,
                              unassigned: row.unassigned,
                              type: column.key,
                              expected: value,
                            }))
                        }
                      />
                    </td>
                  );
                })}

                <td
                  className={cn(
                    cell,
                    "border-border border-l text-right font-semibold tabular-nums",
                  )}
                >
                  {/* The whole row: every type, no narrowing. */}
                  <Count
                    value={row.total}
                    label={`${row.total} institutes for ${row.name} — open the list`}
                    onOpen={
                      onOpen &&
                      (() =>
                        onOpen({
                          title: row.name,
                          rep: row.repId,
                          unassigned: row.unassigned,
                          type: null,
                          expected: row.total,
                        }))
                    }
                  />
                </td>
              </tr>
            ))
          )}
        </tbody>

        {/*
          `bg-secondary` SOLID on the frozen cell, not a tint: it is sticky, so a
          translucent background would let a stray count from the middle of the
          table render underneath the words "Grand Total".
        */}
        <tfoot>
          <tr className="border-border bg-secondary border-t-2 font-semibold">
            <th scope="row" className="bg-secondary p-0 text-left">
              <span className={cn("block whitespace-nowrap", REP_W, cell)}>
                Grand Total
              </span>
            </th>
            <td className={cn(cell, "border-border border-l")} />

            {TYPE_COLUMNS.map((column) => {
              const value = column.pick(grandTotal);
              return (
                <td
                  key={column.key}
                  className={cn(
                    cell,
                    "border-border border-l text-right tabular-nums",
                  )}
                >
                  {/*
                    ⚠ `rep: null` AND `unassigned: false`, WHICH THE RPC READS AS
                    "EVERY INSTITUTE IN SCOPE". That is what makes the panel's row
                    count equal this figure — including the unowned ones, which
                    are in this sum because they are in the Total Registered
                    card. Passing `unassigned: true` here would list only those.
                  */}
                  <Count
                    value={value}
                    label={`${value} ${column.label} institutes in total — open the list`}
                    onOpen={
                      onOpen &&
                      (() =>
                        onOpen({
                          title: `All representatives · ${column.label}`,
                          rep: null,
                          unassigned: false,
                          type: column.key,
                          expected: value,
                        }))
                    }
                  />
                </td>
              );
            })}

            <td
              className={cn(
                cell,
                "border-border border-l text-right tabular-nums",
              )}
            >
              <Count
                value={grandTotal.total}
                label={`${grandTotal.total} registered institutes in total — open the list`}
                onOpen={
                  onOpen &&
                  (() =>
                    onOpen({
                      title: "All registered institutes",
                      rep: null,
                      unassigned: false,
                      type: null,
                      expected: grandTotal.total,
                    }))
                }
              />
            </td>
          </tr>
        </tfoot>
      </table>
    </TableFrame>
  );
}
