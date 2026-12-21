import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import { todayISO } from "@/lib/dates";
import { auditWindow } from "@/lib/audit-pagination";
import {
  type StudentLeadCategoryFilter,
  type StudentLeadFilters,
  type StudentLeadRow,
  type StudentLeadSort,
} from "@/lib/student-lead-table";
import {
  type StudentLeadCatalogue,
  type StudentLeadStatusOption,
} from "@/lib/validation/student-lead";

/**
 * Every read the student-lead module makes.
 *
 * ⚠ NOTHING HERE FILTERS BY REP OR BY CAMPUS. Which rows come back is
 * `student_leads_select`'s answer and nobody else's — `is_admin() or rep_id =
 * auth.uid() or supervises(rep_id)` (0088 section 6) — and an app-side copy of
 * that rule would be a second, weaker version of one the database already
 * enforces, free to drift from it. The same stance `listStatusRows()`,
 * `getFollowUpCardModel()` and `getInstituteActivityModel()` all take.
 *
 * The `.eq("rep_id", …)` that DOES appear below, in the dashboard buckets, is
 * for correctness of the ANSWER and not for security: an admin's session would
 * otherwise see the whole team's follow-ups in a panel that says "yours". That
 * is the same sentence `getTodayPlan()` and `listFollowUpTasks()` carry.
 */

/* ------------------------------------------------------------------ */
/* The catalogue a form and a filter are built from                    */
/* ------------------------------------------------------------------ */

/**
 * The three configured lists, ACTIVE ONLY, as the rep's pickers need them.
 *
 * ⚠ ACTIVE ONLY, WHICH IS THE OPPOSITE OF `listLeadStatusRows()` IN
 * `student-lead-admin.ts`. That one deliberately returns retired rows, because
 * an admin managing the vocabulary has to see what they retired in order to
 * restore it. A REP must not be offered one: a retired status is a choice an
 * admin has withdrawn. Same split `listStatusCatalogue()` has from
 * `listStatusRows()`, and the reason the two functions exist separately rather
 * than one taking a flag.
 *
 * ⚠ AND THE CAMPUS FILTER IS THE POLICY'S, NOT THIS FUNCTION'S. 0087's
 * `programs_select` and `lead_statuses_select` return only the rows in the
 * caller's scope, so a rep at Kolkata gets Kolkata's statuses from an
 * unfiltered select. Adding `.eq("campus_id", …)` here would be impossible
 * anyway — the scope lives in a junction — and asking for it would be writing
 * the policy twice.
 *
 * DELIBERATELY UNCACHED, for the reason `listStatusCatalogue()` gives: a
 * status an admin adds has to be usable by a rep on their next request, not
 * after a revalidation window.
 */
export async function listStudentLeadCatalogue(): Promise<StudentLeadCatalogue> {
  const supabase = await createClient();

  const [statuses, subStatuses, programs] = await Promise.all([
    supabase
      .from("lead_statuses")
      .select("id, name, category")
      .eq("is_active", true)
      .order("sort_order")
      .order("name"),
    supabase
      .from("lead_sub_statuses")
      .select("id, status_id, name")
      .eq("is_active", true)
      .order("sort_order", { nullsFirst: false })
      .order("name"),
    supabase
      .from("programs")
      .select("id, name")
      .eq("is_active", true)
      .order("sort_order", { nullsFirst: false })
      .order("name"),
  ]);

  // Each degrades to an empty list rather than throwing, so one unreachable
  // catalogue empties its own picker instead of taking the form down. The
  // schema then refuses a submission naming anything from it, which is the
  // fail-closed direction.
  if (statuses.error) logError("student-leads:catalogue-statuses", statuses.error);
  if (subStatuses.error) logError("student-leads:catalogue-sub", subStatuses.error);
  if (programs.error) logError("student-leads:catalogue-programs", programs.error);

  return {
    statuses: (statuses.data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      category: (row.category === "closed" ? "closed" : "open") as
        StudentLeadStatusOption["category"],
    })),
    subStatuses: (subStatuses.data ?? []).map((row) => ({
      id: row.id,
      statusId: row.status_id,
      name: row.name,
    })),
    programs: (programs.data ?? []).map((row) => ({ id: row.id, name: row.name })),
  };
}

