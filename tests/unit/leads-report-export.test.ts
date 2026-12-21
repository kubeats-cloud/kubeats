import { describe, expect, it } from "vitest";

import {
  buildLeadsReportGridSheet,
  leadsReportSheetWidth,
} from "@/lib/exports/leads-report-export";
import {
  NOT_SET_KEY,
  leadsReportColumns,
  leadsReportGroups,
  shapeLeadsReportSummary,
  shapeLeadsReportV2,
  type LeadsReportSummaryRow,
  type LeadsReportV2Row,
} from "@/lib/leads-report-v2";

/**
 * The leads report grid's .xlsx sheet.
 *
 * ⚠ THE ASSERTION THAT MATTERS IS THE GROUPED HEADER AGAINST THE BODY. A band
 * header is a MERGED cell, and Excel needs the merge declared rather than
 * inferred — so the sheet carries a band row, a label row and a merge list, and
 * all three have to describe the same width. Two of this grid's bands are sized
 * by the DATA, so a literal span would shear the header off the body the week
 * the client's report author adds a counsellor status, in a file nobody
 * re-checks. That is the same colSpan-agrees check the activity grid's export
 * carries, against a grid where it is easier to break.
 */

const row = (over: Partial<LeadsReportV2Row> = {}): LeadsReportV2Row => ({
  rep_id: "rep-a",
  rep_name: "Asha",
  source_name: "Source A",
  total: 0,
  approved: 0,
  pending: 0,
  mobile_verified: 0,
  email_verified: 0,
  both_verified: 0,
  not_verified: 0,
  verification_not_set: 0,
  counsellor_statuses: {},
  form_initiations: {},
  ...over,
});

const summaryRow = (
  over: Partial<LeadsReportSummaryRow> = {},
): LeadsReportSummaryRow => ({
  total_leads: 0,
  approved: 0,
  pending: 0,
  mobile_verified: 0,
  email_verified: 0,
  both_verified: 0,
  not_verified: 0,
  verification_not_set: 0,
  admission: 0,
  admission_available: false,
  reps: 0,
  sources: 0,
  multi_rep_leads: 0,
  filter_options: {},
  ...over,
});

const rows: LeadsReportV2Row[] = [
  row({
    source_name: "Shared",
    total: 4,
    approved: 2,
    pending: 1,
    mobile_verified: 1,
    email_verified: 1,
    both_verified: 1,
    verification_not_set: 1,
    counsellor_statuses: { Interested: 2, [NOT_SET_KEY]: 2 },
    form_initiations: { "FORM INITIATED": 4 },
  }),
  row({
    source_name: "Solo",
    total: 2,
    approved: 1,
    pending: 1,
    not_verified: 2,
    counsellor_statuses: { "Call Back": 2 },
    form_initiations: { [NOT_SET_KEY]: 2 },
  }),
];

const model = () =>
  shapeLeadsReportV2(
    rows,
    shapeLeadsReportSummary(
      summaryRow({ total_leads: 6, approved: 3, pending: 2, multi_rep_leads: 0 }),
    ),
  );

describe("the grid sheet's grouped header", () => {
  const sheet = buildLeadsReportGridSheet(model());
  const groups = leadsReportGroups(model());
  const width = leadsReportSheetWidth(groups);

  it("makes the band row, the label row and the body all the same width", () => {
    const [bandRow, labelRow] = sheet.rows;
    expect(bandRow).toHaveLength(width);
    expect(labelRow).toHaveLength(width);
    // Every data row too — a short row would put a figure under the wrong
    // heading from that point on.
    for (const sheetRow of sheet.rows.slice(2)) {
      if (sheetRow.length === 1) continue; // the per-rep label rows
      expect(sheetRow).toHaveLength(width);
    }
  });

  /*
   * ⚠ THE MERGES ARE DERIVED FROM THE BANDS AND NOT WRITTEN DOWN. Checked by
   * rebuilding them from the groups rather than by listing the expected
   * numbers, so a new counsellor status changes both sides at once and this
   * test keeps meaning what it says.
   */
  it("merges each band over exactly its own columns, after the two frozen ones", () => {
    const merges = sheet.merges ?? [];
    // Source and Total span both header rows.
    expect(merges.slice(0, 2)).toEqual([
      { row: 0, col: 0, rowSpan: 2, colSpan: 1 },
      { row: 0, col: 1, rowSpan: 2, colSpan: 1 },
    ]);

    let col = 2;
    const bands = merges.slice(2);
    expect(bands).toHaveLength(groups.length);
    groups.forEach((group, index) => {
      expect(bands[index]).toEqual({
        row: 0,
        col,
        rowSpan: 1,
        colSpan: group.columns.length,
      });
      col += group.columns.length;
    });
    // The last band ends exactly where the sheet does.
    expect(col).toBe(width);
  });

  it("labels the second header row with every column, in the bands' order", () => {
    const labelRow = sheet.rows[1].slice(2);
    expect(labelRow).toEqual(leadsReportColumns(groups).map((c) => c.label));
  });

  it("freezes past both header rows and both leading columns", () => {
    // At twenty-plus columns a reader scrolling to the far end otherwise loses
    // which source each row is — the same reason the screen freezes them.
    expect(sheet.freezeRows).toBe(2);
    expect(sheet.freezeCols).toBe(2);
    expect(sheet.widths).toHaveLength(width);
  });
});

