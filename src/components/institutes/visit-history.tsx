"use client";

import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, FileTextIcon } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InstituteStatusBadge } from "@/components/institutes/status-badge";
import { formatDate, formatTime12 } from "@/lib/dates";
import { withReturnTo } from "@/lib/review-links";
import { statusCategory, type StatusCatalogue } from "@/lib/validation/institute";
import {
  fetchInstituteVisitHistory,
  type InstituteVisitHistoryView,
} from "@/lib/visit-history-actions";
import type { ShapedVisitHistoryRow } from "@/lib/visit-history";

/**
 * Every completed visit at one institute, folded until somebody asks for it.
 *
 * ⚠ IT IS THE LIST BEHIND THE "TOTAL VISITS" FIGURE PRINTED ABOVE IT, on both
 * surfaces that render it, and that one-to-one is the feature. The action it
 * calls runs the count's own query — see `visit-history.ts` — so a reader who
 * sees 5 and expands this gets five rows, whoever they are. It replaced the
 * institute's STATUS JOURNEY, which could not keep that promise: a visit that
 * set the same status twice left no line, and the history table's select
 * policy is owner-scoped (0042), so a team lead could be shown an empty
 * journey beside a non-zero count.
 *
 * ⚠ IT FETCHES ON FIRST EXPAND, AND THAT IS THE WHOLE REASON THIS IS A
 * COMPONENT. The Daily Field Activity drill-down renders 25 records at a time,
 * and a list mounted eagerly in each of them would be 25 server round trips to
 * fill sections nobody has opened. The answer is kept once it arrives, so
 * folding and unfolding the same record does not ask again.
 *
 * ⚠ WHICH IS ALSO WHY IT IS NOT `CollapsibleSection`. That component is the
 * right look and the wrong mechanism: it hides its children with the `hidden`
 * ATTRIBUTE, so they are mounted either way and anything inside them has
 * already run. Using it here would defeat the laziness above while looking
 * exactly like it had not. The disclosure button below is built from the same
 * `Button variant="outline"` + chevron idiom so the two read identically; what
 * differs is that `children` is not rendered at all while folded.
 *
 * ⚠ TWO DOORS TO THE FULL REPORT, AND THE CALLER PICKS. On the activity panel
 * a row must NOT navigate — the drill-down is React state over a page that
 * never unmounts, and an `<a href>` would take the filters, the search box and
 * both scroll positions with it — so the panel passes `onViewReport` and the
 * visit id goes up to the grid, which owns the overlay. The Complete Visit
 * Report passes no callback and is an ordinary page, so a row links: staff to
 * `/review/[id]` with a way back, a rep to their own `/pending/[id]`. The same
 * branch `/institutes/[id]` makes, for the same reason — `/review/[id]` is
 * `requireStaff()`-gated, so a rep sent there would meet "Page not found".
 */

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; history: InstituteVisitHistoryView };

export function VisitHistory({
  instituteId,
  /** Wording for the toggle. Both surfaces say "Visit history". */
  label = "Visit history",
  /**
   * Raise the visit id instead of linking to it. Supplied by the activity
   * panel and by nothing else — see the header for why that matters.
   */
  onViewReport,
  /**
   * Where Back should return to from `/review/[id]`, when a row does link.
   * Only the staff branch takes it; `/pending/[id]` has no such link.
   */
  returnTo,
  className,
}: {
  instituteId: string;
  label?: string;
  onViewReport?: (visitId: string) => void;
  returnTo?: string;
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
      const result = await fetchInstituteVisitHistory(instituteId);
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
            <p className="text-muted-foreground text-xs">Loading the visit history…</p>
          ) : state.phase === "error" ? (
            /* Muted and inline. This sits inside two nested overlays on the
               activity report, and a throw here would take the drill-down and
               every filter above it to an error boundary. */
            <p className="text-muted-foreground text-xs">{state.message}</p>
          ) : (
            <VisitHistoryList
              history={state.history}
              onViewReport={onViewReport}
              returnTo={returnTo}
            />
          )}
        </div>
      )}
    </div>
  );
}

