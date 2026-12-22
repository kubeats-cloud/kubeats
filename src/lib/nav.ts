/**
 * Deliberately free of any React import.
 *
 * The server layout decides which items a user gets and hands the result to a
 * client component, so everything in here has to survive serialisation across
 * that boundary. An icon *component* does not — React rejects it with
 * "Functions cannot be passed directly to Client Components". So an item names
 * its icon and the nav components resolve the name on their own side.
 */
import type { Role } from "@/lib/auth";

export type NavIconName =
  | "dashboard"
  | "institutes"
  | "log"
  | "pending"
  | "weekly"
  | "settings"
  | "review"
  | "assign"
  | "team"
  | "data"
  | "materials"
  | "slabs"
  | "report"
  | "leads"
  | "leads-report"
  | "student-leads"
  /*
   * ⚠ THE UNION IS CLOSED, which is what makes a missing glyph a compile
   * error in nav-icons.ts rather than an undefined component at runtime.
   * These four arrived with the grouped sidebar: three routes that had never
   * been in a bar and so had never needed an icon of their own, plus the rep
   * bar's More.
   */
  | "leads-manage"
  | "leads-targets"
  | "student-leads-report"
  | "more"
  /*
   * The rep's own institute-wise VISIT HISTORY, which is a different screen from
   * `report` (their activity totals) and from `student-leads-report` (their
   * enquiry pipeline). All three sit in the same More list, so the glyph has to
   * tell them apart at 20px: bars, a document with bars, and a map pin.
   */
  | "visit-activity";

export interface NavItem {
  href: string;
  label: string;
  icon: NavIconName;
}

/**
 * Two apps, one codebase.
 *
 * A rep's job is fieldwork: plan the day, stand at a gate, log what happened.
 * An admin's job is supervision: read what the team did, allocate the next
 * round, and keep the shared lists straight. Those are different tools, and
 * giving an admin a "Log Visit" tab was giving them a button they should never
 * press — the meeting gate, the photo and the closing report all exist to
 * record a person being somewhere, which an admin at a desk was not.
 *
 * So the navigation is two lists rather than one list with a hidden item.
 */
export const REP_NAV: NavItem[] = [
  { href: "/", label: "Dashboard", icon: "dashboard" },
  { href: "/institutes", label: "Institutes", icon: "institutes" },
  // The institute page still has this panel. The tab exists because a rep
  // should not have to open an institute and hunt for it: they pick the
  // school here and submit the set. It is the seventh item, and the thumb-bar
  // test moved with it. Not a rep-only path — an admin has it too, where the
  // same route renders the approval queue instead of the picker.
  { href: "/slabs", label: "Slabs", icon: "slabs" },
  { href: "/log", label: "Log Visit", icon: "log" },
  { href: "/pending", label: "Pending", icon: "pending" },
  // Label and route agree again. Stage 2 read "This week" here, because the
  // screen had become a read-only account and a tab called "Targets" would have
  // named something the app no longer had. The client's spec put the weekly
  // commitment back, so the tab names the thing a rep goes there to DO — set
  // the eight numbers — rather than the report they get back.
  { href: "/targets", label: "Targets", icon: "weekly" },
  /*
   * The eighth item, and the first one that is not fieldwork.
   *
   * It earns a tab rather than sitting a tap deeper because a lead is a person
   * to CALL, which is a thing a rep does several times a day from wherever they
   * are standing — the same test Slabs passed as the seventh. There is nowhere
   * else it could hang off: Institutes is the registry of schools, and a lead
   * is an individual enquirer with no institute at all.
   *
   * The ADMIN half deliberately did NOT get a tab. Uploading a fresh Meritto
   * export happens when one arrives, not daily, so /leads/manage is reached
   * from Settings — the distance /data and /materials/manage already sit at,
   * for the reason stated on ADMIN_NAV below.
   */
  { href: "/leads", label: "Leads", icon: "leads" },
  /*
   * The ninth item, and the second that is not fieldwork.
   *
   * ⚠ IT IS NOT A SECOND "LEADS" TAB, however much the two labels look alike,
   * and the distinction is the whole of why both exist. `/leads` is the
   * MERITTO SNAPSHOT: an admin uploads an export, it fully replaces the
   * previous one, and a rep reads it. A rep cannot add a row to it, correct
   * one, or record what happened on a call — `leads_select` is a bare
   * `is_admin()` (0078) and there is no rep write path at all.
   * `/student-leads` is the rep's OWN pipeline: they create the rows, they own
   * them, the rows persist and accumulate, and a status change opens or closes
   * a follow-up. Two different tables, two different lifecycles, two different
   * audiences for the word "lead".
   *
   * It earns a tab on the same test Slabs passed as the seventh and Leads as
   * the eighth: adding a student who walked in, and chasing the ones already
   * in the list, is something a rep does several times a day from wherever
   * they are standing. There is nowhere else it could hang off — Institutes is
   * the registry of schools, and a student lead has no institute at all.
   *
   * NINE IS THE CEILING AND THIS IS IT. At 390px a nine-item bar gives each
   * tab about 43px, which is already at the 44px tap-target floor with the
   * label ellipsised to a few characters. A tenth would break the rule rather
   * than stretch it, so the next thing that wants a tab takes something else's
   * place or sits a tap deeper — which is what `/data`, `/report`,
   * `/materials/manage` and `/leads/manage` already do.
   *
   * ⚠ DELIBERATELY NOT IN `REP_ONLY_PATTERNS`. `/leads` is anchored there
   * because an admin reaching it would correctly see nothing and read that as
   * broken. This route is different: Pass 4 adds the staff report on it, and
   * `student_leads_select` already narrows the rows by `supervises()` — so a
   * team lead opening it sees their own reps' leads rather than an empty page,
   * which is the right answer and needs no edge rule to produce.
   */
  { href: "/student-leads", label: "Student Leads", icon: "student-leads" },
  { href: "/materials", label: "Materials", icon: "materials" },
];

