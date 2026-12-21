import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/errors";
import {
  BOARD_OPTIONS,
  TYPE_LABELS,
  type InstituteType,
} from "@/lib/validation/institute";
import { formatDate } from "@/lib/dates";

/**
 * The Registered Institutes Report: the RPC shapes, the reads, the shaping, and
 * the twenty-four-column table.
 *
 * ⚠ NO `server-only`, AND IT CANNOT HAVE ONE. The drill-down panel fetches from
 * the BROWSER, exactly as `LeadsDrilldownPanel` does, and that is safe for the
 * same reason the screen is: migration 0102's three functions scope themselves
 * through `public.supervises()`, raise for a representative the caller does not
 * supervise, and the browser client carries the ANON key so nothing is elevated
 * on this path.
 *
 * ⚠ THIS FILE OWNS THE COLUMN LIST, AND IT IS THE ONLY PLACE IT EXISTS. The
 * table, the column-visibility picker and all four sheets of the download read
 * `REGISTERED_INSTITUTE_COLUMNS`, so a column cannot appear on screen and be
 * missing from the file, or carry two different headings in the two places. That
 * is the same discipline `leadsReportGroups()` enforces for the leads grid, and
 * `tests/unit/registered-institutes-report.test.ts` pins the count at the
 * client's twenty-four.
 */

/* ------------------------------------------------------------------ */
/* The RPC shapes                                                      */
/* ------------------------------------------------------------------ */

/** `registered_institutes_summary()`'s single row. */
export interface RegisteredInstitutesSummaryRow {
  total_institutes: number;
  schools: number;
  coaching: number;
  consultants: number;
  assigned: number;
  unassigned: number;
  /**
   * ⚠ NULLABLE, AND A NULL IS NOT A ZERO. Null means no institute in the
   * filtered set records a Class 12 count at all, which the card prints as
   * "Not Provided". See `institute_class12_total()` in migration 0102 §2.
   */
  class12_students: number | null;
  filter_options: Record<string, RegisteredInstitutesOption[]> | null;
}

/** One option of one filter, as `filter_options` carries it. */
export interface RegisteredInstitutesOption {
  value: string;
  label: string;
}

/** One row of `registered_institutes_breakdown()`. */
export interface RegisteredInstitutesBreakdownRow {
  /** Rep id / campus id / the state. NULL is the UNASSIGNED row of 'rep'. */
  group_key: string | null;
  /** Representative name / campus name / state. NULL for Unassigned. */
  label: string | null;
  /** The REP's own campus / null / the city. */
  sub_label: string | null;
  schools: number;
  coaching: number;
  consultants: number;
  total: number;
  /** NULL — never 0 — when nothing in this group records a count. */
  class12_students: number | null;
}

/** One row of `registered_institute_rows()`, exactly as the RPC returns it. */
export interface RegisteredInstituteRow {
  id: string;
  /** `bigint` over the wire — PostgREST sends it as a number or a string. */
  sr_no: number | string;
  institute_name: string;
  institute_type: string;
  campus_name: string | null;
  rep_name: string | null;
  team_lead_name: string | null;
  /** The ORIGINAL registrar — not `rep_name` once an institute has moved. */
  registered_by_name: string | null;
  reassigned: boolean;
  registration_date: string | null;
  address: string | null;
  pincode: string | null;
  state: string | null;
  city: string | null;
  area: string | null;
  /** ⚠ RAW. Board and Other Board are this array split — see `splitBoards()`. */
  boards: string[] | null;
  principal_name: string | null;
  principal_mobile: string | null;
  decision_maker_name: string | null;
  decision_maker_designation: string | null;
  decision_maker_mobile: string | null;
  class11_streams: string | null;
  class12_streams: string | null;
  /** NULL — never 0 — when this institute records no Class 12 count. */
  class12_students: number | null;
  status: string | null;
  total_count: number | string;
}

/* ------------------------------------------------------------------ */
/* Board and Other Board                                               */
/* ------------------------------------------------------------------ */

