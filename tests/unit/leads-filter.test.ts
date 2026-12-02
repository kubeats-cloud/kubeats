import { describe, expect, it } from "vitest";
import {
  filterLeads,
  leadFilterParams,
  leadProgramOptions,
  leadSourceOptions,
  type LeadFilters,
  type MyLead,
} from "@/lib/leads";

/**
 * The rep's leads filters, which are pure and shared.
 *
 * ⚠ THE WHOLE POINT OF TESTING THESE HERE IS THAT TWO SCREENS APPLY THEM.
 * `/leads` filters and pages; `/leads/print` filters and does not, and the
 * printout is only "the rows the rep was looking at" because it runs the SAME
 * `filterLeads()` over the same set. So these are not tests of a list helper —
 * they are the tests of the promise "filter, then download", and the composing
 * case below is the one that would break it quietly: two filters where only one
 * is applied gives a longer PDF than the screen, with nothing to say so.
 *
 * WHAT IS NOT TESTED HERE, deliberately: that a rep sees only their own rows,
 * and that a masked row arrives with its mobile and email already null. Both
 * live in `my_leads()` (migration 0078) in SQL, are proven with real sessions
 * in tests/integration/leads.test.ts, and could only be re-stated by a fixture
 * here — `leads.ts` has no masking code in it and must never grow any.
 */

const lead = (over: Partial<MyLead> & Pick<MyLead, "id">): MyLead => ({
  sourceName: "Google Ads",
  name: "Asha Rao",
  email: "asha@example.com",
  mobile: "9876543210",
  state: "Gujarat",
  city: "Surat",
  paymentStatus: "Approved",
  admissionStatus: null,
  programs: "B.Tech",
  masked: false,
  uploadedAt: "2026-12-01T06:00:00Z",
  ...over,
});

const filters = (over: Partial<LeadFilters> = {}): LeadFilters => ({
  q: "",
  source: "",
  program: "",
  ...over,
});

const ids = (leads: readonly MyLead[]) => leads.map((row) => row.id);

/* ------------------------------------------------------------------ */
/* The picker options                                                  */
/* ------------------------------------------------------------------ */

describe("leadProgramOptions", () => {
  it("offers each program once, sorted", () => {
    expect(
      leadProgramOptions([
        lead({ id: "1", programs: "MBA" }),
        lead({ id: "2", programs: "B.Tech" }),
        lead({ id: "3", programs: "MBA" }),
        lead({ id: "4", programs: "B.Sc" }),
      ]),
    ).toEqual(["B.Sc", "B.Tech", "MBA"]);
  });

  /*
   * ⚠ THE CASE THE CLIENT'S OWN FILES ARE IN. Every export so far has the
   * Programs column empty from top to bottom, so this is the normal state of
   * the picker rather than an edge case — and it must come back as NO options,
   * not as one blank option. A blank entry in the dropdown would be a filter
   * that reads as broken, and would also collide with the "" sentinel
   * `filterLeads()` uses to mean "all".
   */
  it("contributes no option for a blank program", () => {
    expect(
      leadProgramOptions([
        lead({ id: "1", programs: null }),
        lead({ id: "2", programs: "" }),
        lead({ id: "3", programs: "   " }),
      ]),
    ).toEqual([]);
  });

  it("still offers the named programs when some rows have none", () => {
    expect(
      leadProgramOptions([
        lead({ id: "1", programs: null }),
        lead({ id: "2", programs: "MBA" }),
        lead({ id: "3", programs: "" }),
      ]),
    ).toEqual(["MBA"]);
  });

  it("offers nothing at all for an empty set", () => {
    expect(leadProgramOptions([])).toEqual([]);
  });
});

/* The source picker's derivation moved into `leads.ts` beside the program one
   in Pass 3; it has to keep behaving exactly as the inline version did. */
describe("leadSourceOptions", () => {
  it("offers each source this rep has once, sorted", () => {
    expect(
      leadSourceOptions([
        lead({ id: "1", sourceName: "Website" }),
        lead({ id: "2", sourceName: "Google Ads" }),
        lead({ id: "3", sourceName: "Website" }),
      ]),
    ).toEqual(["Google Ads", "Website"]);
  });
});

/* ------------------------------------------------------------------ */
/* filterLeads                                                         */
/* ------------------------------------------------------------------ */

