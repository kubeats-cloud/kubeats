import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  INSTITUTE_SEARCH_MAX_LENGTH,
  instituteSearchHaystack,
  instituteSearchIsActive,
  matchesInstituteSearch,
  normaliseInstituteSearch,
} from "@/lib/institute-search";

/**
 * The institute-name search, and the ONE thing that can go wrong with it.
 *
 * ⚠ `/report` NARROWS TWO INDEPENDENT READS WITH ONE BOX. The institute-wise
 * table comes from `audit_rep_institute_activity`, which matches in SQL;
 * the summary cards come from five PostgREST queries, which cannot express
 * `strpos(lower(concat_ws(...)))` and are narrowed by `.in("institute_id", …)`
 * instead. If the two halves disagree about what a MATCH is, one screen shows
 * counts for a set its own table does not list — and both numbers look
 * plausible, which is what makes it worse than being plainly wrong.
 *
 * So the predicate is written once and this file pins it against each of the
 * four behaviours migration 0083's SQL clause has:
 *
 *   and (coalesce(trim(p_search),'') = '' or strpos(
 *     lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)
 *
 *   1. `coalesce(trim(...),'') = ''`  null / '' / whitespace mean NO search
 *   2. `concat_ws(' ', …)`            name + city + area, NULLS SKIPPED
 *   3. `lower(...)` both sides        case-insensitive
 *   4. `strpos(...) > 0`              literal containment, NEVER a pattern
 */

