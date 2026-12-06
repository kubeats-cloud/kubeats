import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  EMPTY_STUDENT_LEAD_CATALOGUE,
  makeStudentLeadSchema,
  makeStudentStatusChangeSchema,
  studentStatusIsOpen,
  subStatusesForStatus,
  type StudentLeadCatalogue,
} from "@/lib/validation/student-lead";
import {
  DEFAULT_STUDENT_LEAD_SORT,
  emptyStudentLeadFilters,
  readStudentLeadFilters,
  readStudentLeadSort,
  STUDENT_LEAD_COLUMNS,
  studentLeadFiltersActive,
  studentLeadHref,
  studentLeadParams,
  studentLeadSortHref,
} from "@/lib/student-lead-table";

/**
 * The student-lead form's rules, and the listing's query model.
 *
 * The behavioural half — that an open status really does leave one pending
 * follow-up, that closing closes it, that reopening demands a fresh date —
 * needs authenticated sessions and lives in
 * tests/integration/student-leads.test.ts. This is the shape layer.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

const OPEN = "11111111-1111-4111-8111-111111111111";
const CLOSED = "22222222-2222-4222-8222-222222222222";
const SUB_OF_OPEN = "33333333-3333-4333-8333-333333333333";
const SUB_OF_CLOSED = "44444444-4444-4444-8444-444444444444";
const PROGRAM = "55555555-5555-4555-8555-555555555555";

const catalogue: StudentLeadCatalogue = {
  statuses: [
    { id: OPEN, name: "Counselling Pending", category: "open" },
    { id: CLOSED, name: "Not Interested", category: "closed" },
  ],
  subStatuses: [
    { id: SUB_OF_OPEN, statusId: OPEN, name: "Fees Discussion Pending" },
    { id: SUB_OF_CLOSED, statusId: CLOSED, name: "Financial Issue" },
  ],
  programs: [{ id: PROGRAM, name: "B.Tech Computer Science" }],
};

const base = {
  student_name: "Asha Mehta",
  mobile: "",
  email: "",
  program_id: "",
  status_id: OPEN,
  sub_status_id: "",
  follow_up_date: "2026-12-20",
  remarks: "",
};

describe("makeStudentLeadSchema — a factory, never a hardcoded list", () => {
  /**
   * ⚠ THE RULE `makeVisitSchema()` EXISTS FOR, asserted rather than trusted.
   * The vocabulary lives in `public.lead_statuses`, which an admin extends
   * from Settings — so a schema holding its own list would refuse the very
   * status the database just accepted, and would go on refusing it until
   * somebody shipped a deploy.
   */
  it("accepts a status the catalogue has and refuses one it does not", () => {
    expect(makeStudentLeadSchema(catalogue).safeParse(base).success).toBe(true);

    const unknown = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      status_id: "99999999-9999-4999-8999-999999999999",
    });
    expect(unknown.success).toBe(false);

    // The SAME submission against a catalogue that has that status passes —
    // which is the half that proves the list is the catalogue's and not the
    // schema's.
    const widened = makeStudentLeadSchema({
      ...catalogue,
      statuses: [
        ...catalogue.statuses,
        {
          id: "99999999-9999-4999-8999-999999999999",
          name: "Added by an admin",
          category: "open",
        },
      ],
    });
    expect(
      widened.safeParse({
        ...base,
        status_id: "99999999-9999-4999-8999-999999999999",
      }).success,
    ).toBe(true);
  });

  it("holds no status literal of its own", () => {
    const source = read("src/lib/validation/student-lead.ts");
    // The two CATEGORY values are legitimately here — they are the column's
    // own vocabulary. No status NAME may be.
    for (const name of [
      "New Lead",
      "Interested",
      "Contacted",
      "Admission Confirmed",
      "Not Interested",
    ]) {
      expect(source, name).not.toContain(name);
    }
  });

  it("refuses every status when the catalogue is empty, rather than any", () => {
    const empty = makeStudentLeadSchema(EMPTY_STUDENT_LEAD_CATALOGUE);
    expect(empty.safeParse(base).success).toBe(false);
  });
});

