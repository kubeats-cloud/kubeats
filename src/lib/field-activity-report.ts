import type { SupabaseClient } from "@supabase/supabase-js";

import { formatDate, formatDayMonth, formatTime12 } from "@/lib/dates";
import { logError } from "@/lib/errors";
import { monthEndOf, monthStartOf } from "@/lib/periods";
import { areaReader, areasForWith } from "@/lib/place-cache-read";
import { TYPE_LABELS, type InstituteType } from "@/lib/validation/institute";
import { mondayOf, weekCountEnd } from "@/lib/weeks";
import {
  DAILY_STATUS_LABELS,
  isDailyStatus,
  type DailyStatus,
} from "@/lib/validation/rep-daily-status";

/**
 * The daily field activity report: how many meetings each rep held on each day.
 *
 * ⚠ THE COUNTING RULE LIVES IN THE DATABASE, NOT HERE. `field_activity_report()`
 * (migration 0080) counts ONE `daily_plans` row — one ARRIVAL — per meeting,
 * where `cancelled_at is null and checkout_at is not null`. Nothing in this
 * file filters, re-counts or second-guesses that: `buildFieldActivityModel()`
 * only pivots rows into a grid and adds them up. If a number on the screen is
 * wrong, it is wrong in the RPC, which is the one place it can be fixed for
 * every reader at once.
 *
 * It is deliberately the same rule as `countHeldVisits()` in
 * `dashboard-metrics.ts` — a rep's own Dashboard and their line on this report
 * must never disagree about how many meetings they held. It is NOT rule 7's
 * weekly Meetings metric, which counts `meetings_actual = 1` and answers a
 * different question.
 *
 * SCOPING IS THE RPC's, AND NOTHING HERE RE-FILTERS — including the rep
 * SELECTION. Since migration 0093 the Representative filter is a multi-select,
 * which reaches `field_activity_report()` as `p_reps uuid[]` and
 * `field_activity_detail()` as the same array beside the single `p_rep`. The
 * array is sent to the database rather than used to drop rows after they
 * arrive, because the four summary cards, the Total column, the Total
 * drill-down and both Excel exports are all derived from whatever
 * `buildFieldActivityModel()` is given — so a filter applied here would have
 * to be applied again, identically, in five places, and the two exports build
 * from this same function. One clause in the SQL is one place. 0093's header
 * says the same thing from the other side.
 *
 * Both functions are
 * SECURITY INVOKER, so RLS (`supervises(member)`) scopes what comes back, and
 * each body additionally refuses a caller who is neither an admin nor a team
 * lead. So this module does not know or care which role is reading; the
 * screen's own staff gate decides who may be on it rather than which rows they
 * get. The same division `/activity` and `/leads/report` state.
 *
 * THE SHAPING IS PURE AND IS TESTED AS SUCH. `buildFieldActivityModel()` takes
 * rows and a date range and returns the grid with no database anywhere near
 * it, which is what lets `tests/unit/field-activity-report.test.ts` pin the
 * pivot, the totals and the summary arithmetic without a Supabase project.
 * `getFieldActivityModel()` is the thin read around it.
 *
 * ⚠ NO UI IN THIS PASS. No component, no Excel export, no Activity card. This
 * module is the data layer and nothing above it exists yet.
 */

/* ------------------------------------------------------------------------- */
/* The grid                                                                  */
/* ------------------------------------------------------------------------- */

/** One row of `field_activity_report()`, exactly as the RPC returns it. */
export interface FieldActivityRow {
  rep_id: string;
  rep_name: string | null;
  campus_id: string | null;
  /** `YYYY-MM-DD`, already the Asia/Kolkata calendar day. */
  the_date: string;
  meetings: number;
  in_progress: number;
  /** Raw timestamptz, or null on a day with no arrival. */
  first_checkin: string | null;
  last_checkout: string | null;
  /**
   * The rep's own recorded status for that day, from `rep_daily_status`
   * (0069), or null when nobody recorded one.
   *
   * ⚠ NULL IS NOT `in_field`. A day nobody logged a status for is a gap in the
   * record; defaulting it to "in the field" would turn that gap into a claim
   * about where somebody was. The three states and the absence are four
   * different answers and the grid keeps them so.
   */
  working_status: string | null;
}

export interface FieldActivityCell {
  meetings: number;
  /**
   * Arrivals still open: checked in, no departure recorded, not swept. NOT a
   * meeting and never added to one — a later pass renders it as a
   * "pending check-out" indicator beside the count.
   */
  inProgress: number;
  firstCheckin: string | null;
  lastCheckout: string | null;
  /**
   * What the rep was recorded as doing that day, or null when nothing was.
   *
   * ⚠ THE WHOLE POINT IS THAT A ZERO IS NOT AN ABSENCE. The client's spec:
   * "missing meeting activity must not be read as absence". A cell with no
   * meetings and `in_office` here is context, and the table says so instead
   * of printing two dashes; `in_field` with no meetings is a genuine zero;
   * null is "nobody said" and is deliberately NOT narrowed to `in_field`.
   *
   * Validated through `isDailyStatus()` rather than cast, so a value outside
   * the CHECK'd vocabulary degrades to null — an unknown status renders as a
   * plain zero, never as a raw database string on a client's report.
   */
  workingStatus: DailyStatus | null;
}

export interface FieldActivityRep {
  repId: string;
  repName: string;
  campusId: string | null;
  /** This rep's meetings across the whole range — their row total. */
  total: number;
  /**
   * Keyed by `YYYY-MM-DD`. Dense: there is an entry for every date in
   * `dates`, because the RPC returns a rep × day grid and a missing cell would
   * make "no arrivals" indistinguishable from "not on the team that day".
   */
  cells: Record<string, FieldActivityCell>;
}

