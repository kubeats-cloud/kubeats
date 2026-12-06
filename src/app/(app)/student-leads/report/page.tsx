import Link from "next/link";
import { ArrowLeftIcon, FileSpreadsheetIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/states";
import { PrintButton } from "@/components/leads/print-button";
import { DownloadButton } from "@/components/report/export-excel";
import { StudentLeadReportFilters } from "@/components/student-leads/student-lead-report-filters";
import { StudentLeadReportTable } from "@/components/student-leads/student-lead-report-table";
import { listTeamMembers, requireStaff } from "@/lib/admin";
import { permittedCampuses } from "@/lib/campuses";
import { campusLabel } from "@/lib/campus-display";
import { listReps } from "@/lib/closing-report";
import { settled } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { listStudentLeadCatalogue } from "@/lib/student-leads";
import { getStudentLeadReportForPage } from "@/lib/student-lead-report-data";
import { EMPTY_STUDENT_LEAD_CATALOGUE } from "@/lib/validation/student-lead";
import {
  conversionLabel,
  describeRange,
  GROUPING_LABEL,
  readStudentLeadGrouping,
  readStudentLeadReportFilters,
  SLR_PARAM,
  STUDENT_LEAD_METRICS,
  studentLeadReportHref,
  studentLeadReportParams,
  totalOf,
} from "@/lib/student-lead-report";

export const metadata = { title: "Student lead report" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * The student lead report.
 *
 * ⚠ EVERY NUMBER ON IT COMES FROM A FLAG OR A CATEGORY ON THE STATUS ROW,
 * NEVER FROM A STATUS NAME. That is 0090's whole design and 0087's reason for
 * building the two flags: `leads_report()` and `lead_target_achievement()`
 * count with `ilike 'Admitted'` and friends, which is right for MERITTO's
 * vocabulary — this app cannot change it — and wrong for one an admin edits
 * from Settings, where a rename would silently zero a metric for ever. The
 * RPC's proof block asserts the absence of any status literal in its body.
 *
 * ⚠ STAFF-ONLY, THREE TIMES OVER. `/student-leads/report` is in `STAFF_PATHS`
 * so `proxy.ts` turns a rep away at the edge; `requireStaff()` refuses here;
 * and `student_lead_report()` raises `insufficient_privilege` for anybody who
 * is neither an admin nor a team lead. WHICH ROWS a supervisor then sees is
 * `supervises(sl.rep_id)`'s answer inside that DEFINER function and nothing
 * else's — this page applies no scope of its own.
 *
 * ⚠ IT IS NOT IN ANY NAV BAR, and does not need to be. It is reached from a
 * sixth card on `/activity`, which both an admin and a team lead already have
 * — so it costs no slot in a bar `nav.test.ts` pins at 8 / ≤8 / 7. The same
 * distance `/report` and `/institutes/report` sit at.
 *
 * ONE CALL FEEDS ALL THREE RENDERINGS. The RPC returns one row per group; the
 * cards and the grand total are `totalOf()` over those rows rather than
 * separate queries, which is what makes the three incapable of disagreeing.
 */
export default async function StudentLeadReportPage(
  props: PageProps<"/student-leads/report">,
) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return (
      <>
        <PageHeader eyebrow="Report" title="Student lead report" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const params = await props.searchParams;
  const filters = readStudentLeadReportFilters(params);
  const grouping = readStudentLeadGrouping(first(params[SLR_PARAM.groupBy]));

  /*
   * Each wrapped: every helper degrades on its own, but `Promise.all` rejects
   * as a whole if any one rejects, and an unreachable option list should empty
   * one picker rather than replace the report with an error. The same stance
   * `/settings` takes for its six.
   */
  const [result, campuses, members, reps, catalogue] = await Promise.all([
    settled(
      getStudentLeadReportForPage(filters, grouping),
      { ok: false as const, error: "We could not load the student lead report." },
      "student-lead-report:data",
    ),
    settled(permittedCampuses(gate.user), [], "student-lead-report:campuses"),
    settled(listTeamMembers(), [], "student-lead-report:members"),
    settled(listReps(), [], "student-lead-report:reps"),
    settled(
      listStudentLeadCatalogue(),
      EMPTY_STUDENT_LEAD_CATALOGUE,
      "student-lead-report:catalogue",
    ),
  ]);

  const entries = studentLeadReportParams(filters, grouping);
  const exportHref = studentLeadReportHref(
    entries,
    "/api/export/student-lead-report",
  );

  const groups = result.ok ? result.groups : [];
  const total = totalOf(groups);

  return (
    /*
     * ⚠ `data-print-landscape` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
     * The `@media print` block in globals.css declares `@page leads-landscape`
     * and this attribute is what opts the route into it. It is an attribute on
     * THIS route's root rather than a declaration on the bare `@page`, because
     * that media block is global: rotating the unnamed page would rotate the
     * activity exports, the institute tables and every visit report somebody
     * prints, none of which asked for it. Delete either half and the printout
     * silently reverts to portrait with its right-hand columns missing —
     * silently, because nothing on screen changes.
     * `tests/unit/student-lead-report-print.test.ts` asserts both.
     */
    <div data-print-landscape>
      <PageHeader
        eyebrow="Report"
        title="Student lead report"
        description={`${describeRange(filters, formatDate)} · grouped by ${GROUPING_LABEL[
          grouping
        ].toLowerCase()}`}
      />

      <div className="no-print mb-6 flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" className="h-10">
          <Link href="/activity">
            <ArrowLeftIcon className="size-4" aria-hidden />
            Back to Activity
          </Link>
        </Button>
        <PrintButton />
        {groups.length > 0 && (
          <DownloadButton href={exportHref} variant="outline">
            <FileSpreadsheetIcon className="size-4" aria-hidden />
            Export to Excel
          </DownloadButton>
        )}
      </div>

      <StudentLeadReportFilters
        filters={filters}
        grouping={grouping}
        /*
         * ⚠ THE CAMPUS PICKER IS OFFERED TO AN ADMIN ONLY.
         * `permittedCampuses()` returns exactly one campus for a team lead, so
         * the control would offer a single option that changes nothing —
         * which reads as broken. `CampusFilter` hides itself on the same test.
         */
        canFilterCampus={gate.isAdmin && campuses.length > 1}
        campuses={campuses.map((campus) => ({
          id: campus.id,
          label: campusLabel(campus),
          hint: campus.city,
        }))}
        teamLeads={members
          .filter((member) => member.role === "team_lead")
          .map((member) => ({ id: member.id, label: member.name }))}
        reps={reps.map((rep) => ({ id: rep.id, label: rep.name }))}
        programs={catalogue.programs.map((program) => ({
          id: program.id,
          label: program.name,
        }))}
        statuses={catalogue.statuses.map((status) => ({
          id: status.id,
          label: status.name,
          hint: status.category === "open" ? "Open" : "Closed",
        }))}
      />

      {!result.ok ? (
        <div className="mt-6">
          <ErrorState message={result.error} />
        </div>
      ) : groups.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No student leads in scope"
            description="Nothing matches these filters. Widen the date range, or clear a filter above."
          />
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {/*
            THE NINE CARDS, SUMMED FROM THE SAME ROWS THE TABLE RENDERS — not
            a second query. `tone` is read here and nowhere else: the table's
            total row is already bold on a filled background, and colouring a
            bold cell on a tint is where the semantic palette stops being
            legible.
          */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {STUDENT_LEAD_METRICS.map((metric) => (
              <Card key={metric.key}>
                <CardContent className="pt-6">
                  <p className="text-muted-foreground text-xs">{metric.label}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">
                    {total[metric.key].toLocaleString("en-IN")}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {metric.hint}
                  </p>
                </CardContent>
              </Card>
            ))}

            {/*
              The tenth card and the only derived one. It is NOT in
              `STUDENT_LEAD_METRICS` because that list is the columns the RPC
              returns and this is a division the caller performs — keeping it
              out is what lets the table map the list without a special case.
            */}
            <Card>
              <CardContent className="pt-6">
                <p className="text-muted-foreground text-xs">Conversion rate</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {conversionLabel(total)}
                </p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Confirmed admissions as a share of the total. “—” when there
                  is nothing to divide.
                </p>
              </CardContent>
            </Card>
          </div>

          <StudentLeadReportTable groups={groups} grouping={grouping} />
        </div>
      )}
    </div>
  );
}
