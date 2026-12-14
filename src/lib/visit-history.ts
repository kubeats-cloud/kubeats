import type { SupabaseClient } from "@supabase/supabase-js";

import { logError } from "@/lib/errors";
import { formatDuration, visitMinutes } from "@/lib/validation/checkin";

/**
 * EVERY COMPLETED VISIT AT ONE INSTITUTE — the list behind "Total visits".
 *
 * ⚠ THIS FILE EXISTS SO THE LIST AND THE COUNT CANNOT DISAGREE, and that is
 * the whole of its reason. "Total visits" on the Daily Field Activity
 * drill-down (`institute_visit_count`, migration 0094) and on the Complete
 * Visit Report (`instituteVisitCount`, closing-report.ts) is one thing: a
 * count of `public.daily_plans` rows at that institute where
 * `cancelled_at is null and checkout_at is not null`, with no date bound, read
 * under the caller's own RLS. `readVisitHistoryRows()` below is that EXACT
 * query with the rows asked for instead of the number, so
 * `rows.length === the count the same reader sees`, always.
 *
 * ⚠ WHICH IS WHY THE READ TAKES A CLIENT RATHER THAN MAKING ONE. The server
 * action wraps it with the caller's session client; `tests/integration/
 * field-activity.test.ts` hands it an admin's, a team lead's and a rep's and
 * asserts the row count against `institute_visit_count` for each. One function,
 * so the invariant is tested rather than restated. Nothing here is
 * `server-only` for the same reason, and nothing here may become a service-role
 * or SECURITY DEFINER read: RLS is the only thing that scopes this.
 *
 * ⚠ AND IT IS KEYED ON `daily_plans.institute_id`, NOT ON A JOIN TO
 * `institutes`. There is no `institutes!inner` embed anywhere below, because an
 * inner join drops exactly the arrivals whose institute the caller may not read
 * — the same trap 0080's header names, and the reason 0094's own detail
 * function uses a LEFT join. The count has no such join; neither may this.
 *
 * ⚠ THE PER-VISIT STATUS IS A VISIT'S, NOT THE SCHOOL'S. Each row carries the
 * `status_set_to` recorded AT that visit, which is the historical fact a reader
 * came for — never `institutes.status`, which is where the school stands
 * TODAY and is shown separately, above the list. `institute_status_history` is
 * deliberately not consulted: its select policy is owner-scoped through
 * `institutes.registered_by` (0042), so a team lead reading a supervised rep's
 * arrival at a school registered by somebody else sees an empty journey — a
 * silent hole exactly where this list has to be complete.
 */

/** One plan row, exactly as the two reads below return it. */
export interface VisitHistoryRow {
  planId: string;
  visitId: string | null;
  date: string;
  repName: string | null;
  purpose: string;
  statusSetTo: string | null;
  remarks: string | null;
  visitOutcome: string | null;
  followUpDate: string | null;
  checkinAt: string | null;
  checkoutAt: string | null;
  /** Minutes on site, or null when either end is missing. */
  minutes: number | null;
}

/**
 * A row ready to render: the raw facts plus the two things only the LIST can
 * know — where this visit falls in the sequence, and whether it moved the
 * status at all.
 */
export interface ShapedVisitHistoryRow extends VisitHistoryRow {
  /** 1 = the earliest visible visit. See `shapeVisitHistory()`. */
  number: number;
  /** `formatDuration(minutes)` — "1h 25m", "40m", or "Not recorded". */
  duration: string;
  /** A non-null status identical to the previous visible visit's. */
  statusUnchanged: boolean;
}

/**
 * THE PLAN COLUMNS, as one literal.
 *
 * supabase-js infers the row type from the select string itself, so a string
 * built up by concatenation infers as `never` — the same rule
 * `REPORT_COLUMNS` in closing-report.ts states.
 *
 * `profiles!daily_plans_member_fkey(name)` is named explicitly because
 * `daily_plans` reaches `profiles` through more than one foreign key
 * (`member` and `assigned_by`), so an unqualified embed is ambiguous. The
 * same spelling `admin-workspace.ts` already uses.
 */
