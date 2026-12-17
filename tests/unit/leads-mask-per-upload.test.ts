import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Masking is a decision about ONE upload, and it must not survive to the next.
 *
 * THE BUG THIS FILE EXISTS FOR. The upload form used to mount its per-source
 * ticks from a `maskedSources` prop — the sources the LIVE snapshot had masked
 * — and `handleFile()` PRUNED that set to the newly parsed sources instead of
 * clearing it. So a source present in both files kept its tick, and masking
 * became sticky: once masked, every later upload re-masked it with nobody
 * deciding anything. An admin who ticked nothing still shipped a snapshot with
 * four hundred phone numbers withheld, and the reps' Phone and Email columns
 * read "Hidden" for a reason no screen could explain. The list is height-capped
 * and scrolled, so the carried ticks were not necessarily even visible.
 *
 * ⚠ THE SERVER HALF WAS NEVER WRONG AND IS NOT TOUCHED. `replace_leads()`
 * writes `r.source_name is not null and r.source_name = any (v_masked)`
 * (migration 0081), and `= any ('{}')` is false — an empty list already means
 * "mask nothing". `my_leads()` blanks `email` and `mobile` off the row's own
 * flag and nothing else. The whole defect was the browser deciding to send a
 * list the admin had not asked for, so the whole fix is in the form.
 *
 * ⚠ WHY SOURCE-LEVEL, the bargain `capture-fields.test.ts` and
 * `leads-option-search.test.ts` both strike and state: proving this by
 * rendering needs a DOM, and this project has no DOM environment on purpose
 * (`vitest.config.mts` documents the split). The regression here is a one-line
 * edit — seeding the state from a prop, or restoring the prune — so pinning
 * those exact lines is what actually prevents it. The pure half at the foot
 * exercises the Set-to-payload contract those lines perform.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

/** Comments explain the very things the negative assertions forbid. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const UPLOAD = "src/components/leads/leads-upload-form.tsx";
const MANAGE = "src/app/(app)/leads/manage/page.tsx";
const PANEL = "src/components/leads/source-mapping-panel.tsx";

/* ------------------------------------------------------------------ */
/* Nothing is ticked until the admin ticks it                          */
/* ------------------------------------------------------------------ */

describe("the upload form starts every upload with nothing masked", () => {
  const upload = read(UPLOAD);

  it("mounts the tick set empty rather than from the live snapshot", () => {
    expect(upload).toContain(
      "const [masked, setMasked] = useState<Set<string>>(new Set());",
    );
    expect(code(upload)).not.toContain("new Set(maskedSources)");
  });

  /*
   * ⚠ THE PROP IS GONE, NOT PASSED EMPTY. An always-empty argument is a default
   * waiting to be filled in again — the same call `6be3275` made when it
   * removed `defaultHidden` from the rep's leads table rather than passing [].
   *
   * ⚠ THE SIGNATURE WAS PINNED AS A LITERAL AND HAD TO BE WIDENED FOR 0096,
   * which added `savedOverrides` — the remembered column mapping. Naming BOTH
   * props rather than loosening to a `not.toContain` is the point: the whole
   * value of this case is that adding a prop to this form is a decision
   * somebody writes a sentence about, because the last prop it had made masking
   * sticky and hid four hundred phone numbers.
   *
   * ⚠ AND THE TWO PROPS ARE NOT THE SAME KIND OF THING, which is why one came
   * back while the other stayed gone. `maskedSources` was a decision about ONE
   * UPLOAD seeded from stored state — the admin ticks who to hide, and carrying
   * last time's answer forward meant nobody decided. `savedOverrides` is a fact
   * about the EXPORT's column names, which does not change between uploads and
   * is exactly the thing worth remembering; and it cannot go sticky in the same
   * way, because every column it pre-fills is rendered on the confirm screen
   * with a dropdown beside it, every time. `lead-header-mapping.test.ts` is
   * where that visibility is pinned.
   */
  it("takes the overrides prop and still no masked-sources prop", () => {
    expect(code(upload)).not.toContain("maskedSources");
    expect(upload).toContain(
      "}: {\n  knownSources: string[];\n  savedOverrides: Record<string, LeadField | null>;\n}) {",
    );
  });

  /*
   * ⚠ WHAT THE NEW PROP MAY NOT DO: seed a tick. The regression this file
   * guards against is masking state coming from the server, and 0096 put a
   * second server-sent prop in the same component — so the cheapest way for the
   * old bug to come back is now somebody deriving a mask from the overrides.
   */
  it("never lets the overrides touch the mask set", () => {
    expect(code(upload)).not.toContain("setMasked(new Set(savedOverrides");
    expect(code(upload)).not.toMatch(/savedOverrides[^\n]*masked/i);
  });

  /*
   * A new file is a new decision. Pinned as the whole statement, because the
   * regression is the prune coming back: a loop that keeps `current.has(source)`
   * looks like housekeeping and silently restores the carry-over.
   */
  it("clears the ticks when a file is parsed, rather than pruning them", () => {
    expect(upload).toContain("setMasked(new Set());");
    expect(code(upload)).not.toContain("if (current.has(source)) next.add(source)");
  });

  /*
   * ⚠ THE SUBMIT IS UNCHANGED AND MUST STAY SO. It sends the ticks as SOURCE
   * NAMES — resolving which rows that covers is `replace_leads()`'s job, in SQL
   * — and with nothing ticked `[...masked]` is `[]`, which is what makes every
   * row come back `masked = false`.
   */
  it("still sends the parsed rows and the ticks as a list of source names", () => {
    expect(upload).toContain("replaceAll(stage.parsed.rows, [...masked])");
  });

  /*
   * ⚠ THE TOTAL IS SAID OUT LOUD, INCLUDING THE COMMON CASE OF NONE. The list
   * is capped and scrolled and the older warning only fires while a SEARCH is
   * hiding a tick, so without this line "I ticked nothing" and "nothing is
   * ticked" are indistinguishable from the screen — which is exactly how the
   * carried-over ticks went unnoticed.
   */
  it("states on screen how many sources this upload will mask", () => {
    expect(upload).toContain("No sources will be masked.");
    expect(upload).toContain("will be masked.`");
    expect(upload).toContain("masked.size === 0");
  });

  /* The controls this fix must not have disturbed. */
  it("keeps the search, the bulk buttons and the hidden-tick warning", () => {
    expect(upload).toContain(
      "setMasked((current) => new Set([...current, ...search.visible]))",
    );
    expect(upload).toContain("const unmaskAll = () => setMasked(new Set());");
    expect(upload).toContain("deselectAllDisabled={masked.size === 0}");
    expect(upload).toContain("will still be masked");
    expect(upload).toContain("max-h-[28rem]");
  });
});

