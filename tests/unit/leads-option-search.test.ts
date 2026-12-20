import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SEARCHABLE_FROM,
  identityText,
  matchesSearch,
} from "@/components/leads/option-search-controls";

/**
 * The search box and the Select all / Deselect all pair that two long lists
 * grew at once: the rep picker on the admin's source-mapping table, and the
 * mask list on the leads upload form.
 *
 * ⚠ NOTHING PINNED EITHER OF THESE BEFORE THIS PASS. `leads-print.test.ts`
 * guards the REP's filter panel and its `FilterMultiSelect` in detail; the two
 * ADMIN controls had no test of their own at all, which is why this file is
 * net-new rather than three more cases bolted onto that one.
 *
 * TWO LAYERS, AND THE SPLIT IS THE USUAL BARGAIN THIS REPO STRIKES.
 * `matchesSearch()` and the eight-option threshold are pure and are called for
 * real below. The WIRING — which list is filtered, what Select all adds, what
 * Deselect all clears, that the "New" badge survives a search — needs a DOM to
 * prove by rendering, and this project has no DOM environment on purpose
 * (`vitest.config.mts` documents the split). So the wiring is asserted against
 * the source text, exactly as `capture-fields.test.ts` does for the camera
 * fallback and for the same reason: the checks that are cheap and actually
 * prevent the regression are worth more than the ones that are thorough and
 * do not exist.
 *
 * ⚠ WHAT THE SOURCE CHECKS ARE REALLY FOR is the pair of mistakes that read as
 * tidy-ups. Pointing a list's `.map()` back at the full option array instead of
 * the filtered one leaves a search field that types and does nothing; making
 * Deselect all spare the options a search has hidden leaves a selection the
 * reader cannot see and is about to save.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/** Comments explain the very things the negative assertions forbid. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const SHARED = "src/components/leads/option-search-controls.tsx";
const PICKER = "src/components/leads/rep-multi-select.tsx";
const UPLOAD = "src/components/leads/leads-upload-form.tsx";
const FILTER = "src/components/leads/filter-multi-select.tsx";

/* ------------------------------------------------------------------ */
/* The pure half                                                       */
/* ------------------------------------------------------------------ */

describe("the shared search test", () => {
  /*
   * ⚠ THE OPTION IS LOWER-CASED HERE; THE TERM IS LOWER-CASED ONCE BY THE HOOK.
   * That is `filter-multi-select.tsx`'s own contract, carried over unchanged —
   * the term is normalised a single time per keystroke rather than once per
   * option, which over four hundred sources is the difference between one
   * `toLowerCase()` and four hundred. These cases pass the term the way the hook
   * does, and the last one is what would catch someone "tidying" the asymmetry
   * away by lower-casing the option and not the term.
   */
  it("is case-insensitive in the option, with the term already normalised", () => {
    expect(matchesSearch("Priya Nair", "pri")).toBe(true);
    expect(matchesSearch("PRIYA NAIR", "nai")).toBe(true);
    expect(matchesSearch("Priya Nair", "nair ")).toBe(false);
    expect(matchesSearch("Priya Nair", "zz")).toBe(false);
  });

  it("normalises the term exactly once, in the hook", () => {
    expect(read(SHARED)).toContain("query.trim().toLowerCase()");
  });

  /* An empty term matches everything, which is what makes "Select all" with
     nothing typed mean the whole list rather than nothing at all. */
  it("matches every option when nothing is typed", () => {
    for (const option of ["Website", "Google Ads", ""]) {
      expect(matchesSearch(option, "")).toBe(true);
    }
  });

  it("reads a plain string list through identityText", () => {
    expect(identityText("Google Ads")).toBe("Google Ads");
  });
});

describe("the eight-option threshold", () => {
  /*
   * ⚠ ONE NUMBER FOR ALL THREE CONTROLS. `filter-multi-select.tsx` chose eight
   * first — a list that fits on screen is faster to read than to type into, and
   * a search box over Yes / No / NA can only get in the way — and the two new
   * lists import that decision rather than picking their own. This case is what
   * stops the shared constant and the rep panel's local one drifting apart,
   * which would mean the same-length list getting a search field on one screen
   * and not on another.
   */
  it("is eight, and is the same eight the rep's filter panel uses", () => {
    expect(SEARCHABLE_FROM).toBe(8);
    expect(read(FILTER)).toContain("const SEARCHABLE_FROM = 8");
  });

  it("is what the shared hook decides `searchable` from", () => {
    expect(read(SHARED)).toContain("options.length >= SEARCHABLE_FROM");
  });
});

/* ------------------------------------------------------------------ */
/* The shared component                                                */
/* ------------------------------------------------------------------ */

