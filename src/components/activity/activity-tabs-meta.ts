/**
 * The Activity tab's five cards, as plain data.
 *
 * ⚠ DELIBERATELY NOT IN `activity-tabs.tsx`. That file is a client component,
 * and exporting a value from a `"use client"` module turns it into a client
 * reference in any server component that imports it — `ACTIVITY_TABS.some()`
 * in `app/(app)/activity/page.tsx` then throws "is not a function" during SSR
 * and the whole page falls back to an error placeholder. Data the server has
 * to evaluate lives here, in a module with no directive.
 */
export type ActivityTabKey =
  | "rep"
  | "call"
  | "pipeline"
  | "institute"
  | "field"
  | "studentLeads";

/**
 * The five cards that OWN A PANEL, as opposed to the one that links out.
 *
 * `ActivityTabs` keys its `panels` record on this rather than on
 * `ActivityTabKey`, so adding another link-out card cannot silently require a
 * panel that does not exist — and so TypeScript still forces a panel for
 * every switchable card, which is the exhaustiveness the record was for.
 */
export type ActivityPanelKey = Exclude<ActivityTabKey, "studentLeads">;

export const ACTIVITY_TABS: {
  key: ActivityTabKey;
  label: string;
  description: string;
  /** Present only on a card that navigates to its own route. */
  href?: string;
}[] = [
  { key: "rep", label: "Rep Activity", description: "One row per rep, by activity." },
  { key: "call", label: "Call Activity", description: "One row per rep, by call status." },
  { key: "pipeline", label: "Pipeline by Rep", description: "Where every institute stands now." },
  { key: "institute", label: "Institute-Wise Activity", description: "One row per institute." },
  {
    key: "field",
    label: "Daily Field Activity",
    description: "Date-wise meeting count, first check-in and last check-out per rep.",
  },
  /*
   * The sixth card, and the only one that LINKS OUT rather than swapping a
   * panel in place.
   *
   * ⚠ IT IS HERE RATHER THAN IN A NAV BAR BECAUSE THERE IS NO ROOM. A rep's
   * bar is pinned at nine and an admin's at its eight-tab ceiling
   * (nav.test.ts), and the student lead report is a supervisor's screen read
   * weekly rather than hourly. Hanging it off /activity costs no slot and
   * reaches BOTH audiences at once: an admin and a team lead each have that
   * tab already, and they are exactly the two roles STAFF_PATHS admits to
   * /student-leads/report.
   *
   * ⚠ AND IT IS A LINK, NOT A PANEL, which is the one place this list is not
   * homogeneous. The other five are server-rendered on /activity's own load
   * and toggled by local state; this report has its own seven filters, its
   * own grouping, its own print rules and its own Excel route, all of which
   * live in ITS url. Rendering it as a sixth hidden panel would mean loading
   * a report nobody asked for on every visit to the Activity tab, and would
   * put two independent filter sets on one address.
   */
  {
    key: "studentLeads",
    label: "Student Lead Report",
    description: "Totals, open/closed, interest, admissions and what is owed — per rep, campus, programme or status.",
    href: "/student-leads/report",
  },
];

/**
 * ⚠ STILL "rep", AND DELIBERATELY SO. Adding a card does not change which one
 * opens: every bookmark, every Apply link and every reader's habit points at
 * Rep Activity, and moving the default would silently change what an
 * unparameterised `/activity` shows for everybody.
 */
// Typed as a PANEL key, not any tab key: it is what `?tab=` falls back to,
// and a link-out card could never be the default panel.
export const DEFAULT_ACTIVITY_TAB: ActivityPanelKey = "rep";

/**
 * ⚠ A PANEL KEY, NOT ANY TAB KEY. `?tab=` seeds which PANEL opens, and the
 * link-out card has none — so `tab=studentLeads` must not be accepted here or
 * the page would render with every panel hidden and nothing on screen. It
 * falls through to the default instead, which is the honest answer for a
 * parameter naming a card that is a link.
 */
export function isActivityTabKey(value: string | undefined): value is ActivityPanelKey {
  return ACTIVITY_TABS.some((tab) => tab.key === value && !tab.href);
}
