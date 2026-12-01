import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  LEAD_COLUMNS,
  MAX_CELL_LENGTH,
  MAX_UPLOAD_ROWS,
  leadRowSchema,
  leadUploadSchema,
  normaliseHeader,
  parseLeadSheet,
  stripLeadingBacktick,
} from "@/lib/validation/lead";
import { columnIndex, readSheetGrid, XlsxReadError } from "@/lib/xlsx-read";

/**
 * The leads import, from bytes to rows.
 *
 * Two halves, deliberately tested separately:
 *
 *   readSheetGrid()   bytes -> a rectangular grid of strings. Fed REAL .xlsx
 *                     bytes built here with fflate, not a hand-written array,
 *                     because the bugs worth catching in a reader are all about
 *                     what the FILE FORMAT does — sparse cells, shared strings,
 *                     runs — and a fixture array cannot express any of them.
 *   parseLeadSheet()  grid -> LeadRow[]. Pure, so it is fed arrays.
 *
 * Nothing here touches a database. The RLS and masking guarantees are
 * tests/integration/leads.test.ts's, because they need real sessions.
 */

/* ------------------------------------------------------------------ */
/* The CSP constraint, pinned                                          */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE PARSER MUST STAY ON THE MAIN THREAD, AND THIS IS THE ONLY THING
 * STOPPING THAT FROM SILENTLY REGRESSING.
 *
 * `src/proxy.ts` sets neither `worker-src` nor `child-src`, so both fall back
 * to `default-src 'self'` and a blob-URL Web Worker cannot be constructed at
 * all. fflate's ASYNC api (`unzip`, `inflate`, `decompress`) does exactly that;
 * its SYNC api (`unzipSync`) never does.
 *
 * The two differ by four characters at the import, the async one is the
 * more obvious name, and swapping them would break NOTHING in this suite and
 * NOTHING in a small-file manual test — fflate only reaches for a worker on
 * archives over about 512 KB. The failure would appear on the client's real
 * 1–2 MB export, in production, as a parse that silently never finishes. That
 * is why this is asserted against the source text rather than left to a
 * comment.
 */
describe("the parser's CSP constraint", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../../src/lib/xlsx-read.ts", import.meta.url)),
    "utf8",
  );

  /*
   * ⚠ COMMENTS STRIPPED FIRST, because that module's header EXPLAINS the
   * blob-worker trap and therefore quotes `new Worker(URL.createObjectURL(…))`
   * verbatim. Asserting against the raw text failed on the very documentation
   * that exists to prevent the bug — so the check has to look at code.
   */
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("imports only fflate's synchronous api", () => {
    const importLine = /import \{([^}]*)\} from "fflate";/.exec(code)?.[1];
    expect(importLine).toBeTruthy();
    const named = (importLine ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
    // Add to this list only after checking the new export against
    // fflate/esm/browser.js for a `new Worker(URL.createObjectURL(...))`.
    expect(named).toEqual(["strFromU8", "unzipSync"]);
  });

  it("constructs no worker of its own either", () => {
    expect(code).not.toContain("new Worker");
    expect(code).not.toContain("createObjectURL");
    // And the strip did not simply delete the whole file, which would make the
    // two assertions above pass for the wrong reason.
    expect(code).toContain("export function readSheetGrid");
  });
});

/* ------------------------------------------------------------------ */
/* A real .xlsx, built in memory                                       */
/* ------------------------------------------------------------------ */

