import { formatDate, formatDateTime } from "@/lib/dates";
import { EmptyState } from "@/components/states";
import type { StudentLeadHistoryEntry } from "@/lib/student-leads";

/**
 * One lead's activity history, newest first.
 *
 * `StatusTimeline`'s shape (institutes/status-timeline.tsx): a border for the
 * rail, a rounded span for each dot, no timeline library and nothing a card
 * and a badge could not already do. Newest first because the top of the list
 * is where the lead stands today, which is what somebody opening the page is
 * actually asking; the history below it is context.
 *
 * ⚠ IT RENDERS WHAT THE HISTORY SAYS, NOT WHAT THE CATALOGUE SAYS NOW.
 * `record_student_lead_change()` (0088) resolves a status, sub-status,
 * programme or rep to its NAME at write time and stores that, precisely so a
 * later rename cannot rewrite what happened. So this component takes no
 * catalogue and does no lookups — if it did, a renamed status would retroact
 * through every past entry and the audit trail would stop being one.
 *
 * A SERVER COMPONENT. There is no state, no interaction and nothing to
 * remember, so it costs the bundle nothing.
 */

/**
 * What each change_type is called on screen.
 *
 * ⚠ A `Record` OVER THE CHECK'S OWN VOCABULARY, so TypeScript forces an entry
 * for every type `student_lead_history_type_valid` admits — the reason
 * `CLIENT_HEADINGS` in `validation/lead.ts` is typed the same way. A type
 * added to the constraint with no label here would otherwise surface as
 * "undefined" in front of a rep reading their own record.
 */
const LABEL: Record<string, string> = {
  created: "Lead added",
  status: "Status",
  sub_status: "Sub status",
  follow_up_date: "Follow-up date",
  remarks: "Remarks",
  program: "Program",
  reassigned: "Reassigned",
  student_name: "Name",
  mobile: "Mobile",
  email: "Email",
};

/**
 * The dot's colour.
 *
 * A status change is the one that changes what is OWED, so it is the only one
 * in brand colour; everything else is a detail and reads as one. Deliberately
 * NOT the status's own tone: this is a list of events, and colouring each row
 * by the outcome it moved to would make the rail a second, competing status
 * display.
 */
const DOT: Record<string, string> = {
  created: "bg-primary",
  status: "bg-primary",
  reassigned: "bg-warning",
};

/** "2026-12-06" reads as a date; everything else is printed as written. */
function renderValue(changeType: string, value: string | null): string {
  if (value === null || value === "") return "—";
  if (changeType === "follow_up_date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return formatDate(value);
  }
  return value;
}

export function StudentLeadTimeline({
  entries,
}: {
  entries: readonly StudentLeadHistoryEntry[];
}) {
  if (entries.length === 0) {
    return (
      <EmptyState
        title="Nothing recorded yet"
        description="Every status change, follow-up date and remark will be listed here as it happens."
      />
    );
  }

  return (
    <ol className="border-border ml-1 space-y-4 border-l pl-5">
      {entries.map((entry) => (
        <li key={entry.id} className="relative">
          <span
            aria-hidden
            className={`absolute top-1.5 -left-[1.4375rem] size-2.5 rounded-full ${
              DOT[entry.changeType] ?? "bg-neutral"
            }`}
          />
          <p className="text-sm">
            <span className="font-medium">
              {LABEL[entry.changeType] ?? entry.changeType}
            </span>
            {entry.changeType !== "created" && (
              <>
                {": "}
                <span className="text-muted-foreground">
                  {renderValue(entry.changeType, entry.oldValue)}
                </span>
                {" → "}
                <span>{renderValue(entry.changeType, entry.newValue)}</span>
              </>
            )}
            {entry.changeType === "created" && entry.newValue && (
              <span className="text-muted-foreground"> at {entry.newValue}</span>
            )}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {/* The actor can be null: `student_lead_history.actor` has no
                foreign key (0058's rule — an audit row must survive the
                profile being deleted), so a departed colleague's name is
                simply no longer resolvable. "Unknown" is honest; inventing one
                would not be. */}
            {entry.actorName ?? "Unknown"} · {formatDateTime(entry.changedAt)}
          </p>
        </li>
      ))}
    </ol>
  );
}