describe("normaliseInstituteSearch — rule 1, what counts as no search", () => {
  it("treats null, undefined and the empty string as no search", () => {
    for (const value of [null, undefined, ""]) {
      expect(normaliseInstituteSearch(value), String(value)).toBe("");
      expect(instituteSearchIsActive(value), String(value)).toBe(false);
    }
  });

  /**
   * ⚠ WHITESPACE IS NOT A SEARCH, and the SQL agrees: `trim(p_search)` of
   * three spaces is '', so the first disjunct fires and every institute
   * matches. The opposite reading — a box holding spaces narrowing to nothing —
   * is the one that produces an empty report for a reader who typed nothing.
   */
  it("treats whitespace as no search, exactly as trim() does in SQL", () => {
    for (const value of [" ", "   ", "\t", "\n  "]) {
      expect(normaliseInstituteSearch(value), JSON.stringify(value)).toBe("");
      expect(instituteSearchIsActive(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("trims the ends off a real search", () => {
    expect(normaliseInstituteSearch("  Rajkot  ")).toBe("Rajkot");
    expect(instituteSearchIsActive("  Rajkot  ")).toBe(true);
  });

  /** The admin caller's existing cap, which this helper IS. */
  it("caps at the RPC's own length, after trimming not before", () => {
    expect(INSTITUTE_SEARCH_MAX_LENGTH).toBe(120);
    expect(normaliseInstituteSearch("x".repeat(200))).toHaveLength(120);
    // 120 leading spaces must not eat the whole search.
    expect(normaliseInstituteSearch(`${" ".repeat(120)}Rajkot`)).toBe("Rajkot");
  });

  it("refuses a non-string without throwing", () => {
    // `first(searchParams.q)` can only hand over a string or undefined, but a
    // helper on the boundary of a URL should not be the thing that crashes.
    expect(normaliseInstituteSearch(undefined)).toBe("");
  });
});

describe("instituteSearchHaystack — rule 2, concat_ws skips nulls", () => {
  it("joins name, city and area with single spaces", () => {
    expect(
      instituteSearchHaystack({ name: "St Xavier", city: "Ahmedabad", area: "Paldi" }),
    ).toBe("St Xavier Ahmedabad Paldi");
  });

  /**
   * ⚠ THE DIFFERENCE FROM A TEMPLATE LITERAL, and it is not hypothetical.
   *
   * `institutesMatchingQuery()` (lib/rep-institute-search.ts) builds its
   * haystack as `` `${name} ${city ?? ""} ${area ?? ""}` ``, which leaves a
   * DOUBLE SPACE where a field is null. `concat_ws` skips the null instead. So
   * for an institute with no city, a reader searching "Xavier Paldi" matches
   * here and does NOT match there — which is exactly the kind of disagreement
   * this file exists to prevent between the SQL and the ids.
   */
  it("SKIPS a null field rather than leaving an empty slot", () => {
    const row = { name: "St Xavier", city: null, area: "Paldi" };
    expect(instituteSearchHaystack(row)).toBe("St Xavier Paldi");
    expect(instituteSearchHaystack(row)).not.toContain("  ");
    // The consequence, stated as the behaviour a reader sees.
    expect(matchesInstituteSearch(row, "Xavier Paldi")).toBe(true);
  });

  it("skips an empty string too, so no row can produce a double space", () => {
    expect(instituteSearchHaystack({ name: "Alpha", city: "", area: "Navrangpura" }))
      .toBe("Alpha Navrangpura");
  });

  it("is just the name when city and area are both absent", () => {
    expect(instituteSearchHaystack({ name: "Alpha", city: null, area: null }))
      .toBe("Alpha");
  });
});

describe("matchesInstituteSearch — rules 3 and 4", () => {
  const school = {
    name: "Gandhinagar Public School",
    city: "Gandhi Nagar",
    area: "Sector 21",
  };

  it("matches a partial name", () => {
    expect(matchesInstituteSearch(school, "public")).toBe(true);
    expect(matchesInstituteSearch(school, "nagar public")).toBe(true);
  });

  it("matches on the city and on the area, not just the name", () => {
    expect(matchesInstituteSearch(school, "Gandhi Nagar")).toBe(true);
    expect(matchesInstituteSearch(school, "Sector 21")).toBe(true);
  });

  it("is case-insensitive on both sides", () => {
    expect(matchesInstituteSearch(school, "PUBLIC")).toBe(true);
    expect(matchesInstituteSearch(school, "pUbLiC")).toBe(true);
    expect(matchesInstituteSearch({ ...school, name: "ALPHA" }, "alpha")).toBe(true);
  });

  it("matches everything when there is no search", () => {
    for (const value of [null, undefined, "", "   "]) {
      expect(matchesInstituteSearch(school, value), String(value)).toBe(true);
    }
  });

  it("does not match what is not there", () => {
    expect(matchesInstituteSearch(school, "Rajkot")).toBe(false);
  });

  /**
   * ⚠ RULE 4, AND THE REASON `strpos` WAS CHOSEN OVER `ilike`.
   *
   * No character a reader types may change what is matched. Under `ilike` the
   * `%` in "100% Results Academy" would be a wildcard and the school would not
   * be findable by its own name; `_` would match any single character, so
   * "A_B" would find "AxB". Both are real institute-name characters.
   */
  it("treats % and _ as literal characters, never as wildcards", () => {
    const literal = { name: "100% Results Academy", city: null, area: null };
    expect(matchesInstituteSearch(literal, "100%")).toBe(true);
    expect(matchesInstituteSearch(literal, "%")).toBe(true);
    // The wildcard reading would make this true against every row.
    expect(matchesInstituteSearch(school, "%")).toBe(false);
    expect(matchesInstituteSearch({ name: "AxB", city: null, area: null }, "A_B"))
      .toBe(false);
    expect(matchesInstituteSearch({ name: "A_B", city: null, area: null }, "A_B"))
      .toBe(true);
  });

  it("trims the needle before matching", () => {
    expect(matchesInstituteSearch(school, "  public  ")).toBe(true);
  });
});

/**
 * THE SQL AND THE TYPESCRIPT, READ SIDE BY SIDE.
 *
 * The predicate above is a copy of a clause in a migration, and a copy that
 * nobody checks is how two halves drift. These read the real files rather than
 * restating what they should contain — the same call `open-loops.test.ts` makes
 * for its own three-places rule.
 */
describe("the SQL clause the predicate mirrors", () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

  const migration = read(
    "supabase/migrations/0083_rep_institute_activity_search.sql",
  );
  const admin = read("supabase/migrations/0060_audit_status_activity.sql");

  it("0083 gives the rep RPC a sixth p_search parameter", () => {
    expect(migration).toContain("p_search text default null");
    expect(migration).toContain(
      "drop function if exists public.audit_rep_institute_activity(date,date,text,boolean,integer);",
    );
    // Re-granted for the NEW signature — the drop takes the whole ACL.
    expect(migration).toContain(
      "grant execute on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text) to authenticated;",
    );
    expect(migration).toContain(
      "revoke all on function public.audit_rep_institute_activity(date,date,text,boolean,integer,text) from public,anon;",
    );
  });

  /**
   * ⚠ BYTE-IDENTICAL TO THE ADMIN TWIN'S OWN CLAUSE. Two reports that both
   * answer "institute name contains" must agree about what a match is — on the
   * fields, the case folding and the trimming. A near-miss would be a rep and
   * an admin looking at the same school and disagreeing about whether it is in
   * the report.
   */
  it("uses the admin report's clause verbatim", () => {
    const clause =
      "and (coalesce(trim(p_search),'') = '' or strpos(\n" +
      "          lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)";
    expect(migration).toContain(clause);
    expect(admin).toContain(
      "and (coalesce(trim(p_search),'') = '' or strpos(\n" +
        "          lower(concat_ws(' ',i.name,i.city,i.area)),lower(trim(p_search))) > 0)",
    );
  });

  it("keeps the rep scoping, the role guard and the export ceiling", () => {
    expect(migration).toContain("v_me uuid := auth.uid();");
    expect(migration).toContain("not public.is_rep()");
    expect(migration).toContain("i.registered_by = v_me");
    expect(migration).toContain("security invoker");
    expect(migration).toContain("p_to - p_from + 1 > 31");
  });

  /** The clause lands on `registry`, which every other CTE joins through —
   *  so it narrows the rows, the paging, the SQL totals and the export at once. */
  it("puts the clause on the registry CTE, not on one of the leaf counts", () => {
    const registry = migration.indexOf("with registry as materialized (");
    const nextCte = migration.indexOf("), visit_counts as (");
    // Searched FROM the CTE, because the header comment quotes the clause too —
    // and a quoted clause in a comment is exactly what this must not accept as
    // evidence that the clause is wired in.
    const clause = migration.indexOf("coalesce(trim(p_search)", registry);
    expect(registry).toBeGreaterThan(-1);
    expect(clause).toBeGreaterThan(registry);
    expect(clause).toBeLessThan(nextCte);
  });

  it("has a rollback that returns the function to five arguments", () => {
    const down = read(
      "supabase/rollbacks/0083_rep_institute_activity_search_down.sql",
    );
    expect(down).toContain(
      "drop function if exists public.audit_rep_institute_activity(date,date,text,boolean,integer,text);",
    );
    expect(down).toContain(
      "grant execute on function public.audit_rep_institute_activity(date,date,text,boolean,integer) to authenticated;",
    );
    // 0060's body, byte for byte — not 0083's with the clause deleted.
    expect(down).not.toContain("p_search text default null");
    expect(down).toContain(
      "      where i.deleted_at is null and i.registered_by = v_me\n    ), visit_counts as (",
    );
  });
});
