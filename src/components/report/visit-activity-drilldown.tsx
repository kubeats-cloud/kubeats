"use client";

import { useEffect, useState } from "react";
import { TriangleAlertIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { createClient } from "@/lib/supabase/client";
import {
  MISSING,
  dateText,
  dateTimeText,
  getVisitActivityReport,
  visitActivityLabel,
  type VisitActivityVisit,
} from "@/lib/visit-activity-report";
import type { VisitActivityFilters } from "@/lib/validation/visit-activity-filters";

/**
 * The individual visits behind one clicked Total Visits.
 *
 * ⚠ REACT STATE, NOT A ROUTE. Closing the panel must leave the report's
 * filters, its page and its two scroll positions exactly as they were — so this
 * is a Sheet over the page, opened by a callback, and nothing it does touches
 * the URL. A `router.push` would re-run the server page, rebuild a ten-column
 * grid and land the reader at the top of it. `RegisteredInstitutesDrilldown` and
 * `LeadsDrilldownPanel` both record the same decision for the same reason.
 *
 * ⚠ THROUGH THE SAME RPC AND THE SAME FILTERS THE GRID READ, with `p_institute`
 * set. The list and the figure that opened it therefore come from ONE definition
 * of "which visits count" — migration 0106's `completed` CTE, which the count
 * and this list both read. A second query would be a second definition, and the
 * day one of them was edited the panel would list a different set from the number
 * above it.
 *
 * ⚠ IT FETCHES FROM THE BROWSER, and that is safe for the same reason the screen
 * is: 0106's function is SECURITY INVOKER, guards on `is_rep()`, derives the rep
 * from `auth.uid()` and takes no member id — so the browser's ANON-key session
 * can only ever ask about itself. There is no elevated key on this path.
 *
 * ⚠ THE COUNT IS CHECKED AGAINST THE NUMBER THAT WAS CLICKED. A drill-down that
 * disagrees with its own figure is worse than none: a reader sees two plausible
 * numbers and nothing says which is wrong. So the clicked figure travels in
 * `scope.expected` and the panel SAYS SO when `visitCount` does not match,
 * rather than quietly rendering a different list.
 *
 * ⚠ A LIST OF DEFINITION LISTS, NOT A TABLE. A table inside a sheet on a phone
 * is a horizontal scroll inside a vertical one; a `<dl>` per visit is the shape
 * the rest of this app's detail panels use and it reads at any width.
 */

export interface VisitActivityScope {
  institute: string;
  name: string;
  /** The Total Visits figure that was clicked. */
  expected: number;
}

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; visits: VisitActivityVisit[]; count: number };

const LOADING: Phase = { phase: "loading" };

