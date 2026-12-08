/**
 * The member hub's "Field presence" list, split and totalled.
 *
 * ONE ARRIVAL IS EITHER RECORDED OR IT IS NOT, and the two halves answer
 * different questions. A plan the rep actually checked in to is EVIDENCE — a
 * timestamp, a position, a duration, and an admin reads it in the order the
 * day happened. A plan with no arrival is an INTENTION, and nothing more; it
 * carries no time of its own, because `daily_plans` has no scheduled-time
 * column and never has. Interleaving the two put rows with nothing to say in
 * the middle of the sequence an admin was trying to follow.
 *
 * PURE, AND NO DOM. Everything on this screen that is arithmetic rather than
 * markup lives here, the way `describeCell()` and `describeDetailRow()` do for
 * the Daily Field Activity report — so the numbers an admin acts on can be
 * asserted without rendering anything, and the component is left deciding only
 * how they look.
 *
 * NOTHING HERE READS THE DATABASE and nothing here formats. Minutes stay
 * minutes and timestamps stay ISO strings; `formatDuration()` and
 * `formatDateTime()` are the component's business, so this module cannot
 * disagree with the cards about what a time looks like.
 */

/**
 * The shape this module needs off a planned visit — a structural subset of
 * `PlannedVisit`, deliberately NOT an import of it.
 *
 * `activity-report.ts` is `server-only`; depending on its type would be
 * harmless (types are erased) but would also mean a pure helper could not be
 * exercised without standing up the report's whole model. A test builds five
 * fields instead of twenty.
 */
export interface FieldPresenceVisit {
  date: string;
  instituteName: string;
  checkinAt: string | null;
  checkoutAt: string | null;
  /** Minutes on site. Null unless BOTH ends exist — see `visitMinutes()`. */
  minutes: number | null;
  /**
   * Set when the plan was cancelled (migration 0049), null otherwise.
   *
   * OPTIONAL BECAUSE THE QUERY ALREADY DROPS THEM, and checked anyway. A
   * cancelled plan is a visit that was called off, not a visit the rep failed
   * to make, so counting it as "not recorded" would read as a missed
   * commitment on the one screen a rep is judged from. The query filters it
   * (which also keeps cancelled coordinates out of the place-cache read) and
   * this guard means the split is still correct for any caller that does not.
   */
  cancelledAt?: string | null;
}

/** One recorded arrival, with its place in the day's sequence. */
export interface SequencedVisit<T> {
  /** 1-based, by check-in time. "Visit 1" is the first arrival of the range. */
  sequence: number;
  visit: T;
}

export interface FieldPresenceSummary {
  /** Earliest check-in among the recorded visits, or null when there are none. */
  firstCheckinAt: string | null;
  /**
   * Latest check-out among the recorded visits, or null.
   *
   * ⚠ NULL IS NOT "no visits". A rep still inside their only visit of the day
   * has a first check-in and no last check-out at all, which is a true and
   * common state rather than a gap to fill from somewhere else.
   */
  lastCheckoutAt: string | null;
  recorded: number;
  notRecorded: number;
  /**
   * Time actually spent on site, summed over the recorded visits.
   *
   * An open visit contributes NOTHING — `minutes` is null until both ends
   * exist — so this is the total that is known, never an estimate. A day of
   * nothing but unrecorded plans totals zero, which is the honest answer.
   */
  totalMinutes: number;
  /**
   * Wall-clock minutes from the first check-in to the last check-out, or null
   * when either end is missing.
   *
   * NOT the same number as `totalMinutes` and worth both: the span is how long
   * the rep was out, the total is how much of it was inside an institute. A
   * 9am-to-5pm span holding 3h of visits is a different day from one holding
   * 7h, and only the pair says which.
   */
  spanMinutes: number | null;
}

export interface FieldPresenceSplit<T> {
  /** Every recorded arrival, oldest first, numbered 1..N in that order. */
  recorded: SequencedVisit<T>[];
  /** Every plan with no arrival: newest date first, then by institute name. */
  notRecorded: T[];
  summary: FieldPresenceSummary;
}

/** Epoch milliseconds, or null when there is nothing parseable to compare. */
function millis(at: string | null): number | null {
  if (at === null) return null;
  const ms = new Date(at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Split one rep's planned visits into what was recorded and what was not,
 * order each half, number the recorded ones, and total the day.
 *
 * SORTED BY INSTANT, NEVER BY STRING. The timestamps come back from PostgREST
 * as ISO-8601 with an offset, and two rows written from different offsets
 * ("…T09:00:00+05:30" and "…T04:30:00Z" are the same moment) sort in the wrong
 * order lexicographically while comparing equal as instants. Parsing is the
 * only comparison that is right for every row.
 *
 * Generic, so the caller gets its OWN rows back rather than this module's
 * subset of them — the cards need every field, and a mapped copy would be a
 * second place for one to be forgotten.
 */
export function splitFieldPresence<T extends FieldPresenceVisit>(
  visits: readonly T[],
): FieldPresenceSplit<T> {
  const live = visits.filter((visit) => (visit.cancelledAt ?? null) === null);

  const recorded = live
    .filter((visit) => visit.checkinAt !== null)
    // Ties keep a stable, explicable order rather than whatever the query gave.
    .sort(
      (a, b) =>
        (millis(a.checkinAt) ?? 0) - (millis(b.checkinAt) ?? 0) ||
        a.instituteName.localeCompare(b.instituteName),
    )
    .map((visit, index) => ({ sequence: index + 1, visit }));

  /*
   * Newest day first, because a plan with no arrival has no time of its own to
   * order it by and the day is the only thing it can be placed under. Ordered
   * the OPPOSITE way to the recorded half on purpose: that half is a sequence
   * to read forwards, this one is a backlog, and the most recent omission is
   * the one worth seeing first.
   */
  const notRecorded = live
    .filter((visit) => visit.checkinAt === null)
    .sort(
      (a, b) => b.date.localeCompare(a.date) || a.instituteName.localeCompare(b.instituteName),
    );

  let firstCheckinAt: string | null = null;
  let lastCheckoutAt: string | null = null;
  let totalMinutes = 0;

  for (const { visit } of recorded) {
    // The array is already sorted, so the first and last would do — read off
    // the values instead, so the totals stay right if the ordering ever moves.
    const inAt = millis(visit.checkinAt);
    if (inAt !== null && (firstCheckinAt === null || inAt < millis(firstCheckinAt)!)) {
      firstCheckinAt = visit.checkinAt;
    }
    const outAt = millis(visit.checkoutAt);
    if (outAt !== null && (lastCheckoutAt === null || outAt > millis(lastCheckoutAt)!)) {
      lastCheckoutAt = visit.checkoutAt;
    }
    if (visit.minutes !== null && Number.isFinite(visit.minutes) && visit.minutes > 0) {
      totalMinutes += visit.minutes;
    }
  }

  const from = millis(firstCheckinAt);
  const to = millis(lastCheckoutAt);
  /*
   * Clamped at zero rather than allowed negative. It should be impossible —
   * the last check-out cannot precede the first check-in — but a clock-skewed
   * row would otherwise print "-12h 0m" on a client's report, and a zero span
   * is the less wrong of the two.
   */
  const spanMinutes =
    from === null || to === null ? null : Math.max(0, Math.round((to - from) / 60000));

  return {
    recorded,
    notRecorded,
    summary: {
      firstCheckinAt,
      lastCheckoutAt,
      recorded: recorded.length,
      notRecorded: notRecorded.length,
      totalMinutes,
      spanMinutes,
    },
  };
}
