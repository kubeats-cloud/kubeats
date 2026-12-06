"use client";

import { startTransition, useActionState, useState } from "react";
import { SaveIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RequiredMark } from "@/components/required-mark";
import { CHECK_FIELDS, FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE, type AdminState } from "@/lib/admin-form-state";
import {
  createStudentLead,
  updateStudentLead,
} from "@/lib/student-lead-actions";
import {
  makeStudentLeadSchema,
  studentStatusIsOpen,
  studentStatusName,
  subStatusesForStatus,
  type StudentLeadCatalogue,
} from "@/lib/validation/student-lead";
import { fieldErrorsFrom } from "@/lib/validation/admin";
import type { StudentLeadDetail } from "@/lib/student-leads";

/**
 * Add or edit one student lead.
 *
 * ONE COMPONENT FOR BOTH, because the fields are identical and the only
 * differences are which action it dispatches and what the button says. Two
 * components would be two places for the dependent-picker logic and the
 * conditional date to drift — and those two are the whole of what is
 * interesting here.
 *
 * ⚠ THE SCHEMA IS BUILT FROM THE CATALOGUE, NEVER FROM A LIST.
 * `makeStudentLeadSchema(catalogue)` is a factory for `makeVisitSchema()`'s
 * reason (visit.ts:372-397): an admin extends the vocabulary from Settings, so
 * a schema holding a hard-coded list would refuse the very status the database
 * just accepted. The browser builds it from the props the server rendered
 * with; the action rebuilds it from a fresh read. Both ends judge one
 * submission by one set of rules, and the server's copy is the one that counts.
 *
 * ⚠ THE FOLLOW-UP DATE IS SHOWN AND REQUIRED ONLY WHEN THE STATUS IS OPEN, and
 * all three of those facts come from the same question —
 * `studentStatusIsOpen()`, which reads `lead_statuses.category` through the
 * catalogue. The database asks the identical question in
 * `enforce_student_follow_up_when_open()` (FO048), so neither side keeps a
 * list and an admin adding an open status gets the rule on both ends for free.
 *
 * ⚠ AND THE HIDDEN FIELD STAYS MOUNTED WHEN THE CONTROL IS HIDDEN. A rep who
 * picks a date, then changes to a closed status, then changes back must not
 * find the date silently gone. The value survives in state, the control simply
 * stops rendering, and the ACTION is what discards it for a closed status —
 * which is also what 0088 does, so sending it would record a date being set
 * and immediately cleared in the history.
 */
