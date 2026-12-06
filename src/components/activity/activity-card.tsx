"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * One of the switch-cards at the top of the Activity tab.
 *
 * A PLAIN BUTTON WITH onClick BY DEFAULT, NOT A LINK. `ActivityTabs` swaps the
 * report below by setting local React state — there is no navigation to
 * express as an `href`, which is the whole point: a card click costs no round
 * trip.
 *
 * ⚠ ONE CARD IS THE EXCEPTION AND TAKES AN `href` (0090's Student Lead
 * Report). It is a LINK because it is a separate ROUTE: that report carries
 * seven filters of its own, its own grouping, its own print rules and its own
 * Excel endpoint, all of which live in its URL. Rendering it as a sixth hidden
 * panel would load a report nobody asked for on every visit to this tab, and
 * would put two independent filter sets on one address.
 *
 * A LINK RATHER THAN A BUTTON THAT NAVIGATES, so it opens in a new tab, can be
 * copied, and works with JavaScript off — the argument `SortHeaderLabel` makes
 * for the same choice. It therefore carries no `role="tab"`: it does not
 * select a panel in this tablist, and announcing it as a tab would promise
 * something that does not happen.
 */
export function ActivityCard({
  label,
  description,
  active,
  onClick,
  href,
}: {
  label: string;
  description: string;
  active: boolean;
  /** Omitted for a link card; required for every panel card. */
  onClick?: () => void;
  /** Present only on a card that navigates. See the header. */
  href?: string;
}) {
  const shell = cn(
    "min-h-[44px] min-w-[8rem] flex-1 rounded-lg border p-3 text-left transition-colors sm:flex-none",
    "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
    active
      ? "border-primary bg-primary/5"
      : "border-border bg-card hover:bg-accent/40",
  );

  const body = (
    <>
      <p
        className={cn(
          "text-sm font-semibold",
          active ? "text-primary" : "text-foreground",
        )}
      >
        {label}
      </p>
      <p className="text-muted-foreground text-xs">{description}</p>
    </>
  );

  if (href) {
    return (
      <Link href={href} className={cn(shell, "block")}>
        {body}
      </Link>
    );
  }

  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={shell}
    >
      {body}
    </button>
  );
}
