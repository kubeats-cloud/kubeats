import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NOT_PROVIDED,
  REGISTERED_INSTITUTE_COLUMNS,
  UNASSIGNED_LABEL,
  buildRepSummary,
  foldableRegisteredInstituteColumns,
  registeredInstituteCellText,
  registeredInstituteRowsArgs,
  registeredInstitutesLabels,
  registeredInstitutesOptions,
  registeredInstitutesReconcile,
  splitBoards,
  type RegisteredInstituteRow,
  type RegisteredInstitutesBreakdownRow,
  type RegisteredInstitutesSummaryRow,
} from "@/lib/registered-institutes";
import { BOARD_OPTIONS, TYPE_LABELS } from "@/lib/validation/institute";

/**
 * The Registered Institutes Report's shaping layer.
 *
 * ⚠ THE CENTRE OF THIS SUITE IS THE NULL CLASS 12 COUNT. The client's guardrail
 * is explicit — "a missing Class 12 student count is null, not 0; never treat
 * absent as a confirmed zero in any sum or display" — and the natural
 * implementation breaks it in three separate places: the column's `value()`, the
 * Grand Total's `reduce`, and the summary card. Each is asserted below, and
 * migration 0102 §8h asserts the SQL half by refusing to apply if
 * `institute_class12_total()` is ever coalesced.
 *
 * The second centre is the Board / Other Board split, which is the one piece of
 * the report that is DERIVED in TypeScript rather than read from a column —
 * there is no `other_board` on `public.institutes`.
 */

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

/** A row with everything populated. Overridden per test. */
function row(over: Partial<RegisteredInstituteRow> = {}): RegisteredInstituteRow {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    sr_no: 1,
    institute_name: "Agarwal Vidya Mandir",
    institute_type: "school",
    campus_name: "Kolkata Campus",
    rep_name: "Priya Sharma",
    team_lead_name: "Rahul Nair",
    registered_by_name: "Priya Sharma",
    reassigned: false,
    registration_date: "2026-03-12",
    address: "12 Park Street",
    pincode: "700016",
    state: "West Bengal",
    city: "Kolkata",
    area: "Park Street",
    boards: ["CBSE", "NIOS"],
    principal_name: "A Agarwal",
    principal_mobile: "9876543210",
    decision_maker_name: "B Agarwal",
    decision_maker_designation: "Director",
    decision_maker_mobile: "9876543211",
    class11_streams: "commerce, science",
    class12_streams: "commerce, science",
    class12_students: 70,
    status: "Session done",
    total_count: 1,
    ...over,
  };
}

const column = (key: string) => {
  const found = REGISTERED_INSTITUTE_COLUMNS.find((c) => c.key === key);
  if (!found) throw new Error(`no column ${key}`);
  return found;
};

/* ------------------------------------------------------------------ */

