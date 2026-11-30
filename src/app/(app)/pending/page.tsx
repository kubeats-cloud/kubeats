import Link from "next/link";
import { redirect } from "next/navigation";
import { FileTextIcon, HistoryIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/states";
import { FollowUpList } from "@/components/visits/follow-up-list";
import { getCurrentUser, isStaff } from "@/lib/auth";
import {
  getOpenFollowUps,
  getTodayPlan,
  getUnreportedVisits,
  listFollowUpTasks,
  listPurposes,
} from "@/lib/visits";
import { FollowUpCalls } from "@/components/dashboard/follow-up-calls";
import { MeetingPrompts } from "@/components/dashboard/meeting-prompts";
import {
  AdminFollowUpCards,
  RepFollowUpCards,
} from "@/components/visits/follow-up-cards";
import { listStatusCatalogue, listCallStatusCatalogue } from "@/lib/statuses";
import { activityLabelFor, listedFollowUpCount } from "@/lib/validation/visit";
import { formatDate, todayISO } from "@/lib/dates";
import { getFollowUpCardModel } from "@/lib/follow-up-cards";
import { auditHref } from '@/lib/audit-pagination';
import { listPurposesForMembers } from "@/lib/purpose-availability";

export const metadata = { title: "Pending" };

/**
 * What is still owed.
 *
 * PENDING ASKS A DIFFERENT QUESTION NOW. It used to list visits sitting at
 * `lifecycle_status = 'Set'` — sessions and campus visits promised and not yet
 * held. That was one kind of owing and it missed every other: a first meeting
 * nobody chased, an approval nobody came back on, an invitation with no answer.
 * All of those are what the vocabulary calls OPEN, so the screen asks for those
 * instead — and because the category is managed data since stage 4a, a status an
 * admin adds and marks open appears here with no code change.
 *
 * TWO BLOCKS, AND THE SMALL ONE IS NOT A TO-DO LIST.
 *
 *   Finish these first   a visit that was saved but whose report did not go
 *                        through. A recovery notice, shown only when there IS
 *                        one, and almost always empty.
 *   Follow-ups owed      the actual subject of this screen.
 *
 * THE FIRST BLOCK LOOKS REDUNDANT AND IS NOT — this was checked rather than
 * assumed. Logging and filing are one submit but TWO RPCs (`log_visit()` then
 * `close_visit()`), and if the second fails the visit exists unreported while
 * the rep is still checked in. Overnight, `sweep_open_checkins()` closes the
 * check-in with `checkout_missing = true` — at which point `visitStatusOf()`
 * calls the plan entry "Completed", the Dashboard stops offering "Continue",
 * and the Dashboard only ever shows TODAY in any case.
 *
 * `getUnreportedVisits()` is then the ONLY thing in the app that produces a
 * `/log?plan=` link for that visit. Remove it and the report is owed for ever
 * with no route to it, and the rep is told nothing. So it stays.
 */
const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

export default async function PendingPage(props: PageProps<"/pending">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const searchParams = await props.searchParams;
  /*
   * A4 — `?due=today`, and the default is everything.
   *
   * Lenient like every other presentation parameter in this app: an unknown
   * value falls back to "all" rather than erroring, because a stale bookmark
   * should land on a readable answer (the stance /institutes documents for its
   * own filters). Nothing here changes which rows EXIST — RLS decides that —
   * so a wrong value costs nothing but a wider list.
   */
  const dueFilter = first(searchParams.due) === "today" ? "today" : "all";

  // Admin OR team lead: `getOpenFollowUps()`, `getFollowUpCardModel()` and
  // every other read below are `supervises()`-scoped since 0042, so a team
  // lead already gets exactly their own reps — this only chooses the
  // supervision-shaped VIEW over the rep's own-day view, same as `admin` used
  // to before a third role existed.
  const staff = isStaff(user);
  const [catalogue, callCatalogue] = await Promise.all([
    listStatusCatalogue(),
    listCallStatusCatalogue(),
  ]);

  // The category is the managed vocabularies' to decide, never a list in
  // here — and since 0073 the union of the two tracks lives in the view, so
  // `getOpenFollowUps()` asks it directly. `catalogue` is still fetched for
  // the badges this page renders.

  const [result, unreported, purposes, tasks, plan, followUpCards] = await Promise.all([
    getOpenFollowUps(user.id, first(searchParams.page), {owner:first(searchParams.owner)}),
    // Staff have no half-finished visits of their own: neither role logs any.
    staff ? Promise.resolve([]) : getUnreportedVisits(user.id),
    staff ? Promise.resolve([]) : listPurposes(),
    staff
      ? Promise.resolve({ ok: true as const, tasks: [] })
      : listFollowUpTasks(user.id, todayISO()),
    /*
     * Phase A fix — MeetingPrompts' dedup needs today's real entries to know
     * which institutes are genuinely already planned (see meetingPromptsFor's
     * own note on why "Completed" must not count). Staff log no visits and
     * have none of their own either.
     */
    staff
      ? Promise.resolve({ ok: true as const, entries: [] })
      : getTodayPlan(user.id),
    // Admin #4 / Rep #6 — one model, RLS-scoped, no filter of its own.
    getFollowUpCardModel(),
  ]);
  const purposesByOwner =
    staff && result.ok
      ? await listPurposesForMembers(
          result.items.flatMap((item) => (item.owner ? [item.owner] : [])),
        )
      : {};

  const dueTasks = tasks.ok ? tasks.tasks : [];
  const entries = plan.ok ? plan.entries : [];
  // Phase A fix — the header's own count, not dueTasks.length. See
  // listedFollowUpCount's note: a task can still be open while no longer a
  // PROMPT, once it is genuinely planned.
  const dueCount = listedFollowUpCount(dueTasks, entries);

  return (
    <>
      <PageHeader
        title="Pending"
        description={
          staff
            ? "Every institute across the team still waiting on a follow-up."
            : "Institutes you have left open. Tap one to go back."
        }
      />

      {/*
        Admin #4 / Rep #6 — the cards at the TOP of Pending, each opening the
        same model's filtered list at /pending/follow-ups. Both roles read the
        one `getFollowUpCardModel()` fetched above, so a number here and the
        rows behind it cannot disagree.
      */}
      {followUpCards.ok ? (
        staff ? (
          <AdminFollowUpCards counts={followUpCards.model.counts} />
        ) : (
          <RepFollowUpCards counts={followUpCards.model.counts} />
        )
      ) : (
        <div className="mb-6">
          <ErrorState message={followUpCards.error} />
        </div>
      )}

      {unreported.length > 0 && (
        <div className="mb-6">
          <SectionTitle>Finish these first</SectionTitle>
          <ul className="space-y-3">
            {unreported.map((visit) => (
              <li key={visit.id}>
                <Card className="border-l-warning gap-0 rounded-l-sm border-l-2 p-5">
                  <p className="truncate text-[15px] leading-tight font-semibold tracking-tight">
                    {visit.instituteName}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {activityLabelFor(visit.activity)} · {formatDate(visit.date)}
                  </p>
                  <p className="text-muted-foreground mt-3 text-sm">
                    The visit is saved. Only the report is missing, and finishing
                    it checks you out.
                  </p>

                  {/*
                    The forced chain resuming at the step it stopped at — not an
                    escape from it. /log?plan= finds the unreported visit and
                    renders the report ALONE; it never restarts the log, and it
                    works whatever day the visit belongs to, which is the whole
                    reason this block cannot be deleted.
                  */}
                  <div className="mt-4">
                    <Button asChild className="h-11 w-full">
                      <Link href={visit.planId ? `/log?plan=${visit.planId}` : "/log"}>
                        <FileTextIcon className="size-4" aria-hidden />
                        Finish the report
                      </Link>
                    </Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/*
        A4 — what is due TODAY, from follow_up_tasks, above the status-driven
        list below it.

        Two blocks rather than one merged list, because they answer different
        questions: this is "what did I say I would do", the one below is "which
        institutes are still open". A row can honestly be in both, and merging
        them would have to pick one framing and lose the other.
      */}
      {!staff && dueCount > 0 && (
        <div className="mb-6">
          <SectionTitle>
            Due today
            <span className="text-muted-foreground ml-2 text-xs font-normal">
              {dueCount} follow-up{dueCount === 1 ? "" : "s"} you set
            </span>
          </SectionTitle>
          <div className="mt-2 space-y-4">
            <FollowUpCalls tasks={dueTasks} />
            {/*
              Phase A fix — this block used to show calls only, so a
              meeting-only day read "No calls owed today" even though the
              section header correctly counted it. MeetingPrompts is the
              same component the Dashboard's Meeting section renders.
            */}
            <MeetingPrompts tasks={dueTasks} entries={entries} purposes={purposes} />
          </div>
        </div>
      )}

      {!staff && dueFilter === "today" && dueCount === 0 && (
        <div className="mb-6">
          <SectionTitle>Due today</SectionTitle>
          <p className="text-muted-foreground mt-2 text-sm">
            Nothing you set is due today.
          </p>
        </div>
      )}

      {(unreported.length > 0 || dueCount > 0) && (
        <SectionTitle>Follow-ups owed</SectionTitle>
      )}

      {/*
        E1 — the way in to the missed record, for BOTH roles. Here rather than
        on the nav bar: CLAUDE.md's screen-ownership rule says a new tab has to
        earn its place in a thumb-reachable bar, and this is consulted
        occasionally. Pending is the screen about what is owed, so the record of
        what went unanswered belongs one tap off it rather than somewhere a rep
        would have to be told about.

        Not role-gated. A rep follows it to their own days, an admin to the
        team's; `alert_events_select` is what decides which, not this link.
      */}
      <div className="mb-4">
        <Button asChild variant="outline" className="h-11">
          <Link href="/missed">
            <HistoryIcon className="size-4" aria-hidden />
            Missed in the last 30 days
          </Link>
        </Button>
      </div>

      {result.ok ? (
        <>
        <nav aria-label="Open institute pages" className="my-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p>{result.total} open institutes · page {result.page} of {result.pages}</p>
          {result.page > 1 && <Link prefetch={false} className="min-h-11 p-3 underline" href={auditHref('/pending',{owner:first(searchParams.owner) ?? ''},result.page-1)}>Previous</Link>}
          {result.page < result.pages && <Link prefetch={false} className="min-h-11 p-3 underline" href={auditHref('/pending',{owner:first(searchParams.owner) ?? ''},result.page+1)}>Next</Link>}
        </nav>
        <FollowUpList
          key={result.page}
          items={result.items}
          purposes={purposes}
          purposesByOwner={purposesByOwner}
          catalogue={catalogue}
          callCatalogue={callCatalogue}
          // D10 — staff have no campus and do not do field visits, so a
          // launch would put the visit on their own day. Read-only, and the
          // action refuses them too rather than trusting this prop.
          readOnly={staff}
        />
        </>
      ) : (
        <ErrorState message="We could not load what is still open. Please try again in a moment." />
      )}
    </>
  );
}
