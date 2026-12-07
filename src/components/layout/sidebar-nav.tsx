"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import { isActive, type NavGroup } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * The grouped navigation, drawn once and used twice.
 *
 * ⚠ ONE COMPONENT FOR THE DESKTOP SIDEBAR AND THE MOBILE DRAWER, deliberately.
 * The two are the same menu at two widths — a supervisor who learns where
 * "Target vs Achievement" sits on a laptop must find it in the same group, in
 * the same order, on a phone. Two renderers would have drifted the first time
 * one of them was restyled, which is exactly what happened to the icon map
 * `nav-icons.ts` now owns.
 *
 * `groups` arrives already chosen by role from the server. Nothing here decides
 * who sees what: `navGroupsFor()` answers that, `proxy.ts` enforces it, and
 * `nav-groups.test.ts` checks the two agree.
 */
export function SidebarNav({
  groups,
  onNavigate,
  compact = false,
  className,
}: {
  groups: NavGroup[];
  /**
   * Called when a link is followed.
   *
   * The drawer closes itself with this rather than watching `usePathname()`:
   * tapping the group you are already in has to close the sheet too, and a
   * path that did not change produces no effect to hang that on.
   */
  onNavigate?: () => void;
  /** Tighter rows, for the desktop sidebar where the pointer is a mouse. */
  compact?: boolean;
  className?: string;
}) {
  const pathname = usePathname();

  return (
    /*
      `aria-label="Primary"` is what the `@media print` block in globals.css
      addresses to keep navigation off the paper — it hides
      `nav[aria-label="Primary"]` by role and label rather than by class, so
      this gets that for free and a restyle cannot take it away. The sidebar and
      the drawer are never both mounted: the drawer is `md:hidden` and its
      content only exists while the sheet is open.
    */
    <nav aria-label="Primary" className={cn("min-w-0", className)}>
      {groups.map((group) => (
        <div key={group.label} className="mb-5 last:mb-0">
          <p className="text-muted-foreground mb-1.5 px-3 text-[11px] font-semibold tracking-[0.12em] uppercase">
            {group.label}
          </p>

          <ul className="grid gap-0.5">
            {group.items.map((item) => {
              const active = isActive(pathname, item.href);
              const Icon = NAV_ICONS[item.icon];

              return (
                <li key={item.href} className="min-w-0">
                  <Link
                    prefetch={false}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex min-w-0 items-center gap-2.5 rounded-md pr-3 pl-3.5 text-sm transition-colors",
                      "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
                      // 44px under a thumb; a little tighter under a mouse,
                      // where a four-group menu has to fit a laptop's height.
                      compact ? "h-10" : "h-11",
                      active
                        ? "bg-secondary text-foreground font-medium"
                        : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                    )}
                  >
                    {/* The flame marks where you are, as it does on the rep's
                        bar — on the leading edge here, because a sidebar row
                        is read left to right rather than as a tab. */}
                    <span
                      aria-hidden
                      className={cn(
                        "brand-rule absolute inset-y-1.5 left-0 w-[3px] rounded-full transition-opacity",
                        active ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <Icon
                      className={cn("size-4 shrink-0", active && "text-primary")}
                      strokeWidth={active ? 2.25 : 2}
                      aria-hidden
                    />
                    {/* Two of these labels are three words long, so the row
                        truncates rather than setting the menu's width. */}
                    <span className="truncate">{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * The desktop sidebar: the supervision workspace laid out for a desk.
 *
 * ⚠ IT REPLACES THE HORIZONTAL TAB ROW, AND THAT IS WHY IT EXISTS. An admin's
 * reachable routes outgrew a row of tabs — the bar was pinned at eight while
 * `/pending`, `/leads/report`, `/leads/report/targets` and
 * `/student-leads/report` were all reachable and in no menu at all, findable
 * only from a button inside some other screen. A column has room for fourteen
 * rows in four named groups, so nothing an admin can reach is orphaned.
 *
 * Sticky under the app bar and scrollable on its own, so a long table scrolls
 * past a menu that stays put. `md:` is the same breakpoint the rep's thumb bar
 * swaps at, so exactly one navigation is on screen at any width.
 */
export function AppSidebar({ groups }: { groups: NavGroup[] }) {
  return (
    <aside
      /*
        ⚠ ADDRESSED BY THE PRINT BLOCK IN globals.css, the same way the app bar
        is by `data-app-bar`. Hiding the NAV inside it is not enough: the
        wrapper is what carries the width and the right-hand border, so without
        this a printed page keeps an empty 17rem column with a rule down it and
        the report starts a third of the way across the sheet. The staff leads
        report is a print surface (leads-print.test.ts), so this is a real
        regression and not a cosmetic one.

        An attribute rather than a class, because a class here would read as
        styling and be the first thing a restyle removed.
      */
      data-app-sidebar
      className={cn(
        // 17rem, the same width as the drawer, so the menu is one width at
        // every size. w-60 was 16px too narrow once the column grew its own
        // scrollbar: "Target vs Achievement" ellipsised to "Target vs
        // Achievem...", which is the one label in the menu that cannot be
        // guessed from its first two words.
        "border-border bg-card hidden shrink-0 border-r md:block md:w-[17rem]",
        // 4rem is the app bar's `md:h-16`. Tying the offset and the height to
        // it is what keeps the menu's own scrollbar inside the viewport
        // instead of adding a second page-length scroll.
        "md:sticky md:top-16 md:h-[calc(100dvh-4rem)] md:overflow-y-auto",
      )}
    >
      <SidebarNav groups={groups} compact className="px-3 py-5" />
    </aside>
  );
}