/* ------------------------------------------------------------------ */
/* The listing                                                         */
/* ------------------------------------------------------------------ */

/** How many leads a rep sees at once. Fifteen, matching `/leads`. */
export const STUDENT_LEADS_PER_PAGE = 15;

interface RawLead {
  id: string;
  student_name: string;
  mobile: string | null;
  email: string | null;
  follow_up_date: string | null;
  created_at: string;
  updated_at: string;
  programs: { name: string } | { name: string }[] | null;
  lead_statuses:
    | { name: string; category: string; tone: string }
    | { name: string; category: string; tone: string }[]
    | null;
  lead_sub_statuses: { name: string } | { name: string }[] | null;
  profiles: { name: string | null } | { name: string | null }[] | null;
}

/**
 * PostgREST types a one-to-one embed as an object OR an array depending on how
 * it reads the foreign key, and which it chooses is not something to rely on.
 * Both shapes are handled rather than trusted — `purposeOf()` in visits.ts and
 * `campusIdsOf()` in admin.ts make the same narrowing for the same reason.
 */
function firstOf<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export interface StudentLeadPage {
  rows: StudentLeadRow[];
  page: number;
  pages: number;
  total: number;
}

/**
 * One page of leads, filtered and sorted IN POSTGRES.
 *
 * ⚠ THE WHOLE POINT, AND THE DIFFERENCE FROM `/leads`. That screen loads the
 * entire snapshot and filters it in TypeScript, which is right for a table
 * that is fully replaced on every upload and holds about 480 rows.
 * `student_leads` is persistent and grows for ever, so this builds the query
 * and asks Postgres for fifteen rows and a count. `student_lead_table.ts`'s
 * header carries the long version.
 *
 * ⚠ THE SEARCH IS ESCAPED, AND THAT IS NOT OPTIONAL. `q` reaches a PostgREST
 * `or=(...)` filter, where a comma separates the clauses and a parenthesis
 * closes the group — so a rep typing "O'Brien, 98" or an attacker typing
 * `),id.gt.0` would be rewriting the filter rather than searching with it. The
 * characters PostgREST treats as structure are stripped before the value is
 * interpolated; `%` and `_` go too, or a search for "100_" would wildcard.
 *
 * COUNT AND ROWS IN ONE TRIP: `count: "exact"` rides on the same request, so
 * the pager's total and the page it labels cannot disagree. `auditWindow()`
 * turns that total into a range — reused, not reimplemented.
 */
