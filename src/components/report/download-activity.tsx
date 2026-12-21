"use client";

import { useState } from "react";
import { FileSpreadsheetIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { repActivityExportRangeProblem } from "@/lib/validation/export";
import { DownloadButton } from "@/components/report/export-excel";

/**
 * "Download Activity (Excel)" on the rep's Institutes tab.
 *
 * A PLAIN LINK TO THE EXISTING ROUTE, like `ExportExcel`: the endpoint answers
 * with `Content-Disposition: attachment`, so the browser downloads the file
 * and leaves the table where it was.
 *
 * THE RANGE IS THE ONE THING THAT DIFFERS FROM THE ADMIN CONTROL. A rep's
 * download is capped at 31 days, and the sentence explaining that comes from
 * `repActivityExportRangeProblem()` — the same function the route uses — so the
 * button cannot be enabled for a range the server would refuse.
 *
 * THE INSTITUTE PICKER IS A NARROWING AND NOTHING MORE. It offers the rep's own
 * institutes — the very rows the table beside it is showing — and sends the
 * chosen id as `&institute=`, which migration 0103 applies INSIDE a registry
 * that is already `registered_by = auth.uid()`. "All institutes" is the
 * parameter absent, never a sentinel, so the default download is byte for byte
 * the request this control has always made.
 */
export function DownloadActivity({
  start: initialStart,
  end: initialEnd,
  sort,
  institutes = [],
}: {
  /** The range the control mounts with: the table's range, or this month. */
  start: string;
  end: string;
  /** The table's sort, so the file's rows are in the same order. */
  sort?: { key: string; dir: "asc" | "desc" };
  /** The rep's own institutes, for the one-institute option. */
  institutes?: readonly { id: string; name: string }[];
}) {
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [institute, setInstitute] = useState("");
  const [open, setOpen] = useState(false);

  const problem = repActivityExportRangeProblem(start, end);
  const valid = problem === null;

  const params = new URLSearchParams({
    view: "rep",
    from: start,
    to: end,
  });
  if (sort) {
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
  }
  // Absent for "all institutes": the route reads a missing parameter as every
  // institute the rep holds, which is what every download did before this.
  if (institute) params.set("institute", institute);
  const href = `/api/export/institute-activity?${params.toString()}`;

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11"
        onClick={() => setOpen(true)}
      >
        <FileSpreadsheetIcon className="size-4" aria-hidden />
        Download Activity (Excel)
      </Button>
    );
  }

  return (
    <Card className="w-full max-w-lg">
      <CardContent className="space-y-3 pt-6">
        <p className="text-sm font-medium">Download Activity (Excel)</p>
        <p className="text-muted-foreground text-xs">
          One row per institute — visits, calls, time on site, sessions and what
          is owed next — counted over the dates below.
        </p>

        <div className="flex flex-wrap gap-3">
          <div className="min-w-[9rem] flex-1 space-y-2">
            <Label htmlFor="rep-export-start">From</Label>
            <Input
              id="rep-export-start"
              type="date"
              className="h-11"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </div>
          <div className="min-w-[9rem] flex-1 space-y-2">
            <Label htmlFor="rep-export-end">To</Label>
            <Input
              id="rep-export-end"
              type="date"
              className="h-11"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </div>
        </div>

        {/*
          * One institute or all of them. A NATIVE select rather than the shadcn
          * one: a rep can hold several hundred institutes, and the platform
          * control gets the phone's own scrollable picker and its type-ahead
          * for free, which a styled listbox of that length does not.
          */}
        {institutes.length > 0 && (
          <div className="space-y-2">
            <Label htmlFor="rep-export-institute">Institute</Label>
            <select
              id="rep-export-institute"
              className="border-input bg-card ring-offset-background focus-visible:ring-ring h-11 w-full rounded-md border px-3 text-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
              value={institute}
              onChange={(event) => setInstitute(event.target.value)}
            >
              <option value="">All my institutes</option>
              {institutes.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {problem && <p className="text-danger text-xs">{problem}</p>}

        <div className="flex gap-2">
          <DownloadButton href={href} disabled={!valid} className="h-11 flex-1">
            <FileSpreadsheetIcon className="size-4" aria-hidden />
            Download .xlsx
          </DownloadButton>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={() => setOpen(false)}
          >
            Close
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
