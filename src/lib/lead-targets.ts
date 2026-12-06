import "server-only";

import { createClient } from "@/lib/supabase/server";
import { logError } from "@/lib/errors";
import type { TargetProgramTotal } from "@/lib/validation/lead-target";

/**
 * The staff Target-vs-Achievement read: per rep, per programme, the annual
 * commitment beside what the current leads snapshot has produced.
 *
 * ⚠ THIS FILE NEVER SEES A LEAD. `lead_target_achievement()` (migration 0084)
 * returns nine columns — three identifiers, a programme name and five
 * integers — and there is no lead name, email or mobile anywhere in the shape
 * to withhold, mask, or forget to withhold. That is the same property that lets
 * a team lead read `/leads/report`, established for the same reason and worth
 * stating for the same reason: it is the difference between a screen that
 * chooses not to show something and a screen that was never sent it.
 *
 * SCOPING IS THE RPC's, AND NOTHING HERE RE-FILTERS. That function is SECURITY
 * DEFINER with `public.supervises(pr.id)` in its `reps` CTE as its only
 * boundary — an admin matches every rep, a team lead the reps whose
 * `team_lead_id` is them, and a rep is refused outright by the staff gate. So
 * this module does not know or care which role is reading, and the page's own
 * `requireStaff()` decides who may be on the screen rather than which rows they
 * get. The same division `/activity` and `/leads/report` both state.
 *
 * THE SHAPING IS PURE AND IS TESTED AS SUCH. `buildTargetAchievementModel()`
 * takes rows and returns groups with no database anywhere near it, which is
 * what lets `tests/unit/lead-target-model.test.ts` pin the grouping, the
 * subtotals, the percentage arithmetic and the two unmatched-programme signals.
 * `getLeadTargetAchievement()` is the thin read around it.
 *
 * ⚠ THE WRITE IS NOT HERE. `saveLeadProgramTargets()` lives in
 * `lead-target-actions.ts` because it is a `"use server"` module, and such a
 * module may export async functions AND NOTHING ELSE — every runtime export
 * becomes a server-function reference, so an interface and a pure helper
 * exported beside an action is the bug `admin-form-state.ts` has warned about
 * since Phase 4 and `use-server-exports.test.ts` now fails on. Reads and the
 * pure shaping here, writes there: the same split `leads.ts`/`leads-report.ts`
 * and `lead-actions.ts` already have.
 */

/** One row of `lead_target_achievement()`, exactly as the RPC returns it. */
export interface LeadTargetAchievementRow {
  rep_id: string;
  rep_name: string | null;
  campus_id: string | null;
  program: string;
  form_target: number;
  admission_target: number;
  /**
   * The two achievement counts, and they are NOT a payment figure.
   *
   * `form_achieved` counts `leads.form_initiated ilike 'Yes'` and
   * `admission_achieved` counts `leads.admission_status ilike 'Admitted'`.
   * Neither predicate mentions `payment_status`, and migration 0084 §6e asserts
   * in SQL that nobody has pointed either at it — which is the tempting fix the
   * day both read zero, because that column is the one of the three that
   * currently has data.
   *
   * ⚠ BOTH READ 0 UNTIL THE CLIENT'S EXPORT CARRIES THOSE COLUMNS FILLED, and
   * that is the expected state rather than a bug. A zero means "the upload did
   * not carry that value", which is a true answer about the snapshot.
   */
  form_achieved: number;
  admission_achieved: number;
  /**
   * How many of this rep's leads are under this programme at all.
   *
   * ⚠ THE COLUMN THAT MAKES THE TWO SIGNALS BELOW POSSIBLE. Without it a
   * programme with fifty leads that have not converted and a programme whose
   * name matches no lead both arrive as `form_achieved = 0`, and the second —
   * a target misspelled against a free-text `leads.programs`, which this schema
   * has no foreign key to prevent — would read as an ordinary unmet target for
   * ever. It is a count, so it adds nothing to what this screen is allowed to
   * see.
   */
  leads_total: number;
}

/**
 * ⚠ ONE TOTALS SHAPE, THREE PLACES THAT MUST AGREE. A programme row, a rep's
 * own line and the whole report's bottom line all carry exactly these figures,
 * so they are one interface rather than three near-copies — the same argument
 * `/leads/report`'s `NUMERIC_COLUMNS` makes about its four render sites, and the
 * same failure it prevents: a column of admission figures under a Forms
 * heading, on a PDF a client reads and nobody re-checks.
 *
 * SIX OF THESE SEVEN ARE THE CLIENT'S FIGURES — the four counts and the two
 * percentages. `leadsTotal` is the seventh and is carried as CONTEXT rather than
 * as a reported total: it exists to drive the two flags on a programme row (see
 * `LeadTargetProgramRow`) and to let the UI say "50 leads, none converted"
 * rather than leaving a zero to speak for itself.
 */
