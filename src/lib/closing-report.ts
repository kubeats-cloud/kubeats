import "server-only";
import { areaReader, areasFor } from "@/lib/place-cache";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import { signVisitPhotos, type VisitPhoto } from "@/lib/photos";

/**
 * Everything the closing report needs to show, and everything it has already
 * been told.
 *
 * The header is read-only on purpose: the institute, the rep, the date and the
 * coordinates were all captured when the visit was logged, and asking again
 * would invite a second, disagreeing answer.
 */

export interface ReportPerson {
  id: string;
  name: string;
  contact_type: string;
  designation: string | null;
  contact_number: string | null;
  is_decision_maker: boolean;
}

export interface VisitReport {
  id: string;
  member: string;
  memberName: string | null;
  activity: string;
  lifecycle_status: string | null;
  date: string;
  expected_date: string | null;
  latitude: number | null;
  longitude: number | null;
  /**
   * The approximate area those coordinates fall in, recovered from the shared
   * place cache. Null when nobody ever looked that square up, which the view
   * renders as "Area unavailable".
   *
   * It is NOT the institute's registered address — that is institute.area, a
   * different fact about a different thing, and the two are labelled so they
   * cannot be read as one.
   */
  area: string | null;
  notes: string | null;
  reported_at: string | null;
  photo: VisitPhoto | null;

  /**
   * WHEN THE REP ARRIVED AND WHEN THEY LEFT — read from the PLAN row, not from
   * this one.
   *
   * A visit has no check-in of its own. The arrival is stamped onto
   * `daily_plans.checkin_at` by the check-in, the departure onto `checkout_at`
   * by `close_visit()`, and `visits.daily_plan_id` is the way across. These
   * three are that plan row's, lifted here so the report can show them without
   * every reader having to know where they live.
   *
   * ALL THREE ARE NULL WHENEVER THE PLAN CANNOT BE READ, which is not an error:
   * a visit may have no plan row at all, and a plan row RLS will not show
   * returns null rather than throwing. `checkTimesOf()` in report-display.ts
   * turns that into "Not Recorded" — the one answer that is true of every one
   * of those cases.
   */
  checkin_at: string | null;
  checkout_at: string | null;
  /** Closed without a check-out: completed, departure time unknown. */
  checkout_missing: boolean | null;

  /**
   * WHERE THE REP STOOD AT EACH END, also off the plan row.
   *
   * ⚠ THESE ARE NOT `latitude` / `longitude` ABOVE, and the difference is the
   * whole reason all three exist. The pair on the visit is where the PHOTO was
   * taken — read at the moment of attaching, because browsers strip EXIF
   * geotags — and it is the evidence. These two are where the rep ARRIVED and
   * where they LEFT, stamped by the check-in and by `close_visit()`. On a short
   * visit all three are the same square; on a long one they are not, and that
   * is a fact worth being able to see.
   *
   * ⚠ AND THERE ARE NOW TWO AREA NAMES WHERE THERE WAS ONE. `area` above
   * describes the photo's position; these describe the arrival's and the
   * departure's. Each is its own `place_cache` lookup and each is decoration —
   * a miss is ordinary and renders as "Area unavailable" beside coordinates
   * that were always the actual record.
   *
   * Null throughout whenever the plan row cannot be read, exactly as the three
   * timestamps above: a visit may have no plan row at all.
   */
  checkin_lat: number | null;
  checkin_lng: number | null;
  checkin_accuracy: number | null;
  /**
   * The rep arrived with no fix and typed a reason (FO012). A logged escape,
   * never a silent one — so it is carried and always shown when set.
   */
  checkin_location_manual: boolean | null;
  checkin_manual_reason: string | null;
  checkin_area: string | null;
  checkout_lat: number | null;
  checkout_lng: number | null;
  checkout_accuracy: number | null;
  checkout_area: string | null;

  /**
   * COMPLETED arrivals at this institute over ALL TIME, as the CALLER may read
   * them.
   *
   * ⚠ SCOPED BY RLS AND BY NOTHING ELSE, which is the same rule migration 0094
   * states for the drill-down's own copy of this number: `daily_plans_select`
   * is `member = auth.uid() or is_admin() or supervises(member)`, so an admin
   * gets the institute's true total, a team lead gets their own reps', and the
   * rep reading their own visit gets their own. Three different, three correct
   * answers to the question each of them asked — and no service-role read, no
   * DEFINER helper and no role branch anywhere near it.
   *
   * THE COUNTING RULE IS THE REPORT'S: `cancelled_at is null and checkout_at
   * is not null`, one row per arrival, with NO date bound. The same predicate
   * `countHeldVisits()` and `field_activity_report()` use, so "total visits"
   * means the same thing on every screen that says it.
   *
   * Null when the count could not be read at all, which the view omits rather
   * than printing as zero.
   */
  instituteVisitCount: number | null;

