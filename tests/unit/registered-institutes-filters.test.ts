import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  ASSIGNMENT_LABELS,
  ASSIGNMENT_VALUES,
  CELL_REP_KEY,
  CELL_TYPE_KEY,
  CELL_UNASSIGNED_KEY,
  DEFAULT_SORT,
  MAX_SEARCH_LENGTH,
  REGISTERED_INSTITUTES_EXPORT_PATH,
  REGISTERED_INSTITUTES_FILTERS,
  REGISTERED_INSTITUTES_PATH,
  REGISTERED_INSTITUTES_SORTS,
  describeRegisteredInstitutesFilters,
  emptyRegisteredInstitutesFilters,
  readRegisteredInstitutesFilters,
  readRegisteredInstitutesPage,
  readRegisteredInstitutesSort,
  registeredInstitutesExportHref,
  registeredInstitutesFilterParams,
  registeredInstitutesFiltersActive,
  registeredInstitutesFiltersActiveCount,
  registeredInstitutesFiltersFrom,
  registeredInstitutesHref,
  registeredInstitutesPageHref,
  registeredInstitutesRpcArgs,
  registeredInstitutesSortHref,
  type RegisteredInstitutesFilters,
} from "@/lib/validation/registered-institutes-filters";

/**
 * The Registered Institutes Report's filter derivation.
 *
 * ⚠ THE FIRST BLOCK IS THE WHOLE POINT OF THE SUITE. Every filter must reach the
 * URL, all three RPCs and the export, and the failure when one does not is
 * SILENT — a filter that narrows the screen and not the download hands a client
 * a file that disagrees with the page it came from. The field table is the only
 * place a filter is declared; these assertions are what make a half-added filter
 * fail here rather than in a client's spreadsheet.
 *
 * ⚠ AND THE SQL HALF IS ASSERTED IN THE MIGRATION, NOT HERE. 0102 §8j walks the
 * three functions' `proargnames` and refuses to apply if any is missing a `param`
 * named below. Between the two there is no way to add a filter to one side only.
 */

const MIGRATION = fileURLToPath(
  new URL(
    "../../supabase/migrations/0102_registered_institutes_report.sql",
    import.meta.url,
  ),
);
const sql = readFileSync(MIGRATION, "utf8");

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

