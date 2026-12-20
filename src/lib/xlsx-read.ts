import { strFromU8, unzipSync } from "fflate";
import { noLeadSheetMessage, sheetIsLeadSheet } from "@/lib/validation/lead";

/**
 * A minimal .xlsx READER — enough to get a flat sheet of cells out of somebody
 * else's export, and no more.
 *
 * THE OTHER HALF OF xlsx.ts, WHICH SAYS SO ITSELF. That module's header lists
 * "reading" among the things it deliberately does not do, and names the
 * condition for revisiting the decision: "if a second export ever needs one,
 * replacing this module is the right move". The leads upload is not an export
 * at all — it is an IMPORT — so this is a sibling rather than a replacement, and
 * the two share nothing but a file format.
 *
 * WHY NOT A PARSER PACKAGE. The obvious candidate was `read-excel-file`, and it
 * was evaluated first. It is unusable here, for a reason that has nothing to do
 * with its quality:
 *
 *   Its browser entry unzips with `fflate`'s ASYNCHRONOUS `unzip()`, which for
 *   any archive over ~512 KB spawns a Web Worker from a blob URL —
 *   `new Worker(URL.createObjectURL(new Blob([...])))`. This app's
 *   Content-Security-Policy (src/proxy.ts) sets neither `worker-src` nor
 *   `child-src`, so both fall back to `default-src 'self'` and that
 *   construction is BLOCKED. Worse, it is blocked CONDITIONALLY — fflate uses
 *   the synchronous path for smaller archives — so a parser chosen that way
 *   would work on a small spreadsheet and fail on a large one, which is the
 *   nastiest shape a bug can have. It also pulls `worker-f` and `unzipper-esm`
 *   (itself depending on `graceful-fs` and `node-int64`) into the graph of a
 *   browser bundle.
 *
 * So this uses `fflate`'s SYNCHRONOUS `unzipSync` directly. It is main-thread
 * by construction, constructs no Worker on any code path, needs no CDN, has
 * zero dependencies of its own, and handles both deflated entries (what Excel
 * and Meritto write) and stored ones (what xlsx.ts writes).
 *
 * WHICH SHEET IT READS, AND WHO DECIDES. It reads the sheet a CALLER
 * identifies, found by its headings, defaulting to the LEADS sheet. That is not
 * a layering slip: the client's real Meritto export carries a PIVOT tab in
 * front of the data, so choosing the sheet is part of reading the file and
 * cannot be left to a caller who has only been handed a grid. The division of
 * labour is that a vocabulary module owns "is this the sheet I want?", because
 * it owns the column vocabulary; this module owns "which worksheet parts are in
 * this file, and in what order".
 *
 * ⚠ THE PARAMETER AROSE EXACTLY AS THIS COMMENT SAID IT WOULD. It used to read
 * "a second importer would turn `sheetIsLeadSheet` into a parameter — there is
 * one, so it is not". There are now two: the leads import and the annual
 * programme-target import (`src/lib/validation/lead-target.ts`), whose sheet is
 * a channel x programme matrix sharing not one heading with a leads export. So
 * the test is a parameter, and it DEFAULTS to the leads pair — every existing
 * caller passes nothing and gets byte-for-byte the behaviour it had, which is
 * what keeps this an additive change rather than a migration of three call
 * sites.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO: formulas (the cached value is returned,
 * the formula ignored), date serials (a date cell comes back as the raw
 * number — the leads import has no date column, and guessing at the 1900/1904
 * epoch and the cell format to avoid it is exactly the complexity a real
 * library is for), number formats, styles, or writing. Every one of those is a
 * reason to reach for a real library instead.
 *
 * EVERY CELL COMES BACK AS A STRING. The caller is importing a spreadsheet of
 * names, emails and phone numbers; a value's TYPE in the source file is not
 * information worth carrying, and typing it here would mean every consumer
 * handling a union. `src/lib/validation/lead.ts` is what gives the strings
 * meaning.
 */

/**
 * Only the entries a flat sheet needs. Everything else is skipped — and a
 * workbook with a pivot table in it has a great deal of everything else: a
 * pivot cache, its records, a theme, styles and a rels file per worksheet.
 *
 * `worksheets/[^/]+\.xml` rather than `worksheets/.+\.xml` so a worksheet's own
 * `_rels` directory is not inflated for nothing. It is what points a pivot tab
 * at its cache, and this reader has no use for it.
 */
