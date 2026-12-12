import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SEARCHABLE_FROM,
  matchesSearch,
} from "@/components/leads/option-search-controls";
import {
  selectVisibleReps,
  summariseReps,
  toggleRepId,
  type RepFilterOption,
} from "@/components/report/rep-filter-select";

/**
 * The Daily Field Activity report's Representative filter — a searchable,
 * ID-KEYED multi-select.
 *
 * ⚠ THE CASE THIS FILE EXISTS FOR IS TWO REPS WITH THE SAME NAME. That is an
 * ordinary thing in a five-campus team, and it is exactly what
 * `FilterMultiSelect` could not express: its whole API is `options: string[]`
 * / `selected: string[]` over the VALUES, because a lead's City column holds
 * strings and a city is its own identity. Two Priya Sharmas under that shape
 * share one `key`, one `aria-selected` and one tick, so ticking either appears
 * to tick both and the URL cannot say which was meant. Every case below is
 * written with the duplicate pair present, so a regression to name-keying
 * fails here rather than on a client's screen.
 *
 * TWO LAYERS, AND THE SPLIT IS THE BARGAIN THIS REPO ALREADY STRIKES.
 * `summariseReps()`, `toggleRepId()` and `selectVisibleReps()` are module
 * functions and are CALLED for real below — that is why they were lifted out
 * of the hook. The WIRING (which list the rows map over, which shell renders
 * at which width, that the popover does not close on a tick) needs a DOM to
 * prove by rendering, and this project has no DOM environment on purpose
 * (`vitest.config.mts` documents the split), so that half is asserted against
 * the source text exactly as `leads-option-search.test.ts` and
 * `capture-fields.test.ts` do.
 *
 * ⚠ WHAT THE SOURCE CHECKS ARE REALLY FOR is the pair of mistakes that read as
 * tidy-ups: pointing the row `.map()` back at the full option array instead of
 * the filtered one, which leaves a search field that types and does nothing;
 * and keying a row on the name because it is shorter than `rep.id`.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/** Comments explain the very things the negative assertions forbid. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const CONTROL = "src/components/report/rep-filter-select.tsx";
const FILTERS = "src/components/report/field-activity-filters.tsx";
const SHARED = "src/components/leads/option-search-controls.tsx";
const LEAD_FILTER = "src/components/leads/filter-multi-select.tsx";

const control = read(CONTROL);
const filters = read(FILTERS);

/**
 * ⚠ TWO PRIYA SHARMAS, ON PURPOSE, AND THEY ARE NOT ADJACENT. One sits between
 * them, so a bug that collapsed the pair by name would show up as the wrong
 * ORDER as well as the wrong set.
 */
const REPS: RepFilterOption[] = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Aarav Mehta" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Priya Sharma" },
  { id: "33333333-3333-4333-8333-333333333333", name: "Rahul Nair" },
  { id: "44444444-4444-4444-8444-444444444444", name: "Priya Sharma" },
];

const [AARAV, PRIYA_A, RAHUL, PRIYA_B] = REPS.map((rep) => rep.id);

/* ------------------------------------------------------------------ */
/* Identity is the id, never the name                                  */
/* ------------------------------------------------------------------ */

describe("two reps with the same name tick independently", () => {
  it("ticks one Priya without ticking the other", () => {
    const first = toggleRepId(REPS, [], PRIYA_A);
    expect(first).toEqual([PRIYA_A]);
    expect(first).not.toContain(PRIYA_B);
  });

  it("holds both when both are ticked, and un-ticks them one at a time", () => {
    const both = toggleRepId(REPS, [PRIYA_A], PRIYA_B);
    expect(both).toEqual([PRIYA_A, PRIYA_B]);

    // Un-ticking the second leaves the first, which a name key could not do.
    expect(toggleRepId(REPS, both, PRIYA_B)).toEqual([PRIYA_A]);
    expect(toggleRepId(REPS, both, PRIYA_A)).toEqual([PRIYA_B]);
  });

  /**
   * ⚠ NAMED WHEN ONE IS TICKED — and with a duplicate pair that name is
   * genuinely ambiguous on screen. It is still the right thing to show: the
   * reader picked a ROW, and the trigger repeats the row's label. The id is
   * what the URL and the RPC carry, and this is the one place a name appears
   * at all.
   */
  it("names a single selection and counts a plural one", () => {
    expect(summariseReps(REPS, [PRIYA_B])).toBe("Priya Sharma");
    expect(summariseReps(REPS, [PRIYA_A, PRIYA_B])).toBe(
      "2 Representatives Selected",
    );
    expect(summariseReps(REPS, REPS.map((r) => r.id))).toBe(
      "4 Representatives Selected",
    );
  });
});