describe("the conditional follow-up date", () => {
  /**
   * The rule is driven by the chosen STATUS, not by anything the rep typed —
   * `refineStatusDrivenDates()`'s shape (visit.ts:402-431). The database's
   * backstop is FO048.
   */
  it("requires a date on an OPEN status and names the status in the message", () => {
    const missing = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      follow_up_date: "",
    });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      const issue = missing.error.issues.find((i) =>
        i.path.includes("follow_up_date"),
      );
      expect(issue).toBeDefined();
      // Naming the status is what makes the error actionable: "a follow-up
      // date is needed" without saying which choice asked for it is not.
      expect(issue?.message).toContain("Counselling Pending");
    }
  });

  it("does NOT require one on a CLOSED status", () => {
    const parsed = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      status_id: CLOSED,
      sub_status_id: "",
      follow_up_date: "",
    });
    expect(parsed.success).toBe(true);
  });

  /**
   * ⚠ A DATE ALONGSIDE A CLOSED STATUS IS ACCEPTED, NOT REFUSED, and that is
   * deliberate. 0088 nulls it, and the action discards it before the RPC — so
   * refusing it here would make a rep clear a field that is about to be
   * hidden, after they changed their mind about the status.
   */
  it("tolerates a stale date left behind when the status turns closed", () => {
    const parsed = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      status_id: CLOSED,
      sub_status_id: "",
      follow_up_date: "2026-12-20",
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses a date that is not a date", () => {
    const parsed = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      follow_up_date: "20-12-2026",
    });
    expect(parsed.success).toBe(false);
  });

  /**
   * REOPENING NEEDS NO SPECIAL CASE ANYWHERE — in TypeScript or in SQL. 0088
   * nulls the date on close, so a reopen is just an open status with no date
   * and the ordinary rule above asks for one. This asserts the ABSENCE of a
   * branch, which is the thing a later edit is most likely to add back.
   */
  it("treats a reopen as an ordinary open status, with no reopen branch", () => {
    const reopening = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      status_id: OPEN,
      follow_up_date: "",
    });
    expect(reopening.success).toBe(false);

    const source = read("src/lib/validation/student-lead.ts");
    expect(source.toLowerCase()).not.toMatch(/if\s*\(\s*\w*reopen/);
  });
});

describe("the sub-status must belong to the status", () => {
  it("accepts a child of the chosen status", () => {
    expect(
      makeStudentLeadSchema(catalogue).safeParse({
        ...base,
        sub_status_id: SUB_OF_OPEN,
      }).success,
    ).toBe(true);
  });

  /**
   * The realistic case is not tampering: it is a rep changing the status with
   * a sub-status already chosen. FO047 is the database's backstop.
   */
  it("refuses another status's child, on the sub_status field", () => {
    const parsed = makeStudentLeadSchema(catalogue).safeParse({
      ...base,
      sub_status_id: SUB_OF_CLOSED,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((i) => i.path.includes("sub_status_id")),
      ).toBe(true);
    }
  });

  it("refuses a sub-status the catalogue no longer has", () => {
    expect(
      makeStudentLeadSchema(catalogue).safeParse({
        ...base,
        sub_status_id: "88888888-8888-4888-8888-888888888888",
      }).success,
    ).toBe(false);
  });

  /** The picker's own filter, and the form's guard, are one function. */
  it("narrows sub-statuses to the chosen parent and to none when there is no parent", () => {
    expect(subStatusesForStatus(catalogue, OPEN).map((r) => r.name)).toEqual([
      "Fees Discussion Pending",
    ]);
    expect(subStatusesForStatus(catalogue, CLOSED).map((r) => r.name)).toEqual([
      "Financial Issue",
    ]);
    expect(subStatusesForStatus(catalogue, null)).toEqual([]);
  });
});

