import { strFromU8, unzipSync } from "fflate";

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
 * WHAT THIS DELIBERATELY DOES NOT DO: formulas (the cached value is returned,
 * the formula ignored), date serials (a date cell comes back as the raw
 * number — the leads import has no date column, and guessing at the 1900/1904
 * epoch and the cell format to avoid it is exactly the complexity a real
 * library is for), number formats, styles, more than one sheet, or writing.
 * Every one of those is a reason to reach for a real library instead.
 *
 * EVERY CELL COMES BACK AS A STRING. The caller is importing a spreadsheet of
 * names, emails and phone numbers; a value's TYPE in the source file is not
 * information worth carrying, and typing it here would mean every consumer
 * handling a union. `src/lib/validation/lead.ts` is what gives the strings
 * meaning.
 */

/** Only the four entries a flat first sheet needs. Everything else is skipped. */
const WANTED = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/.+\.xml)$/;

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
 * Which worksheet part holds the first sheet.
 *
 * Followed through the relationships rather than assumed to be
 * `worksheets/sheet1.xml`. That assumption holds for a file Excel has just
 * written and breaks on one that has had sheets added and deleted — the first
 * sheet in the workbook can be `sheet3.xml`, and a file edited enough times can
 * have no `sheet1.xml` at all. Meritto's exporter is a third party; its output
 * is not ours to make assumptions about.
 *
 * Falls back to the lowest-numbered worksheet when the rels cannot be followed,
 * because an unreadable relationship is not a reason to refuse a file whose
 * data is right there.
 */
function firstSheetPath(files: Record<string, Uint8Array>): string {
  const names = Object.keys(files)
    .filter((name) => name.startsWith("xl/worksheets/"))
    .sort();
  if (names.length === 0) {
    throw new XlsxReadError("That file has no worksheets in it.");
  }

  const workbook = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (!workbook || !rels) return names[0];

  const sheet = /<sheet\s[^>]*?>/.exec(strFromU8(workbook));
  const relationId = sheet ? attribute(sheet[0], "r:id") : undefined;
  if (!relationId) return names[0];

  const relsXml = strFromU8(rels);
  for (const relationship of relsXml.match(/<Relationship\s[^>]*?\/?>/g) ?? []) {
    if (attribute(relationship, "Id") !== relationId) continue;
    const target = attribute(relationship, "Target");
    if (!target) break;
    // Targets are relative to xl/ and may be written "/xl/worksheets/sheet1.xml".
    const normalised = target.startsWith("/")
      ? target.replace(/^\//, "")
      : `xl/${target.replace(/^\.\//, "")}`;
    if (files[normalised]) return normalised;
    break;
  }

  return names[0];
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
 * Every cell of the workbook's first sheet, as a rectangular grid of strings.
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
 * Short rows are padded to the widest row, so every returned row has the same
 * length and a caller can index by column without checking.
 */
export function readSheetGrid(bytes: Uint8Array): string[][] {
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

  const sheetBytes = files[firstSheetPath(files)];
  if (!sheetBytes) {
    throw new XlsxReadError("That file has no worksheets in it.");
  }

  const shared = readSharedStrings(
    files["xl/sharedStrings.xml"]
      ? strFromU8(files["xl/sharedStrings.xml"])
      : undefined,
  );
  const sheetXml = strFromU8(sheetBytes);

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

    for (const cell of row.match(/<c[\s>][\s\S]*?<\/c>|<c\s[^>]*\/>/g) ?? []) {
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

  const highest = Math.max(...rows.keys());
  const grid: string[][] = [];
  for (let rowNumber = 1; rowNumber <= highest; rowNumber += 1) {
    const cells = rows.get(rowNumber) ?? [];
    while (cells.length < width) cells.push("");
    grid.push(cells);
  }
  return grid;
}
