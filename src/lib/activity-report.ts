import "server-only";
import { areasFor } from "@/lib/place-cache";
import { cellFor } from "@/lib/places";

import { createClient } from "@/lib/supabase/server";
import { todayISO } from "@/lib/dates";
import { logError } from "@/lib/errors";
import { instituteNameOr } from "@/lib/institute-scope";
import {
  matchesInstituteSearch,
  normaliseInstituteSearch,
} from "@/lib/institute-search";
import { periodRange, type Period } from "@/lib/periods";
import { ACTIVITIES, activityLabelFor } from "@/lib/validation/visit";
import { TYPE_LABELS, type InstituteType } from "@/lib/validation/institute";
import {
  visitMinutes,
  visitStatusOf,
  type VisitStatus,
} from "@/lib/validation/checkin";

/**
 * One rep's field activity, aggregated.
 *
 * This reads the same tables /review reads and adds nothing to them. The
 * difference is the question: /review lists individual visits so an admin can
 * read one, this counts them so management can see a pattern. Keeping them
 * apart is deliberate — a list that also tried to be a summary would page at
 * fifty rows and quietly under-report every total.
 *
 * Everything is scoped by RLS, which is what actually decides whose rows come
 * back: a rep's queries return only their own visits, an admin's return the
 * team's. The member filter is for correctness of the answer, not for security.
 *
 * COUNTED BY `date`, the day the work was logged, exactly as Rule 7 counts the
 * weekly figures — so the report and the Targets screen can never disagree
 * about which period a visit falls in.
 */

export interface ActivityCount {
  key: string;
  label: string;
  visits: number;
}

export interface InstituteVisits {
  id: string;
  name: string;
  type: InstituteType | null;
  typeLabel: string;
  visits: number;
  lastVisit: string;
}

export interface PeriodBucket {
  /** "2026-09" for a month, "2026" for a year. */
  key: string;
  label: string;
  visits: number;
}

/**
 * One planned visit with its field-presence record (migration 0014).
 *
 * Status and duration are derived here from the timestamps, never read from a
 * stored column — the database derives them the same way through
 * plan_visit_status() and plan_visit_minutes(), and a third copy would be a
 * third chance to disagree.
 */
export interface PlannedVisit {
  id: string;
  date: string;
  instituteName: string;
  purpose: string;
  checkinAt: string | null;
  checkinLat: number | null;
  checkinLng: number | null;
  checkinAccuracy: number | null;
  /**
   * #6 — this arrival had no device position and the rep said why.
   * Surfaced to admins because an override nobody can see is a bypass.
   */
  checkinLocationManual: boolean;
  checkinManualReason: string | null;
  /** Approximate area for the check-in position, from the shared place cache. */
  checkinArea: string | null;
  checkoutAt: string | null;
  checkoutLat: number | null;
  checkoutLng: number | null;
  checkoutAccuracy: number | null;
  /** Approximate area for the check-out position. Never the institute's own. */
  checkoutArea: string | null;
  status: VisitStatus;
  /** Minutes on site, or null when a check-out never happened. */
  minutes: number | null;
  /** Whether the visit logged against this plan carries a closing report. */
  reportFiled: boolean | null;
  /**
   * When the plan was called off (migration 0049), or null.
   *
   * ⚠ ALWAYS NULL AS THIS REPORT BUILDS IT, because the query below filters
   * cancelled rows out — carried on the type anyway so the shape is honest
   * about what a `daily_plans` row holds, and so `splitFieldPresence()` can
   * ask the question itself rather than trusting whoever assembled the array.
   */
  cancelledAt: string | null;
}

export interface ActivityReport {
  memberId: string;
  memberName: string;
  /**
   * The range actually counted over.
   *
   * ⚠ BOTH ENDS ARE EMPTY STRINGS FOR ALL TIME, which is the one shape a
   * reader of this field has to handle. Every other mode resolves to two real
   * dates; `period=all` deliberately sends no bound to any query, and a
   * fabricated "0001-01-01 to 9999-12-31" would be a range nobody chose
   * appearing in a heading and in an export filename.
   */
  range: { start: string; end: string };

