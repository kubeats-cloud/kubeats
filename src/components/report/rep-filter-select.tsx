"use client";

import * as React from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import {
  OptionSearchControls,
  useOptionSearch,
} from "@/components/leads/option-search-controls";
import { cn } from "@/lib/utils";

/**
 * The Daily Field Activity report's Representative filter: a searchable,
 * ID-KEYED multi-select.
 *
 * ⚠ IT IS NOT `FilterMultiSelect`, AND THE REASON IS CORRECTNESS, NOT TASTE.
 * That control's whole API is `options: string[]` / `selected: string[]` over
 * the VALUES themselves, because a lead's City column holds strings and a city
 * is its own identity. A rep is not: two people called Priya Sharma is an
 * ordinary thing in a five-campus team, and a string-keyed list would give
 * them one `key`, one `aria-selected` and one tick — selecting either would
 * select both, and the URL could not say which was meant. So this control is
 * keyed on `profiles.id` throughout and the name is only ever rendered. The
 * unit test holds exactly that case.
 *
 * ⚠ AND `FilterMultiSelect` IS NOT EDITED TO TAKE IDS. Five callers on the
 * rep's own lead-filter panel depend on its string-keyed shape, and widening
 * it to "strings or objects" would make one component answer to two kinds of
 * identity — which is how a shared control becomes a mode switch. The same
 * call `option-search-controls.tsx` records making when two lists grew the
 * same three buttons.
 *
 * ⚠ WHAT IS SHARED IS SHARED. The search box, the Select all / Deselect all
 * pair, the eight-option threshold and the substring test are
 * `option-search-controls.tsx`'s — the same ones `RepMultiSelect` and the
 * upload form's mask list use — so this filter and the lead panel's cannot
 * disagree about when a list is long enough to deserve a search field. The
 * two-shell Popover-from-`md` / bottom-Sheet-below-`md` arrangement is
 * `filter-multi-select.tsx`'s, copied for the reason that file gives: a
 * popover pinned to a trigger halfway down a phone shows about four options
 * once the keyboard opens.
 *
 * ⚠ THE SPLIT IS CSS (`md:hidden` / `hidden md:block`), NOT A MEDIA-QUERY
 * HOOK, and that is the same hydration argument `combobox.tsx` makes: a hook
 * reads the viewport on the client only, so the server renders one branch and
 * the client may immediately swap to the other. Both shells render and one is
 * `display: none`, which is not focusable, so the keyboard and a screen reader
 * only ever reach the live one. Each owns its own id namespace.
 *
 * ⚠ IT DOES NOT CLOSE ON A CHOICE. Comparing three reps is ONE action, and a
 * panel that shut after the first would make the second and third cost two
 * taps each. Escape, a click outside and the trigger still close it — Radix's
 * rules, unchanged.
 *
 * ⚠ NOTHING IS APPLIED HERE. This control only reports what is ticked;
 * `FieldActivityFilters` holds it as draft state and writes `fa_rep` on Apply,
 * exactly as it does for Campus and Team Lead. A selection that re-fetched a
 * 95-column table on every tick is the thing that filter bar's Apply button
 * exists to prevent.
 *
 * EMPTY IS THE DEFAULT AND IT MEANS EVERYONE. The summary reads "All
 * Representatives" with nothing ticked and "N Representatives Selected"
 * otherwise. It is never "0 selected": the report with no rep filter is the
 * whole team, not an empty grid, and the RPC's `cardinality(p_reps) = 0`
 * clause is the other half of that sentence.
 */

export interface RepFilterOption {
  id: string;
  name: string;
}

/**
 * ⚠ MODULE-LEVEL, NOT AN INLINE ARROW. `useOptionSearch()` keeps this in its
 * memo's dependency list, so a fresh closure per render would re-filter the
 * list on every render. See that hook's note.
 */
const repName = (rep: RepFilterOption) => rep.name;

/** What a rep with no name on their profile is called, as everywhere else. */
const UNNAMED = "Unnamed member";

