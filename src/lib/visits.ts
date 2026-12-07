import { auditPeek } from "@/lib/audit-pagination";
import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import { instituteNameFrom } from "@/lib/institute-scope";
import { todayISO } from "@/lib/dates";
import { campusIdForMember, listPurposesForCampus } from "@/lib/purpose-availability";


/*
 * There used to be a second copy of todayISO() here, computing the day from the
 * server's own calendar while weeks.ts computed it from its own. One definition
 * of "today" is the most this app can safely have — see dates.ts, which is now
 * the only place it is decided, and the database function it has to match.
 */
export { todayISO };

export interface PickerInstitute {
  id: string;
  name: string;
  city: string | null;
  /**
   * Carried so a picker can say when an institute's loop is already finished.
   * Nothing filters on it — a closed institute has always been plannable, and
   * this exists so a rep can SEE that they are reopening an old thread rather
   * than starting a new one by mistake.
   */
  status: string | null;
  /**
   * Who it belongs to.
   *
   * A REP NEVER NEEDS THIS — once rep-owned institutes ship, RLS has already
   * narrowed their picker to their own. It is here for the ADMIN's assign
   * picker, where RLS narrows nothing and the list has to be filtered to the
   * rep being assigned to, or every assignment would be refused by FO023.
   */
  registered_by: string | null;
}

export async function listInstitutesForPicker(): Promise<PickerInstitute[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("institutes")
    .select("id, name, city, status, registered_by")
    .is("deleted_at", null)
    .order("name");

  if (error) {
    logError("visits:institutes", error);
    return [];
  }
  return data ?? [];
}

/**
 * A purpose as the planner needs it: the label a rep reads, and the mapping
 * that decides what the visit will BE.
 *
 * Stage 3 derives the activity from this rather than asking the rep, so the
 * picker has to carry it. `requiresNote` is what makes "Other" ask for words.
 */
export interface PurposeOption {
  id: string;
  label: string;
  activity: string | null;
  lifecycle: string | null;
  requiresNote: boolean;
}

/**
 * The purposes a rep may plan under, retired ones excluded.
 *
 * `is_active` is filtered HERE rather than by a policy, because a retired
 * purpose must stay READABLE — every plan row that already references one needs
 * its mapping to resolve for ever. Retiring takes it out of the picker, not out
 * of the database. See migration 0025.
 */
export async function listPurposes(): Promise<PurposeOption[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { campusId, error } = await campusIdForMember(supabase, user.id);
  if (error) {
    logError("visits:purpose-campus", error);
    return [];
  }
  return listPurposesForCampus(campusId);
}

/**
 * The joined purpose row, whatever shape PostgREST hands back.
 *
 * `daily_plans.purpose_id` is a many-to-one, so the embed is logically a single
 * row — but supabase-js infers an ARRAY from the select string, because the
 * relationship direction is not in the literal. Rather than cast the whole
 * result and lose every other field's type, this narrows the one embed and
 * accepts both shapes: an object, a one-element array, or null.
 *
 * Null is a real and expected answer, not a failure: a plan made before 0025
 * has no `purpose_id`, and so does one whose purpose was DELETED rather than
 * retired. Callers ask `plannedActivityIsValid()` before relying on it.
 */
type JoinedPurpose = { activity: string | null; lifecycle: string | null };

function purposeOf(
  embedded: JoinedPurpose | JoinedPurpose[] | null | undefined,
): JoinedPurpose | null {
  if (!embedded) return null;
  return Array.isArray(embedded) ? (embedded[0] ?? null) : embedded;
}

function instituteStatusOf(
  embedded: { status: string | null } | { status: string | null }[] | null | undefined,
): string | null {
  if (!embedded) return null;
  const row = Array.isArray(embedded) ? (embedded[0] ?? null) : embedded;
  return row?.status ?? null;
}

export interface PlanEntry {
  id: string;
  institute_id: string;
  instituteName: string;
  purpose: string;
  /**
   * What this plan's purpose makes the visit, derived rather than asked.
   *
   * Stage 3 deleted Log Visit's Activity selector; this pair is what replaced
   * it. It comes from the joined `purposes` row (`activity` from 0024,
   * `lifecycle` from 0025), so a rename cannot break it and an admin adding a
   * purpose decides it at that moment.
   *
   * Null when the plan predates the link, or its purpose was deleted rather
   * than retired. `plannedActivityIsValid()` is what callers ask before walking
   * a rep into a visit that could not be saved.
   */
  activity: string | null;
  lifecycle: string | null;
  /** "Other" — the rep's own words about what this visit is for. */
  purposeNote: string | null;
  /**
   * R4 — the institute's status as it stands right now, not what this plan
   * entry is about to set. Null is "no status yet", same as everywhere else.
   * Also null if the institute was reassigned away from this rep since the
   * plan was made (RLS then hides the join row); Log Visit falls back to
   * showing nothing rather than a stale value.
   */
  instituteStatus: string | null;
  meetings_actual: number | null;
  follow_up_date: string | null;
  /** Set when an admin put this on the rep's plan rather than the rep. */
  assignedBy: string | null;
  assignedByName: string | null;

