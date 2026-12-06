"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterMultiSelect } from "@/components/leads/filter-multi-select";
import {
  emptyStudentLeadFilters,
  studentLeadHref,
  studentLeadParams,
  studentLeadFiltersActive,
  type StudentLeadFilters,
  type StudentLeadSort,
} from "@/lib/student-lead-table";
import type { StudentLeadCatalogue } from "@/lib/validation/student-lead";

/**
 * The student-lead filters: a search box, four multi-selects and a date range.
 *
 * ⚠ THEY WRITE THE URL RATHER THAN FILTERING IN MEMORY, and here that is not
 * merely forced by the pagination (as it is on `/leads`) — it is forced by the
 * data. `student_leads` grows for ever, so the page never holds more than
 * fifteen rows and a browser-side filter would narrow one page and leave the
 * rest untouched: the classic bug where searching finds nothing because the
 * match is on page four. The URL is the single statement of what is being
 * looked at, which also makes a filtered view bookmarkable and sendable.
 *
 * ⚠ THE OPTIONS COME FROM THE CONFIGURED CATALOGUES, NOT FROM THE ROWS ON
 * SCREEN — the sharpest difference from `leads-filters.tsx`, which derives
 * every option with `distinctSorted()` over the loaded snapshot. That is right
 * there and would be actively broken here: a filter whose options are taken
 * from the current page cannot be used to find the rows that are NOT on it.
 * Programme, status and sub-status are admin-configured lists (0087), so the
 * panel offers what an admin configured and the query does the finding.
 *
 * ⚠ `FilterMultiSelect` TAKES AND RETURNS DISPLAY STRINGS, and this module
 * maps them to ids rather than changing that component. It is load-bearing for
 * `/leads` and its twelve controls; widening it to a `{value,label}` shape for
 * one caller would be a change to a working control for the convenience of a
 * new one. The two maps below are the whole cost, and they are built with
 * `useMemo` so a re-render does not rebuild them.
 *
 * ⚠ AND THE SUB-STATUS LIST IS NOT NARROWED BY THE CHOSEN STATUS. On the FORM
 * it is — a sub-status must belong to the status being saved. On a FILTER it
 * must not: "show me everything sitting at Requested Callback" is a question a
 * rep asks without having ticked Contacted first, and narrowing the options
 * would make that question unaskable. Two controls, two rules, deliberately.
 */
/** A staff-only filter's options: campuses, reps or team leads. */
export interface StaffFilterOption {
  id: string;
  name: string;
}

