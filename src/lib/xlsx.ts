/**
 * A minimal .xlsx writer — enough for a grid with a grouped header, and no more.
 *
 * WHY THIS EXISTS RATHER THAN SheetJS. The export was specified as "use the
 * xlsx lib already in the stack", and there is no such dependency — the stack
 * has `docx` (a devDependency, used by two doc-generating scripts) and nothing
 * for spreadsheets. So something had to be chosen, and the npm `xlsx` package
 * is a poor thing to add to a live client app: SheetJS stopped publishing to
 * npm after 0.18.5 (2022) and moved to their own CDN, so the registry copy is
 * frozen on a version carrying CVE-2023-30533 (prototype pollution) and
 * CVE-2024-22363 (ReDoS). Pulling their CDN build in instead means a
 * non-registry install step in every environment that builds this app, which
 * the portability rule in CLAUDE.md exists to prevent.
 *
 * What the export actually needs is small enough to own: a sheet of strings and
 * numbers, bold header rows, merged cells for the two group bands, and column
 * widths. That is a few hundred lines with no dependency, no advisory to track,
 * and no bundle cost worth measuring.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO: formulas, colours, charts, reading. Every
 * one of those is a reason to reach for a real library instead, and if a second
 * export ever needs one, replacing this module is the right move —
 * `buildWorkbook` and `buildWorkbookSheets` are the only exported surface, so
 * the swap is contained to this file and its tests.
 *
 * ⚠ "dates as serial numbers" AND "number formats" WERE ON THAT LIST AND CAME
 * OFF IT TOGETHER, the way "multiple sheets" did below. The consolidated
 * institute-activity report is specified with sortable date, time and duration
 * columns under an autofilter, and a filter over strings sorts "1 Sep" above
 * "2 Aug" and cannot subtract one time from another. What went in is three
 * `numFmt` entries, six `cellXfs` and one `<autoFilter>` element — see
 * `CellFormat` and `SheetAutoFilter` — not a formatting engine, and a sheet
 * that uses none of them still emits byte-identical output.
 *
 * ⚠ "multiple sheets" WAS ON THAT LIST AND CAME OFF IT. It was out of scope
 * because nothing needed it — every export in the app was one grid — and the
 * Registered Institutes Report's download is specified as one workbook with
 * four. `buildWorkbookSheets` is that addition and its own header carries the
 * argument; `buildWorkbook` is now its n=1 case and emits byte-identical output,
 * which two existing suites compare rather than take on trust. Nothing else on
 * the list has moved, and none of it is a reason to add SheetJS: the whole
 * addition is a `<sheets>` list, one relationship and one content-type Override
 * per sheet.
 *
 * STORED, NOT DEFLATED. A .xlsx is a ZIP, and this writes every entry with
 * method 0 (store). Compression would need zlib or CompressionStream — one is
 * Node-only and the other is async — and neither is worth it here: an export of
 * a dozen reps is tens of kilobytes either way, and Excel does not care. It
 * also keeps this module synchronous and dependency-free, which is what makes
 * it testable without a database or a runtime.
 */

export type CellValue = string | number | null;

/**
 * The three number formats this writer knows, and no more.
 *
 * ⚠ "number formats" WAS ON THE DELIBERATELY-NOT LIST ABOVE AND CAME OFF IT,
 * for the same kind of reason "multiple sheets" did: the consolidated
 * institute-activity report is specified with sortable date, time and duration
 * columns and an autofilter over the header, and a filter on a column of
 * strings sorts "1 Sep" before "2 Aug" and cannot subtract one from another.
 * Three formats is not a formatting engine — it is three `numFmt` entries and
 * three more `cellXfs` — and every sheet that uses none of them emits
 * byte-identical output, which is what the existing suites compare.
 *
 *   date      a whole day            "22 Dec 2026"
 *   time      a time of day          "14:15"
 *   duration  elapsed time, summable "[h]:mm", so 27 hours reads 27:00
 *
 * The VALUE is an Excel serial — days since 1899-12-30 for a date, a fraction
 * of a day for a time or a duration — because that is what makes the cell a
 * real date rather than a picture of one. `excelDateSerial` and
 * `excelDayFraction` below are the only two conversions, so no caller has to
 * know the epoch.
 */
