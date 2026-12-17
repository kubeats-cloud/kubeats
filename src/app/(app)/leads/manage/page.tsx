import Link from "next/link";
import { ArrowLeftIcon, ChartColumnIcon, TargetIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState } from "@/components/states";
import { LeadsUploadForm } from "@/components/leads/leads-upload-form";
import { SourceMappingPanel } from "@/components/leads/source-mapping-panel";
import { requireAdmin } from "@/lib/admin";
import { getLeadsAdminModel } from "@/lib/leads";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Manage leads" };

/**
 * Uploading the Meritto export, and deciding who sees what.
 *
 * ⚠ ADMIN-ONLY THREE TIMES OVER, the same arrangement `/materials/manage`
 * records: `proxy.ts` turns a rep or a team lead away from `/leads/manage`
 * (it is in `ADMIN_ONLY_PATHS`), `requireAdmin()` refuses here, and every
 * policy and both RPCs behind the actions are keyed on `is_admin()` in
 * migration 0078.
 *
 * ITS OWN ROUTE RATHER THAN A BRANCH INSIDE `/leads`, for the reason the
 * materials split gives: the upload form carries an .xlsx parser, and a rep's
 * leads list must not load it. The parser is the heaviest thing in this
 * feature, so the one screen that needs it is the only one that pays for it.
 *
 * NOT IN THE ADMIN NAV. It is reached from Settings, which is where the other
 * few-times-a-year admin tools live — `nav.ts` makes the argument at length for
 * `/data` and `/materials/manage`, and this is the same shape: an admin uploads
 * a fresh export when one arrives, not daily, and the bar is eight tabs
 * already.
 */
export default async function ManageLeadsPage() {
  const gate = await requireAdmin();
  if (!gate.ok) {
    return (
      <>
        <PageHeader eyebrow="Admin" title="Manage leads" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const result = await getLeadsAdminModel();

  if (!result.ok) {
    return (
      <>
        <PageHeader eyebrow="Admin" title="Manage leads" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const { snapshot, sources, reps, headerOverrides } = result.model;

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Manage leads"
        description="Upload the Meritto export and decide which reps work which source. Each upload replaces the whole list; the mapping is kept."
        action={
          <div className="flex flex-wrap gap-2">
            {/*
              HOW AN ADMIN REACHES THE REPORT. There is no admin nav item for
              it: ADMIN_NAV is at its eight-tab ceiling (nav.ts), and a report
              read occasionally does not displace a daily tab. A team lead gets
              it as a tab instead, because for them it is the whole feature —
              they have no upload screen to hang it off.
            */}
            <Button asChild variant="outline" className="h-10">
              <Link href="/leads/report">
                <ChartColumnIcon className="size-4" aria-hidden />
                View report
              </Link>
            </Button>
            {/*
              HOW AN ADMIN REACHES MANAGE TARGETS, and for the same reason as
              the report button above: there is no nav item for it. The annual
              programme targets are set when the client sends that year's sheet,
              which is not a daily errand, so the screen sits one tap deeper
              rather than taking a slot in a bar that is already full. It is a
              CHILD of this route (`/leads/manage/targets`), which is also how
              it inherits `proxy.ts`'s admin gate without a new entry in
              `ADMIN_ONLY_PATHS` — `matches()` is prefix-based.
            */}
            <Button asChild variant="outline" className="h-10">
              <Link href="/leads/manage/targets">
                <TargetIcon className="size-4" aria-hidden />
                Set targets
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-10">
              <Link href="/settings">
                <ArrowLeftIcon className="size-4" aria-hidden />
                Settings
              </Link>
            </Button>
          </div>
        }
      />

      {/*
        The current snapshot, stated before either tab. It is the one fact that
        makes both halves legible — "replace" means replacing THIS, and a
        source's lead count only means something against this total — so it
        sits above the tabs rather than inside the upload one.
      */}
      <Card className="mb-6">
        <CardContent className="flex flex-wrap items-baseline gap-x-8 gap-y-2 pt-6">
          <div>
            <p className="text-2xl font-semibold tabular-nums">
              {snapshot.total.toLocaleString("en-IN")}
            </p>
            <p className="text-muted-foreground text-xs">
              {snapshot.total === 1 ? "lead" : "leads"} in the current list
            </p>
          </div>
          <div>
            <p className="text-2xl font-semibold tabular-nums">
              {snapshot.unassigned.toLocaleString("en-IN")}
            </p>
            <p className="text-muted-foreground text-xs">
              unassigned (no source &mdash; admin-only)
            </p>
          </div>
          <div>
            <p className="text-2xl font-semibold tabular-nums">
              {sources.length}
            </p>
            <p className="text-muted-foreground text-xs">
              {sources.length === 1 ? "source" : "sources"} known
            </p>
          </div>
          <p className="text-muted-foreground text-xs">
            {snapshot.uploadedAt
              ? `Uploaded ${formatDateTime(snapshot.uploadedAt)}`
              : "Nothing uploaded yet."}
          </p>
        </CardContent>
      </Card>

      {/*
        Radix tabs with SERVER-RENDERED children. Both panels' data came from
        the one read above, so switching tabs fetches nothing and navigates
        nowhere — the same reasoning `/activity` gives for fetching all four of
        its reports up front.
      */}
      <Tabs defaultValue="upload">
        <TabsList>
          <TabsTrigger value="upload">Upload</TabsTrigger>
          <TabsTrigger value="sources">
            Sources &amp; mapping
          </TabsTrigger>
        </TabsList>

        <TabsContent value="upload" className="mt-4">
          <SectionTitle>Upload a Meritto export</SectionTitle>
          {/*
            ⚠ NO MASK LIST IS HANDED DOWN, AND THAT IS THE RULE RATHER THAN A
            TIDY-UP. The form used to be told which sources the LIVE snapshot
            had masked and mounted those ticks, so masking survived from one
            upload to the next and an admin who ticked nothing still hid
            contact detail. Masking is per upload: the form starts with nothing
            ticked and sends only what is ticked on this screen, this time.

            `source.masked` is still read below — the Sources tab's badge says
            what the CURRENT snapshot ended up with, which is a reading of the
            live data and not an input to the next write.
          */}
          {/*
            ⚠ THE REMEMBERED COLUMN MAPPING IS HANDED DOWN, AND THAT IS NOT THE
            SAME CALL AS THE MASK LIST ABOVE. Masking was removed as a prop
            because it is a decision about THIS upload and seeding it from stored
            state made it sticky — an admin who ticked nothing still hid four
            hundred phone numbers. A header mapping is the opposite kind of fact:
            it is what the EXPORT's columns are called, which does not change
            between uploads and is exactly the thing worth remembering. And it
            cannot go sticky in the same way, because every column it pre-fills
            is shown on the confirm screen with a dropdown beside it, every time.
          */}
          <LeadsUploadForm
            knownSources={sources.map((source) => source.name)}
            savedOverrides={headerOverrides}
          />
        </TabsContent>

        <TabsContent value="sources" className="mt-4">
          <SectionTitle>Sources and their reps</SectionTitle>
          <SourceMappingPanel sources={sources} reps={reps} />
        </TabsContent>
      </Tabs>
    </>
  );
}
