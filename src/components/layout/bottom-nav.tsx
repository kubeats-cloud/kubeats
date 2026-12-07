"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import {
  isActive,
  MORE_PATH,
  REP_MORE_NAV,
  type NavItem,
} from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * Which route the centre of the bar is.
 *
 * Named rather than keyed off the index, so reordering `REP_BAR_NAV` cannot
 * silently promote Institutes to the elevated button. There is exactly one
 * thing this app exists to do and this is it.
 */
const CENTRE_HREF = "/log";

/**
 * The rep's navigation, pinned to the bottom because this app is used
 * one-handed while standing up — the bottom of the screen is the part a thumb
 * reaches.
 *
 * ⚠ FIVE ITEMS, WHERE THIS USED TO DRAW NINE. The nine were legal by the letter
 * of the 44px tap-target rule and unreadable in practice: at 390px each tab got
 * about 43px, which is a glyph and two or three characters of an ellipsised
 * word. Five give each about 78px and a whole label. The other five rep routes
 * did not lose their place — they moved one tap deeper, to `/more`, together
 * with `/report`, which had never been in a bar at all.
 *
 * ⚠ AND IT IS NOW A REP'S BAR ONLY. An admin and a team lead get the grouped
 * drawer (`nav-drawer.tsx`) on a phone and the sidebar on a desk, because
 * fourteen supervision routes cannot be a thumb bar at any width. The layout
 * decides which; nothing here does.
 *
 * Every target is at least 44px in both directions, and the bar carries
 * safe-area padding so the last row of labels is not sitting under an iPhone's
 * home indicator.
 *
 * `items` arrives already filtered by role from the server. Nothing here
 * decides who sees what.
 */
export function BottomNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();

  /*
   * ⚠ MORE LIGHTS UP FOR WHAT IT OPENS, not only for itself.
   *
   * Six rep screens live behind it, so a rep who taps More and then My Targets
   * would otherwise be on a screen with no tab marked at all — the bar would
   * read as "you are nowhere", which is how a one-tap-deeper menu gets
   * mistaken for having left the app. `REP_MORE_NAV` is the same list the More
   * page renders, so the two cannot disagree about what counts as "under"
   * More.
   */
  const moreActive =
    isActive(pathname, MORE_PATH) ||
    REP_MORE_NAV.some((item) => isActive(pathname, item.href));

  // `md:hidden`: below that width this is the navigation, above it the header
  // carries the same items, so a wide screen never wears a phone's thumb bar.
  return (
    <nav
      aria-label="Primary"
      className="border-border bg-card fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="mx-auto flex w-full max-w-2xl items-stretch justify-around px-1">
        {items.map((item) => {
          const centre = item.href === CENTRE_HREF;
          const active =
            item.href === MORE_PATH ? moreActive : isActive(pathname, item.href);
          const Icon = NAV_ICONS[item.icon];

          return (
            // min-w-0 so a long label ellipsises instead of setting the
            // cell's min-content width. Without this the bar is as wide as its
            // longest label times the tab count and the fixed nav pushes the
            // page sideways on a narrow phone.
            <li key={item.href} className="min-w-0 flex-1">
              <Link
                prefetch={false}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex min-h-[56px] min-w-[44px] flex-col items-center gap-1 rounded-md px-1 py-2 transition-colors",
                  centre ? "justify-end" : "justify-center",
                  active
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {/*
                  THE CENTRE IS AN ACTION, NOT A TAB, so it is drawn as one: a
                  raised flame disc that breaks the bar's top edge. It is the
                  single control the whole product is built around — a rep
                  standing at a gate should not have to find it among four
                  look-alike glyphs — and it deliberately carries no active
                  underline, because a button that is also a tab reads as
                  neither.
                */}
                {centre ? (
                  /*
                    ⚠ ABSOLUTELY POSITIONED, not pulled up with a negative
                    margin. A margin's lift is whatever is left over after the
                    cell's min-height, its padding and the label have had their
                    share — so it came out at a few pixels and would change
                    again the next time any of those did. Anchored to the
                    cell's top edge, the disc breaks the bar by exactly 20px
                    whatever the label does, and the label keeps the baseline
                    the other four tabs sit on.
                  */
                  <span
                    aria-hidden
                    className="brand-gradient-strong ring-card text-primary-foreground absolute -top-5 left-1/2 flex size-12 -translate-x-1/2 items-center justify-center rounded-full shadow-lg ring-4"
                  >
                    <Icon className="size-6" />
                  </span>
                ) : (
                  <>
                    {/* The flame marks where you are, above the icon so it
                        reads as a tab indicator rather than decoration. */}
                    <span
                      aria-hidden
                      className={cn(
                        "brand-rule absolute inset-x-3 top-0 h-[3px] rounded-full transition-opacity",
                        active ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <Icon className="size-5 shrink-0" aria-hidden />
                  </>
                )}

                <span
                  className={cn(
                    "w-full truncate text-center text-[11px] leading-none font-medium",
                    centre && "text-foreground",
                  )}
                >
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