export interface LeadTargetTotals {
  formTarget: number;
  formAchieved: number;
  /** Null when there is no target to measure against — see `percentOf()`. */
  formPct: number | null;
  admissionTarget: number;
  admissionAchieved: number;
  admissionPct: number | null;
  leadsTotal: number;
}

export interface LeadTargetProgramRow extends LeadTargetTotals {
  program: string;
  /**
   * A target is set and this rep has NO leads under that programme at all.
   *
   * ⚠ THIS IS THE MISSPELLING SIGNAL, and it is the only one this feature has.
   * `lead_program_targets.program` is free text matched to `leads.programs` —
   * itself free text out of Meritto — by `lower(btrim(...))` equality, and there
   * is no programmes catalogue in the schema for either side to reference. So a
   * target typed "B.Tech." against an export saying "B.Tech" matches nothing and
   * reports zero achievement for ever, with nothing wrong on the face of it.
   * `leadsTotal === 0` beside a non-zero target is what makes that visible.
   *
   * It is not PROOF of a typo — a programme genuinely nobody has enquired about
   * looks identical — which is why the flag is named for what it observes rather
   * than for what it suspects.
   */
  targetWithoutLeads: boolean;
  /**
   * Leads are arriving under a programme nobody set a target for.
   *
   * The other half of the same signal: either the admin has not set this
   * programme's target yet, or they set it under a different spelling and THIS
   * is the spelling the export uses. Both are worth a second look; neither is
   * an error.
   */
  leadsWithoutTarget: boolean;
}

export interface LeadTargetRep extends LeadTargetTotals {
  repId: string;
  repName: string;
  campusId: string | null;
  programs: LeadTargetProgramRow[];
}

export interface LeadTargetModel extends LeadTargetTotals {
  reps: LeadTargetRep[];
}

export type LeadTargetResult =
  | { ok: true; model: LeadTargetModel }
  | { ok: false; error: string };

/**
 * Achieved against target, as a whole percentage — or null when there is
 * nothing to measure against.
 *
 * ⚠ NULL IS NOT ZERO, AND THE SCREEN RENDERS IT AS A DASH. A target of zero
 * means "nobody committed to this programme"; dividing by it is undefined, and
 * printing 0% would say "this rep delivered none of what they promised" about a
 * promise nobody made. `Infinity` or `NaN` reaching a `toLocaleString()` is the
 * other way this goes wrong, and it renders as "∞" or "NaN" on a client's PDF.
 *
 * ⚠ OVER 100 PASSES THROUGH UNCHANGED. A rep who beat their target is the
 * single most interesting row in the report and clamping it to 100 would delete
 * exactly that information. The UI may colour it; it must not cap it.
 *
 * `Math.round`, so 10/15 is 67% and 2/7 is 29%. Rounded rather than truncated
 * because these are read as "roughly how far along", and 66.67 presented as 66
 * understates every row in the table by up to a point.
 *
 * ⚠ BOTH SIDES ARE GUARDED, NOT JUST THE DENOMINATOR, and the first draft of
 * this function only guarded the denominator — so `percentOf(NaN, 5)` returned
 * NaN and the "never Infinity or NaN" promise two paragraphs up was false. The
 * numerator arrives from Postgres as an integer and should never be either, but
 * this is arithmetic on numbers from another process: the whole point of the
 * guard is to hold when that assumption does not, and a NaN rendered on a
 * client's report is worse than a dash. The test that asserts the promise is
 * what found it.
 */
export function percentOf(achieved: number, target: number): number | null {
  if (!Number.isFinite(achieved)) return null;
  if (!Number.isFinite(target) || target <= 0) return null;
  return Math.round((achieved / target) * 100);
}

/** A zeroed accumulator. One function, so the three levels cannot drift. */
const emptyTotals = (): LeadTargetTotals => ({
  formTarget: 0,
  formAchieved: 0,
  formPct: null,
  admissionTarget: 0,
  admissionAchieved: 0,
  admissionPct: null,
  leadsTotal: 0,
});

const addInto = (
  totals: LeadTargetTotals,
  row: {
    formTarget: number;
    formAchieved: number;
    admissionTarget: number;
    admissionAchieved: number;
    leadsTotal: number;
  },
): void => {
  totals.formTarget += row.formTarget;
  totals.formAchieved += row.formAchieved;
  totals.admissionTarget += row.admissionTarget;
  totals.admissionAchieved += row.admissionAchieved;
  totals.leadsTotal += row.leadsTotal;
};

