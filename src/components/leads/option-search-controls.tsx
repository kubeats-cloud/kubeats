"use client";

import * as React from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The search box and the Select all / Deselect all pair that sit above a long
 * list of checkboxes.
 *
 * ⚠ ONE COMPONENT BECAUSE TWO LISTS GREW THE SAME THREE CONTROLS AT ONCE, and
 * neither of them could borrow the one that already existed.
 * `filter-multi-select.tsx` has the search half — its own `SearchBox`, its
 * eight-option threshold and its substring test — but it is welded to that
 * control's two shells, its `role="listbox"` rows and its `string[]` options,
 * and it has no select-all at all (only `Clear`, which is the deselect half).
 * The two lists that needed all three are shaped nothing like each other: the
 * rep picker (`rep-multi-select.tsx`) is a popover over `RepOption` objects,
 * the upload form's mask list (`leads-upload-form.tsx`) is an inline `<ul>` of
 * source strings with a "New" badge per row. What they genuinely share is this
 * header strip and the question "which options is the reader currently looking
 * at", so that is what lives here and nothing else.
 *
 * ⚠ `FilterMultiSelect` IS DELIBERATELY NOT REWIRED THROUGH THIS. Its search
 * field is inside two shells that each own their own id namespace and focus
 * rules, its Clear is a full-width footer button rather than a header control,
 * and it is the one control on the rep's own filter panel — twelve instances of
 * it on one screen. Moving its markup here to save a `<div>` would make this
 * component answer to three callers with three layouts, which is how a shared
 * component becomes a mode switch. The SHARED thing between all three is the
 * eight-option threshold and the substring test, and those are exported below
 * so the numbers cannot drift even though the markup does not.
 *
 * ⚠ SELECT ALL RESPECTS THE SEARCH; DESELECT ALL DOES NOT, and the asymmetry is
 * the callers' and is deliberate — see each caller's own note. "Select all"
 * next to an active search can only honestly mean the rows on screen, because
 * the rows that are not on screen are not what the reader is looking at.
 * "Deselect all" is the same affordance as `FilterMultiSelect`'s Clear and
 * clears the lot: a deselect that left ticks on options filtered out of view
 * would leave a selection the reader cannot see and did not ask to keep.
 */

/**
 * Below this many options neither the search field nor the two buttons are
 * worth rendering.
 *
 * ⚠ THE SAME EIGHT AS `filter-multi-select.tsx`'s `SEARCHABLE_FROM`, and it is
 * exported from here so the two cannot drift. A list that fits on screen is
 * faster to read than to type into, and a Select all over four reps is two taps
 * pretending to be one.
 */
export const SEARCHABLE_FROM = 8;

/**
 * Case-insensitive substring — the one test all three lists apply.
 *
 * ⚠ `term` MUST ARRIVE LOWER-CASED; only the OPTION is normalised here. That is
 * `filter-multi-select.tsx`'s contract carried over unchanged, and the
 * asymmetry is deliberate: the hook below lower-cases the query once per
 * keystroke rather than once per option, which over four hundred sources is one
 * `toLowerCase()` instead of four hundred. Every caller goes through the hook.
 */
export const matchesSearch = (option: string, term: string) =>
  term === "" || option.toLowerCase().includes(term);

/** For a list of plain strings, which is what the mask list holds. */
export const identityText = (option: string) => option;

/**
 * The query, and the options it leaves visible.
 *
 * ⚠ `toText` MUST BE STABLE — pass a module-level function, never an inline
 * arrow. It is in the memo's dependency list because it decides the result, so
 * a fresh closure per render would recompute the filter on every render; over
 * twenty reps that costs nothing and over four hundred sources it would be the
 * list re-filtering while somebody types. Both callers pass a `const` declared
 * beside their component.
 */
export function useOptionSearch<T>(
  options: readonly T[],
  toText: (option: T) => string,
) {
  const [query, setQuery] = React.useState("");

  const term = query.trim().toLowerCase();
  const visible = React.useMemo(
    () => options.filter((option) => matchesSearch(toText(option), term)),
    [options, term, toText],
  );

  /** Back to the whole list. Opening a panel and loading a new file both do it. */
  const reset = React.useCallback(() => setQuery(""), []);

  return {
    query,
    setQuery,
    reset,
    /** The options matching the query — every option when nothing is typed. */
    visible,
    /** Whether anything is typed, so a caller can word its empty state. */
    searching: term !== "",
    /** Whether the list is long enough to deserve any of these controls. */
    searchable: options.length >= SEARCHABLE_FROM,
  };
}

export function OptionSearchControls({
  /** What is being searched, lower-cased into the field's accessible name. */
  label,
  /** The list this narrows, for `aria-controls`. */
  listId,
  query,
  setQuery,
  onSelectAll,
  onDeselectAll,
  /** Nothing visible to select, or everything visible is already ticked. */
  selectAllDisabled = false,
  /** Nothing is ticked. */
  deselectAllDisabled = false,
  /** The whole strip, while a save is in flight. */
  disabled = false,
  autoFocus = false,
}: {
  label: string;
  listId: string;
  query: string;
  setQuery: (next: string) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  selectAllDisabled?: boolean;
  deselectAllDisabled?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="relative">
        <SearchIcon
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          aria-hidden
        />
        <Input
          aria-controls={listId}
          aria-label={`Search ${label.toLowerCase()}`}
          autoFocus={autoFocus}
          className="h-11 pl-8"
          disabled={disabled}
          placeholder="Search…"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            /*
             * ⚠ ENTER IS SWALLOWED. The mask list sits inside the upload card,
             * and the rep picker sits inside the mapping panel — both are
             * surrounded by buttons that write. A stray Enter in a search field
             * must narrow a list, never submit the thing around it.
             */
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        {/*
          Both buttons are always rendered, and DISABLED rather than absent when
          they would do nothing. A control that appears and disappears as the
          reader types moves the row under their thumb — and the two sit at the
          top of a list they are about to tap down, which is the worst place for
          something that shifts.
        */}
        <Button
          type="button"
          variant="outline"
          className="h-9 flex-1"
          disabled={disabled || selectAllDisabled}
          onClick={onSelectAll}
        >
          Select all
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-9 flex-1"
          disabled={disabled || deselectAllDisabled}
          onClick={onDeselectAll}
        >
          Deselect all
        </Button>
      </div>
    </div>
  );
}
