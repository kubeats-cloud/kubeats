import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ADMIN_NAV,
  MORE_PATH,
  NAV_GROUPS,
  navGroupsFor,
  navItemsFor,
  REP_BAR_NAV,
  REP_MORE_NAV,
  REP_NAV,
  TEAM_LEAD_NAV,
  isAdminOnlyPath,
  isAuthPath,
  isPublicPath,
  isRepOnlyPath,
  isStaffOnlyPath,
  type NavGroup,
  type NavItem,
} from "@/lib/nav";
import type { Role } from "@/lib/auth";

/**
 * The grouped navigation — the sidebar, the drawer, the rep's thumb bar and the
 * More page.
 *
 * WHAT THIS FILE IS FOR, AND WHAT IT IS NOT. `nav.test.ts` owns the permission
 * model: the three flat arrays, the path lists, and the three matchers
 * `proxy.ts` reads. Nothing here may contradict it, because none of it is a
 * permission — the groups are a SECOND VIEW of the same model, laid out for a
 * desk. So every assertion below is one of exactly two kinds:
 *
 *   1. nothing in a role's menu is a route that role would be redirected off,
 *   2. nothing a role can reach has been left out of every menu.
 *
 * The first is what makes a sidebar honest; the second is the reason the
 * structure exists at all. An admin's bar was pinned at eight tabs while
 * `/pending` and all three leads reports were reachable and in no menu
 * anywhere, findable only from a button inside some other screen.
 */

const ROLES: Role[] = ["rep", "admin", "team_lead"];

const hrefsOf = (groups: NavGroup[]): string[] =>
  groups.flatMap((group) => group.items.map((item) => item.href));

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/* ------------------------------------------------------------------ */
/* 1. Nothing in a menu that the proxy would turn that role away from  */
/* ------------------------------------------------------------------ */