export interface RepFilterSelectProps {
  options: RepFilterOption[];
  /** Ticked rep ids. Empty means every rep in scope. */
  selected: string[];
  onChange: (next: string[]) => void;
  /** The trigger's id, so the filter bar's `<Label>` can point at it. */
  id?: string;
  /**
   * What the options ARE, for the trigger's wording and both accessible names.
   *
   * ⚠ ADDITIVE, AND THE DEFAULT IS THE WORDING THIS CONTROL SHIPPED WITH, so
   * `/activity`'s Daily Field Activity filter is unchanged down to the string.
   *
   * ⚠ WHY A NOUN AND NOT A SECOND COMPONENT. The Registered Institutes Report
   * needs this exact control three times — Campus, Team Lead and Representative
   * — and all three are ID-KEYED for the reason this file's header gives at
   * length: two people called Priya Sharma, and two campuses that truncate to
   * the same label, are both ordinary, and a string-keyed list would give either
   * pair one `key`, one tick and one `aria-selected`. Copying this file twice to
   * change one word is how three controls end up with three different empty
   * states; widening `FilterMultiSelect` to take ids is the thing
   * `rep-filter-select.test.ts` exists to forbid. A noun is the smallest change
   * that serves all three.
   *
   * ⚠ IT IS NOT A LABEL FOR THE FIELD. The filter bar still renders its own
   * `<Label>` above the trigger; this is what the trigger SAYS when nothing is
   * ticked ("All Campuses") and what a screen reader hears.
   */
  noun?: { singular: string; plural: string };
}

/** The wording this control shipped with, and what every caller gets by default. */
export const REP_NOUN = { singular: "Representative", plural: "Representatives" };

/* ------------------------------------------------------------------ */
/* The pure half — exported so it can be TESTED rather than grepped     */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THESE THREE ARE MODULE FUNCTIONS, NOT CLOSURES INSIDE THE HOOK, AND THAT
 * IS DELIBERATE. The whole point of this control is that identity is the ID and
 * never the name, and that empty means everyone — both are decisions a test
 * should be able to CALL rather than read out of the source. This project has
 * no DOM environment on purpose (`vitest.config.mts` documents the split), so a
 * rule left inside a hook can only ever be asserted as a substring, and "two
 * reps called Priya Sharma tick independently" is not a substring. Lifting them
 * out is what lets `rep-filter-select.test.ts` exercise the real thing.
 */

/**
 * What the trigger says.
 *
 * ⚠ ONE SELECTED REP IS NAMED, not counted, and the fallback matters: an id on
 * the URL whose rep is no longer in the list — reassigned to another team,
 * retired, or narrowed away by the Campus filter — would otherwise render as
 * "1 Representatives Selected", which reads like a bug. Naming it when it can
 * be named and counting otherwise is the same choice `FilterMultiSelect`
 * makes, with the plural fixed.
 *
 * ⚠ EMPTY IS "All Representatives", NEVER "0 selected". The report with no rep
 * filter is the whole team, and the trigger is the only place that says so.
 */
export function summariseReps(
  options: readonly RepFilterOption[],
  selected: readonly string[],
  /*
   * Defaulted to this control's original wording, so every existing call site
   * and every existing assertion is unchanged. See `RepFilterSelectProps.noun`.
   */
  noun: { singular: string; plural: string } = REP_NOUN,
): string {
  if (selected.length === 0) return `All ${noun.plural}`;
  if (selected.length === 1) {
    const only = options.find((rep) => rep.id === selected[0]);
    return only ? only.name || UNNAMED : `1 ${noun.singular} Selected`;
  }
  return `${selected.length} ${noun.plural} Selected`;
}

/**
 * Tick or un-tick one rep, BY ID.
 *
 * ⚠ THE ID IS THE IDENTITY. Two reps called Priya Sharma is an ordinary thing
 * in a five-campus team; keyed on the name, ticking either would tick both and
 * the URL could not say which was meant.
 *
 * ⚠ IDS NOT IN `options` ARE KEPT, AND THAT IS NOT AN OVERSIGHT. The Campus
 * and Team Lead filters narrow the list, so a reader who ticks two reps and
 * then changes campus has a selection they can no longer see — but they did
 * not ask to lose it either, and silently dropping it on their next tick would
 * quietly WIDEN the report they are about to apply. Clear is how a selection
 * goes away, and it says so on the button.
 *
 * Returned in `options` order (with any unknown ids after), so the URL is the
 * order of the rep list rather than the order they were ticked: two readers who
 * pick the same three reps get the same link.
 */
export function toggleRepId(
  options: readonly RepFilterOption[],
  selected: readonly string[],
  id: string,
): string[] {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return orderSelection(options, selected, next);
}

