"use client";

import { startTransition, useActionState, useState, useTransition } from "react";
import { PlusIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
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
import {
  addCallStatus,
  addStatus,
  setCallStatusActive,
  setCallStatusCampus,
  setStatusActive,
  setStatusCampuses,
} from "@/lib/admin-actions";
import {
  addCallStatusField,
  addStatusField,
  deleteCallStatusField,
  deleteStatusField,
} from "@/lib/status-field-actions";
import type { StatusField } from "@/lib/status-fields";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import {
  fieldErrorsFrom,
  statusCampusesSchema,
  statusSchema,
} from "@/lib/validation/admin";
import {
  CATEGORY_LABELS,
  STATUS_CATEGORIES,
  STATUS_TONES,
  type StatusTone,
} from "@/lib/validation/institute";
import type { StatusAdminRow } from "@/lib/admin";
import { campusLabel, type Campus } from "@/lib/campus-display";
import { CampusMultiSelect } from "@/components/settings/campus-multi-select";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";

/**
 * Not "" — that is indistinguishable from a control nobody has touched. Same
 * sentinel material-upload-form.tsx uses for the same reason: a Radix Select
 * needs a real string value for its "every campus" option. Unlike that form,
 * campus is REQUIRED here rather than optional-with-a-blank-mount — a status
 * has to say which campus sees it or every campus does — so this sentinel is
 * also the field's deliberate default, matching every status added before
 * campus scoping existed.
 */
const ALL_CAMPUSES = "__all__";

/** How many rows stay open before the list folds, as on Purposes and Locations. */
const STATUSES_PREVIEW = 3;

/**
 * The campuses one VISIT status is offered at (migration 0086).
 *
 * THE TWIN OF `PurposeCampusEditor` in purposes-panel.tsx, deliberately: same
 * control, same "Save campuses" button, same disabled-until-valid rule, same
 * place for the result. The two screens are the same question about two
 * vocabularies, so they should not look like two features.
 *
 * ITS OWN COMPONENT, so each row holds its own draft. A single piece of state
 * in the panel would mean opening the picker on one status and saving it onto
 * another — and the row is remounted on a saved scope (the `key` below carries
 * it), so the draft starts from what the database actually holds rather than
 * from what was typed into the previous render.
 *
 * NOT USED FOR CALL STATUSES. `call_statuses` kept 0065's single `campus_id`;
 * see the panel's scope branch below.
 */
function StatusCampusEditor({
  row,
  campuses,
}: {
  row: StatusAdminRow;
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
        // hidden fields into — the same reason PurposeCampusEditor turns them
        // off.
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
        // "No campuses and not global" is the one selection the RPC refuses,
        // so it is refused here too rather than sent to be rejected.
        disabled={saving || (!isGlobal && campusIds.length === 0)}
        onClick={() => startSaving(async () => {
          setState(await setStatusCampuses(row.status, isGlobal, campusIds));
        })}
      >
        <SaveIcon className="size-4" aria-hidden />
        {saving ? "Saving…" : "Save campuses"}
      </Button>
      {state?.error && <FormNotice message={state.error} />}
      {state?.ok && state.message && (
        <p role="status" className="text-success text-xs">{state.message}</p>
      )}
    </div>
  );
}

/**
 * A status vocabulary, which an admin maintains from here.
 *
 * TWO PANELS, ONE COMPONENT (0070). `scope="visit"` edits institute_statuses
 * and `scope="call"` edits call_statuses; the lists are independent, the rules
 * are identical, and the panel picks its actions by scope. Everything below
 * about why this is possible, what the columns mean and why there is no
 * delete applies to both tables unchanged.
 *
 * THIS PANEL ONLY BECAME POSSIBLE IN MIGRATION 0026. Until then the nine
 * statuses were written into two CHECK constraints as literals, so a row added
 * to `institute_statuses` would have inserted happily and then been refused by
 * every institute and visit — a status that exists and can never be used. The
 * columns are foreign keys to that table now, so the table IS the vocabulary.
 *
 * WHAT AN ADMIN IS ACTUALLY DECIDING, and why nothing here has a default:
 *
 *   open / closed  drives Rule 5 — an OPEN status makes a follow-up date
 *                  compulsory, enforced from the database by FO016 — and, from
 *                  stage 5, whether the institute sits in Pending. Guessing it
 *                  would be guessing whether somebody gets chased.
 *   colour         tracks the OUTCOME, not the category, so nothing can compute
 *                  it: "First meeting done" is green and still open.
 *   extra questions  each maps to a real column on `public.visits`. A closed
 *                  vocabulary of groups, never free-form fields.
 *
 * REMOVAL IS RETIREMENT, and there is no second way. Deleting a status would
 * erase what a past visit said, so three foreign keys refuse it and 0027 grants
 * no DELETE at all — not even for a status nothing has used. Retiring takes it
 * out of the rep's picker and leaves every existing visit readable.
 */
export function StatusesPanel({
  scope,
  statuses,
  fields = [],
  campuses = [],
}: {
  /**
   * WHICH VOCABULARY THIS PANEL EDITS (0070). The two lists are independent
   * from the moment an admin changes one, so the panel is told explicitly
   * which actions to call rather than being given a table name by a request.
   * It also keys the DOM ids, because both panels sit on one Settings page and
   * the two lists hold identical status names on day one — duplicate ids
   * would make every label point at whichever input rendered first.
   */
  scope: "visit" | "call";
  statuses: StatusAdminRow[];
  fields?: StatusField[];
  campuses?: Campus[];
}) {
  const isCall = scope === "call";
  const actions = isCall
    ? {
        add: addCallStatus,
        setActive: setCallStatusActive,
        addField: addCallStatusField,
        deleteField: deleteCallStatusField,
        title: "Call statuses",
        emptyHint:
          "A rep has to say where every call leaves the institute, so add at least one.",
      }
    : {
        add: addStatus,
        setActive: setStatusActive,
        addField: addStatusField,
        deleteField: deleteStatusField,
        title: "Institute statuses",
        emptyHint:
          "A rep has to say where every visit leaves the institute, so add at least one.",
      };

  const [serverState, formAction, isPending] = useActionState(
    actions.add,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);
  const [label, setLabel] = useState("");
  const [category, setCategory] = useState("");
  const [tone, setTone] = useState("");
  const [asksDate, setAsksDate] = useState(false);
  const [asksSession, setAsksSession] = useState(false);
  const [asksCount, setAsksCount] = useState(false);
  /*
   * TWO SHAPES FOR ONE QUESTION, because the two vocabularies answer it
   * differently since 0086.
   *
   *   campusId            the CALL list's single campus, defaulting to the
   *                       ALL_CAMPUSES sentinel. 0065's shape, unchanged.
   *   isGlobal/campusIds  the VISIT list's set of campuses, posted as
   *                       `is_global` plus repeated `campus_ids` by
   *                       CampusMultiSelect and read by `addStatus`.
   *
   * Both mount on "every campus" rather than empty — see the Campus field
   * below for why this one control defaults where category and tone do not.
   */
  const [campusId, setCampusId] = useState<string>(ALL_CAMPUSES);
  const [isGlobal, setIsGlobal] = useState(true);
  const [campusIds, setCampusIds] = useState<string[]>([]);
  const [retiring, startRetiring] = useTransition();
  const [campusEditing, startCampusEditing] = useTransition();
  const [campusEditState, setCampusEditState] = useState<
    (AdminState & { status?: string }) | null
  >(null);
  const [fieldMessage, setFieldMessage] = useState<{ error?: string | null; ok?: boolean } | null>(null);

  /** The label an admin already knows: the campus's own, or "All campuses". */
  function campusLabelFor(id: string | null): string {
    if (id === null) return "All campuses";
    const campus = campuses.find((c) => c.id === id);
    return campus ? campusLabel(campus) : "Unknown campus";
  }

  async function handleAddField(event: React.FormEvent<HTMLFormElement>, statusName: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("status", statusName);
    const result = await actions.addField(formData);
    setFieldMessage(result);
    if (result.ok) {
      form.reset();
    }
  }

  async function handleDeleteField(fieldId: string) {
    const result = await actions.deleteField(fieldId);
    setFieldMessage(result);
  }
  /*
   * WHAT RETIRE AND RESTORE SAID, WHICH USED TO BE NOTHING AT ALL.
   *
   * `setStatusActive` returns an AdminState and the click handler below awaited
   * it and dropped it. On any database missing 0026 the UPDATE names a column
   * that is not there, the action returns that as a sentence, and the sentence
   * went nowhere: the badge did not change, no message appeared, and the only
   * evidence left was a row that had not moved. Holding the result is what
   * turns a button that appears dead into one that explains itself.
   */
  const [retireState, setRetireState] = useState<AdminState | null>(null);

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  /*
   * DISPATCHED BY HAND, for the same reason purposes-panel.tsx is.
   *
   * WHAT IT USED TO DO. `action={formAction}` plus an onSubmit that reset all
   * six controls on the SUCCESS path and then let the submit through. Five of
   * them are carried by HIDDEN INPUTS — category, tone and the three asks_*
   * flags — so blanking their state queued a re-render that React flushed
   * while it was still processing the submit, and what went up was a status
   * with no category and no colour. Two controlled Radix Selects were driven
   * back to empty inside the dispatch they were part of at the same time.
   *
   * Building the FormData ourselves fixes the order; dispatching ourselves
   * means React never resets the form afterwards either. log-visit-form.tsx
   * carries the reset half of the chain in full.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = statusSchema.safeParse({
      status: label,
      category,
      tone,
      asks_expected_date: asksDate,
      asks_session_detail: asksSession,
      asks_head_count: asksCount,
      // The VISIT list posts no single campus since 0086 — its scope is
      // checked below — so "" (every campus) is what the shared schema sees.
      campus_id: isCall ? (campusId === ALL_CAMPUSES ? "" : campusId) : "",
    });
    if (!parsed.success) {
      setClientState({
        error: CHECK_FIELDS,
        fieldErrors: fieldErrorsFrom(parsed.error),
      });
      return;
    }

    // The same check `addStatus` makes on the server and
    // `set_status_campuses()` makes in the database: a non-global status needs
    // at least one campus. Asked here so the admin is told before the trip.
    if (!isCall) {
      const scope = statusCampusesSchema.safeParse({
        is_global: isGlobal,
        campus_ids: campusIds,
      });
      if (!scope.success) {
        setClientState({
          error: CHECK_FIELDS,
          fieldErrors: fieldErrorsFrom(scope.error),
        });
        return;
      }
    }

    // Read, send, THEN clear. The snapshot is taken before any setter runs.
    const formData = new FormData(event.currentTarget);
    setClientState(EMPTY_ADMIN_STATE);
    setRetireState(null);
    /*
     * ⚠ INSIDE A TRANSITION, which `log-visit-form.tsx:405` already does and
     * which this handler was missing. An action from `useActionState`
     * dispatched outside one makes React log "An async function with
     * useActionState was called outside of a transition... isPending will not
     * update correctly" — and the visible cost is the Add button never
     * disabling, so a second tap adds the status twice.
     *
     * The ordering this whole function exists for is UNCHANGED: the callback
     * runs synchronously, so the six clears below still happen after the
     * FormData snapshot has been taken and sent.
     */
    startTransition(() => formAction(formData));

    setLabel("");
    setCategory("");
    setTone("");
    setAsksDate(false);
    setAsksSession(false);
    setAsksCount(false);
    // Back to ALL_CAMPUSES / global, not empty — the field is required and
    // that is its intended default, matching every status added before campus
    // scoping existed.
    setCampusId(ALL_CAMPUSES);
    setIsGlobal(true);
    setCampusIds([]);
  }

  const renderRow = (row: StatusAdminRow) => (
    <li
      key={row.status}
      className="border-border space-y-2 rounded-md border px-3 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">
          {row.status}
        </span>
        <Badge variant={row.tone as StatusTone}>
          {row.category === "open" ? "Open" : "Closed"}
        </Badge>
        {!row.isActive && <Badge variant="neutral">Retired</Badge>}
      </div>

      {/* Which campuses this status is offered at — "a column or label" so an
          admin can tell at a glance, independent of the control below that
          changes it. Neutral tone: this is not an outcome, just a scope.
          One badge per campus since 0086, and the same markup for both
          vocabularies: a call status reports its single campus as a
          one-element list (see listCallStatusRows). */}
      <div className="flex flex-wrap gap-1.5">
        {row.isGlobal ? (
          <Badge variant="neutral">All campuses</Badge>
        ) : row.campusIds.length === 0 ? (
          /* Reachable only in one window: a non-global status whose scope RPC
             failed right after the insert. It is visible to no rep until an
             admin sets its campuses, so it says that rather than showing an
             empty row of badges. */
          <Badge variant="danger">No campus yet</Badge>
        ) : (
          row.campusIds.map((id) => (
            <Badge key={id} variant="neutral">{campusLabelFor(id)}</Badge>
          ))
        )}
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {row.asksExpectedDate && <span>asks the date</span>}
        {row.asksSessionDetail && <span>asks the session detail</span>}
        {row.asksHeadCount && <span>asks the student count</span>}
        {/* What decides whether this status can ever be renamed or
            removed. Shown rather than left for an admin to discover
            by being refused. */}
        <span>
          {row.usedBy === 0
            ? "not used yet"
            : `on ${row.usedBy} record${row.usedBy === 1 ? "" : "s"}`}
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
              setRetireState(
                await actions.setActive(row.status, !row.isActive),
              );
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

        {/* Re-scope this one status. Changing it does not touch category, tone
            or the asks_* flags in either branch. */}
        {isCall ? (
          <div className="flex items-center gap-1.5">
            <Label htmlFor={`campus-${scope}-${row.status}`} className="text-muted-foreground text-xs">
              Campus
            </Label>
            <Select
              value={row.campusId ?? ALL_CAMPUSES}
              disabled={campusEditing}
              onValueChange={(value) => {
                const nextCampusId = value === ALL_CAMPUSES ? null : value;
                startCampusEditing(async () => {
                  const result = await setCallStatusCampus(row.status, nextCampusId);
                  setCampusEditState({ ...result, status: row.status });
                });
              }}
            >
              <SelectTrigger
                id={`campus-${scope}-${row.status}`}
                className="h-8 w-auto min-w-[9rem] text-xs"
                aria-label={`Campus for ${row.status}`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_CAMPUSES}>All campuses</SelectItem>
                {campuses.map((campus) => (
                  <SelectItem key={campus.id} value={campus.id}>
                    {campusLabel(campus)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {/* The VISIT vocabulary's editor, which takes several campuses (0086).
          Remounted on the saved scope so the draft always starts from what the
          database holds — the same `key` trick PurposeCampusEditor is given. */}
      {!isCall && (
        <StatusCampusEditor
          key={`${row.status}:${row.isGlobal}:${row.campusIds.join(",")}`}
          row={row}
          campuses={campuses}
        />
      )}

      {campusEditState?.status === row.status && campusEditState.error && (
        <FormNotice message={campusEditState.error} />
      )}
      {campusEditState?.status === row.status &&
        campusEditState.ok &&
        campusEditState.message && (
          <p
            role="status"
            className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-xs"
          >
            {campusEditState.message}
          </p>
        )}

      {/* Status-specific dynamic fields, folded by default: the configured
          list plus the add form is the biggest scroll source in this panel. */}
      {(() => {
        const statusFields = fields.filter((f) => f.status === row.status);
        return (
          <div className="mt-3 border-t pt-2">
            <CollapsibleSection
              label="dynamic fields"
              defaultCollapsed
              showLabel={`Show dynamic fields (${statusFields.length})`}
              hideLabel="Hide dynamic fields"
            >
              <div className="space-y-2 text-xs">
                {statusFields.length > 0 ? (
                  <div className="space-y-1.5 rounded-md bg-muted/40 p-2">
                    {statusFields.map((field) => (
                      <div
                        key={field.id}
                        className="flex items-center justify-between gap-2 border-b border-border/50 pb-1 last:border-0 last:pb-0"
                      >
                        <div className="space-x-1.5">
                          <span className="font-medium text-foreground">{field.fieldName}</span>
                          <span className="text-muted-foreground">
                            (Dropdown: {field.options.join(", ")})
                          </span>
                          {field.isRequired && (
                            <Badge variant="danger" className="text-[10px] px-1 py-0">
                              Required
                            </Badge>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-danger hover:text-danger text-xs"
                          onClick={() => handleDeleteField(field.id)}
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground italic">No status-specific fields configured yet.</p>
                )}

                {row.isActive && (
                  <form
                    onSubmit={(e) => handleAddField(e, row.status)}
                    className="mt-2 space-y-2.5 rounded-md border p-2.5 bg-background"
                  >
                    <div className="space-y-1">
                      <Label className="text-xs">Field Name</Label>
                      <Input
                        name="field_name"
                        placeholder="e.g. Outcome"
                        className="h-8 text-xs"
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">
                        Dropdown Options (comma or newline separated)
                      </Label>
                      <Input
                        name="options"
                        placeholder="e.g. Positive, Follow-up Needed, Rejected"
                        className="h-8 text-xs"
                        required
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Checkbox id={`req-${scope}-${row.status}`} name="is_required" />
                      <Label htmlFor={`req-${scope}-${row.status}`} className="text-xs cursor-pointer">
                        Mark as required field
                      </Label>
                    </div>
                    <Button type="submit" size="sm" className="h-7 text-xs">
                      Save dynamic field
                    </Button>
                  </form>
                )}
              </div>
            </CollapsibleSection>
          </div>
        );
      })()}
    </li>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{actions.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {statuses.length === 0 ? (
          <EmptyState title="No statuses yet" description={actions.emptyHint} />
        ) : (
          <div className="space-y-2">
            <ul className="space-y-2">
              {statuses.slice(0, STATUSES_PREVIEW).map(renderRow)}
            </ul>
            {statuses.length > STATUSES_PREVIEW && (
              <CollapsibleSection
                label="statuses"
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

        {fieldMessage?.error && <FormNotice message={fieldMessage.error} />}
        {fieldMessage?.ok && (
          <p
            role="status"
            className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
          >
            Dynamic field saved successfully.
          </p>
        )}

        {/* Retire and restore answer here rather than inside a row: the list is
            ordered by sort_order, so a message pinned to the row it came from
            would be easy to miss and easy to mistake for another status's. */}
        {retireState?.error && <FormNotice message={retireState.error} />}
        {retireState?.ok && retireState.message && (
          <p
            role="status"
            className="bg-success-subtle text-success-subtle-foreground rounded-md px-3 py-2 text-sm"
          >
            {retireState.message}
          </p>
        )}

        {/*
          NO `action` PROP. It had one, DELIBERATELY, on the reasoning that both
          Selects mount EMPTY so a Radix revert lands on nothing and
          `statusSchema` refuses it with a sentence. That reasoning was sound
          and is now beside the point: the danger here was this form's own
          onSubmit clearing controlled state that five hidden fields depend on,
          WHILE React was submitting. handleSubmit above carries the chain.

          Mounting EMPTY is still right on its own merits. A category pre-set to
          "open" would silently decide that a status makes a follow-up
          compulsory; a colour pre-set to neutral would make every new status
          look finished.
        */}
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor={`status-label-${scope}`}>Add a status</Label>
            <Input
              id={`status-label-${scope}`}
              name="status"
              className="h-11"
              maxLength={80}
              placeholder="e.g. Awaiting trustee sign-off"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              aria-invalid={shown.fieldErrors.status ? true : undefined}
            />
            {fieldError("status")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Does it leave the institute open?</Label>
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
                  {STATUS_CATEGORIES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {CATEGORY_LABELS[option]}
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
                  <SelectValue placeholder="Choose a colour" />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_TONES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {TONE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("tone")}
            </div>
          </div>

          {/* UNLIKE category and tone above, campus mounts to a real default
              rather than empty — "All campuses" is the right answer unless an
              admin has a reason to say otherwise, and a status scoped by
              accident is a rep on every other campus losing it with no clue
              why. True of both branches below. */}
          {isCall ? (
            <div className="space-y-2">
              <Label>Campus</Label>
              <input
                type="hidden"
                name="campus_id"
                value={campusId === ALL_CAMPUSES ? "" : campusId}
              />
              <Select value={campusId} onValueChange={setCampusId}>
                <SelectTrigger
                  className="h-11 w-full"
                  aria-label="Campus"
                  aria-invalid={shown.fieldErrors.campus_id ? true : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_CAMPUSES}>All campuses</SelectItem>
                  {campuses.map((campus) => (
                    <SelectItem key={campus.id} value={campus.id}>
                      {campusLabel(campus)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("campus_id")}
            </div>
          ) : (
            /* SEVERAL CAMPUSES, SINCE 0086 — the same control and the same
               "Available at" label the Purposes panel uses, so the two
               vocabularies ask one question one way. CampusMultiSelect posts
               `is_global` and a repeated `campus_ids` field itself, which is
               what `addStatus` reads. */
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
          )}

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium">
              What else should the report ask for?
            </legend>
            <input
              type="hidden"
              name="asks_expected_date"
              value={asksDate ? "yes" : "no"}
            />
            <input
              type="hidden"
              name="asks_session_detail"
              value={asksSession ? "yes" : "no"}
            />
            <input
              type="hidden"
              name="asks_head_count"
              value={asksCount ? "yes" : "no"}
            />
            <Ask
              id={`asks-date-${scope}`}
              label="The session or campus-visit date"
              checked={asksDate}
              onChange={setAsksDate}
            />
            <Ask
              id={`asks-session-${scope}`}
              label="The session topic and who took it"
              checked={asksSession}
              onChange={setAsksSession}
            />
            <Ask
              id={`asks-count-${scope}`}
              label="The number of students"
              checked={asksCount}
              onChange={setAsksCount}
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

/** What each colour is for, in the words the palette uses elsewhere. */
const TONE_LABELS: Record<StatusTone, string> = {
  success: "Green: done or achieved",
  warning: "Amber: scheduled or in progress",
  danger: "Red: waiting on someone else",
  neutral: "Slate: finished, no further action",
};

function Ask({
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
