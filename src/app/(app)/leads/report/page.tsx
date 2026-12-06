import Link from "next/link";
import { ArrowLeftIcon, UsersRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { TableFrame } from "@/components/ui/table-frame";
import { EmptyState, ErrorState } from "@/components/states";
import { PrintButton } from "@/components/leads/print-button";
import { ReportToggle } from "@/components/leads/report-toggle";
import { requireStaff } from "@/lib/admin";
import { getLeadsReport, type LeadsReportSource } from "@/lib/leads-report";
import { formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";

export const metadata = { title: "Leads report" };

/**
 * Whatever a numeric column can be read off: a source, a rep's subtotal, or the
 * grand total. All three carry the same six counts, which is what lets one
 * column list drive every table on the page.
 */
type ReportCounts = Omit<LeadsReportSource, "sourceName">;

/**
 * ⚠ ONE COLUMN LIST, FOUR PLACES THAT MUST AGREE, AND THAT IS WHY IT EXISTS.
 *
 * The numbers on this page are rendered four times over: the `<thead>`, a
 * `<tbody>` row per source, the rep's `<tfoot>` subtotal, and the grand-total
 * row at the foot. Written out by hand that is four copies of the same list, and
 * the failure is not a crash — it is a header that says "Admission" over a
 * column of Verified figures, on a PDF a client reads and nobody re-checks.
 * Adding a count is now one entry here and it lands in all four, in order.
 *
 * `tone` IS FOR BODY ROWS ONLY and the subtotal/grand-total rows deliberately
 * ignore it: those rows are already `font-semibold` against a filled
 * background, and colouring a bold cell on a tint is where the semantic palette
 * stops being legible. Same reason the existing "All sources" row carries no
 * colour.
 *
 * ⚠ GREEN FOR ADMISSION AND VERIFIED, THE SAME GREEN AS APPROVED, because all
 * three are outcomes achieved — the palette rule in CLAUDE.md is that green
 * means done. Pending keeps red. It does NOT mean they are payment figures:
 * they are counted from the lead's own fields, and the colour is about good
 * news rather than about which column they came from.
 *
 * `onlyWithRemainder` is the existing "Other" rule, unchanged: shown only when
 * the whole report has leads that are neither approved nor pending, because the
 * client's export carries two payment statuses and a third would otherwise make
 * `approved + pending` fail to add up to `total` with nothing to account for the
 * gap. It is decided per REPORT and not per rep, so every rep's table has the
 * same columns and the sheets can be read side by side.
 *
 * ⚠ ADMISSION AND VERIFIED COME AFTER "OTHER", NOT BETWEEN IT AND PENDING.
 * `other` is the payment pair's REMAINDER, so splitting Approved/Pending/Other
 * with two unrelated counts would put a figure between the numbers it is the
 * difference of. Appending also means no column that already existed moves —
 * Source, Total, Approved, Pending, Other are in exactly the order and position
 * they were.
 */
const NUMERIC_COLUMNS: readonly {
  label: string;
  value: (counts: ReportCounts) => number;
  tone?: string;
  onlyWithRemainder?: boolean;
}[] = [
  { label: "Total", value: (c) => c.total },
  {
    label: "Approved",
    value: (c) => c.approved,
    tone: "text-success-subtle-foreground",
  },
  {
    label: "Pending",
    value: (c) => c.pending,
    tone: "text-danger-subtle-foreground",
  },
  {
    label: "Other",
    value: (c) => c.other,
    tone: "text-muted-foreground",
    onlyWithRemainder: true,
  },
  {
    label: "Admission",
    value: (c) => c.admission,
    tone: "text-success-subtle-foreground",
  },
  {
    label: "Verified",
    value: (c) => c.verified,
    tone: "text-success-subtle-foreground",
  },
];

/** `en-IN` everywhere a figure is printed, so the grouping never drifts. */
const figure = (value: number) => value.toLocaleString("en-IN");

/**
 * Lead volume, the payment split and the Admitted/Verified counts, per rep and
 * per source.
 *
 * ⚠ THERE IS NO CONTACT DETAIL ON THIS PAGE AND NONE IN ITS PAYLOAD. That is
 * not a rendering decision this file makes — `leads_report()` (migration 0079,
 * widened by 0082) returns eight columns, two identifiers and six integers, and
 * there is no email, mobile or lead name in the shape to leave out. It is the
 * difference between a screen that chooses not to show something and a screen
 * that was never sent it, and it is the whole reason a team lead may be here:
 * the client's requirement is that a supervisor sees aggregates and never a
 * person's number. 0082 added two INTEGERS, so nothing about that changed; its
 * §4c re-asserts the negative check in SQL.
 *
 * ⚠ ADMISSION AND VERIFIED ARE NOT A PAYMENT FIGURE. They come from the lead's
 * own `admission_status` and `verification_status`, counted in the RPC, and a
 * lead may be Admitted with payment still pending. Both read 0 until the
 * client's export carries those columns, which is a true answer and not an
 * empty state to design around.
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
 * mechanism, and the long note there explains why there is no PDF library. The
 * printout is therefore this same JSX, which is what makes the two new columns
 * and the grand total appear in the PDF with nothing further to wire — and why
 * there is no second column list anywhere to keep in step.
 *
 * ⚠ AND IT PRINTS LANDSCAPE SINCE THE TABLE REACHED SEVEN COLUMNS. See
 * `data-print-landscape` on the root below.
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

  const { reps, total, approved, pending, admission, verified, other } =
    result.model;

  // The columns every table on this page renders, in order. Decided once, here,
  // off the whole report's remainder — see NUMERIC_COLUMNS.
  const columns = NUMERIC_COLUMNS.filter(
    (column) => !column.onlyWithRemainder || other > 0,
  );

  const figures: { label: string; value: number; tone?: string }[] = [
    { label: "Leads", value: total },
    { label: "Payment approved", value: approved },
    { label: "Payment pending", value: pending },
    // Shown only when there is something in it. The client's export carries two
    // payment statuses; a third would otherwise make `approved + pending` fail
    // to add up to `total` with nothing on screen to account for the gap.
    ...(other > 0 ? [{ label: "Other / not set", value: other }] : []),
    /*
     * ⚠ AFTER THE PAYMENT GROUP AND NOT INSIDE IT. These two answer a different
     * question — how far the leads got, not whether they paid — so they read as
     * their own pair rather than as two more payment figures. Green for the
     * reason NUMERIC_COLUMNS gives, and unconditional: a zero here is the true
     * answer "the upload did not carry that column", and hiding the tile would
     * leave a supervisor unable to tell that from "we never built it".
     */
    {
      label: "Total admissions",
      value: admission,
      tone: "text-success-subtle-foreground",
    },
    {
      label: "Total verified",
      value: verified,
      tone: "text-success-subtle-foreground",
    },
  ];

  return (
    /*
      ⚠ `data-print-landscape` IS LOAD-BEARING AND ITS OTHER HALF IS IN CSS.
      The `@media print` block in globals.css declares `@page leads-landscape`
      and maps this attribute onto it with the `page` property. The per-rep
      table reached SEVEN columns when migration 0082 added Admission and
      Verified — Source plus six numbers — and seven do not fit across
      portrait's 190mm of usable width. A printer has no scrollbar, so what does
      not fit is CUT OFF: without this the two new columns would be missing from
      the PDF with nothing on the sheet to say they existed, which is the one
      failure mode worse than not shipping them.

      It is an attribute on THIS route's root rather than one more declaration
      on the bare `@page`, because that media block is global and every screen
      in the app prints through it — the activity exports and the institute
      tables all read better portrait. `/leads/print` carries the same
      attribute for the same reason, which is why this is a named page rule and
      not a second one. Both halves are asserted in
      tests/unit/leads-print.test.ts.

      A plain `<div>` with no classes: it must not change the screen layout,
      only the sheet. The width breakout `/leads/print` needs is not needed
      here — six columns of short integers fit the admin shell comfortably, and
      TableFrame scrolls if they ever do not.
    */
    <div data-print-landscape>
      <PageHeader
        eyebrow={gate.isAdmin ? "Admin" : "Team lead"}
        title="Leads report"
        description={
          gate.isAdmin
            ? "Every rep's lead volume, payment split and admission/verification counts, by source. Counts only — no contact detail."
            : "Your reps' lead volume, payment split and admission/verification counts, by source. Counts only — no contact detail."
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {/*
              THE OTHER LEADS REPORT. Target vs Achievement is a sibling route
              and not a seventh nav tab — see `REPORT_TABS` in
              `lead-target-report.ts` for why — so this is how a reader gets to
              it and back. Deliberately the ONLY change to this file: everything
              `leads-print.test.ts` pins about this page (it builds from
              `getLeadsReport`, gates on `requireStaff()`, carries
              `data-print-landscape`, and reads no leads) is a property of the
              lines around it, and adding a link disturbs none of them.
            */}
            <ReportToggle active="leads" />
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
              {figures.map((tile) => (
                <div key={tile.label}>
                  <p
                    className={cn(
                      "text-2xl font-semibold tabular-nums",
                      tile.tone,
                    )}
                  >
                    {figure(tile.value)}
                  </p>
                  <p className="text-muted-foreground text-xs">{tile.label}</p>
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
                          {columns.map((column) => (
                            <th
                              key={column.label}
                              scope="col"
                              className="px-4 py-2.5 text-right font-medium"
                            >
                              {column.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rep.sources.map((source) => (
                          <tr
                            key={source.sourceName}
                            className="border-border border-t"
                          >
                            <td className="px-4 py-3">{source.sourceName}</td>
                            {columns.map((column) => (
                              <td
                                key={column.label}
                                className={cn(
                                  "px-4 py-3 text-right tabular-nums",
                                  column.tone,
                                )}
                              >
                                {figure(column.value(source))}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                      {/* The rep's subtotal, in a tfoot so it is read as a sum
                          rather than as another source. No `tone` here — see
                          NUMERIC_COLUMNS for why a bold cell on a tint is left
                          uncoloured. */}
                      <tfoot>
                        <tr className="border-border bg-secondary border-t font-semibold">
                          <td className="px-4 py-3">All sources</td>
                          {columns.map((column) => (
                            <td
                              key={column.label}
                              className="px-4 py-3 text-right tabular-nums"
                            >
                              {figure(column.value(rep))}
                            </td>
                          ))}
                        </tr>
                      </tfoot>
                    </table>
                  </TableFrame>
                </CardContent>
              </Card>
            ))}
          </div>

          {/*
            THE GRAND TOTAL — every rep summed, at the foot.

            ⚠ IT READS `result.model`'s OWN TOTALS AND DOES NOT RE-SUM `reps`.
            The same five numbers are already in the summary card at the top, so
            a footer that added up `reps` itself would be a second opinion about
            one figure — and the two would read identically for months and then
            disagree the day anything filters or paginates the rep list. One
            source, rendered twice.

            ⚠ AND IT IS A SEPARATE CARD RATHER THAN A ROW IN THE LAST REP'S
            TABLE, which is the thing that looks like a tidier implementation
            and is not: each rep is their own `<table>`, so "one more row" would
            land inside whichever rep happens to sort last and read as part of
            their figures. A card of its own cannot be mistaken for anybody's.

            Repeating the top card's numbers is deliberate, not an oversight. A
            reader who has just worked down a column of rep cards — on paper,
            especially, where the tiles may be a sheet or two back — expects the
            sum where they stopped reading. `primary` tints it so it reads as the
            page's bottom line rather than as a seventh rep, and `data-print-
            block` keeps it off a page break of its own.
          */}
          <Card
            className="border-primary/30 bg-primary/5 mt-6"
            data-print-block
          >
            <CardContent className="p-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
                <p className="text-[15px] font-semibold tracking-tight">
                  All representatives — grand total
                </p>
                <p className="text-muted-foreground text-xs tabular-nums">
                  {figure(total)} {total === 1 ? "lead" : "leads"} ·{" "}
                  {reps.length} {reps.length === 1 ? "rep" : "reps"}
                </p>
              </div>

              <TableFrame tone="card" framed={false}>
                <table className="w-full text-sm">
                  {/*
                    The same header the rep tables carry, repeated rather than
                    omitted: this card can land on a sheet of its own, and a row
                    of six bare numbers with no headings above them is unreadable
                    on paper. `sr-only` would have been wrong for the same
                    reason — the printout is the screen.
                  */}
                  <thead className="text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 text-left font-medium">
                        Across all sources
                      </th>
                      {columns.map((column) => (
                        <th
                          key={column.label}
                          scope="col"
                          className="px-4 py-2.5 text-right font-medium"
                        >
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-border border-t text-base font-semibold">
                      <th scope="row" className="px-4 py-3 text-left">
                        Grand total
                      </th>
                      {columns.map((column) => (
                        <td
                          key={column.label}
                          className="px-4 py-3 text-right tabular-nums"
                        >
                          {/* The model's own totals — `result.model` satisfies
                              ReportCounts, so this is the same accessor the rep
                              rows use and cannot read a different field. */}
                          {figure(column.value(result.model))}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </TableFrame>
            </CardContent>
          </Card>

          <p className="text-muted-foreground no-print mt-4 text-xs">
            A source mapped to a rep with no leads in the current list shows as
            zero rather than disappearing. Masked sources count exactly as
            unmasked ones do — masking hides a lead&rsquo;s contact detail, not
            the lead. Admission and Verified are counted from each lead&rsquo;s
            own status fields, not from payment — a lead can be admitted with
            payment still pending.
          </p>
        </>
      )}
    </div>
  );
}