  /**
   * THE INSTITUTE THIS VISIT WAS AT, as an id and nothing else.
   *
   * ⚠ NOT `institute.id`, AND THE DIFFERENCE IS THE ONLY REASON IT EXISTS.
   * `institute` below is a READ of the registry row, which `institutes_select`
   * campus-scopes (0065) — so it comes back null for a reader outside the
   * institute's campus, and keying anything on `institute?.id` silently drops
   * that reader. This comes off `visits.institute_id`, which is NOT NULL
   * (0001) and is on the report row itself.
   *
   * It is what the Visit History section keys on, so that section and
   * `instituteVisitCount` above it are asking about the same institute by the
   * same id — the one-to-one those two have to keep. The same choice migration
   * 0094 makes for the drill-down, in the same words: "dp.institute_id, not
   * i.id … the row that most needs an id the client can still ask about".
   */
  instituteId: string;

  institute: {
    id: string;
    name: string;
    type: string;
    boards: string[];
    city: string | null;
    area: string | null;
    state: string | null;
    /**
     * WHO TO ASK FOR AT THIS SCHOOL, carried since change #17.
     *
     * The per-visit "Who did you meet?" pair is withdrawn, so a report filed
     * from now on records no person of its own. These four are the institute's
     * standing contacts, captured once at registration, and they are what the
     * report's People card shows instead — clearly labelled as the school's
     * contacts rather than as somebody met on the day, because that is a
     * different claim and conflating the two would invent a fact.
     */
    principal_name: string | null;
    principal_mobile: string | null;
    decision_maker_name: string | null;
    decision_maker_designation: string | null;
    decision_maker_mobile: string | null;
  } | null;

  people: ReportPerson[];

  // The report itself. All null until it is filed.
  activities_conducted: string[] | null;
  session_topic: string | null;
  session_class: string | null;
  session_streams: string[] | null;
  students_attended: number | null;
  session_duration_mins: number | null;
  other_faculty_present: string | null;
  other_faculty_count: number | null;
  session_participation: string | null;
  student_questions: string | null;
  students_reached: number | null;
  student_response: string | null;
  student_interest: number | null;
  most_interested_programs: string[] | null;
  student_intent: string | null;
  management_response: string[] | null;
  management_feedback: string | null;
  management_interest: string | null;
  discussion_summary: string | null;
  visit_outcome: string | null;
  primary_outcome: string | null;
  applications_collected: number | null;
  admissions_generated: number | null;
  follow_up_action: string | null;
  follow_up_date: string | null;
  employee_remarks: string | null;
  custom_fields: Record<string, string> | null;

  /**
   * The one person the SHORT form recorded, between 0022 and change #17.
   *
   * DORMANT NOW, AND STILL READ. The form no longer asks and `close_visit()`
   * is passed null, so every report filed from now on has both null — but the
   * months of reports that DO carry a name still render one, which is the whole
   * reason the columns were left in place rather than dropped.
   *
   * Deliberately not `visit_people`. That table belongs to the retired long
   * report and nothing has written a row to it since; reading only it is why
   * every report filed by the short form said "Nobody was recorded" while the
   * name sat in this column.
   */
  met_name: string | null;
  met_phone: string | null;
}

const REPORT_COLUMNS = `
  id, member, activity, lifecycle_status, date, expected_date, latitude, longitude,
  notes, photo_url, reported_at, institute_id, daily_plan_id,
  activities_conducted, session_topic, session_class, session_streams,
  students_attended, session_duration_mins, other_faculty_present,
  other_faculty_count, session_participation, student_questions, students_reached,
  student_response, student_interest, most_interested_programs, student_intent,
  management_response, management_feedback, management_interest,
  discussion_summary, visit_outcome, primary_outcome,
  applications_collected, admissions_generated,
  follow_up_action, follow_up_date, employee_remarks,
  met_name, met_phone, custom_fields
`;

