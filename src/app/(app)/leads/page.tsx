import Link from "next/link";
import { redirect } from "next/navigation";
import { PrinterIcon, UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState, ErrorState } from "@/components/states";
import { LeadsFilters } from "@/components/leads/leads-filters";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { auditWindow } from "@/lib/audit-pagination";
import { formatDateTime } from "@/lib/dates";
import {
  filterLeads,
  leadFilterOptions,
  leadFilterParams,
  myLeads,
  readLeadFilters,
} from "@/lib/leads";

export const metadata = { title: "Leads" };

/**
 * How many leads a rep sees at once.
 *
 * Fifteen, against the fifty every other paged list in this app uses. A lead
 * row is sixteen columns about one person — their contact detail and where
 * their application has got to — read one at a time on a phone, so a page is a
 * thing to work through rather than to scan, and migration 0081's eight Format
 * columns made that more true rather than less. Fifteen is unchanged because
 * the client asked for fifteen, and because the number of ROWS a rep can hold
 * in their head does not move when the rows get wider. `auditWindow()` takes it
 * as its optional third argument; see `audit-pagination.ts` for why that is a
 * parameter rather than a second window function.
 */
const PER_PAGE = 15;

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * ⚠ `auditHref()` IS NOT USED HERE ANY MORE, AND ITS FIVE OTHER CALLERS ARE
 * UNTOUCHED. That helper takes `Record<string, string>`, which cannot express
 * `?city=Surat&city=Rajkot` — a record's second value overwrites the first, so
 * a pager link would have silently dropped all but one value of every
 * multi-select and a rep on page two would have been looking at a wider list
 * than page one. `leadFilterParams()` returns entries for that reason, so the
 * two pager links build their own href from the same entries the Download PDF
 * link uses, plus the page. `auditWindow()` is unchanged and still shared.
 */
const pageHref = (params: [string, string][], page: number) =>
  `/leads?${new URLSearchParams([...params, ["page", String(page)]]).toString()}`;

/**
 * THE WIDTH OF THESE TWO SCREENS, WHICH IS A BREAKOUT AND HAS TO BE.
 *
 * ⚠ THE SHELL CANNOT BE CHANGED FOR THIS. `src/app/(app)/layout.tsx` gives a REP
 * a phone column at every width (`max-w-2xl`, no `md:` override) and opens up
 * only for an admin. That is a deliberate rule and this is the one rep screen
 * that cannot live inside it: nine columns of contact detail already needed
 * about 1050px against the column's 632 — and since migration 0081's eight
 * Format columns, sixteen of them need roughly twice that — so Mobile and Email
 * sat off the right-hand edge of a scroll box on a desktop monitor with three
 * hundred pixels of white space either side of it. Widening the shell would
 * widen Dashboard, Institutes, Log Visit, Pending and Targets with it.
 *
 * So the page steps OUT of the column instead: centred on the viewport with
 * `left-1/2` and `-translate-x-1/2` — `left`'s percentage resolves against the
 * containing block's CONTENT box, which the shell has already centred, so the
 * two cancel and this lands on the viewport's own midline — then capped at
 * `72rem`, the same `max-w-6xl` the admin shell uses, so a leads table and an
 * admin table are the same width on the same monitor.
 *
 * That cap is 1152px, which was enough for Pass 3's nine columns on a desktop
 * monitor and is NOT enough for the sixteen this table carries since migration
 * 0081 added the eight Format columns. It is kept anyway, and the table scrolls
 * inside it horizontally at EVERY width rather than only on a narrow one. See
 * the note on the table element below for why that is the right answer and why
 * raising the cap is not: 1152 is the width the admin shell uses, so an admin
 * table and a leads table stay the same width on the same monitor, and a
 * sixteen-column table has no cap that would fit it on a laptop in any case.
 *
 * `max-w-[calc(100vw-4rem)]` is the gutter, and it is what keeps this honest on
 * a narrow laptop: `100vw` includes the scrollbar while the midline above does
 * not, so 4rem covers a scrollbar of any ordinary width and still leaves a
 * visible margin. The page body therefore never scrolls sideways — the frame
 * inside it still may, which is the correct place for it.
 *
 * ALL OF IT IS BEHIND `md:`, so below 48rem not one of these properties is
 * declared and the screen is exactly the single mobile column it was. That is
 * also why no `print:` reset is needed: a print viewport is the page box inside
 * `@page { margin: 14mm }` — 43rem on A4, 44rem on Letter — so `md:` never
 * matches on paper, and globals.css's `main { max-width: none }` has already
 * given the printout the whole sheet.
 */