/**
 * The client's Board / Other Board pair, from the one `boards` array.
 *
 * ⚠ THERE IS NO `other_board` COLUMN, AND THIS IS WHY THE SPLIT IS HERE RATHER
 * THAN IN SQL. The registration form offers `BOARD_OPTIONS` as toggles and
 * appends anything else the rep types to the SAME `text[]`
 * (`institute-form.tsx`'s `addCustomBoard`). So "Board" is the members of that
 * list and "Other Board" is the remainder — and the list lives in
 * `validation/institute.ts`, which is where the vocabulary belongs. Spelling the
 * five board names in `registered_institute_rows()` would be a second copy of
 * it, which is exactly the drift migrations 0010 and 0024 each carry an
 * assertion block to prevent.
 *
 * ⚠ ORDER IS PRESERVED, NOT SORTED. A rep ticks CBSE before adding "NIOS", and
 * the array records that order; re-sorting would make two institutes with the
 * same boards print the same string, which sounds like an improvement until a
 * reader compares a row against the institute's own detail page and finds them
 * in different orders.
 *
 * Both halves are NULL rather than "" when empty, so the renderer prints
 * "Not Provided" for a missing board exactly as it does for a missing address —
 * `boards` is NOT NULL with a `{}` default and `institutes_boards_present`
 * (0016) requires at least one, so an empty Board half means every board the
 * institute carries is a custom one.
 */
export function splitBoards(boards: readonly string[] | null | undefined): {
  board: string | null;
  otherBoard: string | null;
} {
  const all = (boards ?? []).map((value) => value.trim()).filter(Boolean);
  const known = new Set<string>(BOARD_OPTIONS);
  const board = all.filter((value) => known.has(value));
  const other = all.filter((value) => !known.has(value));
  return {
    board: board.length > 0 ? board.join(", ") : null,
    otherBoard: other.length > 0 ? other.join(", ") : null,
  };
}

/* ------------------------------------------------------------------ */
/* Rendering one value                                                 */
/* ------------------------------------------------------------------ */

/**
 * What a missing optional field reads as.
 *
 * ⚠ THE CLIENT ASKED FOR "blank or Not Provided", AND THE CHOICE BETWEEN THEM IS
 * THE MEDIUM, not the field. On screen a sentence is kinder than an empty cell,
 * which in a twenty-four-column grid is indistinguishable from a rendering bug.
 * In a spreadsheet a BLANK is kinder, because "Not Provided" in a numeric column
 * stops Excel from summing it and in a text column it is a value a reader will
 * filter on by accident. So `NOT_PROVIDED` is the screen's and the export writes
 * null; `registeredInstituteCellText()` is the one place that decides.
 */
export const NOT_PROVIDED = "Not Provided";

/** `en-IN` everywhere a figure is printed, so the grouping never drifts. */
export const figure = (value: number) => value.toLocaleString("en-IN");

/* ------------------------------------------------------------------ */
/* The twenty-four columns                                             */
/* ------------------------------------------------------------------ */

/**
 * One column of the main table.
 *
 * `value` returns what the CELL HOLDS, not how it is drawn: a string, a number,
 * or null for "not provided". The screen renders a null as `NOT_PROVIDED` and
 * the .xlsx writes it as a blank cell — see `NOT_PROVIDED` for why those differ.
 */
