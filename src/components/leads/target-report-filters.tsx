"use client";

import { useState } from "react";
import Link from "next/link";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { CampusFilter } from "@/components/campus-filter";
import { type Campus } from "@/lib/campus-display";
import {
  TARGET_PARAM,
  clearedTargetReportHref,
  type TargetReportFilterValues,
} from "@/lib/lead-target-report";
import {
  MAX_ADMISSION_YEAR,
  MIN_ADMISSION_YEAR,
} from "@/lib/validation/lead-target";

/**
 * The five filters.
 *
 * ⚠ A SERVER-SUBMITTED `<form>`, which is `activity-filters.tsx`'s pattern and
 * is here for its reason: the report is read on the SERVER by
 * `lead_target_achievement()`, so the filters have to reach a server render,
 * and a GET form does that with an Apply button and no router. The alternative
 * — navigate on every change — fires a database read per keystroke of the year
 * field and per click of five controls, three of which a reader usually sets
 * together before they want to see anything.
 *
 * ⚠ EXCEPT THE REP PICKER, WHICH IS A COMBOBOX BEHIND A HIDDEN INPUT. At
 * forty-seven reps a native `<select>` is a scroll through an unsearchable list
 * — `combobox.tsx`'s header makes that argument — but a Radix-portalled control
 * is not submitted by the form it visually sits in, because it is not inside it
 * in the DOM. So the selection is mirrored into a hidden field, which is the
 * arrangement `target-statuses-panel.tsx` records at length. This is the only
 * control here that needs it: campus, team lead and programme are native
 * selects and submit themselves.
 *
 * ⚠ AND IT IS ONLY A VIEW OF WHAT THE READER MAY ALREADY SEE. The RPC is
 * `SECURITY DEFINER` with `public.supervises(pr.id)` as its one boundary, so a
 * team lead's rows are narrowed in SQL whatever this form posts — a crafted
 * `t_rep` for somebody else's rep returns nothing rather than leaking. What the
 * UI adds is not safety but sense: an option that can only ever produce an
 * empty table is an invitation to ask why. Hence `reps` arrives pre-scoped and
 * `CampusFilter` hides itself on a one-campus list, which is a team lead's.
 */
