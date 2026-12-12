import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { todayISO } from "@/lib/dates";
import { buildFieldActivityExport } from "@/lib/exports/field-activity-export";
import { parseRepIds, resolveFieldRange } from "@/lib/field-activity-report";

/**
 * The Daily Field Activity grid, as an .xlsx download.
 *
 * STAFF-ONLY, AND ENFORCED HERE. proxy.ts returns early for /api/*, so nothing
 * under it is behind the page gate — every route authenticates itself or it is
 * public. `requireStaff()` is that check, the same one `/api/export/activity`,
 * `/api/export/call-activity` and `/api/export/institute-activity` use: role
 * plus `profileStatus === "ready"`, so an unreadable profile is never treated
 * as staff. Hiding the button would not have been a control.
 *
 * ⚠ TWO LOCKS, AND THE SECOND IS THE REAL ONE. The query runs through
 * `gate.supabase` — the signed-in caller's client, never an elevated key — so
 * RLS and `field_activity_report()`'s own `supervises()` clause decide which
 * reps come back. The RPC additionally refuses anybody who is not an admin or
 * a team lead, so even this gate failing open would hand a rep an error rather
 * than the team's numbers.
 *
 * ⚠ THE SAME PARAMETERS, AND THE SAME RESOLUTION, AS THE SCREEN. The file is
 * downloaded from a table a reader is looking at, so it has to be that table:
 * `resolveFieldRange()` is the function the page calls, which means a preset
 * resolves identically here and a mistyped two-digit year falls back to this
 * month in both places rather than producing an empty file. `today` is
 * resolved server-side for the same reason it is on the page.
 *
 * ⚠ `fa_rep` IS A COMMA LIST, AND `params.get()` ALONE IS NOT ENOUGH. The
 * Representative filter is a multi-select, so the screen's href carries
 * `fa_rep=a,b,c`; reading that as one value would send the whole string to a
 * `uuid[]` parameter and get 22P02 back — a 422 on the download for a filter
 * the reader applied correctly. `parseRepIds()` is the same parser
 * `/activity` uses, which is what makes the file the table on screen rather
 * than something close to it.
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
  const today = todayISO();
  const range = resolveFieldRange(
    {
      range: params.get("fa_range") ?? undefined,
      from: params.get("fa_from") ?? undefined,
      to: params.get("fa_to") ?? undefined,
    },
    today,
  );

  /*
   * Resolved against the caller's OWN permitted list, so a hand-edited campus
   * id belonging to somebody else's campus is dropped rather than passed to
   * the RPC — the same thing the page does with the same function.
   */
  const campuses = await permittedCampuses(gate.user);
  const campus = resolveCampusFilter(campuses, params.get("fa_campus") ?? undefined);

  const result = await buildFieldActivityExport(
    gate.supabase,
    {
      from: range.from,
      to: range.to,
      campus: campus || null,
      teamLead: params.get("fa_tl") || null,
      // The whole selection. Empty means every rep in scope, exactly as on the
      // screen; `getFieldActivityModel()` turns that into a null `p_reps`.
      repIds: parseRepIds(params.get("fa_rep")),
    },
    today,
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