export interface RegisteredInstituteColumn {
  /** Stable key: the column-visibility preference is stored against it. */
  readonly key: string;
  /** The heading, exactly as the client's section 3 spells it. */
  readonly label: string;
  /** The sort key migration 0102 §6 knows, or null for a column that cannot. */
  readonly sortKey: string | null;
  /** Right-aligned, and written as a number in the .xlsx. */
  readonly numeric?: true;
  /**
   * ⚠ NOT OFFERABLE IN THE COLUMN PICKER. Sr. No. and Institute Name are the
   * two: a serial number with no row to belong to is not a column, and the
   * Institute Name column is the FROZEN one — hiding it would leave a reader
   * scrolling twenty-two columns of facts about an institute whose name is
   * nowhere on the screen. `ViewPicker` is given the rest.
   */
  readonly fixed?: true;
  readonly value: (row: RegisteredInstituteRow) => string | number | null;
}

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/**
 * The client's twenty-four columns, in the client's own order.
 *
 * ⚠ TWENTY-FOUR, AND THE TEST PINS THE NUMBER. The brief lists them by name and
 * then says "plus all other existing registration fields, except the per-stream
 * breakdown". That addition is EMPTY and it is worth recording why rather than
 * leaving the next reader to re-derive it: `instituteSchema` captures sixteen
 * fields, and every one of them is already a column below —
 *
 *   name, type, campus_id, address, pincode, state, city, area, boards,
 *   principal_name, principal_mobile, decision_maker_name,
 *   decision_maker_designation, decision_maker_mobile, class11, class12
 *
 * — with `boards` becoming two columns and `class12` becoming two. The other
 * thirteen columns on `public.institutes` are activity and audit state, not
 * registration input: `status_updated_at` / `_by`, `call_status` and its pair,
 * `rep_edits_used` / `rep_edited_at` / `_by`, `deleted_at`, and the keys. None
 * of them is something a rep typed into the registration form, so none is here.
 *
 * ⚠ Sr. No. IS THE RPC's `sr_no` AND NOT AN ARRAY INDEX. The table is
 * server-paginated, so a number counted in the browser would restart at 1 on
 * every page. 0102 §6 computes it as a window over the whole matched set.
 */
export const REGISTERED_INSTITUTE_COLUMNS: readonly RegisteredInstituteColumn[] =
  [
    {
      key: "srNo",
      label: "Sr. No.",
      sortKey: null,
      numeric: true,
      fixed: true,
      value: (row) => Number(row.sr_no) || 0,
    },
    {
      key: "name",
      label: "Institute Name",
      sortKey: "name",
      fixed: true,
      value: (row) => text(row.institute_name),
    },
    {
      key: "type",
      label: "Institute Type",
      sortKey: "type",
      // The vocabulary's own label. 0102 returns the raw column value precisely
      // so this mapping stays in one place — see its §4's filter_options note.
      value: (row) =>
        TYPE_LABELS[row.institute_type as InstituteType] ??
        text(row.institute_type),
    },
    {
      key: "campus",
      label: "Campus",
      sortKey: "campus",
      value: (row) => text(row.campus_name),
    },
    {
      key: "rep",
      label: "Assigned Representative Name",
      sortKey: "rep",
      value: (row) => text(row.rep_name),
    },
    {
      key: "teamLead",
      label: "Team Lead Name",
      sortKey: "team_lead",
      value: (row) => text(row.team_lead_name),
    },
    {
      key: "registeredBy",
      label: "Registered By",
      sortKey: "registered_by",
      /*
       * ⚠ THE ORIGINAL REGISTRAR, WHICH IS A DIFFERENT FACT FROM THE ASSIGNED
       * REPRESENTATIVE. Reassignment rewrites `institutes.registered_by`
       * (FO025), so the current owner is all that column remembers; 0102 §6
       * recovers the original from the FIRST row of
       * `institute_reassignment_history`. For an institute that has never moved
       * the two columns hold the same name, which is correct and is why
       * `reassigned` travels — the table marks the cell rather than guessing.
       */
      value: (row) => text(row.registered_by_name),
    },
    {
      key: "registrationDate",
      label: "Registration Date",
      sortKey: "registration_date",
      // Through dates.ts, which is the only thing in this app allowed to spell a
      // date — see CLAUDE.md on why a locale lookup here would be a hydration bug.
      value: (row) =>
        row.registration_date ? formatDate(row.registration_date) : null,
    },
    {
      key: "address",
      label: "Complete Address",
      sortKey: null,
      value: (row) => text(row.address),
    },
    {
      key: "pincode",
      label: "PIN Code",
      sortKey: "pincode",
      value: (row) => text(row.pincode),
    },
    {
      key: "state",
      label: "State",
      sortKey: "state",
      value: (row) => text(row.state),
    },
    {
      key: "city",
      label: "City",
      sortKey: "city",
      value: (row) => text(row.city),
    },
    {
      key: "area",
      label: "Area",
      sortKey: "area",
      value: (row) => text(row.area),
    },
    {
      key: "board",
      label: "Board",
      // Not sortable: derived here from one array. See
      // REGISTERED_INSTITUTES_SORTS for the argument.
      sortKey: null,
      value: (row) => splitBoards(row.boards).board,
    },
    {
      key: "otherBoard",
      label: "Other Board",
      sortKey: null,
      value: (row) => splitBoards(row.boards).otherBoard,
    },
    {
      key: "principalName",
      label: "Principal/Owner Name",
      sortKey: null,
      value: (row) => text(row.principal_name),
    },
    {
      key: "principalMobile",
      label: "Principal/Owner Mobile",
      sortKey: null,
      value: (row) => text(row.principal_mobile),
    },
    {
      key: "decisionMakerName",
      label: "Decision Maker Name",
      sortKey: null,
      value: (row) => text(row.decision_maker_name),
    },
    {
      key: "decisionMakerDesignation",
      label: "Decision Maker Designation",
      sortKey: null,
      value: (row) => text(row.decision_maker_designation),
    },
    {
      key: "decisionMakerMobile",
      label: "Decision Maker Mobile",
      sortKey: null,
      value: (row) => text(row.decision_maker_mobile),
    },
    {
      key: "class11",
      label: "Class 11 Streams",
      sortKey: null,
      /*
       * ⚠ ALL SELECTED STREAMS, AS ONE COMMA LIST — the client's section 4. There
       * is deliberately no per-stream column: the stored shape is unchanged and
       * this is presentation only.
       */
      value: (row) => text(row.class11_streams),
    },
    {
      key: "class12",
      label: "Class 12 Streams",
      sortKey: null,
      value: (row) => text(row.class12_streams),
    },
    {
      key: "class12Students",
      label: "Total Approximate Class 12 Students",
      sortKey: "class12_students",
      numeric: true,
      /*
       * ⚠ NULL PASSES STRAIGHT THROUGH AS NULL. A missing count must never
       * become a 0 — the screen prints "Not Provided" and the .xlsx leaves the
       * cell blank, and neither is a number anything will sum. `?? 0` here is
       * the single most likely way the client's rule gets broken.
       */
      value: (row) => row.class12_students,
    },
    {
      key: "status",
      label: "Current Institute Status",
      sortKey: "status",
      value: (row) => text(row.status),
    },
  ] as const;

