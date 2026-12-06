import Link from "next/link";
import { PlusIcon, UploadIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/states";
import { StudentLeadsFilters } from "@/components/student-leads/student-leads-filters";
import { StudentLeadsTable } from "@/components/student-leads/student-leads-table";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { listTeamMembers } from "@/lib/admin";
import { permittedCampuses } from "@/lib/campuses";
import { campusLabel } from "@/lib/campus-display";
import { listReps } from "@/lib/closing-report";
import { redirect } from "next/navigation";
import { settled } from "@/lib/errors";
import {
  listStudentLeadCatalogue,
  listStudentLeads,
} from "@/lib/student-leads";
import {
  EMPTY_STUDENT_LEAD_CATALOGUE,
} from "@/lib/validation/student-lead";
import {
  readStudentLeadFilters,
  readStudentLeadSort,
  STUDENT_LEAD_PARAM,
  studentLeadFiltersActive,
  studentLeadHref,
  studentLeadParams,
} from "@/lib/student-lead-table";

export const metadata = { title: "Student Leads" };

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * The rep's own student pipeline.
 *
 * ⚠ NOT `/leads`, AND THE TWO MUST NOT BE CONFLATED. That screen is the
 * MERITTO SNAPSHOT: an admin uploads an export, `replace_leads()` deletes
 * every row and inserts the new ones, and a rep can only read it. This is the
 * manual pipeline — a rep creates these rows, owns them, and they persist.
 * `nav.ts` carries the long version beside the two tabs.
 *
 * ⚠ FILTERING, SORTING AND PAGING ALL HAPPEN IN POSTGRES, which is the
 * structural difference from `/leads` and is forced by the data rather than
 * chosen. `public.leads` is one replaced snapshot of about 480 rows, so that
 * page loads all of them and filters in TypeScript. `public.student_leads`
 * grows for ever; a page that loaded every row to compute a filter's options
 * would get slower every week until it stopped loading.
 * `student-lead-table.ts`'s header is the full argument.
 *
 * ⚠ AND THE FILTER OPTIONS COME FROM THE CATALOGUES, NOT FROM THE ROWS. A
 * filter whose options are derived from the fifteen rows on screen cannot be
 * used to find the rows that are not on it.
 *
 * SCOPING IS RLS's AND NOBODY ELSE'S. `student_leads_select` (0088) is
 * `is_admin() or rep_id = auth.uid() or supervises(rep_id)`, so a rep gets
 * their own, a team lead their reps', an admin everyone's — and this page
 * applies no filter of its own. Pass 4 adds the staff report on top of exactly
 * that; nothing here needs to change for it.
 */
export default async function StudentLeadsPage(
  props: PageProps<"/student-leads">,
) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const params = await props.searchParams;
  const filters = readStudentLeadFilters(params);
  const sort = readStudentLeadSort(
    first(params[STUDENT_LEAD_PARAM.sortKey]),
    first(params[STUDENT_LEAD_PARAM.sortDir]),
  );

  /*
   * Both wrapped, for the reason /settings gives: each already degrades on a
   * database error, but `Promise.all` rejects as a whole if either rejects,
   * and an unreachable catalogue should empty the filter panel rather than
   * replace the table with an error.
   */
  const staff = isStaff(user);

  /*
   * ⚠ THE THREE SUPERVISOR OPTION LISTS ARE FETCHED ONLY FOR STAFF, and that
   * is the same economy every rep-only fetch on the Dashboard makes: a rep
   * gets no campus, rep or team-lead control, so loading the lists to build
   * controls nobody renders would be three queries per page view for nothing.
   *
   * It is NOT a security boundary. `student_leads_select` decides which rows
   * exist whatever the URL says, so a rep hand-editing `?rep=<somebody else>`
   * gets an empty list rather than another rep's leads — see the note on
   * `StudentLeadFilters`.
   */
  const [catalogue, result, campuses, members, reps] = await Promise.all([
    settled(
      listStudentLeadCatalogue(),
      EMPTY_STUDENT_LEAD_CATALOGUE,
      "student-leads:catalogue",
    ),
    settled(
      listStudentLeads(filters, sort, first(params[STUDENT_LEAD_PARAM.page])),
      { ok: false as const, error: "We could not load your student leads." },
      "student-leads:list",
    ),
    staff
      ? settled(permittedCampuses(user), [], "student-leads:campuses")
      : Promise.resolve([]),
    staff
      ? settled(listTeamMembers(), [], "student-leads:members")
      : Promise.resolve([]),
    staff ? settled(listReps(), [], "student-leads:reps") : Promise.resolve([]),
  ]);

  const entries = studentLeadParams(filters, sort);
  const filtered = studentLeadFiltersActive(filters);

  return (
    <>
      <PageHeader
        title="Student Leads"
        description={
          staff
            ? "Every student lead your team is working, newest first."
            : "The students you are following up, newest first."
        }
      />

      {/*
        ⚠ STAFF GET NO "ADD" BUTTON. `student_leads_insert` permits an admin,
        but `create_student_lead()` files the lead against the CALLER — and an
        admin has no campus, so it raises FO049; a team lead is refused
        outright by the gate. Offering the button would be offering a screen
        that cannot succeed. An admin puts a lead on a rep by REASSIGNING an
        existing one (0090), from the lead's own page.
      */}
      {!staff && (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <Button asChild className="h-11">
            <Link href="/student-leads/new">
              <PlusIcon className="size-4" aria-hidden />
              Add a lead
            </Link>
          </Button>
          {/*
            ⚠ A LINK, NOT A DIALOG, and the reason is the bundle rather than
            the layout: the import screen carries the .xlsx parser, which is
            the heaviest thing in this feature. A dialog would put it into the
            bundle of the list a rep opens several times a day to serve the one
            visit in fifty where they are importing. `/leads/manage` makes the
            same argument for the Meritto upload.
          */}
          <Button asChild variant="outline" className="h-11">
            <Link href="/student-leads/import">
              <UploadIcon className="size-4" aria-hidden />
              Import from a spreadsheet
            </Link>
          </Button>
        </div>
      )}

      {!result.ok ? (
        <ErrorState message={result.error} />
      ) : (
        <div className="space-y-4">
          <StudentLeadsFilters
            filters={filters}
            sort={sort}
            catalogue={catalogue}
            matched={result.model.total}
            /*
             * A single campus means the control can only be a no-op, so it is
             * not offered — the test `CampusFilter` hides itself on, and the
             * reason a team lead (whose `permittedCampuses()` returns exactly
             * one) sees no campus picker here.
             */
            campuses={
              campuses.length > 1
                ? campuses.map((campus) => ({
                    id: campus.id,
                    name: campusLabel(campus),
                  }))
                : []
            }
            teamLeads={members
              .filter((member) => member.role === "team_lead")
              .map((member) => ({ id: member.id, name: member.name }))}
            reps={reps.map((rep) => ({ id: rep.id, name: rep.name }))}
          />

          {result.model.rows.length === 0 ? (
            <EmptyState
              title={filtered ? "No leads match those filters" : "No student leads yet"}
              description={
                filtered
                  ? "Clear a filter above, or widen the follow-up date range."
                  : staff
                    ? "Nothing has been added by your team yet."
                    : "Add the first student who enquired, and their follow-up will appear on your dashboard."
              }
            />
          ) : (
            <>
              <StudentLeadsTable
                rows={result.model.rows}
                filters={filters}
                sort={sort}
                showRep={staff}
              />

              {/*
                ⚠ THE PAGER BUILDS ITS OWN HREF FROM THE FILTER ENTRIES, and
                `auditHref()` is deliberately not used — the call `/leads`
                already made and recorded. That helper takes a
                `Record<string, string>`, which cannot express
                `?status=a&status=b`: the second value overwrites the first, so
                a pager link would silently drop all but one value of every
                multi-select and page two would show a wider list than page
                one. `auditWindow()` is unchanged and still shared.
              */}
              {result.model.pages > 1 && (
                <div className="flex items-center justify-between gap-3">
                  <Button
                    asChild={result.model.page > 1}
                    variant="outline"
                    className="h-10"
                    disabled={result.model.page <= 1}
                  >
                    {result.model.page > 1 ? (
                      <Link href={studentLeadHref(entries, result.model.page - 1)}>
                        Previous
                      </Link>
                    ) : (
                      <span>Previous</span>
                    )}
                  </Button>

                  <p className="text-muted-foreground text-sm" role="status">
                    Page {result.model.page} of {result.model.pages}
                  </p>

                  <Button
                    asChild={result.model.page < result.model.pages}
                    variant="outline"
                    className="h-10"
                    disabled={result.model.page >= result.model.pages}
                  >
                    {result.model.page < result.model.pages ? (
                      <Link href={studentLeadHref(entries, result.model.page + 1)}>
                        Next
                      </Link>
                    ) : (
                      <span>Next</span>
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
