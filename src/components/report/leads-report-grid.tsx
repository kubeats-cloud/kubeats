"use client";

import { Card, CardContent } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { LeadsReportTable } from "@/components/report/leads-report-table";
import {
  leadsReportGroups,
  type LeadsReportV2Model,
} from "@/lib/leads-report-v2";
import type { LeadDrillScope } from "@/lib/leads-drilldown";

/**
 * Every rep's card, and the one column set they all share.
 *
 * ⚠ THE BANDS ARE BUILT ONCE, HERE, AND HANDED TO EVERY TABLE. That is the
 * UNION rule made structural: `leadsReportGroups()` reads the model's discovered
 * key set, which came from EVERY row rather than from one rep's, so two cards
 * carry identical columns and can be read side by side — on paper especially,
 * where a rep may land on a sheet of their own and a reader comparing two cards
 * would otherwise be comparing two different column sets without being told.
 * Computing it per card inside `LeadsReportTable` is the change that looks like
 * a tidy-up and silently breaks that.
 *
 * ⚠ ONE `CollapsibleSection` PER REP, FOLDED FOR NOBODY BY DEFAULT. The brief's
 * rule is "don't show more than one large table at once"; with twenty-plus
 * columns and a card per rep that becomes real, and the control is per card so a
 * supervisor can collapse the reps they are not reading without losing the ones
 * they are. `defaultCollapsed` is deliberately NOT set: a report that opens
 * entirely folded makes a reader click once per rep before seeing a single
 * figure, and the printout would come out empty — `hidden` is `display: none`
 * and paper has no way to expand it.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. The page's
 * header, the summary tiles, the grand total and the filter bar are all still
 * server-rendered; only the cards and (from pass 3) the sheet ship as client
 * code. The model is plain serialisable data, so crossing the boundary costs
 * the payload and nothing else.
 */
export function LeadsReportGrid({
  model,
  onOpen,
}: {
  model: LeadsReportV2Model;
  /**
   * Open the drill-down for what was clicked.
   *
   * Optional, and null disables every count: the table stays correct and simply
   * offers no doors — the same contract `FieldActivityTable` documents for its
   * own `onOpen`, and what a future print-only or read-only view would pass.
   */
  onOpen?: ((scope: LeadDrillScope) => void) | null;
}) {
  const groups = leadsReportGroups(model);

  return (
    /*
      ⚠ `data-print-expand` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
      `CollapsibleSection` hides its children with the `hidden` ATTRIBUTE,
      which is `display: none` — and a printer honours that exactly as a
      screen does. So a reader who minimises a rep and then prints gets the
      rep's NAME and no table, with nothing on the sheet to say a table was
      ever there: the worst kind of missing data, because it looks like a
      finished document. The `[data-print-expand] [hidden]` rule in
      globals.css un-hides them, and it is opt-in rather than global because
      `hidden` is also how half the app says "not now" — a closed dialog, an
      inactive tab, the second shell of every Combobox — and un-hiding all of
      that on paper would print it on top of the content.

      The Target-vs-Achievement report carries the same attribute for the same
      reason. Not setting `defaultCollapsed` is the first half of the
      guarantee; this is the half that holds after somebody has touched the
      control.
    */
    <div className="space-y-6" data-print-expand>
      {model.reps.map((rep) => (
        // `data-print-block` keeps a rep's sources on one sheet where they fit
        // — see the `break-inside` rule in globals.css.
        <Card key={rep.repId} data-print-block>
          <CardContent className="p-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
              <p className="text-[15px] font-semibold tracking-tight">
                {rep.repName}
              </p>
              <p className="text-muted-foreground text-xs tabular-nums">
                {rep.total.toLocaleString("en-IN")}{" "}
                {rep.total === 1 ? "lead" : "leads"} · {rep.sources.length}{" "}
                {rep.sources.length === 1 ? "source" : "sources"}
              </p>
            </div>

            <div className="px-4 pb-4">
              <CollapsibleSection
                label={`${rep.repName}'s sources`}
                hideLabel="Minimise"
                showLabel="Show sources"
              >
                <LeadsReportTable
                  rep={rep}
                  groups={groups}
                  caption={`${rep.repName}: leads by source, with the payment split, the verification buckets, counsellor status and form initiation`}
                  onOpen={onOpen ?? null}
                />
              </CollapsibleSection>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
