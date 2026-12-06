import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states";
import { StudentLeadImportForm } from "@/components/student-leads/student-lead-import-form";
import { getCurrentUser, isRep } from "@/lib/auth";
import { listStudentLeadCatalogue } from "@/lib/student-leads";

export const metadata = { title: "Import student leads" };

/**
 * Bulk import.
 *
 * ⚠ ITS OWN ROUTE RATHER THAN A DIALOG ON `/student-leads`, for the reason
 * `/leads/manage` gives about the Meritto upload: this screen carries an
 * .xlsx PARSER, and the parser is the heaviest thing in the feature. A dialog
 * would put `xlsx-read.ts` and `xlsx.ts` into the bundle of the list screen a
 * rep opens several times a day, to serve the one visit in fifty where they
 * are importing. One route, one payer.
 *
 * It is also a screen with real state — a preview, a duplicate decision, a
 * receipt and a downloadable report that outlives the submit — and a dialog
 * that holds all of that is a page wearing a smaller frame.
 *
 * ⚠ A REP'S SCREEN, AND STAFF ARE REDIRECTED. `bulk_insert_student_leads()`
 * files every row against the CALLER and takes their campus from
 * `my_campus()`; an admin has none, so the RPC raises FO049 and a team lead is
 * refused by the action's gate. A form that parses a file, previews two
 * hundred rows and then explains it could never have worked is worse than not
 * offering it — the same call `/student-leads/new` makes.
 */
export default async function ImportStudentLeadsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!isRep(user)) redirect("/student-leads");

  const catalogue = await listStudentLeadCatalogue();

  return (
    <>
      <PageHeader
        title="Import student leads"
        description="Add many students at once from a spreadsheet. Nothing already in your list is changed."
      />

      <Button asChild variant="outline" className="mb-6 h-10">
        <Link href="/student-leads">
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to Student Leads
        </Link>
      </Button>

      {/*
        ⚠ NO STATUSES MEANS NO IMPORT, and saying so here is better than
        letting a rep upload fifty rows and get fifty identical refusals.
        Every row needs a status that resolves against the ACTIVE catalogue,
        so with none configured for this campus the import can only ever fail
        in full. `/student-leads/new` refuses for the same reason and names
        the same screen.
      */}
      {catalogue.statuses.length === 0 ? (
        <EmptyState
          title="No lead statuses are available yet"
          description="Every imported row needs a status, and none is configured for your campus. Ask an admin to set them up in Settings → Lead Management."
        />
      ) : (
        <StudentLeadImportForm catalogue={catalogue} />
      )}
    </>
  );
}
