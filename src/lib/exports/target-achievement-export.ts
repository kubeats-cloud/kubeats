import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buildWorkbook,
  type CellValue,
  type SheetMerge,
  type SheetSpec,
} from "@/lib/xlsx";
import {
  buildTargetAchievementModel,
  type LeadTargetAchievementRow,
  type LeadTargetModel,
  type LeadTargetRep,
} from "@/lib/lead-targets";
import {
  TARGET_CELLS,
  programFlagOf,
  targetCellText,
  targetColumnGroups,
  type TargetReportFilterValues,
} from "@/lib/lead-target-report";

/**
 * Target vs Achievement, as an .xlsx download.
 *
 * ⚠ IT READS THE SAME MODEL FUNCTIONS THE SCREEN DOES, which is the whole
 * design and the reason this file is short. The sheet is built from
 * `buildTargetAchievementModel()` — the very model the page renders — and every
 * numeric cell goes through `targetCellText()`, the same pure helper the table
 * calls. So a programme with no target reads "—" in the file exactly where it
 * reads "—" on screen, and a rep who beat their target reads 140% in both. A
 * second formatting path here would be a second set of answers to one question,
 * and the client would find the disagreement before we did.
 * `field-activity-export.ts` states the identical rule for its own grid.
 *
 * ⚠ THE PERCENTAGES GO IN AS STRINGS, AND THAT IS A WRITER CONSTRAINT RATHER
 * THAN A PREFERENCE. `xlsx.ts` has no formulas and no number formats — its own
 * header says so, and keeping it that way is what makes it synchronous,
 * dependency-free and byte-asserted. A real 0.6818 with a percent format would
 * need both. More importantly it would need the model's rounding re-done in
 * Excel, so a figure the report prints as 68% could display as 69% in the file
 * somebody forwards. The pre-computed string cannot drift from the screen.
 *
 * ⚠ AND THE DASH IS A STRING TOO, DELIBERATELY NOT A BLANK CELL. An empty cell
 * in a numeric column reads as zero to anyone who sums it, and a target of zero
 * means "nobody committed to this programme" — the exact confusion `pctLabel()`
 * exists to prevent. `percentOf()` has the full argument.
 *
 * SHEET-ONLY, NO ROUTE CONCERNS. This builds bytes; the route under
 * `/api/export/target-achievement/` holds the gate, the parsing and the
 * headers, exactly as `activity-export.ts` and its route divide the work.
 */

export type TargetExportResult =
  | { ok: true; filename: string; bytes: Uint8Array }
  | { ok: false; error: string };

/** The two columns that come before the six numeric ones. */
const LEADING = ["Rep Name", "Program"] as const;

/**
 * A rep's subtotal and the grand total are labelled in the Program column.
 *
 * In the Rep Name column they would be a second rep name; in a column of their
 * own they would be a ninth column that is blank on every data row. The
 * programme column is where "all of this rep's programmes" belongs.
 */
const SUBTOTAL_LABEL = "Total";
const GRAND_LABEL = "All programmes";

/**
 * The flag the screen shows as a badge, as a suffix on the programme name.
 *
 * ⚠ IT TRAVELS WITH THE FILE OR THE FILE IS MISSING THE ONE THING THE REPORT
 * EXISTS TO SURFACE. `programFlagOf()` is the only surfacing of the failure
 * 0084's header says the schema cannot prevent: a target spelled differently
 * from the leads export matches nothing and reports zero achievement for ever,
 * with nothing wrong on the face of it. A spreadsheet is where somebody sits
 * down to reconcile those two spellings, so the signal has to be in it.
 *
 * A parenthesised suffix rather than a column, because a column would be blank
 * on almost every row — and `xlsx.ts` has no cell comments to put it in.
 */
function programCell(row: LeadTargetRep["programs"][number]): string {
  const flag = programFlagOf(row);
  return flag ? `${row.program} (${flag.label})` : row.program;
}

