import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { summaryCards, type TargetTone } from "@/lib/lead-target-report";
import type { LeadTargetModel } from "@/lib/lead-targets";

/**
 * Overall Performance Summary — two cards, Forms and Admissions.
 *
 * ⚠ IT COMPUTES NOTHING. `summaryCards()` in `lead-target-report.ts` builds
 * both cards out of the model's own totals, and the model's percentages are
 * total ÷ total rather than an average of the reps' — `sealTotals()` explains
 * why with a worked example. This file chooses colours and draws a bar.
 *
 * ⚠ THE BAR IS CAPPED AND THE NUMBER IS NOT, which looks like a bug and is the
 * design. A rep who beat their target is the most interesting figure in the
 * report, so 140% is printed as 140%; a bar at 140% of its own track is a bar
 * that has pushed the card's layout sideways. `barWidth()` owns the cap and
 * `pctLabel()` owns the refusal to clamp the text.
 */

/** The bar's fill, per band. `Progress` takes the indicator class directly. */
const TONE_BAR: Record<TargetTone, string> = {
  done: "bg-success",
  mid: "bg-warning",
  low: "bg-danger",
  // Nothing committed to, so nothing going badly: grey rather than red.
  none: "bg-neutral",
};

const TONE_TEXT: Record<TargetTone, string> = {
  done: "text-success-subtle-foreground",
  mid: "text-warning-subtle-foreground",
  low: "text-danger-subtle-foreground",
  none: "text-muted-foreground",
};

export function TargetSummaryCards({ model }: { model: LeadTargetModel }) {
  return (
    <div className="mb-6 grid gap-4 sm:grid-cols-2">
      {summaryCards(model).map((card) => (
        <Card key={card.key} data-print-block>
          <CardContent className="space-y-3 pt-6">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {card.title}
            </p>
            <p className="text-3xl font-semibold tabular-nums">
              {card.headline}
            </p>
            <p className={cn("text-sm font-medium", TONE_TEXT[card.tone])}>
              {card.caption}
            </p>
            <Progress
              value={card.width}
              indicatorClassName={TONE_BAR[card.tone]}
              /*
               * The accessible name carries the REAL figures, not the capped
               * width: a screen reader reading "100%" at 140% would be told
               * something untrue by the one attribute it has to go on.
               */
              aria-label={`${card.title}: ${card.achieved} of ${card.target}${
                card.pct === null ? "" : `, ${card.pct}%`
              }`}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
