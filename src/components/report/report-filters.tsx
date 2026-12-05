"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PeriodControls } from "@/components/weekly/period-controls";
import { RangeControls } from "@/components/report/range-controls";
import { REPORT_PERIODS, type ReportPeriod } from "@/lib/periods";
import {
  DEFAULT_REPORT_MODE,
  MIN_REPORT_YEAR,
  REPORT_MODE_LABELS,
  type ReportRangeMode,
} from "@/lib/report-range";
import { INSTITUTE_SEARCH_MAX_LENGTH } from "@/lib/institute-search";

/**
 * `/report`'s filter bar: five range modes, a custom From/To, and an
 * institute-name search.
 *
 * ⚠ EVERYTHING LIVES IN THE URL, and nothing here filters a row that already
 * arrived. Both controls navigate; the server component above re-reads the same
 * parameters and re-counts. That is not an implementation detail — it is what
 * makes a filtered report a LINK (bookmarkable, sendable, and the back button
 * behaves), and it is what makes the Excel download honest: the export href is
 * built from the same `?from=&to=&q=` the table was built from, so the file and
 * the screen cannot disagree about what was counted.
 *
 * It is also why the institute search is server-side rather than a `.filter()`
 * over `model.rows` the way `RepInstituteSearch` is on `/institutes`. The
 * institute table here is PAGED at fifty rows by `audit_rep_institute_activity`
 * and carries SQL totals summed over every match, so a search applied in the
 * browser would narrow the visible rows while the footer totals, the "N
 * matching institutes" line and the .xlsx all went on counting the whole
 * registry. Migration 0083 pushed the match into that one function for exactly
 * that reason.
 *
 * ⚠ THE SEARCH BOX IS A FREE-TEXT "NAME CONTAINS", NEVER A DROPDOWN. The
 * client's standing ruling, recorded on `CallActivityFilters`: a full `<select>`
 * of every institute would be seven hundred-odd options rendered for a filter
 * that narrows a handful of rows. It matches name, city and area, the same
 * three fields the admin report matches.
 *
 * ⚠ APPLY ON A BUTTON (or Enter), NOT ON CHANGE — the same decision, for the
 * same reason, as `CallActivityFilters` and `RangeControls`: a text input fires
 * onChange for every keystroke, and a live search would re-run the whole report
 * against every prefix of what is being typed. The box sits in a real `<form>`
 * so Enter and the button run the identical handler and cannot drift apart.
 */
