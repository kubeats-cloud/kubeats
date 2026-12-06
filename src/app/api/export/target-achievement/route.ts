import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { buildTargetAchievementExport } from "@/lib/exports/target-achievement-export";
import { currentAdmissionYear, parseAdmissionYear } from "@/lib/lead-target-form";
import { TARGET_PARAM } from "@/lib/lead-target-report";

/**
 * Target vs Achievement, as an .xlsx download.
 *
 * STAFF-ONLY, AND ENFORCED HERE. `proxy.ts` returns early for `/api/*`, so
 * nothing under it is behind the page gate — every route authenticates itself
 * or it is public. `requireStaff()` is that check, the same one the four other
 * export routes use: role plus `profileStatus === "ready"`, so an unreadable
 * profile is never treated as staff. Hiding the button would not have been a
 * control.
 *
 * ⚠ TWO LOCKS, AND THE SECOND IS THE REAL ONE. The query runs through
 * `gate.supabase` — the signed-in caller's client, never an elevated key — so
 * `lead_target_achievement()`'s own `public.supervises(pr.id)` decides which
 * reps come back: an admin gets the company, a team lead gets their own reps.
 * That function is SECURITY DEFINER, so it reads `public.leads` regardless of
 * who asks; WHO asks is the whole of what narrows it, which is exactly why this
 * route must not widen the key.
 *
 * ⚠ THE SAME PARAMETERS, AND THE SAME RESOLUTION, AS THE SCREEN. The file is
 * downloaded from a table a reader is looking at, so it has to be that table:
 * the `t_` names come from `TARGET_PARAM`, the year goes through
 * `parseAdmissionYear()` with the page's own fallback, and the campus through
 * `resolveCampusFilter()` against the caller's own permitted list. Re-parsing
 * any of them here is how a download quietly covers a different selection from
 * the screen it was launched from.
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

  /*
   * The page's own fallback, for the page's own reason: an unreadable year
   * arrives in a URL somebody shared or hand-edited, nothing is written, and
   * the honest answer for a READ is the default view rather than an error about
   * a parameter the caller may never have seen.
   */
  const year =
    parseAdmissionYear(params.get(TARGET_PARAM.year) ?? "") ??
    currentAdmissionYear();

  /*
   * Resolved against the caller's OWN permitted list, so a hand-edited campus
   * id belonging to somebody else's campus is dropped rather than passed to the
   * RPC — the same thing the page does with the same function.
   */
  const campuses = await permittedCampuses(gate.user);
  const campus = resolveCampusFilter(
    campuses,
    params.get(TARGET_PARAM.campus) ?? undefined,
  );

  const result = await buildTargetAchievementExport(gate.supabase, {
    year,
    /*
     * ⚠ REP, TEAM LEAD AND PROGRAMME ARE PASSED THROUGH WITHOUT A MEMBERSHIP
     * CHECK, which is the one place this route deliberately does LESS than the
     * page. The page resolves them against the option lists it already loaded,
     * so a stale id renders as "no filter" rather than as an empty table with
     * no visible cause — a display concern, and it costs three extra reads.
     * Here there is no screen to confuse: an id this caller may not supervise
     * returns no rows from the RPC, and `buildTargetAchievementExport()` turns
     * an empty model into a sentence rather than an empty workbook. So the
     * worst outcome is an honest "nothing to download", and the boundary is
     * still `supervises()` rather than anything resolved in TypeScript.
     */
    rep: params.get(TARGET_PARAM.rep) ?? "",
    campus: campus ?? "",
    teamLead: params.get(TARGET_PARAM.teamLead) ?? "",
    program: params.get(TARGET_PARAM.program) ?? "",
  });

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
