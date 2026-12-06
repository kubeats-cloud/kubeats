import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";

/**
 * The leads module's reads.
 *
 * TWO AUDIENCES, TWO ENTIRELY DIFFERENT PATHS, and the asymmetry is the point:
 *
 *   an admin  reads `public.leads` DIRECTLY, under `leads_select` (migration
 *             0078), which is `is_admin()`. They see every row including the
 *             Unassigned bucket, unmasked, because they are the one who decided
 *             what to mask.
 *   a rep     calls `my_leads()`. `leads_select` matches no row for them, so a
 *             direct read of the table returns the empty set; that function is
 *             SECURITY DEFINER, scopes to their own mapped sources, and returns
 *             `email` and `mobile` as NULL for a masked row.
 *
 * ⚠ THERE IS NO MASKING CODE IN THIS FILE, AND THERE MUST NEVER BE. The mask
 * lives in `my_leads()`, in SQL. A helper here that blanked two fields would
 * look like the same thing and would not be: it could be forgotten by the next
 * read path (the Pass-2 summary, the PDF), and the unmasked values would have
 * travelled into the RSC payload before any component chose not to render them.
 * If you find yourself wanting `if (row.masked) row.email = null` anywhere,
 * the row came from the wrong place.
 */

/* ------------------------------------------------------------------ */
/* The rep's own leads                                                 */
/* ------------------------------------------------------------------ */

export interface MyLead {
  id: string;
  sourceName: string;
  name: string | null;
  /** Null when hidden for this upload, which the row's `masked` tells apart. */
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  paymentStatus: string | null;
  admissionStatus: string | null;
  programs: string | null;
  /**
   * Whether the two fields above were withheld.
   *
   * Carried so the screen can say "Hidden" rather than leaving a blank cell —
   * which a rep would read as "we do not have a number for this lead" and chase
   * the admin about. It is a LABELLING aid and nothing more: the values are
   * already gone by the time this arrives.
   */
  masked: boolean;
  /*
   * The eight Format columns (migration 0081).
   *
   * ⚠ NONE OF THEM IS MASKED, AND THAT IS THE DATABASE'S DECISION, NOT THIS
   * FILE'S. `my_leads()` wraps `case when l.masked then null else … end` around
   * `email` and `mobile` and around nothing else, so these eight arrive
   * populated for a masked row exactly as `state`, `city`, `paymentStatus` and
   * `programs` already do. That is the client's rule: masking hides how to
   * CONTACT a lead, not what stage their application is at — a rep working a
   * masked source still has to see that a form was initiated and an interview
   * was given. `counsellorName` names a member of STAFF and is not a contact
   * field either.
   *
   * If one of them ever does need hiding, the change belongs in the function,
   * in SQL, beside the other two — never here. See this module's header for why
   * a mask applied in TypeScript would be a mask that has already travelled.
   */
  registrationDate: string | null;
  verificationStatus: string | null;
  formInitiated: string | null;
  applicationId: string | null;
  counsellorStatus: string | null;
  counsellorName: string | null;
  examGiven: string | null;
  interviewGiven: string | null;
  uploadedAt: string;
}

interface MyLeadRow {
  id: string;
  source_name: string | null;
  name: string | null;
  email: string | null;
  mobile: string | null;
  state: string | null;
  city: string | null;
  payment_status: string | null;
  admission_status: string | null;
  programs: string | null;
  registration_date: string | null;
  verification_status: string | null;
  form_initiated: string | null;
  application_id: string | null;
  counsellor_status: string | null;
  counsellor_name: string | null;
  exam_given: string | null;
  interview_given: string | null;
  masked: boolean;
  uploaded_at: string;
}

export type MyLeadsResult =
  | { ok: true; leads: MyLead[] }
  | { ok: false; error: string };

/**
 * Every lead mapped to the signed-in rep.
 *
 * ⚠ RETURNS THE WHOLE SET, UNPAGED, and that is a deliberate bound rather than
 * an oversight. The snapshot is one spreadsheet — ~480 rows for the whole
 * company, so a single rep's share is a fraction of that — and `my_leads()`
 * takes no arguments on purpose: a filter or a page parameter would be a knob
 * on a SECURITY DEFINER function, which is the one place in this schema where a
 * parameter is worth not having. The screen filters and pages what it is given.
 *
 * If the snapshot ever grows to where that stops being true, the fix is a
 * second RPC with its own narrow signature, not a parameter on this one.
 */