export function ReportFilters({
  mode,
  period,
  periodStart,
  from,
  to,
  search,
  notice,
  basePath = "/report",
}: {
  /** The mode actually in force, from `resolveReportRange()`. */
  mode: ReportRangeMode;
  /** The grid period the three tabs link to. Equals `mode` when gridded. */
  period: ReportPeriod;
  periodStart: string;
  /** The custom range as the inputs should re-render it. */
  from: string;
  to: string;
  /** The applied search, normalised. */
  search: string;
  /** What the URL asked for and did not get, if anything. */
  notice: string | null;
  basePath?: string;
}) {
  const router = useRouter();

  /** Every outgoing link carries the search, so changing mode never drops it. */
  const carried = search === "" ? undefined : { q: search };

  const modeHref = (next: ReportRangeMode) => {
    const params = new URLSearchParams({ period: next, start: periodStart });
    if (search !== "") params.set("q", search);
    return `${basePath}?${params.toString()}`;
  };

  function applySearch(value: string) {
    const next = value.trim().slice(0, INSTITUTE_SEARCH_MAX_LENGTH);
    const params = new URLSearchParams({ period: mode, start: periodStart });
    // The custom range has to survive a search, or searching would silently
    // throw the reader back to the default month.
    if (mode === "custom" && from && to) {
      params.set("from", from);
      params.set("to", to);
    }
    if (next !== "") params.set("q", next);
    router.push(`${basePath}?${params.toString()}`);
  }

  /*
   * Whether "Clear Filters" has anything to clear.
   *
   * The default is `period=monthly` with no search and no range, so anything
   * else is a filter. Rendered always rather than only when active, so the bar
   * does not change height as it is used — disabled says the same thing without
   * moving, which is the stance `RangeControls`' own Clear takes.
   */
  const filtered =
    mode !== DEFAULT_REPORT_MODE || search !== "" || from !== "" || to !== "";

  return (
    <div className="mb-4 space-y-2">
      <PeriodControls
        period={period}
        periodStart={periodStart}
        options={REPORT_PERIODS}
        basePath={basePath}
        extraParams={carried}
        extraOptions={[
          {
            value: "custom",
            label: REPORT_MODE_LABELS.custom,
            href: modeHref("custom"),
          },
          { value: "all", label: REPORT_MODE_LABELS.all, href: modeHref("all") },
        ]}
        activeExtra={mode === "custom" || mode === "all" ? mode : undefined}
        /* Nothing to step through under either extra mode — a custom range has
           two independent ends and all time has no start. */
        showNavigator={mode !== "custom" && mode !== "all"}
      />

      {mode === "custom" && (
        <RangeControls
          start={from}
          end={to}
          basePath={basePath}
          idPrefix="report-range"
          /* `from`/`to` with BOTH ends required: the reader has explicitly
             chosen Custom, so a half-filled pair is a form in progress rather
             than the "everything since April" question an optional range asks.
             `paramNames` is what lets the mandatory mode use the from/to
             spelling the rest of this screen's links already carry. */
          paramNames={{ from: "from", to: "to" }}
          minYear={MIN_REPORT_YEAR}
          extraParams={{
            period: "custom",
            ...(search === "" ? {} : { q: search }),
          }}
          hint="Filters by the date the work was logged. Both dates are needed; the Excel export covers up to 31 days."
          className="mb-0"
        />
      )}

      {mode === "all" && (
        <p className="text-muted-foreground bg-card border-border rounded-lg border px-3 py-2 text-xs">
          Every visit you have ever logged, with no date bound at all. The Excel
          export still covers at most 31 days, so choose Custom to download.
        </p>
      )}

      {/* The URL asked for something it did not get. Said out loud, because the
          alternative is a reader looking at this month while the address bar
          says something else — see MIN_REPORT_YEAR for the case that makes
          this concrete. */}
      {notice && (
        <p className="bg-warning-subtle text-warning-subtle-foreground rounded-md px-3 py-2 text-xs">
          {notice}
        </p>
      )}

      {/*
        THE SEARCH STAYS VISIBLE IN EVERY MODE, including All time. The two
        filters are independent questions — "this month" and "this school" — and
        the client asked for them to work separately as well as together, so
        hiding the box under any mode would make one of the three combinations
        unreachable.
      */}
      <form
        className="bg-card border-border flex flex-wrap items-end gap-3 rounded-lg border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          const typed = new FormData(event.currentTarget).get("q");
          applySearch(typed === null ? "" : String(typed));
        }}
      >
        <div className="min-w-[12rem] flex-1 space-y-1.5">
          <Label htmlFor="report-institute" className="text-xs">
            Institute
          </Label>
          <div className="relative">
            <SearchIcon
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
              aria-hidden
            />
            {/*
              UNCONTROLLED, AND KEYED ON THE APPLIED SEARCH.

              Uncontrolled because there is nothing to do with each keystroke:
              the value is only ever read on submit, and holding it in state
              would be a re-render per character for no behaviour. The value is
              taken off the form rather than from a ref for the same reason.

              Keyed because "Clear Filters" is a LINK — it navigates to a URL
              with no `?q=` without remounting this component, and a
              `defaultValue` does not follow a re-render. Without the key the
              cleared report would render under a box still showing the old
              text. A `key` is React's own way to reset state on a prop change;
              the alternative was a setState inside an effect, which is the
              cascading-render pattern the lint rule correctly refuses.
            */}
            <Input
              key={search}
              id="report-institute"
              name="q"
              className="h-11 pl-9"
              defaultValue={search}
              placeholder="Search by name, city or area"
              maxLength={INSTITUTE_SEARCH_MAX_LENGTH}
              autoComplete="off"
            />
          </div>
        </div>

        <Button type="submit" className="h-11">
          <SearchIcon className="size-4" aria-hidden />
          Search
        </Button>

        {/*
          A LINK, NOT A BUTTON, and it names the default explicitly rather than
          pointing at a bare `/report`. Both reach the same report — `monthly`
          is what an unparameterised URL resolves to — but a reader who copies
          this link gets the month they are looking at rather than whichever
          month they happen to open it in.

          `aria-disabled` plus `pointer-events-none` rather than the `disabled`
          prop: this renders as an `<a>`, and `disabled` is not an attribute an
          anchor has. Shown always rather than only when something is applied,
          so the bar does not change shape as it is used.
        */}
        <Button asChild variant="outline" className="h-11">
          <Link
            href={`${basePath}?period=${DEFAULT_REPORT_MODE}`}
            aria-disabled={!filtered}
            className={filtered ? undefined : "pointer-events-none opacity-50"}
          >
            <XIcon className="size-4" aria-hidden />
            Clear Filters
          </Link>
        </Button>
      </form>
    </div>
  );
}
