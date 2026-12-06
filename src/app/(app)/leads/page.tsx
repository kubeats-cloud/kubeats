import Link from "next/link";
import { redirect } from "next/navigation";
import { PrinterIcon, UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/states";
import { LeadsFilters } from "@/components/leads/leads-filters";
import { LeadsTable } from "@/components/leads/leads-table";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { auditWindow } from "@/lib/audit-pagination";
import { formatDateTime } from "@/lib/dates";
import {
  blankLeadColumns,
  filterLeads,
  leadFilterOptions,
  leadViewParams,
  myLeads,
  readLeadFilters,
  readLeadSort,
  sortLeads,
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
  /*
   * The order, read the same way and validated against the column table:
   * `?sort=mobile` names a real column that deliberately does not sort and
   * `?sort=nonsense` names none, so both fall back to Name ascending rather
   * than producing an unexplained order. See `readLeadSort()`.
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
   * ⚠ WHICH COLUMNS ARE BLANK FOR THIS REP, COMPUTED OVER THE FULL SET AND NOT
   * THE PAGE. That distinction is this line's whole job. Over the fifteen rows
   * about to be rendered, a column would appear and vanish as the reader paged
   * or filtered — a table whose shape moves under them — and a column that is
   * blank on page one is routinely full on page four. Over `leads` it is a
   * stable fact about their snapshot.
   *
   * It is handed to the table as `defaultHidden`, so these columns are folded
   * away but still in the picker and one tick away; the moment an upload
   * carries a value the column stops being hidden for everybody at once, with
   * nothing to switch on. See `blankLeadColumns()`.
   */
  const defaultHidden = blankLeadColumns(leads);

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

  /*
   * ⚠ SORTED BEFORE THE SLICE, AND THE ORDER OF THESE TWO LINES IS THE WHOLE
   * CORRECTNESS OF THE FEATURE. Sorting the page would order each page within
   * itself and leave the pages in their old order — so "sorted by city" would
   * mean the first fifteen names alphabetically, rearranged by city, and page
   * two would start again from a different letter. The reader cannot tell that
   * from a correct sort without paging, which is why it is asserted in
   * `leads-table.test.ts` against a set bigger than a page rather than left to
   * this comment.
   */
  const ordered = sortLeads(filtered, sort);

  const window = auditWindow(first(searchParams.page), ordered.length, PER_PAGE);
  // `to` is inclusive, the way PostgREST's `.range()` wants it, so slice needs
  // the extra one.
  const page = ordered.slice(window.from, window.to + 1);

  // Every row of one snapshot shares a timestamp, so the first row is the
  // whole list's. Read off the unfiltered set: the "as of" line describes the
  // upload, not the filter, and would otherwise disappear on a search that
  // matched nothing.
  const uploadedAt = leads[0]?.uploadedAt ?? null;

  /*
   * ⚠ `leadViewParams()`, NOT `leadFilterParams()` — the filters AND the order.
   * Every link on this screen is built from this one array: the two pager
   * links, the Download PDF link, and (through the panel's own prop) each sort
   * header and Clear all. Building any of them from the filters alone would
   * silently drop the sort — a rep who ordered by city and then turned a page,
   * or printed, would get the default order back with nothing to say why.
   */
  const params = leadViewParams(filters, sort);
  // The printout carries the CURRENT filters and order and no page: it is
  // unpaginated by design, because a rep printing their leads wants all of them
  // and a fifteen-row printout would silently stop at the first page.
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

      <LeadsFilters options={options} filters={filters} sort={sort} />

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
            <LeadsTable
              leads={page}
              filters={filters}
              sort={sort}
              defaultHidden={defaultHidden}
            />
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
