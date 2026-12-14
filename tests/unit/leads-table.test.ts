import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hiddenKeys } from "@/lib/table-view";
import {
  DEFAULT_LEAD_SORT,
  LEAD_COLUMNS,
  LEAD_COLUMN_KEYS,
  LEAD_HIDEABLE_COLUMNS,
  LEAD_SORTABLE_COLUMNS,
  blankLeadColumns,
  emptyLeadFilters,
  leadColumnIsSortable,
  leadSortHref,
  leadViewHref,
  leadViewParams,
  nextLeadSortDirection,
  readLeadSort,
  sortLeads,
  type LeadSort,
  type MyLead,
} from "@/lib/leads";

/**
 * The rep leads TABLE: which columns are drawn, which is frozen, and in what
 * order the rows come.
 *
 * ⚠ THREE FEATURES THAT ALL FAIL QUIETLY, WHICH IS WHY THEY ARE TESTED
 * TOGETHER. None of them throws when it is wrong; each just shows the reader
 * something subtly untrue:
 *
 *   hide-empty  a column folded away while it HAD data in it is data on the
 *               rep's own screen that they cannot see and were never told
 *               about. The rule has to be "blank for every single lead", over
 *               the whole snapshot and not the page.
 *   freeze      a frozen column with a translucent background has the scrolling
 *               rows show through it, and one whose cell keeps its own padding
 *               drifts out of line with the header. Both look like a rendering
 *               glitch rather than a bug.
 *   sort        sorting the PAGE instead of the set orders each page within
 *               itself and leaves the pages in their old order — "sorted by
 *               city" meaning the first fifteen names alphabetically,
 *               rearranged. A reader cannot tell that from a correct sort
 *               without paging through, so it is asserted here against a set
 *               bigger than a page.
 *
 * The behaviour is tested by CALLING the model; the wiring that is not callable
 * — which file renders the frozen cell, which order the page's two lines are in
 * — is asserted against source text, the way `leads-print.test.ts` and
 * `table-frame.test.ts` assert theirs.
 */

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)), "utf8");

const table = src("components/leads/leads-table.tsx");
const page = src("app/(app)/leads/page.tsx");
const sortHeader = src("components/ui/sort-header.tsx");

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

/** A lead with every hideable column blank — the client's current exports. */
const bare = (id: string, over: Partial<MyLead> = {}): MyLead =>
  lead({
    id,
    city: null,
    state: null,
    programs: null,
    paymentStatus: null,
    admissionStatus: null,
    registrationDate: null,
    verificationStatus: null,
    formInitiated: null,
    applicationId: null,
    counsellorStatus: null,
    counsellorName: null,
    examGiven: null,
    interviewGiven: null,
    ...over,
  });

const ids = (leads: readonly MyLead[]) => leads.map((row) => row.id);

/* ------------------------------------------------------------------ */
/* The column table                                                    */
/* ------------------------------------------------------------------ */

