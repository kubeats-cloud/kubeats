/**
 * The three decisions that stopped the pickers committing the wrong thing, or
 * nothing — pulled out of `combobox.tsx` as plain functions so they can be
 * TESTED rather than only read.
 *
 * NO REACT, NO DOM. Every argument is duck-typed down to the fields the
 * decision actually reads, so `tests/unit` — which has no DOM environment
 * configured — can call these directly instead of asserting on source text.
 * That is the whole reason this is a separate `.ts` file and not forty lines
 * further up `combobox.tsx`.
 *
 * ⚠ WHAT WENT WRONG, because the fix only makes sense against it. The shared
 * `Combobox` autofocused its search field in BOTH shells. On a phone that
 * raises the on-screen keyboard the instant the picker opens; the keyboard
 * shrinks the visual viewport while the sheet stays pinned to the bottom of
 * the LAYOUT viewport (`svh` is deliberately static), so the panel slides out
 * from under the rep's thumb and a tap aimed at an option lands on the
 * overlay. Radix then sees an "outside" pointerdown and dismisses the layer
 * before the option's `onPointerDown` ever runs. The value path was never
 * wrong; the layer closed first.
 *
 * The autofocus is gone from the sheet (see `combobox.tsx`), which removes the
 * cause. These three decisions are the belt to that braces:
 *
 *   - `keepsComboboxOpen()` refuses a dismissal that is not a real outside
 *     tap — the trigger (whose own job is toggling), the picker's own search
 *     field or option list reported as "outside" by a viewport mid-resize, or
 *     a focus the browser has parked on `<body>` while the keyboard closes.
 *   - `commitThenClose()` fixes the ORDER: the value is handed over first and
 *     the panel closes second, so a dismissal landing in the same tick cannot
 *     pre-empt the selection.
 *   - `isTapGesture()` is the third one, and it is a SECOND bug the first fix
 *     uncovered rather than caused. An option row commits on `pointerdown`,
 *     which on a phone is the instant a finger lands — so a rep dragging to
 *     scroll a 47-institute list selected whatever row they started the drag
 *     on and the sheet closed holding the wrong school. It was unreachable
 *     while the panel sat behind the keyboard; with the panel where the rep
 *     can see it, it is the next thing they hit. Measured and confirmed in a
 *     touch-emulated Chrome, not inferred.
 *
 * What all three deliberately leave alone: a genuine outside tap, Escape, and
 * a successful selection all still close the picker, and a MOUSE press still
 * commits on pointerdown exactly as it did — a mouse cannot pan a list, so
 * there is no gesture to tell apart and nothing there to fix.
 */

/**
 * Anything that can answer "is this node inside me?" — an element, in practice.
 *
 * `unknown` rather than `Node` so a test can pass a two-line stub and a
 * component can pass a real `HTMLElement`: TypeScript checks METHOD parameters
 * bivariantly, so `HTMLElement` satisfies this without a cast at either end.
 */
export interface ComboboxSurface {
  contains(node: unknown): boolean;
}

/**
 * The parts of a Radix `onInteractOutside` / `onPointerDownOutside` /
 * `onFocusOutside` event this decision reads.
 *
 * `type` is the ORIGINAL DOM event's type (`event.detail.originalEvent.type`),
 * not the synthetic `pointerDownOutside` / `focusOutside` wrapper's — the
 * wrapper cannot tell a deliberate press from the browser moving focus, and
 * that distinction is the whole of rule 5 below.
 */
export interface OutsideInteraction {
  type: string;
  target: unknown;
  /** True while an IME composition is in flight in the search field. */
  composing?: boolean;
}

export interface ComboboxSurfaces {
  /** The trigger button. */
  trigger?: ComboboxSurface | null;
  /** The popover or sheet panel — search field and option list both live in it. */
  content?: ComboboxSurface | null;
}