/**
 * Six, not seven. `/data` is deliberately not in the bar: it holds the photo
 * flush, which is destructive and used a few times a year, and a bar item is
 * for the things you reach for daily. It is one tap from Settings and from
 * Overview, which is the right distance for a tool that deletes things.
 *
 * `/report` is out of both bars for the same reason, and the nav test enforces
 * the six. It is reached from Targets — the screen about what you are aiming
 * for is the natural place to ask what you actually did — and from the admin
 * Overview. A seventh tab would have cost every other tab width on the phones
 * this app is actually used on.
 */
export const ADMIN_NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: "dashboard" },
  { href: '/targets', label: 'Targets', icon: 'weekly' },
  { href: "/review", label: "Review", icon: "review" },
  // Assign's old slot. /assign itself still works and its records are
  // untouched; only the tab went. /slabs shows an admin the approval queue.
  { href: "/slabs", label: "Slab", icon: "slabs" },
  { href: "/team", label: "Team", icon: "team" },
  { href: "/institutes", label: "Institutes", icon: "institutes" },
  { href: "/settings", label: "Settings", icon: "settings" },
  // The consolidated Activity tab: Rep Activity, Call Activity, Pipeline by
  // Rep and Institute-Wise Activity as switchable cards. Reachable by an admin
  // or a team lead; every query below it is narrowed by RLS (see
  // src/app/(app)/activity/page.tsx).
  { href: "/activity", label: "Activity", icon: "report" },
];

/**
 * A team lead's bar: the admin's, minus Settings and Slabs. Slabs is the
 * admin's approval queue and deciding a set is admin-only (FO037); a team lead
 * still reaches /slabs by URL and gets the rep's per-institute screen.
 *
 * THE MISSING SETTINGS IS THE WHOLE DECISION. Settings holds the
 * status vocabulary, the purposes, the location tree and sign-in security —
 * all of which the WHOLE COMPANY shares. A status one team lead retires
 * disappears for every rep on every campus; a purpose they add becomes a metric
 * for everyone. There is no per-team copy to scope to, so granting it would
 * mean one team lead's edit landing on every other team, which is the opposite
 * of "their team only". /data and /materials/manage are out for the same
 * reason — a backup has no team, and materials are scoped by CAMPUS, which two
 * team leads share.
 *
 * Everything a team lead DOES get is scoped by RLS rather than by this list:
 * Review, Assign (by URL), Team, Institutes, Activity and the Overview all
 * return their own reps' rows because 0042's policies narrow them through
 * `supervises()`.
 *
 * Adding reps to their own team hangs off /team, NOT off Settings — which is
 * what keeps the global panels behind one unchanged gate instead of behind a
 * new per-panel check inside a route a team lead can now enter.
 */
export const TEAM_LEAD_NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: "dashboard" },
  { href: "/review", label: "Review", icon: "review" },
  { href: "/team", label: "Team", icon: "team" },
  { href: "/institutes", label: "Institutes", icon: "institutes" },
  // The same four reports an admin gets, narrowed to this lead's team by RLS.
  { href: "/activity", label: "Activity", icon: "report" },
  /*
   * ⚠ IT POINTS AT `/leads/report`, NOT AT `/leads`, and the difference is the
   * whole of what a team lead may see. `/leads` is the rep's list of actual
   * people with phone numbers and is rep-only at the edge; this is
   * `leads_report()`, which returns counts and has no contact column in its
   * row shape at all. Pointing this at `/leads` would 307 them straight back to
   * "/" — and if it ever did not, it would hand a supervisor the contact detail
   * the client explicitly ruled out.
   *
   * A TAB FOR THEM AND NOT FOR AN ADMIN, which looks backwards and is not. For
   * a team lead this report IS the leads feature — there is no upload screen
   * and no rep list for them, so with no tab they would have no way in at all.
   * An admin reaches it from a button on /leads/manage, which they are on
   * anyway when they care about lead numbers, and ADMIN_NAV is at its
   * eight-tab ceiling.
   */
  { href: "/leads/report", label: "Leads", icon: "leads-report" },
];