describe("LEAD_COLUMNS", () => {
  it("names each key and each label exactly once", () => {
    const keys = LEAD_COLUMNS.map((column) => column.key);
    const labels = LEAD_COLUMNS.map((column) => column.label);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(labels).size).toBe(labels.length);
  });

  /* ⚠ Written out rather than counted: a count still passes when one column is
     swapped for another, and this is the one place the whole set and its ORDER
     are stated. The printout renders the same sequence. */
  it("is these sixteen columns, in this order", () => {
    expect(LEAD_COLUMNS.map((column) => column.key)).toEqual([
      "name",
      "location",
      "source",
      "program",
      "payment",
      "admission",
      "registrationDate",
      "formInitiated",
      "verification",
      "applicationId",
      "counsellorStatus",
      "counsellorName",
      "examGiven",
      "interviewGiven",
      "mobile",
      "email",
    ]);
  });

  /*
   * ⚠ THE THREE THAT CAN NEVER BE HIDDEN, AND WHY EACH ONE. Name is the frozen
   * column and the only thing identifying a row. Mobile and Email are the two
   * that can read "Hidden" — and the all-blank rule reads the VALUE, which is
   * null for a masked row, so a rep every one of whose sources is masked would
   * have both folded away and would lose the only thing on screen telling them
   * an admin withheld the details rather than the spreadsheet never having had
   * them.
   */
  it("never lets Name or the contact pair be folded away", () => {
    /*
     * ⚠ `Set<string>`, NOT `Set<LeadColumnKey>`, AND THE WIDENING IS THE
     * POINT OF THE TEST. `LEAD_HIDEABLE_COLUMNS`' key type is the thirteen
     * foldable keys, so a set of those cannot even be ASKED about "name" or
     * "email" — `tsc` rejects the question. That the type system already
     * refuses it is a real guarantee and a better one than this test; what this
     * adds is the runtime half, so the three stay absent if the filter that
     * derives the list is ever loosened and the type widens with it.
     */
    const hideable: Set<string> = new Set(
      LEAD_HIDEABLE_COLUMNS.map((column) => column.key),
    );
    expect(hideable.has("name")).toBe(false);
    expect(hideable.has("mobile")).toBe(false);
    expect(hideable.has("email")).toBe(false);
    // And everything else is offered, so the picker is not quietly short.
    expect(LEAD_HIDEABLE_COLUMNS).toHaveLength(LEAD_COLUMNS.length - 3);
  });

  /* The contact pair does not sort either; Registration Date is text in the
     client's own locale, so sorting it as a string orders it by day of month. */
  it("sorts everything but the contact pair and Registration Date", () => {
    expect(leadColumnIsSortable("mobile")).toBe(false);
    expect(leadColumnIsSortable("email")).toBe(false);
    expect(leadColumnIsSortable("registrationDate")).toBe(false);
    expect(LEAD_SORTABLE_COLUMNS).toHaveLength(LEAD_COLUMNS.length - 3);
    for (const column of LEAD_SORTABLE_COLUMNS) {
      expect(leadColumnIsSortable(column.key)).toBe(true);
    }
  });

  /* `useTableView` counts hidden columns against this, so it has to be all of
     them rather than only the foldable ones. */
  it("exposes every key for the hidden count", () => {
    expect([...LEAD_COLUMN_KEYS]).toEqual(LEAD_COLUMNS.map((c) => c.key));
  });

  /*
   * ⚠ THE LABEL IN THE TABLE AND THE HEADING IN THE MARKUP ARE TWO COPIES OF
   * ONE WORD, AND THIS IS WHAT TIES THEM TOGETHER. `leads-table.tsx` writes its
   * sixteen `<th>`s out literally (see its header and `LEAD_COLUMNS`' for why),
   * so the picker's label and the rendered heading could drift — a picker
   * offering "Verification" for a column headed "Verified" is a control whose
   * effect a reader cannot find.
   */
  it("uses the same words in the picker as the table renders as headings", () => {
    for (const column of LEAD_COLUMNS) {
      expect(
        table,
        `heading for ${column.key} is not rendered as "${column.label}"`,
      ).toMatch(new RegExp(`>\\s*${column.label.replace(/\//g, "\\/")}\\s*<`));
    }
  });
});

/* ------------------------------------------------------------------ */
/* Hiding the columns that carry nothing                               */
/* ------------------------------------------------------------------ */