const WIDE = "md:relative md:left-1/2 md:w-[72rem] md:max-w-[calc(100vw_-_4rem)] md:-translate-x-1/2";

/**
 * A rep's leads — view only.
 *
 * ⚠ EVERY ROW ON THIS SCREEN CAME FROM `my_leads()`, AND NOTHING ELSE MAY FEED
 * IT. That function (migration 0078) is SECURITY DEFINER and does two things no
 * page may be trusted to do for itself: it narrows to the sources mapped to the
 * CALLER, and it returns `email` and `mobile` as NULL for a masked row. There
 * is no policy on `public.leads` that would let a rep read the table directly —
 * `leads_select` is `is_admin()` and nothing else, so a rep's select returns
 * the empty set — and so there is no second path for this screen to drift onto.
 *
 * WHAT THAT MEANS FOR THE TWO CONTACT COLUMNS: a blank here is not a styling
 * decision and cannot be undone by a prop. The values are absent from the
 * payload. "Hidden" is rendered from the row's own `masked` flag purely so a
 * rep can tell "the admin withheld this" from "we have no number for them" —
 * two very different reasons to leave a cell empty, and one of them is worth
 * asking the admin about.
 *
 * FILTERED AND PAGED ON THE SERVER, over the set the RPC returned. `my_leads()`
 * takes no arguments on purpose (a knob on a DEFINER function is a knob worth
 * not having), so the filtering happens here — which is fine at one
 * spreadsheet's worth of rows and is what `leads.ts` bounds explicitly.
 *
 * STAFF ARE SENT TO THE ADMIN SCREEN rather than shown an empty list. `/leads`
 * is rep-only at the edge, so an admin typing it is already redirected by
 * `proxy.ts`; this is the belt-and-braces half and the reason it redirects
 * somewhere USEFUL — an admin has no rep mapping, so this screen would
 * correctly show them nothing, which reads like a broken feature rather than
 * like the wrong screen.
 */