/* ------------------------------------------------------------------ */
/* Empty is the default, and it means everyone                         */
/* ------------------------------------------------------------------ */

describe("an empty selection reads as All Representatives", () => {
  /**
   * ⚠ NEVER "0 selected", AND NEVER AN EMPTY REPORT. The grid with no rep
   * filter is the whole team — the RPC's `cardinality(p_reps) = 0` clause and
   * `repsParam()`'s null are the database and data-layer halves of this same
   * sentence, and the trigger is where a reader is told.
   */
  it("says so with nothing ticked", () => {
    expect(summariseReps(REPS, [])).toBe("All Representatives");
  });

  it("comes back to it when the last tick is removed", () => {
    expect(summariseReps(REPS, toggleRepId(REPS, [RAHUL], RAHUL))).toBe(
      "All Representatives",
    );
  });

  /**
   * An id whose rep is no longer in the list — reassigned, retired, or
   * narrowed away by the Campus filter — must not render as
   * "1 Representatives Selected", which reads like a bug.
   */
  it("counts a single unknown id rather than mis-pluralising it", () => {
    expect(summariseReps(REPS, ["55555555-5555-4555-8555-555555555555"])).toBe(
      "1 Representative Selected",
    );
  });

  /** A rep with no name on their profile is still a row that can be ticked. */
  it("falls back to the house wording for a nameless rep", () => {
    const nameless = [{ id: AARAV, name: "" }];
    expect(summariseReps(nameless, [AARAV])).toBe("Unnamed member");
  });
});

/* ------------------------------------------------------------------ */
/* Select all respects the search; Deselect all does not                */
/* ------------------------------------------------------------------ */