describe("blankLeadColumns", () => {
  /* The state every export the client has sent so far is in: names and contact
     details, and none of the stage columns. */
  it("hides every hideable column the snapshot carries nothing for", () => {
    const hidden = blankLeadColumns([bare("a"), bare("b")]);
    expect(hidden).toEqual(
      LEAD_HIDEABLE_COLUMNS.map((column) => column.key).filter(
        (key) => key !== "source",
      ),
    );
  });

  /*
   * ⚠ SOURCE IS HIDEABLE AND CAN NEVER ACTUALLY BE HIDDEN, and the two are
   * not a contradiction. `my_leads()` excludes a row whose source is null
   * (`where l.source_name is not null`) and only returns rows whose source is
   * mapped to the caller, so every lead on this screen HAS one — the column is
   * never blank throughout and the all-blank rule can never fire on it. It
   * stays in the picker because a rep working a single source may reasonably
   * fold away a column that says the same word fifteen times, which is a
   * reader's choice rather than a fact about their data.
   */
  it("never finds the Source column blank, because my_leads() cannot return one", () => {
    expect(blankLeadColumns([bare("a")])).not.toContain("source");
    const hideable = LEAD_HIDEABLE_COLUMNS.map((column) => column.key);
    expect(hideable).toContain("source");
  });

  /*
   * ⚠ ANY NON-BLANK VALUE KEEPS A COLUMN — not "most", not "half". One lead with
   * an interview recorded is reason enough to show the column for all of them,
   * because the alternative is hiding that lead's data from the rep whose lead
   * it is.
   */
  it("keeps a column that one single lead has a value in", () => {
    const hidden = blankLeadColumns([
      bare("a"),
      bare("b"),
      bare("c", { interviewGiven: "Yes" }),
    ]);
    expect(hidden).not.toContain("interviewGiven");
    // …and still hides its neighbours, so it is the column and not the row.
    expect(hidden).toContain("examGiven");
    expect(hidden).toContain("counsellorName");
  });

  it("hides nothing when every column is populated", () => {
    expect(blankLeadColumns([lead({ id: "a", admissionStatus: "Admitted" })])).toEqual(
      [],
    );
  });

  /* Blank is blank however it is spelled — `cell()` in validation/lead.ts maps
     every spelling to null, and a cell of spaces must not keep a column. */
  it("treats null, empty and whitespace alike", () => {
    expect(blankLeadColumns([bare("a", { examGiven: "" })])).toContain("examGiven");
    expect(blankLeadColumns([bare("a", { examGiven: "   " })])).toContain("examGiven");
    expect(blankLeadColumns([bare("a", { examGiven: null })])).toContain("examGiven");
  });

  /*
   * ⚠ CITY / STATE IS ONE COLUMN OVER TWO FIELDS, so it is blank only when BOTH
   * are. Hiding it because the cities are missing would hide the states with
   * them — the cell renders "Surat, Gujarat" and would silently stop rendering
   * "Gujarat".
   */
  it("keeps City / State when either half has a value", () => {
    expect(blankLeadColumns([bare("a", { city: "Surat" })])).not.toContain("location");
    expect(blankLeadColumns([bare("a", { state: "Gujarat" })])).not.toContain(
      "location",
    );
    expect(blankLeadColumns([bare("a")])).toContain("location");
  });

  /*
   * ⚠ THE THREE PROTECTED COLUMNS ARE NEVER RETURNED, however blank they look.
   * The masked case is the one that matters: `my_leads()` returns null for both
   * contact fields, so a rep whose every source is masked has them blank
   * throughout — and folding them away would take the word "Hidden" off the
   * screen with them.
   */
  it("never hides Name or the contact pair, masked rows included", () => {
    const masked = bare("m", { name: null, mobile: null, email: null, masked: true });
    const hidden = blankLeadColumns([masked]);
    expect(hidden).not.toContain("name");
    expect(hidden).not.toContain("mobile");
    expect(hidden).not.toContain("email");
  });

  it("hides nothing for an empty set rather than everything", () => {
    /*
     * `[].every()` is true for every predicate, so a naive implementation folds
     * all thirteen away for a rep with no leads at all. It does not matter on
     * screen — the page shows its empty state instead of a table — but a
     * preference written from that state would be remembered, so the reader
     * would come back to a folded table once their leads arrived.
     */
    expect(blankLeadColumns([])).toEqual([]);
  });

  /*
   * ⚠ IT IS A DEFAULT, NOT A RULE — which is `hiddenKeys()`'s half of the
   * contract and the thing that makes the picker worth having. A column hidden
   * for being blank is still offered, and a reader who reveals it has that
   * remembered; and the day an upload carries a value the column leaves
   * `defaultHidden` and comes back for everybody who never touched it.
   */
  it("is a default the reader can override, and one that lifts on its own", () => {
    const blank = blankLeadColumns([bare("a")]);
    expect(blank).toContain("examGiven");

    // Folded away for a reader who has expressed no preference.
    expect(hiddenKeys({ hidden: [], shown: [] }, blank).has("examGiven")).toBe(true);
    // Revealed for one who asked for it.
    expect(hiddenKeys({ hidden: [], shown: ["examGiven"] }, blank).has("examGiven")).toBe(
      false,
    );
    // And once one lead carries a value, shown to everyone with nothing to tap.
    const populated = blankLeadColumns([bare("a", { examGiven: "Yes" })]);
    expect(hiddenKeys({ hidden: [], shown: [] }, populated).has("examGiven")).toBe(
      false,
    );
  });
});

/* ------------------------------------------------------------------ */
/* The frozen first column                                             */
/* ------------------------------------------------------------------ */

/**
 * ⚠ ASSERTED AGAINST THE SOURCE because the freeze is CSS that jsdom does not
 * compute, and because the mechanism is split between this component and the
 * `.table-frame` rules in globals.css — which is exactly the kind of split that
 * gets half-deleted. `table-frame.test.ts` owns the CSS half and the adoption
 * list; this owns the three things the component itself must carry.
 */
