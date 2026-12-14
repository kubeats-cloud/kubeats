"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SortHeaderLabel, sortHeaderAria } from "@/components/ui/sort-header";
import { TableFrame } from "@/components/ui/table-frame";
import { ViewPicker } from "@/components/ui/view-picker";
import { useTableView } from "@/lib/table-view";
import {
  STUDENT_LEAD_COLUMNS,
  STUDENT_LEAD_COLUMN_KEYS,
  STUDENT_LEAD_HIDEABLE_COLUMNS,
  studentLeadSortHref,
  type StudentLeadFilters,
  type StudentLeadRow,
  type StudentLeadSort,
  type StudentLeadSortKey,
} from "@/lib/student-lead-table";
import { formatDate, formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";

/**
 * The rep's student leads, as a table.
 *
 * ⚠ A CLIENT COMPONENT, AND ONLY BECAUSE OF THE COLUMN PICKER — `leads-table`'s
 * own reason. Everything else on this screen is server-rendered: the rows come
 * from `listStudentLeads()`, and the filtering, the sorting and the pagination
 * all happen IN POSTGRES (see `student-lead-table.ts`'s header for why this
 * module cannot do what `/leads` does and filter in memory). The sort headers
 * are LINKS rather than handlers, so they work with JavaScript off and can be
 * copied and sent.
 *
 * ⚠ `stickyFirstColumn` FREEZES STUDENT NAME, and it only does half the job:
 * the frame's CSS pins the HEADER's first cell on both axes and puts every body
 * row's first cell on the z-index ladder, but the body cells carry their own
 * `sticky left-0` and their own OPAQUE background. A translucent one lets the
 * rows scrolling underneath show through the frozen column, which the Rep
 * Activity grid learned the hard way.
 *
 * ⚠ THE `p-0` CELL AND THE FIXED-WIDTH INNER SPAN ARE THE RECIPE FROM
 * `leads-table.tsx:58-78`, which took it from `field-activity-table.tsx`: the
 * cell carries no padding of its own and an inner span of exactly this width
 * instead, so the column is that width whatever the student is called and a
 * long name truncates rather than pushing the frozen column out over the
 * scrolling ones. That file's PAIR warning does not apply — only one column is
 * frozen here, so there is no second offset to keep in lockstep.
 */
const NAME_W = "w-40 md:w-56";

const headCell = "px-4 py-2.5 text-left font-medium whitespace-nowrap";
const cell = "px-4 py-3 whitespace-nowrap";

export function StudentLeadsTable({
  rows,
  filters,
  sort,
  showRep,
}: {
  /** One page, already filtered, sorted and sliced by the server. */
  rows: readonly StudentLeadRow[];
  /** Carried so a sort link keeps the filters. */
  filters: StudentLeadFilters;
  sort: StudentLeadSort;
  /**
   * Staff see whose lead it is; a rep does not. Their own name told back to
   * them on fifteen rows says nothing — the call `/pending/follow-ups` makes
   * for its own Rep name column.
   */
  showRep: boolean;
}) {
  /*
   * ⚠ "student-leads" NAMES THE TABLE, NOT THE SCREEN, which is
   * `useTableView()`'s own instruction. It is the storage key, so changing it
   * silently resets every rep's folded columns.
   *
   * No `defaultHidden`, which is now what `/leads` does too. It used to hand
   * its table a blank-column default computed over the rep's whole snapshot —
   * something this screen could never do anyway, holding one page of fifteen
   * where "blank on this page" is not "blank for this rep" — and that default
   * has since been dropped there as well, because it opened the screen on
   * fewer columns than the PDF printed. Every column starts visible on both
   * and the reader folds what they do not want, which `table-view.ts` records
   * as the hidden set precisely so a column added later is shown by default
   * rather than invisible for ever.
   */
  const view = useTableView("student-leads", [...STUDENT_LEAD_COLUMN_KEYS]);

  const shows = (key: string) => view.shows(key);
  const hrefFor = (key: StudentLeadSortKey | null) =>
    key ? studentLeadSortHref(key, filters, sort) : null;
  const aria = (key: StudentLeadSortKey | null) =>
    sortHeaderAria(key, sort, key !== null);

  const column = (key: string) =>
    STUDENT_LEAD_COLUMNS.find((c) => c.key === key)!;

  return (
    <Card>
      <CardContent className="p-0">
        {/*
          Desktop-only, the precedent being `institutes-browser.tsx` and
          `leads-table.tsx`: a column picker is the control for a table, and
          below `md` this is a ten-column table a rep scrolls sideways through
          rather than a layout they tune.
        */}
        <div className="border-border hidden items-center justify-end border-b px-3 py-2 md:flex">
          <ViewPicker
            view={view}
            groups={[
              {
                columns: STUDENT_LEAD_HIDEABLE_COLUMNS.map((c) => ({
                  key: c.key,
                  label: c.label,
                })),
              },
            ]}
          />
        </div>

        {/*
          `TableFrame` IS THE ONLY SCROLLBOX. A second horizontal wrapper
          between the frame and the table would become the nearest scrollport,
          and with no height cap of its own the header would stick to a box
          that never scrolls vertically — i.e. scroll away with the page, which
          is the bug the frame exists to prevent. `table-frame.test.ts` forbids
          that wrapper's class from appearing in this file.

          `min-w-full` rather than `w-full`, so the table sizes itself to its
          CONTENT and the frame scrolls, instead of ten columns being squeezed
          into the shell's width and every cell wrapping onto three lines.
        */}
        <TableFrame tone="secondary" framed={false} stickyFirstColumn>
          <table className="min-w-full text-sm">
            <thead className="text-muted-foreground">
              <tr>
                <th
                  scope="col"
                  aria-sort={aria(column("name").sortKey)}
                  className="p-0 font-medium"
                >
                  <span className={cn("block", NAME_W, headCell)}>
                    <SortHeaderLabel
                      href={hrefFor(column("name").sortKey)}
                      sortKey="student_name"
                      sortState={sort}
                    >
                      Student Name
                    </SortHeaderLabel>
                  </span>
                </th>

                {shows("mobile") && (
                  <th scope="col" className={headCell}>
                    Mobile
                  </th>
                )}
                {shows("email") && (
                  <th scope="col" className={headCell}>
                    Email
                  </th>
                )}
                {shows("program") && (
                  <th scope="col" className={headCell}>
                    Program
                  </th>
                )}
                <th scope="col" className={headCell}>
                  Status
                </th>
                {shows("subStatus") && (
                  <th scope="col" className={headCell}>
                    Sub Status
                  </th>
                )}
                {shows("followUp") && (
                  <th
                    scope="col"
                    aria-sort={aria(column("followUp").sortKey)}
                    className={headCell}
                  >
                    <SortHeaderLabel
                      href={hrefFor(column("followUp").sortKey)}
                      sortKey="follow_up_date"
                      sortState={sort}
                    >
                      Follow-up Date
                    </SortHeaderLabel>
                  </th>
                )}
                {shows("created") && (
                  <th
                    scope="col"
                    aria-sort={aria(column("created").sortKey)}
                    className={headCell}
                  >
                    <SortHeaderLabel
                      href={hrefFor(column("created").sortKey)}
                      sortKey="created_at"
                      sortState={sort}
                    >
                      Created
                    </SortHeaderLabel>
                  </th>
                )}
                {shows("updated") && (
                  <th
                    scope="col"
                    aria-sort={aria(column("updated").sortKey)}
                    className={headCell}
                  >
                    <SortHeaderLabel
                      href={hrefFor(column("updated").sortKey)}
                      sortKey="updated_at"
                      sortState={sort}
                    >
                      Last Updated
                    </SortHeaderLabel>
                  </th>
                )}
                {showRep && (
                  <th scope="col" className={headCell}>
                    Rep
                  </th>
                )}
                <th scope="col" className={headCell}>
                  Actions
                </th>
              </tr>
            </thead>

            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-border border-t">
                  {/* The frozen cell: `p-0` plus an inner span of exactly
                      NAME_W, and an OPAQUE background — see the header. */}
                  <td className="bg-card sticky left-0 p-0">
                    <span className={cn("block truncate", NAME_W, cell)}>
                      <Link
                        href={`/student-leads/${row.id}`}
                        className="hover:text-primary font-medium underline-offset-4 hover:underline"
                      >
                        {row.studentName}
                      </Link>
                    </span>
                  </td>

                  {shows("mobile") && (
                    <td className={cell}>
                      {row.mobile ? (
                        // A rep's commonest next action on a lead is to ring
                        // them, and on a phone a tel: link is one tap instead
                        // of a copy and a paste.
                        <a
                          href={`tel:${row.mobile}`}
                          className="hover:text-primary underline-offset-4 hover:underline"
                        >
                          {row.mobile}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  {shows("email") && (
                    <td className={cell}>
                      {row.email ?? <span className="text-muted-foreground">—</span>}
                    </td>
                  )}
                  {shows("program") && (
                    <td className={cell}>
                      {row.programName ?? (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  <td className={cell}>
                    {/* The tone is the admin's own choice on the status row
                        (0087), so the badge colour tracks the OUTCOME rather
                        than the open/closed category — the rule
                        institute_statuses' tone column exists for. */}
                    <Badge variant={toneVariant(row.statusTone)}>
                      {row.statusName}
                    </Badge>
                  </td>
                  {shows("subStatus") && (
                    <td className={cell}>
                      {row.subStatusName ?? (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  {shows("followUp") && (
                    <td className={cell}>
                      {row.followUpDate ? (
                        formatDate(row.followUpDate)
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  {shows("created") && (
                    <td className={cn(cell, "text-muted-foreground")}>
                      {formatDateTime(row.createdAt)}
                    </td>
                  )}
                  {shows("updated") && (
                    <td className={cn(cell, "text-muted-foreground")}>
                      {formatDateTime(row.updatedAt)}
                    </td>
                  )}
                  {showRep && (
                    <td className={cell}>
                      {row.repName ?? <span className="text-muted-foreground">—</span>}
                    </td>
                  )}
                  <td className={cell}>
                    <Button asChild variant="outline" className="h-9">
                      <Link href={`/student-leads/${row.id}`}>Open</Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      </CardContent>
    </Card>
  );
}

/**
 * The admin's stored tone, narrowed to a Badge variant.
 *
 * `lead_statuses_tone_valid` (0087) already restricts the column to these
 * four, so this is a type narrowing rather than a second rule — and the
 * fallback matters only for a row written before that CHECK existed, which is
 * none.
 */
function toneVariant(tone: string): "success" | "warning" | "danger" | "neutral" {
  return tone === "success" || tone === "warning" || tone === "danger"
    ? tone
    : "neutral";
}