/**
 * ⚠ A PERCENTAGE IS COMPUTED FROM THE SUMMED COUNTS, NEVER AVERAGED FROM THE
 * ROW PERCENTAGES, and this is the one piece of arithmetic in the file that is
 * easy to get wrong and hard to notice.
 *
 * A rep with two programmes — 1 of 1 forms, and 1 of 99 — has delivered 2 of
 * 100, which is 2%. The mean of their two row percentages is 51%, and 51% is
 * not a fact about anything: it weights a one-form programme equally with a
 * ninety-nine-form one. The same error at the report level would tell the client
 * their team is halfway to target when it has barely started.
 *
 * So every level re-divides its own summed numerator by its own summed
 * denominator. `percentOf` is called on the TOTALS, after the summing, and
 * never on a list of percentages.
 */
const sealTotals = (totals: LeadTargetTotals): LeadTargetTotals => {
  totals.formPct = percentOf(totals.formAchieved, totals.formTarget);
  totals.admissionPct = percentOf(
    totals.admissionAchieved,
    totals.admissionTarget,
  );
  return totals;
};

/**
 * Rows into per-rep groups, with a programme line each, a rep subtotal and an
 * overall total.
 *
 * ⚠ GROUPED IN ORDER OF ARRIVAL, NOT RE-SORTED. `lead_target_achievement()`
 * already orders by rep name then programme, and re-sorting here would mean the
 * screen and the RPC each holding an opinion about order — so the day somebody
 * changes one, the other silently disagrees and nobody can tell which is right.
 * A `Map` preserves insertion order, which is exactly the RPC's order, so this
 * function is a regrouping and never a reordering. `shapeLeadsReport()` makes
 * the identical argument.
 *
 * A NULL `rep_name` becomes "Unnamed member", the same fallback
 * `listTeamMembers()` and `shapeLeadsReport()` both use. It means a profile row
 * with no name, not a missing rep — the RPC joins `reps` on `r.id`, so a row
 * exists for every `rep_id` here.
 *
 * ⚠ THE COUNTS ARE ADDITIVE OVER A DISJOINT PARTITION, which is what makes
 * summing them legitimate: the RPC's rows are one per (rep, normalised
 * programme) key, so no programme is counted into two rows of one rep.
 *
 * ⚠ WHAT IS *NOT* DISJOINT IS THE SET OF REPS, and this is the number to know
 * before quoting a company total. Achievement is counted through
 * `lead_source_reps`, which is many-to-many, so a source worked by two reps
 * credits BOTH — the honest answer, since both reps worked it, but it means the
 * report's overall `formAchieved` can exceed the number of leads in the
 * snapshot. `leads_report()` has had the same property since migration 0079.
 * The targets side has no such fan-out: a target belongs to exactly one rep.
 */
export function buildTargetAchievementModel(
  rows: readonly LeadTargetAchievementRow[],
): LeadTargetModel {
  const byRep = new Map<string, LeadTargetRep>();

  for (const row of rows) {
    const programRow: LeadTargetProgramRow = {
      program: row.program,
      formTarget: row.form_target,
      formAchieved: row.form_achieved,
      formPct: percentOf(row.form_achieved, row.form_target),
      admissionTarget: row.admission_target,
      admissionAchieved: row.admission_achieved,
      admissionPct: percentOf(row.admission_achieved, row.admission_target),
      leadsTotal: row.leads_total,
      // Both read the TARGET pair together: a programme with a form target and
      // no admission target is still a targeted programme.
      targetWithoutLeads:
        row.leads_total === 0 &&
        (row.form_target > 0 || row.admission_target > 0),
      leadsWithoutTarget:
        row.leads_total > 0 &&
        row.form_target === 0 &&
        row.admission_target === 0,
    };

    const existing = byRep.get(row.rep_id);
    if (existing) {
      existing.programs.push(programRow);
      addInto(existing, programRow);
      continue;
    }

    const rep: LeadTargetRep = {
      repId: row.rep_id,
      repName: row.rep_name?.trim() || "Unnamed member",
      campusId: row.campus_id,
      programs: [programRow],
      ...emptyTotals(),
    };
    addInto(rep, programRow);
    byRep.set(row.rep_id, rep);
  }

  const reps = [...byRep.values()];
  for (const rep of reps) sealTotals(rep);

  const overall = emptyTotals();
  for (const rep of reps) addInto(overall, rep);
  sealTotals(overall);

  return { reps, ...overall };
}

