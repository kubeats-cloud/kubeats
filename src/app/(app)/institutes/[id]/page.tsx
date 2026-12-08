import Link from "next/link";
import { formatDate } from "@/lib/dates";
import { PageColumn } from "@/components/layout/page-column";
import { notFound } from "next/navigation";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  MilestoneIcon,
  PencilIcon,
  UsersIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/form-section";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { EmptyState, ErrorState } from "@/components/states";
import { InstituteStatusBadge } from "@/components/institutes/status-badge";
import { CallHistory } from "@/components/institutes/call-history";
import { StatusTimeline } from "@/components/institutes/status-timeline";
import { VisitPhotoThumb } from "@/components/visits/visit-photo";
import {
  getInstitute,
  getInstituteStatusHistory,
  getInstituteVisits,
  listCounsellors,
} from "@/lib/institutes";
import { CounsellorsPanel } from "@/components/institutes/counsellors-panel";
import { SlabsPanel } from "@/components/institutes/slabs-panel";
import { listSlabSets, isEmpanelled } from "@/lib/slabs";
import { activityLabel } from "@/lib/activities";
import { listStatusCatalogue, listCallStatusCatalogue } from "@/lib/statuses";
import { listCallReports } from "@/lib/call-reports";
import { getCurrentUser, isAdmin, isStaff } from "@/lib/auth";
import { withReturnTo } from "@/lib/review-links";
import { getOpenFollowUps } from "@/lib/visits";
import { instituteCounts, workedItBy } from "@/lib/institute-hub";
import {
  EDIT_ALLOWANCE_SPENT,
  instituteEditRefusal,
  isOpenStatus,
} from "@/lib/validation/institute";
import { Card } from "@/components/ui/card";
import { listAllReps } from "@/lib/admin";
import { ReassignOwner } from "@/components/institutes/reassign-owner";
import { ReassignmentHistory } from '@/components/institutes/reassignment-history';
import { DeleteInstitute } from "@/components/institutes/delete-institute";
import { class12Total, STREAMS, TYPE_LABELS } from "@/lib/validation/institute";
import { cn } from "@/lib/utils";

export const metadata = { title: "Institute" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-muted-foreground shrink-0 text-sm">{label}</dt>
      <dd className="text-right text-sm break-words">{children}</dd>
    </div>
  );
}

/** One of the three numbers in the counts header. */
function Fact({
  value,
  label,
}: {
  value: React.ReactNode;
  label: string;
}) {
  return (
    <Card className="gap-0 p-4">
      <p
        className={cn(
          "leading-none font-semibold tracking-tight tabular-nums",
          typeof value === "number" ? "text-[26px]" : "text-base",
        )}
      >
        {value}
      </p>
      <p className="text-muted-foreground mt-2 text-[11px] font-medium tracking-wide">
        {label}
      </p>
    </Card>
  );
}

/** A line in the follow-up panel. Absent values say so rather than vanishing. */
function FollowUpFact({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-muted-foreground shrink-0 text-xs">{label}</dt>
      <dd className="text-right text-xs break-words">
        {value ?? <span className="text-muted-foreground">Not recorded</span>}
      </dd>
    </div>
  );
}

/** Mobile numbers are tappable — a rep is holding a phone. */
function Phone({ number }: { number: string | null }) {
  if (!number) return <span className="text-muted-foreground">—</span>;
  return (
    <a href={`tel:${number}`} className="text-primary underline-offset-2 hover:underline">
      {number}
    </a>
  );
}

