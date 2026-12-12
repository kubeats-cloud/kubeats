import type { SupabaseClient } from "@supabase/supabase-js";

import { cellFor } from "@/lib/places";
import { logError } from "@/lib/errors";

/**
 * Reading area names back out of the shared cache, with the CLIENT as a
 * parameter.
 *
 * ⚠ THIS FILE EXISTS SO A BROWSER CAN ASK. `place-cache.ts` holds the same
 * read with the server client baked in, and that import chain reaches
 * `next/headers` — so a client component importing it does not merely pull in
 * dead weight, it fails the build. Splitting the query out from the client that
 * runs it is the same shape `getFieldActivityDetail()` already uses and
 * documents at length: the drill-down panel fetches from the browser, so
 * everything it needs has to be callable with the browser client.
 *
 * Everything `place-cache.ts` says still holds and is not repeated here:
 *
 *   READ ONLY, and that is the point. `/api/place` is the only thing that may
 *   ask OpenStreetMap; this just looks at what that already learned.
 *
 *   A miss is ORDINARY, not an error: it means nobody has ever looked up that
 *   square. The caller says "Area unavailable" and shows the coordinates,
 *   which were always the actual record. It never falls back to the institute
 *   — see location-display.ts for why that matters more than it looks.
 *
 * ⚠ SAFE FROM THE BROWSER FOR THE SAME REASON THE PANEL IS. `place_cache_select`
 * (0007) is `for select to authenticated using (true)` — a cache of public
 * OpenStreetMap labels keyed on a rounded coordinate, nobody's data — and the
 * browser client carries the anon key, so RLS applies to this read exactly as
 * it does server-side. Writing the cache is a different matter and is not here:
 * `place_cache_write` is admin-only and `/api/place` does it with the service
 * role.
 */

export interface Point {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
}

/** True when a position is usable as a cache key. */
function located(point: Point): point is { latitude: number; longitude: number } {
  const { latitude, longitude } = point;
  return (
    latitude !== null &&
    latitude !== undefined &&
    longitude !== null &&
    longitude !== undefined &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude)
  );
}

/**
 * Area names for many positions at once, keyed by `cellFor(lat, lng)`.
 *
 * One query for the whole page rather than one per row. A cell that was never
 * looked up is simply absent from the map; a cell that was looked up and found
 * nothing is present with a null, which is a different fact and is kept
 * distinct on purpose.
 */
export async function areasForWith(
  supabase: SupabaseClient,
  points: Point[],
): Promise<Map<string, string | null>> {
  const cells = new Set<string>();
  for (const point of points) {
    if (!located(point)) continue;
    cells.add(cellFor(point.latitude, point.longitude));
  }

  const found = new Map<string, string | null>();
  if (cells.size === 0) return found;

  const { data, error } = await supabase
    .from("place_cache")
    .select("cell, label")
    .in("cell", [...cells]);

  if (error) {
    // Decoration failing must not take a page down with it. The coordinates
    // still render; the area line says it is unavailable.
    logError("place-cache:read", error);
    return found;
  }

  for (const row of data ?? []) {
    found.set(row.cell as string, (row.label as string | null) ?? null);
  }
  return found;
}

/**
 * The lookup every caller actually wants: a map, and a reader for it.
 *
 * Four call sites had written this same three-line `lat === null ? null :
 * areas.get(cellFor(lat, lng)) ?? null` closure, which is three too many for
 * something that has to agree with `areasForWith()` about how a cell is spelled.
 */
export function areaReader(
  areas: Map<string, string | null>,
): (latitude: number | null | undefined, longitude: number | null | undefined) => string | null {
  return (latitude, longitude) => {
    const point = { latitude, longitude };
    if (!located(point)) return null;
    return areas.get(cellFor(point.latitude, point.longitude)) ?? null;
  };
}