/** The filters the report understands, resolved before they reach the RPC. */
export interface LeadTargetFilters {
  admissionYear: number;
  campus?: string | null;
  teamLead?: string | null;
  rep?: string | null;
  program?: string | null;
}

/**
 * One year's targets and achievement, for whoever is reading.
 *
 * ⚠ EVERY OPTIONAL FILTER IS NORMALISED TO NULL HERE, because the RPC's
 * defaults only apply to an ARGUMENT THAT IS ABSENT — PostgREST sends every key
 * in the object, so an empty string would arrive as `p_campus = ''` and fail to
 * cast to uuid with a 22P02 the reader cannot interpret. `|| null` is what turns
 * "the filter is cleared" into "the filter is not set".
 */
export async function getLeadTargetAchievement(
  filters: LeadTargetFilters,
): Promise<LeadTargetResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("lead_target_achievement", {
    p_admission_year: filters.admissionYear,
    p_campus: filters.campus || null,
    p_team_lead: filters.teamLead || null,
    p_rep: filters.rep || null,
    p_program: filters.program || null,
  });

  if (error) {
    logError("lead-targets:achievement", error);
    return {
      ok: false,
      error:
        "We could not load the target report just now. Please try again in a moment.",
    };
  }

  return {
    ok: true,
    model: buildTargetAchievementModel(
      (data ?? []) as LeadTargetAchievementRow[],
    ),
  };
}

/**
 * The admission years there are targets for, newest first — the year picker's
 * options.
 *
 * ⚠ READ FROM THE TARGETS TABLE AND FROM NOWHERE ELSE, because there is nowhere
 * else: no lead carries an intake year (`public.leads` has nineteen text columns
 * and none of them is one), so the only years this report can be asked about are
 * the years somebody has set a target for. That also makes the picker incapable
 * of offering a year with no rows behind it — the same property
 * `leadProgramOptions()` gives the rep's programme filter, and for the same
 * reason.
 *
 * Scoped by `lead_program_targets_select` — `supervises(rep_id)` — so a team
 * lead is offered the years their own reps have targets for. The report's
 * `reps` CTE narrows identically, so the picker and the table cannot disagree
 * about which years exist.
 *
 * NEWEST FIRST, and DISTINCT in TypeScript rather than in SQL: PostgREST has no
 * `distinct`, and a `Set` over one integer column of a table this size is not
 * work worth an RPC. Returns an empty list on failure, which renders as a
 * picker with nothing in it rather than taking the page down.
 */
export async function listTargetAdmissionYears(): Promise<number[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("lead_program_targets")
    .select("admission_year")
    .order("admission_year", { ascending: false });

  if (error) {
    logError("lead-targets:years", error);
    return [];
  }

  const years = (data ?? []) as { admission_year: number }[];
  return [...new Set(years.map((row) => row.admission_year))].sort(
    (a, b) => b - a,
  );
}

/**
 * The programmes there are targets for, for the programme filter.
 *
 * ⚠ THE TARGETS' SPELLINGS, NOT THE LEADS'. The filter's value is passed
 * straight to `p_program`, which the RPC folds with `lower(btrim(...))` on both
 * sides — so a target spelled "B.Tech" finds leads spelled "B.TECH" and the
 * option list needs only one of the two. Offering the union of both tables'
 * spellings would put "B.Tech" and "B.TECH" in the picker as two entries that
 * select the same rows.
 *
 * De-duplicated case-insensitively for that reason, keeping the first spelling
 * seen in `order by program` — which is a stable choice, so the picker's labels
 * do not shuffle between two reads.
 */
export async function listTargetPrograms(
  admissionYear?: number,
): Promise<string[]> {
  const supabase = await createClient();
  let query = supabase
    .from("lead_program_targets")
    .select("program")
    .order("program");
  if (admissionYear !== undefined) {
    query = query.eq("admission_year", admissionYear);
  }

  const { data, error } = await query;
  if (error) {
    logError("lead-targets:programs", error);
    return [];
  }

  const seen = new Set<string>();
  const programs: string[] = [];
  for (const row of (data ?? []) as { program: string }[]) {
    const label = row.program.trim();
    const key = label.toLowerCase();
    if (label === "" || seen.has(key)) continue;
    seen.add(key);
    programs.push(label);
  }
  return programs;
}

