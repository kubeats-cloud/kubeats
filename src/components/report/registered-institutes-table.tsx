"use client";

import { useMemo } from "react";
import { TableFrame } from "@/components/ui/table-frame";
import { SortHeaderLabel, sortHeaderAria } from "@/components/ui/sort-header";
import { ViewPicker } from "@/components/ui/view-picker";
import { useTableView } from "@/lib/table-view";
import { cn } from "@/lib/utils";
import {
  NOT_PROVIDED,
  REGISTERED_INSTITUTE_COLUMNS,
  foldableRegisteredInstituteColumns,
  registeredInstituteCellText,
  type RegisteredInstituteRow,
} from "@/lib/registered-institutes";
import type { RegisteredInstitutesSortState } from "@/lib/validation/registered-institutes-filters";

/**
 * The client's twenty-four-column institute table.
 *
 * ⚠ IT REUSES `TableFrame`'s STICKY SYSTEM RATHER THAN HAND-ROLLING STICKY
 * CLASSES, which is the whole reason this component is as short as it is. The
 * `.table-frame` rules in globals.css already pin the header, give every header
 * cell an OPAQUE background — a translucent one lets scrolled rows show through,
 * which the Rep Activity grid learned the hard way — and order the layers
 * through `--tf-corner-z` > `--tf-head-row-1-z` > `--tf-col-2-z` >
 * `--tf-col-z`. Re-deriving any of that here would be a second, drifting copy.
 *
 * ⚠ BOTH FROZEN COLUMNS ARE THE FRAME'S, AND THE WIDTHS ARE THIS TABLE'S.
 * `stickyFirstColumn` freezes Sr. No. and `stickySecondColumn` freezes Institute
 * Name beside it — the client's section 7 asks for the name to stay put on
 * horizontal scroll, and a serial number that scrolled away from the row it
 * numbers would be worse than no serial number. The frame's DEFAULT widths are
 * the wrong way round for this table (they were sized for Daily Field Activity,
 * whose wide column is first), so `stickyWidths` narrows column 1 and widens
 * column 2. See that prop's own note for why the value is `min()` rather than a
 * fixed rem.
 *
 * ⚠ THE FROZEN CELLS CARRY NO PADDING OF THEIR OWN — an inner span of exactly
 * `--tf-col-1-w` / `--tf-col-2-w` instead, because the frame derives the second
 * column's `left` from the first's WIDTH. Put padding back on either cell and
 * the two columns overlap. That recipe is `FieldActivityTable`'s and
 * `LeadsReportTable`'s, which are the other two tables wide enough to need both.
 *
 * ⚠ SORTING IS A LINK, NOT A BUTTON, AND THE SORT LIVES IN THE URL. This table is
 * SERVER-paginated, so re-sorting is a different query rather than a reshuffle
 * of rows the browser already holds — which means the header's job is to
 * NAVIGATE. `SortHeaderLabel` is the shared control; `aria-sort` goes on the
 * `<th>` rather than on the link, which is that component's rule.
 *
 * ⚠ FOUR HEADINGS ARE NOT LINKS AND THAT IS DELIBERATE, NOT UNFINISHED. Board,
 * Other Board and the two stream lists carry `sortKey: null` — see
 * `REGISTERED_INSTITUTES_SORTS` for the argument, which is that sorting a comma
 * list by its first element is an order that looks meaningful and is not.
 * `SortHeaderLabel` renders a null `href` as plain text, so the call site does
 * not branch.
 *
 * ⚠ THE COLUMN PICKER HIDES AND SHOWS; IT NARROWS NO QUERY AND NO FILE. A column
 * a reader folds away was still selected under the same scoping and is still in
 * the .xlsx, which never renders this component at all. `table-view.ts` makes
 * the same point from the storage side and is worth reading before changing
 * either. Sr. No. and Institute Name are not offerable — a serial number with no
 * row to belong to is not a column, and hiding the FROZEN name column would
 * leave a reader scrolling twenty-two facts about an institute whose name is
 * nowhere on screen.
 *
 * ⚠ A NULL CELL READS "Not Provided" HERE AND IS BLANK IN THE .xlsx. Both are the
 * client's wording ("shown blank or Not Provided"); which one is right is a
 * property of the MEDIUM, and `NOT_PROVIDED` in `registered-institutes.ts`
 * records why. It matters most in the Class 12 column, where a sentence in a
 * spreadsheet would stop Excel summing the column.
 */

/** The storage key for the column preference. One per TABLE, not per page. */
const VIEW_KEY = "registered-institutes";

const headCell = "px-3 py-2 text-xs";
const cell = "px-3 py-2 text-sm";

/** Narrow, because a serial number is four digits at the client's scale. */
const SR_W = "w-[var(--tf-col-1-w)]";
const NAME_W = "w-[var(--tf-col-2-w)]";

