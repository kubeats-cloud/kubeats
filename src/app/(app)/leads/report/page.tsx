import Link from "next/link";
import {
  ArrowLeftIcon,
  FileSpreadsheetIcon,
  TriangleAlertIcon,
  UsersRoundIcon,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/states";
import { PrintButton } from "@/components/leads/print-button";
import { ReportToggle } from "@/components/leads/report-toggle";
import { LeadsReportView } from "@/components/report/leads-report-view";
import { LeadsReportFilterBar } from "@/components/report/leads-report-filters";
import { requireStaff } from "@/lib/admin";
import {
  getLeadsReportScope,
  getLeadsReportV2,
  leadsReportColumnCount,
  leadsReportGroups,
  narrowRowsToReps,
  reconcilesVerification,
} from "@/lib/leads-report-v2";
import {
  describeLeadsReportFilters,
  leadsReportFilterParams,
  leadsReportFiltersActive,
  leadsReportRpcArgs,
  readLeadsReportFilters,
} from "@/lib/validation/leads-report-filters";
import { formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";

export const metadata = { title: "Leads report" };

/** `en-IN` everywhere a figure is printed, so the grouping never drifts. */
const figure = (value: number) => value.toLocaleString("en-IN");

/**
 * Lead volume rep-wise and source-wise: the payment split, the verification
 * buckets, and a column per counsellor status and form-initiation value.
 *
 * ⚠ THERE IS NO CONTACT DETAIL ON THIS PAGE AND NONE IN ITS PAYLOAD. That is
 * not a rendering decision this file makes — `leads_report_v2()` and
 * `leads_report_summary()` (migration 0099) return identifiers, integers and
 * jsonb COUNT MAPS, and there is no email, mobile or lead name in either shape
 * to leave out. It is the difference between a screen that chooses not to show
 * something and a screen that was never sent it, and it is the whole reason a
 * team lead may be here. 0099 §8b asserts the negative in SQL for both.
 *
 * The drill-down is the one place a lead row exists; `lead_rows()` masks email
 * and mobile in SQL for a masked row OR a non-admin caller, so a team lead
 * opening a cell reads names and stages and never a phone number.
 *
 * STAFF-GATED, AND THE GATE IS NOT THE SCOPE. `requireStaff()` decides who may
 * be on the screen; WHICH REPS they see is the RPCs' own
 * `where public.supervises(m.rep_id)` and nobody else's — an admin gets the
 * company, a team lead gets their own reps. Nothing below re-filters by role,
 * for the reason `/activity` states at length. A rep is turned away by
 * `proxy.ts` (`/leads/report` is in `STAFF_PATHS`) before this runs, and would
 * see nothing anyway: the mapping names reps, and the RPCs exclude `is_rep()`.
 *
 * ⚠ RETIRED SOURCES ARE THE RPCs' TO EXCLUDE AND THIS PAGE MUST NOT PUT THEM
 * BACK. All three 0099 functions join `lead_sources` and require `is_active`,
 * because 0095 §A made that the whole meaning of Retire: a retired source's
 * leads reach no rep, so counting them here would promise a rep leads they
 * cannot open. There is no "include retired" control and there must not be one.
 *
 * PRINTED RATHER THAN DOWNLOADED, for the report itself. `@media print` in
 * globals.css plus the browser's own Save-as-PDF is the whole mechanism, so the
 * printout is this same JSX — which is what makes a new counsellor status appear
 * in the PDF with nothing further to wire.
 *
 * ⚠ AND IT PRINTS LANDSCAPE. See `data-print-landscape` below: the old report
 * needed it at SEVEN columns, and this grid is twenty or more.
 */
export default async function LeadsReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return (
      <>
        <PageHeader title="Leads report" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  /*
   * ⚠ THE FILTERS ARE READ ONCE AND USED FOUR TIMES: for the two RPC calls, for
   * the filter bar's own state, for the drill-down the view hands the panel,
   * and for the download links. One reader and one builder, so the screen and
   * every file taken off it cannot answer different questions.
   */
  const filters = readLeadsReportFilters(await searchParams);

  /*
   * ⚠ REP AND TEAM LEAD ARE RESOLVED BEFORE THE REPORT IS READ, because neither
   * is a column on `public.leads`. A lead has a SOURCE, and the mapping names
   * reps — so a rep filter becomes the SOURCES those reps work, intersected
   * with any explicit Source choice, plus a narrowing of the grid's own rows.
   * Both halves or neither: see `LEADS_REPORT_REP_KEY` for what breaks if one
   * ships without the other.
   */
  const scope = await getLeadsReportScope(gate.supabase, filters);
  const rpcArgs = leadsReportRpcArgs(filters, scope.sources);

  const result = await getLeadsReportV2(gate.supabase, rpcArgs, (rows) =>
    narrowRowsToReps(rows, scope.repIds),
  );
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads report" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const { reps, summary, cardSum } = result.model;
  const filtersActive = leadsReportFiltersActive(filters);
  const filterParams = leadsReportFilterParams(filters);
  /*
   * Rendered on PAPER only. There is no filter bar on a printout, so a filtered
   * report would otherwise be indistinguishable from one of the whole snapshot
   * — the same argument the rep's own printed header makes.
   */
  /*
   * How wide the grid is, for the printed note below. Read off the same bands
   * the table renders, so it cannot claim a width the sheet does not have.
   */
  const columnCount = leadsReportColumnCount(leadsReportGroups(result.model));
  const applied = describeLeadsReportFilters(filters, {
    reps: Object.fromEntries(scope.reps.map((rep) => [rep.id, rep.name])),
    teamLeads: Object.fromEntries(
      scope.teamLeads.map((lead) => [lead.id, lead.name]),
    ),
  });

  /*
   * The tiles — the figures somebody opening the screen reads first, and all of
   * them DISTINCT leads rather than sums of the cards.
   *
   * ⚠ "Total admissions" IS NOT IN THIS LIST. It is rendered separately below,
   * because when `admission_available` is false it is not a figure at all — see
   * `AdmissionTile`. Putting it here would mean a tile component that sometimes
   * prints a number and sometimes a sentence, which is how the two states got
   * confused in the first place.
   */
  const tiles: { label: string; value: number; tone?: string }[] = [
    { label: "Leads", value: summary.totalLeads },
    {
      label: "Payment approved",
      value: summary.approved,
      tone: "text-success-subtle-foreground",
    },
    {
      label: "Payment pending",
      value: summary.pending,
      tone: "text-danger-subtle-foreground",
    },
    // Shown only when there is something in it. The client's export carries two
    // payment statuses; a third would otherwise make approved + pending fail to
    // add up with nothing on screen to account for the gap.
    ...(summary.other > 0
      ? [{ label: "Other / not set", value: summary.other }]
      : []),
    {
      label: "Total verified",
      value: summary.totalVerified,
      tone: "text-success-subtle-foreground",
    },
  ];

  /*
   * ⚠ THE RECONCILIATION CHECK, AND IT IS ON THE PAGE RATHER THAN IN A TEST.
   * The five verification buckets PARTITION the total — 0099 writes the fifth
   * as a `not in` remainder precisely so that holds whatever arrives in the
   * column — and Total verified is DERIVED from three of them. If they ever
   * stopped reconciling, every figure here would still render and none of them
   * would be trustworthy. A unit test cannot catch that: it would be a property
   * of the client's data, not of the code. So the page says so.
   */
  const reconciles =
    reconcilesVerification(cardSum) &&
    summary.mobileVerified +
      summary.emailVerified +
      summary.bothVerified +
      summary.notVerified +
      summary.verificationNotSet ===
      summary.totalLeads;

  return (
    /*
      ⚠ `data-print-landscape` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
      The `@media print` block in globals.css declares `@page leads-landscape`
      and maps this attribute onto it with the `page` property. The old report
      needed it at seven columns against portrait's 190mm of usable width; this
      grid is Source, Total, three payment columns, six verification columns and
      then one per counsellor status and form-initiation value — twenty or more
      on the client's data. A printer has no scrollbar, so what does not fit is
      CUT OFF, which is the one failure worse than not shipping the columns at
      all. Both halves are asserted in tests/unit/leads-print.test.ts.
    */
    <div data-print-landscape>
      <PageHeader
        eyebrow={gate.isAdmin ? "Admin" : "Team lead"}
        title="Leads report"
        description={
          gate.isAdmin
            ? "Every rep's lead volume by source, with the payment split, verification, counsellor status and form initiation."
            : "Your reps' lead volume by source, with the payment split, verification, counsellor status and form initiation."
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {/* The other leads report — Target vs Achievement is a sibling
                route and not a seventh nav tab. See `REPORT_TABS`. */}
            <ReportToggle active="leads" />
            {/*
              ⚠ THE SAME QUERY STRING THE SCREEN IS ON, WITH THE PATH SWAPPED.
              The route reads it back through the one shared reader, so the file
              narrows exactly as the page does — there is no second builder and
              nothing to keep in step. An empty query gives the whole report,
              which is what an unfiltered page shows.
            */}
            <Button asChild variant="outline" className="no-print h-10">
              <a
                href={`/api/export/leads-report${
                  filterParams.length > 0
                    ? `?${new URLSearchParams(filterParams).toString()}`
                    : ""
                }`}
                download
              >
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download Excel
              </a>
            </Button>
            <PrintButton />
            {gate.isAdmin && (
              <Button asChild variant="outline" className="no-print h-10">
                <Link href="/leads/manage">
                  <ArrowLeftIcon className="size-4" aria-hidden />
                  Manage leads
                </Link>
              </Button>
            )}
          </div>
        }
      />

      {/* Paper has no page header, so the printout gets its own title line. */}
      <div className="print-only mb-4">
        <p className="text-lg font-semibold">KUbeats — leads report</p>
        <p className="text-sm">
          {gate.user.name} · generated {formatDateTime(new Date())}
        </p>
        {/*
          ⚠ ON PAPER ONLY, AND IT IS NOT DECORATION. There is no filter bar on a
          printout, so a filtered report is otherwise indistinguishable from one
          of the whole snapshot — a client reading a PDF of one rep's figures
          would have no way to know it was not the company's. The rep's own
          printed header carries the same line for the same reason.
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
      <LeadsReportFilterBar
        filters={filters}
        options={summary.filterOptions}
        reps={scope.reps}
        teamLeads={scope.teamLeads}
      />

      {reps.length === 0 ? (
        <EmptyState
          icon={UsersRoundIcon}
          title="Nothing to report yet"
          description={
            filtersActive
              ? "No representative matches these filters. Clear one and try again."
              : gate.isAdmin
                ? "This fills in once a lead list has been uploaded and at least one source is mapped to a rep."
                : "This fills in once an admin has mapped a lead source to one of your reps."
          }
        />
      ) : (
        <>
          <Card className="mb-6">
            <CardContent className="flex flex-wrap items-baseline gap-x-10 gap-y-3 pt-6">
              {tiles.map((tile) => (
                <div key={tile.label}>
                  <p
                    className={cn(
                      "text-2xl font-semibold tabular-nums",
                      tile.tone,
                    )}
                  >
                    {figure(tile.value)}
                  </p>
                  <p className="text-muted-foreground text-xs">{tile.label}</p>
                </div>
              ))}

              <AdmissionTile
                value={summary.admission}
                available={summary.admissionAvailable}
              />

              <div>
                <p className="text-2xl font-semibold tabular-nums">
                  {summary.reps}
                </p>
                <p className="text-muted-foreground text-xs">
                  {summary.reps === 1 ? "rep" : "reps"} with a mapped source
                </p>
              </div>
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
                The verification columns do not add up to the lead totals on this
                report. Please report this — the five buckets should always sum
                to Total.
              </span>
            </p>
          )}

          <LeadsReportView
            model={result.model}
            filters={rpcArgs}
            filterParams={filterParams}
            repFiltered={scope.repIds.length > 0}
          />

          {/*
            ⚠ PRINT-ONLY, AND IT NAMES THE ARTEFACT THAT ALWAYS FITS. This grid
            is Source, Total, three payment columns, six verification columns
            and then one per counsellor status and per form-initiation value —
            twenty-three on the client's current data and growing whenever
            their report author adds a value. The @media print block tightens
            the type and releases the frozen columns' reserved widths, which
            buys room; it cannot promise room, and a printer has no scrollbar,
            so past some width columns are CUT OFF silently. Saying so on the
            sheet, beside the name of the download that has every column, is
            the honest answer. See the leads-landscape rule in globals.css.
          */}
          <p className="print-only mt-4 text-xs">
            {columnCount} columns. If any are missing from the right-hand edge
            of this sheet, use Download Excel on the report — it carries every
            column whatever the width.
          </p>

          <p className="text-muted-foreground no-print mt-4 text-xs">
            A source mapped to a rep with no leads in the current list shows as
            zero rather than disappearing. Retired sources are excluded
            entirely, because their leads reach no rep. Masked sources count
            exactly as unmasked ones do — masking hides a lead&rsquo;s contact
            detail, not the lead. The five verification buckets add up to Total;
            Total verified is the first three of them, so a lead with at least
            one channel verified is counted once.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Total admissions — a figure, or the reason there is no figure.
 *
 * ⚠ THE WHOLE OF LOCKED DECISION 2, AND IT READS THE BOOLEAN RATHER THAN THE
 * COUNT. The client's fourteen-column export carries no Admission Status
 * column, so `leads.admission_status` is null on all 80,012 rows and no
 * predicate could make this non-zero — `validation/lead.ts` records why
 * guessing a heading for it would be worse, and migration 0098 refused to point
 * the count at `payment_status` to make the zero go away.
 *
 * A zero that means "no data" and a zero that means "nobody was admitted" are
 * indistinguishable on a tile. That is not a hypothetical: it is exactly how
 * 0082's broken Verified predicate read a wrong figure for two migrations
 * behind an explanation that had already been written for the right one. So
 * this prints a sentence instead, and `leads_report_summary.admission_available`
 * — "does any in-scope lead carry a non-blank admission status at all", not "is
 * the count greater than zero" — is what decides which.
 *
 * ⚠ AND IT TURNS ITSELF ON. The day their export grows the column the boolean
 * becomes true and this becomes a figure, with no migration and no code change.
 * A snapshot where the column IS populated and nobody is admitted is a true 0
 * and renders as 0, which is the case the boolean exists to tell apart.
 */
function AdmissionTile({
  value,
  available,
}: {
  value: number;
  available: boolean;
}) {
  if (!available) {
    return (
      <div className="max-w-[16rem]">
        <p className="text-muted-foreground text-lg font-semibold">
          Data Not Available
        </p>
        <p className="text-muted-foreground text-xs">
          Total admissions — the uploaded list carries no Admission Status
          column
        </p>
      </div>
    );
  }

  return (
    <div>
      <p className="text-success-subtle-foreground text-2xl font-semibold tabular-nums">
        {figure(value)}
      </p>
      <p className="text-muted-foreground text-xs">Total admissions</p>
    </div>
  );
}
