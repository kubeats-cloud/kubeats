"use client";

import { startTransition, useActionState, useState, useTransition } from "react";
import { PencilIcon, PlusIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState } from "@/components/states";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { CampusMultiSelect } from "@/components/settings/campus-multi-select";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import {
  addProgram,
  renameProgram,
  setProgramActive,
  setProgramCampuses,
} from "@/lib/student-lead-admin-actions";
import {
  leadCampusScopeSchema,
  programSchema,
  type ProgramAdminRow,
} from "@/lib/student-lead-config";
import { fieldErrorsFrom } from "@/lib/validation/admin";
import { campusLabel, type Campus } from "@/lib/campus-display";

/** How many rows stay open before the list folds, as on Purposes and Statuses. */
const PROGRAMS_PREVIEW = 3;

/**
 * The programmes a student lead can be enquiring about, which an admin
 * maintains from here.
 *
 * ⚠ THIS PANEL IS THE CATALOGUE THAT NEVER EXISTED. `lead_program_targets.program`
 * and `leads.programs` are both free text, matched to each other by
 * `lower(btrim(...))` equality, and 0084's own column comment records the
 * consequence: "a misspelled target matches no lead and reports zero". Migration
 * 0087 is the catalogue and this is its editor, so the Student Lead module
 * starts where the Meritto one could not.
 *
 * REMOVAL IS RETIREMENT, and there is no second way. 0087 grants no DELETE on
 * `public.programs` to anybody — not an admin, not for a programme nothing has
 * used — exactly as 0027 does for the visit status vocabulary. From Pass 2 a
 * lead will point at a programme, and deleting one would erase what that lead
 * said it was for. One rule to learn, and no way to discover the difference by
 * losing something.
 *
 * RENAMING IS AN ORDINARY EDIT HERE, unlike a visit status. `programs.id` is the
 * primary key and the NAME is merely unique (0087's difference 1), so nothing
 * points at the text and there is no foreign key to refuse the rename. The only
 * refusal is a duplicate — and because the unique index is on
 * `lower(btrim(name))`, that includes a difference of case or padding, which the
 * action says out loud rather than leaving an admin staring at a name that looks
 * new to them.
 */
