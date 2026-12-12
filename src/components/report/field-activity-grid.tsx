"use client";

import { useState } from "react";

import { FieldActivityPanel } from "@/components/report/field-activity-panel";
import { FieldActivityTable } from "@/components/report/field-activity-table";
import { VisitReportDialog } from "@/components/report/visit-report-dialog";
import type {
  FieldActivityModel,
  FieldDetailScope,
} from "@/lib/field-activity-report";

/**
 * The table and its drill-down, and the one piece of state they share.
 *
 * ⚠ THIS COMPONENT EXISTS ONLY TO HOLD THE TWO PIECES OF OPEN STATE, and that
 * is worth stating because the obvious alternative is worse. The spec requires
 * that closing either overlay leaves the report's filters and scroll position
 * exactly as they were, so neither the drill-down nor the report it opens can
 * be a route — and a count deep inside the table has to reach the panel
 * somehow. Two `useState`s here and a callback down each is the whole
 * mechanism: no context, no store, no URL.
 *
 * ⚠ THE REPORT IS OWNED HERE AND NOT BY THE PANEL, which is the one thing to
 * get right. The panel is the Sheet's own child, so a dialog rendered inside
 * it would share the Sheet's fate; owning the visit id a level up means the
 * report layers OVER the panel and closing it reveals the panel exactly as it
 * was — same rows, same search, same page. Opening visit 1, closing it and
 * opening visit 2 only swaps `report`, so nothing above refetches and the
 * table never re-renders from the server.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. Everything
 * above — the box, the summary cards, the filters' server-resolved range — is
 * still server-rendered; only the grid and the sheet ship as client code. The
 * model is plain serialisable data, so crossing the boundary costs the payload
 * and nothing else.
 *
 * `filters` reaches the panel UNCHANGED from the page. A Total drill-down is
 * scoped by the report's own campus, team-lead AND rep filters, so the panel's
 * row count equals the figure that was clicked; passing anything else here
 * would make the two disagree, which is the one failure the whole feature is
 * built to avoid.
 *
 * ⚠ `repIds` IS THE THIRD OF THE THREE AND IS THE EASIEST TO FORGET. It is a
 * multi-select, so the grand total is summed over the ticked reps alone; a
 * panel handed only the campus and the team lead would list every rep in scope
 * and contradict the number it opened from. Nothing here reads it — it is
 * carried straight through to `getFieldActivityDetail()`, which hands it to
 * `p_reps`.
 */
export function FieldActivityGrid({
  model,
  today,
  caption,
  filters,
  tableClassName,
}: {
  model: FieldActivityModel;
  /** The Asia/Kolkata calendar day, resolved on the server. */
  today: string;
  caption: string;
  filters: {
    campus?: string | null;
    teamLead?: string | null;
    repIds?: readonly string[];
  };
  /** Straight through to the table's frame; see `field-activity-box.tsx`. */
  tableClassName?: string;
}) {
  const [scope, setScope] = useState<FieldDetailScope | null>(null);
  /** The visit whose full report is open over the panel, or null. */
  const [report, setReport] = useState<string | null>(null);

  return (
    <>
      <FieldActivityTable
        model={model}
        today={today}
        caption={caption}
        onOpen={setScope}
        className={tableClassName}
      />
      <FieldActivityPanel
        scope={scope}
        filters={filters}
        onClose={() => setScope(null)}
        onViewReport={setReport}
      />
      <VisitReportDialog visitId={report} onClose={() => setReport(null)} />
    </>
  );
}
