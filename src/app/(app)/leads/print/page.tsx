import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState, ErrorState } from "@/components/states";
import { AutoPrint } from "@/components/leads/auto-print";
import { PrintButton } from "@/components/leads/print-button";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/dates";
import {
  describeLeadFilters,
  filterLeads,
  leadViewParams,
  readLeadFilters,
  readLeadSort,
  sortLeads,
} from "@/lib/leads";
import { myLeads } from "@/lib/leads";

export const metadata = { title: "Leads — print" };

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
 * That cap is 1152px, which fitted Pass 3's nine columns on a desktop monitor
 * and does not fit the sixteen this table carries since migration 0081. It is
 * kept, and the frame scrolls horizontally — see the note on the table element
 * on `/leads` for why that is the right answer and raising the cap is not.
 *
 * ⚠ ON PAPER NONE OF THAT APPLIES, AND THE PRINTOUT IS LANDSCAPE INSTEAD. A
 * printer has no scrollbar, so sixteen columns have to FIT rather than scroll:
 * this page's root carries `data-print-landscape`, which globals.css's print
 * block turns into a named `@page` rule rotating the sheet. See the note on
 * that element below.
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
 * The rep's leads, laid out for paper.
 *
 * ⚠ IT READS `myLeads()`, THE SAME FUNCTION THE LIST DOES, AND THAT IS THE
 * WHOLE SECURITY ARGUMENT. `my_leads()` (migration 0078) is SECURITY DEFINER
 * and does both jobs in SQL: it narrows to the sources mapped to the CALLER,
 * and it returns `email` and `mobile` as NULL for a masked row. So this page
 * cannot show a lead that is not this rep's, and cannot show a masked number,
 * because it never receives either — there is no `print: true` flag to pass, no
 * "unmasked" variant to call, and no component prop that could turn the mask
 * off. A PDF route that queried the table itself would have been exactly the
 * hole the client's masking requirement exists to close; this one is incapable
 * of it by construction.
 *
 * ⚠ UNPAGINATED, UNLIKE THE LIST. Fifteen a page is right for a thumb and
 * wrong for paper: a rep printing their leads wants all of them, and a
 * paginated printout would silently stop at row fifteen. `myLeads()` returns
 * the rep's whole set, so this renders every row and lets the printer break the
 * pages.
 *
 * ⚠ AND "THE WHOLE SET" IS NOW TRUE, WHICH IT WAS NOT. This used to add that
 * `src/lib/leads.ts` "bounds that deliberately" — it did, on the premise that
 * the snapshot is one ~480-row spreadsheet, which migration 0092's chunked
 * upload retired. PostgREST silently caps a set-returning RPC at 1,000 rows, so
 * a rep with more than that got a PDF of exactly 1,000 leads with the count
 * printed at the top as though it were the total: a truncated document that
 * leaves the building and says nothing about being truncated. `myLeads()` pages
 * the RPC now and assembles the full set; see its note for why the paging lives
 * there rather than as a parameter on the function.
 *
 * THE FILTERS ARE HONOURED, which is what makes "filter, then download" work.
 * `filterLeads()` is the SAME function the list screen uses, so the file a rep
 * gets is the rows they were looking at and not a different selection arrived
 * at by a second copy of the rule.
 *
 * REP-ONLY. `/leads/print` is in `REP_ONLY_PATHS`, so `proxy.ts` turns staff
 * away; this page's own check is the second layer and redirects somewhere
 * USEFUL rather than to "/", because an admin has no mapping and would
 * correctly see an empty printout — which reads as broken rather than as the
 * wrong screen.
 */
