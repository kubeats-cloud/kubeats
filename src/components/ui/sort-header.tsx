import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A click-to-sort table header: the affordance, in one place.
 *
 * ⚠ EXTRACTED FROM `activity-grid-table.tsx`, WHICH HAD THE ONLY COPY. The rep
 * leads table needed exactly this and the alternative was a second
 * near-identical forty lines — which is the drift this codebase keeps paying to
 * avoid. The behaviour here is that component's `headerLabel()` moved verbatim;
 * what stayed behind is the part that was never general, namely resolving a
 * column INDEX to a sort key through the grid's own `sortKeys` array.
 *
 * ⚠ A LINK RATHER THAN A BUTTON, and `aria-sort` on the `<th>` rather than on
 * the control. The sort lives in the URL and these tables are server-rendered,
 * so the thing a header DOES is navigate — which is a link, and which means the
 * header works with JavaScript off, can be opened in a new tab, and can be
 * copied and sent to somebody. A `<button>` would be lying about the mechanism
 * and would need a client component to carry it.
 *
 * THE INDICATOR IS THREE-STATE: an up or down arrow on the active column, and a
 * quiet both-ways chevron on the others, so a reader can tell which headers are
 * sortable BEFORE touching one. On the active column the link points at the
 * OPPOSITE direction, which is what makes a second tap reverse it.
 */

/** Which column a table is sorted by, and which way. */
export interface SortState {
  key: string;
  dir: "asc" | "desc";
}

/**
 * What `aria-sort` should say for one column.
 *
 * `undefined` for a column that cannot be sorted at all — the attribute is
 * meaningless there, and `"none"` would announce every unsortable column as
 * "not sorted", which implies it could be. `"none"` is for a sortable column
 * that simply is not the active one.
 */
export function sortHeaderAria(
  sortKey: string | null,
  sortState: SortState | undefined,
  sortable: boolean,
): "ascending" | "descending" | "none" | undefined {
  if (!sortKey || !sortable) return undefined;
  if (sortState?.key !== sortKey) return "none";
  return sortState.dir === "asc" ? "ascending" : "descending";
}

/**
 * One header's label: a sort link, or the plain text it would otherwise be.
 *
 * `href` null means "this column does not sort" and renders the bare text, so a
 * caller can pass every heading through this without branching at the call
 * site. That is the same contract `headerLabel()` had.
 *
 * ⚠ THE HEADING IS `children`, TYPED AS A `string`, AND BOTH HALVES OF THAT ARE
 * DELIBERATE.
 *
 * `children` rather than a `text` prop so the heading is written as JSX TEXT at
 * the call site — `<SortHeaderLabel …>Registration Date</SortHeaderLabel>`.
 * `leads-print.test.ts` reads headings and their order straight out of the
 * source of the two tables, by looking for the words between a `>` and a `<`,
 * because the screen and the printout quietly becoming different documents is a
 * failure nobody notices until a rep compares the two. A `text="…"` prop puts
 * the heading inside a string literal, where none of those regexes can see it —
 * so the prop form would have made the rep table's columns invisible to the one
 * check that guards them.
 *
 * `string` rather than `ReactNode` because the accessible name is built from
 * it: "Sort by Registration Date", and on the active column "…sorted ascending.
 * Reverse the order." There is no honest way to derive that sentence from
 * arbitrary nodes, and a header whose only label is an icon and a `<span>` soup
 * is a control a screen-reader user cannot use. Requiring a string makes the
 * one thing this component must be able to say a type error to omit.
 */
export function SortHeaderLabel({
  children,
  href,
  sortKey,
  sortState,
  className,
}: {
  /** The heading, as text. Rendered, and read out as the control's name. */
  children: string;
  /** Where sorting by this column goes, or null when it does not sort. */
  href: string | null;
  /**
   * This column's sort key, and the table's current sort.
   *
   * ⚠ THE PAIR RATHER THAN A PRECOMPUTED `active` AND `dir`, so the one
   * comparison that decides which arrow is drawn lives here instead of at every
   * call site. The rep table has fourteen sortable headers; passing
   * `active={sort.key === "examGiven"}` at each of them is fourteen chances to
   * compare against the wrong key, and the symptom — two columns both drawing
   * an active arrow, or none drawing one — is a glance-level bug in a control
   * whose whole job is to say what the current order is.
   */
  sortKey: string | null;
  sortState?: SortState;
  className?: string;
}) {
  const text = children;
  if (!href) return <>{text}</>;

  const active = sortState?.key === sortKey;
  const dir = sortState?.dir;
  const Icon = !active
    ? ChevronsUpDownIcon
    : dir === "asc"
      ? ArrowUpIcon
      : ArrowDownIcon;

  return (
    <Link
      href={href}
      className={cn(
        "focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm focus-visible:ring-2 focus-visible:outline-none",
        "hover:text-foreground transition-colors",
        active && "text-foreground",
        className,
      )}
      aria-label={
        active
          ? `${text}, sorted ${dir === "asc" ? "ascending" : "descending"}. Reverse the order.`
          : `Sort by ${text}`
      }
    >
      {text}
      <Icon className={cn("size-3 shrink-0", !active && "opacity-40")} aria-hidden />
    </Link>
  );
}
