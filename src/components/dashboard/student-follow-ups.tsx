"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { CheckIcon, CalendarIcon, PencilIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { FormNotice } from "@/components/form-notice";
import type { AdminState } from "@/lib/admin-form-state";
import {
  completeStudentFollowUp,
  rescheduleStudentFollowUp,
  updateStudentLeadRemarks,
} from "@/lib/student-lead-actions";
import type {
  StudentFollowUpBucket,
  StudentFollowUpItem,
  StudentFollowUpModel,
} from "@/lib/student-leads";
import { formatDate, todayISO } from "@/lib/dates";
import { cn } from "@/lib/utils";

/**
 * The rep's Student Follow-Ups section.
 *
 * ⚠ A SIBLING OF THE DAILY PLAN, NOT A SECTION INSIDE IT, and that is the same
 * call `follow-up-calls.tsx` records for meetings: "the client's own two-section
 * shape names them as siblings, not as one section's subsection of the other".
 * It is also a different KIND of thing from the institute Follow-up calls
 * nested in the plan — those read `follow_up_tasks` and are owed to a SCHOOL;
 * these read `student_follow_ups` and are owed to a PERSON. Putting them in one
 * list would mean one Check-in button that had to know which of two tables a
 * row came from.
 *
 * FOUR BUCKETS, AND CLOSED IS NOT ONE OF THEM. A follow-up whose lead was
 * closed stopped being owed; it was not completed, and showing it under
 * Completed would make that count a mix of work done and work abandoned.
 * `bucketFor()` in `student-leads.ts` is the one place the rule is written and
 * it returns null for a closed row, so nothing here has to remember.
 *
 * ⚠ DATES ARE COMPARED AS PLAIN `YYYY-MM-DD` STRINGS. They sort correctly as
 * text and cannot be dragged across a day boundary by the runtime's own
 * timezone — the rule `follow-up-calls.tsx:50-70` states and `dates.ts` exists
 * to enforce. `todayISO()` is the app's single definition of the Indian
 * calendar day, and `public.app_today()` is the database's matching one.
 */

const BUCKETS: { key: StudentFollowUpBucket; label: string; tone: "danger" | "warning" | "neutral" | "success" }[] = [
  // Overdue first: it is the only bucket that is a problem, and a rep opening
  // the app at 9am should see what slipped before what is due.
  { key: "overdue", label: "Overdue", tone: "danger" },
  { key: "today", label: "Today", tone: "warning" },
  { key: "upcoming", label: "Upcoming", tone: "neutral" },
  { key: "completed", label: "Completed", tone: "success" },
];