  /**
   * Check-in / check-out (migration 0014). Every coordinate may be null: a
   * denied permission or no signal still records the arrival.
   */
  checkinAt: string | null;
  checkinLat: number | null;
  checkinLng: number | null;
  checkoutAt: string | null;
  checkoutLat: number | null;
  checkoutLng: number | null;
  checkoutMissing: boolean;
  /**
   * #6 — this arrival's position was declared by the rep, not measured. The
   * reason is their own words and is shown to admins.
   */
  checkinLocationManual: boolean;
  checkinManualReason: string | null;
}

/**
 * Today's plan for the signed-in rep.
 *
 * RLS restricts daily_plans to the caller's own rows, so this needs no explicit
 * member filter — but one is applied anyway, since an admin would otherwise see
 * the whole team's plan on their own Dashboard.
 */
export async function getTodayPlan(
  memberId: string,
): Promise<{ ok: true; entries: PlanEntry[] } | { ok: false }> {
  const supabase = await createClient();
  const { error: followUpError } = await supabase.rpc("materialise_due_followups");
  if (followUpError) {
    logError("visits:auto-follow-ups", followUpError);
    return { ok: false };
  }
  const { data, error } = await supabase
    .from("daily_plans")
    // The purpose row rides along, because it is what decides the visit's
    // activity now. A literal select string, and the join is inferred from
    // daily_plans.purpose_id (migration 0025) — which is also why that FK
    // exists rather than the label being matched a second time here.
    // `institutes(status)` rides the same way, off institute_id — R4: Log
    // Visit shows the institute's CURRENT status, not only a picker of what
    // it could become.
    .select(
      "id, institute_id, purpose, purpose_note, meetings_actual, follow_up_date, assigned_by, checkin_at, checkin_lat, checkin_lng, checkout_at, checkout_lat, checkout_lng, checkout_missing, checkin_location_manual, checkin_manual_reason, purposes(activity, lifecycle), institutes(status)",
    )
    .eq("member", memberId)
    .eq("date", todayISO())
    .is("cancelled_at", null)
    .order("created_at", { ascending: false });

  if (error) {
    logError("visits:today-plan", error);
    return { ok: false };
  }

  const rows = data ?? [];
  const [names, assigners] = await Promise.all([
    instituteNames(rows.map((r) => r.institute_id)),
    memberNames(rows.map((r) => r.assigned_by).filter((id): id is string => Boolean(id))),
  ]);

  return {
    ok: true,
    entries: rows.map(
      ({
        assigned_by,
        checkin_at,
        checkin_lat,
        checkin_lng,
        checkout_at,
        checkout_lat,
        checkout_lng,
        checkout_missing,
        checkin_location_manual,
        checkin_manual_reason,
        purpose_note,
        purposes,
        institutes,
        ...r
      }) => ({
        ...r,
        // PostgREST returns an embedded one-to-one as an object, or null when
        // purpose_id is null — a plan made before 0025, or one whose purpose was
        // deleted rather than retired. Null here is not an error; it is a plan
        // whose activity cannot be derived, which the Dashboard and Log Visit
        // both handle rather than crash on.
        activity: purposeOf(purposes)?.activity ?? null,
        lifecycle: purposeOf(purposes)?.lifecycle ?? null,
        purposeNote: purpose_note ?? null,
        instituteStatus: instituteStatusOf(institutes),
        instituteName: instituteNameFrom(names, r.institute_id, "visits"),
        assignedBy: assigned_by,
        assignedByName: assigned_by ? (assigners.get(assigned_by) ?? null) : null,
        checkinAt: checkin_at,
        checkinLat: checkin_lat,
        checkinLng: checkin_lng,
        checkoutAt: checkout_at,
        checkoutLat: checkout_lat,
        checkoutLng: checkout_lng,
        checkoutMissing: checkout_missing ?? false,
        checkinLocationManual: checkin_location_manual ?? false,
        checkinManualReason: checkin_manual_reason ?? null,
      }),
    ),
  };
}

/** One institute still in play, and the visit that left it that way. */
export interface FollowUp {
  instituteId: string;
  instituteName: string;
  city: string | null;
  /**
   * The status that makes this row open — the GOVERNING status, read from
   * `audit_open_follow_ups` (0073) rather than assumed to be the visit one.
   *
   * Since institutes carry two tracks (0072), a row can be owed because its
   * VISIT status is open, because its CALL status is open, or because both
   * are. The view picks the track with the later latest event when both are
   * open and stamps it in `status_source`, so this value always belongs to
   * `statusSource`'s vocabulary — which is why the badge below must be
   * coloured from the matching catalogue.
   */
  status: string;
  /** Which track `status` — and therefore `member`/`setOn` — came from. */
  statusSource: "visit" | "call";
  /** From the event that set it. Null when nothing visible explains it. */
  visitId: string | null;
  /** The call report that set it, when the CALL track governs the row. */
  callId: string | null;
  member: string | null;
  memberName: string | null;
  setOn: string | null;
  followUpDate: string | null;
  /** A session or campus visit's own date, when the status carries one. */
  expectedDate: string | null;
  notes: string | null;
  /** Whether the viewer is the one who left it open. */
  mine: boolean;
  /**
   * WHO THE INSTITUTE BELONGS TO — `institutes.registered_by`, not the member
   * above.
   *
   * The two are usually the same person and are NOT the same fact. `member` is
   * whoever logged the visit that left this status; `owner` is whoever can act
   * on it now. They part company exactly when an institute is reassigned: the
   * old owner's visit still explains the status, and the new owner is the only
   * rep who can visit again.
   *
   * Stage 5b's admin assignment goes to the OWNER, because that is the only rep
   * FO023 and FO026 will accept a plan row for. Null means the institute is
   * unassigned, and nothing can be assigned at it until an admin gives it to
   * somebody.
   */
  owner: string | null;
  ownerName: string | null;
}

