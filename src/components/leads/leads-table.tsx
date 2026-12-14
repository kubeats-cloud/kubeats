"use client";

import { Card, CardContent } from "@/components/ui/card";
import { SortHeaderLabel, sortHeaderAria } from "@/components/ui/sort-header";
import { TableFrame } from "@/components/ui/table-frame";
import { ViewPicker } from "@/components/ui/view-picker";
import { useTableView } from "@/lib/table-view";
import {
  LEAD_COLUMN_KEYS,
  LEAD_HIDEABLE_COLUMNS,
  leadSortHref,
  type LeadColumnKey,
  type LeadFilters,
  type LeadSort,
  type LeadTableRow,
} from "@/lib/validation/lead-filters";
import { cn } from "@/lib/utils";

/**
 * The rep's leads, as a table.
 *
 * ⚠ A CLIENT COMPONENT, AND ONLY BECAUSE OF THE COLUMN PICKER. Everything else
 * on this screen is server-rendered: the rows come from `my_leads()`, the
 * filtering, the sorting and the pagination all happen in `/leads/page.tsx`,
 * and the sort headers are LINKS rather than handlers. What cannot be done on
 * the server is "which columns has this reader folded away", because that lives
 * in their own browser's localStorage — see `table-view.ts` for why it lives
 * there and not in the URL. So the table moved here and the page kept the data.
 *
 * ⚠ THE MARKUP IS WRITTEN OUT, NOT MAPPED OVER `LEAD_COLUMNS`, and that is
 * load-bearing rather than stylistic. `leads-print.test.ts` asserts every
 * heading and its POSITION against this file's source text — because a column
 * on the screen and not on the printout makes the PDF a different document from
 * the screen it was launched from, and nobody notices until a rep compares the
 * two. A mapped `{column.label}` would satisfy none of those regexes and would
 * move the printed column ORDER out of the only two files that render it. The
 * long note on `LEAD_COLUMNS` in `validation/lead-filters.ts` carries the other
 * two reasons; `leads-table.test.ts` ties the two copies of each label together
 * so the picker cannot start offering a name the heading does not use.
 *
 * ⚠ THE CONTACT PAIR STAYS LAST, which is the one placement rule here. They are
 * the two that can read "Hidden", and a rep learns where to look for them once;
 * moving them into the middle of sixteen columns would mean hunting for a masked
 * cell. Everything migration 0081 added is application STAGE — where this lead
 * has got to — so it reads naturally after Admission and before the way to
 * reach them.
 *
 * NOTHING HERE KNOWS HOW TO MASK. A masked row arrives with `mobile` and
 * `email` already null, from `my_leads()` in SQL. The word "Hidden" is rendered
 * from the row's own `masked` flag purely so a rep can tell "the admin withheld
 * this" from "we have no number for them" — two very different reasons to leave
 * a cell empty, one of which is worth asking the admin about. The values are
 * absent from the payload by the time this component exists, so no prop and no
 * picker can bring them back.
 */

/**
 * The frozen Name column's width.
 *
 * ⚠ THE `p-0` CELL AND THIS INNER-SPAN WIDTH ARE THE RECIPE FROM
 * `field-activity-table.tsx`: the cell carries NO padding of its own and an
 * inner span of exactly this width instead, so the column is that width
 * whatever the lead is called, and a long name truncates rather than pushing the
 * frozen column out over the scrolling ones.
 *
 * ⚠ WHAT DOES NOT APPLY HERE IS THAT RECIPE'S PAIR WARNING. There, `NAME_W` and
 * `STICKY_TOTAL` had to be kept in lockstep because a SECOND column was frozen
 * at an offset equal to the first one's width, and changing one without the
 * other overlapped them on every long name. This table freezes ONE column, so
 * there is no offset to match and no partner constant — `stickyFirstColumn` and
 * the `.table-frame` rules in globals.css do all of it. The numbers are
 * therefore chosen for reading a person's NAME rather than copied: that file's
 * `w-28 md:w-40` was sized against a 95-column grid on a 390px phone, where two
 * frozen columns were eating most of the viewport.
 */