/* ------------------------------------------------------------------ */
/* The grouped navigation — presentation only                          */
/* ------------------------------------------------------------------ */

/**
 * A labelled run of nav items, for the sidebar and the rep's More page.
 *
 * ⚠ DERIVED, NOT A REPLACEMENT. The three flat arrays above stay the canonical
 * route list for each role: `navItemsFor()` returns them, `proxy.ts` is keyed
 * off the path lists further down, and `nav.test.ts` pins their lengths and
 * contents. This structure is a SECOND VIEW of the same permission model, laid
 * out for a desk — it changes where a link is drawn and never who may follow
 * it.
 *
 * ⚠ A GROUP MAY NAME A ROUTE THAT IS NOT IN ITS ROLE'S FLAT ARRAY, and that is
 * the whole reason it exists. The flat arrays are capped by what fits in a
 * thumb bar — nine for a rep, eight for an admin — so routes a role can
 * plainly reach ended up with no entry anywhere and were found only from a
 * button inside another screen. A sidebar has room, so `/pending`,
 * `/leads/report` and `/student-leads/report` get a line of their own for an
 * admin without any of them becoming a tab.
 *
 * ⚠ WHAT IT MUST NEVER CONTAIN IS A ROUTE THE ROLE CANNOT REACH. A sidebar
 * entry that 307s to "/" is worse than a missing one: the first looks broken,
 * the second merely looks absent. `nav-groups.test.ts` walks every item of
 * every group against `isAdminOnlyPath` / `isStaffOnlyPath` / `isRepOnlyPath`
 * for exactly this, which is the same assertion `navItemsFor` already carries
 * for the flat arrays.
 *
 * Sub-pages stay off it deliberately — `/leads/manage/targets`, `/data`,
 * `/assign`, `/materials/manage`, Settings own Lead Management panel,
 * `/team/hierarchy`, `/missed` and the per-report routes under `/activity` are
 * all reached from inside their parent screen, exactly as before. A menu
 * listing every route in the app is a sitemap, not navigation.
 *
 * (That panel is named rather than written as a path on purpose:
 * `lead-status-campuses-schema.test.ts` asserts this file does not mention its
 * route at all, because it needs no entry in any list — `/settings` is already
 * in ADMIN_ONLY_PATHS and `matches()` is prefix-based.)
 */
export interface NavGroup {
  label: string;
  items: NavItem[];
}

/**
 * The four rep routes that earn a place under a thumb.
 *
 * Home and Institutes because they are where a day starts and where the
 * schools are; Log Activity because it is the one thing the app exists to do;
 * Leads because a lead is a person to CALL, several times a day, from wherever
 * the rep is standing. Everything else a rep has is one tap deeper under More,
 * which is `REP_MORE_NAV` below.
 */
const REP_FIELDWORK: NavItem[] = [
  { href: "/", label: "Home", icon: "dashboard" },
  { href: "/institutes", label: "Institutes", icon: "institutes" },
  { href: "/log", label: "Log Activity", icon: "log" },
  { href: "/leads", label: "Leads", icon: "leads" },
];

/**
 * What More holds, and why it is a list rather than five more tabs.
 *
 * `REP_NAV` is nine items because nine is what a 390px bar can draw at the
 * 44px tap-target floor — and the comment on it says plainly that a tenth
 * would break the rule rather than stretch it. The bar is five now, so the
 * other five rep routes plus `/report` sit here, and the Visit Activity Report
 * joined them: all seven are screens a rep opens a few times a week rather than
 * a few times an hour.
 *
 * ⚠ `/report` IS THE ONE ROUTE HERE THAT WAS IN NO BAR AT ALL. It was reached
 * from Targets and from the admin Overview and nowhere else, which is exactly
 * the orphaning this structure exists to fix. It is a rep's OWN activity;
 * `/report` redirects an admin to `/team/report`, which is why it appears for
 * this role and no other.
 */
