import { describe, expect, it } from "vitest";
import {
  LEAD_FILTER_FIELDS,
  LEAD_RANGE_FIELD,
  LEAD_SCALAR_FILTER_KEYS,
  LEAD_SEARCH_FIELDS,
  LEAD_SOURCE_FILTER_KEY,
  describeLeadFilters,
  emptyLeadFilters,
  filterLeads,
  leadAllSourcesParams,
  leadFieldOptions,
  leadFilterOptions,
  leadFilterParams,
  leadFiltersActive,
  leadFiltersActiveCount,
  leadProgramOptions,
  leadRangeActive,
  leadSourceOptions,
  leadUnreadableDateCount,
  leadViewParams,
  parseLeadRangeDate,
  readLeadFilters,
  type LeadFilterKey,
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
 * ⚠ AND SINCE PASS 1 OF THE ADVANCED FILTERS, THE STRUCTURAL GUARD MATTERS MORE
 * THAN ANY SINGLE CASE. There are twelve categorical filters now, every one
 * multi-select, and the old failure — a filter added to `LeadFilters` and
 * forgotten in `leadFilterParams()`, which narrows the screen and silently
 * widens the download — stopped being a rule anybody could be expected to
 * remember. `LEAD_FILTER_FIELDS` is the one list and everything derives from
 * it; the `derivation` block at the foot of this file is what proves that is
 * still true, and it is the test to read first if a thirteenth filter is ever
 * added.
 *
 * WHAT IS NOT TESTED HERE, deliberately: that a rep sees only their own rows,
 * and that a masked row arrives with its mobile and email already null. Both
 * live in `my_leads()` (migration 0078) in SQL, are proven with real sessions
 * in tests/integration/leads.test.ts, and could only be re-stated by a fixture
 * here — `leads.ts` has no masking code in it and must never grow any. What IS
 * tested here is the half that is this layer's: that a row whose contact fields
 * ALREADY arrived null cannot have them turned into a filter option or matched
 * by the search. See the `masking` block.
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
  /*
   * 0081's eight Format columns, populated rather than null.
   *
   * ⚠ POPULATED BECAUSE SEVEN OF THEM NOW HAVE FILTERS. When 0081 landed it
   * added eight columns and NO filter, and this fixture existed to prove the
   * eight rode along untouched — not searched, not narrowing, not dropped.
   * Pass 1 of the advanced filters gives every categorical one its own
   * multi-select, so the fixture's job has changed rather than ended: it is
   * what lets the per-field cases below pick a real value, and
   * `carries every column through untouched` still guards the one thing that
   * did not change — that `filterLeads()` returns the ORIGINAL rows rather
   * than rebuilding them, which would render eighteen columns of em dashes for
   * data that was there.
   *
   * `registrationDate` is the one Format column with no filter: it is a date in
   * somebody else's locale's spelling, so its distinct values are nearly one
   * per row and a dropdown of four hundred dates answers no question.
   */
  registrationDate: "28/11/2026",
  verificationStatus: "Verified",
  formInitiated: "Yes",
  applicationId: "APP-1001",
  counsellorStatus: "Contacted",
  counsellorName: "Priya Nair",
  examGiven: "Yes",
  interviewGiven: "No",
  masked: false,
  uploadedAt: "2026-12-01T06:00:00Z",
  ...over,
});

/** The zero state, plus whatever this case is about. */
const filters = (over: Partial<LeadFilters> = {}): LeadFilters => ({
  ...emptyLeadFilters(),
  ...over,
});

const ids = (leads: readonly MyLead[]) => leads.map((row) => row.id);

/* ------------------------------------------------------------------ */
/* The zero state                                                      */
/* ------------------------------------------------------------------ */

describe("emptyLeadFilters", () => {
  it("gives every filter an empty array and no search", () => {
    const empty = emptyLeadFilters();
    expect(empty.q).toBe("");
    for (const def of LEAD_FILTER_FIELDS) {
      expect(empty[def.key]).toEqual([]);
    }
  });

  /* "Nothing selected" has to mean "everything", not "nothing". An empty array
     read as "match none of these values" would turn a clean /leads into an
     empty table, which is the one way the sentinel could invert. */
  it("filters nothing out", () => {
    const set = [lead({ id: "a" }), lead({ id: "b", city: null })];
    expect(ids(filterLeads(set, emptyLeadFilters()))).toEqual(["a", "b"]);
  });

  it("is not active and counts nothing", () => {
    expect(leadFiltersActive(emptyLeadFilters())).toBe(false);
    expect(leadFiltersActiveCount(emptyLeadFilters())).toBe(0);
  });
});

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
      ]),
    ).toEqual(["B.Tech", "MBA"]);
  });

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
        lead({ id: "1", programs: "MBA" }),
        lead({ id: "2", programs: null }),
      ]),
    ).toEqual(["MBA"]);
  });

  it("offers nothing at all for an empty set", () => {
    expect(leadProgramOptions([])).toEqual([]);
  });
});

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

/**
 * ⚠ AN EMPTY OPTION LIST IS HOW A FIELD EARNS NO CONTROL, which is the dynamic
 * half of this pass and the behaviour the panel is built on. Every export the
 * client has sent so far carries none of the eight Format headings, so those
 * fields come back `[]` and `leads-filters.tsx` renders no dropdown for them —
 * rather than the twelve dead controls a static panel would show.
 */
describe("leadFilterOptions", () => {
  const set = [
    lead({ id: "a", city: "Surat", examGiven: "Yes", counsellorName: null }),
    lead({ id: "b", city: "Rajkot", examGiven: "No", counsellorName: null }),
    lead({ id: "c", city: "Surat", examGiven: "Yes", counsellorName: "" }),
  ];

  it("answers for every field in the table and for no others", () => {
    const options = leadFilterOptions(set);
    expect(Object.keys(options).sort()).toEqual(
      LEAD_FILTER_FIELDS.map((def) => def.key).sort(),
    );
  });

  it("reads each field's own column", () => {
    const options = leadFilterOptions(set);
    expect(options.city).toEqual(["Rajkot", "Surat"]);
    expect(options.examGiven).toEqual(["No", "Yes"]);
    expect(options.source).toEqual(["Google Ads"]);
  });

  /* The field has no data in this rep's rows, so there is nothing a reader
     could pick and the panel renders no control. */
  it("gives an empty list for a column that is blank throughout", () => {
    expect(leadFilterOptions(set).counsellorName).toEqual([]);
    expect(leadFilterOptions(set).admission).toEqual([]);
  });

  it("agrees with leadFieldOptions, field by field", () => {
    const options = leadFilterOptions(set);
    for (const def of LEAD_FILTER_FIELDS) {
      expect(leadFieldOptions(set, def.key)).toEqual(options[def.key]);
    }
  });
});

/* ------------------------------------------------------------------ */
/* filterLeads: one field                                              */
/* ------------------------------------------------------------------ */