describe("filterLeads, by program", () => {
  const set = [
    lead({ id: "mba", programs: "MBA" }),
    lead({ id: "btech", programs: "B.Tech" }),
    lead({ id: "blank-null", programs: null }),
    lead({ id: "blank-empty", programs: "" }),
  ];

  it("keeps only the chosen program", () => {
    expect(ids(filterLeads(set, filters({ program: "MBA" })))).toEqual(["mba"]);
  });

  /* A specific program is a claim about the row's program, so a row that has
     none does not satisfy it. Both spellings of blank behave the same. */
  it("excludes a blank-program lead from a specific program", () => {
    const kept = ids(filterLeads(set, filters({ program: "B.Tech" })));
    expect(kept).toEqual(["btech"]);
    expect(kept).not.toContain("blank-null");
    expect(kept).not.toContain("blank-empty");
  });

  /* "All programs" is the ABSENT parameter — the empty string — because the
     `__all__` the Radix Select needs never reaches a URL. Everything comes
     back, blanks included. */
  it("includes a blank-program lead under all programs", () => {
    expect(ids(filterLeads(set, filters()))).toEqual([
      "mba",
      "btech",
      "blank-null",
      "blank-empty",
    ]);
  });

  it("finds nothing for a program no row carries", () => {
    expect(filterLeads(set, filters({ program: "B.Pharm" }))).toEqual([]);
  });
});

describe("filterLeads, composing", () => {
  const set = [
    lead({ id: "a", sourceName: "Google Ads", programs: "MBA", name: "Asha Rao" }),
    lead({ id: "b", sourceName: "Google Ads", programs: "B.Tech", name: "Asha Verma" }),
    lead({ id: "c", sourceName: "Website", programs: "MBA", name: "Asha Iyer" }),
    lead({ id: "d", sourceName: "Google Ads", programs: "MBA", name: "Binod Kumar" }),
  ];

  /*
   * ⚠ ALL THREE AT ONCE, WHICH IS THE REGRESSION WORTH OWNING. Each filter is
   * its own `return false`, so adding one must narrow the set rather than
   * replace the others — and the failure mode of getting that wrong is a PDF
   * with more rows in it than the screen it was launched from.
   */
  it("applies source and program and search together", () => {
    expect(
      ids(
        filterLeads(set, filters({ source: "Google Ads", program: "MBA", q: "asha" })),
      ),
    ).toEqual(["a"]);
  });

  it("leaves source alone when only the program is set", () => {
    expect(ids(filterLeads(set, filters({ program: "MBA" })))).toEqual(["a", "c", "d"]);
  });

  it("leaves the program alone when only the source is set", () => {
    expect(ids(filterLeads(set, filters({ source: "Google Ads" })))).toEqual([
      "a",
      "b",
      "d",
    ]);
  });

  /* Search stays what it was: the name alone, case-insensitive, trimmed. */
  it("keeps the search on the name alone", () => {
    expect(ids(filterLeads(set, filters({ q: "  KUMAR " })))).toEqual(["d"]);
    expect(filterLeads(set, filters({ q: "Surat" }))).toEqual([]);
  });

  it("returns everything when nothing is filtered", () => {
    expect(ids(filterLeads(set, filters()))).toEqual(["a", "b", "c", "d"]);
  });
});

/* ------------------------------------------------------------------ */
/* leadFilterParams                                                    */
/* ------------------------------------------------------------------ */

describe("leadFilterParams", () => {
  /* ⚠ This is the only thing that carries a filter into the printout and the
     pager, so a filter missing from here narrows the screen and widens the
     download. */
  it("carries the program alongside the others", () => {
    expect(
      leadFilterParams(filters({ q: " asha ", source: "Website", program: "MBA" })),
    ).toEqual({ q: "asha", source: "Website", program: "MBA" });
  });

  it("leaves an unset program out rather than writing program=", () => {
    expect(leadFilterParams(filters({ source: "Website" }))).toEqual({
      source: "Website",
    });
    expect(leadFilterParams(filters())).toEqual({});
  });

  it("is what the Download PDF link's query string is built from", () => {
    const query = new URLSearchParams(
      leadFilterParams(filters({ source: "Google Ads", program: "B.Tech" })),
    ).toString();
    expect(query).toBe("source=Google+Ads&program=B.Tech");
  });
});
