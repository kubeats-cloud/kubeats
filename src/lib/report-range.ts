/**
 * `/report`'s date-range modes: the three period tabs, plus Custom and All time.
 *
 * ⚠ THIS IS NOT A FOURTH `REPORT_PERIODS` ENTRY, AND THAT IS THE WHOLE REASON
 * THE MODULE EXISTS.
 *
 * `REPORT_PERIODS` in `lib/periods.ts` is the vocabulary of things that have a
 * period GRID — a start that snaps onto a day, a month or a year, a `shiftPeriod`
 * that steps one unit back and forward, a `periodStartOf` that is idempotent.
 * `periods.test.ts` asserts the list is exactly `["daily","monthly","yearly"]`
 * and that every member of it answers all three of those questions.
 *
 * Custom and All time answer NONE of them. A custom range has two independent
 * ends and no grid to snap to; "all time" has no start at all, so there is
 * nothing for a navigator to step through. Adding either to `Period` would mean
 * writing a `periodStartOf("custom", …)` and a `shiftPeriod("all", …)` that
 * could only lie. So they live here, in a mode vocabulary layered ON TOP of the
 * periods — `mode` is what the URL carries and what the tabs render, and three
 * of its five values delegate straight to `periods.ts` unchanged.
 *
 * The practical consequence, and the thing to preserve: `?period=daily`,
 * `?period=monthly` and `?period=yearly` behave EXACTLY as they did before this
 * module existed, down to the snapping of a hand-edited `?start=`. Only the two
 * new values take the new path.
 */

import { todayISO } from "@/lib/dates";
import {
  REPORT_PERIODS,
  isReportPeriod,
  normalisePeriodStart,
  periodRange,
  type ReportPeriod,
} from "@/lib/periods";

/**
 * The five values `?period=` accepts.
 *
 * The first three are `REPORT_PERIODS`, spread rather than retyped so the two
 * lists cannot drift: a period added there becomes a mode here for free, and a
 * mode is never silently a period that the helpers below cannot grid.
 */
export const REPORT_RANGE_MODES = [
  ...REPORT_PERIODS,
  "custom",
  "all",
] as const;

export type ReportRangeMode = (typeof REPORT_RANGE_MODES)[number];

export const REPORT_MODE_LABELS: Record<ReportRangeMode, string> = {
  daily: "Daily",
  monthly: "Monthly",
  yearly: "Yearly",
  custom: "Custom",
  all: "All time",
};

/**
 * The mode an unparameterised `/report` lands on. Unchanged by this module.
 *
 * Typed as a `ReportPeriod` rather than a `ReportRangeMode`, deliberately: it
 * is the FALLBACK, and every fallback path hands it to `periodRange()` and
 * `normalisePeriodStart()`, which only accept a gridded period. Widening the
 * type would make the compiler accept a default of "custom" or "all" — neither
 * of which has a grid for those helpers to compute against — and the error
 * would surface as a runtime range of `undefined`, not as a type error.
 */
export const DEFAULT_REPORT_MODE: ReportPeriod = "monthly";

export function isReportRangeMode(value: unknown): value is ReportRangeMode {
  return (
    typeof value === "string" &&
    (REPORT_RANGE_MODES as readonly string[]).includes(value)
  );
}

/** Whether this mode delegates to the period grid in `periods.ts`. */
export function isGriddedMode(mode: ReportRangeMode): mode is ReportPeriod {
  return isReportPeriod(mode);
}

/**
 * ⚠ THE EARLIEST YEAR A TYPED DATE MAY NAME.
 *
 * A `type="date"` input hands back `0026-11-02` when somebody types "26" into
 * the year box — four characters, a real calendar date, and nineteen centuries
 * before this company existed. It passes every pattern and calendar check, and
 * the report it produces is empty. An empty report looks exactly like a quiet
 * month, so the reader's conclusion is "nobody did anything" rather than "I
 * mistyped the year", and nothing on the screen says otherwise.
 *
 * The same constant, for the same reason, as the Daily Field Activity report's
 * `MIN_FIELD_YEAR` — and deliberately a SEPARATE declaration rather than an
 * import: that one is a ceiling on a staff report's own URL vocabulary, and
 * coupling the two would mean a change to either silently moved the other.
 * `report-range.test.ts` pins this one.
 */
export const MIN_REPORT_YEAR = 2000;

/** A real calendar date in `YYYY-MM-DD`, no earlier than `MIN_REPORT_YEAR`. */
export function parseReportDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;

  const [y, m, d] = trimmed.split("-").map(Number);
  if (y < MIN_REPORT_YEAR) return null;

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

