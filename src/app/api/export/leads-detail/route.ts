import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { buildLeadsDetailExport } from "@/lib/exports/leads-detail-export";
import { leadDrillScopeFrom } from "@/lib/leads-drilldown";
import { getLeadsReportScope } from "@/lib/leads-report-v2";
import {
  leadsReportFiltersFrom,
  leadsReportRpcArgs,
} from "@/lib/validation/leads-report-filters";

/**
 * One leads drill-down, as an .xlsx download.
 *
 * ⚠ THE SCOPE IS THE CLICKED NUMBER, AND THE ROW COUNT MUST EQUAL IT. The
 * things a reader can click resolve to parameter sets, and this route passes
 * them straight through to `lead_rows()` by way of the same `leadDrillArgs()`
 * the panel uses:
 *
 *   a source's Total        rep + source
 *   a bucket cell           rep + source + field
 *   a dynamic column        rep + source + field + value, or + the null flag
 *   a rep's All sources     rep, NO source
 *   the grand total         NO rep, NO source
 *
 * `rep` ABSENT IS MEANINGFUL, not a missing filter — `lead_rows()` reads it as
 * "every rep the caller supervises", which is exactly the set the grand total
 * was summed over. Defaulting it to anything would turn a grand-total download
 * into a different question. The same is true of `source` within one rep.
 *
 * ⚠ `valueNull` IS A SEPARATE PARAMETER FROM `value` AND MUST STAY ONE. The
 * blank column of a dynamic band is keyed `(not set)` on screen, and that is a
 * LABEL: sending it as a value would match a counsellor status literally
 * spelled that way and nothing else. The flag asks the PREDICATE instead.
 *
 * ⚠ STAFF-GATED, AND THE GATE IS NOT THE SCOPE. `requireStaff()` decides who
 * may call this; WHICH ROWS come back is `lead_rows()`' own `supervises()`, and
 * the query runs on `gate.supabase` with no elevated key — exactly as
 * `/api/export/field-activity-detail` does. The RPC refuses a rep itself and
 * refuses a rep the caller does not supervise, so this route holds the gate and
 * the function holds the rows.
 *
 * ⚠ AND THE MASK TRAVELS WITH THEM. email and mobile are nulled in SQL for a
 * masked row OR a non-admin caller, so a team lead's download carries no
 * contact detail. That matters more here than on screen: a spreadsheet is the
 * one artefact that outlives the session and gets forwarded.
 *
 * ⚠ THE FIELD IS VALIDATED BEFORE THE DATABASE SEES IT. 0099 §6 raises on a
 * bucket name it does not know rather than falling through to the unfiltered
 * set — so this is not the only defence — but a 400 naming the bad field beats
 * a 422 carrying a Postgres error, and a forged URL never reaches Postgres.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const scope = leadDrillScopeFrom(params);
  if (!scope) {
    return NextResponse.json(
      { error: "That is not a report figure we can download." },
      { status: 400 },
    );
  }

  /*
   * The sheet's own title row, rebuilt from the scope rather than carried in
   * the URL. A caller-supplied title would be text we print into a file on the
   * strength of a query string, and it would let two downloads of the same
   * figure disagree about what they are.
   */
  const label = [
    scope.source ?? "All sources",
    scope.field ?? null,
    scope.valueNull ? "(not set)" : scope.value,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  /*
   * ⚠ THE REPORT's FILTERS, REBUILT FROM THIS ROUTE's OWN QUERY STRING THROUGH
   * THE SAME READER THE PAGE USES. The panel's Download link appends
   * `leadsReportFilterParams()` to the scope, so the file and the screen it
   * came from narrow identically — and the only way they could diverge is a
   * different reader, which is why there is only one.
   *
   * The rep and team-lead halves are resolved here too, for the reason the page
   * resolves them: neither is a column on `leads`, so both become sources. A
   * download that skipped that step would hand back every rep's leads under a
   * heading that named one.
   */
  const filters = leadsReportFiltersFrom(params);
  const repScope = await getLeadsReportScope(gate.supabase, filters);
  const rpcArgs = leadsReportRpcArgs(filters, repScope.sources);

  const result = await buildLeadsDetailExport(
    gate.supabase,
    scope,
    rpcArgs,
    label,
  );

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 422 });
  }

  const body = result.bytes.slice().buffer as ArrayBuffer;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Content-Length": String(result.bytes.length),
      "Cache-Control": "no-store",
    },
  });
}
