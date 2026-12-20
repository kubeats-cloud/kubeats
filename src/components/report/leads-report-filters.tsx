"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FilterIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterMultiSelect } from "@/components/leads/filter-multi-select";
import { RepMultiSelect } from "@/components/leads/rep-multi-select";
import {
  LEADS_REPORT_FILTERS,
  emptyLeadsReportFilters,
  leadsReportFiltersActiveCount,
  leadsReportHref,
  type LeadsReportFilterKey,
  type LeadsReportFilters,
} from "@/lib/validation/leads-report-filters";

/**
 * The leads report's filter bar.
 *
 * ⚠ IT BUILDS ITS CONTROLS BY MAPPING THE FIELD TABLE, never by listing them.
 * Adding a filter is one entry in `LEADS_REPORT_FILTERS` and it appears here,
 * in the URL, in both RPC calls and in both downloads — which is the whole
 * point of that table, and what the derivation guard test pins.
 *
 * ⚠ OPTIONS COME FROM THE REPORT's OWN PAYLOAD, UNFILTERED.
 * `leads_report_summary.filter_options` is computed over the in-scope snapshot
 * with the caller's filters deliberately IGNORED — 0099 §5 explains why at
 * length: options computed over the FILTERED rows collapse to the value already
 * chosen, so a reader who picks one programme could never pick a second. They
 * do not come from `lead_program_names()`, which is SECURITY INVOKER over a
 * table whose select policy is a bare `is_admin()` and so hands a team lead an
 * empty list indistinguishable from an empty snapshot.
 *
 * ⚠ AND A CONTROL WITH NO OPTIONS IS NOT RENDERED. On the client's data three
 * of `public.leads`' columns are null on every row — their export carries no
 * Admission Status, Exam Given or Interview Given — and a picker that opens
 * onto nothing is worse than an absent one: it reads as a broken control rather
 * than as an absent dimension. The rep's own filter panel makes the same call.
 *
 * ⚠ APPLY NAVIGATES; IT DOES NOT POST. Every filter lives in the URL, so a
 * filtered report can be reloaded, shared and printed, and the two export
 * routes rebuild the same filters from the same query string through the same
 * reader. A client-side-only filter would leave the download answering a
 * different question from the screen.
 *
 * ⚠ AND NAVIGATION KEEPS THE DRILL-DOWN MOUNTED. `router.push` to this same
 * route re-runs the server page without unmounting the tree, so a panel open
 * when a filter is applied stays open — which is why its fetch is keyed on the
 * filters as well as the cell. See `LeadsDrilldownPanel`.
 */
export function LeadsReportFilterBar({
  filters,
  options,
  reps,
  teamLeads,
}: {
  filters: LeadsReportFilters;
  /** `filter_options` from the summary payload, by the field table's keys. */
  options: Record<string, string[]>;
  reps: { id: string; name: string }[];
  teamLeads: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<LeadsReportFilters>(filters);

  const apply = (next: LeadsReportFilters) => {
    setDraft(next);
    startTransition(() => router.push(leadsReportHref(next)));
  };

  const activeCount = leadsReportFiltersActiveCount(draft);
  const rangeActive = draft.from !== "" || draft.to !== "";

  return (
    <Card className="no-print mb-6">
      <CardContent className="pt-6">
        <div className="flex flex-wrap items-end gap-3">
          {/*
            Team lead first, then reps: choosing a lead narrows which reps are
            worth choosing, and the server folds the two together — a lead AND
            one of their reps means that rep. See `getLeadsReportScope()`.
          */}
          <div className="min-w-[12rem] flex-1">
            <Label htmlFor="leads-report-tl" className="mb-1.5 block text-xs">
              Team lead
            </Label>
            <select
              id="leads-report-tl"
              className="border-input bg-card ring-offset-background focus-visible:ring-ring h-10 w-full rounded-md border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
              value={draft.teamLead}
              onChange={(event) =>
                apply({ ...draft, teamLead: event.target.value })
              }
            >
              <option value="">All team leads</option>
              {teamLeads.map((lead) => (
                <option key={lead.id} value={lead.id}>
                  {lead.name}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-[12rem] flex-1">
            <Label className="mb-1.5 block text-xs">Representative</Label>
            <RepMultiSelect
              reps={reps}
              repIds={draft.reps}
              onChange={(next) => apply({ ...draft, reps: next })}
            />
          </div>

          {LEADS_REPORT_FILTERS.map((def) => {
            const values = options[def.key] ?? [];
            // A picker that opens onto nothing reads as broken. See the header.
            if (values.length === 0) return null;
            return (
              <div key={def.key} className="min-w-[12rem] flex-1">
                <Label className="mb-1.5 block text-xs">{def.label}</Label>
                <FilterMultiSelect
                  label={def.label}
                  options={values}
                  selected={draft[def.key as LeadsReportFilterKey]}
                  onChange={(next) =>
                    apply({ ...draft, [def.key]: next } as LeadsReportFilters)
                  }
                />
              </div>
            );
          })}

          {/*
            ⚠ A PLAIN FROM/TO PAIR, AND THE VALUES ARE ISO. The COLUMN is
            day-first text — whatever the client's report wrote — and
            `lead_registration_date()` in SQL parses it, mirroring
            `parseLeadRangeDate()` in validation/lead-filters.ts including its
            refusals. What travels here is a `date` input's own ISO value, so
            the browser's locale cannot change which month is meant. The rep's
            own list makes the same choice for the same reason.
          */}
          <div className="min-w-[9rem]">
            <Label htmlFor="leads-report-from" className="mb-1.5 block text-xs">
              Registered from
            </Label>
            <Input
              id="leads-report-from"
              type="date"
              className="h-10"
              value={draft.from}
              onChange={(event) => apply({ ...draft, from: event.target.value })}
            />
          </div>
          <div className="min-w-[9rem]">
            <Label htmlFor="leads-report-to" className="mb-1.5 block text-xs">
              Registered to
            </Label>
            <Input
              id="leads-report-to"
              type="date"
              className="h-10"
              value={draft.to}
              onChange={(event) => apply({ ...draft, to: event.target.value })}
            />
          </div>

          {activeCount > 0 && (
            <Button
              type="button"
              variant="outline"
              className="h-10"
              disabled={pending}
              onClick={() => apply(emptyLeadsReportFilters())}
            >
              <XIcon className="size-4" aria-hidden />
              Clear {activeCount} filter{activeCount === 1 ? "" : "s"}
            </Button>
          )}
        </div>

        {rangeActive && (
          /*
            ⚠ THE EXCLUSION, SAID OUT LOUD. `lead_registration_date()` returns
            null for a cell it cannot read — `#N/A`, which the client's export
            contains, or an impossible date like 31/02 that `to_date()` would
            have rolled into March — and a null bound comparison is false, so
            those leads leave the report the moment a bound is set. The
            alternative, keeping them, would put a lead with no date in every
            month at once. Either way a reader has to be told.
          */
          <p className="text-muted-foreground mt-3 flex items-start gap-2 text-xs">
            <FilterIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              Leads whose registration date we cannot read are EXCLUDED while a
              date range is applied. The column is free text — the client&rsquo;s
              export writes <code>#N/A</code> in it — and a date that cannot be
              read cannot be placed in a month.
            </span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