/** "A" -> 1 so a cell reference can be written from a column index. */
function columnName(index: number): string {
  let name = "";
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

const xmlEscape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/**
 * The smallest workbook that is still a real one: a shared-string table, a
 * sheet whose cells carry `r` references, and the two parts needed to find the
 * sheet through its relationship.
 *
 * `null` in a row means the cell is ABSENT from the file rather than empty,
 * which is how Excel writes a blank and is the one thing a naive reader gets
 * wrong.
 */
function buildWorkbook(
  rows: (string | null)[][],
  options: { sheetPath?: string; level?: 0 | 6 } = {},
): Uint8Array {
  const sheetPath = options.sheetPath ?? "worksheets/sheet1.xml";
  const level = options.level ?? 6;

  // Every distinct non-null value becomes a shared string, which is what Excel
  // does and what exercises the `t="s"` path.
  const shared: string[] = [];
  const indexOf = (value: string) => {
    const existing = shared.indexOf(value);
    if (existing !== -1) return existing;
    shared.push(value);
    return shared.length - 1;
  };

  const sheetRows = rows
    .map((cells, rowIndex) => {
      const body = cells
        .map((value, columnIndex) =>
          value === null
            ? ""
            : `<c r="${columnName(columnIndex)}${rowIndex + 1}" t="s"><v>${indexOf(value)}</v></c>`,
        )
        .join("");
      return `<row r="${rowIndex + 1}">${body}</row>`;
    })
    .join("");

  const sst = `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
    .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
    .join("")}</sst>`;

  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {
    "xl/workbook.xml": [
      strToU8(
        `<?xml version="1.0"?><workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      { level },
    ],
    "xl/_rels/workbook.xml.rels": [
      strToU8(
        `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="${sheetPath}"/></Relationships>`,
      ),
      { level },
    ],
    "xl/sharedStrings.xml": [strToU8(sst), { level }],
    [`xl/${sheetPath}`]: [
      strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
      ),
      { level },
    ],
  };

  return zipSync(files);
}

const HEADER = [
  "Registered Name",
  "Registered Email",
  "Registered Mobile",
  "State",
  "City",
  "User Id",
  "SOU",
  "Payment Status",
  "Candidate id",
  "Programs",
  "Admission Status",
];

/* ------------------------------------------------------------------ */

describe("readSheetGrid", () => {
  it("reads a real .xlsx through shared strings", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Asha Rao", "asha@example.com"]]),
    );
    expect(grid[0]).toEqual(HEADER);
    expect(grid[1][0]).toBe("Asha Rao");
    expect(grid[1][1]).toBe("asha@example.com");
  });

  /*
   * ⚠ THE ONE THAT MATTERS MOST. Excel omits an empty cell entirely, so reading
   * cells in document order shifts every value after a blank one column left —
   * a Mobile landing under State, which looks like plausible data rather than a
   * bug. Each cell's own `r` attribute is what decides where it goes.
   */
  it("places a cell by its reference, so a missing one does not shift the rest", () => {
    // State (index 3) is absent from the file; City must stay in column 4.
    const grid = readSheetGrid(
      buildWorkbook([
        HEADER,
        ["Asha Rao", "asha@example.com", "9876543210", null, "Ahmedabad"],
      ]),
    );
    expect(grid[1][3]).toBe("");
    expect(grid[1][4]).toBe("Ahmedabad");
    expect(grid[1][2]).toBe("9876543210");
  });

  it("pads short rows so every row has the same width", () => {
    const grid = readSheetGrid(buildWorkbook([HEADER, ["Asha Rao"]]));
    expect(grid[1]).toHaveLength(grid[0].length);
    expect(grid[1].slice(1).every((cell) => cell === "")).toBe(true);
  });

  it("decodes XML entities rather than returning them raw", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Shah & Sons <Trust>"]]),
    );
    expect(grid[1][0]).toBe("Shah & Sons <Trust>");
  });

  /* Both compression methods: Meritto writes deflated, src/lib/xlsx.ts stores. */
  it("reads a stored (uncompressed) archive as well as a deflated one", () => {
    for (const level of [0, 6] as const) {
      const grid = readSheetGrid(buildWorkbook([HEADER, ["Asha Rao"]], { level }));
      expect(grid[1][0]).toBe("Asha Rao");
    }
  });

  /*
   * The first sheet is followed through the relationships rather than assumed
   * to be sheet1.xml — a workbook that has had sheets added and deleted can
   * have no sheet1.xml at all.
   */
  it("follows the relationship to a sheet that is not sheet1.xml", () => {
    const grid = readSheetGrid(
      buildWorkbook([HEADER, ["Asha Rao"]], { sheetPath: "worksheets/sheet7.xml" }),
    );
    expect(grid[1][0]).toBe("Asha Rao");
  });

  it("refuses something that is not a zip with a sentence, not a crash", () => {
    expect(() => readSheetGrid(strToU8("Registered Name,SOU\nAsha,Google"))).toThrow(
      XlsxReadError,
    );
  });

  it("maps column letters past Z", () => {
    expect(columnIndex("A")).toBe(0);
    expect(columnIndex("Z")).toBe(25);
    expect(columnIndex("AA")).toBe(26);
    expect(columnIndex("AB")).toBe(27);
  });
});

/* ------------------------------------------------------------------ */

describe("normaliseHeader", () => {
  it("survives the things that differ between two exports of one report", () => {
    expect(normaliseHeader("Registered Name")).toBe("registered name");
    expect(normaliseHeader("  REGISTERED   NAME  ")).toBe("registered name");
    expect(normaliseHeader("Registered Name:")).toBe("registered name");
    // A non-breaking space, which is what a header copied out of a web table
    // carries. This is the one that actually bites.
    expect(normaliseHeader("Registered Name")).toBe("registered name");
    // And a zero-width joiner, invisible even in rendered text.
    expect(normaliseHeader("SOU​")).toBe("sou");
  });

  it("maps every one of the client's eleven columns", () => {
    const mapped = HEADER.map(
      (heading) => (LEAD_COLUMNS as Record<string, string>)[normaliseHeader(heading)],
    );
    expect(mapped).toEqual([
      "name",
      "email",
      "mobile",
      "state",
      "city",
      "user_id",
      "source_name",
      "payment_status",
      "candidate_id",
      "programs",
      "admission_status",
    ]);
  });
});

/* ------------------------------------------------------------------ */

describe("stripLeadingBacktick", () => {
  /*
   * Meritto writes a mobile as "`+91-...". The backtick is the spreadsheet
   * trick that forces Excel to treat the cell as text; it is not data.
   */
  it("takes the leading backtick off a Meritto mobile", () => {
    expect(stripLeadingBacktick("`+91-9876543210")).toBe("+91-9876543210");
  });

  it("leaves a backtick that is not leading alone, and strips only one", () => {
    expect(stripLeadingBacktick("O`Brien")).toBe("O`Brien");
    expect(stripLeadingBacktick("``odd")).toBe("`odd");
    expect(stripLeadingBacktick("")).toBe("");
  });
});

/* ------------------------------------------------------------------ */

describe("leadRowSchema", () => {
  it("strips the backtick, trims, and collapses blank to null", () => {
    const parsed = leadRowSchema.parse({
      name: "  Asha Rao  ",
      mobile: "`+91-9876543210",
      email: "   ",
      source_name: "Google Ads",
      state: undefined,
      city: null,
    });
    expect(parsed.name).toBe("Asha Rao");
    expect(parsed.mobile).toBe("+91-9876543210");
    // All three ways a spreadsheet says "nothing" must mean the same thing.
    expect(parsed.email).toBeNull();
    expect(parsed.state).toBeNull();
    expect(parsed.city).toBeNull();
  });

  /*
   * ⚠ NOTHING IS REJECTED FOR BEING UGLY. This is somebody else's CRM export,
   * and the client's rule is that one bad cell must never block an upload of
   * four hundred and eighty rows.
   */
  it("accepts a malformed mobile and a missing email rather than refusing", () => {
    const parsed = leadRowSchema.parse({
      name: "Asha Rao",
      mobile: "not a number at all",
      email: null,
      source_name: "Google Ads",
    });
    expect(parsed.mobile).toBe("not a number at all");
    expect(parsed.email).toBeNull();
  });

  it("never trusts a client type - a number or an object becomes text", () => {
    const parsed = leadRowSchema.parse({
      name: 12345,
      mobile: { toString: () => "9876543210" },
      source_name: true,
    });
    expect(parsed.name).toBe("12345");
    expect(parsed.mobile).toBe("9876543210");
    expect(parsed.source_name).toBe("true");
  });

  it("truncates an absurd cell rather than refusing the row", () => {
    const parsed = leadRowSchema.parse({ name: "x".repeat(5000) });
    expect(parsed.name).toHaveLength(MAX_CELL_LENGTH);
  });
});

/* ------------------------------------------------------------------ */

describe("parseLeadSheet", () => {
  const row = (name: string, source: string | null) => [
    name,
    `${name.split(" ")[0].toLowerCase()}@example.com`,
    "`+91-9876543210",
    "Gujarat",
    "Ahmedabad",
    "U1",
    source ?? "",
    "Approved",
    "C1",
    "",
    "",
  ];

  it("maps the client's header row and returns its rows", () => {
    const result = parseLeadSheet([HEADER, row("Asha Rao", "Google Ads")]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toEqual({
      name: "Asha Rao",
      email: "asha@example.com",
      mobile: "+91-9876543210",
      state: "Gujarat",
      city: "Ahmedabad",
      user_id: "U1",
      source_name: "Google Ads",
      payment_status: "Approved",
      candidate_id: "C1",
      // Both arrive empty in the client's current exports, so both are null
      // rather than "" — and neither is required.
      programs: null,
      admission_status: null,
    });
    expect(result.sources).toEqual(["Google Ads"]);
  });

  /*
   * ⚠ COLUMN ORDER IS NOT OURS TO RELY ON. A report rebuilt in Meritto's UI
   * comes out in whatever order the fields were dragged into. Reading by
   * position would put emails under State and look entirely plausible.
   */
  it("maps by heading, not by position", () => {
    const shuffled = ["SOU", "Registered Mobile", "Registered Name"];
    const result = parseLeadSheet([
      shuffled,
      ["Google Ads", "`9876543210", "Asha Rao"],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.rows[0].mobile).toBe("9876543210");
    expect(result.rows[0].source_name).toBe("Google Ads");
  });

  /* A title line or a filter summary above the real header is commonplace. */
  it("finds the header row below a title line", () => {
    const result = parseLeadSheet([
      ["Leads report — generated 1 Dec 2026", "", ""],
      [],
      HEADER,
      row("Asha Rao", "Google Ads"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
  });

  /*
   * ⚠ A BLANK SOU IS AN EXPECTED VALUE AND MUST NEVER BLOCK THE UPLOAD. It
   * becomes a null source, which replace_leads() resolves to the admin-only
   * Unassigned bucket — and it must not appear in the source list, or the
   * mapping screen would offer a row for "".
   */
  it("sends a blank source to Unassigned without failing the file", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Google Ads"),
      row("Binod Kumar", null),
      row("Chandni Shah", "   "),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(3);
    expect(result.rows[1].source_name).toBeNull();
    expect(result.rows[2].source_name).toBeNull();
    expect(result.sources).toEqual(["Google Ads"]);
  });

  it("skips and counts a wholly empty row rather than importing a ghost", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Google Ads"),
      ["", "", "", "", "", "", "", "", "", "", ""],
      ["   "],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.skipped).toBe(2);
  });

  it("returns distinct sources, sorted, for the mapping screen", () => {
    const result = parseLeadSheet([
      HEADER,
      row("Asha Rao", "Website"),
      row("Binod Kumar", "Google Ads"),
      row("Chandni Shah", "Website"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sources).toEqual(["Google Ads", "Website"]);
  });

  it("refuses a file whose headings mean nothing, naming what it needs", () => {
    const result = parseLeadSheet([
      ["Column A", "Column B"],
      ["Asha Rao", "Google Ads"],
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/column headings could not be recognised/i);
  });

  it("refuses a file missing SOU, which is the whole basis of who sees a lead", () => {
    const result = parseLeadSheet([
      ["Registered Name", "Registered Email"],
      ["Asha Rao", "asha@example.com"],
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SOU");
  });

  it("refuses a header row with nothing under it", () => {
    const result = parseLeadSheet([HEADER]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/no data rows/i);
  });

  /* The whole chain, from real bytes, which is what the browser actually does. */
  it("reads real .xlsx bytes end to end", () => {
    const bytes = buildWorkbook([
      HEADER,
      // State absent from the file, exactly as Excel writes a blank.
      ["Asha Rao", "asha@example.com", "`+91-9876543210", null, "Ahmedabad", "U1", "Google Ads"],
    ]);
    const result = parseLeadSheet(readSheetGrid(bytes));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0].name).toBe("Asha Rao");
    expect(result.rows[0].mobile).toBe("+91-9876543210");
    expect(result.rows[0].state).toBeNull();
    expect(result.rows[0].city).toBe("Ahmedabad");
    expect(result.rows[0].source_name).toBe("Google Ads");
  });
});

/* ------------------------------------------------------------------ */

describe("leadUploadSchema", () => {
  const one = {
    source_name: "Google Ads",
    name: "Asha Rao",
    email: null,
    mobile: null,
    state: null,
    city: null,
    user_id: null,
    payment_status: null,
    candidate_id: null,
    programs: null,
    admission_status: null,
  };

  it("accepts rows plus the masked source names", () => {
    const parsed = leadUploadSchema.parse({
      rows: [one],
      maskedSources: ["Google Ads"],
    });
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.maskedSources).toEqual(["Google Ads"]);
  });

  it("refuses an empty upload, which would silently wipe the list", () => {
    expect(
      leadUploadSchema.safeParse({ rows: [], maskedSources: [] }).success,
    ).toBe(false);
  });

  it("bounds how much JSON one action can be made to swallow", () => {
    const rows = Array.from({ length: MAX_UPLOAD_ROWS + 1 }, () => one);
    const parsed = leadUploadSchema.safeParse({ rows, maskedSources: [] });
    expect(parsed.success).toBe(false);
  });

  /*
   * ⚠ THE MASK TRAVELS AS SOURCE NAMES, NOT AS A PER-ROW FLAG. Resolving which
   * rows that covers is replace_leads()'s job, in SQL — a per-row flag computed
   * in the browser would be one the browser could omit for a single row.
   */
  it("has no per-row masked field for a client to set", () => {
    const parsed = leadUploadSchema.parse({
      rows: [{ ...one, masked: false } as typeof one],
      maskedSources: [],
    });
    expect("masked" in parsed.rows[0]).toBe(false);
  });
});