export interface FieldActivitySummary {
  totalReps: number;
  totalMeetings: number;
  /**
   * Meetings per rep per day across the whole grid, to one decimal.
   *
   * ⚠ THE DENOMINATOR IS EVERY CELL, NOT EVERY NON-EMPTY ONE:
   * `totalMeetings / (totalReps * dates.length)`. A rep who did nothing on
   * Wednesday drags the average down, which is the question a supervisor is
   * actually asking — "how productive was the team over these days" — and
   * dividing by active cells instead would make a quiet week look identical to
   * a busy one. 49 meetings, 4 reps, 3 days → 4.1.
   */
  avgPerRepPerDay: number;
  /** Dates on which anybody held anything. */
  activeDays: number;
}

export interface FieldActivityModel {
  /** The requested range, ascending — one entry per day, holes included. */
  dates: string[];
  reps: FieldActivityRep[];
  /** Meetings per date, summed across every rep. Keyed by `YYYY-MM-DD`. */
  columnTotals: Record<string, number>;
  grandTotal: number;
  summary: FieldActivitySummary;
}

export interface FieldActivityFilters {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /** `YYYY-MM-DD`, inclusive. */
  to: string;
  campus?: string | null;
  teamLead?: string | null;
  /**
   * The reps the reader ticked. EMPTY (or absent) MEANS EVERY REP IN SCOPE,
   * which is the screen's default — "All Representatives".
   *
   * ⚠ A SET, NOT ONE REP, SINCE 0093. It was `rep?: string | null`, and a
   * single id could not express "compare these three"; the Representative
   * filter is a multi-select now. The array is what reaches `p_reps`, and
   * `getFieldActivityModel()` sends NULL rather than `[]` because
   * `id = any('{}')` is false in SQL — the RPC guards that too
   * (`cardinality(p_reps) = 0`), so this is belt and braces rather than the
   * only thing standing between a cleared filter and a blank grid.
   *
   * NOTHING HERE VALIDATES SCOPE. An id the caller does not supervise simply
   * matches no row: the RPC is SECURITY INVOKER and tests `supervises(pr.id)`
   * alongside this, so a selection can only ever NARROW what the reader could
   * already read. Same property, same reason, as `campus` and `teamLead`.
   */
  repIds?: readonly string[];
}

/* ------------------------------------------------------------------------- */
/* The rep selection, as it travels on a URL                                 */
/* ------------------------------------------------------------------------- */

/** UUID v-anything, which is the only shape a profile id ever has. */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `fa_rep=a,b,c` → `["a", "b", "c"]`.
 *
 * ⚠ ONE PARSER FOR THE PAGE AND BOTH EXPORT ROUTES, which is the point. The
 * grid on screen and the file downloaded from it have to cover the same reps,
 * and they are produced by three separate entry points — `/activity`, the grid
 * route and the detail route. Three hand-rolled `split(",")`s would be three
 * chances to disagree about whether a blank segment, a repeat or a hand-edited
 * `fa_rep=all` means "everyone" or "nobody", and the second of those answers
 * blanks the grid.
 *
 * ⚠ NON-UUID SEGMENTS ARE DROPPED, NOT REJECTED. A URL is typed, shared and
 * truncated, and a selection is a filter: the honest answer to `fa_rep=xyz` is
 * the report without that rep, not an error page. Dropped rather than passed
 * through because `p_reps` is `uuid[]` — Postgres answers 22P02 for a
 * malformed literal, which would turn one stale link into an error state for
 * the whole card. A URL carrying ONLY junk therefore reads as no selection at
 * all, which is the default and is what the screen says it is showing.
 *
 * Deduped, and the input order is kept: it is what the filter bar wrote, which
 * is the rep list's own order, so two readers who tick the same three people
 * get the same URL.
 */
export function parseRepIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (!UUID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The same list on its way back out, for a link or an export href.
 *
 * Empty gives `null` so a caller can `if (joined) params.set(...)` and leave
 * the key off the URL entirely — an absent `fa_rep` is "All Representatives",
 * and `fa_rep=` would be a second spelling of the default.
 */
export function joinRepIds(ids: readonly string[] | null | undefined): string | null {
  if (!ids || ids.length === 0) return null;
  return ids.join(",");
}

/**
 * What the RPC's `p_reps` is given.
 *
 * ⚠ NULL FOR AN EMPTY SELECTION, NEVER `[]`. `pr.id = any('{}'::uuid[])` is
 * FALSE for every row, so an empty array sent as-is would be a request for no
 * reps at all — a completely blank grid, with no error and nothing on screen to
 * say why. 0093's body tests `cardinality(p_reps) = 0` as well, so both sides
 * are covered; this is the half a reader of the TypeScript can see.
 */
export function repsParam(ids: readonly string[] | null | undefined): string[] | null {
  return ids && ids.length > 0 ? [...ids] : null;
}

/* ------------------------------------------------------------------------- */
/* The quick ranges                                                          */
/* ------------------------------------------------------------------------- */

export const FIELD_RANGE_PRESETS = [
  "today",
  "yesterday",
  "this_week",
  "this_month",
  "last_month",
  "custom",
] as const;

export type FieldRangePreset = (typeof FIELD_RANGE_PRESETS)[number];

export const FIELD_RANGE_LABELS: Record<FieldRangePreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  this_week: "This week",
  this_month: "This month",
  last_month: "Last month",
  custom: "Custom range",
};

/**
 * An unparameterised URL is this month — the range a supervisor opening the
 * report almost always wants, and the same default `exportRangeSchema` picks.
 */
/*
 * Typed as the non-custom subset, not as `FieldRangePreset`. "custom" has no
 * range of its own to compute — it reads two dates off the URL — so a default
 * of "custom" would be a contradiction, and this is the type system refusing
 * to let one be written.
 */
export const DEFAULT_FIELD_RANGE: Exclude<FieldRangePreset, "custom"> =
  "this_month";

export function isFieldRangePreset(
  value: string | undefined,
): value is FieldRangePreset {
  return (FIELD_RANGE_PRESETS as readonly string[]).includes(value ?? "");
}

export interface ResolvedFieldRange {
  preset: FieldRangePreset;
  from: string;
  to: string;
  /**
   * Set when the URL asked for something that was not honoured, so the screen
   * can say so rather than quietly showing a different month than the one in
   * the address bar. Null on every ordinary request.
   */
  notice: string | null;
}

