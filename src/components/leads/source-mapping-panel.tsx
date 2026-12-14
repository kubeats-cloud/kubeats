"use client";

import { useMemo, useState, useTransition } from "react";
import {
  RotateCcwIcon,
  SaveIcon,
  SearchIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState } from "@/components/states";
import { FormNotice } from "@/components/form-notice";
import { useOptionSearch } from "@/components/leads/option-search-controls";
import { RepMultiSelect, type RepOption } from "@/components/leads/rep-multi-select";
import { setSourceActive, setSourceReps } from "@/lib/lead-actions";
import type { AdminState } from "@/lib/admin-form-state";
import type { LeadSourceRow } from "@/lib/leads";

/**
 * Sources, and who works each one.
 *
 * `purposes-panel.tsx`'s shape: a list of rows, each with its own multi-select
 * and its own Save, plus one shared notice area. The per-row editor is a
 * separate component for the same reason `PurposeCampusEditor` is — it holds
 * the pending selection, and lifting that into this component would mean one
 * piece of state per row in a parent that re-renders when any row saves.
 *
 * ⚠ UNMAPPED SOURCES ARE HOISTED TO THE TOP, and that is the panel's main job
 * rather than a nicety. A source nobody is mapped to is a bucket of leads no
 * rep can see — the client's "a brand-new SOU not yet mapped is flagged to
 * admin" requirement — and at twenty-three sources it would otherwise be a row
 * somewhere in the middle of a table looking exactly like a mapped one.
 *
 * The mask column is READ-ONLY here. Masking is decided per upload, on the
 * upload form, because the decision belongs to the snapshot; showing it here
 * without letting it be edited is deliberate — this is what the current batch
 * ended up with, and changing it means uploading again. A control here would
 * imply the current rows could be re-masked, which would need an UPDATE path
 * on `leads` that the "no history, replace whole" rule does not want.
 */

/**
 * Which text a source row is searched by.
 *
 * ⚠ MODULE-LEVEL ON PURPOSE. `useOptionSearch` has `toText` in its memo's
 * dependency list — it decides the result — so an inline arrow would be a fresh
 * closure every render and the filter would recompute on each one. The shared
 * hook's own header states the contract; both the other callers keep theirs
 * beside their component too.
 */
const sourceName = (source: LeadSourceRow) => source.name;

function SourceRepsEditor({
  source,
  reps,
  onResult,
}: {
  source: LeadSourceRow;
  reps: RepOption[];
  onResult: (state: AdminState) => void;
}) {
  const [repIds, setRepIds] = useState(source.repIds);
  const [saving, startSaving] = useTransition();

  // Compared as sets rather than by joining: the picker appends in click order,
  // so a rep ticked and unticked and ticked again would otherwise look like a
  // change when the selection is identical.
  const unchanged =
    repIds.length === source.repIds.length &&
    repIds.every((id) => source.repIds.includes(id));

  return (
    <div className="flex min-w-[14rem] flex-col gap-2">
      <RepMultiSelect
        reps={reps}
        repIds={repIds}
        disabled={saving}
        onChange={setRepIds}
      />
      <Button
        type="button"
        variant="outline"
        className="h-9"
        disabled={saving || unchanged}
        onClick={() =>
          startSaving(async () => {
            onResult(await setSourceReps(source.name, repIds));
          })
        }
      >
        <SaveIcon className="size-4" aria-hidden />
        {saving ? "Saving…" : "Save reps"}
      </Button>
    </div>
  );
}

