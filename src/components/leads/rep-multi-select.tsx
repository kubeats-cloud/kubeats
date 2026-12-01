"use client";

import { ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export interface RepOption {
  id: string;
  name: string;
}

/**
 * Which reps work one lead source.
 *
 * ⚠ `campus-multi-select.tsx` WITH ONE DIMENSION TAKEN OUT, not a copy of it.
 * That control carries an "All campuses" option because `purposes.is_global`
 * makes "everywhere" a real, distinct state from "these five campuses". There
 * is no equivalent here and there must not be: a source is worked by the reps
 * named in `lead_source_reps`, full stop, and an "All reps" shortcut would be a
 * second way to express a mapping that the table cannot store — so it would
 * have to be expanded to every current rep at save time, and would then quietly
 * NOT include the rep hired next week, which is the opposite of what the person
 * ticking it meant.
 *
 * So: nothing selected means nobody sees that source, and the admin screen
 * flags it rather than treating it as a shorthand for everyone.
 *
 * No hidden inputs either, unlike that control's `inputNames` half. Every
 * caller here saves by calling `setSourceReps()` from a transition — there is
 * no creation form to post, because a source is created by an upload rather
 * than by hand.
 */
export function RepMultiSelect({
  reps,
  repIds,
  onChange,
  disabled = false,
}: {
  reps: RepOption[];
  repIds: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const selected = new Set(repIds);
  const single = repIds.length === 1
    ? reps.find((rep) => rep.id === repIds[0])
    : null;
  const summary =
    repIds.length === 0
      ? "Nobody yet"
      : repIds.length === 1
        ? (single ? single.name : "Unknown rep")
        : `${repIds.length} reps`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full justify-between font-normal"
          disabled={disabled || reps.length === 0}
        >
          <span className="truncate">
            {reps.length === 0 ? "No reps to map" : summary}
          </span>
          <ChevronsUpDownIcon className="size-4 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-80 w-[var(--radix-popover-trigger-width)] overflow-y-auto p-2"
      >
        {reps.map((rep) => (
          <label
            key={rep.id}
            className="hover:bg-accent flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm"
          >
            <Checkbox
              checked={selected.has(rep.id)}
              onCheckedChange={(checked) => {
                const next = new Set(repIds);
                if (checked === true) next.add(rep.id);
                else next.delete(rep.id);
                onChange([...next]);
              }}
            />
            <span className="truncate">{rep.name}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}
