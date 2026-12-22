"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FilterIcon, RotateCcwIcon, SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TYPE_LABELS, type InstituteType } from "@/lib/validation/institute";
import {
  EMPTY_VISIT_ACTIVITY_FILTERS,
  VISIT_ACTIVITY_TYPES,
  visitActivityFiltersActiveCount,
  visitActivityHref,
  type VisitActivityFilters,
} from "@/lib/validation/visit-activity-filters";

/**
 * The Visit Activity Report's filter bar: a name search and three filters.
 *
 * ⚠ ALL TIME IS THE DEFAULT AND IT IS TWO EMPTY DATE FIELDS. There is no "All
 * Time" radio to select, because selecting it would be selecting the absence of
 * a range — the fields start empty, the report opens on the whole history, and
 * the line under the controls says so in words. A mode control would be a second
 * way of saying the same thing and a second thing to keep in step.
 *
 * ⚠ APPLY IS A BUTTON, NOT AN ON-CHANGE NAVIGATION. The common control here is
 * a TEXT field, and a report that re-queried on every keystroke would fire a
 * server render per letter. So the bar holds a DRAFT and navigates once — the
 * same shape, for the same reason, the Registered Institutes Report's bar uses.
 *
 * ⚠ THE DRAFT IS SEEDED FROM THE URL AND IS NOT KEPT IN STEP WITH IT. `useState`
 * takes the server's filters as its initial value only; after that the reader
 * owns the draft until they press Apply. That is what makes "change three
 * things, then apply" possible, and it is why Reset writes the empty filters to
 * the URL rather than only to the draft — a Reset that left the URL alone would
 * clear the controls while the report below them stayed filtered.
 *
 * ⚠ APPLY NAVIGATES; IT DOES NOT POST. Every filter lives in the URL, so a
 * filtered report can be reloaded, shared and printed, and the export route
 * rebuilds the same filters from the same query string through the same reader.
 * A client-side-only filter would leave the download answering a different
 * question from the screen.
 *
 * ⚠ THE STATUS PICKER'S OPTIONS ARE THE LIVE CATALOGUE, PASSED IN. An admin
 * maintains `public.institute_statuses` (0026), so a hard-coded list here would
 * silently drop a status the moment one was added — the same reason
 * `SEED_STATUS_CATALOGUE` is described as a seed and a fallback rather than as
 * the vocabulary. A `<select>` rather than a multi-select because the filter is
 * ONE status: the column it narrows holds one value per row.
 */
export function VisitActivityFilterBar({
  filters,
  statuses,
}: {
  filters: VisitActivityFilters;
  /** The active institute statuses, in the admin's own sort order. */
  statuses: readonly string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<VisitActivityFilters>(filters);

  const go = (next: VisitActivityFilters) => {
    setDraft(next);
    startTransition(() => router.push(visitActivityHref(next)));
  };

  const activeCount = visitActivityFiltersActiveCount(draft);
  const appliedCount = visitActivityFiltersActiveCount(filters);
  const rangeActive = draft.from !== "" || draft.to !== "";

  return (
    <Card className="no-print mb-6">
      <CardContent className="pt-6">
        {/*
          A FORM, so Enter in the search field applies rather than doing nothing.
          `onSubmit` is the same path the button takes — a text filter whose
          Enter key is inert is the first thing a reader tries.
        */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            go(draft);
          }}
        >
          <div className="mb-3">
            <Label htmlFor="va-q" className="mb-1.5 block text-xs">
              Search
            </Label>
            <div className="relative">
              <SearchIcon
                className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
                aria-hidden
              />
              <Input
                id="va-q"
                className="h-10 pl-8"
                /*
                  THE NAME AND NOTHING ELSE, which is what the brief asks for and
                  what the RPC does — `strpos(lower(i.name), …)`. The placeholder
                  says so, because a reader who types a city into a box labelled
                  only "Search" reads an empty report as a broken filter.
                */
                placeholder="Institute name…"
                value={draft.q}
                onChange={(event) =>
                  setDraft({ ...draft, q: event.target.value })
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[12rem] flex-1">
              <Label htmlFor="va-type" className="mb-1.5 block text-xs">
                Institute type
              </Label>
              <select
                id="va-type"
                className="border-input bg-card ring-offset-background focus-visible:ring-ring h-10 w-full rounded-md border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
                value={draft.type}
                onChange={(event) =>
                  setDraft({ ...draft, type: event.target.value })
                }
              >
                <option value="">All types</option>
                {VISIT_ACTIVITY_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type as InstituteType]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[14rem] flex-1">
              <Label htmlFor="va-status" className="mb-1.5 block text-xs">
                Last visit status
              </Label>
              <select
                id="va-status"
                className="border-input bg-card ring-offset-background focus-visible:ring-ring h-10 w-full rounded-md border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
                value={draft.status}
                onChange={(event) =>
                  setDraft({ ...draft, status: event.target.value })
                }
              >
                <option value="">All statuses</option>
                {statuses.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>

            {/*
              ⚠ A PLAIN FROM/TO PAIR WITH ISO VALUES. `visits.date` is a DATE
              already in the Asia/Kolkata calendar — `log_visit()` dates it with
              `app_today()` — so the bound a reader types needs no conversion at
              either end. What travels is a `date` input's own ISO value, so the
              browser's locale cannot change which month is meant.
            */}
            <div className="min-w-[9rem]">
              <Label htmlFor="va-from" className="mb-1.5 block text-xs">
                Visits from
              </Label>
              <Input
                id="va-from"
                type="date"
                className="h-10"
                max={draft.to || undefined}
                value={draft.from}
                onChange={(event) =>
                  setDraft({ ...draft, from: event.target.value })
                }
              />
            </div>
            <div className="min-w-[9rem]">
              <Label htmlFor="va-to" className="mb-1.5 block text-xs">
                Visits to
              </Label>
              <Input
                id="va-to"
                type="date"
                className="h-10"
                min={draft.from || undefined}
                value={draft.to}
                onChange={(event) =>
                  setDraft({ ...draft, to: event.target.value })
                }
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button type="submit" className="h-10" disabled={pending}>
              <FilterIcon className="size-4" aria-hidden />
              Apply Filters
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10"
              /*
                ⚠ DISABLED ONLY WHEN THERE IS NOTHING TO RESET IN EITHER PLACE. A
                reader may have cleared every control without pressing Apply, in
                which case the DRAFT is empty and the URL is not — and Reset is
                then the thing that actually clears the report.
              */
              disabled={pending || (activeCount === 0 && appliedCount === 0)}
              onClick={() => go({ ...EMPTY_VISIT_ACTIVITY_FILTERS })}
            >
              <RotateCcwIcon className="size-4" aria-hidden />
              Reset Filters
            </Button>
            {activeCount > 0 && (
              <span className="text-muted-foreground text-xs">
                {activeCount} filter{activeCount === 1 ? "" : "s"} set
                {activeCount !== appliedCount && " — not applied yet"}
              </span>
            )}
          </div>

          <p className="text-muted-foreground mt-3 flex items-start gap-2 text-xs">
            <FilterIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {rangeActive ? (
                <>
                  Both dates are inclusive. A range narrows the visit count, the
                  dates listed, the last visit and the check-in and check-out
                  times to visits made inside it &mdash; clear both to go back to
                  the whole history.
                </>
              ) : (
                <>
                  Showing <strong>all time</strong>: every visit you have ever
                  logged. Set a From or a To date to narrow it.
                </>
              )}
            </span>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
