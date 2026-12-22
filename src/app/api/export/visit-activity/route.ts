import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth";
import { buildVisitActivityExport } from "@/lib/exports/visit-activity-export";
import { getVisitActivityReport } from "@/lib/visit-activity-report";
import { TYPE_LABELS } from "@/lib/validation/institute";
import {
  describeVisitActivityFilters,
  readVisitActivityFilters,
} from "@/lib/validation/visit-activity-filters";

/**
 * The Visit Activity Report as a one-sheet .xlsx.
 *
 * ⚠ IT REBUILDS THE SCREEN'S FILTERS FROM ITS OWN QUERY STRING, THROUGH THE SAME
 * READER. The download link on the page is the page's own URL with this path
 * swapped in, so the file and the screen narrow identically — and the only way
 * they could diverge is a second reader, which is why there is only one.
 *
 * ⚠ IT IS NOT STAFF-GATED AND IT IS NOT RE-SCOPED HERE. What this checks is that
 * there is a readable session belonging to a rep; WHICH ROWS appear is migration
 * 0106's own `registered_by = v_me` / `member = v_me`, evaluated inside a
 * SECURITY INVOKER function on the caller's own client with no elevated key. A
 * forged query string can narrow this file and cannot widen it: there is no
 * member parameter to forge.
 *
 * ⚠ THE ROLE CHECK IS A 403 WITH A SENTENCE, not a redirect and not an empty
 * file. The RPC would refuse a supervisor with 42501 anyway; answering here
 * means the caller gets a line they can read rather than a .xlsx containing an
 * error, or a download that silently produces nothing.
 *
 * ⚠ `profileStatus` IS CHECKED, NOT JUST THE SESSION. `getCurrentUser()` falls
 * back to role "rep" when the profile cannot be read, and a caller whose profile
 * is unreadable would be handed whatever the database says about a uuid it may
 * not recognise — most likely an empty file, which is a confusing thing to
 * download. The same test `requireAdmin()` and `requireStaff()` both make.
 *
 * ⚠ ONE READ, THE SAME ONE THE SCREEN MAKES. There is no paging to assemble
 * here: the report is one row per visited institute for one rep, so "every
 * matching record" and "the current page" are the same set. That is what makes
 * "the export matches what is on screen" true without a cap, a truncation notice
 * or a second query.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Your session has expired. Please sign in again." },
      { status: 403 },
    );
  }
  if (user.profileStatus !== "ready") {
    return NextResponse.json(
      { error: "We could not read your profile just now. Please try again." },
      { status: 403 },
    );
  }
  if (user.role !== "rep") {
    return NextResponse.json(
      {
        error:
          "This report is a representative's own visit history, so there is nothing to export for a supervisor account.",
      },
      { status: 403 },
    );
  }

  const filters = readVisitActivityFilters(request.nextUrl.searchParams);
  const supabase = await createClient();
  const report = await getVisitActivityReport(supabase, filters);

  if (!report.ok) {
    return NextResponse.json({ error: report.error }, { status: 422 });
  }

  const result = buildVisitActivityExport(
    report.data.rows,
    /*
     * The applied filters as the sheet's own "Filtered by" line. The .xlsx needs
     * it more than the screen does: a file with no such line is indistinguishable
     * from the whole history once it is off the page it was taken from, and a
     * reader who opens it next month has no address bar to consult. The same
     * reader and the same wording as the screen's, so the two cannot differ.
     */
    describeVisitActivityFilters(filters, TYPE_LABELS),
  );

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
