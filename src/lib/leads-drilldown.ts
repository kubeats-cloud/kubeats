import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/errors";
import { LEAD_DRILL_FIELDS, type LeadDrillField } from "@/lib/leads-report-v2";

/**
 * The drill-down behind one clicked figure on the leads report.
 *
 * ⚠ NO `server-only`, AND IT CANNOT HAVE ONE. The panel fetches from the
 * BROWSER, exactly as `FieldActivityPanel` does, and that is safe for the same
 * reason the screen is: `lead_rows()` (migration 0099 §6) raises for a rep and
 * for a rep the caller does not supervise, masks email and mobile in SQL, and
 * the browser client carries the ANON key so nothing is elevated on this path.
 *
 * This file holds the SCOPE — what was clicked — and, from pass 3, the read.
 * The scope type lives here rather than in `leads-report-v2.ts` because it is
 * the contract between the table and the panel, and both import it.
 */

/**
 * What a clicked figure asks for.
 *
 * ⚠ THE RAW VALUE AND THE NULL FLAG ARE SEPARATE FIELDS, NEVER ONE NULLABLE
 * STRING, and that is the whole reason this type is shaped the way it is. A
 * dynamic column keyed `(not set)` must open on `p_value_null` rather than by
 * sending the sentinel as a value — the sentinel is a LABEL, and a counsellor
 * status literally spelled "(not set)" would be the only thing it matched.
 * Collapsing the two into "null means the blanks" would work right up until
 * somebody passes a null value for a different reason, at which point the panel
 * silently lists the blank column's rows under another column's heading.
 *
 * ⚠ `expected` IS THE FIGURE THAT WAS CLICKED AND IT IS CHECKED. A drill-down
 * that disagrees with its own number is worse than none: a client sees two
 * plausible figures and nothing says which is wrong. So the clicked figure
 * travels and the panel SAYS SO when `total_count` does not match it, rather
 * than quietly rendering a different list. `FieldDetailScope.expected` is the
 * same mechanism and its panel's header makes the same argument.
 */
export interface LeadDrillScope {
  /** The heading the panel prints. Built where the click happens. */
  title: string;
  /**
   * The clicked rep, or null for a figure that spans reps.
   *
   * ⚠ NULL IS MEANINGFUL AND IS NOT "NO REP FILTER". `lead_rows()` reads it as
   * "every rep the caller supervises", which is exactly the set the grand total
   * was summed over — see 0099 §6's scope CTE. Defaulting it to anything would
   * turn a grand-total drill-down into a different question.
   */
  rep: string | null;
  /** The clicked source, or null for every source of that rep. */
  source: string | null;
  /**
   * Which BUCKET was clicked, or null for a whole-row Total.
   *
   * A bucket name rather than a column and a value — see `LeadDrillField` for
   * why the predicate lives in SQL beside the count that uses it.
   */
  field: LeadDrillField | null;
  /** A dynamic column's RAW value, for `p_value`. Null for the blank column. */
  value: string | null;
  /** The blank column, which opens on the predicate rather than the label. */
  valueNull: boolean;
  /** The figure on screen. The panel checks `total_count` against it. */
  expected: number;
}

/* ------------------------------------------------------------------ */
/* The rows                                                            */
/* ------------------------------------------------------------------ */

/**
 * One row of `lead_rows()`, exactly as the RPC returns it.
 *
 * ⚠ `email` AND `mobile` ARRIVE ALREADY MASKED AND MUST NEVER BE RE-DERIVED.
 * Migration 0099 §6 nulls them when the row was masked for this upload OR the
 * caller is not an admin — CLAUDE.md's rule is that a supervisor sees figures
 * and never a phone number, and a drill-down handing a team lead 480 mobile
 * numbers would reverse it in passing. There is nothing in this payload to
 * un-mask: the value is not here. The UI's job is to say WHY a field is empty,
 * which is what `masked` is for.
 *
 * `total_count` is the size of the whole matched set and is the same on every
 * row — a window function over the match, so one page tells the panel how big
 * the set it is a page of is. See `LeadDrillPage`.
 */
export interface LeadDrillRow {
  id: string;
  name: string | null;
  email: string | null;
  mobile: string | null;
  city: string | null;
  state: string | null;
  source_name: string;
  programs: string | null;
  payment_status: string | null;
  verification_status: string | null;
  form_initiated: string | null;
  counsellor_status: string | null;
  counsellor_name: string | null;
  registration_date: string | null;
  application_id: string | null;
  admission_status: string | null;
  /** Migration 0108. Null unless the uploaded file carried the column. */
  daat_attendance: string | null;
  kuat_attendance: string | null;
  masked: boolean;
  /** `bigint` over the wire — PostgREST sends it as a number or a string. */
  total_count: number | string;
}

