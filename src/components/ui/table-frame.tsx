import { cn } from "@/lib/utils";

/**
 * The bounded scroll box every table in the app renders inside.
 *
 * WHY A BOUNDED BOX, NOT PAGE-SCROLL STICKY. A `position: sticky` header is
 * positioned against its nearest scrollport. Every table here needs horizontal
 * scrolling, and `overflow-x: auto` makes the wrapper a scrollport in BOTH axes
 * (the other axis computes to `auto`), even when it never scrolls vertically.
 * The header then sticks to the wrapper's own top edge and scrolls away with the
 * page. Capping this box's height makes the wrapper genuinely scroll vertically,
 * so the header sticks where a reader expects it — and it needs no JavaScript.
 *
 * WHY ONE COMPONENT. The header rules (two sticky rows, the corner cell, the
 * z-index ladder) are identical for every table. Keeping them in this one frame
 * means a new table inherits them by being wrapped, rather than by copying five
 * utility classes and eventually drifting.
 *
 * HEIGHT. `min(70vh, 100dvh - 18rem)`: 18rem reserves the top bar, page heading,
 * filters and the Activity tab's sticky toolbar, so on the Activity screens the
 * box never slides under the toolbar far enough to hide its own header. The 70vh
 * cap stops a tall monitor from producing an absurdly tall table.
 *
 * `tone` only chooses the header's opaque background. The previous tints were
 * translucent (`bg-muted/60`, `bg-secondary/40`), which lets scrolled rows show
 * through a sticky header; the CSS mixes each tint against the card colour so
 * the result is visually the same but fully opaque.
 *
 * `stickyFirstColumn` FREEZES THE FIRST COLUMN OUTRIGHT — the corner header on
 * both axes above both header rows, AND the body and footer cells beneath it.
 * It used to do only the first half and leave `sticky left-0` to each table,
 * which worked only for as long as every table remembered: Daily Field Activity
 * did not, so its Rep Name column scrolled away under a header corner that
 * stayed put, and the heading then labelled the wrong data. Tables that already
 * carry `sticky left-0` are unchanged — identical declarations — and keep it,
 * because each also needs an opaque background the frame cannot choose for them.
 *
 * `stickySecondColumn` freezes a SECOND column beside it, at
 * `--tf-col-2-left` — which is defined as `--tf-col-1-w`, so the offset and
 * the width it must match cannot drift apart. It only means anything alongside
 * `stickyFirstColumn`, and only one table needs it: Daily Field Activity, whose
 * Total Meetings column has to stay beside Rep Name across 95 columns of dates.
 * Before this flag that table hand-pinned the column with `sticky left-28
 * md:left-40` paired by hand against `w-28 md:w-40` on another cell.
 *
 * ⚠ THE FROZEN CELLS MUST BE `p-0` WITH AN INNER SPAN OF `--tf-col-1-w` /
 * `--tf-col-2-w`. The second column's offset is measured from the first's
 * width, so padding on the cell itself makes it wider than the variable says
 * and the two columns overlap.
 */
export type TableFrameTone = "muted" | "secondary" | "secondary-soft" | "card";

export function TableFrame({
  children,
  tone = "muted",
  stickyFirstColumn = false,
  stickySecondColumn = false,
  framed = true,
  className,
  maxHeight,
}: {
  children: React.ReactNode;
  /** Header surface. Matches the tint the table used before the frame existed. */
  tone?: TableFrameTone;
  /** Freeze the first column — header corner, body and footer. */
  stickyFirstColumn?: boolean;
  /**
   * Freeze a second column beside the first, at `--tf-col-2-left`.
   *
   * Meaningless on its own: the offset is measured from the first column's
   * width, so this is ignored unless `stickyFirstColumn` is also set.
   */
  stickySecondColumn?: boolean;
  /** The table's own border. Off inside a Card, which already draws one. */
  framed?: boolean;
  className?: string;
  /** Override the default max-height, as the (currently unused) compact grid does. */
  maxHeight?: string;
}) {
  return (
    <div
      className={cn(
        "table-frame",
        framed && "border-border rounded-lg border",
        className,
      )}
      data-tone={tone}
      data-sticky-first-column={stickyFirstColumn ? "" : undefined}
      /*
        A COUNT RATHER THAN A SECOND BOOLEAN ATTRIBUTE, so the CSS reads
        `[data-sticky-columns="2"]` and a third frozen column would be a value
        rather than a new attribute nobody thinks to look for. Gated on
        `stickyFirstColumn` because the offset is measured from it.
      */
      data-sticky-columns={
        stickyFirstColumn && stickySecondColumn ? "2" : undefined
      }
      style={maxHeight ? { maxHeight } : undefined}
    >
      {children}
    </div>
  );
}
