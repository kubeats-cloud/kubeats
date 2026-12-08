"use client";

import { Badge } from "@/components/ui/badge";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import {
  splitFieldPresence,
  type FieldPresenceSummary,
} from "@/lib/field-presence";
import {
  ACCURACY_UNAVAILABLE,
  LOCATION_UNAVAILABLE,
  formatArea,
} from "@/lib/location-display";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/states";
import { SectionTitle } from "@/components/section-title";
import { formatDate, formatDateTime } from "@/lib/dates";
import type { ActivityReport, PeriodBucket } from "@/lib/activity-report";
import type {
  InstituteActivityRow,
  InstituteActivityTotals,
} from "@/lib/institute-activity-counts";
import { InstitutePresenceTable } from "@/components/report/institute-presence-table";
import {
  VISIT_STATUS_BADGE,
  formatCoords,
  formatDuration,
} from "@/lib/validation/checkin";
import {
  ACCURACY_BADGE,
  accuracyBand,
  describeAccuracy,
} from "@/lib/validation/location";
import { FileTextIcon, MapPinOffIcon } from "lucide-react";

/**
 * One rep's activity, aggregated and read-only.
 *
 * The bars are divs with a percentage width. There is no chart library here on
 * purpose: a count per month is a list of numbers, and a bar is the width of
 * the number — anything more would be a dependency the deploy budget has to
 * carry for the rest of the project's life.
 *
 * Everything shown is derived from visits, daily_plans and institutes. Nothing
 * on this screen is collected for it.
 */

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

/**
 * A horizontal bar scaled against the largest value in its own set, so a quiet
 * month is still visible next to a busy one. Scaling against a fixed maximum
 * would flatten every bar in a slow year to nothing.
 */
