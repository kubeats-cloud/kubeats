import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { logError } from '@/lib/errors';
import { areasFor } from '@/lib/place-cache';
import { cellFor } from '@/lib/places';
import {
  isInstituteActivitySortKey,
  isStatusActivitySortKey,
  type ActivityOpenClosed,
  type InstituteActivityRow,
  type InstituteActivitySortKey,
  type InstituteStatusActivityRow,
  type StatusActivityVisit,
  type StatusColumn,
} from '@/lib/institute-activity-counts';
import { normaliseInstituteSearch } from '@/lib/institute-search';
import { pipelineRangeSchema, rangeIsActive, type PipelineRange, type SortDirection } from '@/lib/validation/pipeline-report';
import type { ActivityType } from '@/lib/validation/weekly';

export interface InstituteActivitySort { key: InstituteActivitySortKey; dir: SortDirection }
export const DEFAULT_INSTITUTE_ACTIVITY_SORT: InstituteActivitySort = {key: 'institute', dir: 'asc'};
export interface InstituteActivityTotals {
  byActivity: Record<ActivityType, ActivityOpenClosed>;
  totalActivities: number;
  meetingsCompleted: number;
  followUpsOwned: number;
  followUpsPending: number;
  totalVisits: number;
}
export interface InstituteActivityModel {
  rows: InstituteActivityRow[];
  range: PipelineRange;
  rangeActive: boolean;
  /**
   * The search the rows were narrowed by, normalised exactly as the RPC
   * normalises it — trimmed, and '' when there was none.
   *
   * Returned rather than left to the caller so the Excel link and the "N
   * matching institutes" line read the search the QUERY actually used, not the
   * raw parameter off the URL. The two differ for a box holding only spaces.
   */
  search: string;
  sort: InstituteActivitySort;
  totalInstitutes: number;
  reconciliationFailed: boolean;
  /** SQL sum over EVERY matching institute, not just the displayed page. */
  totals: InstituteActivityTotals;
  page: number;
  pages: number;
  /** Export-only visit payload returned by the rep-scoped SQL RPC. */
  visits: StatusActivityVisit[];
  statuses: StatusColumn[];
  visitCount: number;
  /** Export-only consolidated report: one row per institute (0103). */
  reportRows: RepActivityReportRow[];
}
/**
 * The rep report reads its own RPC. It takes NO member id: the function derives
 * the rep from auth.uid(), so a forged URL cannot widen it.
 */
export interface InstituteActivityQuery {
  range?: PipelineRange;
  sort?: {key?: string; dir?: string};
  page?: string;
  /**
   * Institute-name search, passed straight to the RPC as `p_search` (0083).
   *
   * ⚠ IN SQL, NOT IN THE BROWSER, AND THAT IS THE WHOLE REASON 0083 EXISTS.
   * This one function answers four questions at once — the fifty rows on
   * screen, `totalInstitutes` (which prints "N matching institutes"), `pages`,
   * and the SQL `totals` footer summed over EVERY match. A search applied to
   * `model.rows` after the fact would narrow the first and leave the other
   * three counting institutes the reader cannot see, and would have no effect
   * at all on the .xlsx, which calls the same function at `p_page = 0`.
   *
   * Matching is on name + city + area, folded and trimmed, byte-identical to
   * the admin report's own `p_search`. Null, '' and whitespace all mean "no
   * search", so an absent value is exactly today's answer.
   */
  search?: string;
  /** Ask the RPC for every matching row (`p_page = 0`) instead of one page. */
  allRows?: boolean;
  /**
   * One institute, by id, instead of all of them — the Download Activity
   * control's "this institute only" (migration 0103's `p_institute`).
   *
   * ⚠ IN SQL, FOR 0083's REASON. It narrows `registry`, which every other CTE
   * in the function joins through, so the rows, the paging, the SQL totals and
   * the consolidated export are narrowed by one clause rather than four. It can
   * only ever NARROW: `registered_by = v_me` sits above it in the same WHERE,
   * so naming another rep's institute id returns nothing rather than anything.
   *
   * Validated as a uuid here and typed `uuid` in SQL, so a malformed id is a
   * refusal from this function rather than a 400 from PostgREST.
   */
  institute?: string;
}

