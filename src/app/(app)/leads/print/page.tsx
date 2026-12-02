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
import { filterLeads, leadFilterParams, type LeadFilters } from "@/lib/leads";
import { myLeads } from "@/lib/leads";

export const metadata = { title: "Leads — print" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * THE WIDTH OF THESE TWO SCREENS, WHICH IS A BREAKOUT AND HAS TO BE.
 *
 * ⚠ THE SHELL CANNOT BE CHANGED FOR THIS. `src/app/(app)/layout.tsx` gives a REP
 * a phone column at every width (`max-w-2xl`, no `md:` override) and opens up
 * only for an admin. That is a deliberate rule and this is the one rep screen
 * that cannot live inside it: eight columns of contact detail need about 1050px
 * and the column offers 632, so Mobile and Email sat off the right-hand edge of
 * a scroll box on a desktop monitor with three hundred pixels of white space
 * either side of it. Widening the shell would widen Dashboard, Institutes, Log
 * Visit, Pending and Targets with it.
 *
 * So the page steps OUT of the column instead: centred on the viewport with
 * `left-1/2` and `-translate-x-1/2` — `left`'s percentage resolves against the
 * containing block's CONTENT box, which the shell has already centred, so the
 * two cancel and this lands on the viewport's own midline — then capped at
 * `72rem`, the same `max-w-6xl` the admin shell uses, so a leads table and an
 * admin table are the same width on the same monitor.
 *
 * That cap is 1152px, so Pass 3's Program column still fits inside it on a
 * desktop monitor; the frame scrolls on anything narrower, which is where a
 * scroll box is the right answer rather than a shell change.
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
 * paginated printout would silently stop at row fifteen. `myLeads()` already
 * returns the rep's whole set — `src/lib/leads.ts` bounds that deliberately —
 * so this renders every row and lets the printer break the pages.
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
  // ⚠ READ HERE OR THE DOWNLOAD IS A DIFFERENT SELECTION FROM THE SCREEN. The
  // list carries every filter into this page's query string via
  // `leadFilterParams()`; a parameter that arrives and is not read would mean a
  // rep filtering to one program and printing all of them, with nothing on the
  // sheet to say so. Program is read the same way source is, for that reason.
  const filters: LeadFilters = {
    q: first(searchParams.q) ?? "",
    source: first(searchParams.source) ?? "",
    program: first(searchParams.program) ?? "",
  };

  const result = await myLeads();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const leads = filterLeads(result.leads, filters);
  // Off the UNFILTERED set: the "updated" line describes the upload, not the
  // filter, and would otherwise vanish on a search that matched nothing.
  const uploadedAt = result.leads[0]?.uploadedAt ?? null;
  const backHref = (() => {
    const params = leadFilterParams(filters);
    const query = new URLSearchParams(params).toString();
    return query ? `/leads?${query}` : "/leads";
  })();

  return (
    <div className={WIDE}>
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
            written down. Every filter in `LeadFilters` therefore gets a clause
            here.
          */}
          {(filters.q || filters.source || filters.program) && (
            <>
              {" · filtered"}
              {filters.source && <> by source “{filters.source}”</>}
              {filters.program && <> by program “{filters.program}”</>}
              {filters.q && <> by name “{filters.q}”</>}
            </>
          )}
        </p>
      </div>

      {leads.length === 0 ? (
        <EmptyState
          title="Nothing to print"
          description="No lead of yours matches those filters. Go back and clear the search or choose another source or program."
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
              <table className="w-full text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Name
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      City / State
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Source
                    </th>
                    {/* Same position as on the list, so the printout is the
                        screen on paper rather than a second layout to learn. */}
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Program
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Payment Status
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Admission Status
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Mobile
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">
                      Email
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((lead) => (
                    <tr key={lead.id} className="border-border border-t">
                      <td className="px-3 py-2 font-medium">
                        {lead.name ?? "Unnamed lead"}
                      </td>
                      <td className="px-3 py-2">
                        {[lead.city, lead.state].filter(Boolean).join(", ") || "—"}
                      </td>
                      <td className="px-3 py-2">{lead.sourceName}</td>
                      <td className="px-3 py-2">{lead.programs ?? "—"}</td>
                      <td className="px-3 py-2">{lead.paymentStatus ?? "—"}</td>
                      <td className="px-3 py-2">{lead.admissionStatus ?? "—"}</td>
                      {/*
                        "Hidden" rather than a blank, and it is NOT this page
                        withholding anything: `my_leads()` returned null. The
                        three states a rep has to be able to tell apart are
                        withheld by the admin, absent from the export, and
                        present — and on a printout, which carries no tooltip
                        and no explanation, the difference matters more than it
                        does on screen.
                      */}
                      <td className="px-3 py-2">
                        {lead.masked ? "Hidden" : (lead.mobile ?? "—")}
                      </td>
                      <td className="px-3 py-2">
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
