"use client";

import { startTransition, useActionState, useState } from "react";
import { SaveIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RequiredMark } from "@/components/required-mark";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import { changeStudentLeadStatus } from "@/lib/student-lead-actions";
import {
  makeStudentStatusChangeSchema,
  studentStatusIsOpen,
  studentStatusName,
  subStatusesForStatus,
  type StudentLeadCatalogue,
} from "@/lib/validation/student-lead";
import { fieldErrorsFrom } from "@/lib/validation/admin";

/**
 * Move one lead to another status, with the follow-up that follows from it.
 *
 * ⚠ A SEPARATE CONTROL FROM THE EDIT FORM, mirroring the split between
 * `update_student_lead()` and `change_student_lead_status()` in 0088 — and for
 * that split's reason. Changing a status is not an edit: it opens a follow-up
 * or closes one. Folding it into the details form would mean every correction
 * of a misspelled name ran the automation and took the advisory lock, and
 * would give a rep one Save button with two very different consequences.
 *
 * WHAT THE RPC GUARANTEES, so this component does not have to: an OPEN status
 * leaves exactly one pending follow-up carrying the date below, a CLOSED one
 * closes any pending follow-up and nulls the lead's own date, and the trigger
 * records every field that moved. This validates, dispatches and reports.
 *
 * ⚠ THERE IS NO "IS THIS A REOPEN" BRANCH HERE OR ANYWHERE, which is the point
 * of 0088 nulling the date on close: reopening is just an open status with no
 * date, so the ordinary rule below asks for one and FO048 is the backstop. A
 * special case would be a second place for the rule to live.
 */
export function StudentStatusChange({
  leadId,
  catalogue,
  currentStatusId,
  currentSubStatusId,
  currentFollowUpDate,
}: {
  leadId: string;
  catalogue: StudentLeadCatalogue;
  currentStatusId: string;
  currentSubStatusId: string | null;
  currentFollowUpDate: string | null;
}) {
  const [serverState, formAction, isPending] = useActionState(
    changeStudentLeadStatus,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);

  const [statusId, setStatusId] = useState<string | null>(currentStatusId);
  const [subStatusId, setSubStatusId] = useState<string | null>(currentSubStatusId);
  const [followUpDate, setFollowUpDate] = useState(currentFollowUpDate ?? "");
  const [remarks, setRemarks] = useState("");

  // The stale-child guards — `location-picker.tsx`'s `effectiveCityId` under
  // two names. A chosen id that is no longer in the catalogue renders a blank
  // trigger, which looks like a bug.
  const effectiveStatusId = catalogue.statuses.some((row) => row.id === statusId)
    ? statusId
    : null;
  const subStatuses = subStatusesForStatus(catalogue, effectiveStatusId);
  const effectiveSubStatusId = subStatuses.some((row) => row.id === subStatusId)
    ? subStatusId
    : null;

  const statusIsOpen = studentStatusIsOpen(catalogue, effectiveStatusId);
  const statusLabel = studentStatusName(catalogue, effectiveStatusId);
  const changed =
    effectiveStatusId !== currentStatusId ||
    effectiveSubStatusId !== currentSubStatusId ||
    (statusIsOpen && followUpDate !== (currentFollowUpDate ?? "")) ||
    remarks.trim() !== "";

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = makeStudentStatusChangeSchema(catalogue).safeParse({
      lead_id: leadId,
      status_id: effectiveStatusId ?? "",
      sub_status_id: effectiveSubStatusId ?? "",
      follow_up_date: statusIsOpen ? followUpDate : "",
      remarks,
    });
    if (!parsed.success) {
      setClientState({ error: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) });
      return;
    }

    const formData = new FormData(event.currentTarget);
    setClientState(EMPTY_ADMIN_STATE);
    startTransition(() => formAction(formData));
    // The remarks box is the one control cleared on dispatch: it is an
    // ADDITION to the record rather than the record itself, and leaving the
    // last note in it would invite it being saved twice. The pickers keep
    // their values, which are now the lead's.
    setRemarks("");
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <input type="hidden" name="lead_id" value={leadId} />

      <div className="space-y-2">
        <Label>
          Status <RequiredMark />
        </Label>
        <input type="hidden" name="status_id" value={effectiveStatusId ?? ""} />
        <Combobox
          label="Status this lead sits at"
          placeholder="Choose a status"
          searchPlaceholder="Search statuses…"
          emptyMessage="No status matches that."
          value={effectiveStatusId}
          onSelect={(value) => {
            setStatusId(value);
            // The child goes with the parent, or it is refused by the schema,
            // by FO047, and by the rep's own sense of what they picked.
            setSubStatusId(null);
          }}
          options={catalogue.statuses.map((row) => ({
            value: row.id,
            label: row.name,
            hint: row.category === "open" ? "Open" : "Closed",
          }))}
        />
        {fieldError("status_id")}
      </div>

      {subStatuses.length > 0 && (
        <div className="space-y-2">
          <Label>Sub Status</Label>
          <input
            type="hidden"
            name="sub_status_id"
            value={effectiveSubStatusId ?? ""}
          />
          <Combobox
            label={`Sub-status under ${statusLabel ?? "the chosen status"}`}
            placeholder="Choose a sub-status"
            searchPlaceholder="Search sub-statuses…"
            emptyMessage="No sub-status matches that."
            value={effectiveSubStatusId}
            onSelect={setSubStatusId}
            options={subStatuses.map((row) => ({ value: row.id, label: row.name }))}
          />
          {fieldError("sub_status_id")}
        </div>
      )}

      {statusIsOpen ? (
        <div className="space-y-2">
          <Label htmlFor="change-follow-up">
            Follow-up Date <RequiredMark />
          </Label>
          <Input
            id="change-follow-up"
            name="follow_up_date"
            type="date"
            className="h-11 sm:max-w-xs"
            value={followUpDate}
            onChange={(event) => setFollowUpDate(event.target.value)}
            aria-invalid={shown.fieldErrors.follow_up_date ? true : undefined}
          />
          {fieldError("follow_up_date")}
        </div>
      ) : (
        /*
          Said plainly rather than left to be discovered. Closing a lead takes
          its follow-up off the dashboard and nulls its date; a rep who expects
          the date to survive and finds it gone would reasonably think
          something broke.
        */
        effectiveStatusId && (
          <p className="text-muted-foreground text-sm">
            {statusLabel ? `“${statusLabel}” closes this lead` : "This closes the lead"}
            , so its follow-up comes off your dashboard and no date is kept.
            Reopening it later will ask for a new one.
          </p>
        )
      )}

      <div className="space-y-2">
        <Label htmlFor="change-remarks">Add a remark</Label>
        <Textarea
          id="change-remarks"
          name="remarks"
          rows={2}
          maxLength={2000}
          placeholder="What happened?"
          value={remarks}
          onChange={(event) => setRemarks(event.target.value)}
        />
        {fieldError("remarks")}
      </div>

      <Button type="submit" className="h-11" disabled={isPending || !changed}>
        <SaveIcon className="size-4" aria-hidden />
        {isPending ? "Saving…" : "Update status"}
      </Button>

      {shown.error && (
        <FormNotice message={shown.error} fieldErrors={shown.fieldErrors} />
      )}
      {serverState.ok && serverState.message && (
        <p role="status" className="text-success text-sm">
          {serverState.message}
        </p>
      )}
    </form>
  );
}