export type CellFormat = "date" | "time" | "duration";

/** A cell carrying a real Excel date/time/duration rather than its wording. */
export interface FormattedCell {
  /** Excel serial: whole days for a date, a fraction of a day otherwise. */
  value: number;
  format: CellFormat;
}

/**
 * What a sheet row may hold.
 *
 * A WIDENING, so every existing builder — all of which return `CellValue[][]` —
 * still satisfies `SheetSpec` unchanged.
 */
export type SheetCell = CellValue | FormattedCell;

function isFormatted(value: SheetCell): value is FormattedCell {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as FormattedCell).value === "number" &&
    typeof (value as FormattedCell).format === "string"
  );
}

/**
 * Excel's day number for a calendar date.
 *
 * The epoch is 1899-12-30, not 1900-01-01: Excel believes 1900 was a leap year
 * and the two-day offset is the standard way of cancelling that out. Computed
 * from UTC so it is a pure count of days and cannot depend on where it runs —
 * the fields handed in are already Asia/Kolkata's, which is `istFields()`'s job.
 */
export function excelDateSerial(
  year: number,
  month: number,
  day: number,
): number {
  return Date.UTC(year, month - 1, day) / 86_400_000 + 25_569;
}

/** A time of day, or an elapsed span, as Excel's fraction of a 24-hour day. */
export function excelDayFraction(minutes: number): number {
  return minutes / 1440;
}

export interface SheetMerge {
  /** Zero-based, inclusive on both ends. */
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

/**
 * The header row's sort/filter dropdowns, as an inclusive cell range.
 *
 * ⚠ IT MUST NOT COVER A TOTAL ROW. Excel filters every row inside the ref, so a
 * Total row included here is hidden by any filter the reader applies and summed
 * into whatever is left when they sort. Hence explicit bounds rather than "the
 * whole grid": the caller says header row through last BODY row.
 */
export interface SheetAutoFilter {
  /** Zero-based, inclusive. `fromRow` is the header row itself. */
  fromRow: number;
  toRow: number;
  fromCol: number;
  toCol: number;
}

export interface SheetSpec {
  name: string;
  /** Row-major grid. Short rows are padded; nothing is trimmed. */
  rows: SheetCell[][];
  merges?: SheetMerge[];
  /**
   * Sort/filter dropdowns on a header row.
   *
   * ⚠ ADDITIVE, AND ABSENT MEANS BYTE-IDENTICAL OUTPUT — the same promise
   * `freezeCols` makes below, and for the same reason: two existing exports are
   * compared by their bytes rather than by being opened.
   */
  autoFilter?: SheetAutoFilter;
  /** Zero-based row indexes to render bold. */
  boldRows?: number[];
  /** Column widths in Excel's character units, by column index. */
  widths?: number[];
  /** Rows above this index stay visible when scrolling. Zero-based count. */
  freezeRows?: number;
  /**
   * Columns to the left of this index stay visible when scrolling sideways.
   *
   * ⚠ ADDITIVE, AND ABSENT MEANS BYTE-IDENTICAL OUTPUT. Every existing writer
   * omits it, and the pane XML below is unchanged for them down to the
   * attribute order — which matters because `buildWorkbook` is asserted to be
   * byte-identical for the same input, and two of the four exports in this app
   * are compared that way rather than by opening them.
   *
   * It exists for the Daily Field Activity grid, which is the first sheet here
   * wide enough to need it: a month-long range is 95 columns, so a reader
   * scrolling to the far end loses which rep each row belongs to.
   */
  freezeCols?: number;
}

/* ------------------------------------------------------------------ */
/* XML                                                                 */
/* ------------------------------------------------------------------ */

/**
 * XML-escape, including the control characters Excel refuses to open.
 *
 * The last replace is not decoration. A stray 0x00–0x08 or 0x0B–0x1F byte — the
 * kind that arrives in a name pasted out of another system — produces a file
 * Excel rejects wholesale with "unreadable content", and the user has no way to
 * tell which cell did it. Stripping them costs a character and saves the export.
 */
const CONTROL_BYTES = new RegExp(
  "[\u0000-\u0008\u000B\u000C\u000E-\u001F]",
  "g",
);

function xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Control bytes Excel refuses to open. Built from a string so no literal
    // control byte ever lands in this source file.
    .replace(CONTROL_BYTES, "");
}