/**
 * Which visit left each institute at the status it currently holds.
 *
 * MATCHED ON THE CURRENT STATUS, NOT ON RECENCY, and that is the whole rule. A
 * rep who logged "Session scheduled" in March and "First meeting done" in April
 * leaves the institute at the second, so the follow-up date that means anything
 * is the one recorded beside THAT visit — not the newest visit's, which may
 * have set a status that has since been superseded, and not the newest visit
 * overall, which may have set no status this institute still carries.
 *
 * It also collapses correctly across reps. Two reps share a campus; if A logs
 * "Session scheduled" and B later logs "Session done", the institute is at B's
 * status and A's row is simply not the answer any more.
 *
 * PRECONDITION: `visits` MUST ALREADY BE NEWEST-FIRST. The first match wins, so
 * the caller's `.order()` is load-bearing — reverse it and this silently
 * returns the OLDEST qualifying visit, which is a wrong answer that looks
 * exactly like a right one. Both callers order by `date` then `created_at`, so
 * two visits on one day still resolve in the order they happened rather than
 * arbitrarily — which matters more since 0033 let a rep visit one institute
 * twice in a day.
 *
 * An institute absent from `currentStatus` is skipped rather than matched
 * against undefined: "not on this page" and "has no status" are different
 * questions, and only the second is a null.
 *
 * Shared by `getOpenFollowUps()` below and by `listTeamVisits()` in
 * admin-workspace.ts, which needs the same per-institute follow-up date for the
 * Review register. One rule, one home — a second copy would be free to drift
 * from this one, and the two screens would disagree about the same school.
 */
export function attributeToCurrentStatus<
  T extends { institute_id: string; status_set_to: string | null },
>(
  visits: readonly T[],
  currentStatus: ReadonlyMap<string, string | null>,
): Map<string, T> {
  const attribution = new Map<string, T>();
  for (const visit of visits) {
    if (!currentStatus.has(visit.institute_id)) continue;
    if (visit.status_set_to !== currentStatus.get(visit.institute_id)) continue;
    if (!attribution.has(visit.institute_id)) {
      attribution.set(visit.institute_id, visit);
    }
  }
  return attribution;
}

/**
 * What is still owed: every institute whose CURRENT status is OPEN.
 *
 * THIS IS NOT WHAT PENDING USED TO ASK. It listed visits sitting at
 * `lifecycle_status = 'Set'` — sessions and campus visits promised and not yet
 * held. That was one particular kind of owing, and it missed every other:
 * a first meeting that needs chasing, an approval nobody has come back on, an
 * invitation with no RSVP. Those are exactly the statuses the vocabulary calls
 * OPEN, so that is what this asks now.
 *
 * DRIVEN OFF THE INSTITUTE'S CURRENT TRACKS, NOT OFF EACH EVENT, and the
 * difference matters three times over:
 *
 *   * it is the same value as the badges on /institutes, so the two screens
 *     cannot disagree about whether a school is still in play;
 *   * it collapses correctly — an institute visited five times is ONE row, not
 *     five;
 *   * it handles supersession across reps. Under campus scoping two reps share
 *     a campus, so if A logs "Session scheduled" and B later logs "Session
 *     done", the loop is closed and it must leave Pending. Reading each visit
 *     would leave A's row sitting there for ever.
 *
 * EITHER TRACK IS ENOUGH, since 0072. An institute has a visit status and a
 * call status, and either one being open means somebody still owes work — a
 * call that left the school waiting is not less owed because the last visit
 * happened to close its loop. `audit_open_follow_ups` is where that union
 * lives (0073): it exposes `is_open`, the governing `status` and the
 * `status_source` it came from, so this reader asks one question instead of
 * deciding a union here. When both tracks are open the later event governs,
 * and the row reports which vocabulary its status belongs to.
 *
 * OPEN COMES FROM THE MANAGED VOCABULARIES, never from a list here. A status an
 * admin adds and marks open appears in Pending on the next request, with no
 * code change — which is the whole point of stages 4a and 4b. Each track's
 * open/closed flags are the ones in ITS OWN table, so the two lists can be
 * edited independently.
 *
 * SCOPING IS RLS'S, TWICE OVER AND FOR TWO DIFFERENT REASONS:
 *
 *   institutes   campus-scoped (0020b). A rep sees the open institutes in THEIR
 *                campus; an admin sees every campus. This is what decides which
 *                rows exist at all.
 *   visits       `member = auth.uid() or is_admin()`. This decides only whether
 *                the row can be ATTRIBUTED — a rep sees who left it open when
 *                it was them, and an admin sees whoever it was.
 *
 * So a rep sees an open institute in their campus even when a colleague set the
 * status, and the row says so rather than being hidden. That is deliberate:
 * this list is what is owed in the campus, and silently dropping a school
 * because somebody else touched it last would be a gap nobody could see.
 *
 * ⚠ IT DOES NOT COUNT, AND THAT IS A FIX RATHER THAN A SHORTCUT. This used to
 * run TWO queries: a `count:'exact'` head request and then the page. The count
 * is the more expensive half at team scale — PostgREST counts by running the
 * same query without the LIMIT, so an exact total means materialising every
 * open institute in the team, per-institute laterals and all, to learn a number
 * that was only ever rendered as "N open institutes". Measured on a team-scale
 * database as an admin, each half took the full 8s `authenticated`
 * statement_timeout and BOTH were cancelled; /pending's list came back blank
 * while the cards above it, which read the cheap `follow_up_tasks` table, were
 * fine. Migration 0091 made the view about eleven times cheaper and this
 * halves what is left.
 *
 * So it asks for ONE MORE ROW THAN IT SHOWS and reports `hasNext` instead of
 * `pages`. The drill-down at /pending/follow-ups keeps its own exact counts —
 * `getFollowUpCardModel()` counts `follow_up_tasks`, which is one table,
 * indexed, and nothing like this view's per-institute work.
 *
 * A TOTAL IS STILL AVAILABLE, AND HAS TO BE ASKED FOR. `withTotal` is what
 * /team/[memberId] passes: that call is filtered to one `owner`, which is the
 * case where counting is cheap, and the panel genuinely needs the number to
 * offer "View all N". The filter is what decides the price — see the note on
 * the option itself — so the expensive default is simply not the default any
 * more. `total` is null, never 0, when it was not asked for: a caller that
 * reads it without asking gets nothing to render rather than a convincing
 * wrong number.
 *
 * `{ok:false}` STILL MEANS "ASK AGAIN", not "there is nothing". The three
 * callers all treat it as a soft miss: /pending shows the cards and a muted
 * notice where the list would be, /team renders an empty panel through
 * `settled()`, and /institutes/[id] leaves its "follow-up owed" block off. None
 * of them blanks a screen, because this list failing says nothing about whether
 * the rest of the page is true.
 */