export function StudentLeadsFilters({
  filters,
  sort,
  catalogue,
  matched,
  campuses = [],
  reps = [],
  teamLeads = [],
}: {
  filters: StudentLeadFilters;
  sort: StudentLeadSort;
  catalogue: StudentLeadCatalogue;
  /** How many leads the current filters match, across every page. */
  matched: number;
  /*
   * ⚠ THE THREE BELOW ARE STAFF-ONLY AND DEFAULT TO EMPTY, which is how a
   * rep gets no control rather than an empty one. Their list is their own, so
   * a campus or rep filter would narrow one person's pipeline to itself —
   * a control that can only ever be a no-op. The page passes them only for a
   * supervisor; `student_leads_select` is what actually decides the rows
   * either way.
   */
  campuses?: StaffFilterOption[];
  reps?: StaffFilterOption[];
  teamLeads?: StaffFilterOption[];
}) {
  const router = useRouter();
  const [q, setQ] = useState(filters.q);

  /*
   * Name -> id and id -> name, for the three catalogue filters. Built once per
   * catalogue rather than per render, and per FIELD rather than one shared map
   * — a programme and a status may legitimately share a name, and a single map
   * would let one shadow the other.
   */
  const maps = useMemo(() => {
    const build = (rows: readonly { id: string; name: string }[]) => ({
      names: rows.map((row) => row.name),
      toId: new Map(rows.map((row) => [row.name, row.id])),
      toName: new Map(rows.map((row) => [row.id, row.name])),
    });
    return {
      programs: build(catalogue.programs),
      statuses: build(catalogue.statuses),
      subStatuses: build(catalogue.subStatuses),
      campuses: build(campuses),
      reps: build(reps),
      teamLeads: build(teamLeads),
    };
  }, [catalogue, campuses, reps, teamLeads]);

  /** Apply a change to one field, keeping everything else, back to page 1. */
  const go = (next: Partial<StudentLeadFilters>) => {
    const merged = { ...filters, ...next };
    // Page 1 always: a narrowed list has fewer pages, and landing on page four
    // of a two-page result shows an empty table that reads as "no matches".
    router.push(studentLeadHref(studentLeadParams(merged, sort), 1));
  };

  const pick = (
    map: { toId: Map<string, string>; toName: Map<string, string> },
    ids: string[],
  ) => ({
    // A selected id whose name is gone — the row was retired between the
    // render and the tap — is dropped from the trigger rather than shown as a
    // uuid. It stays in the URL, so the query still means what the reader
    // asked for.
    selected: ids.map((id) => map.toName.get(id)).filter((v): v is string => !!v),
    onChange: (names: string[]) =>
      names.map((name) => map.toId.get(name)).filter((v): v is string => !!v),
  });

  const campusPick = pick(maps.campuses, filters.campusIds);
  const repPick = pick(maps.reps, filters.repIds);
  const teamLeadPick = pick(maps.teamLeads, filters.teamLeadIds);
  const programPick = pick(maps.programs, filters.programIds);
  const statusPick = pick(maps.statuses, filters.statusIds);
  const subStatusPick = pick(maps.subStatuses, filters.subStatusIds);

  const active = studentLeadFiltersActive(filters);

  return (
    <div className="space-y-3">
      {/* The search submits on Enter and on the button, not on every
          keystroke: each change is a server round trip and a history entry,
          and a per-character push would make the back button useless. */}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          go({ q: q.trim() });
        }}
      >
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor="student-lead-search">Search</Label>
          <div className="relative">
            <SearchIcon
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
              aria-hidden
            />
            <Input
              id="student-lead-search"
              className="h-11 pl-8"
              placeholder="Name or mobile"
              maxLength={120}
              value={q}
              onChange={(event) => setQ(event.target.value)}
            />
          </div>
        </div>
        <Button type="submit" variant="outline" className="h-11">
          Search
        </Button>
      </form>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label>Program</Label>
          <FilterMultiSelect
            label="Programs"
            options={maps.programs.names}
            selected={programPick.selected}
            onChange={(names) => go({ programIds: programPick.onChange(names) })}
          />
        </div>

        <div className="space-y-2">
          <Label>Status</Label>
          <FilterMultiSelect
            label="Statuses"
            options={maps.statuses.names}
            selected={statusPick.selected}
            onChange={(names) => go({ statusIds: statusPick.onChange(names) })}
          />
        </div>

        <div className="space-y-2">
          <Label>Sub Status</Label>
          <FilterMultiSelect
            label="Sub statuses"
            options={maps.subStatuses.names}
            selected={subStatusPick.selected}
            onChange={(names) =>
              go({ subStatusIds: subStatusPick.onChange(names) })
            }
          />
        </div>

        {/*
          Open / Closed filters on the CATEGORY, not on a list of status names
          the page resolved for itself — so an admin adding a status gets it in
          the right bucket with no deploy. The two labels are fixed because the
          category vocabulary is: `lead_statuses_category_valid` admits exactly
          these two.
        */}
        <div className="space-y-2">
          <Label>Open / Closed</Label>
          <FilterMultiSelect
            label="Categories"
            options={["Open", "Closed"]}
            selected={filters.categories.map((c) =>
              c === "open" ? "Open" : "Closed",
            )}
            onChange={(names) =>
              go({ categories: names.map((n) => n.toLowerCase()) })
            }
          />
        </div>
      </div>

      {/*
        The supervisor's row, rendered only when the page passes options. It
        sits ABOVE the shared filters because "whose leads am I looking at" is
        the question a supervisor answers first, and the programme and status
        filters are then read inside that answer.
      */}
      {(campuses.length > 0 || reps.length > 0 || teamLeads.length > 0) && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {campuses.length > 0 && (
            <div className="space-y-2">
              <Label>Campus</Label>
              <FilterMultiSelect
                label="Campuses"
                options={maps.campuses.names}
                selected={campusPick.selected}
                onChange={(names) => go({ campusIds: campusPick.onChange(names) })}
              />
            </div>
          )}
          {teamLeads.length > 0 && (
            <div className="space-y-2">
              <Label>Team lead</Label>
              <FilterMultiSelect
                label="Team leads"
                options={maps.teamLeads.names}
                selected={teamLeadPick.selected}
                onChange={(names) =>
                  go({ teamLeadIds: teamLeadPick.onChange(names) })
                }
              />
            </div>
          )}
          {reps.length > 0 && (
            <div className="space-y-2">
              <Label>Rep</Label>
              <FilterMultiSelect
                label="Reps"
                options={maps.reps.names}
                selected={repPick.selected}
                onChange={(names) => go({ repIds: repPick.onChange(names) })}
              />
            </div>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label htmlFor="student-lead-from">Follow-up from</Label>
          <Input
            id="student-lead-from"
            type="date"
            className="h-11"
            value={filters.from ?? ""}
            onChange={(event) => go({ from: event.target.value || null })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="student-lead-to">Follow-up to</Label>
          <Input
            id="student-lead-to"
            type="date"
            className="h-11"
            value={filters.to ?? ""}
            onChange={(event) => go({ to: event.target.value || null })}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm" role="status">
          {matched.toLocaleString("en-IN")}{" "}
          {matched === 1 ? "lead" : "leads"}
          {active ? " match these filters" : " in total"}
        </p>
        {active && (
          <Button
            type="button"
            variant="ghost"
            className="h-9"
            onClick={() => {
              setQ("");
              router.push(
                studentLeadHref(studentLeadParams(emptyStudentLeadFilters(), sort), 1),
              );
            }}
          >
            <XIcon className="size-4" aria-hidden />
            Clear all
          </Button>
        )}
      </div>
    </div>
  );
}
