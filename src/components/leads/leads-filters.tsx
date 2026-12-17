"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterMultiSelect } from "@/components/leads/filter-multi-select";
import {
  LEAD_FILTER_FIELDS,
  emptyLeadFilters,
  leadFiltersActiveCount,
  leadViewHref,
  type LeadFilterKey,
  type LeadFilterOptions,
  type LeadFilters,
  type LeadScalarFilterKey,
  type LeadSort,
} from "@/lib/validation/lead-filters";

/**
 * The rep's leads filters: a free-text search and one multi-select per
 * categorical column.
 *
 * ⚠ THEY WRITE THE URL RATHER THAN FILTERING IN MEMORY, which is the opposite
 * of `institutes-browser.tsx` and is forced by the pagination. That screen
 * filters the list the server already sent, which is right when the whole list
 * is on the page; here the server slices to fifteen rows before rendering, so a
 * filter applied in the browser would narrow one page of fifteen and leave the
 * other pages untouched — the classic bug where searching finds nothing because
 * the match is on page four. The URL is therefore the single source of what is
 * being looked at, which also makes a filtered view something a rep can
 * bookmark or send to their lead.
 *
 * ⚠ THE CONTROLS ARE DERIVED FROM `LEAD_FILTER_FIELDS`, NOT TYPED OUT. Twelve
 * hand-written blocks would be twelve places for a label, a parameter name or a
 * sentinel to drift, and the previous version of this file had exactly that
 * problem at three: Source and Program were "the source picker, to the
 * character" and had to be kept so by a comment. The panel now maps the table
 * `validation/lead-filters.ts` holds, so a thirteenth filter is one row there
 * and appears here with its heading, its parameter and its options already
 * wired.
 *
 * ⚠ TWO CONTROLS ARE WRITTEN OUT BY HAND, AND BOTH ARE SCALARS RATHER THAN
 * CATEGORICAL FILTERS: the free-text search, and the registration-date range
 * added below it. Neither is a list of values a rep ticks, so neither is a row
 * in that table and neither can be derived from it — see `LeadScalarFilters`
 * for why a range in the field table would be handed an option list it cannot
 * fill. They are the three keys of `LEAD_SCALAR_FILTER_KEYS` and there is no
 * fourth place for a filter to live.
 *
 * ⚠ ONLY THE FIELDS THAT HAVE DATA GET A CONTROL, which is this pass's dynamic
 * half and replaces a worse answer. The old Program picker was rendered
 * DISABLED when the column was empty — reasonable for one control a rep had
 * been told about, and unusable at twelve: every export the client has sent so
 * far carries none of migration 0081's eight Format headings, so a panel that
 * rendered all twelve would be eight dead dropdowns above four live ones. An
 * empty option list means `my_leads()` returned no value for that column in any
 * of this rep's rows, so there is nothing a reader could pick and no question
 * the control could answer. Each one appears on its own the first time an
 * upload carries its column, with nothing to switch on — `leadFilterOptions()`
 * reads the rows, not a catalogue.
 *
 * ⚠ THE OPTIONS COME FROM THE ROWS THE SERVER ALREADY RETURNED, so a picker can
 * only ever offer a value that would find a row. There is no "Unassigned"
 * option and there must not be one: `my_leads()` excludes a null source
 * entirely, so it would be a filter that always finds nothing. The
 * `__unassigned__` sentinel the registry uses has no counterpart here for that
 * reason — the bucket is admin-only by construction, not by a filter being left
 * out.
 *
 * ⚠ THE `__all__` SENTINEL IS GONE WITH THE SELECTS THAT NEEDED IT. It existed
 * because a Radix `Select` cannot hold an empty string, so "any" had to be a
 * magic value that `apply()` translated back into an absent parameter. A
 * multi-select has a real empty state — the empty array — so "any" is now the
 * absence of the parameter at every layer and there is nothing to translate.
 * `leadFilterParams()` is the only thing that writes a parameter now, which is
 * also what stops the panel and the printout from disagreeing.
 *
 * `page` IS DROPPED ON EVERY CHANGE, which falls out of `leadFilterParams()`
 * not carrying it. Narrowing from four pages to one while sitting on page three
 * would otherwise land on an empty list — `auditWindow()` clamps the page to
 * the new total, so the row count would be right and the rows would be the last
 * fifteen of a shorter list rather than the first. Resetting to page one is
 * what a reader means by "filter".
 *
 * NOTHING HERE KNOWS ABOUT MASKING. There is no Mobile or Email filter because
 * `my_leads()` returns both as NULL for a masked row, so the values are absent
 * from the payload rather than withheld from the screen — see
 * `validation/lead-filters.ts`'s header for why that makes the mask hold
 * through the filters without a single `if (lead.masked)` on either side.
 */
