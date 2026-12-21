"use client";

import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { RegisteredInstitutesDrilldown } from "@/components/report/registered-institutes-drilldown";
import { RegisteredInstitutesRepSummary } from "@/components/report/registered-institutes-rep-summary";
import { RegisteredInstitutesTable } from "@/components/report/registered-institutes-table";
import {
  figure,
  type RegisteredInstituteRow,
  type RegisteredInstitutesDrillScope,
  type RepSummaryRow,
} from "@/lib/registered-institutes";
import type {
  RegisteredInstitutesFilters,
  RegisteredInstitutesSortState,
} from "@/lib/validation/registered-institutes-filters";

/**
 * The two tables and the panel they open.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. The page's
 * header, the summary cards, the filter bar, the pager and the reconciliation
 * notice are all still server-rendered; only the two tables and the drill-down
 * ship as client code. The rows are plain serialisable data, so crossing the
 * boundary costs the payload and nothing else.
 *
 * ⚠ THE DRILL-DOWN'S STATE LIVES HERE RATHER THAN IN EITHER TABLE. Both the
 * Representative-Wise Summary's cells and (later) anything else that wants to
 * open a list hand the same `scope` upwards, and the panel is mounted once
 * beside them — so there is one panel and one piece of state, and closing it
 * cannot leave a second copy open behind it.
 *
 * ⚠ ONE `CollapsibleSection` PER TABLE, FOLDED FOR NOBODY BY DEFAULT. The
 * client's section 7 asks for Minimise/Expand; `defaultCollapsed` is
 * deliberately NOT set, because a report that opens entirely folded makes a
 * reader click twice before seeing a single figure, and the printout would come
 * out empty — `hidden` is `display: none` and paper has no way to expand it.
 *
 * ⚠ `data-print-expand` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
 * `CollapsibleSection` hides its children with the `hidden` ATTRIBUTE, which a
 * printer honours exactly as a screen does. So a reader who minimises the main
 * table and then prints gets a heading and no table, with nothing on the sheet
 * to say a table was ever there: the worst kind of missing data, because it
 * looks like a finished document. The `[data-print-expand] [hidden]` rule in
 * globals.css un-hides them, and it is opt-in rather than global because
 * `hidden` is also how half the app says "not now" — a closed dialog, an
 * inactive tab, the second shell of every Combobox.
 */
export function RegisteredInstitutesView({
  rows,
  reps,
  grandTotal,
  sort,
  sortHrefs,
  filters,
  rpcArgs,
  total,
}: {
  rows: readonly RegisteredInstituteRow[];
  reps: readonly RepSummaryRow[];
  grandTotal: {
    schools: number;
    coaching: number;
    consultants: number;
    total: number;
  };
  sort: RegisteredInstitutesSortState;
  /**
   * Prebuilt sort links, by sort key.
   *
   * ⚠ DATA RATHER THAN A FUNCTION, because a server page cannot hand a function
   * to a client component. The page builds them from the one URL builder, so
   * there is no second builder here to drift from it — the same arrangement
   * `CustomisableGrid` uses for `sortHrefs`.
   */
  sortHrefs: Record<string, string>;
  filters: RegisteredInstitutesFilters;
  rpcArgs: Record<string, unknown>;
  /** How many institutes match, for the main table's own caption. */
  total: number;
}) {
  const [scope, setScope] = useState<RegisteredInstitutesDrillScope | null>(
    null,
  );

  return (
    <div className="space-y-6" data-print-expand>
      {/*
        ⚠ THE REPRESENTATIVE-WISE SUMMARY COMES FIRST, which is the client's own
        order and also the right one: it is the small table, it is the one whose
        figures a supervisor reads before anything else, and its cells are the
        way into the big one.
      */}
      <Card data-print-block>
        <CardContent className="p-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
            <p className="text-[15px] font-semibold tracking-tight">
              Representative-Wise Summary
            </p>
            <p className="text-muted-foreground text-xs tabular-nums">
              {figure(grandTotal.total)}{" "}
              {grandTotal.total === 1 ? "institute" : "institutes"} ·{" "}
              {reps.filter((rep) => !rep.unassigned).length}{" "}
              {reps.filter((rep) => !rep.unassigned).length === 1
                ? "representative"
                : "representatives"}
            </p>
          </div>
          <div className="px-4 pb-4">
            <CollapsibleSection
              label="Representative-Wise Summary"
              hideLabel="Minimise"
              showLabel="Expand"
            >
              <RegisteredInstitutesRepSummary
                reps={reps}
                grandTotal={grandTotal}
                onOpen={setScope}
              />
              <p className="text-muted-foreground mt-3 text-xs">
                Every count opens the matching institutes. Campus here is the
                representative&rsquo;s own; the table below shows each
                institute&rsquo;s campus, and the two differ when an admin has
                reassigned an institute across campuses &mdash; reassignment
                moves who owns an institute, never where it sits.
              </p>
            </CollapsibleSection>
          </div>
        </CardContent>
      </Card>

      <Card data-print-block>
        <CardContent className="p-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
            <p className="text-[15px] font-semibold tracking-tight">
              Registered Institutes
            </p>
            <p className="text-muted-foreground text-xs tabular-nums">
              {figure(total)} matching
            </p>
          </div>
          <div className="px-4 pb-4">
            <CollapsibleSection
              label="Registered institutes"
              hideLabel="Minimise"
              showLabel="Expand"
            >
              <RegisteredInstitutesTable
                rows={rows}
                sort={sort}
                sortHrefFor={(key) => sortHrefs[key] ?? ""}
                caption="Every registered institute with its full registration detail, consolidated Class 11 and Class 12 streams, and current status"
              />
            </CollapsibleSection>
          </div>
        </CardContent>
      </Card>

      <RegisteredInstitutesDrilldown
        scope={scope}
        filters={filters}
        rpcArgs={rpcArgs}
        onClose={() => setScope(null)}
      />
    </div>
  );
}
