"use client";

import { useEffect, useState } from "react";
import {
  FileSpreadsheetIcon,
  EyeOffIcon,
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
import { createClient } from "@/lib/supabase/client";
import {
  LEAD_DRILL_PAGE,
  getLeadRows,
  leadDrillExportHref,
  type LeadDrillRow,
  type LeadDrillScope,
} from "@/lib/leads-drilldown";

/**
 * The leads behind one clicked figure.
 *
 * ⚠ REACT STATE, NOT A ROUTE. Closing the panel must leave the report's
 * filters, its collapsed cards and both scroll positions exactly as they were —
 * so this is a Sheet over the page, opened by a callback, and nothing it does
 * touches the URL. A `router.push` would re-run the server page, rebuild a
 * twenty-column grid per rep and land the reader back at the top of it. The
 * same decision, for the same reason, `FieldActivityPanel` records.
 *
 * ⚠ SERVER-PAGINATED, WHICH IS WHERE IT PARTS COMPANY WITH THAT PANEL. Field
 * activity pages in memory with `auditWindow()` because one cell is a few
 * hundred visits. One cell here is an intersection of an 80,000-row snapshot
 * and the client's largest source carries five figures alone, so the rows for a
 * cell are fetched a page at a time with `p_limit` / `p_offset`, and
 * `total_count` — a window over the whole match — is how the panel knows how
 * many pages there are. Copying `auditWindow` here is the mistake to avoid: it
 * is the right answer to a different size of problem.
 *
 * ⚠ IT FETCHES FROM THE BROWSER, and that is safe for the same reason the
 * screen is: `lead_rows()` is SECURITY DEFINER but raises for a rep and for a
 * rep the caller does not supervise, and it masks email and mobile in SQL. The
 * browser client carries the ANON key; there is no elevated key on this path.
 *
 * ⚠ THE MASK IS THE DATABASE's AND IS NEVER UNDONE HERE. A masked row arrives
 * with `email` and `mobile` null — there is no value in the payload to reveal.
 * What this component adds is the REASON, so a blank reads as "withheld" rather
 * than as "we have no number for them", which are different facts about a lead.
 *
 * ⚠ THE RECORD COUNT IS CHECKED AGAINST THE NUMBER THAT WAS CLICKED. A
 * drill-down that disagrees with its own figure is worse than none: a client
 * sees two plausible numbers and nothing says which is wrong. So the clicked
 * figure travels in `scope.expected` and the panel SAYS SO when `total_count`
 * does not match, rather than quietly rendering a different list.
 */

type Phase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; rows: LeadDrillRow[]; total: number };

const LOADING: Phase = { phase: "loading" };

const DASH = "—";
const text = (value: string | null | undefined) => value?.trim() || DASH;
const figure = (value: number) => value.toLocaleString("en-IN");

