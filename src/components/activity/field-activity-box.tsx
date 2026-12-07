import { FileSpreadsheetIcon, TriangleAlertIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/states";
import { ActivityToolbar } from "@/components/activity/activity-toolbar";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { FieldActivityFilters } from "@/components/report/field-activity-filters";
import { FieldActivityGrid } from "@/components/report/field-activity-grid";
import { DownloadButton } from "@/components/report/export-excel";
import { formatDate } from "@/lib/dates";
import type { Campus } from "@/lib/campus-display";
import {
  FIELD_RANGE_LABELS,
  type FieldActivityResult,
  type FieldRangePreset,
} from "@/lib/field-activity-report";

/**
 * Daily Field Activity — the fifth Activity card.
 *
 * ⚠ IT BREAKS OUT TO FULL WIDTH, and it has to. A month-long range is 31 date
 * groups of three sub-columns each: 95 columns. The admin shell's `max-w-6xl`
 * is 1152px, so the table scrolls sideways inside its own frame whatever
 * happens — but inside the shell's column it would do so in a box three
 * hundred pixels narrower than the monitor it is being read on. `WIDE` is the
 * leads screens' breakout with ONE NUMBER CHANGED — see the constant below —
 * and their comment explains the `left-1/2` / `-translate-x-1/2` arithmetic
 * and why the `md:` prefix leaves the phone layout untouched.
 *
 * ⚠ ALL OF IT IS BEHIND `md:`, so below 48rem this is exactly the single
 * mobile column every other screen is, and the frame's horizontal scroll is
 * the way through a long range. The times are AM/PM and the counts are narrow,
 * which is what keeps a date group readable at that width.
 *
 * EVERY MEETINGS FIGURE OPENS THE DRILL-DOWN, which is React state owned by
 * `FieldActivityGrid` rather than a route — closing the panel has to leave
 * these filters and this scroll position exactly as they were. That is also
 * where the client boundary is drawn: the toolbar, the notice and the four
 * summary cards below are still server-rendered.
 *
 * SCOPE IS THE RPC's, NOT THIS COMPONENT'S. `field_activity_report()` is
 * SECURITY INVOKER and refuses anybody who is not an admin or a team lead; RLS
 * and its own `supervises()` clause decide which reps come back. So this box
 * renders whatever it is given and never filters — `role` below only decides
 * which CONTROLS are worth showing.
 */

/**
 * The breakout, capped against the space BESIDE THE SIDEBAR.
 *
 * ⚠ `100vw - 17rem - 4rem`, WHERE THE LEADS SCREENS USE `100vw - 4rem`, AND
 * THE DIFFERENCE IS NOT AN INCONSISTENCY TO TIDY UP. `left: 50%` resolves
 * against this card's OFFSET PARENT, which is `<main>` — and a supervisor's
 * `<main>` now sits to the right of a 17rem sidebar, while `100vw` still
 * measures the whole window. So the card was centred on main's centre and
 * sized against the window: at 1008px it started 111px UNDER the sidebar and
 * ran 97px past the right edge, and the page scrolled sideways. Measured at
 * 1008 / 1264 / 1424 before and after.
 *
 * ⚠ THE LEADS SCREENS MUST NOT COPY THIS. `/leads` and `/leads/print` are
 * rep-only (`REP_ONLY_PATTERNS`' anchored `/^\/leads$/` and `REP_ONLY_PATHS`),
 * a rep's shell has NO sidebar — `(app)/layout.tsx` renders `AppSidebar` only
 * when `role !== "rep"` — and subtracting 17rem there would shrink their
 * printout by a sidebar that is not on the screen. Three separate constants in
 * three files, deliberately: the number encodes what is beside the card, and
 * that genuinely differs. Collapsing them into one shared `WIDE` is the one
 * refactor to refuse here.
 *
 * 17rem is `AppSidebar`'s `md:w-[17rem]`. The two have to move together; if
 * the sidebar is ever resized, this is the other half.
 */
const WIDE =
  "md:relative md:left-1/2 md:w-[72rem] md:max-w-[calc(100vw_-_17rem_-_4rem)] md:-translate-x-1/2";

/**
 * Where the grid's Download Excel points.
 *
 * `fa_range=custom` with the ALREADY-RESOLVED dates, so the route reaches the
 * same range the reader is looking at whichever preset produced it — and a
 * URL whose dates were rejected cannot be replayed into a file that silently
 * covers a different month.
 */
function gridExportHref(state: {
  from: string;
  to: string;
  campus: string;
  teamLead: string;
  rep: string;
}): string {
  const params = new URLSearchParams({
    fa_range: "custom",
    fa_from: state.from,
    fa_to: state.to,
  });
  if (state.campus) params.set("fa_campus", state.campus);
  if (state.teamLead) params.set("fa_tl", state.teamLead);
  if (state.rep) params.set("fa_rep", state.rep);
  return `/api/export/field-activity?${params.toString()}`;
}

function Stat({
  value,
  label,
  hint,
}: {
  value: number | string;
  label: string;
  hint?: string;
}) {
  return (
    <Card className="gap-0 p-4">
      <p className="text-[26px] leading-none font-semibold tracking-tight tabular-nums">
        {value}
      </p>
      <p className="text-muted-foreground mt-2 text-[11px] font-medium tracking-wide">
        {label}
        {hint && <span className="ml-1 opacity-70">{hint}</span>}
      </p>
    </Card>
  );
}

export function FieldActivityBox({
  result,
  preset,
  from,
  to,
  /** Set when the URL asked for a range that could not be honoured. */
  notice,
  today,
  campuses,
  campus,
  teamLeads,
  teamLead,
  reps,
  rep,
  role,
  extraParams,
}: {
  result: FieldActivityResult;
  preset: FieldRangePreset;
  from: string;
  to: string;
  notice: string | null;
  /** The Asia/Kolkata calendar day, resolved on the server. */
  today: string;
  campuses: Campus[];
  campus: string;
  teamLeads: { id: string; name: string }[];
  teamLead: string;
  reps: { id: string; name: string }[];
  rep: string;
  /**
   * Which controls to offer. An admin picks a campus and a team; a team lead's
   * reps are one team on one campus, so neither narrows anything they can see.
   * NOT a security boundary — see the header.
   */
  role: "admin" | "team_lead";
  extraParams?: Record<string, string>;
}) {
  const isAdmin = role === "admin";

  return (
    <div className={WIDE}>
      <ActivityToolbar>
        <FieldActivityFilters
          preset={preset}
          from={from}
          to={to}
          campuses={campuses}
          campus={campus}
          teamLeads={teamLeads}
          teamLead={teamLead}
          reps={reps}
          rep={rep}
          showCampus={isAdmin}
          showTeamLead={isAdmin}
          /*
           * ⚠ `tab` LAST, so it cannot be overridden. Whatever the page hands
           * down is merged first and this report's own identity is written
           * over the top — the active card is local React state and can drift
           * from `?tab=` between card switches, so every outgoing link has to
           * restate which card it belongs to rather than trusting the URL.
           */
          extraParams={{ ...extraParams, tab: "field" }}
        />
        {/*
          ⚠ THE RESOLVED RANGE, NOT THE RAW URL. The screen may be showing
          this month because a mistyped year fell back; the file has to be the
          table that is on screen, so the href carries `fa_range=custom` plus
          the dates `resolveFieldRange()` already settled on rather than
          replaying the parameters that failed.
        */}
        {result.ok && (
          <div className="mt-3 flex justify-end">
            <DownloadButton
              href={gridExportHref({ from, to, campus, teamLead, rep })}
              variant="outline"
              className="h-10"
            >
              <FileSpreadsheetIcon className="size-4" aria-hidden />
              Download Excel
            </DownloadButton>
          </div>
        )}
      </ActivityToolbar>

      {/*
        ⚠ THE RANGE THAT WAS NOT HONOURED SAYS SO. `resolveFieldRange()` never
        returns an empty range — a mistyped two-digit year falls back to this
        month — and this is the other half of that decision. A silent fallback
        would show a different month from the one in the address bar, which is
        the same wrong answer wearing a different hat.
      */}
      {notice && (
        <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground mb-3 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{notice}</span>
        </p>
      )}

      {!result.ok ? (
        <ErrorState message={result.error} />
      ) : (
        <>
          <p className="text-muted-foreground mb-3 text-xs">
            {FIELD_RANGE_LABELS[preset]} · {formatDate(from)} – {formatDate(to)} ·{" "}
            {result.model.dates.length} day
            {result.model.dates.length === 1 ? "" : "s"}
          </p>

          {/* STEP D — the four figures, above the table. The average is pinned
              in the data layer: total / (reps x days), every cell in the
              denominator, so a quiet Wednesday pulls it down rather than being
              excluded. */}
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat
              value={result.model.summary.totalReps}
              label="Total Representatives"
            />
            <Stat value={result.model.summary.totalMeetings} label="Total Meetings" />
            <Stat
              value={result.model.summary.avgPerRepPerDay.toFixed(1)}
              label="Avg Meetings / Rep / Day"
            />
            <Stat
              value={result.model.summary.activeDays}
              label="Days with Recorded Field Activity"
              hint={`of ${result.model.dates.length}`}
            />
          </div>

          <CollapsibleSection label="the Daily Field Activity table">
            <FieldActivityGrid
              model={result.model}
              today={today}
              caption={`Meetings, first check-in and last check-out per rep per day, ${from} to ${to}`}
              /*
               * The report's OWN filter values, unchanged, so a Total
               * drill-down is scoped exactly as the grid that produced it
               * was. Anything else here and the panel's record count stops
               * matching the number that was clicked.
               */
              filters={{ campus: campus || null, teamLead: teamLead || null }}
            />
          </CollapsibleSection>

          <p className="text-muted-foreground mt-2 text-[11px]">
            A meeting is one completed visit — checked in and checked out. A day
            with no meetings shows the rep&rsquo;s recorded status where there is
            one, because missing meeting activity is not the same as absence.
          </p>
        </>
      )}
    </div>
  );
}