const PLAN_COLUMNS =
  "id, date, purpose, checkin_at, checkout_at, follow_up_date, member, profiles!daily_plans_member_fkey(name)";

/** What a row needs off the visit that closed the arrival. */
const VISIT_COLUMNS =
  "id, daily_plan_id, created_at, status_set_to, employee_remarks, notes, discussion_summary, visit_outcome, institute_interested, follow_up_date";

interface PlanRow {
  id: string;
  date: string;
  purpose: string;
  checkin_at: string | null;
  checkout_at: string | null;
  follow_up_date: string | null;
  member: string;
  profiles: { name: string | null } | { name: string | null }[] | null;
}

interface VisitRow {
  id: string;
  daily_plan_id: string | null;
  created_at: string;
  status_set_to: string | null;
  employee_remarks: string | null;
  notes: string | null;
  discussion_summary: string | null;
  visit_outcome: string | null;
  institute_interested: boolean | null;
  follow_up_date: string | null;
}

/**
 * An embed comes back as an object on a to-one relationship and as an array on
 * a to-many one, and which of the two PostgREST decides on is not something
 * this file should depend on. Both are accepted; neither is assumed.
 */
function embeddedName(
  profiles: PlanRow["profiles"],
): string | null {
  if (!profiles) return null;
  const row = Array.isArray(profiles) ? profiles[0] : profiles;
  return row?.name ?? null;
}

/**
 * Every completed arrival at one institute, as the CALLER may read them.
 *
 * TWO READS, NOT AN EMBED, and the second one is the reason. Multiple visits
 * per plan row have been possible since migration 0033 — a plan can be
 * reported more than once — and 0094's detail function handles that with
 * `left join lateral (… order by created_at desc limit 1)`. Taking EVERY visit
 * per plan would re-inflate this list past the count it has to match, which is
 * the one bug this feature exists to fix, so the newest per plan is picked
 * explicitly below and the rest are discarded.
 *
 * `visits_select` is `supervises(member)` (0042) — the SAME predicate as
 * `daily_plans_select` — so a plan this caller can read always comes with the
 * visits on it. The second read narrows nothing the first one did not already.
 */