describe("the optional fields — may be absent, never wrong", () => {
  it("accepts an absent mobile and refuses a malformed one", () => {
    expect(
      makeStudentLeadSchema(catalogue).safeParse({ ...base, mobile: "" }).success,
    ).toBe(true);
    expect(
      makeStudentLeadSchema(catalogue).safeParse({ ...base, mobile: "9876543210" })
        .success,
    ).toBe(true);
    for (const bad of ["98765", "98765432100", "98765abcde", "+919876543210"]) {
      expect(
        makeStudentLeadSchema(catalogue).safeParse({ ...base, mobile: bad }).success,
        bad,
      ).toBe(false);
    }
  });

  it("accepts an absent email and refuses a malformed one", () => {
    expect(
      makeStudentLeadSchema(catalogue).safeParse({ ...base, email: "" }).success,
    ).toBe(true);
    expect(
      makeStudentLeadSchema(catalogue).safeParse({
        ...base,
        email: "asha@example.com",
      }).success,
    ).toBe(true);
    for (const bad of ["asha", "asha@", "@example.com", "asha @example.com"]) {
      expect(
        makeStudentLeadSchema(catalogue).safeParse({ ...base, email: bad }).success,
        bad,
      ).toBe(false);
    }
  });

  it("refuses a name that is only punctuation", () => {
    expect(
      makeStudentLeadSchema(catalogue).safeParse({ ...base, student_name: "---" })
        .success,
    ).toBe(false);
    expect(
      makeStudentLeadSchema(catalogue).safeParse({ ...base, student_name: "  " })
        .success,
    ).toBe(false);
  });

  it("normalises an empty optional to null rather than to an empty string", () => {
    const parsed = makeStudentLeadSchema(catalogue).safeParse(base);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.mobile).toBeNull();
      expect(parsed.data.email).toBeNull();
      expect(parsed.data.program_id).toBeNull();
      expect(parsed.data.sub_status_id).toBeNull();
      expect(parsed.data.remarks).toBeNull();
    }
  });
});

describe("studentStatusIsOpen — the one place the app answers it", () => {
  it("reads the category off the catalogue, and is false for the unknown", () => {
    expect(studentStatusIsOpen(catalogue, OPEN)).toBe(true);
    expect(studentStatusIsOpen(catalogue, CLOSED)).toBe(false);
    expect(studentStatusIsOpen(catalogue, null)).toBe(false);
    expect(studentStatusIsOpen(catalogue, "nope")).toBe(false);
  });
});

describe("the status-change schema", () => {
  const change = {
    lead_id: "66666666-6666-4666-8666-666666666666",
    status_id: OPEN,
    sub_status_id: "",
    follow_up_date: "2026-12-20",
    remarks: "",
  };

  it("asks the same date rule as the full form", () => {
    expect(makeStudentStatusChangeSchema(catalogue).safeParse(change).success).toBe(
      true,
    );
    expect(
      makeStudentStatusChangeSchema(catalogue).safeParse({
        ...change,
        follow_up_date: "",
      }).success,
    ).toBe(false);
    expect(
      makeStudentStatusChangeSchema(catalogue).safeParse({
        ...change,
        status_id: CLOSED,
        follow_up_date: "",
      }).success,
    ).toBe(true);
  });

  /**
   * It asks for NOTHING a status change does not move — the reason
   * `statusCampusSchema` is separate from `statusSchema`: resending the name,
   * the mobile and the programme would risk overwriting one with a stale
   * client-side value.
   */
  it("carries no field the status change does not touch", () => {
    const parsed = makeStudentStatusChangeSchema(catalogue).safeParse(change);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(Object.keys(parsed.data).sort()).toEqual([
        "follow_up_date",
        "lead_id",
        "remarks",
        "status_id",
        "sub_status_id",
      ]);
    }
  });
});