describe("the field table is the one declaration", () => {
  /**
   * ⚠ TWELVE, AND THE NUMBER IS MEANT TO FAIL WHEN A FILTER IS ADDED. The
   * client's section 6 lists fourteen controls: these twelve multi-selects, plus
   * the registration-date RANGE and the Assigned/Unassigned switch, neither of
   * which is a list and both of which are their own named keys. A thirteenth
   * entry here needs a `text[]`/`uuid[]` parameter on all three functions, which
   * is a migration by construction — so this number is what makes adding one a
   * decision somebody writes a sentence about rather than a line nobody reads.
   */
  it("declares exactly the client's twelve multi-select filters", () => {
    expect(REGISTERED_INSTITUTES_FILTERS).toHaveLength(12);
    expect(REGISTERED_INSTITUTES_FILTERS.map((def) => def.key)).toEqual([
      "campus",
      "teamLead",
      "rep",
      "type",
      "status",
      "state",
      "city",
      "area",
      "pincode",
      "board",
      "class11",
      "class12",
    ]);
  });

  it("gives every filter a distinct URL key and a distinct RPC parameter", () => {
    const keys = REGISTERED_INSTITUTES_FILTERS.map((def) => def.key);
    const params = REGISTERED_INSTITUTES_FILTERS.map((def) => def.param);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(params).size).toBe(params.length);
  });

  /**
   * ⚠ A FILTER KEY MUST NOT COLLIDE WITH A NON-FILTER KEY. `assigned`, `from`,
   * `to`, `q`, `sort`, `dir` and `page` all ride in the same query string, and a
   * filter called `sort` would be read as the sort and silently dropped from
   * every RPC call.
   */
  it("does not collide with the report's own URL keys", () => {
    const reserved = new Set([
      "assigned",
      "from",
      "to",
      "q",
      "sort",
      "dir",
      "page",
      CELL_REP_KEY,
      CELL_TYPE_KEY,
      CELL_UNASSIGNED_KEY,
    ]);
    for (const def of REGISTERED_INSTITUTES_FILTERS) {
      expect(reserved.has(def.key)).toBe(false);
    }
  });

  /**
   * ⚠ THE CELL KEYS ARE PREFIXED BECAUSE THE PLAIN ONES ARE TAKEN. `rep` and
   * `type` are FILTERS, which narrow the cards, both tables and all four sheets;
   * `cellRep` and `cellType` say which cell of the Representative-Wise Summary
   * was clicked, which narrows only the institute list. Both travel in the same
   * query string when a drill-down is downloaded, so they cannot share a name.
   */
  it("keeps the drill-down's cell keys apart from the filter keys", () => {
    expect(CELL_REP_KEY).toBe("cellRep");
    expect(CELL_TYPE_KEY).toBe("cellType");
    expect(CELL_UNASSIGNED_KEY).toBe("cellUnassigned");
    // `Set<string>`, not the literal union: the point of the two assertions
    // below is that a `cell`-prefixed key is NOT one of the filter keys, and a
    // narrowly-typed Set makes asking that a type error rather than a test.
    const filterKeys = new Set<string>(
      REGISTERED_INSTITUTES_FILTERS.map((def) => def.key),
    );
    expect(filterKeys.has(CELL_REP_KEY)).toBe(false);
    expect(filterKeys.has(CELL_TYPE_KEY)).toBe(false);
  });

  /**
   * ⚠ EVERY PARAMETER IS ON ALL THREE FUNCTIONS. This is the TypeScript end of
   * migration 0102 §8j's assertion: that block walks `proargnames` in the live
   * database, this one reads the migration's own text, and between them a
   * parameter cannot be added to the builder without being added to the SQL.
   */
  it("names only parameters all three migration functions declare", () => {
    const bodies = [
      sql.slice(
        sql.indexOf("create function public.registered_institutes_summary("),
        sql.indexOf("returns table (\n  total_institutes"),
      ),
      sql.slice(
        sql.indexOf("create function public.registered_institutes_breakdown("),
        sql.indexOf("returns table (\n  /**\n   * The stable identity"),
      ),
      sql.slice(
        sql.indexOf("create function public.registered_institute_rows("),
        sql.indexOf("returns table (\n  /** Not a column"),
      ),
    ];
    for (const body of bodies) {
      expect(body.length).toBeGreaterThan(100);
      for (const def of REGISTERED_INSTITUTES_FILTERS) {
        expect(body).toContain(`${def.param} `);
      }
      for (const extra of ["p_assigned", "p_from", "p_to", "p_q"]) {
        expect(body).toContain(`${extra} `);
      }
    }
  });

  /** The three id-keyed filters, and only those three. */
  it("marks exactly campus, team lead and representative as uuid filters", () => {
    expect(
      REGISTERED_INSTITUTES_FILTERS.filter((def) => def.uuid).map(
        (def) => def.key,
      ),
    ).toEqual(["campus", "teamLead", "rep"]);
  });
});