const WANTED = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/;

export class XlsxReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxReadError";
  }
}

/**
 * XML entity decoding, including numeric references.
 *
 * `&amp;` must be decoded LAST or `&amp;lt;` — a literal "&lt;" in a cell —
 * would turn into a tag. The named five are what Excel writes; the numeric
 * forms arrive in text pasted out of another system, which is exactly what a
 * CRM export is full of.
 */
function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&amp;/g, "&");
}

/** "A" -> 0, "Z" -> 25, "AA" -> 26. The inverse of xlsx.ts's columnName(). */
export function columnIndex(letters: string): number {
  let index = 0;
  for (const character of letters) {
    index = index * 26 + (character.toUpperCase().charCodeAt(0) - 64);
  }
  return index - 1;
}

/** The column part of a cell reference: "AB12" -> "AB". */
function columnOf(reference: string): string {
  const match = /^([A-Za-z]+)/.exec(reference);
  return match ? match[1] : "";
}

/**
 * One attribute's value out of an element's OPENING TAG.
 *
 * ⚠ THE OPENING TAG, NOT THE WHOLE ELEMENT, and both halves of that matter.
 *
 * Searching the whole element would let a `<row>`'s own `r="1"` be shadowed by
 * one of its cells' `r="A1"`, which is the kind of mismatch that produces
 * plausible wrong data rather than an error.
 *
 * And the attribute is found by scanning the tag's attribute list rather than
 * with a `\s` before the name — which is the bug this function replaced. A
 * pattern like `/^<c\s[^>]*?\sr="…"/` looks right and never matches `<c r="A2">`:
 * the single space after `<c` is consumed by the first `\s`, so the second one
 * has nothing left to match. Every cell then fell back to its POSITION among
 * its siblings, which is precisely the column-shifting failure `readSheetGrid()`
 * documents and exists to prevent. It was caught by a test asserting a gap, not
 * by reading the regex.
 */
function attribute(element: string, name: string): string | undefined {
  const openTag = /^<[^>]*>/.exec(element)?.[0];
  if (!openTag) return undefined;
  const match = new RegExp(`[\\s"']${name}\\s*=\\s*"([^"]*)"`).exec(openTag);
  return match ? match[1] : undefined;
}

/**
 * The shared string table.
 *
 * One `<si>` is NOT always one `<t>`: a cell with mixed formatting is split
 * into `<r>` runs, each with its own `<t>`, and the string is their
 * concatenation. A CRM export is full of these — anything a human typed into a
 * rich-text field arrives this way — so taking only the first `<t>` would
 * silently truncate real values rather than failing visibly.
 */
function readSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  const items = xml.match(/<si[\s>][\s\S]*?<\/si>|<si\s*\/>/g) ?? [];

  for (const item of items) {
    let text = "";
    for (const part of item.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) ?? []) {
      const inner = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(part);
      if (inner) text += inner[1];
    }
    strings.push(decodeXml(text));
  }
  return strings;
}

/**
 * Every worksheet in the file, in the order the workbook lists its TABS, each
 * with the name a person sees on it.
 *
 * ⚠ NEITHER THE ORDER NOR THE NAMES MAY BE TAKEN FROM THE ZIP ENTRIES, and the
 * client's real export is the worked example of why. Its two tabs are, in order,
 * a pivot named "Sheet2" and the leads named "Sheet1" — and the pivot is stored
 * as `worksheets/sheet1.xml` while the leads are `worksheets/sheet2.xml`.
 * Sorting the entries, reading `sheet1.xml`, or trusting a tab's NAME to tell
 * you anything would each land on the pivot. Only the workbook's own `<sheet>`
 * list, resolved through the relationships, says which part is which tab.
 *
 * The rels are read into a map and every `<sheet>` resolved through it, rather
 * than the whole file being re-scanned per sheet as the single-sheet version of
 * this did: the order of the `<Relationship>` elements has nothing to do with
 * the order of the tabs, and in this very file `rId1` is listed second.
 *
 * ANY WORKSHEET THE RELS CANNOT ACCOUNT FOR IS APPENDED, SORTED, rather than
 * dropped. An unreadable relationship is not a reason to refuse a file whose
 * data is right there — the same stance the single-sheet version took, and the
 * reason this returns a list to try rather than one path to trust.
 */
