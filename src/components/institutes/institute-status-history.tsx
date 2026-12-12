"use client";

import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { StatusTimeline } from "@/components/institutes/status-timeline";
import {
  fetchInstituteStatusHistory,
  type InstituteStatusHistoryView,
} from "@/lib/status-history-actions";

/**
 * One institute's status journey, folded until somebody asks for it.
 *
 * ⚠ IT FETCHES ON FIRST EXPAND, AND THAT IS THE WHOLE REASON THIS COMPONENT
 * EXISTS. The Daily Field Activity drill-down renders 25 records at a time, and
 * a history mounted eagerly in each of them would be 25 server round trips — two
 * history reads, a profiles read and two vocabularies apiece — to fill sections
 * nobody has opened. The answer is kept once it arrives, so folding and
 * unfolding the same record does not ask again.
 *
 * ⚠ WHICH IS ALSO WHY IT IS NOT `CollapsibleSection`. That component is the
 * right look and the wrong mechanism: it hides its children with the `hidden`
 * ATTRIBUTE, so they are mounted either way and anything inside them has
 * already run. Using it here would defeat the laziness above while looking
 * exactly like it had not. The disclosure button below is built from the same
 * `Button variant="outline"` + chevron idiom so the two read identically on
 * screen; what differs is that `children` is not rendered at all while folded.
 *
 * ⚠ AND IT RENDERS `StatusTimeline`, NOT A COPY. The institute page already
 * owns how a journey looks — the open/closed dot, the per-track vocabulary, the
 * "Current" marker — so the two surfaces cannot drift into two different
 * accounts of the same school. Everything that component needs comes back from
 * the one action: both catalogues, because a call status and a visit status may
 * share a spelling and mean different things.
 */

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; history: InstituteStatusHistoryView };

export function InstituteStatusHistory({
  instituteId,
  /** Wording for the toggle. The visit report says "Status history" too. */
  label = "Status history",
  className,
}: {
  instituteId: string;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Phase | null>(null);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    // Only on the way OPEN, and only the first time. `state` is the cache:
    // once an answer is here it is kept, so a reader folding a record and
    // unfolding it does not ask the server again.
    if (!next || state !== null) return;

    setState({ phase: "loading" });
    void (async () => {
      const result = await fetchInstituteStatusHistory(instituteId);
      setState(
        result.ok
          ? { phase: "ready", history: result.history }
          : { phase: "error", message: result.error },
      );
    })();
  };

  return (
    <div className={className}>
      <Button
        type="button"
        variant="outline"
        className="h-9"
        onClick={toggle}
        aria-expanded={open}
      >
        {open ? (
          <ChevronUpIcon className="size-4" aria-hidden />
        ) : (
          <ChevronDownIcon className="size-4" aria-hidden />
        )}
        {open ? `Hide ${label.toLowerCase()}` : label}
      </Button>

      {/* Not rendered at all while folded — see the header. */}
      {open && (
        <div className="mt-3">
          {state === null || state.phase === "loading" ? (
            <p className="text-muted-foreground text-xs">Loading the status history…</p>
          ) : state.phase === "error" ? (
            /* Muted and inline. This sits inside two nested overlays on the
               activity report, and a throw here would take the drill-down and
               every filter above it to an error boundary. */
            <p className="text-muted-foreground text-xs">{state.message}</p>
          ) : state.history.changes.length === 0 ? (
            /*
             * Two different sentences, because they are two different facts.
             * An institute WITH a status and no history had it set before
             * 0011 started recording changes; one with neither has simply
             * never been given a status. The institute page draws the same
             * distinction, in the same words.
             */
            <p className="text-muted-foreground text-xs">
              {state.history.currentStatus
                ? "This institute’s status was set before status history was kept. Every change from now on is recorded here."
                : "No status changes recorded yet."}
            </p>
          ) : (
            <StatusTimeline
              changes={state.history.changes}
              currentStatus={state.history.currentStatus}
              currentCallStatus={state.history.currentCallStatus}
              catalogue={state.history.catalogue}
              callCatalogue={state.history.callCatalogue}
            />
          )}
        </div>
      )}
    </div>
  );
}