describe("the listing's query model", () => {
  it("defaults to newest first and clamps a hand-edited sort", () => {
    expect(readStudentLeadSort(undefined, undefined)).toEqual(
      DEFAULT_STUDENT_LEAD_SORT,
    );
    expect(readStudentLeadSort("student_name", "asc")).toEqual({
      key: "student_name",
      dir: "asc",
    });
    // ⚠ THE SORT KEY REACHES `.order()`, so an unchecked value from a URL
    // would be a column name a stranger chose. It falls back rather than
    // throwing: a hand-edited parameter should show the default list.
    expect(readStudentLeadSort("id; drop table", "sideways")).toEqual(
      DEFAULT_STUDENT_LEAD_SORT,
    );
  });

  it("reads multi-value filters and drops a malformed date", () => {
    const filters = readStudentLeadFilters({
      q: "  Asha  ",
      program: [PROGRAM],
      status: [OPEN, CLOSED],
      cat: ["open", "sideways"],
      from: "2026-12-01",
      to: "not-a-date",
    });
    expect(filters.q).toBe("Asha");
    expect(filters.statusIds).toEqual([OPEN, CLOSED]);
    // Narrowed to the two the column accepts, so a third cannot reach the
    // query as a category nothing matches.
    expect(filters.categories).toEqual(["open"]);
    expect(filters.from).toBe("2026-12-01");
    // Dropped rather than refused: nothing is being written, and the honest
    // answer for a read is the unfiltered list.
    expect(filters.to).toBeNull();
  });

  /**
   * ⚠ ENTRIES, NOT A RECORD — the reason `auditHref()` is not used on this
   * screen. A record's second value overwrites the first, so a pager link
   * would drop all but one value of every multi-select and page two would
   * show a wider list than page one.
   */
  it("keeps every value of a multi-select across a pager link", () => {
    const filters = { ...emptyStudentLeadFilters(), statusIds: [OPEN, CLOSED] };
    const href = studentLeadHref(
      studentLeadParams(filters, DEFAULT_STUDENT_LEAD_SORT),
      2,
    );
    const params = new URLSearchParams(href.split("?")[1]);
    expect(params.getAll("status")).toEqual([OPEN, CLOSED]);
    expect(params.get("page")).toBe("2");
  });

  it("omits the default sort and page 1 from the URL entirely", () => {
    expect(
      studentLeadHref(
        studentLeadParams(emptyStudentLeadFilters(), DEFAULT_STUDENT_LEAD_SORT),
        1,
      ),
    ).toBe("/student-leads");
  });

  it("reverses the active column and resets to page 1 on a re-sort", () => {
    const filters = emptyStudentLeadFilters();
    const href = studentLeadSortHref("created_at", filters, {
      key: "created_at",
      dir: "desc",
    });
    expect(new URLSearchParams(href.split("?")[1]).get("dir")).toBe("asc");
    // A reorder makes the current page number meaningless; landing on page
    // four of a newly sorted list reads as a bug.
    expect(href).not.toContain("page=");
  });

  it("knows when any filter is active", () => {
    expect(studentLeadFiltersActive(emptyStudentLeadFilters())).toBe(false);
    expect(
      studentLeadFiltersActive({ ...emptyStudentLeadFilters(), q: "a" }),
    ).toBe(true);
    expect(
      studentLeadFiltersActive({ ...emptyStudentLeadFilters(), from: "2026-01-01" }),
    ).toBe(true);
  });

  /**
   * The three a reader may never fold away: the frozen name column (the only
   * thing identifying a row), the status (what the screen is about), and
   * Actions (the way out of the table).
   */
  it("keeps Student Name, Status and Actions out of the column picker", () => {
    const fixed = STUDENT_LEAD_COLUMNS.filter((c) => !c.hideable).map((c) => c.key);
    expect(fixed).toEqual(["name", "status", "actions"]);
  });
});

