import { TableFrame } from "@/components/ui/table-frame";
import {
  conversionLabel,
  GROUPING_LABEL,
  STUDENT_LEAD_METRICS,
  totalOf,
  type StudentLeadGrouping,
  type StudentLeadReportGroup,
} from "@/lib/student-lead-report";
import { cn } from "@/lib/utils";

/**
 * The breakdown, one row per group, with a grand total at the foot.
 *
 * ⚠ ONE COLUMN LIST, THREE PLACES THAT MUST AGREE, AND THAT IS WHY
 * `STUDENT_LEAD_METRICS` EXISTS. The numbers are rendered three times on this
 * table alone — the `<thead>`, a `<tbody>` row per group and the `<tfoot>`
 * total — plus the cards above it and the .xlsx beside it. Written out by hand
 * that is five copies of one list, and the failure is not a crash: it is a
 * header that says "Interested" over a column of Confirmed figures, on a PDF a
 * client reads and nobody re-checks. `/leads/report`'s own header makes this
 * argument at length for its four.
 *
 * ⚠ `tone` IS FOR THE CARDS ONLY and this table ignores it — the same call
 * that page makes: the total row is already `font-semibold` on a filled
 * background, "and colouring a bold cell on a tint is where the semantic
 * palette stops being legible".
 *
 * A SERVER COMPONENT. There is no state, no interaction and nothing to
 * remember — the grouping and the filters are the URL's — so it costs the
 * bundle nothing.
 */

const headCell = "px-3 py-2.5 text-right font-medium whitespace-nowrap";
const firstHead = "px-3 py-2.5 text-left font-medium whitespace-nowrap";
const cell = "px-3 py-2.5 text-right tabular-nums whitespace-nowrap";
const firstCell = "px-3 py-2.5 text-left whitespace-nowrap";

export function StudentLeadReportTable({
  groups,
  grouping,
}: {
  groups: readonly StudentLeadReportGroup[];
  grouping: StudentLeadGrouping;
}) {
  const total = totalOf(groups);

  return (
    <TableFrame tone="secondary">
      <table className="min-w-full text-sm">
        <caption className="sr-only">
          Student leads by {GROUPING_LABEL[grouping].toLowerCase()}
        </caption>
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className={firstHead}>
              {GROUPING_LABEL[grouping]}
            </th>
            {STUDENT_LEAD_METRICS.map((metric) => (
              <th key={metric.key} scope="col" className={headCell}>
                {metric.label}
              </th>
            ))}
            <th scope="col" className={headCell}>
              Conversion
            </th>
          </tr>
        </thead>

        <tbody>
          {groups.map((group) => (
            <tr
              key={group.groupId ?? group.groupLabel}
              className="border-border border-t"
            >
              <th scope="row" className={cn(firstCell, "font-medium")}>
                {group.groupLabel}
              </th>
              {STUDENT_LEAD_METRICS.map((metric) => (
                <td key={metric.key} className={cell}>
                  {group[metric.key].toLocaleString("en-IN")}
                </td>
              ))}
              <td className={cell}>{conversionLabel(group)}</td>
            </tr>
          ))}
        </tbody>

        {/*
          The grand total is SUMMED FROM THE ROWS ABOVE rather than fetched —
          `totalOf()` — so the cards, this table and the export cannot
          disagree. The conversion rate is recomputed from the summed figures
          rather than averaged, because averaging percentages weights a rep
          with three leads the same as one with three hundred.
        */}
        <tfoot>
          <tr className="border-border bg-secondary border-t-2 font-semibold">
            <th scope="row" className={firstCell}>
              All
            </th>
            {STUDENT_LEAD_METRICS.map((metric) => (
              <td key={metric.key} className={cell}>
                {total[metric.key].toLocaleString("en-IN")}
              </td>
            ))}
            <td className={cell}>{conversionLabel(total)}</td>
          </tr>
        </tfoot>
      </table>
    </TableFrame>
  );
}
