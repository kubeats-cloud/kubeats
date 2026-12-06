"use client";

import { startTransition, useActionState, useState } from "react";
import { UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { FormNotice } from "@/components/form-notice";
import { EMPTY_ADMIN_STATE } from "@/lib/admin-form-state";
import { reassignStudentLead } from "@/lib/student-lead-reassign-actions";
import type { CampusRep } from "@/lib/admin";

/**
 * Who a student lead belongs to, and how an admin moves it.
 *
 * ⚠ ADMIN-ONLY, AND RENDERED NOWHERE ELSE. `guard_student_lead_owner()`
 * (FO052, migration 0090) refuses a `rep_id` change by anybody else, so
 * showing this to a rep would offer them a control they are refused — the
 * reasoning `ReassignOwner` gives for the institute twin.
 *
 * ⚠ WHAT THIS ACTUALLY DOES IS GRANT AND REVOKE ACCESS, not update a field.
 * `student_leads.rep_id` is the column `student_leads_select` (0088) keys on,
 * so moving it hands one rep the lead, its history and its row on their
 * dashboard, and takes all three from another. The confirmation wording says
 * so rather than reading like an edit.
 *
 * ⚠ AND IT CARRIES THE WORK WITH IT. `reassign_student_lead()` moves the
 * lead's PENDING follow-ups to the new rep and its campus with them, in one
 * transaction — because `student_follow_ups` holds its own `rep_id`, so a
 * lead moved alone would be listed by one person and chased by another. The
 * sentence under the picker says that, because a supervisor reassigning work
 * needs to know whether the chase moved too.
 *
 * ANY ACTIVE REP, ON ANY CAMPUS. Cross-campus moves are the point —
 * `listAllReps()` lists the whole team, and 0090 deliberately leaves out the
 * campus check `guard_institute_owner()` has, exactly as 0062 concluded for
 * institutes. The lead's campus follows the rep rather than blocking the move.
 *
 * AND NOT THE CURRENT OWNER. Reassigning to whoever already holds it is a
 * write that changes nothing and then reports success, which is worse than
 * being refused — the RPC refuses it too, and this takes them out of the list
 * so the case does not arise.
 */
export function ReassignStudentLead({
  leadId,
  ownerId,
  ownerName,
  reps,
}: {
  leadId: string;
  /**
   * The owner's id, so they can be taken out of the candidates.
   *
   * Separate from `ownerName` because a name cannot be matched safely: two
   * reps may share one, and `rep_id` is what the action writes.
   */
  ownerId: string;
  ownerName: string | null;
  /** Every active rep, on any campus. */
  reps: CampusRep[];
}) {
  const [state, formAction, isPending] = useActionState(
    reassignStudentLead,
    EMPTY_ADMIN_STATE,
  );
  const [member, setMember] = useState<string | null>(null);

  const candidates = reps.filter((rep) => rep.id !== ownerId);

  if (candidates.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        There is no other rep to move this lead to.
      </p>
    );
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        /*
         * ⚠ INSIDE A TRANSITION. An action from `useActionState` dispatched
         * outside one makes React log "isPending will not update correctly"
         * and leaves the button enabled — so a second tap fires a second
         * reassignment, which on a permissions change is worth avoiding.
         * `log-visit-form.tsx:405` is the shape.
         */
        startTransition(() => formAction(formData));
      }}
    >
      {/*
        ⚠ NAMED `institute_id`, WHICH LOOKS WRONG AND IS DELIBERATE. The action
        reuses `reassignSchema` from `validation/admin.ts` — two uuids, exactly
        this shape — rather than declaring a near-identical twin that could
        drift. The field name is that schema's; the value is a lead id. The
        action's own header says the same thing from its side.
      */}
      <input type="hidden" name="institute_id" value={leadId} />
      <input type="hidden" name="member" value={member ?? ""} />

      <div className="space-y-2">
        <Label>Move to another rep</Label>
        <Combobox
          label="The rep this lead should belong to"
          placeholder="Choose a rep"
          searchPlaceholder="Search reps…"
          emptyMessage="No rep matches that."
          value={member}
          onSelect={setMember}
          options={candidates.map((rep) => ({ value: rep.id, label: rep.name }))}
        />
        <p className="text-muted-foreground text-xs">
          {ownerName ? `Currently ${ownerName}. ` : ""}
          Moving it hands them the lead, its history and anything still owed on
          it — and takes all three from the current owner.
        </p>
      </div>

      <Button
        type="submit"
        variant="outline"
        className="h-10"
        disabled={isPending || !member}
      >
        <UserIcon className="size-4" aria-hidden />
        {isPending ? "Moving…" : "Reassign"}
      </Button>

      {state.error && <FormNotice message={state.error} />}
      {state.ok && state.message && (
        <p role="status" className="text-success text-sm">
          {state.message}
        </p>
      )}
    </form>
  );
}