function worksheetsOf(
  files: Record<string, Uint8Array>,
): { name: string; path: string }[] {
  const parts = Object.keys(files)
    .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
    .sort();
  if (parts.length === 0) {
    throw new XlsxReadError("That file has no worksheets in it.");
  }

  const workbook = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  const ordered: { name: string; path: string }[] = [];
  const seen = new Set<string>();

  if (workbook && rels) {
    const targets = new Map<string, string>();
    for (const relationship of strFromU8(rels).match(/<Relationship\s[^>]*?\/?>/g) ??
      []) {
      const id = attribute(relationship, "Id");
      const target = attribute(relationship, "Target");
      if (!id || !target) continue;
      // Targets are relative to xl/ and may be written "/xl/worksheets/sheet1.xml".
      targets.set(
        id,
        target.startsWith("/")
          ? target.replace(/^\//, "")
          : `xl/${target.replace(/^\.\//, "")}`,
      );
    }

    for (const sheet of strFromU8(workbook).match(/<sheet\s[^>]*?\/?>/g) ?? []) {
      const relationId = attribute(sheet, "r:id");
      const path = relationId ? targets.get(relationId) : undefined;
      // A `<sheet>` can point at a chartsheet or a dialogsheet, neither of
      // which is under worksheets/ and neither of which was unzipped.
      if (!path || !files[path] || seen.has(path)) continue;
      seen.add(path);
      ordered.push({ name: attribute(sheet, "name") ?? path, path });
    }
  }

  for (const path of parts) {
    if (seen.has(path)) continue;
    seen.add(path);
    ordered.push({ name: path.replace("xl/worksheets/", ""), path });
  }

  return ordered;
}

/** One cell's text, by type. */
function cellText(cell: string, shared: string[]): string {
  const type = attribute(cell, "t") ?? "n";

  if (type === "inlineStr") {
    // <c t="inlineStr"><is><t>…</t></is></c> — no shared-string entry at all.
    let text = "";
    for (const part of cell.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) ?? []) {
      const inner = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(part);
      if (inner) text += inner[1];
    }
    return decodeXml(text);
  }

  const value = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cell)?.[1];
  if (value === undefined) return "";

  if (type === "s") {
    // An index into the shared table. Out of range means a corrupt file, and
    // an empty string is a better answer than a crash two screens later.
    const index = Number.parseInt(decodeXml(value), 10);
    return Number.isInteger(index) ? (shared[index] ?? "") : "";
  }

  // "str" is a formula's cached string result; "b" is a boolean written as 0/1;
  // "n" and "e" come back as whatever was written. All handled as text — see
  // the header on why a date serial is deliberately not interpreted.
  if (type === "b") return decodeXml(value) === "1" ? "TRUE" : "FALSE";
  return decodeXml(value);
}

/**
 * Every cell of ONE worksheet, as a rectangular grid of strings.
 *
 * ⚠ ROWS AND CELLS ARE BOTH SPARSE IN THE FILE, and that is the one thing a
 * naive reader gets wrong. Excel omits an empty cell entirely rather than
 * writing an empty one, so reading cells in document order shifts every value
 * after the first blank into the wrong column — a Mobile landing under State,
 * which looks like plausible data rather than like a bug. Each cell's own `r`
 * attribute ("D7") is therefore what decides where it goes, never its position
 * among its siblings. Whole rows are skipped too, which is why the grid is
 * built from a map keyed on the row's own `r`.
 *
 * The client's real export proves this is not theoretical: its data rows stop
 * at whatever the last filled column is, so a row for a lead with no candidate
 * id is eight cells long in a file whose header is eleven.
 *
 * Short rows are padded to the widest row, so every returned row has the same
 * length and a caller can index by column without checking.
 */
