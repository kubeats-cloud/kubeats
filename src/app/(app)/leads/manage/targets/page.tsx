import Link from "next/link";
import { ArrowLeftIcon, ChartColumnIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/states";
import { FormNotice } from "@/components/form-notice";
import { LeadTargetEditor } from "@/components/leads/lead-target-editor";
import { LeadTargetUploadForm } from "@/components/leads/lead-target-upload-form";
import { TargetScopePicker } from "@/components/leads/target-scope-picker";
import { requireAdmin } from "@/lib/admin";
import { listReps } from "@/lib/closing-report";
import { listLeadProgramNames } from "@/lib/leads";
import { getRepProgramTargets, listTargetPrograms } from "@/lib/lead-targets";
import {
  currentAdmissionYear,
  parseAdmissionYear,
  programSuggestions,
} from "@/lib/lead-target-form";
import {
  MAX_ADMISSION_YEAR,
  MIN_ADMISSION_YEAR,
  type TargetProgramTotal,
} from "@/lib/validation/lead-target";

export const metadata = { title: "Manage targets" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Setting a rep's annual programme targets — by hand, or from the client's
 * channel x programme sheet.
 *
 * ⚠ ADMIN-ONLY THREE TIMES OVER, and the first of the three is inherited rather
 * than declared. `ADMIN_ONLY_PATHS` in `nav.ts` holds `/leads/manage`, and
 * `matches()` is prefix-based with a `/` boundary — so `proxy.ts` turns a rep or
 * a team lead away from everything under it, this route included, with no new
 * entry. `requireAdmin()` refuses here, and `lead_program_targets`' three write
 * policies plus `save_lead_program_targets()`'s own `is_admin()` check are the
 * layers that actually hold (0084 §3, §4).
 *
 * ⚠ NO NAV TAB, AND NOT BECAUSE THERE IS NO ROOM. `ADMIN_NAV` is at its
 * eight-tab ceiling, but the real argument is the one `/leads/manage` itself
 * makes: an admin sets a year's targets when the client sends the sheet, which
 * is once a year and not daily. It is reached from a button on Manage leads,
 * one tap deeper, which is where the other few-times-a-year admin tools live.
 * `TEAM_LEAD_NAV` is PINNED at six by `nav.test.ts` and a team lead cannot
 * reach this screen at all, so nothing in that file moves for this.
 *
 * ⚠ ITS OWN ROUTE RATHER THAN A THIRD TAB ON `/leads/manage`, for the reason
 * the manage/leads split already gives: this screen carries an .xlsx parser,
 * and so does that one — but they parse DIFFERENT sheets, and the `reps` read,
 * the targets read and the programme-name read are all work the leads upload
 * screen has no use for. A tab would make every visit to Manage leads pay for
 * them.
 *
 * THE REP AND THE YEAR LIVE IN THE URL. `TargetScopePicker` writes them and
 * this page reads them, which is what lets the targets be read on the SERVER by
 * `getRepProgramTargets()` rather than through an action whose only job would be
 * to re-read a table — and makes a rep's half-finished targets a link an admin
 * can come back to. `leads-filters.tsx` makes the same call for the rep's list.
 */
export default async function ManageTargetsPage(
  props: PageProps<"/leads/manage/targets">,
) {
  const gate = await requireAdmin();
  if (!gate.ok) {
    return (
      <>
        <PageHeader eyebrow="Admin" title="Manage targets" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const searchParams = await props.searchParams;
  const repId = first(searchParams.rep) ?? "";
  /*
   * ⚠ THE RAW STRING IS WHAT TRAVELS DOWN, and the parse is kept beside it
   * rather than replacing it. A year the page could not read must go back into
   * the picker AS TYPED — silently swapping it for this year would answer a
   * question the admin did not ask, under a heading saying they did — so the
   * notice below is shown instead of a table and `toSaveRows()` refuses the
   * save if anything reaches it anyway.
   */
  const rawYear = first(searchParams.year) ?? String(currentAdmissionYear());
  const year = parseAdmissionYear(rawYear);

  const reps = await listReps();
  const rep = reps.find((candidate) => candidate.id === repId) ?? null;

  /*
   * The three reads the editor needs, and only when there is something to read
   * them for. An admin who has just landed on the screen has chosen no rep, so
   * none of this is work worth doing — and `getRepProgramTargets()` would
   * otherwise be asked for the targets of a rep id that is the empty string.
   */
  let stored: TargetProgramTotal[] = [];
  let targetPrograms: string[] = [];
  let leadPrograms: string[] = [];
  if (rep !== null && year !== null) {
    [stored, targetPrograms, leadPrograms] = await Promise.all([
      getRepProgramTargets(rep.id, year),
      listTargetPrograms(),
      listLeadProgramNames(),
    ]);
  }

  /*
   * ⚠ THE EDITOR'S KEY IS A SIGNATURE OF THE STORED ROWS, not just the rep and
   * the year. It holds the draft in `useState`, so after a save and a
   * `router.refresh()` the server sends new numbers to a component that is
   * still showing the old draft. Keying on what the database returned remounts
   * it against the stored state — the same remount `source-mapping-panel.tsx`
   * gives its per-row editor, for the same reason stated there.
   */
  const storedSignature = stored
    .map((entry) => `${entry.program}=${entry.form_target}/${entry.admission_target}`)
    .join("|");

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Manage targets"
        description="Set how many forms and admissions a rep is chasing, per programme, for one admission year. Saving updates and adds; it never removes, and never touches another rep."
        action={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-10">
              <Link href="/leads/report">
                <ChartColumnIcon className="size-4" aria-hidden />
                View report
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-10">
              <Link href="/leads/manage">
                <ArrowLeftIcon className="size-4" aria-hidden />
                Manage leads
              </Link>
            </Button>
          </div>
        }
      />

      <Card className="mb-6">
        <CardContent className="pt-6">
          <TargetScopePicker reps={reps} repId={repId} year={rawYear} />
        </CardContent>
      </Card>

      {year === null && (
        <div className="mb-6">
          <FormNotice
            message={`“${rawYear}” is not an admission year we can store. Enter a whole year between ${MIN_ADMISSION_YEAR} and ${MAX_ADMISSION_YEAR}.`}
          />
        </div>
      )}

      {year !== null && rep === null && (
        <EmptyState
          title={
            repId === ""
              ? "Choose a representative"
              : "That rep could not be found"
          }
          description={
            repId === ""
              ? "Targets are set one rep at a time. Pick a rep above and their programme targets for the year appear here, ready to edit — or upload the targets sheet."
              : "They may have been removed since this link was made. Pick a rep above."
          }
        />
      )}

      {rep !== null && year !== null && (
        <>
          <SectionTitle>
            {rep.name} &middot; {year}
          </SectionTitle>
          <div className="mb-8">
            <LeadTargetEditor
              key={`${rep.id}:${year}:${storedSignature}`}
              repId={rep.id}
              repName={rep.name}
              year={String(year)}
              stored={stored}
              suggestions={programSuggestions(targetPrograms, leadPrograms)}
            />
          </div>

          <SectionTitle>Upload the targets sheet</SectionTitle>
          <LeadTargetUploadForm
            key={`upload:${rep.id}:${year}`}
            repId={rep.id}
            repName={rep.name}
            year={String(year)}
            stored={stored}
            leadPrograms={leadPrograms}
          />
        </>
      )}
    </>
  );
}
