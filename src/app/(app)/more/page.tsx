import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { PageColumn } from "@/components/layout/page-column";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import { SignOutButton } from "@/components/layout/sign-out-button";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { REP_MORE_NAV } from "@/lib/nav";

export const metadata = { title: "More" };

/**
 * The other half of a rep's app.
 *
 * ⚠ IT IS WHAT THE THUMB BAR GAVE UP, AND NOTHING ELSE. The bar drew nine tabs
 * at 390px — about 43px each, which is a glyph and three ellipsised characters.
 * It draws five now, and the other five rep routes plus the two reports are
 * here:
 * `REP_MORE_NAV` in nav.ts is the single list, so the bar's "More is active for
 * what it opens" rule and this page's contents cannot disagree about what counts
 * as being under More.
 *
 * ⚠ A ROUTE AND NOT A DRAWER, deliberately. A rep standing at a gate on one bar
 * of signal gets a page that loads, that the back button leaves, and that
 * survives being backgrounded — where a sheet's open state does not. It also
 * means every one of these links is an ordinary navigation with an ordinary
 * prefetch decision rather than a menu that has to be re-opened after each one.
 *
 * ⚠ WHAT IS DELIBERATELY NOT HERE. No profile screen, no change-password, and
 * no notifications link. The first two do not exist as rep-facing screens — a
 * rep's own password is changed from the signed-out reset flow (IQ6), which is
 * reachable without this page — and the bell is in the app bar on every screen
 * for all three roles. A link here to a bell three centimetres above it would
 * be a second door to a room already in view.
 *
 * ⚠ AND IT IS IN NO PATH LIST. It holds links and no data: the `(app)` layout's
 * own `getCurrentUser()` is the gate, and each link is gated where it lands. A
 * supervisor who types the URL gets this page rather than a redirect, and every
 * route on it is one they can reach too — `/report` sends an admin to
 * `/team/report` by its own redirect, which is the right answer and not this
 * page's business.
 */
export default function MorePage() {
  return (
    <PageColumn>
      <PageHeader
        title="More"
        description="The rest of your screens. Your day, your institutes, logging a visit and your leads stay on the bar below."
      />

      <SectionTitle>My workspace</SectionTitle>
      <nav aria-label="More" className="grid gap-2">
        {REP_MORE_NAV.map((item) => {
          const Icon = NAV_ICONS[item.icon];

          return (
            /*
              A full-width labelled row at 48px, not a tile grid. These are
              destinations with nothing to compare between them, so a list reads
              faster than a grid and each row is a comfortable thumb target with
              its whole label visible — which is the entire reason these moved
              off the bar.
            */
            <Link
              key={item.href}
              prefetch={false}
              href={item.href}
              className="border-border bg-card hover:bg-secondary/60 focus-visible:ring-ring flex h-12 items-center gap-3 rounded-md border px-4 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              <Icon className="text-primary size-[18px] shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <ChevronRightIcon
                className="text-muted-foreground size-4 shrink-0"
                aria-hidden
              />
            </Link>
          );
        })}
      </nav>

      <div className="mt-8">
        <SectionTitle>Account</SectionTitle>
        {/*
          ⚠ THE SAME COMPONENT THE APP BAR USES, in its labelled shape. Not a
          second form posting the same action: a rep still checked in somewhere
          is refused and sent back to finish the visit, and a second trigger is
          exactly how one way out would quietly stop asking. The refusal, the
          named institute and the "Go to visit" link all come with it.
        */}
        <SignOutButton appearance="row" />
        <p className="text-muted-foreground mt-2 text-xs">
          Signing out does not close an open visit. Finish the visit first, or
          ask an admin to clear it for you.
        </p>
      </div>
    </PageColumn>
  );
}