/** The columns a reader may fold away — everything but Sr. No. and the name. */
export const foldableRegisteredInstituteColumns = () =>
  REGISTERED_INSTITUTE_COLUMNS.filter((column) => !column.fixed);

/**
 * One cell, as the SCREEN prints it.
 *
 * The export does NOT go through this — see `NOT_PROVIDED` for why a blank is
 * the right answer in a spreadsheet and a sentence is the right answer on a
 * screen.
 */
export function registeredInstituteCellText(
  column: RegisteredInstituteColumn,
  row: RegisteredInstituteRow,
): string {
  const value = column.value(row);
  if (value === null || value === "") return NOT_PROVIDED;
  return typeof value === "number" ? figure(value) : value;
}

/* ------------------------------------------------------------------ */
/* The reads                                                           */
/* ------------------------------------------------------------------ */

const LOAD_FAILED =
  "We could not load the registered institutes report just now. Please try again in a moment.";

export type RegisteredInstitutesResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/** How many rows one page of the table asks for. */
export const REGISTERED_INSTITUTES_PAGE_SIZE = 50;

/**
 * The summary cards and the filter option universe.
 *
 * ⚠ NOT PAGED, AND THAT IS A PROPERTY OF THE FUNCTION. It aggregates to exactly
 * one row, which cannot be truncated at PostgREST's thousand-row cap. An EMPTY
 * result is shaped rather than refused: zeros and an empty option set, which is
 * the honest reading of a report with nothing in scope.
 */