export default async function LeadsPrintPage(props: PageProps<"/leads/print">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (isStaff(user)) redirect("/leads/report");

  const searchParams = await props.searchParams;
  /*
   * ⚠ READ HERE OR THE DOWNLOAD IS A DIFFERENT SELECTION FROM THE SCREEN. The
   * list carries every filter into this page's query string via
   * `leadFilterParams()`; a parameter that arrives and is not read would mean a
   * rep filtering to three cities and printing all of them, with nothing on the
   * sheet to say so.
   *
   * ⚠ AND IT IS THE SAME FUNCTION THE LIST CALLS, WHICH IS WHAT RETIRES THAT
   * WHOLE CLASS OF BUG. Each page used to pick its three parameters apart by
   * hand, so "the printout reads every filter the list wrote" was a promise kept
   * by a pair of matching literals and an assertion in `leads-print.test.ts`
   * that `searchParams.program` appeared in both files. `readLeadFilters()`
   * iterates `LEAD_FILTER_FIELDS`, so the two screens cannot read different
   * sets of parameters even in principle — and it handles the repeated-key
   * shape (`?city=Surat&city=Rajkot`) that a multi-select produces, which a
   * `first()`-style reader would have silently truncated to one value.
   */
  const filters = readLeadFilters(searchParams);
  /*
   * ⚠ THE ORDER IS READ AND APPLIED HERE TOO, or the sheet is the right ROWS in
   * the wrong SEQUENCE. A rep who sorted by city and then printed would get a
   * PDF ordered by name, which is a subtler version of the same failure as a
   * filter the printout ignores: the document does not match the screen it was
   * launched from, and nothing on the paper says so. The list carries `?sort=`
   * and `?dir=` into this query string through `leadViewParams()`.
   */
  const sort = readLeadSort(searchParams);

  const result = await myLeads();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads" />
        <ErrorState message={result.error} />
      </>
    );
  }

  /*
   * Filtered then sorted, the same two calls in the same order as the list —
   * which is what makes "filter, then download" and "sort, then download" one
   * promise rather than two approximations. No slice: see the header for why
   * the printout is deliberately unpaginated.
   */
  const leads = sortLeads(filterLeads(result.leads, filters), sort);
  // Off the UNFILTERED set: the "updated" line describes the upload, not the
  // filter, and would otherwise vanish on a search that matched nothing.
  const uploadedAt = result.leads[0]?.uploadedAt ?? null;
  /*
   * Back to the list exactly as it was — filters AND order. Built from the
   * shared builder, so "back" cannot land the reader on a differently-ordered
   * screen from the one they printed.
   */
  const backHref = (() => {
    const query = new URLSearchParams(leadViewParams(filters, sort)).toString();
    return query ? `/leads?${query}` : "/leads";
  })();
  /*
   * ⚠ OFF THE FILTERS, NOT OFF THE ROWS, so a filter that matched nothing is
   * still named on the sheet. "0 leads" with no clause reads as a broken
   * download; "0 leads · filtered by city “Bhuj”" reads as an answer.
   */
  const filterSummary = describeLeadFilters(filters);

  return (
    /*
      ⚠ `data-print-landscape` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
      The `@media print` block in globals.css declares `@page leads-landscape`
      and maps this attribute onto it with the `page` property; sixteen columns
      do not fit across a portrait sheet and a printer cannot scroll, so without
      it the right-hand columns are cut off with nothing to say they existed.
      It is an attribute on THIS route's root rather than a global `@page`
      declaration because that media block is deliberately global — rotating the
      bare `@page` would rotate the activity exports, the institute tables and
      every other printed screen too, none of which asked for it. `/leads/report`
      opts in the same way, by carrying the same attribute, since migration 0082
      took its table to seven columns. Both halves are asserted in
      tests/unit/leads-print.test.ts.
    */
    <div className={WIDE} data-print-landscape>
      {/* Opens the print dialog once, after the first paint. The button below
          is still there, because a dismissed dialog must not be a dead end. */}
      <AutoPrint />

      <PageHeader
        title="Leads"
        description="This page is laid out for printing. Choose “Save as PDF” as the destination in the print dialog."
        className="no-print"
        action={
          <div className="flex flex-wrap gap-2">
            <PrintButton variant="default" />
            <Button asChild variant="outline" className="no-print h-10">
              <Link href={backHref}>
                <ArrowLeftIcon className="size-4" aria-hidden />
                Back to the list
              </Link>
            </Button>
          </div>
        }
      />

      {/*
        THE PAPER'S OWN HEADER. The screen has a PageHeader; a printout has
        nothing above the first row unless it is put there, and a list of
        strangers' phone numbers with no indication of whose list it is or how
        current it is would be close to useless — and, left on a desk, a data
        incident with no owner's name on it.
      */}
      <div className="print-only mb-4">
        <p className="text-lg font-semibold">KUbeats — my leads</p>
        <p className="text-sm">
          {user.name}
          {uploadedAt && <> · updated {formatDateTime(uploadedAt)}</>}
          {" · "}
          {leads.length.toLocaleString("en-IN")}{" "}
          {leads.length === 1 ? "lead" : "leads"}
          {/*
            WHICH FILTERS PRODUCED THIS SHEET, named on the sheet itself. A
            printout is read away from the screen that made it, so "180 leads"
            and "11 leads" look like the same document unless the narrowing is
            written down.

            ⚠ BUILT BY `describeLeadFilters()` RATHER THAN A CLAUSE PER FILTER.
            This block used to be one hand-written `{filters.source && …}` per
            filter with a note asking the next person to add one — fine at
            three, and at twelve a filter with no clause is a sheet that is
            narrowed with nothing on the paper to say so. The helper iterates
            `LEAD_FILTER_FIELDS`, so a thirteenth filter names itself here.
          */}
          {filterSummary.length > 0 && (
            <> · filtered by {filterSummary.join(", ")}</>
          )}
        </p>
      </div>

      {leads.length === 0 ? (
        <EmptyState
          title="Nothing to print"
          description="No lead of yours matches those filters. Go back to the list and clear them, or untick a value to widen it."
        />
      ) : (
        <Card>
          <CardContent className="p-0">
            {/*
              Still inside TableFrame, as every table in this app is — the
              `@media print` block in globals.css is what releases its height
              cap and its sticky header for paper. Rendering this one outside
              the frame to "avoid" that would mean a table that scrolls the page
              sideways on screen, and would fail the frame-adoption test.
            */}
            <TableFrame tone="secondary" framed={false}>
              {/*
                ON SCREEN this behaves exactly as the list's table does —
                `min-w-full` plus `whitespace-nowrap` so sixteen columns overflow
                the frame and it scrolls, rather than being squeezed into 1152px
                and wrapping onto three lines each. See the long note on
                `/leads`' own table for why there is no pixel min-width.

                ⚠ AND BOTH ARE RELEASED FOR PAPER, which is the half that is
                specific to this page. A printer has no scrollbar, so on the
                sheet the columns have to FIT: `print:min-w-0` lets the table
                shrink to the page box and `print:whitespace-normal` lets a long
                email wrap inside its cell instead of widening the table past
                the edge of the paper. Landscape (see `data-print-landscape`
                above) is what makes that fit comfortable rather than cramped,
                and `print:text-xs` buys back the width the eight new columns
                cost.
              */}
              <table className="min-w-full text-sm print:min-w-0 print:text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Name
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      City / State
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Source
                    </th>
                    {/* Same position as on the list, so the printout is the
                        screen on paper rather than a second layout to learn. */}
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Program
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Payment Status
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Admission Status
                    </th>
                    {/*
                      THE EIGHT FORMAT COLUMNS (migration 0081), in the SAME
                      ORDER AS THE LIST and between Admission and the contact
                      pair — which is the rule, not a coincidence. A printout
                      whose columns were ordered differently from the screen it
                      was launched from would be a second layout for a rep to
                      learn, read away from the screen that could remind them.

                      The contact pair therefore stays last here too, where a
                      "Hidden" cell is found in one look.
                    */}
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Registration Date
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Form Initiated
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Verification
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Application ID
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Counsellor Status
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Counsellor Name
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Exam Given
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Interview Given
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Mobile
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium whitespace-nowrap print:whitespace-normal">
                      Email
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((lead) => (
                    <tr key={lead.id} className="border-border border-t">
                      <td className="px-3 py-2 font-medium whitespace-nowrap print:whitespace-normal">
                        {lead.name ?? "Unnamed lead"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {[lead.city, lead.state].filter(Boolean).join(", ") || "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.sourceName}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.programs ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.paymentStatus ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.admissionStatus ?? "—"}
                      </td>
                      {/*
                        0081's eight, `?? "—"` apiece and in the list's order.
                        `registrationDate` is printed as the spreadsheet wrote
                        it and goes through no date formatter — it is `text` in
                        0081 because Meritto writes whatever their report
                        author's locale produced, and a formatter handed a string
                        it cannot parse prints "Invalid Date" onto the paper
                        where a perfectly readable value had been.
                      */}
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.registrationDate ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.formInitiated ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.verificationStatus ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.applicationId ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.counsellorStatus ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.counsellorName ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.examGiven ?? "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.interviewGiven ?? "—"}
                      </td>
                      {/*
                        "Hidden" rather than a blank, and it is NOT this page
                        withholding anything: `my_leads()` returned null. The
                        three states a rep has to be able to tell apart are
                        withheld by the admin, absent from the export, and
                        present — and on a printout, which carries no tooltip
                        and no explanation, the difference matters more than it
                        does on screen.
                      */}
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.masked ? "Hidden" : (lead.mobile ?? "—")}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap print:whitespace-normal">
                        {lead.masked ? "Hidden" : (lead.email ?? "—")}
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
        <p className="text-muted-foreground no-print mt-3 text-xs">
          This list was uploaded {formatDateTime(uploadedAt)}. A hidden mobile or
          email was withheld by an admin for that source.
        </p>
      )}
    </div>
  );
}