function Bars({
  buckets,
  emptyLabel,
}: {
  buckets: PeriodBucket[];
  emptyLabel: string;
}) {
  const max = Math.max(...buckets.map((b) => b.visits), 0);

  if (max === 0) {
    return <p className="text-muted-foreground text-sm">{emptyLabel}</p>;
  }

  return (
    <ul className="space-y-1.5">
      {buckets.map((bucket) => (
        <li key={bucket.key} className="flex items-center gap-3">
          <span className="text-muted-foreground w-10 shrink-0 text-xs">
            {bucket.label}
          </span>
          <span className="bg-muted h-2.5 flex-1 overflow-hidden rounded-full">
            <span
              className="bg-primary block h-full rounded-full"
              style={{ width: `${Math.round((bucket.visits / max) * 100)}%` }}
            />
          </span>
          <span className="w-8 shrink-0 text-right text-xs font-semibold tabular-nums">
            {bucket.visits}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Every check-in and check-out answers these four, in this order. */
function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-muted-foreground shrink-0 text-xs">{label}</dt>
      <dd className="min-w-0 text-right text-xs break-words">{value}</dd>
    </div>
  );
}

/** When an event never happened, or happened before anything recorded it. */
const NOT_RECORDED = "Not recorded";

/**
 * One end of a visit: arriving, or leaving.
 *
 * THE SAME COMPONENT FOR BOTH, and that is the requirement rather than a way of
 * saving lines. The two used to be hand-written table cells that had drifted
 * apart — the check-in showed an area name and an accuracy badge, the check-out
 * showed the same fields against columns the app never wrote, so in practice an
 * admin saw four facts on the left and a bare timestamp on the right. One
 * component cannot drift from itself.
 *
 * NOTHING HERE HAS A FALLBACK, which is the other requirement. A missing
 * position prints as missing. It is never filled in from the arrival, from the
 * institute's registered address, or from another visit — see the note at the
 * head of location-display.ts for why substituting any of those turns "the rep
 * was here" into "the rep said they were here".
 */
function PresencePanel({
  title,
  at,
  latitude,
  longitude,
  accuracy,
  area,
  manualReason,
}: {
  title: string;
  at: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  area: string | null;
  /** #6 — set only on an arrival the rep deliberately made without a fix. */
  manualReason?: string | null;
}) {
  const coords = formatCoords(latitude, longitude);

  return (
    <div className="bg-card px-4 py-3">
      <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
        {title}
      </p>
      <dl className="mt-2 space-y-1.5">
        <Fact label="Date & time" value={at ? formatDateTime(at) : NOT_RECORDED} />
        <Fact
          label="GPS coordinates"
          value={
            coords ? (
              <span className="tabular-nums">{coords}</span>
            ) : (
              LOCATION_UNAVAILABLE
            )
          }
        />
        {/* The area name is decoration and says so when it is absent, but only
            once there is a position for it to describe. "Area unavailable"
            under no coordinates at all would suggest a lookup that failed,
            when in fact nothing was ever located. */}
        <Fact
          label="Location / address"
          value={coords ? formatArea(area) : LOCATION_UNAVAILABLE}
        />
        <Fact
          label="GPS accuracy"
          value={
            coords && accuracy !== null ? (
              <Badge variant={ACCURACY_BADGE[accuracyBand(accuracy)]}>
                {describeAccuracy(accuracy)}
              </Badge>
            ) : (
              ACCURACY_UNAVAILABLE
            )
          }
        />
      </dl>

      {/* An override nobody can see is a bypass. Kept below the four facts
          rather than in place of one, so the shape of the two panels stays
          identical and this reads as what it is: the rep's own account of why
          the rows above say what they say. */}
      {manualReason && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="warning">
            <MapPinOffIcon className="size-3" aria-hidden />
            No location
          </Badge>
          <span className="text-muted-foreground">
            &ldquo;{manualReason}&rdquo;
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * One number of the day, for the summary strip.
 *
 * Deliberately NOT `Stat` above: those are four counts at 26px, and a
 * timestamp set in the same type would wrap on a phone and dominate the
 * section it is only introducing.
 */
function SummaryFact({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div>
      <p className="text-muted-foreground text-[11px] font-medium tracking-wide">
        {label}
      </p>
      <p className="mt-0.5 text-sm font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-muted-foreground mt-0.5 text-[11px]">{hint}</p>}
    </div>
  );
}

/**
 * The six facts about the period's field presence, above the visits themselves.
 *
 * SOURCED FROM THE SAME ARRAY THE CARDS BELOW RENDER, through
 * `splitFieldPresence()`, so a reader can always add the cards up and get this
 * strip. A second query would be a second answer.
 *
 * `formatDateTime` and not a bare clock time, because `plannedVisits` is
 * period-scoped, not day-scoped: on a monthly report "9:05 am" with no date
 * under it names no particular morning.
 */
function PresenceSummary({ summary }: { summary: FieldPresenceSummary }) {
  return (
    <Card className="mb-3 gap-0 p-4 shadow-xs">
      <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
        Field presence summary
      </p>
      <div className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <SummaryFact
          label="First check-in"
          value={
            summary.firstCheckinAt ? formatDateTime(summary.firstCheckinAt) : NOT_RECORDED
          }
        />
        <SummaryFact
          label="Last check-out"
          value={
            summary.lastCheckoutAt ? formatDateTime(summary.lastCheckoutAt) : NOT_RECORDED
          }
        />
        {/* Span and total are two different facts and the hint says which: how
            long the rep was out, against how much of it was inside an
            institute. See the note on `spanMinutes`. */}
        <SummaryFact
          label="Overall span"
          value={formatDuration(summary.spanMinutes)}
          hint="First check-in to last check-out"
        />
        <SummaryFact label="Visits recorded" value={String(summary.recorded)} />
        <SummaryFact label="Not recorded" value={String(summary.notRecorded)} />
        <SummaryFact
          label="Total visit duration"
          value={formatDuration(summary.totalMinutes)}
          hint="Time on site, completed visits only"
        />
      </div>
    </Card>
  );
}

/**
 * The whole "Field presence" block: the summary, the day in order, and the
 * plans that never happened folded away underneath.
 *
 * EVERY RECORDED VISIT IS SHOWN, with no preview window. The member hub used
 * to cap this at three cards behind a "View all" — which, now that the list is
 * in check-in order and numbered, would have meant "Visit 1, 2, 3" and a
 * button where the rest of the day goes. What is folded instead is the half
 * with nothing to read: the plans with no arrival, whose count is on the
 * toggle itself so a collapsed section still says how much it is hiding.
 */
function PresenceCards({ visits }: { visits: ActivityReport["plannedVisits"] }) {
  const { recorded, notRecorded, summary } = splitFieldPresence(visits);

  return (
    <>
      <PresenceSummary summary={summary} />

      {recorded.length === 0 ? (
        <p className="text-muted-foreground mb-3 text-sm">
          No check-in was recorded against any planned visit in this period.
        </p>
      ) : (
        <div className="space-y-3">
          {recorded.map(({ sequence, visit }) => (
            <PresenceCard key={visit.id} visit={visit} sequence={sequence} />
          ))}
        </div>
      )}

      {notRecorded.length > 0 && (
        <CollapsibleSection
          className="mt-4"
          label={`Not recorded (${notRecorded.length})`}
          defaultCollapsed
          showLabel={`Show not recorded (${notRecorded.length})`}
          hideLabel={`Hide not recorded (${notRecorded.length})`}
          contentClassName="space-y-3"
        >
          {notRecorded.map((visit) => (
            <PresenceCard key={visit.id} visit={visit} sequence={null} />
          ))}
        </CollapsibleSection>
      )}
    </>
  );
}

function PresenceCard({
  visit,
  sequence,
}: {
  visit: ActivityReport["plannedVisits"][number];
  /** Its place in the day, or null for a plan with no arrival to place. */
  sequence: number | null;
}) {
  return (
    <Card className="gap-0 overflow-hidden p-0 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {/* The number is the READING ORDER, not an identifier, so it reads
                in front of the institute rather than as a badge beside it. */}
            {sequence !== null && (
              <span className="text-muted-foreground mr-1.5 font-semibold tabular-nums">
                Visit {sequence}
              </span>
            )}
            {visit.instituteName}
          </p>
          <p className="text-muted-foreground truncate text-xs">
            {formatDate(visit.date)} · {visit.purpose}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          <Badge variant={VISIT_STATUS_BADGE[visit.status]}>{visit.status}</Badge>
          {visit.reportFiled === null ? (
            <Badge variant="neutral">Not logged</Badge>
          ) : (
            <Badge variant={visit.reportFiled ? "success" : "neutral"}>
              {visit.reportFiled ? "Filed" : "No report"}
            </Badge>
          )}
        </div>
      </div>

      {/* A one-pixel gap filled by the border colour, so the two halves are
          divided on a wide screen and stacked cleanly on a phone. */}
      <div className="bg-border grid gap-px sm:grid-cols-2">
        <PresencePanel
          title="Checked in"
          at={visit.checkinAt}
          latitude={visit.checkinLat}
          longitude={visit.checkinLng}
          accuracy={visit.checkinAccuracy}
          area={visit.checkinArea}
          manualReason={
            visit.checkinLocationManual ? (visit.checkinManualReason ?? "No reason given") : null
          }
        />
        <PresencePanel
          title="Checked out"
          at={visit.checkoutAt}
          latitude={visit.checkoutLat}
          longitude={visit.checkoutLng}
          accuracy={visit.checkoutAccuracy}
          area={visit.checkoutArea}
        />
      </div>

      {/* Both real timestamps or nothing: visitMinutes returns null unless it
          has an arrival AND a departure, so a swept or admin-cleared visit
          reads "Not recorded" rather than being given an invented duration. */}
      <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
        <span className="text-muted-foreground text-xs">Total duration</span>
        <span className="text-xs font-semibold tabular-nums">
          {formatDuration(visit.minutes)}
        </span>
      </div>
    </Card>
  );
}

export function ActivitySummary({
  report,
  instituteActivity,
}: {
  report: ActivityReport;
  /**
   * R7's institute-wise table (rows + an overall-totals footer), from the
   * SAME shared model Admin A1 and R1 use (`getInstituteActivityModel()`).
   *
   * OPTIONAL, AND ABSENT ON PURPOSE FOR ONE CALLER. `/report` (a rep's own
   * screen) supplies it and the old per-visit "Field presence" section is
   * replaced here. `/team/[memberId]` (an admin viewing ONE rep) does not:
   * that model has no per-member filter yet — it reads whatever the SIGNED-IN
   * caller's RLS allows, which for an admin is every institute, not the one
   * rep the hub is about. Wiring it in there regardless would show an admin
   * the wrong rep's numbers under the right rep's name, so until the model
   * grows a member filter that screen keeps today's per-visit cards.
   */
  instituteActivity?: {
    rows: InstituteActivityRow[];
    totals: InstituteActivityTotals;
  } | null;
}) {
  const {
    totalVisits,
    institutesCovered,
    meetingsHeld,
    completed,
    pending,
    reported,
    unreported,
    byActivity,
    byInstitute,
    byMonth,
    byYear,
    plannedVisits,
  } = report;

  const activityMax = Math.max(...byActivity.map((a) => a.visits), 0);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat value={totalVisits} label="Total visits" />
        <Stat value={institutesCovered} label="Institutes covered" />
        <Stat value={completed} label="Completed" />
        <Stat
          value={pending}
          label="Pending"
          hint={pending > 0 ? "still open" : undefined}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">By activity</CardTitle>
          </CardHeader>
          <CardContent>
            {totalVisits === 0 ? (
              <p className="text-muted-foreground text-sm">
                Nothing logged in this period.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {byActivity.map((activity) => (
                  <li key={activity.key} className="flex items-center gap-3">
                    <span className="text-muted-foreground w-32 shrink-0 truncate text-sm">
                      {activity.label}
                    </span>
                    <span className="bg-muted h-2.5 flex-1 overflow-hidden rounded-full">
                      <span
                        className="bg-primary block h-full rounded-full"
                        style={{
                          width: `${activityMax > 0 ? Math.round((activity.visits / activityMax) * 100) : 0}%`,
                        }}
                      />
                    </span>
                    <span className="w-8 shrink-0 text-right text-sm font-semibold tabular-nums">
                      {activity.visits}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {/* Rule 7's meetings figure is the plan's, not the log's, so it is
                shown apart from the activity counts rather than mixed in. */}
            <p className="text-muted-foreground mt-4 border-t pt-3 text-xs">
              Meetings held, counted from the daily plan:{" "}
              <span className="text-foreground font-semibold tabular-nums">
                {meetingsHeld}
              </span>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Reporting</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-sm">
                Closing report filed
              </span>
              <Badge variant={unreported === 0 ? "success" : "neutral"}>
                {reported} of {totalVisits}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-sm">Still to write up</span>
              <Badge variant={unreported > 0 ? "warning" : "neutral"}>
                {unreported}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-sm">
                Open loops (Set, not yet Done)
              </span>
              <Badge variant={pending > 0 ? "warning" : "success"}>{pending}</Badge>
            </div>
            <p className="text-muted-foreground pt-1 text-xs leading-relaxed">
              A session or campus visit stays pending until it is closed as Done.
              Every other activity is complete the moment it is logged.
            </p>
          </CardContent>
        </Card>
      </div>

      <div>
        <SectionTitle>Institutes visited</SectionTitle>
        {byInstitute.length === 0 ? (
          <EmptyState
            icon={FileTextIcon}
            title="No institutes visited in this period"
            description="Visits logged against an institute appear here, with how many times each was reached."
          />
        ) : (
          <Card className="gap-0 divide-border divide-y p-0 shadow-xs">
            {byInstitute.map((institute) => (
              <div
                key={institute.id}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{institute.name}</p>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    {institute.typeLabel} · last visit{" "}
                    {formatDate(institute.lastVisit)}
                  </p>
                </div>
                <Badge variant="secondary" className="shrink-0">
                  {institute.visits} visit{institute.visits === 1 ? "" : "s"}
                </Badge>
              </div>
            ))}
          </Card>
        )}
      </div>

      <div>
        <SectionTitle>
          {instituteActivity ? "Institute activity" : "Field presence"}
        </SectionTitle>
        {instituteActivity ? (
          // R7 — institute-wise, with an overall-totals footer. See the
          // component's own comment for why this replaces the per-visit list
          // for this caller and not for every caller of this component.
          <InstitutePresenceTable
            rows={instituteActivity.rows}
            totals={instituteActivity.totals}
          />
        ) : plannedVisits.length === 0 ? (
          <EmptyState
            icon={FileTextIcon}
            title="No planned visits in this period"
            description="Check-in and check-out times, locations and time on site appear here for every planned visit."
          />
        ) : (
          /*
           * A CARD PER VISIT, NOT A ROW PER VISIT.
           *
           * This was a seven-column table scrolling sideways inside its own box,
           * with the arrival and the departure crammed into one cell each as
           * four stacked unlabelled lines. Asked to show the same four facts on
           * both sides, that layout could only get wider — and it was already
           * past the width of the phone every other screen in this app is built
           * for. Two labelled panels side by side say more in less room, and
           * stack rather than scroll when there is none.
           *
           * SPLIT IN TWO SINCE, with a summary over the top — see
           * `PresenceCards` for why the recorded half is never windowed and
           * the unrecorded half always is.
           */
          <PresenceCards visits={plannedVisits} />
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              By month · {byMonth[0]?.key.slice(0, 4)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Bars
              buckets={byMonth}
              emptyLabel="Nothing logged in this year yet."
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By year</CardTitle>
          </CardHeader>
          <CardContent>
            <Bars
              buckets={byYear}
              emptyLabel="No visits logged yet."
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