function gridFrom(sheetXml: string, shared: string[]): string[][] {
  const rows = new Map<number, string[]>();
  let width = 0;
  let fallbackRow = 0;

  for (const row of sheetXml.match(/<row[\s>][\s\S]*?<\/row>|<row\s[^>]*\/>/g) ?? []) {
    const declared = attribute(row, "r");
    // A row with no `r` is legal and means "the one after the last". Counted
    // rather than guessed, so a file written that way still lines up.
    const rowNumber = declared ? Number.parseInt(declared, 10) : fallbackRow + 1;
    fallbackRow = rowNumber;

    const cells: string[] = [];
    let fallbackColumn = -1;

    /*
     * ⚠ THE SELF-CLOSING FORM IS TRIED FIRST, AND THE ORDER IS THE WHOLE BUG.
     *
     * JavaScript alternation is first-match-wins at each starting position, not
     * longest-match. With the paired form first, a styled-but-empty
     * `<c r="E1" s="3"/>` failed to close and the lazy `[\s\S]*?<\/c>` ran on
     * to the NEXT cell's `</c>` — swallowing both into one match:
     *
     *     <c r="E1" s="3"/><c r="F1" s="4" t="s"><v>4</v></c>
     *
     * `attribute()` reads only the first open tag, so that blob reported
     * `r="E1"` (the wrong column) and NO `t`, which defaults to numeric — and
     * the `<v>` regex then found F1's value and returned it verbatim. For a
     * shared-string cell that value is an INDEX, so the sheet came back with
     * the number 4 where "Btech" belonged, every later column shifted one to
     * the left, and the file imported with no error at all.
     *
     * ⚠ AND THE CELL IT BREAKS ON IS EXACTLY THE ONE MERGED HEADERS PRODUCE.
     * Excel writes the spanned half of a merged cell as a styled self-closing
     * `<c>`, and so does THIS APP's own writer — `xlsx.ts` emits
     * `<c r="D1" s="1"/>` for any styled empty cell. The two halves of one
     * codebase therefore disagreed about a shape they both deal in: every
     * grouped header we export (the activity grids' CLOSED STATUS / OPEN
     * STATUS bands, the Target-vs-Achievement sheet's own) read back with its
     * band labels missing and its columns shifted.
     *
     * What hid it was the test FIXTURES, not the writer: `workbookOf()` in
     * `lead-parse.test.ts` omits a blank cell altogether, so no fixture in the
     * repo had ever produced the shape. It took the client's real
     * programme-target sheet — eleven two-column merges, so every heading was
     * a swallowed cell — to make it visible, as the numbers 4 to 13 where the
     * programme names belonged.
     * Two suites cover it now: `lead-parse.test.ts` has the focused case — a
     * self-closing cell beside a shared-string one and beside an inline-string
     * one — and `lead-target-screen.test.ts`'s eleven-band workbook writes its
     * merge holes the way Excel does, so its existing assertions became a
     * regression test. Six tests across the two fail against the old order.
     *
     * Reordering is the entire fix: `[^>]*` cannot cross a `>`, so the
     * self-closing alternative can only ever match within one tag, and a
     * paired cell still falls through to the second alternative because its
     * open tag ends `>` rather than `/>`.
     *
     * A bare `<c/>` with no attributes matches neither alternative and is
     * skipped — as it was before this change, so nothing moves. Excel always
     * writes `r`, so it is a shape no real file has.
     */
    for (const cell of row.match(/<c\s[^>]*\/>|<c[\s>][\s\S]*?<\/c>/g) ?? []) {
      const reference = attribute(cell, "r");
      const column = reference
        ? columnIndex(columnOf(reference))
        : fallbackColumn + 1;
      fallbackColumn = column;
      if (column < 0) continue;

      const text = cellText(cell, shared);
      // Pad the gap the file left out.
      while (cells.length < column) cells.push("");
      cells[column] = text;
    }

    if (cells.length > width) width = cells.length;
    rows.set(rowNumber, cells);
  }

  if (rows.size === 0) return [];

  /*
   * ⚠ A LOOP, NOT `Math.max(...rows.keys())`, AND THE SPREAD WAS A CLIFF AT
   * ABOUT 125,000 ROWS.
   *
   * Spreading an iterable into a call turns every element into a separate
   * ARGUMENT, and an engine's argument list is bounded by its call stack — V8
   * throws `RangeError: Maximum call stack size exceeded` somewhere around
   * 125,000 of them, with the exact figure depending on how much stack the
   * frame below happens to be using. So the parser worked perfectly on every
   * file anyone had tried and would have died, with a message about a call
   * stack, on the first spreadsheet past that count: no row named, nothing to
   * act on, and nothing in the message to connect it to a spreadsheet at all.
   *
   * ⚠ AND THE CEILING WAS BELOW THE APP'S OWN CAP, which is what makes it a bug
   * rather than a theoretical one. `MAX_UPLOAD_ROWS` is 200,000 and the message
   * for a file over it names the limit; between ~125,000 and 200,000 this threw
   * first, so a file the app says it accepts was refused by an implementation
   * detail. The client's current export is ~80,000 and the ask is 100,000 —
   * close enough that growth, not abuse, would have reached it.
   *
   * One pass over the same keys, no intermediate array, no argument list. The
   * map is keyed by row number and the keys are positive integers, so a plain
   * comparison is the whole of it.
   */
  let highest = 0;
  for (const rowNumber of rows.keys()) {
    if (rowNumber > highest) highest = rowNumber;
  }

  const grid: string[][] = [];
  for (let rowNumber = 1; rowNumber <= highest; rowNumber += 1) {
    const cells = rows.get(rowNumber) ?? [];
    while (cells.length < width) cells.push("");
    grid.push(cells);
  }
  return grid;
}