describe("Select all means the reps on screen", () => {
  /** What the popover is actually showing, computed the way the hook does. */
  const visible = (query: string) =>
    REPS.filter((rep) => matchesSearch(rep.name, query.trim().toLowerCase()));

  it("ticks every rep when nothing is typed", () => {
    expect(selectVisibleReps(REPS, [], visible(""))).toEqual([
      AARAV,
      PRIYA_A,
      RAHUL,
      PRIYA_B,
    ]);
  });

  /**
   * ⚠ THE SEARCH, NOT THE WHOLE LIST — and with a duplicate name this is also
   * the case that proves the search matches on the NAME while the selection is
   * by id: "pri" shows two rows and ticks two different ids.
   */
  it("ticks only the matches when a search is typed", () => {
    expect(selectVisibleReps(REPS, [], visible("pri"))).toEqual([
      PRIYA_A,
      PRIYA_B,
    ]);
    expect(selectVisibleReps(REPS, [], visible("nair"))).toEqual([RAHUL]);
  });

  /**
   * ⚠ A UNION, NOT A REPLACEMENT. A rep ticked before the search was typed must
   * not be dropped by a button labelled "select" — and the result comes back in
   * the rep list's order rather than the order they were ticked, so two readers
   * who pick the same people get the same URL.
   */
  it("adds to what is already ticked, in list order", () => {
    expect(selectVisibleReps(REPS, [RAHUL], visible("aarav"))).toEqual([
      AARAV,
      RAHUL,
    ]);
  });

  it("matches case-insensitively, as every other list in the app does", () => {
    expect(selectVisibleReps(REPS, [], visible("PRIYA"))).toEqual([
      PRIYA_A,
      PRIYA_B,
    ]);
  });

  /**
   * ⚠ IDS THE CURRENT LIST DOES NOT HOLD SURVIVE. The Campus and Team Lead
   * filters narrow the options, so a reader who ticked two reps and then
   * changed campus has a selection they cannot see — but they did not ask to
   * lose it, and dropping it on their next tick would quietly WIDEN the report
   * they are about to apply. Clear is how a selection goes away.
   */
  it("keeps a ticked id that has been narrowed out of the options", () => {
    const narrowed = REPS.slice(0, 2);
    const stale = "99999999-9999-4999-8999-999999999999";
    expect(toggleRepId(narrowed, [stale], AARAV)).toEqual([AARAV, stale]);
    expect(selectVisibleReps(narrowed, [stale], narrowed)).toEqual([
      AARAV,
      PRIYA_A,
      stale,
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* The wiring, read from the source                                     */
/* ------------------------------------------------------------------ */

describe("the control is built from the shared pieces, not a fourth copy", () => {
  /**
   * ⚠ THE SEARCH BOX AND THE TWO BUTTONS ARE `option-search-controls.tsx`'s —
   * the same ones the lead-source rep picker and the upload form's mask list
   * use. So this filter and the rep's own lead panel cannot disagree about when
   * a list is long enough to deserve a search field.
   */
  it("uses useOptionSearch and OptionSearchControls", () => {
    expect(control).toContain('from "@/components/leads/option-search-controls"');
    expect(control).toContain("useOptionSearch(options, repName)");
    expect(control).toContain("<OptionSearchControls");
    expect(control).toContain("onSelectAll={shell.selectAllVisible}");
    expect(control).toContain("onDeselectAll={shell.deselectAll}");
    // The threshold is the shared one, never re-stated as a number here.
    expect(code(control)).not.toMatch(/SEARCHABLE_FROM\s*=/);
    expect(SEARCHABLE_FROM).toBe(8);
  });

  /**
   * ⚠ `toText` MUST BE A MODULE-LEVEL CONST, never an inline arrow:
   * `useOptionSearch()` keeps it in its memo's dependency list, so a fresh
   * closure per render would re-filter the list on every render.
   */
  it("passes a stable toText to the hook", () => {
    expect(control).toMatch(/^const repName = \(rep: RepFilterOption\) => rep\.name;$/m);
    expect(control).not.toMatch(/useOptionSearch\([^)]*\(rep\) =>/);
  });

  /**
   * ⚠ `FilterMultiSelect` IS NEITHER REUSED NOR EDITED. Five callers on the
   * rep's lead-filter panel depend on its string-keyed API; widening it to
   * "strings or objects" would make one component answer to two kinds of
   * identity. This is the assertion that stops the next pass from "unifying"
   * them.
   */
  it("does not import FilterMultiSelect, and leaves it string-keyed", () => {
    /*
     * `code()`, not the raw source: the control's own prose NAMES
     * `filter-multi-select.tsx` at length — which is the point, since the
     * reason it was not reused is the thing worth writing down — and a
     * substring check cannot tell a comment from an import.
     */
    expect(code(control)).not.toContain("filter-multi-select");
    const lead = read(LEAD_FILTER);
    expect(lead).toContain("options: string[]");
    expect(lead).toContain("selected: string[]");
    expect(lead).not.toContain("RepFilterOption");
  });

  it("rows are keyed and toggled by id, never by name", () => {
    expect(control).toContain("key={rep.id}");
    expect(control).toContain("data-rep-id={rep.id}");
    expect(control).toContain("toggle(rep.id)");
    const body = code(control);
    expect(body).not.toContain("key={rep.name}");
    expect(body).not.toContain("toggle(rep.name)");
  });

  /**
   * ⚠ THE ROWS MAP OVER THE FILTERED LIST. Pointing this back at `options`
   * leaves a search field that types and does nothing — the regression
   * `leads-option-search.test.ts` names for the other two lists.
   */
  it("renders the filtered list, not the full one", () => {
    expect(control).toContain("visible={shell.search.visible}");
    expect(control).toContain("visible.map((rep)");
    expect(code(control)).not.toContain("options.map((rep)");
  });

  /**
   * ⚠ IT DOES NOT CLOSE ON A CHOICE. Comparing three reps is one action, and a
   * panel that shut after the first would make the second and third cost two
   * taps each. Asserted as "the toggle does not touch the open state" — Radix
   * still closes it on Escape, a click outside or the trigger.
   */
  it("stays open while reps are ticked", () => {
    expect(control).toContain(
      "(id: string) => onChange(toggleRepId(options, selected, id))",
    );
    expect(code(control)).not.toMatch(/toggle[\s\S]{0,200}setOpen\(false\)/);
  });

  /**
   * ⚠ BOTH SHELLS RENDER AND ONE IS `display: none`. A media-query hook reads
   * the viewport on the client only, so the server would render one branch and
   * the client might immediately swap to the other — a hydration mismatch on a
   * control that is often the first thing tapped. `combobox.tsx` and
   * `filter-multi-select.tsx` both make this call; so does this.
   */
  it("splits desktop and mobile with CSS, not a hook", () => {
    expect(control).toContain('className="md:hidden"');
    expect(control).toContain('className="hidden md:block"');
    expect(control).toContain("<Popover");
    expect(control).toContain('<SheetContent\n        side="bottom"');
    // The bottom sheet's height has to match SheetContent's own data-variant,
    // or tailwind-merge keeps both and the variant wins — see the control.
    expect(control).toContain("data-[side=bottom]:h-[80svh]");
    expect(control).not.toMatch(/useMediaQuery|matchMedia|window\.inner/);
  });

  /** Nothing in here reads a clock, a router or the database. */
  it("is presentation only", () => {
    for (const forbidden of [
      'from "@/lib/dates"',
      'from "next/navigation"',
      'from "next/link"',
      "@/lib/supabase",
    ]) {
      expect(control, forbidden).not.toContain(forbidden);
    }
  });

  /**
   * ⚠ SELECT ALL RESPECTS THE SEARCH; DESELECT ALL CLEARS THE LOT. The
   * asymmetry is the shared contract `option-search-controls.tsx` states, and
   * it is stated there rather than re-derived here.
   */
  it("keeps the shared asymmetry between Select all and Deselect all", () => {
    expect(control).toContain("search.visible");
    expect(control).toContain("onChange([])");
    expect(read(SHARED)).toMatch(
      /SELECT ALL RESPECTS THE SEARCH; DESELECT ALL DOES NOT/,
    );
  });
});

/* ------------------------------------------------------------------ */
/* How the filter bar uses it                                          */
/* ------------------------------------------------------------------ */

describe("the filter bar applies the selection on the button, as one comma list", () => {
  /**
   * ⚠ APPLY, NOT ON CHANGE. Ticking a rep must not refetch a 95-column table,
   * which is why this bar has an Apply at all — and comparing three reps is
   * three ticks, so applying on change would be three full reloads to ask one
   * question.
   */
  it("holds the selection as draft state until Apply", () => {
    expect(filters).toContain("useState<string[]>(repIds)");
    expect(filters).toContain("selected={draftReps}");
    expect(filters).toContain("onChange={setDraftReps}");
    expect(filters).toContain("reps: draftReps");
    // The single <Select> it replaced is gone.
    expect(filters).not.toContain("setDraftRep(");
    expect(filters).not.toContain("All reps");
  });

  /**
   * ⚠ ONE SPELLING OF THE DEFAULT. `joinRepIds()` returns null for an empty
   * selection and the bar's `set()` deletes a blank value, so "All
   * Representatives" leaves `fa_rep` off the URL entirely rather than writing
   * `fa_rep=` — which the page and both export routes would then have to agree
   * about, and one of those readings blanks the grid.
   */
  it("writes fa_rep as a comma list, and omits it when nothing is ticked", () => {
    expect(filters).toContain('set("fa_rep", joinRepIds(next.reps) ?? "")');
    expect(filters).toContain('joinRepIds,');
    expect(filters).not.toMatch(/set\("fa_rep", draftReps\.join/);
  });

  /** Clear resets the selection with everything else on the bar. */
  it("clears the selection along with the other filters", () => {
    expect(filters).toContain("setDraftReps([])");
    expect(filters).toContain("reps: [],");
  });

  /**
   * "Clear 2 filters" counts the CONTROLS a reader narrowed by, not the values
   * inside them — three ticked reps are one filter, not three.
   */
  it("counts the rep filter once however many reps are in it", () => {
    expect(filters).toContain("repIds.length > 0 ? 1 : 0");
  });
});