describe("the shared affordance is one component, used by both lists", () => {
  const shared = read(SHARED);

  it("exports the strip and the hook the two lists share", () => {
    expect(shared).toContain("export function OptionSearchControls");
    expect(shared).toContain("export function useOptionSearch");
    expect(shared).toContain("Select all");
    expect(shared).toContain("Deselect all");
  });

  /* ⚠ NEITHER LIST MAY GROW ITS OWN COPY. That is the whole reason this file
     exists rather than the same twenty lines appearing twice — a second copy is
     how one of the two lists ends up with a threshold, a placeholder or an
     Enter-handler the other does not have. */
  it("is where both lists get their search and their two buttons", () => {
    for (const path of [PICKER, UPLOAD]) {
      const source = read(path);
      expect(source, path).toContain(
        'from "@/components/leads/option-search-controls"',
      );
      expect(source, path).toContain("<OptionSearchControls");
      expect(source, path).toContain("useOptionSearch(");
      // No private re-implementation beside the shared one.
      expect(code(source), path).not.toContain("SEARCHABLE_FROM =");
      expect(code(source), path).not.toMatch(/toLowerCase\(\)\.includes\(/);
    }
  });

  /*
   * ⚠ ENTER IS SWALLOWED IN THE SEARCH FIELD. Both lists sit inside a card full
   * of buttons that write — Save reps on one, Replace all leads on the other —
   * so a stray Enter while narrowing a list must not submit the thing around
   * it. `filter-multi-select.tsx` made the same call for the same reason.
   */
  it("never lets Enter in the search field submit the form around it", () => {
    expect(shared).toContain('if (event.key === "Enter") event.preventDefault()');
  });

  /*
   * The two buttons are disabled rather than removed when they would do
   * nothing: a control that appears and disappears as the reader types moves
   * the row under the thumb that is about to tap the list below it.
   */
  it("disables the buttons rather than unmounting them", () => {
    expect(shared).toContain("disabled={disabled || selectAllDisabled}");
    expect(shared).toContain("disabled={disabled || deselectAllDisabled}");
  });

  /* It renders controls and reads nothing: no client, no table, no action. */
  it("stays a presentational control", () => {
    expect(code(shared)).toContain('"use client"');
    expect(code(shared)).not.toContain("createClient");
    expect(code(shared)).not.toContain('from("leads")');
  });
});

/* ------------------------------------------------------------------ */
/* The rep picker                                                      */
/* ------------------------------------------------------------------ */

describe("the rep mapping picker searches and selects in bulk", () => {
  const picker = read(PICKER);

  /*
   * ⚠ THE LIST RENDERS THE FILTERED REPS, NOT `reps`. Mapping the full array
   * while a term is typed is the one way this change could ship broken and look
   * fine: the search field accepts text, the list does not move, and nothing
   * errors.
   */
  it("renders the reps the search left visible", () => {
    expect(picker).toContain("search.visible.map((rep)");
    expect(code(picker)).not.toContain("reps.map((rep) => (");
  });

  /*
   * ⚠ SELECT ALL IS A UNION WITH WHAT IS ALREADY TICKED, OVER THE VISIBLE REPS
   * ONLY. Over `reps` it would ignore the search and tick the whole team from a
   * button sitting under three visible rows; as a REPLACEMENT it would silently
   * untick a rep the search has hidden, from a button labelled "select".
   */
  it("selects every rep the search matches, keeping the ticks already there", () => {
    expect(picker).toContain("const next = new Set(repIds);");
    expect(picker).toContain("for (const rep of search.visible) next.add(rep.id);");
    // Emitted in the list's own order, so a saved mapping does not depend on
    // how the admin got there.
    expect(picker).toContain(
      "onChange(reps.filter((rep) => next.has(rep.id)).map((rep) => rep.id));",
    );
  });

  /* ⚠ AND DESELECT ALL CLEARS THE LOT, hidden ticks included — the same
     affordance as `FilterMultiSelect`'s Clear. Sparing the hidden ones would
     leave a mapping the admin cannot see and is about to press Save against. */
  it("deselects everything, not just what is on screen", () => {
    expect(picker).toContain("const deselectAll = () => onChange([]);");
  });

  /* Disabled when they would do nothing, which is also what proves Select all
     is measured against the VISIBLE list rather than the whole one. */
  it("disables each button when it has nothing to do", () => {
    expect(picker).toContain("search.visible.every((rep) => selected.has(rep.id))");
    expect(picker).toContain("deselectAllDisabled={repIds.length === 0}");
  });

  /* Opening starts with the whole list rather than last time's search. */
  it("clears the term when the popover opens", () => {
    expect(picker).toContain("if (open) search.reset();");
  });

  /*
   * ⚠ THE CONTRACT WITH `source-mapping-panel.tsx` IS UNCHANGED. It holds rep
   * IDS and hands them to `setSourceReps()`; a picker that started emitting
   * `RepOption`s or a Set would type-error there, but one that emitted them in
   * a different SHAPE of array would not, so the signature is pinned here.
   */
  it("still takes and emits plain rep ids", () => {
    expect(picker).toContain("repIds: string[];");
    expect(picker).toContain("onChange: (next: string[]) => void;");
    expect(read("src/components/leads/source-mapping-panel.tsx")).toContain(
      "onChange={setRepIds}",
    );
  });

  /*
   * ⚠ NO "All reps" OPTION, STILL. The header explains why at length: it would
   * be a mapping `lead_source_reps` cannot store, and would quietly exclude the
   * rep hired next week. Select all is not that — it expands to the ids on
   * screen at the moment it is tapped — so the absence has to be asserted
   * separately from the presence of the button.
   */
  it("offers no all-reps sentinel", () => {
    expect(code(picker)).not.toContain("All reps");
    expect(code(picker)).not.toContain("__all__");
  });

  /* 44px rows: these are tapped on a phone, and the row got shorter than the
     project's minimum at some point without anyone noticing. */
  it("keeps a 44px row and truncates a long name", () => {
    expect(picker).toContain("min-h-11");
    // Comments stripped: the note beside the class names the 40px it replaced.
    expect(code(picker)).not.toContain("min-h-10");
    expect(picker).toContain('<span className="truncate">{rep.name}</span>');
  });
});

/* ------------------------------------------------------------------ */
/* The upload form's mask list                                         */
/* ------------------------------------------------------------------ */

describe("the upload form's mask list searches and selects in bulk", () => {
  const upload = read(UPLOAD);

  /* ⚠ INLINE, NOT A POPOVER. This is the last screen before an irreversible
     Replace, so what is about to be hidden has to be readable without opening
     anything. */
  it("stays an inline list rather than becoming a popover", () => {
    expect(upload).toContain("<ul");
    expect(code(upload)).not.toContain("PopoverTrigger");
    expect(code(upload)).not.toContain("SheetContent");
  });

  /* The same trap as the picker's: a list mapped off the parsed array ignores
     the search field above it. */
  it("renders the sources the search left visible", () => {
    expect(upload).toContain("search.visible.map((source)");
    expect(code(upload)).not.toContain("stage.parsed.sources.map((source)");
  });

  it("masks every source the search matches, keeping the ticks already there", () => {
    expect(upload).toContain(
      "setMasked((current) => new Set([...current, ...search.visible]))",
    );
  });

  it("unmasks everything, not just what is on screen", () => {
    expect(upload).toContain("const unmaskAll = () => setMasked(new Set());");
  });

  it("disables each button when it has nothing to do", () => {
    expect(upload).toContain("search.visible.every((source) => masked.has(source))");
    expect(upload).toContain("deselectAllDisabled={masked.size === 0}");
  });

  /*
   * ⚠ THE "New" BADGE IS READ FROM THE CATALOGUE, NOT FROM THE VISIBLE LIST.
   * It is the only thing on screen telling an admin that a source has never
   * been seen before, and a badge computed from anything the search touches
   * would have stopped appearing the moment somebody typed.
   */
  it("keeps the New badge on a filtered row", () => {
    expect(upload).toContain("!known.has(source) && (");
    expect(upload).toContain('<Badge variant="warning">New</Badge>');
    expect(upload).toContain("const known = new Set(knownSources);");
  });

  /* Every control in the list is disabled while the Replace is in flight, the
     two new buttons included — the write is destructive and not reversible. */
  it("disables the whole strip while saving", () => {
    expect(upload).toContain("disabled={saving}");
    expect(upload).toMatch(/<OptionSearchControls[\s\S]*?disabled=\{saving\}/);
  });

  /*
   * ⚠ A NEW FILE IS A NEW SOURCE LIST, SO THE TERM IS CLEARED. Otherwise last
   * file's search narrows this one, and a term that matches nothing in the new
   * list reads as an upload that found no sources at all.
   */
  it("clears the term when a file is read and when starting again", () => {
    const resets = upload.match(/search\.reset\(\);/g) ?? [];
    expect(resets.length).toBe(2);
  });

  /*
   * ⚠ WHAT IS TICKED OUT OF SIGHT IS SAID OUT LOUD. The ticks decide whether
   * four hundred phone numbers reach a rep, and the button under them is
   * irreversible — so a masked source hidden by a search is counted on screen
   * rather than left to be discovered afterwards.
   */
  it("says how many ticked sources the search is hiding", () => {
    expect(upload).toContain("hiddenMaskedCount");
    expect(upload).toContain("will still be masked");
  });

  /* The file still never leaves the browser, and Replace still says what it
     does — this pass added three controls and must not have touched either. */
  it("leaves the upload's own rules intact", () => {
    /*
     * ⚠ THE CALL IS `replaceAll(...)` RATHER THAN `replaceLeads(...)` SINCE THE
     * CHUNKED UPLOAD (migration 0092), AND WHAT THIS TEST IS ABOUT HAS NOT
     * MOVED. The arguments are the point: the PARSED ROWS and the mask as a
     * list of SOURCE NAMES. A single `replaceLeads()` call could not carry a
     * large file at all — the rows went up as one Server Action body and Next
     * caps one at 1 MB, which the nineteen-column shape reaches at about 2,200
     * rows — so the button now hands the same two things to a loop that stages
     * them in slices and commits once. Pinned by ARGUMENTS, so a future
     * refactor that reintroduced a per-row masked flag, or that posted the file
     * instead of the rows, still fails here.
     */
    expect(upload).toContain("replaceAll(stage.parsed.rows, [...masked])");
    expect(upload).toContain("Replace all leads with these");

    /*
     * ⚠ THE FILE NEVER LEAVES THE BROWSER, AND THIS NOW HAS TO BE SAID
     * PROPERLY. It read `not.toContain("createClient")`, which was a proxy for
     * the rule and has stopped being one: the form builds a browser Supabase
     * client deliberately, because the staged SLICES go straight to
     * `lead_upload_chunks` rather than through a per-slice server action — two
     * walls, the Worker isolate's 128 MB and the edge's 403 on a ~322-request
     * burst, and no chunk size satisfies both. What must stay true is the thing
     * the proxy stood for: the ROWS are posted and the FILE is not. No bucket,
     * no path convention, no retention question, and no raw spreadsheet full of
     * phone numbers sitting in object storage waiting to be forgotten about.
     */
    const body = code(upload);
    expect(body).not.toContain(".storage");
    expect(body).not.toContain(".upload(");
    expect(body).not.toContain("FormData");
    // And what it does send is the parsed rows, a slice at a time.
    expect(body).toContain("stageSliceDirect(supabase, batchId, slice, index)");
  });
});

/* ------------------------------------------------------------------ */
/* The source-mapping table's row filter                               */
/* ------------------------------------------------------------------ */

describe("the source-mapping table filters its rows by name", () => {
  const panel = read("src/components/leads/source-mapping-panel.tsx");

  /*
   * ⚠ THE SAME HOOK, DELIBERATELY WITHOUT THE STRIP AROUND IT. The panel needs
   * the query state and the one substring test — so the admin's two lead
   * screens normalise a term identically — but Select all / Deselect all mean
   * nothing over table rows, so `OptionSearchControls` itself is not used here.
   * Both halves are asserted: a future tidy-up that "completed" the reuse would
   * put two inert bulk buttons over a table.
   */
  it("borrows the hook and not the bulk-select strip", () => {
    expect(panel).toContain('from "@/components/leads/option-search-controls"');
    expect(panel).toContain("useOptionSearch(ordered, sourceName)");
    expect(code(panel)).not.toContain("<OptionSearchControls");
    expect(code(panel)).not.toMatch(/toLowerCase\(\)\.includes\(/);
  });

  /*
   * ⚠ `toText` MUST BE MODULE-LEVEL. It is in the memo's dependency list, so an
   * inline arrow is a fresh closure every render and the filter recomputes on
   * each one — and `ordered` has to be memoised for the same reason, since a
   * fresh array every render defeats the memo from the other side.
   */
  it("passes a stable selector over a memoised list", () => {
    expect(panel).toContain("const sourceName = (source: LeadSourceRow) => source.name;");
    expect(panel).toContain("const ordered = useMemo(");
    expect(panel).toContain("[sources],");
  });

  /* The trap this pass could have shipped: a search field that types and does
     nothing because the body still maps the full list. */
  it("renders the sources the search left visible", () => {
    expect(panel).toContain("sourceSearch.visible.map((source) => (");
    expect(code(panel)).not.toContain("ordered.map((source) => (");
    expect(panel).toContain("No source matches that.");
  });

  /*
   * ⚠ THE "no rep mapped" BANNER IS COUNTED OFF THE FULL LIST. It warns about
   * leads nobody can see; computed off the filtered rows it would fall to zero
   * as the admin searched for something else, reading as the problem having
   * been fixed.
   */
  it("counts the unmapped banner off every source, not the filtered ones", () => {
    expect(panel).toContain("const unmapped = ordered.filter(");
    expect(code(panel)).not.toContain("sourceSearch.visible.filter(");
  });

  /* Same reason as the other two lists: this field sits in a card full of Save
     reps and Retire buttons. */
  it("never lets Enter in the field submit the row actions around it", () => {
    expect(panel).toContain('if (event.key === "Enter") event.preventDefault();');
  });
});
