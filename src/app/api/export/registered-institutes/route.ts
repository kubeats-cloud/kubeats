import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth";
import { buildRegisteredInstitutesExport } from "@/lib/exports/registered-institutes-export";
import {
  getRegisteredInstitutesSummary,
  registeredInstitutesLabels,
  registeredInstitutesOptions,
} from "@/lib/registered-institutes";
import {
  CELL_REP_KEY,
  CELL_TYPE_KEY,
  CELL_UNASSIGNED_KEY,
  REGISTERED_INSTITUTES_SORTS,
  describeRegisteredInstitutesFilters,
  registeredInstitutesFiltersFrom,
  registeredInstitutesRpcArgs,
} from "@/lib/validation/registered-institutes-filters";
import { INSTITUTE_TYPES, type InstituteType } from "@/lib/validation/institute";

/**
 * The Registered Institutes Report, as a four-sheet .xlsx download.
 *
 * ⚠ IT REBUILDS THE SCREEN'S FILTERS FROM ITS OWN QUERY STRING, THROUGH THE SAME
 * READER. The download link on the page is the page's own URL with this path
 * swapped in, so the file and the screen narrow identically — and the only way
 * they could diverge is a second reader, which is why there is only one.
 *
 * ⚠ IT IS NOT STAFF-GATED, AND THAT IS THE DIFFERENCE FROM
 * `/api/export/leads-report`. The client's section 10 asks for a representative
 * to see their own assigned institutes and for the SAME restriction to apply to
 * the Excel export — so a rep is a legitimate caller here and `requireStaff()`
 * would turn their download into a 403. What this checks is only that there is a
 * readable session; WHICH INSTITUTES appear is migration 0102's own
 * `supervises()` per distinct owner, and nothing in this file re-filters by
 * role. The query runs on the caller's own client with no elevated key.
 *
 * ⚠ `profileStatus` IS CHECKED, NOT JUST THE SESSION. `getCurrentUser()` falls
 * back to role "rep" when the profile cannot be read, and a caller whose profile
 * is unreadable would then be handed whatever `supervises()` says about a uuid
 * the database may not recognise — an empty file, most likely, which is a
 * confusing thing to download. Refusing is the clearer answer, and it is the
 * same test `requireAdmin()` and `requireStaff()` both make.
 *
 * ⚠ THE DRILL-DOWN'S DOWNLOAD COMES HERE TOO, carrying `rep`, `unassigned` and
 * `type`. Those narrow SHEET 1 only — see `buildRegisteredInstitutesExport` for
 * why the three summary sheets are deliberately left whole. The three are
 * validated here AND again in SQL: 0102 §6 raises on an unknown type and on a
 * representative the caller does not supervise, so this is not the only defence
 * — but a 400 naming the bad value is a better answer than a 422 carrying a
 * Postgres error, and it keeps a forged URL from reaching the database at all.
 */

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  const params = request.nextUrl.searchParams;
  const filters = registeredInstitutesFiltersFrom(params);
  const rpcArgs = registeredInstitutesRpcArgs(filters);

  // The clicked cell, if this came from a drill-down. `cell`-prefixed, because
  // `rep` and `type` are filter keys and these are a different question — see
  // CELL_REP_KEY for why the two must not share a name.
  const rep = params.get(CELL_REP_KEY) ?? null;
  if (rep !== null && !UUID.test(rep)) {
    return NextResponse.json(
      { error: "That is not a representative we can report on." },
      { status: 400 },
    );
  }
  const type = params.get(CELL_TYPE_KEY);
  if (type !== null && !(INSTITUTE_TYPES as readonly string[]).includes(type)) {
    return NextResponse.json(
      { error: `Unknown institute type: ${type}` },
      { status: 400 },
    );
  }
  const sort = params.get("sort");
  const dir = params.get("dir");

  const supabase = await createClient();

  /*
   * The option universe, purely for the NAMES in the "Filtered by" line. An
   * .xlsx whose first row says `campus "a8c215fd-…"` tells a reader nothing, and
   * that line is the only thing in the file saying it is not the whole registry.
   * It is the same read the screen makes, so the wording cannot differ.
   */
  const summary = await getRegisteredInstitutesSummary(supabase, rpcArgs);
  const applied = summary.ok
    ? describeRegisteredInstitutesFilters(
        filters,
        registeredInstitutesLabels(
          registeredInstitutesOptions(summary.data.filter_options),
        ),
      )
    : /*
       * A failed options read must not take the download away — the file is
       * still correct, it just names ids instead of campuses. The reader falls
       * back to "selected" for a uuid filter, which is what
       * `describeRegisteredInstitutesFilters` does with no labels.
       */
      describeRegisteredInstitutesFilters(filters);

  const result = await buildRegisteredInstitutesExport(
    supabase,
    rpcArgs,
    applied,
    {
      rep,
      unassigned: params.get(CELL_UNASSIGNED_KEY) === "1",
      type: (type as InstituteType | null) ?? null,
      sort:
        sort && (REGISTERED_INSTITUTES_SORTS as readonly string[]).includes(sort)
          ? sort
          : undefined,
      dir: dir === "desc" ? "desc" : undefined,
    },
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