export async function getOpenFollowUps(
  viewerId: string, requestedPage?: string,
  filters: {instituteId?: string; owner?: string; withTotal?: boolean} = {},
): Promise<{ok:true;items:FollowUp[];page:number;hasNext:boolean;total:number|null} | {ok:false}> {
  const supabase = await createClient();
  const window = auditPeek(requestedPage);
  /*
   * `withTotal` IS OPT-IN BECAUSE THE PRICE DEPENDS ON THE FILTER, not on
   * taste. An exact count makes PostgREST run the query again without the
   * LIMIT; unfiltered that is every open institute in the team and it was
   * cancelled at 8s, which is why /pending no longer asks. Filtered to ONE
   * owner it reads one rep's institutes through `institutes_registered_by_idx`
   * (0091) and measured 29ms at team scale, so /team/[memberId] — which needs
   * the number to say "View all N" — still asks and should.
   *
   * On the SAME request, not a second one: `count:'exact'` rides along with the
   * page, so asking costs a count pass and no extra round trip.
   */
  let q = supabase.from('audit_open_follow_ups').select(
    'institute_id,institute_name,city,status,status_source,visit_status,call_status,owner,owner_name,attribution_id,attribution_source,member,member_name,set_on,follow_up_date,expected_date,notes',
    filters.withTotal ? {count:'exact'} : undefined,
  ).eq('is_open',true);
  if (filters.instituteId) q = q.eq('institute_id',filters.instituteId);
  if (filters.owner) q = q.eq('owner',filters.owner);
  const result = await q.order('follow_up_date',{nullsFirst:false})
    .order('institute_name').order('institute_id').range(window.from,window.to);
  if (result.error) {logError('visits:open-follow-ups-page',result.error); return {ok:false};}
  const rows = result.data ?? [];
  // `window.to` is inclusive, so this asked for size + 1 rows. The extra one is
  // not shown — it only answers "is there a next page", which is the whole
  // reason the count is gone.
  const hasNext = rows.length > window.size;
  const items: FollowUp[] = rows.slice(0,window.size).map(row => ({
    instituteId:row.institute_id,instituteName:row.institute_name,city:row.city,status:row.status,
    statusSource:row.status_source === 'call' ? 'call' : 'visit',
    visitId:row.attribution_source === 'visit' ? row.attribution_id : null,
    callId:row.attribution_source === 'call' ? row.attribution_id : null,
    member:row.member,memberName:row.member_name,setOn:row.set_on,followUpDate:row.follow_up_date,
    expectedDate:row.expected_date,notes:row.notes,mine:row.member === viewerId,
    owner:row.owner,ownerName:row.owner_name,
  }));
  return {ok:true,items,page:window.page,hasNext,total:filters.withTotal ? result.count ?? 0 : null};
}

/* Lookups kept separate rather than embedded, so nothing depends on PostgREST
 * inferring the right relationship. */