/**
 * One sheet, mirroring the screen's grouped structure.
 *
 * ⚠ THE TWO-LEVEL HEADER IS MERGES, NOT BLANK CELLS — `field-activity-export.ts`
 * makes the argument: leaving the spanned cells empty looks right until
 * somebody sorts or filters the sheet, at which point the band headings detach
 * from their columns. Rep Name and Program are merged DOWN two rows; Target,
 * Achievement and % of Achievement are each merged ACROSS their two.
 *
 * ⚠ AND THE BANDS ARE DERIVED FROM `TARGET_CELLS`, not written out. The screen's
 * table derives its colSpans from the same list through the same function, so a
 * seventh cell added to it lands in both places with its span already right.
 * Written by hand here, this file would be the sixth copy of one ordering and
 * the one nobody re-checks — which is how a column of admission figures ends up
 * under a Forms heading on a client's spreadsheet.
 *
 * ⚠ ONE ROW PER (REP, PROGRAMME), WITH THE REP NAME ON EVERY ROW. Repeating it
 * is what makes the sheet filterable and pivotable, which is why somebody asked
 * for Excel rather than the PDF. Merging it down each rep's block would look
 * tidier and break every one of those operations.
 */
export function buildTargetAchievementSheet(
  model: LeadTargetModel,
  name = "Target vs Achievement",
): SheetSpec {
  const groups = targetColumnGroups();

  const bandRow: CellValue[] = [...LEADING];
  const subRow: CellValue[] = LEADING.map(() => null);
  for (const group of groups) {
    bandRow.push(group.label, ...Array<null>(group.span - 1).fill(null));
    subRow.push(...TARGET_CELLS.filter((cell) => cell.group === group.label).map(
      (cell) => cell.label,
    ));
  }

  const merges: SheetMerge[] = [
    ...LEADING.map((_label, index) => ({
      row: 0,
      col: index,
      rowSpan: 2,
      colSpan: 1,
    })),
  ];
  let col = LEADING.length;
  for (const group of groups) {
    merges.push({ row: 0, col, rowSpan: 1, colSpan: group.span });
    col += group.span;
  }

  const rows: CellValue[][] = [bandRow, subRow];
  /** Every total row, so `boldRows` can name them after the body is built. */
  const totalRows: number[] = [];

  for (const rep of model.reps) {
    for (const program of rep.programs) {
      rows.push([
        rep.repName,
        programCell(program),
        ...TARGET_CELLS.map((cell) => targetCellText(cell, program)),
      ]);
    }
    /*
     * The rep's subtotal, from the REP and not from a sum taken here —
     * `LeadTargetRep` extends `LeadTargetTotals`, so the same six accessors
     * fill it. Its percentages are therefore total ÷ total, which is
     * `sealTotals()`'s rule; adding up the rows above would produce a figure
     * that is not a fact about anything.
     */
    totalRows.push(rows.length);
    rows.push([
      rep.repName,
      SUBTOTAL_LABEL,
      ...TARGET_CELLS.map((cell) => targetCellText(cell, rep)),
    ]);
  }

  // The grand total, through the identical accessors — `LeadTargetModel`
  // extends the same interface.
  totalRows.push(rows.length);
  rows.push([
    "All reps",
    GRAND_LABEL,
    ...TARGET_CELLS.map((cell) => targetCellText(cell, model)),
  ]);

  return {
    name,
    rows,
    merges,
    // Both header rows, every rep subtotal and the grand total — so a reader
    // scanning the sheet never mistakes a subtotal for another programme.
    boldRows: [0, 1, ...totalRows],
    widths: [
      26, // Rep Name — the one column that holds a person's full name
      30, // Program — plus a "(No leads)" suffix on a flagged row
      ...TARGET_CELLS.map(() => 13),
    ],
    // The two header rows stay put; there is no column freeze because eight
    // columns need none, unlike the field-activity grid's ninety-five.
    freezeRows: 2,
  };
}

