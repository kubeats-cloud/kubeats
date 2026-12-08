"use client";

import * as React from "react";
import { CheckIcon, ChevronsUpDownIcon, SearchIcon } from "lucide-react";
import {
  commitThenClose,
  isTapGesture,
  keepsComboboxOpen,
  type OutsideInteraction,
} from "@/components/ui/combobox-interaction";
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
 * A searchable single-select — the control a plain Select stops being at ~20
 * options and is actively unhelpful at 47.
 *
 * BUILT FROM WHAT IS ALREADY HERE. Popover (from the radix-ui package this app
 * already depends on), the existing Input, and a hand-written listbox. No
 * `cmdk`, which is what shadcn's Command wraps and which would be a new
 * package for behaviour that is about sixty lines.
 *
 * TWO PRESENTATIONS, ONE API. From `md` it is a popover under the trigger.
 * Below `md` it is a bottom sheet with 44px rows — a popover pinned to a
 * trigger halfway down a phone gets perhaps four visible options once the
 * keyboard opens, which is the situation this control exists to fix.
 *
 * The split is CSS (`md:hidden` / `hidden md:block`) rather than a media-query
 * hook on purpose: a hook reads the viewport on the client only, so the server
 * renders one branch and the client may immediately swap to the other, which is
 * a hydration mismatch on a control that is often the first thing tapped. Both
 * shells are rendered and one is display:none — and a display:none subtree is
 * not focusable, so keyboard and screen readers only ever reach the live one.
 * Each shell owns its own state and its own id namespace so the two cannot
 * collide.
 *
 * NO VIRTUALISATION. A substring filter over a few hundred rows is a `useMemo`
 * and a paint; windowing would be a dependency and a scroll-restoration bug in
 * exchange for nothing measurable. Revisit in the thousands.
 *
 * ⚠ THE SHEET DOES NOT AUTOFOCUS ITS SEARCH FIELD AND MUST NOT START AGAIN.
 * That one prop is what made every picker in the app — Institute, Purpose,
 * Program, Status, the rep switcher — dismiss with nothing selected on a
 * phone: the keyboard came up with the sheet, `svh` kept the panel pinned to
 * the unshrunk layout viewport behind it, and a tap aimed at an option landed
 * on the overlay and dismissed the layer before `onPointerDown` committed. The
 * popover KEEPS it, because a mouse desktop has no keyboard overlay to move
 * anything. Each `autoFocus` site below carries the half of that reasoning it
 * is responsible for, and `combobox-interaction.ts` holds the three decisions
 * that back it up — the dismiss predicate, the commit-before-close order, and
 * the tap-versus-scroll test that keeps a finger dragging the list from
 * selecting the row it started on.
 */

export interface ComboboxOption {
  value: string;
  label: string;
  /** A second line — a campus, a city. Searched along with the label. */
  hint?: string;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  /** The currently selected value, or null. */
  value: string | null;
  onSelect: (value: string) => void;
  /** Shown on the trigger when nothing is selected. */
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  /** Accessible name for the trigger and the sheet. Required — it is a control. */
  label: string;
  className?: string;
  disabled?: boolean;
}

/** Case-insensitive substring over label and hint. */
function matches(option: ComboboxOption, term: string): boolean {
  if (!term) return true;
  const haystack = `${option.label} ${option.hint ?? ""}`.toLowerCase();
  return haystack.includes(term);
}

export function Combobox(props: ComboboxProps) {
  const id = React.useId();
  return (
    <>
      {/* Phone: a bottom sheet. */}
      <div className={cn("md:hidden", props.className)}>
        <ComboboxSheet {...props} idPrefix={`${id}-m`} />
      </div>
      {/* From md: a popover under the trigger. */}
      <div className={cn("hidden md:block", props.className)}>
        <ComboboxPopover {...props} idPrefix={`${id}-d`} />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Shared behaviour                                                    */
/* ------------------------------------------------------------------ */

function useComboboxState(options: ComboboxOption[], value: string | null) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeRaw, setActive] = React.useState(0);

  const term = query.trim().toLowerCase();
  const filtered = React.useMemo(
    () => options.filter((option) => matches(option, term)),
    [options, term],
  );

  /*
   * Typing narrows the list under the cursor, so the highlight has to come
   * back to something that exists — CLAMPED DURING RENDER rather than
   * corrected in an effect.
   *
   * The effect version stored an out-of-range index, rendered once with it,
   * then set state to fix it: a cascading render, and a frame in which
   * `aria-activedescendant` named an option that was not in the list. Deriving
   * it means the value is never wrong in the first place.
   *
   * Clamped rather than reset to zero, so a filter that removes rows BELOW the
   * highlight does not yank it away from the row being read.
   */
  const active = filtered.length === 0 ? 0 : Math.min(activeRaw, filtered.length - 1);

  /** Opening starts clean, and on the row that is already chosen. */
  const openAt = React.useCallback(() => {
    setQuery("");
    const index = options.findIndex((option) => option.value === value);
    setActive(index >= 0 ? index : 0);
    setOpen(true);
  }, [options, value]);

  return { open, setOpen, openAt, query, setQuery, active, setActive, filtered };
}

