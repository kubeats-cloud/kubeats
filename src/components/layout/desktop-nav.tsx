"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import { isActive, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * The rep's navigation, laid out for a mouse.
 *
 * A thumb-reachable bar pinned to the bottom of a 27-inch monitor is a phone
 * layout someone forgot to finish. So the two swap at `md`: this appears, the
 * bottom bar hides, and neither is ever on screen at the same time as the
 * other.
 *
 * ⚠ A REP'S ROW ONLY, NOW. An admin and a team lead had this same row and have
 * the grouped sidebar instead (`sidebar-nav.tsx`) — their reachable routes
 * outgrew a row of tabs, which is the whole reason that component exists. A rep
 * keeps the row: all nine of their screens still fit it at desk width, and
 * reps are on phones, so a redesign of the one layout they almost never see
 * would be churn with a regression risk and no reader.
 *
 * It is therefore still handed `REP_NAV` — the full nine — rather than the
 * five-item thumb bar. A desk has the room, and nothing a rep can reach should
 * be a tap deeper on the width where it need not be.
 *
 * The active tab is marked by the flame, which is the only place the gradient
 * appears in the header now that the bar itself is white.
 */
export function DesktopNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Primary" className="hidden md:block">
      <ul className="flex items-center gap-1">
        {items.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = NAV_ICONS[item.icon];

          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors",
                  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground hover:bg-secondary",
                )}
              >
                <Icon
                  className={cn("size-4", active ? "text-primary" : "")}
                  strokeWidth={active ? 2.25 : 2}
                  aria-hidden
                />
                {item.label}
                {active && (
                  <span
                    aria-hidden
                    className="brand-rule absolute inset-x-2 -bottom-[13px] h-0.5 rounded-full"
                  />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
