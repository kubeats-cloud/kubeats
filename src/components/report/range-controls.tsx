"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CalendarIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * The date range the report is counted over.
 *
 * NAVIGATES RATHER THAN FETCHES. The range lives in the URL, so the page is a
 * server component that reads `?start=&end=` and counts — which means a range
 * can be linked, bookmarked and sent to somebody, and the report an admin is
 * looking at is the report the export button will produce, because both read
 * the same two parameters.
 *
 * The Apply button is deliberate rather than applying on change: a date input
 * fires an onChange for every keystroke in a typed date, so a live range would
 * re-run the whole report against half-finished years.
 */
export function RangeControls({
  start: initialStart,
  end: initialEnd,
  basePath,
  member,
  optional = false,
  extraParams,
  hint,
  idPrefix = "range",
  paramNames,
  clearable = false,
  minYear,
  className,
}: {
  start: string;
  end: string;
  basePath: string;
  member?: string;
  idPrefix?: string;
  /**
   * Both ends may be blank, and blank means "no bound".
   *
   * OFF BY DEFAULT, so `/team/report` and the per-rep report are untouched:
   * their range is mandatory because `exportRangeSchema` defaults it to the
   * current month and the export has to cover *something*. The pipeline report
   * is the opposite case — its contract is "right now", so no range is the
   * normal state and a window is what the reader asks for.
   *
   * Turning it on adds a Clear button and stops an empty field counting as
   * invalid. One component rather than two, for the reason `ExportExcel` is one
   * component for two buttons: a second copy would be free to drift into
   * different wording and a different idea of what a valid range is.
   */
  optional?: boolean;
  /**
   * Anything else already in the URL that must survive pressing Apply.
   *
   * The pipeline report's `?sort=` / `?dir=` is the only caller. Without this
   * the two parameter sets would knock each other out — applying a range would
   * silently reset the sort, which reads as the table jumping about for no
   * reason.
   */
  extraParams?: Record<string, string>;
  /** One line under the controls, for what the range actually filters on. */
  hint?: string;
  /**
   * Override the two query keys this control reads and writes.
   *
   * ABSENT EVERYWHERE EXCEPT THE ACTIVITY TAB. Every existing caller keeps the
   * default `from`/`to` (optional) or `start`/`end` (mandatory) it has always
   * used. The Activity tab hosts Pipeline by Rep and Institute-Wise Activity
   * on the same URL, and both are `optional` ranges that would otherwise both
   * write `?from=&to=` — so Pipeline's instance there passes
   * `{ from: "pipeFrom", to: "pipeTo" }` to keep the two from overwriting each
   * other, while Institute-Wise Activity keeps the bare names unchanged.
   */
  paramNames?: { from: string; to: string };
  /**
   * Offer Clear even when the range is mandatory.
   *
   * Only the Activity tab's Rep Activity box uses this. Its range defaults to
   * the current month, so "clear" means navigate back to that default rather
   * than to an empty table; `/team/report` keeps its original shape because
   * this defaults to false.
   */
  clearable?: boolean;
  /**
   * The earliest year either input may name. Off by default.
   *
   * ⚠ ONLY `/report`'s Custom range passes this, and the reason is a real
   * failure rather than tidiness: a `type="date"` input hands back `0026-11-02`
   * when somebody types "26" into the year box. It is a real calendar date, it
   * passes every other check here, and the report it produces is EMPTY — which
   * looks exactly like a quiet month, so the reader concludes "nobody did
   * anything" rather than "I mistyped the year".
   *
   * Two layers, because neither alone is enough: `min` on the input is what
   * stops most browsers submitting it at all, and the validity test below is
   * what catches the ones that do and the value typed straight into the URL.
   * The server refuses it a third time — `parseReportDate()` in
   * `lib/report-range.ts` holds the same floor — so this is the message, not
   * the boundary.
   *
   * Absent everywhere else, so every existing caller is byte-identical.
   */
  minYear?: number;
  /** Replaces the control's own bottom margin, which a toolbar already owns. */
  className?: string;
}) {
  const router = useRouter();
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);

  const bothEnds = start !== "" && end !== "";
  // A year below the floor, on either end. Read off the string rather than
  // parsed: `new Date("0026-11-02")` is a valid date and that is the problem.
  const tooEarly =
    minYear !== undefined &&
    [start, end].some(
      (value) => value !== "" && Number(value.slice(0, 4)) < minYear,
    );
  // An optional range is valid while either end is blank; what is never valid
  // is a range that runs backwards.
  const valid =
    !tooEarly && (optional ? !bothEnds || start <= end : bothEnds && start <= end);
  const dirty = start !== initialStart || end !== initialEnd;
  const anything = start !== "" || end !== "";

  const fromKey = paramNames?.from ?? (optional ? "from" : "start");
  const toKey = paramNames?.to ?? (optional ? "to" : "end");

  function hrefFor(from: string, to: string) {
    const params = new URLSearchParams();
    if (from) params.set(fromKey, from);
    if (to) params.set(toKey, to);
    if (member) params.set("member", member);
    for (const [key, value] of Object.entries(extraParams ?? {})) {
      params.set(key, value);
    }
    const query = params.toString();
    return query ? `${basePath}?${query}` : basePath;
  }

  function apply() {
    if (!valid) return;
    router.push(hrefFor(start, end));
  }

  function clear() {
    setStart("");
    setEnd("");
    router.push(hrefFor("", ""));
  }

  return (
    <div
      className={cn(
        "border-border bg-card flex flex-wrap items-end gap-3 rounded-lg border p-3",
        className ?? "mb-4",
      )}
    >
      <div className="min-w-[8.5rem] flex-1 space-y-1.5">
        <Label htmlFor={`${idPrefix}-start`} className="text-xs">
          From
        </Label>
        <Input
          id={`${idPrefix}-start`}
          type="date"
          className="h-11"
          min={minYear === undefined ? undefined : `${minYear}-01-01`}
          value={start}
          onChange={(event) => setStart(event.target.value)}
        />
      </div>
      <div className="min-w-[8.5rem] flex-1 space-y-1.5">
        <Label htmlFor={`${idPrefix}-end`} className="text-xs">
          To
        </Label>
        <Input
          id={`${idPrefix}-end`}
          type="date"
          className="h-11"
          min={minYear === undefined ? undefined : `${minYear}-01-01`}
          value={end}
          onChange={(event) => setEnd(event.target.value)}
        />
      </div>
      <Button
        type="button"
        className="h-11"
        onClick={apply}
        disabled={!valid || !dirty}
      >
        <CalendarIcon className="size-4" aria-hidden />
        Apply
      </Button>
      {(optional || clearable) && (
        /* Shown always rather than only when a range is set, so the control
           does not change shape as it is used — but disabled when there is
           nothing to clear, which says the same thing without moving. */
        <Button
          type="button"
          variant="outline"
          className="h-11"
          onClick={clear}
          disabled={!anything}
        >
          <XIcon className="size-4" aria-hidden />
          Clear
        </Button>
      )}
      {/* The mistyped year gets its OWN sentence. "The start date has to be on
          or before the end date" is true of 0026-11-02 and tells the reader
          nothing about what is actually wrong with it. */}
      {tooEarly ? (
        <p className="text-danger w-full text-xs">
          Check the year — dates before {minYear} are not ones we can report on.
        </p>
      ) : (
        !valid && (
          <p className="text-danger w-full text-xs">
            The start date has to be on or before the end date.
          </p>
        )
      )}
      {hint && valid && (
        <p className="text-muted-foreground w-full text-xs">{hint}</p>
      )}
    </div>
  );
}