/**
 * The widest custom range the report will build.
 *
 * ⚠ IT MUST NOT EXCEED THE RPC's OWN CEILING. `field_activity_report()` raises
 * above 366 days, and an unhandled raise is an error panel where a table
 * should be. Caught here so a hand-edited URL lands on a readable report with
 * a sentence explaining the clamp.
 */
export const MAX_FIELD_RANGE_DAYS = 366;

/**
 * ⚠ THE EARLIEST YEAR A TYPED DATE MAY NAME, and the reason this constant
 * exists at all.
 *
 * A date input will happily hand back `0026-11-02` when somebody types "26"
 * into the year box — four characters, a real calendar date, and nineteen
 * centuries before this company existed. It passes every pattern and
 * calendar check, and the report it produces is empty. An empty report looks
 * exactly like a quiet month, so the reader's conclusion is "nobody did
 * anything" rather than "I mistyped the year" — and nothing on the screen
 * says otherwise.
 *
 * So a year below this is treated as a typo, the default range is used, and
 * the screen is TOLD. Falling back silently would trade one wrong answer for
 * another.
 */
export const MIN_FIELD_YEAR = 2000;

/** A real calendar date in `YYYY-MM-DD`, no earlier than `MIN_FIELD_YEAR`. */
function parseFieldDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;

  const [y, m, d] = trimmed.split("-").map(Number);
  if (y < MIN_FIELD_YEAR) return null;

  // Rejects 2026-02-31 and friends, which match the pattern and are not days.
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

/** Inclusive day count, so 1–31 October is 31 days. */
function dayCount(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) /
    86_400_000 +
    1;
}