/* ------------------------------------------------------------------ */
/* The admin screen no longer feeds the form a mask list               */
/* ------------------------------------------------------------------ */

describe("the manage screen hands the form no mask list", () => {
  const manage = read(MANAGE);

  it("neither computes nor passes the masked sources", () => {
    expect(code(manage)).not.toContain("maskedSources");
    expect(code(manage)).not.toContain(".filter((source) => source.masked)");
  });

  it("still renders the form with the catalogue, for the New badge", () => {
    expect(manage).toContain("knownSources={sources.map((source) => source.name)}");
  });

  /*
   * ⚠ `source.masked` IS STILL READ, AND THAT IS NOT THE BUG. The Sources tab's
   * badge reports what the CURRENT snapshot ended up with — a reading of live
   * data, shown read-only. What was wrong was feeding that reading back in as
   * an INPUT to the next upload.
   */
  it("leaves the Sources tab's read-only badge alone", () => {
    expect(read(PANEL)).toContain("source.masked");
  });
});

/* ------------------------------------------------------------------ */
/* The pure half: what the tick set sends                              */
/* ------------------------------------------------------------------ */

/**
 * The three transitions the form performs on `masked`, as the assertions above
 * pin them: mount empty, a file parse clears, a tick adds and un-tick removes,
 * and the submit spreads the set into the array the action receives.
 *
 * Modelled rather than rendered, for the reason this file's header gives — the
 * source checks above are what tie the model to the component. What it proves
 * is the arithmetic the carry-over broke: with no tick the payload is `[]`, and
 * with one tick it is that one source and nothing else.
 */
const parseFile = (): Set<string> => new Set();
const tick = (masked: Set<string>, source: string, on: boolean) => {
  const next = new Set(masked);
  if (on) next.add(source);
  else next.delete(source);
  return next;
};
const submit = (masked: Set<string>) => [...masked];

describe("what the Replace button sends", () => {
  it("sends nothing when the admin ticks nothing", () => {
    expect(submit(parseFile())).toEqual([]);
  });

  it("sends exactly the ticked source", () => {
    const masked = tick(parseFile(), "Google Ads", true);
    expect(submit(masked)).toEqual(["Google Ads"]);
  });

  it("drops a source the admin un-ticks", () => {
    let masked = tick(parseFile(), "Google Ads", true);
    masked = tick(masked, "Google Ads", false);
    expect(submit(masked)).toEqual([]);
  });

  /* The bug, as a test: the second file must not inherit the first's ticks. */
  it("carries no tick from one file to the next", () => {
    const first = tick(parseFile(), "Google Ads", true);
    expect(submit(first)).toEqual(["Google Ads"]);

    const second = parseFile();
    expect(submit(second)).toEqual([]);
  });
});
