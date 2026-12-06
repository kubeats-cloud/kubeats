"use client";

import { startTransition, useActionState, useState, useTransition } from "react";
import { PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState } from "@/components/states";
import { CollapsibleSection } from "@/components/activity/collapsible-section";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import {
  addLeadSubStatus,
  renameLeadSubStatus,
  setLeadSubStatusActive,
} from "@/lib/student-lead-admin-actions";
import {
  leadSubStatusSchema,
  subStatusesOf,
  type LeadStatusAdminRow,
  type LeadSubStatusAdminRow,
} from "@/lib/student-lead-config";
import { fieldErrorsFrom } from "@/lib/validation/admin";

/** How many rows stay open before the list folds, as on every other panel. */
const SUB_STATUSES_PREVIEW = 3;

/**
 * The status vocabulary's CHILD level: pick a parent status, then manage the
 * sub-statuses under it.
 *
 * ⚠ A DEPENDENT PICKER, AND THE FILTER IS CLIENT-SIDE ON A PRELOADED SET. The
 * whole catalogue arrives with the page and `subStatusesOf()` narrows it to the
 * chosen parent — which is `DynamicStatusFields`' pattern (it filters `fields`
 * by the chosen status) and the right one here for its reason: this is a few
 * dozen rows an admin is already looking at, and a round trip per selection
 * would make the picker feel broken on a phone. The alternative shape — a
 * `?status=` round trip — would also lose the add form's draft on every change
 * of parent.
 *
 * ⚠ A `Combobox` RATHER THAN A `Select` FOR THE PARENT, which is a judgement
 * about growth rather than about today's ten rows. That control exists for "the
 * point a plain Select stops being useful", and this list is admin-extensible by
 * design — the client's spec names ten statuses and nothing caps them. It is
 * also searchable, which is what makes picking "Admission Taken Elsewhere" out
 * of a list one tap rather than a scroll. The same call commit a7a6e03 made for
 * the institute and purpose pickers.
 *
 * ⚠ RETIRED PARENTS ARE OFFERED, AND DELIBERATELY. A retired status still has
 * sub-statuses, and an admin restoring it needs to see and fix what hangs off
 * it first — so the parent list is every status, with the retired ones marked
 * in the picker's own hint line. This is the same reason `listLeadStatusRows()`
 * is not a catalogue read: a panel that hid what an admin retired would offer
 * no way back.
 *
 * NO CAMPUS CONTROL ANYWHERE ON THIS PANEL, and that is migration 0087's
 * difference 4 rather than an omission. A sub-status inherits its parent's
 * audience or it means nothing — "Fees Discussion Pending" under a status
 * Kolkata cannot see is a row with nowhere to be used — so `lead_sub_statuses`
 * has no campus column, no junction and no scope RPC. Scoping the PARENT is how
 * a sub-status is scoped, which is done one panel up.
 */
