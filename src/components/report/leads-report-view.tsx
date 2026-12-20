"use client";

import { useState } from "react";

import { LeadsReportGrid } from "@/components/report/leads-report-grid";
import { LeadsReportTotals } from "@/components/report/leads-report-totals";
import { LeadsDrilldownPanel } from "@/components/report/leads-drilldown-panel";
import type { LeadsReportV2Model } from "@/lib/leads-report-v2";
import type { LeadDrillScope } from "@/lib/leads-drilldown";

/**
 * The grid, the grand total, and the one piece of state they share.
 *
 * ⚠ THIS COMPONENT EXISTS ONLY TO HOLD THE OPEN SCOPE, and that is worth
 * stating because the obvious alternative is worse. Closing the drill-down must
 * leave the report's filters, its collapsed cards and both scroll positions
 * exactly as they were, so the panel cannot be a route — and a count deep
 * inside a rep's table has to reach it somehow. One `useState` here and a
 * callback down each side is the whole mechanism: no context, no store, no URL.
 * `FieldActivityGrid` is the same component for the same reason.
 *
 * ⚠ THE GRAND TOTAL OPENS THE SAME PANEL AS A CELL. Both hand up a
 * `LeadDrillScope`, and the only difference is `rep: null` — which
 * `lead_rows()` reads as "every rep the caller supervises", not as "no rep
 * filter". That is what makes a grand-total drill-down list exactly the
 * distinct set the headline counted.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. The page
 * header, the summary tiles and the notes are still server-rendered; only the
 * cards, the totals table and the sheet ship as client code. The model is plain
 * serialisable data, so crossing the boundary costs the payload and nothing
 * else.
 *
 * `filters` reaches the panel UNCHANGED from the page. A drill-down opened
 * while a filter is applied must list the rows that filter COUNTED; passing
 * anything else here would make the panel and the figure it opened from
 * disagree, which is the one failure the whole feature is built to avoid.
 */
export function LeadsReportView({
  model,
  filters = {},
  filterParams = [],
  repFiltered = false,
}: {
  model: LeadsReportV2Model;
  /** The report's filters, as `lead_rows()`' own argument names. */
  filters?: Record<string, unknown>;
  /** The same filters as URL pairs, for the panel's download. */
  filterParams?: readonly (readonly [string, string])[];
  /**
   * Whether a rep or team-lead filter is narrowing the cards.
   *
   * ⚠ IT SUPPRESSES THE "counted under more than one rep" COUNT, and that is
   * not cosmetic. `multi_rep_leads` counts supervised reps per source, which
   * the rep filter narrows through `p_sources` but NOT by rep — so under one
   * it counts reps whose cards are not on screen and would explain a gap the
   * reader cannot see.
   */
  repFiltered?: boolean;
}) {
  const [scope, setScope] = useState<LeadDrillScope | null>(null);

  return (
    <>
      <LeadsReportGrid model={model} onOpen={setScope} />
      <LeadsReportTotals
        model={model}
        onOpen={setScope}
        repFiltered={repFiltered}
      />
      <LeadsDrilldownPanel
        scope={scope}
        filters={filters}
        filterParams={filterParams}
        onClose={() => setScope(null)}
      />
    </>
  );
}
