"use client";

import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import {
  VisitActivityDrilldown,
  type VisitActivityScope,
} from "@/components/report/visit-activity-drilldown";
import { VisitActivityTable } from "@/components/report/visit-activity-table";
import type { VisitActivityRow } from "@/lib/visit-activity-report";
import type { VisitActivityFilters } from "@/lib/validation/visit-activity-filters";

/**
 * The table and the panel it opens.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. The page's
 * header, the filter bar, the download button, the applied-filters line and the
 * counts are all still server-rendered; only the table and the drill-down ship
 * as client code. The rows are plain serialisable data, so crossing the boundary
 * costs the payload and nothing else.
 *
 * ⚠ THE DRILL-DOWN'S STATE LIVES HERE RATHER THAN IN THE TABLE. The panel is
 * mounted once beside it, so there is one panel and one piece of state, and
 * closing it cannot leave a second copy open behind it. It is the same
 * arrangement `RegisteredInstitutesView` uses, for the same reason.
 */
export function VisitActivityView({
  rows,
  total,
  filters,
}: {
  rows: readonly VisitActivityRow[];
  /** How many institutes match, for the table's own caption line. */
  total: number;
  filters: VisitActivityFilters;
}) {
  const [scope, setScope] = useState<VisitActivityScope | null>(null);

  return (
    <>
      <Card>
        <CardContent className="p-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
            <p className="text-[15px] font-semibold tracking-tight">
              Institute-wise visit history
            </p>
            <p className="text-muted-foreground text-xs tabular-nums">
              {total} {total === 1 ? "institute" : "institutes"}
            </p>
          </div>
          <div className="px-4 pb-4">
            <VisitActivityTable
              rows={rows}
              caption="Every institute you have visited, with each visit's date, the latest visit's status, your first check-in, your last check-out and what is owed next"
              onOpen={(row) =>
                setScope({
                  institute: row.id,
                  name: row.name,
                  expected: row.totalVisits,
                })
              }
            />
          </div>
        </CardContent>
      </Card>

      <VisitActivityDrilldown
        scope={scope}
        filters={filters}
        onClose={() => setScope(null)}
      />
    </>
  );
}
