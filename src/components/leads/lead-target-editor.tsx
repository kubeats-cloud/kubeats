"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, SaveIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormNotice } from "@/components/form-notice";
import { cn } from "@/lib/utils";
import { saveLeadProgramTargets } from "@/lib/lead-target-actions";
import type { AdminState } from "@/lib/admin-form-state";
import {
  blankDraftRow,
  digitsOnly,
  draftFrom,
  toSaveRows,
  type TargetDraftRow,
} from "@/lib/lead-target-form";
import { MAX_PROGRAM_LENGTH, type TargetProgramTotal } from "@/lib/validation/lead-target";

/**
 * One rep's programme targets, by hand.
 *
 * ⚠ IT DECIDES ALMOST NOTHING. Every rule the admin can break — no rep, no
 * year, a year outside 2000-2100, a programme named twice, a row with numbers
 * and no name, a blank cell meaning zero — lives in `toSaveRows()` in
 * `lead-target-form.ts`, because this project has no DOM test environment and a
 * rule inside a component is a rule no test can ask about. What is left here is
 * markup, three `useState`s and the save call. Keep it that way: a condition
 * added to the disabled attribute of the button below is a condition nothing
 * can prove.
 *
 * ⚠ THE SAVE UPSERTS AND NEVER DELETES, AND THE SCREEN HAS TO SAY SO.
 * `save_lead_program_targets()` (0084 §4) writes the rows it is given and
 * touches nothing else — which is what makes "upload rep B's sheet" safe for
 * rep A, and is also why taking a row out of this list does NOT take it out of
 * the database. An × that looked like a delete would be the screen's worst lie:
 * the admin removes a programme, saves, the receipt says success, and the
 * target is still there on the report. So the × says what it does, and the note
 * under the table says what saving does. Setting a target to 0 is the way to
 * stop chasing a programme — 0084 §1 makes zero a real answer, distinct from
 * an absent row, for exactly this.
 *
 * ⚠ REMOUNTED BY ITS KEY AFTER A SAVE, not reset by hand. The parent keys this
 * component on a signature of the STORED rows, so `router.refresh()` bringing
 * back different numbers remounts it and the draft is rebuilt from what the
 * database actually holds. Clearing the draft ourselves would show the admin
 * what we posted rather than what landed, which is the "receipt, not a promise"
 * rule `lead-target-actions.ts` states — and `source-mapping-panel.tsx` keys
 * its per-row editor the same way for the same reason.
 */

/** The datalist every programme input points at. One list, rendered once. */
const SUGGESTION_LIST_ID = "lead-target-program-options";

/**
 * The row grid, written once so the heading and the rows cannot drift apart.
 *
 * One column on a phone — three number-ish fields side by side at 360px is the
 * layout that forces a horizontal scroll inside a form, which is the one place
 * CLAUDE.md's table rule does not help — and four from `sm`, where the headings
 * above do the labelling.
 *
 * ⚠ IT CARRIES NO `display` UTILITY OF ITS OWN, and that omission is the whole
 * point. The heading below needs `hidden sm:grid`; appending that to a string
 * that already said `grid` leaves BOTH base utilities in the class attribute,
 * and which one wins is decided by the order Tailwind emitted them in its
 * stylesheet rather than by the order they appear here. `combobox.tsx` records
 * the same trap costing it a collapsed sheet. So the display class is passed in
 * per use site, through `cn()` — tailwind-merge then resolves a genuine conflict
 * if one is ever introduced, and `sm:grid` survives because a variant utility is
 * a different group from a bare one.
 */
const ROW_GRID =
  "gap-2 sm:grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_2.75rem] sm:items-center sm:gap-3";