describe("the sort whitelist matches the SQL's own", () => {
  /**
   * ⚠ ALL THIRTEEN, `name` INCLUDED, AND THAT LAST ONE IS THE BUG THIS BLOCK WAS
   * WRITTEN FOR. The first draft of migration 0102 let `name` fall through to
   * the sort-key CASE's `else null` arm, reasoning that the ORDER BY already
   * ends with `institute_name, id`. It does — but that tail is always
   * ASCENDING, because its job is to make the order total for paging. So the
   * DEFAULT column, the one the report opens on, could not be reversed: a second
   * click changed the URL and the arrow and nothing else. 0102 §8n now asserts
   * the same thing from inside the database.
   */
  it("lists the thirteen keys migration 0102 resolves, including the default", () => {
    expect(REGISTERED_INSTITUTES_SORTS).toHaveLength(13);
    for (const key of REGISTERED_INSTITUTES_SORTS) {
      expect(sql).toContain(`when '${key}'`);
    }
  });

  /**
   * ⚠ THE FOUR DERIVED COLUMNS ARE NOT SORTABLE, AND THAT IS NOT UNFINISHED.
   * Board and Other Board are one `boards` array split in TypeScript, so there
   * is nothing in the database to sort by; the two stream lists sort by their
   * first stream, which groups "Science" with "Science, Commerce" and separates
   * both from "Commerce, Science" — the same set in two places.
   */
  it("offers no sort for the two board halves or the two stream lists", () => {
    for (const key of ["board", "otherBoard", "class11", "class12"]) {
      expect(REGISTERED_INSTITUTES_SORTS).not.toContain(key);
    }
  });

  it("defaults to institute name ascending", () => {
    expect(DEFAULT_SORT).toEqual({ key: "name", dir: "asc" });
    expect(readRegisteredInstitutesSort({})).toEqual(DEFAULT_SORT);
  });

  /**
   * A stale bookmark naming a column that has since been removed should still
   * OPEN the report — the heading it would have sorted by is no longer on screen
   * to explain an error. Migration 0102 §6 falls back the same way.
   */
  it("falls back to the default rather than erroring on an unknown key", () => {
    expect(readRegisteredInstitutesSort({ sort: "nonsense", dir: "desc" })).toEqual(
      { key: "name", dir: "desc" },
    );
    expect(readRegisteredInstitutesSort({ sort: "city", dir: "sideways" })).toEqual(
      { key: "city", dir: "asc" },
    );
  });
});

describe("reading the URL", () => {
  it("starts empty, with every filter key present", () => {
    const empty = emptyRegisteredInstitutesFilters();
    for (const def of REGISTERED_INSTITUTES_FILTERS) {
      expect(empty[def.key as keyof RegisteredInstitutesFilters]).toEqual([]);
    }
    expect(empty.assigned).toBe("");
    expect(empty.from).toBe("");
    expect(empty.to).toBe("");
    expect(empty.q).toBe("");
    expect(registeredInstitutesFiltersActive(empty)).toBe(false);
    expect(registeredInstitutesFiltersActiveCount(empty)).toBe(0);
  });

  it("reads a single value and a repeated one", () => {
    const filters = readRegisteredInstitutesFilters({
      city: "Kolkata",
      state: ["West Bengal", "Bihar"],
    });
    expect(filters.city).toEqual(["Kolkata"]);
    expect(filters.state).toEqual(["West Bengal", "Bihar"]);
  });

  /**
   * ⚠ A MALFORMED UUID IS DROPPED, NOT PASSED THROUGH. Campus, Team Lead and
   * Representative reach `uuid[]` parameters; a comma list or a typo from a
   * hand-edited URL would be 22P02 from PostgREST — an error page — rather than
   * a filter. The nine text filters cannot fail that way and pass through as
   * typed.
   */
  it("drops a value that is not a uuid from the three id-keyed filters", () => {
    const filters = readRegisteredInstitutesFilters({
      campus: [UUID_A, "not-a-uuid", `${UUID_A},${UUID_B}`],
      rep: "11111111-1111-4111-8111",
      // The text filters keep whatever is in the URL.
      pincode: "700001",
    });
    expect(filters.campus).toEqual([UUID_A]);
    expect(filters.rep).toEqual([]);
    expect(filters.pincode).toEqual(["700001"]);
  });

  it("deduplicates a value repeated in the query string", () => {
    const filters = readRegisteredInstitutesFilters({
      campus: [UUID_A, UUID_A],
      city: ["Kolkata", "Kolkata", "Patna"],
    });
    expect(filters.campus).toEqual([UUID_A]);
    expect(filters.city).toEqual(["Kolkata", "Patna"]);
  });

  it("reads the three assignment states and ignores anything else", () => {
    for (const value of ASSIGNMENT_VALUES) {
      expect(readRegisteredInstitutesFilters({ assigned: value }).assigned).toBe(
        value,
      );
    }
    expect(readRegisteredInstitutesFilters({ assigned: "maybe" }).assigned).toBe("");
    expect(readRegisteredInstitutesFilters({}).assigned).toBe("");
    expect(Object.keys(ASSIGNMENT_LABELS)).toContain("");
  });

  /**
   * ⚠ THE CALENDAR IS CHECKED, NOT ONLY THE SHAPE. `2026-02-31` matches the
   * regex and is not a date; passed to Postgres as a `date` it would be a 22008
   * rather than a filter, and the screen would show an error where it should
   * show a month.
   */
  it("refuses an impossible date and keeps a real one", () => {
    expect(readRegisteredInstitutesFilters({ from: "2026-02-31" }).from).toBe("");
    expect(readRegisteredInstitutesFilters({ from: "2026-13-01" }).from).toBe("");
    expect(readRegisteredInstitutesFilters({ from: "01/02/2026" }).from).toBe("");
    expect(readRegisteredInstitutesFilters({ from: "2026-02-28" }).from).toBe(
      "2026-02-28",
    );
    expect(readRegisteredInstitutesFilters({ to: "2024-02-29" }).to).toBe(
      "2024-02-29",
    );
  });

  it("trims and caps the search term", () => {
    expect(readRegisteredInstitutesFilters({ q: "  Agarwal  " }).q).toBe("Agarwal");
    const long = "x".repeat(MAX_SEARCH_LENGTH + 50);
    expect(readRegisteredInstitutesFilters({ q: long }).q).toHaveLength(
      MAX_SEARCH_LENGTH,
    );
  });

  it("reads a 1-based page and falls back to 1", () => {
    expect(readRegisteredInstitutesPage({ page: "4" })).toBe(4);
    expect(readRegisteredInstitutesPage({ page: "0" })).toBe(1);
    expect(readRegisteredInstitutesPage({ page: "-2" })).toBe(1);
    expect(readRegisteredInstitutesPage({ page: "2.5" })).toBe(1);
    expect(readRegisteredInstitutesPage({ page: "abc" })).toBe(1);
    expect(readRegisteredInstitutesPage({})).toBe(1);
  });

  /**
   * ⚠ ONE READER FOR THE SCREEN AND THE EXPORT ROUTE. The route rebuilds the
   * filters from its own `URLSearchParams` and must arrive at the same object
   * the page did, or a download silently answers a different question.
   */
  it("bridges URLSearchParams to the same object the page reads", () => {
    const params = new URLSearchParams();
    params.append("city", "Kolkata");
    params.append("city", "Patna");
    params.append("campus", UUID_A);
    params.append("assigned", "unassigned");
    params.append("from", "2026-01-01");
    params.append("q", "Agarwal");

    expect(registeredInstitutesFiltersFrom(params)).toEqual(
      readRegisteredInstitutesFilters({
        city: ["Kolkata", "Patna"],
        campus: UUID_A,
        assigned: "unassigned",
        from: "2026-01-01",
        q: "Agarwal",
      }),
    );
  });
});