  /** Whether this report was counted with no date bound at all. */
  allTime: boolean;

  /**
   * The institute-name search the report was narrowed by, normalised as the
   * database normalised it. '' when there was none.
   */
  search: string;

  /**
   * How many of the rep's institutes the search matched.
   *
   * ⚠ NULL WHEN THERE IS NO SEARCH, and that is a different answer from 0. No
   * search means "every institute, no resolution step ran"; 0 means "the
   * reader typed something and nothing matched", which is why every count
   * below is zero and is worth saying on screen rather than leaving to look
   * like a quiet month.
   */
  searchMatches: number | null;

  totalVisits: number;
  institutesCovered: number;
  /** Rule 7's meetings figure: plan entries actually held, not visit rows. */
  meetingsHeld: number;

  /**
   * Rule 3's open loops. A session or campus visit logged as "Set" is pending
   * until it is closed as "Done"; every other activity is a one-shot and counts
   * as completed the moment it is logged.
   */
  completed: number;
  pending: number;

  /** Whether a closing report has been filed, which is a different axis. */
  reported: number;
  unreported: number;

  byActivity: ActivityCount[];
  byInstitute: InstituteVisits[];

  /**
   * Every month of every year the counted range touches.
   *
   * ONE YEAR IS THE ORDINARY CASE and gives exactly the twelve buckets this
   * always gave, labelled "Jan".."Dec". A custom range that crosses a year
   * boundary — and all-time, which usually does — gives twelve per year,
   * labelled with the year so two Decembers can be told apart. `key` is always
   * `YYYY-MM`, so a caller can read the span off the first and last entries
   * rather than being told it separately.
   */
  byMonth: PeriodBucket[];
  /** Every year this rep has logged anything in, oldest first. */
  byYear: PeriodBucket[];

  /** Planned visits in the period, with their check-in/out record. */
  plannedVisits: PlannedVisit[];
}

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** A visit as the aggregation selects it. */
interface RawVisit {
  date: string;
  activity: string;
  lifecycle_status: string | null;
  /**
   * Stamped by `close_visit()` when a LATER visit closes this "Set".
   *
   * The row keeps `lifecycle_status = 'Set'` for ever — Stage 3 closes a loop
   * by visiting again rather than by flipping this row, so that week 1 keeps
   * its Sessions Set and week 3 earns its Sessions Done. That is exactly what
   * makes the lifecycle alone unable to say whether a loop is still open, and
   * why `isPending()` has to read both fields.
   */
  closed_at: string | null;
  reported_at: string | null;
  institute_id: string;
  /**
   * The arrival this visit was logged against.
   *
   * Written by `close_visit()` since 0018 and by `log_visit()` as well from
   * 0033 — so a REPORTED visit has always carried it, and an unreported one
   * carries it only if it was logged after that migration. Both cases are
   * handled where it is read.
   */
  daily_plan_id: string | null;
  institutes: { name: string | null; type: string | null } | null;
}

interface RawPlan {
  id: string;
  date: string;
  purpose: string;
  institute_id: string;
  checkin_at: string | null;
  checkin_lat: number | null;
  checkin_lng: number | null;
  checkin_accuracy: number | null;
  checkin_location_manual: boolean | null;
  checkin_manual_reason: string | null;
  checkout_at: string | null;
  checkout_lat: number | null;
  checkout_lng: number | null;
  checkout_accuracy: number | null;
  checkout_missing: boolean | null;
  cancelled_at: string | null;
  institutes: { name: string | null } | null;
}

/**
 * Rule 3: only a session or a campus visit can be pending, and only while it
 * still says "Set" AND nothing has closed it. Written as a predicate rather
 * than inline so the report and any later screen answer it the same way.
 *
 * BOTH HALVES ARE LOAD-BEARING, AND THE SECOND ONE WAS MISSING.
 *
 * Stage 3 stopped closing a loop by flipping the row. A session set in week 1
 * and held in week 3 is now TWO visits: the completing row carries
 * `closes_visit_id`, and the original keeps `lifecycle_status = 'Set'` so that
 * week 1 keeps its Sessions Set rather than having the credit moved. A
 * `closed_at` stamp is the only thing that ever comes back to mark it done.
 *
 * Reading the lifecycle alone therefore counted every "Set" ever logged,
 * closed or not — a number that could only rise, printed under a label reading
 * "Set, not yet Done". `openLoopsAt()` in visits.ts has always asked both
 * questions; this and the Overview tile now match it. The three must agree.
 *
 * Exported so the rule can be tested without a database, which is the only way
 * to prove a CLOSED "Set" is not counted.
 */