/**
 * Institute names for a batch of visit rows.
 *
 * NOT a plain select on `institutes`, and that is the whole point. Migration
 * 0028 makes an institute readable only by the rep who owns it, so a rep whose
 * institute has been REASSIGNED loses the name on their own past visits — the
 * visit rows are still theirs (`visits` is member-scoped and nothing moved
 * them), but the name lookup misses and their history goes anonymous.
 *
 * `institute_names_i_visited()` answers for exactly the rows that describes:
 * names only, for ids the caller already provably holds a visit against. It
 * grants no listing, no filtering and no detail, so it cannot put the institute
 * back in the picker or back in Pending — which is what widening
 * `institutes_select` to "institutes I have visited" would have done, RLS
 * giving one SELECT for all purposes.
 *
 * THE FALLBACK IS THE DEPLOY WINDOW, not a preference. This code may run for a
 * few minutes against a database where 0028 has not been applied, and PostgREST
 * answers an unknown function with PGRST202 rather than with rows. So an
 * unknown function drops back to the select this used to be, which is exactly
 * right on a pre-0028 database: the policy there is still campus-scoped, so the
 * select returns what the RPC would have. It is dead code the moment 0028
 * lands, and harmless until then.
 */
/**
 * Institute names for a batch of rows, from the two places they can come from.
 *
 * THE ORDINARY READ FIRST, THE DEFINER FUNCTION ONLY FOR THE GAPS. That order
 * is the whole correctness argument, and getting it wrong shipped a bug:
 *
 * This lookup serves THREE callers, and only one of them is history.
 * `getTodayPlan()` and `getPlanById()` resolve names for entries that have been
 * PLANNED and not yet logged — rows that have no `visits` record at all. Asking
 * `institute_names_i_visited()` first meant those names missed, fell through to
 * `instituteNameOr()` and rendered as "No longer yours" on a rep's own
 * dashboard, for an institute they own and were standing in.
 *
 * So:
 *
 *   1. Select from `institutes` under the caller's own RLS. After 0028 that is
 *      every institute they currently own — which covers a planned entry, an
 *      in-progress visit, and all the history they have not been reassigned out
 *      of. For a rep who has never had anything moved, this answers everything
 *      and step 2 never runs.
 *   2. For whatever is STILL missing — and it can only be an institute
 *      reassigned away from them — ask the definer function, which returns
 *      names for ids the caller provably holds a visit against.
 *
 * Strictly additive: step 2 can only fill blanks, never hide or change a name
 * step 1 already found. That is what makes the ordering safe as well as
 * correct.
 */
async function instituteNames(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();

  const supabase = await createClient();
  const names = new Map<string, string>();

  const { data, error } = await supabase
    .from("institutes")
    .select("id, name")
    .in("id", unique);

  if (error) {
    logError("visits:institute-names", error);
  } else {
    for (const row of data ?? []) names.set(row.id, row.name);
  }

  // Only what the caller can no longer read: an institute reassigned away from
  // them, whose visits are still theirs. Skipped entirely when nothing is
  // missing, which is the normal case.
  const missing = unique.filter((id) => !names.has(id));
  if (missing.length === 0) return names;

  const recovered = await supabase.rpc("institute_names_i_visited", {
    p_ids: missing,
  });

  if (recovered.error) {
    // PGRST202 is "no function by that name" — 0028 has not been applied. The
    // names from step 1 are then the whole answer, which is exactly right on a
    // pre-0028 database, so this is not worth a log line.
    if (recovered.error.code !== "PGRST202") {
      logError("visits:institute-names-recover", recovered.error);
    }
    return names;
  }

  for (const row of (recovered.data ?? []) as { id: string; name: string }[]) {
    names.set(row.id, row.name);
  }
  return names;
}

async function memberNames(ids: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("id, name")
    .in("id", unique);

  if (error) {
    // Names are decoration; the list is still useful without them.
    logError("visits:member-names", error);
    return new Map();
  }
  return new Map((data ?? []).map((p) => [p.id, p.name]));
}

/*
 * openLoopsByMember() stood here — a count of visits still at "Set" and not
 * closed, per member. It fed two tiles: "Open loops" on the rep's Dashboard,
 * and a column of the same name on the admin's Team screen.
 *
 * Both are deleted, and the function with them (decision D7). Pending now means
 * "institutes whose current status is OPEN", which is a different and wider
 * question — so the tiles would have sat beside it counting something else
 * under the same word. Two near-identical "open" numbers that disagree is how a
 * team stops trusting either.
 *
 * The Set→Done machinery is NOT gone and must not be confused with this: it is
 * Rule 7's arithmetic, not a screen. `openLoopsAt()` below, `closes_visit_id`,
 * `closed_at` and `visits_open_set_idx` are all untouched, and the activity
 * report still distinguishes a lifecycle activity that stays open until it is
 * closed as Done.
 */

/* ------------------------------------------------------------------ */
/* Q2 — the earlier "Set" a visit can close                            */
/* ------------------------------------------------------------------ */

