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
}: {
  /** Each field's values, from this rep's own rows. Empty = no control. */
  options: LeadFilterOptions;
  /** What the URL currently says. The only source of what is ticked. */
  filters: LeadFilters;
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
        */}
        {live.length === 0 && (
          <p className="text-muted-foreground mt-3 text-sm">
            Your leads carry no source, program or status values yet, so there is
            nothing to filter by. Search by name or application ID above.
          </p>
        )}
      </div>
    </div>
  );
}
