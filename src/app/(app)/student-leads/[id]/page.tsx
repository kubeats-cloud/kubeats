import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { StudentLeadForm } from "@/components/student-leads/student-lead-form";
import { StudentLeadTimeline } from "@/components/student-leads/student-lead-timeline";
import { StudentStatusChange } from "@/components/student-leads/student-status-change";
import { ReassignStudentLead } from "@/components/student-leads/reassign-student-lead";
import { getCurrentUser, isAdmin, isStaff } from "@/lib/auth";
import { listAllReps } from "@/lib/admin";
import { formatDate, formatDateTime } from "@/lib/dates";
import { settled } from "@/lib/errors";
import {
  getStudentLead,
  listStudentLeadCatalogue,
  listStudentLeadHistory,
} from "@/lib/student-leads";
import { EMPTY_STUDENT_LEAD_CATALOGUE } from "@/lib/validation/student-lead";

export const metadata = { title: "Student lead" };

/**
 * One student lead: where it stands, how to move it, and everything that has
 * happened to it.
 *
 * ⚠ `notFound()` FOR A LEAD RLS DID NOT RETURN, and that is the whole access
 * check. `student_leads_select` (0088) decides whether the row comes back at
 * all — a rep gets their own, a team lead their reps', an admin everyone's —
 * so a null here means "not yours" and "does not exist" indistinguishably,
 * which is the right answer: telling the two apart would turn this route into
 * an enumeration oracle over other reps' pipelines. The same reasoning
 * `/pending/[id]` and the signed-out 404 rule in CLAUDE.md both give.
 *
 * ⚠ STAFF READ IT AND DO NOT EDIT IT. `student_leads_update` permits
 * `is_admin()`, so an admin COULD write — but `update_student_lead()` and
 * `change_student_lead_status()` are a rep's working controls, and a
 * supervisor quietly changing a lead's status under its owner is the kind of
 * edit that shows up later as "I never did that". A team lead is refused
 * outright by those actions' own gate, so showing them the controls would be
 * showing buttons that cannot work.
 *
 * REASSIGNMENT IS THE ONE SANCTIONED STAFF WRITE (0090), it is admin-only
 * through FO052, and it is audited: 0088's trigger records it by name in the
 * timeline at the foot of this page. Its card is below.
 */
