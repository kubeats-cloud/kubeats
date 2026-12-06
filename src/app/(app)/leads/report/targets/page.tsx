import { FileSpreadsheetIcon, TargetIcon, UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState } from "@/components/states";
import { DownloadButton } from "@/components/report/export-excel";
import { PrintButton } from "@/components/leads/print-button";
import { ReportToggle } from "@/components/leads/report-toggle";
import { TargetReportFilters } from "@/components/leads/target-report-filters";
import { TargetRepList } from "@/components/leads/target-rep-list";
import { TargetSummaryCards } from "@/components/leads/target-summary-cards";
import { listTeamMembers, requireStaff } from "@/lib/admin";
import { permittedCampuses } from "@/lib/campuses";
import { campusLabel, resolveCampusFilter } from "@/lib/campus-display";
import { listReps } from "@/lib/closing-report";
import { listLeadProgramNames } from "@/lib/leads";
import {
  getLastLeadUpload,
  getLeadTargetAchievement,
  listTargetAdmissionYears,
  listTargetPrograms,
} from "@/lib/lead-targets";
/*
 * ⚠ `programSuggestions()` IS PASS 2'S AND IS REUSED RATHER THAN RE-DERIVED.
 * It already answers exactly the question this filter asks — the targets' own
 * spellings first, then the leads', de-duplicated case-insensitively — and it
 * answers it for Manage Targets' programme input too. Two copies of that rule
 * would be two chances for the admin's picker and the reader's filter to offer
 * differently-folded lists of the same programmes.
 */
import {
  currentAdmissionYear,
  parseAdmissionYear,
  programSuggestions,
} from "@/lib/lead-target-form";
import {
  TARGET_PARAM,
  describeTargetScope,
  targetFilterParams,
  type TargetReportFilterValues,
} from "@/lib/lead-target-report";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Target vs achievement" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Target vs Achievement: what each rep committed to this intake year, beside
 * what the current leads snapshot has actually produced.
 *
 * ⚠ A SIBLING ROUTE, AND IT INHERITS ITS GATE RATHER THAN DECLARING ONE.
 * `STAFF_PATHS` in `nav.ts` holds `/leads/report`, and `matches()` is
 * prefix-based with a `/` boundary — so `proxy.ts` turns a REP away from
 * everything under it, this route included, with no new entry in any path list.
 * `requireStaff()` below is the second layer and `lead_target_achievement()`'s
 * own staff check is the third. Pass 2's `/leads/manage/targets` inherits the
 * ADMIN gate the same way, which is why the leads subtree is now split five
 * ways and still has no entry per leaf.
 *
 * ⚠ THE GATE IS NOT THE SCOPE, and nothing here re-filters by role. The RPC is
 * `SECURITY DEFINER` with `public.supervises(pr.id)` in its `reps` CTE as its
 * one boundary — an admin matches every rep, a team lead the reps whose
 * `team_lead_id` is them. So `requireStaff()` decides who may be ON the screen
 * and SQL decides which rows they get, which is the division `/activity`,
 * `/leads/report` and `lead-targets.ts` all state. What the UI does with
 * `gate.isAdmin` is choose which FILTERS to offer, never which rows to show.
 *
 * ⚠ THERE IS NO CONTACT DETAIL IN THIS PAGE'S PAYLOAD. `lead_target_achievement()`
 * returns nine columns — three identifiers, a programme name and five integers —
 * so there is no lead name, email or mobile in the shape to withhold or forget
 * to withhold. `lead-targets.ts` opens with that property and it is the whole
 * reason a team lead may read this report, exactly as it is for
 * `/leads/report`. The one read here that touches `public.leads` at all is
 * `getLastLeadUpload()`, which returns a single timestamp — see migration 0085.
 *
 * ⚠ ITS QUERY PARAMETERS ARE PREFIXED `t_` AND THAT IS LOAD-BEARING, not
 * tidiness. `/leads/report` is one toggle away and both screens are bookmarked
 * and shared; a bare `rep` or `campus` here would be a name the other report may
 * one day want with different values, and the first symptom would be a toggle
 * that carried half a filter across and narrowed the wrong thing.
 * `TARGET_PARAM` in `lead-target-report.ts` is the one place they are spelled.
 *
 * PRINTED RATHER THAN DOWNLOADED, like the report it sits beside: `@media print`
 * in globals.css plus the browser's Save-as-PDF is the whole mechanism, so the
 * printout is this same JSX. The Excel and PDF exports are Pass 4.
 */