export function SourceMappingPanel({
  sources,
  reps,
}: {
  sources: LeadSourceRow[];
  reps: RepOption[];
}) {
  /*
   * ONE NOTICE FOR THE WHOLE PANEL, not one per row — the same decision
   * `purposes-panel.tsx` records: the list re-sorts when a source is mapped or
   * retired, so a message pinned to the row it came from would move out from
   * under the admin's thumb.
   */
  const [state, setState] = useState<AdminState | null>(null);
  const [retiring, startRetiring] = useTransition();

  const names = new Map(reps.map((rep) => [rep.id, rep.name]));

  // Unmapped first, then retired last, then by name. Three keys rather than one
  // because the two exceptional states are the reasons to look at this table.
  // Memoised because the search hook below filters off this array's IDENTITY:
  // a fresh sort every render would re-filter twenty-three sources on every
  // keystroke and on every row's save.
  const ordered = useMemo(
    () =>
      [...sources].sort((a, b) => {
        const aFlagged = a.isActive && a.repIds.length === 0;
        const bFlagged = b.isActive && b.repIds.length === 0;
        if (aFlagged !== bFlagged) return aFlagged ? -1 : 1;
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
    [sources],
  );

  /*
   * ⚠ THE SEARCH NARROWS THE ROWS AND NOTHING ELSE. It borrows the shared
   * hook's query state and its one substring test — so the admin's two lead
   * screens normalise a term the same way — but NOT `OptionSearchControls`,
   * whose Select all / Deselect all pair means nothing over table rows.
   */
  const sourceSearch = useOptionSearch(ordered, sourceName);

  /*
   * ⚠ COUNTED OFF THE FULL LIST, NOT THE FILTERED ONE. This is a warning about
   * leads nobody can see, so it must say the same number whatever is typed
   * above it — a count that fell to zero as the admin searched for something
   * else would read as the problem having been fixed.
   */
  const unmapped = ordered.filter(
    (source) => source.isActive && source.repIds.length === 0,
  );

  if (sources.length === 0) {
    return (
      <EmptyState
        title="No sources yet"
        description="Upload a Meritto export above. Its SOU column becomes this list, and the mapping you build here is kept for every upload after it."
      />
    );
  }

  return (
    <div className="space-y-3">
      {unmapped.length > 0 && (
        <div
          role="status"
          className="bg-warning-subtle text-warning-subtle-foreground flex items-start gap-2.5 rounded-md px-3 py-2.5 text-sm"
        >
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {unmapped.length === 1
              ? `“${unmapped[0].name}” has no rep mapped to it, so nobody can see its leads.`
              : `${unmapped.length} sources have no rep mapped to them, so nobody can see their leads.`}{" "}
            They are listed first below.
          </p>
        </div>
      )}

      {state?.error && <FormNotice message={state.error} />}
      {state?.ok && state.message && (
        <p
          role="status"
          className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
        >
          {state.message}
        </p>
      )}

      {/*
        The shared strip's INPUT, hand-rolled rather than borrowed, for the
        reason above: the two bulk buttons that come with it have no meaning
        here. Enter is swallowed for the same reason it is there — this sits in
        a card full of Save reps and Retire buttons.
      */}
      <div className="relative">
        <SearchIcon
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          aria-hidden
        />
        <Input
          aria-controls="lead-source-table"
          aria-label="Search sources"
          className="h-11 pl-8"
          placeholder="Search…"
          type="search"
          value={sourceSearch.query}
          onChange={(event) => sourceSearch.setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      </div>

      <Card>
        <CardContent className="p-0">
          <TableFrame tone="secondary" framed={false}>
            <table id="lead-source-table" className="w-full text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2.5 text-left font-medium">
                    Source
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">
                    Leads
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-left font-medium">
                    Reps
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-left font-medium">
                    Contact
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">
                    <span className="sr-only">Retire or restore</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sourceSearch.visible.map((source) => (
                  <tr key={source.name} className="border-border border-t align-top">
                    <td className="px-4 py-3">
                      <p className="font-medium">{source.name}</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {!source.isActive && (
                          <Badge variant="neutral">Retired</Badge>
                        )}
                        {source.isActive && source.repIds.length === 0 && (
                          <Badge variant="warning">No reps</Badge>
                        )}
                        {source.repIds
                          .map((id) => names.get(id))
                          .filter((name): name is string => Boolean(name))
                          .map((name) => (
                            <Badge key={name} variant="secondary">
                              {name}
                            </Badge>
                          ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {source.leadCount.toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-3">
                      {/*
                        Keyed on the saved mapping so a successful save
                        remounts the editor against the new server value.
                        Without it the component keeps its own pending state
                        and the Save button stays enabled against a selection
                        that is already stored — the same remount
                        `PurposeCampusEditor` is given for the same reason.
                      */}
                      <SourceRepsEditor
                        key={`${source.name}:${[...source.repIds].sort().join(",")}`}
                        source={source}
                        reps={reps}
                        onResult={setState}
                      />
                    </td>
                    <td className="px-4 py-3">
                      {source.leadCount === 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : source.masked ? (
                        <Badge variant="danger">Hidden</Badge>
                      ) : (
                        <Badge variant="success">Shown</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-9"
                        disabled={retiring}
                        onClick={() =>
                          startRetiring(async () => {
                            setState(
                              await setSourceActive(
                                source.name,
                                !source.isActive,
                              ),
                            );
                          })
                        }
                      >
                        {source.isActive ? (
                          "Retire"
                        ) : (
                          <>
                            <RotateCcwIcon className="size-4" aria-hidden />
                            Restore
                          </>
                        )}
                      </Button>
                    </td>
                  </tr>
                ))}
                {sourceSearch.visible.length === 0 && (
                  <tr className="border-border border-t">
                    <td
                      colSpan={5}
                      className="text-muted-foreground px-4 py-6 text-center"
                    >
                      No source matches that.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableFrame>
        </CardContent>
      </Card>
    </div>
  );
}
