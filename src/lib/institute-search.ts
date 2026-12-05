/**
 * The institute-name search, as one definition on both sides of the wire.
 *
 * WHAT IT IS. "Does this institute's name, city or area CONTAIN what the reader
 * typed" — folded to lower case, trimmed at both ends, and matched literally
 * rather than as a pattern. It is the question `audit_rep_institute_activity`
 * (migration 0083) and `audit_institute_activity` (0060) both ask in SQL:
 *
 *   and (coalesce(trim(p_search),'') = '' or strpos(
 *     lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)
 *
 * ⚠ WHY A TYPESCRIPT COPY EXISTS AT ALL, which is the thing to understand
 * before touching either half.
 *
 * `/report` narrows TWO independent reads with one search box. The
 * institute-wise table comes from that RPC, which does the matching itself in
 * SQL. The summary cards come from `getActivityReport()`, which is five
 * PostgREST queries over `visits` and `daily_plans` — and PostgREST cannot
 * express `strpos(lower(concat_ws(...)))`, so those queries are narrowed by
 * `.in("institute_id", ids)` instead and the ids have to be resolved first.
 *
 * If the two halves disagreed about what a match IS, the cards and the table
 * on one screen would answer about different sets of institutes — the exact
 * failure that makes a report untrustworthy rather than merely wrong, because
 * both numbers look plausible. So the predicate is written ONCE, here, pure,
 * and `tests/unit/institute-search.test.ts` pins it against each of the four
 * behaviours the SQL has. The alternative — `ilike` through PostgREST's `or`
 * filter — was rejected: it matches on three fields separately rather than on
 * the joined string, and it treats `%` and `_` in a reader's typed text as
 * wildcards, so "100% Results Academy" would not be findable by its own name.
 *
 * ⚠ THIS IS NOT `institutesMatchingQuery()` (lib/rep-institute-search.ts) AND
 * MUST NOT BE COLLAPSED INTO IT. That one filters rows the browser already
 * holds, for the rep's `/institutes` tab, and builds its haystack as
 * `` `${name} ${city ?? ""} ${area ?? ""}` `` — which leaves a DOUBLE SPACE
 * where a field is null. `concat_ws` skips nulls instead, so the two disagree
 * for any query containing a space that spans an absent field. Its behaviour is
 * pinned by `rep-institute-search.test.ts` and is correct for what it does;
 * this is the one that has to match SQL.
 */

/** As much of the reader's text as the RPC will look at. 0060's own cap. */
export const INSTITUTE_SEARCH_MAX_LENGTH = 120;

/**
 * The reader's text as the database will see it: trimmed, capped, and '' when
 * there is nothing to search for.
 *
 * `''` rather than undefined because that is what both RPCs treat as "no
 * search" — `coalesce(trim(p_search),'') = ''` is the first disjunct of the
 * clause — so a box holding only spaces narrows nothing rather than matching
 * nothing.
 *
 * ⚠ THE CAP IS APPLIED AFTER THE TRIM, matching the admin caller's existing
 * `(query.search ?? '').trim().slice(0,120)`. The other order would let 120
 * leading spaces eat the whole search.
 */
export function normaliseInstituteSearch(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, INSTITUTE_SEARCH_MAX_LENGTH);
}

/** Whether a reader actually asked for anything. */
export function instituteSearchIsActive(
  value: string | null | undefined,
): boolean {
  return normaliseInstituteSearch(value) !== "";
}

export interface SearchableInstitute {
  name: string | null;
  city: string | null;
  area: string | null;
}

/**
 * `concat_ws(' ', name, city, area)`, exactly.
 *
 * Null and undefined fields are SKIPPED, not rendered as an empty slot — that
 * is what `concat_ws` does and it is the whole difference from a template
 * literal. An institute called "St Xavier" with no city and area "Paldi"
 * therefore has the haystack "St Xavier Paldi", so a reader searching
 * "Xavier Paldi" finds it; joined the other way it would be "St Xavier  Paldi"
 * and would not.
 *
 * An empty-string field is skipped too. `concat_ws` would keep it and produce a
 * double space, but no such row can reach here: the registry's `name` is NOT
 * NULL and non-empty, and `city`/`area` arrive as null rather than '' from
 * every write path. Skipping is the behaviour that stays correct if one ever
 * does.
 */
export function instituteSearchHaystack(row: SearchableInstitute): string {
  return [row.name, row.city, row.area]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" ");
}

/**
 * `strpos(lower(haystack), lower(trim(search))) > 0`.
 *
 * Case-folded on BOTH sides, and the needle is a literal: no character a reader
 * can type changes what is matched. An inactive search matches everything,
 * which is the `coalesce(...) = ''` disjunct.
 *
 * `toLowerCase()` rather than `toLocaleLowerCase()`, because Postgres `lower()`
 * is not locale-aware under the C collation this database uses and a locale
 * lower-case would differ on Turkish dotted I — a difference nobody would see
 * in testing and which would silently split the two halves apart.
 */
export function matchesInstituteSearch(
  row: SearchableInstitute,
  search: string | null | undefined,
): boolean {
  const needle = normaliseInstituteSearch(search);
  if (needle === "") return true;
  return instituteSearchHaystack(row).toLowerCase().includes(needle.toLowerCase());
}