export async function getRegisteredInstitutesSummary(
  supabase: SupabaseClient,
  filters: Record<string, unknown> = {},
): Promise<RegisteredInstitutesResult<RegisteredInstitutesSummaryRow>> {
  const { data, error } = await supabase.rpc(
    "registered_institutes_summary",
    filters,
  );

  if (error) {
    logError("registered-institutes:summary", error);
    return { ok: false, error: LOAD_FAILED };
  }

  const row = ((data ?? []) as RegisteredInstitutesSummaryRow[])[0] ?? null;
  return {
    ok: true,
    data: row ?? {
      total_institutes: 0,
      schools: 0,
      coaching: 0,
      consultants: 0,
      assigned: 0,
      unassigned: 0,
      /*
       * ⚠ NULL, NOT 0, FOR AN EMPTY REPORT TOO. "Nothing is in scope" is not
       * "nobody has any Class 12 students", and the card says so either way.
       */
      class12_students: null,
      filter_options: {},
    },
  };
}

/** How many breakdown rows one request asks for. PostgREST's own cap. */
const BREAKDOWN_PAGE = 1_000;

/**
 * The breakdown this grouping asks for.
 *
 * ⚠ PAGED, BECAUSE A SET-RETURNING RPC IS SILENTLY TRUNCATED AT 1,000 ROWS. The
 * rep grouping is one row per representative and the campus grouping one per
 * campus, so neither can reach the cap at this client's size — but the state and
 * city grouping is one row per (state, city) PAIR, which grows with the
 * registry's geography rather than with the company, and the .xlsx's third sheet
 * is built from it. A cut there would be a sheet that is quietly short with
 * nothing in the file to say so. The loop stops on the first SHORT page, so the
 * ordinary case is exactly one request.
 *
 * ⚠ SEQUENTIAL, NOT PARALLEL, and the RPC's own `order by label nulls last,
 * sub_label nulls last, group_key nulls last` is what makes that safe: a TOTAL
 * order over the grouping key, so consecutive windows cannot overlap or skip a
 * row.
 */
export async function getRegisteredInstitutesBreakdown(
  supabase: SupabaseClient,
  group: "rep" | "campus" | "state_city",
  filters: Record<string, unknown> = {},
): Promise<RegisteredInstitutesResult<RegisteredInstitutesBreakdownRow[]>> {
  const rows: RegisteredInstitutesBreakdownRow[] = [];

  for (let from = 0; from < 20_000; from += BREAKDOWN_PAGE) {
    const { data, error } = await supabase
      .rpc("registered_institutes_breakdown", { ...filters, p_group: group })
      .range(from, from + BREAKDOWN_PAGE - 1);

    if (error) {
      logError("registered-institutes:breakdown", error);
      return { ok: false, error: LOAD_FAILED };
    }

    const page = (data ?? []) as RegisteredInstitutesBreakdownRow[];
    rows.push(...page);

    // A short page is the end of the set. An EMPTY page ends it too and is the
    // ordinary case when the total is an exact multiple of the page size.
    if (page.length < BREAKDOWN_PAGE) return { ok: true, data: rows };
  }

  logError(
    "registered-institutes:breakdown",
    new Error(
      `registered_institutes_breakdown('${group}') returned at least 20,000 rows; stopped paging.`,
    ),
  );
  return { ok: true, data: rows };
}

/** One page of institute rows, with the size of the set it came from. */
export interface RegisteredInstitutePage {
  rows: RegisteredInstituteRow[];
  /**
   * How many rows the whole scope matches.
   *
   * ⚠ READ OFF THE FIRST ROW, AND ZERO WHEN THERE ARE NO ROWS. `count(*) over
   * ()` produces no row to carry the count when nothing matched, which is the
   * one case the window function cannot answer — and the honest answer there is
   * 0 rather than "unknown".
   */
  total: number;
}