/**
 * One institute's row in the consolidated Download Activity report.
 *
 * ⚠ EXPORT ONLY. The RPC returns `reportRows` as `[]` for every paged call, so
 * this is empty unless `allRows` was asked for. Coordinates arrive raw and are
 * turned into area names by the same `place_cache` join every other location on
 * a screen goes through — see `areasFor`/`cellFor`.
 */
export interface RepActivityReportRow {
  id: string;
  name: string;
  type: string;
  city: string | null;
  area: string | null;
  state: string | null;
  address: string | null;
  pincode: string | null;
  status: string | null;
  repName: string | null;
  totalVisits: number;
  totalCalls: number;
  firstVisitDate: string | null;
  firstCheckinAt: string | null;
  /** Resolved from the captured coordinates; null when nobody looked it up. */
  firstCheckinArea: string | null;
  firstCheckinLat: number | null;
  firstCheckinLng: number | null;
  lastVisitDate: string | null;
  lastCheckoutAt: string | null;
  lastCheckoutArea: string | null;
  lastCheckoutLat: number | null;
  lastCheckoutLng: number | null;
  durationMinutes: number;
  sessionsCompleted: number;
  campusVisitsCompleted: number;
  studentsParticipated: number;
  lastPurpose: string | null;
  nextFollowUpDate: string | null;
  lastRemarks: string | null;
  /** Carried from the nine-column export this report replaces. */
  openTotal: number;
  closedTotal: number;
  followUpsOwned: number;
  followUpsPending: number;
  meetingsCompleted: number;
}
export interface InstituteStatusActivityQuery {
  range?: PipelineRange;
  sort?: {key?: string; dir?: string};
  page?: string;
  search?: string;
  member?: string;
  campus?: string;
  /** Export mode: every matching institute + every visit row. */
  allRows?: boolean;
}
export interface InstituteStatusActivitySort { key: string; dir: SortDirection }
export interface InstituteStatusActivityTotals {
  byStatus: Record<string, number>;
  totalVisits: number;
  meetingsCompleted: number;
  followUpsOwned: number;
  followUpsPending: number;
}
export interface InstituteStatusActivityModel {
  rows: InstituteStatusActivityRow[];
  statuses: StatusColumn[];
  range: PipelineRange;
  rangeActive: boolean;
  sort: InstituteStatusActivitySort;
  totalInstitutes: number;
  totals: InstituteStatusActivityTotals;
  visits: StatusActivityVisit[];
  visitCount: number;
  page: number;
  pages: number;
}
interface SqlRow extends InstituteActivityRow {
  checkinLat: number | null; checkinLng: number | null;
  checkoutLat: number | null; checkoutLng: number | null;
}
interface SqlTotals {
  meeting: ActivityOpenClosed; session: ActivityOpenClosed;
  campus_visit: ActivityOpenClosed; olympiad: ActivityOpenClosed;
  application: ActivityOpenClosed; admission: ActivityOpenClosed;
  totalActivities: number; meetingsCompleted: number;
  followUpsOwned: number; followUpsPending: number; totalVisits: number;
}
/** 0103's payload as SQL sends it: coordinates, not area names. */
type SqlReportRow = Omit<
  RepActivityReportRow,
  "firstCheckinArea" | "lastCheckoutArea"