export async function listStudentLeads(
  filters: StudentLeadFilters,
  sort: StudentLeadSort,
  requestedPage: string | undefined,
): Promise<{ ok: true; model: StudentLeadPage } | { ok: false; error: string }> {
  const supabase = await createClient();

  /*
   * ⚠ `!inner` ON THE STATUS EMBED, AND ONLY WHEN THE CATEGORY IS FILTERED.
   * THIS IS THE ONE LINE THAT MAKES THAT FILTER WORK AT ALL.
   *
   * PostgREST's `.eq("lead_statuses.category", …)` on a DEFAULT (left-join)
   * embed filters the EMBED, not the parent: every lead still comes back, and
   * the ones whose status does not match simply arrive with `lead_statuses`
   * null. The symptom is not an error — it is a filter that appears to do
   * nothing while quietly blanking the Status column on every row it was
   * supposed to remove. Found by using the control, not by a test.
   * `!inner` turns it into an inner join, which is what pushes the predicate
   * up to the parent rows.
   *
   * AND IT IS CONDITIONAL, deliberately. Applied always, an inner join would
   * DROP any lead whose status the reader cannot see, rather than showing it
   * with an unresolved one — and losing the row entirely is the worse of the
   * two. So the default stays a left join and the inner one is used only
   * where the question demands it.
   *
   * ⚠ WHAT MAKES A STATUS UNREADABLE NARROWED IN 0089. Until then the common
   * case was RETIREMENT: `lead_statuses_select` gated reads on `is_active`,
   * so an admin retiring a status made every lead at it show no status to its
   * own owner. 0089 Part A dropped that gate because it was a bug. What
   * remains is the CAMPUS SCOPE, which 0089 left alone — a status scoped away
   * from this reader is still not returned, so the conditional stands.
   */
  const innerStatus = filters.categories.length === 1;

  const build = () => {
    let query = supabase
      .from("student_leads")
      .select(
        "id, student_name, mobile, email, follow_up_date, created_at, updated_at, " +
          "programs(name), " +
          `lead_statuses${innerStatus ? "!inner" : ""}(name, category, tone), ` +
          "lead_sub_statuses(name), profiles!student_leads_rep_id_fkey(name)",
        { count: "exact" },
      );

    if (filters.q) {
      // See the header. Everything PostgREST reads as structure goes, plus the
      // two LIKE wildcards.
      const safe = filters.q.replace(/[,()*%_\\"']/g, " ").trim();
      if (safe) {
        query = query.or(`student_name.ilike.%${safe}%,mobile.ilike.%${safe}%`);
      }
    }
    if (filters.programIds.length > 0) {
      query = query.in("program_id", filters.programIds);
    }
    if (filters.statusIds.length > 0) {
      query = query.in("status_id", filters.statusIds);
    }
    if (filters.subStatusIds.length > 0) {
      query = query.in("sub_status_id", filters.subStatusIds);
    }
    /*
     * ⚠ THE CATEGORY FILTER GOES THROUGH THE EMBED, not through a list of
     * status ids the page resolved for itself. `lead_statuses.category` is the
     * configured answer, so an admin adding an open status gets it in the
     * right bucket with no deploy — the same reason Pass 4's report will read
     * the category rather than matching names. Only applied when exactly one
     * category is chosen: both ticked is every lead, which is no filter at all
     * and should not cost a join predicate.
     */
    if (innerStatus) {
      query = query.eq("lead_statuses.category", filters.categories[0]);
    }
    if (filters.from) query = query.gte("follow_up_date", filters.from);
    if (filters.to) query = query.lte("follow_up_date", filters.to);

    /*
     * ⚠ THE THREE STAFF FILTERS NARROW; THEY NEVER WIDEN. `student_leads_select`
     * has already decided which rows exist for this caller, and an `.in()` can
     * only intersect with that — so a rep who hand-edits `?rep=<somebody else>`
     * gets an empty list rather than somebody else's leads. That is why these
     * are applied for every role rather than behind a check: a second role
     * test here would be a weaker copy of a rule the database already holds.
     */
    if (filters.campusIds.length > 0) {
      query = query.in("campus_id", filters.campusIds);
    }
    if (repScope !== null) query = query.in("rep_id", repScope);

    return query;
  };

  /*
   * ⚠ THE TEAM-LEAD FILTER IS RESOLVED TO ITS REPS FIRST, because there is no
   * column to filter on: `student_leads` holds a `rep_id`, and "whose team
   * lead is X" lives on `profiles.team_lead_id`. One extra query, and only
   * when that filter is actually used.
   *
   * INTERSECTED WITH AN EXPLICIT REP FILTER rather than OR-ed, so picking a
   * team lead AND a rep means "that rep, if they are on that team" — which is
   * what two narrowing controls in a row mean everywhere else on this screen.
   * A team lead with no reps resolves to an empty list, which correctly
   * returns nothing rather than silently dropping the filter.
   */
  let repScope: string[] | null =
    filters.repIds.length > 0 ? filters.repIds : null;

  if (filters.teamLeadIds.length > 0) {
    const { data: team, error: teamError } = await supabase
      .from("profiles")
      .select("id")
      .in("team_lead_id", filters.teamLeadIds);

    if (teamError) {
      logError("student-leads:team-filter", teamError);
      return { ok: false, error: "We could not load your student leads." };
    }

    const ids = (team ?? []).map((row) => row.id);
    repScope = repScope === null ? ids : repScope.filter((id) => ids.includes(id));
    // An empty intersection must stay empty, not become "no filter".
    if (repScope.length === 0) repScope = [];
  }

  // A HEAD count first, so `auditWindow()` has a total before the range is
  // chosen. Asking for a range past the end returns nothing and would show an
  // empty page with a pager claiming more.
  const counted = await build().range(0, 0);
  if (counted.error) {
    logError("student-leads:count", counted.error);
    return { ok: false, error: "We could not load your student leads." };
  }

  const total = counted.count ?? 0;
  const window = auditWindow(requestedPage, total, STUDENT_LEADS_PER_PAGE);

  const { data, error } = await build()
    .order(sort.key, { ascending: sort.dir === "asc", nullsFirst: false })
    // A stable tiebreak, so two leads created in the same millisecond do not
    // swap places between page one and page two and hide a row.
    .order("id")
    .range(window.from, window.to);

  if (error) {
    logError("student-leads:list", error);
    return { ok: false, error: "We could not load your student leads." };
  }

  const rows = ((data ?? []) as unknown as RawLead[]).map((row) => {
    const status = firstOf(row.lead_statuses);
    return {
      id: row.id,
      studentName: row.student_name,
      mobile: row.mobile,
      email: row.email,
      programName: firstOf(row.programs)?.name ?? null,
      /*
       * ⚠ A NULL STATUS EMBED IS A READABILITY ANSWER, NOT A MISSING ROW —
       * the distinction institute-scope.ts insists on. `status_id` is NOT
       * NULL with a foreign key, so the status always EXISTS; what can happen
       * is that `lead_statuses_select` does not return it.
       *
       * ⚠ THAT IS NOW RARE, AND 0089 IS WHY. Under 0087's policy the common
       * cause was RETIREMENT — the read was gated on `is_active`, so retiring
       * a status blanked it on every lead that used it. 0089 Part A dropped
       * that gate. What is left is the campus scope: a status scoped away
       * from this reader. Rarer, and still possible, so the fallback stays.
       *
       * "Status unavailable" rather than "Not in your campus", which an
       * earlier version said: naming a cause this cannot actually distinguish
       * is worse than naming none.
       */
      statusName: status?.name ?? "Status unavailable",
      statusCategory: (status?.category === "closed"
        ? "closed"
        : "open") as StudentLeadCategoryFilter,
      statusTone: status?.tone ?? "neutral",
      subStatusName: firstOf(row.lead_sub_statuses)?.name ?? null,
      followUpDate: row.follow_up_date,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      repName: firstOf(row.profiles)?.name ?? null,
    };
  });

  return {
    ok: true,
    model: { rows, page: window.page, pages: window.pages, total },
  };
}

/* ------------------------------------------------------------------ */
/* One lead, and its timeline                                          */
/* ------------------------------------------------------------------ */

export interface StudentLeadDetail {
  id: string;
  repId: string;
  campusId: string;
  programId: string | null;
  statusId: string;
  subStatusId: string | null;
  studentName: string;
  mobile: string | null;
  email: string | null;
  followUpDate: string | null;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
  statusName: string;
  statusCategory: StudentLeadCategoryFilter;
  statusTone: string;
  subStatusName: string | null;
  programName: string | null;
  repName: string | null;
  /*
   * ⚠ THE THREE 0104 COLUMNS, AND THEY ARE READ ON THE DETAIL PAGE ONLY.
   * `listStudentLeads()` deliberately does not select them: the listing is a
   * paged table of fifteen rows that shows a programme, a status and a date,
   * and pulling an 8 KB document per row to render none of it would be a cost
   * with no reader. The lead's own page is where an imported spreadsheet's
   * extra columns are shown, which is what the client's section 6 asks for.
   */
  extraFields: Record<string, string>;
  /** The programme text the file carried when nothing in the catalogue matched. */
  unmappedProgram: string | null;
  /** The status text the file carried when nothing in the catalogue matched. */
  unmappedStatus: string | null;
}

/**
 * `extra_fields` as the page can render it: a flat label -> text map.
 *
 * ⚠ IT IS VALIDATED, NOT CAST, and the reason is that jsonb is jsonb. The
 * column has a CHECK requiring an object (0104 section 1) and the import is the
 * only writer, so in practice it is always the right shape — but "in practice"
 * is what a cast assumes and a page that renders `[object Object]` into a
 * definition list is a worse outcome than one that skips a value. Anything
 * that is not a string is skipped rather than coerced: a nested object has no
 * honest one-line rendering.
 */
function extraFieldsOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [label, cell] of Object.entries(value as Record<string, unknown>)) {
    if (typeof cell === "string" && cell.trim() !== "") out[label] = cell;
  }
  return out;
}

