import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { DatabaseIcon, GraduationCapIcon, UsersRoundIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SectionTitle } from "@/components/section-title";
import { LocationsPanel } from "@/components/settings/locations-panel";
import { PurposesPanel } from "@/components/settings/purposes-panel";
import { StatusesPanel } from "@/components/settings/statuses-panel";
import { TeamPanel } from "@/components/settings/team-panel";
import { SignInSecurityPanel } from "@/components/settings/sign-in-security-panel";
import { TargetStatusesPanel } from "@/components/weekly/target-statuses-panel";
import { ErrorState } from "@/components/states";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  listCallStatusRows,
  listPurposeRows,
  listStatusRows,
  listTeamMembers,
} from "@/lib/admin";
import { listAdminFactorStates, viewerHasFactor } from "@/lib/mfa-admin";
import { getLocationTree } from "@/lib/locations";
import { settled } from "@/lib/errors";
import { listCampuses } from "@/lib/campuses";
import { listCallStatusFields, listStatusFields } from "@/lib/status-fields";
import { listTargetStatusRows } from "@/lib/target-statuses";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // Not a hidden menu item: a rep who types the URL is sent back to their own
  // Dashboard, and every action behind this page checks the role again for
  // itself.
  //
  // A redirect rather than notFound(): this page renders dynamically, so the
  // response has already begun streaming by the time notFound() is reached and
  // Next answers 200 with a not-found body. The content was protected either
  // way, but a 200 on a refusal reads like a page that loaded. A redirect
  // gives an unambiguous status, and matches how a signed-out visitor is
  // turned away.
  if (!isAdmin(user)) redirect("/");

  // The photo counts moved to /data with the flush that needed them; querying
  // storage on every Settings load for a number nothing shows would be a
  // request nobody asked for.
  /*
   * Each wrapped, for the reason the Dashboard gives at length: every helper
   * here already degrades on a database error, but `Promise.all` rejects as a
   * whole if any one of them rejects, and this screen carries six independent
   * panels. One unreachable list should empty its own card, not replace the
   * team, the shared lists, the locations and the security panel with an error.
   */
  const [
    purposes,
    statuses,
    callStatuses,
    tree,
    members,
    campuses,
    enrolled,
    statusFields,
    callStatusFields,
    targetStatuses,
  ] = await Promise.all([
    settled(listPurposeRows(), [], "settings:purposes"),
    settled(listStatusRows(), [], "settings:statuses"),
    settled(listCallStatusRows(), [], "settings:call-statuses"),
    settled(getLocationTree(), [], "settings:locations"),
    settled(listTeamMembers(), [], "settings:team"),
    settled(listCampuses(), [], "settings:campuses"),
    settled(viewerHasFactor(), false, "settings:viewer-factor"),
    settled(listStatusFields(), [], "settings:status-fields"),
    settled(listCallStatusFields(), [], "settings:call-status-fields"),
    // The same read the Targets tab makes. `{ ok: false }` is the shape the
    // card already understands, so a failure empties this card and says so
    // rather than pretending the vocabulary is empty.
    settled(listTargetStatusRows(), { ok: false } as const, "settings:target-statuses"),
  ]);

  // Sequenced after `members` because it needs the admin rows. Only admins are
  // listed: a rep cannot enrol, so a reset row for one could only ever read
  // "nothing set up".
  // Wrapped like the six above even though it now guards itself internally —
  // one bare call among six settled ones reads as an oversight, and the next
  // await added inside it would silently stop being covered.
  const adminFactors = await settled(
    listAdminFactorStates(
      members
        .filter((member) => member.role === "admin")
        .map((member) => ({ id: member.id, name: member.name })),
    ),
    [],
    "settings:admin-factors",
  );

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Settings"
        description="The shared lists the whole team uses, the team itself, and the photo store."
      />

      <SectionTitle>Team</SectionTitle>
      <TeamPanel members={members} campuses={campuses} />

      <SectionTitle className="mt-8">Sign-in security</SectionTitle>
      <SignInSecurityPanel
        enrolled={enrolled}
        viewerId={user.id}
        admins={adminFactors}
      />

      {/* Its own section rather than half of "Shared lists": this is the
          vocabulary a rep picks from on the Daily Plan, and the header should
          say what the card is for, not where its table happens to live. */}
      <SectionTitle className="mt-8">Add a Purpose</SectionTitle>
      <PurposesPanel purposes={purposes} campuses={campuses} />

      <SectionTitle className="mt-8">Locations</SectionTitle>
      <LocationsPanel tree={tree} />

      <SectionTitle className="mt-8">Status Management</SectionTitle>
      <StatusesPanel
        scope="visit"
        statuses={statuses}
        fields={statusFields}
        campuses={campuses}
      />

      {/* A SECOND, INDEPENDENT LIST (0070). Both start as copies of each other
          and diverge only when an admin edits one here; keeping them on one
          screen is what makes that divergence deliberate rather than a
          surprise discovered when a rep's picker changes. */}
      <SectionTitle className="mt-8">Call Status Management</SectionTitle>
      <StatusesPanel
        scope="call"
        statuses={callStatuses}
        fields={callStatusFields}
        campuses={campuses}
      />

      {/* THE SAME COMPONENT AS THE TARGETS TAB, deliberately. It reads the same
          table through the same server actions and has no client state of its
          own, so the two placements cannot disagree about the vocabulary; the
          only thing they can disagree about is when each last rendered, which
          is why the actions now revalidate /settings as well as /targets. */}
      <SectionTitle className="mt-8">Target Status</SectionTitle>
      <TargetStatusesPanel
        statuses={targetStatuses.ok ? targetStatuses.statuses : []}
        // Settings is admin-only (the redirect above), so the add form is
        // always the right half of this component here.
        canAdd
        campuses={campuses}
      />
      {!targetStatuses.ok && (
        <ErrorState message="Target statuses could not be loaded." />
      )}

      {/* ITS OWN SCREEN, AND REACHED FROM HERE RATHER THAN FROM THE BAR. An
          admin uploads a Meritto export when one arrives, not daily, so it sits
          at the same distance as /data and Manage materials — see nav.ts's
          argument for keeping the bar to the things reached for every day. The
          rep-facing half is a tab of its own, because calling a lead IS daily
          work. */}
      <SectionTitle className="mt-8">Leads</SectionTitle>
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="text-sm font-medium">Lead uploads and source mapping</p>
            <p className="text-muted-foreground mt-1 max-w-prose text-sm">
              Upload the Meritto export and choose which reps work which source.
              Each upload replaces the whole list, so it lives on its own screen
              rather than at the bottom of this one.
            </p>
          </div>
          <Button asChild variant="outline" className="h-10">
            <Link href="/leads/manage">
              <UsersRoundIcon className="size-4" aria-hidden />
              Open Leads
            </Link>
          </Button>
        </CardContent>
      </Card>

      {/* The Student Lead module's configuration layer (0087, Pass 1).
          ⚠ A CARD HERE AND NOT A TAB, and a different argument from the Leads
          card above: that one is at this distance because an admin uploads a
          Meritto export when one arrives, not daily. This one is at this
          distance because it is three CATALOGUE panels — a programme or a
          status is set up once and edited rarely, which is the same test
          Purposes, Status Management and Locations pass by sitting on this
          page. It gets its own ROUTE rather than three more cards below,
          because this screen already carries nine panels.
          It also costs no nav slot and no ADMIN_ONLY_PATHS entry: /settings is
          already in that list and matches() is prefix-based, so proxy.ts gates
          the whole subtree. See the route's own header. */}
      <SectionTitle className="mt-8">Student leads</SectionTitle>
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="text-sm font-medium">Lead management settings</p>
            <p className="text-muted-foreground mt-1 max-w-prose text-sm">
              The programmes, statuses and sub-statuses the student lead pipeline
              uses, and which campuses each is offered at. Separate from the
              Meritto upload above — these are the lists reps choose from when
              they add a lead themselves.
            </p>
          </div>
          <Button asChild variant="outline" className="h-10">
            <Link href="/settings/student-leads">
              <GraduationCapIcon className="size-4" aria-hidden />
              Open Lead Management
            </Link>
          </Button>
        </CardContent>
      </Card>

      <SectionTitle className="mt-8">Storage</SectionTitle>
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div>
            <p className="text-sm font-medium">Photo storage and backups</p>
            <p className="text-muted-foreground mt-1 max-w-prose text-sm">
              Flushing photos deletes files for everyone and cannot be undone, so
              it lives on its own screen rather than at the bottom of this one.
            </p>
          </div>
          <Button asChild variant="outline" className="h-10">
            <Link href="/data">
              <DatabaseIcon className="size-4" aria-hidden />
              Open Data
            </Link>
          </Button>
        </CardContent>
      </Card>

    </>
  );
}
