"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { campusLabel, type Campus } from "@/lib/campus-display";
import { RepFilterSelect } from "@/components/report/rep-filter-select";
import {
  FIELD_RANGE_LABELS,
  FIELD_RANGE_PRESETS,
  joinRepIds,
  type FieldRangePreset,
} from "@/lib/field-activity-report";

const ALL = "all";

interface Option {
  id: string;
  name: string;
}

/**
 * The Daily Field Activity report's own filter bar: a quick range, From/To,
 * Campus, Team Lead and Representative, with Apply and Clear.
 *
 * ⚠ REPRESENTATIVE IS A MULTI-SELECT AND RIDES ALONGSIDE THE OTHER FOUR,
 * never instead of them. A reader narrows to a campus, a team and then three
 * named people, and the RPC applies all three clauses together — so
 * `fa_campus`, `fa_tl` and `fa_rep` are independent and a rep ticked outside
 * the chosen team simply contributes nothing. That is also why the rep list
 * handed down here is already narrowed by both: an option that can only come
 * back empty is worse than an absent one.
 *
 * ⚠ `fa_rep` IS A COMMA LIST, WRITTEN BY `joinRepIds()` AND READ BY
 * `parseRepIds()`. One spelling, two ends, so the page and the two export
 * routes cannot disagree about what an empty selection means.
 *
 * ⚠ EVERY PARAMETER IS `fa_`-PREFIXED, and that is a correctness requirement
 * rather than a naming preference. Five reports share one URL on `/activity`,
 * and `activity-tab.test.ts` asserts the five parameter sets are pairwise
 * DISJOINT — a bare `from`/`to` here would be the Institute-Wise report's own
 * range, so applying a month to this table would silently re-filter that one
 * too.
 *
 * ⚠ FROM/TO ARE ENABLED ONLY UNDER "Custom range", and the reason it is local
 * state rather than a server round trip is the one that matters: with the
 * inputs gated on the APPLIED preset, choosing "Custom range" would need an
 * Apply before the dates could even be typed, and then a second Apply to
 * submit them. Gating on the DRAFT preset makes it one interaction. The server
 * still decides what the dates mean — `resolveFieldRange()` ignores from/to
 * for every preset but `custom`, so a stale `fa_from` left on the URL cannot
 * override "This month".
 *
 * APPLY ON A BUTTON, NOT ON CHANGE — the same decision, for the same reason,
 * as `CallActivityFilters`: a reader picking a range one field at a time must
 * not refetch a 31-column table on every keystroke. Enter in any field submits
 * the same `<form>` and runs the identical handler, so the keyboard and the
 * button cannot drift apart.
 *
 * SERVER-SIDE FILTERING, STILL. Apply is a `router.push()`; nothing here hides
 * a row that already arrived. `activity/page.tsx` re-reads these params and
 * calls `field_activity_report()` again with them.
 *
 * ⚠ THE HIDDEN FILTERS ARE NOT THE GUARD. Campus and Team Lead are hidden
 * from a team lead because neither narrows anything they can see — their reps
 * are one team, and `supervises()` inside the RPC has already restricted the
 * rows. Hiding a control is a tidiness decision; the boundary is the RPC's,
 * and the integration suite proves a team lead passing another lead's id gets
 * an empty grid rather than that lead's team.
 */
