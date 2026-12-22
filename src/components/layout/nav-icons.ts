import {
  Building2Icon,
  ChartColumnIcon,
  ClipboardCheckIcon,
  ClipboardListIcon,
  ClockIcon,
  DatabaseIcon,
  EllipsisIcon,
  FileChartColumnIcon,
  FileTextIcon,
  GaugeIcon,
  GraduationCapIcon,
  LayersIcon,
  MapPinnedIcon,
  LayoutDashboardIcon,
  PlusIcon,
  SendIcon,
  SettingsIcon,
  TargetIcon,
  UploadIcon,
  UsersIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";
import type { NavIconName } from "@/lib/nav";

/**
 * One glyph per nav icon name, and the only place the two sides are joined.
 *
 * ⚠ IT WAS WRITTEN OUT TWICE, which is why this file exists. `bottom-nav.tsx`
 * and `desktop-nav.tsx` each carried a full copy of this map — identical except
 * for the comments — so the grouped sidebar would have made it three, and a
 * glyph added to one would quietly differ from the other two at 20px on a
 * phone. `NavIconName` is a closed union, so a name with no entry here is a
 * compile error rather than an undefined component.
 *
 * NOT A CLIENT MODULE, deliberately. The nav bars are client components
 * (they read `usePathname()`) and the More page is a server one; a lucide icon
 * is a plain function component with no state, so both sides can render from
 * this same map and neither pays a boundary for it. `nav.ts` itself stays free
 * of any React import for the reason stated at the top of it — an icon
 * *component* cannot cross the server/client boundary, only its name can.
 *
 * Each glyph names what the screen is FOR rather than decorating it, and the
 * three people-shaped screens are deliberately three different glyphs: a lead
 * is a person on a Meritto export (`UsersRoundIcon`), a student lead is someone
 * enquiring about a programme (`GraduationCapIcon`), and the team is a
 * colleague (`UsersIcon`). They are only ever drawn at 20px, so they have to be
 * told apart at 20px.
 */
export const NAV_ICONS: Record<NavIconName, LucideIcon> = {
  dashboard: LayoutDashboardIcon,
  institutes: Building2Icon,
  log: PlusIcon,
  pending: ClockIcon,
  weekly: TargetIcon,
  // The shared library: a document, because that is what every item in it is.
  materials: FileTextIcon,
  slabs: LayersIcon,
  // The activity report: bars, because that is what it shows.
  report: ChartColumnIcon,
  /*
   * The VISIT history, which is the other report on a rep's More list. A pinned
   * map, because the subject is where the rep went and when — where `report` is
   * how much they did. Two reports in one list need two glyphs a thumb can tell
   * apart.
   */
  "visit-activity": MapPinnedIcon,
  // Leads: people, because that is what a lead is — an individual enquirer,
  // not a school. `UsersIcon` is already the Team row, so the rounded variant
  // keeps the two distinguishable at the only size either is drawn at.
  leads: UsersRoundIcon,
  // The leads SUMMARY, which is a different screen from the leads list and
  // deliberately looks like one: counts in a table, not people.
  "leads-report": ClipboardListIcon,
  /*
   * The ADMIN half of leads, and an upload rather than a list — a Meritto
   * export arriving and being mapped onto reps. It must not look like either
   * leads screen above, because the three sit in one group in the sidebar and
   * the only thing an admin wants to find quickly is this one.
   */
  "leads-manage": UploadIcon,
  // Target vs Achievement: a dial, because the screen is one number read
  // against another rather than a list of rows.
  "leads-targets": GaugeIcon,
  /*
   * The rep's OWN student pipeline. A mortarboard, because the row is a
   * STUDENT enquiring about a programme — where `leads` is a person on a
   * Meritto export and `team` is a colleague.
   */
  "student-leads": GraduationCapIcon,
  // Its aggregate. A document with bars on it: the same subject as the row
  // above, read as a report, which is what distinguishes it in the group.
  "student-leads-report": FileChartColumnIcon,
  settings: SettingsIcon,
  // The supervision workspace. A checked clipboard for reading the team's
  // work, a paper plane for handing work out, people for the team, a database
  // for the tools that touch stored data.
  review: ClipboardCheckIcon,
  assign: SendIcon,
  team: UsersIcon,
  data: DatabaseIcon,
  /*
   * The rep bar's fifth item. An ellipsis is the one glyph that means "there
   * is more of this list" rather than naming a destination — which is exactly
   * what `/more` is, and the reason it must not borrow a hamburger: a
   * hamburger promises a drawer, and this opens a page.
   */
  more: EllipsisIcon,
};