describe("writing the URL", () => {
  const filters = readRegisteredInstitutesFilters({
    campus: UUID_A,
    city: ["Kolkata", "Patna"],
    assigned: "assigned",
    from: "2026-01-01",
    to: "2026-03-31",
    q: "Agarwal",
  });

  it("round-trips through the href and back", () => {
    const href = registeredInstitutesHref(filters);
    expect(href.startsWith(`${REGISTERED_INSTITUTES_PATH}?`)).toBe(true);
    const back = registeredInstitutesFiltersFrom(
      new URLSearchParams(href.slice(href.indexOf("?") + 1)),
    );
    expect(back).toEqual(filters);
  });

  it("leaves no trace of a cleared filter", () => {
    expect(registeredInstitutesHref(emptyRegisteredInstitutesFilters())).toBe(
      REGISTERED_INSTITUTES_PATH,
    );
    const params = registeredInstitutesFilterParams(
      emptyRegisteredInstitutesFilters(),
    );
    expect(params).toEqual([]);
  });

  /**
   * ⚠ `page` IS DELIBERATELY NOT CARRIED BY A FILTER CHANGE. Applying a filter
   * changes which rows exist, so staying on page 7 of a result that now has two
   * pages would land the reader on an empty table with a pager reading "Page 7
   * of 2".
   */
  it("drops the page when filters change and keeps it when sorting", () => {
    expect(registeredInstitutesHref(filters)).not.toContain("page=");

    const sorted = registeredInstitutesSortHref(
      "city",
      { key: "name", dir: "asc" },
      filters,
      3,
    );
    expect(sorted).toContain("sort=city");
    expect(sorted).toContain("dir=asc");
    expect(sorted).toContain("page=3");
  });

  it("reverses the direction on the column already sorted", () => {
    expect(
      registeredInstitutesSortHref("city", { key: "city", dir: "asc" }, filters, 1),
    ).toContain("dir=desc");
    expect(
      registeredInstitutesSortHref("city", { key: "city", dir: "desc" }, filters, 1),
    ).toContain("dir=asc");
    // A different column always starts ascending.
    expect(
      registeredInstitutesSortHref("state", { key: "city", dir: "desc" }, filters, 1),
    ).toContain("dir=asc");
  });

  it("omits the default sort from a pager link and keeps a chosen one", () => {
    expect(registeredInstitutesPageHref(2, DEFAULT_SORT, filters)).not.toContain(
      "sort=",
    );
    const chosen = registeredInstitutesPageHref(
      2,
      { key: "state", dir: "desc" },
      filters,
    );
    expect(chosen).toContain("sort=state");
    expect(chosen).toContain("dir=desc");
    expect(chosen).toContain("page=2");
  });

  it("points the download at the export path with the same filters", () => {
    const href = registeredInstitutesExportHref(filters, DEFAULT_SORT);
    expect(href.startsWith(`${REGISTERED_INSTITUTES_EXPORT_PATH}?`)).toBe(true);
    const back = registeredInstitutesFiltersFrom(
      new URLSearchParams(href.slice(href.indexOf("?") + 1)),
    );
    expect(back).toEqual(filters);
  });

  it("carries the clicked cell on a drill-down download, and only when set", () => {
    const whole = registeredInstitutesExportHref(filters);
    expect(whole).not.toContain(CELL_REP_KEY);
    expect(whole).not.toContain(CELL_UNASSIGNED_KEY);

    const cell = registeredInstitutesExportHref(filters, undefined, {
      rep: UUID_B,
      unassigned: false,
      type: "school",
    });
    expect(cell).toContain(`${CELL_REP_KEY}=${UUID_B}`);
    expect(cell).toContain(`${CELL_TYPE_KEY}=school`);
    // `false` and absent mean the same thing; the shorter URL is the readable one.
    expect(cell).not.toContain(CELL_UNASSIGNED_KEY);

    const unassigned = registeredInstitutesExportHref(filters, undefined, {
      rep: null,
      unassigned: true,
      type: null,
    });
    expect(unassigned).toContain(`${CELL_UNASSIGNED_KEY}=1`);
    expect(unassigned).not.toContain(CELL_REP_KEY);
  });
});