/** Arrow / Home / End / Enter / Escape, shared by both shells. */
function keyHandler({
  filtered,
  active,
  setActive,
  choose,
  close,
}: {
  filtered: ComboboxOption[];
  active: number;
  setActive: (next: number) => void;
  choose: (option: ComboboxOption) => void;
  close: () => void;
}) {
  return (event: React.KeyboardEvent) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (filtered.length > 0) setActive((active + 1) % filtered.length);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (filtered.length > 0)
          setActive((active - 1 + filtered.length) % filtered.length);
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(Math.max(filtered.length - 1, 0));
        break;
      case "Enter": {
        // Never submit a surrounding form by accident.
        event.preventDefault();
        const option = filtered[active];
        if (option) choose(option);
        break;
      }
      case "Escape":
        event.preventDefault();
        close();
        break;
      default:
        break;
    }
  };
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
 * that looks perfect, carries the right ARIA, and does nothing at all when
 * clicked. That is exactly what shipped here until it was opened in a browser.
 *
 * The shell's OWN `ref` rides the same path. Radix's Slot composes it with the
 * one it is already passing, so the dismiss guard can ask "was this the
 * trigger?" without the width measurement losing its ref — see `useShell`.
 *
 * Spread FIRST so the explicit attributes below win: Radix's Popover.Trigger
 * would otherwise label this `aria-haspopup="dialog"` and point aria-controls
 * at the popover element, when the thing being controlled is the listbox.
 * onClick and ref are not in that list, so they survive.
 */