/**
 * Select all — meaning THE REPS ON SCREEN, and ADDING rather than replacing.
 *
 * ⚠ A UNION WITH WHAT IS ALREADY TICKED. A rep ticked before the search was
 * typed must not be dropped by a button labelled "select". With nothing typed
 * `visible` is every rep, so the plain reading ("everyone") still holds; with
 * "pri" typed it is the Priyas, which is the only honest meaning of "all" when
 * the reader can see three rows out of twenty. The shared contract
 * `option-search-controls.tsx` states.
 *
 * ⚠ IT TICKS THEM ALL RATHER THAN CLEARING TO "All Representatives", which
 * looks like the same thing and is not: "everyone right now" is a list of ids,
 * while "no filter" is a standing instruction that would also include the rep
 * hired next week. `RepMultiSelect` makes the same distinction for the same
 * reason — and here it is visible, because a full selection reads "20
 * Representatives Selected" and an empty one reads "All Representatives".
 */
export function selectVisibleReps(
  options: readonly RepFilterOption[],
  selected: readonly string[],
  visible: readonly RepFilterOption[],
): string[] {
  const next = new Set(selected);
  for (const rep of visible) next.add(rep.id);
  return orderSelection(options, selected, next);
}

/** `options` order first, then any ticked id the current list does not hold. */
function orderSelection(
  options: readonly RepFilterOption[],
  selected: readonly string[],
  next: ReadonlySet<string>,
): string[] {
  const known = options.filter((rep) => next.has(rep.id)).map((rep) => rep.id);
  const unknown = selected.filter(
    (id) => next.has(id) && !options.some((rep) => rep.id === id),
  );
  return [...known, ...unknown];
}

