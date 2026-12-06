import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states";
import { StudentLeadForm } from "@/components/student-leads/student-lead-form";
import { getCurrentUser, isRep } from "@/lib/auth";
import { listStudentLeadCatalogue } from "@/lib/student-leads";

export const metadata = { title: "Add a student lead" };

/**
 * Add one student lead.
 *
 * ⚠ A REP'S SCREEN, AND STAFF ARE REDIRECTED RATHER THAN SHOWN AN EMPTY FORM.
 * `create_student_lead()` files the lead against the CALLER and takes their
 * campus from `my_campus()` — an admin has none, so the RPC raises FO049, and
 * a team lead is refused by the gate before that. A form that submits and then
 * explains it could never have worked is worse than not offering it. Pass 3's
 * reassignment is where staff get a way to put a lead on a rep.
 *
 * It is NOT in `REP_ONLY_PATHS`, deliberately — `nav.ts` explains why the
 * whole `/student-leads` subtree stays open at the edge (Pass 4 puts the staff
 * report on it) — so the refusal lives here, on the one leaf that genuinely
 * cannot serve them.
 */
export default async function NewStudentLeadPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!isRep(user)) redirect("/student-leads");

  const catalogue = await listStudentLeadCatalogue();

  return (
    <>
      <PageHeader
        title="Add a student lead"
        description="A student who enquired, and where their conversation stands."
      />

      <Button asChild variant="outline" className="mb-6 h-10">
        <Link href="/student-leads">
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to Student Leads
        </Link>
      </Button>

      {/*
        ⚠ NO STATUSES MEANS NO FORM. `status_id` is NOT NULL and the schema
        refuses every value when the catalogue is empty, so the form could only
        ever be filled in and rejected. This happens in exactly two situations
        and both are an admin's to fix: nobody has configured the vocabulary
        yet, or every status is scoped to other campuses. The message names the
        screen that fixes it rather than leaving a rep to guess.
      */}
      {catalogue.statuses.length === 0 ? (
        <EmptyState
          title="No lead statuses are available yet"
          description="A student lead has to sit at a status, and none is configured for your campus. Ask an admin to set them up in Settings → Lead Management."
        />
      ) : (
        <StudentLeadForm catalogue={catalogue} />
      )}
    </>
  );
}
