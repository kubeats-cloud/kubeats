import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import { permittedCampuses, resolveCampusFilter } from "@/lib/campuses";
import { buildFieldActivityDetailExport } from "@/lib/exports/field-activity-export";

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
 *   a date column total    NO rep + that one date + the same two filters
 *
 * `rep` ABSENT IS MEANINGFUL, not a missing filter — it selects the RPC's
 * multi-rep mode, which applies the same reps-in-scope rule the grid used to
 * produce the total. Defaulting it to anything would turn a Total download
 * into a different question.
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
