import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/layout/bottom-nav";
import { AppSidebar } from "@/components/layout/sidebar-nav";
import { TopBar } from "@/components/layout/top-bar";
import { effectiveRole, getCurrentUser } from "@/lib/auth";
import { navGroupsFor, navItemsFor, REP_BAR_NAV } from "@/lib/nav";
import { settled } from "@/lib/errors";
import { bellFor } from "@/lib/notifications";

/**
 * Wording for the states where the profile row is missing or unreadable. Shown
 * on every screen rather than one, because it explains why names and roles look
 * wrong app-wide.
 */
const PROFILE_NOTICE: Record<string, string> = {
  "no-profile":
    "Your profile has not been set up yet, so some screens may be limited. Ask an admin to finish creating your account.",
  "schema-pending":
    "The database is not fully set up yet, so your name and role cannot be loaded.",
  unavailable:
    "We could not load your profile just now. Some screens may be limited.",
};

/**
 * The authorisation boundary for every signed-in screen, and the app shell.
 *
 * proxy.ts already turns anonymous traffic away, but that check is optimistic
 * and runs before rendering. This one re-verifies the token with Supabase, so
 * everything below can rely on there being a real user.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // effectiveRole() insists the profile row actually loaded, so a failed lookup
  // degrades to rep navigation rather than exposing a workspace — the same
  // guarantee isAdmin() gave when this took a boolean, now covering three
  // answers instead of two.
  const role = effectiveRole(user);

  /*
   * TWO SHELLS, CHOSEN ONCE, HERE.
   *
   * ⚠ `role !== "rep"` RATHER THAN `isAdmin(user)`, which is what the width
   * below used to ask. A team lead is a supervisor who reads the same tables an
   * admin does and was being handed the rep's reading-width column, so the
   * Activity grid and the Review list arrived in a 672px box on a monitor. They
   * get the admin's shell now, which is what "same shell, scoped" means: the
   * LAYOUT follows the shape of the work, and the ROUTES follow the role.
   *
   * `effectiveRole()` is what this reads, so an unreadable profile still lands
   * on the rep shell — a failed lookup must not reveal a workspace, which is
   * the same reason the navigation asks the same question.
   */
  const staff = role !== "rep";

  // Two views of one permission model: the flat per-role array is still the
  // canonical route list and feeds the rep's tab row, while the grouped
  // structure is what the sidebar and the drawer draw. See nav.ts.
  const items = navItemsFor(role);
  const groups = navGroupsFor(role);
  const notice = PROFILE_NOTICE[user.profileStatus];

  /*
   * THE BELL IS COMPUTED HERE, which is what makes it "recomputed on every page
   * load" without a single screen having to remember to ask. This layout
   * already awaits getCurrentUser(), so the route is dynamic regardless and
   * this adds no caching question of its own.
   *
   * ⚠ WRAPPED IN settled(), because this is DECORATION ON EVERY SCREEN. A
   * dropped connection while counting follow-ups must cost the bell, not the
   * page - and without this it would cost every page in the app at once, which
   * is the one way a notification feature can take down a product. The fallback
   * is the same empty state bellFor() returns for an admin, so a failure and a
   * quiet day look identical to everything downstream. errors.ts says the same
   * about reads that decorate a page.
   *
   * An admin's call returns before it queries anything, so this costs their
   * page load nothing.
   */
  const bell = await settled(
    bellFor(user, role),
    { items: [], count: 0 },
    "layout:bell",
  );

  /*
   * ⚠ ONE `<main>`, WITH THE WIDTH AND THE PADDING ON IT, in both branches.
   *
   * The `@media print` block in globals.css resets `main { max-width: none;
   * padding: 0 }` so a printout is not a narrow column up one side of an A4
   * sheet — the rep's leads printout and the staff leads report both rely on
   * it. Moving the cap onto an inner div would leave that rule resetting
   * nothing, and the symptom would appear only on paper.
   *
   * Two shapes, not one stretched. A rep's screens are a phone column and stay
   * one at any width; a supervisor's are worth the desk they are read at, so
   * the shell opens up at `md` and the wide screens fill it with columns and
   * tables. Form-shaped pages re-narrow themselves inside this with PageColumn.
   *
   * `pb-28` keeps the last element clear of the fixed bottom bar — which now
   * exists for a rep only, so the supervisor's shell drops it.
   */
  const main = (
    <main
      className={
        staff
          ? "mx-auto w-full min-w-0 max-w-2xl flex-1 px-5 pt-6 pb-12 md:max-w-6xl md:px-6 md:pt-8 md:pb-16"
          : "mx-auto w-full max-w-2xl flex-1 px-5 pt-6 pb-28 md:pt-8 md:pb-16"
      }
    >
      {children}
    </main>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar
        name={user.name}
        role={role}
        showRole={user.profileStatus === "ready"}
        items={items}
        groups={groups}
        notifications={bell.items}
        showBell={role !== "admin"}
      />

      {notice && (
        <div className="bg-warning-subtle text-warning-subtle-foreground">
          <p className="mx-auto w-full max-w-2xl px-5 py-2 text-xs md:max-w-6xl md:px-6">
            {notice}
          </p>
        </div>
      )}

      {staff ? (
        /*
          The sidebar is a SIBLING of main rather than a wrapper around it, so
          `main` keeps the print reset above and the menu simply stops being
          laid out when the print rules hide it. It is flush to the window's
          left edge — which is why the app bar spans the window for staff — and
          sticky under the bar, so a long table scrolls past a menu that stays
          put.
        */
        <div className="flex min-w-0 flex-1">
          <AppSidebar groups={groups} />
          {main}
        </div>
      ) : (
        main
      )}

      {/* A rep's thumb bar: five items, Log Activity elevated in the middle.
          Staff navigate from the sidebar at this width and the drawer below it,
          so they get no bottom bar at all. */}
      {!staff && <BottomNav items={REP_BAR_NAV} />}
    </div>
  );
}