export async function myLeads(): Promise<MyLeadsResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_leads");

  if (error) {
    logError("leads:mine", error);
    return {
      ok: false,
      error: "We could not load your leads just now. Please try again in a moment.",
    };
  }

  const rows = (data ?? []) as MyLeadRow[];
  return {
    ok: true,
    leads: rows
      // `my_leads()` already excludes a null source, so this narrows the type
      // rather than filtering anything out. Written as a guard because the
      // alternative is a non-null assertion on a value the database decides.
      .filter((row): row is MyLeadRow & { source_name: string } =>
        row.source_name !== null,
      )
      .map((row) => ({
        id: row.id,
        sourceName: row.source_name,
        name: row.name,
        email: row.email,
        mobile: row.mobile,
        state: row.state,
        city: row.city,
        paymentStatus: row.payment_status,
        admissionStatus: row.admission_status,
        programs: row.programs,
        // 0081's eight, renamed to the app's camelCase and otherwise carried
        // through untouched. `?? null` rather than a bare read, because a build
        // deployed ahead of migration 0081 gets a twelve-column row from
        // `my_leads()` and these eight would be `undefined` — which the type
        // above says cannot happen, and which the two screens would render as
        // "undefined" rather than as "—".
        registrationDate: row.registration_date ?? null,
        verificationStatus: row.verification_status ?? null,
        formInitiated: row.form_initiated ?? null,
        applicationId: row.application_id ?? null,
        counsellorStatus: row.counsellor_status ?? null,
        counsellorName: row.counsellor_name ?? null,
        examGiven: row.exam_given ?? null,
        interviewGiven: row.interview_given ?? null,
        masked: row.masked,
        uploadedAt: row.uploaded_at,
      })),
  };
}

/* ------------------------------------------------------------------ */
/* Filtering, shared by the list and the printout                      */
/* ------------------------------------------------------------------ */

/** The three filters the rep's screens understand, as URL parameters. */
export interface LeadFilters {
  q: string;
  source: string;
  program: string;
}

/**
 * ⚠ ONE DEFINITION, BECAUSE TWO SCREENS APPLY IT AND THEY MUST AGREE.
 *
 * `/leads` filters and pages; `/leads/print` filters and does not. If each held
 * its own copy, the printout would be "near enough" the rows the rep was
 * looking at — and the day somebody made the list's search case-insensitive, or
 * taught it to match a city, the two would quietly diverge and the download
 * would be a different selection from the screen it was launched from. "Filter,
 * then download" is only a promise if the filter is literally the same code.
 *
 * SEARCH IS ON THE NAME ALONE, deliberately narrow. The box says "Search by
 * name"; widening it to the city or the source would make the source picker
 * beside it redundant and make a two-letter query match half the list.
 *
 * ⚠ THE THREE COMPOSE, AND "EMPTY MEANS ALL" IS THE WHOLE SENTINEL. Each
 * filter is an independent `return false`, so source + program + search narrow
 * together rather than one winning; and an absent parameter is the empty
 * string, which no row's source or program can be (`cell` in
 * `validation/lead.ts` maps every spelling of blank to null, and `my_leads()`
 * drops a null source), so "" can only ever mean "do not filter on this". The
 * `__all__` the pickers use is a Radix requirement — a Select cannot hold an
 * empty string — and `leads-filters.tsx` turns it back into an ABSENT parameter
 * before it reaches a URL, so the sentinel never arrives here. Program is
 * modelled on source to the character for that reason.
 *
 * A LEAD WITH NO PROGRAM IS EXCLUDED BY A SPECIFIC PROGRAM and included under
 * "all", which falls out of the equality rather than needing a rule: a blank
 * never equals a named program, and `leadProgramOptions()` cannot offer a blank
 * to equal. The client's current exports have the Programs column empty
 * throughout, so that is the state this screen is in today — every row under
 * "All programs", none under any other choice.
 */
export function filterLeads(
  leads: readonly MyLead[],
  filters: LeadFilters,
): MyLead[] {
  const needle = filters.q.trim().toLowerCase();
  const source = filters.source;
  const program = filters.program;

  return leads.filter((lead) => {
    if (source && lead.sourceName !== source) return false;
    if (program && lead.programs !== program) return false;
    if (needle && !(lead.name ?? "").toLowerCase().includes(needle)) return false;
    return true;
  });
}

