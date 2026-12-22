import Link from "next/link";
import { ArrowLeftIcon, FileSpreadsheetIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/states";
import { DownloadButton } from "@/components/report/export-excel";
import { VisitActivityFilterBar } from "@/components/report/visit-activity-filters";
import { VisitActivityView } from "@/components/report/visit-activity-view";
import { getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { listStatusCatalogue } from "@/lib/statuses";
import { TYPE_LABELS } from "@/lib/validation/institute";
import { getVisitActivityReport } from "@/lib/visit-activity-report";
import {
  describeVisitActivityFilters,
  readVisitActivityFilters,
  visitActivityExportHref,
  visitActivityFiltersActive,
} from "@/lib/validation/visit-activity-filters";

export const metadata = { title: "Visit Activity Report" };

/**
 * The rep's Visit Activity Report — More → Visit Activity Report.
 *
 * ⚠ IT IS A REP'S SCREEN AND IT IS IN NO PATH LIST, which is the same shape
 * `/report` has. `proxy.ts` does not gate it, because the `(app)` layout's own
 * `getCurrentUser()` is the session gate and WHICH ROWS appear is migration
 * 0106's business: the function guards on `is_rep()`, derives the rep from
 * `auth.uid()` and takes no member id, so there is nothing a URL could say that
 * would widen it. Putting the route in `REP_ONLY_PATHS` would redirect a
 * supervisor who typed it rather than telling them what the screen is, and
 * `nav-groups.test.ts` asserts no More row is admin- or staff-gated.
 *
 * ⚠ SO THE ROLE CHECK HERE IS WORDING, NOT SECURITY. A non-rep gets a sentence
 * explaining whose report this is instead of the RPC's 42501 rendered as a load
 * failure — the same courtesy `/report` extends by redirecting an admin to
 * `/team/report`. There is no team-wide equivalent of this report to redirect
 * to, so it says so and offers the way back.
 *
 * ⚠ `profileStatus` IS CHECKED, NOT JUST THE SESSION. `getCurrentUser()` falls
 * back to role "rep" when the profile cannot be read, and an unreadable profile
 * must not quietly become a working rep — the report would come back empty, or
 * refused, with nothing on screen to say which. The same test `requireAdmin()`
 * and `requireStaff()` both make.
 *
 * ⚠ ONE READ FOR THE WHOLE TABLE, AND NO PAGER. A rep holds a handful of
 * institutes — the registry is `registered_by = v_me` — and this report narrows
 * that further to the ones they have actually visited, so the page is a few
 * dozen rows at the very most. Paging it would mean a page parameter in the URL,
 * a window in SQL and a second question about whether the download covers the
 * page or the report; one read means the table, the drill-down and the .xlsx all
 * come from the same payload and cannot disagree.
 *
 * ⚠ THE FILTERS ARE READ ONCE AND USED FOUR TIMES: for the RPC, for the filter
 * bar's draft, for the drill-down the view hands the panel, and for the download
 * link. One reader and one builder, so the screen and the file taken off it
 * cannot answer different questions.
 */
export default async function VisitActivityReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    return (
      <>
        <PageHeader title="Visit Activity Report" />
        <ErrorState message="Your session has expired. Please sign in again." />
      </>
    );
  }
  if (user.profileStatus !== "ready") {
    return (
      <>
        <PageHeader title="Visit Activity Report" />
        <ErrorState message="We could not read your profile just now. Please try again in a moment." />
      </>
    );
  }
  if (user.role !== "rep") {
    return (
      <>
        <PageHeader
          title="Visit Activity Report"
          description="A representative's own visit history."
        />
        <ErrorState message="This report shows one representative's own institute visits, so there is nothing here for a supervisor account. The team's field activity is on Review and on the Daily Field Activity report." />
      </>
    );
  }

  const params = await searchParams;
  const filters = readVisitActivityFilters(params);

  const supabase = await createClient();

  /*
   * TWO READS, IN PARALLEL, AND NEITHER DERIVED FROM THE OTHER. The report is
   * the rows; the catalogue is the status picker's options, which must be the
   * live vocabulary rather than the statuses that happen to appear in this
   * rep's own history — a filter offering only what is already on screen is a
   * filter that can never change the answer.
   */
  const [report, catalogue] = await Promise.all([
    getVisitActivityReport(supabase, filters),
    listStatusCatalogue(),
  ]);

  const statuses = catalogue
    .filter((status) => status.isActive)
    .map((status) => status.status);

  const applied = describeVisitActivityFilters(filters, TYPE_LABELS);
  const filtered = visitActivityFiltersActive(filters);

  return (
    <>
      <PageHeader
        eyebrow="My workspace"
        title="Visit Activity Report"
        description="Every institute you have visited, one row each: all your visit dates, how many visits, the latest visit and its status, your first check-in, your last check-out and what is owed next."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="ghost" className="h-10">
              <Link href="/more">
                <ArrowLeftIcon className="size-4" aria-hidden />
                More
              </Link>
            </Button>
            {/*
              ⚠ THE DOWNLOAD CARRIES THE SCREEN'S OWN QUERY STRING. It is this
              page's URL with the export path swapped in, read back through the
              one filter reader — so "the file reflects the active search and
              filters" is structural rather than remembered. `DownloadButton` is
              the shared control and brings the single-flight guard with it: the
              endpoint answers with `Content-Disposition: attachment`, so this is
              a plain link and the page stays exactly where it was.
            */}
            <DownloadButton
              href={visitActivityExportHref(filters)}
              variant="outline"
              disabled={report.ok && report.data.rows.length === 0}
            >
              <FileSpreadsheetIcon className="size-4" aria-hidden />
              Download Excel
            </DownloadButton>
          </div>
        }
      />

      <VisitActivityFilterBar filters={filters} statuses={statuses} />

      {!report.ok ? (
        <ErrorState message={report.error} />
      ) : report.data.rows.length === 0 ? (
        /*
          ⚠ TWO DIFFERENT EMPTIES, AND TELLING THEM APART IS THE WHOLE POINT. "No
          visits yet" and "no visit matches these filters" look identical on a
          grid and mean opposite things — one is a rep who has not started, the
          other is a filter to clear. A reader who cannot tell which clears the
          filters they need or waits for data that is already there.
        */
        <EmptyState
          title={filtered ? "Nothing matches these filters" : "No visits logged yet"}
          description={
            filtered
              ? "No institute you have visited matches the search, type, status or date range above. Clear the filters to see your whole history."
              : "Once you log a visit it appears here, with every visit date for that institute. Plan a visit from your dashboard to get started."
          }
        />
      ) : (
        <div className="space-y-4">
          <p className="text-muted-foreground text-xs">
            Showing {applied.join("; ")}.
          </p>
          <VisitActivityView
            rows={report.data.rows}
            total={report.data.total}
            filters={filters}
          />
        </div>
      )}
    </>
  );
}
