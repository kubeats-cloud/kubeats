"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FilterIcon, RotateCcwIcon, SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterMultiSelect } from "@/components/leads/filter-multi-select";
import { RepFilterSelect } from "@/components/report/rep-filter-select";
import type { RegisteredInstitutesOption } from "@/lib/registered-institutes";
import {
  ASSIGNMENT_LABELS,
  ASSIGNMENT_VALUES,
  REGISTERED_INSTITUTES_FILTERS,
  emptyRegisteredInstitutesFilters,
  registeredInstitutesFiltersActiveCount,
  registeredInstitutesHref,
  type AssignmentFilter,
  type RegisteredInstitutesFilterKey,
  type RegisteredInstitutesFilters,
} from "@/lib/validation/registered-institutes-filters";

/**
 * The Registered Institutes Report's filter bar.
 *
 * ⚠ IT BUILDS ITS CONTROLS BY MAPPING THE FIELD TABLE, never by listing them.
 * Adding a filter is one entry in `REGISTERED_INSTITUTES_FILTERS` and it appears
 * here, in the URL, in all three RPC calls and in the download — which is the
 * whole point of that table, and what the derivation guard test pins.
 *
 * ⚠ APPLY IS A BUTTON HERE, AND THE LEADS REPORT'S BAR APPLIES ON CHANGE. That
 * is a real difference and it is the client's, asked for by name in their
 * section 6 ("Apply Filters + Reset Filters buttons"). It also happens to be the
 * right shape for THIS report and the wrong one for that one: there are fifteen
 * controls here against the leads report's seven, and the common search bar is a
 * TEXT field — a report that re-queried on every keystroke would fire a
 * three-RPC page render per letter. So the bar holds a DRAFT and navigates once.
 *
 * ⚠ THE DRAFT IS SEEDED FROM THE URL AND IS NOT KEPT IN STEP WITH IT. `useState`
 * takes the server's filters as its initial value only; after that the reader
 * owns the draft until they press Apply. That is what makes "change four things,
 * then apply" possible, and it is why Reset writes the empty filters to the URL
 * rather than only to the draft — a Reset that left the URL alone would clear
 * the controls while the report below them stayed filtered.
 *
 * ⚠ APPLY NAVIGATES; IT DOES NOT POST. Every filter lives in the URL, so a
 * filtered report can be reloaded, shared and printed, and the export route
 * rebuilds the same filters from the same query string through the same reader.
 * A client-side-only filter would leave the download answering a different
 * question from the screen.
 *
 * ⚠ OPTIONS COME FROM THE REPORT'S OWN PAYLOAD, UNFILTERED.
 * `registered_institutes_summary.filter_options` is computed over the in-scope
 * registry with the caller's filters deliberately IGNORED — migration 0102 §4
 * explains why at length: options computed over the FILTERED rows collapse to
 * the value already chosen, so a reader who picks one city could never pick a
 * second.
 *
 * ⚠ AND A CONTROL WITH NO OPTIONS IS NOT RENDERED. A picker that opens onto
 * nothing is worse than an absent one: it reads as a broken control rather than
 * as an absent dimension. On a registry where no institute carries a Class 11
 * stream, that filter simply is not there. The rep's own filter panel and the
 * leads report's bar both make the same call.
 *
 * ⚠ THREE OF THE TWELVE ARE ID-KEYED AND USE A DIFFERENT CONTROL, AND THAT IS
 * CORRECTNESS RATHER THAN TASTE. Campus, Team Lead and Representative filter on
 * `uuid` columns, and two people called Priya Sharma is an ordinary thing in a
 * five-campus team — `FilterMultiSelect` is keyed on the VALUE, so a
 * string-keyed list would give that pair one key, one tick and one
 * `aria-selected`, and the URL could not say which was meant. `RepFilterSelect`
 * is the id-keyed control that already exists for exactly this, and
 * `rep-filter-select.tsx`'s header records why `FilterMultiSelect` must not be
 * widened to take ids. What this report added to it is one optional `noun`, so
 * the trigger can say "All Campuses" rather than "All Representatives".
 */