/** One lead, or null when RLS does not return it. */
export async function getStudentLead(id: string): Promise<StudentLeadDetail | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("student_leads")
    .select(
      "id, rep_id, campus_id, program_id, status_id, sub_status_id, student_name, " +
        "mobile, email, follow_up_date, remarks, created_at, updated_at, " +
        "extra_fields, unmapped_program, unmapped_status, " +
        "programs(name), lead_statuses(name, category, tone), " +
        "lead_sub_statuses(name), profiles!student_leads_rep_id_fkey(name)",
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    logError("student-leads:get", error);
    return null;
  }
  if (!data) return null;

  const row = data as unknown as RawLead & {
    rep_id: string;
    campus_id: string;
    program_id: string | null;
    status_id: string;
    sub_status_id: string | null;
    remarks: string | null;
    extra_fields: unknown;
    unmapped_program: string | null;
    unmapped_status: string | null;
  };
  const status = firstOf(row.lead_statuses);

  return {
    id: row.id,
    repId: row.rep_id,
    campusId: row.campus_id,
    programId: row.program_id,
    statusId: row.status_id,
    subStatusId: row.sub_status_id,
    studentName: row.student_name,
    mobile: row.mobile,
    email: row.email,
    followUpDate: row.follow_up_date,
    remarks: row.remarks,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // See `listStudentLeads()` for why this wording, and what a null embed means.
    statusName: status?.name ?? "Status unavailable",
    statusCategory: (status?.category === "closed"
      ? "closed"
      : "open") as StudentLeadCategoryFilter,
    statusTone: status?.tone ?? "neutral",
    subStatusName: firstOf(row.lead_sub_statuses)?.name ?? null,
    programName: firstOf(row.programs)?.name ?? null,
    repName: firstOf(row.profiles)?.name ?? null,
    extraFields: extraFieldsOf(row.extra_fields),
    unmappedProgram: row.unmapped_program,
    unmappedStatus: row.unmapped_status,
  };
}