/** 0 -> A, 25 -> Z, 26 -> AA. Needed the moment a status vocabulary grows. */
export function columnName(index: number): string {
  let name = "";
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

export function cellRef(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

/**
 * Sheet name rules, enforced rather than trusted.
 *
 * Excel refuses : \ / ? * [ ] and anything over 31 characters, and it refuses
 * the whole FILE rather than the sheet — the same all-or-nothing failure as the
 * control characters above.
 */
function sheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, " ").trim();
  return (cleaned || "Sheet1").slice(0, 31);
}

/**
 * Which `cellXfs` entry renders a formatted cell.
 *
 * Indexes 0 and 1 are the plain and header-band styles every existing sheet
 * uses and must not move — see STYLES_XML.
 */
function styleIndexFor(format: CellFormat, isBold: boolean): number {
  const base = format === "date" ? 2 : format === "time" ? 3 : 4;
  return isBold ? base + 3 : base;
}

function sheetXml(spec: SheetSpec): string {
  const bold = new Set(spec.boldRows ?? []);
  const width = spec.rows.reduce((max, row) => Math.max(max, row.length), 0);

  const cols =
    spec.widths && spec.widths.length > 0
      ? `<cols>${spec.widths
          .map(
            (w, i) =>
              `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`,
          )
          .join("")}</cols>`
      : "";

  const rows = spec.rows
    .map((row, r) => {
      const isBold = bold.has(r);
      const style = isBold ? ' s="1"' : "";
      const cells = [];
      for (let c = 0; c < width; c += 1) {
        const value = row[c];
        if (isFormatted(value)) {
          /*
           * The formatted styles are indexed FORMAT-then-WEIGHT (see
           * STYLES_XML), so a Total row keeps the header band's bold fill on
           * its duration cell instead of dropping back to a plain one — the
           * row would otherwise read as two different kinds of cell.
           */
          cells.push(
            `<c r="${cellRef(r, c)}" s="${styleIndexFor(value.format, isBold)}"><v>${
              Number.isFinite(value.value) ? value.value : 0
            }</v></c>`,
          );
          continue;
        }
        if (value === null || value === undefined || value === "") {
          // Still emitted when styled, so a merged header band is filled edge
          // to edge rather than showing the fill breaking at the second cell.
          if (style) cells.push(`<c r="${cellRef(r, c)}"${style}/>`);
          continue;
        }
        if (typeof value === "number") {
          cells.push(
            `<c r="${cellRef(r, c)}"${style}><v>${Number.isFinite(value) ? value : 0}</v></c>`,
          );
        } else {
          cells.push(
            `<c r="${cellRef(r, c)}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`,
          );
        }
      }
      return `<row r="${r + 1}">${cells.join("")}</row>`;
    })
    .join("");

  const merges = (spec.merges ?? []).filter(
    (m) => m.rowSpan > 1 || m.colSpan > 1,
  );
  const mergeXml =
    merges.length > 0
      ? `<mergeCells count="${merges.length}">${merges
          .map(
            (m) =>
              `<mergeCell ref="${cellRef(m.row, m.col)}:${cellRef(
                m.row + m.rowSpan - 1,
                m.col + m.colSpan - 1,
              )}"/>`,
          )
          .join("")}</mergeCells>`
      : "";

  /*
   * THE FROZEN PANE.
   *
   * ⚠ `activePane` IS NOT DECORATION — Excel validates it against which splits
   * are present, and the wrong value makes the file unreadable rather than
   * merely unfrozen. The three legal combinations here:
   *
   *   ySplit only              bottomLeft   (rows frozen, scroll down)
   *   xSplit only              topRight     (cols frozen, scroll right)
   *   both                     bottomRight  (the corner is the live pane)
   *
   * `topLeftCell` is the FIRST UNFROZEN cell, so freezeRows=2 + freezeCols=2
   * is C3 — row 3, column C. Getting it wrong scrolls the sheet to a strange
   * place on open rather than failing, which is the harder bug to notice.
   *
   * ⚠ THE NO-FREEZE AND ROWS-ONLY CASES ARE BYTE-FOR-BYTE WHAT THEY WERE.
   * `freezeCols` absent takes the `rows` branch below, whose string is the
   * original one character for character — attribute order included — so every
   * existing export is unchanged and still compares by checksum.
   */
  const fRows = spec.freezeRows && spec.freezeRows > 0 ? spec.freezeRows : 0;
  const fCols = spec.freezeCols && spec.freezeCols > 0 ? spec.freezeCols : 0;

  let pane = "";
  if (fRows > 0 && fCols > 0) {
    pane = `<pane xSplit="${fCols}" ySplit="${fRows}" topLeftCell="${cellRef(fRows, fCols)}" activePane="bottomRight" state="frozen"/>`;
  } else if (fCols > 0) {
    pane = `<pane xSplit="${fCols}" topLeftCell="${cellRef(0, fCols)}" activePane="topRight" state="frozen"/>`;
  } else if (fRows > 0) {
    pane = `<pane ySplit="${fRows}" topLeftCell="A${fRows + 1}" activePane="bottomLeft" state="frozen"/>`;
  }

  const freeze = pane
    ? `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`
    : "";

  /*
   * ⚠ ORDER IS PART OF THE SCHEMA. `autoFilter` comes AFTER `sheetData` and
   * BEFORE `mergeCells` in CT_Worksheet's sequence; out of order, Excel refuses
   * the whole file rather than ignoring the element. Absent when unset, so
   * every existing sheet's XML is unchanged character for character.
   */
  const filter = spec.autoFilter
    ? `<autoFilter ref="${cellRef(spec.autoFilter.fromRow, spec.autoFilter.fromCol)}:${cellRef(
        spec.autoFilter.toRow,
        spec.autoFilter.toCol,
      )}"/>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${freeze}${cols}<sheetData>${rows}</sheetData>${filter}${mergeXml}</worksheet>`;
}

