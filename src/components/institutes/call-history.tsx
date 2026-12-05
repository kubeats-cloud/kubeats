import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/states";
import { InstituteStatusBadge } from "@/components/institutes/status-badge";
import { formatDate, formatDateTime } from "@/lib/dates";
import type { CallReport } from "@/lib/call-reports";
import type { StatusCatalogue } from "@/lib/validation/institute";
import { PhoneIcon } from "lucide-react";

/**
 * The calls filed against one institute, newest first.
 *
 * ⚠ WHY THIS SECTION HAD TO EXIST. `/institutes/[id]` is where `/report`'s
 * institute table sends a reader who taps a name — it is the per-institute,
 * rep-scoped history behind every row of that table. It already showed the
 * VISITS, the follow-up owed, and the status journey of BOTH tracks; what it
 * never showed was the calls themselves. So a call that moved the institute's
 * call status appeared in the timeline as a status change with no way to read
 * what was actually said, and a call that changed no status left no trace on
 * the page at all. The remarks — `call_notes` — were reachable only from
 * `/review/[id]?kind=call`, which is staff-only, so the rep who made the call
 * could not read their own note back.
 *
 * ONE READ, REUSED, NOT A NEW ONE. `listCallReports({ institute })` already
 * took an institute filter and already selected every column below; this is
 * that function pointed at one school. Scoping is RLS's, through
 * `follow_up_tasks_select` — which reaches the institute and asks
 * `supervises(registered_by)` — so a rep sees the calls on their own
 * institutes and nobody else's, exactly as they see the visits.
 *
 * FILED CALLS ONLY. `listCallReports()` requires `reported_at is not null`, so
 * a task that is still a PROMPT — "ring them on Tuesday" — is not history and
 * does not appear here. Those live under "Follow-up owed" above, which is the
 * screen that owns what is still outstanding. A call appears here the moment it
 * is filed and never moves again.
 *
 * ⚠ THE CALL STATUS TAKES THE CALL CATALOGUE, never the visit one. The two
 * vocabularies start as copies of each other and are admin-editable
 * separately (0070), so a status name is only meaningful against its own list —
 * the same rule `mergeStatusHistories()` carries its `source` field for.
 */
export function CallHistory({
  calls,
  callCatalogue,
}: {
  calls: readonly CallReport[];
  /** The CALL vocabulary — see the note above on why it cannot be the other. */
  callCatalogue: StatusCatalogue;
}) {
  if (calls.length === 0) {
    return (
      <EmptyState
        icon={PhoneIcon}
        title="No calls filed yet"
        description="Calls logged against this institute appear here, with the status they left it at and the remarks recorded on them."
      />
    );
  }

  return (
    <ul className="space-y-2">
      {calls.map((call) => (
        <li
          key={call.id}
          /* The visit list's own idiom, in the warning tone rather than the
             brand one, so the two histories are legible as two tracks on a
             page that interleaves them in the timeline above. */
          className="border-warning bg-card rounded-r-md border-l-2 px-3 py-2"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">Call</p>
              <p className="text-muted-foreground text-xs">
                {call.profiles?.name ?? "Unknown"} ·{" "}
                {formatDateTime(call.reported_at)}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-1.5">
              {/* FO024's spirit on the call track: a filed call says where it
                  left the institute. A null is still possible on rows filed
                  before 0046, so the badge's own "No status yet" is the right
                  answer rather than hiding the call. */}
              <InstituteStatusBadge
                status={call.status_set_to}
                catalogue={callCatalogue}
              />
              {call.outcome && <Badge variant="neutral">{OUTCOMES[call.outcome] ?? call.outcome}</Badge>}
            </div>
          </div>

          {/*
            THE REMARKS, which are the reason this section exists.

            `call_notes` is what the rep wrote when filing; `note` is the older
            column the task itself carried. Both are shown and labelled, rather
            than one being preferred, because a call can legitimately have
            either or both and silently dropping one would lose a rep's own
            words with nothing on screen to say so.
          */}
          {(call.call_notes || call.note) && (
            <dl className="mt-2 space-y-1.5">
              {call.call_notes && (
                <div>
                  <dt className="text-muted-foreground text-xs">Remarks</dt>
                  <dd className="text-sm whitespace-pre-wrap">{call.call_notes}</dd>
                </div>
              )}
              {call.note && (
                <div>
                  <dt className="text-muted-foreground text-xs">Note</dt>
                  <dd className="text-sm whitespace-pre-wrap">{call.note}</dd>
                </div>
              )}
            </dl>
          )}

          {/* The two dates a call can set, shown only when it set one. Both are
              decided by the status it left — see Rule 5 — so an absent date on
              a closed status is correct and not a gap. */}
          {(call.follow_up_date || call.expected_date) && (
            <p className="text-muted-foreground mt-2 text-xs">
              {call.follow_up_date && (
                <>Follow-up {formatDate(call.follow_up_date)}</>
              )}
              {call.follow_up_date && call.expected_date && " · "}
              {call.expected_date && <>Expected {formatDate(call.expected_date)}</>}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** `follow_up_tasks_outcome_valid`'s vocabulary, in words. */
const OUTCOMES: Record<string, string> = {
  done: "Done",
  no_answer: "No answer",
  rescheduled: "Rescheduled",
  cancelled: "Cancelled",
};