export interface OpenLoop {
  id: string;
  activity: string;
  expected_date: string | null;
  date: string;
}
/**
 * The visit this rep is standing in the middle of, if there is one.
 *
 * IT BELONGS HERE RATHER THAN IN A MODULE OF ITS OWN, and that was tested. The
 * one caller is a server action reached from the top bar, so `visits.ts` joins
 * every route's graph — which looked worth splitting for until it was measured
 * and came out 23 KiB WORSE. See the note above auth-actions.ts's signOutIfFinished.
 *
 * ONE DEFINITION OF "OPEN", whichever module it lives in:
 *
 *   arrived          checkin_at is not null
 *   not left         checkout_at is null
 *   not written off  checkout_missing is false — the nightly sweep and an
 *                    admin's clear-stuck both set it, and a visit somebody has
 *                    already closed for the rep is finished, however
 *                    unsatisfyingly. Miss this condition and a rep whose stuck
 *                    visit was cleared this morning is still held by it.
 *
 * `daily_plans_one_open_visit` (0018) guarantees there is at most one, so
 * `maybeSingle()` is safe rather than optimistic.
 *
 * SCOPED TO THE CALLER BY `member`, not by RLS alone: `daily_plans_select` lets
 * an admin read everybody's rows, so a query without this would tell an admin
 * they are mid-visit because some rep somewhere is.
 *
 * Returns the institute's NAME as well as the plan id, because every caller
 * wants to say which one — "Finish your visit at St Xavier's" is a sentence a
 * rep can act on and "you have an open visit" is not.
 */
export interface OpenVisit {
  /** The plan entry, which is also the `/log?plan=` a rep is sent back to. */
  planId: string;
  instituteId: string;
  instituteName: string;
}

export async function openVisitFor(memberId: string): Promise<OpenVisit | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("daily_plans")
    .select("id, institute_id, institutes(name)")
    .eq("member", memberId)
    .not("checkin_at", "is", null)
    .is("checkout_at", null)
    .eq("checkout_missing", false)
    .limit(1)
    .maybeSingle();

  if (error) {
    logError("visits:open-visit", error);
    return null;
  }
  if (!data) return null;

  /*
   * PostgREST types a one-to-one embed as an ARRAY, because the relationship
   * direction is not in the select string — the same narrowing visits.ts does
   * for its joined purpose row, and visit-actions.ts for this very join.
   */
  const joined = data.institutes as unknown;
  const row = (Array.isArray(joined) ? joined[0] : joined) as { name?: string } | null;

  return {
    planId: data.id,
    instituteId: data.institute_id,
    // A null join is a SCOPING answer, not a missing row — institute-scope.ts
    // explains why those two must not read the same on screen.
    instituteName: instituteNameFrom(
      new Map(row?.name ? [[data.institute_id, row.name]] : []),
      data.institute_id,
      "visits",
    ),
  };
}


/**
 * The rep's own open loops at ONE institute, oldest first.
 *
 * This is what lets the feedback form ask "you set a session here on the 4th —
 * did it happen?". It is only ever an OFFER: a rep closing a different loop, or
 * none, must not be silently credited with the wrong one, so nothing here
 * decides anything. `close_visit()` re-checks the answer against the same three
 * conditions before it stamps anything.
 *
 * Scoped by RLS to the caller, and by member as well for correctness of the
 * answer rather than for security.
 */
export async function openLoopsAt(
  memberId: string,
  instituteId: string,
): Promise<OpenLoop[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("visits")
    .select("id, activity, expected_date, date")
    .eq("member", memberId)
    .eq("institute_id", instituteId)
    .eq("lifecycle_status", "Set")
    .is("closed_at", null)
    .order("expected_date", { ascending: true, nullsFirst: false })
    .order("date", { ascending: true });

  if (error) {
    logError("visits:open-loops-at", error);
    return [];
  }
  return data ?? [];
}

/**
 * The visit already logged against THIS check-in whose report is not finished.
 *
 * WHY THIS FUNCTION EXISTS. Logging and filing are one submit but two RPCs. If
 * `log_visit()` succeeds and `close_visit()` does not, the visit exists,
 * unreported, and the rep is still checked in. Finding it means they finish the
 * report; missing it means they are handed the full form and log a SECOND visit
 * for one arrival.
 *
 * IT USED TO MATCH ON (member, date, institute_id) and could not do anything
 * else. Its own comment said so: `daily_plan_id` was written only by
 * `close_visit()` — the step that had just failed — so the link was null in
 * precisely the situation this is for. The triple was safe because
 * `daily_plans_unique_per_day` made it unique.
 *
 * MIGRATION 0033 REMOVES THAT UNIQUENESS, and the triple stops identifying an
 * arrival. Concretely: a rep logs a visit at St Xavier's, the report fails, an
 * admin clears the stuck check-in, the rep goes back to St Xavier's in the
 * afternoon and checks in again. On the triple this returns the MORNING's
 * visit — so the afternoon's `/log` files the morning's report, stamps the
 * afternoon plan's check-out, and the afternoon visit can never be logged at
 * all. That is why 0033 also makes `log_visit()` write `daily_plan_id` at
 * insert time: without it there is nothing to re-key to.
 *
 * SO IT ASKS FOR THE PLAN, AND FALLS BACK TO THE TRIPLE FOR ROWS THAT HAVE NO
 * PLAN. The fallback is not legacy politeness — it is what keeps this working
 * during the deploy window. The code ships BEFORE the migration, so for that
 * period `log_visit()` still writes a null link and every visit logged in it
 * would be invisible to a plan-only lookup. During that same window the unique
 * constraint is still standing, so the triple still identifies exactly one
 * arrival and the old behaviour is exactly right. Afterwards the exact match
 * wins and the fallback only ever catches rows left over from before.
 *
 * ONE PLAN CAN STILL HOLD SEVERAL UNREPORTED VISITS, and swapping the key does
 * not change that — checked rather than assumed. 0018 explicitly permits more
 * than one activity per check-in cycle ("the live data already holds a
 * legitimate olympiad + meeting at one institute on one day"), and a
 * re-submitted stale form can log twice before either report lands. So the row
 * count here is not guaranteed to be one and never was.
 *
 * WHAT MAKES THAT SAFE is not the key but the three lines under it:
 *
 *   `.limit(1)` and `data?.[0]`   this has never used `.maybeSingle()`, so it
 *                                 cannot throw PGRST116. The failure mode was
 *                                 always "the wrong row", never "an exception".
 *   a deterministic order         the exact plan match first, then newest — the
 *                                 visit the rep just logged is the one they are
 *                                 trying to file.
 *   convergence                   filing one sets its `reported_at`, so the
 *                                 next load surfaces the next. N unreported
 *                                 visits take N passes and each files a real
 *                                 one. Nothing is stranded and nothing is
 *                                 misattributed.
 *
 * Filing the second does not double-stamp the check-out either: `/log` passes
 * `planId` only while the arrival is still open, and `close_visit()` filters on
 * `checkout_at is null` regardless.
 */