describe("every grouped item is reachable by the role it is shown to", () => {
  /**
   * ⚠ THE ASSERTION THIS WHOLE FILE EXISTS FOR.
   *
   * A sidebar entry that 307s to "/" is worse than a missing one: the first
   * looks broken, the second merely looks absent. And the mistake is easy —
   * the groups name routes that are NOT in the flat per-role arrays, so
   * `navItemsFor`'s own version of this check cannot cover them.
   */
  it("never shows a rep an admin or staff screen", () => {
    for (const item of hrefsOf(navGroupsFor("rep"))) {
      expect(isAdminOnlyPath(item), item).toBe(false);
      expect(isStaffOnlyPath(item), item).toBe(false);
    }
  });

  it("never shows an admin a rep-only screen", () => {
    for (const item of hrefsOf(navGroupsFor("admin"))) {
      expect(isRepOnlyPath(item), item).toBe(false);
    }
  });

  /**
   * The middle tier, and the one where the two halves of the `/leads` subtree
   * are a trap. `/leads` is anchored in REP_ONLY_PATTERNS and `/leads/manage`
   * is admin-only, so a team lead's Admissions group may contain neither — only
   * `/leads/report` and `/leads/report/targets`, which are staff.
   */
  it("gives a team lead nothing the proxy would turn them away from", () => {
    for (const item of hrefsOf(navGroupsFor("team_lead"))) {
      expect(isAdminOnlyPath(item), item).toBe(false);
      expect(isRepOnlyPath(item), item).toBe(false);
    }
  });

  it("names the three screens a team lead must not be offered", () => {
    // Said out loud rather than left to the loop above, so a failure there is
    // self-explanatory. Settings and Manage Leads manage something the whole
    // company shares; deciding a slab set is admin-only (FO037).
    const tl = hrefsOf(navGroupsFor("team_lead"));
    expect(tl).not.toContain("/settings");
    expect(tl).not.toContain("/slabs");
    expect(tl).not.toContain("/leads/manage");
    // And the admin has all three, so the difference is scoping and not an
    // oversight in one list.
    const admin = hrefsOf(navGroupsFor("admin"));
    expect(admin).toContain("/settings");
    expect(admin).toContain("/slabs");
    expect(admin).toContain("/leads/manage");
  });

  it("points a team lead's leads row at the report, never at the list", () => {
    const tl = hrefsOf(navGroupsFor("team_lead"));
    expect(tl).toContain("/leads/report");
    expect(tl).not.toContain("/leads");
    // The reason, asserted rather than trusted: the bare route is rep-only.
    expect(isRepOnlyPath("/leads")).toBe(true);
    expect(isStaffOnlyPath("/leads/report")).toBe(true);
  });

  it("gives every role at least one group and no empty one", () => {
    for (const role of ROLES) {
      const groups = navGroupsFor(role);
      expect(groups.length, role).toBeGreaterThan(0);
      for (const group of groups) {
        expect(group.label.length, `${role}/${group.label}`).toBeGreaterThan(0);
        expect(group.items.length, `${role}/${group.label}`).toBeGreaterThan(0);
      }
    }
  });

  it("never lists the same route twice in one role's menu", () => {
    // A duplicate would light two rows at once, since `isActive` is keyed on
    // the path alone and knows nothing about which group asked.
    for (const role of ROLES) {
      const hrefs = hrefsOf(navGroupsFor(role));
      expect(new Set(hrefs).size, role).toBe(hrefs.length);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 2. Nothing reachable left out of every menu                         */
/* ------------------------------------------------------------------ */

describe("every role's primary routes are covered", () => {
  /**
   * The flat array is still the canonical route list per role, so whatever was
   * a tab must still be somewhere — the redesign moved links, it did not retire
   * any.
   */
  it("keeps every flat-array route somewhere in that role's groups", () => {
    const flat: Record<Role, NavItem[]> = {
      rep: REP_NAV,
      admin: ADMIN_NAV,
      team_lead: TEAM_LEAD_NAV,
    };

    for (const role of ROLES) {
      const grouped = hrefsOf(navGroupsFor(role));
      for (const item of flat[role]) {
        expect(grouped, `${role} lost ${item.href}`).toContain(item.href);
      }
    }
  });

  /**
   * ⚠ THE FOUR THAT HAD NO MENU ENTRY AT ALL, which is the reason this
   * structure was built. Each was reachable by an admin and in no bar, because
   * the bar was full at eight: `/pending` left REP_ONLY_PATHS so an admin could
   * read what the team owes, and the three reports were reached only from a
   * button inside another screen.
   */
  it("gives an admin the four routes the eight-tab bar could not hold", () => {
    const admin = hrefsOf(navGroupsFor("admin"));
    for (const path of [
      "/pending",
      "/leads/report",
      "/leads/report/targets",
      "/student-leads/report",
    ]) {
      expect(admin, path).toContain(path);
      // Reachable, which is what makes the omission a gap rather than a gate.
      expect(isRepOnlyPath(path), path).toBe(false);
    }
    // ...and none of them became a tab. The flat array is untouched.
    for (const path of ["/pending", "/leads/report", "/student-leads/report"]) {
      expect(ADMIN_NAV.map((i) => i.href), path).not.toContain(path);
    }
  });

  /**
   * SUB-PAGES STAY OFF THE MENU. Each of these is reachable by an admin and
   * each is reached from inside its parent screen, exactly as before — a menu
   * listing every route in the app is a sitemap, not navigation.
   */
  it("keeps the sub-pages and the few-times-a-year tools off every menu", () => {
    for (const role of ROLES) {
      const hrefs = hrefsOf(navGroupsFor(role));
      for (const path of [
        "/leads/manage/targets",
        "/materials/manage",
        "/settings/student-leads",
        "/team/hierarchy",
        "/team/report",
        "/institutes/report",
        "/data",
        "/assign",
        "/missed",
        // The old route for /targets, answered by a redirect in proxy.ts. A
        // menu entry would send every reader through it for no reason.
        "/weekly",
      ]) {
        expect(hrefs, `${role} should not list ${path}`).not.toContain(path);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* The rep's five-item bar, and what moved behind More                 */
/* ------------------------------------------------------------------ */

describe("the rep bottom bar", () => {
  /**
   * ⚠ FIVE, IN THIS ORDER, WITH LOG ACTIVITY IN THE MIDDLE.
   *
   * The order is not cosmetic: `bottom-nav.tsx` draws the item whose href is
   * `/log` as the elevated flame disc, so moving it off centre would leave a
   * raised button sitting under the second or fourth cell. The count is the
   * other half — nine tabs at 390px gave each about 43px, which is a glyph and
   * three ellipsised characters.
   */
  it("is exactly the five named routes, Log Activity in the centre", () => {
    expect(REP_BAR_NAV.map((item) => item.href)).toEqual([
      "/",
      "/institutes",
      "/log",
      "/leads",
      MORE_PATH,
    ]);
    expect(REP_BAR_NAV).toHaveLength(5);
    expect(REP_BAR_NAV[2].href).toBe("/log");
  });

  it("holds nothing a rep would be redirected off", () => {
    for (const item of REP_BAR_NAV) {
      expect(isAdminOnlyPath(item.href), item.href).toBe(false);
      expect(isStaffOnlyPath(item.href), item.href).toBe(false);
    }
  });

  it("marks the centre by href rather than by index", () => {
    // The guard for the assertion above: if the component ever keys the
    // elevated disc off `index === 2`, reordering the array moves the button
    // silently. It reads the href, and this is what says so.
    const bar = read("src/components/layout/bottom-nav.tsx");
    expect(bar).toContain('const CENTRE_HREF = "/log"');
    expect(bar).toContain("item.href === CENTRE_HREF");
  });

  /**
   * MORE LIGHTS UP FOR WHAT IT OPENS. Six rep screens live behind it, so a rep
   * who taps More and then My Targets would otherwise be on a screen with no
   * tab marked at all — the bar would read as "you are nowhere".
   */
  it("lights More for the routes it opens, from the same list the page renders", () => {
    const bar = read("src/components/layout/bottom-nav.tsx");
    expect(bar).toContain("REP_MORE_NAV.some");
    expect(bar).toContain("isActive(pathname, MORE_PATH)");
  });
});

describe("the More page", () => {
  it("holds the routes that left the bar, Student Leads among them", () => {
    /*
     * ⚠ AN EXACT LIST, AND IT IS MEANT TO FAIL WHEN A ROW IS ADDED. A More row
     * is a destination a rep is expected to find, so adding one is a decision
     * somebody writes a sentence about rather than a diff nobody notices — the
     * same reason `lead-parse.test.ts` pins its alias count. `/visit-activity`
     * is the seventh: the institute-wise visit history, which sits beside
     * `/report` because both answer "what have I done" and neither is derivable
     * from the other.
     */
    expect(REP_MORE_NAV.map((item) => item.href)).toEqual([
      "/pending",
      "/targets",
      "/report",
      "/visit-activity",
      "/student-leads",
      "/slabs",
      "/materials",
    ]);
  });

  /**
   * ⚠ NOTHING A REP HAD IS ORPHANED. The bar lost four items and gained More;
   * this is the arithmetic that says the four did not simply vanish — every
   * route in `REP_NAV` is either on the bar or behind More.
   */
  it("leaves no rep route without a way in", () => {
    const reachable = new Set([
      ...REP_BAR_NAV.map((item) => item.href),
      ...REP_MORE_NAV.map((item) => item.href),
    ]);
    for (const item of navItemsFor("rep")) {
      expect([...reachable], item.href).toContain(item.href);
    }
    // And it adds the one route that was in no bar at all: a rep's own
    // activity report, previously reached from Targets and nowhere else.
    expect(REP_MORE_NAV.map((item) => item.href)).toContain("/report");
    expect(REP_NAV.map((item) => item.href)).not.toContain("/report");
  });

  it("offers nothing a rep would be redirected off", () => {
    for (const item of REP_MORE_NAV) {
      expect(isAdminOnlyPath(item.href), item.href).toBe(false);
      expect(isStaffOnlyPath(item.href), item.href).toBe(false);
    }
  });

  /**
   * ⚠ THE LOGOUT IS THE APP BAR'S COMPONENT, NOT A SECOND FORM.
   *
   * A rep still checked in somewhere is refused and sent back to finish the
   * visit; that rule lives in `signOutIfFinished` and is carried by
   * `SignOutButton`. A second trigger posting the same action by hand is
   * exactly how one way out would quietly stop asking — see
   * sign-out-guard.test.ts for the rule itself.
   */
  it("renders the list from REP_MORE_NAV and reuses SignOutButton", () => {
    const page = read("src/app/(app)/more/page.tsx");
    expect(page).toContain("REP_MORE_NAV");
    expect(page).toContain('<SignOutButton appearance="row" />');
    // No second action import, and no form of its own.
    expect(page).not.toContain("signOutIfFinished");
    expect(page).not.toContain("<form");
  });

  it("holds no profile, password or notifications link", () => {
    // The first two are not rep-facing screens at all (a rep's password is
    // changed from the signed-out reset flow); the bell is in the app bar on
    // every screen, so a link here would be a second door to a room in view.
    const page = read("src/app/(app)/more/page.tsx");
    const hrefs = REP_MORE_NAV.map((item) => item.href);
    expect(hrefs).not.toContain("/profile");
    expect(hrefs).not.toContain("/reset-password");
    expect(page).not.toContain("NotificationBell");
  });

  /**
   * ⚠ IN NO PATH LIST, AND THAT IS THE POINT. It holds links and no data: the
   * `(app)` layout's own `getCurrentUser()` is the gate, and every link is
   * gated where it lands. Adding it to a list would gate a menu rather than a
   * screen.
   */
  it("is gated by the app layout alone", () => {
    expect(MORE_PATH).toBe("/more");
    expect(isPublicPath(MORE_PATH)).toBe(false);
    expect(isAuthPath(MORE_PATH)).toBe(false);
    expect(isAdminOnlyPath(MORE_PATH)).toBe(false);
    expect(isStaffOnlyPath(MORE_PATH)).toBe(false);
    expect(isRepOnlyPath(MORE_PATH)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* The shell components                                                */
/* ------------------------------------------------------------------ */

describe("the shell draws the groups it is given", () => {
  it("resolves every icon the menus use", () => {
    /*
     * `NavIconName` is a closed union and `NAV_ICONS` is a `Record` over it, so
     * `tsc` already refuses a missing glyph. This is the other direction: the
     * four names the sidebar added are actually wired, rather than the union
     * having been widened and the map left alone in a way a `Record` of
     * `LucideIcon | undefined` would have allowed.
     */
    const icons = read("src/components/layout/nav-icons.ts");
    const used = new Set(
      [...ROLES.flatMap((role) => NAV_GROUPS[role]), { label: "bar", items: REP_BAR_NAV }]
        .flatMap((group) => group.items)
        .map((item) => item.icon),
    );
    for (const name of used) {
      expect(icons, name).toMatch(new RegExp(`(^|\\s)"?${name}"?:`, "m"));
    }
    // The four that arrived with this redesign, named so the loop's failure is
    // self-explanatory.
    for (const name of ["more", "leads-manage", "leads-targets", "student-leads-report"]) {
      expect([...used], name).toContain(name);
    }
  });

  it("keeps the icon map in one file", () => {
    // It was written out twice — bottom-nav.tsx and desktop-nav.tsx each had a
    // full copy — so the sidebar would have made three, and a glyph changed in
    // one would silently differ from the others at 20px on a phone.
    for (const file of [
      "src/components/layout/bottom-nav.tsx",
      "src/components/layout/desktop-nav.tsx",
      "src/components/layout/sidebar-nav.tsx",
    ]) {
      const source = read(file);
      expect(source, file).toContain("NAV_ICONS");
      expect(source, file).not.toContain("Record<NavIconName, LucideIcon>");
    }
  });

  /**
   * ⚠ THE SIDEBAR MUST NOT PRINT, and it gets that for free from the
   * `@media print` rule in globals.css, which hides `nav[aria-label="Primary"]`
   * by role and label rather than by class. The staff leads report is a print
   * surface (leads-print.test.ts), so a menu column down the left of the paper
   * is a real regression and not a cosmetic one.
   */
  it("labels the grouped nav so the print rules hide it", () => {
    expect(read("src/components/layout/sidebar-nav.tsx")).toContain(
      'aria-label="Primary"',
    );
    expect(read("src/app/globals.css")).toContain('nav[aria-label="Primary"]');
  });

  /**
   * ⚠ AND THE WRAPPER TOO, WHICH IS THE HALF THAT WAS MISSED.
   *
   * Hiding the nav is not hiding the sidebar: the `<aside>` carries the 17rem
   * width and the right-hand border, so with only the rule above a printed
   * page keeps an empty column with a rule down it and the report starts a
   * third of the way across the sheet. Caught in the browser against
   * `Emulation.setEmulatedMedia: print`, which is the only place it shows.
   */
  it("hides the sidebar's wrapper in print, not only its links", () => {
    expect(read("src/components/layout/sidebar-nav.tsx")).toContain(
      "data-app-sidebar",
    );
    expect(read("src/app/globals.css")).toContain("aside[data-app-sidebar]");
  });

  /**
   * ⚠ `<main>` KEEPS THE WIDTH CAP AND THE PADDING, in both shells.
   *
   * The print block resets `main { max-width: none; padding: 0 }` so a printout
   * is not a narrow column up one side of an A4 sheet. Moving the cap onto an
   * inner div — which is the obvious way to fit a sidebar beside it — would
   * leave that rule resetting nothing, and the symptom appears only on paper.
   */
  it("keeps the width cap on main itself, where the print reset can reach it", () => {
    const layout = read("src/app/(app)/layout.tsx");
    const main = layout.slice(layout.indexOf("<main"), layout.indexOf("</main>"));
    expect(main).toContain("max-w-2xl");
    expect(main).toContain("md:max-w-6xl");
    expect(read("src/app/globals.css")).toContain("max-width: none !important");
  });

  it("gives the supervisor shells the sidebar and the rep shell the thumb bar", () => {
    const layout = read("src/app/(app)/layout.tsx");
    // One question, asked once, about SHAPE and not permission.
    expect(layout).toContain('const staff = role !== "rep"');
    expect(layout).toContain("<AppSidebar groups={groups} />");
    expect(layout).toContain("{!staff && <BottomNav items={REP_BAR_NAV} />}");
    // The drawer is the other half of the staff menu, and the top bar carries
    // it rather than the tab row it replaced.
    const bar = read("src/components/layout/top-bar.tsx");
    expect(bar).toContain("<NavDrawer groups={groups}");
    expect(bar).toContain("{!staff && <DesktopNav items={items} />}");
  });
});