const NAME_W = "w-32 md:w-48";

const headCell = "px-4 py-2.5 text-left font-medium whitespace-nowrap";
const cell = "px-4 py-3 whitespace-nowrap";

export function LeadsTable({
  leads,
  filters,
  sort,
}: {
  /** One page of rows, already filtered, sorted and sliced by the server. */
  leads: readonly LeadTableRow[];
  /** Carried so a sort link keeps the filters. */
  filters: LeadFilters;
  sort: LeadSort;
}) {
  /*
   * ⚠ "rep-leads" NAMES THE TABLE, NOT THE SCREEN, which is `useTableView()`'s
   * own instruction. It is the storage key, so changing it silently resets
   * every rep's folded columns.
   *
   * `LEAD_COLUMN_KEYS` is all sixteen rather than the thirteen the picker
   * offers: the hook uses it only to COUNT what is hidden, and the three that
   * cannot be folded are never in the hidden set anyway.
   *
   * ⚠ NO `defaultHidden`, DELIBERATELY — ALL SIXTEEN COLUMNS SHOW UNTIL A
   * READER FOLDS ONE. The page used to hand over the columns that were blank
   * across every one of the rep's leads and those were folded away wholesale;
   * on live data that is the eight Format columns plus Program and Admission,
   * so the screen opened on half of what `/leads/print` prints. The screen and
   * the PDF are read against each other, so they now start from the same
   * sixteen.
   *
   * The storage key is UNCHANGED on purpose. A rep who explicitly folded a
   * column keeps it folded — that record is theirs. What they lose is only the
   * default, and `table-view.ts`'s `shown` records (which existed solely to
   * un-fold a default-hidden column) become inert rather than wrong.
   */
  const view = useTableView("rep-leads", [...LEAD_COLUMN_KEYS]);

  /** One header's sort target, or null for a column that does not sort. */
  const hrefFor = (key: string) => leadSortHref(key, filters, sort);

  /*
   * ⚠ EACH SORTABLE HEADING IS WRITTEN OUT AS `<SortHeaderLabel>` WITH THE
   * WORDS AS CHILDREN, and both halves of that are forced rather than chosen.
   *
   * CHILDREN, not a `text=` prop: `leads-print.test.ts` finds each heading and
   * its POSITION by looking for the words between a `>` and a `<` in this
   * file's source, which is how the screen and the printout are kept from
   * drifting into two different documents. A `text="Exam Given"` prop puts the
   * heading inside a string literal where that check cannot see it, so every
   * column on this table would have gone silently unguarded.
   *
   * WRITTEN OUT, not wrapped in a local `<Sort column="…">` helper: a
   * capitalised JSX-returning function defined inside a component is a new
   * component type on every render, so React remounts its whole subtree instead
   * of updating it — `react-hooks/static-components` is an ERROR in this repo's
   * config and refuses to build. Hoisting such a helper out of the component
   * would mean threading `hrefFor` and `sort` back in as props, which is what
   * `SortHeaderLabel` already is.
   *
   * `sortKey` + `sortState` rather than a precomputed `active`/`dir`: see that
   * component for why the comparison belongs there and not at fourteen call
   * sites.
   *
   * `aria-sort` goes on the `<th>`; the link goes inside it.
   */

  const aria = (key: string) =>
    sortHeaderAria(key, sort, hrefFor(key) !== null);

  const shows = (key: LeadColumnKey) => view.shows(key);

  return (
    <Card>
      <CardContent className="p-0">
        {/*
          ⚠ THE PICKER IS DESKTOP-ONLY, the precedent being
          `institutes-browser.tsx`: it is the control for a table, and below
          `md` this screen is a sixteen-column table a rep scrolls sideways
          through on a phone rather than a layout they tune. A picker that
          worked but was never the right tool at that width is worse than one
          that is not offered — and the all-blank default already does the only
          folding that matters there, with nothing to tap.

          Inside the Card and above the frame, so it cannot cover a row, and
          `hidden md:flex` on the row itself so a phone gets no empty bar.
        */}
        <div className="border-border hidden items-center justify-end border-b px-3 py-2 md:flex">
          <ViewPicker
            view={view}
            groups={[
              {
                columns: LEAD_HIDEABLE_COLUMNS.map((column) => ({
                  key: column.key,
                  label: column.label,
                })),
              },
            ]}
          />
        </div>

        {/*
          ⚠ `TableFrame` IS THE HORIZONTAL SCROLL BOX, AND A SECOND ONE INSIDE
          IT WOULD BREAK THE STICKY HEADER. The frame is `overflow: auto` with a
          capped height (see components/ui/table-frame.tsx and the
          `.table-frame` block in globals.css), and that cap is what makes the
          frame the scrollport the header sticks to. Nesting a SECOND horizontal
          scroll wrapper between the frame and the table would make THAT div the
          nearest scrollport; it has no height cap, so its vertical axis
          computes to `auto` as well and the header sticks to a box that never
          scrolls vertically — i.e. it scrolls away with the page, which is the
          exact bug the frame exists to prevent. So the scrolling stays where it
          already was and the table is what changes.

          (`table-frame.test.ts` forbids that wrapper's Tailwind class from
          appearing anywhere in this file, which is why it is described here
          rather than quoted — the same reason `lead-parse.test.ts` strips
          comments before checking `xlsx-read.ts` for the API its own header
          warns about.)

          ⚠ `stickyFirstColumn` IS WHAT FREEZES NAME, and it only does half the
          job: the frame's CSS pins the HEADER's first cell on both axes and
          puts every body row's first cell on the z-index ladder, but the body
          cells carry their own `sticky left-0` and their own opaque background.
          A translucent one would let the rows scrolling underneath show through
          the frozen column — which the Rep Activity grid learned the hard way.
        */}
        <TableFrame tone="secondary" framed={false} stickyFirstColumn>
          {/*
            `min-w-full` RATHER THAN `w-full`, WHICH IS THE WHOLE FIX FOR
            SIXTEEN COLUMNS.

            `w-full` pins the table to the frame's width, so sixteen columns
            were squeezed into 1152px — every cell wrapped onto three lines and
            nothing scrolled, because there was nothing to scroll. `min-w-full`
            lets the table size itself to its CONTENT and fall back to the
            frame's width when the content is narrower, and `whitespace-nowrap`
            on the cells is what makes "its content" mean the full text of each
            cell rather than its longest word. The table then overflows the
            frame and the frame scrolls, at every width.

            No pixel min-width, deliberately: a magic number would have to be
            re-guessed every time a column is added or a heading reworded, and
            would be wrong for a snapshot whose longest email is short. The
            browser measures it correctly for free.
          */}
          <table className="min-w-full text-sm">
            <thead className="text-muted-foreground">
              <tr>
                {/*
                  THE FROZEN COLUMN. `p-0` plus the inner span is the width
                  recipe — see `NAME_W`. The frame's own rule gives this cell
                  `left: 0` and the corner z-index, so it does not repeat them.
                */}
                <th scope="col" aria-sort={aria("name")} className="p-0 font-medium">
                  <span className={cn("block", NAME_W, headCell)}>
                    <SortHeaderLabel href={hrefFor("name")} sortKey="name" sortState={sort}>Name</SortHeaderLabel>
                  </span>
                </th>
                {shows("location") && (
                  <th scope="col" aria-sort={aria("location")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("location")} sortKey="location" sortState={sort}>City / State</SortHeaderLabel>
                  </th>
                )}
                {shows("source") && (
                  <th scope="col" aria-sort={aria("source")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("source")} sortKey="source" sortState={sort}>Source</SortHeaderLabel>
                  </th>
                )}
                {/*
                  Beside Source rather than beside Admission, because these two
                  are the columns a rep narrows by most: reading the filter and
                  the column it filters without crossing the table. The contact
                  columns stay last, where the eye expects them.
                */}
                {shows("program") && (
                  <th scope="col" aria-sort={aria("program")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("program")} sortKey="program" sortState={sort}>Program</SortHeaderLabel>
                  </th>
                )}
                {shows("payment") && (
                  <th scope="col" aria-sort={aria("payment")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("payment")} sortKey="payment" sortState={sort}>Payment</SortHeaderLabel>
                  </th>
                )}
                {shows("admission") && (
                  <th scope="col" aria-sort={aria("admission")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("admission")} sortKey="admission" sortState={sort}>Admission</SortHeaderLabel>
                  </th>
                )}
                {/*
                  THE EIGHT FORMAT COLUMNS (migration 0081), between Admission
                  and the contact pair.

                  The order follows the client's own export, so the screen, the
                  printout and `LEAD_COLUMNS` are one sequence rather than
                  three. None of the eight is masked: see `MyLead` in
                  lib/leads.ts for why, and `my_leads()` in 0081 for where that
                  is actually enforced.
                */}
                {shows("registrationDate") && (
                  <th
                    scope="col"
                    aria-sort={aria("registrationDate")}
                    className={headCell}
                  >
                    <SortHeaderLabel href={hrefFor("registrationDate")} sortKey="registrationDate" sortState={sort}>Registration Date</SortHeaderLabel>
                  </th>
                )}
                {shows("formInitiated") && (
                  <th scope="col" aria-sort={aria("formInitiated")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("formInitiated")} sortKey="formInitiated" sortState={sort}>Form Initiated</SortHeaderLabel>
                  </th>
                )}
                {shows("verification") && (
                  <th scope="col" aria-sort={aria("verification")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("verification")} sortKey="verification" sortState={sort}>Verification</SortHeaderLabel>
                  </th>
                )}
                {shows("applicationId") && (
                  <th scope="col" aria-sort={aria("applicationId")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("applicationId")} sortKey="applicationId" sortState={sort}>Application ID</SortHeaderLabel>
                  </th>
                )}
                {shows("counsellorStatus") && (
                  <th
                    scope="col"
                    aria-sort={aria("counsellorStatus")}
                    className={headCell}
                  >
                    <SortHeaderLabel href={hrefFor("counsellorStatus")} sortKey="counsellorStatus" sortState={sort}>Counsellor Status</SortHeaderLabel>
                  </th>
                )}
                {shows("counsellorName") && (
                  <th
                    scope="col"
                    aria-sort={aria("counsellorName")}
                    className={headCell}
                  >
                    <SortHeaderLabel href={hrefFor("counsellorName")} sortKey="counsellorName" sortState={sort}>Counsellor Name</SortHeaderLabel>
                  </th>
                )}
                {shows("examGiven") && (
                  <th scope="col" aria-sort={aria("examGiven")} className={headCell}>
                    <SortHeaderLabel href={hrefFor("examGiven")} sortKey="examGiven" sortState={sort}>Exam Given</SortHeaderLabel>
                  </th>
                )}
                {shows("interviewGiven") && (
                  <th
                    scope="col"
                    aria-sort={aria("interviewGiven")}
                    className={headCell}
                  >
                    <SortHeaderLabel href={hrefFor("interviewGiven")} sortKey="interviewGiven" sortState={sort}>Interview Given</SortHeaderLabel>
                  </th>
                )}
                {/*
                  ⚠ NEITHER OF THESE TWO IS SORTABLE OR HIDEABLE, and both
                  restrictions are about masking rather than taste — see the
                  contact pair's entry in `LEAD_COLUMNS`. They carry no sort
                  link, so `label()` is not called for them and the heading is
                  the plain text it has always been.
                */}
                <th scope="col" className={headCell}>
                  Mobile
                </th>
                <th scope="col" className={headCell}>
                  Email
                </th>
              </tr>
            </thead>
            <tbody>
              {leads.map((lead) => (
                <tr key={lead.id} className="group border-border border-t">
                  {/*
                    The frozen cell. `sticky left-0` and an OPAQUE background
                    are this cell's own; the z-index comes from the frame's
                    ladder. `group-hover` keeps the row highlight continuous
                    across the freeze boundary — without it the frozen column
                    stays pale while the rest of the row lights up, and the row
                    reads as two rows.
                  */}
                  <th
                    scope="row"
                    className="bg-card group-hover:bg-accent/40 sticky left-0 p-0 text-left font-medium"
                  >
                    <span
                      className={cn("block truncate", NAME_W, cell)}
                      title={lead.name ?? undefined}
                    >
                      {lead.name ?? "Unnamed lead"}
                    </span>
                  </th>
                  {shows("location") && (
                    <td className={cell}>
                      {[lead.city, lead.state].filter(Boolean).join(", ") || "—"}
                    </td>
                  )}
                  {shows("source") && <td className={cell}>{lead.sourceName}</td>}
                  {shows("program") && (
                    <td className={cell}>{lead.programs ?? "—"}</td>
                  )}
                  {shows("payment") && (
                    <td className={cell}>{lead.paymentStatus ?? "—"}</td>
                  )}
                  {shows("admission") && (
                    <td className={cell}>{lead.admissionStatus ?? "—"}</td>
                  )}
                  {/*
                    0081's eight, each `?? "—"` exactly as Program, Payment and
                    Admission already are. An em dash, not a blank cell: a row
                    of empty space in the middle of sixteen columns reads as a
                    rendering fault.

                    ⚠ AND THE DASH IS STILL NEEDED NOW THAT AN ALL-BLANK COLUMN
                    IS HIDDEN BY DEFAULT. The column is folded away only when
                    EVERY one of this rep's leads is blank in it; one lead with
                    an interview recorded keeps it on screen for all of them, so
                    the other fourteen rows need something to say "not this
                    one". The dash is that, and it is now the exception rather
                    than the normal state of this block.

                    `registrationDate` goes through no date formatter, and must
                    not: it is text the whole way down (0081 stores it as
                    `text`) because Meritto writes whatever their report
                    author's locale produced. Handing `formatDate()` a string it
                    cannot parse would print "Invalid Date" where the
                    spreadsheet had a perfectly readable value — and dates.ts
                    exists to pin the ONE format we own, which this is not. It
                    is also why this is the one hideable column that does not
                    sort.
                  */}
                  {shows("registrationDate") && (
                    <td className={cell}>{lead.registrationDate ?? "—"}</td>
                  )}
                  {shows("formInitiated") && (
                    <td className={cell}>{lead.formInitiated ?? "—"}</td>
                  )}
                  {shows("verification") && (
                    <td className={cell}>{lead.verificationStatus ?? "—"}</td>
                  )}
                  {shows("applicationId") && (
                    <td className={cell}>{lead.applicationId ?? "—"}</td>
                  )}
                  {shows("counsellorStatus") && (
                    <td className={cell}>{lead.counsellorStatus ?? "—"}</td>
                  )}
                  {shows("counsellorName") && (
                    <td className={cell}>{lead.counsellorName ?? "—"}</td>
                  )}
                  {shows("examGiven") && (
                    <td className={cell}>{lead.examGiven ?? "—"}</td>
                  )}
                  {shows("interviewGiven") && (
                    <td className={cell}>{lead.interviewGiven ?? "—"}</td>
                  )}
                  {/*
                    Three states, not two, and the distinction is the whole
                    reason `masked` is carried to the browser: withheld by the
                    admin, genuinely absent from the export, or present. A
                    single blank cell for the first two would have a rep chasing
                    the admin for a number the spreadsheet never had — or worse,
                    assuming a withheld one simply does not exist.
                  */}
                  <td className={cell}>
                    {lead.masked ? (
                      <span className="text-muted-foreground">Hidden</span>
                    ) : (
                      (lead.mobile ?? "—")
                    )}
                  </td>
                  <td className={cell}>
                    {lead.masked ? (
                      <span className="text-muted-foreground">Hidden</span>
                    ) : (
                      (lead.email ?? "—")
                    )}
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