export interface StudentLeadHistoryEntry {
  id: string;
  changeType: string;
  oldValue: string | null;
  newValue: string | null;
  actorName: string | null;
  changedAt: string;
}

/**
 * The lead's timeline, newest first.
 *
 * Newest first because the top of the list is where the lead stands today,
 * which is what somebody opening the page is actually asking; the history
 * below it is context. `StatusTimeline` orders itself the same way and says
 * so.
 *
 * Scoped entirely by `student_lead_history_select`, which reaches through the
 * lead — so this applies no filter of its own beyond the one it is asked for.
 */
export async function listStudentLeadHistory(
  leadId: string,
): Promise<StudentLeadHistoryEntry[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("student_lead_history")
    .select("id, change_type, old_value, new_value, changed_at, actor")
    .eq("lead_id", leadId)
    .order("changed_at", { ascending: false })
    .order("id", { ascending: false });

  if (error) {
    logError("student-leads:history", error);
    return [];
  }

  const rows = data ?? [];

  /*
   * ⚠ THE ACTOR'S NAME IS RESOLVED IN A SECOND QUERY, NOT IN AN EMBED, AND
   * THAT IS FORCED BY THE AUDIT TABLE'S OWN DESIGN.
   *
   * `student_lead_history` has NO FOREIGN KEYS AT ALL — 0058's first property,
   * so that deleting a profile or a lead later cannot destroy the evidence.
   * PostgREST resolves an embed THROUGH a foreign key, so
   * `.select("..., profiles(name)")` fails outright with PGRST200 "could not
   * find a relationship". It does not degrade, it does not return nulls: the
   * whole read errors and the timeline renders empty with nothing on screen to
   * say why. Found by opening the page, not by a test — the integration suite
   * reads this table with explicit columns as the service role and never
   * exercised the embed.
   *
   * ADDING THE FOREIGN KEY WOULD BE THE WRONG FIX, both ways round: `on delete
   * set null` destroys exactly the evidence 0058 keeps, and `restrict` makes a
   * history row block a profile deletion for ever. So the join happens here,
   * over the handful of distinct actors one lead's timeline has.
   *
   * A name that does not come back stays null and renders as "Unknown" —
   * which is the honest answer for a departed colleague whose profile is gone,
   * and for an actor `profiles_select` does not return to this reader.
   */
  const actorIds = [...new Set(rows.map((row) => row.actor).filter((id): id is string => !!id))];
  const names = new Map<string, string | null>();

  if (actorIds.length > 0) {
    const { data: actors, error: actorError } = await supabase
      .from("profiles")
      .select("id, name")
      .in("id", actorIds);

    // A failed name lookup is NOT a reason to empty the timeline: the changes
    // are the record and "Unknown" is a usable label. Logged and carried on.
    if (actorError) {
      logError("student-leads:history-actors", actorError);
    }
    for (const actor of actors ?? []) names.set(actor.id, actor.name);
  }

  return rows.map((row) => ({
    id: row.id,
    changeType: row.change_type,
    oldValue: row.old_value,
    newValue: row.new_value,
    actorName: row.actor ? (names.get(row.actor) ?? null) : null,
    changedAt: row.changed_at,
  }));
}