/**
 * The distinct, non-blank, sorted values of one column of the rep's own rows.
 *
 * ⚠ THE PICKERS ARE BUILT FROM THE ROWS, NEVER FROM A CATALOGUE, and that is
 * what keeps them incapable of offering a filter that finds nothing. Reading
 * `lead_sources` for the source list would offer every source the company has,
 * including ones mapped to somebody else — and a rep choosing one would get an
 * empty list and an obvious question. The same argument makes the program list
 * the programs PRESENT, not a programme catalogue the app does not have.
 *
 * BLANK CONTRIBUTES NO OPTION. "" and null are how the sheet says "we were not
 * told", not a group a rep would ever choose to look at, and offering one would
 * also break the "empty means all" sentinel above.
 */
const distinctSorted = (values: readonly (string | null)[]): string[] =>
  [...new Set(values.filter((value): value is string => (value ?? "").trim() !== ""))].sort(
    (a, b) => a.localeCompare(b),
  );

/** The sources this rep has rows for, for the Source picker. */
export function leadSourceOptions(leads: readonly MyLead[]): string[] {
  return distinctSorted(leads.map((lead) => lead.sourceName));
}

/** The programs this rep has rows for, for the Program picker. */
export function leadProgramOptions(leads: readonly MyLead[]): string[] {
  return distinctSorted(leads.map((lead) => lead.programs));
}

/**
 * The filters as URL parameters, with the empty ones left out.
 *
 * Shared so a pager link, the "Download PDF" link and the printout's "back to
 * the list" link all carry the same thing — and so none of them ever writes
 * `?q=&source=&program=`, which is the same view with a uglier URL and a
 * different cache key. `page` is deliberately NOT in here: a filter change
 * resets to page one, and the printout has no pages at all.
 *
 * ⚠ THIS IS THE ONLY REASON THE PDF HONOURS A FILTER. The printout's query
 * string is built from this function, so a filter added to `LeadFilters` and
 * omitted here would narrow the screen and silently widen the download — which
 * is the failure "filter, then download" exists to rule out. Program is here
 * for that reason, not for tidiness.
 */
export function leadFilterParams(filters: LeadFilters): Record<string, string> {
  const params: Record<string, string> = {};
  const q = filters.q.trim();
  if (q) params.q = q;
  if (filters.source) params.source = filters.source;
  if (filters.program) params.program = filters.program;
  return params;
}

/* ------------------------------------------------------------------ */
/* The admin's view of the snapshot and the mapping                    */
/* ------------------------------------------------------------------ */

export interface LeadSourceRow {
  name: string;
  isActive: boolean;
  firstSeenAt: string;
  /** How many rows in the CURRENT snapshot carry this source. */
  leadCount: number;
  /** Who works it. Empty is the state the screen flags at the top. */
  repIds: string[];
  /** True when every lead of this source is masked in the current snapshot. */
  masked: boolean;
}

export interface LeadSnapshot {
  total: number;
  /** Rows with no source — the admin-only bucket. */
  unassigned: number;
  /** When the current snapshot was uploaded, or null when there is none. */
  uploadedAt: string | null;
}

export interface LeadsAdminModel {
  snapshot: LeadSnapshot;
  sources: LeadSourceRow[];
  /** Active reps, for the mapping picker. */
  reps: { id: string; name: string }[];
}

export type LeadsAdminResult =
  | { ok: true; model: LeadsAdminModel }
  | { ok: false; error: string };

/**
 * Everything the admin screen renders: the current snapshot's shape, the
 * persistent source catalogue with its mapping, and the reps to map to.
 *
 * COUNTED IN THE APP RATHER THAN WITH A GROUPED QUERY, for the reason
 * `listStatusRows()` gives for its own three counts: the volume is one
 * spreadsheet, PostgREST has no `group by`, and an admin needs "how many, and
 * is anything unmapped", not an exact census computed server-side. One read of
 * `(source_name, masked)` over ~480 rows is a few kilobytes.
 *
 * ⚠ THE CONTACT COLUMNS ARE NOT SELECTED. This screen shows counts and
 * mapping; it never shows a lead's phone or email, so it does not ask for them.
 * An admin is entitled to read them — `leads_select` allows it — but a payload
 * that does not contain four hundred and eighty email addresses is a better
 * payload than one that does, and this is the read that would otherwise grow
 * into "while we are here, show the rows too".
 */