export function LeadsDrilldownPanel({
  scope,
  filters,
  filterParams,
  onClose,
}: {
  /** Null when nothing is open — the Sheet stays closed and nothing fetches. */
  scope: LeadDrillScope | null;
  /** The report's filters, as the RPC's own argument names. */
  filters: Record<string, unknown>;
  /** The same filters as URL pairs, for the download. One builder, two forms. */
  filterParams?: readonly (readonly [string, string])[];
  onClose: () => void;
}) {
  /**
   * ⚠ EVERY PIECE OF STATE CARRIES THE KEY IT BELONGS TO, AND NOTHING IS RESET
   * BY AN EFFECT.
   *
   * The obvious shape — three `setState` calls at the top of the fetch effect to
   * clear the rows, the search and the page — is a cascading render on every
   * click and is what `react-hooks/set-state-in-effect` warns about. Stamping
   * each piece with the key it was produced for and comparing during render
   * gets the same behaviour with no extra pass: click a different cell, `key`
   * changes, the last cell's rows stop matching, and the panel reads as loading
   * with an empty search again — derived, not re-assigned. The shape is
   * `FieldActivityPanel`'s.
   *
   * ⚠ THE FILTERS ARE PART OF THE KEY, NOT ONLY THE CELL. Applying a filter
   * navigates to this same route, so the grid keeps its place in the tree and
   * this panel keeps its `scope` — it can therefore still be open when the
   * reader's selection changes underneath it. Keyed on the cell alone the
   * effect would not refetch, and the panel would go on showing the previous
   * selection's rows under a heading taken from the new grid.
   */
  const scopeKey = scope
    ? [
        scope.rep ?? "all",
        scope.source ?? "all",
        scope.field ?? "total",
        scope.value ?? "",
        scope.valueNull ? "null" : "",
      ].join("|")
    : null;
  const key = scopeKey && `${scopeKey}|${JSON.stringify(filters)}`;

  const [loaded, setLoaded] = useState<{
    key: string;
    page: number;
    query: string;
    phase: Phase;
  } | null>(null);
  const [search, setSearch] = useState({ key: "", text: "", page: 1 });

  const query = search.key === key ? search.text : "";
  const page = search.key === key ? search.page : 1;

  // A result belongs to this view only if the cell, the filters, the page AND
  // the search it was fetched for all still match. Anything else is stale and
  // reads as loading — which is true, because the effect below is refetching.
  const state: Phase =
    loaded && loaded.key === key && loaded.page === page && loaded.query === query
      ? loaded.phase
      : LOADING;

  useEffect(() => {
    if (!scope || !key) return;
    let live = true;

    void (async () => {
      const result = await getLeadRows(createClient(), scope, filters, {
        limit: LEAD_DRILL_PAGE,
        offset: (page - 1) * LEAD_DRILL_PAGE,
        q: query,
      });
      // The reader may have closed the panel, paged on, or clicked another cell
      // while this was in flight; writing then would show one request's rows
      // under another's heading. The key check during render would catch it
      // too — this just avoids the pointless state write.
      if (!live) return;
      setLoaded({
        key,
        page,
        query,
        phase: result.ok
          ? { phase: "ready", rows: result.page.rows, total: result.page.total }
          : { phase: "error", message: result.error },
      });
    })();

    return () => {
      live = false;
    };
    // `key`, `page` and `query` rather than `scope` or `filters`: both objects
    // are rebuilt on every render of the grid above, and depending on them
    // would refetch for ever. These three are the only things that change the
    // query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page, query]);

  const rows = state.phase === "ready" ? state.rows : [];
  const total = state.phase === "ready" ? state.total : 0;
  const pages = Math.max(1, Math.ceil(total / LEAD_DRILL_PAGE));
  const searching = query.trim() !== "";

  /*
   * ⚠ ONLY WHEN THE SEARCH IS EMPTY. With a search applied `total_count` is the
   * SEARCH's count, which is supposed to be smaller than the clicked figure —
   * checking it then would fire the warning on correct behaviour, every time
   * anybody typed, and the warning would stop meaning anything.
   */
  const mismatch =
    state.phase === "ready" &&
    scope !== null &&
    !searching &&
    total !== scope.expected;

  const setQuery = (value: string) =>
    setSearch({ key: key ?? "", text: value, page: 1 });
  const setPage = (next: number) =>
    setSearch({ key: key ?? "", text: query, page: next });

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
          <SheetTitle className="pr-10">{scope?.title ?? "Leads"}</SheetTitle>
          <SheetDescription>
            {state.phase === "loading"
              ? "Loading…"
              : state.phase === "error"
                ? "Could not load these leads."
                : searching
                  ? `${figure(total)} matching ${total === 1 ? "lead" : "leads"}`
                  : `${figure(total)} ${total === 1 ? "lead" : "leads"}`}
          </SheetDescription>
        </SheetHeader>

        {mismatch && (
          /*
            ⚠ THE PANEL SAYS SO WHEN IT DISAGREES WITH THE NUMBER THAT WAS
            CLICKED. This should never render — `lead_rows()`' bucket predicates
            are copies of the grid's own `filter (where ...)` clauses and
            migration 0099 §8g asserts the literals still match in both bodies —
            and that is exactly why it is here rather than trusted: the failure
            it guards is silent, and a client who spots it before we do has no
            way to tell which of the two figures is right.
          */
          <p className="border-warning-subtle bg-warning-subtle text-warning-subtle-foreground m-4 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              This panel lists {figure(total)} lead{total === 1 ? "" : "s"} but
              the report counted {figure(scope?.expected ?? 0)}. Please report
              this — the two should always agree.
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
              placeholder="Search name, application ID, city, counsellor…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search these leads"
            />
          </div>
          {scope && (
            /*
              ⚠ THE WHOLE CLICKED SCOPE, NOT THE SEARCH RESULT. The search box
              narrows what is on screen; the download is the number that was
              clicked, because that number is what the reader is taking away. A
              download that silently followed the search would be a different
              figure under the same name.
            */
            <Button asChild variant="outline" className="h-10">
              <a href={leadDrillExportHref(scope, filterParams)} download>
                <FileSpreadsheetIcon className="size-4" aria-hidden />
                Download Excel
              </a>
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {state.phase === "loading" ? (
            <p className="text-muted-foreground p-4 text-sm">Loading leads…</p>
          ) : state.phase === "error" ? (
            <p className="text-danger p-4 text-sm">{state.message}</p>
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground p-4 text-sm">
              {searching
                ? "No lead matches that search."
                : "No leads in this scope."}
            </p>
          ) : (
            <ul className="divide-border divide-y">
              {rows.map((row) => (
                <li key={row.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium break-words">
                        {text(row.name)}
                      </p>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        {row.source_name}
                        {row.city?.trim() ? ` · ${row.city.trim()}` : ""}
                        {row.state?.trim() ? `, ${row.state.trim()}` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {row.payment_status?.trim() && (
                        <Badge variant="neutral">{row.payment_status.trim()}</Badge>
                      )}
                      {row.verification_status?.trim() && (
                        <Badge variant="secondary">
                          {row.verification_status.trim()}
                        </Badge>
                      )}
                    </div>
                  </div>

                  <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                    <Fact label="Programme" value={text(row.programs)} />
                    <Fact
                      label="Counsellor status"
                      value={text(row.counsellor_status)}
                    />
                    <Fact label="Counsellor" value={text(row.counsellor_name)} />
                    <Fact
                      label="Form initiated"
                      value={text(row.form_initiated)}
                    />
                    <Fact
                      label="Registered"
                      value={text(row.registration_date)}
                    />
                    <Fact
                      label="Application ID"
                      value={text(row.application_id)}
                    />
                    {/*
                      Only when set, unlike the facts above. A lead has one of
                      the two at most, and an upload without the columns has
                      neither, so a dash would sit on every row saying nothing.
                    */}
                    {row.daat_attendance?.trim() && (
                      <Fact
                        label="DAAT Attendance"
                        value={row.daat_attendance.trim()}
                      />
                    )}
                    {row.kuat_attendance?.trim() && (
                      <Fact
                        label="KUAT Attendance"
                        value={row.kuat_attendance.trim()}
                      />
                    )}
                    <Contact label="Mobile" value={row.mobile} />
                    <Contact label="Email" value={row.email} />
                  </dl>

                  {/*
                    ⚠ SAID ONCE PER ROW, AND ONLY WHEN THE ROW ITSELF IS MASKED.
                    `masked` is the per-upload, per-source flag — it is NOT the
                    reason a team lead sees no number, which is the caller's role
                    and applies to every row at once. Saying "masked" there would
                    be a wrong explanation, so `Contact` prints the neutral
                    "Withheld" and this badge adds the specific reason only where
                    it is the true one.
                  */}
                  {row.masked && (
                    <p className="mt-2">
                      <Badge variant="warning">
                        <EyeOffIcon className="size-3" aria-hidden />
                        Contact masked for this source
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
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={page >= pages || state.phase === "loading"}
                onClick={() => setPage(page + 1)}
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

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="truncate" title={value}>
        {value}
      </dd>
    </div>
  );
}

/**
 * A contact field, or the fact that it was withheld.
 *
 * ⚠ "Withheld" AND NOT A DASH, AND THE DISTINCTION IS THE POINT. A dash means
 * "this lead has no mobile number"; a null arriving from `lead_rows()` means
 * "you are not being shown it" — because the row was masked for this upload, or
 * because the reader is a team lead and CLAUDE.md's rule is that a supervisor
 * sees figures and never a phone number. Those are different facts about a
 * lead, and printing the same character for both would quietly teach a reader
 * that the client's data is emptier than it is.
 *
 * ⚠ AND THERE IS NOTHING HERE TO REVEAL. The value is not in the payload: the
 * mask is applied in SQL, in `lead_rows()` itself. This component cannot
 * un-mask and must never grow a prop that lets a caller try.
 */
function Contact({ label, value }: { label: string; value: string | null }) {
  const withheld = value === null;
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd
        className={withheld ? "text-muted-foreground italic" : "truncate"}
        title={withheld ? "Not shown" : (value ?? undefined)}
      >
        {withheld ? "Withheld" : (value.trim() || DASH)}
      </dd>
    </div>
  );
}
