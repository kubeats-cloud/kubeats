import { redirect } from "next/navigation";
import { PageColumn } from "@/components/layout/page-column";
import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { ActivitySummary } from "@/components/report/activity-summary";
import { ReportFilters } from "@/components/report/report-filters";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { getActivityReport } from "@/lib/activity-report";
import { getInstituteActivityModel } from "@/lib/institute-activity-report";
import { sumInstituteActivityRows } from "@/lib/institute-activity-counts";
import { ActivityPages } from '@/components/report/activity-pages';
import { DailyStatusHistory } from '@/components/report/daily-status-history';
import { getDailyStatusReport } from '@/lib/rep-daily-status';
import { instituteActivityExportHref, instituteActivityExportRangeProblem } from '@/lib/institute-activity-links';
import { normaliseInstituteSearch } from "@/lib/institute-search";
import {
  isGriddedMode,
  resolveReportRange,
  DEFAULT_REPORT_MODE,
} from "@/lib/report-range";
import type { ReportPeriod } from "@/lib/periods";

export const metadata = { title: "Activity report" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * One rep's field activity, aggregated over a day, a month or a year.
 *
 * This reads what /review reads and counts it instead of listing it. Nothing
 * here is collected for this screen.
 *
 * Who may see whose: a rep sees only themselves. That is enforced three times —
 * here, by ignoring ?member= for a non-admin; by RLS, which is what actually
 * decides which visit rows come back; and by the fact that the aggregation runs
 * as the signed-in user rather than with any elevated key. The check here
 * exists so a rep who edits the URL lands on their own numbers rather than on
 * an error.
 */
export default async function ReportPage(props: PageProps<"/report">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const searchParams = await props.searchParams;

  /*
   * THE RANGE, FROM FIVE MODES RATHER THAN THREE.
   *
   * `?period=` still carries daily / monthly / yearly and still behaves exactly
   * as it did — `resolveReportRange()` hands those straight to
   * `periodRange(period, periodStart)` with the same snapping of a hand-edited
   * `?start=`. What is new is `custom` (reading `?from=` and `?to=`) and `all`
   * (no date bound at all).
   *
   * ⚠ NEITHER IS A FOURTH `REPORT_PERIODS` ENTRY, and `lib/report-range.ts`
   * explains at length why: a `Period` is something with a grid to snap to and
   * a unit to step by, and neither of these has either. Three of the five modes
   * delegate to that vocabulary; two sit beside it.
   */
  const resolved = resolveReportRange({
    period: first(searchParams.period),
    start: first(searchParams.start),
    from: first(searchParams.from),
    to: first(searchParams.to),
  });
  const mode = resolved.mode;
  // The grid the three period tabs link to, and what the navigator steps. Equal
  // to `mode` whenever the mode has a grid; the default otherwise.
  const period: ReportPeriod = isGriddedMode(mode) ? mode : DEFAULT_REPORT_MODE;
  const periodStart = resolved.periodStart;

  /*
   * The institute search, normalised HERE and passed down already normalised.
   *
   * One normalisation for both reads, through the helper that mirrors the SQL,
   * so the summary cards and the institute-wise table cannot be narrowed by
   * different text — a box holding only spaces is "no search" to both.
   */
  const search = normaliseInstituteSearch(first(searchParams.q));

  const admin = isAdmin(user);
  const requested = first(searchParams.member);

  /*
   * ?member= IS THE REP HUB'S QUESTION NOW, so an admin asking it here is sent
   * there instead of being answered twice.
   *
   * /team/[memberId] shows this report AND the week, the pipeline, the
   * register and what is owed — everything /report?member= showed plus the
   * five screens an admin used to visit afterwards. Keeping both would leave
   * two pages answering "how is this rep doing" with different amounts of the
   * answer, and the weaker one reachable from links already in the wild.
   *
   * A REDIRECT RATHER THAN A DELETED PARAMETER, because those links exist: in
   * bookmarks, in the export button's history, and in anything the client has
   * sent each other. They keep working and land somewhere better.
   *
   * ONLY FOR AN ADMIN. A rep has no business reading another rep's activity
   * and /team is closed to them, so for them ?member= is ignored exactly as it
   * always was — silently, landing on their own report rather than on an
   * error, which is the existing behaviour and the right one for a URL they
   * may have been sent by mistake.
   */
  if (admin && requested && requested !== user.id) {
    const params = new URLSearchParams({ period, start: periodStart });
    redirect(`/team/${requested}?${params.toString()}`);
  }

  /*
   * AN ADMIN IS NEVER THE SUBJECT OF AN ACTIVITY REPORT.
   *
   * Without this, an admin reaching /report with no ?member= fell through to
   * `memberId = user.id` and got their OWN activity — "Pavan's activity",
   * every panel empty, as though they were a rep who had done nothing. They
   * are not: FO021 gives an admin no campus and 0028 no institutes, so they
   * log no visits and never will. The screen was answering a question that
   * cannot have an answer.
   *
   * It became reachable when the chip grid came off this page: that grid was
   * the admin's way to pick somebody, and with it gone /report had no meaning
   * for them at all. Sending them to the TEAM's activity is the nearest true
   * answer to what they clicked — "activity report" — and /team/report is the
   * screen that owns it.
   *
   * Placed after the ?member= redirect above so an admin who names a rep still
   * reaches that rep's hub; only the subject-less case lands here.
   */
  if (admin) redirect("/team/report");

  const memberId = user.id;
  /*
   * NULL FOR ALL TIME, and that is the one shape every read below branches on.
   *
   * `resolveReportRange()` returns null rather than a fabricated wide window —
   * see its own comment — so "no bound" is expressed by omitting the bound
   * rather than by inventing dates that would appear in a heading and in an
   * export filename.
   */
  const range = resolved.range;
  // Only a rep has a daily-status history to read; a team lead reaches this
  // page by URL and is refused by 0069's RPC and policies. The WRITE control
  // lives on the Dashboard — this page keeps only the report.
  const isRep = user.role === "rep";

  const [result, instituteActivityResult, historyResult] = await Promise.all([
    getActivityReport(memberId, "", period, periodStart, {
      // Omitted for a gridded mode, so that path is byte-identical to before:
      // `getActivityReport` falls back to `periodRange(period, periodStart)`.
      ...(mode === "custom" && range ? { range } : {}),
      ...(mode === "all" ? { allTime: true } : {}),
      search,
    }),
    // R7's institute-wise table, same model A1 and R1 read. No member filter
    // to pass: this page only ever runs as the signed-in rep, and RLS is what
    // narrows `getInstituteActivityModel()` to their own institutes.
    //
    // ⚠ THE SEARCH GOES TO THE RPC, not to the rows it returns. 0083 gave
    // `audit_rep_institute_activity` a `p_search`, because this one function
    // also produces the paging, the "N matching institutes" count and the SQL
    // totals footer — and the .xlsx, from the same function at `p_page = 0`.
    // A browser-side filter would narrow the fifty visible rows and leave the
    // other three counting the whole registry.
    getInstituteActivityModel({
      // An all-time report sends no bound here either: `pipelineRangeSchema`
      // treats an absent end as "no bound", which is what the RPC's own
      // `(p_from is null or ...)` is written for.
      range: range ? { from: range.start, to: range.end } : {},
      search,
      page: first(searchParams.page),
    }),
    // The same range the rest of the page shows, so "your daily status"
    // answers about the days on screen.
    //
    // ⚠ DATE-RANGE ONLY, NEVER THE INSTITUTE SEARCH. A working status is a
    // statement about a DAY — In-Field, In-Office, On-Leave — and a rep is not
    // in-field "at" one school; narrowing it by institute would be answering a
    // question the data cannot answer, and a zeroed history under an institute
    // search would read as "you recorded nothing" rather than "this filter does
    // not apply here".
    //
    // Skipped entirely for all time: `rep_daily_status_report` requires both
    // bounds and raises 22023 on an inverted or absent pair, and a history of
    // every day ever recorded is not what this panel is for.
    isRep && range
      ? getDailyStatusReport({
          start: range.start,
          end: range.end,
          member: memberId,
        })
      : Promise.resolve(null),
  ]);
  const displayName = user.name;
  /*
   * Why this range cannot be exported, or null when it can.
   *
   * All time can never be: the RPC refuses `p_page = 0` without both bounds,
   * and `instituteActivityExportRangeProblem` says so in the same words. So an
   * absent range is passed through as an absent range rather than being
   * special-cased — the message a reader sees is the refusal they would have
   * got, which is the property that function exists to preserve.
   */
  const presenceExportProblem = instituteActivityExportRangeProblem(
    range ? { from: range.start, to: range.end } : {},
  );

  return (
    <PageColumn>
      <PageHeader
        title="Activity report"
        description="Your visits and what came of them — by day, month, year or any dates you choose, for one institute or all of them."
      />

      {/*
        THE CHIP GRID IS GONE — ~47 name buttons above a report about one of
        them, which was the only way to pick a rep before /team's names opened
        anything. Choosing a person is /team's job and switching between them
        is the rep hub's; this screen is one person's own activity and says so
        in its title again.

        No `member` prop on the controls either: this page only ever renders
        the signed-in user now, so there is nothing to carry.

        The period tabs now live inside `ReportFilters` alongside the two extra
        modes, the custom range and the institute search — one bar, so the
        controls that narrow the same report are not in three places.
      */}
      <ReportFilters
        mode={mode}
        period={period}
        periodStart={periodStart}
        from={resolved.from}
        to={resolved.to}
        search={search}
        notice={resolved.notice}
        basePath="/report"
      />

      {/*
        WHAT THE SEARCH MATCHED, when it matched nothing.

        Every count below is zero in that case, and a zeroed report looks
        exactly like a quiet month — so the reason is stated rather than left to
        be inferred. `searchMatches === 0` is a different answer from
        `searchMatches === null` ("no search ran"), which is why the report
        carries the distinction instead of a bare boolean.
      */}
      {result.ok && result.report.searchMatches === 0 && (
        <p className="bg-warning-subtle text-warning-subtle-foreground mb-4 rounded-md px-3 py-2 text-sm">
          No institute of yours matches &ldquo;{search}&rdquo;, so every figure
          below is zero. Try part of the name, the city or the area.
        </p>
      )}

      {/* Below the period controls, so this history follows the range on
          screen. Read-only; the toggle on the Dashboard is the only write. */}
      {isRep &&
        (historyResult?.ok ? (
          <DailyStatusHistory report={historyResult.report} repId={memberId} />
        ) : (
          <p className="text-muted-foreground mt-4 text-sm">
            {historyResult?.error}
          </p>
        ))}

      {/*
        THE ADMIN `ExportExcel` BLOCK THAT USED TO SIT HERE IS GONE, AND IT WAS
        UNREACHABLE CODE RATHER THAN A FEATURE.

        It was gated on `{admin && …}`, but the redirect ~80 lines above sends
        every admin to /team/report before this component is ever rendered — so
        `admin` is false by construction at this point and the button had not
        been drawn since that redirect was added. The screen it pointed at,
        /api/export/activity, is `requireStaff()` and is still reached from
        /team/report and the Overview, which own it; nothing was lost.

        Keeping it would have meant carrying a control whose range now has to
        handle an all-time null, for a reader who cannot get here.
      */}

      {instituteActivityResult.ok && (
        <ActivityPages
          model={instituteActivityResult.model}
          basePath="/report"
          /* The applied search rides along, or paging past page 1 would widen
             the report back out to every institute. `period` is the MODE here,
             which is what the page parses back. */
          params={{
            period: mode,
            start: periodStart,
            ...(mode === "custom" && range
              ? { from: range.start, to: range.end }
              : {}),
            ...(search === "" ? {} : { q: search }),
          }}
        />
      )}
      {/*
        THE EXPORT NEEDS A COMPLETE RANGE OF AT MOST 31 DAYS (0060). A day or
        month qualifies; a year does not, and nor does All time, so each gets
        the reason instead of a download that would come back refused. The link
        carries no page: the file covers every institute, never just the page on
        screen.

        ⚠ REP ONLY, AND THAT IS A FIX RATHER THAN A RESTRICTION. The endpoint's
        `view=presence` branch requires `user.role === "rep"` — the SQL behind
        it takes no member id and derives the rep from auth.uid() — so a TEAM
        LEAD, who reaches this page by URL and is not redirected, was being
        shown a button that answered 403 JSON saved as a .xlsx. Hiding it is not
        the control; the route is.

        The search rides along as `?q=`, so the file is the table it was
        downloaded from. The route passes it to the same `p_search` the screen
        used.
      */}
      {isRep && instituteActivityResult.ok && (presenceExportProblem ? (
        <p className="text-muted-foreground my-3 text-sm">{presenceExportProblem}</p>
      ) : (
        <a download className="my-3 inline-flex min-h-11 items-center rounded-md border px-4" href={instituteActivityExportHref({range:instituteActivityResult.model.range,sortKey:instituteActivityResult.model.sort.key,sortDir:instituteActivityResult.model.sort.dir,search:instituteActivityResult.model.search,view:'presence'})}>Download Excel</a>
      ))}
      {!result.ok ? (
        <ErrorState message="We could not load this activity report. Please try again in a moment." />
      ) : (
        <ActivitySummary
          report={{ ...result.report, memberName: displayName }}
          instituteActivity={
            instituteActivityResult.ok
              ? {
                  rows: instituteActivityResult.model.rows,
                  totals: sumInstituteActivityRows(instituteActivityResult.model.rows),
                }
              : null
          }
        />
      )}
    </PageColumn>
  );
}