export async function getLeadsAdminModel(): Promise<LeadsAdminResult> {
  const supabase = await createClient();

  const [leads, sources, mapping, reps] = await Promise.all([
    supabase.from("leads").select("source_name, masked, uploaded_at"),
    supabase
      .from("lead_sources")
      .select("name, is_active, first_seen_at")
      .order("name"),
    supabase.from("lead_source_reps").select("source_name, rep_id"),
    supabase
      .from("profiles")
      .select("id, name")
      .eq("role", "rep")
      .order("name"),
  ]);

  const failure = leads.error ?? sources.error ?? mapping.error ?? reps.error;
  if (failure) {
    logError("leads:admin", failure);
    return {
      ok: false,
      error: "We could not load the leads just now. Please try again in a moment.",
    };
  }

  const leadRows = leads.data ?? [];

  const counts = new Map<string, number>();
  const maskedCounts = new Map<string, number>();
  let unassigned = 0;
  // The newest uploaded_at across the snapshot. Every row of one upload shares
  // a timestamp, so this is "when was the current snapshot taken" — taken as a
  // max rather than off the first row, because a partially-swapped table would
  // otherwise report the wrong one and say nothing about it.
  let uploadedAt: string | null = null;

  for (const row of leadRows) {
    if (row.source_name) {
      counts.set(row.source_name, (counts.get(row.source_name) ?? 0) + 1);
      if (row.masked) {
        maskedCounts.set(
          row.source_name,
          (maskedCounts.get(row.source_name) ?? 0) + 1,
        );
      }
    } else {
      unassigned += 1;
    }
    if (!uploadedAt || row.uploaded_at > uploadedAt) uploadedAt = row.uploaded_at;
  }

  const repsBySource = new Map<string, string[]>();
  for (const row of mapping.data ?? []) {
    const existing = repsBySource.get(row.source_name);
    if (existing) existing.push(row.rep_id);
    else repsBySource.set(row.source_name, [row.rep_id]);
  }

  return {
    ok: true,
    model: {
      snapshot: { total: leadRows.length, unassigned, uploadedAt },
      sources: (sources.data ?? []).map((source) => {
        const leadCount = counts.get(source.name) ?? 0;
        return {
          name: source.name,
          isActive: source.is_active,
          firstSeenAt: source.first_seen_at,
          leadCount,
          repIds: repsBySource.get(source.name) ?? [],
          // "Masked" means the whole source is hidden, which is the only state
          // the per-source tick can produce. A partial count would mean two
          // uploads' rows are both present, which replace_leads() makes
          // impossible — so `> 0 && === leadCount` is a consistency check as
          // much as a display rule.
          masked: leadCount > 0 && maskedCounts.get(source.name) === leadCount,
        };
      }),
      reps: (reps.data ?? []).map((rep) => ({
        id: rep.id,
        name: rep.name ?? "Unnamed member",
      })),
    },
  };
}

/**
 * The programme spellings the CURRENT leads snapshot uses, sorted.
 *
 * ⚠ IT EXISTS TO DEFEND ONE SPECIFIC SILENT FAILURE, not to populate a picker
 * for its own sake. `lead_program_targets.program` is free text matched to
 * `leads.programs` — itself free text out of Meritto — by `lower(btrim(...))`
 * equality and by nothing else; there is no programmes catalogue in this schema
 * for either side to reference, which 0084's header states plainly along with
 * the consequence: a target typed "B.Tech." against an export saying "B.Tech"
 * matches no lead and reports zero achievement for ever, with nothing wrong on
 * the face of it. Manage Targets offers these spellings under its programme
 * input and flags an uploaded one that appears in none of them, which is the
 * cheapest defence available — the admin picks instead of typing, and the two
 * sides agree by construction.
 *
 * ⚠ READ HERE RATHER THAN IN `lead-targets.ts`, AND THAT PLACEMENT IS
 * DELIBERATE. That module opens by stating that it NEVER SEES A LEAD, which is
 * what makes "a team lead may read the target report" safe to reason about —
 * there is no lead name, email or mobile anywhere in its shapes to withhold or
 * forget to withhold. A select against `public.leads` there would retire that
 * property for one list of strings. This file already reads leads.
 *
 * ADMIN-ONLY BY RLS AND BY NOTHING HERE. `leads_select` (0078 §4) is a bare
 * `public.is_admin()`, so a team lead or a rep calling this gets an empty list
 * rather than an error — correct, since Manage Targets is an admin screen three
 * times over and nobody else can reach the control this feeds.
 *
 * ONE TEXT COLUMN over one spreadsheet's worth of rows, distinct-ed in
 * TypeScript because PostgREST has no `distinct` — the same bargain
 * `getLeadsAdminModel()` strikes two functions up and for the same reason.
 * Returns an empty list on failure: the suggestions quietly thin out, which is
 * the right failure for a convenience that is never the only way to type a
 * programme name.
 */
export async function listLeadProgramNames(): Promise<string[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("leads").select("programs");

  if (error) {
    logError("leads:program-names", error);
    return [];
  }

  return distinctSorted((data ?? []).map((row) => row.programs));
}
