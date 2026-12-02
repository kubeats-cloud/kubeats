import Link from "next/link";
import { ArrowLeftIcon, UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState, ErrorState } from "@/components/states";
import { PrintButton } from "@/components/leads/print-button";
import { requireStaff } from "@/lib/admin";
import { getLeadsReport } from "@/lib/leads-report";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Leads report" };

/**
 * Lead volume and the payment split, per rep and per source.
 *
 * ⚠ THERE IS NO CONTACT DETAIL ON THIS PAGE AND NONE IN ITS PAYLOAD. That is
 * not a rendering decision this file makes — `leads_report()` (migration 0079)
 * returns six columns, two identifiers and four integers, and there is no
 * email, mobile or lead name in the shape to leave out. It is the difference
 * between a screen that chooses not to show something and a screen that was
 * never sent it, and it is the whole reason a team lead may be here: the
 * client's requirement is that a supervisor sees aggregates and never a
 * person's number.
 *
 * STAFF-GATED, AND THE GATE IS NOT THE SCOPE. `requireStaff()` decides who may
 * be on the screen; WHICH REPS they see is `leads_report()`'s own
 * `where public.supervises(m.rep_id)` and nobody else's — an admin gets the
 * company, a team lead gets their own reps. Nothing below re-filters by role,
 * for the reason `/activity` states at length.
 *
 * A rep is turned away by `proxy.ts` (`/leads/report` is in `STAFF_PATHS`)
 * before this runs, and would see nothing anyway: the mapping names reps, and
 * `supervises()` for a rep matches only themselves.
 *
 * PRINTED RATHER THAN DOWNLOADED. The client asked to be able to save this;
 * `@media print` in globals.css plus the browser's own Save-as-PDF is the whole
 * mechanism, and the long note there explains why there is no PDF library.
 */
export default async function LeadsReportPage() {
  const gate = await requireStaff();
  if (!gate.ok) {
    return (
      <>
        <PageHeader title="Leads report" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const result = await getLeadsReport();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads report" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const { reps, total, approved, pending, other } = result.model;

  const figures = [
    { label: "Leads", value: total },
    { label: "Payment approved", value: approved },
    { label: "Payment pending", value: pending },
    // Shown only when there is something in it. The client's export carries two
    // payment statuses; a third would otherwise make `approved + pending` fail
    // to add up to `total` with nothing on screen to account for the gap.
    ...(other > 0 ? [{ label: "Other / not set", value: other }] : []),
  ];

  return (
    <>
      <PageHeader
        eyebrow={gate.isAdmin ? "Admin" : "Team lead"}
        title="Leads report"
        description={
          gate.isAdmin
            ? "Every rep's lead volume and payment split, by source. Counts only — no contact detail."
            : "Your reps' lead volume and payment split, by source. Counts only — no contact detail."
        }
        action={
          <div className="flex flex-wrap gap-2">
            <PrintButton />
            {gate.isAdmin && (
              <Button asChild variant="outline" className="no-print h-10">
                <Link href="/leads/manage">
                  <ArrowLeftIcon className="size-4" aria-hidden />
                  Manage leads
                </Link>
              </Button>
            )}
          </div>
        }
      />

      {/* Paper has no page header, so the printout gets its own title line. */}
      <div className="print-only mb-4">
        <p className="text-lg font-semibold">KUbeats — leads report</p>
        <p className="text-sm">
          {gate.user.name} · generated {formatDateTime(new Date())}
        </p>
      </div>

      {reps.length === 0 ? (
        <EmptyState
          icon={UsersRoundIcon}
          title="Nothing to report yet"
          description={
            gate.isAdmin
              ? "This fills in once a lead list has been uploaded and at least one source is mapped to a rep."
              : "This fills in once an admin has mapped a lead source to one of your reps."
          }
        />
      ) : (
        <>
          {/* The overall line first: it is the figure the client reads before
              anything else, and on paper it belongs above the detail. */}
          <Card className="mb-6">
            <CardContent className="flex flex-wrap items-baseline gap-x-10 gap-y-3 pt-6">
              {figures.map((figure) => (
                <div key={figure.label}>
                  <p className="text-2xl font-semibold tabular-nums">
                    {figure.value.toLocaleString("en-IN")}
                  </p>
                  <p className="text-muted-foreground text-xs">{figure.label}</p>
                </div>
              ))}
              <div>
                <p className="text-2xl font-semibold tabular-nums">
                  {reps.length}
                </p>
                <p className="text-muted-foreground text-xs">
                  {reps.length === 1 ? "rep" : "reps"} with a mapped source
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-6">
            {reps.map((rep) => (
              // `data-print-block` keeps a rep's sources on one sheet where
              // they fit — see the `break-inside` rule in globals.css.
              <Card key={rep.repId} data-print-block>
                <CardContent className="p-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
                    <p className="text-[15px] font-semibold tracking-tight">
                      {rep.repName}
                    </p>
                    <p className="text-muted-foreground text-xs tabular-nums">
                      {rep.total.toLocaleString("en-IN")}{" "}
                      {rep.total === 1 ? "lead" : "leads"} ·{" "}
                      {rep.sources.length}{" "}
                      {rep.sources.length === 1 ? "source" : "sources"}
                    </p>
                  </div>

                  <TableFrame tone="secondary" framed={false}>
                    <table className="w-full text-sm">
                      <thead className="text-muted-foreground">
                        <tr>
                          <th scope="col" className="px-4 py-2.5 text-left font-medium">
                            Source
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
                            Total
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
                            Approved
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
                            Pending
                          </th>
                          {other > 0 && (
                            <th scope="col" className="px-4 py-2.5 text-right font-medium">
                              Other
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {rep.sources.map((source) => (
                          <tr
                            key={source.sourceName}
                            className="border-border border-t"
                          >
                            <td className="px-4 py-3">{source.sourceName}</td>
                            <td className="px-4 py-3 text-right tabular-nums">
                              {source.total.toLocaleString("en-IN")}
                            </td>
                            <td className="text-success-subtle-foreground px-4 py-3 text-right tabular-nums">
                              {source.approved.toLocaleString("en-IN")}
                            </td>
                            <td className="text-danger-subtle-foreground px-4 py-3 text-right tabular-nums">
                              {source.pending.toLocaleString("en-IN")}
                            </td>
                            {other > 0 && (
                              <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">
                                {source.other.toLocaleString("en-IN")}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                      {/* The rep's subtotal, in a tfoot so it is read as a sum
                          rather than as another source. */}
                      <tfoot>
                        <tr className="border-border bg-secondary border-t font-semibold">
                          <td className="px-4 py-3">All sources</td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {rep.total.toLocaleString("en-IN")}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {rep.approved.toLocaleString("en-IN")}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {rep.pending.toLocaleString("en-IN")}
                          </td>
                          {other > 0 && (
                            <td className="px-4 py-3 text-right tabular-nums">
                              {rep.other.toLocaleString("en-IN")}
                            </td>
                          )}
                        </tr>
                      </tfoot>
                    </table>
                  </TableFrame>
                </CardContent>
              </Card>
            ))}
          </div>

          <p className="text-muted-foreground no-print mt-4 text-xs">
            A source mapped to a rep with no leads in the current list shows as
            zero rather than disappearing. Masked sources count exactly as
            unmasked ones do — masking hides a lead&rsquo;s contact detail, not
            the lead.
          </p>
        </>
      )}
    </>
  );
}