export function LeadTargetEditor({
  repId,
  repName,
  year,
  stored,
  suggestions,
}: {
  repId: string;
  repName: string;
  /** The year as the URL spells it, passed straight to `toSaveRows()`. */
  year: string;
  /** What `getRepProgramTargets()` read, already sorted by programme. */
  stored: TargetProgramTotal[];
  /** Programme names to offer — targets' spellings first, then the leads'. */
  suggestions: string[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<TargetDraftRow[]>(() => draftFrom(stored));
  /** A refusal from `toSaveRows()`, before the action is ever called. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [result, setResult] = useState<AdminState | null>(null);
  const [saving, startSaving] = useTransition();

  const update = (key: string, patch: Partial<TargetDraftRow>) => {
    setDraft((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
    // Any edit makes the last outcome stale, whichever way it went.
    setRefusal(null);
    setResult(null);
  };

  function save() {
    const prepared = toSaveRows(draft, repId, year);
    if (!prepared.ok) {
      setRefusal(prepared.error);
      setResult(null);
      return;
    }
    setRefusal(null);
    startSaving(async () => {
      const saved = await saveLeadProgramTargets(prepared.rows);
      setResult(saved);
      // The table is rebuilt from the database rather than from the draft, so
      // what the admin reads back is what landed. See the header.
      if (saved.ok) router.refresh();
    });
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className={cn("hidden sm:grid", ROW_GRID)} aria-hidden>
          <span className="text-muted-foreground text-xs font-medium">
            Programme
          </span>
          <span className="text-muted-foreground text-xs font-medium">
            Form target
          </span>
          <span className="text-muted-foreground text-xs font-medium">
            Admission target
          </span>
          <span />
        </div>

        {draft.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No targets stored for {repName} for {year}. Add a programme below,
            or upload the targets sheet.
          </p>
        ) : (
          <ul className="space-y-3 sm:space-y-2">
            {draft.map((row) => {
              // Every input needs its own accessible name: the headings above
              // are `aria-hidden` and, in a grid rather than a table, a column
              // heading labels nothing programmatically anyway.
              const named = row.program.trim() || "the new programme";
              return (
                <li
                  key={row.key}
                  className="border-border rounded-lg border p-3 sm:rounded-none sm:border-0 sm:p-0"
                >
                  <div className={cn("grid", ROW_GRID)}>
                    {/*
                      A FLEX COLUMN RATHER THAN `space-y-*`. A `<label>` is
                      inline and an `<input>` is inline-block, so vertical
                      margins do not stack them — on a phone the small heading
                      and its field would sit side by side. A `display:none`
                      child is not a flex item, so the gap goes with the heading
                      from `sm` up rather than leaving a stray empty row.
                    */}
                    <label className="flex flex-col gap-1">
                      <span className="text-muted-foreground text-xs sm:hidden">
                        Programme
                      </span>
                      <Input
                        className="h-11"
                        list={SUGGESTION_LIST_ID}
                        maxLength={MAX_PROGRAM_LENGTH}
                        placeholder="B.Tech"
                        aria-label="Programme name"
                        disabled={saving}
                        value={row.program}
                        onChange={(event) =>
                          update(row.key, { program: event.target.value })
                        }
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-muted-foreground text-xs sm:hidden">
                        Form target
                      </span>
                      <Input
                        className="h-11 text-right tabular-nums"
                        inputMode="numeric"
                        placeholder="0"
                        aria-label={`Form target for ${named}`}
                        disabled={saving}
                        value={row.formTarget}
                        onChange={(event) =>
                          update(row.key, {
                            formTarget: digitsOnly(event.target.value),
                          })
                        }
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-muted-foreground text-xs sm:hidden">
                        Admission target
                      </span>
                      <Input
                        className="h-11 text-right tabular-nums"
                        inputMode="numeric"
                        placeholder="0"
                        aria-label={`Admission target for ${named}`}
                        disabled={saving}
                        value={row.admissionTarget}
                        onChange={(event) =>
                          update(row.key, {
                            admissionTarget: digitsOnly(event.target.value),
                          })
                        }
                      />
                    </label>

                    <Button
                      type="button"
                      variant="ghost"
                      className="h-11 w-full sm:w-11"
                      disabled={saving}
                      // Says what it does. It takes the row off this LIST; the
                      // stored target, if there is one, stays until it is
                      // overwritten. See the header and the note below.
                      aria-label={`Remove ${named} from this list`}
                      title="Remove from this list (a saved target is not deleted)"
                      onClick={() => {
                        setDraft((current) =>
                          current.filter((entry) => entry.key !== row.key),
                        );
                        setRefusal(null);
                        setResult(null);
                      }}
                    >
                      <XIcon className="size-4" aria-hidden />
                      <span className="sm:hidden">Remove from list</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-10"
            disabled={saving}
            onClick={() => {
              setDraft((current) => [...current, blankDraftRow(current)]);
              setRefusal(null);
              setResult(null);
            }}
          >
            <PlusIcon className="size-4" aria-hidden />
            Add a programme
          </Button>
          <Button
            type="button"
            className="h-10"
            disabled={saving || draft.length === 0}
            onClick={save}
          >
            <SaveIcon className="size-4" aria-hidden />
            {saving ? "Saving…" : "Save targets"}
          </Button>
        </div>

        <p className="text-muted-foreground text-xs">
          Saving adds and updates; it never removes. A programme you take off
          this list keeps whatever is already stored — set its targets to 0 to
          stop chasing it. Other reps&rsquo; targets are never touched.
        </p>

        {refusal && <FormNotice message={refusal} />}
        {result?.error && (
          <FormNotice message={result.error} fieldErrors={result.fieldErrors} />
        )}
        {result?.ok && result.message && (
          <p
            role="status"
            className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
          >
            {result.message}
          </p>
        )}

        {/*
          LAST, not first, and it is a layout fix rather than a preference. A
          `datalist` renders nothing, but `space-y-4` puts a margin on every
          child AFTER the first — so an invisible first child pushes the real
          first row down by a gap with no visible cause. One list serves every
          row's input; it only has to be somewhere in the document.
        */}
        <datalist id={SUGGESTION_LIST_ID}>
          {suggestions.map((program) => (
            <option key={program} value={program} />
          ))}
        </datalist>
      </CardContent>
    </Card>
  );
}