export function TargetReportFilters({
  filters,
  defaultYear,
  reps,
  campuses,
  teamLeads,
  programs,
  years,
}: {
  filters: TargetReportFilterValues;
  defaultYear: number;
  reps: { id: string; name: string }[];
  campuses: Campus[];
  teamLeads: { id: string; name: string }[];
  programs: string[];
  /** Years somebody has set a target for, newest first. */
  years: number[];
}) {
  /*
   * The combobox's own state, mirrored into the hidden input below. Mounted
   * from the URL, which is the only place it can come from: this form is
   * re-rendered by a navigation, so the server's value is always the truth.
   */
  const [rep, setRep] = useState(filters.rep);

  const repOptions: ComboboxOption[] = [
    // "All Representatives" is an OPTION rather than an empty trigger, so
    // clearing the filter is one tap in the same control that set it. The value
    // is "" — the absent parameter — so nothing downstream learns a sentinel.
    { value: "", label: "All Representatives" },
    ...reps.map((entry) => ({ value: entry.id, label: entry.name })),
  ];

  return (
    <form
      action="/leads/report/targets"
      className="no-print bg-card border-border mb-6 grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2 lg:grid-cols-3"
    >
      <label className="grid min-w-0 gap-1">
        <span className="text-muted-foreground text-xs font-medium">
          Admission year
        </span>
        {/*
          ⚠ A NUMBER INPUT WITH A DATALIST, NOT A SELECT, and the pairing is the
          point. The years that have targets are the only years with anything to
          report — `listTargetAdmissionYears()` reads them from the targets table
          because no lead carries an intake year — so offering them is what stops
          a reader picking an empty year and wondering what broke. But a SELECT
          of those years alone would make a year with no targets unaskable, and
          "is 2027 set up yet?" is a reasonable question with a useful answer.
          A datalist suggests without constraining, and costs no JavaScript.
        */}
        <input
          type="number"
          name={TARGET_PARAM.year}
          list="target-year-options"
          inputMode="numeric"
          min={MIN_ADMISSION_YEAR}
          max={MAX_ADMISSION_YEAR}
          step={1}
          defaultValue={filters.year}
          className="bg-card min-h-11 w-full min-w-0 rounded-md border px-2 text-sm"
        />
        <datalist id="target-year-options">
          {years.map((year) => (
            <option key={year} value={year} />
          ))}
        </datalist>
      </label>

      <div className="grid min-w-0 gap-1">
        {/*
          A span rather than a `<Label htmlFor>`: `Combobox` renders its trigger
          with a `useId()`-generated id, so there is no stable id to point at,
          and it carries its own accessible name from `label`. `rep-switcher.tsx`
          is the convention.
        */}
        <span
          aria-hidden
          className="text-muted-foreground text-xs font-medium"
        >
          Representative
        </span>
        <input type="hidden" name={TARGET_PARAM.rep} value={rep} />
        <Combobox
          label="Representative"
          options={repOptions}
          value={rep}
          placeholder="All Representatives"
          searchPlaceholder="Search reps…"
          emptyMessage="No rep matches that."
          onSelect={setRep}
        />
      </div>

      {/*
        Hides itself when there is one campus to choose, which is a team lead's
        list — see its header. `name` puts it in form mode, so it submits as a
        native select rather than writing the URL itself.
      */}
      <CampusFilter
        campuses={campuses}
        name={TARGET_PARAM.campus}
        value={filters.campus}
        label="Campus"
        id="target-campus-filter"
        className="grid min-w-0 gap-1"
      />

      {/*
        ⚠ OFFERED ONLY WHEN THERE IS MORE THAN ONE TO PICK, the same rule
        `CampusFilter` applies to itself. A team lead's own list is themselves,
        and a filter whose only value is "me" narrows nothing — their rows are
        already `supervises()`-scoped in the RPC.
      */}
      {teamLeads.length > 1 && (
        <label className="grid min-w-0 gap-1">
          <span className="text-muted-foreground text-xs font-medium">
            Team lead
          </span>
          <select
            name={TARGET_PARAM.teamLead}
            defaultValue={filters.teamLead}
            className="bg-card min-h-11 w-full min-w-0 rounded-md border px-2 text-sm"
          >
            <option value="">All team leads</option>
            {teamLeads.map((lead) => (
              <option key={lead.id} value={lead.id}>
                {lead.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="grid min-w-0 gap-1">
        <span className="text-muted-foreground text-xs font-medium">
          Program
        </span>
        <select
          name={TARGET_PARAM.program}
          defaultValue={filters.program}
          disabled={programs.length === 0}
          aria-label="Program"
          className="bg-card min-h-11 w-full min-w-0 rounded-md border px-2 text-sm disabled:opacity-50"
        >
          <option value="">All programs</option>
          {programs.map((program) => (
            <option key={program} value={program}>
              {program}
            </option>
          ))}
        </select>
      </label>

      <div className="flex items-end gap-2">
        <button className="bg-primary text-primary-foreground min-h-11 flex-1 rounded-md px-4 font-medium">
          Apply
        </button>
        {/*
          ⚠ CLEAR IS THE DEFAULT YEAR AND NOTHING ELSE, not an empty query
          string. The year is what this report is ABOUT rather than a filter on
          it, so "no year" is not a state the page has — see
          `targetFilterParams()`. `prefetch={false}`, as every Clear in this app
          is: it is a reset, not a destination somebody is about to visit.
        */}
        <Link
          prefetch={false}
          href={clearedTargetReportHref(defaultYear)}
          className="border-border flex min-h-11 flex-1 items-center justify-center rounded-md border px-4"
        >
          Clear
        </Link>
      </div>
    </form>
  );
}