export default async function InstituteDetailPage(
  props: PageProps<"/institutes/[id]">,
) {
  const { id } = await props.params;
  const institute = await getInstitute(id);
  if (!institute) notFound();

  const user = await getCurrentUser();
  const admin = isAdmin(user);

  // Independent reads, so the slower one does not hold up the others. The reps
  // list is fetched for an ADMIN only: it is the reassign picker's, and a rep
  // has nothing to reassign.
  const [
    history,
    statusHistory,
    catalogue,
    callCatalogue,
    reps,
    counsellorList,
    slabList,
    callList,
  ] = await Promise.all([
      getInstituteVisits(id),
      getInstituteStatusHistory(id),
      listStatusCatalogue(),
      // The second vocabulary. The detail page is the ONE place both tracks are
      // shown side by side, so it needs both lists to colour and order them.
      listCallStatusCatalogue(),
      admin ? listAllReps() : Promise.resolve([]),
      // Scoped by RLS through the parent institute (0037), so this needs no
      // ownership test of its own — a rep who cannot see the institute has
      // already been sent to notFound() above.
      listCounsellors(id),
      // Slabs, and with them whether this institute is EMPANELLED — computed
      // from the sets rather than stored, so revoking the last approved one
      // drops the badge with no second write. See lib/slabs.ts.
      listSlabSets(id),
      /*
       * The calls filed against this institute — the other half of the history
       * this page already told.
       *
       * The visit track was here from the start and the status timeline has
       * carried call-status CHANGES since 0072, but the calls themselves were
       * only ever readable from /review/[id]?kind=call, which is staff-only —
       * so the rep who made a call could not read their own remarks back, and a
       * call that changed no status left no trace on this page at all.
       *
       * `listCallReports()` already took an institute filter and already
       * selected every column rendered; this is that read pointed at one
       * school. Scoped by RLS through `follow_up_tasks_select`, which reaches
       * the institute and asks `supervises(registered_by)` — the same question
       * that decided whether this page rendered at all.
       */
      listCallReports({ institute: id }),
    ]);
  const total = class12Total(institute.class12);

  /*
   * WHO MAY EDIT, AND WHY A SPENT ALLOWANCE IS SAID OUT LOUD (B1).
   *
   * One helper, three callers — here, the edit page's gate and
   * updateInstitute() — so the button, the page and the write cannot disagree.
   * `refusal` is kept rather than just the boolean because "not yours" and
   * "you have used your correction" need different answers on screen: the first
   * says nothing (a rep cannot even reach a colleague's institute after 0028),
   * the second has to explain itself, or a button that was there yesterday
   * reads as a bug today.
   */
  const editRefusal = instituteEditRefusal(institute, {
    isAdmin: admin,
    viewerId: user?.id ?? null,
  });
  const canEdit = editRefusal === null && !institute.deleted_at;
  const counsellors = counsellorList.ok ? counsellorList.counsellors : [];

  const visits = history.ok ? history.visits : [];
  const counts = instituteCounts(visits, institute.status_updated_at);

  /*
   * WHO HAS WORKED IT — admin-only, and for a DATA reason rather than a
   * permissions one.
   *
   * `getInstituteVisits()` is scoped by RLS to `member = auth.uid() or
   * is_admin()`, so a rep's copy of this tally is always exactly one row:
   * themselves. A panel headed "Who's worked it" showing one name is not
   * partial information, it is misleading information — it says nobody else
   * has been here, which is the opposite of what RLS actually means. So the
   * panel is the admin's, whose copy is the whole team's and is true.
   *
   * The counts above are shown to BOTH and are labelled by role instead:
   * "Visits" for an admin, "Your visits" for a rep. A number with an honest
   * name is worth keeping; a list that implies completeness is not.
   */
  const workedIt = admin ? workedItBy(visits) : [];

  /*
   * FOLLOW-UP OWED — asked only when the status is actually OPEN.
   *
   * Rule 5: an OPEN status needs a follow-up date, a CLOSED one merely permits
   * one. `getOpenFollowUps()` reads every open institute and the visits that
   * explain them, which is the right answer and the wrong amount of work for
   * one school — so the cheap local question is asked first and the expensive
   * shared one only when it can return something.
   *
   * Reused rather than reimplemented so this panel and /pending cannot
   * disagree about what is owed: they are the same computation, filtered.
   */
  /*
   * EITHER TRACK BEING OPEN IS ENOUGH. The same rule Pending uses
   * (`audit_open_follow_ups.is_open`, 0073), asked locally first so the
   * expensive shared read only runs when it can return something. A school
   * whose last call left the loop open is owed a follow-up even if its last
   * visit closed one, and vice versa.
   */
  const statusIsOpen = isOpenStatus(catalogue, institute.status);
  const callStatusIsOpen = isOpenStatus(callCatalogue, institute.call_status);
  const anyStatusOpen = statusIsOpen || callStatusIsOpen;

  const followUps =
    anyStatusOpen && user
      ? await getOpenFollowUps(user.id, undefined, {instituteId:id})
      : ({ ok: true, items: [] } as const);
  const owed = followUps.ok
    ? (followUps.items.find((item) => item.instituteId === id) ?? null)
    : null;

  return (
    <PageColumn>
      <PageHeader
        title={institute.name}
        description={[institute.area, institute.city, institute.state]
          .filter(Boolean)
          .join(", ")}
        action={
          <div className="flex items-center gap-1">
            {admin && !institute.deleted_at && <DeleteInstitute id={institute.id} name={institute.name} />}
            {/*
              B1: an admin always, and the owning rep while they still have
              their one correction. The decision comes from the SAME helper the
              edit page's gate and updateInstitute() both use, so a button that
              appears can never lead to a refusal.

              A rep who has spent theirs gets a sentence below rather than a
              button that silently vanished — see the Details section.
            */}
            {canEdit && (
              <Button asChild variant="ghost" className="h-11">
                <Link href={`/institutes/${institute.id}/edit`}>
                  <PencilIcon className="size-4" aria-hidden />
                  Edit
                </Link>
              </Button>
            )}
            <Button asChild variant="ghost" className="h-11">
              <Link href="/institutes">
                <ArrowLeftIcon className="size-4" aria-hidden />
                Back
              </Link>
            </Button>
          </div>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <InstituteStatusBadge status={institute.status} catalogue={catalogue} />
        {/*
          THE CALL TRACK'S OWN BADGE (0072). Shown only when it exists: most
          schools have never had a call filed against them, and a second "No
          status yet" beside the first would read as a duplicate rather than as
          a second track. Labelled because an unlabelled pair of status badges
          a reader cannot tell apart would be worse than one.
        */}
        {institute.call_status && (
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground text-xs">Call status</span>
            <InstituteStatusBadge
              status={institute.call_status}
              catalogue={callCatalogue}
            />
          </span>
        )}
        <Badge variant="secondary">{TYPE_LABELS[institute.type]}</Badge>
        {/*
          EMPANELLED, COMPUTED. At least one APPROVED slab set — derived from
          the sets already fetched for the panel below, so it cannot disagree
          with what is on screen beside it, and revoking the last approved set
          drops this badge with no second write and nothing to go stale.

          Absent rather than shown as "Not empanelled": an institute with no
          approved slabs is the ordinary starting state, and a negative badge on
          every row of a new registry is noise rather than information.
        */}
        {slabList.ok && isEmpanelled(slabList.sets) && (
          <Badge variant="success">Empanelled</Badge>
        )}
        {institute.status_updated_at && (
          <span className="text-muted-foreground text-xs">
            updated {formatDate(institute.status_updated_at)}
          </span>
        )}
      </div>

      {/*
        THE THREE NUMBERS, and the first two are labelled by ROLE.

        `getInstituteVisits()` is RLS-scoped, so "visits" means the whole
        team's to an admin and only their own to a rep. Printing "3 visits" to
        a rep who cannot see their colleague's seven would be a number that
        reads as a fact about the school and is actually a fact about them —
        so for a rep it says "Your visits" and means it.

        Days at status is NOT scoped: `status_updated_at` is a column on the
        institute, so it is the same number for everyone who can open the page.
      */}
      <div className="mb-6 grid grid-cols-3 gap-3">
        <Fact
          value={counts.visits}
          label={admin ? "Visits" : "Your visits"}
        />
        <Fact
          value={counts.lastVisit ? formatDate(counts.lastVisit) : "—"}
          label={admin ? "Last visit" : "Your last visit"}
        />
        <Fact
          value={counts.daysAtStatus === null ? "—" : counts.daysAtStatus}
          label={
            counts.daysAtStatus === null
              ? "Days at status"
              : counts.daysAtStatus === 1
                ? "Day at this status"
                : "Days at this status"
          }
        />
      </div>

      {/*
        WHAT IS OWED. Shown only when the current status is OPEN, because that
        is the whole of Rule 5: an open status requires a follow-up date, a
        closed one merely permits one. A closed institute with a stale date on
        it is not owed anything, and saying so would put this screen at odds
        with Pending.
      */}
      {anyStatusOpen && (
        <div className="mb-6">
          <SectionTitle>Follow-up owed</SectionTitle>
          <Card className="p-4">
            <p className="text-sm">
              This institute is{" "}
              <span className="font-medium">
                {owed?.status ??
                  (statusIsOpen ? institute.status : institute.call_status)}
              </span>
              , which is an open status — someone still owes it a follow-up
              {owed?.statusSource === "call" ? " (left open by a call report)" : ""}.
            </p>
            <dl className="mt-3 space-y-1.5">
              <FollowUpFact
                label="Follow up by"
                value={owed?.followUpDate ? formatDate(owed.followUpDate) : null}
              />
              {owed?.expectedDate && (
                <FollowUpFact
                  label="Expected on"
                  value={formatDate(owed.expectedDate)}
                />
              )}
              <FollowUpFact
                label="Left open by"
                value={owed?.memberName ?? null}
              />
              <FollowUpFact
                label="Set on"
                value={owed?.setOn ? formatDate(owed.setOn) : null}
              />
            </dl>
            {!owed && (
              /* Reachable: the status is open but no VISIBLE visit explains
                 it — a rep looking at a colleague's work, or a status set
                 directly by an admin edit. The status is still the fact; the
                 explanation simply is not this reader's to see. */
              <p className="text-muted-foreground mt-3 text-xs">
                No visit visible to you explains this status.
              </p>
            )}
          </Card>
        </div>
      )}

      {/*
        A BUTTON THAT SILENTLY DISAPPEARS READS AS A BUG. A rep who has spent
        their one correction is told so, where the button used to be.
      */}
      {editRefusal === "allowance-spent" && (
        <p className="text-muted-foreground mb-4 text-xs">
          {EDIT_ALLOWANCE_SPENT}
        </p>
      )}

      <FormSection
        title="Details"
        description="What was recorded when this institute was registered."
        className="mb-4"
      >
          <dl className="divide-border divide-y">
            <Row label="Address">
              {institute.address || <span className="text-muted-foreground">—</span>}
            </Row>
            <Row label="PIN code">
              {institute.pincode || <span className="text-muted-foreground">—</span>}
            </Row>
            <Row label="Boards">
              {institute.boards?.length ? (
                <span className="flex flex-wrap justify-end gap-1.5">
                  {institute.boards.map((b) => (
                    <Badge key={b} variant="secondary">
                      {b}
                    </Badge>
                  ))}
                </span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </Row>
          </dl>
      </FormSection>

      <FormSection
        title="Contacts"
        description="Who to ask for, and who can decide."
        className="mb-4"
      >
          <dl className="divide-border divide-y">
            <Row label="Principal / owner">
              {institute.principal_name || (
                <span className="text-muted-foreground">—</span>
              )}
            </Row>
            <Row label="Principal mobile">
              <Phone number={institute.principal_mobile} />
            </Row>
            <Row label="Decision maker">
              {institute.decision_maker_name ? (
                <>
                  {institute.decision_maker_name}
                  {institute.decision_maker_designation && (
                    <span className="text-muted-foreground">
                      {" "}
                      · {institute.decision_maker_designation}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </Row>
            <Row label="Decision maker mobile">
              <Phone number={institute.decision_maker_mobile} />
            </Row>
          </dl>
      </FormSection>

      {/*
        COUNSELLORS — a LIST, beside the two fixed contacts above rather than
        instead of them. "Principal / owner" and "Decision maker" are the people
        a school has one of; this is the list it has several of.

        Uncapped for the owning rep, deliberately and unlike the one-time detail
        correction: staff change, and a contact list that could be edited once
        would be useless within a term.
      */}
      <FormSection
        title="Counsellors"
        description="Everyone else worth calling at this institute."
        className="mb-4"
      >
        {!counsellorList.ok ? (
          <p className="text-muted-foreground text-sm">
            We could not load the counsellors just now.
          </p>
        ) : (
          <CounsellorsPanel
            instituteId={institute.id}
            counsellors={counsellors}
            // An admin, or the rep who owns this institute. Not tied to the
            // one-time edit allowance — see the panel's own note.
            canWrite={admin || institute.registered_by === (user?.id ?? null)}
          />
        )}
      </FormSection>

      {/*
        ADMISSION SLABS, and the Empanelled badge that falls out of them.

        `canEdit` is the same predicate the counsellors panel uses — an admin,
        or the rep who owns this institute — and NOT the one-time edit
        allowance: slabs are submitted and resubmitted as often as an approver
        sends them back, which is the opposite of a single correction. A team
        lead reaches this page for their own reps and their writes are allowed
        by `institute_slabs_*`, scoped through the parent exactly as every other
        child of `institutes` is since 0042.

        `canDecide` is ADMIN ONLY, by the client's decision rather than by
        omission — the brief asked for a team lead to approve their own team's.
        slab-actions.ts and 0044 both say where the one predicate would change.
      */}
      <FormSection
        title="Admission slabs"
        description="Admission-count ranges, per programme or across the whole institute. A rep submits them; an admin approves."
      >
        {!slabList.ok ? (
          <p className="text-muted-foreground text-sm">
            We could not load the slabs just now.
          </p>
        ) : (
          <SlabsPanel
            instituteId={institute.id}
            sets={slabList.sets}
            canEdit={admin || institute.registered_by === (user?.id ?? null)}
            canDecide={admin}
          />
        )}
      </FormSection>

      <FormSection
        title="Streams"
        description="Roughly how many students, by class."
        className="mb-6"
      >
          <dl className="divide-border divide-y">
            <Row label="Class 11">
              {institute.class11?.length ? (
                <span className="capitalize">{institute.class11.join(", ")}</span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </Row>
            {STREAMS.map((stream) =>
              stream in (institute.class12 ?? {}) ? (
                <Row key={stream} label={`Class 12 · ${stream}`}>
                  ~{institute.class12[stream]} students
                </Row>
              ) : null,
            )}
            <Row label="Approx. class 12 total">
              <span className="font-semibold">{total}</span>
            </Row>
          </dl>
      </FormSection>

      <SectionTitle>Status history</SectionTitle>
      <div className="mb-6">
        {!statusHistory.ok ? (
          <ErrorState message="We could not load this institute's status history just now." />
        ) : statusHistory.changes.length === 0 ? (
          <EmptyState
            icon={MilestoneIcon}
            title="No status changes recorded"
            description={
              institute.status
                ? "This institute's status was set before status history was kept. Every change from now on is recorded here."
                : "Once someone sets this institute's status, every change will be recorded here."
            }
          />
        ) : (
          <StatusTimeline
            changes={statusHistory.changes}
            currentStatus={institute.status}
            currentCallStatus={institute.call_status}
            catalogue={catalogue}
            callCatalogue={callCatalogue}
          />
        )}
      </div>

      {/*
        OWNERSHIP, ADMIN-ONLY, and placed here rather than at the top on
        purpose: it is administration of the record, not a fact about the
        school, so it sits below the school's own details and above its history.
        A rep never sees it — they own everything they can open.
      */}
      {admin && (
        <div className="mb-4">
          <ReassignOwner
            instituteId={institute.id}
            ownerId={institute.registered_by}
            ownerName={institute.ownerName}
            reps={reps}
          />
        </div>
      )}

      {/*
        WHO HAS WORKED IT. Admin-only — see the note where `workedIt` is built:
        a rep's copy would always be one row, themselves, under a heading that
        implies it is everyone.

        Each name opens that rep's hub. Gated with the panel rather than
        separately, because /team/[memberId] is admin-only at the proxy and a
        rep following one would be 307'd to the dashboard.
      */}
      {admin && workedIt.length > 0 && (
        <>
          <SectionTitle>Who&rsquo;s worked it</SectionTitle>
          <Card className="divide-border mb-6 gap-0 divide-y p-0 shadow-xs">
            {workedIt.map((rep) => (
              <Link
                key={rep.memberId}
                href={`/team/${rep.memberId}`}
                className="hover:bg-accent/50 focus-visible:ring-ring flex items-center gap-3 px-4 py-3 transition-colors focus-visible:ring-2 focus-visible:outline-none"
              >
                <UsersIcon
                  className="text-muted-foreground size-4 shrink-0"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{rep.name}</p>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    last visit {formatDate(rep.lastVisit)}
                  </p>
                </div>
                <Badge variant="secondary" className="shrink-0 tabular-nums">
                  {rep.visits} visit{rep.visits === 1 ? "" : "s"}
                </Badge>
                <ChevronRightIcon
                  className="text-muted-foreground size-4 shrink-0"
                  aria-hidden
                />
              </Link>
            ))}
          </Card>
        </>
      )}

      {/*
        CALL HISTORY, above the visit history and below the status timeline.

        Placed here rather than after the visits because the timeline directly
        above interleaves both tracks: a reader who has just seen "call status →
        Not interested" in it should find the call that said so in the next
        section, not past a visit list of unbounded length.
      */}
      <SectionTitle>Call history</SectionTitle>
      <div className="mb-6">
        {!callList.ok ? (
          <ErrorState message="We could not load this institute's calls just now." />
        ) : (
          <CallHistory calls={callList.reports} callCatalogue={callCatalogue} />
        )}
      </div>

      <SectionTitle>Visit history</SectionTitle>
      {!history.ok ? (
        <ErrorState message="We could not load this institute's history just now." />
      ) : history.visits.length === 0 ? (
        <EmptyState
          icon={HistoryIcon}
          title="No visits logged yet"
          description="Meetings, sessions and campus visits recorded against this institute will appear here."
        />
      ) : (
        <ul className="space-y-2">
          {history.visits.map((visit) => (
            <li
              key={visit.id}
              className="border-primary bg-card flex items-start justify-between gap-3 rounded-r-md border-l-2 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {activityLabel(visit.activity)}
                  {visit.lifecycle_status && (
                    <span className="text-muted-foreground font-normal">
                      {" "}
                      · {visit.lifecycle_status}
                    </span>
                  )}
                </p>
                <p className="text-muted-foreground text-xs">
                  {visit.memberName ?? "Unknown"} ·{" "}
                  {formatDate(visit.date)}
                </p>

                {/* The closing report, in one line each, with the full account
                    a tap away. A visit without one shows nothing extra. */}
                {visit.reportedAt && (
                  <div className="mt-2 space-y-1.5">
                    {visit.activitiesConducted?.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {visit.activitiesConducted.map((item) => (
                          <Badge key={item} variant="secondary">
                            {item}
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    <p className="text-muted-foreground text-xs">
                      {[
                        visit.visitOutcome,
                        visit.studentsAttended !== null
                          ? `${visit.studentsAttended} students`
                          : null,
                        visit.studentResponse,
                        visit.managementResponse?.length
                          ? visit.managementResponse.join(", ")
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>

                    {visit.followUpAction && (
                      <p className="text-warning-subtle-foreground bg-warning-subtle inline-block rounded px-2 py-0.5 text-xs">
                        Follow up: {visit.followUpAction}
                        {visit.followUpDate
                          ? ` by ${formatDate(visit.followUpDate)}`
                          : ""}
                      </p>
                    )}

                    {visit.discussionSummary && (
                      <p className="line-clamp-2 text-sm">{visit.discussionSummary}</p>
                    )}

                    {/*
                      ONE LINK, TWO DESTINATIONS — branched on STAFF, not admin.

                      `/pending/[id]` is the rep's own reader, and its guard
                      ends `if (!mine && !isAdmin(user)) notFound()`. A team
                      lead is neither the owner nor an admin, so sending them
                      there was the "Page not found" this button produced: the
                      door existed, but only for the other two roles.

                      `/review/[id]` is where a supervisor belongs — it is
                      `requireStaff()`-gated (admin OR team lead), RLS-scoped
                      by `supervises()`, and shows the same report plus the
                      photo, the presence record and the way back into the
                      filtered register. So staff (admin and team lead alike)
                      get `/review/[id]`; a rep keeps `/pending/[id]`.

                      Nothing widens here: a team lead can already reach the
                      institute this row lives on, and `getVisitReport()` only
                      returns visits RLS lets them read. This is the same
                      destination an admin lands on, with the same visit id.
                    */}
                    <Button asChild variant="outline" className="mt-1 h-9">
                      <Link
                        href={
                          isStaff(user)
                            ? /* Back comes back HERE, to the institute whose
                                 history this row is in — not to a register the
                                 reader never opened. Only the staff branch
                                 takes it: /pending/[id] is the rep's own
                                 closing-report screen and has no such link. */
                              withReturnTo(
                                `/review/${visit.id}`,
                                `/institutes/${id}`,
                              )
                            : `/pending/${visit.id}`
                        }
                      >
                        Open the full report
                      </Link>
                    </Button>
                  </div>
                )}
              </div>

              {visit.photo && (
                <VisitPhotoThumb
                  photo={visit.photo}
                  caption={`${activityLabel(visit.activity)} on ${formatDate(visit.date)}`}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {isAdmin(user) && <ReassignmentHistory instituteId={id} page={typeof (await props.searchParams).historyPage === 'string' ? (await props.searchParams).historyPage as string : undefined} />}
    </PageColumn>
  );
}