/**
 * Eight styles: plain, bold-centred-with-a-fill for the header bands, and the
 * three number formats in both weights.
 *
 * ⚠ INDEXES 0 AND 1 MUST NOT MOVE. Every sheet in the app refers to them —
 * 0 implicitly (an unstyled cell) and 1 through `boldRows` — and they are
 * written here exactly as they were before the formats were added, so a sheet
 * that uses no formatted cell produces the same `styles.xml` it always did.
 * 2–4 are date/time/duration; 5–7 are the same three with the header band's
 * font and fill, for a Total row. `styleIndexFor` is the only thing that knows
 * the arithmetic.
 *
 * The custom `numFmt` ids start at 164 because everything below that is
 * reserved for Excel's own built-ins. `[h]:mm` rather than `h:mm` for the
 * duration: the brackets stop the hours wrapping at 24, so eleven visits
 * totalling 27 hours reads "27:00" and not "03:00".
 */
const PLAIN_XF = `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`;
const HEADER_XF = `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>`;

/** Indexes 2-7: date/time/duration, plain then in the header band's weight. */
const FORMAT_XFS = [164, 165, 166]
  .map(
    (id) =>
      `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
  )
  .concat(
    [164, 165, 166].map(
      (id) =>
        `<xf numFmtId="${id}" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`,
    ),
  )
  .join("");

const NUM_FMTS = `<numFmts count="3"><numFmt numFmtId="164" formatCode="d mmm yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="[h]:mm"/></numFmts>`;

/**
 * ⚠ THE FORMAT STYLES ARE ONLY WRITTEN WHEN A SHEET ACTUALLY USES ONE, and
 * that conditional is the whole of the byte-identity promise this module makes.
 *
 * `styles.xml` is a package part, so three extra `numFmt` entries would have
 * changed the ZIP of EVERY export in the app — including the Activity grid,
 * whose suite pins an exact SHA-256 specifically to catch "we added a column
 * and nudged something else". Nudging a part it does not use is exactly that
 * kind of nudge, and re-baselining the hash would have spent a real guarantee
 * on a file that does not need the formats. So a workbook with no formatted
 * cell emits the two-style sheet it always did, character for character.
 */
function stylesXml(withFormats: boolean): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${withFormats ? `${NUM_FMTS}\n` : ""}<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF1F5"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${withFormats ? 8 : 2}">${PLAIN_XF}${HEADER_XF}${withFormats ? FORMAT_XFS : ""}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

/* ------------------------------------------------------------------ */
/* ZIP                                                                 */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

/**
 * A ZIP container, store-only.
 *
 * DOS timestamps are pinned to a constant rather than taken from the clock, so
 * the same data exports byte-identical every time. That is what lets a test
 * assert on the bytes at all, and it means two exports of the same range can be
 * compared with a checksum instead of by opening both.
 */
function zip(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const DOS_TIME = 0; // 00:00:00
  const DOS_DATE = 0x2821; // 2020-01-01

  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  const u16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
  const u32 = (v: number) => [
    v & 0xff,
    (v >>> 8) & 0xff,
    (v >>> 16) & 0xff,
    (v >>> 24) & 0xff,
  ];

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.bytes);
    const size = entry.bytes.length;

    const local = Uint8Array.from([
      ...u32(0x04034b50),
      ...u16(20), // version needed
      ...u16(0x0800), // UTF-8 filenames
      ...u16(0), // stored
      ...u16(DOS_TIME),
      ...u16(DOS_DATE),
      ...u32(crc),
      ...u32(size),
      ...u32(size),
      ...u16(nameBytes.length),
      ...u16(0),
      ...nameBytes,
    ]);

    chunks.push(local, entry.bytes);

    central.push(
      Uint8Array.from([
        ...u32(0x02014b50),
        ...u16(20), // version made by
        ...u16(20), // version needed
        ...u16(0x0800),
        ...u16(0),
        ...u16(DOS_TIME),
        ...u16(DOS_DATE),
        ...u32(crc),
        ...u32(size),
        ...u32(size),
        ...u16(nameBytes.length),
        ...u16(0), // extra
        ...u16(0), // comment
        ...u16(0), // disk
        ...u16(0), // internal attrs
        ...u32(0), // external attrs
        ...u32(offset),
        ...nameBytes,
      ]),
    );

    offset += local.length + size;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = Uint8Array.from([
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(centralSize),
    ...u32(offset),
    ...u16(0),
  ]);

  const total =
    chunks.reduce((n, c) => n + c.length, 0) + centralSize + end.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of [...chunks, ...central, end]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* The workbook                                                        */
/* ------------------------------------------------------------------ */

/** One sheet, as .xlsx bytes. */
export function buildWorkbook(spec: SheetSpec): Uint8Array {
  /*
   * ⚠ ONE SHEET IS THE N=1 CASE OF THE WRITER BELOW, AND THE OUTPUT IS
   * BYTE-IDENTICAL TO WHAT THIS FUNCTION EMITTED BEFORE IT HAD ONE. That is not
   * an aspiration: `tests/unit/activity-export.test.ts` and
   * `tests/unit/activity-grid-bands.test.ts` compare two exports byte for byte
   * rather than opening them, so a stray newline or a reordered attribute in the
   * package parts would fail those suites. `buildWorkbookSheets` is written to
   * produce exactly these strings for a single sheet — see its own header — and
   * `tests/unit/xlsx-multisheet.test.ts` pins the equivalence directly.
   *
   * Kept as its own export rather than asking fourteen call sites to wrap their
   * spec in an array, which would be a diff across every export in the app for
   * no behaviour.
   */
  return buildWorkbookSheets([spec]);
}

/**
 * Several sheets in one workbook.
 *
 * ⚠ THE HEADER OF THIS MODULE USED TO LIST "multiple sheets" UNDER WHAT IT
 * DELIBERATELY DOES NOT DO, and that paragraph has been amended rather than
 * quietly contradicted. The reason it was out of scope was that nothing needed
 * it: every export in the app was one grid. The Registered Institutes Report's
 * download is specified as ONE WORKBOOK WITH FOUR SHEETS — the institute rows, a
 * representative-wise summary, a campus-wise summary and a state/city-wise
 * summary — and four separate files would be four downloads a client has to keep
 * together by hand, which is the thing the single workbook is for.
 *
 * ⚠ IT IS STILL NOT A REASON TO REACH FOR SheetJS. The addition is the `<sheets>`
 * list, one relationship and one content-type Override per sheet, and an index
 * on the part names — about thirty lines. The module header's argument about
 * CVE-2023-30533, the frozen npm copy and the portability rule is unchanged.
 *
 * ⚠ ONE STYLES PART AND ONE SHARED NOTHING. Every sheet reuses the same cell
 * formats — plain and bold, plus the three number formats when any sheet in the
 * workbook carries one — and inline strings, so there is no shared
 * string table to keep in step across sheets — which is the part of multi-sheet
 * .xlsx that is genuinely fiddly and which this writer does not have because it
 * never had a shared string table at all.
 *
 * ⚠ DUPLICATE SHEET NAMES ARE MADE UNIQUE, BECAUSE EXCEL REFUSES THE WHOLE FILE
 * OTHERWISE — the same all-or-nothing failure as an illegal character or a
 * control byte, and with the same symptom: "unreadable content" and no clue
 * which sheet did it. `sheetName()` already truncates at 31 characters, which is
 * how two distinct names become one, so this is reachable from ordinary input
 * rather than only from a mistake.
 */
export function buildWorkbookSheets(specs: readonly SheetSpec[]): Uint8Array {
  if (specs.length === 0) {
    throw new Error("A workbook needs at least one sheet.");
  }

  const encoder = new TextEncoder();
  const names = uniqueSheetNames(specs.map((spec) => spec.name));

  /*
   * Each sheet is `sheet<n>.xml` with relationship `rId<n>`, and the STYLES part
   * takes `rId<count + 1>`. With one sheet that is sheet1.xml / rId1 / rId2,
   * which is byte for byte what the single-sheet writer emitted.
   */
  const stylesRel = `rId${specs.length + 1}`;

  const overrides = specs
    .map(
      (_spec, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("\n");

  const sheetList = specs
    .map(
      (_spec, index) =>
        `<sheet name="${xml(names[index] as string)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("");

  const sheetRels = specs
    .map(
      (_spec, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join("\n");

  const parts: ZipEntry[] = [
    {
      name: "[Content_Types].xml",
      bytes: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${overrides}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
    },
    {
      name: "_rels/.rels",
      bytes: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    },
    {
      name: "xl/workbook.xml",
      bytes: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheetList}</sheets>
</workbook>`),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      bytes: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheetRels}
<Relationship Id="${stylesRel}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    },
    {
      name: "xl/styles.xml",
      // Decided by the sheets actually handed in — see `stylesXml()` for why
      // that conditional is load-bearing rather than tidy.
      bytes: encoder.encode(
        stylesXml(
          specs.some((spec) => spec.rows.some((row) => row.some(isFormatted))),
        ),
      ),
    },
    ...specs.map((spec, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      bytes: encoder.encode(sheetXml(spec)),
    })),
  ];

  return zip(parts);
}

/**
 * Sheet names, cleaned and then made unique.
 *
 * A collision gets " 2", " 3" and so on appended, with the base trimmed so the
 * result still fits Excel's 31 characters. Deliberately NOT a throw: a workbook
 * whose third sheet is called "Campus-Wise Summary 2" is a readable document,
 * and one that refuses to build is a download button that does nothing.
 */
function uniqueSheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const base = sheetName(raw);
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    for (let n = 2; ; n += 1) {
      const suffix = ` ${n}`;
      const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  });
}