/** One page of the drill-down, with the size of the set it came from. */
export interface LeadDrillPage {
  rows: LeadDrillRow[];
  /**
   * How many rows the whole scope matches.
   *
   * ⚠ READ OFF THE FIRST ROW, AND ZERO WHEN THERE ARE NO ROWS. `count(*) over
   * ()` produces no row to carry the count when nothing matched, which is the
   * one case the window function cannot answer — and the honest answer there
   * is 0 rather than "unknown".
   */
  total: number;
}

/** How many rows one page of the panel asks for. */
export const LEAD_DRILL_PAGE = 25;

/**
 * ⚠ SERVER PAGINATION, AND THIS IS THE ONE DRILL-DOWN IN THE APP THAT NEEDS IT.
 *
 * `FieldActivityPanel` pages IN MEMORY with `auditWindow()`, and says so: one
 * clicked cell there is a few hundred visits, and paging them again over the
 * network would be a round trip to show data the browser already holds. A cell
 * here is a (rep, source, counsellor status) intersection of an 80,000-row
 * snapshot, and the client's largest single source carries five figures on its
 * own — so the same shape would fetch 10,000+ rows into a browser to render 25
 * of them, and PostgREST would silently cut it at 1,000 anyway.
 *
 * So `p_limit` / `p_offset` go to the RPC and `total_count` comes back. Copying
 * the field-activity panel's `auditWindow` here is the mistake to avoid; it is
 * the right answer to a different size of problem.
 */
export type LeadDrillResult =
  | { ok: true; page: LeadDrillPage }
  | { ok: false; error: string };

const DRILL_FAILED =
  "We could not load those leads just now. Please try again in a moment.";

/**
 * The RPC arguments for one scope, built in ONE place.
 *
 * ⚠ THE PANEL AND THE DOWNLOAD BOTH GO THROUGH THIS, which is what stops the
 * file disagreeing with the screen it was downloaded from. The export route
 * rebuilds a scope from its query string and hands it here, so the only way the
 * two could differ is a different scope — never a different predicate.
 *
 * ⚠ AND THE REPORT's FILTERS RIDE ALONG. A panel opened while a filter is
 * applied must list the rows that filter COUNTED; without them it would show
 * every lead of the source under a narrowed figure, and the panel would print
 * its own disagreement — better than silence, and still wrong.
 */
export function leadDrillArgs(
  scope: LeadDrillScope,
  filters: Record<string, unknown>,
  page: { limit: number; offset: number; q?: string },
): Record<string, unknown> {
  return {
    ...filters,
    p_rep: scope.rep,
    p_source: scope.source,
    p_field: scope.field,
    // Both halves travel. See `LeadDrillScope` for why they are two fields.
    p_value: scope.value,
    p_value_null: scope.valueNull,
    p_q: page.q?.trim() || null,
    p_limit: page.limit,
    p_offset: page.offset,
  };
}

/** One page of leads behind a clicked figure. */
export async function getLeadRows(
  supabase: SupabaseClient,
  scope: LeadDrillScope,
  filters: Record<string, unknown>,
  page: { limit: number; offset: number; q?: string },
): Promise<LeadDrillResult> {
  const { data, error } = await supabase.rpc(
    "lead_rows",
    leadDrillArgs(scope, filters, page),
  );

  if (error) {
    logError("leads:drilldown", error);
    return { ok: false, error: DRILL_FAILED };
  }

  const rows = (data ?? []) as LeadDrillRow[];
  return {
    ok: true,
    page: { rows, total: Number(rows[0]?.total_count ?? 0) || 0 },
  };
}

/**
 * Every row of one scope, for the download.
 *
 * ⚠ IT PAGES RATHER THAN ASKING FOR EVERYTHING, because `lead_rows()` CLAMPS
 * `p_limit` at 200 — a forged page size is a memory request wearing a page
 * size, and 0099 §6 refuses to honour one. So the only way to a whole scope is
 * repeated windows, which is also what keeps a 10,000-row cell from being one
 * enormous response.
 *
 * ⚠ AND IT STOPS AT `LEAD_DRILL_EXPORT_CAP` RATHER THAN RUNNING FOREVER. A
 * grand-total download on the client's snapshot is 80,000 rows; at 200 a page
 * that is 400 sequential requests, which is a request this route should refuse
 * rather than attempt. The cap is REPORTED to the caller — `truncated` — so the
 * route can say so in the sheet rather than handing back a short file that
 * looks complete. A download that silently stops is the worst of the three
 * possible behaviours.
 *
 * SEQUENTIAL, NOT PARALLEL, and the RPC's `order by name nulls last, id` is a
 * TOTAL order over the matched set — so consecutive windows cannot overlap or
 * skip a row. An unordered paged read is the classic way to assemble a list
 * with duplicates in it and holes where rows used to be.
 */