/* ------------------------------------------------------------------ */
/* The dashboard's four buckets                                        */
/* ------------------------------------------------------------------ */

export type StudentFollowUpBucket = "today" | "overdue" | "upcoming" | "completed";

export interface StudentFollowUpItem {
  id: string;
  leadId: string;
  studentName: string;
  mobile: string | null;
  statusName: string;
  dueDate: string;
  bucket: StudentFollowUpBucket;
}

export interface StudentFollowUpModel {
  counts: Record<StudentFollowUpBucket, number>;
  items: StudentFollowUpItem[];
}

/**
 * Which bucket one follow-up falls in, and the only place the rule is written.
 *
 * ⚠ CLOSED NEVER APPEARS. A follow-up whose lead was closed stopped being
 * owed; it was not completed, and counting it as such would make the Completed
 * bucket a mix of work done and work abandoned. That is the whole reason
 * `student_follow_ups.state` is three values rather than 0038's `done_at is
 * null` — see 0088's section 4.
 *
 * ⚠ DATES COMPARED AS PLAIN `YYYY-MM-DD` STRINGS, never as `Date` objects.
 * They sort correctly as text and cannot be dragged across a day boundary by
 * the runtime's own timezone — the rule `follow-up-calls.tsx` states and
 * `dates.ts` exists to enforce. `today` comes from `todayISO()`, which is the
 * app's single definition of the Indian calendar day and the one
 * `public.app_today()` agrees with.
 */
