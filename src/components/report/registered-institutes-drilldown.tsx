"use client";

import { useEffect, useState } from "react";
import { FileSpreadsheetIcon, TriangleAlertIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { createClient } from "@/lib/supabase/client";
import {
  NOT_PROVIDED,
  REGISTERED_INSTITUTES_PAGE_SIZE,
  figure,
  getRegisteredInstituteRows,
  registeredInstituteCellText,
  REGISTERED_INSTITUTE_COLUMNS,
  type RegisteredInstituteRow,
  type RegisteredInstitutesDrillScope,
} from "@/lib/registered-institutes";
import {
  registeredInstitutesExportHref,
  type RegisteredInstitutesFilters,
} from "@/lib/validation/registered-institutes-filters";

/**
 * The institutes behind one clicked count on the Representative-Wise Summary.
 *
 * ⚠ REACT STATE, NOT A ROUTE. Closing the panel must leave the report's filters,
 * its column choices, its page and both scroll positions exactly as they were —
 * so this is a Sheet over the page, opened by a callback, and nothing it does
 * touches the URL. A `router.push` would re-run the server page, rebuild a
 * twenty-four-column grid and land the reader at the top of it. The same
 * decision, for the same reason, `LeadsDrilldownPanel` records.
 *
 * ⚠ SERVER-PAGINATED, THROUGH THE SAME RPC THE TABLE READS. The client's
 * section 5 defines the drill-down as section 3's table narrowed to one cell, so
 * it IS that table — `registered_institute_rows()` with `p_rep`,
 * `p_unassigned` and `p_type` set. A second function would be a second copy of
 * twenty-four columns and sixteen filters, and the day one of them was edited
 * the panel would list a different set from the figure that opened it.
 *
 * ⚠ IT FETCHES FROM THE BROWSER, and that is safe for the same reason the screen
 * is: migration 0102's function is SECURITY DEFINER but scopes itself through
 * `public.supervises()` per distinct owner and RAISES for a representative the
 * caller does not supervise. The browser client carries the ANON key; there is
 * no elevated key on this path.
 *
 * ⚠ THE RECORD COUNT IS CHECKED AGAINST THE NUMBER THAT WAS CLICKED. A
 * drill-down that disagrees with its own figure is worse than none: a client
 * sees two plausible numbers and nothing says which is wrong. So the clicked
 * figure travels in `scope.expected` and the panel SAYS SO when `total_count`
 * does not match, rather than quietly rendering a different list.
 *
 * ⚠ IT SHOWS THE FULL REGISTRATION DETAIL, which is what the client asked for —
 * every one of the twenty-four columns, as a definition list per institute
 * rather than as a second wide table. A table inside a sheet on a phone would be
 * a horizontal scroll inside a vertical one; a `<dl>` is the shape the rest of
 * this app's detail panels use and it reads at any width.
 */

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; rows: RegisteredInstituteRow[]; total: number };

const LOADING: Phase = { phase: "loading" };

/** Every column except the two the heading already carries. */
const DETAIL_COLUMNS = REGISTERED_INSTITUTE_COLUMNS.filter(
  (column) => column.key !== "srNo" && column.key !== "name",
);

