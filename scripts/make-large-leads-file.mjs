/**
 * Generate a large synthetic Meritto-shaped .xlsx, for measuring the chunked
 * lead upload against a file the size the client actually sends.
 *
 * ⚠ NOT A FIXTURE IN THE REPOSITORY, WHICH IS WHY THIS SCRIPT EXISTS. A
 * 100,000-row workbook is 8 MiB; committing one to measure a request size would
 * cost every clone of this repo that much for ever, when the generator is a
 * hundred lines and deterministic. `tests/integration/upload-measure.test.ts`
 * skips itself unless the file is there, so the measurement is repeatable on
 * demand and absent from an ordinary `npm test`.
 *
 *   node scripts/make-large-leads-file.mjs tmp 40000,100000
 *   LEADS_FIXTURE_DIR=tmp npx vitest run tests/integration/upload-measure.test.ts
 *
 * ⚠ THE HEADER SAYS "Source", NOT "SOU", and the data is on the SECOND tab
 * behind a pivot. Both are the client's real shape and both are part of what is
 * being tested: "Source" is the alias this change adds, and the sheet picker
 * has to find the leads tab by its headings rather than by position.
 *
 * ⚠ EVERY ONE OF THE NINETEEN COLUMNS IS POPULATED, which is the worst
 * REALISTIC case rather than a convenient one. The first version of the chunked
 * upload sliced at a flat 1,500 rows on the premise that a row is 250–300 bytes
 * — true only of the client's current export, where ten columns arrive empty.
 * Filled in, a row is nearer 620 bytes and 1,500 of them is 928 KB, which is
 * 7% under the 1 MB body limit: the original bug at a higher threshold. A
 * generator that produced sparse rows would have hidden that.
 */
import { writeFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";

const OUT = process.argv[2] ?? ".";
const COUNTS = (process.argv[3] ?? "40000,100000").split(",").map(Number);

if (COUNTS.some((n) => !Number.isInteger(n) || n < 1)) {
  console.error(
    "usage: node scripts/make-large-leads-file.mjs <out-dir> <rows,rows,...>",
  );
  process.exit(1);
}

const xmlEscape = (value) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function columnName(index) {
  let name = "";
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

/*
 * ⚠ THE HEADER SAYS "Source", NOT "SOU". That is the alias this change adds,
 * and generating the fixture any other way would not exercise it.
 *
 * Two tabs, data on the SECOND, because that is the shape of the client's real
 * export — their report writer puts a payment-status pivot in front of it — and
 * the sheet picker has to find the leads tab by its headings.
 */
const HEADER = [
  "Registered Name",
  "Source",
  "Registered Email",
  "Registered Mobile",
  "State",
  "City",
  "User Id",
  "Payment Status",
  "Candidate id",
  "Programs",
  "Admission Status",
  "Registation Date",
  "Verification Status",
  "Form Initiated",
  "Application Id",
  "Counsellor Status",
  "Counsellor Name",
  "Exam Given",
  "Interview Given",
];

/*
 * ⚠ THE PIVOT'S LABELS ARE THE CLIENT'S REAL ONES, AND ONE OF THEM USED TO BE
 * WRONG HERE. This read ["Approved", "241"], which made the fixture disagree
 * with `leads_report()`'s `payment_status ilike 'Payment Approved'` filter — so
 * a reader comparing the two could not tell which spelling production actually
 * has, and the Leads audit had to reproduce it against a live database to find
 * out. The client's export writes "Payment Approved" and "Payment Pending"; this
 * file exists to be the client's real shape, so it says so.
 *
 * Migration 0095 §F now accepts both spellings as insurance. That is not a
 * licence for this file to carry whichever one it likes: a generator that
 * disagrees with production is how the next person spends an afternoon
 * reproducing a bug that is not there.
 */
const PIVOT = [
  ["Count of Payment Status", ""],
  ["Payment Approved", "241"],
  ["Payment Pending", "239"],
];

const SOURCES = [
  "Google Ads - Performance Max",
  "Meta Lead Ads - Nov",
  "Shiksha",
  "CollegeDekho",
  "Walk-in",
  "", // Unassigned, which must survive at scale too.
];

const STATES = ["Gujarat", "Maharashtra", "Rajasthan", "Madhya Pradesh"];
const CITIES = ["Ahmedabad", "Surat", "Vadodara", "Rajkot", "Pune"];
const COUNSELLORS = [
  "Priyanka Deshmukh",
  "Rahul Mehta",
  "Sneha Iyer",
  "Imran Qureshi",
];

/*
 * Every one of the nineteen columns is populated, which is the WORST realistic
 * case and the one that matters: the first version of this feature sliced by a
 * flat row count on the assumption that a row is 250–300 bytes, which is only
 * true of the client's current export where ten of the columns arrive empty.
 */
function dataRow(index) {
  return [
    `Candidate Number ${index} Ramchandra`,
    SOURCES[index % SOURCES.length],
    `candidate.number.${index}@example.test`,
    `\`+91-${9000000000 + (index % 999999999)}`,
    STATES[index % STATES.length],
    CITIES[index % CITIES.length],
    `USR-${String(index).padStart(8, "0")}`,
    // The client's own two values, verbatim — see the note on PIVOT above.
    index % 2 === 0 ? "Payment Approved" : "Payment Pending",
    `CAND-2026-${String(index).padStart(8, "0")}`,
    "B.Tech Computer Science and Engineering",
    index % 3 === 0 ? "Application Submitted" : "Registered",
    "28/11/2026",
    index % 2 === 0 ? "Verified" : "Pending",
    index % 4 === 0 ? "Yes" : "No",
    `APP-2026-${String(index).padStart(8, "0")}`,
    index % 3 === 0 ? "Contacted" : "Not Contacted",
    COUNSELLORS[index % COUNSELLORS.length],
    index % 5 === 0 ? "Yes" : "No",
    index % 7 === 0 ? "Yes" : "NA",
  ];
}

function workbookOf(sheets) {
  const shared = [];
  const seen = new Map();
  const indexOf = (value) => {
    const hit = seen.get(value);
    if (hit !== undefined) return hit;
    shared.push(value);
    seen.set(value, shared.length - 1);
    return shared.length - 1;
  };

  const parts = {};
  const sheetTags = sheets
    .map((sheet, index) => {
      const rows = sheet.rows
        .map((cells, rowIndex) => {
          const body = cells
            .map(
              (value, columnIndex) =>
                `<c r="${columnName(columnIndex)}${rowIndex + 1}" t="s"><v>${indexOf(value)}</v></c>`,
            )
            .join("");
          return `<row r="${rowIndex + 1}">${body}</row>`;
        })
        .join("");
      parts[`xl/${sheet.path}`] = strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${rows}</sheetData></worksheet>`,
      );
      return `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
    })
    .join("");

  const relationships = sheets
    .map(
      (sheet, index) =>
        `<Relationship Id="rId${index + 1}" Type="worksheet" Target="${sheet.path}"/>`,
    )
    .join("");

  parts["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0"?><workbook><sheets>${sheetTags}</sheets></workbook>`,
  );
  parts["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0"?><Relationships>${relationships}</Relationships>`,
  );
  parts["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0"?><sst count="${shared.length}" uniqueCount="${shared.length}">${shared
      .map((value) => `<si><t>${xmlEscape(value)}</t></si>`)
      .join("")}</sst>`,
  );

  return zipSync(parts, { level: 6 });
}

for (const count of COUNTS) {
  const bytes = workbookOf([
    { name: "Sheet2", rows: PIVOT, path: "worksheets/sheet1.xml" },
    {
      name: "Sheet1",
      rows: [HEADER, ...Array.from({ length: count }, (_, i) => dataRow(i))],
      path: "worksheets/sheet2.xml",
    },
  ]);
  const path = `${OUT}/leads-${count}.xlsx`;
  writeFileSync(path, bytes);
  console.log(
    `${path}  ${count.toLocaleString("en-IN")} rows  ${(bytes.length / 1024 / 1024).toFixed(2)} MiB`,
  );
}