export default async function StudentLeadPage(
  props: PageProps<"/student-leads/[id]">,
) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { id } = await props.params;
  const lead = await getStudentLead(id);
  if (!lead) notFound();

  const staff = isStaff(user);
  const admin = isAdmin(user);
  const mine = lead.repId === user.id;

  const [catalogue, history, reps] = await Promise.all([
    settled(
      listStudentLeadCatalogue(),
      EMPTY_STUDENT_LEAD_CATALOGUE,
      "student-lead:catalogue",
    ),
    settled(listStudentLeadHistory(lead.id), [], "student-lead:history"),
    // Only an admin may reassign (FO052), so only an admin's page pays for
    // the list.
    admin ? settled(listAllReps(), [], "student-lead:reps") : Promise.resolve([]),
  ]);

  return (
    <>
      <PageHeader
        eyebrow={lead.programName ?? undefined}
        title={lead.studentName}
        description={
          staff && lead.repName
            ? `Worked by ${lead.repName}.`
            : "Where this enquiry stands, and what is owed next."
        }
      />

      <Button asChild variant="outline" className="mb-6 h-10">
        <Link href="/student-leads">
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to Student Leads
        </Link>
      </Button>

      <Card>
        <CardContent className="space-y-3 pt-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={toneVariant(lead.statusTone)}>{lead.statusName}</Badge>
            {lead.subStatusName && (
              <Badge variant="neutral">{lead.subStatusName}</Badge>
            )}
            <Badge variant={lead.statusCategory === "open" ? "warning" : "neutral"}>
              {lead.statusCategory === "open" ? "Open" : "Closed"}
            </Badge>
          </div>

          {/*
            The status the FILE said, when it was not one of ours. The lead is
            sitting at the pipeline's entry status (0104 section 3d resolves
            that by position, never by name) and this is the spelling it came
            in with — so a rep can see that "Hot Lead" became "New Lead"
            rather than wondering why their column was ignored. Any status
            change clears it.
          */}
          {lead.unmappedStatus && (
            <p className="bg-warning-subtle text-warning-subtle-foreground w-fit rounded px-2 py-1 text-xs">
              Imported with the status “{lead.unmappedStatus}”, which is not
              one of yours — set the right one below.
            </p>
          )}

          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Fact label="Mobile">
              {lead.mobile ? (
                <a
                  href={`tel:${lead.mobile}`}
                  className="hover:text-primary underline-offset-4 hover:underline"
                >
                  {lead.mobile}
                </a>
              ) : null}
            </Fact>
            <Fact label="Email">{lead.email}</Fact>
            {/*
              ⚠ "NOT ASSIGNED" RATHER THAN NOTHING, and it is the one Fact on
              this page that renders when its value is absent. A programme is
              the field an imported lead is most likely to be missing — the
              client's section 4 asks for exactly this wording — and a blank
              where the others show nothing reads as "there is no such thing
              here" rather than "this is yours to fill in". `Fact` hides an
              empty value, so the fallback is passed as a child rather than
              left to it.

              The unmatched spelling sits UNDER it, not instead of it: the
              lead has no programme AND the file said something we could not
              place, and both halves are things the rep needs to see to fix
              it. `clear_student_lead_unmapped()` (0104) retires the text the
              moment they pick one, so this cannot linger once it is answered.
            */}
            <Fact label="Program">
              {lead.programName ?? (
                <span className="text-muted-foreground">Not Assigned</span>
              )}
              {lead.unmappedProgram && (
                <span className="text-warning-subtle-foreground bg-warning-subtle mt-1 block w-fit rounded px-1.5 py-0.5 text-xs">
                  Imported as “{lead.unmappedProgram}” — pick the matching
                  programme below
                </span>
              )}
            </Fact>
            <Fact label="Follow-up">
              {lead.followUpDate ? formatDate(lead.followUpDate) : null}
            </Fact>
            <Fact label="Added">{formatDateTime(lead.createdAt)}</Fact>
            <Fact label="Last updated">{formatDateTime(lead.updatedAt)}</Fact>
          </dl>

          {lead.remarks && (
            <div>
              <p className="text-muted-foreground text-xs">Remarks</p>
              {/* `whitespace-pre-wrap`, because a rep's notes carry their own
                  line breaks and collapsing them turns three points into one
                  paragraph. */}
              <p className="mt-0.5 text-sm whitespace-pre-wrap">{lead.remarks}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/*
        ⚠ EVERY COLUMN THE IMPORTED SPREADSHEET CARRIED THAT THIS TABLE HAS NO
        FIELD FOR — the client's section 6, and the reason `extra_fields`
        exists at all (0104). Institute, address, city, PIN, parent contact,
        source, registration date, and whatever else their file happened to
        have: preserved on the row and shown here, because a value kept in a
        column nobody renders has not been preserved in any sense a person
        would recognise.

        IT RENDERS NOTHING WHEN THERE IS NOTHING, so a manually added lead —
        which never writes the column — looks exactly as it did before 0104.
        No heading, no empty card.

        READ-ONLY, DELIBERATELY. These are a record of what arrived, not
        fields of the lead: there is no schema behind them, no validation and
        no vocabulary, so offering an edit control would be offering to let a
        rep rewrite the evidence. Correcting one means correcting the
        spreadsheet and the fields it maps to.
      */}
      {Object.keys(lead.extraFields).length > 0 && (
        <>
          <SectionTitle className="mt-8">From the imported file</SectionTitle>
          <Card>
            <CardContent className="pt-6">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                {Object.entries(lead.extraFields).map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground text-xs">{label}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap">{value}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </>
      )}

      {/*
        THE STATUS CONTROL IS FIRST, ABOVE THE DETAILS FORM, because moving a
        lead forward is what somebody opens this page to do — correcting a
        mobile number is the rarer errand. The two are separate controls
        because 0088 keeps them separate RPCs: a status change runs the
        follow-up automation and an edit does not.
      */}
      {mine && (
        <>
          <SectionTitle className="mt-8">Update status</SectionTitle>
          <Card>
            <CardContent className="pt-6">
              <StudentStatusChange
                leadId={lead.id}
                catalogue={catalogue}
                currentStatusId={lead.statusId}
                currentSubStatusId={lead.subStatusId}
                currentFollowUpDate={lead.followUpDate}
              />
            </CardContent>
          </Card>

          <SectionTitle className="mt-8">Edit details</SectionTitle>
          <StudentLeadForm catalogue={catalogue} lead={lead} />
        </>
      )}

      {/*
        ⚠ ADMIN-ONLY, AND BELOW THE REP'S OWN CONTROLS. `guard_student_lead_owner()`
        (FO052, 0090) refuses a rep_id change by anybody else, so a team lead
        seeing this card would be offered a control they are refused. It sits
        after the editing controls because reassigning is the rarer errand and
        the more consequential one — it grants and revokes access rather than
        changing a field.
      */}
      {admin && (
        <>
          <SectionTitle className="mt-8">Reassign</SectionTitle>
          <Card>
            <CardContent className="pt-6">
              <ReassignStudentLead
                leadId={lead.id}
                ownerId={lead.repId}
                ownerName={lead.repName}
                reps={reps}
              />
            </CardContent>
          </Card>
        </>
      )}

      <SectionTitle className="mt-8">Activity history</SectionTitle>
      <Card>
        <CardContent className="pt-6">
          <StudentLeadTimeline entries={history} />
        </CardContent>
      </Card>
    </>
  );
}

/** One label/value pair, hidden entirely when there is no value. */
function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

/** 0087's `lead_statuses_tone_valid` restricts the column to these four. */
function toneVariant(tone: string): "success" | "warning" | "danger" | "neutral" {
  return tone === "success" || tone === "warning" || tone === "danger"
    ? tone
    : "neutral";
}
