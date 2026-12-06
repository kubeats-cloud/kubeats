"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MAX_ADMISSION_YEAR,
  MIN_ADMISSION_YEAR,
} from "@/lib/validation/lead-target";
import { parseAdmissionYear } from "@/lib/lead-target-form";

/**
 * Which rep, and which admission year — the two things the spreadsheet cannot
 * tell us.
 *
 * ⚠ IT WRITES THE URL RATHER THAN HOLDING THE CHOICE IN STATE, which is
 * `leads-filters.tsx`'s rule and is here for a stronger version of its reason.
 * The targets themselves are read on the SERVER by `getRepProgramTargets()`, so
 * the pair has to reach a server render somehow; the URL is the one channel that
 * does it without a round trip through a server action whose only job would be
 * to re-read a table the page could have read itself. It also means a
 * half-finished rep's targets are a link an admin can bookmark or send on, and
 * that a reload lands back on the same rep rather than on an empty screen.
 *
 * ⚠ THE YEAR FIELD IS UNCONTROLLED, AND KEYED ON THE URL'S VALUE. Holding it in
 * `useState(year)` needs `useEffect(() => setYear(year), [year])` to stay in
 * step after a navigation, and setState in an effect body is the cascading
 * render this repo's eslint config refuses to build — `leads-filters.tsx`
 * records the same decision for its search box. `defaultValue` plus a `key`
 * does the same job with no state: the key changes when the URL does, React
 * remounts the input, and it mounts showing whatever the URL says.
 *
 * APPLIED ON BLUR AND ON ENTER, never per keystroke. A year is four characters
 * typed one at a time, and navigating on each of them would fire three server
 * renders for "202", "2026"'s prefixes — each one a read against a year nobody
 * asked about, and the middle ones outside 2000-2100 anyway.
 */
export function TargetScopePicker({
  reps,
  repId,
  year,
}: {
  reps: { id: string; name: string }[];
  /** The rep in the URL, or "" when none is chosen yet. */
  repId: string;
  /** The year in the URL, already defaulted by the page. */
  year: string;
}) {
  const router = useRouter();
  const yearInput = useRef<HTMLInputElement>(null);
  const [yearError, setYearError] = useState<string | null>(null);
  // `rep-switcher.tsx`'s reason: the next render runs a database read, and a
  // trigger that looks dead for half a second gets pressed twice.
  const [pending, startNavigating] = useTransition();

  const options: ComboboxOption[] = reps.map((rep) => ({
    value: rep.id,
    label: rep.name,
  }));

  /**
   * Go to a (rep, year) pair.
   *
   * `scroll: false` because the admin is looking at the table halfway down the
   * page when they change the year, and yanking them back to the heading to
   * show them the same screen with different numbers in it is disorienting.
   */
  function go(nextRep: string, nextYear: number) {
    const params = new URLSearchParams();
    if (nextRep) params.set("rep", nextRep);
    params.set("year", String(nextYear));
    startNavigating(() =>
      router.push(`/leads/manage/targets?${params.toString()}`, {
        scroll: false,
      }),
    );
  }

  /** The year box's own value, or the URL's when it is empty or unreadable. */
  function applyYear() {
    const typed = yearInput.current?.value ?? "";
    const parsed = parseAdmissionYear(typed);
    if (parsed === null) {
      setYearError(
        `Enter a year between ${MIN_ADMISSION_YEAR} and ${MAX_ADMISSION_YEAR}.`,
      );
      return;
    }
    setYearError(null);
    // Unchanged is a no-op, not a reload — `rep-switcher.tsx`'s rule.
    if (String(parsed) !== year) go(repId, parsed);
  }

  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
      <div className="space-y-1.5">
        {/*
          A SPAN RATHER THAN A `<Label htmlFor>`, which is `rep-switcher.tsx`'s
          convention and the only correct one here: `Combobox` renders its
          trigger with a `useId()`-generated id, so there is no stable id to
          point a label at, and it already carries its own accessible name from
          the `label` prop. `aria-hidden` so the name is not announced twice.
        */}
        <span
          aria-hidden
          className="flex text-sm leading-none font-medium select-none"
        >
          Representative
        </span>
        <Combobox
          label="Representative"
          options={options}
          value={repId || null}
          placeholder="Choose a rep…"
          searchPlaceholder="Search reps…"
          emptyMessage="No rep matches that."
          disabled={pending || reps.length === 0}
          onSelect={(value) => {
            /*
             * The rep moves to whatever the YEAR BOX currently reads, not to
             * the year in the URL. An admin who types 2027 and then picks a rep
             * without leaving the field first means 2027 — losing it here would
             * silently load 2026's targets under a heading saying 2027.
             */
            const typed = parseAdmissionYear(yearInput.current?.value ?? "");
            go(value, typed ?? Number(year));
          }}
        />
        <p className="text-muted-foreground text-xs">
          {reps.length === 0
            ? "There are no reps to set targets for yet."
            : `${reps.length} ${reps.length === 1 ? "rep" : "reps"}. Targets are set one rep at a time.`}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="target-year">Admission year</Label>
        <Input
          id="target-year"
          key={year}
          ref={yearInput}
          type="number"
          inputMode="numeric"
          min={MIN_ADMISSION_YEAR}
          max={MAX_ADMISSION_YEAR}
          step={1}
          className="h-11"
          defaultValue={year}
          disabled={pending}
          aria-invalid={yearError ? true : undefined}
          aria-describedby={yearError ? "target-year-error" : undefined}
          onBlur={applyYear}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // There is no form around this, but Enter in a number field is what
            // an admin will press, and letting it bubble does nothing at all.
            event.preventDefault();
            applyYear();
          }}
        />
        {yearError ? (
          <p id="target-year-error" className="text-danger text-xs">
            {yearError}
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            The intake year these targets are for.
          </p>
        )}
      </div>
    </div>
  );
}