/**
 * One rep's programme targets for one admission year, sorted by programme.
 *
 * ⚠ THE EDITABLE TABLE'S READ, AND IT IS A PLAIN SELECT RATHER THAN THE REPORT
 * RPC. `lead_target_achievement()` returns the UNION of targeted programmes and
 * programmes with leads (0084 §5), which is exactly right for a report and
 * exactly wrong for an editor: a programme that appears only because leads
 * arrived under it has no stored row, so putting it in the table would offer
 * the admin a figure to edit that nobody has set, and saving the table would
 * then CREATE rows for programmes nobody committed to. This read answers the
 * narrower question the editor asks — "what is stored for this rep and year" —
 * and an absent row stays absent until an admin types one.
 *
 * ⚠ IT RETURNS `TargetProgramTotal`, THE PARSER'S OWN SHAPE, and that reuse is
 * load-bearing rather than a saved interface. `toTargetRows()` turns exactly
 * this shape into the rows `save_lead_program_targets()` reads, so the table's
 * stored rows and the spreadsheet's consolidated totals go through ONE
 * conversion on their way back to the database — which is what lets the manual
 * editor and the upload share a single save path and a single rep/year gate.
 * snake_case for the same reason it carries those names in the parser: these
 * keys are the JSON contract with that function.
 *
 * SCOPED BY `lead_program_targets_select` — `supervises(rep_id)` — and NOT
 * re-filtered here. The screen is admin-gated by `proxy.ts`, `requireAdmin()`
 * and the policy, so this adds no fourth opinion about who may read it; it is
 * the same division of labour `getLeadTargetAchievement()` states above.
 *
 * ORDERED BY PROGRAMME IN SQL, unlike `buildTargetAchievementModel()`, which
 * deliberately preserves its RPC's order. There is no upstream order to
 * preserve here — a plain select has whatever order the heap gives it — so the
 * table would otherwise shuffle between two reads of the same rep.
 *
 * Returns an empty list on failure, with the error logged: that renders as "no
 * targets stored yet", and because every save is an UPSERT an admin who re-types
 * a figure into an empty-looking table overwrites rather than duplicates. The
 * same bargain `listTargetAdmissionYears()` and `listTargetPrograms()` strike.
 */
export async function getRepProgramTargets(
  repId: string,
  admissionYear: number,
): Promise<TargetProgramTotal[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("lead_program_targets")
    .select("program, form_target, admission_target")
    .eq("rep_id", repId)
    .eq("admission_year", admissionYear)
    .order("program");

  if (error) {
    logError("lead-targets:rep-programs", error);
    return [];
  }

  return (data ?? []) as TargetProgramTotal[];
}

/**
 * When the current leads snapshot was uploaded, or null if nothing has been.
 *
 * ⚠ THE ONE READ ON THIS SCREEN THAT IS ABOUT LEADS, AND IT IS A SCALAR. Every
 * achieved figure on the Target-vs-Achievement report is a count over the
 * CURRENT snapshot, so a report read in March against February's upload is a
 * report about February — and without this line a stale snapshot and a bad
 * month look exactly alike. That is the whole of what it is for.
 *
 * ⚠ IT DOES NOT RETIRE THIS FILE'S "NEVER SEES A LEAD" PROPERTY, and the
 * distinction is worth being precise about rather than waving at. That property
 * is about SHAPES: there is no lead name, email or mobile in anything this
 * module returns, so there is nothing here to withhold or forget to withhold.
 * `last_lead_upload_at()` (migration 0085) returns one `timestamptz`, takes no
 * parameters, and has no column to select and no filter to push into it. A team
 * lead can already read the per-source lead COUNTS that upload produced through
 * `leads_report()`, so the timestamp tells them nothing about anybody that the
 * screen they are standing on does not.
 *
 * ⚠ AND IT IS AN RPC RATHER THAN `select max(uploaded_at) from leads`, which is
 * the version that would work in testing and fail in production. `leads_select`
 * (0078 §4) is a bare `public.is_admin()` and 0078 §7d forbids it ever growing
 * an `or supervises(...)`, so a TEAM LEAD — half this screen's audience —
 * matches no row in that table and a direct select hands them NULL. NULL
 * renders as an em dash, which reads as "nothing has ever been uploaded": the
 * one answer that is both wrong and reassuring. 0085's header makes the same
 * argument from the SQL side at more length.
 *
 * NULL IS A REAL ANSWER and is returned as one. `max()` over an empty table is
 * NULL — a true statement about a fresh project — so a failed call and an empty
 * table deliberately produce the same thing here: the line reads "—" and the
 * rest of the report is unaffected. It is a context line, not a figure, and no
 * number on the screen depends on it.
 */
export async function getLastLeadUpload(): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("last_lead_upload_at");

  if (error) {
    logError("lead-targets:last-upload", error);
    return null;
  }

  return (data as string | null) ?? null;
}