export function VisitActivityDrilldown({
  scope,
  filters,
  onClose,
}: {
  /** Null when nothing is open — the Sheet stays closed and nothing fetches. */
  scope: VisitActivityScope | null;
  /** The report's own filters, so the panel narrows exactly as the row did. */
  filters: VisitActivityFilters;
  onClose: () => void;
}) {
  /**
   * ⚠ THE STATE CARRIES THE KEY IT BELONGS TO, AND NOTHING IS RESET BY AN
   * EFFECT. The obvious shape — a `setState` at the top of the fetch effect to
   * clear the last institute's visits — is a cascading render on every click and
   * is what `react-hooks/set-state-in-effect` warns about. Stamping the result
   * with the key it was produced for and comparing during render gets the same
   * behaviour with no extra pass: click another row, `key` changes, the last
   * row's visits stop matching, and the panel reads as loading again — derived,
   * not re-assigned. The shape is `RegisteredInstitutesDrilldown`'s.
   *
   * ⚠ THE FILTERS ARE PART OF THE KEY, NOT ONLY THE INSTITUTE. Applying a filter
   * navigates to this same route, so the table keeps its place in the tree and
   * this panel keeps its `scope` — it can therefore still be open when the
   * reader's selection changes underneath it. Keyed on the institute alone the
   * effect would not refetch, and the panel would go on showing visits from a
   * date range that is no longer applied.
   */
  const key = scope
    ? `${scope.institute}|${filters.q}|${filters.type}|${filters.status}|${filters.from}|${filters.to}`
    : null;

  const [loaded, setLoaded] = useState<{ key: string; phase: Phase } | null>(
    null,
  );

  const state: Phase = loaded && loaded.key === key ? loaded.phase : LOADING;

  useEffect(() => {
    if (!scope || !key) return;
    let live = true;

    void (async () => {
      const result = await getVisitActivityReport(
        createClient(),
        filters,
        scope.institute,
      );
      // The reader may have closed the panel or clicked another row while this
      // was in flight; writing then would show one request's visits under
      // another's heading. The key check during render would catch it too — this
      // just avoids the pointless state write.
      if (!live) return;
      setLoaded({
        key,
        phase: result.ok
          ? {
              phase: "ready",
              visits: result.data.visits,
              count: result.data.visitCount ?? result.data.visits.length,
            }
          : { phase: "error", message: result.error },
      });
    })();

    return () => {
      live = false;
    };
    /*
     * `key` alone. `scope` and `filters` are rebuilt on every render of the page
     * above, and depending on either would refetch for ever; `key` is derived
     * from both and is the only thing that changes the query.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const visits = state.phase === "ready" ? state.visits : [];
  const count = state.phase === "ready" ? state.count : 0;
  const mismatch = state.phase === "ready" && scope !== null && count !== scope.expected;

  return (
    <Sheet open={scope !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        /*
         * `data-[side=right]:w-full`, NOT a bare `w-full`. The primitive sizes a
         * right-hand sheet with `data-[side=right]:w-3/4`, and tailwind-merge
         * treats a base utility and a variant of it as different keys — so a
         * plain `w-full` loses to that variant and the phone gets a 75%-wide
         * sheet with the report showing through beside it. `FieldActivityPanel`
         * learned this one.
         */
        className="gap-0 p-0 data-[side=right]:w-full sm:data-[side=right]:max-w-2xl"
      >
        <SheetHeader className="border-b">
          <SheetTitle className="pr-10">{scope?.name ?? "Visits"}</SheetTitle>
          <SheetDescription>
            {state.phase === "loading"
              ? "Loading…"
              : state.phase === "error"
                ? "Could not load these visits."
                : `${count} completed ${count === 1 ? "visit" : "visits"}`}
          </SheetDescription>
        </SheetHeader>

        {mismatch && (
          /*
            ⚠ THE PANEL SAYS SO WHEN IT DISAGREES WITH THE NUMBER THAT WAS
            CLICKED. This should never render — the figure and this list are the
            same `count(*)` over the same CTE — and that is exactly why it is here
            rather than trusted: the failure it guards is silent, and a reader who
            spots it has no way to tell which of the two figures is right.
          */
          <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground m-4 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              This panel lists {count} visit{count === 1 ? "" : "s"} but the
              report counted {scope?.expected ?? 0}. Please report this — the two
              should always agree.
            </span>
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {state.phase === "loading" && (
            <p className="text-muted-foreground text-sm">Loading visits…</p>
          )}

          {state.phase === "error" && (
            <p className="text-danger text-sm">{state.message}</p>
          )}

          {state.phase === "ready" && visits.length === 0 && (
            <p className="text-muted-foreground text-sm">
              No completed visit matches the report&rsquo;s current filters.
            </p>
          )}

          {state.phase === "ready" && visits.length > 0 && (
            <ol className="space-y-3">
              {visits.map((visit, index) => (
                <li
                  key={visit.id}
                  className="border-border bg-card rounded-md border p-3"
                >
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <p className="text-sm font-semibold">
                      {/*
                        NUMBERED, because two visits on one date are an ordinary
                        thing here — migration 0033 dropped the one-visit-per-day
                        rule — and two cards with the same date and nothing else
                        to tell them apart would read as a duplicate.
                      */}
                      {index + 1}. {dateText(visit.date)}
                    </p>
                    {visit.status ? (
                      <Badge variant="neutral">{visit.status}</Badge>
                    ) : (
                      <span className="text-muted-foreground text-xs italic">
                        {MISSING}
                      </span>
                    )}
                  </div>

                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Activity</dt>
                    <dd>{visitActivityLabel(visit)}</dd>

                    <dt className="text-muted-foreground">Checked in</dt>
                    <dd>{dateTimeText(visit.checkinAt)}</dd>

                    <dt className="text-muted-foreground">Checked out</dt>
                    <dd>{dateTimeText(visit.checkoutAt)}</dd>

                    {visit.studentsAttended !== null && (
                      <>
                        <dt className="text-muted-foreground">Students</dt>
                        <dd>{visit.studentsAttended}</dd>
                      </>
                    )}

                    <dt className="text-muted-foreground">Follow-up</dt>
                    <dd>{dateText(visit.followUpDate)}</dd>

                    {visit.remarks && (
                      <>
                        <dt className="text-muted-foreground">Remarks</dt>
                        <dd className="whitespace-pre-line">{visit.remarks}</dd>
                      </>
                    )}
                  </dl>
                </li>
              ))}
            </ol>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