describe("the RPC arguments", () => {
  it("sends an empty selection as null, never as an empty array", () => {
    const args = registeredInstitutesRpcArgs(
      emptyRegisteredInstitutesFilters(),
    );
    for (const def of REGISTERED_INSTITUTES_FILTERS) {
      expect(args[def.param]).toBeNull();
    }
    expect(args.p_assigned).toBeNull();
    expect(args.p_from).toBeNull();
    expect(args.p_to).toBeNull();
    expect(args.p_q).toBeNull();
  });

  /**
   * ⚠ `x = any('{}')` IS FALSE IN POSTGRES, so an empty array left to mean
   * itself would match NOTHING and blank the report. 0102's bodies test for both
   * — `p_x is null or cardinality(p_x) = 0` — so either would in fact work;
   * sending null is the belt to that braces.
   */
  it("is matched by a SQL body that treats null and an empty array alike", () => {
    for (const def of REGISTERED_INSTITUTES_FILTERS) {
      expect(sql).toContain(`${def.param} is null or cardinality(${def.param}) = 0`);
    }
  });

  it("maps every chosen value onto its own parameter", () => {
    const args = registeredInstitutesRpcArgs(
      readRegisteredInstitutesFilters({
        campus: UUID_A,
        teamLead: UUID_B,
        rep: UUID_A,
        type: "school",
        status: "Session done",
        state: "West Bengal",
        city: "Kolkata",
        area: "Salt Lake",
        pincode: "700091",
        board: "CBSE",
        class11: "science",
        class12: "commerce",
        assigned: "unassigned",
        from: "2026-01-01",
        to: "2026-03-31",
        q: " Agarwal ",
      }),
    );
    expect(args).toEqual({
      p_campuses: [UUID_A],
      p_team_leads: [UUID_B],
      p_reps: [UUID_A],
      p_types: ["school"],
      p_statuses: ["Session done"],
      p_states: ["West Bengal"],
      p_cities: ["Kolkata"],
      p_areas: ["Salt Lake"],
      p_pincodes: ["700091"],
      p_boards: ["CBSE"],
      p_class11: ["science"],
      p_class12: ["commerce"],
      p_assigned: "unassigned",
      p_from: "2026-01-01",
      p_to: "2026-03-31",
      p_q: "Agarwal",
    });
  });

  /**
   * ⚠ THERE IS NO IMPOSSIBLE-VALUE SENTINEL HERE, AND THAT IS NOT AN OMISSION.
   * `leads-report-filters.ts` needs `NO_SOURCE_SENTINEL` because a rep filter
   * there has to be resolved into a SOURCE list, which can come out empty and
   * must then mean "nothing matches" rather than "no filter". Representative is
   * a real column on `institutes`, so an empty selection here honestly means no
   * representative was chosen.
   */
  it("needs no sentinel, because the representative is a real column", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../src/lib/validation/registered-institutes-filters.ts",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const body = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(body).not.toContain("SENTINEL");
    expect(sql).toContain("i.registered_by = any(p_reps)");
  });
});

