import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { buildLeadsReportExport } from "@/lib/exports/leads-report-export";
import { getLeadsReportScope } from "@/lib/leads-report-v2";
import {
  describeLeadsReportFilters,
  leadsReportFiltersFrom,
  leadsReportRpcArgs,
} from "@/lib/validation/leads-report-filters";

/**
 * The leads report grid, as an .xlsx download.
 *
 * ⚠ IT REBUILDS THE SCREEN's FILTERS FROM ITS OWN QUERY STRING, THROUGH THE
 * SAME READER. The download link on the page is the page's own URL with this
 * path swapped in, so the file and the screen narrow identically — and the only
 * way they could diverge is a second reader, which is why there is only one.
 * The rep and team-lead halves are resolved here too, exactly as the page
 * resolves them: neither is a column on `leads`, so both become sources plus a
 * narrowing of the rows.
 *
 * ⚠ STAFF-GATED, AND THE GATE IS NOT THE SCOPE. `requireStaff()` decides who
 * may call this; WHICH REPS appear is `leads_report_v2()`'s own
 * `supervises(m.rep_id)`, and the query runs on `gate.supabase` with no
 * elevated key — the same arrangement `/api/export/field-activity` has. A rep
 * is refused by the gate and would get nothing from the RPC anyway.
 *
 * ⚠ THERE IS NO CONTACT DETAIL IN THIS FILE AND NONE COULD BE. The sheet is
 * built from `leads_report_v2()` and `leads_report_summary()`, which return
 * identifiers, integers and count maps. `/api/export/leads-detail` is the route
 * that carries lead rows, and it masks them in SQL.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const filters = leadsReportFiltersFrom(params);
  const scope = await getLeadsReportScope(gate.supabase, filters);
  const rpcArgs = leadsReportRpcArgs(filters, scope.sources);

  /*
   * The names, not the ids. A sheet whose first row says
   * `representative "11111111-…"` tells a reader nothing, and this line is the
   * only thing in the file that says it is not the whole snapshot.
   */
  const applied = describeLeadsReportFilters(filters, {
    reps: Object.fromEntries(scope.reps.map((rep) => [rep.id, rep.name])),
    teamLeads: Object.fromEntries(
      scope.teamLeads.map((lead) => [lead.id, lead.name]),
    ),
  });

  const result = await buildLeadsReportExport(
    gate.supabase,
    rpcArgs,
    scope.repIds,
    applied,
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
