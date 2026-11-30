"use client";

import { ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { campusLabel, type Campus } from "@/lib/campus-display";

export function CampusMultiSelect({
  campuses,
  isGlobal,
  campusIds,
  onChange,
  disabled = false,
  inputNames = true,
}: {
  campuses: Campus[];
  isGlobal: boolean;
  campusIds: string[];
  onChange: (next: { isGlobal: boolean; campusIds: string[] }) => void;
  disabled?: boolean;
  /** Creation forms post these fields; row editors call their action directly. */
  inputNames?: boolean;
}) {
  const selected = new Set(campusIds);
  const singleCampus = campusIds.length === 1
    ? campuses.find((campus) => campus.id === campusIds[0])
    : null;
  const summary = isGlobal
    ? "All campuses"
    : campusIds.length === 0
      ? "Choose campuses"
      : campusIds.length === 1
        ? (singleCampus ? campusLabel(singleCampus) : "Unknown campus")
        : `${campusIds.length} campuses`;

  return (
    <>
      {inputNames && (
        <>
          <input type="hidden" name="is_global" value={isGlobal ? "true" : "false"} />
          {!isGlobal && campusIds.map((id) => (
            <input key={id} type="hidden" name="campus_ids" value={id} />
          ))}
        </>
      )}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full justify-between font-normal"
            disabled={disabled}
          >
            <span className="truncate">{summary}</span>
            <ChevronsUpDownIcon className="size-4 opacity-60" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-2">
          <label className="hover:bg-accent flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm">
            <Checkbox
              checked={isGlobal}
              onCheckedChange={(checked) => {
                if (checked === true) onChange({ isGlobal: true, campusIds: [] });
              }}
            />
            <span>All campuses</span>
          </label>
          <div className="border-border my-1 border-t" />
          {campuses.map((campus) => (
            <label
              key={campus.id}
              className="hover:bg-accent flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm"
            >
              <Checkbox
                checked={!isGlobal && selected.has(campus.id)}
                onCheckedChange={(checked) => {
                  const next = new Set(isGlobal ? [] : campusIds);
                  if (checked === true) next.add(campus.id);
                  else next.delete(campus.id);
                  onChange({ isGlobal: false, campusIds: [...next] });
                }}
              />
              <span>{campusLabel(campus)}</span>
            </label>
          ))}
        </PopoverContent>
      </Popover>
    </>
  );
}