export async function getUnreportedVisitFor(plan: {
  /** The plan row's own id — what the visit is matched on from 0033. */
  id: string;
  member: string;
  date: string;
  institute_id: string;
}): Promise<{
  id: string;
  activity: string;
  lifecycle_status: string | null;
  status_set_to: string | null;
  reported_at: string | null;
} | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("visits")
    .select("id, activity, lifecycle_status, status_set_to, reported_at")
    .eq("member", plan.member)
    .eq("date", plan.date)
    .eq("institute_id", plan.institute_id)
    .is("reported_at", null)
    // This arrival's own visits, or one that names no arrival at all. A visit
    // carrying a DIFFERENT plan's id is another cycle's and is excluded — which
    // is the entire fix.
    .or(`daily_plan_id.eq.${plan.id},daily_plan_id.is.null`)
    // Non-null first, so an exact match always beats the unattributed fallback.
    // The only non-null value that survives the filter above is this plan's id.
    .order("daily_plan_id", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) {
    logError("visits:unreported-for-plan", error);
    return null;
  }
  return data?.[0] ?? null;
}

/**
 * Every visit of this rep's still owing a report — the "pending closing report"
 * list.
 *
 * Distinct from `getPendingVisits()`, which lists "Set" loops waiting to be
 * COMPLETED. This lists visits that already happened and are waiting to be
 * DESCRIBED, which is a different kind of owing and a much shorter one: a rep
 * finishes these today.
 *
 * `planId` IS WHAT MAKES THE LINK ON THIS SCREEN WORK, and until 0033 it was
 * null for exactly the rows listed here. CLAUDE.md calls this block the only
 * thing in the app that produces a `/log?plan=` link for an unreported visit —
 * and `daily_plan_id` was written by `close_visit()`, which by definition has
 * not run for any of them. So every link this rendered was `/log?plan=null`,
 * which `getPlanById` cannot resolve; the page fell back to whatever arrival
 * happened to be in progress, and to nothing at all when none was.
 *
 * 0033 has `log_visit()` write the link at insert time, so these rows now carry
 * their arrival and the link points at it. Not the reason 0033 exists — it is a
 * side effect of the column being needed for `getUnreportedVisitFor()` — but it
 * repairs this screen, and it is worth knowing that rows logged before the
 * migration still have a null here and still fall back.
 */
export interface UnreportedVisit {
  id: string;
  activity: string;
  date: string;
  instituteName: string;
  planId: string | null;
}

export async function getUnreportedVisits(
  memberId: string,
): Promise<UnreportedVisit[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("visits")
    .select("id, activity, date, institute_id, daily_plan_id")
    .eq("member", memberId)
    .is("reported_at", null)
    .order("date", { ascending: false });

  if (error) {
    logError("visits:unreported", error);
    return [];
  }

  const rows = data ?? [];
  const names = await instituteNames(rows.map((r) => r.institute_id));
  return rows.map((r) => ({
    id: r.id,
    activity: r.activity,
    date: r.date,
    instituteName: instituteNameFrom(names, r.institute_id, "visits"),
    planId: r.daily_plan_id,
  }));
}


/**
 * One plan row by id, whatever day it belongs to.
 *
 * getTodayPlan() answers "what am I doing today", which is the right question
 * for the Dashboard and the wrong one for finishing a report: a visit logged
 * yesterday and never reported still owes one, and by then its plan row has
 * been swept closed and is not in today's list at all.
 *
 * Scoped by RLS to the caller, and by member as well for correctness.
 */
export async function getPlanById(
  memberId: string,
  planId: string,
): Promise<{
  id: string;
  date: string;
  institute_id: string;
  instituteName: string;
  purpose: string;
  purposeNote: string | null;
  activity: string | null;
  lifecycle: string | null;
  checkinAt: string | null;
  checkoutAt: string | null;
  checkoutMissing: boolean;
} | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("daily_plans")
    .select(
      "id, date, institute_id, purpose, purpose_note, checkin_at, checkout_at, checkout_missing, purposes(activity, lifecycle)",
    )
    .eq("id", planId)
    .is("cancelled_at", null)
    .eq("member", memberId)
    .maybeSingle();

  if (error || !data) {
    if (error) logError("visits:plan-by-id", error);
    return null;
  }

  const names = await instituteNames([data.institute_id]);
  return {
    id: data.id,
    date: data.date,
    institute_id: data.institute_id,
    instituteName: instituteNameFrom(names, data.institute_id, "visits"),
    purpose: data.purpose,
    purposeNote: data.purpose_note ?? null,
    activity: purposeOf(data.purposes)?.activity ?? null,
    lifecycle: purposeOf(data.purposes)?.lifecycle ?? null,
    checkinAt: data.checkin_at,
    checkoutAt: data.checkout_at,
    checkoutMissing: data.checkout_missing ?? false,
  };
}