/** A Node, without `instanceof Node` — which does not exist under plain Node. */
function isNodeLike(
  target: unknown,
): target is { nodeType: number; nodeName?: string } {
  return (
    typeof target === "object" &&
    target !== null &&
    typeof (target as { nodeType?: unknown }).nodeType === "number"
  );
}

/** A focus move, as opposed to somebody deliberately pressing on something. */
function isFocusTransition(type: string): boolean {
  return (
    type === "focusin" ||
    type === "focus" ||
    type === "focusout" ||
    type === "blur"
  );
}

/**
 * `document`, `<html>` or `<body>` — where a browser PARKS focus when the
 * keyboard closes or the viewport resizes. Nobody taps these on purpose, so a
 * focus landing here is a transition in flight and not an intent to dismiss.
 *
 * Only consulted for focus events: a POINTERDOWN on the page background can
 * legitimately target `<body>`, and that one must still close the picker.
 */
function isParkedFocus(target: {
  nodeType: number;
  nodeName?: string;
}): boolean {
  return (
    target.nodeType === 9 ||
    target.nodeName === "BODY" ||
    target.nodeName === "HTML"
  );
}

/**
 * Should this outside-interaction be refused — `event.preventDefault()` — so
 * the picker stays open?
 *
 * Returning false is the normal case and the one that matters: a real tap
 * somewhere else closes the picker exactly as it always did.
 */
export function keepsComboboxOpen(
  interaction: OutsideInteraction,
  surfaces: ComboboxSurfaces = {},
): boolean {
  // 1. An IME composition is mid-flight. Committing one retargets focus, and
  //    a half-typed institute name is not a request to close anything.
  if (interaction.composing) return true;

  // 2. Nothing locatable. A keyboard/viewport transition can hand over a
  //    detached node or no target at all; that is not an outside tap.
  if (!isNodeLike(interaction.target)) return true;

  // 3. The trigger. Toggling is ITS job — letting the layer dismiss here as
  //    well is how a tap on an open picker's trigger closes and reopens it.
  if (surfaces.trigger?.contains(interaction.target)) return true;

  // 4. Our own panel: the search field being typed into, or an option row.
  //    "Outside" with a target inside the content means the viewport moved
  //    under the event, not that the rep left.
  if (surfaces.content?.contains(interaction.target)) return true;

  // 5. Focus parked on the document while the on-screen keyboard closes.
  if (
    isFocusTransition(interaction.type) &&
    isParkedFocus(interaction.target)
  ) {
    return true;
  }

  // 6. A real outside tap. Close, as intended.
  return false;
}

/**
 * How far a finger may travel and still be a tap rather than a pan, in CSS
 * pixels.
 *
 * Twelve, just under Chrome's own ~15px tap slop: wide enough that nobody's
 * thumb misses a row it was resting on, tight enough that the first fifth of a
 * flick is already a scroll. `pointercancel` — which Chrome fires the moment it
 * takes a gesture over for scrolling — does most of this work; the threshold is
 * what covers a slow drag the browser has not yet claimed.
 */
export const TAP_SLOP_PX = 12;

/**
 * Was this touch a TAP on the row, or the start of a scroll?
 *
 * Only asked of touch and pen. A mouse press commits on pointerdown and always
 * did, which is what keeps the popover's close-on-blur from eating the click.
 */
export function isTapGesture(
  press: { x: number; y: number },
  release: { x: number; y: number },
  slop: number = TAP_SLOP_PX,
): boolean {
  return Math.hypot(release.x - press.x, release.y - press.y) <= slop;
}

/**
 * Hand the value over, THEN close.
 *
 * The order is the bug. Closing first unmounts the layer and lets Radix's
 * close-time focus restoration and any pending dismissal run against a picker
 * whose `onSelect` has not been called yet; on a phone that tick is exactly
 * where the selection was being lost. React batches both updates either way,
 * so committing first costs nothing and cannot be pre-empted.
 */
export function commitThenClose({
  value,
  onSelect,
  close,
}: {
  value: string;
  onSelect: (value: string) => void;
  close: () => void;
}): void {
  onSelect(value);
  close();
}