/**
 * Which sheet of a workbook a caller wants, and what to say if it is not there.
 *
 * Two optional arguments rather than an options object, because that is what
 * the one existing call site can keep ignoring. Both default to the leads pair,
 * so `readSheetGrid(bytes)` means exactly what it has always meant.
 */
export type SheetTest = (grid: readonly (readonly string[])[]) => boolean;
export type NoSheetMessage = (sheetNames: readonly string[]) => string;

/**
 * The workbook's wanted sheet, as a rectangular grid of strings.
 *
 * ⚠ CHOSEN BY ITS HEADINGS, NEVER BY ITS POSITION, and that is the fix this
 * function exists in its current shape for. It used to read the first sheet. The
 * client's real Meritto export puts a pivot of payment status FIRST and the four
 * hundred and eighty leads SECOND — tab order ["Sheet2", "Sheet1"] — so every
 * real upload read a pivot table whose header row says "Count of Payment Status"
 * and was refused with a message about unrecognisable headings. The file was
 * fine. The reader was looking at the wrong tab.
 *
 * So every tab is tried, in the workbook's own order, and the FIRST whose
 * headings satisfy `isWantedSheet` wins. The default is `sheetIsLeadSheet()` in
 * `validation/lead.ts`; see its note for why SOU plus a name or an email is the
 * subset it asks for. The target importer passes
 * `sheetIsTargetSheet()`/`noTargetSheetMessage()` from
 * `validation/lead-target.ts` instead.
 *
 * ⚠ AND IF NONE MATCHES IT THROWS, rather than falling back to the first tab.
 * A fallback is the tempting half-measure and it is the worst outcome available:
 * a pivot's row labels imported as people, hundreds of rows that look like data
 * and are not, with nothing on screen to say so. The message names the tabs it
 * looked at and the headings it wanted, which is what an admin holding a
 * freshly exported file needs in order to act. Both importers supply one; the
 * parameter is required to be a function so neither can pass a bare string that
 * forgets to say which tabs were tried.
 *
 * A one-tab file is unaffected: its data sheet matches on the first try, which
 * is the only path that ever existed before this.
 *
 * Every tab AHEAD of the wanted sheet is parsed in full to be rejected, which is
 * one wasted pass over a pivot — a few dozen rows in the real file. Probing
 * only the header row would save it and would mean two ways of reading a sheet,
 * one of them exercised by nothing.
 */
export function readSheetGrid(
  bytes: Uint8Array,
  isWantedSheet: SheetTest = sheetIsLeadSheet,
  noSheetMessage: NoSheetMessage = noLeadSheetMessage,
): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (file) => WANTED.test(file.name) });
  } catch {
    // fflate throws on anything that is not a zip — a .xls, a .csv renamed, a
    // truncated download. All of them are "this is not a spreadsheet we can
    // read", which is what the admin needs to be told.
    throw new XlsxReadError(
      "That file could not be opened as a .xlsx spreadsheet. Export it again from Meritto as Excel.",
    );
  }

  // One shared-string table serves the whole workbook, so it is read once and
  // handed to every sheet rather than re-parsed per tab.
  const shared = readSharedStrings(
    files["xl/sharedStrings.xml"]
      ? strFromU8(files["xl/sharedStrings.xml"])
      : undefined,
  );

  const looked: string[] = [];

  for (const sheet of worksheetsOf(files)) {
    looked.push(sheet.name);
    const grid = gridFrom(strFromU8(files[sheet.path]), shared);
    if (isWantedSheet(grid)) return grid;
  }

  throw new XlsxReadError(noSheetMessage(looked));
}
