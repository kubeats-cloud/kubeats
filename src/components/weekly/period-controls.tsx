import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  PERIOD_LABELS,
  PERIOD_NOUN,
  formatPeriodRange,
  periodLabel,
  periodStartOf,
  shiftPeriod,
  type Period,
} from "@/lib/periods";
import { cn } from "@/lib/utils";

/**
 * Picking a period, and stepping through it.
 *
 * Links rather than buttons, and the period and its start both live in the
 * URL: a rep can bookmark or share one, the back button behaves, and the page
 * keeps working before any JavaScript arrives — which on a phone at the back of
 * a school is not hypothetical. It is the same reasoning as WeekNavigator,
 * which serves /team and the week screen at /targets.
 *
 * Switching period keeps you on the same date rather than jumping to today.
 * Looking at last week and tapping Monthly should show the month that week sits
 * in, not this one.
 */
export function PeriodControls({
  period,
  periodStart,
  options,
  member,
  basePath = "/targets",
  extraOptions,
  activeExtra,
  showNavigator = true,
  extraParams,
}: {
  period: Period;
  periodStart: string;
  /**
   * Which periods this screen offers.
   *
   * Only the activity report renders this now, with REPORT_PERIODS. It used to
   * serve the Targets screen too, with a TARGET_PERIODS that no longer exists —
   * a rep commits to a week and to nothing else, and a switcher with one option
   * is not a switcher. Kept general rather than hardcoded to the report: the
   * generality is what let one control serve two screens, and it costs a prop.
   */
  options: readonly Period[];
  /** Carried through so an admin drilling into a rep stays on that rep. */
  member?: string;
  basePath?: string;
  /**
   * Tabs that sit beside the periods but are NOT periods.
   *
   * ⚠ ONLY `/report` PASSES THESE, for Custom and All time — and the reason
   * they arrive as pre-built hrefs rather than as values this component could
   * link to itself is that neither has a period GRID. `periodStartOf()` and
   * `shiftPeriod()` are what every href above is built from, and there is
   * nothing for either to compute for "all time". See `lib/report-range.ts` for
   * the full argument and for why they are not a fourth `REPORT_PERIODS` entry.
   */
  extraOptions?: readonly { value: string; label: string; href: string }[];
  /**
   * Which extra is active, when one is.
   *
   * SET MEANS NO PERIOD IS ACTIVE. Without it, a reader on Custom would see
   * Monthly still highlighted — the period tabs are always rendered (so the way
   * back is one tap) and `period` still holds the grid they would return to, so
   * "which tab looks selected" cannot be read off `period` alone.
   */
  activeExtra?: string;
  /**
   * The prev/next navigator. On by default.
   *
   * Hidden under an extra mode, because there is nothing to step: a custom
   * range has two independent ends and all time has no start. A navigator that
   * silently switched the reader back to a period would be worse than none.
   */
  showNavigator?: boolean;
  /**
   * Anything else already in the URL that must survive a tab or arrow click.
   *
   * `/report`'s institute search (`?q=`) is the only caller. Without this,
   * switching period would silently drop it — the table would widen back out
   * with the search box still showing text, which reads as the filter having
   * broken. Same purpose as `RangeControls`' own `extraParams`.
   */
  extraParams?: Record<string, string>;
}) {
  const href = (nextPeriod: Period, nextStart: string) => {
    const params = new URLSearchParams({
      period: nextPeriod,
      start: nextStart,
    });
    if (member) params.set("member", member);
    for (const [key, value] of Object.entries(extraParams ?? {})) {
      params.set(key, value);
    }
    return `${basePath}?${params.toString()}`;
  };

  return (
    <div className="mb-4 space-y-2">
      <div className="bg-card border-border flex flex-wrap gap-1 rounded-lg border p-1">
        {options.map((option) => (
          <Button
            key={option}
            asChild
            variant={
              option === period && activeExtra === undefined ? "default" : "ghost"
            }
            className={cn("h-10 min-w-20 flex-1")}
          >
            <Link
              href={href(option, periodStartOf(option, periodStart))}
              aria-current={
                option === period && activeExtra === undefined ? "page" : undefined
              }
            >
              {PERIOD_LABELS[option]}
            </Link>
          </Button>
        ))}
        {extraOptions?.map((option) => (
          <Button
            key={option.value}
            asChild
            variant={option.value === activeExtra ? "default" : "ghost"}
            className={cn("h-10 min-w-20 flex-1")}
          >
            <Link
              href={option.href}
              aria-current={option.value === activeExtra ? "page" : undefined}
            >
              {option.label}
            </Link>
          </Button>
        ))}
      </div>

      {showNavigator && (
        <div className="bg-card border-border flex items-center justify-between gap-2 rounded-lg border p-2">
          <Button asChild variant="ghost" className="size-11 shrink-0">
            <Link
              href={href(period, shiftPeriod(period, periodStart, -1))}
              aria-label={`Previous ${PERIOD_NOUN[period]}`}
            >
              <ChevronLeftIcon className="size-5" aria-hidden />
            </Link>
          </Button>

          <div className="min-w-0 text-center">
            <p className="truncate text-sm font-semibold">
              {formatPeriodRange(period, periodStart)}
            </p>
            <p className="text-muted-foreground text-xs">
              {periodLabel(period, periodStart)}
              {period === "weekly" ? " · Monday to Saturday" : ""}
            </p>
          </div>

          <Button asChild variant="ghost" className="size-11 shrink-0">
            <Link
              href={href(period, shiftPeriod(period, periodStart, 1))}
              aria-label={`Next ${PERIOD_NOUN[period]}`}
            >
              <ChevronRightIcon className="size-5" aria-hidden />
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}
