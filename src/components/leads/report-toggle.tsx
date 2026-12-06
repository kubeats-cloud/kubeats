import Link from "next/link";
import { cn } from "@/lib/utils";
import { reportToggleLinks, type ReportTabKey } from "@/lib/lead-target-report";

/**
 * Leads Report | Target vs Achievement.
 *
 * ⚠ TWO LINKS, NOT A TABS COMPONENT, and the difference is that these are two
 * ROUTES. `Tabs` (Radix) switches panels inside one page, which is right for
 * `/leads/manage`'s upload and mapping — both of which came from one read. The
 * two reports here come from different RPCs, carry different filters and are
 * separately bookmarkable, so each is a page and the control between them is a
 * link. A tab that navigated would also lose the keyboard semantics Radix put
 * on it.
 *
 * ⚠ NO CLIENT JAVASCRIPT. The active tab is decided by the page that renders
 * this, from its own route, rather than by `usePathname()` — so this stays a
 * server component and neither report pays for a bundle to highlight a link it
 * already knows the answer for.
 *
 * `no-print`, because paper has no second tab to go to. Both reports print, and
 * on the sheet this is two words of dead furniture at the top.
 */
export function ReportToggle({ active }: { active: ReportTabKey }) {
  return (
    <nav
      aria-label="Leads reports"
      className="bg-secondary no-print inline-flex rounded-lg p-1"
    >
      {reportToggleLinks(active).map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          // `aria-current="page"` is the half a screen reader uses; the styling
          // below is the half everyone else does. Both, because a highlight
          // nobody can hear is not a state.
          aria-current={tab.active ? "page" : undefined}
          className={cn(
            "flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors",
            tab.active
              ? "bg-card text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