export const LEAD_DRILL_EXPORT_PAGE = 200;
export const LEAD_DRILL_EXPORT_CAP = 20_000;

export async function getAllLeadRows(
  supabase: SupabaseClient,
  scope: LeadDrillScope,
  filters: Record<string, unknown>,
  q?: string,
): Promise<
  | { ok: true; rows: LeadDrillRow[]; total: number; truncated: boolean }
  | { ok: false; error: string }
> {
  const rows: LeadDrillRow[] = [];
  let total = 0;

  for (
    let offset = 0;
    offset < LEAD_DRILL_EXPORT_CAP;
    offset += LEAD_DRILL_EXPORT_PAGE
  ) {
    const result = await getLeadRows(supabase, scope, filters, {
      limit: LEAD_DRILL_EXPORT_PAGE,
      offset,
      q,
    });
    if (!result.ok) return result;

    rows.push(...result.page.rows);
    if (offset === 0) total = result.page.total;

    // A short page is the end of the set; an empty one ends it too and is the
    // ordinary case when the total is an exact multiple of the page size.
    if (result.page.rows.length < LEAD_DRILL_EXPORT_PAGE) {
      return { ok: true, rows, total, truncated: false };
    }
  }

  logError(
    "leads:drilldown",
    new Error(
      `lead_rows() reached the ${LEAD_DRILL_EXPORT_CAP}-row export cap for one scope; the download is truncated.`,
    ),
  );
  return { ok: true, rows, total, truncated: true };
}

/* ------------------------------------------------------------------ */
/* The download's URL                                                  */
/* ------------------------------------------------------------------ */

/**
 * Where the panel's Download Excel points.
 *
 * ⚠ THE WHOLE CLICKED SCOPE, NOT THE SEARCH RESULT. The search box narrows what
 * is on screen; the download is the number that was CLICKED, because that
 * number is what the reader is taking away. A download that silently followed
 * the search would be a different figure under the same name — the same rule,
 * and the same wording, `fieldDetailExportHref()` states.
 *
 * ⚠ AND THE REPORT's FILTERS GO WITH IT. `filterParams` is the same
 * `[key, value][]` list the screen's own URL is built from, so a filtered
 * download and a filtered screen cannot diverge — there is one builder.
 */
export function leadDrillExportHref(
  scope: LeadDrillScope,
  filterParams: readonly (readonly [string, string])[] = [],
): string {
  const params = new URLSearchParams();
  if (scope.rep) params.set("rep", scope.rep);
  if (scope.source) params.set("source", scope.source);
  if (scope.field) params.set("field", scope.field);
  if (scope.value !== null) params.set("value", scope.value);
  // Only when true: an absent flag and `false` mean the same thing, and the
  // shorter URL is the one a person can read.
  if (scope.valueNull) params.set("valueNull", "1");
  for (const [key, value] of filterParams) params.append(key, value);
  return `/api/export/leads-detail?${params.toString()}`;
}

/**
 * A scope rebuilt from a query string, or null when it is not one we serve.
 *
 * ⚠ THE FIELD IS VALIDATED HERE AND AGAIN IN SQL. 0099 §6 raises on a bucket
 * name it does not know rather than falling through to the unfiltered set, so
 * this is not the only defence — but a 400 naming the bad field is a better
 * answer than a 422 carrying a Postgres error, and it keeps a forged URL from
 * reaching the database at all.
 *
 * `expected` is 0 because a download has no clicked figure to check itself
 * against; the sheet prints the row count it actually wrote.
 */
export function leadDrillScopeFrom(
  params: URLSearchParams,
): LeadDrillScope | null {
  const field = params.get("field");
  if (field !== null && !(LEAD_DRILL_FIELDS as readonly string[]).includes(field)) {
    return null;
  }
  return {
    title: "",
    rep: params.get("rep") || null,
    source: params.get("source") || null,
    field: (field as LeadDrillField | null) ?? null,
    value: params.get("value"),
    valueNull: params.get("valueNull") === "1",
    expected: 0,
  };
}