export function bucketFor(
  followUp: { dueDate: string; state: string },
  today: string,
): StudentFollowUpBucket | null {
  if (followUp.state === "completed") return "completed";
  if (followUp.state !== "pending") return null;
  if (followUp.dueDate < today) return "overdue";
  if (followUp.dueDate === today) return "today";
  return "upcoming";
}

interface RawFollowUp {
  id: string;
  lead_id: string;
  due_date: string;
  state: string;
  student_leads:
    | { student_name: string; mobile: string | null; lead_statuses: { name: string } | { name: string }[] | null }
    | { student_name: string; mobile: string | null; lead_statuses: { name: string } | { name: string }[] | null }[]
    | null;
}

/**
 * This rep's student follow-ups, bucketed.
 *
 * ⚠ ONE READ, BUCKETED IN TYPESCRIPT, rather than four counted queries. The
 * Owned/Missed/Closed cards do it the other way — three HEAD counts plus a
 * page — and that is right there, because those counts cover the WHOLE team's
 * history and the list is paged. This is one rep's open work plus their recent
 * completions: tens of rows, not thousands, and the dashboard needs the ROWS
 * anyway to render each one with its actions. Four round trips to avoid
 * reading what is already being read would be slower.
 *
 * THE COMPLETED BUCKET IS CAPPED. Pending work is unbounded only in theory —
 * a rep closes it — but completions accumulate for ever, and a dashboard that
 * grew a line per completed follow-up would eventually be unusable. The recent
 * ones are what a rep checks; the rest belong to Pass 4's report.
 */
const COMPLETED_SHOWN = 10;

export async function getStudentFollowUps(
  memberId: string,
): Promise<{ ok: true; model: StudentFollowUpModel } | { ok: false; error: string }> {
  const supabase = await createClient();
  const today = todayISO();

  const select =
    "id, lead_id, due_date, state, " +
    "student_leads(student_name, mobile, lead_statuses(name))";

  const [pending, completed] = await Promise.all([
    supabase
      .from("student_follow_ups")
      .select(select)
      .eq("rep_id", memberId)
      .eq("state", "pending")
      .order("due_date", { ascending: true })
      .order("id"),
    supabase
      .from("student_follow_ups")
      .select(select, { count: "exact" })
      .eq("rep_id", memberId)
      .eq("state", "completed")
      .order("closed_at", { ascending: false })
      .limit(COMPLETED_SHOWN),
  ]);

  if (pending.error || completed.error) {
    logError("student-leads:follow-ups", pending.error ?? completed.error);
    return { ok: false, error: "We could not load your student follow-ups." };
  }

  const items: StudentFollowUpItem[] = [];
  const counts: Record<StudentFollowUpBucket, number> = {
    today: 0,
    overdue: 0,
    upcoming: 0,
    // The real total, not the ten shown — a rep counting their week's work
    // should see what they actually did.
    completed: completed.count ?? 0,
  };

  for (const raw of [
    ...((pending.data ?? []) as unknown as RawFollowUp[]),
    ...((completed.data ?? []) as unknown as RawFollowUp[]),
  ]) {
    const bucket = bucketFor({ dueDate: raw.due_date, state: raw.state }, today);
    if (!bucket) continue;

    const lead = firstOf(raw.student_leads);
    items.push({
      id: raw.id,
      leadId: raw.lead_id,
      studentName: lead?.student_name ?? "Unknown",
      mobile: lead?.mobile ?? null,
      statusName: firstOf(lead?.lead_statuses ?? null)?.name ?? "—",
      dueDate: raw.due_date,
      bucket,
    });
    if (bucket !== "completed") counts[bucket] += 1;
  }

  return { ok: true, model: { counts, items } };
}