describe("the wiring the rest of Pass 2 rests on", () => {
  const actions = read("src/lib/student-lead-actions.ts");
  const reads = read("src/lib/student-leads.ts");

  it("exports only async functions from the actions file", () => {
    expect(actions.startsWith('"use server";')).toBe(true);
    expect(actions.match(/^export\s+(?!async function)\S+/gm) ?? []).toEqual([]);
  });

  /** Every write is an RPC, because every write touches more than one table. */
  it("writes through the RPCs and never with a bare insert or update", () => {
    for (const rpc of [
      "create_student_lead",
      "update_student_lead",
      "change_student_lead_status",
      "complete_student_follow_up",
    ]) {
      expect(actions, rpc).toContain(`.rpc("${rpc}"`);
    }
    expect(actions).not.toMatch(/\.from\("student_leads"\)\s*\n?\s*\.insert/);
    expect(actions).not.toMatch(/\.from\("student_leads"\)\s*\n?\s*\.update/);
    expect(actions).not.toMatch(/\.from\("student_follow_ups"\)/);
    expect(actions).not.toContain("createAdminClient");
  });

  /**
   * ⚠ THE SCHEMA IS REBUILT FROM A FRESH CATALOGUE READ IN EVERY ACTION, not
   * taken from what the form was rendered with. That is what closes the
   * stale-page case: a status retired while a rep had the form open is
   * refused with a sentence rather than a 23503.
   */
  it("rebuilds the schema from a fresh catalogue read on every write", () => {
    const writers = [
      "createStudentLead",
      "updateStudentLead",
      "changeStudentLeadStatus",
    ];
    for (const fn of writers) {
      const start = actions.indexOf(`export async function ${fn}`);
      const body = actions.slice(start, actions.indexOf("\n}\n", start));
      expect(body, fn).toContain("await listStudentLeadCatalogue()");
      expect(body, fn).toMatch(/makeStudent(Lead|StatusChange)Schema\(catalogue\)/);
    }
  });

  /**
   * ⚠ THE PICKER FILTERS `is_active` IN-QUERY, WHICH IS NOW THE ONLY PLACE IT
   * IS ASKED. 0089 Part A dropped that condition from the three read
   * POLICIES, so a lead sitting at a retired programme, status or sub-status
   * still displays it to its owner — the bug that fix exists for. The line
   * moved rather than disappearing: `is_active` governs what a picker OFFERS,
   * and this is the query that offers it.
   *
   * Flipping the policy without adding this filter would mean a rep being
   * offered a status an admin had deliberately withdrawn, which is the
   * failure in the other direction.
   */
  it("filters the catalogue to active rows in-query, now the policy does not", () => {
    const start = reads.indexOf("export async function listStudentLeadCatalogue");
    const body = reads.slice(start, reads.indexOf("\n}\n", start));
    // One per catalogue: statuses, sub-statuses, programmes.
    expect(body.match(/\.eq\("is_active", true\)/g) ?? []).toHaveLength(3);
    for (const table of ["lead_statuses", "lead_sub_statuses", "programs"]) {
      expect(body, table).toContain(`.from("${table}")`);
    }
  });

  /** A rep's submitted campus is ignored; it comes from `my_campus()`. */
  it("never sends a campus for a rep", () => {
    expect(actions).toContain("p_campus_id: null");
    expect(actions).not.toMatch(/p_campus_id:\s*textOf/);
  });

  /**
   * The reads apply no role or campus filter of their own — which rows come
   * back is `student_leads_select`'s answer, and an app-side copy would be a
   * second, weaker version of a rule the database already enforces.
   */
  it("leaves scoping to RLS on the listing, and filters only the dashboard by member", () => {
    const start = reads.indexOf("export async function listStudentLeads");
    const body = reads.slice(start, reads.indexOf("\n}\n", start));
    expect(body).not.toMatch(/\.eq\("rep_id"/);
    expect(body).not.toMatch(/\.eq\("campus_id"/);

    // The dashboard DOES filter by member, and that is for correctness of the
    // answer rather than for security: a panel that says "yours" must not
    // show the team's.
    const buckets = reads.indexOf("export async function getStudentFollowUps");
    expect(reads.slice(buckets)).toContain('.eq("rep_id", memberId)');
  });

  /** The search string reaches an `or=(...)` filter and must not rewrite it. */
  it("strips every character PostgREST reads as structure out of the search", () => {
    expect(reads).toMatch(/replace\(\/\[,\(\)\*%_\\\\"'\]\/g, " "\)/);
  });

  /**
   * ⚠ THE REGRESSION THIS FILE EXISTS FOR MOST. `student_lead_history` has NO
   * FOREIGN KEYS — 0058's first property, so deleting a profile or a lead
   * cannot destroy the evidence — and PostgREST resolves an embed THROUGH a
   * foreign key. So `.select("..., profiles(name)")` on that table fails
   * outright with PGRST200: not a null, not a degraded row, the whole read
   * errors and the timeline renders empty with nothing on screen to explain
   * it.
   *
   * It shipped once and was found by opening the page. The integration suite
   * could not catch it: it reads this table as the service role with explicit
   * columns and never exercises an embed. So the shape is pinned here.
   */
  it("never embeds through student_lead_history, which has no foreign keys", () => {
    const start = reads.indexOf("export async function listStudentLeadHistory");
    const body = reads.slice(start, reads.indexOf("\n}\n", start));
    expect(body).toContain('.from("student_lead_history")');

    /*
     * ⚠ THE `.select()` ARGUMENT, NOT THE WHOLE BODY. The function's own
     * comment explains the trap and therefore contains the words
     * "profiles(name)"; a body-wide regex fails on the documentation of the
     * rule rather than on a breach of it — the same mistake Pass 1's rollback
     * assertions made. `lead-parse.test.ts` strips comments for this reason.
     */
    const select = body.slice(
      body.indexOf('.from("student_lead_history")'),
      body.indexOf('.eq("lead_id"'),
    );
    expect(select).not.toMatch(/profiles\s*\(/);
    // The actor is selected as a plain column and resolved separately.
    expect(select).toContain("changed_at, actor");
    expect(body).toContain('.from("profiles")');
  });

  /**
   * ⚠ THE SECOND REGRESSION, AND THE SAME CLASS OF SILENT FAILURE.
   *
   * PostgREST's `.eq("lead_statuses.category", …)` on a DEFAULT (left-join)
   * embed filters the EMBED, not the parent. Every lead still came back and
   * the non-matching ones arrived with a null status — so the Open/Closed
   * filter appeared to do nothing while blanking the Status column on exactly
   * the rows it was meant to remove. No error, no empty result: a control
   * that lies. `!inner` is what pushes the predicate up to the parent rows.
   *
   * AND IT MUST STAY CONDITIONAL. Applied always, the inner join would DROP a
   * lead whose status the reader cannot see rather than showing it
   * unresolved, and losing the row is the worse of the two.
   *
   * ⚠ THE REASON FOR THAT NARROWED IN 0089 AND DID NOT GO AWAY. Until then
   * the common case was a RETIRED status: `lead_statuses_select` gated reads
   * on `is_active`, so retiring one made every lead at it unreadable. 0089
   * dropped that gate precisely because it was a bug — see Part A of that
   * migration — so retirement no longer hides a row. What still can is the
   * CAMPUS SCOPE, which 0089 left untouched: a status scoped away from the
   * reader's campus is not returned, and an unconditional inner join would
   * silently drop those leads from the list.
   *
   * Found by using the filter, not by a test, which is why there is one now.
   */
  it("uses an inner join for the category filter, and only for it", () => {
    const start = reads.indexOf("export async function listStudentLeads");
    const body = reads.slice(start, reads.indexOf("\n}\n", start));

    // The flag, the conditional embed, and the predicate gated on the same flag.
    expect(body).toMatch(/const innerStatus = filters\.categories\.length === 1/);
    expect(body).toContain('lead_statuses${innerStatus ? "!inner" : ""}');
    expect(body).toMatch(/if \(innerStatus\) \{[\s\S]{0,160}lead_statuses\.category/);

    // Never unconditionally inner: that would drop a lead at a retired status.
    expect(body).not.toMatch(/"lead_statuses!inner\(/);
  });

  /**
   * The audit table's FK-lessness is the premise the above rests on, so it is
   * asserted against the migration rather than taken on trust.
   */
  it("keeps student_lead_history free of foreign keys in the migration", () => {
    const up = read("supabase/migrations/0088_student_leads.sql");
    const start = up.indexOf("create table public.student_lead_history (");
    const body = up.slice(start, up.indexOf(");", start));
    expect(body).not.toMatch(/references/i);
    expect(up).toContain(
      "student_lead_history has a foreign key - 0058 deliberately gives its audit table none",
    );
  });
});
