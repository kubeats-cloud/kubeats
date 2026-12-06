"use client";

import { startTransition, useActionState, useState, useTransition } from "react";
import {
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState } from "@/components/states";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { CampusMultiSelect } from "@/components/settings/campus-multi-select";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import {
  addLeadStatus,
  renameLeadStatus,
  setLeadStatusActive,
  setLeadStatusCampuses,
  setLeadStatusFlags,
} from "@/lib/student-lead-admin-actions";
import {
  hasActiveAdmissionStatus,
  LEAD_CATEGORY_LABELS,
  LEAD_STATUS_CATEGORIES,
  LEAD_STATUS_TONES,
  LEAD_TONE_DEFAULT,
  LEAD_TONE_LABELS,
  leadCampusScopeSchema,
  leadStatusSchema,
  type LeadStatusAdminRow,
} from "@/lib/student-lead-config";
import { fieldErrorsFrom } from "@/lib/validation/admin";
import { campusLabel, type Campus } from "@/lib/campus-display";

/** How many rows stay open before the list folds, as on Purposes and Statuses. */
const STATUSES_PREVIEW = 3;

/**
 * The student-lead status vocabulary's PARENT level, which an admin maintains
 * from here.
 *
 * WHAT AN ADMIN IS ACTUALLY DECIDING, and why only the colour has a default:
 *
 *   open / closed   whether the lead is still in play. Pass 2's automation
 *                   reads it to decide whether changing a lead's status OPENS a
 *                   follow-up or CLOSES one, and Pass 4's report counts Open and
 *                   Closed off it. Guessing it would be guessing whether
 *                   somebody gets chased — the same reason `statuses-panel.tsx`
 *                   mounts its category selector empty.
 *   colour          tracks the OUTCOME, not the category, so nothing can compute
 *                   it. It DOES default, to slate, because 0087 defaults the
 *                   column the same way and a Badge with no variant has no
 *                   colour at all rather than a neutral one.
 *   the two flags   which report metric this status feeds. Off unless asked for.
 *
 * ⚠ THE FLAGS ARE THE POINT OF THIS PANEL, AND THEY ARE WHY PASS 4 CAN EXIST.
 * The client's spec asks for the report's metrics to follow the CONFIGURED
 * statuses rather than literal names. `leads_report()` (0082) and
 * `lead_target_achievement()` (0084) both filter on string literals —
 * `ilike 'Admitted'`, `ilike 'Verified'` — which is correct there, because they
 * read Meritto's vocabulary and KUbeats does not own it. It would be wrong here:
 * renaming "Admission Confirmed" on this screen would silently take the metric
 * to zero with nothing anywhere to say why. So the metric asks a column that
 * travels with the row, and this is where it is set.
 *
 * ⚠ AND THAT IS WHY THE WARNING BELOW IS NOT DECORATION.
 * `lead_statuses_one_admission_confirmed` guarantees AT MOST ONE row carries the
 * admission flag; a unique index has nothing to say about NONE. Retiring the
 * flagged status is the realistic way to reach zero, which is allowed —
 * `setLeadStatusActive()` deliberately does not refuse it — and the consequence
 * is Pass 4's Confirmed-admissions count and conversion rate reading a flat zero
 * for ever. `hasActiveAdmissionStatus()` is the question and the notice is the
 * answer, which is the same arrangement 0025's assertion block has with the
 * weekly metrics: a metric with nothing behind it cannot be earned, and failing
 * silently is the one outcome worth engineering against.
 *
 * REMOVAL IS RETIREMENT. 0087 grants no DELETE on `public.lead_statuses` to
 * anybody, and from Pass 2 a lead will point at one.
 */