describe("the grid sheet's body", () => {
  const sheet = buildLeadsReportGridSheet(model());

  it("gives each rep a label row, then their sources, then their subtotal", () => {
    const labels = sheet.rows.map((r) => String(r[0] ?? ""));
    expect(labels).toContain("Asha — 2 sources");
    expect(labels).toContain("Shared");
    expect(labels).toContain("Solo");
    expect(labels).toContain("All sources");
    // ⚠ The rep's name is a ROW, not a column: a flat sheet has no cards, and
    // the Source column must hold only source names because a reader will sort
    // and pivot this file.
    expect(labels).not.toContain("Asha");
  });

  it("writes a rep's subtotal as the sum of their sources", () => {
    const subtotal = sheet.rows.find((r) => r[0] === "All sources");
    expect(subtotal?.[1]).toBe(6);
  });

  /*
   * ⚠ TWO TOTAL ROWS, AND THE DASHES WITH THEM — the same arithmetic the screen
   * prints and for the same reason. "All leads" is distinct; "Sum of rep cards"
   * double-counts a shared source. A number copied into the distinct row's
   * dynamic columns would be a double count wearing a distinct count's label,
   * in the one row whose purpose is being the un-double-counted one.
   */
  it("ends with the distinct row and the sum row, the first dashing the dynamic bands", () => {
    const [distinct, sum] = sheet.rows.slice(-2);
    expect(distinct[0]).toBe("All leads (distinct)");
    expect(distinct[1]).toBe(6);
    expect(sum[0]).toBe("Sum of rep cards");
    expect(sum[1]).toBe(6);

    const groups = leadsReportGroups(model());
    const columns = leadsReportColumns(groups);
    columns.forEach((column, index) => {
      const cell = distinct[2 + index];
      if (column.dynamic) {
        expect(cell, `${column.label} must be dashed on the distinct row`).toBe(
          "—",
        );
      } else {
        expect(typeof cell, `${column.label} must be a figure`).toBe("number");
      }
    });
    // The sum row has a real figure in every column, dynamic ones included.
    for (let index = 0; index < columns.length; index += 1) {
      expect(typeof sum[2 + index]).toBe("number");
    }
  });

  /*
   * ⚠ A FILTERED FILE SAYS SO, AND AN UNFILTERED ONE DOES NOT. There is no
   * filter bar inside a spreadsheet, so a narrowed export is otherwise
   * indistinguishable from one of the whole snapshot — the same argument the
   * printed header makes. The title row shifts every index by one, which is
   * why the merges are built against the header row rather than against 0.
   */
  it("prepends a title row only when a filter was applied, and moves the merges with it", () => {
    const plain = buildLeadsReportGridSheet(model());
    expect(String(plain.rows[0][0])).toBe("Source");
    expect(plain.merges?.[0].row).toBe(0);
    expect(plain.freezeRows).toBe(2);

    const filtered = buildLeadsReportGridSheet(model(), {
      appliedFilters: ['programme “MBA”'],
    });
    expect(String(filtered.rows[0][0])).toContain("Filtered by");
    expect(String(filtered.rows[0][0])).toContain("MBA");
    expect(String(filtered.rows[1][0])).toBe("Source");
    // Every merge moves down a row with the header it describes.
    for (const merge of filtered.merges ?? []) expect(merge.row).toBe(1);
    expect(filtered.freezeRows).toBe(3);
  });

  it("writes a sheet for an empty report rather than refusing one", () => {
    // Lead Disposition is omitted when there are no keys, so the header is the
    // two fixed bands plus the counsellor allowlist — which is a FIXED five
    // whatever the data holds — and a `colSpan` of zero, which is invalid
    // markup and an invalid merge, cannot arise.
    const empty = buildLeadsReportGridSheet(
      shapeLeadsReportV2([], shapeLeadsReportSummary(null)),
    );
    expect(empty.rows[0]).toEqual([
      "Source",
      "Total",
      "Application Status",
      null,
      null,
      "Verification",
      null,
      null,
      null,
      null,
      "Counsellor Status",
      null,
      null,
      null,
      null,
    ]);
    expect(empty.merges?.every((m) => m.colSpan > 0)).toBe(true);

    /*
     * ⚠ AND THE SHEET'S COLUMNS ARE THE SCREEN'S COLUMNS, which is the whole
     * reason the export reads `leadsReportGroups()` rather than a list of its
     * own. The counsellor band is the five buckets by name and the Verification
     * band has no "Not set" — both of those are decisions made once, in
     * `leads-report-v2.ts`, and this is where the file is held to them.
     */
    expect(empty.rows[1]).toEqual([
      null,
      null,
      "Approved",
      "Pending",
      "Other",
      "Total verified",
      "Mobile only",
      "Email only",
      "Both",
      "Not verified",
      "Interested",
      "Not Interested",
      "Follow-up",
      "Interested Lead",
      "Other / Not Set",
    ]);
  });
});