export function isPending(visit: {
  lifecycle_status: string | null;
  closed_at: string | null;
}): boolean {
  return visit.lifecycle_status === "Set" && visit.closed_at === null;
}

/**
 * What to count over, when the three period tabs are not the answer.
 *
 * ⚠ ADDITIVE, AND EVERY FIELD IS OPTIONAL. Passing nothing gives exactly the
 * old behaviour — `periodRange(period, periodStart)` — which is what
 * `/team/[memberId]` does and must keep doing. `period`/`periodStart` stay in
 * the signature as the fallback rather than being replaced, so the member hub
 * needed no change at all.
 */
export interface ActivityReportScope {
  /**
   * An explicit inclusive range, used INSTEAD OF `periodRange()`.
   *
   * This is what `?period=custom&from=&to=` resolves to. Already validated by
   * the caller — this function puts it straight into `.gte()`/`.lte()`.
   */
  range?: { start: string; end: string };
  /**
   * No date bound at all, on any query. `?period=all`.
   *
   * ⚠ NOT "a very wide range". A fabricated 1000-year window would drop any
   * row whose date fell outside it and would print dates nobody chose into the
   * heading and the filename. Omitting the bound is both truer and cheaper.
   * Takes precedence over `range` if somehow both arrive.
   */
  allTime?: boolean;
  /**
   * Narrow every read to these institutes, from the institute-name search.
   *
   * ⚠ `undefined` AND `[]` MEAN DIFFERENT THINGS. Undefined is "no search, do
   * not narrow"; an empty array is "the reader searched and nothing matched",
   * which is a zeroed report and not an unfiltered one. The empty case is
   * short-circuited below rather than sent to PostgREST as `in.()`.
   */
  instituteIds?: readonly string[];
  /** The normalised search these ids came from, carried onto the report. */
  search?: string;
}

/**
 * Every year the counted range touches, as four-character strings.
 *
 * ONE ENTRY IS THE ORDINARY CASE. A custom range can cross a year boundary and
 * all-time usually does, which is precisely what `periodStart.slice(0, 4)` —
 * the single year this used to read — could not express: a 1 December to 15
 * January range reported December's visits under January's column and lost the
 * other year entirely.
 */
function yearsSpanning(
  start: string,
  end: string,
): string[] {
  const first = Number(start.slice(0, 4));
  const last = Number(end.slice(0, 4));
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) {
    return [start.slice(0, 4)];
  }
  const years: string[] = [];
  for (let year = first; year <= last; year += 1) years.push(String(year));
  return years;
}

/**
 * The month buckets for a set of years, newest-last, with the counts filled in.
 *
 * A single year keeps the bare "Jan".."Dec" labels this always printed; more
 * than one appends the year, because "Dec" twice in one list is unreadable.
 */
function monthBuckets(
  years: readonly string[],
  counts: Map<string, number>,
): PeriodBucket[] {
  const multi = years.length > 1;
  return years.flatMap((year) =>
    MONTH_LABELS.map((label, index) => {
      const key = `${year}-${String(index + 1).padStart(2, "0")}`;
      return {
        key,
        label: multi ? `${label} ${year.slice(2)}` : label,
        visits: counts.get(key) ?? 0,
      };
    }),
  );
}

