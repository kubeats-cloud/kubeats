"use client";

import * as React from "react";
import { CheckIcon, ChevronsUpDownIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/**
 * A searchable MULTI-select — one lead filter.
 *
 * ⚠ IT IS `rep-multi-select.tsx` WITH `combobox.tsx`'s SEARCH BOX ON TOP, AND
 * NEITHER OF THOSE TWO COULD BE USED AS IT STANDS. The repo had each half and
 * not the pair: `Combobox` is searchable and single-select (`value: string |
 * null`, `onSelect: (value: string) => void`), `RepMultiSelect` is multi-select
 * with no filter field. A lead's City column can carry forty values and its
 * Source column four, so a filter needs both halves — and twelve of these are
 * on one panel, so the one that is only four options long must not grow a
 * search field it does not need.
 *
 * NO NEW DEPENDENCY. `cmdk` — what shadcn's Command wraps — would be a package
 * for behaviour that is a `useMemo` and a substring test. `combobox.tsx:25-28`
 * makes that call for the single-select; this follows it.
 *
 * TWO PRESENTATIONS, ONE API, COPIED DELIBERATELY FROM `Combobox`. From `md` it
 * is a popover under the trigger; below `md` it is a bottom sheet with 44px
 * rows, because a popover pinned to a trigger halfway down a phone gets about
 * four visible options once the keyboard opens — and this panel is twelve
 * triggers tall, so every one of them is halfway down somebody's phone.
 *
 * ⚠ THE SPLIT IS CSS (`md:hidden` / `hidden md:block`), NOT A MEDIA-QUERY HOOK,
 * and that is the same hydration argument `combobox.tsx:34-42` makes: a hook
 * reads the viewport on the client only, so the server renders one branch and
 * the client may immediately swap to the other — a mismatch on a control that
 * is often the first thing tapped. Both shells render and one is display:none,
 * which is not focusable, so the keyboard and a screen reader only ever reach
 * the live one. Each owns its own state and its own id namespace.
 *
 * ⚠ IT DOES NOT CLOSE ON A CHOICE, unlike `Combobox`. Picking three cities is
 * one action, and a panel that shut after the first would make the second and
 * third cost two taps each. The popover closes on Escape, on a click outside,
 * or on the trigger — Radix's rules, unchanged.
 *
 * NO OPTION COUNTS. The spec asks for the total match count, which the page
 * already renders above the table; a per-option count would have to be
 * recomputed against the other eleven filters on every keystroke to be honest,
 * and a stale one is worse than none.
 *
 * NOTHING HERE KNOWS ABOUT MASKING, and it must not need to. The options it is
 * handed come from `leadFilterOptions()` over the rows `my_leads()` returned,
 * where a masked row's mobile and email are already null and `distinctSorted()`
 * has already dropped them. A masked value therefore cannot reach this
 * component to be rendered — see `validation/lead-filters.ts`'s header.
 */

export interface FilterMultiSelectProps {
  /** The field's heading. Also the accessible name of the trigger. */
  label: string;
  /** Every value present in the rep's own rows, non-blank and sorted. */
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  /**
   * Offer Select all / Deselect all above the list.
   *
   * ⚠ OPT-IN, AND OFF FOR EVERY EXISTING CALLER. The leads report's twelve
   * filters are unchanged down to the markup — adding a pair of buttons to a
   * panel that is twelve triggers tall would cost two rows of height on every
   * one of them, which is the reason this control deliberately shipped with
   * `Clear` alone. The Registered Institutes Report asks for the pair by name
   * (its section 6: "checkboxes + Select All / Deselect All where applicable"),
   * and its filters include State, City and Area, where "all of them" is a
   * genuine thing to want.
   *
   * ⚠ SELECT ALL RESPECTS THE SEARCH; DESELECT ALL DOES NOT. That asymmetry is
   * `option-search-controls.tsx`'s and the argument is the same: "Select all"
   * beside an active search can only honestly mean the rows on screen, because
   * the rows that are not on screen are not what the reader is looking at —
   * whereas a deselect that left ticks on options filtered out of view would
   * leave a selection the reader cannot see and did not ask to keep.
   */
  selectAll?: boolean;
}

/**
 * Below this many options the search field is not rendered.
 *
 * Eight, because a list that fits on screen is faster to read than to type
 * into, and because "Exam Given" has three values — a search box over Yes / No
 * / NA is a control that can only get in the way. The popover's own height cap
 * is what handles the long ones.
 */
const SEARCHABLE_FROM = 8;

/** Case-insensitive substring, the same test `combobox.tsx:71-76` applies. */
const matches = (option: string, term: string) =>
  term === "" || option.toLowerCase().includes(term);

/**
 * What the trigger says.
 *
 * The VALUE when exactly one is ticked, rather than "1 selected": with twelve
 * collapsed triggers on a panel, naming the one chosen value is the difference
 * between reading the panel and opening it. Two or more cannot be named in the
 * width available, so they are counted.
 */
function summarise(label: string, selected: string[]): string {
  if (selected.length === 0) return `All ${label.toLowerCase()}`;
  if (selected.length === 1) return selected[0] ?? "";
  return `${selected.length} selected`;
}

export function FilterMultiSelect(props: FilterMultiSelectProps) {
  const id = React.useId();
  return (
    <>
      {/* Phone: a bottom sheet. */}
      <div className="md:hidden">
        <MultiSelectSheet {...props} idPrefix={`${id}-m`} />
      </div>
      {/* From md: a popover under the trigger. */}
      <div className="hidden md:block">
        <MultiSelectPopover {...props} idPrefix={`${id}-d`} />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Shared behaviour                                                    */
/* ------------------------------------------------------------------ */

interface ShellProps extends FilterMultiSelectProps {
  idPrefix: string;
}

function useShell({ options, selected, onChange, idPrefix }: ShellProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const term = query.trim().toLowerCase();
  const filtered = React.useMemo(
    () => options.filter((option) => matches(option, term)),
    [options, term],
  );

  /** A Set per render, so the row map below is not quadratic on forty cities. */
  const chosen = React.useMemo(() => new Set(selected), [selected]);

  /*
   * Toggling reads `selected` from the props rather than a local copy, so the
   * URL stays the single source of what is ticked. The panel does not close, so
   * two quick taps must not race: each builds its next array from the props
   * React has already committed, which is the same discipline
   * `rep-multi-select.tsx` uses.
   */
  const toggle = React.useCallback(
    (option: string) => {
      const next = new Set(selected);
      if (next.has(option)) next.delete(option);
      else next.add(option);
      /*
       * Re-derived from `options` rather than spread from the Set, so the order
       * in the URL is the order in the list rather than the order they were
       * ticked. Two reps who pick the same three cities then get the same URL,
       * which is what makes a filtered view something to send somebody.
       */
      onChange(options.filter((value) => next.has(value)));
    },
    [onChange, options, selected],
  );

  /** Opening starts with an unfiltered list, never last time's search. */
  const openAt = React.useCallback(() => {
    setQuery("");
    setOpen(true);
  }, []);

  /**
   * Tick everything currently VISIBLE, keeping what is already ticked.
   *
   * Re-derived from `options` rather than from `filtered`, so the order in the
   * URL stays the order in the list — the same rule `toggle` follows and the
   * same reason: two readers who select all under the same search then get the
   * same URL.
   */
  const selectAllVisible = React.useCallback(() => {
    const next = new Set(selected);
    for (const option of filtered) next.add(option);
    onChange(options.filter((value) => next.has(value)));
  }, [filtered, onChange, options, selected]);

  /** Clear the lot, search or no search. See `selectAll`'s note on the prop. */
  const deselectAll = React.useCallback(() => onChange([]), [onChange]);

  const listboxId = `${idPrefix}-listbox`;
  const searchable = options.length >= SEARCHABLE_FROM;

  return {
    open,
    setOpen,
    openAt,
    query,
    setQuery,
    filtered,
    chosen,
    toggle,
    selectAllVisible,
    deselectAll,
    listboxId,
    searchable,
  };
}

/**
 * Select all / Deselect all.
 *
 * ⚠ BOTH ARE ALWAYS RENDERED AND DISABLED RATHER THAN ABSENT when they would do
 * nothing. A control that appears and disappears as the reader types moves the
 * row under their thumb — and these sit at the top of a list they are about to
 * tap down, which is the worst place for something that shifts.
 * `OptionSearchControls` makes the same call for the same reason.
 */
function SelectAllRow({
  filtered,
  chosen,
  selected,
  onSelectAll,
  onDeselectAll,
}: {
  filtered: string[];
  chosen: Set<string>;
  selected: string[];
  onSelectAll: () => void;
  onDeselectAll: () => void;
}) {
  const allVisibleChosen =
    filtered.length > 0 && filtered.every((option) => chosen.has(option));
  return (
    <div className="flex gap-2 px-1 pb-1">
      <Button
        type="button"
        variant="outline"
        className="h-9 flex-1 text-xs"
        disabled={filtered.length === 0 || allVisibleChosen}
        onClick={onSelectAll}
      >
        Select all
      </Button>
      <Button
        type="button"
        variant="outline"
        className="h-9 flex-1 text-xs"
        disabled={selected.length === 0}
        onClick={onDeselectAll}
      >
        Deselect all
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

/**
 * `...rest` IS LOAD-BEARING — it is how the trigger gets its onClick.
 *
 * Both shells mount this under `asChild`, which makes Radix clone it and pass
 * ITS props down: the click handler that opens the panel, the ref it measures
 * the trigger width with, and its own data-state. A component that names only
 * the props it cares about drops every one of them, and the result is a button
 * that looks right, carries the right ARIA and does nothing when clicked.
 * `combobox.tsx:189-203` records that exact bug shipping.
 *
 * Spread FIRST so the explicit attributes below win: Radix would otherwise
 * label this `aria-haspopup="dialog"` and point `aria-controls` at the panel,
 * when the thing being controlled is the list of checkboxes.
 */
function Trigger({
  listboxId,
  open,
  label,
  summary,
  count,
  className,
  ...rest
}: React.ComponentProps<"button"> & {
  listboxId: string;
  open: boolean;
  label: string;
  summary: string;
  count: number;
}) {
  return (
    <Button
      {...rest}
      type="button"
      variant="outline"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-haspopup="listbox"
      /*
       * The count is IN the accessible name, not only in the visible pill. A
       * screen-reader user scanning twelve collapsed filters needs to hear
       * which ones are narrowing the list; the pill is only visible.
       */
      aria-label={count === 0 ? label : `${label}, ${count} selected`}
      className={cn(
        "h-11 w-full justify-between font-normal",
        count > 0 && "border-primary",
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn("truncate", count === 0 && "text-muted-foreground")}>
          {summary}
        </span>
      </span>
      <ChevronsUpDownIcon className="size-4 shrink-0 opacity-60" aria-hidden />
    </Button>
  );
}

function SearchBox({
  listboxId,
  query,
  setQuery,
  label,
  autoFocus,
}: {
  listboxId: string;
  query: string;
  setQuery: (next: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="relative">
      <SearchIcon
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
        aria-hidden
      />
      <Input
        aria-controls={listboxId}
        aria-label={`Search ${label.toLowerCase()}`}
        autoFocus={autoFocus}
        className="h-11 pl-8"
        placeholder="Search…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Never submit the panel's surrounding form, and let Escape close the
          // popover rather than only clearing the field.
          if (event.key === "Enter") event.preventDefault();
        }}
      />
    </div>
  );
}

/**
 * The checkbox list.
 *
 * ⚠ `role="listbox"` WITH `aria-multiselectable`, AND REAL `role="option"`
 * ROWS, rather than `rep-multi-select.tsx`'s twelve `<label><Checkbox>` pairs.
 * The difference matters here and did not there: that control has one instance
 * on an admin screen, while this one has twelve on a rep's, and a tab stop per
 * option would mean forty tab presses to cross the City filter. One listbox is
 * one stop, `aria-selected` carries the state, and the tick is drawn rather
 * than being an input — which is also why the hit area is the whole row.
 */
function OptionList({
  listboxId,
  label,
  filtered,
  chosen,
  toggle,
  className,
}: {
  listboxId: string;
  label: string;
  filtered: string[];
  chosen: Set<string>;
  toggle: (option: string) => void;
  className?: string;
}) {
  if (filtered.length === 0) {
    return (
      <>
        <p className="text-muted-foreground px-3 py-6 text-center text-sm">
          Nothing matches that.
        </p>
        {/* The listbox still has to EXIST, empty: the trigger's aria-controls
            points at it, and a dangling reference is worse than an empty list. */}
        <ul
          id={listboxId}
          role="listbox"
          aria-multiselectable
          aria-label={label}
          className="hidden"
        />
      </>
    );
  }

  return (
    <ul
      id={listboxId}
      role="listbox"
      aria-multiselectable
      aria-label={label}
      className={cn("overflow-y-auto", className)}
    >
      {filtered.map((option) => {
        const selected = chosen.has(option);
        return (
          <li
            key={option}
            role="option"
            aria-selected={selected}
            tabIndex={-1}
            // Pointer down rather than click: click fires after the popover has
            // begun closing on blur, which loses the choice.
            onPointerDown={(event) => {
              event.preventDefault();
              toggle(option);
            }}
            className={cn(
              "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm",
              "hover:bg-accent",
              selected && "font-medium",
            )}
          >
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-sm border",
                selected
                  ? "bg-primary border-primary text-primary-foreground"
                  : "border-input",
              )}
              aria-hidden
            >
              <CheckIcon className={cn("size-3", !selected && "invisible")} />
            </span>
            <span className="min-w-0 flex-1 truncate">{option}</span>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Shells                                                              */
/* ------------------------------------------------------------------ */

function MultiSelectPopover(props: ShellProps) {
  const { label, options, selected, onChange } = props;
  const shell = useShell(props);
  const summary = summarise(label, selected);

  return (
    <Popover
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <PopoverTrigger asChild>
        <Trigger
          listboxId={shell.listboxId}
          open={shell.open}
          label={label}
          summary={summary}
          count={selected.length}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-56 p-2"
        // Focus belongs in the search field when there is one, and on nothing
        // in particular when there is not — never on the first option, which
        // would make the keyboard tick it on a stray Enter.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {shell.searchable && (
          <div className="mb-1">
            <SearchBox
              listboxId={shell.listboxId}
              query={shell.query}
              setQuery={shell.setQuery}
              label={label}
              autoFocus
            />
          </div>
        )}
        {props.selectAll && (
          <SelectAllRow
            filtered={shell.filtered}
            chosen={shell.chosen}
            selected={selected}
            onSelectAll={shell.selectAllVisible}
            onDeselectAll={shell.deselectAll}
          />
        )}
        <OptionList
          listboxId={shell.listboxId}
          label={label}
          filtered={shell.filtered}
          chosen={shell.chosen}
          toggle={shell.toggle}
          className="max-h-72"
        />
        {selected.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            className="mt-1 h-9 w-full justify-start text-sm"
            onClick={() => onChange([])}
          >
            Clear {label.toLowerCase()}
          </Button>
        )}
        {/* An honest empty state: a field with no values in the rep's rows is
            not rendered at all by the panel, so this can only be reached by a
            snapshot losing its values between render and open. */}
        {options.length === 0 && (
          <p className="text-muted-foreground px-3 py-6 text-center text-sm">
            Nothing to filter by yet.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function MultiSelectSheet(props: ShellProps) {
  const { label, selected, onChange } = props;
  const shell = useShell(props);
  const summary = summarise(label, selected);

  return (
    <Sheet
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <SheetTrigger asChild>
        <Trigger
          listboxId={shell.listboxId}
          open={shell.open}
          label={label}
          summary={summary}
          count={selected.length}
        />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        /*
         * `data-[side=bottom]:h-[80svh]`, NOT a bare `h-[80svh]`, and
         * `combobox.tsx:508-521` is where that was worked out: SheetContent
         * sets its own `data-[side=bottom]:h-auto`, tailwind-merge treats a
         * data-variant class and an unprefixed one as different groups and
         * keeps both, and the variant then wins on specificity — so the sheet
         * silently collapses to content height and grows past the viewport
         * instead of scrolling inside a fixed panel. Matching the variant lets
         * the merge actually replace it. `svh` so the mobile URL bar
         * collapsing does not move the panel under the reader's thumb.
         */
        className="data-[side=bottom]:h-[80svh] gap-0 rounded-t-xl"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <SheetHeader className="pb-2">
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription className="sr-only">
            Choose any number of values. The list narrows as you pick.
          </SheetDescription>
        </SheetHeader>
        {shell.searchable && (
          <div className="px-4">
            <SearchBox
              listboxId={shell.listboxId}
              query={shell.query}
              setQuery={shell.setQuery}
              label={label}
            />
          </div>
        )}
        {props.selectAll && (
          <div className="px-3 pt-2">
            <SelectAllRow
              filtered={shell.filtered}
              chosen={shell.chosen}
              selected={selected}
              onSelectAll={shell.selectAllVisible}
              onDeselectAll={shell.deselectAll}
            />
          </div>
        )}
        <div className="min-h-0 flex-1 px-2 pt-2">
          <OptionList
            listboxId={shell.listboxId}
            label={label}
            filtered={shell.filtered}
            chosen={shell.chosen}
            toggle={shell.toggle}
            className="h-full"
          />
        </div>
        {selected.length > 0 && (
          <div className="px-4 pt-2 pb-4">
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full"
              onClick={() => onChange([])}
            >
              Clear {label.toLowerCase()}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