function Trigger({
  listboxId,
  open,
  label,
  text,
  placeholder,
  disabled,
  className,
  ...rest
}: React.ComponentProps<"button"> & {
  listboxId: string;
  open: boolean;
  label: string;
  text: string | null;
  placeholder: string;
}) {
  return (
    <button
      {...rest}
      type="button"
      // A REAL combobox trigger: the role, the state and the relationship are
      // all on the element a screen reader lands on, not inferred from styling.
      role="combobox"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-haspopup="listbox"
      aria-label={label}
      disabled={disabled}
      className={cn(
        "border-input bg-card flex h-11 w-full items-center justify-between gap-2 rounded-lg border px-3 text-sm transition-colors",
        "hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-none",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
    >
      <span className={cn("truncate", !text && "text-muted-foreground")}>
        {text ?? placeholder}
      </span>
      <ChevronsUpDownIcon
        className="text-muted-foreground size-4 shrink-0"
        aria-hidden
      />
    </button>
  );
}

function SearchBox({
  listboxId,
  activeId,
  query,
  setQuery,
  onKeyDown,
  placeholder,
  autoFocus,
  onCompositionStart,
  onCompositionEnd,
}: {
  listboxId: string;
  activeId: string | undefined;
  query: string;
  setQuery: (next: string) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  placeholder: string;
  autoFocus?: boolean;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
}) {
  return (
    <div className="relative">
      <SearchIcon
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
        aria-hidden
      />
      <Input
        // The input is where focus lives while the list is open, so this is
        // where aria-activedescendant has to be: it names the highlighted
        // option WITHOUT moving focus off the field being typed into.
        aria-controls={listboxId}
        aria-activedescendant={activeId}
        aria-autocomplete="list"
        autoFocus={autoFocus}
        className="h-11 pl-8"
        placeholder={placeholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        // An IME composition is a keyboard transition in flight: committing a
        // candidate moves focus, which the dismissable layer would otherwise
        // read as the rep leaving. See `combobox-interaction.ts`.
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
      />
    </div>
  );
}

function OptionList({
  listboxId,
  idPrefix,
  label,
  filtered,
  active,
  setActive,
  value,
  choose,
  emptyMessage,
  className,
}: {
  listboxId: string;
  idPrefix: string;
  label: string;
  filtered: ComboboxOption[];
  active: number;
  setActive: (next: number) => void;
  value: string | null;
  choose: (option: ComboboxOption) => void;
  emptyMessage: string;
  className?: string;
}) {
  const ref = React.useRef<HTMLUListElement>(null);

  /**
   * Where the finger landed, and on which row.
   *
   * One ref for the whole list: a rep has one thumb, and the row is recorded
   * alongside the point so a lift that somehow arrives on a different row
   * cannot commit it.
   */
  const press = React.useRef<{
    id: number;
    x: number;
    y: number;
    value: string;
  } | null>(null);

  // Keep the highlight on screen when it is moved by the keyboard. "nearest"
  // so a list already showing the row does not jump.
  React.useEffect(() => {
    const node = ref.current?.querySelector(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (filtered.length === 0) {
    return (
      <>
        <p className="text-muted-foreground px-3 py-6 text-center text-sm">
          {emptyMessage}
        </p>
        {/* The listbox still has to EXIST, empty: the trigger's aria-controls
            points at it, and a dangling reference is worse than an empty list. */}
        <ul id={listboxId} role="listbox" aria-label={label} className="hidden" />
      </>
    );
  }

  return (
    <ul
      ref={ref}
      id={listboxId}
      role="listbox"
      aria-label={label}
      className={cn("overflow-y-auto", className)}
    >
      {filtered.map((option, index) => {
        const selected = option.value === value;
        return (
          <li
            key={option.value}
            id={`${idPrefix}-option-${index}`}
            data-index={index}
            role="option"
            aria-selected={selected}
            /*
             * A MOUSE commits on pointer DOWN, and that has not changed: click
             * fires after the popover has already begun closing on blur, which
             * loses the selection. A mouse cannot pan a list, so there is no
             * second gesture to tell it apart from.
             */
            onPointerDown={(event) => {
              if (event.pointerType === "mouse") {
                event.preventDefault();
                choose(option);
                return;
              }
              /*
               * ⚠ A FINGER DOES NOT. Committing on pointerdown meant the
               * instant a thumb touched the list — so a rep dragging to scroll
               * forty-seven institutes selected the row they started the drag
               * on and the sheet closed holding the wrong school. Record where
               * the finger landed and decide on the lift instead.
               *
               * No preventDefault here either: suppressing the default on a
               * touch pointerdown is how you stop the list scrolling at all.
               */
              press.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                value: option.value,
              };
            }}
            onPointerUp={(event) => {
              const started = press.current;
              press.current = null;
              if (!started) return;
              if (started.id !== event.pointerId) return;
              if (started.value !== option.value) return;
              // Travelled too far to be a tap: that was a scroll, and a scroll
              // chooses nothing.
              if (
                !isTapGesture(started, { x: event.clientX, y: event.clientY })
              ) {
                return;
              }
              event.preventDefault();
              choose(option);
            }}
            /*
             * Chrome fires this the moment it takes the gesture over for
             * scrolling, which is the common case and the cheapest signal —
             * the slop test above is what covers a slow drag it has not yet
             * claimed.
             */
            onPointerCancel={() => {
              press.current = null;
            }}
            onPointerMove={() => setActive(index)}
            className={cn(
              "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm",
              index === active && "bg-accent",
            )}
          >
            <CheckIcon
              className={cn("size-4 shrink-0", !selected && "invisible")}
              aria-hidden
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{option.label}</span>
              {option.hint && (
                <span className="text-muted-foreground block truncate text-xs">
                  {option.hint}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Shells                                                              */
/* ------------------------------------------------------------------ */

interface ShellProps extends ComboboxProps {
  idPrefix: string;
}

function useShell({ options, value, onSelect, idPrefix }: ShellProps) {
  const state = useComboboxState(options, value);
  const listboxId = `${idPrefix}-listbox`;

  /**
   * COMMIT FIRST, CLOSE SECOND — `commitThenClose` is where the order is
   * stated and tested. Closing first let a dismissal landing in the same tick
   * pre-empt the selection, which on a phone is every tick.
   */
  const choose = React.useCallback(
    (option: ComboboxOption) => {
      commitThenClose({
        value: option.value,
        onSelect,
        close: () => state.setOpen(false),
      });
    },
    [onSelect, state],
  );

  const onKeyDown = keyHandler({
    filtered: state.filtered,
    active: state.active,
    setActive: state.setActive,
    choose,
    close: () => state.setOpen(false),
  });

  const selected = options.find((option) => option.value === value) ?? null;
  const activeId =
    state.filtered.length > 0 ? `${idPrefix}-option-${state.active}` : undefined;

  return { ...state, listboxId, choose, onKeyDown, selected, activeId };
}

/**
 * The dismiss guard, and the two elements it needs to be able to recognise.
 *
 * ⚠ SEPARATE FROM `useShell` BECAUSE OF THE REFS, not for tidiness. The
 * `react-hooks/refs` lint rule cannot tell a ref apart from its neighbours
 * once one is a property of a returned object, so folding these into
 * `useShell` makes every `shell.open` read in both shells an error. Returning
 * the refs from their own hook and destructuring them at the call site keeps
 * the rule able to see what it is looking at.
 *
 * The trigger's ref rides `...rest` through Radix's `asChild` clone — the same
 * path `Trigger`'s comment describes for onClick — and Slot composes it with
 * the one Radix is already passing, so the width measurement is unaffected.
 * The content's is the portalled panel, which holds both the search field and
 * the option list.
 */
function useDismissGuard() {
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composingRef = React.useRef(false);

  /**
   * Refuse a dismissal that is not a real outside tap.
   *
   * Handed to `onInteractOutside` / `onPointerDownOutside` / `onFocusOutside`
   * on both shells. It reads `event.detail.originalEvent.type` rather than the
   * synthetic wrapper's, because the decision turns on whether this was a
   * deliberate press or the browser moving focus while a keyboard closes —
   * which the wrapper's own type cannot tell you.
   */
  const guardDismiss = React.useCallback(
    (event: {
      detail: { originalEvent: Event };
      preventDefault: () => void;
    }) => {
      const original = event.detail.originalEvent;
      const interaction: OutsideInteraction = {
        type: original.type,
        target: original.target,
        composing: composingRef.current,
      };
      if (
        keepsComboboxOpen(interaction, {
          trigger: triggerRef.current,
          content: contentRef.current,
        })
      ) {
        event.preventDefault();
      }
    },
    [],
  );

  /** Only the flag moves — a composition never touches `open` or the query. */
  const onCompositionStart = React.useCallback(() => {
    composingRef.current = true;
  }, []);
  const onCompositionEnd = React.useCallback(() => {
    composingRef.current = false;
  }, []);

  return {
    triggerRef,
    contentRef,
    guardDismiss,
    onCompositionStart,
    onCompositionEnd,
  };
}

function ComboboxPopover(props: ShellProps) {
  const {
    placeholder = "Select…",
    searchPlaceholder = "Search…",
    emptyMessage = "Nothing matches that.",
    label,
    disabled,
    idPrefix,
    value,
  } = props;
  const shell = useShell(props);
  const {
    triggerRef,
    contentRef,
    guardDismiss,
    onCompositionStart,
    onCompositionEnd,
  } = useDismissGuard();

  return (
    <Popover
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <PopoverTrigger asChild>
        <Trigger
          ref={triggerRef}
          listboxId={shell.listboxId}
          open={shell.open}
          label={label}
          text={shell.selected?.label ?? null}
          placeholder={placeholder}
          disabled={disabled}
        />
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        className="w-(--radix-popover-trigger-width) min-w-64 p-2"
        // Focus belongs in the search field, not on the first option.
        onOpenAutoFocus={(event) => event.preventDefault()}
        /*
         * The dismiss guard. Non-modal, so this layer closes on FOCUS moving
         * out as well as on a press out — and the autofocused field below is
         * what makes that reachable: a browser parking focus on <body> while a
         * keyboard or an IME transition settles would close the picker between
         * the rep pressing an option and the press committing.
         *
         * Both hooks, deliberately. `onInteractOutside` sees pointer and focus
         * alike and is the one that matters; `onPointerDownOutside` is named
         * separately so a Radix change that stops composing them cannot
         * silently drop half the guard. Escape goes nowhere near either, and a
         * real outside click still closes — see `combobox-interaction.ts`.
         */
        onInteractOutside={guardDismiss}
        onPointerDownOutside={guardDismiss}
        onFocusOutside={guardDismiss}
      >
        <SearchBox
          listboxId={shell.listboxId}
          activeId={shell.activeId}
          query={shell.query}
          setQuery={shell.setQuery}
          onKeyDown={shell.onKeyDown}
          placeholder={searchPlaceholder}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          /*
           * KEPT, and only here. A mouse desktop has no keyboard overlay, so
           * nothing moves when the field takes focus and type-to-search is the
           * right first action. The sheet below is the opposite case.
           */
          autoFocus
        />
        <div className="mt-1">
          <OptionList
            listboxId={shell.listboxId}
            idPrefix={idPrefix}
            label={label}
            filtered={shell.filtered}
            active={shell.active}
            setActive={shell.setActive}
            value={value}
            choose={shell.choose}
            emptyMessage={emptyMessage}
            className="max-h-72"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ComboboxSheet(props: ShellProps) {
  const {
    placeholder = "Select…",
    searchPlaceholder = "Search…",
    emptyMessage = "Nothing matches that.",
    label,
    disabled,
    idPrefix,
    value,
  } = props;
  const shell = useShell(props);
  const {
    triggerRef,
    contentRef,
    guardDismiss,
    onCompositionStart,
    onCompositionEnd,
  } = useDismissGuard();

  return (
    <Sheet
      open={shell.open}
      onOpenChange={(next) => (next ? shell.openAt() : shell.setOpen(false))}
    >
      <SheetTrigger asChild>
        <Trigger
          ref={triggerRef}
          listboxId={shell.listboxId}
          open={shell.open}
          label={label}
          text={shell.selected?.label ?? null}
          placeholder={placeholder}
          disabled={disabled}
        />
      </SheetTrigger>
      <SheetContent
        ref={contentRef}
        side="bottom"
        /*
         * `data-[side=bottom]:h-[80svh]`, NOT a bare `h-[80svh]`.
         *
         * SheetContent sets its own `data-[side=bottom]:h-auto`. tailwind-merge
         * treats a data-variant class and an unprefixed one as different
         * groups, so it keeps BOTH — and the variant then wins on specificity.
         * The sheet silently collapsed to content height: fine with three reps,
         * and with forty-seven it grows past the viewport instead of scrolling
         * inside a fixed panel, which is the whole reason this is a sheet.
         *
         * Matching the variant lets the merge actually replace it.
         * `svh` rather than `vh` so the mobile URL bar collapsing does not
         * change the panel's height under the reader's thumb.
         */
        className="data-[side=bottom]:h-[80svh] gap-0 rounded-t-xl"
        onOpenAutoFocus={(event) => event.preventDefault()}
        /*
         * The dismiss guard, same callback as the popover's.
         *
         * This shell is MODAL, so the live dismissal is an overlay press —
         * which is precisely what a mis-aimed tap became while the keyboard
         * was up. Radix already refuses a focus-outside on a modal layer; the
         * hook is passed anyway so the behaviour does not depend on that
         * staying true. An overlay tap the rep meant still closes the sheet.
         */
        onInteractOutside={guardDismiss}
        onPointerDownOutside={guardDismiss}
        onFocusOutside={guardDismiss}
      >
        <SheetHeader className="pb-2">
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription className="sr-only">
            Type to filter, then choose one.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4">
          <SearchBox
            listboxId={shell.listboxId}
            activeId={shell.activeId}
            query={shell.query}
            setQuery={shell.setQuery}
            onKeyDown={shell.onKeyDown}
            placeholder={searchPlaceholder}
            onCompositionStart={onCompositionStart}
            onCompositionEnd={onCompositionEnd}
            /*
             * ⚠ NO autoFocus — and this is the fix, not a tidy-up.
             *
             * Autofocusing here raised the on-screen keyboard the instant the
             * sheet opened. `svh` is a static unit, so the panel stayed
             * pinned to the bottom of the unshrunk LAYOUT viewport — i.e.
             * behind the keyboard — and a tap aimed at an option landed on
             * the overlay, which dismissed the layer before the option's
             * onPointerDown could commit. The rep saw a dropdown that closed
             * with nothing selected.
             *
             * Without it the rep sees the options first and the keyboard
             * appears only when they tap the field, which is what
             * `leads/filter-multi-select.tsx` — the copy of this component
             * that never had the bug — has always done.
             */
          />
        </div>
        <div className="min-h-0 flex-1 px-2 pt-2 pb-4">
          <OptionList
            listboxId={shell.listboxId}
            idPrefix={idPrefix}
            label={label}
            filtered={shell.filtered}
            active={shell.active}
            setActive={shell.setActive}
            value={value}
            choose={shell.choose}
            emptyMessage={emptyMessage}
            className="h-full"
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