/** One visit, with its institute, its people and its photo. RLS-scoped. */
export async function getVisitReport(visitId: string): Promise<VisitReport | null> {
  const supabase = await createClient();

  const { data: visit, error } = await supabase
    .from("visits")
    .select(REPORT_COLUMNS)
    .eq("id", visitId)
    .maybeSingle();

  if (error) {
    logError("closing:visit", error);
    return null;
  }
  if (!visit) return null;

  const row = visit as unknown as Record<string, unknown> & {
    institute_id: string;
    member: string;
    photo_url: string | null;
    daily_plan_id: string | null;
  };

  const [
    instituteResult,
    memberResult,
    peopleResult,
    photos,
    planResult,
    visitCountResult,
  ] = await Promise.all([
    supabase
      .from("institutes")
      // ONE LITERAL, not a concatenation: supabase-js infers the row type from
      // the select string itself, and a built-up string infers as `never`.
      .select(
        "id, name, type, boards, city, area, state, principal_name, principal_mobile, decision_maker_name, decision_maker_designation, decision_maker_mobile",
      )
      .eq("id", row.institute_id)
      .maybeSingle(),
    supabase.from("profiles").select("name").eq("id", row.member).maybeSingle(),
    supabase
      .from("visit_people")
      .select("id, name, contact_type, designation, contact_number, is_decision_maker")
      .eq("visit_id", visitId)
      .order("created_at"),
    signVisitPhotos([row.photo_url]),
    /*
     * The arrival and the departure, which live on the PLAN row.
     *
     * A separate query rather than an embed on the foreign key, so
     * REPORT_COLUMNS stays the single literal the comment above insists on —
     * an embed would have to be written into that string, and it is the one
     * string in this file that cannot be built up.
     *
     * GUARDED, because a visit with no plan row has nothing to ask for:
     * `.eq("id", null)` would be a pointless round trip whose answer is already
     * known. A plan the caller may not read comes back as null data and no
     * error, which lands in the same place — see the interface above.
     */
    row.daily_plan_id
      ? supabase
          .from("daily_plans")
          .select(
            "checkin_at, checkout_at, checkout_missing, checkin_lat, checkin_lng, checkin_accuracy, checkin_location_manual, checkin_manual_reason, checkout_lat, checkout_lng, checkout_accuracy",
          )
          .eq("id", row.daily_plan_id)
          .maybeSingle()
      : Promise.resolve(null),
    /*
     * HOW MANY TIMES anybody the caller can see has completed a visit here,
     * ever.
     *
     * ⚠ A COUNT, NOT A LIST. `head: true` with `count: "exact"` sends no rows
     * at all — the number comes back in the Content-Range header — so this
     * costs one request and no payload however long the institute's history
     * is.
     *
     * ⚠ AND IT IS THE CALLER'S OWN READ, deliberately. RLS on `daily_plans`
     * is what makes an admin's total, a lead's total and a rep's total three
     * different and three correct numbers; see the interface above for why
     * widening it would be the wrong kind of helpful.
     *
     * THE COUNTING RULE, BOTH HALVES. `.is("cancelled_at", null)` and
     * `.not("checkout_at", "is", null)` are the report's own predicate, so this
     * counts the same thing every other screen counts.
     */
    supabase
      .from("daily_plans")
      .select("id", { count: "exact", head: true })
      .eq("institute_id", row.institute_id)
      .is("cancelled_at", null)
      .not("checkout_at", "is", null),
  ]);

  if (peopleResult.error) logError("closing:people", peopleResult.error);
  if (planResult?.error) logError("closing:plan", planResult.error);
  const plan = planResult?.data ?? null;

  /*
   * A count that failed is null, not zero. Zero is a claim — "nobody has ever
   * completed a visit here" — about an institute the reader is looking at
   * BECAUSE somebody did, so it can only ever be wrong; the view omits the
   * stat instead.
   */
  if (visitCountResult.error) logError("closing:visit-count", visitCountResult.error);
  const instituteVisitCount = visitCountResult.error
    ? null
    : (visitCountResult.count ?? null);

  const value = <T>(key: string): T => row[key] as T;

  /*
   * THREE AREA NAMES, ONE CACHE READ. Cache read only — never a fresh geocode
   * from a page load, which is the rule `/api/place` exists to keep.
   *
   * `areasFor()` rather than three `areaFor()` calls: one query for the page,
   * and the three positions often fall in the SAME cell, which a batched read
   * collapses for free. `areaReader()` is the lookup, so this file does not
   * keep its own copy of how a cell is spelled.
   */
  const areas = await areasFor([
    { latitude: value<number | null>("latitude"), longitude: value<number | null>("longitude") },
    { latitude: plan?.checkin_lat ?? null, longitude: plan?.checkin_lng ?? null },
    { latitude: plan?.checkout_lat ?? null, longitude: plan?.checkout_lng ?? null },
  ]);
  const areaAt = areaReader(areas);

  const area = areaAt(
    value<number | null>("latitude"),
    value<number | null>("longitude"),
  );

  return {
    id: value("id"),
    member: row.member,
    memberName: memberResult.data?.name ?? null,
    activity: value("activity"),
    lifecycle_status: value("lifecycle_status"),
    date: value("date"),
    expected_date: value("expected_date"),
    latitude: value("latitude"),
    longitude: value("longitude"),
    area,
    notes: value("notes"),
    reported_at: value("reported_at"),
    photo: row.photo_url ? (photos.get(row.photo_url) ?? { status: "expired" }) : null,
    checkin_at: plan?.checkin_at ?? null,
    checkout_at: plan?.checkout_at ?? null,
    checkout_missing: plan?.checkout_missing ?? null,
    checkin_lat: plan?.checkin_lat ?? null,
    checkin_lng: plan?.checkin_lng ?? null,
    checkin_accuracy: plan?.checkin_accuracy ?? null,
    checkin_location_manual: plan?.checkin_location_manual ?? null,
    checkin_manual_reason: plan?.checkin_manual_reason ?? null,
    checkin_area: areaAt(plan?.checkin_lat ?? null, plan?.checkin_lng ?? null),
    checkout_lat: plan?.checkout_lat ?? null,
    checkout_lng: plan?.checkout_lng ?? null,
    checkout_accuracy: plan?.checkout_accuracy ?? null,
    checkout_area: areaAt(plan?.checkout_lat ?? null, plan?.checkout_lng ?? null),
    instituteVisitCount,
    // The report row's own column, so it survives a campus-scoped miss on the
    // registry read beside it — see the interface.
    instituteId: row.institute_id as string,
    institute: instituteResult.data ?? null,
    people: peopleResult.data ?? [],
    activities_conducted: value("activities_conducted"),
    session_topic: value("session_topic"),
    session_class: value("session_class"),
    session_streams: value("session_streams"),
    students_attended: value("students_attended"),
    session_duration_mins: value("session_duration_mins"),
    other_faculty_present: value("other_faculty_present"),
    other_faculty_count: value("other_faculty_count"),
    session_participation: value("session_participation"),
    student_questions: value("student_questions"),
    students_reached: value("students_reached"),
    student_response: value("student_response"),
    student_interest: value("student_interest"),
    most_interested_programs: value("most_interested_programs"),
    student_intent: value("student_intent"),
    management_response: value("management_response"),
    management_feedback: value("management_feedback"),
    management_interest: value("management_interest"),
    discussion_summary: value("discussion_summary"),
    visit_outcome: value("visit_outcome"),
    primary_outcome: value("primary_outcome"),
    applications_collected: value("applications_collected"),
    admissions_generated: value("admissions_generated"),
    follow_up_action: value("follow_up_action"),
    follow_up_date: value("follow_up_date"),
    employee_remarks: value("employee_remarks"),
    met_name: value("met_name"),
    met_phone: value("met_phone"),
    custom_fields: value("custom_fields") ?? null,
  };
}