function presetRange(
  preset: Exclude<FieldRangePreset, "custom">,
  today: string,
): { from: string; to: string } {
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10);
      return { from: y, to: y };
    }
    case "this_week": {
      /*
       * Monday to SUNDAY, not to Saturday. CLAUDE.md: `weekEnd()` is the
       * Saturday shown to a rep and `weekCountEnd()` is the Sunday every
       * rollup query uses — this is a rollup, so it takes the Sunday. A
       * Sunday's work folds into the week it belongs to instead of falling out
       * of the report entirely.
       */
      const monday = mondayOf(today);
      return { from: monday, to: weekCountEnd(monday) };
    }
    case "this_month":
      return { from: monthStartOf(today), to: monthEndOf(today) };
    case "last_month": {
      const thisStart = monthStartOf(today);
      const lastEnd = new Date(Date.parse(`${thisStart}T00:00:00.000Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10);
      return { from: monthStartOf(lastEnd), to: lastEnd };
    }
  }
}

/**
 * The URL's three range parameters, resolved to a real pair of dates.
 *
 * ⚠ IT ALWAYS RETURNS A USABLE RANGE. Every failure path falls back to the
 * default preset WITH a notice, because the one outcome this function must
 * never produce is an empty report that reads like a quiet month. See
 * `MIN_FIELD_YEAR` for the mistyped-year case that makes that concrete.
 *
 * `today` is a parameter, so the whole thing is testable at a fixed date and
 * so the SERVER decides the calendar day — `todayISO()` in a browser would
 * read the viewer's own zone and could put the report a day out.
 *
 * FROM/TO ARE ONLY READ UNDER `custom`. A preset computes its own pair, so a
 * stale `fa_from` left on the URL by a previous custom search cannot quietly
 * override "This month".
 */
export function resolveFieldRange(
  raw: { range?: string; from?: string; to?: string },
  today: string,
): ResolvedFieldRange {
  const fallback = (notice: string | null): ResolvedFieldRange => ({
    preset: DEFAULT_FIELD_RANGE,
    ...presetRange(DEFAULT_FIELD_RANGE, today),
    notice,
  });

  const preset = isFieldRangePreset(raw.range) ? raw.range : null;

  // An unrecognised preset is a stale or hand-edited link, not an error worth
  // a panel: the default range is a good answer and needs no apology.
  if (preset === null) return fallback(null);

  if (preset !== "custom") {
    return { preset, ...presetRange(preset, today), notice: null };
  }

  const from = parseFieldDate(raw.from);
  const to = parseFieldDate(raw.to);

  if (!from || !to) {
    return fallback(
      "That date range could not be read, so this month is shown instead. Check both dates — a two-digit year becomes a year in antiquity.",
    );
  }
  if (from > to) {
    return fallback(
      "The start date was after the end date, so this month is shown instead.",
    );
  }
  if (dayCount(from, to) > MAX_FIELD_RANGE_DAYS) {
    return fallback(
      `This report covers at most ${MAX_FIELD_RANGE_DAYS} days at a time, so this month is shown instead.`,
    );
  }

  return { preset: "custom", from, to, notice: null };
}

export type FieldActivityResult =
  | { ok: true; model: FieldActivityModel }
  | { ok: false; error: string };

const LOAD_FAILED =
  "We could not load the field activity report just now. Please try again in a moment.";

/* ------------------------------------------------------------------------- */
/* The date range                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Every `YYYY-MM-DD` from `from` to `to` inclusive, ascending.
 *
 * ⚠ ARITHMETIC IN UTC, AS `weeks.ts` DOES IT. A stored `YYYY-MM-DD` is read as
 * UTC midnight and stepped by whole UTC days, so the sequence cannot drift by
 * one near a boundary whatever zone the code runs in. It must not use
 * `dates.ts`'s formatters — those render an instant for a reader in
 * Asia/Kolkata, and this is building keys that have to match the RPC's `date`
 * column byte for byte.
 *
 * The range is generated here as well as in SQL on purpose: the model's `dates`
 * array is the column order the UI will iterate, and deriving it from the rows
 * would make an empty result (no reps in scope) produce a grid with no columns
 * instead of a range with nothing in it.
 *
 * Returns [] for a reversed or unparseable range rather than looping forever.
 */
export function dateRange(from: string, to: string): string[] {
  const valid = /^\d{4}-\d{2}-\d{2}$/;
  if (!valid.test(from) || !valid.test(to)) return [];

  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return [];

  const DAY = 86_400_000;
  const out: string[] = [];
  for (let t = start; t <= end; t += DAY) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* The pivot                                                                 */
/* ------------------------------------------------------------------------- */

const emptyCell = (): FieldActivityCell => ({
  meetings: 0,
  inProgress: 0,
  firstCheckin: null,
  lastCheckout: null,
  workingStatus: null,
});

/**
 * Flat RPC rows into the rep × day grid the screen reads.
 *
 * ⚠ GROUPED IN ORDER OF ARRIVAL, NOT RE-SORTED. `field_activity_report()`
 * already orders by `rep_name nulls last, the_date`, and re-sorting here would
 * mean the screen and the RPC each hold an opinion about order — so the day
 * somebody changes one, the other silently disagrees and nobody can tell which
 * is right. A `Map` preserves insertion order, which is exactly the RPC's.
 * `leads-report.ts` says the same thing about its own grouping.
 *
 * ⚠ THE COLUMNS COME FROM THE RANGE, THE CELLS FROM THE ROWS. `dates` is
 * generated from `from`/`to` rather than collected from the rows, so a range
 * with no activity at all is still a range — and every rep is pre-filled with
 * an empty cell for every date, so the UI can iterate `dates` and index
 * `cells[date]` without a null check on either side. The RPC is already dense,
 * so this normally fills what is already there; it is what makes the model
 * correct anyway if a row goes missing.
 *
 * A row whose `the_date` is OUTSIDE the range is ignored. It cannot happen —
 * the RPC's own `between` sees to that — but silently widening the grid to
 * accommodate one would put a column on the screen the user did not ask for.
 *
 * A NULL `rep_name` becomes "Unnamed member", the same fallback
 * `listTeamMembers()` and `shapeLeadsReport()` use. It means a profile row with
 * no name, not a missing rep.
 */
export function buildFieldActivityModel(
  rows: readonly FieldActivityRow[],
  from: string,
  to: string,
): FieldActivityModel {
  const dates = dateRange(from, to);
  const inRange = new Set(dates);

  const byRep = new Map<string, FieldActivityRep>();
  const columnTotals: Record<string, number> = {};
  for (const date of dates) columnTotals[date] = 0;

  for (const row of rows) {
    if (!inRange.has(row.the_date)) continue;

    let rep = byRep.get(row.rep_id);
    if (!rep) {
      const cells: Record<string, FieldActivityCell> = {};
      for (const date of dates) cells[date] = emptyCell();
      rep = {
        repId: row.rep_id,
        repName: row.rep_name?.trim() || "Unnamed member",
        campusId: row.campus_id ?? null,
        total: 0,
        cells,
      };
      byRep.set(row.rep_id, rep);
    }

    /*
     * ADDED, NOT ASSIGNED. The RPC returns one row per (rep, date) so each
     * cell is written once — but a duplicate pair must total rather than
     * overwrite, because a grid that silently drops half a rep's day is the
     * one failure mode nobody notices. The two timestamps take the wider span
     * for the same reason.
     */
    const cell = rep.cells[row.the_date];
    cell.meetings += row.meetings;
    cell.inProgress += row.in_progress;
    cell.firstCheckin = earlier(cell.firstCheckin, row.first_checkin);
    cell.lastCheckout = later(cell.lastCheckout, row.last_checkout);
    /*
     * ASSIGNED, not accumulated — a status is one value, not a sum, and
     * `rep_daily_status`'s primary key is (rep_id, status_date) so there is
     * exactly one per cell. `??=` so a duplicated pair keeps the first
     * non-null rather than letting a second row with nothing recorded wipe a
     * status the first one carried.
     */
    cell.workingStatus ??= isDailyStatus(row.working_status)
      ? row.working_status
      : null;

    rep.total += row.meetings;
    columnTotals[row.the_date] += row.meetings;
  }

  const reps = [...byRep.values()];
  const grandTotal = reps.reduce((sum, rep) => sum + rep.total, 0);
  const cellCount = reps.length * dates.length;

  return {
    dates,
    reps,
    columnTotals,
    grandTotal,
    summary: {
      totalReps: reps.length,
      totalMeetings: grandTotal,
      // Guarded: no reps in scope, or an empty range, is 0 rather than NaN.
      avgPerRepPerDay: cellCount === 0 ? 0 : round1(grandTotal / cellCount),
      activeDays: dates.filter((date) => columnTotals[date] > 0).length,
    },
  };
}

/** One decimal place, and never "-0" or "4.1000000000000005". */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function earlier(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) < Date.parse(a) ? b : a;
}

function later(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/* ------------------------------------------------------------------------- */
/* Presentation helpers — pure, and the only formatting this module does     */
/* ------------------------------------------------------------------------- */

/**
 * An arrival or departure instant as "09:15 AM", or "—" when there is none.
 *
 * ⚠ THE TIMEZONE LIVES IN `dates.ts` AND NOWHERE ELSE, which CLAUDE.md states
 * as a rule: a rendered time that depends on where the code runs is not a
 * cosmetic bug, it is the hydration outage this app has already had once. So
 * `formatTime12()` does the work and this only chooses the fallback — the em
 * dash is the report's own presentation decision, and `dates.ts` returns ""
 * for an unusable value like every other formatter in it.
 */
export function formatFieldTime(value: string | null | undefined): string {
  return formatTime12(value) || "—";
}

/**
 * The three sub-columns under every date group, in order.
 *
 * One array rather than three literals in the JSX, so the header's `colSpan`
 * and the body's cell count are derived from the same thing and cannot drift —
 * a two-level header whose groups span three columns while the rows emit two
 * is a silently misaligned table, not an error.
 */
export const FIELD_SUB_COLUMNS = [
  "Meetings",
  "First Check-in",
  "Last Check-out",
] as const;

/** Columns a rep row carries before the first date group: name and total. */
export const FIELD_LEADING_COLUMNS = 2;

export interface FieldActivityColumnGroup {
  /** `YYYY-MM-DD`, the key into every rep's `cells`. */
  date: string;
  /** "2 Nov" — the group's own heading. */
  label: string;
  /** Highlighted in the table, so a reader finds today in a 31-day range. */
  isToday: boolean;
  /** That column's Meetings total across every rep in scope. */
  total: number;
}

/**
 * The table's date groups, headings and column totals in one pass.
 *
 * ⚠ DERIVED FROM `model.dates`, NEVER FROM THE ROWS. The range is the column
 * set: a day on which nobody worked is still a column, and a range in which
 * no rep is in scope is still a range. Collecting the dates from the cells
 * instead would silently drop the quiet days — exactly the days a supervisor
 * opens this report to find.
 *
 * `today` is a parameter rather than a `todayISO()` call inside, so the
 * highlight is testable at a fixed date and so the SERVER decides what "today"
 * is. Resolving it in the browser would put the viewer's own timezone in
 * charge of which column is highlighted, which is the hydration trap
 * `dates.ts` exists to prevent.
 */
export function buildColumnGroups(
  model: Pick<FieldActivityModel, "dates" | "columnTotals">,
  today: string,
): FieldActivityColumnGroup[] {
  return model.dates.map((date) => ({
    date,
    label: formatDayMonth(date),
    isToday: date === today,
    total: model.columnTotals[date] ?? 0,
  }));
}

/**
 * Everything one cell renders, decided here rather than in the JSX.
 *
 * ⚠ THE RULE THIS ENCODES IS THE CLIENT'S, AND IT IS THE WHOLE REASON
 * `working_status` WAS ADDED TO THE RPC: "missing meeting activity must not be
 * read as absence." A zero with two dashes beside it reads as "this rep did
 * nothing"; a zero with "In-Office" beside it reads as what actually happened.
 *
 * The four cases, and why the boundary falls where it does:
 *
 *   meetings > 0            the times are the answer. A status is not shown at
 *                           all — a rep who held four meetings was plainly in
 *                           the field, and printing a label next to real
 *                           timestamps would be noise.
 *   0 + in_office/on_leave  `context` carries the label and the times are not
 *                           rendered. This is the case the column exists for.
 *   0 + in_field            a GENUINE zero: somebody recorded that this rep
 *                           was out working and no meeting completed. Dashes,
 *                           because that is the honest answer and softening it
 *                           would hide the one cell a supervisor should ask
 *                           about.
 *   0 + null                nobody recorded anything. Also dashes — inventing
 *                           a status for an unrecorded day would turn a gap in
 *                           the record into a claim about where a rep was.
 *
 * `pendingCheckout` is ADDITIVE and never replaces `lastCheckout`: an open
 * arrival sits alongside whatever departures the day already has, because a
 * rep can finish two visits and still be inside a third.
 */
export interface FieldActivityCellView {
  meetings: number;
  /** IST 12-hour, or "—". Not rendered when `context` is set. */
  firstCheckin: string;
  lastCheckout: string;
  /** "In-Office" / "On-Leave", shown in place of the times. Else null. */
  context: string | null;
  /** An arrival is still open — a small marker, never a replacement. */
  pendingCheckout: boolean;
}

export function describeCell(cell: FieldActivityCell): FieldActivityCellView {
  const context =
    cell.meetings === 0 &&
    (cell.workingStatus === "in_office" || cell.workingStatus === "on_leave")
      ? DAILY_STATUS_LABELS[cell.workingStatus]
      : null;

  return {
    meetings: cell.meetings,
    firstCheckin: formatFieldTime(cell.firstCheckin),
    lastCheckout: formatFieldTime(cell.lastCheckout),
    context,
    pendingCheckout: cell.inProgress > 0,
  };
}

/**
 * Minutes as "1h 25m", "45m", or "—" when the RPC had no duration to give.
 *
 * Hours are omitted under 60 minutes rather than shown as "0h 45m", and
 * minutes are omitted on the hour ("2h", not "2h 0m"). A negative value cannot
 * arrive — `plan_visit_minutes()` clamps at zero — and is treated as absent
 * rather than rendered, because a negative duration on a client's report is a
 * worse failure than a dash.
 */
export function formatDuration(mins: number | null | undefined): string {
  if (mins === null || mins === undefined || !Number.isFinite(mins) || mins < 0) {
    return "—";
  }
  const whole = Math.round(mins);
  const hours = Math.floor(whole / 60);
  const minutes = whole % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/* ------------------------------------------------------------------------- */
/* The drill-down                                                            */
/* ------------------------------------------------------------------------- */

/** One row of `field_activity_detail()`, exactly as the RPC returns it. */
export interface FieldActivityDetailRow {
  /**
   * Whose arrival this is. Returned in BOTH modes, not only the multi-rep
   * one, so the panel never has to branch on which drill-down opened it.
   */
  rep_id: string;
  rep_name: string | null;
  plan_id: string;
  /** Null when the arrival was completed but no visit was ever filed. */
  visit_id: string | null;
  the_date: string;
  /**
   * Null when the caller cannot read the institute — reassigned to another
   * team, say. The RPC joins it LEFT precisely so the arrival survives, which
   * is what keeps the drill-down's row count equal to the grid's number.
   * Render it as "Not in your campus", never as a missing row.
   */
  institute_name: string | null;
  purpose: string;
  checkin_at: string | null;
  checkout_at: string | null;
  duration_mins: number | null;
  visit_status: string | null;
  status_set_to: string | null;
  remarks: string | null;
  follow_up_date: string | null;

  /* ---- Migration 0094: the institute behind the arrival ------------------ */

  /**
   * ⚠ EVERY FIELD BELOW IS OPTIONAL IN THE TYPE, AND THAT IS NOT LAZINESS.
   * Migration 0094 appends these eleven columns and the app and its schema
   * ship separately, so a build can legitimately run against a database still
   * at 0093 — PostgREST returns the row it has and supabase-js does not
   * validate a shape, so each of these reads as `undefined` rather than
   * throwing. Typed as `| undefined` so every reader has to handle that
   * instead of discovering it on a live screen, which is what `?? null` below
   * is for.
   */

  /**
   * `daily_plans.institute_id`, NOT `institutes.id` — so it is present even on
   * an arrival whose institute the caller cannot read. The status history
   * behind it is readable by everyone, so the id is still worth having.
   */
  institute_id?: string | null;
  /** school / coaching / consultant. Null when the institute is unreadable. */
  institute_type?: string | null;

  checkin_lat?: number | null;
  checkin_lng?: number | null;
  checkin_accuracy?: number | null;
  /**
   * The rep checked in with no fix at all and typed a reason (FO012). An
   * override nobody can see is a bypass, so both halves travel together and
   * the panel prints the reason beside the missing coordinates.
   */
  checkin_location_manual?: boolean | null;
  checkin_manual_reason?: string | null;

  checkout_lat?: number | null;
  checkout_lng?: number | null;
  checkout_accuracy?: number | null;

  /**
   * COMPLETED arrivals at this institute over ALL TIME, scoped by RLS.
   *
   * ⚠ NOT THE SAME NUMBER FOR EVERY READER, deliberately. The RPC is SECURITY
   * INVOKER and this is a plain subquery inside it, so an admin gets the
   * institute's true lifetime total and a team lead gets what their own reps
   * have done there. Both are correct answers to the question each of them
   * asked, and nothing in this file may "fix" the difference — see 0094's
   * header for why a grand-total path would show a lead rows they may not read.
   */
  institute_visit_count?: number | null;
}

export interface FieldActivityDetailArgs {
  /**
   * One rep, or null for a TOTAL.
   *
   * ⚠ NULL IS NOT "no filter" — it is a different drill-down. With a rep the
   * RPC returns that rep's arrivals and ignores `campus`/`teamLead`/`repIds`,
   * because the cell that was clicked already belongs to them. With null it
   * returns every rep in the scope those three describe, which is exactly the
   * set the grid summed to produce the Total that was clicked.
   */
  rep?: string | null;
  from: string;
  to: string;
  /** The report's current filters. Read only when `rep` is null. */
  campus?: string | null;
  teamLead?: string | null;
  /**
   * The ticked reps, for a TOTAL opened under a selection.
   *
   * ⚠ WITHOUT THIS THE COUNT MATCH BREAKS, and it breaks silently. The grand
   * total on screen is summed over the ticked reps; a Total drill-down that
   * ignored the selection would list every rep in scope, so the panel would
   * open from a figure of 12 and show 40 records. That is the one failure the
   * whole drill-down is built to avoid — `FieldDetailScope.expected` exists so
   * the panel can SAY SO if it ever happens, which is a last resort, not a fix.
   *
   * Empty (or absent) means every rep in scope, exactly as on the grid.
   */
  repIds?: readonly string[];
}

export type FieldActivityDetailResult =
  | { ok: true; rows: FieldActivityDetailRow[] }
  | { ok: false; error: string };

/* ------------------------------------------------------------------------- */
/* The drill-down panel's own shaping — pure, and the Excel export's too      */
/* ------------------------------------------------------------------------- */

/**
 * What the panel renders for an institute the caller cannot read.
 *
 * ⚠ NOT "Unknown institute". The detail RPC joins `institutes` LEFT precisely
 * so an arrival survives when its institute was reassigned to another team —
 * dropping it would make the panel one row shorter than the number that was
 * clicked. A null name is therefore a SCOPING fault, not a deleted row, and
 * CLAUDE.md names the wording for exactly this case.
 */
export const NOT_IN_CAMPUS = "Not in your campus";

/**
 * Where the rep stood at one end of a visit.
 *
 * ⚠ RAW NUMBERS PLUS A CACHED LABEL, NOT A FORMATTED STRING. `location-display.ts`
 * is the one place that turns a position into words and the only place that may
 * be — the panel renders these through `formatCoordinates()`, `formatArea()`
 * and `describeAccuracy()`, exactly as `PresencePanel` on the member hub does,
 * so the two surfaces cannot word the same fact differently.
 */
export interface FieldActivityPresence {
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  /** From `place_cache`, never geocoded here. Null when nobody looked it up. */
  area: string | null;
  /**
   * The rep's own reason for arriving with no fix (FO012). Non-null ONLY on a
   * manual check-in, and always rendered when it is: a logged escape, never a
   * silent one. Always null for a check-out, which has no manual path.
   */
  manualReason: string | null;
}

/** One panel row, every field already a string the UI and Excel both print. */
export interface FieldActivityDetailView {
  planId: string;
  /** Null when no report was ever filed; the panel hides its link then. */
  visitId: string | null;
  repName: string;
  instituteName: string;
  date: string;
  purpose: string;
  checkin: string;
  checkout: string;
  duration: string;
  status: string;
  remarks: string;
  /** "" when there is none — the panel omits the field entirely. */
  followUp: string;

  /* ---- Migration 0094 ---------------------------------------------------- */

  /**
   * Null on a database still at 0093, and the panel then renders nothing that
   * depends on it rather than an empty section. Same for the two below.
   */
  instituteId: string | null;
  /** "School" / "Coaching" / "Consultant", already labelled. */
  instituteTypeLabel: string | null;
  /**
   * Lifetime COMPLETED arrivals at this institute, as the CALLER may read them
   * — see `FieldActivityDetailRow.institute_visit_count`. Null when the column
   * is absent.
   */
  totalVisits: number | null;

  checkinLocation: FieldActivityPresence;
  checkoutLocation: FieldActivityPresence;
}

/**
 * An RPC row as the panel and the Excel sheet both read it.
 *
 * ⚠ ONE SHAPING FUNCTION FOR BOTH, which is the point. The spec's rule is
 * that the panel's record count equals the number that was clicked and the
 * download is that same scope — so if the screen and the file derived their
 * rows separately they could disagree about what a row even says, and a
 * client comparing the two would be right to distrust both.
 *
 * STATUS FALLS BACK, and the order is deliberate. `status_set_to` is where the
 * visit LEFT the institute, which is the answer a supervisor wants; it is null
 * when no report was filed against the arrival, and then `visit_status`
 * ("Completed") is the honest remaining fact rather than a blank.
 *
 * ⚠ THE AREA NAMES ARE A SECOND, OPTIONAL ARGUMENT, because they cannot be
 * derived here. An area is a `place_cache` lookup — a database read — and this
 * function is pure so that the panel, the Excel sheet and a unit test all get
 * the same row out of it. `getFieldActivityDetailView()` below does the batched
 * read for the whole page and hands each row its pair; the Excel sheet passes
 * nothing, because the download has no location column and a query per
 * download to fill one would be work for nobody.
 *
 * Omitting them is therefore "nobody looked up that square", which is exactly
 * what a cache miss means anyway — so there is one rendering path, not two.
 */
export function describeDetailRow(
  row: FieldActivityDetailRow,
  areas?: { checkin?: string | null; checkout?: string | null },
): FieldActivityDetailView {
  return {
    planId: row.plan_id,
    visitId: row.visit_id,
    repName: row.rep_name?.trim() || "Unnamed member",
    instituteName: row.institute_name?.trim() || NOT_IN_CAMPUS,
    date: formatDate(row.the_date),
    purpose: row.purpose?.trim() || "—",
    checkin: formatFieldTime(row.checkin_at),
    checkout: formatFieldTime(row.checkout_at),
    duration: formatDuration(row.duration_mins),
    status: row.status_set_to?.trim() || row.visit_status?.trim() || "—",
    remarks: row.remarks?.trim() || "",
    followUp: row.follow_up_date ? formatDate(row.follow_up_date) : "",

    instituteId: row.institute_id ?? null,
    instituteTypeLabel: typeLabelOf(row.institute_type),
    /*
     * `?? null`, NOT `?? 0`. A zero would be a claim — "nobody has ever been
     * here" — about a row the reader is looking at BECAUSE somebody went
     * there, so it can only ever be wrong. Null means the column is absent
     * (a database still at 0093) and the panel then omits the stat.
     */
    totalVisits: row.institute_visit_count ?? null,

    checkinLocation: {
      latitude: row.checkin_lat ?? null,
      longitude: row.checkin_lng ?? null,
      accuracy: row.checkin_accuracy ?? null,
      area: areas?.checkin ?? null,
      /*
       * ⚠ THE REASON ONLY COUNTS WHEN THE FLAG IS SET. The column keeps
       * whatever a rep once typed; `checkin_location_manual` is what says this
       * arrival actually took the escape. Reading the text alone would print a
       * stale sentence under a perfectly located check-in.
       *
       * And "No reason given" rather than null when the flag IS set with no
       * text: the override must be visible, and an empty string would make it
       * disappear. Same wording as the member hub's own presence panel.
       */
      manualReason: row.checkin_location_manual
        ? (row.checkin_manual_reason?.trim() || "No reason given")
        : null,
    },
    checkoutLocation: {
      latitude: row.checkout_lat ?? null,
      longitude: row.checkout_lng ?? null,
      accuracy: row.checkout_accuracy ?? null,
      area: areas?.checkout ?? null,
      // There is no manual check-OUT path: FO012 gates the arrival only.
      manualReason: null,
    },
  };
}

/**
 * "School" / "Coaching" / "Consultant", or null.
 *
 * Falls back to the raw value rather than to null for anything the app does not
 * recognise: `institutes_type_valid` (0001) is a CHECK over three literals, so
 * a fourth could only arrive from a migration this build predates — and a
 * badge reading "tuition" is a better answer than a badge that silently is not
 * there.
 */
function typeLabelOf(type: string | null | undefined): string | null {
  const trimmed = type?.trim();
  if (!trimmed) return null;
  return TYPE_LABELS[trimmed as InstituteType] ?? trimmed;
}

/**
 * What a reader clicked, and therefore what the panel must show.
 *
 * ⚠ `expected` IS THE CONTRACT, AND IT IS CARRIED RATHER THAN RECOMPUTED. The
 * panel renders "N records" from the number that was ON SCREEN, and asserts
 * the rows it got back match it. If the two ever disagree the panel says so
 * out loud instead of quietly showing a different list — a drill-down that
 * silently contradicts the figure it opened from is the one failure that makes
 * a client distrust both numbers with no way to tell which is wrong.
 */
export interface FieldDetailScope {
  /** The panel heading — "Aarav Mehta · 3 Dec 2026", "All reps · the range". */
  title: string;
  /** Null for a TOTAL: every rep in scope, not "no rep filter". */
  rep: string | null;
  from: string;
  to: string;
  /** The figure that was clicked. */
  expected: number;
  /** Show the Rep column — true whenever the panel can span people. */
  multiRep: boolean;
}

/**
 * Where a panel's Download Excel points.
 *
 * ⚠ `campus`, `tl` AND `reps` RIDE ALONG ONLY TO BE IGNORED ON A REP SCOPE,
 * which is the RPC's own rule rather than this function's: with a rep the cell
 * already belongs to them, and re-applying a campus filter could empty a
 * download opened from a visible number. Passed unconditionally so there is
 * one URL shape, and the one place that decides what they mean is the SQL.
 *
 * ⚠ `reps`, NOT `fa_rep`, AND THE DIFFERENCE IS THE NAMESPACE. `fa_*` exists
 * because five reports share ONE url on `/activity` and a bare `from`/`to`
 * there would be the Institute-Wise report's range — see
 * `field-activity-filters.tsx`. This route has a URL of its own, where nothing
 * else is competing for a name, so it keeps the unprefixed vocabulary it was
 * built with (`from`, `to`, `rep`, `campus`, `tl`) and `reps` is the plural of
 * the `rep` already there. The comma-joined VALUE is the same shape `fa_rep`
 * carries, parsed by the same `parseRepIds()`, which is the part that has to
 * match.
 */
export function fieldDetailExportHref(
  scope: Pick<FieldDetailScope, "rep" | "from" | "to">,
  filters: {
    campus?: string | null;
    teamLead?: string | null;
    repIds?: readonly string[];
  },
): string {
  const params = new URLSearchParams({ from: scope.from, to: scope.to });
  if (scope.rep) params.set("rep", scope.rep);
  if (filters.campus) params.set("campus", filters.campus);
  if (filters.teamLead) params.set("tl", filters.teamLead);
  const reps = joinRepIds(filters.repIds);
  if (reps) params.set("reps", reps);
  return `/api/export/field-activity-detail?${params.toString()}`;
}

/**
 * The panel's client-side search.
 *
 * ⚠ IT FILTERS THE VIEW AND NOTHING ELSE. The panel shows "showing N of M"
 * against the unfiltered M, and the Download Excel button exports the whole
 * clicked scope rather than the search result — because the number that was
 * clicked is the contract, and a search that quietly changed what downloaded
 * would break it. Said here because the opposite is the obvious thing to
 * assume.
 *
 * Case-insensitive substring across the text fields a reader would search by.
 * Deliberately NOT the times or the duration: "9" matching every 09:xx arrival
 * is noise, not a result.
 */
export function searchDetailRows(
  rows: readonly FieldActivityDetailView[],
  query: string,
): FieldActivityDetailView[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...rows];
  return rows.filter((row) =>
    [row.repName, row.instituteName, row.purpose, row.status, row.remarks, row.date]
      .join("   ")
      .toLowerCase()
      .includes(needle),
  );
}

/* ------------------------------------------------------------------------- */
/* The reads                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * ⚠ THE CLIENT IS A PARAMETER, NOT CREATED HERE, unlike `getLeadsReport()`.
 * The same read has to be callable from a server component, from a server
 * action and from a test holding a signed-in session of its own, and a module
 * that builds its own client can only ever be the first. It also keeps this
 * file off `server-only`, so the pure helpers above are importable by a test
 * without the alias shim.
 *
 * `SupabaseClient` is the generic, untyped shape on purpose: `rpc()` on the
 * generated-types client would need 0080 in the generated database types, and
 * the types are generated from a database that may not have it yet. The row
 * shapes are asserted at the boundary instead, which is where the RPC's own
 * column list is the contract.
 */
export async function getFieldActivityModel(
  supabase: SupabaseClient,
  filters: FieldActivityFilters,
): Promise<FieldActivityResult> {
  const { data, error } = await supabase.rpc("field_activity_report", {
    p_from: filters.from,
    p_to: filters.to,
    p_campus: filters.campus ?? null,
    p_team_lead: filters.teamLead ?? null,
    // See `repsParam()`: NULL for an empty selection, never `[]`.
    p_reps: repsParam(filters.repIds),
  });

  if (error) {
    logError("field-activity:report", error);
    return { ok: false, error: LOAD_FAILED };
  }

  return {
    ok: true,
    model: buildFieldActivityModel(
      (data ?? []) as FieldActivityRow[],
      filters.from,
      filters.to,
    ),
  };
}

/**
 * The arrivals behind one rep's cells — EXACTLY the rows the grid counted.
 *
 * Returned in the RPC's order (by date, then arrival time) and not re-sorted,
 * for the reason `buildFieldActivityModel()` gives.
 */
export async function getFieldActivityDetail(
  supabase: SupabaseClient,
  { rep, from, to, campus, teamLead, repIds }: FieldActivityDetailArgs,
): Promise<FieldActivityDetailResult> {
  const { data, error } = await supabase.rpc("field_activity_detail", {
    /*
     * ⚠ BOTH, ALWAYS, AND THE RPC DECIDES WHICH WINS. `p_rep` not null is the
     * clicked cell and makes the function ignore every other filter — this
     * module does not branch on that, because deciding it here as well would
     * be two copies of one rule that could disagree about a scope the reader
     * can see on screen. See 0093 §3b.
     */
    p_rep: rep ?? null,
    p_from: from,
    p_to: to,
    p_campus: campus ?? null,
    p_team_lead: teamLead ?? null,
    p_reps: repsParam(repIds),
  });

  if (error) {
    logError("field-activity:detail", error);
    return { ok: false, error: LOAD_FAILED };
  }

  return { ok: true, rows: (data ?? []) as FieldActivityDetailRow[] };
}

export type FieldActivityDetailViewResult =
  | { ok: true; rows: FieldActivityDetailView[] }
  | { ok: false; error: string };

/**
 * The drill-down as the PANEL reads it: the RPC's rows, shaped, with their
 * area names already looked up.
 *
 * ⚠ ONE CACHE READ FOR THE WHOLE PANEL, NOT ONE PER ROW. `areasForWith()` takes
 * every check-in and check-out position in the result and asks `place_cache`
 * once; a per-row lookup would be fifty round trips to show a decoration.
 * Exactly the precedent `activity-report.ts` sets for the member hub's own
 * visit list.
 *
 * ⚠ AND IT NEVER GEOCODES. `/api/place` is the only thing that may ask
 * OpenStreetMap, and only when a rep is attaching a photo. A supervisor opening
 * a drill-down must not spend somebody else's rate limit, so a cell nobody has
 * ever looked up simply has no name and the panel says so beside coordinates
 * that were always the actual record.
 *
 * ⚠ A FAILED CACHE READ IS NOT A FAILED PANEL. `areasForWith()` logs and
 * returns an empty map, so every row renders with its coordinates and
 * "Area unavailable" rather than the drill-down going down over a label.
 *
 * ⚠ THE CLIENT IS A PARAMETER for the same reason `getFieldActivityDetail()`'s
 * is, and here it is load-bearing twice over: the panel calls this from the
 * BROWSER with the anon client, so neither the RPC nor the cache read may
 * assume a server client. See `place-cache-read.ts`.
 */
export async function getFieldActivityDetailView(
  supabase: SupabaseClient,
  args: FieldActivityDetailArgs,
): Promise<FieldActivityDetailViewResult> {
  const result = await getFieldActivityDetail(supabase, args);
  if (!result.ok) return result;

  const areas = await areasForWith(
    supabase,
    result.rows.flatMap((row) => [
      { latitude: row.checkin_lat, longitude: row.checkin_lng },
      { latitude: row.checkout_lat, longitude: row.checkout_lng },
    ]),
  );
  const areaAt = areaReader(areas);

  return {
    ok: true,
    rows: result.rows.map((row) =>
      describeDetailRow(row, {
        checkin: areaAt(row.checkin_lat, row.checkin_lng),
        checkout: areaAt(row.checkout_lat, row.checkout_lng),
      }),
    ),
  };
}