describe("filterLeads, one field", () => {
  const set = [
    lead({ id: "mba", programs: "MBA" }),
    lead({ id: "btech", programs: "B.Tech" }),
    lead({ id: "bpharm", programs: "B.Pharm" }),
    lead({ id: "blank-null", programs: null }),
    lead({ id: "blank-empty", programs: "" }),
  ];

  it("keeps only the chosen program", () => {
    expect(ids(filterLeads(set, filters({ program: ["MBA"] })))).toEqual(["mba"]);
  });

  /*
   * ⚠ OR WITHIN A FIELD, WHICH IS THE WHOLE POINT OF THE MULTI-SELECT. Two
   * programmes ticked means "on either of these", so the set gets WIDER as
   * values are added. Getting this wrong as an AND gives an empty list for
   * every selection of two or more — which looks like a broken filter rather
   * than like the wrong operator.
   */
  it("ORs the values within a field", () => {
    expect(ids(filterLeads(set, filters({ program: ["MBA", "B.Tech"] })))).toEqual([
      "mba",
      "btech",
    ]);
    expect(
      ids(filterLeads(set, filters({ program: ["MBA", "B.Tech", "B.Pharm"] }))),
    ).toEqual(["mba", "btech", "bpharm"]);
  });

  /* The order values were ticked in must not change the result — the URL
     carries them in the option list's order, not the click order. */
  it("does not care what order the values are in", () => {
    expect(ids(filterLeads(set, filters({ program: ["B.Tech", "MBA"] })))).toEqual([
      "mba",
      "btech",
    ]);
  });

  /* A specific selection is a claim about the row's value, so a row that has
     none does not satisfy it. Both spellings of blank behave the same. */
  it("excludes a blank-program lead from a specific selection", () => {
    const kept = ids(filterLeads(set, filters({ program: ["B.Tech"] })));
    expect(kept).toEqual(["btech"]);
    expect(kept).not.toContain("blank-null");
    expect(kept).not.toContain("blank-empty");
  });

  /* "All programs" is now the EMPTY ARRAY rather than an empty string, and the
     `__all__` sentinel the Radix Selects needed is gone with them. Everything
     comes back, blanks included. */
  it("includes a blank-program lead when nothing is selected", () => {
    expect(ids(filterLeads(set, filters({ program: [] })))).toEqual([
      "mba",
      "btech",
      "bpharm",
      "blank-null",
      "blank-empty",
    ]);
  });

  it("finds nothing for a program no row carries", () => {
    expect(filterLeads(set, filters({ program: ["BBA"] }))).toEqual([]);
  });

  /* A hand-edited `?program=` in a URL. `readLeadFilters()` drops it, but
     `filterLeads()` must not match every blank row if one gets through. */
  it("matches nothing for a blank value, rather than every blank row", () => {
    expect(filterLeads(set, filters({ program: [""] }))).toEqual([]);
  });
});

/**
 * Every one of the twelve, driven off the table rather than written out.
 *
 * ⚠ THIS IS THE CASE THAT WOULD CATCH A FIELD WIRED TO THE WRONG COLUMN. The
 * table maps `key` → `field`, and four of the twelve deliberately differ
 * (`payment` → `paymentStatus`, `admission` → `admissionStatus`,
 * `verification` → `verificationStatus`, `source` → `sourceName`). A typo
 * there compiles and produces a filter that narrows by somebody else's column
 * — Admission filtering by payment status, say — which no single-field case
 * would notice.
 */
describe("filterLeads, every field in the table", () => {
  /*
   * The value under test is written onto the row rather than read off the
   * fixture's default, deliberately: `admissionStatus` is null in the fixture
   * (and `leadFilterOptions` has a case that depends on it being so), and a
   * loop that skipped a field whose default happened to be blank would quietly
   * stop testing it. A value no other column carries is what makes "read the
   * wrong column" fail rather than pass by coincidence.
   */
  const CHOSEN = "Chosen value";

  it("narrows by each field's own column", () => {
    for (const def of LEAD_FILTER_FIELDS) {
      const match = lead({ id: "match", [def.field]: CHOSEN });
      const other = lead({ id: "other", [def.field]: "Something else" });
      const kept = ids(
        filterLeads([match, other], filters({ [def.key]: [CHOSEN] })),
      );
      expect(kept, `filtering by ${def.key} read the wrong column`).toEqual([
        "match",
      ]);
    }
  });

  it("excludes a row whose value for that field is blank", () => {
    for (const def of LEAD_FILTER_FIELDS) {
      const match = lead({ id: "match", [def.field]: CHOSEN });
      const blank = lead({ id: "blank", [def.field]: null });
      expect(
        ids(filterLeads([match, blank], filters({ [def.key]: [CHOSEN] }))),
        `filtering by ${def.key} kept a blank row`,
      ).toEqual(["match"]);
    }
  });
});

/* ------------------------------------------------------------------ */
/* filterLeads: composing                                              */
/* ------------------------------------------------------------------ */