export const REP_MORE_NAV: NavItem[] = [
  { href: "/pending", label: "Pending Follow-ups", icon: "pending" },
  { href: "/targets", label: "My Targets", icon: "weekly" },
  { href: "/report", label: "Activity Report", icon: "report" },
  /*
   * ⚠ A SEVENTH ROW, AND IT IS BESIDE `/report` DELIBERATELY. The two are both
   * "what have I done" screens and a reader looking for one will scan for the
   * other, so they sit together — but they answer different questions:
   * `/report` counts a rep's activity over a period against their targets, and
   * this is the institute-wise VISIT HISTORY, one row per institute, defaulting
   * to all time. Neither is derivable from the other.
   *
   * ⚠ IT IS IN NO PATH LIST, like every other row here. The `(app)` layout's
   * `getCurrentUser()` is the session gate and migration 0106's `is_rep()` guard
   * is the role gate, so `nav-groups.test.ts`'s "offers nothing a rep would be
   * redirected off" still holds — which it would not if this were added to
   * `REP_ONLY_PATHS`, because `isRepOnlyPath` is not what that test asserts.
   */
  {
    href: "/visit-activity",
    label: "Visit Activity Report",
    icon: "visit-activity",
  },
  { href: "/student-leads", label: "Student Leads", icon: "student-leads" },
  { href: "/slabs", label: "Slabs", icon: "slabs" },
  { href: "/materials", label: "Materials Library", icon: "materials" },
];

/**
 * Where More lives.
 *
 * ⚠ IN NO PATH LIST, DELIBERATELY. It is inside the `(app)` group, so the
 * layout's own `getCurrentUser()` is what gates it — the same gate every other
 * signed-in screen has. It is not public, not an auth path, and not
 * role-gated: it holds nothing but links, and every one of those links is
 * gated where it lands. Adding it to a list would gate a menu rather than a
 * screen, which would be the first place in this file where a permission
 * answered a question about layout.
 */
export const MORE_PATH = "/more";

/**
 * The rep's bottom bar: exactly five, with Log Activity in the middle.
 *
 * FIVE, AND FIVE IS THE SHAPE RATHER THAN A CEILING. Nine tabs at 390px gave
 * each about 43px with the label ellipsised to a few characters — legal by the
 * letter of the 44px rule and unreadable in practice. Five gives each about
 * 78px, a full word, and room for the centre item to be drawn as the elevated
 * action it is: Log Activity is the one control the whole app is built around,
 * so it is the one that does not look like a tab.
 *
 * More is a ROUTE and not a drawer for a reason: a rep mid-visit on a weak
 * connection gets a page that works, with a back button, rather than a sheet
 * whose state is lost by the first navigation.
 */
export const REP_BAR_NAV: NavItem[] = [
  ...REP_FIELDWORK,
  { href: MORE_PATH, label: "More", icon: "more" },
];

/**
 * The sidebar, per role.
 *
 * The four group names are the client's: WORKSPACE is what you read, OUTREACH
 * is the field pipeline, ADMISSIONS is the leads funnel, MANAGEMENT is the
 * shared lists and the people. A rep gets the same structure under two names
 * because their menu is a page rather than a sidebar, and the two halves are
 * exactly the bar and the More list.
 *
 * ⚠ A TEAM LEAD'S GROUPS ARE NOT THE ADMIN'S WITH ROWS GREYED OUT. Settings,
 * Slabs and Manage Leads are ABSENT, because `isAdminOnlyPath` turns a team
 * lead away from Settings and `/leads/manage`, and deciding a slab set is
 * admin-only (FO037). That is the same argument `TEAM_LEAD_NAV` above makes at
 * length, applied to a wider list.
 *
 * ⚠ AND IT IS NOT A SECOND PERMISSION MODEL. The sidebar asks the same three
 * matchers `proxy.ts` asks, via the test; nothing here grants anything.
 */