>;
interface SqlRepResult {
  rows: SqlRow[];
  statuses?: StatusColumn[];
  visits?: SqlStatusVisit[];
  reportRows?: SqlReportRow[];
  visitCount?: number | null;
  total: number;
  page: number;
  pages: number;
  reconciliationFailed: boolean;
  totals: SqlTotals;
}
interface SqlStatusRow extends Omit<InstituteStatusActivityRow, 'lastCheckinArea' | 'lastCheckoutArea'> {
  checkinLat: number | null; checkinLng: number | null;
  checkoutLat: number | null; checkoutLng: number | null;
}
interface SqlStatusVisit extends Omit<StatusActivityVisit, 'location'> {
  checkinLat: number | null; checkinLng: number | null;
}
interface SqlStatusResult {
  rows: SqlStatusRow[];
  statuses: StatusColumn[];
  totals: InstituteStatusActivityTotals;
  visits: SqlStatusVisit[];
  visitCount: number | null;
  total: number; page: number; pages: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same count model, SQL-aggregated before sort/LIMIT. Existing caller RLS applies. */
export async function getInstituteActivityModel(query: InstituteActivityQuery = {}): Promise<
  {ok: true; model: InstituteActivityModel} | {ok: false; error: string}
> {
  const parsed = pipelineRangeSchema.safeParse(query.range ?? {});
  // Same shape of guard the admin twin below applies to its member/campus ids:
  // a malformed institute id is refused here rather than sent to PostgREST,
  // which would answer 22P02 in a sentence no reader could act on.
  if (!parsed.success || (query.institute && !UUID.test(query.institute))) {
    return {ok: false, error: 'That activity filter is not valid.'};
  }
  const range = parsed.data;
  const sort: InstituteActivitySort = {
    key: isInstituteActivitySortKey(query.sort?.key) ? query.sort.key : 'institute',
    dir: query.sort?.dir === 'desc' ? 'desc' : 'asc',
  };
  const rawPage = Number(query.page);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage <= 2147483647 ? rawPage : 1;
  const allRows = query.allRows === true;
  // Normalised the way the RPC normalises it, through the one shared helper, so
  // the ids `getActivityReport()` resolves for the summary cards and the rows
  // this function returns for the table cannot be narrowed by different text.
  const search = normaliseInstituteSearch(query.search);
  const client = await createClient();
  const {data,error} = await client.rpc('audit_rep_institute_activity', {
    p_from: range.from ?? null, p_to: range.to ?? null,
    p_sort: sort.key, p_desc: sort.dir === 'desc',
    // `0` is the RPC's all-rows mode; it ignores the page window and still
    // returns the same SQL totals either way.
    p_page: allRows ? 0 : page,
    // 0083. Sent on every call, '' meaning "no search" — the RPC's own
    // `coalesce(trim(p_search),'') = ''` short-circuit, so this is identical to
    // omitting it and there is no second code path to keep in step.
    p_search: search,
    // 0103. Null means "all of this rep's institutes", which is every existing
    // caller's answer, so the parameter being present changes nothing for them.
    p_institute: query.institute || null,
  });
  if (error || !data) {
    logError('institute-activity:rep-sql', error ?? 'Missing aggregate');
    return {ok: false, error: error?.message ?? 'We could not load activity. Check the audit query migration is installed.'};
  }
  const result = data as SqlRepResult;
  const areas = await areasFor(result.rows.flatMap((row) => [
    {latitude: row.checkinLat, longitude: row.checkinLng},
    {latitude: row.checkoutLat, longitude: row.checkoutLng},
  ]));
  const areaAt = (lat: number | null, lng: number | null) =>
    lat === null || lng === null ? null : areas.get(cellFor(lat,lng)) ?? null;
  const rows = result.rows.map(({checkinLat,checkinLng,checkoutLat,checkoutLng,...row}) => ({
    ...row, lastCheckinArea: areaAt(checkinLat,checkinLng), lastCheckoutArea: areaAt(checkoutLat,checkoutLng),
  }));
  const visitAreas = allRows ? await areasFor((result.visits ?? []).map((visit) => ({
    latitude: visit.checkinLat,
    longitude: visit.checkinLng,
  }))) : new Map<string,string>();
  const visitAreaAt = (lat: number | null, lng: number | null) =>
    lat === null || lng === null ? null : visitAreas.get(cellFor(lat,lng)) ?? null;
  const visits = (result.visits ?? []).map(({checkinLat,checkinLng,...visit}) => ({
    ...visit,
    location: visitAreaAt(checkinLat,checkinLng),
  }));
  /*
   * 0103's consolidated rows. Two positions per institute — the FIRST arrival
   * and the LAST departure — looked up in ONE query through the shared place
   * cache, like every other location the app prints. A miss is ordinary (nobody
   * has opened that square yet) and stays null, so the sheet can say so rather
   * than inventing a name; the coordinates it prints beside it were always the
   * actual record.
   */
  const sqlReportRows = allRows ? (result.reportRows ?? []) : [];
  const reportAreas = await areasFor(sqlReportRows.flatMap((row) => [
    {latitude: row.firstCheckinLat, longitude: row.firstCheckinLng},
    {latitude: row.lastCheckoutLat, longitude: row.lastCheckoutLng},
  ]));
  const reportAreaAt = (lat: number | null, lng: number | null) =>
    lat === null || lng === null ? null : reportAreas.get(cellFor(lat,lng)) ?? null;
  const reportRows: RepActivityReportRow[] = sqlReportRows.map((row) => ({
    ...row,
    firstCheckinArea: reportAreaAt(row.firstCheckinLat,row.firstCheckinLng),
    lastCheckoutArea: reportAreaAt(row.lastCheckoutLat,row.lastCheckoutLng),
  }));
  const {meeting,session,campus_visit,olympiad,application,admission,
    totalActivities,meetingsCompleted,followUpsOwned,followUpsPending,totalVisits} = result.totals;
  return {ok: true, model: {rows,range,search,sort,rangeActive: rangeIsActive(range),
    totals: {byActivity: {meeting,session,campus_visit,olympiad,application,admission},
      totalActivities,meetingsCompleted,followUpsOwned,followUpsPending,totalVisits},
    totalInstitutes: result.total, page: result.page, pages: result.pages,
    reconciliationFailed: result.reconciliationFailed,
    visits, statuses: result.statuses ?? [], visitCount: result.visitCount ?? visits.length,
    reportRows}};
}

/**
 * Admin/team-lead status-wise report. The RPC checks the role again in SQL;
 * this reads only what it returns.
 */
export async function getInstituteStatusActivityModel(
  query: InstituteStatusActivityQuery = {},
): Promise<{ok: true; model: InstituteStatusActivityModel} | {ok: false; error: string}> {
  const parsed = pipelineRangeSchema.safeParse(query.range ?? {});
  if (!parsed.success || [query.member,query.campus].some((id) => id && !UUID.test(id))) {
    return {ok: false, error: 'That activity filter is not valid.'};
  }
  const range = parsed.data;
  const sort: InstituteStatusActivitySort = {
    key: isStatusActivitySortKey(query.sort?.key) ? query.sort.key : 'institute',
    dir: query.sort?.dir === 'desc' ? 'desc' : 'asc',
  };
  const rawPage = Number(query.page);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage <= 2147483647 ? rawPage : 1;
  const allRows = query.allRows === true;
  const client = await createClient();
  const {data,error} = await client.rpc('audit_institute_activity', {
    p_from: range.from ?? null, p_to: range.to ?? null,
    // The shared helper rather than an inline `.trim().slice(0,120)`: the two
    // reports must normalise a reader's text identically, and this WAS that
    // expression — see `normaliseInstituteSearch()`, which is it, named.
    p_search: normaliseInstituteSearch(query.search),
    p_member: query.member || null, p_campus: query.campus || null,
    p_sort: sort.key, p_desc: sort.dir === 'desc',
    p_page: allRows ? 0 : page,
  });
  if (error || !data) {
    logError('institute-activity:sql', error ?? 'Missing aggregate');
    return {ok: false, error: error?.message ?? 'We could not load activity. Check the audit query migration is installed.'};
  }
  const result = data as SqlStatusResult;
  const rowAreas = await areasFor(result.rows.flatMap((row) => [
    {latitude: row.checkinLat, longitude: row.checkinLng},
    {latitude: row.checkoutLat, longitude: row.checkoutLng},
  ]));
  const visitAreas = await areasFor(result.visits.map((visit) => ({
    latitude: visit.checkinLat, longitude: visit.checkinLng,
  })));
  const areaAt = (map: Map<string,string|null>, lat: number | null, lng: number | null) =>
    lat === null || lng === null ? null : map.get(cellFor(lat,lng)) ?? null;
  const rows = result.rows.map(({checkinLat,checkinLng,checkoutLat,checkoutLng,...row}) => ({
    ...row,
    lastCheckinArea: areaAt(rowAreas,checkinLat,checkinLng),
    lastCheckoutArea: areaAt(rowAreas,checkoutLat,checkoutLng),
  }));
  const visits = result.visits.map(({checkinLat,checkinLng,...visit}) => ({
    ...visit,
    location: areaAt(visitAreas,checkinLat,checkinLng),
  }));
  return {ok: true, model: {
    rows, statuses: result.statuses, range, rangeActive: rangeIsActive(range),
    sort, totalInstitutes: result.total, totals: result.totals,
    visits, visitCount: result.visitCount ?? visits.length,
    page: result.page, pages: result.pages,
  }};
}

export {pipelineRangeSchema,rangeIsActive};
