"use client";

import { useEffect, useState } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ReportView } from "@/components/visits/report-view";
import { activityLabelFor } from "@/lib/validation/visit";
import { fetchVisitReport } from "@/lib/visit-report-actions";
import type { VisitReport } from "@/lib/closing-report";

/**
 * A filed visit report, over whatever is already on screen.
 *
 * ⚠ AN OVERLAY RATHER THAN A ROUTE, AND THAT IS THE WHOLE POINT. The Daily
 * Field Activity drill-down is React state — the open rep+date panel, its
 * search box, its page, and the report's filters above it — and the table's
 * horizontal and vertical scroll lives inside `.table-frame`, not the window.
 * A navigation to `/review/[id]` loses every one of those, and coming back
 * rebuilds a 95-column grid from the top. So the page never unmounts: the
 * report layers over it, and closing it reveals exactly the screen the reader
 * left. `field-activity-grid.tsx` explains why that state lives where it does.
 *
 * ⚠ ONE COMPONENT FOR BOTH SIZES, SIZED IN CSS. The spec asks for a centred
 * dialog on desktop and a full-height sheet on a phone, and those are the same
 * Radix primitive here (`sheet.tsx` and `dialog.tsx` both wrap
 * `Dialog`) — so this is one `DialogContent` with a mobile-first class list:
 * full-bleed and square-cornered below `sm`, a centred card capped at `2xl`
 * above it. A `matchMedia` hook would decide the same thing in JavaScript and
 * pay for it with a hydration mismatch on first paint.
 *
 * ⚠ IT LAYERS OVER THE DRILL-DOWN SHEET, which is a second modal and is fine:
 * Radix keeps a layer stack, so only the topmost layer answers Escape and an
 * outside click. Closing this one therefore does NOT close the panel beneath
 * it. The photo thumbnail inside `ReportView` opens a third — also fine, same
 * stack.
 *
 * ⚠ IT RENDERS `ReportView`, NOT A COPY. That component already shows the GPS
 * line, the area, the photo and the check-in / check-out / duration rows, so
 * the overlay and `/review/[id]` cannot drift into two different reports. What
 * is NOT here is `VisitProof` — the big evidence photo. That is the full
 * page's job, where somebody has gone to look at the picture; here the reader
 * came for the report and the thumbnail inside `ReportView` opens it large.
 */

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; report: VisitReport };

const LOADING: Phase = { phase: "loading" };

export function VisitReportDialog({
  visitId,
  onClose,
}: {
  /** Null when nothing is open — nothing fetches and the dialog stays shut. */
  visitId: string | null;
  onClose: () => void;
}) {
  /**
   * ⚠ THE STATE CARRIES THE ID IT BELONGS TO, and nothing is reset by an
   * effect. Same shape, for the same reason, as `FieldActivityPanel`: clearing
   * the previous report with a `setState` at the top of the fetch would be a
   * second render pass on every open, and is what
   * `react-hooks/set-state-in-effect` warns about. Comparing during render
   * gets the same behaviour — open visit 2 after visit 1 and the stale report
   * stops matching, so the dialog reads as loading again.
   */
  const [loaded, setLoaded] = useState<{ id: string; phase: Phase } | null>(null);
  const state: Phase = loaded && loaded.id === visitId ? loaded.phase : LOADING;

  useEffect(() => {
    if (!visitId) return;
    let live = true;

    void (async () => {
      const result = await fetchVisitReport(visitId);
      // The reader may have closed this, or opened another visit, while the
      // request was in flight. The id check during render would catch it too;
      // this just avoids the pointless write.
      if (!live) return;
      setLoaded({
        id: visitId,
        phase: result.ok
          ? { phase: "ready", report: result.report }
          : { phase: "error", message: result.error },
      });
    })();

    return () => {
      live = false;
    };
  }, [visitId]);

  const report = state.phase === "ready" ? state.report : null;
  const heading = report
    ? (report.institute?.name ?? "An institute that no longer exists")
    : "Visit report";
  const subheading = report
    ? `${activityLabelFor(report.activity)} · ${report.date} · logged by ${
        report.memberName ?? "an unknown member"
      }`
    : "The full report for this visit.";

  return (
    <Dialog open={visitId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        /*
         * Below `sm`: the full viewport, square corners, no centring offset —
         * the full-height sheet. From `sm`: back to the primitive's centred
         * card, widened past its `sm:max-w-sm` because a report is a two-column
         * description list, and capped in height so a long one scrolls inside
         * the dialog rather than growing past the screen.
         *
         * `h-dvh` / `max-h-dvh`, not `vh`: on a phone the browser chrome eats
         * the difference, and `vh` puts the Close button under it.
         */
        className="inset-0 top-0 left-0 h-dvh max-h-dvh w-full max-w-full translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none p-0 sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-auto sm:max-h-[90dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:max-w-2xl"
      >
        <DialogHeader className="gap-1 border-b p-4 pr-12">
          <DialogTitle className="break-words">{heading}</DialogTitle>
          <DialogDescription>{subheading}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto p-4">
          {state.phase === "loading" ? (
            <p className="text-muted-foreground text-sm">Loading the report…</p>
          ) : state.phase === "error" ? (
            /* Muted and inline. A drill-down that threw would take the panel
               and every filter above it down to an error boundary. */
            <p className="text-muted-foreground text-sm">{state.message}</p>
          ) : (
            <ReportView report={state.report} />
          )}

          <div className="mt-4 flex justify-end">
            <Button type="button" variant="outline" className="h-10" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