export function RegisteredInstitutesTable({
  rows,
  sort,
  sortHrefFor,
  caption,
}: {
  rows: readonly RegisteredInstituteRow[];
  sort: RegisteredInstitutesSortState;
  /** Where each sortable heading points. Built from the one URL builder. */
  sortHrefFor: (sortKey: string) => string;
  caption: string;
}) {
  const foldable = useMemo(() => foldableRegisteredInstituteColumns(), []);
  const view = useTableView(
    VIEW_KEY,
    foldable.map((column) => column.key),
  );

  /*
   * ⚠ THE GRID IS REBUILT FROM THE REMAINING COLUMNS RATHER THAN HAVING CELLS
   * HIDDEN BY CSS. `CustomisableGrid` records why that distinction matters for a
   * BANDED header — a `colSpan` left at its original width shears every column
   * to its right out from under its own heading. This table has no bands, so CSS
   * would in fact work; filtering the list is still the right shape, because the
   * header row and the body row then iterate THE SAME array and cannot disagree
   * about which columns exist.
   */
  const visible = REGISTERED_INSTITUTE_COLUMNS.filter(
    (column) => column.fixed || view.shows(column.key),
  );
  // Sr. No. and Institute Name are the two frozen ones and are always present.
  const scrolling = visible.slice(2);

  return (
    <>
      <div className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground min-w-0 text-xs break-words">
          {visible.length} of {REGISTERED_INSTITUTE_COLUMNS.length} columns
          shown. Scroll sideways for the rest — Sr. No. and Institute Name stay
          put.
        </p>
        <ViewPicker
          view={view}
          groups={[
            { columns: foldable.map((c) => ({ key: c.key, label: c.label })) },
          ]}
          label="Customise columns"
        />
      </div>

      <TableFrame
        tone="secondary"
        stickyFirstColumn
        stickySecondColumn
        framed={false}
        className="bg-card"
        /*
          ⚠ `min()` RATHER THAN A FIXED WIDTH, because inline style carries no
          media query and the defaults it replaces are responsive for a reason:
          globals.css records that 10rem + 6rem ate 256px of a 390px viewport.
          3.5rem + min(14rem, 42vw) is about 220px on that phone and the full
          14rem from a tablet up.
        */
        stickyWidths={{ first: "3.5rem", second: "min(14rem, 42vw)" }}
      >
        <table className="w-max min-w-full border-collapse text-left">
          <caption className="sr-only">{caption}</caption>

          <thead>
            <tr className="table-head-row-1 text-muted-foreground border-border border-b">
              <th
                scope="col"
                aria-sort={sortHeaderAria(null, undefined, false)}
                className="p-0 font-semibold tracking-wide uppercase"
              >
                <span className={cn("block text-right", SR_W, headCell)}>
                  {REGISTERED_INSTITUTE_COLUMNS[0]?.label}
                </span>
              </th>
              <th
                scope="col"
                aria-sort={sortHeaderAria("name", sort, true)}
                className="border-border bg-secondary border-l p-0 font-semibold tracking-wide uppercase"
              >
                <span className={cn("block", NAME_W, headCell)}>
                  <SortHeaderLabel
                    href={sortHrefFor("name")}
                    sortKey="name"
                    sortState={sort}
                  >
                    Institute Name
                  </SortHeaderLabel>
                </span>
              </th>

              {scrolling.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={sortHeaderAria(
                    column.sortKey,
                    sort,
                    column.sortKey !== null,
                  )}
                  className={cn(
                    headCell,
                    "border-border border-l font-semibold tracking-wide whitespace-nowrap uppercase",
                    column.numeric && "text-right",
                  )}
                >
                  <SortHeaderLabel
                    href={column.sortKey ? sortHrefFor(column.sortKey) : null}
                    sortKey={column.sortKey}
                    sortState={sort}
                  >
                    {column.label}
                  </SortHeaderLabel>
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={visible.length}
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
                      className={cn(
                        "text-muted-foreground block text-right tabular-nums",
                        SR_W,
                        cell,
                      )}
                    >
                      {Number(row.sr_no) || 0}
                    </span>
                  </td>
                  {/*
                    ⚠ A `<th scope="row">`, NOT A `<td>`. The institute's name is
                    what every other cell in the row is ABOUT, and that is what a
                    row header means to a screen reader reading across
                    twenty-two columns. `LeadsReportTable` marks its Source cell
                    the same way.
                  */}
                  <th
                    scope="row"
                    className="border-border bg-card group-hover:bg-accent/40 border-l p-0 text-left font-medium"
                  >
                    <span
                      className={cn("block truncate", NAME_W, cell)}
                      title={row.institute_name}
                    >
                      {row.institute_name}
                    </span>
                  </th>

                  {scrolling.map((column) => {
                    const value = column.value(row);
                    const missing = value === null || value === "";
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
                          column.key === "address" && "min-w-[18rem]",
                        )}
                        title={missing ? NOT_PROVIDED : String(value)}
                      >
                        {registeredInstituteCellText(column, row)}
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