export function FieldActivityFilters({
  preset,
  from,
  to,
  campuses,
  campus,
  teamLeads,
  teamLead,
  reps,
  repIds,
  showCampus,
  showTeamLead,
  basePath = "/activity",
  extraParams,
}: {
  preset: FieldRangePreset;
  from: string;
  to: string;
  /** The campuses this reader may choose between. */
  campuses: Campus[];
  campus: string;
  /** Every team lead, for an admin. Empty for anybody else. */
  teamLeads: Option[];
  teamLead: string;
  /**
   * The reps in scope — a team lead's own, already narrowed by RLS, and
   * narrowed again by the APPLIED Campus and Team Lead filters so the picker
   * cannot offer a rep the grid would then refuse to return.
   */
  reps: Option[];
  /**
   * The ticked rep ids. EMPTY IS THE DEFAULT and means every rep in scope —
   * "All Representatives" — never an empty report.
   */
  repIds: string[];
  /** Hidden for a team lead: one campus is not a choice. */
  showCampus: boolean;
  /** Admin only: a team lead does not pick between teams. */
  showTeamLead: boolean;
  basePath?: string;
  /**
   * Forced onto the URL after the self-merge below. `{ tab: "field" }`, so
   * applying a filter lands back on this card even when the browser's `?tab=`
   * is stale — the active card is local React state, which can drift from the
   * URL between card switches, so every outgoing link restates its own
   * identity rather than trusting it.
   */
  extraParams?: Record<string, string>;
}) {
  const router = useRouter();
  const params = useSearchParams();

  const [draftPreset, setDraftPreset] = useState<FieldRangePreset>(preset);
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const [draftCampus, setDraftCampus] = useState(campus);
  const [draftLead, setDraftLead] = useState(teamLead);
  /*
   * ⚠ A DRAFT ARRAY, APPLIED ON THE BUTTON LIKE EVERY OTHER FILTER. Ticking a
   * rep must not refetch a 95-column table, which is the whole reason this bar
   * has an Apply at all — and comparing three reps is three ticks, so applying
   * on change would be three full reloads to ask one question.
   */
  const [draftReps, setDraftReps] = useState<string[]>(repIds);

  const custom = draftPreset === "custom";

  /** Filters the reader has actually applied, for Clear's own label. */
  const activeCount =
    [campus, teamLead].filter((v) => v !== "").length +
    // One filter however many reps are in it: "Clear 2 filters" counts the
    // CONTROLS a reader has narrowed by, not the values inside them.
    (repIds.length > 0 ? 1 : 0);

  function navigate(next: {
    preset: FieldRangePreset;
    from: string;
    to: string;
    campus: string;
    teamLead: string;
    reps: string[];
  }) {
    const search = new URLSearchParams(params.toString());
    const set = (key: string, value: string) => {
      if (!value.trim()) search.delete(key);
      else search.set(key, value.trim());
    };

    set("fa_range", next.preset);
    /*
     * The dates go on the URL ONLY under `custom`. A preset computes its own
     * pair server-side, so carrying stale ones would make a shared link say
     * "This month" beside two dates from last March — true in effect, because
     * the server ignores them, and confusing to read.
     */
    if (next.preset === "custom") {
      set("fa_from", next.from);
      set("fa_to", next.to);
    } else {
      search.delete("fa_from");
      search.delete("fa_to");
    }
    set("fa_campus", next.campus);
    set("fa_tl", next.teamLead);
    /*
     * ⚠ COMMA-JOINED, AND THE KEY IS DELETED WHEN NOTHING IS TICKED.
     * `joinRepIds()` returns null for an empty selection and `set()` deletes a
     * blank value, so "All Representatives" leaves `fa_rep` off the URL
     * entirely rather than writing `fa_rep=` — one spelling of the default, so
     * the page and both export routes cannot read it two ways.
     * `parseRepIds()` on the server is the other end of this.
     */
    set("fa_rep", joinRepIds(next.reps) ?? "");

    for (const [key, value] of Object.entries(extraParams ?? {})) {
      search.set(key, value);
    }
    const query = search.toString();
    router.push(query ? `${basePath}?${query}` : basePath, { scroll: false });
  }

  function clear() {
    setDraftPreset("this_month");
    setDraftFrom("");
    setDraftTo("");
    setDraftCampus("");
    setDraftLead("");
    setDraftReps([]);
    navigate({
      preset: "this_month",
      from: "",
      to: "",
      campus: "",
      teamLead: "",
      reps: [],
    });
  }

  return (
    <Card className="mb-4 p-4 md:p-5">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          navigate({
            preset: draftPreset,
            from: draftFrom,
            to: draftTo,
            campus: draftCampus,
            teamLead: draftLead,
            reps: draftReps,
          });
        }}
      >
        <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
          <Field label="Quick range" htmlFor="fa-range">
            <Select
              value={draftPreset}
              onValueChange={(v) => setDraftPreset(v as FieldRangePreset)}
            >
              <SelectTrigger id="fa-range" className="h-10 w-full" aria-label="Quick range">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FIELD_RANGE_PRESETS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {FIELD_RANGE_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {/*
            Disabled rather than hidden under a preset: a control that vanishes
            makes the reader wonder whether the report still has a date range
            at all, while a greyed one says "this is computed for you". The
            `min` is the same floor `MIN_FIELD_YEAR` enforces on the server, so
            a date picker discourages the two-digit year the server would then
            have to reject.
          */}
          <Field label="From" htmlFor="fa-from">
            <Input
              id="fa-from"
              type="date"
              className="h-10"
              min="2000-01-01"
              value={draftFrom}
              disabled={!custom}
              onChange={(e) => setDraftFrom(e.target.value)}
              aria-label="From date"
            />
          </Field>

          <Field label="To" htmlFor="fa-to">
            <Input
              id="fa-to"
              type="date"
              className="h-10"
              min="2000-01-01"
              value={draftTo}
              disabled={!custom}
              onChange={(e) => setDraftTo(e.target.value)}
              aria-label="To date"
            />
          </Field>

          {showCampus && campuses.length > 1 && (
            <Field label="Campus" htmlFor="fa-campus">
              <Select
                value={draftCampus || ALL}
                onValueChange={(v) => setDraftCampus(v === ALL ? "" : v)}
              >
                <SelectTrigger id="fa-campus" className="h-10 w-full" aria-label="Campus">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All campuses</SelectItem>
                  {campuses.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {campusLabel(entry)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          {showTeamLead && (
            <Field label="Team Lead" htmlFor="fa-tl">
              <Select
                value={draftLead || ALL}
                onValueChange={(v) => setDraftLead(v === ALL ? "" : v)}
              >
                <SelectTrigger id="fa-tl" className="h-10 w-full" aria-label="Team Lead">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All team leads</SelectItem>
                  {teamLeads.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          {/*
            ⚠ A MULTI-SELECT, NOT A `<Select>`, AND IT IS ID-KEYED. Two reps
            can share a name in a five-campus team, so the control is keyed on
            `profiles.id` throughout — `rep-filter-select.tsx` explains why
            `FilterMultiSelect` could not be reused and was not widened. It
            stays open while reps are ticked, has its own search and
            Select all / Deselect all above eight options, and becomes a bottom
            sheet below `md`.
          */}
          <Field label="Representative" htmlFor="fa-rep">
            <RepFilterSelect
              id="fa-rep"
              options={reps}
              selected={draftReps}
              onChange={setDraftReps}
            />
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {(activeCount > 0 || preset !== "this_month") && (
            <Button type="button" variant="ghost" className="h-9" onClick={clear}>
              {activeCount > 0
                ? `Clear ${activeCount} filter${activeCount === 1 ? "" : "s"}`
                : "Clear"}
            </Button>
          )}
          {/* Submit, not onClick: Enter in any field runs this same handler,
              so the keyboard and the button are one path. */}
          <Button type="submit" className="h-9">
            Apply
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-muted-foreground text-xs font-medium">
        {label}
      </Label>
      {children}
    </div>
  );
}