export function LeadSubStatusesPanel({
  statuses,
  subStatuses,
}: {
  statuses: LeadStatusAdminRow[];
  subStatuses: LeadSubStatusAdminRow[];
}) {
  const [serverState, formAction, isPending] = useActionState(
    addLeadSubStatus,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);
  /*
   * Mounts EMPTY rather than on the first status, and that is the same call
   * `PurposesPanel`'s activity picker makes. Pre-selecting a parent would let
   * an admin add "Call Not Answered" under whichever status happened to sort
   * first — and a sub-status under the wrong parent is invisible until a rep
   * cannot find it.
   */
  const [statusId, setStatusId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [retiring, startRetiring] = useTransition();
  const [retireState, setRetireState] = useState<AdminState | null>(null);

  const selected = statuses.find((row) => row.id === statusId) ?? null;
  /*
   * ⚠ THE STALE-CHILD GUARD, which is `location-picker.tsx`'s `effectiveCityId`
   * under another name. If the chosen parent is no longer in the list the page
   * was rendered with — retired and filtered out upstream, or renamed away — the
   * picker must show nothing rather than an id it cannot resolve to a label.
   */
  const effectiveStatusId = selected ? statusId : null;
  const children = subStatusesOf(subStatuses, effectiveStatusId);

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = leadSubStatusSchema.safeParse({
      // `?? ""` rather than `?? undefined`: the schema's message for a missing
      // parent is the one an admin needs ("Choose which status this sits
      // under"), and an absent key would report a type error instead.
      status_id: effectiveStatusId ?? "",
      name,
    });
    if (!parsed.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) });
      return;
    }

    // Read, send, THEN clear. The parent is deliberately KEPT — an admin adding
    // sub-statuses is almost always adding several under one status, and
    // resetting the picker would cost a selection per row.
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
  }

  const renderRow = (row: LeadSubStatusAdminRow) => (
    <li key={row.id} className="border-border space-y-2 rounded-md border px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
        {!row.isActive && <Badge variant="neutral">Retired</Badge>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          className="h-9"
          disabled={retiring}
          onClick={() =>
            startRetiring(async () => {
              setRetireState(await setLeadSubStatusActive(row.id, !row.isActive));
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

      <SubStatusRenameEditor key={`name:${row.name}`} row={row} />
    </li>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Sub statuses</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {statuses.length === 0 ? (
          <EmptyState
            title="Add a status first"
            description="A sub-status sits under one lead status, so there has to be a status for it to belong to."
          />
        ) : (
          <>
            <div className="space-y-2">
              <Label>Status</Label>
              <Combobox
                label="Status this sub-status sits under"
                placeholder="Choose a status"
                searchPlaceholder="Search statuses…"
                emptyMessage="No status matches that."
                value={effectiveStatusId}
                onSelect={(value) => {
                  setStatusId(value);
                  // A parent change invalidates whatever the last add said.
                  setClientState(EMPTY_ADMIN_STATE);
                  setRetireState(null);
                }}
                options={statuses.map((row) => ({
                  value: row.id,
                  label: row.name,
                  // The hint is searched along with the label, so typing
                  // "closed" or "retired" narrows the list usefully.
                  hint: [
                    row.category === "open" ? "Open" : "Closed",
                    row.isActive ? null : "retired",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                }))}
              />
              {fieldError("status_id")}
            </div>

            {!effectiveStatusId ? (
              <p className="text-muted-foreground text-sm">
                Pick a status above to see and manage its sub-statuses.
              </p>
            ) : (
              <>
                {!selected?.isActive && (
                  <p className="text-muted-foreground text-sm">
                    &ldquo;{selected?.name}&rdquo; is retired, so nothing below it is
                    offered to a rep. Restore the status to bring its sub-statuses
                    back with it.
                  </p>
                )}

                {children.length === 0 ? (
                  <EmptyState
                    title="No sub-statuses yet"
                    description={`Nothing sits under “${selected?.name}”. A status does not need any — add one only where a rep has a real second answer to give.`}
                  />
                ) : (
                  <div className="space-y-2">
                    <ul className="space-y-2">
                      {children.slice(0, SUB_STATUSES_PREVIEW).map(renderRow)}
                    </ul>
                    {children.length > SUB_STATUSES_PREVIEW && (
                      <CollapsibleSection
                        label="the rest of the sub-statuses"
                        defaultCollapsed
                        showLabel={`View all ${children.length} sub-statuses`}
                        hideLabel="Show less"
                      >
                        <ul className="space-y-2">
                          {children.slice(SUB_STATUSES_PREVIEW).map(renderRow)}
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
              </>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              {/* The picker is a controlled component with no name of its own,
                  so the parent rides up as a hidden field — the same way
                  CampusMultiSelect posts its scope. */}
              <input type="hidden" name="status_id" value={effectiveStatusId ?? ""} />
              <div className="space-y-2">
                <Label htmlFor="sub-status-name">
                  Add a sub-status{selected ? ` under “${selected.name}”` : ""}
                </Label>
                <Input
                  id="sub-status-name"
                  name="name"
                  className="h-11"
                  maxLength={120}
                  placeholder="e.g. Requested Callback"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={shown.fieldErrors.name ? true : undefined}
                />
                {fieldError("name")}
              </div>

              <Button
                type="submit"
                className="h-11 w-full"
                // No parent means nothing to add it to, and the schema would
                // refuse it — so the control does not offer the trip.
                disabled={isPending || !effectiveStatusId}
              >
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
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Rename one sub-status. Folded by default; see `ProgramRenameEditor`.
 *
 * IT CANNOT REPARENT. There is no status field here and `renameLeadSubStatus()`
 * writes none, so a rename cannot move a sub-status to another status by
 * accident — a different decision with a different consequence, and not one
 * this pass offers.
 */
function SubStatusRenameEditor({ row }: { row: LeadSubStatusAdminRow }) {
  const [state, formAction, isPending] = useActionState(
    renameLeadSubStatus,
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
          htmlFor={`sub-status-rename-${row.id}`}
          className="text-muted-foreground text-xs"
        >
          New name
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`sub-status-rename-${row.id}`}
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