export function RepFilterSelect(props: RepFilterSelectProps) {
  const uid = React.useId();
  return (
    <>
      {/* Phone: a bottom sheet. */}
      <div className="md:hidden">
        <RepFilterSheet {...props} idPrefix={`${uid}-m`} />
      </div>
      {/* From md: a popover under the trigger. */}
      <div className="hidden md:block">
        <RepFilterPopover {...props} idPrefix={`${uid}-d`} />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Shared behaviour                                                    */
/* ------------------------------------------------------------------ */

interface ShellProps extends RepFilterSelectProps {
  idPrefix: string;
}

function useShell({ options, selected, onChange, idPrefix }: ShellProps) {
  const [open, setOpen] = React.useState(false);
  const search = useOptionSearch(options, repName);

  /** A Set per render, so the row map below is not quadratic on forty reps. */
  const chosen = React.useMemo(() => new Set(selected), [selected]);

  /*
   * Toggling reads `selected` from the PROPS rather than a local copy, so the
   * filter bar's draft state stays the single source of what is ticked. The
   * panel does not close, so two quick taps must not race: each builds its
   * next array from the props React has already committed. The rules are
   * `toggleRepId()`'s and `selectVisibleReps()`'s — see those.
   */
  const toggle = React.useCallback(
    (id: string) => onChange(toggleRepId(options, selected, id)),
    [onChange, options, selected],
  );

  const selectAllVisible = React.useCallback(
    () => onChange(selectVisibleReps(options, selected, search.visible)),
    [onChange, options, search.visible, selected],
  );

  /*
   * ⚠ DESELECT ALL CLEARS THE LOT, INCLUDING REPS THE SEARCH HAS HIDDEN, and
   * that is the deliberate asymmetry with Select all above —
   * `option-search-controls.tsx` states it as the shared contract. A deselect
   * that spared the hidden ticks would leave a selection the reader cannot see
   * on screen and did not ask to keep, and they would then press Apply against
   * it. Clearing to empty is also exactly "All Representatives", which is what
   * the trigger will then say.
   */
  const deselectAll = React.useCallback(() => onChange([]), [onChange]);

  /** Opening starts with an unfiltered list, never last time's search. */
  const openAt = React.useCallback(() => {
    search.reset();
    setOpen(true);
  }, [search]);

  const everyVisibleChosen =
    search.visible.length > 0 &&
    search.visible.every((rep) => chosen.has(rep.id));

  return {
    open,
    setOpen,
    openAt,
    search,
    chosen,
    toggle,
    selectAllVisible,
    deselectAll,
    everyVisibleChosen,
    listboxId: `${idPrefix}-listbox`,
  };
}

/* ------------------------------------------------------------------ */
/* Pieces                                                             */
/* ------------------------------------------------------------------ */

/**
 * `...rest` IS LOAD-BEARING — it is how the trigger gets its onClick.
 *
 * Both shells mount this under `asChild`, which makes Radix clone it and pass
 * ITS props down: the click handler that opens the panel, the ref it measures
 * the trigger width with, and its own data-state. A component that names only
 * the props it cares about drops every one of them, and the result is a button
 * that looks right, carries the right ARIA and does nothing when clicked.
 * `combobox.tsx` records that exact bug shipping.
 *
 * Spread FIRST so the explicit attributes below win: Radix would otherwise
 * label this `aria-haspopup="dialog"` and point `aria-controls` at the panel,
 * when the thing being controlled is the list of reps.
 */
function Trigger({
  listboxId,
  open,
  summary,
  count,
  noun,
  className,
  ...rest
}: React.ComponentProps<"button"> & {
  listboxId: string;
  open: boolean;
  summary: string;
  count: number;
  noun: { singular: string; plural: string };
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
       * The count is IN the accessible name, not only in the visible text. A
       * screen-reader user crossing this filter bar needs to hear whether the
       * report is narrowed, and "All Representatives" against "3 selected" is
       * the whole of that.
       */
      aria-label={
        count === 0
          ? `${noun.singular}, all`
          : `${noun.singular}, ${count} selected`
      }
      className={cn(
        "h-10 w-full justify-between font-normal",
        count > 0 && "border-primary",
        className,
      )}
    >
      <span className={cn("truncate", count === 0 && "text-muted-foreground")}>
        {summary}
      </span>
      <ChevronsUpDownIcon className="size-4 shrink-0 opacity-60" aria-hidden />
    </Button>
  );
}

/**
 * The rep list.
 *
 * ⚠ `role="listbox"` WITH `aria-multiselectable`, AND REAL `role="option"`
 * ROWS KEYED ON THE ID. One listbox is one tab stop, so a forty-rep team does
 * not cost forty tab presses to cross; `aria-selected` carries the state and
 * the tick is drawn rather than being an input, which is also why the hit area
 * is the whole row. `data-rep-id` is on each row so the unit test can assert
 * the identity is the id rather than the label.
 */
function RepList({
  listboxId,
  visible,
  chosen,
  toggle,
  noun,
  className,
}: {
  listboxId: string;
  visible: readonly RepFilterOption[];
  chosen: Set<string>;
  toggle: (id: string) => void;
  className?: string;
  noun: { singular: string; plural: string };
}) {
  return (
    <ul
      id={listboxId}
      role="listbox"
      aria-multiselectable
      aria-label={noun.plural}
      className={cn("overflow-y-auto", visible.length === 0 && "hidden", className)}
    >
      {visible.map((rep) => {
        const selected = chosen.has(rep.id);
        return (
          <li
            /*
             * ⚠ THE ID, NEVER THE NAME. Two reps called Priya Sharma would
             * share a key, a tick and an `aria-selected` under a name key, and
             * ticking either would appear to tick both.
             */
            key={rep.id}
            data-rep-id={rep.id}
            role="option"
            aria-selected={selected}
            tabIndex={-1}
            // Pointer down rather than click: click fires after the popover
            // has begun closing on blur, which loses the choice.
            onPointerDown={(event) => {
              event.preventDefault();
              toggle(rep.id);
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
            <span className="min-w-0 flex-1 truncate">{rep.name || UNNAMED}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * ⚠ THE LISTBOX STILL EXISTS WHEN IT IS EMPTY — `RepList` hides it with a
 * class rather than returning null. The trigger's `aria-controls` and the
 * search field's both point at that id, and a dangling reference is worse than
 * an empty list.
 */
function EmptyNote({ searching }: { searching: boolean }) {
  return (
    <p className="text-muted-foreground px-3 py-6 text-center text-sm">
      {searching ? "No representative matches that." : "No representatives to filter by."}
    </p>
  );
}

/** Clear, which is the same action as Deselect all and the one always offered. */
function ClearButton({
  onClear,
  className,
  variant = "ghost",
}: {
  onClear: () => void;
  className?: string;
  variant?: "ghost" | "outline";
}) {
  return (
    <Button
      type="button"
      variant={variant}
      className={className}
      onClick={onClear}
    >
      Clear selection
    </Button>
  );
}

/* ------------------------------------------------------------------ */
/* Shells                                                             */
/* ------------------------------------------------------------------ */

function RepFilterPopover(props: ShellProps) {
  const { options, selected, id, noun = REP_NOUN } = props;
  const shell = useShell(props);
  const summary = summariseReps(options, selected, noun);

  return (
    <Popover
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <PopoverTrigger asChild>
        <Trigger
          id={id}
          listboxId={shell.listboxId}
          open={shell.open}
          summary={summary}
          count={selected.length}
          noun={noun}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-64 p-2"
        /*
         * Focus belongs in the search field when there is one, and on nothing
         * in particular when there is not — never on the first option, which
         * would make the keyboard tick it on a stray Enter.
         */
        onOpenAutoFocus={(event) => {
          if (!shell.search.searchable) event.preventDefault();
        }}
      >
        {shell.search.searchable && (
          <div className="mb-2">
            <OptionSearchControls
              label={noun.plural.toLowerCase()}
              listId={shell.listboxId}
              query={shell.search.query}
              setQuery={shell.search.setQuery}
              onSelectAll={shell.selectAllVisible}
              onDeselectAll={shell.deselectAll}
              selectAllDisabled={shell.everyVisibleChosen}
              deselectAllDisabled={selected.length === 0}
              autoFocus
            />
          </div>
        )}
        <RepList
          listboxId={shell.listboxId}
          visible={shell.search.visible}
          chosen={shell.chosen}
          toggle={shell.toggle}
          noun={noun}
          className="max-h-72"
        />
        {shell.search.visible.length === 0 && (
          <EmptyNote searching={shell.search.searching} />
        )}
        {/*
          Clear is offered even under eight reps, where `OptionSearchControls`
          and its Deselect all are not rendered at all — a short team can still
          be narrowed, and then there has to be a way back to "All
          Representatives" that is not un-ticking rows one at a time.
        */}
        {selected.length > 0 && !shell.search.searchable && (
          <ClearButton
            onClear={shell.deselectAll}
            className="mt-1 h-9 w-full justify-start text-sm"
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function RepFilterSheet(props: ShellProps) {
  const { options, selected, id, noun = REP_NOUN } = props;
  const shell = useShell(props);
  const summary = summariseReps(options, selected, noun);

  return (
    <Sheet
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <SheetTrigger asChild>
        <Trigger
          id={id}
          listboxId={shell.listboxId}
          open={shell.open}
          summary={summary}
          count={selected.length}
          noun={noun}
        />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        /*
         * `data-[side=bottom]:h-[80svh]`, NOT a bare `h-[80svh]`, and
         * `filter-multi-select.tsx` is where that was worked out:
         * SheetContent sets its own `data-[side=bottom]:h-auto`,
         * tailwind-merge treats a data-variant class and an unprefixed one as
         * different groups and keeps both, and the variant then wins on
         * specificity — so the sheet silently collapses to content height and
         * grows past the viewport instead of scrolling inside a fixed panel.
         * Matching the variant lets the merge actually replace it. `svh` so
         * the mobile URL bar collapsing does not move the panel under the
         * reader's thumb.
         */
        className="data-[side=bottom]:h-[80svh] gap-0 rounded-t-xl"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <SheetHeader className="pb-2">
          <SheetTitle>{noun.singular}</SheetTitle>
          <SheetDescription className="sr-only">
            Choose any number of {noun.plural.toLowerCase()}. With none chosen
            the report covers all of them.
          </SheetDescription>
        </SheetHeader>
        {shell.search.searchable && (
          <div className="px-4">
            <OptionSearchControls
              label={noun.plural.toLowerCase()}
              listId={shell.listboxId}
              query={shell.search.query}
              setQuery={shell.search.setQuery}
              onSelectAll={shell.selectAllVisible}
              onDeselectAll={shell.deselectAll}
              selectAllDisabled={shell.everyVisibleChosen}
              deselectAllDisabled={selected.length === 0}
            />
          </div>
        )}
        <div className="min-h-0 flex-1 px-2 pt-2">
          <RepList
            listboxId={shell.listboxId}
            visible={shell.search.visible}
            chosen={shell.chosen}
            toggle={shell.toggle}
            noun={noun}
            className="h-full"
          />
          {shell.search.visible.length === 0 && (
            <EmptyNote searching={shell.search.searching} />
          )}
        </div>
        {selected.length > 0 && !shell.search.searchable && (
          <div className="px-4 pt-2 pb-4">
            <ClearButton
              onClear={shell.deselectAll}
              variant="outline"
              className="h-11 w-full"
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