export const NAV_GROUPS: Record<Role, NavGroup[]> = {
  /*
   * The rep's two groups. Fieldwork is the bottom bar minus More; My workspace
   * is what More opens. Written as groups anyway so `/more` renders from the
   * same structure the sidebar does rather than from a list of its own.
   */
  rep: [
    { label: "Fieldwork", items: REP_FIELDWORK },
    { label: "My workspace", items: REP_MORE_NAV },
  ],

  admin: [
    {
      label: "Workspace",
      items: [
        { href: "/", label: "Overview", icon: "dashboard" },
        { href: "/review", label: "Review", icon: "review" },
        { href: "/activity", label: "Activity & Reports", icon: "report" },
      ],
    },
    {
      label: "Outreach",
      items: [
        { href: "/institutes", label: "Institutes", icon: "institutes" },
        { href: "/targets", label: "Targets", icon: "weekly" },
        /*
         * ⚠ THE ROUTE THIS STRUCTURE WAS MOST NEEDED FOR. `/pending` left
         * `REP_ONLY_PATHS` so an admin could read what the team still owes —
         * both of its pages were written for them — but it never got a tab,
         * because the bar was full. It was reachable only from the Overview's
         * "Go to" list, which is a long way from "every institute still
         * waiting on a follow-up". It gets a line here and stays off the bar.
         */
        { href: "/pending", label: "Follow-ups", icon: "pending" },
      ],
    },
    {
      label: "Admissions",
      items: [
        { href: "/leads/manage", label: "Manage Leads", icon: "leads-manage" },
        {
          href: "/leads/report/targets",
          label: "Target vs Achievement",
          icon: "leads-targets",
        },
        { href: "/leads/report", label: "Leads Report", icon: "leads-report" },
        {
          href: "/student-leads/report",
          label: "Student Lead Report",
          icon: "student-leads-report",
        },
      ],
    },
    {
      label: "Management",
      items: [
        { href: "/team", label: "Team", icon: "team" },
        { href: "/slabs", label: "Slabs", icon: "slabs" },
        { href: "/materials", label: "Materials Library", icon: "materials" },
        { href: "/settings", label: "Settings", icon: "settings" },
      ],
    },
  ],

  team_lead: [
    {
      label: "Workspace",
      items: [
        { href: "/", label: "Overview", icon: "dashboard" },
        { href: "/review", label: "Review", icon: "review" },
        { href: "/activity", label: "Activity", icon: "report" },
      ],
    },
    {
      label: "Outreach",
      items: [
        { href: "/institutes", label: "Institutes", icon: "institutes" },
        { href: "/targets", label: "Targets", icon: "weekly" },
        { href: "/pending", label: "Follow-ups", icon: "pending" },
      ],
    },
    {
      label: "Admissions",
      items: [
        /*
         * ⚠ `/leads/report`, NEVER `/leads` — the same point TEAM_LEAD_NAV
         * makes. The bare route is anchored in REP_ONLY_PATTERNS, so a team
         * lead following it would be sent straight back to "/"; and if they
         * were not, it would hand a supervisor the contact detail the client
         * ruled out. There is no Manage Leads row either: `/leads/manage` is
         * admin-only.
         */
        { href: "/leads/report", label: "Leads Report", icon: "leads-report" },
        {
          href: "/leads/report/targets",
          label: "Target vs Achievement",
          icon: "leads-targets",
        },
        {
          href: "/student-leads/report",
          label: "Student Lead Report",
          icon: "student-leads-report",
        },
      ],
    },
    {
      label: "Management",
      items: [
        { href: "/team", label: "Team", icon: "team" },
        { href: "/materials", label: "Materials Library", icon: "materials" },
      ],
    },
  ],
};

/**
 * The grouped view, from the role to BEHAVE as.
 *
 * Same contract and same exhaustive switch as `navItemsFor()` above: a fourth
 * role fails to compile here rather than falling through to a rep's menu. Pass
 * `effectiveRole(user)`, so a profile that could not be read degrades to the
 * rep's two groups rather than revealing a workspace.
 */
export function navGroupsFor(role: Role): NavGroup[] {
  return NAV_GROUPS[role];
}

/**
 * Reachable without a session. Everything else redirects to /login.
 *
 * It lives here rather than in proxy.ts for the reason the two lists below
 * already do: this file is the single place every route-visibility question is
 * answered, so a screen cannot be public in one place and gated in another.
 *
 * `/forgot-password` and `/reset-password` (IQ6) join this list and
 * deliberately NOT `AUTH_PATHS` below. The request form has no reason to bounce
 * someone who happens to be signed in, and the reset page actively CANNOT be an
 * auth path: the emailed link hands the browser a real (recovery) session the
 * moment it lands, so if this were an auth path the proxy would bounce that
 * same request to "/" before the new-password form ever rendered.
 */
export const PUBLIC_PATHS = ["/login", "/privacy", "/forgot-password", "/reset-password"] as const;

/**
 * The subset of PUBLIC_PATHS a SIGNED-IN user is bounced off.
 *
 * These were one list until /privacy arrived, and splitting them is the whole
 * point. A privacy notice has to be readable by a stranger who has not signed
 * in AND by a rep who wants to know what is recorded about them; bouncing the
 * second to the dashboard answers a fair question with a shrug. /login is the
 * only path where "you are already in" is a reason to send someone away.
 *
 * So: every AUTH_PATH must be a PUBLIC_PATH, but not the reverse. The nav test
 * asserts that containment, because an AUTH_PATH that is not public would be a
 * path nobody could reach in either state.
 */
export const AUTH_PATHS = ["/login"] as const;

/**
 * The second-factor code screen, and the reason it is not at /login/verify.
 *
 * `matches()` below is PREFIX-based — `pathname.startsWith(`${path}/`)` — so
 * "/login/verify" would be an AUTH_PATH, and the proxy bounces signed-in users
 * off those. An admin who had just given their password would be redirected to
 * "/", the MFA gate would redirect them back to the code screen, and the auth
 * rule would bounce them again: a loop, out of two rules that are each correct
 * on their own. Same shape as the robots.txt matcher trap documented in
 * proxy.ts's matcher.
 *
 * Top-level, therefore. It is NOT public — a signed-out visitor is sent to
 * /login like anywhere else — and NOT an auth path, because being signed in is
 * the whole precondition for being here. `nav.test.ts` pins all three.
 */
export const MFA_VERIFY_PATH = "/verify";