/**
 * The institutes of this rep's own whose name, city or area contains `search`.
 *
 * ⚠ THE SAME SET THE RPC's `p_search` PRODUCES, and that is the requirement
 * rather than a convenience. `/report` narrows the summary cards from here and
 * the institute-wise table from `audit_rep_institute_activity`; if the two
 * resolved different institutes, one screen would show counts for a set its own
 * table did not list, and both numbers would look plausible.
 *
 * So the predicate comes from `lib/institute-search.ts` — the one definition,
 * mirroring 0083's SQL clause — and the row set comes from the same place the
 * RPC's `registry` CTE reads: this rep's own, undeleted. `registered_by` rather
 * than "institutes they visited" because that IS the RPC's registry, and
 * because after 0028 a rep can only visit their own anyway.
 *
 * Filtered in TypeScript, not in the query, because PostgREST cannot express
 * `strpos(lower(concat_ws(...)))` — see that module's header for why the
 * `ilike`-through-`or` alternative was refused. The read is `id,name,city,area`
 * over one rep's registry, which is a couple of hundred rows at most.
 */
async function searchedInstituteIds(
  supabase: Awaited<ReturnType<typeof createClient>>,
  memberId: string,
  search: string,
): Promise<{ ok: true; ids: string[] } | { ok: false }> {
  const { data, error } = await supabase
    .from("institutes")
    .select("id, name, city, area")
    .eq("registered_by", memberId)
    .is("deleted_at", null);

  if (error) {
    logError("report:institute-search", error);
    return { ok: false };
  }

  const rows = (data ?? []) as {
    id: string;
    name: string | null;
    city: string | null;
    area: string | null;
  }[];

  return {
    ok: true,
    ids: rows.filter((row) => matchesInstituteSearch(row, search)).map((row) => row.id),
  };
}

/** A report that counted nothing, for the "searched and nothing matched" case. */
function emptyReport(
  memberId: string,
  memberName: string,
  range: { start: string; end: string },
  allTime: boolean,
  search: string,
  searchMatches: number | null,
): ActivityReport {
  const years = allTime
    ? [todayISO().slice(0, 4)]
    : yearsSpanning(range.start, range.end);
  return {
    memberId,
    memberName,
    range,
    allTime,
    search,
    searchMatches,
    totalVisits: 0,
    institutesCovered: 0,
    meetingsHeld: 0,
    completed: 0,
    pending: 0,
    reported: 0,
    unreported: 0,
    byActivity: ACTIVITIES.map((a) => ({ key: a.key, label: a.label, visits: 0 })),
    byInstitute: [],
    byMonth: monthBuckets(years, new Map()),
    byYear: [],
    plannedVisits: [],
  };
}