describe("the frozen Name column", () => {
  it("asks the frame to pin the first column", () => {
    expect(table).toContain("stickyFirstColumn");
  });

  /*
   * The body cell carries its own `sticky left-0` — the frame's CSS pins the
   * HEADER's first cell and only puts the body's on the z-index ladder — and its
   * own OPAQUE background, or the rows scrolling underneath show through the
   * frozen column. The Rep Activity grid learned the second one the hard way.
   */
  it("pins the body cell itself, opaquely", () => {
    expect(table).toContain("sticky left-0");
    expect(table).toContain("bg-card");
  });

  /*
   * ⚠ THE `p-0` CELL AND THE INNER SPAN ARE A PAIR AND NEITHER WORKS ALONE —
   * the recipe from `field-activity-table.tsx`. The cell carries no padding of
   * its own and an inner span of exactly `NAME_W` instead, so the column is
   * that width whatever the lead is called; put the padding back on the cell
   * and the frozen column's width follows its content, drifting out of line
   * with the header on every long name.
   */
  it("gives the cell no padding and the span a fixed width", () => {
    expect(table).toContain("const NAME_W");
    expect(table).toMatch(/className="bg-card[^"]*sticky left-0 p-0/);
    expect(table).toMatch(/\{cn\("block truncate", NAME_W, cell\)\}/);
  });

  /* A long name truncates rather than widening the column, and the full value
     is still reachable. */
  it("truncates a long name with the whole of it in a title", () => {
    expect(table).toContain("truncate");
    expect(table).toContain("title={lead.name ?? undefined}");
  });

  /* The row highlight has to cross the freeze boundary, or the frozen cell
     stays pale while the rest of the row lights up and the row reads as two. */
  it("carries the row hover across the frozen cell", () => {
    expect(table).toContain("group-hover:bg-accent/40");
  });
});

/* ------------------------------------------------------------------ */
/* Sorting                                                             */
/* ------------------------------------------------------------------ */

describe("readLeadSort", () => {
  it("defaults to name ascending", () => {
    expect(readLeadSort({})).toEqual({ key: "name", dir: "asc" });
    expect(DEFAULT_LEAD_SORT).toEqual({ key: "name", dir: "asc" });
  });

  /*
   * ⚠ THE PARAMETER IS THE COLUMN KEY, SO City / State IS `location`. The
   * column displays two fields and orders by one of them, and naming the
   * parameter after the COLUMN rather than the field is what keeps `?sort=` and
   * the Clear-all-able `?city=` FILTER from colliding in one URL.
   */
  it("reads a real column and direction", () => {
    expect(readLeadSort({ sort: "location", dir: "desc" })).toEqual({
      key: "location",
      dir: "desc",
    });
    expect(readLeadSort({ sort: "source", dir: "asc" })).toEqual({
      key: "source",
      dir: "asc",
    });
  });

  /* `city` is a FILTER parameter, not a column key — so it is not a sort. The
     two live in one query string and must not be read as each other. */
  it("does not mistake the city FILTER for the City / State column", () => {
    expect(readLeadSort({ sort: "city" })).toEqual(DEFAULT_LEAD_SORT);
    expect(readLeadSort({ city: "Surat" })).toEqual(DEFAULT_LEAD_SORT);
  });

  /* ⚠ From an address bar and a stale bookmark, so neither may be trusted. A
     column that deliberately does not sort is as invalid as one that does not
     exist — and neither may produce an unexplained order or throw. */
  it("falls back for a column that does not sort, or does not exist", () => {
    expect(readLeadSort({ sort: "mobile" })).toEqual(DEFAULT_LEAD_SORT);
    expect(readLeadSort({ sort: "email" })).toEqual(DEFAULT_LEAD_SORT);
    expect(readLeadSort({ sort: "registrationDate" })).toEqual(DEFAULT_LEAD_SORT);
    expect(readLeadSort({ sort: "nonsense" })).toEqual(DEFAULT_LEAD_SORT);
    expect(readLeadSort({ sort: ["location", "source"] })).toEqual(DEFAULT_LEAD_SORT);
  });

  it("falls back for a direction that is not asc or desc", () => {
    expect(readLeadSort({ sort: "location", dir: "sideways" })).toEqual({
      key: "location",
      dir: "asc",
    });
  });
});

describe("nextLeadSortDirection", () => {
  /* The active column reverses, which is what makes a second tap flip it. */
  it("reverses the active column", () => {
    expect(nextLeadSortDirection("location", { key: "location", dir: "asc" })).toBe(
      "desc",
    );
    expect(nextLeadSortDirection("location", { key: "location", dir: "desc" })).toBe(
      "asc",
    );
  });

  /* Every column here is text, so A–Z is what a reader means by sorting one. */
  it("starts any other column ascending", () => {
    expect(nextLeadSortDirection("city", { key: "name", dir: "desc" })).toBe("asc");
    expect(nextLeadSortDirection("source", DEFAULT_LEAD_SORT)).toBe("asc");
  });
});