export function LeadsFilters({
  options,
  filters,
  sort,
  unreadableDates = 0,
}: {
  /** Each field's values, from this rep's own rows. Empty = no control. */
  options: LeadFilterOptions;
  /** What the URL currently says. The only source of what is ticked. */
  filters: LeadFilters;
  /**
   * How many rows the active range is dropping for an unreadable date.
   *
   * ⚠ COUNTED ON THE SERVER AND PASSED IN, NOT COMPUTED HERE, because this
   * panel never receives a lead. It is handed the filters, the sort and the
   * OPTION LISTS — never the rows — which is what keeps a masked mobile out of
   * a client bundle as well as out of a picker. Recomputing the count here
   * would mean sending the rows to do it.
   *
   * Defaulted to 0 so the control renders unchanged wherever a caller has
   * nothing to say about it, and so the notice is absent rather than "0 leads"
   * in the ordinary case.
   */
  unreadableDates?: number;
  /**
   * The table's current order.
   *
   * ⚠ CARRIED ONLY SO CHANGING A FILTER DOES NOT THROW IT AWAY. This panel
   * rebuilds the whole URL on every change, so a push built from the filters
   * alone would silently reset a reader's sort the moment they ticked a city —
   * and they would have no way to tell that from the table simply reordering
   * itself. Nothing here reads or changes it; it is passed straight back out
   * through `leadViewHref()`.
   */
  sort: LeadSort;
}) {
  const router = useRouter();

  const activeCount = leadFiltersActiveCount(filters);

  /*
   * ⚠ SEEDED FROM THE URL ONCE, WITH NO EFFECT CHASING IT. The lazy initialiser
   * runs on mount and is deterministic from the props, so the server's HTML and
   * the first client render agree — which is the hydration rule `table-view.ts`
   * and `dates.ts` both record the cost of breaking.
   *
   * Seeded rather than fixed, because the two arrivals want opposite things: a
   * rep opening `/leads` fresh wants the table, not twelve collapsed controls
   * above it, while a rep opening a bookmarked or shared filtered URL has to be
   * able to SEE what is narrowing their list — a hidden active filter is a
   * screen that looks broken. After mount it is the reader's: applying a filter
   * does not re-seed it, so the panel stays exactly as they left it while they
   * work through the pages.
   *
   * ⚠ A LOCAL TOGGLE RATHER THAN `CollapsibleSection`. That component takes one
   * `label` and renders one button, and this header has to carry three things —
   * the toggle, the count of active filters and Clear all — on one row at phone
   * width. Bending its API to host them would make it worse for the four
   * screens that use it as it is.
   */
  const [open, setOpen] = useState(() => activeCount > 0);

  /** Push a whole filter state. The URL is rebuilt, never patched. */
  function push(next: LeadFilters) {
    /*
     * ⚠ THE SHARED BUILDER, NOT A QUERY STRING THIS PANEL WRITES FOR ITSELF.
     * `leadViewParams()` underneath returns ENTRIES so repeated keys survive —
     * a plain record cannot express `?city=Surat&city=Rajkot`, the second value
     * simply overwrites the first — and it is the same builder the Download PDF
     * link, the pager and every sort header use. A panel that assembled its own
     * URL would be a second encoding to keep in step with the printout's
     * reader, and it is where the sort would get lost.
     */
    router.push(leadViewHref(next, sort));
  }

  const setField = (key: LeadFilterKey, values: string[]) =>
    push({ ...filters, [key]: values });

  const setQuery = (q: string) => push({ ...filters, q });

  /*
   * ⚠ ONE SETTER FOR THE TWO DATE BOXES, AND IT REWRITES ONLY ITS OWN END.
   * `{ ...filters, [key]: value }` is the whole-filter-state equivalent of the
   * review page's `URLSearchParams.set(key, …)` — every other filter, the
   * search and the sort are carried through untouched, and `push()` below turns
   * the result back into a URL with the SHARED builder.
   *
   * ⚠ THAT IS WHY `RangeControls` IS NOT USED HERE, however exactly it matches
   * the shape of these two inputs. Its `extraParams` is a
   * `Record<string, string>`, which cannot express `?city=Surat&city=Rajkot` —
   * the second value of a repeated key overwrites the first — so wiring these
   * dates through it would have silently collapsed every multi-select on this
   * panel to its last value the moment a reader picked a date. The repeated
   * keys survive here because `leadViewParams()` returns ENTRIES; see
   * `push()`'s own note.
   *
   * CLEARING A BOX IS ALLOWED AND MEANS "no bound": an empty `type="date"`
   * reads as "", `leadFilterParams()` then writes no parameter, and the range
   * stops narrowing rather than becoming a bound of the epoch.
   */
  const setBound = (key: Extract<LeadScalarFilterKey, "from" | "to">, value: string) =>
    push({ ...filters, [key]: value });

  /** Every field that has something to offer, in the table's own order. */
  const live = LEAD_FILTER_FIELDS.filter((def) => options[def.key].length > 0);

  return (
    <div className="border-border bg-card mb-4 rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Button
          type="button"
          variant="ghost"
          className="h-10 px-2"
          aria-expanded={open}
          aria-controls="leads-filter-panel"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? (
            <ChevronUpIcon className="size-4" aria-hidden />
          ) : (
            <ChevronDownIcon className="size-4" aria-hidden />
          )}
          Filters
          {/*
            The count rides on the toggle as TEXT rather than as a dot, for the
            reason `view-picker.tsx` gives for its own: "this list is filtered"
            has to be readable, not merely visible. It is also what makes a
            collapsed panel honest — the reader can tell at a glance that
            something is narrowing the list without opening it.
          */}
          {activeCount > 0 && (
            <span className="bg-primary text-primary-foreground ml-1 rounded-full px-2 py-0.5 text-xs">
              {activeCount}
            </span>
          )}
        </Button>

        {/*
          ⚠ OUTSIDE THE COLLAPSED REGION, DELIBERATELY. A Clear all that is
          only reachable by first expanding the panel is the wrong way round:
          the reader who most needs it is the one looking at a short list and
          wondering why. It is absent rather than disabled when nothing is
          active — there is nothing to clear, and clearing a clean `/leads`
          would be a navigation that does nothing.

          ⚠ IT CLEARS THE FILTERS AND KEEPS THE ORDER. "Clear all" sits among
          the filters and is labelled about them, so throwing away a reader's
          sort as well would be a second, unasked-for change — and the sort is
          not something they can see is gone. `emptyLeadFilters()` with the
          current `sort` is the honest reading of the button.
        */}
        {activeCount > 0 && (
          <Button
            type="button"
            variant="outline"
            className="ml-auto h-10"
            onClick={() => router.push(leadViewHref(emptyLeadFilters(), sort))}
          >
            <XIcon className="size-4" aria-hidden />
            Clear all
          </Button>
        )}
      </div>

      <div id="leads-filter-panel" hidden={!open} className="border-border border-t p-3">
        <div className="space-y-2">
          <Label htmlFor="leads-search">Search student or application ID</Label>
          {/*
            A form, so Enter submits and a phone keyboard shows "Go". Searching
            is a navigation here rather than a keystroke-by-keystroke filter —
            every change is a round trip, and firing one per character would be
            fifteen navigations for a ten-letter name.
          */}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const typed = new FormData(event.currentTarget).get("q");
              setQuery(typeof typed === "string" ? typed : "");
            }}
            className="relative"
          >
            <SearchIcon
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
              aria-hidden
            />
            <Input
              /*
               * ⚠ UNCONTROLLED, AND THAT IS THE FIX FOR A REAL PROBLEM RATHER
               * THAN A SHORTCUT. Holding it in `useState(q)` needs
               * `useEffect(() => setSearch(q), [q])` to stay in step with the
               * URL after a navigation — and setState inside an effect body is
               * the cascading-render antipattern React now warns about and
               * this repo's eslint config refuses to build.
               *
               * `defaultValue` plus a `key` does the same job with no state at
               * all: the key changes when the URL does, React remounts the
               * input, and it mounts showing whatever the URL says. The same
               * remount-to-reset trick `/institutes/page.tsx` uses on
               * `InstitutesBrowser` and `purposes-panel.tsx` uses on its
               * campus editor.
               */
              key={filters.q}
              id="leads-search"
              name="q"
              type="search"
              className="h-11 pl-9"
              placeholder="Name or application ID"
              defaultValue={filters.q}
            />
          </form>
        </div>

        {/*
          ⚠ THE REGISTRATION-DATE RANGE, AND IT IS OUTSIDE THE `live` GRID ON
          PURPOSE. Every control in that grid is rendered only when the column
          has values to offer, because a multi-select with an empty option list
          can answer no question. A RANGE has no option list — it is two date
          boxes — so there is nothing for it to be empty of, and hiding it when
          this rep's snapshot happens to carry no registration dates would mean
          the control appearing and disappearing between uploads for no reason a
          reader could see. It filters nothing when both boxes are blank, which
          is the honest version of the same thing.

          ⚠ A PLAIN `type="date"` PAIR, WHICH IS THE REVIEW PAGE'S PATTERN
          (`visit-review.tsx`) RATHER THAN THIS SCREEN'S OWN `FilterMultiSelect`.
          Two bounds are not a list of values to tick, so none of that control's
          machinery — the option list, the search field, the count pill — has
          anything to do here.

          ⚠ AND IT IS THE ONE FILTER ON THIS PANEL WHOSE COLUMN DOES NOT SORT.
          `LEAD_COLUMNS` refuses Registration Date a sort header because the
          values are text in somebody else's locale's spelling and sorting them
          as strings orders them by day of month. Filtering is a different
          question and has a correct answer: `parseLeadRangeDate()` reads them
          day-first, with no month/day guessing, and a cell it cannot read is
          excluded while the range is active. See its note.
        */}
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="leads-from">Registered from</Label>
            <Input
              id="leads-from"
              type="date"
              className="h-11"
              /*
               * Controlled from the URL, unlike the search box above — and for
               * the opposite reason. That one is uncontrolled because typing
               * into it must NOT navigate per character; a date picker fires
               * one change when a day is chosen, so there is no cascade to
               * avoid and no `useEffect` chasing the URL.
               */
              value={filters.from}
              max={filters.to || undefined}
              onChange={(event) => setBound("from", event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="leads-to">Registered to</Label>
            <Input
              id="leads-to"
              type="date"
              className="h-11"
              value={filters.to}
              /*
               * `min` / `max` pin the two boxes to each other so the picker
               * cannot offer a From after its To. It is a CONVENIENCE, not the
               * rule: a hand-edited URL can still invert them, and
               * `filterLeads()` then honestly returns nothing rather than
               * quietly swapping the ends and showing a range nobody asked for.
               */
              min={filters.from || undefined}
              onChange={(event) => setBound("to", event.target.value)}
            />
          </div>
        </div>

        {/*
          ⚠ WHY A ROW WAS DROPPED, WHEN THE REASON IS NOT THE RANGE. While a
          range is active, `filterLeads()` excludes any row whose registration
          date it cannot read — blank, or not day-first — and that is correct:
          such a row cannot be shown to be inside "1–30 November". What it is
          not is SELF-EXPLANATORY. The rep sees the same "Nothing matches"
          whether no lead was registered that week or whether none of their
          leads has a date this parser will read, and the second is a fact about
          the export rather than about the week. `registration_date` is free
          text out of Meritto (0081), so one report author's locale can make
          every row in the file unreadable and the screen simply goes blank.

          Counted by the shared pure helper over the rows the OTHER filters
          keep, so the figure corresponds to the list it sits above; zero when
          no range is set, so this renders nothing in the ordinary case.
        */}
        {unreadableDates > 0 && (
          <p
            role="status"
            className="text-muted-foreground mt-2 text-xs"
          >
            {unreadableDates.toLocaleString("en-IN")}{" "}
            {unreadableDates === 1 ? "lead has" : "leads have"} a registration
            date we couldn&rsquo;t read, so {unreadableDates === 1 ? "it is" : "they are"}{" "}
            not shown while a date range is set. Clear the dates to see{" "}
            {unreadableDates === 1 ? "it" : "them"} again.
          </p>
        )}

        {live.length > 0 && (
          /*
            A responsive grid rather than `flex-wrap`, so twelve controls line
            up in columns instead of leaving a ragged last row — and so each one
            keeps a width its own longest value can be read at. One column on a
            phone, where each is full width and the sheet is what opens.
          */
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {live.map((def) => (
              <div key={def.key} className="space-y-2">
                <Label htmlFor={`leads-filter-${def.key}`}>{def.label}</Label>
                {/*
                  The `id` goes on the wrapper rather than the trigger: the
                  control renders TWO shells (a popover from `md`, a bottom
                  sheet below) and only one is ever live, so putting the id on
                  a trigger would duplicate it. Each trigger carries its own
                  `aria-label` from the same heading, which is what a screen
                  reader actually announces.
                */}
                <div id={`leads-filter-${def.key}`}>
                  <FilterMultiSelect
                    label={def.label}
                    options={options[def.key]}
                    selected={filters[def.key]}
                    onChange={(next) => setField(def.key, next)}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/*
          Every categorical column is empty in this rep's rows — which is not an
          error and not an edge case worth hiding. It happens to a rep whose
          whole snapshot carries only names and contact details, and saying so
          is better than a search box floating alone with no explanation.

          It names the two controls that ARE still here, the search and the date
          range, rather than claiming there is nothing to filter by at all —
          which it used to, truthfully, before the range existed.
        */}
        {live.length === 0 && (
          <p className="text-muted-foreground mt-3 text-sm">
            Your leads carry no source, program or status values yet, so there
            are no lists to pick from. Search by name or application ID, or
            narrow by registration date, above.
          </p>
        )}
      </div>
    </div>
  );
}