export function StudentFollowUps({ model }: { model: StudentFollowUpModel }) {
  const today = todayISO();
  const [state, setState] = useState<(AdminState & { id?: string }) | null>(null);

  const open = model.counts.overdue + model.counts.today + model.counts.upcoming;

  return (
    <Card className="mt-4">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">Student follow-ups</CardTitle>
        <Button asChild variant="outline" className="h-9">
          <Link href="/student-leads">All student leads</Link>
        </Button>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* The four counts, always shown — a zero is information too. A rep
            with nothing overdue should be able to see that at a glance rather
            than infer it from an absent heading. */}
        <div className="flex flex-wrap gap-2">
          {BUCKETS.map((bucket) => (
            <Badge key={bucket.key} variant={bucket.tone}>
              {bucket.label}: {model.counts[bucket.key]}
            </Badge>
          ))}
        </div>

        {open === 0 && model.counts.completed === 0 ? (
          <p className="text-muted-foreground text-sm">
            No student follow-ups yet. Add a lead at an open status and its
            follow-up will appear here.
          </p>
        ) : (
          BUCKETS.map((bucket) => {
            const items = model.items.filter((item) => item.bucket === bucket.key);
            if (items.length === 0) return null;

            const rows = (
              <ul className="space-y-2">
                {items.map((item) => (
                  <FollowUpRow
                    key={item.id}
                    item={item}
                    today={today}
                    state={state?.id === item.id ? state : null}
                    onResult={(result) => setState({ ...result, id: item.id })}
                  />
                ))}
              </ul>
            );

            return (
              <div key={bucket.key} className="space-y-2">
                <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                  {bucket.label}
                </p>
                {/* Completed is folded by default: it is the bucket a rep
                    checks occasionally and the only one that grows without
                    them doing anything about it. The three open buckets are
                    the work and stay open. */}
                {bucket.key === "completed" ? (
                  <CollapsibleSection
                    label="completed follow-ups"
                    defaultCollapsed
                    showLabel={`Show ${items.length} recently completed`}
                    hideLabel="Hide completed"
                  >
                    {rows}
                  </CollapsibleSection>
                ) : (
                  rows
                )}
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

/**
 * One follow-up, with its four actions.
 *
 * The row shape is `follow-up-calls.tsx:50-70`'s: the name on top, the context
 * beneath it, and a `border-l-danger` left rule when it is overdue — which is
 * the one piece of state worth carrying in colour rather than in words.
 *
 * ⚠ EACH ROW HOLDS ITS OWN DRAFTS. A single piece of state in the section
 * would mean typing a remark against one lead and saving it onto another — the
 * argument `StatusCampusEditor` makes about row editors, and the same reason
 * both panels below are folded rather than inline: three open textareas in a
 * list of eight is a scroll nobody asked for.
 */
function FollowUpRow({
  item,
  today,
  state,
  onResult,
}: {
  item: StudentFollowUpItem;
  today: string;
  state: AdminState | null;
  onResult: (result: AdminState) => void;
}) {
  const [busy, startBusy] = useTransition();
  const [remarks, setRemarks] = useState("");
  const [due, setDue] = useState(item.dueDate);

  const overdue = item.bucket === "overdue";
  const done = item.bucket === "completed";

  return (
    <li
      className={cn(
        "border-border space-y-2 rounded-md border px-3 py-2",
        overdue && "border-l-danger rounded-l-sm border-l-2",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            href={`/student-leads/${item.leadId}`}
            className="hover:text-primary truncate text-sm font-medium underline-offset-4 hover:underline"
          >
            {item.studentName}
          </Link>
          <p className="text-muted-foreground truncate text-xs">
            {item.statusName} ·{" "}
            {/* "due today" reads better than the date a rep is already
                looking at; anything else names the day. The comparison is on
                plain strings — see the section header. */}
            {item.dueDate === today && !done
              ? "due today"
              : `due ${formatDate(item.dueDate)}`}
          </p>
        </div>

        {item.mobile && !done && (
          <Button asChild variant="outline" className="h-9">
            <a href={`tel:${item.mobile}`}>Call</a>
          </Button>
        )}
      </div>

      {!done && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="h-9"
            disabled={busy}
            onClick={() =>
              startBusy(async () => {
                onResult(await completeStudentFollowUp(item.id));
              })
            }
          >
            <CheckIcon className="size-4" aria-hidden />
            Mark done
          </Button>

          {/* Changing the status is the one action that cannot be done from a
              row: it needs the picker, the dependent sub-status and the
              conditional date, which is a form rather than a control. The
              lead page has it, one tap away. */}
          <Button asChild variant="ghost" className="h-9">
            <Link href={`/student-leads/${item.leadId}`}>Change status</Link>
          </Button>
        </div>
      )}

      {!done && (
        <>
          <CollapsibleSection
            label="reschedule"
            defaultCollapsed
            showLabel="Schedule next"
            hideLabel="Cancel"
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label
                  htmlFor={`reschedule-${item.id}`}
                  className="text-muted-foreground text-xs"
                >
                  Next follow-up
                </Label>
                <Input
                  id={`reschedule-${item.id}`}
                  type="date"
                  className="h-9"
                  value={due}
                  onChange={(event) => setDue(event.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={busy || due === item.dueDate || due === ""}
                onClick={() =>
                  startBusy(async () => {
                    onResult(await rescheduleStudentFollowUp(item.leadId, due));
                  })
                }
              >
                <CalendarIcon className="size-4" aria-hidden />
                Move
              </Button>
            </div>
          </CollapsibleSection>

          <CollapsibleSection
            label="remarks"
            defaultCollapsed
            showLabel="Update remarks"
            hideLabel="Cancel"
          >
            <div className="space-y-2">
              <Textarea
                rows={2}
                maxLength={2000}
                placeholder="What happened?"
                aria-label={`Remarks for ${item.studentName}`}
                value={remarks}
                onChange={(event) => setRemarks(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={busy || remarks.trim() === ""}
                onClick={() =>
                  startBusy(async () => {
                    onResult(await updateStudentLeadRemarks(item.leadId, remarks));
                    setRemarks("");
                  })
                }
              >
                <PencilIcon className="size-4" aria-hidden />
                Save remarks
              </Button>
              {/* ⚠ IT REPLACES RATHER THAN APPENDS, said out loud because the
                  opposite is the reasonable guess. The lead carries one
                  remarks field; the history records what it was before, so
                  nothing is lost — but a rep expecting a running log would be
                  surprised, and the timeline is where that log actually is. */}
              <p className="text-muted-foreground text-xs">
                Replaces this lead&rsquo;s remarks. The previous note is kept in its
                activity history.
              </p>
            </div>
          </CollapsibleSection>
        </>
      )}

      {state?.error && <FormNotice message={state.error} />}
      {state?.ok && state.message && (
        <p role="status" className="text-success text-xs">
          {state.message}
        </p>
      )}
    </li>
  );
}
