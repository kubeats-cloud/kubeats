"use client";

import { PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * "Print / Save as PDF" — the one control both print surfaces share.
 *
 * ⚠ THE LABEL NAMES BOTH THINGS ON PURPOSE. To a browser they are one action:
 * Save-as-PDF is a destination inside the print dialog, not a separate API. A
 * button marked only "Print" would have a rep hunting for a download that does
 * not exist, and one marked only "Download PDF" would surprise somebody who
 * actually wanted paper. Saying both is the whole of the documentation this
 * feature needs.
 *
 * `window.print()` is a one-line client component rather than an inline
 * handler because a Server Component cannot carry one. There is nothing else in
 * it, which is the point: the formatting is `@media print` in globals.css, not
 * JavaScript.
 */
export function PrintButton({
  label = "Print / Save as PDF",
  variant = "outline",
}: {
  label?: string;
  variant?: "default" | "outline";
}) {
  return (
    // `no-print`, or the button prints onto the paper it just produced.
    <Button
      type="button"
      variant={variant}
      className="no-print h-10"
      onClick={() => window.print()}
    >
      <PrinterIcon className="size-4" aria-hidden />
      {label}
    </Button>
  );
}