export function LeadStatusesPanel({
  statuses,
  campuses,
}: {
  statuses: LeadStatusAdminRow[];
  campuses: Campus[];
}) {
  const [serverState, formAction, isPending] = useActionState(
    addLeadStatus,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [tone, setTone] = useState<string>(LEAD_TONE_DEFAULT);
  const [admissionConfirmed, setAdmissionConfirmed] = useState(false);
  const [interested, setInterested] = useState(false);
  const [isGlobal, setIsGlobal] = useState(true);
  const [campusIds, setCampusIds] = useState<string[]>([]);
  const [retiring, startRetiring] = useTransition();
  const [retireState, setRetireState] = useState<AdminState | null>(null);

  /** The one place the "no admission status" question is asked. See the header. */
  const admissionCovered = hasActiveAdmissionStatus(statuses);

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  function campusLabelFor(id: string): string {
    const campus = campuses.find((c) => c.id === id);
    return campus ? campusLabel(campus) : "Unknown campus";
  }

  /*
   * DISPATCHED BY HAND. Five of this form's controls are carried by HIDDEN
   * INPUTS — category, tone, both flags and the campus scope — so clearing
   * their state on the success path inside the submit would queue a re-render
   * React could flush while it was still processing it, and what went up would
   * be a status with no category and no colour. `statuses-panel.tsx` carries the
   * long version of this; it is the same bug and the same fix.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = leadStatusSchema.safeParse({
      name,
      category,
      tone,
      is_admission_confirmed: admissionConfirmed,
      is_interested: interested,
    });
    if (!parsed.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) });
      return;
    }

    const scope = leadCampusScopeSchema.safeParse({
      is_global: isGlobal,
      campus_ids: campusIds,
    });
    if (!scope.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(scope.error) });
      return;
    }

    // Read, send, THEN clear.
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
    setCategory("");
    // Back to slate rather than empty — the field is required and that is both
    // its intended default and 0087's column default.
    setTone(LEAD_TONE_DEFAULT);
    setAdmissionConfirmed(false);
    setInterested(false);
    setIsGlobal(true);
    setCampusIds([]);
  }

  const renderRow = (row: LeadStatusAdminRow) => (
    <li key={row.id} className="border-border space-y-2 rounded-md border px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
        <Badge variant={row.tone}>
          {row.category === "open" ? "Open" : "Closed"}
        </Badge>
        {!row.isActive && <Badge variant="neutral">Retired</Badge>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {row.isGlobal ? (
          <Badge variant="neutral">All campuses</Badge>
        ) : row.campusIds.length === 0 ? (
          <Badge variant="danger">No campus yet</Badge>
        ) : (
          row.campusIds.map((id) => (
            <Badge key={id} variant="neutral">
              {campusLabelFor(id)}
            </Badge>
          ))
        )}
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {row.isAdmissionConfirmed && <span>counts as a confirmed admission</span>}
        {row.isInterested && <span>counts as interest</span>}
        {/* What retiring this status will take with it. Shown rather than left
            for an admin to discover by a picker going quiet. */}
        <span>
          {row.subStatusCount === 0
            ? "no sub-statuses"
            : `${row.subStatusCount} sub-status${row.subStatusCount === 1 ? "" : "es"}`}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          className="h-9"
          disabled={retiring}
          onClick={() =>
            startRetiring(async () => {
              setRetireState(await setLeadStatusActive(row.id, !row.isActive));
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

      <LeadStatusRenameEditor key={`name:${row.name}`} row={row} />

      <LeadStatusFlagsEditor
        key={`flags:${row.isAdmissionConfirmed}:${row.isInterested}`}
        row={row}
      />

      <LeadStatusCampusEditor
        key={`${row.id}:${row.isGlobal}:${row.campusIds.join(",")}`}
        row={row}
        campuses={campuses}
      />
    </li>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Lead statuses</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/*
          ⚠ THE ONE WARNING ON THIS SCREEN, and it earns its place. See the
          header: the index can promise at most one admission status and nothing
          about none, and the failure is a report metric that reads zero for ever
          without complaining. Rendered above the list so it is the first thing
          read, and `role="status"` rather than `role="alert"` because nothing is
          broken yet — a configuration is incomplete.
        */}
        {statuses.length > 0 && !admissionCovered && (
          <div
            role="status"
            className="border-warning flex items-start gap-2 border-l-2 py-0.5 pl-3"
          >
            <TriangleAlertIcon
              className="text-warning mt-0.5 size-4 shrink-0"
              aria-hidden
            />
            <p className="text-sm">
              No active status is marked as the confirmed admission. Until one is,
              the lead report&rsquo;s confirmed-admission count and conversion rate
              will read zero. Tick &ldquo;Counts as a confirmed admission&rdquo; on
              whichever status means the admission is done.
            </p>
          </div>
        )}

        {statuses.length === 0 ? (
          <EmptyState
            title="No lead statuses yet"
            description="A student lead has to sit at a status, so add at least one open and one closed."
          />
        ) : (
          <div className="space-y-2">
            <ul className="space-y-2">
              {statuses.slice(0, STATUSES_PREVIEW).map(renderRow)}
            </ul>
            {statuses.length > STATUSES_PREVIEW && (
              <CollapsibleSection
                label="the rest of the statuses"
                defaultCollapsed
                showLabel={`View all ${statuses.length} statuses`}
                hideLabel="Show less"
              >
                <ul className="space-y-2">
                  {statuses.slice(STATUSES_PREVIEW).map(renderRow)}
                </ul>
              </CollapsibleSection>
            )}
          </div>
        )}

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
            <Label htmlFor="lead-status-name">Add a status</Label>
            <Input
              id="lead-status-name"
              name="name"
              className="h-11"
              maxLength={120}
              placeholder="e.g. Awaiting document upload"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={shown.fieldErrors.name ? true : undefined}
            />
            {fieldError("name")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Does it leave the lead open?</Label>
              <input type="hidden" name="category" value={category} />
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger
                  className="h-11 w-full"
                  aria-label="Open or closed"
                  aria-invalid={shown.fieldErrors.category ? true : undefined}
                >
                  <SelectValue placeholder="Open or closed" />
                </SelectTrigger>
                <SelectContent>
                  {LEAD_STATUS_CATEGORIES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {LEAD_CATEGORY_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("category")}
            </div>

            <div className="space-y-2">
              <Label>Badge colour</Label>
              <input type="hidden" name="tone" value={tone} />
              <Select value={tone} onValueChange={setTone}>
                <SelectTrigger
                  className="h-11 w-full"
                  aria-label="Badge colour"
                  aria-invalid={shown.fieldErrors.tone ? true : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LEAD_STATUS_TONES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {LEAD_TONE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("tone")}
            </div>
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

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium">
              What should the lead report count this as?
            </legend>
            <input
              type="hidden"
              name="is_admission_confirmed"
              value={admissionConfirmed ? "yes" : "no"}
            />
            <input
              type="hidden"
              name="is_interested"
              value={interested ? "yes" : "no"}
            />
            <Flag
              id="lead-status-admission"
              label="Counts as a confirmed admission (only one status may)"
              checked={admissionConfirmed}
              onChange={setAdmissionConfirmed}
            />
            <Flag
              id="lead-status-interested"
              label="Counts as interest (several statuses may)"
              checked={interested}
              onChange={setInterested}
            />
          </fieldset>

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

/** Rename one status. Folded by default; see `ProgramRenameEditor`. */
function LeadStatusRenameEditor({ row }: { row: LeadStatusAdminRow }) {
  const [state, formAction, isPending] = useActionState(
    renameLeadStatus,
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
        <Label
          htmlFor={`lead-status-rename-${row.id}`}
          className="text-muted-foreground text-xs"
        >
          New name
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`lead-status-rename-${row.id}`}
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
 * The two report flags on one existing status.
 *
 * ⚠ A SAVE BUTTON RATHER THAN TWO LIVE TOGGLES, which is the one place this
 * panel does not copy `statuses-panel.tsx`'s row controls. The admission flag is
 * refused by a unique index when another status already holds it, so a toggle
 * that wrote on change would fire a refusal from a control the admin had merely
 * brushed past. Both flags therefore move together on an explicit tap, and the
 * action writes those two columns and nothing else — so a re-flag cannot carry a
 * stale name or category back over the row.
 */
function LeadStatusFlagsEditor({ row }: { row: LeadStatusAdminRow }) {
  const [admissionConfirmed, setAdmissionConfirmed] = useState(
    row.isAdmissionConfirmed,
  );
  const [interested, setInterested] = useState(row.isInterested);
  const [state, setState] = useState<AdminState | null>(null);
  const [saving, startSaving] = useTransition();

  const changed =
    admissionConfirmed !== row.isAdmissionConfirmed ||
    interested !== row.isInterested;

  return (
    <CollapsibleSection
      label="report settings"
      defaultCollapsed
      showLabel="Report settings"
      hideLabel="Hide report settings"
    >
      <div className="space-y-2">
        <Flag
          id={`lead-status-admission-${row.id}`}
          label="Counts as a confirmed admission"
          checked={admissionConfirmed}
          onChange={(value) => {
            setAdmissionConfirmed(value);
            setState(null);
          }}
        />
        <Flag
          id={`lead-status-interested-${row.id}`}
          label="Counts as interest"
          checked={interested}
          onChange={(value) => {
            setInterested(value);
            setState(null);
          }}
        />
        <Button
          type="button"
          variant="outline"
          className="h-9"
          disabled={saving || !changed}
          onClick={() =>
            startSaving(async () => {
              setState(
                await setLeadStatusFlags(row.id, admissionConfirmed, interested),
              );
            })
          }
        >
          <SaveIcon className="size-4" aria-hidden />
          {saving ? "Saving…" : "Save report settings"}
        </Button>
        {state?.error && <FormNotice message={state.error} />}
        {state?.ok && state.message && (
          <p role="status" className="text-success text-xs">
            {state.message}
          </p>
        )}
      </div>
    </CollapsibleSection>
  );
}

/** The campuses one lead status is offered at. `StatusCampusEditor`'s twin. */
function LeadStatusCampusEditor({
  row,
  campuses,
}: {
  row: LeadStatusAdminRow;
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
        disabled={saving || (!isGlobal && campusIds.length === 0)}
        onClick={() =>
          startSaving(async () => {
            setState(await setLeadStatusCampuses(row.id, isGlobal, campusIds));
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

/** One labelled checkbox. `Ask` in statuses-panel.tsx, under its own name. */
function Flag({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <Label htmlFor={id} className="text-sm font-normal">
        {label}
      </Label>
    </div>
  );
}
