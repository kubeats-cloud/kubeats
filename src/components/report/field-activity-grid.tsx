"use client";

import { useState } from "react";

import { FieldActivityPanel } from "@/components/report/field-activity-panel";
import { FieldActivityTable } from "@/components/report/field-activity-table";
import type {
  FieldActivityModel,
  FieldDetailScope,
} from "@/lib/field-activity-report";

/**
 * The table and its drill-down, and the one piece of state they share.
 *
 * ⚠ THIS COMPONENT EXISTS ONLY TO HOLD `scope`, and that is worth stating
 * because the obvious alternative is worse. The spec requires that closing the
 * panel leaves the report's filters and scroll position exactly as they were,
 * so the drill-down cannot be a route — and a count deep inside the table has
 * to reach the panel somehow. One `useState` here, a callback down, is the
 * whole mechanism: no context, no store, no URL.
 *
 * ⚠ IT IS THE CLIENT BOUNDARY, AND IT IS DRAWN AS LOW AS IT GOES. Everything
 * above — the box, the summary cards, the filters' server-resolved range — is
 * still server-rendered; only the grid and the sheet ship as client code. The
 * model is plain serialisable data, so crossing the boundary costs the payload
 * and nothing else.
 *
 * `filters` reaches the panel UNCHANGED from the page. A Total drill-down is
 * scoped by the report's own campus and team-lead filters, so the panel's row
 * count equals the figure that was clicked; passing anything else here would
 * make the two disagree, which is the one failure the whole feature is built
 * to avoid.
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
  filters: { campus?: string | null; teamLead?: string | null };
  /** Straight through to the table's frame; see `field-activity-box.tsx`. */
  tableClassName?: string;
}) {
  const [scope, setScope] = useState<FieldDetailScope | null>(null);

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
      />
    </>
  );
}