/**
 * The routes a rep may reach and an admin may not.
 *
 * Hiding a tab is a convenience, never a boundary — `proxy.ts` turns an admin
 * away from these with a real redirect, and each page checks again on the
 * server. This list is the single place all three read from.
 *
 * `/pending` WAS HERE AND IS NOT ANY MORE, and the reason is worth keeping.
 * Both pending screens were written for an admin from the start: the index
 * renders "Every institute across the team still waiting on a follow-up" with
 * `readOnly`, which is the only branch that offers stage 5b's "Assign this
 * follow-up", and `/pending/[id]` ends its ownership check with
 * `if (!mine && !isAdmin(user)) notFound()`. This list was the one thing
 * standing between an admin and code already written to serve them — so the
 * whole feature redirected to `/` and could never be used, and the institute
 * page's "Open the full report" link was dead for the only role that sees it.
 *
 * `/log` stays, and for the reason the block above gives: logging a visit
 * records a person being somewhere, which an admin at a desk was not. Reading
 * what is still owed across the team is supervision, which is their job.
 *
 * Being reachable is not the same as being in the bar. `/pending` is NOT in
 * `ADMIN_NAV` — it is reached from the Overview's "Go to" list, the same
 * distance as `/report` and `/data`, and for the same reason: six tabs.
 */
/*
 * `/leads/print` IS A PREFIX ENTRY AND `/leads` IS NOT — see REP_ONLY_PATTERNS
 * below for why the bare route needs an anchored regex instead.
 *
 * The printout is the rep's own leads laid out for paper, read through
 * `my_leads()` like the list. Staff are turned away for the same reason they
 * are turned away from `/leads`: an admin has no mapping, so the page would
 * correctly print nothing, and "arrives and gets an empty sheet" reads as
 * broken rather than as the wrong screen. It is safe as a plain prefix because
 * nothing under it is anybody else's.
 */
export const REP_ONLY_PATHS = ["/log", "/leads/print"] as const;

/**
 * Rep-only routes whose subtree is NOT also rep-only.
 *
 * ⚠ A THIRD USE OF THE PATTERN MECHANISM, AND THE FIRST ONE WHERE A PREFIX
 * REACHES TOO FAR RATHER THAN NOT FAR ENOUGH. The two pattern arrays below
 * exist because `matches()` cannot express "this leaf of a shared subtree is
 * gated"; this one exists for the mirror image — `/leads` is a rep's screen and
 * `/leads/manage` is an admin's, and `matches()` is prefix-based with a `/`
 * boundary, so a plain `"/leads"` entry in the list above would make
 * `isRepOnlyPath("/leads/manage")` TRUE.
 *
 * THAT WOULD HAVE BEEN A SILENT, TOTAL FAILURE, and it is worth seeing why
 * rather than taking it on trust. `proxy.ts` computes its three booleans
 * independently and then applies all three rules in order, the last being
 * `if (wantsRepArea && staff) return redirectTo("/")`. So for an admin asking
 * for `/leads/manage`: `wantsAdminArea` true (it is in ADMIN_ONLY_PATHS),
 * `wantsRepArea` ALSO true via the prefix — and the third rule fires. The admin
 * screen would 307 to "/" for the only role allowed to use it, with nothing on
 * screen to explain it. The same trap `/login/verify` is documented as above,
 * and the same one `isActive()` hit with `/log-call`.
 *
 * Anchored EXACTLY, with `$` rather than the `(?:/|$)` the other two patterns
 * use. That is not inconsistency: those gate a subtree, this gates one leaf and
 * must not reach its children. `/leads` is rep-only; everything under it is
 * decided on its own merits, which today means `/leads/manage` is admin-only.
 */
const REP_ONLY_PATTERNS: readonly RegExp[] = [/^\/leads$/];

/**
 * The supervision workspace: reachable by an admin OR a team lead, never a rep.
 *
 * SPLIT OUT OF `ADMIN_ONLY_PATHS` (H1), and the line between the two lists is
 * not seniority — it is whether the thing on the other side HAS A TEAM
 * DIMENSION. Everything here returns rows, and rows belong to somebody, so RLS
 * can narrow them to one team. Everything in `ADMIN_ONLY_PATHS` below manages
 * something the whole company shares, which cannot be narrowed to a team at
 * all.
 *
 * Nobody is a team lead yet, so this list behaves exactly as it did while it
 * was part of ADMIN_ONLY_PATHS: a rep is turned away, an admin is let through.
 */