export function RegisteredInstitutesDrilldown({
  scope,
  filters,
  rpcArgs,
  onClose,
}: {
  /** Null when nothing is open — the Sheet stays closed and nothing fetches. */
  scope: RegisteredInstitutesDrillScope | null;
  /** The report's filters, for the download link. One builder, two forms. */
  filters: RegisteredInstitutesFilters;
  /** The same filters as the RPC's own argument names. */
  rpcArgs: Record<string, unknown>;
  onClose: () => void;
}) {
  /**
   * ⚠ EVERY PIECE OF STATE CARRIES THE KEY IT BELONGS TO, AND NOTHING IS RESET BY
   * AN EFFECT.
   *
   * The obvious shape — two `setState` calls at the top of the fetch effect to
   * clear the rows and the page — is a cascading render on every click and is
   * what `react-hooks/set-state-in-effect` warns about. Stamping each piece with
   * the key it was produced for and comparing during render gets the same
   * behaviour with no extra pass: click a different cell, `key` changes, the
   * last cell's rows stop matching, and the panel reads as loading again —
   * derived, not re-assigned. The shape is `LeadsDrilldownPanel`'s.
   *
   * ⚠ THE FILTERS ARE PART OF THE KEY, NOT ONLY THE CELL. Applying a filter
   * navigates to this same route, so the tables keep their place in the tree and
   * this panel keeps its `scope` — it can therefore still be open when the
   * reader's selection changes underneath it. Keyed on the cell alone the effect
   * would not refetch, and the panel would go on showing the previous
   * selection's rows under a heading taken from the new grid.
   */
  const scopeKey = scope
    ? [
        scope.rep ?? "all",
        scope.unassigned ? "unassigned" : "",
        scope.type ?? "any",
      ].join("|")
    : null;
  const key = scopeKey && `${scopeKey}|${JSON.stringify(rpcArgs)}`;

  const [loaded, setLoaded] = useState<{
    key: string;
    page: number;
    phase: Phase;
  } | null>(null);
  const [paged, setPaged] = useState({ key: "", page: 1 });

  const page = paged.key === key ? paged.page : 1;

  const state: Phase =
    loaded && loaded.key === key && loaded.page === page
      ? loaded.phase
      : LOADING;

  useEffect(() => {
    if (!scope || !key) return;
    let live = true;

    void (async () => {
      const result = await getRegisteredInstituteRows(createClient(), rpcArgs, {
        rep: scope.rep,
        unassigned: scope.unassigned,
        type: scope.type,
        limit: REGISTERED_INSTITUTES_PAGE_SIZE,
        offset: (page - 1) * REGISTERED_INSTITUTES_PAGE_SIZE,
      });
      // The reader may have closed the panel, paged on, or clicked another cell
      // while this was in flight; writing then would show one request's rows
      // under another's heading. The key check during render would catch it too
      // — this just avoids the pointless state write.
      if (!live) return;
      setLoaded({
        key,
        page,
        phase: result.ok
          ? { phase: "ready", rows: result.data.rows, total: result.data.total }
          : { phase: "error", message: result.error },
      });
    })();

    return () => {
      live = false;
    };
    // `key` and `page` rather than `scope` or `rpcArgs`: both objects are
    // rebuilt on every render of the page above, and depending on them would
    // refetch for ever. These two are the only things that change the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page]);

  const rows = state.phase === "ready" ? state.rows : [];
  const total = state.phase === "ready" ? state.total : 0;
  const pages = Math.max(1, Math.ceil(total / REGISTERED_INSTITUTES_PAGE_SIZE));

  const mismatch =
    state.phase === "ready" && scope !== null && total !== scope.expected;

  return (
    <Sheet open={scope !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        /*
         * `data-[side=right]:w-full`, NOT a bare `w-full`. The primitive sizes a
         * right-hand sheet with `data-[side=right]:w-3/4`, and tailwind-merge
         * treats a base utility and a variant of it as different keys — so a
         * plain `w-full` loses to that variant and the phone gets a 75%-wide
         * sheet with the report showing through beside it. Matching the variant
         * is what actually overrides it. `FieldActivityPanel` learned this one.
         */
        className="gap-0 p-0 data-[side=right]:w-full sm:data-[side=right]:max-w-3xl"
      >
        <SheetHeader className="border-b">
          <SheetTitle className="pr-10">
            {scope?.title ?? "Registered institutes"}
          </SheetTitle>
          <SheetDescription>
            {state.phase === "loading"
              ? "Loading…"
              : state.phase === "error"
                ? "Could not load these institutes."
                : `${figure(total)} registered ${total === 1 ? "institute" : "institutes"}`}
          </SheetDescription>
        </SheetHeader>

        {mismatch && (
          /*
            ⚠ THE PANEL SAYS SO WHEN IT DISAGREES WITH THE NUMBER THAT WAS
            CLICKED. This should never render — the panel and the count read the
            same RPC under the same filters, and migration 0102 counts the three
            types with a CHECK-exhaustive `filter (where ...)` — and that is
            exactly why it is here rather than trusted: the failure it guards is
            silent, and a client who spots it before we do has no way to tell
            which of the two figures is right.
          */
          <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground m-4 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              This panel lists {figure(total)} institute
              {total === 1 ? "" : "s"} but the report counted{" "}
              {figure(scope?.expected ?? 0)}. Please report this — the two should
              always agree.
            </span>
          </p>
        )}

        {scope && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
            <p className="text-muted-foreground text-xs">
              Full registration detail, {REGISTERED_INSTITUTES_PAGE_SIZE} per
              page.
            </p>
            {/*
              ⚠ THE WHOLE CLICKED CELL, AND THE FILTERS WITH IT. The download is
              the number that was clicked, because that number is what the reader
              is taking away. Sheet 1 of the workbook is this cell's institutes;
              the three summary sheets stay the whole filtered report, because
              narrowing them to one cell would leave three sheets each holding a
              single row. `buildRegisteredInstitutesExport` records that split.
            */}
            <Button asChild variant="outline" className="h-10">
              <a
                href={registeredInstitutesExportHref(filters, undefined, {
                  rep: scope.rep,
                  unassigned: scope.unassigned,
                  type: scope.type,
                })}
                download
              >
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download Excel
              </a>
            </Button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {state.phase === "loading" ? (
            <p className="text-muted-foreground p-4 text-sm">
              Loading institutes…
            </p>
          ) : state.phase === "error" ? (
            <p className="text-danger p-4 text-sm">{state.message}</p>
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground p-4 text-sm">
              No institute in this scope.
            </p>
          ) : (
            <ul className="divide-border divide-y">
              {rows.map((row) => (
                <li key={row.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium break-words">
                        {row.institute_name}
                      </p>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        #{Number(row.sr_no) || 0}
                      </p>
                    </div>
                    {row.status?.trim() && (
                      <Badge variant="neutral">{row.status.trim()}</Badge>
                    )}
                  </div>

                  {/*
                    Every remaining column, in the client's own order. Built from
                    `REGISTERED_INSTITUTE_COLUMNS` rather than from a list of its
                    own, so a column added to the table appears here too and the
                    two cannot say different things about one institute.
                  */}
                  <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                    {DETAIL_COLUMNS.map((column) => {
                      const value = column.value(row);
                      const missing = value === null || value === "";
                      return (
                        <div key={column.key} className="min-w-0">
                          <dt className="text-muted-foreground text-[11px]">
                            {column.label}
                          </dt>
                          <dd
                            className={
                              missing
                                ? "text-muted-foreground italic"
                                : "break-words"
                            }
                            title={missing ? NOT_PROVIDED : String(value)}
                          >
                            {registeredInstituteCellText(column, row)}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>

                  {/*
                    ⚠ SAID ONLY WHERE IT IS TRUE. `reassigned` is whether this
                    institute has reassignment history at all, so a reader can
                    tell "Registered By equals the current rep because it never
                    moved" from "…because it was moved back". Without it the two
                    columns agreeing is ambiguous.
                  */}
                  {row.reassigned && (
                    <p className="mt-2">
                      <Badge variant="secondary">
                        Reassigned since registration
                      </Badge>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t p-4">
            <span className="text-muted-foreground text-xs">
              Page {page} of {figure(pages)}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={page <= 1 || state.phase === "loading"}
                onClick={() => setPaged({ key: key ?? "", page: page - 1 })}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={page >= pages || state.phase === "loading"}
                onClick={() => setPaged({ key: key ?? "", page: page + 1 })}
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