export function StudentLeadForm({
  catalogue,
  lead,
}: {
  catalogue: StudentLeadCatalogue;
  /** Absent for the create form; the lead being edited otherwise. */
  lead?: StudentLeadDetail;
}) {
  const editing = lead !== undefined;
  const [serverState, formAction, isPending] = useActionState(
    editing ? updateStudentLead : createStudentLead,
    EMPTY_ADMIN_STATE,
  );
  const [clientState, setClientState] = useState<AdminState>(EMPTY_ADMIN_STATE);

  const [studentName, setStudentName] = useState(lead?.studentName ?? "");
  const [mobile, setMobile] = useState(lead?.mobile ?? "");
  const [email, setEmail] = useState(lead?.email ?? "");
  const [programId, setProgramId] = useState<string | null>(lead?.programId ?? null);
  const [statusId, setStatusId] = useState<string | null>(lead?.statusId ?? null);
  const [subStatusId, setSubStatusId] = useState<string | null>(
    lead?.subStatusId ?? null,
  );
  const [followUpDate, setFollowUpDate] = useState(lead?.followUpDate ?? "");
  const [remarks, setRemarks] = useState(lead?.remarks ?? "");

  /*
   * ⚠ THE STALE-CHILD GUARDS, which are `location-picker.tsx`'s
   * `effectiveCityId` (:312-337) under three names. If a chosen id is no
   * longer in the catalogue the page was rendered with — retired by an admin
   * between the render and the tap — the picker must show NOTHING rather than
   * an id it cannot resolve to a label. A Combobox handed an unknown value
   * renders a blank trigger that looks like a bug.
   */
  const selectedStatus =
    catalogue.statuses.find((row) => row.id === statusId) ?? null;
  const effectiveStatusId = selectedStatus ? statusId : null;

  const effectiveProgramId = catalogue.programs.some((row) => row.id === programId)
    ? programId
    : null;

  /*
   * THE SUB-STATUS IS NARROWED TO THE CHOSEN STATUS, filtered client-side over
   * the preloaded set — `DynamicStatusFields`' pattern
   * (dynamic-status-fields.tsx:28-30). A round trip per selection would make
   * the control feel broken on a phone, and the whole catalogue is a few dozen
   * rows already in the page.
   *
   * AND IT IS DROPPED WHEN THE PARENT CHANGES. A sub-status left over from the
   * previous status is refused by the schema, by FO047 and by the user's own
   * sense of what they picked; clearing it on change is the only behaviour
   * that is not a trap.
   */
  const subStatuses = subStatusesForStatus(catalogue, effectiveStatusId);
  const effectiveSubStatusId = subStatuses.some((row) => row.id === subStatusId)
    ? subStatusId
    : null;

  const statusIsOpen = studentStatusIsOpen(catalogue, effectiveStatusId);
  const statusLabel = studentStatusName(catalogue, effectiveStatusId);

  const shown = serverState.error ? serverState : clientState;
  const fieldError = (key: string) =>
    shown.fieldErrors[key] ? (
      <p className="text-danger text-xs">{shown.fieldErrors[key]}</p>
    ) : null;

  /*
   * DISPATCHED BY HAND, for the reason the Settings panels are: five of this
   * form's values are carried by HIDDEN INPUTS (both pickers, the sub-status,
   * the date and — when editing — the lead id), so a reset that ran inside the
   * submit could empty them while React was still building the FormData.
   * Nothing is cleared here at all on the create path, because the action
   * redirects; the shape is kept so an edit's save cannot develop the bug.
   *
   * ⚠ AND INSIDE A TRANSITION. An action from `useActionState` dispatched
   * outside one makes React log "isPending will not update correctly" and
   * leaves the Save button enabled, so a second tap creates a second lead for
   * the same student. `log-visit-form.tsx:405` is the shape.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = makeStudentLeadSchema(catalogue).safeParse({
      student_name: studentName,
      mobile,
      email,
      program_id: effectiveProgramId ?? "",
      status_id: effectiveStatusId ?? "",
      sub_status_id: effectiveSubStatusId ?? "",
      // Discarded for a closed status, exactly as the action and 0088 do.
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
  }

  return (
    <Card>
      <CardContent className="pt-6">
        <form onSubmit={handleSubmit} className="space-y-4">
          {editing && <input type="hidden" name="lead_id" value={lead.id} />}

          <div className="space-y-2">
            <Label htmlFor="student-name">
              Student Name <RequiredMark />
            </Label>
            <Input
              id="student-name"
              name="student_name"
              className="h-11"
              maxLength={160}
              autoComplete="off"
              value={studentName}
              onChange={(event) => setStudentName(event.target.value)}
              aria-invalid={shown.fieldErrors.student_name ? true : undefined}
            />
            {fieldError("student_name")}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="student-mobile">Mobile</Label>
              <Input
                id="student-mobile"
                name="mobile"
                // `tel` rather than `number`: a phone number is a string of
                // digits, not a quantity, and a number input strips leading
                // zeros and offers a spinner.
                type="tel"
                inputMode="numeric"
                className="h-11"
                maxLength={10}
                autoComplete="off"
                placeholder="10 digits"
                value={mobile}
                onChange={(event) => setMobile(event.target.value)}
                aria-invalid={shown.fieldErrors.mobile ? true : undefined}
              />
              {fieldError("mobile")}
            </div>

            <div className="space-y-2">
              <Label htmlFor="student-email">Email</Label>
              <Input
                id="student-email"
                name="email"
                type="email"
                className="h-11"
                maxLength={254}
                autoComplete="off"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={shown.fieldErrors.email ? true : undefined}
              />
              {fieldError("email")}
            </div>
          </div>

          {/* A Combobox rather than a Select on all three pickers: the lists
              are admin-extensible by design, and that control exists for the
              point a plain Select stops being useful. Searchable, which is
              what makes picking one of thirty programmes a type rather than a
              scroll. */}
          <div className="space-y-2">
            <Label>Program</Label>
            <input type="hidden" name="program_id" value={effectiveProgramId ?? ""} />
            <Combobox
              label="Programme this student is enquiring about"
              placeholder={
                catalogue.programs.length === 0
                  ? "No programmes configured yet"
                  : "Choose a programme"
              }
              searchPlaceholder="Search programmes…"
              emptyMessage="No programme matches that."
              disabled={catalogue.programs.length === 0}
              value={effectiveProgramId}
              onSelect={setProgramId}
              options={catalogue.programs.map((row) => ({
                value: row.id,
                label: row.name,
              }))}
            />
            {fieldError("program_id")}
          </div>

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
                // The child goes with the parent; see the note above.
                setSubStatusId(null);
              }}
              options={catalogue.statuses.map((row) => ({
                value: row.id,
                label: row.name,
                // Searched along with the label, so typing "open" or "closed"
                // narrows usefully — and it tells a rep what the choice
                // implies before they make it.
                hint: row.category === "open" ? "Open" : "Closed",
              }))}
            />
            {fieldError("status_id")}
          </div>

          {/* Only rendered when the chosen status has children. A picker with
              nothing in it is a control that looks broken, and most statuses
              have no sub-status at all. */}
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
                options={subStatuses.map((row) => ({
                  value: row.id,
                  label: row.name,
                }))}
              />
              {fieldError("sub_status_id")}
            </div>
          )}

          {/*
            ⚠ SHOWN ONLY WHEN THE STATUS IS OPEN, and required exactly then.
            The hidden input is inside this branch too, so a closed status
            posts no date at all — which matches what the action sends and what
            0088 stores. The sentence names the status, because "a follow-up
            date is needed" without saying which choice asked for it is the
            error a rep cannot act on.
          */}
          {statusIsOpen && (
            <div className="space-y-2">
              <Label htmlFor="student-follow-up">
                Follow-up Date <RequiredMark />
              </Label>
              <Input
                id="student-follow-up"
                name="follow_up_date"
                type="date"
                className="h-11 sm:max-w-xs"
                value={followUpDate}
                onChange={(event) => setFollowUpDate(event.target.value)}
                aria-invalid={shown.fieldErrors.follow_up_date ? true : undefined}
              />
              <p className="text-muted-foreground text-xs">
                {statusLabel
                  ? `“${statusLabel}” leaves this lead open, so it needs a date to be chased on.`
                  : "An open status needs a date to be chased on."}
              </p>
              {fieldError("follow_up_date")}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="student-remarks">Remarks</Label>
            <Textarea
              id="student-remarks"
              name="remarks"
              rows={3}
              maxLength={2000}
              value={remarks}
              onChange={(event) => setRemarks(event.target.value)}
              aria-invalid={shown.fieldErrors.remarks ? true : undefined}
            />
            {fieldError("remarks")}
          </div>

          <Button type="submit" className="h-11 w-full" disabled={isPending}>
            <SaveIcon className="size-4" aria-hidden />
            {isPending ? "Saving…" : editing ? "Save changes" : "Add lead"}
          </Button>

          {shown.error && (
            <FormNotice message={shown.error} fieldErrors={shown.fieldErrors} />
          )}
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