export default async function TargetAchievementPage(
  props: PageProps<"/leads/report/targets">,
) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return (
      <>
        <PageHeader title="Target vs achievement" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const searchParams = await props.searchParams;
  const defaultYear = currentAdmissionYear();
  /*
   * ⚠ AN UNREADABLE YEAR FALLS BACK RATHER THAN EMPTYING THE SCREEN, which is
   * the opposite of `/leads/manage/targets`'s choice and deliberately so. There
   * the year is something the admin TYPES and a save depends on, so a value we
   * could not read has to be handed back as typed. Here it arrives in a URL
   * somebody shared or edited, nothing is written, and the honest failure for a
   * READ is the default view rather than an error about a parameter the reader
   * may never have seen.
   */
  const year =
    parseAdmissionYear(first(searchParams[TARGET_PARAM.year]) ?? "") ??
    defaultYear;

  const [
    reps,
    campuses,
    members,
    targetPrograms,
    leadPrograms,
    years,
    lastUpload,
  ] = await Promise.all([
    listReps(),
    permittedCampuses(gate.user),
    listTeamMembers(),
    listTargetPrograms(),
    listLeadProgramNames(),
    /*
     * The years the picker SUGGESTS. Read from the targets table and from
     * nowhere else because there is nowhere else — no lead carries an intake
     * year, so the only years this report can be asked about are the years
     * somebody has set a target for. `supervises()`-scoped by
     * `lead_program_targets_select`, so a team lead is offered their own reps'
     * years and the picker cannot disagree with the table.
     */
    listTargetAdmissionYears(),
    getLastLeadUpload(),
  ]);

  /*
   * ⚠ EVERY FILTER IS RESOLVED AGAINST WHAT THIS READER MAY ACTUALLY CHOOSE,
   * and that is about SENSE rather than safety — the RPC's `supervises()` has
   * already decided which rows exist, so a crafted parameter returns nothing
   * instead of leaking. What resolving prevents is the other failure: a filter
   * in the URL that the control cannot display, so the reader sees an empty
   * table with no visible reason and no way to clear it. `resolveCampusFilter()`
   * states the same argument and is reused rather than re-implemented.
   */
  const teamLeads = members.filter((member) => member.role === "team_lead");
  const requestedRep = first(searchParams[TARGET_PARAM.rep]) ?? "";
  const requestedLead = first(searchParams[TARGET_PARAM.teamLead]) ?? "";
  const requestedProgram = first(searchParams[TARGET_PARAM.program]) ?? "";

  const programs = programSuggestions(targetPrograms, leadPrograms);

  const filters: TargetReportFilterValues = {
    year,
    rep: reps.some((rep) => rep.id === requestedRep) ? requestedRep : "",
    campus:
      resolveCampusFilter(campuses, first(searchParams[TARGET_PARAM.campus])) ??
      "",
    teamLead: teamLeads.some((lead) => lead.id === requestedLead)
      ? requestedLead
      : "",
    // Matched case-insensitively, because the RPC folds both sides with
    // `lower(btrim(...))` — so a link carrying "b.tech" against an option list
    // spelling it "B.Tech" is the same filter and must not resolve to "all".
    program:
      programs.find(
        (program) => program.toLowerCase() === requestedProgram.toLowerCase(),
      ) ?? "",
  };

  /*
   * The filters as a person reads them, for the printout's header. Resolved
   * from the lists already loaded above, so a label is never a second query
   * and never disagrees with the option the control is showing.
   */
  const scope = describeTargetScope(filters, {
    rep: reps.find((rep) => rep.id === filters.rep)?.name ?? null,
    campus: (() => {
      const found = campuses.find((entry) => entry.id === filters.campus);
      return found ? campusLabel(found) : null;
    })(),
    teamLead: teamLeads.find((lead) => lead.id === filters.teamLead)?.name ?? null,
  });

  const result = await getLeadTargetAchievement({
    admissionYear: filters.year,
    rep: filters.rep,
    campus: filters.campus,
    teamLead: filters.teamLead,
    program: filters.program,
  });

  const header = (
    <PageHeader
      eyebrow={gate.isAdmin ? "Admin" : "Team lead"}
      title="Target vs achievement"
      description={
        gate.isAdmin
          ? "What each rep committed to for the intake year, beside what the current leads snapshot has produced. Counts only — no contact detail."
          : "What your reps committed to for the intake year, beside what the current leads snapshot has produced. Counts only — no contact detail."
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
          <ReportToggle active="targets" />
          {/*
            ⚠ A PLAIN LINK CARRYING THE SCREEN'S OWN FILTERS, built by the SAME
            function that builds the report's URLs. `DownloadButton`'s header
            makes the link-not-fetch argument; `targetFilterParams()` is what
            makes "filter, then download" a promise rather than an
            approximation — a parameter the href forgot would quietly widen the
            file past the table it was launched from, which is the failure
            `leadFilterParams()` exists to prevent on the rep's own screen.
          */}
          <DownloadButton
            href={`/api/export/target-achievement?${new URLSearchParams(
              targetFilterParams(filters),
            ).toString()}`}
            variant="outline"
            className="no-print h-10"
          >
            <FileSpreadsheetIcon className="size-4" aria-hidden />
            Download Excel
          </DownloadButton>
          <PrintButton />
        </div>
      }
    />
  );

  if (!result.ok) {
    return (
      <>
        {header}
        <ErrorState message={result.error} />
      </>
    );
  }

  const { model } = result;

  return (
    /*
      ⚠ `data-print-landscape`, FOR THE REASON `/leads/report` CARRIES IT. The
      per-rep table is SEVEN columns — Program plus three bands of two — and
      seven do not fit across portrait's 190mm of usable width. A printer has no
      scrollbar, so what does not fit is CUT OFF: without this the percentage
      band would simply be missing from the PDF with nothing on the sheet to say
      it existed, which is the one failure worse than not shipping it. The other
      half of the pair is `@page leads-landscape` in globals.css, and
      `leads-print.test.ts` pins both.
    */
    <div data-print-landscape>
      {header}

      {/*
        Paper has no page header, so the printout gets its own title line.

        ⚠ AND IT NAMES THE ACTIVE FILTERS, which is the half a screen does not
        need. On screen the filter bar is right there, three inches above the
        table; on a sheet somebody has forwarded there is nothing to say whether
        "34 / 50" is the whole company or one rep in one programme. A printout
        that cannot be told apart from a wider one is worse than no printout,
        because it will be read as the wider one. The last-upload line goes in
        for the same reason: it is what makes the achievement figures datable.
      */}
      <div className="print-only mb-4">
        <p className="text-lg font-semibold">
          KUbeats — target vs achievement, {filters.year}
        </p>
        <p className="text-sm">
          {gate.user.name} · generated {formatDateTime(new Date())}
        </p>
        <p className="text-sm">{scope}</p>
        <p className="text-sm">
          Latest leads upload:{" "}
          {lastUpload ? formatDateTime(lastUpload) : "—"}
        </p>
      </div>

      <TargetReportFilters
        filters={filters}
        defaultYear={defaultYear}
        reps={reps}
        campuses={campuses}
        teamLeads={teamLeads}
        programs={programs}
        years={years}
      />

      {/*
        ⚠ HOW CURRENT THE ACHIEVEMENT FIGURES ARE, which is not decoration. Every
        achieved count on this screen is a count over the CURRENT snapshot, so a
        report read in March against February's upload is a report about
        February — and without this line a stale snapshot and a bad month look
        identical. An em dash means nothing has been uploaded (or the read
        failed); `getLastLeadUpload()` treats those the same on purpose, since
        no figure on the page depends on it.
      */}
      <p className="text-muted-foreground mb-6 text-xs">
        Latest leads upload:{" "}
        <span className="text-foreground font-medium">
          {lastUpload ? formatDateTime(lastUpload) : "—"}
        </span>
      </p>

      {model.reps.length === 0 ? (
        <EmptyState
          icon={gate.isAdmin ? TargetIcon : UsersRoundIcon}
          title="Nothing to report for this selection"
          description={
            gate.isAdmin
              ? `No rep has a ${filters.year} programme target, and no mapped lead is under a targeted programme. Set targets from Manage leads → Set targets, or widen the filters above.`
              : `None of your reps has a ${filters.year} programme target yet. An admin sets these from the leads admin screen; try another year or clear the filters above.`
          }
        />
      ) : (
        <>
          <TargetSummaryCards model={model} />
          <TargetRepList reps={model.reps} />
        </>
      )}
    </div>
  );
}
