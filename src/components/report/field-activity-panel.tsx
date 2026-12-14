"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FileTextIcon,
  FileSpreadsheetIcon,
  MapPinOffIcon,
  SearchIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { VisitHistory } from "@/components/institutes/visit-history";
import { auditWindow } from "@/lib/audit-pagination";
import { createClient } from "@/lib/supabase/client";
import {
  ACCURACY_UNAVAILABLE,
  LOCATION_UNAVAILABLE,
  formatArea,
  formatCoordinates,
} from "@/lib/location-display";
import { describeAccuracy } from "@/lib/validation/location";
import {
  fieldDetailExportHref,
  getFieldActivityDetailView,
  joinRepIds,
  searchDetailRows,
  type FieldActivityDetailView,
  type FieldActivityPresence,
  type FieldDetailScope,
} from "@/lib/field-activity-report";

/**
 * The drill-down behind one clicked number.
 *
 * ⚠ REACT STATE, NOT A ROUTE. The spec is explicit that closing the panel must
 * leave the report's filters and scroll position exactly as they were — so
 * this is a Sheet over the page, opened by a callback, and nothing it does
 * touches the URL. A `router.push` would re-run the server page, rebuild a
 * 95-column grid and land the reader back at the top of it.
 *
 * ⚠ AND THAT NOW INCLUDES THE FULL REPORT. "View Complete Visit Report" was a
 * `<Link href="/review/[id]">`, which is the one thing on this panel that DID
 * navigate — and it took the whole drill-down with it: the filters, the open
 * rep+date, the search box, and both scroll positions inside `.table-frame`.
 * It is a button now, and the visit id goes UP to the grid, which owns the
 * overlay. This component does not render the report and must not: a dialog
 * mounted inside this Sheet would unmount with it.
 *
 * ⚠ IT FETCHES FROM THE BROWSER, and that is safe for the same reason the
 * screen is: `field_activity_detail()` is SECURITY INVOKER, it refuses anybody
 * who is not an admin or a team lead, and it refuses a rep the caller does not
 * supervise. The browser client carries the ANON key, so RLS applies to every
 * row it reads — exactly as it does server-side. There is no elevated key
 * anywhere on this path.
 *
 * ⚠ THE RECORD COUNT IS CHECKED AGAINST THE NUMBER THAT WAS CLICKED. A
 * drill-down that disagrees with its own figure is worse than none: a client
 * sees two numbers, both plausible, and nothing says which is wrong. So the
 * clicked figure travels in `scope.expected` and the panel SAYS SO when the
 * rows do not match it, rather than quietly rendering a different list.
 *
 * PAGINATION IS IN MEMORY, via `auditWindow` — the same clamping six other
 * screens use, so a page beyond the end lands on the last one rather than on
 * an empty list. The rows for one clicked number are at most a few hundred and
 * arrive in a single RPC call, so paging them again over the network would be
 * a round trip to show data the browser already holds.
 */

const PAGE_SIZE = 25;

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; rows: FieldActivityDetailView[] };

const LOADING: Phase = { phase: "loading" };

/**
 * A stable empty array.
 *
 * `useMemo` over `phase === "ready" ? rows : []` would see a fresh literal on
 * every render and recompute the search every time — which is the same bug as
 * having no memo at all, wearing a memo's clothes.
 */
const NO_ROWS: FieldActivityDetailView[] = [];

