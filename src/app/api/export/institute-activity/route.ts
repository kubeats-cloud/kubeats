import { NextResponse, type NextRequest } from "next/server";
import { requireStaff } from "@/lib/admin";
import {
  buildInstituteActivityExport,
  buildInstituteStatusActivityExport,
} from "@/lib/exports/institute-activity-export";
import {
  isInstituteActivitySortKey,
  isStatusActivitySortKey,
} from "@/lib/institute-activity-counts";
import {
  instituteActivityExportRangeProblem,
} from "@/lib/institute-activity-links";
import { repActivityExportRangeProblem } from "@/lib/validation/export";
import { pipelineRangeSchema } from "@/lib/validation/pipeline-report";
import { getCurrentUser } from "@/lib/auth";

/**
 * The Institute Activity export, as an .xlsx download.
 *
 * TWO SHAPES, TWO GATES:
 *
 *   - No `view` is the admin/team-lead report: one row per visit with one
 *     column per active status. `requireStaff()` gates the route and
 *     `audit_institute_activity` checks the same roles again in SQL, so a rep
 *     calling this endpoint directly is refused twice.
 *   - `view=rep` (the rep's own institute list) and `view=presence` (R7) are
 *     rep-only. The SQL behind them takes NO rep id; it derives the member
 *     from auth.uid(), so a forged URL cannot widen the file.
 *
 * `view=rep` is the consolidated institute-wise activity report: one sheet, one
 * row per institute, the client's twenty columns plus the five the nine-column
 * version carried. `&institute=<uuid>` narrows it to one of the rep's own
 * institutes; absent means all of them.
 *
 * EVERY VIEW REQUIRES A COMPLETE RANGE OF AT MOST 31 DAYS. The check happens
 * here before any query and again inside the RPC, so neither a crafted URL nor
 * a future caller can build a wider file. Nothing is assembled in the browser.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const rawView = params.get("view");
  const view =
    rawView === "rep" || rawView === "presence" ? rawView : undefined;
  const gatedView = rawView !== null && view === undefined;

  const gate = await requireStaff();
  if (gatedView) {
    return NextResponse.json({ error: "Unknown export view." }, { status: 400 });
  }

  if (view) {
    const user = gate.ok ? gate.user : await getCurrentUser();
    if (!user || user.role !== "rep") {
      return NextResponse.json(
        { error: "This export belongs to a rep." },
        { status: 403 },
      );
    }
  } else if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }

  const parsedRange = pipelineRangeSchema.safeParse({
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  });

  if (!parsedRange.success) {
    return NextResponse.json(
      {
        error:
          parsedRange.error.issues[0]?.message ??
          "That date range is not one we can report on.",
      },
      { status: 400 },
    );
  }

  // The rep's own download must refuse in the same sentence its control shows;
  // the two views share the 31-day cap but not the surrounding admin wording.
  const rangeProblem =
    view === "rep"
      ? repActivityExportRangeProblem(
          parsedRange.data.from ?? "",
          parsedRange.data.to ?? "",
        )
      : instituteActivityExportRangeProblem(parsedRange.data);
  if (rangeProblem) {
    return NextResponse.json({ error: rangeProblem }, { status: 400 });
  }

  const rawSort = params.get("sort") ?? undefined;
  const dir = params.get("dir") === "desc" ? "desc" : "asc";

  const result = view
    ? await buildInstituteActivityExport({
        range: parsedRange.data,
        sort: {
          key: isInstituteActivitySortKey(rawSort) ? rawSort : "institute",
          dir,
        },
        /*
         * The screen's institute search, so the file is the table it came from.
         *
         * ⚠ THE SAME `?q=` THE ADMIN BRANCH BELOW ALREADY READ, and the same
         * parameter `instituteActivityExportHref()` has always written — only
         * the rep branch could not act on it, because its RPC had nowhere to
         * put it until migration 0083 added `p_search`. It now goes to that
         * one function at `p_page = 0`, which is the same function the screen
         * read at `p_page = 1`, so a searched report and its download cannot
         * count different institutes.
         *
         * No validation beyond the normalisation inside the model: this is a
         * containment match, not an identifier, and `strpos` treats every
         * character a caller can send as a literal. The length cap is the
         * model's.
         */
        search: params.get("q") ?? undefined,
        /*
         * ONE INSTITUTE, OR ALL OF THE REP'S (§4 of the brief).
         *
         * ⚠ NOT A SCOPE. It narrows and can only narrow: the RPC applies it
         * inside a registry that is already `registered_by = auth.uid()`, so
         * another rep's institute id selects nothing rather than something, and
         * a rep cannot widen their own file by editing this URL any more than
         * they could by editing `member` — which this route still refuses to
         * forward at all. Absent means every institute they hold, which is
         * every call made before 0103.
         *
         * Shape-checked in the model (`UUID.test`) and typed `uuid` in SQL, so
         * a malformed id is a sentence rather than a PostgREST 22P02.
         */
        institute: params.get("institute") ?? undefined,
        view,
      })
    : await buildInstituteStatusActivityExport({
        range: parsedRange.data,
        sort: {
          key: isStatusActivitySortKey(rawSort) ? rawSort : "institute",
          dir,
        },
        search: params.get("q") ?? undefined,
        member: params.get("member") ?? undefined,
        campus: params.get("campus") ?? undefined,
      });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 422 });
  }

  // Copied into a fresh ArrayBuffer: the Uint8Array the writer returns may be a
  // view onto a larger buffer, and handing that straight to Response would send
  // the whole backing store. Same stance as /api/export/activity.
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