export function ProgramsPanel({
  programs,
  campuses,
}: {
  programs: ProgramAdminRow[];
  campuses: Campus[];
}) {
  const [serverState, formAction, isPending] = useActionState(
    addProgram,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);
  const [name, setName] = useState("");
  /*
   * Mounts on "every campus" rather than empty, which is the one control in
   * this panel that defaults at all. A programme scoped to one campus by
   * accident is a rep on every other campus losing it from their picker with
   * nothing on screen to explain why — 0087 section 1 makes the same argument
   * about the column default, and the two agree by construction.
   */
  const [isGlobal, setIsGlobal] = useState(true);
  const [campusIds, setCampusIds] = useState<string[]>([]);
  const [retiring, startRetiring] = useTransition();
  const [retireState, setRetireState] = useState<AdminState | null>(null);

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  /** The label an admin already knows: the campus's own, or "All campuses". */
  function campusLabelFor(id: string): string {
    const campus = campuses.find((c) => c.id === id);
    return campus ? campusLabel(campus) : "Unknown campus";
  }

  /*
   * DISPATCHED BY HAND, for the reason `statuses-panel.tsx` and
   * `purposes-panel.tsx` both are. The scope is carried by HIDDEN INPUTS that
   * `CampusMultiSelect` renders, so blanking its state on the success path
   * would queue a re-render React could flush while it was still processing
   * the submit — and what went up would be a programme with no campuses.
   * Building the FormData ourselves fixes the order; dispatching ourselves
   * means React never resets the form afterwards either.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = programSchema.safeParse({ name });
    if (!parsed.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) });
      return;
    }

    // The same check `addProgram` makes on the server and
    // `set_program_campuses()` makes in the database: a non-global programme
    // needs at least one campus. Asked here so the admin is told before the trip.
    const scope = leadCampusScopeSchema.safeParse({
      is_global: isGlobal,
      campus_ids: campusIds,
    });
    if (!scope.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(scope.error) });
      return;
    }

    // Read, send, THEN clear. The snapshot is taken before any setter runs.
    const formData = new FormData(event.currentTarget);
    setClientState(EMPTY_ADMIN_STATE);
    setRetireState(null);
    /*
     * ⚠ INSIDE A TRANSITION, which `log-visit-form.tsx:405` already does and
     * which is not optional. An action from `useActionState` dispatched
     * outside one makes React log "An async function with useActionState was
     * called outside of a transition... isPending will not update correctly" —
     * and the visible cost is the Add button never disabling, so a second tap
     * posts the row twice. The ordering this handler exists for is unchanged:
     * the callback runs synchronously, so the clears below still happen after
     * the FormData snapshot has been taken and sent.
     */
    startTransition(() => formAction(formData));

    setName("");
    setIsGlobal(true);
    setCampusIds([]);
  }

  const renderRow = (row: ProgramAdminRow) => (
    <li key={row.id} className="border-border space-y-2 rounded-md border px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
        {!row.isActive && <Badge variant="neutral">Retired</Badge>}
      </div>

      {/* Which campuses this programme is offered at — a label an admin can read
          at a glance, independent of the editor below that changes it. Neutral
          tone: this is a scope, not an outcome. */}
      <div className="flex flex-wrap gap-1.5">
        {row.isGlobal ? (
          <Badge variant="neutral">All campuses</Badge>
        ) : row.campusIds.length === 0 ? (
          /* Reachable in one window only: a non-global programme whose scope
             RPC failed right after the insert. It is visible to no rep until an
             admin sets its campuses, so it says that rather than showing an
             empty row of badges. */
          <Badge variant="danger">No campus yet</Badge>
        ) : (
          row.campusIds.map((id) => (
            <Badge key={id} variant="neutral">
              {campusLabelFor(id)}
            </Badge>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          className="h-9"
          disabled={retiring}
          onClick={() =>
            startRetiring(async () => {
              setRetireState(await setProgramActive(row.id, !row.isActive));
            })
          }
        >
          {row.isActive ? (
            "Retire"
          ) : (
            <>
              <RotateCcwIcon className="size-4" aria-hidden />
              Restore
            </>
          )}
        </Button>
      </div>

      <ProgramRenameEditor key={`name:${row.name}`} row={row} />

      {/* Remounted on the saved scope so the draft always starts from what the
          database holds — the `key` trick `StatusCampusEditor` is given. */}
      <ProgramCampusEditor
        key={`${row.id}:${row.isGlobal}:${row.campusIds.join(",")}`}
        row={row}
        campuses={campuses}
      />
    </li>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Programmes</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {programs.length === 0 ? (
          <EmptyState
            title="No programmes yet"
            description="A student lead says which programme they are enquiring about, so add at least one. There is no starter list — these are whatever you add."
          />
        ) : (
          <div className="space-y-2">
            <ul className="space-y-2">
              {programs.slice(0, PROGRAMS_PREVIEW).map(renderRow)}
            </ul>
            {programs.length > PROGRAMS_PREVIEW && (
              <CollapsibleSection
                label="the rest of the programmes"
                defaultCollapsed
                showLabel={`View all ${programs.length} programmes`}
                hideLabel="Show less"
              >
                <ul className="space-y-2">
                  {programs.slice(PROGRAMS_PREVIEW).map(renderRow)}
                </ul>
              </CollapsibleSection>
            )}
          </div>
        )}

        {/* Retire and restore answer here rather than inside a row: the list is
            ordered by sort_order, so a message pinned to the row it came from
            would be easy to miss and easy to mistake for another programme's. */}
        {retireState?.error && <FormNotice message={retireState.error} />}
        {retireState?.ok && retireState.message && (
          <p
            role="status"
            className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
          >
            {retireState.message}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="program-name">Add a programme</Label>
            <Input
              id="program-name"
              name="name"
              className="h-11"
              maxLength={120}
              placeholder="e.g. B.Tech Computer Science"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={shown.fieldErrors.name ? true : undefined}
            />
            {fieldError("name")}
          </div>

          <div className="space-y-2">
            <Label>Available at</Label>
            <CampusMultiSelect
              campuses={campuses}
              isGlobal={isGlobal}
              campusIds={campusIds}
              onChange={(next) => {
                setIsGlobal(next.isGlobal);
                setCampusIds(next.campusIds);
              }}
            />
            {fieldError("campus_ids")}
          </div>

          <Button type="submit" className="h-11 w-full" disabled={isPending}>
            <PlusIcon className="size-4" aria-hidden />
            Add
          </Button>

          {shown.error && <FormNotice message={shown.error} />}
          {serverState.ok && serverState.message && (
            <p
              role="status"
              className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
            >
              {serverState.message}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/**
 * Rename one programme, folded away until asked for.
 *
 * ITS OWN COMPONENT, so each row holds its own draft. A single piece of state in
 * the panel would mean typing a name against one programme and saving it onto
 * another — the argument `StatusCampusEditor` makes, and the reason the row
 * passes a `key` carrying the current name: the draft then starts from what the
 * database actually holds rather than from what was typed into the previous
 * render.
 *
 * FOLDED BY DEFAULT because renaming is the rare operation and retiring is the
 * common one, and an always-open text box beside every row would make the list
 * three times as tall for a control most admins will never touch.
 */
function ProgramRenameEditor({ row }: { row: ProgramAdminRow }) {
  const [state, formAction, isPending] = useActionState(
    renameProgram,
    EMPTY_ADMIN_STATE,
  );
  const [renameTo, setRenameTo] = useState(row.name);

  return (
    <CollapsibleSection
      label="rename"
      defaultCollapsed
      showLabel="Rename"
      hideLabel="Cancel rename"
    >
      <form action={formAction} className="space-y-2">
        <input type="hidden" name="id" value={row.id} />
        <Label htmlFor={`program-rename-${row.id}`} className="text-muted-foreground text-xs">
          New name
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`program-rename-${row.id}`}
            name="rename_to"
            className="h-9 w-full sm:w-64"
            maxLength={120}
            value={renameTo}
            onChange={(event) => setRenameTo(event.target.value)}
            aria-invalid={state.fieldErrors.renameTo ? true : undefined}
          />
          <Button
            type="submit"
            variant="outline"
            className="h-9"
            // Nothing to change is not an error, so the control simply does not
            // offer the trip.
            disabled={isPending || renameTo.trim() === row.name}
          >
            <PencilIcon className="size-4" aria-hidden />
            {isPending ? "Saving…" : "Save name"}
          </Button>
        </div>
        {state.fieldErrors.renameTo && (
          <p className="text-danger text-xs">{state.fieldErrors.renameTo}</p>
        )}
        {state.error && <FormNotice message={state.error} />}
        {state.ok && state.message && (
          <p role="status" className="text-success text-xs">
            {state.message}
          </p>
        )}
      </form>
    </CollapsibleSection>
  );
}

/**
 * The campuses one programme is offered at.
 *
 * THE TWIN OF `StatusCampusEditor` in statuses-panel.tsx, deliberately: same
 * control, same "Save campuses" button, same disabled-until-valid rule, same
 * place for the result. Three screens are the same question about three
 * vocabularies, so they should not look like three features.
 */
function ProgramCampusEditor({
  row,
  campuses,
}: {
  row: ProgramAdminRow;
  campuses: Campus[];
}) {
  const [isGlobal, setIsGlobal] = useState(row.isGlobal);
  const [campusIds, setCampusIds] = useState(row.campusIds);
  const [state, setState] = useState<AdminState | null>(null);
  const [saving, startSaving] = useTransition();

  return (
    <div className="space-y-2">
      <CampusMultiSelect
        campuses={campuses}
        isGlobal={isGlobal}
        campusIds={campusIds}
        // A row editor calls the action directly, so there is no form to post
        // hidden fields into.
        inputNames={false}
        disabled={saving}
        onChange={(next) => {
          setIsGlobal(next.isGlobal);
          setCampusIds(next.campusIds);
          setState(null);
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="h-9"
        // "No campuses and not global" is the one selection the RPC refuses, so
        // it is refused here too rather than sent to be rejected.
        disabled={saving || (!isGlobal && campusIds.length === 0)}
        onClick={() =>
          startSaving(async () => {
            setState(await setProgramCampuses(row.id, isGlobal, campusIds));
          })
        }
      >
        <SaveIcon className="size-4" aria-hidden />
        {saving ? "Saving…" : "Save campuses"}
      </Button>
      {state?.error && <FormNotice message={state.error} />}
      {state?.ok && state.message && (
        <p role="status" className="text-success text-xs">
          {state.message}
        </p>
      )}
    </div>
  );
}