/**
 * What a clicked count on the Representative-Wise Summary asks for.
 *
 * ⚠ `rep` AND `unassigned` ARE SEPARATE FIELDS, NEVER ONE NULLABLE ID, and that
 * is the whole reason this type is shaped the way it is. A null `rep` means
 * "every representative in scope" — which is what the Grand Total row's cells
 * mean — so the Unassigned row cannot be expressed by passing null. Collapsing
 * the two would make a grand-total click and an unassigned click the same
 * request, and the panel would list every institute under the heading
 * "Unassigned". Migration 0102 §6 states the same rule from the SQL side, and
 * `LeadDrillScope`'s `value` / `valueNull` pair is the same decision for the
 * same reason.
 *
 * ⚠ `expected` IS THE FIGURE THAT WAS CLICKED AND IT IS CHECKED. A drill-down
 * that disagrees with its own number is worse than none: a client sees two
 * plausible figures and nothing says which is wrong. So the clicked figure
 * travels and the panel SAYS SO when `total_count` does not match it, rather
 * than quietly rendering a different list.
 */
export interface RegisteredInstitutesDrillScope {
  /** The heading the panel prints. Built where the click happens. */
  title: string;
  /** The clicked representative, or null for a figure that spans reps. */
  rep: string | null;
  /** The Unassigned row. See above for why this is not a null `rep`. */
  unassigned: boolean;
  /** The clicked type column, or null for the row's Total. */
  type: InstituteType | null;
  /** The figure on screen. The panel checks `total_count` against it. */
  expected: number;
}

/** What a drill-down or a page asks `registered_institute_rows()` for. */
export interface RegisteredInstituteRowsQuery {
  /** The clicked representative, or null for every rep in scope. */
  rep?: string | null;
  /** The Unassigned row. NOT the same question as a null `rep` — see 0102 §6. */
  unassigned?: boolean;
  /** The clicked type column, or null for all three. */
  type?: InstituteType | null;
  sort?: string;
  dir?: "asc" | "desc";
  limit: number;
  offset: number;
}

/**
 * The RPC arguments for one query, built in ONE place.
 *
 * ⚠ THE TABLE, THE DRILL-DOWN AND THE DOWNLOAD ALL GO THROUGH THIS, which is
 * what stops the file disagreeing with the screen it was downloaded from. The
 * export route rebuilds a query from its query string and hands it here, so the
 * only way the three could differ is a different query — never a different
 * predicate.
 */
export function registeredInstituteRowsArgs(
  filters: Record<string, unknown>,
  query: RegisteredInstituteRowsQuery,
): Record<string, unknown> {
  return {
    ...filters,
    p_rep: query.rep ?? null,
    // Both halves travel. See `RegisteredInstitutesDrillScope` for why they are
    // two fields rather than one nullable id.
    p_unassigned: query.unassigned ?? false,
    p_type: query.type ?? null,
    p_sort: query.sort ?? null,
    p_dir: query.dir ?? null,
    p_limit: query.limit,
    p_offset: query.offset,
  };
}

export async function getRegisteredInstituteRows(
  supabase: SupabaseClient,
  filters: Record<string, unknown>,
  query: RegisteredInstituteRowsQuery,
): Promise<RegisteredInstitutesResult<RegisteredInstitutePage>> {
  const { data, error } = await supabase.rpc(
    "registered_institute_rows",
    registeredInstituteRowsArgs(filters, query),
  );

  if (error) {
    logError("registered-institutes:rows", error);
    return { ok: false, error: LOAD_FAILED };
  }

  const rows = (data ?? []) as RegisteredInstituteRow[];
  return {
    ok: true,
    data: { rows, total: Number(rows[0]?.total_count ?? 0) || 0 },
  };
}

/**
 * Every row of one query, for the download.
 *
 * ⚠ IT PAGES RATHER THAN ASKING FOR EVERYTHING, because
 * `registered_institute_rows()` CLAMPS `p_limit` at 200 — a forged page size is
 * a memory request wearing a page size, and 0102 §6 refuses to honour one. So
 * the only way to a whole result is repeated windows, which is also what keeps a
 * large registry from being one enormous response.
 *
 * ⚠ AND IT STOPS AT `EXPORT_CAP` RATHER THAN RUNNING FOREVER. The cap is
 * REPORTED to the caller — `truncated` — so the route can say so in the sheet
 * rather than handing back a short file that looks complete. A download that
 * silently stops is the worst of the three possible behaviours, and the client's
 * section 8 asks in terms for "all matching records, not just the current page".
 *
 * SEQUENTIAL, NOT PARALLEL, and the RPC's `(sort, institute_name, id)` is a
 * TOTAL order over the matched set — so consecutive windows cannot overlap or
 * skip a row. An unordered paged read is the classic way to assemble a list with
 * duplicates in it and holes where rows used to be.
 */