/**
 * The reps — for the admin's assign form, and the Review and report pickers.
 *
 * AN ADMIN IS NEVER IN THIS LIST, the same rule `listAllReps()` states
 * and for the same reason: field work is a rep's thing. An admin has no campus
 * (`enforce_profile_campus`, FO021) and logs no visits, so offering one here
 * only ever produced a dead end. The activity report selects `role = 'rep'`
 * (`activity-export.ts`), so picking an admin on /report rendered a grid with
 * no rows and no explanation; assigning a visit to one would have had nowhere
 * to land. Filtering here is what keeps the picker and the report agreeing on
 * who exists.
 */
export async function listReps(
  campus?: string,
  teamLead?: string,
): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  let query = supabase
    .from("profiles")
    .select("id, name")
    .eq("role", "rep")
    .order("name");
  /*
   * Optional, and only used where a report is narrowed to a campus (the
   * Pipeline and Rep Activity filters). Every existing caller passes nothing
   * and gets the same query it always has. A team lead's list is already
   * `supervises()`-scoped by RLS; this is a display filter inside that.
   */
  if (campus) query = query.eq("campus_id", campus);
  /*
   * ⚠ THE SAME TWO FILTERS `field_activity_report()` ITSELF APPLIES, and that
   * is why this exists. Daily Field Activity's Representative control is a
   * multi-select over this list; narrowing it by campus alone meant an admin
   * who picked a Team Lead was still offered every rep in the company, and
   * ticking one outside that team produced a row the grid could not return —
   * the RPC tests `p_team_lead` as well, so the selection was honoured and the
   * rep simply never appeared. An option that can only ever come back empty is
   * worse than an absent one: nothing on screen explains it.
   *
   * `profiles.team_lead_id` (0041) is the same column the RPC reads, so the
   * picker and the report cannot disagree about who is on a team.
   *
   * STILL NOT A BOUNDARY, exactly as `campus` above. A team lead's list is
   * `supervises()`-scoped by RLS whatever is passed here, and the RPC refuses
   * to widen for a hand-edited id.
   */
  if (teamLead) query = query.eq("team_lead_id", teamLead);
  const { data, error } = await query;

  if (error) {
    logError("closing:reps", error);
    return [];
  }
  return (data ?? []).map((p) => ({ id: p.id, name: p.name ?? "Unnamed member" }));
}
