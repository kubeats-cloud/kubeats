import Link from "next/link";
import { redirect } from "next/navigation";
import { UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState, ErrorState } from "@/components/states";
import { LeadsFilters } from "@/components/leads/leads-filters";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { auditHref, auditWindow } from "@/lib/audit-pagination";
import { formatDateTime } from "@/lib/dates";
import { myLeads } from "@/lib/leads";

export const metadata = { title: "Leads" };

/**
 * How many leads a rep sees at once.
 *
 * Fifteen, against the fifty every other paged list in this app uses. A lead
 * row is seven columns of someone's contact detail read one at a time on a
 * phone, so a page is a thing to work through rather than to scan — and the
 * client asked for fifteen. `auditWindow()` takes it as its optional third
 * argument; see `audit-pagination.ts` for why that is a parameter rather than a
 * second window function.
 */
const PER_PAGE = 15;

const first = (value: string | string[] | undefined) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * A rep's leads — view only.
 *
 * ⚠ EVERY ROW ON THIS SCREEN CAME FROM `my_leads()`, AND NOTHING ELSE MAY FEED
 * IT. That function (migration 0078) is SECURITY DEFINER and does two things no
 * page may be trusted to do for itself: it narrows to the sources mapped to the
 * CALLER, and it returns `email` and `mobile` as NULL for a masked row. There
 * is no policy on `public.leads` that would let a rep read the table directly —
 * `leads_select` is `is_admin()` and nothing else, so a rep's select returns
 * the empty set — and so there is no second path for this screen to drift onto.
 *
 * WHAT THAT MEANS FOR THE TWO CONTACT COLUMNS: a blank here is not a styling
 * decision and cannot be undone by a prop. The values are absent from the
 * payload. "Hidden" is rendered from the row's own `masked` flag purely so a
 * rep can tell "the admin withheld this" from "we have no number for them" —
 * two very different reasons to leave a cell empty, and one of them is worth
 * asking the admin about.
 *
 * FILTERED AND PAGED ON THE SERVER, over the set the RPC returned. `my_leads()`
 * takes no arguments on purpose (a knob on a DEFINER function is a knob worth
 * not having), so the filtering happens here — which is fine at one
 * spreadsheet's worth of rows and is what `leads.ts` bounds explicitly.
 *
 * STAFF ARE SENT TO THE ADMIN SCREEN rather than shown an empty list. `/leads`
 * is rep-only at the edge, so an admin typing it is already redirected by
 * `proxy.ts`; this is the belt-and-braces half and the reason it redirects
 * somewhere USEFUL — an admin has no rep mapping, so this screen would
 * correctly show them nothing, which reads like a broken feature rather than
 * like the wrong screen.
 */
export default async function LeadsPage(props: PageProps<"/leads">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (isStaff(user)) redirect("/leads/manage");

  const searchParams = await props.searchParams;
  const q = first(searchParams.q) ?? "";
  const source = first(searchParams.source) ?? "";

  const result = await myLeads();

  if (!result.ok) {
    return (
      <>
        <PageHeader title="Leads" />
        <ErrorState message={result.error} />
      </>
    );
  }

  const { leads } = result;

  // The sources this rep actually has, for the picker. Taken from the rows
  // rather than from `lead_sources` so the filter can only ever offer something
  // that would find a row.
  const sources = [...new Set(leads.map((lead) => lead.sourceName))].sort((a, b) =>
    a.localeCompare(b),
  );

  const needle = q.trim().toLowerCase();
  const filtered = leads.filter((lead) => {
    if (source && lead.sourceName !== source) return false;
    if (needle && !(lead.name ?? "").toLowerCase().includes(needle)) return false;
    return true;
  });

  const window = auditWindow(first(searchParams.page), filtered.length, PER_PAGE);
  // `to` is inclusive, the way PostgREST's `.range()` wants it, so slice needs
  // the extra one.
  const page = filtered.slice(window.from, window.to + 1);

  // Every row of one snapshot shares a timestamp, so the first row is the
  // whole list's. Read off the unfiltered set: the "as of" line describes the
  // upload, not the filter, and would otherwise disappear on a search that
  // matched nothing.
  const uploadedAt = leads[0]?.uploadedAt ?? null;

  const params: Record<string, string> = {};
  if (q.trim()) params.q = q.trim();
  if (source) params.source = source;

  return (
    <>
      <PageHeader
        title="Leads"
        description="Enquiries from the sources assigned to you. View only — nothing here is edited in KUbeats."
      />

      <LeadsFilters sources={sources} q={q} source={source} />

      {leads.length === 0 ? (
        <EmptyState
          icon={UsersRoundIcon}
          title="No leads for you yet"
          description="Leads appear here once an admin has uploaded a list and mapped one of its sources to you."
        />
      ) : (
        <>
          <nav
            aria-label="Lead pages"
            className="my-3 flex flex-wrap items-center justify-between gap-3 text-sm"
          >
            <p>
              {filtered.length.toLocaleString("en-IN")} matching{" "}
              {filtered.length === 1 ? "lead" : "leads"} · page {window.page} of{" "}
              {window.pages}
            </p>
            {window.page > 1 && (
              <Link
                prefetch={false}
                className="min-h-11 p-3 underline"
                href={auditHref("/leads", params, window.page - 1)}
              >
                Previous
              </Link>
            )}
            {window.page < window.pages && (
              <Link
                prefetch={false}
                className="min-h-11 p-3 underline"
                href={auditHref("/leads", params, window.page + 1)}
              >
                Next
              </Link>
            )}
          </nav>

          {page.length === 0 ? (
            <EmptyState
              title="Nothing matches"
              description="No lead of yours matches those filters. Clear the search or choose another source."
            />
          ) : (
            <Card>
              <CardContent className="p-0">
                <TableFrame tone="secondary" framed={false}>
                  <table className="w-full text-sm">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Name
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          City / State
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Source
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Payment
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Admission
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Mobile
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Email
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.map((lead) => (
                        <tr key={lead.id} className="border-border border-t">
                          <td className="px-4 py-3 font-medium">
                            {lead.name ?? "Unnamed lead"}
                          </td>
                          <td className="px-4 py-3">
                            {[lead.city, lead.state].filter(Boolean).join(", ") || "—"}
                          </td>
                          <td className="px-4 py-3">{lead.sourceName}</td>
                          <td className="px-4 py-3">{lead.paymentStatus ?? "—"}</td>
                          <td className="px-4 py-3">{lead.admissionStatus ?? "—"}</td>
                          {/*
                            Three states, not two, and the distinction is the
                            whole reason `masked` is carried to the browser:
                            withheld by the admin, genuinely absent from the
                            export, or present. A single blank cell for the
                            first two would have a rep chasing the admin for a
                            number the spreadsheet never had — or worse,
                            assuming a withheld one simply does not exist.
                          */}
                          <td className="px-4 py-3">
                            {lead.masked ? (
                              <span className="text-muted-foreground">Hidden</span>
                            ) : (
                              (lead.mobile ?? "—")
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {lead.masked ? (
                              <span className="text-muted-foreground">Hidden</span>
                            ) : (
                              (lead.email ?? "—")
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableFrame>
              </CardContent>
            </Card>
          )}

          {uploadedAt && (
            <p className="text-muted-foreground mt-3 text-xs">
              This list was uploaded {formatDateTime(uploadedAt)}. It is replaced
              whole each time an admin uploads a new one.
            </p>
          )}
        </>
      )}
    </>
  );
}