/* ------------------------------------------------------------------ */
/* Follow-up tasks (A3, migration 0038)                                */
/* ------------------------------------------------------------------ */

/**
 * One thing a rep owes an institute next.
 *
 * NOT A PLAN ROW, and the distinction is the whole of Phase A. `daily_plans` is
 * what the meeting gate checks, what Rule 7 counts Meetings from, and what the
 * Overview's "of planned" denominator counts; a call is none of those. 0038's
 * header is the long version.
 */
export interface FollowUpTask {
  id: string;
  instituteId: string;
  instituteName: string;
  kind: "call" | "meeting";
  dueDate: string;
  note: string | null;
  /** The institute's phone, so a call can be made from the list. */
  phone: string | null;
  doneAt: string | null;
  outcome: string | null;
}

interface RawTask {
  id: string;
  institute_id: string;
  kind: string;
  due_date: string;
  note: string | null;
  done_at: string | null;
  outcome: string | null;
  institutes: { name: string | null; principal_mobile: string | null } | null;
}

/**
 * What this rep still owes, on or before a given day.
 *
 * `upTo` rather than an exact date, so a task due yesterday and never done is
 * still in front of the rep this morning rather than silently behind them. The
 * Dashboard asks for today; Pending's today-filter asks the same question of
 * the same table, which is what makes a follow-up created at Log Visit appear
 * in both with no write-sync between them.
 *
 * OPEN ONLY — `done_at is null`. A finished call is history, and the partial
 * index (0038) is built on exactly this predicate.
 *
 * Scoped by RLS through the parent institute, so a rep gets their own and an
 * admin gets everyone's. The member filter is for correctness of the answer,
 * not for security — the same sentence `getTodayPlan()` carries.
 */
export async function listFollowUpTasks(
  memberId: string,
  upTo: string,
): Promise<{ ok: true; tasks: FollowUpTask[] } | { ok: false }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("follow_up_tasks")
    .select(
      "id, institute_id, kind, due_date, note, done_at, outcome, institutes(name, principal_mobile)",
    )
    .eq("member", memberId)
    .is("done_at", null)
    .lte("due_date", upTo)
    .order("due_date", { ascending: true });

  if (error) {
    logError("visits:follow-up-tasks", error);
    return { ok: false };
  }

  const rows = (data ?? []) as unknown as RawTask[];
  return {
    ok: true,
    tasks: rows.map((row) => {
      // PostgREST types a one-to-one embed as an array; the same narrowing
      // `purposeOf()` does above, for the same reason.
      const joined = row.institutes as unknown;
      const inst = (Array.isArray(joined) ? joined[0] : joined) as
        | { name?: string; principal_mobile?: string | null }
        | null;
      return {
        id: row.id,
        instituteId: row.institute_id,
        // A null join is a SCOPING answer, not a missing row — institute-scope.ts
        // explains why the two must not read the same on screen.
        instituteName: instituteNameFrom(
          new Map(inst?.name ? [[row.institute_id, inst.name]] : []),
          row.institute_id,
          "visits",
        ),
        kind: row.kind === "meeting" ? "meeting" : "call",
        dueDate: row.due_date,
        note: row.note,
        phone: inst?.principal_mobile ?? null,
        doneAt: row.done_at,
        outcome: row.outcome,
      };
    }),
  };
}

/**
 * One open call, for the log-call page — never a visit, never a plan row.
 *
 * SCOPED TO THIS MEMBER, not merely to the institute RLS already narrows to.
 * `follow_up_tasks_select`/`_update` let an institute's current OWNER read or
 * close a task raised under a previous owner — correct for reassignment, but
 * a page that found a task under that wider rule and then had its own update
 * refused by a narrower one would be confusing. Scoping the read the same way
 * the write already is (`logFollowUpCallOutcome` below) keeps the two from
 * disagreeing about whose task this is.
 *
 * `kind = 'call'` and `done_at is null`: the wrong kind is a meeting prompt's
 * business, and an already-closed call has nothing left to log.
 */
export async function getFollowUpCallById(
  taskId: string,
  memberId: string,
): Promise<{ id: string; instituteId: string; instituteName: string; note: string | null } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("follow_up_tasks")
    .select("id, institute_id, note, institutes(name)")
    .eq("id", taskId)
    .eq("member", memberId)
    .eq("kind", "call")
    .is("done_at", null)
    .maybeSingle();

  if (error) {
    logError("visits:follow-up-call", error);
    return null;
  }
  if (!data) return null;

  const joined = data.institutes as unknown;
  const inst = (Array.isArray(joined) ? joined[0] : joined) as { name?: string } | null;

  return {
    id: data.id,
    instituteId: data.institute_id,
    instituteName: inst?.name ?? "This institute",
    note: data.note,
  };
}