describe("filterLeads, composing", () => {
  const set = [
    lead({
      id: "a",
      sourceName: "Google Ads",
      programs: "MBA",
      name: "Asha Rao",
      city: "Surat",
    }),
    lead({
      id: "b",
      sourceName: "Google Ads",
      programs: "B.Tech",
      name: "Asha Verma",
      city: "Rajkot",
    }),
    lead({
      id: "c",
      sourceName: "Website",
      programs: "MBA",
      name: "Asha Iyer",
      city: "Surat",
    }),
    lead({
      id: "d",
      sourceName: "Google Ads",
      programs: "MBA",
      name: "Binod Kumar",
      city: "Vadodara",
    }),
  ];

  /*
   * ⚠ ALL OF THEM AT ONCE, WHICH IS THE REGRESSION WORTH OWNING. Each field is
   * its own `return false`, so adding one must narrow the set rather than
   * replace the others — and the failure mode of getting that wrong is a PDF
   * with more rows in it than the screen it was launched from.
   */
  it("applies source and program and city and search together", () => {
    expect(
      ids(
        filterLeads(
          set,
          filters({
            source: ["Google Ads"],
            program: ["MBA"],
            city: ["Surat"],
            q: "asha",
          }),
        ),
      ),
    ).toEqual(["a"]);
  });

  /*
   * ⚠ AND IT IS AND ACROSS FIELDS, NEVER OR. ORing across fields would make
   * every extra tick WIDEN the list, so a rep narrowing by city and then by
   * programme would watch the count go up — the single most confusing thing a
   * filter panel can do. Asserted against a row that satisfies each field
   * SEPARATELY but not both at once.
   */
  it("ANDs across fields, so a row matching only one is excluded", () => {
    // "b" is a Google Ads row and a Rajkot row, but not an MBA row.
    expect(
      ids(filterLeads(set, filters({ program: ["MBA"], city: ["Rajkot"] }))),
    ).toEqual([]);
    expect(ids(filterLeads(set, filters({ program: ["MBA"] })))).toContain("a");
    expect(ids(filterLeads(set, filters({ city: ["Rajkot"] })))).toEqual(["b"]);
  });

  /* Multi-select on two fields at once: OR inside each, AND between them. */
  it("ORs inside each field while ANDing between them", () => {
    expect(
      ids(
        filterLeads(
          set,
          filters({ program: ["MBA", "B.Tech"], city: ["Surat", "Rajkot"] }),
        ),
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("leaves source alone when only the program is set", () => {
    expect(ids(filterLeads(set, filters({ program: ["MBA"] })))).toEqual([
      "a",
      "c",
      "d",
    ]);
  });

  it("leaves the program alone when only the source is set", () => {
    expect(ids(filterLeads(set, filters({ source: ["Google Ads"] })))).toEqual([
      "a",
      "b",
      "d",
    ]);
  });

  it("returns everything when nothing is filtered", () => {
    expect(ids(filterLeads(set, filters()))).toEqual(["a", "b", "c", "d"]);
  });
});

/* ------------------------------------------------------------------ */
/* The search box                                                      */
/* ------------------------------------------------------------------ */

/**
 * ⚠ TWO FIELDS, NOT ONE AND NOT TWELVE, AND THE WIDENING IS DELIBERATE.
 *
 * The box used to say "Search by name" and match the name alone, with a note on
 * why widening it would make the two pickers beside it redundant. That argument
 * held with two pickers and is now the other way round: every categorical
 * column has its own multi-select, so the only things a rep CANNOT pick from a
 * list are the values that are unique per lead. There are exactly two of those
 * on the row they may see, and an application id is the number a counsellor
 * reads down the phone.
 *
 * It stops at two. A query for "Yes" must not return every lead whose exam was
 * given — that is the Verification dropdown's job, and `does not match a
 * categorical column` below is what holds the line.
 */
/* ------------------------------------------------------------------ */
/* The registration-date range                                         */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE ONE FILTER THAT IS AN ORDER COMPARISON RATHER THAN A MEMBERSHIP TEST,
 * over the one column that deliberately has no categorical filter and no sort
 * header. `LEAD_COLUMNS` refuses Registration Date a sort because the values
 * are TEXT in whatever spelling Meritto's report author's locale produced, and
 * sorting those as strings orders them by day of month. Filtering is a
 * different question with a correct answer: parse day-first, compare as
 * `YYYY-MM-DD`, and be explicit about what happens to a cell that will not
 * parse.
 *
 * ⚠ AND THAT LAST PART IS WHERE THE QUIET FAILURE LIVES. A range that INCLUDED
 * the rows it could not read would put leads on a sheet headed "1-30 November"
 * that are not in November and may not be from this year — and the rep has no
 * way to tell from the paper. A range that silently guessed MONTH-first would
 * be worse: `03/04/2026` is a real date under both readings, five weeks apart,
 * so a third of a month would move in or out of the list with nothing to show
 * it had.
 */
describe("parseLeadRangeDate", () => {
  it("reads a day-first date", () => {
    expect(parseLeadRangeDate("28/11/2026")).toBe("2026-11-28");
    // Single digits, as a spreadsheet routinely writes them.
    expect(parseLeadRangeDate("3/4/2026")).toBe("2026-04-03");
    // Surrounding whitespace is the sheet's, not a value.
    expect(parseLeadRangeDate("  28/11/2026 ")).toBe("2026-11-28");
  });

  /* ⚠ DAY-FIRST, PINNED. This is the case that fails if anybody "helpfully"
     teaches it to try month-first as a fallback: 03/04/2026 is the 3rd of
     April, never the 4th of March. The second line is the proof it is not
     guessing per value — 13 cannot be a month, so a parser that fell back
     would have to treat the two differently. */
  it("never reads a date month-first", () => {
    expect(parseLeadRangeDate("03/04/2026")).toBe("2026-04-03");
    expect(parseLeadRangeDate("13/04/2026")).toBe("2026-04-13");
  });

  it("is unparseable when the cell is blank or absent", () => {
    for (const value of [null, "", "   "]) {
      expect(parseLeadRangeDate(value)).toBeNull();
    }
  });

  /* ⚠ NOTHING GOES NEAR `new Date(value)`. That constructor reads "03/04/2026"
     as March 4th from the host's own ICU, calls "28/11/2026" Invalid Date, and
     resolves a bare date against the runtime's zone — the nightly hydration
     outage `dates.ts` documents. So every one of these is a null rather than a
     date in some other order. */
  it("is unparseable for any other spelling", () => {
    for (const value of [
      "2026-11-28",
      "28-11-2026",
      "28/11/26",
      "Nov 28 2026",
      "28/11/2026 10:30",
      "//",
    ]) {
      expect(parseLeadRangeDate(value), value).toBeNull();
    }
  });

  /* Calendar-validated, so a nonsense day is unparseable rather than rolling
     forward into the next month — which is what `new Date()` would have done
     with 31/02 and is a date nobody wrote down. */
  it("is unparseable for a day that does not exist", () => {
    expect(parseLeadRangeDate("31/02/2026")).toBeNull();
    expect(parseLeadRangeDate("00/11/2026")).toBeNull();
    expect(parseLeadRangeDate("28/13/2026")).toBeNull();
    expect(parseLeadRangeDate("32/01/2026")).toBeNull();
    // And a real leap day still parses.
    expect(parseLeadRangeDate("29/02/2024")).toBe("2024-02-29");
    expect(parseLeadRangeDate("29/02/2026")).toBeNull();
  });
});

describe("filterLeads, the registration-date range", () => {
  /** Three leads spread over two months, plus the two rows the rule is about. */
  const set = [
    lead({ id: "early", registrationDate: "01/11/2026" }),
    lead({ id: "mid", registrationDate: "15/11/2026" }),
    lead({ id: "late", registrationDate: "01/12/2026" }),
    lead({ id: "blank", registrationDate: null }),
    lead({ id: "junk", registrationDate: "sometime last year" }),
  ];

  /* ⚠ BOTH ENDS INCLUSIVE. A rep asking for the 1st to the 30th means the 1st
     and the 30th, and a half-open range would drop a whole day off one end of
     every query with nothing on screen to say which. */
  it("keeps the rows inside an inclusive from..to and drops the rest", () => {
    expect(
      ids(filterLeads(set, filters({ from: "2026-11-01", to: "2026-11-30" }))),
    ).toEqual(["early", "mid"]);
    // The boundary itself, both ends, on one day.
    expect(
      ids(filterLeads(set, filters({ from: "2026-11-01", to: "2026-11-01" }))),
    ).toEqual(["early"]);
    expect(
      ids(filterLeads(set, filters({ from: "2026-12-01", to: "2026-12-01" }))),
    ).toEqual(["late"]);
  });

  it("takes one end on its own as an open-ended range", () => {
    expect(ids(filterLeads(set, filters({ from: "2026-11-15" })))).toEqual([
      "mid",
      "late",
    ]);
    expect(ids(filterLeads(set, filters({ to: "2026-11-14" })))).toEqual(["early"]);
  });

  /*
   * ⚠ THE RULE THIS BLOCK EXISTS FOR, AND IT MIRRORS `present()` EXACTLY: a
   * blank or unparseable date is EXCLUDED while the range is active and
   * INCLUDED when it is not. A row that cannot be shown to be inside the range
   * must not be printed on a sheet headed with that range; a column nobody is
   * asking about must not cost a rep rows.
   */
  it("excludes a blank or unparseable date while the range is active", () => {
    const inside = ids(
      filterLeads(set, filters({ from: "2020-01-01", to: "2030-01-01" })),
    );
    expect(inside).toEqual(["early", "mid", "late"]);
    expect(inside).not.toContain("blank");
    expect(inside).not.toContain("junk");
    // One end alone is still "active", so the same exclusion applies.
    expect(ids(filterLeads(set, filters({ from: "2020-01-01" })))).not.toContain(
      "blank",
    );
    expect(ids(filterLeads(set, filters({ to: "2030-01-01" })))).not.toContain(
      "junk",
    );
  });

  it("includes every row when no range is set", () => {
    expect(ids(filterLeads(set, filters()))).toEqual([
      "early",
      "mid",
      "late",
      "blank",
      "junk",
    ]);
    // A blank string is "no bound", not a bound of the epoch.
    expect(ids(filterLeads(set, filters({ from: "", to: "" })))).toHaveLength(5);
  });

  /*
   * ⚠ AN UNUSABLE BOUND IS NO BOUND. These arrive from an address bar, and a
   * bookmark is allowed to be stale — so a value that is not `YYYY-MM-DD` is
   * discarded rather than filtering every row away or throwing. The third one
   * is the trap: it is the format the COLUMN uses, which is exactly what
   * somebody hand-editing the URL would try.
   */
  it("ignores a bound that is not a date", () => {
    for (const bogus of ["last tuesday", "2026-13-01x", "01/11/2026", "2026-11"]) {
      expect(ids(filterLeads(set, filters({ from: bogus }))), bogus).toHaveLength(5);
    }
  });

  /* An inverted range honestly finds nothing rather than quietly swapping the
     ends and showing a selection nobody asked for. */
  it("finds nothing when the ends are the wrong way round", () => {
    expect(
      ids(filterLeads(set, filters({ from: "2026-12-01", to: "2026-11-01" }))),
    ).toEqual([]);
  });

  /*
   * ⚠ AND IT COMPOSES WITH THE CATEGORICAL FILTERS AS ITS OWN INDEPENDENT
   * `return false`, which is the regression this whole file owns: a range that
   * replaced the other filters rather than narrowing alongside them would make
   * the PDF longer than the screen.
   */
  it("narrows alongside a categorical filter rather than replacing it", () => {
    const mixed = [
      lead({ id: "a", city: "Surat", registrationDate: "05/11/2026" }),
      lead({ id: "b", city: "Rajkot", registrationDate: "05/11/2026" }),
      lead({ id: "c", city: "Surat", registrationDate: "05/12/2026" }),
    ];
    expect(
      ids(
        filterLeads(
          mixed,
          filters({ city: ["Surat"], from: "2026-11-01", to: "2026-11-30" }),
        ),
      ),
    ).toEqual(["a"]);
  });

  it("narrows alongside the search box too", () => {
    const mixed = [
      lead({ id: "a", name: "Asha Patel", registrationDate: "05/11/2026" }),
      lead({ id: "b", name: "Asha Mehta", registrationDate: "05/12/2026" }),
      lead({ id: "c", name: "Ravi Shah", registrationDate: "05/11/2026" }),
    ];
    expect(
      ids(filterLeads(mixed, filters({ q: "asha", to: "2026-11-30" }))),
    ).toEqual(["a"]);
  });

  /* The whole row still comes back untouched, the same guarantee the generic
     over `LeadFilterRow` gives every other filter. */
  it("returns the original rows", () => {
    const [kept] = filterLeads(set, filters({ from: "2026-11-01" }));
    expect(kept).toBe(set[0]);
  });
});

describe("leadRangeActive", () => {
  it("is true for either end and false for neither", () => {
    expect(leadRangeActive(filters())).toBe(false);
    expect(leadRangeActive(filters({ from: "2026-11-01" }))).toBe(true);
    expect(leadRangeActive(filters({ to: "2026-11-30" }))).toBe(true);
    expect(
      leadRangeActive(filters({ from: "2026-11-01", to: "2026-11-30" })),
    ).toBe(true);
  });

  /* A bound the filter would ignore must not light the Clear all button or the
     count pill either — the three have to agree about what is narrowing. */
  it("is false for a bound that is not a date", () => {
    expect(leadRangeActive(filters({ from: "last tuesday" }))).toBe(false);
  });
});

describe("filterLeads, the search box", () => {
  const set = [
    lead({ id: "a", name: "Asha Rao", applicationId: "APP-1001" }),
    lead({ id: "b", name: "Binod Kumar", applicationId: "APP-2002" }),
    lead({ id: "c", name: null, applicationId: "APP-3003" }),
  ];

  it("matches the name, case-insensitively and trimmed", () => {
    expect(ids(filterLeads(set, filters({ q: "  KUMAR " })))).toEqual(["b"]);
    expect(ids(filterLeads(set, filters({ q: "asha" })))).toEqual(["a"]);
  });

  it("matches the application id too", () => {
    expect(ids(filterLeads(set, filters({ q: "APP-2002" })))).toEqual(["b"]);
    // Case-insensitive on the id as well, and a partial is enough: a rep
    // reading the last four digits off a form should find the row.
    expect(ids(filterLeads(set, filters({ q: "app-3003" })))).toEqual(["c"]);
    expect(ids(filterLeads(set, filters({ q: "1001" })))).toEqual(["a"]);
  });

  /* A row with no name is still findable by its id — the `?? ""` in
     `filterLeads()` has to tolerate a null on either of the two. */
  it("finds a row with no name by its id", () => {
    expect(ids(filterLeads(set, filters({ q: "3003" })))).toEqual(["c"]);
  });

  it("matches either field, so a prefix every id shares returns them all", () => {
    expect(ids(filterLeads(set, filters({ q: "APP-" })))).toEqual(["a", "b", "c"]);
  });

  /* ⚠ The line that keeps the dropdowns meaningful. Each of these is a real
     value in the fixture, reachable by its own filter, and none of them may be
     reachable by typing. */
  it("does not match a categorical column", () => {
    expect(filterLeads(set, filters({ q: "Verified" }))).toEqual([]);
    expect(filterLeads(set, filters({ q: "Priya" }))).toEqual([]);
    expect(filterLeads(set, filters({ q: "Google" }))).toEqual([]);
    expect(filterLeads(set, filters({ q: "Surat" }))).toEqual([]);
    expect(filterLeads(set, filters({ q: "Approved" }))).toEqual([]);
    // And the name search still works, so the five above are not passing
    // because the filter stopped matching anything at all.
    expect(ids(filterLeads(set, filters({ q: "asha" })))).toEqual(["a"]);
  });

  it("matches everything for a search of nothing but spaces", () => {
    expect(ids(filterLeads(set, filters({ q: "   " })))).toEqual(["a", "b", "c"]);
  });
});

/* ------------------------------------------------------------------ */
/* Masking, on this side of the wall                                   */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE MASK ITSELF IS `my_leads()`'s AND IS PROVEN IN SQL. What is this
 * layer's, and what these cases own, is that a row whose contact fields ALREADY
 * arrived null cannot have them turned into a filter option or matched by the
 * search. Twelve new filters and a widened search box are exactly the change
 * that could have leaked one, so the invariant is asserted rather than assumed.
 *
 * Both halves fall out of the DATA rather than from a rule — which is why there
 * is no `if (lead.masked)` anywhere in `lead-filters.ts` and must never be
 * (`leads.ts:20-26`). These tests would fail if somebody added a mobile or
 * email filter, or put either field in `LEAD_SEARCH_FIELDS`.
 */
describe("filterLeads and masking", () => {
  /** What `my_leads()` returns for a masked row: the two fields already null. */
  const maskedRow = lead({
    id: "masked",
    name: "Masked Asha",
    masked: true,
    mobile: null,
    email: null,
  });
  const plainRow = lead({
    id: "plain",
    name: "Visible Binod",
    mobile: "9876500002",
    email: "binod@example.test",
  });

  it("offers no filter over mobile or email at all", () => {
    const fields = LEAD_FILTER_FIELDS.map((def) => def.field);
    expect(fields).not.toContain("mobile");
    expect(fields).not.toContain("email");
  });

  it("does not let the search read the masked pair", () => {
    expect(LEAD_SEARCH_FIELDS).not.toContain("mobile");
    expect(LEAD_SEARCH_FIELDS).not.toContain("email");
  });

  /* Belt and braces: even if the search did read them, a masked row's value is
     null, so there is nothing to match. */
  it("cannot find a masked row by a number it no longer carries", () => {
    expect(filterLeads([maskedRow, plainRow], filters({ q: "9876543210" }))).toEqual(
      [],
    );
    expect(
      filterLeads([maskedRow, plainRow], filters({ q: "asha@example.com" })),
    ).toEqual([]);
  });

  /* A masked row is an ordinary row to every other filter — masking hides how
     to CONTACT a lead, not what stage their application is at. */
  it("leaves a masked row filterable and findable by everything else", () => {
    expect(ids(filterLeads([maskedRow, plainRow], filters({ q: "masked" })))).toEqual(
      ["masked"],
    );
    expect(
      ids(filterLeads([maskedRow, plainRow], filters({ verification: ["Verified"] }))),
    ).toEqual(["masked", "plain"]);
  });

  /* And it survives with its mask flag and its nulls intact, rather than being
     rebuilt into something a table would render as "—" instead of "Hidden". */
  it("returns the masked row untouched", () => {
    const [row] = filterLeads([maskedRow], filters());
    expect(row).toEqual(maskedRow);
    expect(row.masked).toBe(true);
    expect(row.mobile).toBeNull();
    expect(row.email).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* The row comes back whole                                            */
/* ------------------------------------------------------------------ */

describe("filterLeads and the full row", () => {
  const set = [
    lead({ id: "a", name: "Asha Rao", examGiven: "Yes" }),
    lead({ id: "b", name: "Binod Kumar", examGiven: "No" }),
  ];

  /*
   * ⚠ `filterLeads()` IS GENERIC OVER THE ROW AND MUST RETURN THE ORIGINALS.
   * Its parameter is a structural contract naming only the fourteen fields it
   * reads, so a non-generic signature would narrow `MyLead` down to that
   * contract — and the two tables render eighteen columns. The symptom would be
   * a screen of em dashes for data that was there, with the PDF agreeing about
   * being wrong.
   */
  it("carries every column through untouched", () => {
    const [first] = filterLeads(set, filters({ q: "asha" }));
    expect(first).toEqual(set[0]);
    expect(first.registrationDate).toBe("28/11/2026");
    expect(first.counsellorName).toBe("Priya Nair");
    expect(first.interviewGiven).toBe("No");
    expect(first.uploadedAt).toBe("2026-12-01T06:00:00Z");
  });

  it("returns the same object, not a copy", () => {
    expect(filterLeads(set, filters())[0]).toBe(set[0]);
  });

  /* A lead whose Format columns are all null is an ordinary lead — which is
     every lead the client has uploaded so far, since none of their exports
     carries the eight headings yet. It must not be filtered out by anything. */
  it("keeps a lead whose Format columns are all null", () => {
    const blank = lead({
      id: "blank",
      registrationDate: null,
      verificationStatus: null,
      formInitiated: null,
      applicationId: null,
      counsellorStatus: null,
      counsellorName: null,
      examGiven: null,
      interviewGiven: null,
    });
    expect(ids(filterLeads([blank], filters()))).toEqual(["blank"]);
    expect(ids(filterLeads([blank], filters({ source: ["Google Ads"] })))).toEqual([
      "blank",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* leadFilterParams                                                    */
/* ------------------------------------------------------------------ */

describe("leadFilterParams", () => {
  /* ⚠ This is the only thing that carries a filter into the printout and the
     pager, so a filter missing from here narrows the screen and widens the
     download. */
  it("carries the search and every selected value", () => {
    expect(
      leadFilterParams(
        filters({ q: " asha ", source: ["Website"], program: ["MBA"] }),
      ),
    ).toEqual([
      ["q", "asha"],
      ["source", "Website"],
      ["program", "MBA"],
    ]);
  });

  /*
   * ⚠ ENTRIES RATHER THAN A RECORD, WHICH IS THE MULTI-SELECT'S ONE STRUCTURAL
   * CONSEQUENCE. A `Record<string, string>` cannot express two values for one
   * key — the second overwrites the first — so a record would have silently
   * reduced every multi-select to whichever value happened to be last, and the
   * PDF would have carried that one. This is the case that proves the shape.
   */
  it("repeats a key once per value", () => {
    expect(
      leadFilterParams(filters({ city: ["Rajkot", "Surat", "Vadodara"] })),
    ).toEqual([
      ["city", "Rajkot"],
      ["city", "Surat"],
      ["city", "Vadodara"],
    ]);
  });

  it("survives the round trip through a query string", () => {
    const chosen = filters({
      q: "asha",
      city: ["Rajkot", "Surat"],
      program: ["MBA"],
    });
    const query = new URLSearchParams(leadFilterParams(chosen)).toString();
    expect(query).toBe("q=asha&program=MBA&city=Rajkot&city=Surat");
    // And back again, which is what the printout does with it.
    expect(readLeadFilters(paramsToObject(query))).toEqual(chosen);
  });

  it("leaves an unselected field out rather than writing an empty parameter", () => {
    expect(leadFilterParams(filters({ source: ["Website"] }))).toEqual([
      ["source", "Website"],
    ]);
    expect(leadFilterParams(filters())).toEqual([]);
    expect(leadFilterParams(filters({ q: "   " }))).toEqual([]);
  });

  it("drops a blank value rather than round-tripping a parameter that matches nothing", () => {
    expect(leadFilterParams(filters({ city: ["", "Surat"] }))).toEqual([
      ["city", "Surat"],
    ]);
  });

  /*
   * ⚠ THE RANGE RIDES ON THE SAME ARRAY, OR THE PDF IGNORES IT. This is the
   * only thing that carries a filter into the printout and the pager, and a
   * range is the narrowing a reader can least afford it to drop: the rows on a
   * sheet filtered to November look exactly like the rows on a sheet of the
   * whole year.
   */
  it("carries each end of the range under its own key", () => {
    expect(
      leadFilterParams(filters({ from: "2026-11-01", to: "2026-11-30" })),
    ).toEqual([
      ["from", "2026-11-01"],
      ["to", "2026-11-30"],
    ]);
    expect(leadFilterParams(filters({ from: "2026-11-01" }))).toEqual([
      ["from", "2026-11-01"],
    ]);
    expect(leadFilterParams(filters({ to: "2026-11-30" }))).toEqual([
      ["to", "2026-11-30"],
    ]);
  });

  /* An unusable bound is not round-tripped: `?from=` or `?from=last+tuesday`
     would come back out of `readLeadFilters()` as nothing anyway, so writing
     it would only mean a URL that looks like it is filtering and is not. */
  it("writes no parameter for a blank or unusable bound", () => {
    expect(leadFilterParams(filters({ from: "", to: "" }))).toEqual([]);
    expect(leadFilterParams(filters({ from: "last tuesday" }))).toEqual([]);
  });

  it("keeps the range alongside the search and the multi-selects", () => {
    const chosen = filters({
      q: "asha",
      city: ["Surat", "Rajkot"],
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const query = new URLSearchParams(leadFilterParams(chosen)).toString();
    expect(query).toBe(
      "q=asha&from=2026-11-01&to=2026-11-30&city=Surat&city=Rajkot",
    );
    // And back again, which is what the printout does with it.
    expect(readLeadFilters(paramsToObject(query))).toEqual(chosen);
  });

  it("is what the Download PDF link's query string is built from", () => {
    const query = new URLSearchParams(
      leadFilterParams(filters({ source: ["Google Ads"], program: ["B.Tech"] })),
    ).toString();
    expect(query).toBe("source=Google+Ads&program=B.Tech");
  });
});

/* ------------------------------------------------------------------ */
/* leadAllSourcesParams                                                */
/* ------------------------------------------------------------------ */

/**
 * The second download: the same sheet with the SOURCE narrowing dropped.
 *
 * ⚠ ONE FILTER IGNORED, NOT ALL OF THEM, WHICH IS THE WHOLE TEST. A rep who has
 * narrowed to November and to one source wants November across every source of
 * theirs — not their entire snapshot. If this ever degenerated into
 * `leadViewParams(emptyLeadFilters())` the link would quietly become Clear all
 * with a printer icon, and the rep would get a year of leads where they asked
 * for a month. Every case below is a different filter surviving the strip.
 *
 * It widens nothing a rep may not already see: `my_leads()` scopes to the
 * sources mapped to the caller and masks before any of this runs, so "all
 * sources" is all of THEIRS. See `LEAD_SOURCE_FILTER_KEY`.
 */
describe("leadAllSourcesParams", () => {
  it("drops the source selections", () => {
    const query = new URLSearchParams(
      leadAllSourcesParams(filters({ source: ["Google Ads", "Website"] })),
    ).toString();
    expect(query).toBe("");
  });

  /* The one that matters: every other narrowing rides along. */
  it("keeps the range, the other multi-selects and the search", () => {
    const chosen = filters({
      q: "asha",
      from: "2026-11-01",
      to: "2026-11-30",
      source: ["Google Ads", "Website"],
      payment: ["Approved"],
      city: ["Surat", "Rajkot"],
    });
    const query = new URLSearchParams(leadAllSourcesParams(chosen)).toString();
    expect(query).toBe(
      "q=asha&from=2026-11-01&to=2026-11-30&payment=Approved&city=Surat&city=Rajkot",
    );
    expect(query).not.toContain("source=");
  });

  /* Carried like `leadViewParams()` does, because it IS `leadViewParams()`. */
  it("keeps a non-default sort", () => {
    const query = new URLSearchParams(
      leadAllSourcesParams(filters({ source: ["Google Ads"] }), {
        key: "location",
        dir: "desc",
      }),
    ).toString();
    expect(query).toBe("sort=location&dir=desc");
  });

  /*
   * ⚠ WITH NO SOURCE PICKED THE TWO LINKS POINT AT THE SAME SHEET, and that is
   * the intended behaviour rather than a redundancy to hide. A control that
   * vanished and reappeared as a rep ticked a source is one they could not
   * learn; this one means the same thing every time they read it.
   */
  it("matches the ordinary link when no source is picked", () => {
    const chosen = filters({ q: "asha", city: ["Surat"] });
    expect(leadAllSourcesParams(chosen)).toEqual(leadViewParams(chosen));
  });

  /* It reads the caller's filters rather than rebuilding them from nothing. */
  it("does not reset to the zero state", () => {
    const stripped = leadAllSourcesParams(
      filters({ source: ["Google Ads"], from: "2026-11-01" }),
    );
    expect(stripped).not.toEqual(leadViewParams(emptyLeadFilters()));
    expect(stripped).toEqual([["from", "2026-11-01"]]);
  });

  /*
   * ⚠ THE KEY IS NAMED, NOT SPELLED OUT AT THE CALL SITE. `LEAD_SOURCE_FILTER_KEY`
   * has to go on being the Source row's key: were the row renamed and the
   * constant left behind, the strip would silently stop stripping anything and
   * the second link would become a copy of the first.
   */
  it("strips the key the field table calls Source", () => {
    const source = LEAD_FILTER_FIELDS.find((def) => def.label === "Source");
    expect(source?.key).toBe(LEAD_SOURCE_FILTER_KEY);
  });
});

/* ------------------------------------------------------------------ */
/* readLeadFilters                                                     */
/* ------------------------------------------------------------------ */

/** What Next hands a page, from a query string. */
function paramsToObject(query: string): Record<string, string | string[]> {
  const params = new URLSearchParams(query);
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length === 1 ? (all[0] as string) : all;
  }
  return out;
}

describe("readLeadFilters", () => {
  /* ⚠ BOTH SHAPES. Next gives a STRING for `?city=Surat` and an ARRAY for
     `?city=Surat&city=Rajkot`, so a reader that handled only one would drop
     every single-value filter or every multi-value one. */
  it("reads a single value and a repeated key alike", () => {
    expect(readLeadFilters({ city: "Surat" }).city).toEqual(["Surat"]);
    expect(readLeadFilters({ city: ["Surat", "Rajkot"] }).city).toEqual([
      "Surat",
      "Rajkot",
    ]);
  });

  it("reads nothing as the zero state", () => {
    expect(readLeadFilters({})).toEqual(emptyLeadFilters());
  });

  it("trims the search and ignores an array for it", () => {
    expect(readLeadFilters({ q: "  asha  " }).q).toBe("asha");
    // `?q=a&q=b` is nonsense a hand-edited URL can produce; one search box
    // means one string, so the array is ignored rather than guessed at.
    expect(readLeadFilters({ q: ["a", "b"] }).q).toBe("");
  });

  it("drops a blank value", () => {
    expect(readLeadFilters({ city: "" }).city).toEqual([]);
    expect(readLeadFilters({ city: ["", "Surat", ""] }).city).toEqual(["Surat"]);
  });

  /*
   * ⚠ THE RANGE IS READ LIKE `q`: ONE STRING EACH, AN ARRAY IGNORED. One date
   * control means one date, so `?from=a&from=b` is nonsense a hand-edited URL
   * can produce and guessing which end was meant would be worse than opening
   * with no bound.
   */
  it("reads each end of the range as one string", () => {
    expect(readLeadFilters({ from: "2026-11-01", to: "2026-11-30" })).toEqual(
      filters({ from: "2026-11-01", to: "2026-11-30" }),
    );
    expect(readLeadFilters({ from: ["2026-11-01", "2026-12-01"] }).from).toBe("");
  });

  /* ⚠ AND IT VALIDATES THE SHAPE RATHER THAN TRUSTING IT, the same tolerance
     `readLeadSort()` extends to a stale bookmark. A bound that is not
     `YYYY-MM-DD` is dropped, so the panel opens with an empty date box rather
     than one showing nothing and a list filtered to nothing. */
  it("drops a bound that is not a date", () => {
    for (const bogus of ["", "   ", "last tuesday", "01/11/2026", "2026-11"]) {
      expect(readLeadFilters({ from: bogus }).from, bogus).toBe("");
      expect(readLeadFilters({ to: bogus }).to, bogus).toBe("");
    }
  });

  it("ignores a parameter that is not a filter", () => {
    const read = readLeadFilters({ page: "3", mobile: "9876543210" });
    expect(read).toEqual(emptyLeadFilters());
  });

  /* ⚠ `page` MUST NOT BECOME A FILTER, and must not be carried back out by
     `leadFilterParams()` either — a filter change resets to page one, and the
     printout has no pages at all. */
  it("does not carry page back into the parameters", () => {
    const read = readLeadFilters({ page: "3", city: "Surat" });
    expect(leadFilterParams(read)).toEqual([["city", "Surat"]]);
  });
});

/* ------------------------------------------------------------------ */
/* The panel's own summary                                             */
/* ------------------------------------------------------------------ */

describe("leadFiltersActive and leadFiltersActiveCount", () => {
  it("counts one per narrowing field, however many values it carries", () => {
    expect(leadFiltersActiveCount(filters({ city: ["Surat"] }))).toBe(1);
    expect(
      leadFiltersActiveCount(filters({ city: ["Surat", "Rajkot", "Bhuj"] })),
    ).toBe(1);
    expect(
      leadFiltersActiveCount(filters({ city: ["Surat"], program: ["MBA"] })),
    ).toBe(2);
  });

  /* ⚠ THE RANGE IS ONE FILTER WHETHER ONE END IS SET OR BOTH. "One per
     narrowing field" is what the pill on the Filters toggle means, and the same
     narrowing must not read as 1 or 2 depending on whether the reader happened
     to fill in the second box. */
  it("counts the range as one, either end or both", () => {
    expect(leadFiltersActiveCount(filters({ from: "2026-11-01" }))).toBe(1);
    expect(leadFiltersActiveCount(filters({ to: "2026-11-30" }))).toBe(1);
    expect(
      leadFiltersActiveCount(filters({ from: "2026-11-01", to: "2026-11-30" })),
    ).toBe(1);
    expect(
      leadFiltersActiveCount(
        filters({ from: "2026-11-01", city: ["Surat"], q: "asha" }),
      ),
    ).toBe(3);
  });

  it("ignores a bound the filter itself would ignore", () => {
    expect(leadFiltersActiveCount(filters({ from: "last tuesday" }))).toBe(0);
    expect(leadFiltersActive(filters({ to: "" }))).toBe(false);
  });

  it("counts the search as one", () => {
    expect(leadFiltersActiveCount(filters({ q: "asha" }))).toBe(1);
    expect(leadFiltersActiveCount(filters({ q: "asha", city: ["Surat"] }))).toBe(2);
  });

  it("ignores a search of nothing but spaces" , () => {
    expect(leadFiltersActiveCount(filters({ q: "   " }))).toBe(0);
    expect(leadFiltersActive(filters({ q: "   " }))).toBe(false);
  });

  it("agrees with leadFiltersActive", () => {
    for (const state of [
      filters(),
      filters({ q: "asha" }),
      filters({ city: ["Surat"] }),
      filters({ q: "asha", examGiven: ["Yes"] }),
      filters({ from: "2026-11-01" }),
      filters({ to: "2026-11-30", city: ["Surat"] }),
    ]) {
      expect(leadFiltersActive(state)).toBe(leadFiltersActiveCount(state) > 0);
    }
  });
});

describe("describeLeadFilters", () => {
  /* ⚠ The printout's own header is built from this, because a sheet that is
     narrowed with nothing on the paper to say so is indistinguishable from a
     short list. */
  it("names each narrowing field, with its values joined", () => {
    expect(
      describeLeadFilters(filters({ city: ["Rajkot", "Surat"], program: ["MBA"] })),
    ).toEqual(["program “MBA”", "city “Rajkot, Surat”"]);
  });

  it("puts the search last and calls it a search", () => {
    expect(describeLeadFilters(filters({ q: "asha", city: ["Surat"] }))).toEqual([
      "city “Surat”",
      "search “asha”",
    ]);
  });

  /*
   * ⚠ THE RANGE IS NAMED ON THE SHEET, AND IT IS THE CLAUSE THE PRINTOUT MOST
   * NEEDS. Every other narrowing is legible in the rows themselves — a reader
   * holding eleven leads can see they are all from one city — and a date range
   * is not: nothing on the paper distinguishes "November only" from "all of it"
   * except this line.
   *
   * ⚠ THE BOUNDS ARE PRINTED AS `YYYY-MM-DD`, WHICH IS NOT THE SPELLING THE
   * COLUMN UNDERNEATH USES, and both halves of that are deliberate. It is what
   * the URL carries, so the sheet and the link that made it agree; and it is
   * unambiguous, where the column is whatever Meritto's report author's locale
   * produced — re-spelling "2026-04-03" as "03/04/2026" onto paper would put
   * exactly the reading that cannot be assumed in front of the reader.
   */
  it("names the range, with each end spelled out", () => {
    expect(
      describeLeadFilters(filters({ from: "2026-11-01", to: "2026-11-30" })),
    ).toEqual(["registration date “2026-11-01 to 2026-11-30”"]);
    expect(describeLeadFilters(filters({ from: "2026-11-01" }))).toEqual([
      "registration date “from 2026-11-01”",
    ]);
    expect(describeLeadFilters(filters({ to: "2026-11-30" }))).toEqual([
      "registration date “to 2026-11-30”",
    ]);
  });

  /* Between the columns and the search: it is about a column, so it reads with
     them, and the search stays the last qualification. */
  it("puts the range after the columns and before the search", () => {
    expect(
      describeLeadFilters(
        filters({ city: ["Surat"], from: "2026-11-01", q: "asha" }),
      ),
    ).toEqual([
      "city “Surat”",
      "registration date “from 2026-11-01”",
      "search “asha”",
    ]);
  });

  it("says nothing when nothing is narrowing", () => {
    expect(describeLeadFilters(filters())).toEqual([]);
    expect(describeLeadFilters(filters({ q: "  " }))).toEqual([]);
    // A bound the filter ignores must not be printed as one that narrowed the
    // sheet — the header would then describe a selection nobody made.
    expect(describeLeadFilters(filters({ from: "last tuesday" }))).toEqual([]);
  });

  /* The clause reads mid-sentence, after "filtered by", so the heading is
     lower-cased — including the one whose label is two words. */
  it("lower-cases the heading", () => {
    expect(describeLeadFilters(filters({ payment: ["Approved"] }))).toEqual([
      "application status “Approved”",
    ]);
    expect(describeLeadFilters(filters({ formInitiated: ["Yes"] }))).toEqual([
      "form initiated “Yes”",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* ⚠ THE DERIVATION — the guard that replaces a rule nobody could keep         */
/* ------------------------------------------------------------------ */

/**
 * ⚠ READ THIS BLOCK FIRST IF A THIRTEENTH FILTER IS BEING ADDED.
 *
 * `leads.ts:272-276` recorded the failure these replace: a filter added to
 * `LeadFilters` and forgotten in `leadFilterParams()` narrows the SCREEN and
 * silently widens the DOWNLOAD — the rep gets a PDF with rows in it they had
 * filtered away, and nothing fails. That was a rule to remember with three
 * filters. With twelve it is a certainty, so it is no longer a rule: every
 * consumer iterates `LEAD_FILTER_FIELDS`, and these cases assert that the
 * derivation is still intact rather than trusting the next reader to notice it.
 *
 * Together they say: the keys of `LeadFilters`, the parameters the PDF carries,
 * the parameters the printout reads back, and the option lists the panel
 * renders controls from are ALL the same twelve, in one list, with no fourth
 * place for a filter to go missing.
 */
describe("the filter table is the only list", () => {
  const keys = LEAD_FILTER_FIELDS.map((def) => def.key);

  it("names each key and each label exactly once", () => {
    expect(new Set(keys).size).toBe(keys.length);
    const labels = LEAD_FILTER_FIELDS.map((def) => def.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  /*
   * `LeadFilters`' own properties ARE the table's keys plus the scalars. A
   * filter typed into the interface by hand and left out of BOTH lists would
   * compile and be invisible to every consumer below.
   *
   * ⚠ THE SCALARS COME FROM `LEAD_SCALAR_FILTER_KEYS` RATHER THAN BEING TYPED
   * OUT HERE, which is what keeps this a derivation rather than a second place
   * to remember a filter. It used to read `["q", ...keys]`, with `q` written
   * out — fine while `q` was the only non-categorical filter, and exactly what
   * would have had to be edited by hand when the registration-date range added
   * `from` and `to`. A fourth scalar is now one entry in that list and is
   * checked here, in the PDF guard below, and in `readLeadFilters()`, by
   * construction.
   */
  it("is exactly what LeadFilters carries: the table's keys plus the scalars", () => {
    expect(Object.keys(emptyLeadFilters()).sort()).toEqual(
      [...LEAD_SCALAR_FILTER_KEYS, ...keys].sort(),
    );
  });

  /* And the scalars are these three, named — a count would pass when one was
     swapped for another. `q` is the search box; `from` and `to` are the two ends
     of the registration-date range. */
  it("has these three scalar filters and no more", () => {
    expect([...LEAD_SCALAR_FILTER_KEYS]).toEqual(["q", "from", "to"]);
  });

  /*
   * ⚠ THE RANGE REACHES THE PDF TOO, asserted the same way the categorical
   * fields are two cases down. It is the clause most likely to be missed,
   * because a range is the one narrowing invisible in the rows themselves: a
   * sheet filtered to November looks exactly like a sheet of every month.
   */
  it("emits a parameter for each end of the range", () => {
    expect(
      leadFilterParams(filters({ from: "2026-11-01", to: "2026-11-30" })),
    ).toEqual([
      ["from", "2026-11-01"],
      ["to", "2026-11-30"],
    ]);
  });

  /* The range reads from the one field, and that field is deliberately NOT a
     row in the categorical table — see `LeadScalarFilters`. */
  it("ranges over registrationDate, which has no categorical filter", () => {
    expect(LEAD_RANGE_FIELD).toBe("registrationDate");
    expect(keys).not.toContain("registrationDate");
    expect(LEAD_FILTER_FIELDS.map((def) => def.field)).not.toContain(
      LEAD_RANGE_FIELD,
    );
  });

  /*
   * ⚠ THE PDF-DIVERGENCE GUARD, ASSERTED DIRECTLY. A value selected on any
   * field must come back out of `leadFilterParams()` under its own key — which
   * is what the printout reads. A field the builder skipped would narrow the
   * list and not the download.
   */
  it("emits a parameter for every single field it filters by", () => {
    for (const def of LEAD_FILTER_FIELDS) {
      const emitted = leadFilterParams(filters({ [def.key]: ["X"] }));
      expect(emitted, `${def.key} is filtered but never reaches the PDF`).toEqual([
        [def.key, "X"],
      ]);
    }
  });

  /* And the printout reads back exactly what the list wrote, field by field —
     the other half of the same promise. */
  it("round-trips every field through the URL the two screens share", () => {
    const chosen = filters();
    for (const def of LEAD_FILTER_FIELDS) chosen[def.key] = ["One", "Two"];
    chosen.q = "asha";

    const query = new URLSearchParams(leadFilterParams(chosen)).toString();
    expect(readLeadFilters(paramsToObject(query))).toEqual(chosen);
  });

  /* Every key in the table has an option list, so the panel cannot be handed a
     filter with no options to render and no way to find out. */
  it("has an option list per field", () => {
    const options = leadFilterOptions([lead({ id: "a" })]);
    for (const def of LEAD_FILTER_FIELDS) {
      expect(options[def.key as LeadFilterKey]).toBeDefined();
    }
  });

  /* The four keys that deliberately differ from their column. Pinned so a
     "tidy-up" renaming them to match cannot happen silently: they are URL
     parameters, and changing one breaks every bookmark anybody holds. */
  it("keeps the four keys that differ from their column", () => {
    const byKey = new Map(LEAD_FILTER_FIELDS.map((def) => [def.key, def.field]));
    expect(byKey.get("source")).toBe("sourceName");
    expect(byKey.get("program")).toBe("programs");
    expect(byKey.get("payment")).toBe("paymentStatus");
    expect(byKey.get("admission")).toBe("admissionStatus");
    expect(byKey.get("verification")).toBe("verificationStatus");
  });

  /* ⚠ The twelve, named. Not a count — a count passes when a field is swapped
     for another — and the one place the whole set is written out, so a filter
     disappearing from the panel fails here rather than being noticed by a rep. */
  it("is these twelve fields", () => {
    expect(keys).toEqual([
      "source",
      "program",
      "verification",
      "formInitiated",
      "payment",
      "city",
      "state",
      "counsellorStatus",
      "counsellorName",
      "examGiven",
      "interviewGiven",
      "admission",
    ]);
  });

  /* The search's own fields, pinned for the same reason — and because adding
     `mobile` or `email` here is the one change that would make a masked value
     searchable. See the masking block above. */
  it("searches these two fields", () => {
    expect([...LEAD_SEARCH_FIELDS]).toEqual(["name", "applicationId"]);
  });
});

/* ------------------------------------------------------------------ */
/* The two date-range repairs                                            */
/* ------------------------------------------------------------------ */

/**
 * ⚠ A BOUND HAS TO BE A REAL DATE, NOT JUST DATE-SHAPED.
 *
 * `ISO_DATE` is `^\d{4}-\d{2}-\d{2}$`, which `2026-13-45` satisfies — so that
 * string used to be accepted as a bound and then compared as a STRING against
 * real dates. On the `to` side that is merely useless. On the `from` side it is
 * the exact failure `readBound()`'s own comment claims it prevents: every real
 * date in the year sorts BELOW "2026-13-45", so every row is excluded and the
 * screen reads "0 matching leads" with nothing to say why.
 *
 * Exercised through `leadRangeActive()` and `filterLeads()` rather than against
 * `readBound()` directly, because that helper is private — and because what
 * matters is the BEHAVIOUR: an impossible bound must narrow nothing, exactly as
 * a blank one does.
 */
describe("filterLeads: an impossible ISO bound is no bound", () => {
  const rows = [
    lead({ id: "1", registrationDate: "05/11/2026" }),
    lead({ id: "2", registrationDate: "20/11/2026" }),
  ];

  it("ignores an out-of-calendar month in `from` instead of excluding every row", () => {
    const filters = { ...emptyLeadFilters(), from: "2026-13-45" };
    expect(leadRangeActive(filters)).toBe(false);
    // ⚠ THE REGRESSION. Before this, every row was dropped.
    expect(filterLeads(rows, filters)).toHaveLength(2);
  });

  it("ignores an out-of-calendar month in `to`", () => {
    const filters = { ...emptyLeadFilters(), to: "2026-13-45" };
    expect(leadRangeActive(filters)).toBe(false);
    expect(filterLeads(rows, filters)).toHaveLength(2);
  });

  it("ignores February 31st, which is date-shaped and is not a day", () => {
    const filters = { ...emptyLeadFilters(), from: "2026-02-31" };
    expect(leadRangeActive(filters)).toBe(false);
    expect(filterLeads(rows, filters)).toHaveLength(2);
  });

  it("still accepts February 29th in a leap year", () => {
    // The calendar check must not be a crude "day <= 28" — 2024 had a 29th.
    const filters = { ...emptyLeadFilters(), from: "2024-02-29" };
    expect(leadRangeActive(filters)).toBe(true);
  });

  it("still accepts an ordinary bound, and still narrows by it", () => {
    const filters = {
      ...emptyLeadFilters(),
      from: "2026-11-01",
      to: "2026-11-10",
    };
    expect(leadRangeActive(filters)).toBe(true);
    expect(filterLeads(rows, filters).map((row) => row.id)).toEqual(["1"]);
  });

  it("still discards something that is not date-shaped at all", () => {
    // The tolerance `readBound()` already had, unchanged by the calendar check.
    const filters = { ...emptyLeadFilters(), from: "last tuesday" };
    expect(leadRangeActive(filters)).toBe(false);
  });
});

/**
 * ⚠ TELLING TWO IDENTICAL-LOOKING EMPTY SCREENS APART.
 *
 * `filterLeads()` drops a row whose registration date cannot be read whenever a
 * range is active, which is correct — such a row cannot be SHOWN to be inside
 * "1–30 November", and keeping it would put rows on a printed sheet headed with
 * a range they are not in. But the rep sees the same "Nothing matches" either
 * way, and `registration_date` is free text out of Meritto (0081): a report
 * author whose locale produced ISO or month-first dates makes EVERY row
 * unreadable, and the screen simply goes blank with no explanation.
 */
describe("leadUnreadableDateCount", () => {
  it("counts the rows a range drops for an unreadable date", () => {
    const rows = [
      lead({ id: "1", registrationDate: "05/11/2026" }),
      // ISO — a real date, and not one this day-first parser will read.
      lead({ id: "2", registrationDate: "2026-11-05" }),
      lead({ id: "3", registrationDate: null }),
      lead({ id: "4", registrationDate: "28-Nov-2026" }),
    ];
    const filters = {
      ...emptyLeadFilters(),
      from: "2026-11-01",
      to: "2026-11-30",
    };

    expect(leadUnreadableDateCount(rows, filters)).toBe(3);
    // And the list really is down to the one readable row, so the count
    // explains the gap rather than describing a different set.
    expect(filterLeads(rows, filters).map((row) => row.id)).toEqual(["1"]);
  });

  it("is zero when no range is set, however unreadable the dates are", () => {
    /*
     * ⚠ BY CONSTRUCTION, NOT BY THE CALLER REMEMBERING. With no range the
     * column is not being asked about and nothing is being dropped for it, so a
     * notice saying "3 dates could not be read" would be true and irrelevant.
     */
    const rows = [
      lead({ id: "1", registrationDate: "2026-11-05" }),
      lead({ id: "2", registrationDate: null }),
    ];
    expect(leadUnreadableDateCount(rows, emptyLeadFilters())).toBe(0);
  });

  it("is zero when the bound is impossible, because that is no range either", () => {
    const rows = [lead({ id: "1", registrationDate: null })];
    expect(
      leadUnreadableDateCount(rows, {
        ...emptyLeadFilters(),
        from: "2026-13-45",
      }),
    ).toBe(0);
  });

  it("counts only within what the OTHER filters keep", () => {
    /*
     * ⚠ THE FIGURE HAS TO CORRESPOND TO THE LIST IT SITS ABOVE. A rep who has
     * narrowed to one source wants to know how many of THOSE have an unreadable
     * date; counting the whole snapshot would report a number matching nothing
     * on screen.
     */
    const rows = [
      lead({ id: "1", sourceName: "Google Ads", registrationDate: null }),
      lead({ id: "2", sourceName: "Shiksha", registrationDate: null }),
      lead({ id: "3", sourceName: "Shiksha", registrationDate: null }),
    ];
    const filters = {
      ...emptyLeadFilters(),
      source: ["Google Ads"],
      from: "2026-11-01",
    };
    expect(leadUnreadableDateCount(rows, filters)).toBe(1);
  });

  it("does not count a row that is simply outside the range", () => {
    // Readable and excluded is not the same thing as unreadable, and conflating
    // them would make the notice fire on every narrow range.
    const rows = [
      lead({ id: "1", registrationDate: "05/01/2026" }),
      lead({ id: "2", registrationDate: "05/11/2026" }),
    ];
    const filters = {
      ...emptyLeadFilters(),
      from: "2026-11-01",
      to: "2026-11-30",
    };
    expect(leadUnreadableDateCount(rows, filters)).toBe(0);
    expect(filterLeads(rows, filters)).toHaveLength(1);
  });
});
