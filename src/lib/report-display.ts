/**
 * Reading a closing report that could have been filed by either form.
 *
 * Two fields are recorded in different places depending on which era filed the
 * report, and the view got this wrong in both directions at once: it read only
 * the retired long report's columns, so every report filed by the SHORT form —
 * which is every report the app has taken since 0019 — rendered "—" for the
 * note and "Nobody was recorded" for the person met, over data that was sitting
 * in the row the whole time.
 *
 * These are pure so the choice can be tested without rendering anything, and so
 * there is one answer to "where does this field live" rather than one per
 * component. Kept out of `closing-report.ts` because that module is
 * `server-only`; same split, and same reason, as `campus-display.ts`.
 */

import { formatTime } from "@/lib/dates";
import { formatDuration, visitMinutes } from "@/lib/validation/checkin";

/** Blank, whitespace and null all mean "not recorded". */
function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * What they said, from whichever column holds it.
 *
 * The short form's "What did they say?" is `visits.notes` (written by
 * `close_visit()`'s `p_notes`); the retired long report wrote
 * `discussion_summary`. A report has one or the other. `notes` wins where both
 * somehow exist, because only the current form can have written it.
 */
export function discussionOf(report: {
  notes: string | null;
  discussion_summary: string | null;
}): string | null {
  return present(report.notes) ?? present(report.discussion_summary);
}

/** One person met, as the short form records them. */
export interface MetPerson {
  name: string;
  phone: string | null;
}

/**
 * The single person the short form records, or null for a long-form report
 * that used the `visit_people` table instead.
 *
 * A phone with no name is dropped rather than shown as an anonymous number:
 * 0022 made the NAME the mandatory half precisely because a report that named
 * nobody was the thing worth preventing, and `visits_met_phone_valid` already
 * guarantees any number present is a real one.
 */
export function metPersonOf(report: {
  met_name: string | null;
  met_phone: string | null;
}): MetPerson | null {
  const name = present(report.met_name);
  if (!name) return null;
  return { name, phone: present(report.met_phone) };
}

/**
 * WHEN THE REP ARRIVED, WHEN THEY LEFT, AND HOW LONG THAT WAS.
 *
 * Three strings, and every one of them non-empty — `ReportView`'s `row()` drops
 * a row whose value is null or "", so a blank here would not read as "we do not
 * know", it would take the row off the page altogether. An honest
 * "Not Recorded" is what keeps all three visible on every report.
 *
 * THE TIMES ARE THE PLAN'S, NOT THE VISIT'S. A visit row has no arrival of its
 * own: the check-in stamps `daily_plans.checkin_at` and `close_visit()` stamps
 * `checkout_at`, and `visits.daily_plan_id` is the only way across.
 * `getVisitReport()` reads them there, and may legitimately come back with
 * nothing — a visit with no plan row, or a plan row RLS will not show — which
 * is the first case below rather than an error.
 *
 * The three states are `visitStatusOf()`'s three, in the order they happen:
 *
 *  - No arrival: nothing true can be said about any of the three.
 *  - Arrived, no departure: still in progress, or closed without a check-out
 *    (`checkout_missing`). Either way there is no end, so there is no duration.
 *    "Not Checked Out" names WHICH unknown this is, where `formatDuration`'s
 *    own "Not recorded" would leave a reader guessing whether the clock or the
 *    record failed.
 *  - Both: the two times, and the minutes between them from `visitMinutes()` —
 *    the one place in the app that does that arithmetic, shared with the
 *    Dashboard's plan entry and the institute activity export so a duration
 *    cannot read differently on two screens.
 *
 * `checkout_missing` is in the shape because `CheckState` asks for it, not
 * because it changes an answer: a visit swept overnight and a visit still in
 * progress both have no departure time to print, and telling them apart is
 * `visitStatusOf()`'s job on the screens that show a status.
 */
export interface CheckTimesSource {
  checkin_at: string | null;
  checkout_at: string | null;
  checkout_missing: boolean | null;
}

export interface CheckTimes {
  checkIn: string;
  checkOut: string;
  duration: string;
}

/** No plan row, or a plan nobody ever checked in against. */
const NOT_RECORDED = "Not Recorded";
/** Arrived, and no departure was ever stamped. */
const NOT_CHECKED_OUT = "Not Checked Out";

export function checkTimesOf(source: CheckTimesSource): CheckTimes {
  if (!source.checkin_at) {
    return { checkIn: NOT_RECORDED, checkOut: NOT_RECORDED, duration: NOT_RECORDED };
  }

  // `formatTime` answers "" for anything it cannot parse, which row() would
  // treat as "no row". A time we hold but cannot read is still not recorded.
  const checkIn = formatTime(source.checkin_at) || NOT_RECORDED;

  if (!source.checkout_at) {
    return { checkIn, checkOut: NOT_CHECKED_OUT, duration: NOT_CHECKED_OUT };
  }

  return {
    checkIn,
    checkOut: formatTime(source.checkout_at) || NOT_RECORDED,
    duration: formatDuration(
      visitMinutes({
        checkinAt: source.checkin_at,
        checkoutAt: source.checkout_at,
        checkoutMissing: source.checkout_missing ?? false,
      }),
    ),
  };
}
