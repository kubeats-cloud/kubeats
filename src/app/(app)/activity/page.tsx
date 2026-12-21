import Link from "next/link";
import { BuildingIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states";
import { listTeamMembers, requireStaff } from "@/lib/admin";
import { listReps } from "@/lib/closing-report";
import { todayISO } from "@/lib/dates";
import {
  getFieldActivityModel,
  parseRepIds,
  resolveFieldRange,
} from "@/lib/field-activity-report";
import { listCallStatusCatalogue } from "@/lib/statuses";
import { exportRangeSchema } from "@/lib/validation/export";
import { getActivityReportModel } from "@/lib/exports/activity-export";
import {
  getCallActivityReport,
  parseCallActivityFilters,
  parseCallActivitySort,
} from "@/lib/call-activity-report";
import { getInstituteStatusModel } from "@/lib/institute-status-report";
import { pipelineRangeSchema } from "@/lib/validation/pipeline-report";
import { getInstituteStatusActivityModel } from "@/lib/institute-activity-report";
import { isStatusActivitySortKey } from "@/lib/institute-activity-counts";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { ActivityTabs } from "@/components/activity/activity-tabs";
import {
  DEFAULT_ACTIVITY_TAB,
  type ActivityPanelKey,
  isActivityTabKey,
} from "@/components/activity/activity-tabs-meta";
import { RepActivityBox } from "@/components/activity/rep-activity-box";
import { CallActivityBox } from "@/components/activity/call-activity-box";
import { PipelineBox } from "@/components/activity/pipeline-box";
import { InstituteActivityBox } from "@/components/activity/institute-activity-box";
import { FieldActivityBox } from "@/components/activity/field-activity-box";

export const metadata = { title: "Activity" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * The Activity tab: Rep Activity, Call Activity, Pipeline by Rep,
 * Institute-Wise Activity and Daily Field Activity, as five switchable cards
 * over one report region.
 *
 * ⚠ CONSOLIDATION, NOT A REBUILD. Every report here reads from the SAME
 * model function, renders the SAME table component and downloads from the
 * SAME export route its own standalone screen already uses — `/team/report`,
 * `/institutes/report` and `/institutes?view=activity` are untouched and keep
 * working. Call Activity's summary moved here from `/review`, which keeps the
 * Call/Visit register and its editing but no longer renders that summary.
 * Only Pipeline by Rep gained something new: it had no Excel export before
 * this (`/api/export/pipeline`, explicitly allowed by the brief because the
 * screen had none).
 *
 * ALL FIVE ARE FETCHED ON EVERY LOAD, each under its own query-param names,
 * so switching cards (`ActivityTabs`) never has to fetch anything and never
 * navigates. See that component's header comment for the one subtlety this
 * buys: the visible tab can drift from `?tab=` between navigations, so every
 * link a report box builds restates its own tab rather than trusting the URL.
 *
 * PARAM NAMES, ONE PER REPORT, NONE SHARED:
 *   Rep Activity          start / end                  (unique already)
 *   Call Activity         callFrom / callTo / callMember / callInstitute /
 *                         callStatus / callSort / callDir / callPage
 *                         (unique already — /review's own convention)
 *   Pipeline by Rep       pipeFrom / pipeTo / pipeSort / pipeDir
 *                         (prefixed here — see pipeline-box.tsx)
 *   Institute-Wise        from / to / sort / dir / page / member / campus / q
 *                         (bare, unchanged — see institute-activity-box.tsx)
 *   Daily Field Activity  fa_range / fa_from / fa_to / fa_campus / fa_tl /
 *                         fa_rep (every one `fa_`-prefixed — the bare from/to
 *                         are Institute-Wise's, so an unprefixed range here
 *                         would silently re-filter that report too).
 *                         ⚠ `fa_rep` IS A COMMA-JOINED LIST of rep ids, not
 *                         one id: the Representative filter is a multi-select,
 *                         and an absent key means every rep in scope.
 *                         `parseRepIds()` is the one place it is read.
 *
 * Staff-reachable: an admin sees the whole company and a team lead sees their
 * own team, because every model below reads under RLS. Daily Field Activity
 * adds a second, redundant guard for the same thing: its RPC refuses a caller
 * who is neither an admin nor a team lead, so that report stays unreachable
 * even if this page's gate were ever loosened. The gate is
 * `requireStaff()`; it decides who may be on this screen at all, never which
 * rows they get. `/activity` is in `STAFF_PATHS`, so a rep is turned away by
 * the proxy before this page runs.
 */
export default async function ActivityPage(props: PageProps<"/activity">) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return (
      <>
        <PageHeader title="Activity" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const searchParams = await props.searchParams;
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(searchParams)) {
    const v = first(value);
    if (v) flat[key] = v;
  }

  const rawTab = first(searchParams.tab);
  const initialTab: ActivityPanelKey = isActivityTabKey(rawTab)
    ? rawTab
    : DEFAULT_ACTIVITY_TAB;

  /*
   * THE CAMPUS, ONCE PER REPORT.
   *
   * Each card keeps its own query key (see the header), so each gets its own
   * resolved campus: `repCampus`, `pipeCampus`, and the bare `campus` the
   * Institute-Wise report has always used. Resolving against `permittedCampuses`
   * is what stops a team lead — whose list is their own campus alone — from
   * holding a filter they cannot see or clear.
   *
   * CALL ACTIVITY IS DELIBERATELY ABSENT. Its page is produced by the
   * `call_activity_report()` RPC (0073), which has no campus parameter; hiding
   * rows after it returns would break its own paging and totals. That needs a
   * database change, which this task is not.
   */
  const campuses = await permittedCampuses(gate.user);
  const repCampus = resolveCampusFilter(campuses, first(searchParams.repCampus));
  const pipeCampus = resolveCampusFilter(campuses, first(searchParams.pipeCampus));
  const instituteCampus = resolveCampusFilter(campuses, first(searchParams.campus));
  const fieldCampus = resolveCampusFilter(campuses, first(searchParams.fa_campus));

  /*
   * DAILY FIELD ACTIVITY — its own `fa_`-prefixed namespace, resolved here.
   *
   * ⚠ THE RANGE IS RESOLVED SERVER-SIDE, AND NEVER COMES BACK EMPTY.
   * `resolveFieldRange()` computes a preset's dates from `todayISO()` — the
   * app's one definition of "today", in Asia/Kolkata — and falls back to this
   * month WITH a notice for anything it cannot read. The case that forced
   * that: a date input hands back `0026-11-02` when somebody types "26" into
   * the year box, which is a real calendar date, passes every pattern check,
   * and produces an empty report that reads like a quiet month rather than
   * like a typo.
   *
   * `today` is also passed down, so the highlighted column is the SERVER's
   * idea of today. Resolving it in the browser would put the viewer's own
   * timezone in charge of which column is marked.
   */
  const today = todayISO();
  const fieldRange = resolveFieldRange(
    {
      range: first(searchParams.fa_range),
      from: first(searchParams.fa_from),
      to: first(searchParams.fa_to),
    },
    today,
  );
  const fieldTeamLead = first(searchParams.fa_tl) ?? "";
  /*
   * ⚠ `fa_rep` IS A COMMA LIST NOW, NOT ONE ID. The Representative filter is a
   * multi-select, so one `first()` would read `a,b,c` as a single id, send it
   * to a `uuid[]` parameter and get 22P02 back — an error state on the card for
   * a filter the reader applied correctly. `parseRepIds()` splits it, keeps the
   * UUID-shaped segments and dedupes; see that function for why junk is dropped
   * rather than refused.
   *
   * EMPTY IS THE DEFAULT, AND IT MEANS EVERY REP. `getFieldActivityModel()`
   * turns `[]` into null before the call, which is what the RPC's
   * `cardinality(p_reps) = 0` clause also guards — a selection the reader
   * cleared must be the whole team, not nobody.
   */
  const fieldRepIds = parseRepIds(first(searchParams.fa_rep));

  /** Everything on the URL except the keys named, as a fresh object. */
  function without(...keys: string[]): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(flat)) {
      if (!keys.includes(key)) result[key] = value;
    }
    return result;
  }

  // Rep Activity — bare start/end, exactly like /team/report.
  const repParsed = exportRangeSchema.safeParse({
    start: first(searchParams.start),
    end: first(searchParams.end),
  });
  const repRange = repParsed.success
    ? { start: repParsed.data.start, end: repParsed.data.end }
    : { start: first(searchParams.start) ?? "", end: first(searchParams.end) ?? "" };

  // Call Activity — its own callFrom/callTo/... vocabulary, exactly like the
  // Call Activity Report section on /review.
  const callSort = parseCallActivitySort(
    first(searchParams.callSort),
    first(searchParams.callDir),
  );
  const callPage = Number.parseInt(first(searchParams.callPage) ?? "1", 10);

  // Pipeline by Rep — prefixed pipeFrom/pipeTo/pipeSort/pipeDir.
  const pipelineParsed = pipelineRangeSchema.safeParse({
    from: first(searchParams.pipeFrom),
    to: first(searchParams.pipeTo),
  });

  // Institute-Wise Activity — bare from/to/sort/dir/page/member/campus/q,
  // exactly like /institutes?view=activity.
  const instituteParsed = pipelineRangeSchema.safeParse({
    from: first(searchParams.from),
    to: first(searchParams.to),
  });
  const instituteRangeError = !instituteParsed.success
    ? instituteParsed.error.issues[0]?.message ??
      "That date range is not one we can report on."
    : null;
  const instituteRange = instituteParsed.success ? instituteParsed.data : {};
  const rawInstituteSort = first(searchParams.sort);
  const instituteSort = {
    key: isStatusActivitySortKey(rawInstituteSort) ? rawInstituteSort : "institute",
    dir: first(searchParams.dir) === "desc" ? ("desc" as const) : ("asc" as const),
  };

  // The catalogue is read once and reused for both Call Activity's filter
  // validation and its rep-facing status list — asking twice would be the
  // performance mistake review/page.tsx's own comment calls out.
  const [reps, catalogue] = await Promise.all([listReps(), listCallStatusCatalogue()]);

  /*
   * The two option lists only this report needs.
   *
   * TEAM LEADS, ADMIN ONLY — and the roster is only READ for an admin, since
   * `listTeamMembers()` walks every page of `profiles` and a team lead has no
   * team to pick between. There is no `listTeamLeads()`; filtering the roster
   * by role is what `/team/hierarchy` already does.
   *
   * REPS, NARROWED BY BOTH THE CAMPUS AND THE TEAM-LEAD FILTER when either is
   * set. With neither set this reuses the list already fetched above rather
   * than asking twice — a team lead's list is `supervises()`-scoped by RLS
   * either way, so these are display filters inside that and never the
   * boundary.
   *
   * ⚠ BOTH, NOT JUST THE CAMPUS, AND THE REASON IS THE MULTI-SELECT. The
   * Representative control offers this list for ticking, and
   * `field_activity_report()` narrows by `p_team_lead` as well — so an admin
   * who chose a Team Lead and then ticked a rep from another team got a
   * selection that was honoured and a rep who never appeared in the grid, with
   * nothing on screen to say why. An option that can only come back empty is
   * worse than an absent one. `listReps()` applies the same two columns the
   * RPC does.
   */
  const [fieldTeamLeads, fieldReps] = await Promise.all([
    gate.isAdmin
      ? listTeamMembers().then((members) =>
          members
            .filter((member) => member.role === "team_lead")
            .map((member) => ({ id: member.id, name: member.name })),
        )
      : Promise.resolve([] as { id: string; name: string }[]),
    fieldCampus || fieldTeamLead
      ? listReps(fieldCampus ?? undefined, fieldTeamLead || undefined)
      : Promise.resolve(reps),
  ]);

  const { filters: callFilters, notices: callNotices } = parseCallActivityFilters(
    {
      from: first(searchParams.callFrom),
      to: first(searchParams.callTo),
      member: first(searchParams.callMember),
      institute: first(searchParams.callInstitute),
      status: first(searchParams.callStatus),
    },
    catalogue,
  );

  const [
    repResult,
    callResult,
    pipelineResult,
    instituteResult,
    fieldResult,
  ] = await Promise.all([
    repParsed.success
      ? getActivityReportModel(
          { start: repRange.start, end: repRange.end },
          null,
          { campus: repCampus },
        )
      : Promise.resolve({
          ok: false as const,
          error:
            repParsed.error.issues[0]?.message ??
            "That date range is not one we can report on.",
        }),
    getCallActivityReport(callFilters, callSort, callPage),
    pipelineParsed.success
      ? getInstituteStatusModel({
          range: pipelineParsed.data,
          sort: {
            key: first(searchParams.pipeSort),
            dir: first(searchParams.pipeDir),
          },
          campus: pipeCampus,
        })
      : Promise.resolve({
          ok: false as const,
          error:
            pipelineParsed.error.issues[0]?.message ??
            "That date range is not one we can report on.",
        }),
    !instituteRangeError
      ? getInstituteStatusActivityModel({
          range: instituteRange,
          sort: instituteSort,
          page: first(searchParams.page),
          search: first(searchParams.q),
          member: first(searchParams.member),
          campus: instituteCampus,
        })
      : Promise.resolve(null),
    /*
     * ⚠ NO `parsed.success` BRANCH, unlike the four above, and that is the
     * difference `resolveFieldRange()` buys. The other reports hard-error on a
     * bad range and offer a way back; this one always HAS a usable range, with
     * a notice when the URL asked for something else — so there is no failure
     * path here to write an error result for.
     */
    getFieldActivityModel(gate.supabase, {
      from: fieldRange.from,
      to: fieldRange.to,
      campus: fieldCampus || null,
      teamLead: fieldTeamLead || null,
      repIds: fieldRepIds,
    }),
  ]);

  return (
    <>
      <PageHeader
        title="Activity"
        description="Rep Activity, Call Activity, Pipeline by Rep, Institute-Wise Activity and Daily Field Activity, in one place."
        /*
          ⚠ A LINK, NOT A SIXTH TAB, AND THE REASON IS THIS PAGE'S OWN SHAPE.
          `ActivityTabs` switches between five panels that are all fetched
          ABOVE, in one `Promise.all` — so a sixth tab would make every visit to
          Activity read the whole institute registry as well, for a report most
          readers are not opening. The Registered Institutes Report is its own
          route with its own filters, its own sort, its own paging and its own
          download, which is also what makes it separately bookmarkable; the two
          leads reports are separate routes for the same reasons and
          `ReportToggle` links between them rather than tabbing.

          It is the client's "under Admin → Activity & Reports" placement. The
          other door is on `/institutes`, because `/activity` is staff-only and
          a REPRESENTATIVE is entitled to their own rows — see that page's note.
        */
        action={
          <Button asChild variant="outline" className="no-print h-10">
            <Link href="/institutes/registered-institutes">
              <BuildingIcon className="size-4" aria-hidden />
              Registered Institutes Report
            </Link>
          </Button>
        }
      />

      <ActivityTabs
        initialTab={initialTab}
        rep={
          <RepActivityBox
            start={repRange.start}
            end={repRange.end}
            campuses={campuses}
            campus={repCampus}
            extraParams={{ tab: "rep", ...without("start", "end", "tab") }}
            result={repResult}
          />
        }
        call={
          <CallActivityBox
            reps={reps.map((r) => ({ id: r.id, name: r.name }))}
            statuses={catalogue
              .filter((s) => s.isActive)
              .map((s) => ({ status: s.status, category: s.category }))}
            filters={callFilters}
            sort={callSort}
            notices={callNotices}
            result={callResult}
            flat={flat}
          />
        }
        pipeline={
          <PipelineBox
            range={pipelineParsed.success ? pipelineParsed.data : {}}
            campuses={campuses}
            campus={pipeCampus}
            extraParams={{ tab: "pipeline", ...without("pipeFrom", "pipeTo", "tab") }}
            flat={flat}
            result={pipelineResult}
          />
        }
        institute={
          <InstituteActivityBox
            params={flat}
            range={instituteRange}
            rangeError={instituteRangeError}
            extraParams={{
              tab: "institute",
              ...without(
                "from",
                "to",
                "sort",
                "dir",
                "page",
                "member",
                "campus",
                "q",
                "tab",
              ),
            }}
            search={first(searchParams.q)}
            member={first(searchParams.member)}
            campus={instituteCampus}
            result={instituteResult}
          />
        }
        field={
          <FieldActivityBox
            result={fieldResult}
            preset={fieldRange.preset}
            from={fieldRange.from}
            to={fieldRange.to}
            notice={fieldRange.notice}
            today={today}
            campuses={campuses}
            campus={fieldCampus ?? ""}
            teamLeads={fieldTeamLeads}
            teamLead={fieldTeamLead}
            reps={fieldReps.map((r) => ({ id: r.id, name: r.name }))}
            repIds={fieldRepIds}
            role={gate.isAdmin ? "admin" : "team_lead"}
            extraParams={{ tab: "field" }}
          />
        }
      />
    </>
  );
}