export async function readVisitHistoryRows(
  supabase: SupabaseClient,
  instituteId: string,
): Promise<{ ok: true; rows: VisitHistoryRow[] } | { ok: false }> {
  /*
   * ⚠ THE COUNTING RULE, BOTH HALVES, AND NOTHING ELSE. No date bound, no
   * member filter, no campus filter — adding any of them would make this list
   * narrower than the count printed above it. Ordered ascending so the
   * numbering below is the sequence it claims to be.
   */
  const plans = await supabase
    .from("daily_plans")
    .select(PLAN_COLUMNS)
    .eq("institute_id", instituteId)
    .is("cancelled_at", null)
    .not("checkout_at", "is", null)
    .order("date", { ascending: true })
    .order("checkin_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true });

  if (plans.error) {
    logError("visit-history:plans", plans.error);
    return { ok: false };
  }

  const planRows = (plans.data ?? []) as unknown as PlanRow[];
  if (planRows.length === 0) return { ok: true, rows: [] };

  /*
   * Newest first, so the first row seen for a plan is the one to keep — the
   * JavaScript half of 0094's `order by created_at desc limit 1`.
   *
   * A failure here is NOT fatal and must not be: the arrivals are the list, and
   * every one of them is a real completed visit whether or not its report can
   * be read. Losing the per-visit status is a thinner row; losing the row is a
   * list that no longer matches the count.
   */
  const visits = await supabase
    .from("visits")
    .select(VISIT_COLUMNS)
    .in(
      "daily_plan_id",
      planRows.map((plan) => plan.id),
    )
    .order("created_at", { ascending: false });

  if (visits.error) logError("visit-history:visits", visits.error);

  const newest = new Map<string, VisitRow>();
  for (const visit of ((visits.data ?? []) as unknown as VisitRow[])) {
    if (!visit.daily_plan_id) continue;
    if (!newest.has(visit.daily_plan_id)) newest.set(visit.daily_plan_id, visit);
  }

  return {
    ok: true,
    rows: planRows.map((plan) => {
      const visit = newest.get(plan.id) ?? null;

      return {
        planId: plan.id,
        /* Null when the arrival carries no visit at all — the row is still
           real and still counted; it simply has no report to open. */
        visitId: visit?.id ?? null,
        date: plan.date,
        repName: embeddedName(plan.profiles),
        purpose: plan.purpose,
        statusSetTo: visit?.status_set_to ?? null,
        /* The report's own words, then the two older columns that held them.
           Exactly 0094's `coalesce(v.employee_remarks, v.notes,
           v.discussion_summary)`, in that order. */
        remarks:
          visit?.employee_remarks ??
          visit?.notes ??
          visit?.discussion_summary ??
          null,
        /* `visit_outcome` leads; `institute_interested` stands behind it for a
           report filed before the outcome was collected again — the same
           fallback `getInstituteVisits()` applies, in the same order. */
        visitOutcome:
          visit?.visit_outcome ??
          (visit?.institute_interested === null ||
          visit?.institute_interested === undefined
            ? null
            : visit.institute_interested
              ? "Interested"
              : "Not interested"),
        /* The visit's follow-up if one was filed, else the arrival's — 0023
           moved the follow-up onto Log Visit, and `daily_plans.follow_up_date`
           (0001) is still written on the automatic path (0053). */
        followUpDate: visit?.follow_up_date ?? plan.follow_up_date ?? null,
        checkinAt: plan.checkin_at,
        checkoutAt: plan.checkout_at,
        minutes: visitMinutes({
          checkinAt: plan.checkin_at,
          checkoutAt: plan.checkout_at,
          checkoutMissing: false,
        }),
      };
    }),
  };
}

/**
 * Number the visits, and work out which of them moved the status.
 *
 * ⚠ ASCENDING IN, NEWEST-FIRST OUT. Both derived facts are questions about
 * what came BEFORE a visit, so they can only be computed in the order the
 * visits happened; the screen then reads the other way round, latest at the
 * top. Doing it in one direction and rendering in the other is the whole of
 * this function.
 *
 * ⚠ "UNCHANGED" IS DERIVED FROM THIS LIST AND FROM NOTHING ELSE. Comparing
 * against `institute_status_history` would be comparing against a table whose
 * select policy is owner-scoped (0042), so a team lead would see "Unchanged"
 * or not depending on who registered the school. Against the list itself the
 * answer is always consistent with the rows the reader can actually see — and
 * so with the count beside them.
 *
 * THE EARLIEST VISIBLE ROW HAS NO PREDECESSOR, so it is never "Unchanged": the
 * first status a reader can see is, for them, the status being recorded. A
 * reader whose RLS hides earlier arrivals gets numbering and comparisons over
 * their own visible set, which is the same set the count counted.
 */
export function shapeVisitHistory(
  rows: readonly VisitHistoryRow[],
): ShapedVisitHistoryRow[] {
  const ascending = rows.map((row, index) => {
    const previous = index === 0 ? null : rows[index - 1].statusSetTo;

    return {
      ...row,
      number: index + 1,
      duration: formatDuration(row.minutes),
      /*
       * A NULL status is "Status Not Recorded", never "Unchanged" — it is a
       * visit logged before FO024 (0027) made a status compulsory, or an
       * arrival with no visit row at all. Two different facts and two
       * different sentences, so neither is reported as the other.
       */
      statusUnchanged:
        row.statusSetTo !== null && row.statusSetTo === previous,
    };
  });

  return ascending.toReversed();
}