export interface ResolvedReportRange {
  /** The mode actually used, which is not always the one asked for. */
  mode: ReportRangeMode;
  /**
   * The period-grid start, always present and always snapped.
   *
   * Carried even for `custom` and `all` so the three period tabs still have a
   * date to link to: a reader who looks at August, switches to Custom and then
   * taps Monthly should land back in August rather than in the current month.
   */
  periodStart: string;
  /**
   * The inclusive range to count over, or NULL for all time.
   *
   * Null rather than a fabricated pair of sentinel dates — see
   * `ActivityReport.range` for why "0001-01-01 to 9999-12-31" would be a range
   * nobody chose appearing in a heading and in a filename.
   */
  range: { start: string; end: string } | null;
  /** The two custom inputs as the controls should re-render them. */
  from: string;
  to: string;
  /**
   * Set when the URL asked for something that was not honoured, so the screen
   * can say so rather than quietly showing a different range than the one in
   * the address bar. Null on every ordinary request.
   */
  notice: string | null;
}

/**
 * The URL's range parameters, resolved to a mode and a pair of dates.
 *
 * ⚠ IT ALWAYS RETURNS SOMETHING USABLE. Every failure path falls back to the
 * default month WITH a notice, because the one outcome this must never produce
 * is an empty report that reads like a quiet month. See `MIN_REPORT_YEAR`.
 *
 * `today` is a parameter so the whole thing is testable at a fixed date, and so
 * the SERVER decides the calendar day — the app's one definition of "today" is
 * `todayISO()`, the Asia/Kolkata day the database agrees with through
 * `app_today()`, and reading a browser's own zone could put the report a day
 * out either side of midnight.
 *
 * FROM/TO ARE ONLY READ UNDER `custom`, the same rule `resolveFieldRange()`
 * states: a gridded mode computes its own pair, so a stale `?from=` left on the
 * URL by a previous custom search cannot quietly override "Monthly".
 */
export function resolveReportRange(
  raw: { period?: string; start?: string; from?: string; to?: string },
  today: string = todayISO(),
): ResolvedReportRange {
  const mode = isReportRangeMode(raw.period) ? raw.period : DEFAULT_REPORT_MODE;

  /*
   * The grid start, for every mode.
   *
   * `normalisePeriodStart` needs a gridded period to snap against, and under
   * `custom`/`all` there isn't one — so the DEFAULT period's grid is used,
   * which is what the Monthly tab will link to. A hand-edited `?start=` is
   * still snapped and still falls back to the current period for nonsense,
   * exactly as before.
   */
  const gridPeriod: ReportPeriod = isGriddedMode(mode) ? mode : DEFAULT_REPORT_MODE;
  const periodStart = normalisePeriodStart(gridPeriod, raw.start);

  if (mode === "all") {
    return { mode, periodStart, range: null, from: "", to: "", notice: null };
  }

  if (mode !== "custom") {
    // The untouched path: exactly `periodRange(period, periodStart)`, as it has
    // always been. No from/to is read and none is echoed back.
    return {
      mode,
      periodStart,
      range: periodRange(mode, periodStart),
      from: "",
      to: "",
      notice: null,
    };
  }

  // --- custom ---------------------------------------------------------------
  const fallback = (notice: string | null): ResolvedReportRange => ({
    mode: DEFAULT_REPORT_MODE,
    periodStart: normalisePeriodStart(DEFAULT_REPORT_MODE, today),
    range: periodRange(DEFAULT_REPORT_MODE, normalisePeriodStart(DEFAULT_REPORT_MODE, today)),
    from: "",
    to: "",
    notice,
  });

  const from = parseReportDate(raw.from);
  const to = parseReportDate(raw.to);

  /*
   * BOTH ENDS ARE REQUIRED under Custom, unlike the optional range on
   * `/institutes`. The difference is what the mode MEANS: there, no range is
   * the normal state and a window is what the reader asks for, so one bound is
   * a real question. Here the reader has explicitly chosen "Custom", so a
   * half-filled pair is a form in progress — and answering it with "everything
   * since 1 April" under a heading saying Custom would be a different report
   * than the one being typed.
   *
   * No notice, because nothing was refused: the control is simply not finished,
   * and the default month is a readable thing to be looking at meanwhile.
   */
  if (!from && !to && !raw.from && !raw.to) return fallback(null);

  if (!from || !to) {
    /*
     * One end present and the other missing or unparseable. THIS is where the
     * mistyped year lands — `0026-11-02` parses as a date and is rejected by
     * MIN_REPORT_YEAR, so the reader has to be told, or they are looking at
     * this month while the address bar says something else entirely.
     */
    const offending = [raw.from, raw.to].find(
      (value) => typeof value === "string" && value !== "" && !parseReportDate(value),
    );
    if (offending !== undefined) {
      return fallback(
        `“${offending}” is not a date we can report on. Showing this month instead.`,
      );
    }
    return fallback("Choose both a From and a To date. Showing this month instead.");
  }

  if (from > to) {
    return fallback(
      "The From date has to be on or before the To date. Showing this month instead.",
    );
  }

  return { mode, periodStart, range: { start: from, end: to }, from, to, notice: null };
}
