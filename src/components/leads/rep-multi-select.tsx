"use client";

import * as React from "react";
import { ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  OptionSearchControls,
  useOptionSearch,
} from "@/components/leads/option-search-controls";

export interface RepOption {
  id: string;
  name: string;
}

/**
 * ⚠ MODULE-LEVEL, NOT AN INLINE ARROW. `useOptionSearch()` keeps this in its
 * memo's dependency list, so a fresh closure per render would re-filter the list
 * on every render. See that hook's note.
 */
const repName = (rep: RepOption) => rep.name;

/**
 * Which reps work one lead source.
 *
 * ⚠ `campus-multi-select.tsx` WITH ONE DIMENSION TAKEN OUT, not a copy of it.
 * That control carries an "All campuses" option because `purposes.is_global`
 * makes "everywhere" a real, distinct state from "these five campuses". There
 * is no equivalent here and there must not be: a source is worked by the reps
 * named in `lead_source_reps`, full stop, and an "All reps" shortcut would be a
 * second way to express a mapping that the table cannot store — so it would
 * have to be expanded to every current rep at save time, and would then quietly
 * NOT include the rep hired next week, which is the opposite of what the person
 * ticking it meant.
 *
 * ⚠ "SELECT ALL" IS NOT THAT SHORTCUT, AND THE DIFFERENCE IS THE WHOLE REASON
 * IT IS ALLOWED. It expands to the reps on screen AT THE MOMENT IT IS TAPPED
 * and writes those ids, which is exactly what ticking them one at a time would
 * have written — a saving of taps, not a new kind of mapping. The "All reps"
 * option ruled out above would have had to MEAN "everyone, for ever" while
 * being stored as a list, which is the state `lead_source_reps` cannot hold.
 *
 * So: nothing selected means nobody sees that source, and the admin screen
 * flags it rather than treating it as a shorthand for everyone.
 *
 * No hidden inputs either, unlike that control's `inputNames` half. Every
 * caller here saves by calling `setSourceReps()` from a transition — there is
 * no creation form to post, because a source is created by an upload rather
 * than by hand.
 *
 * ⚠ THE SEARCH AND THE TWO BUTTONS ARE `option-search-controls.tsx`'s, SHARED
 * WITH THE UPLOAD FORM'S MASK LIST. The threshold (eight options) and the
 * substring test come from there too, so this control and
 * `filter-multi-select.tsx` cannot disagree about when a list is long enough to
 * need a search field. Below eight reps none of the three controls render: a
 * team that fits in the popover is faster to read than to type into.
 *
 * ⚠ IT STILL DOES NOT CLOSE ON A CHOICE. Mapping four reps to a source is one
 * action, and a popover that shut after the first would make the other three
 * cost two taps each. Radix's own rules are unchanged — Escape, a click
 * outside, or the trigger.
 *
 * ⚠ `onChange(string[])` IS UNCHANGED AND MUST STAY SO. `source-mapping-panel.tsx`
 * holds rep IDS and hands them straight to `setSourceReps()`; nothing here may
 * start emitting `RepOption`s or a Set, however much more convenient that would
 * be inside this file.
 */
export function RepMultiSelect({
  reps,
  repIds,
  onChange,
  disabled = false,
}: {
  reps: RepOption[];
  repIds: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const listId = `${React.useId()}-reps`;
  const search = useOptionSearch(reps, repName);

  const selected = new Set(repIds);
  const single = repIds.length === 1
    ? reps.find((rep) => rep.id === repIds[0])
    : null;
  const summary =
    repIds.length === 0
      ? "Nobody yet"
      : repIds.length === 1
        ? (single ? single.name : "Unknown rep")
        : `${repIds.length} reps`;

  /*
   * ⚠ SELECT ALL MEANS "THE REPS ON SCREEN", AND IT ADDS RATHER THAN REPLACES.
   *
   * It is a UNION with what is already ticked, so a rep ticked before the
   * search was typed is not silently dropped by a button labelled "select".
   * With no search typed `search.visible` is every rep, so the plain reading
   * ("everyone") still holds; with "pri" typed it is the Priyas, which is the
   * only honest meaning of "all" when the reader can see three rows out of
   * twenty.
   *
   * Emitted in `reps` order rather than in Set order, so the saved mapping does
   * not depend on how the admin got there. (The per-row toggle below still
   * appends in click order; `source-mapping-panel.tsx` compares the two as SETS
   * for exactly that reason, so neither order is load-bearing.)
   */
  const selectAllVisible = () => {
    const next = new Set(repIds);
    for (const rep of search.visible) next.add(rep.id);
    onChange(reps.filter((rep) => next.has(rep.id)).map((rep) => rep.id));
  };

  /*
   * ⚠ DESELECT ALL CLEARS THE LOT, INCLUDING REPS THE SEARCH HAS HIDDEN, and
   * that is the deliberate asymmetry with Select all above. It is the same
   * affordance as `FilterMultiSelect`'s Clear; a deselect that spared the
   * hidden ticks would leave a mapping the admin cannot see on screen and did
   * not ask to keep — and they would then press Save reps against it.
   */
  const deselectAll = () => onChange([]);

  const everyVisibleChosen =
    search.visible.length > 0 &&
    search.visible.every((rep) => selected.has(rep.id));

  return (
    <Popover
      // Opening starts with the whole list, never last time's search.
      onOpenChange={(open) => {
        if (open) search.reset();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full justify-between font-normal"
          disabled={disabled || reps.length === 0}
        >
          <span className="truncate">
            {reps.length === 0 ? "No reps to map" : summary}
          </span>
          <ChevronsUpDownIcon className="size-4 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-80 w-[var(--radix-popover-trigger-width)] min-w-56 overflow-y-auto p-2"
        /*
         * Focus belongs in the search field when there is one and on nothing in
         * particular when there is not — never on the first checkbox, which
         * would let a stray Enter tick a rep.
         */
        onOpenAutoFocus={(event) => {
          if (!search.searchable) event.preventDefault();
        }}
      >
        {search.searchable && (
          <div className="mb-2">
            <OptionSearchControls
              label="reps"
              listId={listId}
              query={search.query}
              setQuery={search.setQuery}
              onSelectAll={selectAllVisible}
              onDeselectAll={deselectAll}
              selectAllDisabled={everyVisibleChosen}
              deselectAllDisabled={repIds.length === 0}
              disabled={disabled}
              autoFocus
            />
          </div>
        )}
        {/*
          The id the search field's `aria-controls` points at lives on the list
          itself, and the list is rendered even when the search has emptied it —
          a dangling reference is worse than an empty container.
        */}
        <div id={listId}>
          {search.visible.map((rep) => (
            <label
              key={rep.id}
              /*
                44px, not 40: these are tapped on a phone, and the project's
                minimum tap target is 44. It was `min-h-10` before this control
                grew a search field above it, which made a short row harder to
                hit for no reason.
              */
              className="hover:bg-accent flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm"
            >
              <Checkbox
                checked={selected.has(rep.id)}
                disabled={disabled}
                onCheckedChange={(checked) => {
                  const next = new Set(repIds);
                  if (checked === true) next.add(rep.id);
                  else next.delete(rep.id);
                  onChange([...next]);
                }}
              />
              <span className="truncate">{rep.name}</span>
            </label>
          ))}
        </div>
        {search.visible.length === 0 && (
          <p className="text-muted-foreground px-2 py-6 text-center text-sm">
            {search.searching ? "No rep matches that." : "No reps to map."}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