describe("describing the filters", () => {
  /**
   * ⚠ THE NAMES, NOT THE IDS. A printed line that says `campus "a8c215fd-…"`
   * tells a reader nothing, and this sentence is the only thing in a downloaded
   * file saying it is not the whole registry.
   */
  it("names a uuid filter from the label lookup", () => {
    const filters = readRegisteredInstitutesFilters({ campus: UUID_A });
    expect(
      describeRegisteredInstitutesFilters(filters, {
        campus: { [UUID_A]: "Kolkata Campus" },
      }),
    ).toEqual(['campus “Kolkata Campus”']);
  });

  it("falls back to “selected” for a uuid it cannot name, not to the id", () => {
    const filters = readRegisteredInstitutesFilters({ rep: UUID_A });
    const described = describeRegisteredInstitutesFilters(filters);
    expect(described).toEqual(['representative “selected”']);
    expect(described.join(" ")).not.toContain(UUID_A);
  });

  it("prints a text filter's own value", () => {
    const filters = readRegisteredInstitutesFilters({
      city: ["Kolkata", "Patna"],
    });
    expect(describeRegisteredInstitutesFilters(filters)).toEqual([
      'city “Kolkata, Patna”',
    ]);
  });

  it("describes the range, the assignment switch and the search", () => {
    expect(
      describeRegisteredInstitutesFilters(
        readRegisteredInstitutesFilters({ from: "2026-01-01", to: "2026-03-31" }),
      ),
    ).toEqual(['registered “2026-01-01 to 2026-03-31”']);
    expect(
      describeRegisteredInstitutesFilters(
        readRegisteredInstitutesFilters({ from: "2026-01-01" }),
      ),
    ).toEqual(['registered “from 2026-01-01”']);
    expect(
      describeRegisteredInstitutesFilters(
        readRegisteredInstitutesFilters({ to: "2026-03-31" }),
      ),
    ).toEqual(['registered “to 2026-03-31”']);
    expect(
      describeRegisteredInstitutesFilters(
        readRegisteredInstitutesFilters({ assigned: "unassigned", q: "Agarwal" }),
      ),
    ).toEqual(["unassigned only", 'search “Agarwal”']);
  });

  it("counts the date range once however many bounds are set", () => {
    expect(
      registeredInstitutesFiltersActiveCount(
        readRegisteredInstitutesFilters({ from: "2026-01-01", to: "2026-03-31" }),
      ),
    ).toBe(1);
    expect(
      registeredInstitutesFiltersActiveCount(
        readRegisteredInstitutesFilters({ from: "2026-01-01" }),
      ),
    ).toBe(1);
  });
});