export const EXPORT_PAGE = 200;
export const EXPORT_CAP = 50_000;

export async function getAllRegisteredInstituteRows(
  supabase: SupabaseClient,
  filters: Record<string, unknown>,
  query: Omit<RegisteredInstituteRowsQuery, "limit" | "offset">,
): Promise<
  | { ok: true; rows: RegisteredInstituteRow[]; total: number; truncated: boolean }
  | { ok: false; error: string }
> {
  const rows: RegisteredInstituteRow[] = [];
  let total = 0;

  for (let offset = 0; offset < EXPORT_CAP; offset += EXPORT_PAGE) {
    const result = await getRegisteredInstituteRows(supabase, filters, {
      ...query,
      limit: EXPORT_PAGE,
      offset,
    });
    if (!result.ok) return result;

    rows.push(...result.data.rows);
    if (offset === 0) total = result.data.total;

    if (result.data.rows.length < EXPORT_PAGE) {
      return { ok: true, rows, total, truncated: false };
    }
  }

  logError(
    "registered-institutes:rows",
    new Error(
      `registered_institute_rows() reached the ${EXPORT_CAP}-row export cap; the download is truncated.`,
    ),
  );
  return { ok: true, rows, total, truncated: true };
}

/* ------------------------------------------------------------------ */
/* The Representative-Wise Summary                                     */
/* ------------------------------------------------------------------ */

/** One row of the rep-wise table, with the Unassigned row told apart. */
export interface RepSummaryRow {
  /** Null for the Unassigned row, which is not a representative. */
  repId: string | null;
  /** "Unassigned" for the null-keyed row — the client asks for it by name. */
  name: string;
  campus: string | null;
  schools: number;
  coaching: number;
  consultants: number;
  total: number;
  class12Students: number | null;
  /** The Unassigned row, so the table can mark it and the drill-down flag it. */
  unassigned: boolean;
}

/** The label the client asks the unowned bucket to be shown under. */
export const UNASSIGNED_LABEL = "Unassigned";

/**
 * The rep-wise rows, plus the Grand Total — and the reconciliation that makes
 * the total trustworthy.
 *
 * ⚠ THE GRAND TOTAL IS SUMMED HERE RATHER THAN IN SQL, AND THEN CHECKED. One
 * institute has exactly one owner — `registered_by` is a single column, not a
 * many-to-many mapping — so these rows PARTITION the filtered set and summing
 * them is exact. (That is the one way this report is simpler than the leads
 * report, whose grand total MUST be a `count(distinct)` because a source can be
 * worked by several reps, and whose tiles therefore disagree with its cards by
 * design.) Summing in the UI and comparing against the Total Registered card is
 * a STRONGER guarantee than a second SQL aggregate nobody compares: if the two
 * ever disagree the screen says so, rather than printing two plausible figures.
 *
 * ⚠ THE UNASSIGNED ROW IS IN THE SUM. "Total Registered Institutes" counts every
 * institute in scope, owned or not, so a Grand Total that left the unowned ones
 * out would never reconcile with it. It is shown as its own row, last and marked
 * — which is "shown separately", not "shown elsewhere".
 */