export const STAFF_PATHS = [
  "/review",
  "/assign",
  "/team",
  "/activity",
  /*
   * The leads summary — counts per rep per source, and the one leads surface a
   * team lead may reach.
   *
   * ⚠ IT SITS INSIDE A SUBTREE WHOSE OTHER THREE LEAVES HAVE THREE DIFFERENT
   * AUDIENCES, which makes `/leads` the most finely split route in the app:
   *
   *   /leads          rep only      the list, with contact detail
   *   /leads/print    rep only      the same rows, for paper
   *   /leads/report   staff         counts only, no contact column exists
   *   /leads/manage   admin only    the upload and the mapping
   *
   * All four work only because `/leads` itself is matched by an ANCHORED regex
   * in REP_ONLY_PATTERNS rather than by a prefix — a prefix would make every
   * one of the other three rep-only too, and `proxy.ts` would then bounce staff
   * off their own screens. Read that comment before adding a fifth.
   *
   * It belongs in STAFF_PATHS rather than ADMIN_ONLY_PATHS because it is a
   * report ABOUT ROWS, and rows have owners, so it narrows to a team the moment
   * `supervises()` does — the same test `/institutes/report` is placed by.
   */
  "/leads/report",
  /*
   * The student lead report (0090).
   *
   * ⚠ ITS PARENT `/student-leads` IS DELIBERATELY NOT GATED AT ALL, which
   * makes this the mirror image of the `/leads` subtree above and is worth
   * seeing clearly. There, the LIST is rep-only and the report is staff — two
   * audiences, so the bare route needed an anchored regex to stop its gate
   * swallowing the leaves. Here the list is open to everybody and only this
   * LEAF is narrowed: a rep has their own pipeline at `/student-leads`, a team
   * lead sees their reps' rows there through `supervises()`, and this is the
   * aggregate neither a rep needs nor should have.
   *
   * ⚠ A PREFIX ENTRY IS SAFE BECAUSE `/student-leads` IS NOT IN ANY LIST.
   * `matches()` is prefix-based with a `/` boundary, so this entry catches
   * `/student-leads/report` and anything under it and NOTHING ELSE —
   * `/student-leads`, `/new`, `/import` and `/<id>` are all shorter or
   * divergent paths and are untouched. Had the bare route been rep-only, this
   * is exactly where the `/leads/manage` trap would have bitten.
   *
   * STAFF_PATHS rather than ADMIN_ONLY_PATHS by the same test as every other
   * entry here: it is a report ABOUT ROWS, rows have owners, and
   * `student_lead_report()`'s `supervises(sl.rep_id)` narrows it to one team
   * the moment there is one.
   */
  "/student-leads/report",
] as const;

/**
 * The mirror: routes only an ADMIN may reach — not a rep, and not a team lead.
 *
 * Three entries, each managing something with no team dimension. See
 * TEAM_LEAD_NAV above for the argument; it is the same one, and it is the
 * decision this whole feature turns on.
 */
export const ADMIN_ONLY_PATHS = [
  "/data",
  "/settings",
  // Only the management half. /materials itself is shared — an admin browses
  // the same library a rep does, and reaches this from a link on it.
  "/materials/manage",
  /*
   * Same shape, sharper split. `/materials` is SHARED — an admin reads the same
   * library a rep does — whereas `/leads` is a rep's own screen and this is the
   * admin's, so the two halves of this subtree have no reader in common at all.
   *
   * ⚠ IT TAKES BOTH THIS ENTRY AND `REP_ONLY_PATTERNS` ABOVE to make that work.
   * This one keeps a rep and a team lead out of the upload; the anchored
   * `/^\/leads$/` there is what stops `/leads`'s rep-only gate swallowing this
   * route and turning the admin away from their own screen. Read that comment
   * before touching either.
   */
  "/leads/manage",
] as const;

/**
 * Admin-only routes whose admin-ness sits AFTER a dynamic segment.
 *
 * A SECOND MECHANISM, AND ONLY BECAUSE A PREFIX CANNOT REACH. Every entry in
 * the two lists above gates a whole subtree from its first segment, which is
 * what `matches()` is for. A route whose admin-ness sits past a dynamic segment
 * is not that shape: the registry itself is SHARED — a rep browses their own
 * institutes and opens their detail pages — and no prefix of a shared route can
 * express "and one leaf is not".
 *
 * Kept deliberately small, and in this file rather than in the page, because
 * this module is still the single place every route-visibility question is
 * answered: `proxy.ts` reads `isAdminOnlyPath()` and nothing else, so anything
 * that does not appear here is not gated at the edge at all.
 *
 * Anchored at both ends. A pattern that matched loosely would be the prefix
 * trap the tests already guard for the lists — `/institutes/x/reporting` is not
 * `/institutes/report` — so the tail is `(?:/|$)`, which allows a child and
 * refuses a route that merely starts with the same letters.
 *
 * ⚠ `/institutes/<id>/edit` USED TO BE HERE AND HAD TO COME OUT (B1).
 *
 * A rep may now correct an institute they own, once (migration 0036). This list
 * is static regexes matched before any database read, so it cannot express
 * "admin, OR the owner who still has an edit left" — the allowance lives in a
 * column, and the edge has no session-scoped row to consult. Keeping the entry
 * would have meant the feature could not exist; removing it is the honest cost.
 *
 * WHAT THAT COSTS, STATED PLAINLY: the editor drops from three gates to two.
 * It keeps the page's own server-side check and `updateInstitute()`'s, with RLS
 * (`institutes_update`, owner-scoped on both halves since 0028) and FO030
 * underneath — four checks in all, one fewer at the EDGE. The page comment says
 * the same thing from its side, and `nav.test.ts` pins the list at one entry so
 * this cannot be re-added by habit without somebody reading this paragraph.
 */
