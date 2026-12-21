import Link from "next/link";
import {
  ArrowLeftIcon,
  BuildingIcon,
  FileSpreadsheetIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/states";
import { PrintButton } from "@/components/leads/print-button";
import { RegisteredInstitutesFilterBar } from "@/components/report/registered-institutes-filters";
import { RegisteredInstitutesView } from "@/components/report/registered-institutes-view";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth";
import { formatDateTime } from "@/lib/dates";
import {
  NOT_PROVIDED,
  REGISTERED_INSTITUTES_PAGE_SIZE,
  buildRepSummary,
  figure,
  getRegisteredInstituteRows,
  getRegisteredInstitutesBreakdown,
  getRegisteredInstitutesSummary,
  registeredInstitutesLabels,
  registeredInstitutesOptions,
  registeredInstitutesReconcile,
} from "@/lib/registered-institutes";
import {
  REGISTERED_INSTITUTES_SORTS,
  describeRegisteredInstitutesFilters,
  readRegisteredInstitutesFilters,
  readRegisteredInstitutesPage,
  readRegisteredInstitutesSort,
  registeredInstitutesExportHref,
  registeredInstitutesFiltersActive,
  registeredInstitutesPageHref,
  registeredInstitutesRpcArgs,
  registeredInstitutesSortHref,
} from "@/lib/validation/registered-institutes-filters";

export const metadata = { title: "Registered Institutes Report" };

/**
 * The Registered Institutes Report — Admin → Activity & Reports.
 *
 * ⚠ IT IS NOT STAFF-GATED, AND THAT IS THE DIFFERENCE FROM `/leads/report`. The
 * client's section 10 asks for three audiences — an admin sees all five
 * campuses, a team lead sees the institutes of the reps on their own team, and a
 * REPRESENTATIVE SEES THEIR OWN — so a rep is a legitimate reader here and
 * `requireStaff()` would turn their report into an error page. The route is
 * therefore deliberately absent from `STAFF_PATHS` and from `STAFF_PATTERNS`
 * (whose one entry is anchored at `/institutes/report`), so nothing in
 * `proxy.ts` turns a rep away.
 *
 * ⚠ THE GATE IS NOT THE SCOPE, AND HERE THE SCOPE IS ENTIRELY SQL'S. This page
 * checks only that there is a readable session; WHICH INSTITUTES appear is
 * migration 0102's own `public.supervises()`, called once per distinct owner,
 * plus the explicit `is_admin()` clause that admits the unowned rows. Nothing
 * below re-filters by role, and nothing below could: the three RPCs are SECURITY
 * DEFINER and hand back exactly what the caller is entitled to.
 *
 * ⚠ `profileStatus` IS CHECKED, NOT JUST THE SESSION. `getCurrentUser()` falls
 * back to role "rep" when the profile cannot be read, and an unreadable profile
 * must not quietly become a working rep with somebody else's scope. The same
 * test `requireAdmin()` and `requireStaff()` both make, for the same reason.
 *
 * ⚠ THREE READS, IN PARALLEL, AND NONE DERIVED FROM ANOTHER. The cards are
 * per-institute aggregates, the representative summary is per owner, and the
 * table is one page of rows — three different questions over the same filtered
 * set. `Promise.all` because none depends on the others, and deriving the cards
 * from the page of rows would be arithmetic over fifty of several thousand.
 *
 * ⚠ THE RECONCILIATION CHECK IS ON THE PAGE RATHER THAN IN A TEST. See
 * `registeredInstitutesReconcile()`: the failure it guards is SILENT, every
 * figure would still render, and a unit test cannot catch it because it would be
 * a property of the client's data rather than of this code.
 *
 * PRINTED AS WELL AS DOWNLOADED. `@media print` in globals.css plus the
 * browser's own Save-as-PDF is the whole mechanism, so the printout is this same
 * JSX — and it prints LANDSCAPE, because twenty-four columns against portrait's
 * 190mm of usable width would be cut off at the right-hand edge with nothing on
 * the sheet to say so.
 */
export default async function RegisteredInstitutesReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    return (
      <>
        <PageHeader title="Registered Institutes Report" />
        <ErrorState message="Your session has expired. Please sign in again." />
      </>
    );
  }
  if (user.profileStatus !== "ready") {
    return (
      <>
        <PageHeader title="Registered Institutes Report" />
        <ErrorState message="We could not read your profile just now. Please try again in a moment." />
      </>
    );
  }

  const params = await searchParams;

  /*
   * ⚠ THE FILTERS ARE READ ONCE AND USED FIVE TIMES: for the three RPC calls,
   * for the filter bar's own draft, for the drill-down the view hands the panel,
   * and for every link on the page (the sort headers, the pager and the
   * download). One reader and one builder, so the screen and every file taken
   * off it cannot answer different questions.
   */
  const filters = readRegisteredInstitutesFilters(params);
  const sort = readRegisteredInstitutesSort(params);
  const page = readRegisteredInstitutesPage(params);
  const rpcArgs = registeredInstitutesRpcArgs(filters);

  const supabase = await createClient();

  const [summaryResult, repsResult, rowsResult] = await Promise.all([
    getRegisteredInstitutesSummary(supabase, rpcArgs),
    getRegisteredInstitutesBreakdown(supabase, "rep", rpcArgs),
    getRegisteredInstituteRows(supabase, rpcArgs, {
      sort: sort.key,
      dir: sort.dir,
      limit: REGISTERED_INSTITUTES_PAGE_SIZE,
      offset: (page - 1) * REGISTERED_INSTITUTES_PAGE_SIZE,
    }),
  ]);

  if (!summaryResult.ok) {
    return (
      <>
        <PageHeader title="Registered Institutes Report" />
        <ErrorState message={summaryResult.error} />
      </>
    );
  }
  if (!repsResult.ok) {
    return (
      <>
        <PageHeader title="Registered Institutes Report" />
        <ErrorState message={repsResult.error} />
      </>
    );
  }
  if (!rowsResult.ok) {
    return (
      <>
        <PageHeader title="Registered Institutes Report" />
        <ErrorState message={rowsResult.error} />
      </>
    );
  }

  const summary = summaryResult.data;
  const options = registeredInstitutesOptions(summary.filter_options);
  const { reps, grandTotal } = buildRepSummary(repsResult.data);
  const { rows, total } = rowsResult.data;

  const filtersActive = registeredInstitutesFiltersActive(filters);
  const applied = describeRegisteredInstitutesFilters(
    filters,
    registeredInstitutesLabels(options),
  );
  const reconciles = registeredInstitutesReconcile(summary, grandTotal);
  const pages = Math.max(1, Math.ceil(total / REGISTERED_INSTITUTES_PAGE_SIZE));

  /*
   * ⚠ THE SORT LINKS ARE BUILT HERE AND HANDED DOWN AS DATA, because a server
   * page cannot pass a function to a client component. One builder
   * (`registeredInstitutesSortHref`) and one list (`REGISTERED_INSTITUTES_SORTS`,
   * which is migration 0102 §6's own whitelist), so a header cannot point at a
   * key the SQL would silently ignore.
   */
  const sortHrefs = Object.fromEntries(
    REGISTERED_INSTITUTES_SORTS.map((key) => [
      key,
      registeredInstitutesSortHref(key, sort, filters, page),
    ]),
  );

  /**
   * The client's seven cards, in the client's own order.
   *
   * ⚠ "Total Approximate Class 12 Students" IS NOT IN THIS LIST. It is rendered
   * separately below, because a null there is not a figure at all — see
   * `Class12Card`. Putting it here would mean a card component that sometimes
   * prints a number and sometimes a sentence, which is how the two states get
   * confused.
   */
  const cards: { label: string; value: number; tone?: string }[] = [
    { label: "Total Registered Institutes", value: summary.total_institutes },
    { label: "Total Schools", value: summary.schools },
    { label: "Total Coaching Institutes", value: summary.coaching },
    { label: "Total Consultants", value: summary.consultants },
    {
      label: "Total Assigned",
      value: summary.assigned,
      tone: "text-success-subtle-foreground",
    },
    {
      label: "Total Unassigned",
      value: summary.unassigned,
      tone: summary.unassigned > 0 ? "text-warning-subtle-foreground" : undefined,
    },
  ];

  const role =
    user.role === "admin" ? "Admin" : user.role === "team_lead" ? "Team lead" : "Representative";

  return (
    /*
      ⚠ `data-print-landscape` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS. The
      `@media print` block in globals.css declares `@page leads-landscape` and
      maps this attribute onto it with the `page` property. This table is
      twenty-four columns; a printer has no scrollbar, so what does not fit is
      CUT OFF, which is the one failure worse than not shipping the columns at
      all.
    */
    <div data-print-landscape>
      <PageHeader
        eyebrow={`${role} · Activity & Reports`}
        title="Registered Institutes Report"
        description={
          user.role === "admin"
            ? "Every registered institute across all five campuses, with its full registration detail and current status."
            : user.role === "team_lead"
              ? "Every institute registered to the representatives on your team, with its full registration detail and current status."
              : "Every institute assigned to you, with its full registration detail and current status."
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {/*
              ⚠ THE SAME QUERY STRING THE SCREEN IS ON, WITH THE PATH SWAPPED.
              The route reads it back through the one shared reader, so the file
              narrows exactly as the page does — there is no second builder and
              nothing to keep in step. An empty query gives the whole report,
              which is what an unfiltered page shows.
            */}
            <Button asChild variant="outline" className="no-print h-10">
              <a
                href={registeredInstitutesExportHref(filters, sort)}
                download
              >
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download Excel
              </a>
            </Button>
            <PrintButton />
            <Button asChild variant="outline" className="no-print h-10">
              <Link href="/institutes">
                <ArrowLeftIcon className="size-4" aria-hidden />
                Institutes
              </Link>
            </Button>
          </div>
        }
      />

      {/* Paper has no page header, so the printout gets its own title line. */}
      <div className="print-only mb-4">
        <p className="text-lg font-semibold">
          KUbeats — Registered Institutes Report
        </p>
        <p className="text-sm">
          {user.name} · generated {formatDateTime(new Date())}
        </p>
        {/*
          ⚠ ON PAPER ONLY, AND IT IS NOT DECORATION. There is no filter bar on a
          printout, so a filtered report is otherwise indistinguishable from one
          of the whole registry — a client reading a PDF of one campus's
          institutes would have no way to know it was not the university's.
        */}
        {applied.length > 0 && (
          <p className="text-sm">Filtered by {applied.join("; ")}</p>
        )}
      </div>

      {/*
        ⚠ ABOVE THE EMPTY STATE RATHER THAN INSIDE THE RESULTS BRANCH. A filter
        that matches nothing produces an empty report, and a bar rendered only
        when there are rows would vanish at exactly the moment a reader needs it
        to undo what they just did.
      */}
      <RegisteredInstitutesFilterBar filters={filters} options={options} />

      {summary.total_institutes === 0 ? (
        <EmptyState
          icon={BuildingIcon}
          title="Nothing to report yet"
          description={
            filtersActive
              ? "No institute matches these filters. Clear one and try again."
              : user.role === "rep"
                ? "This fills in once you have registered an institute."
                : "This fills in once a representative has registered an institute."
          }
        />
      ) : (
        <>
          <Card className="mb-6">
            <CardContent className="flex flex-wrap items-baseline gap-x-10 gap-y-3 pt-6">
              {cards.map((card) => (
                <div key={card.label}>
                  <p
                    className={[
                      "text-2xl font-semibold tabular-nums",
                      card.tone ?? "",
                    ].join(" ")}
                  >
                    {figure(card.value)}
                  </p>
                  <p className="text-muted-foreground text-xs">{card.label}</p>
                </div>
              ))}

              <Class12Card value={summary.class12_students} />
            </CardContent>
          </Card>

          {!reconciles && (
            /*
              Should never render. It is here rather than trusted for the reason
              the drill-down's own mismatch warning is: the failure it guards is
              SILENT, and a client who spots a column of figures that do not add
              up before we do has no way to tell which of them is wrong.
            */
            <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground mb-6 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
              <TriangleAlertIcon
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden
              />
              <span>
                The figures on this report do not add up — schools, coaching and
                consultants should sum to the total, assigned plus unassigned
                should sum to the total, and so should the Representative-Wise
                Summary. Please report this.
              </span>
            </p>
          )}

          <RegisteredInstitutesView
            rows={rows}
            reps={reps}
            grandTotal={grandTotal}
            sort={sort}
            sortHrefs={sortHrefs}
            filters={filters}
            rpcArgs={rpcArgs}
            total={total}
          />

          {pages > 1 && (
            /*
              ⚠ LINKS, NOT BUTTONS, AND THE PAGE IS IN THE URL. The table is
              server-paginated, so turning a page IS a navigation — which means
              it works with JavaScript off, can be opened in a new tab, and can
              be sent to somebody. `no-print` because paper has no next page to
              go to; the printout carries whatever page is on screen, and the
              note below points at the download for the rest.
            */
            <nav
              aria-label="Institute pages"
              className="no-print mt-4 flex items-center justify-between gap-2"
            >
              <span className="text-muted-foreground text-xs">
                Page {page} of {figure(pages)} · {figure(total)} institutes
              </span>
              <div className="flex gap-2">
                <Button
                  asChild={page > 1}
                  variant="outline"
                  className="h-10"
                  disabled={page <= 1}
                >
                  {page > 1 ? (
                    <Link
                      href={registeredInstitutesPageHref(page - 1, sort, filters)}
                    >
                      Previous
                    </Link>
                  ) : (
                    <span>Previous</span>
                  )}
                </Button>
                <Button
                  asChild={page < pages}
                  variant="outline"
                  className="h-10"
                  disabled={page >= pages}
                >
                  {page < pages ? (
                    <Link
                      href={registeredInstitutesPageHref(page + 1, sort, filters)}
                    >
                      Next
                    </Link>
                  ) : (
                    <span>Next</span>
                  )}
                </Button>
              </div>
            </nav>
          )}

          <p className="print-only mt-4 text-xs">
            Twenty-four columns, {figure(total)} institutes, page {page} of{" "}
            {figure(pages)}. If columns are missing from the right-hand edge of
            this sheet, or you need every page, use Download Excel — it carries
            every column and every matching record on four sheets.
          </p>

          <p className="text-muted-foreground no-print mt-4 text-xs">
            Read live from the institute registry: a newly registered institute
            appears here on the next load, an edit is reflected, and a
            reassignment moves the institute to the new representative&rsquo;s
            counts. Missing optional information reads &ldquo;{NOT_PROVIDED}
            &rdquo;. A missing Class 12 student count is left blank rather than
            counted as zero, so a total is never inflated by a figure nobody
            recorded. Deleted institutes are excluded.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Total Approximate Class 12 Students — a figure, or the reason there is no
 * figure.
 *
 * ⚠ IT READS THE NULL RATHER THAN THE COUNT, AND THAT IS THE CLIENT'S RULE MADE
 * VISIBLE. A missing Class 12 count is null, never 0 — `institute_class12_total()`
 * in migration 0102 §2 is the one place that distinction is made, and `sum()`
 * over it returns NULL when no institute in the filtered set recorded a count at
 * all.
 *
 * A zero that means "nobody recorded a count" and a zero that means "there are
 * no Class 12 students" are indistinguishable on a card. That is not a
 * hypothetical: the leads report's `AdmissionTile` exists for exactly this
 * failure, and migration 0098 is the record of a wrong figure sitting behind a
 * right-looking explanation for two migrations. So this prints a sentence
 * instead.
 *
 * ⚠ AND A TRUE ZERO STILL RENDERS AS 0. A filtered set in which every institute
 * recorded its Class 12 streams and all of them are empty is a real 0, and that
 * is the case the null exists to tell apart.
 */
function Class12Card({ value }: { value: number | null }) {
  if (value === null) {
    return (
      <div className="max-w-[16rem]">
        <p className="text-muted-foreground text-lg font-semibold">
          {NOT_PROVIDED}
        </p>
        <p className="text-muted-foreground text-xs">
          Total Approximate Class 12 Students — no institute in this selection
          records a count
        </p>
      </div>
    );
  }

  return (
    <div>
      <p className="text-2xl font-semibold tabular-nums">{figure(value)}</p>
      <p className="text-muted-foreground text-xs">
        Total Approximate Class 12 Students
      </p>
    </div>
  );
}