export default async function LeadsPage(props: PageProps<"/leads">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (isStaff(user)) redirect("/leads/manage");

  const searchParams = await props.searchParams;
  /*
   * ⚠ READ BY THE SHARED READER, SO THE PRINTOUT CANNOT READ FEWER PARAMETERS
   * THAN THIS SCREEN WROTE. Both pages used to pick their three apart by hand,
   * and `leads-print.test.ts` had to assert that `searchParams.program`
   * appeared in both files because nothing else would have caught it missing
   * from one. Twelve filters makes that a losing game: `readLeadFilters()`
   * iterates `LEAD_FILTER_FIELDS`, handles the single-value and repeated-key
   * shapes Next hands over, and is the same call `/leads/print` makes.
   */
  const filters = readLeadFilters(searchParams);

  const result = await myLeads();

  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const { leads } = result;

  /*
   * What every picker may offer, taken from the rows this rep was actually
   * given rather than from `lead_sources` or a programme catalogue, so a filter
   * can only ever offer something that would find a row. Derived in
   * `validation/lead-filters.ts` beside the filter that consumes them — see
   * `distinctSorted()` for the blank rule, which is both why an empty column
   * yields no options at all (and so no control) and why a MASKED mobile or
   * email can never become an option: `my_leads()` returns those as null.
   */
  const options = leadFilterOptions(leads);

  /*
   * ⚠ The SHARED filter, not a local copy — `/leads/print` applies the same
   * function to the same set, which is the only thing that makes "filter, then
   * download" a promise rather than an approximation. See `filterLeads()`.
   *
   * ⚠ AND IT FILTERS THE ARRAY `myLeads()` RETURNED, never a second read. That
   * is what keeps the mask intact through twelve new filters: a masked row
   * arrives with `mobile` and `email` already null, so no filter can match one
   * and no search can reveal one, with no masking code on this side of the wall.
   */
  const filtered = filterLeads(leads, filters);

  const window = auditWindow(first(searchParams.page), filtered.length, PER_PAGE);
  // `to` is inclusive, the way PostgREST's `.range()` wants it, so slice needs
  // the extra one.
  const page = filtered.slice(window.from, window.to + 1);

  // Every row of one snapshot shares a timestamp, so the first row is the
  // whole list's. Read off the unfiltered set: the "as of" line describes the
  // upload, not the filter, and would otherwise disappear on a search that
  // matched nothing.
  const uploadedAt = leads[0]?.uploadedAt ?? null;

  const params = leadFilterParams(filters);
  // The printout carries the CURRENT filters and no page: it is unpaginated by
  // design, because a rep printing their leads wants all of them and a
  // fifteen-row printout would silently stop at the first page.
  const printQuery = new URLSearchParams(params).toString();
  const printHref = printQuery ? `/leads/print?${printQuery}` : "/leads/print";

  return (
    <div className={WIDE}>
      <PageHeader
        title="Leads"
        description="Enquiries from the sources assigned to you. View only — nothing here is edited in KUbeats."
        action={
          leads.length > 0 ? (
            /*
              A PLAIN LINK, not a fetch and not a server route. `/leads/print`
              is a page that opens the browser's own print dialog, where
              "Save as PDF" is a destination — so the download needs no PDF
              library, no Worker CPU and no second read path. The long note in
              globals.css's `@media print` block carries the full reasoning.

              It is disabled by absence rather than greyed out: with no leads at
              all there is nothing to print, and the empty state below already
              explains why.
            */
            <Button asChild variant="outline" className="h-10">
              <Link href={printHref} prefetch={false}>
                <PrinterIcon className="size-4" aria-hidden />
                Download PDF
              </Link>
            </Button>
          ) : undefined
        }
      />

      <LeadsFilters options={options} filters={filters} />

      {leads.length === 0 ? (
        <EmptyState
          icon={UsersRoundIcon}
          title="No leads for you yet"
          description="Leads appear here once an admin has uploaded a list and mapped one of its sources to you."
        />
      ) : (
        <>
          <nav
            aria-label="Lead pages"
            className="my-3 flex flex-wrap items-center justify-between gap-3 text-sm"
          >
            <p>
              {filtered.length.toLocaleString("en-IN")} matching{" "}
              {filtered.length === 1 ? "lead" : "leads"} · page {window.page} of{" "}
              {window.pages}
            </p>
            {window.page > 1 && (
              <Link
                prefetch={false}
                className="min-h-11 p-3 underline"
                href={pageHref(params, window.page - 1)}
              >
                Previous
              </Link>
            )}
            {window.page < window.pages && (
              <Link
                prefetch={false}
                className="min-h-11 p-3 underline"
                href={pageHref(params, window.page + 1)}
              >
                Next
              </Link>
            )}
          </nav>

          {page.length === 0 ? (
            <EmptyState
              title="Nothing matches"
              description="No lead of yours matches those filters. Clear all above, or untick a value to widen the list."
            />
          ) : (
            <Card>
              <CardContent className="p-0">
                {/*
                  ⚠ `TableFrame` IS THE HORIZONTAL SCROLL BOX, AND A SECOND ONE
                  INSIDE IT WOULD BREAK THE STICKY HEADER. The frame is
                  `overflow: auto` with a capped height (see
                  components/ui/table-frame.tsx and the `.table-frame` block in
                  globals.css), and that cap is what makes the frame the
                  scrollport the header sticks to. Nesting a SECOND horizontal
                  scroll wrapper between the frame and the table would make THAT
                  div the nearest scrollport; it has no height cap, so its
                  vertical axis computes to `auto` as well and the header sticks
                  to a box that never scrolls vertically — i.e. it scrolls away
                  with the page, which is the exact bug the frame exists to
                  prevent. So the scrolling stays where it already was and the
                  table is what changes.

                  (`table-frame.test.ts` forbids that wrapper's Tailwind class
                  from appearing anywhere in this file, which is why it is
                  described here rather than quoted — the same reason
                  `lead-parse.test.ts` strips comments before checking
                  `xlsx-read.ts` for the API its own header warns about.)
                */}
                <TableFrame tone="secondary" framed={false}>
                  {/*
                    `min-w-full` RATHER THAN `w-full`, WHICH IS THE WHOLE FIX
                    FOR SIXTEEN COLUMNS.

                    `w-full` pins the table to the frame's width, so sixteen
                    columns were squeezed into 1152px — every cell wrapped onto
                    three lines and nothing scrolled, because there was nothing
                    to scroll. `min-w-full` lets the table size itself to its
                    CONTENT and fall back to the frame's width when the content
                    is narrower, and `whitespace-nowrap` on the cells is what
                    makes "its content" mean the full text of each cell rather
                    than its longest word. The table then overflows the frame
                    and the frame scrolls, at every width.

                    No pixel min-width, deliberately: a magic number would have
                    to be re-guessed every time a column is added or a heading
                    reworded, and would be wrong for a snapshot whose longest
                    email is short. The browser measures it correctly for free.

                    `print:whitespace-normal` releases it on paper, where there
                    is no scrollbar and wrapping is the only way sixteen columns
                    fit — see `/leads/print`, which prints landscape for the
                    same reason.
                  */}
                  <table className="min-w-full text-sm">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Name
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          City / State
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Source
                        </th>
                        {/*
                          Beside Source rather than beside Admission, because
                          these two are the columns with a picker above them:
                          a rep narrowing the list reads the filter and the
                          column it filters without crossing the table. The
                          contact columns stay last, where the eye expects
                          them.
                        */}
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Program
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Payment
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Admission
                        </th>
                        {/*
                          THE EIGHT FORMAT COLUMNS (migration 0081), between
                          Admission and the contact pair.

                          ⚠ THE CONTACT COLUMNS STAY LAST, which is the one
                          placement rule here. They are the two that can read
                          "Hidden", and a rep learns where to look for them
                          once; moving them into the middle of sixteen columns
                          would mean hunting for a masked cell. Everything 0081
                          adds is application STAGE — where this lead has got to
                          — so it reads naturally after Admission and before the
                          way to reach them.

                          The order follows the client's own export, so the
                          screen, the printout and `LEAD_COLUMNS` in
                          validation/lead.ts are one sequence rather than three.
                          None of the eight is masked: see `MyLead` in
                          lib/leads.ts for why, and `my_leads()` in 0081 for
                          where that is actually enforced.
                        */}
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Registration Date
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Form Initiated
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Verification
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Application ID
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Counsellor Status
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Counsellor Name
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Exam Given
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Interview Given
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Mobile
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                          Email
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.map((lead) => (
                        <tr key={lead.id} className="border-border border-t">
                          <td className="px-4 py-3 font-medium whitespace-nowrap">
                            {lead.name ?? "Unnamed lead"}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {[lead.city, lead.state].filter(Boolean).join(", ") || "—"}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.sourceName}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.programs ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.paymentStatus ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.admissionStatus ?? "—"}</td>
                          {/*
                            0081's eight, each `?? "—"` exactly as Program,
                            Payment and Admission already are. An em dash, not a
                            blank cell: a row of empty space in the middle of
                            sixteen columns reads as a rendering fault, and every
                            export the client has sent so far carries none of
                            these headings at all — so "—" across all eight is
                            the NORMAL state of this block until they add them,
                            not an edge case.

                            `registrationDate` goes through no date formatter,
                            and must not: it is text the whole way down (0081
                            stores it as `text`) because Meritto writes whatever
                            their report author's locale produced. Handing
                            `formatDate()` a string it cannot parse would print
                            "Invalid Date" where the spreadsheet had a perfectly
                            readable value — and dates.ts exists to pin the ONE
                            format we own, which this is not.
                          */}
                          <td className="px-4 py-3 whitespace-nowrap">{lead.registrationDate ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.formInitiated ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.verificationStatus ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.applicationId ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.counsellorStatus ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.counsellorName ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.examGiven ?? "—"}</td>
                          <td className="px-4 py-3 whitespace-nowrap">{lead.interviewGiven ?? "—"}</td>
                          {/*
                            Three states, not two, and the distinction is the
                            whole reason `masked` is carried to the browser:
                            withheld by the admin, genuinely absent from the
                            export, or present. A single blank cell for the
                            first two would have a rep chasing the admin for a
                            number the spreadsheet never had — or worse,
                            assuming a withheld one simply does not exist.
                          */}
                          <td className="px-4 py-3 whitespace-nowrap">
                            {lead.masked ? (
                              <span className="text-muted-foreground">Hidden</span>
                            ) : (
                              (lead.mobile ?? "—")
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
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
          )}

          {uploadedAt && (
            <p className="text-muted-foreground mt-3 text-xs">
              This list was uploaded {formatDateTime(uploadedAt)}. It is replaced
              whole each time an admin uploads a new one.
            </p>
          )}
        </>
      )}
    </div>
  );
}