const ADMIN_ONLY_PATTERNS: readonly RegExp[] = [
  /*
   * EMPTY, AND DELIBERATELY KEPT. Its one entry — /institutes/report — moved to
   * STAFF_PATTERNS below in H1, because a report about rows narrows to a team
   * the moment RLS does, and a team lead is exactly who reads it.
   *
   * The mechanism stays because the NEXT route whose admin-ness sits past a
   * dynamic segment will need it, and rebuilding it from the paragraph above
   * would mean rediscovering the anchoring rules. nav.test.ts pins the length
   * at 0 so an entry cannot be added back without a reader passing through
   * here.
   */
];

/**
 * Supervision routes whose staff-ness sits AFTER a dynamic segment.
 *
 * Same second mechanism, same reason a prefix cannot reach: the registry is
 * SHARED — a rep browses their own institutes and opens their detail pages —
 * and no prefix of a shared route can express "and one leaf is not".
 */
const STAFF_PATTERNS: readonly RegExp[] = [
  /*
   * The pipeline report. Same shape as the editor above and here for the same
   * reason: the registry is shared, and only this leaf is a supervisor's.
   *
   * It must come BEFORE nothing and AFTER nothing — order is irrelevant, the
   * patterns are tested with `.some()`. What matters is that `/institutes` and
   * `/institutes/<id>` stay OUT of it, which the anchored `^` guarantees and
   * nav.test.ts pins.
   *
   * Next resolves a static segment ahead of a dynamic one, so /institutes/report
   * reaches this page rather than the detail page with an id of "report".
   */
  /^\/institutes\/report(?:\/|$)/,
];

function matches(pathname: string, paths: readonly string[]): boolean {
  return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export function isRepOnlyPath(pathname: string): boolean {
  return (
    matches(pathname, REP_ONLY_PATHS) ||
    REP_ONLY_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

export function isAdminOnlyPath(pathname: string): boolean {
  return (
    matches(pathname, ADMIN_ONLY_PATHS) ||
    ADMIN_ONLY_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

/**
 * A supervision route — an admin or a team lead, never a rep.
 *
 * `/institutes/report` is HERE rather than in ADMIN_ONLY_PATTERNS, which is the
 * one entry that moved. The pipeline report is a report ABOUT ROWS, and rows
 * have owners, so it narrows to a team the moment RLS does. The registry it
 * sits inside stays shared, which is why it is still a pattern rather than a
 * prefix — `/institutes` and `/institutes/<id>` must stay out of it, which the
 * anchored `^` guarantees and nav.test.ts pins.
 */
export function isStaffOnlyPath(pathname: string): boolean {
  return (
    matches(pathname, STAFF_PATHS) ||
    STAFF_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

export function isPublicPath(pathname: string): boolean {
  return matches(pathname, PUBLIC_PATHS);
}

export function isAuthPath(pathname: string): boolean {
  return matches(pathname, AUTH_PATHS);
}

/**
 * Which bar, from the role to BEHAVE as.
 *
 * TAKES A ROLE, NOT A BOOLEAN (H1). It was `navItemsFor(showAdmin: boolean)`,
 * which could not express a third answer — a team lead would have been handed
 * REP_NAV, including the "Log Visit" tab they are now turned away from, so the
 * bar would have advertised a screen that redirects.
 *
 * Pass `effectiveRole(user)` from auth.ts, which is where the degradation rule
 * lives: a profile that could not be read behaves as `rep`, so a failed lookup
 * still degrades to rep navigation rather than revealing a workspace. That is
 * unchanged from the boolean version, where `isAdmin()` required a loaded row
 * for the same reason.
 *
 * The exhaustive switch is deliberate: a fourth role would fail to compile here
 * rather than silently falling through to a rep's bar.
 */
export function navItemsFor(role: Role): NavItem[] {
  switch (role) {
    case "admin":
      return ADMIN_NAV;
    case "team_lead":
      return TEAM_LEAD_NAV;
    case "rep":
      return REP_NAV;
  }
}

/**
 * Dashboard only matches exactly; every other tab matches its subtree.
 *
 * ⚠ A SUBTREE NEEDS A `/` BOUNDARY, not a bare prefix — the same fix
 * `matches()` above already has and this lacked. `/log-call/<id>` starts
 * with the string `/log` with no separator in between, so a bare
 * `pathname.startsWith(href)` lit "Log Visit" for a screen that is not it —
 * the log-call page has no check-in, no photo and is not part of that tab.
 */
export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