describe("the twenty-four columns", () => {
  /**
   * ⚠ TWENTY-FOUR, AND THE NUMBER IS MEANT TO FAIL WHEN A COLUMN IS ADDED. The
   * client listed them by name and then said "plus all other existing
   * registration fields, except the per-stream breakdown" — and that addition is
   * EMPTY, because `instituteSchema` captures sixteen fields and every one is
   * already below (with `boards` becoming two columns and `class12` two). The
   * other thirteen columns on `public.institutes` are activity and audit state,
   * not registration input. A twenty-fifth needs a sentence explaining which of
   * those it is.
   */
  it("is exactly the client's twenty-four, in the client's order", () => {
    expect(REGISTERED_INSTITUTE_COLUMNS).toHaveLength(24);
    expect(REGISTERED_INSTITUTE_COLUMNS.map((c) => c.label)).toEqual([
      "Sr. No.",
      "Institute Name",
      "Institute Type",
      "Campus",
      "Assigned Representative Name",
      "Team Lead Name",
      "Registered By",
      "Registration Date",
      "Complete Address",
      "PIN Code",
      "State",
      "City",
      "Area",
      "Board",
      "Other Board",
      "Principal/Owner Name",
      "Principal/Owner Mobile",
      "Decision Maker Name",
      "Decision Maker Designation",
      "Decision Maker Mobile",
      "Class 11 Streams",
      "Class 12 Streams",
      "Total Approximate Class 12 Students",
      "Current Institute Status",
    ]);
  });

  /**
   * ⚠ THREE COLUMNS, NOT SIX OR NINE. The client's section 4 asks for the
   * per-stream breakdown to be CONSOLIDATED: one Class 11 list, one Class 12
   * list, one total. A per-stream column set would be three more per year.
   */
  it("consolidates the streams into exactly three columns", () => {
    const stream = REGISTERED_INSTITUTE_COLUMNS.filter((c) =>
      /class 1[12]/i.test(c.label),
    );
    expect(stream.map((c) => c.key)).toEqual([
      "class11",
      "class12",
      "class12Students",
    ]);
    // No per-stream column anywhere.
    for (const name of ["science", "commerce", "humanities"]) {
      for (const c of REGISTERED_INSTITUTE_COLUMNS) {
        expect(c.label.toLowerCase()).not.toContain(name);
      }
    }
  });

  /**
   * ⚠ Sr. No. AND Institute Name ARE NOT OFFERABLE IN THE PICKER. A serial
   * number with no row to belong to is not a column, and hiding the FROZEN name
   * column would leave a reader scrolling twenty-two facts about an institute
   * whose name is nowhere on screen.
   */
  it("keeps the two frozen columns out of the column picker", () => {
    expect(
      REGISTERED_INSTITUTE_COLUMNS.filter((c) => c.fixed).map((c) => c.key),
    ).toEqual(["srNo", "name"]);
    expect(foldableRegisteredInstituteColumns()).toHaveLength(22);
    for (const c of foldableRegisteredInstituteColumns()) {
      expect(c.fixed).toBeUndefined();
    }
  });

  it("gives every column a distinct key", () => {
    const keys = REGISTERED_INSTITUTE_COLUMNS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("relabels the institute type from the one vocabulary", () => {
    expect(column("type").value(row({ institute_type: "coaching" }))).toBe(
      TYPE_LABELS.coaching,
    );
    expect(column("type").value(row({ institute_type: "consultant" }))).toBe(
      TYPE_LABELS.consultant,
    );
    // An unknown value is printed rather than dropped — a status an admin added
    // to the type vocabulary (which cannot happen today) would still be visible.
    expect(column("type").value(row({ institute_type: "something" }))).toBe(
      "something",
    );
  });
});

/* ------------------------------------------------------------------ */

describe("Board and Other Board — one array, split here", () => {
  /**
   * ⚠ THERE IS NO `other_board` COLUMN. The registration form offers
   * `BOARD_OPTIONS` as toggles and appends anything else to the SAME `text[]`.
   * Splitting it in SQL would be a second copy of that vocabulary, which is
   * exactly the drift migrations 0010 and 0024 each have an assertion block to
   * prevent — so `registered_institute_rows()` returns the array RAW.
   */
  it("puts the known boards on one side and the rest on the other", () => {
    expect(splitBoards(["CBSE", "NIOS", "ICSE", "Madrasah"])).toEqual({
      board: "CBSE, ICSE",
      otherBoard: "NIOS, Madrasah",
    });
  });

  it("reads the five from BOARD_OPTIONS rather than a list of its own", () => {
    expect(splitBoards([...BOARD_OPTIONS])).toEqual({
      board: BOARD_OPTIONS.join(", "),
      otherBoard: null,
    });
  });

  it("is null on either side when that side is empty, never an empty string", () => {
    expect(splitBoards(["CBSE"])).toEqual({ board: "CBSE", otherBoard: null });
    expect(splitBoards(["NIOS"])).toEqual({ board: null, otherBoard: "NIOS" });
    expect(splitBoards([])).toEqual({ board: null, otherBoard: null });
    expect(splitBoards(null)).toEqual({ board: null, otherBoard: null });
  });

  /**
   * ⚠ ORDER IS PRESERVED, NOT SORTED. A rep ticks CBSE before typing "NIOS" and
   * the array records that; re-sorting would make a row disagree with the
   * institute's own detail page for no gain.
   */
  it("preserves the stored order within each half", () => {
    expect(splitBoards(["ICSE", "CBSE"]).board).toBe("ICSE, CBSE");
    expect(splitBoards(["Zeta", "Alpha"]).otherBoard).toBe("Zeta, Alpha");
  });

  it("trims and drops blanks a direct insert could leave", () => {
    expect(splitBoards([" CBSE ", "", "  "])).toEqual({
      board: "CBSE",
      otherBoard: null,
    });
  });

  it("feeds the two columns from the one split", () => {
    const r = row({ boards: ["CBSE", "NIOS"] });
    expect(column("board").value(r)).toBe("CBSE");
    expect(column("otherBoard").value(r)).toBe("NIOS");
  });

  /** The SQL must not have grown its own copy of the five board names. */
  it("is not duplicated in the migration", () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL(
          "../../supabase/migrations/0102_registered_institutes_report.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const body = sql.slice(sql.indexOf("create function public.registered_institute_rows("));
    for (const board of BOARD_OPTIONS) {
      expect(body).not.toContain(`'${board}'`);
    }
  });
});

/* ------------------------------------------------------------------ */

describe("a missing Class 12 count is null, never zero", () => {
  /**
   * ⚠ THE COLUMN PASSES NULL STRAIGHT THROUGH. `?? 0` here is the single most
   * likely way the client's rule gets broken, and the symptom would be a
   * confident zero in a column a reader sums.
   */
  it("keeps the column's value null rather than coalescing it", () => {
    expect(column("class12Students").value(row({ class12_students: null }))).toBeNull();
    expect(column("class12Students").value(row({ class12_students: 0 }))).toBe(0);
    expect(column("class12Students").value(row({ class12_students: 70 }))).toBe(70);
  });

  /**
   * ⚠ AND A TRUE ZERO STILL READS AS 0. A filtered set in which every institute
   * recorded its streams and all of them are empty is a real 0, and that is the
   * case the null exists to tell apart.
   */
  it("prints Not Provided for null on screen and 0 for a counted zero", () => {
    expect(
      registeredInstituteCellText(
        column("class12Students"),
        row({ class12_students: null }),
      ),
    ).toBe(NOT_PROVIDED);
    expect(
      registeredInstituteCellText(
        column("class12Students"),
        row({ class12_students: 0 }),
      ),
    ).toBe("0");
  });

  it("prints Not Provided for every other absent optional field", () => {
    const blank = row({
      campus_name: null,
      team_lead_name: null,
      address: null,
      pincode: null,
      state: null,
      city: null,
      area: null,
      boards: [],
      principal_name: null,
      principal_mobile: null,
      decision_maker_name: null,
      decision_maker_designation: null,
      decision_maker_mobile: null,
      class11_streams: null,
      class12_streams: null,
      class12_students: null,
      status: null,
      registration_date: null,
      registered_by_name: null,
      rep_name: null,
    });
    for (const c of REGISTERED_INSTITUTE_COLUMNS) {
      if (c.key === "srNo" || c.key === "name") continue;
      if (c.key === "type") continue; // always present — NOT NULL with a CHECK
      expect(registeredInstituteCellText(c, blank)).toBe(NOT_PROVIDED);
    }
  });
});

/* ------------------------------------------------------------------ */

describe("the Representative-Wise Summary", () => {
  const breakdown: RegisteredInstitutesBreakdownRow[] = [
    {
      group_key: "11111111-1111-4111-8111-111111111111",
      label: "Aarav Mehta",
      sub_label: "Kolkata Campus",
      schools: 4,
      coaching: 2,
      consultants: 1,
      total: 7,
      class12_students: 120,
    },
    {
      group_key: "22222222-2222-4222-8222-222222222222",
      label: "Priya Sharma",
      sub_label: "Patna Campus",
      schools: 3,
      coaching: 0,
      consultants: 0,
      total: 3,
      class12_students: null,
    },
    // The UNASSIGNED row: a null key, a null label and a null campus.
    {
      group_key: null,
      label: null,
      sub_label: null,
      schools: 1,
      coaching: 1,
      consultants: 0,
      total: 2,
      class12_students: null,
    },
  ];

  it("names the unowned bucket and marks it", () => {
    const { reps } = buildRepSummary(breakdown);
    const unassigned = reps.find((r) => r.unassigned);
    expect(unassigned?.name).toBe(UNASSIGNED_LABEL);
    expect(unassigned?.repId).toBeNull();
    expect(unassigned?.campus).toBeNull();
    // And nothing else is marked.
    expect(reps.filter((r) => r.unassigned)).toHaveLength(1);
  });

  /**
   * ⚠ THE UNASSIGNED ROW IS IN THE SUM. "Total Registered Institutes" counts
   * every institute in scope, owned or not, so a Grand Total that left the
   * unowned ones out would never reconcile with that card. "Shown separately" is
   * not "shown elsewhere".
   */
  it("sums every row, the Unassigned one included", () => {
    const { grandTotal } = buildRepSummary(breakdown);
    expect(grandTotal).toEqual({
      schools: 8,
      coaching: 3,
      consultants: 1,
      total: 12,
      class12Students: 120,
    });
  });

  /**
   * ⚠ NULL-SAFE, THE SAME WAY `sum()` IS IN SQL: null when NO group records a
   * count, and the sum of those that do otherwise. `reduce((a, b) => a + (b ??
   * 0), 0)` would print a confident 0 for a registry nobody has counted, which
   * is the client's rule broken in the place a reader looks first.
   */
  it("returns a null Class 12 total when no group records one", () => {
    const { grandTotal } = buildRepSummary(
      breakdown.map((r) => ({ ...r, class12_students: null })),
    );
    expect(grandTotal.class12Students).toBeNull();
  });

  it("returns a true zero when a group recorded zero", () => {
    const { grandTotal } = buildRepSummary([
      { ...(breakdown[0] as RegisteredInstitutesBreakdownRow), class12_students: 0 },
      { ...(breakdown[1] as RegisteredInstitutesBreakdownRow), class12_students: null },
    ]);
    expect(grandTotal.class12Students).toBe(0);
  });

  it("is empty but well-formed for a filter that matches nothing", () => {
    const { reps, grandTotal } = buildRepSummary([]);
    expect(reps).toEqual([]);
    expect(grandTotal.total).toBe(0);
    expect(grandTotal.class12Students).toBeNull();
  });
});

/* ------------------------------------------------------------------ */

describe("the reconciliation the page prints", () => {
  const summary = (over: Partial<RegisteredInstitutesSummaryRow> = {}) =>
    ({
      total_institutes: 12,
      schools: 8,
      coaching: 3,
      consultants: 1,
      assigned: 10,
      unassigned: 2,
      class12_students: 120,
      filter_options: {},
      ...over,
    }) as RegisteredInstitutesSummaryRow;

  it("passes when all three invariants hold", () => {
    expect(registeredInstitutesReconcile(summary(), { total: 12 })).toBe(true);
  });

  it("fails when the three types do not partition the total", () => {
    expect(registeredInstitutesReconcile(summary({ schools: 7 }), { total: 12 })).toBe(
      false,
    );
  });

  it("fails when assigned plus unassigned does not partition the total", () => {
    expect(
      registeredInstitutesReconcile(summary({ unassigned: 1 }), { total: 12 }),
    ).toBe(false);
  });

  /**
   * ⚠ THIS IS THE ONE THE LEADS REPORT CANNOT ASSERT. There, a source may be
   * worked by several reps, so the rep cards legitimately sum to MORE than the
   * distinct lead count and the two disagree by design. Here an institute has
   * exactly one owner, so the rep rows PARTITION the set and the sum is exact —
   * which is why the page checks it rather than explaining a gap.
   */
  it("fails when the representative rows do not sum to the total", () => {
    expect(registeredInstitutesReconcile(summary(), { total: 11 })).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

describe("filter options", () => {
  it("relabels only the institute type, and leaves names alone", () => {
    const options = registeredInstitutesOptions({
      type: [
        { value: "school", label: "school" },
        { value: "coaching", label: "coaching" },
      ],
      campus: [{ value: "abc", label: "Kolkata Campus" }],
    });
    expect(options.type).toEqual([
      { value: "coaching", label: TYPE_LABELS.coaching },
      { value: "school", label: TYPE_LABELS.school },
    ]);
    expect(options.campus).toEqual([{ value: "abc", label: "Kolkata Campus" }]);
  });

  it("sorts by label, which is what a reader scans", () => {
    const options = registeredInstitutesOptions({
      city: [
        { value: "Patna", label: "Patna" },
        { value: "Agra", label: "Agra" },
        { value: "Kolkata", label: "Kolkata" },
      ],
    });
    expect(options.city?.map((o) => o.label)).toEqual(["Agra", "Kolkata", "Patna"]);
  });

  it("shapes a null payload rather than throwing", () => {
    expect(registeredInstitutesOptions(null)).toEqual({});
    expect(registeredInstitutesOptions(undefined)).toEqual({});
    expect(registeredInstitutesLabels({})).toEqual({});
  });

  it("builds a value → label lookup per filter key", () => {
    expect(
      registeredInstitutesLabels({
        campus: [{ value: "abc", label: "Kolkata Campus" }],
      }),
    ).toEqual({ campus: { abc: "Kolkata Campus" } });
  });
});

/* ------------------------------------------------------------------ */

describe("the drill-down's RPC arguments", () => {
  /**
   * ⚠ A NULL `rep` MEANS "EVERY REPRESENTATIVE IN SCOPE" AND IS NOT THE SAME
   * QUESTION AS `unassigned`. The Grand Total row's cells pass a null rep; the
   * Unassigned row passes the flag. Collapsing the two would make a grand-total
   * click and an unassigned click the same request, and the panel would list
   * every institute under the heading "Unassigned".
   */
  it("sends the two halves separately", () => {
    expect(
      registeredInstituteRowsArgs({ p_cities: ["Kolkata"] }, { limit: 50, offset: 0 }),
    ).toEqual({
      p_cities: ["Kolkata"],
      p_rep: null,
      p_unassigned: false,
      p_type: null,
      p_sort: null,
      p_dir: null,
      p_limit: 50,
      p_offset: 0,
    });

    const unassigned = registeredInstituteRowsArgs(
      {},
      { rep: null, unassigned: true, type: "school", limit: 25, offset: 25 },
    );
    expect(unassigned.p_rep).toBeNull();
    expect(unassigned.p_unassigned).toBe(true);
    expect(unassigned.p_type).toBe("school");
    expect(unassigned.p_offset).toBe(25);
  });

  it("carries the report's filters through unchanged", () => {
    const filters = { p_campuses: ["abc"], p_q: "Agarwal", p_from: "2026-01-01" };
    const args = registeredInstituteRowsArgs(filters, { limit: 50, offset: 0 });
    for (const [key, value] of Object.entries(filters)) {
      expect(args[key]).toEqual(value);
    }
  });
});

/* ------------------------------------------------------------------ */

describe("the report reads what it is allowed to and nothing more", () => {
  /**
   * ⚠ NO SERVICE ROLE ANYWHERE ON THIS PATH. The drill-down fetches from the
   * BROWSER with the ANON key, under the reader's own session, and migration
   * 0102's scoping is what narrows the rows. A bulk read is exactly where
   * somebody reaches for an elevated key, and the point of this assertion is
   * that reaching for one fails here rather than in review.
   */
  it("never mentions the service role", () => {
    for (const path of [
      "lib/registered-institutes.ts",
      "lib/exports/registered-institutes-export.ts",
      "components/report/registered-institutes-drilldown.tsx",
      "components/report/registered-institutes-view.tsx",
      "app/(app)/institutes/registered-institutes/page.tsx",
      "app/api/export/registered-institutes/route.ts",
    ]) {
      const source = read(path);
      expect(source).not.toContain("SERVICE_ROLE");
      expect(source).not.toContain("createAdminClient");
      expect(source).not.toContain("supabase/admin");
    }
  });

  /**
   * ⚠ THE PAGE DOES NOT RE-FILTER BY ROLE, AND MUST NOT START. The scope is
   * `supervises()`'s, in SQL; a `role === "rep"` branch that narrowed rows here
   * would be a second, weaker copy of the boundary — and the one that a forged
   * request goes straight past.
   */
  it("does not narrow rows by role in the page or the route", () => {
    for (const path of [
      "app/(app)/institutes/registered-institutes/page.tsx",
      "app/api/export/registered-institutes/route.ts",
    ]) {
      const body = read(path)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      // The role may decide WORDING (the eyebrow, the description); it must not
      // reach a filter parameter.
      expect(body).not.toMatch(/p_reps\s*[:=]/);
      expect(body).not.toContain("registered_by");
    }
  });

  /**
   * ⚠ THE EXISTING REPORTS AND THE REGISTRATION FORM ARE UNTOUCHED. The brief
   * forbids modifying them, and the one shared file this feature DID change —
   * `xlsx.ts` — is asserted byte-identical for a single sheet in
   * `xlsx-multisheet.test.ts`.
   */
  it("does not import or re-export anything from the institute form or the old reports", () => {
    const source = read("lib/registered-institutes.ts");
    expect(source).not.toContain("institute-actions");
    expect(source).not.toContain("leads-report");
    expect(source).not.toContain("institute-status-report");
  });
});