describe("sortLeads", () => {
  const set = [
    lead({ id: "c", name: "Chandni", city: "Vadodara" }),
    lead({ id: "a", name: "Asha", city: "Surat" }),
    lead({ id: "b", name: "Binod", city: "Rajkot" }),
  ];

  it("orders ascending by the column's own field", () => {
    expect(ids(sortLeads(set, { key: "name", dir: "asc" }))).toEqual(["a", "b", "c"]);
    expect(ids(sortLeads(set, { key: "location", dir: "asc" }))).toEqual([
      "b",
      "a",
      "c",
    ]);
  });

  it("reverses for desc", () => {
    expect(ids(sortLeads(set, { key: "name", dir: "desc" }))).toEqual(["c", "b", "a"]);
    expect(ids(sortLeads(set, { key: "location", dir: "desc" }))).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  /*
   * ⚠ BLANKS LAST IN BOTH DIRECTIONS, which is the one rule that does not
   * reverse. Reversing them would put a screenful of em dashes at the top of a
   * descending sort, which is never what a reader asking for an order wants —
   * and it is the same choice `my_leads()` makes in SQL with `nulls last`.
   */
  it("keeps blanks last whichever way it is sorted", () => {
    const withBlanks = [
      lead({ id: "blank", city: null }),
      lead({ id: "surat", city: "Surat" }),
      lead({ id: "empty", city: "" }),
      lead({ id: "rajkot", city: "Rajkot" }),
    ];
    expect(ids(sortLeads(withBlanks, { key: "location", dir: "asc" }))).toEqual([
      "rajkot",
      "surat",
      "blank",
      "empty",
    ]);
    expect(ids(sortLeads(withBlanks, { key: "location", dir: "desc" }))).toEqual([
      "surat",
      "rajkot",
      "blank",
      "empty",
    ]);
  });

  /* Tie-broken by id, so the order is TOTAL and a re-render cannot reshuffle
     two leads from the same city under the reader. */
  it("is stable, by breaking ties on the id", () => {
    const tied = [
      lead({ id: "z", city: "Surat" }),
      lead({ id: "a", city: "Surat" }),
      lead({ id: "m", city: "Surat" }),
    ];
    expect(ids(sortLeads(tied, { key: "location", dir: "asc" }))).toEqual([
      "a",
      "m",
      "z",
    ]);
    // The same answer whichever way the values were asked for, since the values
    // are equal and only the tie-break applies.
    expect(ids(sortLeads(tied, { key: "location", dir: "desc" }))).toEqual([
      "a",
      "m",
      "z",
    ]);
  });

  it("sorts an application id by number rather than by character", () => {
    const apps = [
      lead({ id: "ten", applicationId: "APP-10" }),
      lead({ id: "two", applicationId: "APP-2" }),
    ];
    expect(ids(sortLeads(apps, { key: "applicationId", dir: "asc" }))).toEqual([
      "two",
      "ten",
    ]);
  });

  it("leaves the rows alone for a key that does not sort", () => {
    expect(ids(sortLeads(set, { key: "mobile", dir: "asc" } as LeadSort))).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  /* Does not mutate its input — the page reads `filtered` for the match count
     and `ordered` for the rows, and they must be the same set. */
  it("returns a new array and leaves the original order", () => {
    const sorted = sortLeads(set, { key: "name", dir: "asc" });
    expect(sorted).not.toBe(set);
    expect(ids(set)).toEqual(["c", "a", "b"]);
  });

  /* The whole row comes back, so the sixteen columns still have something to
     render — the same guarantee `filterLeads()` carries. */
  it("carries the whole row through", () => {
    const [first] = sortLeads(set, { key: "name", dir: "asc" });
    expect(first).toEqual(set[1]);
  });
});

/* ------------------------------------------------------------------ */
/* ⚠ SORTED BEFORE PAGINATED                                          */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE ONE THAT WOULD SHIP. Sorting the fifteen rows of one page orders each
 * page within itself and leaves the pages in their old order, so "sorted by
 * city" means the first fifteen names alphabetically, rearranged by city — and
 * page two starts again from a different letter. On a single page of test data
 * the two implementations are indistinguishable, which is why this uses more
 * rows than a page holds.
 */
describe("the sort is applied before the pagination", () => {
  /** Twenty leads, cities descending as the names ascend. */
  const many = Array.from({ length: 20 }, (_, index) =>
    lead({
      id: `id-${String(index).padStart(2, "0")}`,
      name: `Rep ${String(index).padStart(2, "0")}`,
      city: `City ${String(99 - index).padStart(2, "0")}`,
    }),
  );

  it("puts the globally-first rows on page one, not the page's own first", () => {
    const PER_PAGE = 15;
    const ordered = sortLeads(many, { key: "location", dir: "asc" });
    const firstPage = ordered.slice(0, PER_PAGE);

    // Sorted over everything: the lowest city is the LAST name, so it leads.
    expect(firstPage[0]?.id).toBe("id-19");
    expect(firstPage[0]?.city).toBe("City 80");

    /*
     * The bug, written out: sorting only the first page would have left the
     * first fifteen by original order and merely rearranged them, so page one
     * would start at "City 85" — the lowest city among the first fifteen — and
     * the four lower ones would be stranded on page two.
     */
    const pageThenSort = sortLeads(many.slice(0, PER_PAGE), {
      key: "location",
      dir: "asc",
    });
    expect(pageThenSort[0]?.city).toBe("City 85");
    expect(firstPage[0]?.city).not.toBe(pageThenSort[0]?.city);
  });

  it("carries the order across the page boundary", () => {
    const ordered = sortLeads(many, { key: "location", dir: "asc" });
    const lastOfPageOne = ordered[14]?.city ?? "";
    const firstOfPageTwo = ordered[15]?.city ?? "";
    expect(lastOfPageOne.localeCompare(firstOfPageTwo)).toBeLessThan(0);
  });

  /*
   * And the page does it in that order. Asserted by POSITION in the source,
   * because the two lines are both one-liners and swapping them is a one-token
   * change that no behavioural test of this file could see.
   */
  it("sorts and then slices, in the page", () => {
    /*
     * ⚠ COMMENTS STRIPPED, OR THE POSITIONS ARE READ OFF PROSE. The page's
     * `PER_PAGE` note mentions `auditWindow()` by name some nine thousand
     * characters before the call, so searching the raw text finds the sentence
     * and concludes the window is measured BEFORE the sort. Same trap
     * `lead-parse.test.ts` hit against `xlsx-read.ts`'s own header, and the
     * same fix: a position check has to look at code.
     */
    const code = page
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const sortAt = code.indexOf("sortLeads(filtered, sort)");
    const windowAt = code.indexOf("auditWindow(");
    const sliceAt = code.indexOf("ordered.slice(");
    expect(sortAt).toBeGreaterThan(-1);
    expect(windowAt).toBeGreaterThan(sortAt);
    expect(sliceAt).toBeGreaterThan(sortAt);
    // The window is measured over the ORDERED set, so the page count cannot
    // come from one array and the rows from another.
    expect(code).toContain("auditWindow(first(searchParams.page), ordered.length");
  });

  /* The printout sorts too, or the sheet is the right rows in the wrong
     sequence — a subtler version of a filter the printout ignores. */
  it("sorts the printout as well, and still does not page it", () => {
    const repPrint = src("app/(app)/leads/print/page.tsx");
    expect(repPrint).toContain("sortLeads(filterLeads(result.leads, filters), sort)");
    expect(repPrint).not.toContain("auditWindow");
  });
});

/* ------------------------------------------------------------------ */
/* The sort links                                                      */
/* ------------------------------------------------------------------ */

describe("leadSortHref", () => {
  const filters = emptyLeadFilters();

  it("points a fresh column at ascending", () => {
    expect(leadSortHref("location", filters, DEFAULT_LEAD_SORT)).toBe(
      "/leads?sort=location&dir=asc",
    );
  });

  it("points the active column at the opposite direction", () => {
    expect(leadSortHref("location", filters, { key: "location", dir: "asc" })).toBe(
      "/leads?sort=location&dir=desc",
    );
    expect(leadSortHref("location", filters, { key: "location", dir: "desc" })).toBe(
      "/leads?sort=location&dir=asc",
    );
  });

  /* Null is `SortHeaderLabel`'s signal to render plain text instead of a link,
     so an unsortable column needs no branch at the call site. */
  it("is null for a column that does not sort", () => {
    expect(leadSortHref("mobile", filters, DEFAULT_LEAD_SORT)).toBeNull();
    expect(leadSortHref("email", filters, DEFAULT_LEAD_SORT)).toBeNull();
    expect(leadSortHref("registrationDate", filters, DEFAULT_LEAD_SORT)).toBeNull();
  });

  /*
   * ⚠ A SORT LINK KEEPS THE FILTERS. Dropping them would make every header a
   * "show me everything, ordered" button — the reader's narrowing silently
   * undone by a click that promised only to reorder.
   */
  it("keeps the filters a reader has applied", () => {
    const narrowed = { ...emptyLeadFilters(), city: ["Surat", "Rajkot"], q: "asha" };
    expect(leadSortHref("source", narrowed, DEFAULT_LEAD_SORT)).toBe(
      "/leads?q=asha&city=Surat&city=Rajkot&sort=source&dir=asc",
    );
  });

  /*
   * ⚠ EVERY SORTABLE COLUMN ROUND-TRIPS — the same derivation guard Pass 1's
   * filter table has, for the same reason. A header writes a URL and the page
   * reads it back, so a column whose key is emitted but not recognised (or the
   * reverse) is a header that LOOKS like it sorts, navigates, and silently
   * lands on the default order. Nothing throws and the table still renders, so
   * only a loop over the whole table catches it.
   *
   * Both directions, because `nextLeadSortDirection()` produces `desc` only for
   * the active column and a reader's second tap is the commonest click there is.
   */
  it("round-trips every sortable column, both ways", () => {
    for (const column of LEAD_SORTABLE_COLUMNS) {
      for (const dir of ["asc", "desc"] as const) {
        const href = leadSortHref(column.key, emptyLeadFilters(), {
          key: column.key,
          // The active column reverses, so ask for the state whose NEXT is the
          // direction under test.
          dir: dir === "asc" ? "desc" : "asc",
        });
        expect(href, `${column.key} produced no sort link`).not.toBeNull();

        const query = new URLSearchParams((href as string).split("?")[1] ?? "");
        const read = readLeadSort(Object.fromEntries(query.entries()));
        expect(read, `${column.key} ${dir} did not survive the URL`).toEqual({
          key: column.key,
          dir,
        });
      }
    }
  });

  /* And the three that do not sort emit nothing, so there is no link to
     round-trip and no header pretending to be one. */
  it("emits no link for any unsortable column", () => {
    const sortable = new Set<string>(
      LEAD_SORTABLE_COLUMNS.map((column) => column.key),
    );
    for (const column of LEAD_COLUMNS) {
      if (sortable.has(column.key)) continue;
      expect(
        leadSortHref(column.key, emptyLeadFilters(), DEFAULT_LEAD_SORT),
        `${column.key} should not be sortable`,
      ).toBeNull();
    }
  });
});

describe("leadViewParams", () => {
  const filters = emptyLeadFilters();

  /* The default emits nothing, so a clean /leads has no query string and the
     common case keeps one cache key. */
  it("says nothing for the default order", () => {
    expect(leadViewParams(filters, DEFAULT_LEAD_SORT)).toEqual([]);
    expect(leadViewParams(filters)).toEqual([]);
    expect(leadViewHref(filters)).toBe("/leads");
  });

  it("carries a non-default order", () => {
    expect(leadViewParams(filters, { key: "location", dir: "desc" })).toEqual([
      ["sort", "location"],
      ["dir", "desc"],
    ]);
    // Name descending is not the default either, so it is carried.
    expect(leadViewParams(filters, { key: "name", dir: "desc" })).toEqual([
      ["sort", "name"],
      ["dir", "desc"],
    ]);
  });

  /*
   * ⚠ BOTH HALVES OF "WHAT AM I LOOKING AT", IN ONE ARRAY — the filters and the
   * order. Every link and every push on the screen is built from this, because
   * one built from the filters alone silently drops the sort: a rep who ordered
   * by city and then turned a page, printed, or ticked another filter would get
   * the default order back with nothing to say why.
   */
  /*
   * ⚠ `city: ["Surat"]` IS THE FILTER AND `sort: "source"` IS THE ORDER, in
   * one query string. The two namespaces share a URL and must not be read as
   * each other — which is why the sort parameter is `?sort=`/`?dir=` rather
   * than a column name used directly as a key.
   */
  it("carries the filters and the order together", () => {
    const narrowed = { ...emptyLeadFilters(), city: ["Surat"], q: "asha" };
    expect(leadViewParams(narrowed, { key: "source", dir: "desc" })).toEqual([
      ["q", "asha"],
      ["city", "Surat"],
      ["sort", "source"],
      ["dir", "desc"],
    ]);
  });

  /* `page` is never in here: a filter or a sort change resets to page one, and
     the printout has no pages. The pager appends it itself. */
  it("never carries a page", () => {
    const params = leadViewParams(emptyLeadFilters(), {
      key: "location",
      dir: "asc",
    });
    expect(params.map(([key]) => key)).not.toContain("page");
  });
});

/* ------------------------------------------------------------------ */
/* The shared sort header                                              */
/* ------------------------------------------------------------------ */

/**
 * ⚠ ONE DEFINITION OF THE AFFORDANCE, WHICH IS WHY IT WAS EXTRACTED. The
 * three-state indicator, the link-not-button decision and the ARIA wording
 * lived inside `activity-grid-table.tsx` as a private `headerLabel()`; this
 * table needed the same forty lines. Two copies is how one of them grows a
 * second opinion about what a sorted column looks like.
 */
describe("the shared sort header", () => {
  it("is reached by both tables through the one component", () => {
    expect(table).toContain('from "@/components/ui/sort-header"');
    expect(src("components/report/activity-grid-table.tsx")).toContain(
      'from "@/components/ui/sort-header"',
    );
  });

  /* The literal must live in one file only, the rule `review-filters.test.ts`
     applies to `CountLink`'s styling for the same reason. */
  it("holds the three-state icon logic nowhere else", () => {
    for (const icon of ["ChevronsUpDownIcon", "ArrowUpIcon", "ArrowDownIcon"]) {
      expect(sortHeader).toContain(icon);
      expect(table).not.toContain(icon);
      expect(src("components/report/activity-grid-table.tsx")).not.toContain(icon);
    }
  });

  /*
   * A LINK, not a button: the sort lives in the URL and these tables are
   * server-rendered, so a header NAVIGATES — which means it works with
   * JavaScript off, opens in a new tab, and can be sent to somebody.
   */
  it("navigates rather than handling a click", () => {
    expect(sortHeader).toContain("<Link");
    expect(sortHeader).not.toContain("onClick");
  });

  /* `aria-sort` belongs on the `<th>`, not on the control inside it. */
  it("puts aria-sort on the header cell", () => {
    expect(table).toContain("aria-sort={aria(");
    expect(sortHeader).toContain("export function sortHeaderAria");
  });

  /*
   * ⚠ `undefined` FOR AN UNSORTABLE COLUMN, NOT `"none"`. "none" announces a
   * column as "not sorted", which implies it could be — so Mobile, Email and
   * Registration Date would all advertise a control they do not have.
   */
  it("says nothing at all for a column that cannot be sorted", () => {
    expect(sortHeader).toContain("if (!sortKey || !sortable) return undefined");
  });
});

/* ------------------------------------------------------------------ */
/* The picker                                                          */
/* ------------------------------------------------------------------ */

describe("the column picker", () => {
  it("is the shared one, over the shared storage", () => {
    expect(table).toContain("ViewPicker");
    expect(table).toContain('useTableView("rep-leads"');
  });

  /* Desktop-only, the precedent being `institutes-browser.tsx`: it is the
     control for a table a rep scrolls sideways on a phone rather than tunes. */
  it("is desktop-only", () => {
    expect(table).toMatch(/hidden[^"]*md:flex/);
  });

  /* It offers the thirteen, never the three that must stay. */
  it("offers only the hideable columns", () => {
    expect(table).toContain("LEAD_HIDEABLE_COLUMNS.map");
  });

  /*
   * ⚠ EVERY COLUMN SHOWS UNTIL THE READER FOLDS ONE — THE SCREEN OPENS ON THE
   * SAME SIXTEEN THE PDF PRINTS.
   *
   * This asserted the opposite until the client compared the two. The page
   * computed `blankLeadColumns(leads)` and handed it over as `defaultHidden`,
   * which folded away every column blank across the rep's whole snapshot; on
   * live Meritto data that is the eight Format columns plus Program and
   * Admission, so `/leads` opened on seven or eight columns while
   * `/leads/print` rendered all sixteen unconditionally. The default was the
   * entire gap, and nothing on screen said it was there.
   *
   * The prop is GONE rather than passed `[]`, which is what this checks: an
   * always-empty argument is a default waiting to be filled in again, so the
   * table omits `useTableView()`'s third parameter altogether. The picker is
   * now the only thing that hides a lead column.
   *
   * ⚠ AND THESE LOOK FOR THE CALL, NOT THE WORD. Both files carry a comment
   * explaining why the default is gone — naming `blankLeadColumns` and
   * `defaultHidden` to say so — and a test that forbade the identifier anywhere
   * in the source would forbid the explanation with it. So each assertion looks
   * for the syntax of a USE: a call's open bracket, a JSX prop's `=`, a third
   * argument before the closing bracket.
   */
  it("opens on every column, with no blank-column default", () => {
    // The page neither computes a default nor passes one.
    expect(page).not.toContain("blankLeadColumns(");
    expect(page).not.toContain("defaultHidden=");
    expect(page).not.toMatch(/import\s*\{[^}]*\bblankLeadColumns\b/);
    // Nor does the table take or forward one: two arguments, not three.
    expect(table).toContain('useTableView("rep-leads", [...LEAD_COLUMN_KEYS])');
    expect(table).not.toMatch(/LEAD_COLUMN_KEYS\]\s*,\s*defaultHidden/);
    expect(table).not.toMatch(/^\s*defaultHidden[,:]/m);
  });
});
