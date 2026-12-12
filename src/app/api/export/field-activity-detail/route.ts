import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { buildFieldActivityDetailExport } from "@/lib/exports/field-activity-export";
import { parseRepIds } from "@/lib/field-activity-report";

/**
 * One drill-down panel, as an .xlsx download.
 *
 * ⚠ THE SCOPE IS THE CLICKED NUMBER, AND THE ROW COUNT MUST EQUAL IT. The
 * four things a reader can click resolve to four parameter sets, and this
 * route passes them straight through to `field_activity_detail()`:
 *
 *   a rep's Total          rep + the whole range
 *   a rep x date cell      rep + that one date at both ends
 *   the grand total        NO rep + the range + the report's campus/team-lead
 *                          + `reps`, the selection it was summed over
 *   a date column total    NO rep + that one date + the same three filters
 *
 * `rep` ABSENT IS MEANINGFUL, not a missing filter — it selects the RPC's
 * multi-rep mode, which applies the same reps-in-scope rule the grid used to
 * produce the total. Defaulting it to anything would turn a Total download
 * into a different question.
 *
 * ⚠ `reps` IS A COMMA LIST AND IS WHAT KEEPS A TOTAL DOWNLOAD HONEST. The
 * Representative filter is a multi-select, so the grand total on screen is
 * summed over the ticked reps; a Total download that carried only the campus
 * and the team lead would hand back every rep in scope — a file that
 * contradicts the figure it was downloaded from, which is the one failure this
 * whole drill-down is built to avoid. `params.get()` alone would read
 * `a,b,c` as one id and get 22P02 from a `uuid[]` parameter, so it goes
 * through `parseRepIds()`, the same parser `/activity` and the grid route use.
 *
 * ⚠ `reps`, NOT `fa_rep`. The `fa_` prefix exists because five reports share
 * one URL on `/activity`; this route has a URL of its own and keeps the
 * unprefixed vocabulary it was built with (`from`, `to`, `rep`, `campus`,
 * `tl`), where `reps` is simply the plural of the `rep` already there. The
 * VALUE is the same comma-joined shape, read by the same parser, which is the
 * part that has to match. `fieldDetailExportHref()` is the one place the URL
 * is built.
 *
 * ⚠ THE DATES ARE NOT RUN THROUGH `resolveFieldRange()` HERE, unlike the grid
 * route, and the difference is deliberate: a panel is opened from a cell whose
 * date the GRID already resolved, so re-resolving would be a second chance to
 * disagree with it. They are validated instead — a bad pair is a 400 rather
 * than a quietly different month, because there is no table on screen for a
 * fallback to match.
 *
 * STAFF-ONLY through `requireStaff()`, and the query runs on `gate.supabase`
 * with no elevated key, exactly as the grid route and `/api/export/activity`
 * do. The RPC refuses a rep itself and refuses a rep the caller does not
 * supervise, so this route holds the gate and RLS holds the rows.
 */

export const dynamic = "force-dynamic";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const gate = await requireStaff();
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";

  if (!ISO_DATE.test(from) || !ISO_DATE.test(to) || from > to) {
    return NextResponse.json(
      { error: "That date range is not one we can report on." },
      { status: 400 },
    );
  }

  const campuses = await permittedCampuses(gate.user);
  const campus = resolveCampusFilter(campuses, params.get("campus") ?? undefined);

  const result = await buildFieldActivityDetailExport(gate.supabase, {
    // Absent means the multi-rep total, which is a different drill-down —
    // see the header. `|| null` so an empty string is the same as absent.
    rep: params.get("rep") || null,
    from,
    to,
    campus: campus || null,
    teamLead: params.get("tl") || null,
    // Ignored by the RPC when `rep` is set — the clicked cell already belongs
    // to that rep — and the scope of a Total when it is not.
    repIds: parseRepIds(params.get("reps")),
  });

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
