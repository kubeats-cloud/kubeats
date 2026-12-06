"use client";

import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  emptyStudentLeadReportFilters,
  GROUPING_LABEL,
  STUDENT_LEAD_GROUPINGS,
  studentLeadReportFiltersActive,
  studentLeadReportHref,
  studentLeadReportParams,
  type StudentLeadGrouping,
  type StudentLeadReportFilters,
} from "@/lib/student-lead-report";

export interface ReportOption {
  id: string;
  label: string;
  /** A second line — a campus, a category. Searched along with the label. */
  hint?: string;
}

/**
 * The report's scope controls: a date range, five pickers and the grouping.
 *
 * ⚠ THEY WRITE THE URL, which is what makes a scoped report something a
 * supervisor can bookmark, send to their lead, or print with its scope
 * visible on the paper. It is also what lets the Excel route reproduce
 * exactly what is on screen from the same parameters — `lead-target-report`'s
 * arrangement, and the reason both read the filters through one function.
 *
 * ⚠ EVERY PICKER IS A `Combobox`, not a `Select`. The rep list is the whole
 * team, the programme and status lists are admin-extensible by design, and
 * that control exists for "the point a plain Select stops being useful". It is
 * also searchable, which is what makes finding one rep among forty a type
 * rather than a scroll.
 *
 * ⚠ AND A CHANGE NAVIGATES IMMEDIATELY, except in the date boxes. A date is
 * typed digit by digit and a push per keystroke would fill the history with
 * half-typed years; the two `type="date"` inputs therefore fire on change,
 * which a browser date picker emits once per completed value rather than per
 * character.
 */
export function StudentLeadReportFilters({
  filters,
  grouping,
  campuses,
  teamLeads,
  reps,
  programs,
  statuses,
  canFilterCampus,
}: {
  filters: StudentLeadReportFilters;
  grouping: StudentLeadGrouping;
  campuses: ReportOption[];
  teamLeads: ReportOption[];
  reps: ReportOption[];
  programs: ReportOption[];
  statuses: ReportOption[];
  /**
   * ⚠ A TEAM LEAD GETS NO CAMPUS PICKER, and that is honesty rather than a
   * restriction. `permittedCampuses()` returns exactly their own campus for a
   * non-admin, so the control would offer one option that changes nothing —
   * and offering a filter that cannot filter reads as a broken control.
   * `CampusFilter` hides itself on the same test.
   */
  canFilterCampus: boolean;
}) {
  const router = useRouter();

  const go = (
    next: Partial<StudentLeadReportFilters>,
    nextGrouping: StudentLeadGrouping = grouping,
  ) => {
    router.push(
      studentLeadReportHref(
        studentLeadReportParams({ ...filters, ...next }, nextGrouping),
      ),
    );
  };

  const picker = (
    label: string,
    value: string | null,
    options: ReportOption[],
    onPick: (id: string | null) => void,
  ) => (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Combobox
        label={label}
        placeholder={`All ${label.toLowerCase()}`}
        searchPlaceholder={`Search ${label.toLowerCase()}…`}
        emptyMessage="Nothing matches that."
        /*
         * ⚠ THE STALE-ID GUARD, which is `location-picker.tsx`'s
         * `effectiveCityId` under another name. A filter id that is no longer
         * in the list — a rep who left, a status an admin retired — would
         * render a blank trigger that looks like a bug, so it shows as "All"
         * instead. The URL keeps the id, so the report still means what the
         * reader asked for.
         */
        value={options.some((option) => option.id === value) ? value : null}
        onSelect={(id) => onPick(id)}
        options={options.map((option) => ({
          value: option.id,
          label: option.label,
          hint: option.hint,
        }))}
      />
    </div>
  );

  const active = studentLeadReportFiltersActive(filters);

  return (
    <div className="no-print space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label htmlFor="slr-from">Added from</Label>
          <Input
            id="slr-from"
            type="date"
            className="h-11"
            value={filters.from ?? ""}
            onChange={(event) => go({ from: event.target.value || null })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="slr-to">Added to</Label>
          <Input
            id="slr-to"
            type="date"
            className="h-11"
            value={filters.to ?? ""}
            onChange={(event) => go({ to: event.target.value || null })}
          />
        </div>

        {canFilterCampus &&
          picker("Campus", filters.campus, campuses, (id) => go({ campus: id }))}
        {picker("Team lead", filters.teamLead, teamLeads, (id) =>
          go({ teamLead: id }),
        )}
        {picker("Rep", filters.rep, reps, (id) => go({ rep: id }))}
        {picker("Program", filters.program, programs, (id) => go({ program: id }))}
        {picker("Status", filters.status, statuses, (id) => go({ status: id }))}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <Label>Group by</Label>
          {/*
            A segmented row of four rather than a picker: there are exactly
            four, they never grow without a migration, and the current one
            should be readable without opening anything. `ReportToggle` makes
            the same call for its two tabs.
          */}
          <div className="bg-secondary inline-flex rounded-lg p-1">
            {STUDENT_LEAD_GROUPINGS.map((option) => (
              <button
                key={option}
                type="button"
                aria-current={option === grouping ? "true" : undefined}
                className={
                  option === grouping
                    ? "bg-card text-foreground flex min-h-9 items-center rounded-md px-3 text-sm font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors"
                }
                onClick={() => go({}, option)}
              >
                {GROUPING_LABEL[option]}
              </button>
            ))}
          </div>
        </div>

        {active && (
          <Button
            type="button"
            variant="ghost"
            className="h-9"
            onClick={() =>
              router.push(
                studentLeadReportHref(
                  studentLeadReportParams(
                    emptyStudentLeadReportFilters(),
                    grouping,
                  ),
                ),
              )
            }
          >
            <XIcon className="size-4" aria-hidden />
            Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}