export function FieldActivityPanel({
  scope,
  filters,
  onClose,
  onViewReport,
}: {
  /** Null when nothing is open — the Sheet stays closed and nothing fetches. */
  scope: FieldDetailScope | null;
  filters: {
    campus?: string | null;
    teamLead?: string | null;
    /** The ticked reps. Read by the RPC only on a Total; see the header. */
    repIds?: readonly string[];
  };
  onClose: () => void;
  /**
   * Hands one visit id to whoever owns the report overlay — the grid. NOT a
   * navigation, and not something this panel resolves itself; see the header.
   */
  onViewReport: (visitId: string) => void;
}) {
  /**
   * ⚠ BOTH STATES CARRY THE SCOPE KEY THEY BELONG TO, AND NOTHING IS RESET BY
   * AN EFFECT.
   *
   * The obvious shape — three `setState` calls at the top of the fetch effect
   * to clear the rows, the search and the page — is a cascading render on
   * every click and is what `react-hooks/set-state-in-effect` is warning
   * about. Stamping each piece of state with the key it was produced for and
   * comparing during render gets the same behaviour with no extra pass: when
   * the reader clicks a different cell, `key` changes, last cell's rows stop
   * matching, and the panel reads as loading with an empty search again —
   * derived, not re-assigned.
   */
  /*
   * ⚠ THE FILTERS ARE PART OF THE KEY, NOT ONLY THE CELL. Applying a filter
   * navigates to THIS SAME ROUTE (`FieldActivityFilters` does it), so the grid
   * keeps its place in the tree and this panel keeps its `scope` — it can
   * therefore still be open when the reader's selection changes underneath
   * it. Keyed on
   * the cell alone, the effect below would not refetch, and the panel would go
   * on showing the previous selection's rows under a heading taken from the
   * new grid. `joinRepIds()` rather than the array itself, so the key is a
   * string and a re-rendered-but-identical array does not refetch.
   */
  const scopeFilters = `${filters.campus ?? ""}|${filters.teamLead ?? ""}|${
    joinRepIds(filters.repIds) ?? ""
  }`;
  const key = scope
    ? `${scope.rep ?? "all"}|${scope.from}|${scope.to}|${scopeFilters}`
    : null;

  const [loaded, setLoaded] = useState<{ key: string; phase: Phase } | null>(null);
  const [search, setSearch] = useState({ key: "", text: "", page: 1 });

  const state: Phase = loaded && loaded.key === key ? loaded.phase : LOADING;
  const query = search.key === key ? search.text : "";
  const page = search.key === key ? search.page : 1;

  useEffect(() => {
    if (!scope || !key) return;
    let live = true;

    void (async () => {
      /*
       * ⚠ `…DetailView`, NOT `…Detail`: the same RPC call, plus ONE batched
       * `place_cache` read for every position in the result, and the rows come
       * back already shaped. A per-row area lookup would be fifty round trips
       * to print a decoration, and it never geocodes — see
       * `getFieldActivityDetailView()`.
       */
      const result = await getFieldActivityDetailView(createClient(), {
        rep: scope.rep,
        from: scope.from,
        to: scope.to,
        campus: filters.campus,
        teamLead: filters.teamLead,
        /*
         * ⚠ THE SELECTION, SO A TOTAL DRILL-DOWN MATCHES ITS OWN FIGURE.
         * The RPC ignores this when `rep` is set — the clicked cell already
         * belongs to that rep — and uses it for a Total, which is summed over
         * the ticked reps on the grid above. Omit it and the panel opens from
         * 12 and lists 40.
         */
        repIds: filters.repIds,
      });
      // The reader may have closed the panel or clicked another cell while
      // this was in flight; writing then would show one cell's rows under
      // another cell's heading. The key check during render would catch it
      // too — this just avoids the pointless state write.
      if (!live) return;
      setLoaded({
        key,
        phase: result.ok
          ? { phase: "ready", rows: result.rows }
          : { phase: "error", message: result.error },
      });
    })();

    return () => {
      live = false;
    };
    // `key` rather than `scope` or `filters`: both objects are rebuilt on
    // every render of the grid above, and depending on them would refetch for
    // ever. The key is the only thing that actually changes the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const all = state.phase === "ready" ? state.rows : NO_ROWS;
  const filtered = useMemo(() => searchDetailRows(all, query), [all, query]);
  const window = auditWindow(String(page), filtered.length, PAGE_SIZE);
  const visible = filtered.slice(window.from, window.to + 1);

  const setQuery = (text: string) =>
    setSearch({ key: key ?? "", text, page: 1 });
  const setPage = (next: number) =>
    setSearch({ key: key ?? "", text: query, page: next });

  const mismatch =
    state.phase === "ready" && scope !== null && all.length !== scope.expected;

  return (
    <Sheet open={scope !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        /*
         * ⚠ `data-[side=right]:w-full`, NOT A BARE `w-full`. The primitive
         * sizes a right-hand sheet with `data-[side=right]:w-3/4`, and
         * tailwind-merge treats a base utility and a variant of it as
         * different keys — so a plain `w-full` here loses to that variant and
         * the phone gets a 75%-wide sheet with the report showing through
         * beside it. Matching the variant is what actually overrides it.
         *
         * Full width below `sm` (the mobile sheet the spec asks for), then
         * capped on desktop — wider than the primitive's `sm:max-w-sm`,
         * because a row carries ten fields and that default is too narrow to
         * read one.
         *
         * ⚠ `4xl`, NOT `2xl`, SINCE 0094. A record now also carries a
         * check-in and a check-out location side by side, each with its own
         * coordinates, accuracy and area name — and at 672px those two columns
         * wrapped every coordinate pair onto three lines. The mobile half is
         * unchanged: a phone gets the full viewport either way.
         */
        className="gap-0 p-0 data-[side=right]:w-full sm:data-[side=right]:max-w-4xl"
      >
        <SheetHeader className="border-b">
          <SheetTitle className="pr-10">{scope?.title ?? "Visits"}</SheetTitle>
          <SheetDescription>
            {state.phase === "loading"
              ? "Loading…"
              : state.phase === "error"
                ? "Could not load these visits."
                : query.trim() !== "" && filtered.length !== all.length
                  ? `Showing ${filtered.length} of ${all.length} record${all.length === 1 ? "" : "s"}`
                  : `${all.length} record${all.length === 1 ? "" : "s"}`}
          </SheetDescription>
        </SheetHeader>

        {/*
          ⚠ THE PANEL SAYS SO WHEN IT DISAGREES WITH THE NUMBER THAT WAS
          CLICKED. This should never render — the RPC's predicate is the
          grid's — and that is exactly why it is here rather than trusted: the
          failure it guards is silent, and a client who spots it before we do
          has no way to tell which of the two figures is right.
        */}
        {mismatch && (
          <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground m-4 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              This panel lists {all.length} visit{all.length === 1 ? "" : "s"}{" "}
              but the report counted {scope?.expected}. Please report this —
              the two should always agree.
            </span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          <div className="relative min-w-0 flex-1">
            <SearchIcon
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
              aria-hidden
            />
            <Input
              className="h-10 pl-8"
              placeholder="Search institute, purpose, status…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search these visits"
            />
          </div>
          {scope && (
            /*
              ⚠ THE WHOLE CLICKED SCOPE, NOT THE SEARCH RESULT. The search box
              narrows what is on screen; the download is the number that was
              clicked, because that number is what the reader is taking away.
              A download that silently followed the search would be a different
              figure under the same name.
            */
            <Button asChild variant="outline" className="h-10">
              <a href={fieldDetailExportHref(scope, filters)} download>
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download Excel
              </a>
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {state.phase === "loading" ? (
            <p className="text-muted-foreground p-4 text-sm">Loading visits…</p>
          ) : state.phase === "error" ? (
            <p className="text-danger p-4 text-sm">{state.message}</p>
          ) : visible.length === 0 ? (
            <p className="text-muted-foreground p-4 text-sm">
              {all.length === 0
                ? "No visits in this scope."
                : "No visit matches that search."}
            </p>
          ) : (
            <ul className="divide-border divide-y">
              {visible.map((row) => (
                <li key={row.planId} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium break-words">
                        {row.instituteName}
                        {/* What KIND of school this is. Absent rather than
                            guessed when the institute is unreadable or the
                            database is still at 0093 — the same `secondary`
                            badge the institute page itself uses, so the two
                            cannot read as different facts. */}
                        {row.instituteTypeLabel && (
                          <Badge variant="secondary">{row.instituteTypeLabel}</Badge>
                        )}
                      </p>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        {/* Only when the panel can span people — on a single
                            rep's cell the name is already in the heading. */}
                        {scope?.multiRep && <>{row.repName} · </>}
                        {row.date} · {row.purpose}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {/*
                        ⚠ LIFETIME, AND SCOPED TO THIS READER. An admin sees the
                        institute's true total; a team lead sees what their own
                        reps have done there. Both are correct answers to the
                        question each asked — see migration 0094. Omitted
                        entirely when the column is absent, because a 0 here
                        would be a claim about a row the reader is looking at
                        BECAUSE somebody went there.
                      */}
                      {row.totalVisits !== null && (
                        <span className="text-muted-foreground text-xs">
                          Total visits:{" "}
                          <span className="text-foreground font-medium tabular-nums">
                            {row.totalVisits}
                          </span>
                        </span>
                      )}
                      <Badge variant="neutral">{row.status}</Badge>
                    </div>
                  </div>

                  <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                    <Fact label="Check-in" value={row.checkin} />
                    <Fact label="Check-out" value={row.checkout} />
                    <Fact label="Duration" value={row.duration} />
                  </dl>

                  {/* WHERE the rep stood, at each end of the visit. A
                      one-pixel gap filled by the border colour, so the two
                      halves are divided on a wide sheet and stack cleanly on a
                      phone — the same shape the member hub's presence panels
                      use. */}
                  <div className="bg-border mt-2 grid gap-px overflow-hidden rounded-md sm:grid-cols-2">
                    <PresenceFact
                      label="Check-in location"
                      presence={row.checkinLocation}
                    />
                    <PresenceFact
                      label="Check-out location"
                      presence={row.checkoutLocation}
                    />
                  </div>

                  {row.remarks && (
                    <p className="text-muted-foreground mt-2 text-xs break-words">
                      {row.remarks}
                    </p>
                  )}

                  {/* Only when there is one. An empty "Follow-up: —" row on
                      every closed visit is noise in a list this dense. */}
                  {row.followUp && (
                    <p className="mt-2 text-xs">
                      <span className="text-muted-foreground">Follow-up: </span>
                      {row.followUp}
                    </p>
                  )}

                  {/* Only when a report was actually filed. An arrival with no
                      visit row has no report to open. Guarded on `visitId` for
                      that reason, exactly as the link it replaced was — and
                      narrowed to a const so the callback cannot be handed the
                      null TypeScript would otherwise still see inside it. */}
                  {row.visitId !== null && (
                    <ViewReportButton
                      visitId={row.visitId}
                      onViewReport={onViewReport}
                    />
                  )}

                  {/*
                    EVERY VISIT AT THIS SCHOOL — the list behind the "Total
                    visits" figure printed above, one row per counted arrival.

                    ⚠ IT REPLACED THE STATUS JOURNEY, which could not keep that
                    promise: a visit that set the same status twice left no
                    line, so the journey was always shorter than the count and
                    nothing on screen explained the gap — and the history
                    table's select policy is owner-scoped (0042), so a team lead
                    could be shown an EMPTY journey beside a non-zero count.
                    The new list runs the count's own query; see
                    `visit-history.ts`.

                    ⚠ FOLDED, AND IT FETCHES ONLY WHEN OPENED. 25 records are on
                    screen; a list mounted in each of them would be 25 server
                    round trips to fill sections nobody asked for. The component
                    owns that — see its header for why it is not
                    `CollapsibleSection`.

                    ⚠ AND IT IS HANDED `onViewReport`, NOT LEFT TO LINK. A row's
                    way into the full report must raise the visit id exactly as
                    the button above it does; an anchor would navigate and take
                    this whole drill-down with it.

                    Guarded on the id, which is null only on a database still
                    at 0093: a disclosure that cannot answer is worse than an
                    absent one.
                  */}
                  {row.instituteId !== null && (
                    <VisitHistory
                      instituteId={row.instituteId}
                      onViewReport={onViewReport}
                      className="mt-3"
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {window.pages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t p-4">
            <span className="text-muted-foreground text-xs">
              Page {window.page} of {window.pages}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={window.page <= 1}
                onClick={() => setPage(window.page - 1)}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={window.page >= window.pages}
                onClick={() => setPage(window.page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * ⚠ A BUTTON, NOT AN ANCHOR. The report opens over this panel; an `<a href>`
 * would navigate and lose the drill-down. Styled as the link it replaced so
 * nothing moves on screen, but it is `type="button"` and it calls up.
 */
function ViewReportButton({
  visitId,
  onViewReport,
}: {
  visitId: string;
  onViewReport: (visitId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onViewReport(visitId)}
      className="text-primary focus-visible:ring-ring mt-2 inline-flex items-center gap-1 rounded-sm text-xs hover:underline focus-visible:ring-2 focus-visible:outline-none"
    >
      View Complete Visit Report
      <FileTextIcon className="size-3" aria-hidden />
    </button>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * Where the rep stood at one end of the visit.
 *
 * ⚠ THE AREA READS FIRST AND THE COORDINATES SECOND, which is the pairing
 * `location-display.ts` insists on and the opposite of what a reader wants
 * reversed: the area name is the line a person can act on, the coordinates are
 * the record. Both are always printed when there is a position at all, because
 * a reader seeing only one cannot tell which of them is missing.
 *
 * ⚠ AND NEITHER IS EVER THE INSTITUTE. No fallback to the school's registered
 * address — that is a building on a form, not the ground the phone was standing
 * on, and printing it here would make a guess look like a measurement. The
 * helpers in `location-display.ts` will not accept one.
 *
 * "Area unavailable" only once there IS a position for it to describe: under no
 * coordinates at all it would suggest a lookup that failed, when in fact
 * nothing was ever located.
 */
function PresenceFact({
  label,
  presence,
}: {
  label: string;
  presence: FieldActivityPresence;
}) {
  const coords = formatCoordinates(presence.latitude, presence.longitude);

  return (
    <div className="bg-card min-w-0 px-3 py-2">
      <p className="text-muted-foreground text-[11px]">{label}</p>
      <p className="mt-0.5 text-xs break-words">
        {coords ? formatArea(presence.area) : LOCATION_UNAVAILABLE}
      </p>
      <p className="text-muted-foreground mt-0.5 text-[11px]">
        {coords ? (
          <>
            <span className="tabular-nums">{coords}</span>
            {" · "}
            {presence.accuracy !== null
              ? describeAccuracy(presence.accuracy)
              : ACCURACY_UNAVAILABLE}
          </>
        ) : (
          ACCURACY_UNAVAILABLE
        )}
      </p>

      {/* An override nobody can see is a bypass. Below the facts rather than in
          place of one, so this reads as what it is: the rep's own account of
          why the lines above say what they say. */}
      {presence.manualReason && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge variant="warning">
            <MapPinOffIcon className="size-3" aria-hidden />
            No location
          </Badge>
          <span className="text-muted-foreground">
            &ldquo;{presence.manualReason}&rdquo;
          </span>
        </p>
      )}
    </div>
  );
}
