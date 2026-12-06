"use client";

import { useState } from "react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { TargetProgramTable } from "@/components/leads/target-program-table";
import {
  INITIAL_EXPAND,
  collapseAll,
  expandAll,
  repSectionKey,
  repSummaryLine,
} from "@/lib/lead-target-report";
import type { LeadTargetRep } from "@/lib/lead-targets";

/**
 * One collapsible card per rep, and the two controls that fold them all.
 *
 * ⚠ EXPAND ALL DOES NOT REACH INTO EACH CARD — IT CHANGES THE DEFAULT AND
 * REMOUNTS THEM. `CollapsibleSection` is deliberately UNCONTROLLED: its header
 * says one bit of state inside, `defaultCollapsed` deciding only how it reads
 * at first, "so the component stays uncontrolled and no effect has to chase a
 * changing prop" — and three other screens rely on that. Giving it a controlled
 * mode for this report would put exactly the prop-chasing effect its header
 * refuses into a shared component.
 *
 * So the state here is a default plus a GENERATION; both controls bump the
 * generation, the React key changes, every card remounts and mounts the new
 * way. Per-card toggling then works locally as before until the next Expand
 * All. It is the remount-to-reset trick `source-mapping-panel.tsx` and
 * `leads-filters.tsx` both use, applied to a list rather than to a row.
 * `lead-target-report.ts` holds the three pure functions so the behaviour is
 * testable without a DOM, which this project has none of.
 *
 * ⚠ AND THE DEFAULT IS EXPANDED, which is a PRINT decision rather than a taste
 * one. `CollapsibleSection` hides its children with the `hidden` attribute, and
 * `[hidden] { display: none }` is honoured by the printer — so a collapsed card
 * is ABSENT from the PDF rather than folded in it. Defaulting to collapsed
 * would make the obvious "open the report, press Print" produce a document with
 * two summary cards and no tables at all.
 *
 * The default alone was never enough, though: it says nothing about a reader
 * who presses Collapse All and THEN prints. `data-print-expand` on each card
 * below, and the `@media print` rule it selects, is the half that covers
 * that — so the two together mean a printout is complete whatever the control
 * has been set to.
 */
export function TargetRepList({ reps }: { reps: LeadTargetRep[] }) {
  const [state, setState] = useState(INITIAL_EXPAND);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold">
          {reps.length} {reps.length === 1 ? "Representative" : "Representatives"}
        </p>
        {/*
          `no-print`: on paper every card is already open (see the header) and
          two buttons offering to fold them are furniture.
        */}
        <div className="no-print flex gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-9"
            onClick={() => setState(expandAll)}
          >
            <ChevronsUpDownIcon className="size-4" aria-hidden />
            Expand All
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-9"
            onClick={() => setState(collapseAll)}
          >
            <ChevronsDownUpIcon className="size-4" aria-hidden />
            Collapse All
          </Button>
        </div>
      </div>

      {reps.map((rep) => (
        /*
          ⚠ `data-print-block` PER CARD. The `@media print` block in globals.css
          keeps a marked element off a page break, so a rep's table is not split
          with its heading on one sheet and its numbers on the next. It is on the
          CARD rather than on the table because the name and the summary line
          are the half that makes the numbers legible.
        */
        <Card key={rep.repId} data-print-block>
          <CardContent className="space-y-3 pt-6">
            <div className="min-w-0">
              <p className="font-semibold">{rep.repName}</p>
              <p className="text-muted-foreground text-xs">
                {repSummaryLine(rep)}
              </p>
            </div>

            {/*
              The toggle's own button carries the chevron and sits under the
              name rather than on it: `CollapsibleSection` owns that button, and
              making the whole header row the control would mean changing a
              component three other screens share.

              ⚠ `data-print-expand` IS WHAT MAKES A COLLAPSED CARD PRINT.
              `CollapsibleSection` hides its children with the `hidden`
              ATTRIBUTE, which is `display: none` to a printer exactly as it is
              to a screen — so without this wrapper a reader who presses
              Collapse All and then Print gets rep names and no tables, with
              nothing on the sheet to say a table was ever there. The `@media
              print` rule in globals.css un-hides it, scoped to this attribute
              so the dozens of other `hidden` elements in the app stay hidden.
              The expanded DEFAULT (`INITIAL_EXPAND`) is the other half of the
              same guarantee; this is the half that survives the control being
              touched.
            */}
            <div data-print-expand>
              <CollapsibleSection
                key={repSectionKey(rep.repId, state)}
                label={`${rep.repName}'s programmes`}
                defaultCollapsed={state.collapsed}
                showLabel="Show programmes"
                hideLabel="Hide programmes"
              >
                <TargetProgramTable rep={rep} />
              </CollapsibleSection>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