/**
 * The filename.
 *
 * ⚠ IT NAMES THE SCOPE, because the file leaves the app and is read somewhere
 * else — "target-achievement.xlsx" in a folder of four of them is a file
 * somebody has to open to identify. The year is always in it (it is what the
 * report is ABOUT, not a filter on it — `targetFilterParams()` makes the same
 * distinction) and the rep only when one is selected.
 *
 * ⚠ THE REP GOES IN AS AN ID AND NOT A NAME, which looks unfriendly and is the
 * safer choice: a name is free text out of `profiles`, so it can carry a
 * slash, a quote or a non-ASCII character, and `Content-Disposition` with an
 * unescaped filename is how a download arrives named `attachment`. The id is
 * a uuid. Truncated to its first segment, which is unique enough to tell two
 * downloads apart in a Downloads folder.
 */
export function targetExportFilename(
  filters: Pick<TargetReportFilterValues, "year" | "rep">,
): string {
  const rep = filters.rep ? `_${filters.rep.split("-")[0]}` : "";
  return `target-achievement_${filters.year}${rep}.xlsx`;
}

/**
 * The whole download: read, shape, write.
 *
 * ⚠ THE FILTERS ARE THE SCREEN'S, PASSED STRAIGHT THROUGH. The route resolves
 * them with the same helpers the page uses and hands them here, so a filtered
 * table and its download cover the same rows. `|| null` on each is the same
 * normalisation `getLeadTargetAchievement()` does and for its stated reason:
 * PostgREST sends every key in the object, so an empty string would arrive as
 * `p_campus = ''` and fail to cast to uuid with a 22P02 no reader could
 * interpret.
 *
 * ⚠ IT TAKES THE CALLER'S OWN CLIENT. `lead_target_achievement()` is SECURITY
 * DEFINER with `public.supervises(pr.id)` as its one boundary, so an admin gets
 * the company and a team lead gets their own reps — and that is decided by WHO
 * is asking. An elevated key here would hand a team lead the whole company's
 * numbers in a file, which is precisely the leak the report's design avoids.
 */
export async function buildTargetAchievementExport(
  supabase: SupabaseClient,
  filters: TargetReportFilterValues,
): Promise<TargetExportResult> {
  const { data, error } = await supabase.rpc("lead_target_achievement", {
    p_admission_year: filters.year,
    p_campus: filters.campus || null,
    p_team_lead: filters.teamLead || null,
    p_rep: filters.rep || null,
    p_program: filters.program || null,
  });

  if (error) {
    return {
      ok: false,
      error:
        "We could not build that download just now. Please try again in a moment.",
    };
  }

  const model = buildTargetAchievementModel(
    (data ?? []) as LeadTargetAchievementRow[],
  );

  /*
   * An empty selection is refused rather than written, because a workbook
   * holding two header rows and an "All reps / 0 / 0" line is a file that looks
   * like an answer. The screen says "Nothing to report for this selection" in
   * the same case; a download has nowhere to put that sentence except here.
   *
   * ⚠ EMPTY IS NARROWER THAN "NO TARGETS", AND THE MESSAGE USED TO SAY
   * OTHERWISE. `lead_target_achievement()` returns the UNION of targeted
   * programmes and programmes WITH LEADS, and the year filter applies to the
   * targets only — a lead carries no intake year. So a year nobody has
   * committed to still produces a full sheet of zero-target rows, which is the
   * right answer for an admin opening next year's report, and this branch is
   * not reached. It takes BOTH halves being empty. The first wording here
   * claimed "no rep has a <year> target", which would have been printed in a
   * browser tab under exactly the circumstances where it was false.
   */
  if (model.reps.length === 0) {
    return {
      ok: false,
      error:
        "Nothing matches those filters — no rep has a target or a lead under them, so there is nothing to download.",
    };
  }

  return {
    ok: true,
    filename: targetExportFilename(filters),
    bytes: buildWorkbook(buildTargetAchievementSheet(model)),
  };
}
