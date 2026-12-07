import { cn } from "@/lib/utils";

/**
 * The bar above one report's table: the report's own From/To + Apply/Clear
 * on the left and its Download Excel on the right.
 *
 * STICKY UNDER THE TOP BAR, which is `sticky top-0 z-30` at 3.5rem tall on a
 * phone and 4rem from `md` up. Sticking at those offsets keeps the controls
 * reachable while a long table scrolls, without the two headers overlapping.
 *
 * OUTSIDE `CollapsibleSection`, deliberately: collapsing a report hides its
 * table, never the controls that produced it.
 *
 * ⚠ ONE CARD UNPINS IT AT `md`, AND THAT IS A TRADE RATHER THAN A TIDY-UP.
 * Daily Field Activity pins its TABLE to the viewport instead, so that the
 * grouped date header stays visible while a reader scrolls a 95-column grid —
 * and two things cannot both be pinned at `top-16`: this bar is z-20 and would
 * simply paint over the top of the table. A header the reader can see beats a
 * filter bar they can reach, and the bar is a short scroll up either way. See
 * `PINNED` in field-activity-box.tsx.
 */
export function ActivityToolbar({
  children,
  className,
}: {
  children: React.ReactNode;
  /** Only ever used to unpin it; see the header. */
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-background/95 sticky top-14 z-20 mb-4 -mx-1 px-1 py-2 backdrop-blur md:top-16",
        className,
      )}
    >
      {children}
    </div>
  );
}