function VisitHistoryList({
  history,
  onViewReport,
  returnTo,
}: {
  history: InstituteVisitHistoryView;
  onViewReport?: (visitId: string) => void;
  returnTo?: string;
}) {
  return (
    <div className="space-y-3">
      {/*
        WHERE THE SCHOOL STANDS TODAY, above the list and separate from it.

        ⚠ IT IS NOT THE NEWEST ROW'S STATUS, and printing it inside the list
        would say that it was. A call can move the status (0072) and another
        rep's visit can supersede this reader's newest one, so "current" is a
        fact about the institute and the rows below are facts about visits.
        Absent entirely when `institutes` cannot be read — campus scoping
        returns null rather than an error, and a list of visits is still a true
        answer without it.
      */}
      {(history.currentStatus || history.currentCallStatus) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Current status:</span>
          {history.currentStatus && (
            <InstituteStatusBadge
              status={history.currentStatus}
              catalogue={history.catalogue}
            />
          )}
          {/* The CALL vocabulary, never the visit one: the two lists start as
              copies and are admin-editable separately (0070), so a status name
              only means something against its own list. */}
          {history.currentCallStatus && (
            <>
              <span className="text-muted-foreground">Call:</span>
              <InstituteStatusBadge
                status={history.currentCallStatus}
                catalogue={history.callCatalogue}
              />
            </>
          )}
        </div>
      )}

      {history.visits.length === 0 ? (
        /* Reachable, and not an error: an institute nobody has completed a
           visit at yet, or one whose arrivals this reader may not see. Either
           way it is the same number the count beside it shows. */
        <p className="text-muted-foreground text-xs">
          No completed visits recorded yet.
        </p>
      ) : (
        <ol className="space-y-2">
          {history.visits.map((visit) => (
            <VisitHistoryEntry
              key={visit.planId}
              visit={visit}
              catalogue={history.catalogue}
              readerIsStaff={history.readerIsStaff}
              onViewReport={onViewReport}
              returnTo={returnTo}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * One visit.
 *
 * ⚠ THE STATUS IS THE ONE RECORDED AT THIS VISIT, not the institute's today.
 * That is the historical fact a reader opened this list for, and the two are
 * labelled so they cannot be read as one claim — see the current-status block
 * above.
 *
 * ⚠ MOBILE-FIRST AND WRAPPING, because it renders at two widths: the panel's
 * Sheet is `max-w-4xl`, the report's dialog `max-w-2xl` inside `PageColumn`.
 * Nothing here is sized for one of them.
 */
function VisitHistoryEntry({
  visit,
  catalogue,
  readerIsStaff,
  onViewReport,
  returnTo,
}: {
  visit: ShapedVisitHistoryRow;
  catalogue: StatusCatalogue;
  readerIsStaff: boolean;
  onViewReport?: (visitId: string) => void;
  returnTo?: string;
}) {
  const category = statusCategory(catalogue, visit.statusSetTo);

  return (
    <li className="border-primary bg-card rounded-r-md border-l-2 px-3 py-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">Visit {visit.number}</p>
          <p className="text-muted-foreground text-xs">
            {formatDate(visit.date)}
            {visit.checkinAt && ` · ${formatTime12(visit.checkinAt)}`}
            {" · "}
            {visit.repName ?? "Unnamed member"}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs break-words">
            {visit.purpose}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {/*
            THREE DIFFERENT FACTS, THREE DIFFERENT BADGES.

            A status that MOVED gets the badge and its open/closed word. One
            that repeats the previous visible visit's is "Status unchanged" —
            derived from this list, never from `institute_status_history`,
            whose owner-scoped policy would make the answer depend on who
            registered the school. A NULL one is "Status not recorded": a visit
            logged before FO024 (0027) made a status compulsory, or an arrival
            that carries no visit row at all. Never reported as "unchanged",
            which would be a claim about a status nobody recorded.
          */}
          {visit.statusSetTo === null ? (
            <Badge variant="neutral">Status not recorded</Badge>
          ) : (
            <>
              <InstituteStatusBadge
                status={visit.statusSetTo}
                catalogue={catalogue}
              />
              {category && (
                <Badge variant="secondary" className="capitalize">
                  {category}
                </Badge>
              )}
              {visit.statusUnchanged && (
                <Badge variant="neutral">Status unchanged</Badge>
              )}
            </>
          )}
        </div>
      </div>

      <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <Fact label="Check-in" value={timeOf(visit.checkinAt)} />
        <Fact label="Check-out" value={timeOf(visit.checkoutAt)} />
        <Fact label="Duration" value={visit.duration} />
      </dl>

      {visit.remarks && (
        <p className="text-muted-foreground mt-2 text-xs break-words">
          {visit.remarks}
        </p>
      )}

      {/* Only when the report recorded one. An empty "Outcome: —" on every row
          is noise in a list this dense. */}
      {visit.visitOutcome && (
        <p className="mt-2 text-xs">
          <span className="text-muted-foreground">Outcome: </span>
          {visit.visitOutcome}
        </p>
      )}

      {visit.followUpDate && (
        <p className="mt-1 text-xs">
          <span className="text-muted-foreground">Follow-up: </span>
          {formatDate(visit.followUpDate)}
        </p>
      )}

      {/* Only when a report was actually filed. An arrival with no visit row
          has no report to open — it is still a real, counted visit, so the row
          stays and loses only the link. */}
      {visit.visitId !== null && (
        <ViewReport
          visitId={visit.visitId}
          readerIsStaff={readerIsStaff}
          onViewReport={onViewReport}
          returnTo={returnTo}
        />
      )}
    </li>
  );
}

/**
 * ⚠ A BUTTON WHEN THE CALLER GAVE ONE, AN ANCHOR OTHERWISE, and the two are
 * not interchangeable. On the activity panel the report opens as an overlay
 * over a page that must not unmount, so navigating would destroy the
 * drill-down; on the Complete Visit Report there is no overlay to open into
 * and a link is the only thing that works. Both look the same on screen.
 */
function ViewReport({
  visitId,
  readerIsStaff,
  onViewReport,
  returnTo,
}: {
  visitId: string;
  readerIsStaff: boolean;
  onViewReport?: (visitId: string) => void;
  returnTo?: string;
}) {
  const className =
    "text-primary focus-visible:ring-ring mt-2 inline-flex items-center gap-1 rounded-sm text-xs hover:underline focus-visible:ring-2 focus-visible:outline-none";

  if (onViewReport) {
    return (
      <button
        type="button"
        onClick={() => onViewReport(visitId)}
        className={className}
      >
        View Complete Visit Report
        <FileTextIcon className="size-3" aria-hidden />
      </button>
    );
  }

  return (
    <Link
      href={
        readerIsStaff
          ? withReturnTo(`/review/${visitId}`, returnTo)
          : `/pending/${visitId}`
      }
      className={className}
    >
      View Complete Visit Report
      <FileTextIcon className="size-3" aria-hidden />
    </Link>
  );
}

/** "Not recorded" rather than an empty cell: one of the three states a visit's
    timestamps can be in, named. `checkout_at` is never null on a row this list
    returns — the counting rule requires it — but the type says it can be. */
function timeOf(value: string | null): string {
  return value ? formatTime12(value) : "Not recorded";
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </div>
  );
}