export async function getActivityReport(
  memberId: string,
  memberName: string,
  period: Period,
  periodStart: string,
  scope: ActivityReportScope = {},
): Promise<{ ok: true; report: ActivityReport } | { ok: false }> {
  const supabase = await createClient();

  /*
   * THE RANGE, FROM WHICHEVER OF THE THREE SOURCES APPLIES.
   *
   * all-time wins, then an explicit range, then the period grid. `bounded` is
   * null only for all-time, and is what every `.gte()`/`.lte()` below is
   * guarded on — the bound is OMITTED rather than widened, so a visit dated
   * outside any window a caller could have invented is still counted.
   */
  const allTime = scope.allTime === true;
  const bounded = allTime ? null : (scope.range ?? periodRange(period, periodStart));
  // Empty strings for all time: see ActivityReport.range for why this is not a
  // fabricated pair of sentinel dates.
  const range = bounded ?? { start: "", end: "" };

  const search = normaliseInstituteSearch(scope.search);
  /*
   * The institute filter.
   *
   * Resolved BEFORE the five reads rather than alongside them, because four of
   * them take the ids as a filter. One extra round trip, and only when a reader
   * has actually typed something.
   */
  let instituteIds: readonly string[] | undefined = scope.instituteIds;
  if (instituteIds === undefined && search !== "") {
    const resolved = await searchedInstituteIds(supabase, memberId, search);
    if (!resolved.ok) return { ok: false };
    instituteIds = resolved.ids;
  }
  const searchMatches = instituteIds === undefined ? null : instituteIds.length;

  /*
   * Nothing matched, so nothing is counted — and no query is sent.
   *
   * `.in("institute_id", [])` is a filter PostgREST renders as `in.()`, which
   * is at best an empty result and at worst a 400; either way five round trips
   * to learn what is already known. The zeroed report is the honest answer and
   * the screen says WHY it is zero, from `searchMatches === 0`.
   */
  if (instituteIds !== undefined && instituteIds.length === 0) {
    return {
      ok: true,
      report: emptyReport(memberId, memberName, range, allTime, search, 0),
    };
  }

  // Which years the month rollup covers. For all-time there is no range to read
  // them off, so they come from the data itself, below.
  const rollupYears = bounded ? yearsSpanning(bounded.start, bounded.end) : null;

  /*
   * THE FIVE READS, BUILT WITH `let` AND CONDITIONAL CHAINING.
   *
   * The same idiom `activity-export.ts` uses for its own optional member and
   * campus filters, and for a reason beyond consistency: a generic helper that
   * took a builder and returned it narrowed makes TypeScript instantiate
   * PostgREST's result type through one more layer than it can cope with
   * (TS2589, "type instantiation is excessively deep"). Written out, each query
   * keeps its own inferred row type and the filters read in the order they
   * apply.
   *
   * Two optional filters, and which reads take which is deliberate:
   *
   *   the date range   every read EXCEPT the year rollup, which is "ever"
   *   the institutes   every read, including the year rollup
   */
  let inRangeQuery = supabase
    .from("visits")
    .select(
      "date, activity, lifecycle_status, closed_at, reported_at, institute_id, daily_plan_id, institutes(name, type)",
    )
    .eq("member", memberId);
  if (bounded) {
    inRangeQuery = inRangeQuery.gte("date", bounded.start).lte("date", bounded.end);
  }
  if (instituteIds) inRangeQuery = inRangeQuery.in("institute_id", instituteIds);

  // Rule 7's meetings half, which never comes from the visits log.
  let plansHeldQuery = supabase
    .from("daily_plans")
    .select("id", { count: "exact", head: true })
    .eq("member", memberId)
    .eq("meetings_actual", 1);
  if (bounded) {
    plansHeldQuery = plansHeldQuery.gte("date", bounded.start).lte("date", bounded.end);
  }
  if (instituteIds) plansHeldQuery = plansHeldQuery.in("institute_id", instituteIds);

  /*
   * The month-by-month rollup, across every year the range touches. Only the
   * date is needed, so this stays cheap however many visits there are.
   *
   * For all-time this is unbounded, which makes it the same read as `allVisits`
   * below — kept as its own query rather than collapsed, because the bounded
   * case is the common one and reads ONE year rather than the whole history.
   */
  let monthQuery = supabase.from("visits").select("date").eq("member", memberId);
  if (rollupYears) {
    monthQuery = monthQuery
      .gte("date", `${rollupYears[0]}-01-01`)
      .lte("date", `${rollupYears[rollupYears.length - 1]}-12-31`);
  }
  if (instituteIds) monthQuery = monthQuery.in("institute_id", instituteIds);

  /*
   * The year-by-year rollup, over everything this rep has ever logged.
   *
   * Deliberately NEVER date-bounded — "every year you logged anything in" is
   * the question, and bounding it would reduce the card to the one or two years
   * already on screen. It IS institute-narrowed, though: with a search applied
   * the honest answer is "every year you logged anything AT THESE INSTITUTES",
   * and leaving it unfiltered would be the one card on the screen still
   * counting the whole registry.
   */
  let allVisitsQuery = supabase.from("visits").select("date").eq("member", memberId);
  if (instituteIds) allVisitsQuery = allVisitsQuery.in("institute_id", instituteIds);

  /*
   * The planned visits themselves, which is where the presence record lives.
   *
   * CANCELLED PLANS ARE EXCLUDED, and that is the same predicate the Daily
   * Field Activity report counts by (`dp.cancelled_at is null`, migration
   * 0080) — so the two screens cannot disagree about how many arrivals a day
   * holds. A plan that was called off is not a visit the rep failed to make;
   * leaving it in would put it in the "Not recorded" list below, which reads
   * as an omission rather than a cancellation.
   *
   * Filtered in the QUERY rather than in the mapping so a cancelled row's
   * coordinates never reach the place-cache read either.
   */
  let plannedQuery = supabase
    .from("daily_plans")
    .select(
      "id, date, purpose, institute_id, checkin_at, checkin_lat, checkin_lng, checkin_accuracy, checkin_location_manual, checkin_manual_reason, checkout_at, checkout_lat, checkout_lng, checkout_accuracy, checkout_missing, cancelled_at, institutes(name)",
    )
    .eq("member", memberId)
    .is("cancelled_at", null);
  if (bounded) {
    plannedQuery = plannedQuery.gte("date", bounded.start).lte("date", bounded.end);
  }
  if (instituteIds) plannedQuery = plannedQuery.in("institute_id", instituteIds);

  const [inRange, plansHeld, yearVisits, allVisits, plannedRows] = await Promise.all([
    inRangeQuery.order("date", { ascending: false }),
    plansHeldQuery,
    monthQuery,
    allVisitsQuery,
    plannedQuery.order("date", { ascending: false }),
  ]);

  for (const [context, result] of [
    ["report:in-range", inRange],
    ["report:plans", plansHeld],
    ["report:year", yearVisits],
    ["report:all", allVisits],
    ["report:plans", plannedRows],
  ] as const) {
    if (result.error) {
      logError(context, result.error);
      return { ok: false };
    }
  }

  const visits = (inRange.data ?? []) as unknown as RawVisit[];

  // --- activity breakdown, in the app's own activity order -------------------
  const activityCounts = new Map<string, number>();
  for (const visit of visits) {
    activityCounts.set(visit.activity, (activityCounts.get(visit.activity) ?? 0) + 1);
  }
  const byActivity: ActivityCount[] = ACTIVITIES.map((a) => ({
    key: a.key,
    label: a.label,
    visits: activityCounts.get(a.key) ?? 0,
  }));

  // --- per institute --------------------------------------------------------
  const institutes = new Map<string, InstituteVisits>();
  for (const visit of visits) {
    const existing = institutes.get(visit.institute_id);
    if (existing) {
      existing.visits += 1;
      // Rows arrive newest first, so the first date seen is the latest.
      if (visit.date > existing.lastVisit) existing.lastVisit = visit.date;
    } else {
      const type = (visit.institutes?.type ?? null) as InstituteType | null;
      institutes.set(visit.institute_id, {
        id: visit.institute_id,
        name: instituteNameOr(visit.institutes?.name, "activity-report"),
        type,
        typeLabel: type ? TYPE_LABELS[type] : "Other",
        visits: 1,
        lastVisit: visit.date,
      });
    }
  }
  const byInstitute = [...institutes.values()].sort(
    (a, b) => b.visits - a.visits || a.name.localeCompare(b.name),
  );

  // --- month and year rollups ----------------------------------------------
  const monthCounts = new Map<string, number>();
  for (const row of yearVisits.data ?? []) {
    const key = row.date.slice(0, 7);
    monthCounts.set(key, (monthCounts.get(key) ?? 0) + 1);
  }
  /*
   * For a bounded range the years come from the RANGE, so a quiet month inside
   * it still gets its empty bucket — "nothing happened in February" and
   * "February is not in this report" are different answers.
   *
   * For all-time there is no range to read them off, so they come from the data
   * itself. An all-time report for a rep who has logged nothing would otherwise
   * have no buckets at all and `Bars` would have nothing to scale against; the
   * current year is the readable fallback, and is what `emptyReport()` uses for
   * the same reason.
   */
  const byMonth: PeriodBucket[] = monthBuckets(
    rollupYears ??
      (monthCounts.size > 0
        ? yearsSpanning(
            [...monthCounts.keys()].sort()[0],
            [...monthCounts.keys()].sort().at(-1)!,
          )
        : [todayISO().slice(0, 4)]),
    monthCounts,
  );

  const yearCounts = new Map<string, number>();
  for (const row of allVisits.data ?? []) {
    const key = row.date.slice(0, 4);
    yearCounts.set(key, (yearCounts.get(key) ?? 0) + 1);
  }
  const byYear: PeriodBucket[] = [...yearCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, visits]) => ({ key, label: key, visits }));

  /*
   * A plan's closing-report state, from the visit logged against it.
   *
   * THIS WAS KEYED ON `date|institute_id` and said so: "same member, same day,
   * same institute, which is exactly what makes a plan row unique." Migration
   * 0033 makes it no longer unique, and a single-keyed map then silently
   * answers for the wrong visit — three visits to one school in a day collapse
   * to one entry, last write wins, and all three plan rows on the admin's
   * report show whichever one happened to be written last. Not a crash; a
   * quietly wrong column, which is worse.
   *
   * TWO MAPS, because the link is not always there. `daily_plan_id` is exact
   * and is what any visit reported through `close_visit()` carries, plus
   * anything logged from 0033 on. A visit with no link — unreported and logged
   * before that migration — still has to be found, and for those rows the old
   * triple is still correct, because the constraint that made it unique was
   * still standing when they were written.
   *
   * Read plan-first, so an exact match always beats the fallback.
   */
  const reportByPlan = new Map<string, boolean>();
  const reportByDayAndInstitute = new Map<string, boolean>();
  for (const visit of visits) {
    const filed = visit.reported_at !== null;
    if (visit.daily_plan_id) reportByPlan.set(visit.daily_plan_id, filed);
    else reportByDayAndInstitute.set(`${visit.date}|${visit.institute_id}`, filed);
  }

  const planRows = (plannedRows.data ?? []) as unknown as RawPlan[];

  // One cache read for the whole table. Read-only: an admin opening a report
  // never triggers a geocode, however many rows are on it.
  const areas = await areasFor(
    planRows.flatMap((plan) => [
      { latitude: plan.checkin_lat, longitude: plan.checkin_lng },
      { latitude: plan.checkout_lat, longitude: plan.checkout_lng },
    ]),
  );
  const areaAt = (lat: number | null, lng: number | null) =>
    lat === null || lng === null ? null : (areas.get(cellFor(lat, lng)) ?? null);

  const plannedVisits: PlannedVisit[] = planRows.map(
    (plan) => {
      const state = {
        checkinAt: plan.checkin_at,
        checkoutAt: plan.checkout_at,
        checkoutMissing: plan.checkout_missing ?? false,
      };
      return {
        id: plan.id,
        date: plan.date,
        instituteName: instituteNameOr(plan.institutes?.name, "activity-report"),
        purpose: plan.purpose,
        checkinAt: plan.checkin_at,
        checkinLat: plan.checkin_lat,
        checkinLng: plan.checkin_lng,
        checkinAccuracy: plan.checkin_accuracy,
        checkinLocationManual: plan.checkin_location_manual ?? false,
        checkinManualReason: plan.checkin_manual_reason ?? null,
        checkinArea: areaAt(plan.checkin_lat, plan.checkin_lng),
        checkoutAt: plan.checkout_at,
        checkoutLat: plan.checkout_lat,
        checkoutLng: plan.checkout_lng,
        checkoutAccuracy: plan.checkout_accuracy,
        checkoutArea: areaAt(plan.checkout_lat, plan.checkout_lng),
        status: visitStatusOf(state),
        minutes: visitMinutes(state),
        // Plan-first, then the pre-0033 fallback. Null still means what it
        // meant: nothing was logged against this plan at all.
        reportFiled:
          reportByPlan.get(plan.id) ??
          reportByDayAndInstitute.get(`${plan.date}|${plan.institute_id}`) ??
          null,
        cancelledAt: plan.cancelled_at,
      };
    },
  );

  const pending = visits.filter(isPending).length;
  const reported = visits.filter((v) => v.reported_at !== null).length;

  return {
    ok: true,
    report: {
      memberId,
      memberName,
      range,
      allTime,
      search,
      searchMatches,
      totalVisits: visits.length,
      institutesCovered: institutes.size,
      meetingsHeld: plansHeld.count ?? 0,
      completed: visits.length - pending,
      pending,
      reported,
      unreported: visits.length - reported,
      byActivity,
      byInstitute,
      byMonth,
      byYear,
      plannedVisits,
    },
  };
}

/** Re-exported so a caller does not need to reach into the visit vocabulary. */
export { activityLabelFor };