export function RegisteredInstitutesFilterBar({
  filters,
  options,
}: {
  filters: RegisteredInstitutesFilters;
  /** `filter_options` from the summary payload, by the field table's keys. */
  options: Record<string, RegisteredInstitutesOption[]>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<RegisteredInstitutesFilters>(filters);

  const go = (next: RegisteredInstitutesFilters) => {
    setDraft(next);
    startTransition(() => router.push(registeredInstitutesHref(next)));
  };

  const activeCount = registeredInstitutesFiltersActiveCount(draft);
  const appliedCount = registeredInstitutesFiltersActiveCount(filters);
  const rangeActive = draft.from !== "" || draft.to !== "";

  return (
    <Card className="no-print mb-6">
      <CardContent className="pt-6">
        {/*
          A FORM, so Enter in the search field applies rather than doing nothing.
          `onSubmit` is the same path the button takes — a text filter whose
          Enter key is inert is the one thing readers reliably try first.
        */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            go(draft);
          }}
        >
          {/*
            ⚠ THE COMMON SEARCH BAR IS ABOVE THE PICKERS AND SPANS THE WIDTH.
            It is one control against fifteen and it searches six fields at once
            (name, representative, address, city, area, PIN — migration 0102's
            own predicate), so it is the thing most readers reach for first and
            the thing that is least like the others.
          */}
          <div className="mb-3">
            <Label htmlFor="ri-q" className="mb-1.5 block text-xs">
              Search
            </Label>
            <div className="relative">
              <SearchIcon
                className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
                aria-hidden
              />
              <Input
                id="ri-q"
                className="h-10 pl-8"
                placeholder="Institute name, representative, address, city, area or PIN…"
                value={draft.q}
                onChange={(event) =>
                  setDraft({ ...draft, q: event.target.value })
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {REGISTERED_INSTITUTES_FILTERS.map((def) => {
              const values = options[def.key] ?? [];
              // A picker that opens onto nothing reads as broken. See the header.
              if (values.length === 0) return null;
              const selected = draft[def.key as RegisteredInstitutesFilterKey];

              return (
                <div key={def.key} className="min-w-[12rem] flex-1">
                  <Label
                    htmlFor={def.uuid ? `ri-${def.key}` : undefined}
                    className="mb-1.5 block text-xs"
                  >
                    {def.label}
                  </Label>
                  {def.uuid ? (
                    <RepFilterSelect
                      id={`ri-${def.key}`}
                      /*
                        `RepFilterOption` is `{id, name}` and the payload is
                        `{value, label}` — the same pair under two names, mapped
                        here rather than by changing either side. The control is
                        shared with `/activity`, whose options genuinely ARE
                        reps; the report's are campuses and team leads too.
                      */
                      options={values.map((option) => ({
                        id: option.value,
                        name: option.label,
                      }))}
                      selected={selected}
                      onChange={(next) =>
                        setDraft({
                          ...draft,
                          [def.key]: next,
                        } as RegisteredInstitutesFilters)
                      }
                      noun={nounFor(def.key, def.label)}
                    />
                  ) : (
                    <FilterMultiSelect
                      label={def.label}
                      /*
                        The nine text filters key on the value itself, which IS
                        the identity for a city or a board. `label` and `value`
                        are the same string for all nine except Institute Type,
                        whose label comes from `TYPE_LABELS` — so the control is
                        handed the LABELS and the shaping layer maps back.
                      */
                      options={values.map((option) => option.label)}
                      selected={selected.map(
                        (value) =>
                          values.find((option) => option.value === value)
                            ?.label ?? value,
                      )}
                      onChange={(next) =>
                        setDraft({
                          ...draft,
                          [def.key]: next.map(
                            (label) =>
                              values.find((option) => option.label === label)
                                ?.value ?? label,
                          ),
                        } as RegisteredInstitutesFilters)
                      }
                      // The client's section 6, by name. See the prop's own note
                      // for why it is opt-in and off for the leads report.
                      selectAll
                    />
                  )}
                </div>
              );
            })}

            {/*
              Assigned / Unassigned — a plain select, because it is three states
              and not a list. See `ASSIGNMENT_VALUES`.
            */}
            <div className="min-w-[12rem] flex-1">
              <Label htmlFor="ri-assigned" className="mb-1.5 block text-xs">
                Assignment
              </Label>
              <select
                id="ri-assigned"
                className="border-input bg-card ring-offset-background focus-visible:ring-ring h-10 w-full rounded-md border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
                value={draft.assigned}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    assigned: event.target.value as AssignmentFilter,
                  })
                }
              >
                <option value="">{ASSIGNMENT_LABELS[""]}</option>
                {ASSIGNMENT_VALUES.map((value) => (
                  <option key={value} value={value}>
                    {ASSIGNMENT_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>

            {/*
              ⚠ A PLAIN FROM/TO PAIR, AND THE VALUES ARE ISO. `created_at` is a
              `timestamptz` and migration 0102 reads it through
              `at time zone 'Asia/Kolkata'`, so the bound a reader types is the
              app's own calendar day. What travels here is a `date` input's own
              ISO value, so the browser's locale cannot change which month is
              meant.
            */}
            <div className="min-w-[9rem]">
              <Label htmlFor="ri-from" className="mb-1.5 block text-xs">
                Registered from
              </Label>
              <Input
                id="ri-from"
                type="date"
                className="h-10"
                value={draft.from}
                onChange={(event) =>
                  setDraft({ ...draft, from: event.target.value })
                }
              />
            </div>
            <div className="min-w-[9rem]">
              <Label htmlFor="ri-to" className="mb-1.5 block text-xs">
                Registered to
              </Label>
              <Input
                id="ri-to"
                type="date"
                className="h-10"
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
                ⚠ DISABLED ONLY WHEN THERE IS NOTHING TO RESET IN EITHER PLACE.
                A reader may have cleared every control without pressing Apply,
                in which case the DRAFT is empty and the URL is not — and Reset
                is then the thing that actually clears the report. Checking both
                is what stops the control going dead at exactly that moment.
              */
              disabled={pending || (activeCount === 0 && appliedCount === 0)}
              onClick={() => go(emptyRegisteredInstitutesFilters())}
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

          {rangeActive && (
            /*
              ⚠ SAID OUT LOUD, BECAUSE THE BOUND IS A CALENDAR DAY AND THE COLUMN
              IS A TIMESTAMP. An institute registered at 23:30 IST on the 20th
              falls on the 20th, not the 21st, because 0102 reads `created_at`
              through `at time zone 'Asia/Kolkata'` — the same rule `app_today()`
              and `todayISO()` pin. Without this line a reader comparing a
              one-day range against a UTC export would think a row had gone
              missing. Both bounds are INCLUSIVE.
            */
            <p className="text-muted-foreground mt-3 flex items-start gap-2 text-xs">
              <FilterIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Both dates are inclusive and are read as India Standard Time
                days, so an institute registered late in the evening counts on
                the day it was registered here.
              </span>
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/**
 * What the three id-keyed triggers call their options.
 *
 * ⚠ DERIVED FROM THE FIELD TABLE'S OWN LABEL RATHER THAN A SECOND LIST, so a
 * filter renamed there is renamed here. The three plurals are irregular enough
 * that "+ s" would produce "Team Leads" correctly and "Campuss" wrongly, which
 * is the one case worth a table — and it is a table of THREE, keyed on the field
 * key, so a fourth id-keyed filter falls back to the label rather than silently
 * getting someone else's noun.
 */
function nounFor(
  key: string,
  label: string,
): { singular: string; plural: string } {
  const plurals: Record<string, string> = {
    campus: "Campuses",
    teamLead: "Team Leads",
    rep: "Representatives",
  };
  return { singular: label, plural: plurals[key] ?? label };
}