export function buildRepSummary(
  rows: readonly RegisteredInstitutesBreakdownRow[],
): {
  reps: RepSummaryRow[];
  grandTotal: Omit<RepSummaryRow, "repId" | "name" | "campus" | "unassigned">;
} {
  const reps: RepSummaryRow[] = rows.map((row) => ({
    repId: row.group_key,
    name: row.group_key === null ? UNASSIGNED_LABEL : (row.label ?? UNASSIGNED_LABEL),
    campus: row.sub_label,
    schools: row.schools,
    coaching: row.coaching,
    consultants: row.consultants,
    total: row.total,
    class12Students: row.class12_students,
    unassigned: row.group_key === null,
  }));

  return {
    reps,
    grandTotal: {
      schools: reps.reduce((sum, row) => sum + row.schools, 0),
      coaching: reps.reduce((sum, row) => sum + row.coaching, 0),
      consultants: reps.reduce((sum, row) => sum + row.consultants, 0),
      total: reps.reduce((sum, row) => sum + row.total, 0),
      /*
       * ⚠ NULL-SAFE, THE SAME WAY `sum()` IS IN SQL: null when NO group records
       * a count, and the sum of those that do otherwise. `reduce((a, b) => a +
       * (b ?? 0), 0)` would print a confident 0 for a registry nobody has
       * counted, which is the client's rule broken in the one place a reader
       * looks first.
       */
      class12Students: reps.some((row) => row.class12Students !== null)
        ? reps.reduce((sum, row) => sum + (row.class12Students ?? 0), 0)
        : null,
    },
  };
}

/**
 * Do the cards and the rows agree?
 *
 * ⚠ ON THE PAGE RATHER THAN IN A TEST, for the reason the leads report's own
 * reconciliation check gives: the failure it guards is SILENT. Every figure
 * would still render and none of them would be trustworthy, and a client who
 * spots a column that does not add up before we do has no way to tell which of
 * the two numbers is wrong. A unit test cannot catch it either, because it would
 * be a property of the client's data rather than of this code.
 *
 * Three invariants, all of which hold by construction in migration 0102:
 *   schools + coaching + consultants = total   (the type CHECK is exhaustive)
 *   assigned + unassigned            = total   (a null owner or not)
 *   the rep rows summed              = total   (one institute, one owner)
 */
export function registeredInstitutesReconcile(
  summary: RegisteredInstitutesSummaryRow,
  grandTotal: { total: number },
): boolean {
  return (
    summary.schools + summary.coaching + summary.consultants ===
      summary.total_institutes &&
    summary.assigned + summary.unassigned === summary.total_institutes &&
    grandTotal.total === summary.total_institutes
  );
}

/* ------------------------------------------------------------------ */
/* Filter option labels                                                */
/* ------------------------------------------------------------------ */

/**
 * `filter_options`, with the one vocabulary this app owns relabelled.
 *
 * ⚠ ONLY `type`. Migration 0102 returns the RAW column value for every option —
 * `{"value": "coaching", "label": "coaching"}` — deliberately, so that the
 * mapping from a stored value to a human word lives in
 * `validation/institute.ts` and nowhere else. Campus, team lead and
 * representative already arrive with real names because those are joins to a
 * `name` column, not vocabulary.
 */
export function registeredInstitutesOptions(
  raw: Record<string, RegisteredInstitutesOption[]> | null | undefined,
): Record<string, RegisteredInstitutesOption[]> {
  const options = { ...(raw ?? {}) };
  if (options.type) {
    options.type = options.type.map((option) => ({
      value: option.value,
      label: TYPE_LABELS[option.value as InstituteType] ?? option.label,
    }));
  }
  /*
   * Sorted by LABEL, which is what a reader is scanning. The RPC's `jsonb_agg
   * (distinct ...)` orders by the whole object — so by `label` first as it
   * happens, but only because "label" sorts before "value" alphabetically, which
   * is a fact about jsonb key order rather than an intention. Sorting here makes
   * it one.
   */
  for (const key of Object.keys(options)) {
    options[key] = [...(options[key] ?? [])].sort((a, b) =>
      a.label.localeCompare(b.label, "en-IN"),
    );
  }
  return options;
}

/** Value → label, per filter key, for the applied-filters sentence. */
export function registeredInstitutesLabels(
  options: Record<string, RegisteredInstitutesOption[]>,
): Record<string, Record<string, string>> {
  const labels: Record<string, Record<string, string>> = {};
  for (const [key, list] of Object.entries(options)) {
    labels[key] = Object.fromEntries(
      list.map((option) => [option.value, option.label]),
    );
  }
  return labels;
}
