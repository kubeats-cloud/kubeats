"use client";

import { useEffect, useRef } from "react";

/**
 * Opens the browser's print dialog once, as soon as the page has rendered.
 *
 * ⚠ WHY A `ref` GUARD RATHER THAN A BARE EFFECT. React runs an effect twice in
 * development's Strict Mode, and `window.print()` is modal — the second call
 * arrives while the first dialog is open, and the rep gets two dialogs stacked,
 * or on some browsers a frozen tab. The ref survives the remount that the
 * double-invoke simulates, so the dialog opens exactly once in development and
 * in production alike.
 *
 * ⚠ AND WHY A `requestAnimationFrame` RATHER THAN CALLING IT DIRECTLY. The
 * effect fires after commit but can land before the browser has laid the page
 * out, and a dialog opened at that moment captures a half-styled document — the
 * `@media print` rules in globals.css are what turn the table frame from a
 * bounded scroll box into something printable, and a dialog that opens before
 * they apply produces a printout cut off after the first screenful. One frame is
 * enough and is not a sleep: it is "after the next paint", which is exactly the
 * condition this needs.
 *
 * NOT A SUBSTITUTE FOR THE BUTTON. `PrintButton` is on the page as well,
 * because this dialog can be dismissed — by accident, or by a rep who wanted to
 * read the list first — and a page whose only route to a PDF has already been
 * cancelled is a dead end. The two are the same action; this one just saves a
 * tap on the common path.
 *
 * Renders nothing.
 */
export function AutoPrint() {
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;

    const frame = requestAnimationFrame(() => {
      window.print();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return null;
}
