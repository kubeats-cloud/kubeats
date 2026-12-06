import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { buildStudentLeadReportExport } from "@/lib/exports/student-lead-report-export";
import {
  readStudentLeadGrouping,
  readStudentLeadReportFilters,
  SLR_PARAM,
} from "@/lib/student-lead-report";

/**
 * The student lead report, as an .xlsx download.
 *
 * ⚠ STAFF-ONLY, AND ENFORCED HERE. `proxy.ts` returns early for `/api/*`, so
 * nothing under it is behind the page gate — every route authenticates itself
 * or it is public. `requireStaff()` is that check, the same one the other five
 * export routes use: role plus `profileStatus === "ready"`, so an unreadable
 * profile is never treated as staff. Hiding the button would not have been a
 * control.
 *
 * ⚠ TWO LOCKS, AND THE SECOND IS THE REAL ONE. The query runs through
 * `gate.supabase` — the signed-in caller's own client, never an elevated key —
 * so `student_lead_report()`'s own `public.supervises(sl.rep_id)` decides
 * which reps come back: an admin gets the company, a team lead gets their own
 * reps. That function is SECURITY DEFINER, so it reads regardless of who asks;
 * WHO asks is the whole of what narrows it, which is exactly why this route
 * must not widen the key.
 *
 * ⚠ THE SAME PARAMETERS, AND THE SAME RESOLUTION, AS THE SCREEN. The file is
 * downloaded from a table a reader is looking at, so it has to BE that table:
 * the `slr_` names come from `SLR_PARAM`, the filters through
 * `readStudentLeadReportFilters()` and the grouping through
 * `readStudentLeadGrouping()` — the same two functions the page calls.
 * Re-parsing any of them here is how a download quietly covers a different
 * selection from the screen it was launched from.
 *
 * A GET RATHER THAN A SERVER ACTION, because a download wants a URL: the
 * browser navigates to it, the file lands in Downloads, and nothing has to
 * marshal bytes back through React. Nothing here writes, so a GET is honest.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await requireStaff();
  if (!gate.ok) {
    // 403 rather than a redirect: this is an API, and a signed-out caller
    // following a stale bookmark should see why rather than get an HTML login
    // page saved as a .xlsx.
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const asRecord: Record<string, string | undefined> = {};
  for (const [key, value] of params) asRecord[key] = value;

  const filters = readStudentLeadReportFilters(asRecord);
  const grouping = readStudentLeadGrouping(asRecord[SLR_PARAM.groupBy]);

  /*
   * ⚠ THE CAMPUS IS RESOLVED AGAINST THE CALLER'S OWN PERMITTED LIST, so a
   * hand-edited campus id belonging to somebody else's campus is dropped
   * rather than passed to the RPC — the same thing the page does with the same
   * function.
   *
   * The other four ids are passed straight through WITHOUT a membership check,
   * which is where this route deliberately does less than the page. The page
   * resolves them against the option lists it already loaded so a stale id
   * renders as "no filter" rather than an empty table with no visible cause —
   * a display concern that costs extra reads. Here there is no screen to
   * confuse: an id this caller may not supervise simply returns no rows, and
   * an empty model becomes a sentence rather than an empty workbook. The
   * boundary is still `supervises()` rather than anything resolved in
   * TypeScript. `/api/export/target-achievement` draws the same line.
   */
  const campuses = await permittedCampuses(gate.user);
  const campus = resolveCampusFilter(campuses, filters.campus ?? undefined);

  const result = await buildStudentLeadReportExport(
    gate.supabase,
    { ...filters, campus: campus ?? null },
    grouping,
  );

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 422 });
  }

  // Copied into a fresh ArrayBuffer: the Uint8Array the writer returns may be
  // a view onto a larger buffer, and handing that straight to Response would
  // send the whole backing store.
  const body = result.bytes.slice().buffer as ArrayBuffer;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Content-Length": String(result.bytes.length),
      // A report of live data; a cached copy would quietly be yesterday's.
      "Cache-Control": "no-store",
    },
  });
}
