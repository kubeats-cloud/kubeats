"use client";

import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableFrame } from "@/components/ui/table-frame";
import { cn } from "@/lib/utils";
import {
  CLIENT_HEADINGS,
  LEAD_FIELDS,
  LEAD_FIELDS_STORED_ONLY,
  REQUIRED_COLUMNS,
  type HeaderMatchSource,
  type LeadField,
  type ResolvedColumn,
} from "@/lib/validation/lead";

/**
 * Where every column of the uploaded file is going, before anything is written.
 *
 * ⚠ THIS SCREEN IS THE GUARANTEE. The bug class behind "Program comes up empty
 * after upload" was never one missing alias — it was that a column we could not
 * place was skipped SILENTLY: the upload succeeded, the receipt agreed with
 * itself, and the only symptom was a field that was blank on the rep's list
 * weeks later. 0095 printed the headings it could not place, which made the next
 * unknown spelling visible. This makes it FIXABLE by the person holding the
 * file, which is the half that closes the class.
 *
 * Two properties, and every decision below serves one of them:
 *
 *   NOTHING IMPORTS INVISIBLY — every column in the file is a row here, the
 *   ones that resolved perfectly included, so "what will this upload do" is a
 *   question answered on screen rather than inferred from a count.
 *
 *   NOTHING DROPS SILENTLY — a column going nowhere reads "Don't import" in a
 *   highlighted row, not as an absence. There is no state of this table in which
 *   a column is neither shown nor mapped.
 *
 * ⚠ PRESENTATIONAL, AND DELIBERATELY SO. No data access, no action, no parse —
 * it takes resolved columns and reports changes upward. The form owns the
 * mapping state because the form owns the grid the rows are rebuilt from, and
 * splitting those two would mean two places that know what the current mapping
 * is. `leads-option-search.test.ts` forbids the upload form growing its own
 * search or filter; the same instinct applies here, which is why this is a file
 * of its own rather than another two hundred lines inside the form.
 */

/** What the dropdown stores for "Don't import" — a Select cannot hold null. */
export const NOT_IMPORTED = "__none__";

/**
 * How a column got its field, in words an admin can act on.
 *
 * ⚠ THE FOUR ARE NOT COSMETIC. "Suggested" is a guess the admin is being asked
 * to agree with; "Remembered" is a decision they made on a previous upload and
 * may have forgotten; "Matched" needs no attention at all. Collapsing them into
 * one "mapped" state would hide exactly the distinction that makes reviewing
 * this table quick — an admin should be able to skim past the matched rows and
 * look hard at the other two.
 */
const SOURCE_LABEL: Record<HeaderMatchSource, string> = {
  exact: "Matched",
  override: "Remembered",
  keyword: "Suggested",
  none: "Not recognised",
};

const SOURCE_TONE: Record<HeaderMatchSource, "success" | "warning" | "neutral"> =
  {
    exact: "success",
    override: "success",
    keyword: "warning",
    none: "neutral",
  };

export type ColumnMappingTableProps = {
  /** Every column of the file, as `parseLeadSheet()` resolved it. */
  columns: readonly ResolvedColumn[];
  /** The admin's current choice per column index. `null` = don't import. */
  mapping: ReadonlyMap<number, LeadField | null>;
  onChange: (index: number, field: LeadField | null) => void;
  disabled?: boolean;
};

/**
 * Two columns wanting one field, and the required field nobody mapped.
 *
 * ⚠ EXPORTED AND PURE, so the form can ask the same question before it lets
 * Replace fire rather than re-deriving it from the DOM. A guard the button and
 * the table compute separately is a guard that can disagree with what the admin
 * is looking at.
 *
 * A clash is not a broken file and is not refused on the way in: the resolver
 * gives a contested field to the LEFTMOST column (0078's rule — a sheet with
 * both "SOU" and "Source" imports the first rather than refusing), so this can
 * only arise from the admin's own edits. Which is exactly when stopping them is
 * useful: they are mid-decision, both rows are on screen, and the fix is one
 * dropdown away.
 */
export function mappingProblems(
  columns: readonly ResolvedColumn[],
  mapping: ReadonlyMap<number, LeadField | null>,
): { duplicated: LeadField[]; missingRequired: LeadField[] } {
  const byField = new Map<LeadField, number[]>();
  for (const column of columns) {
    const field = mapping.get(column.index) ?? null;
    if (field === null) continue;
    const at = byField.get(field);
    if (at) at.push(column.index);
    else byField.set(field, [column.index]);
  }

  const duplicated = [...byField.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([field]) => field);

  /*
   * ⚠ ONLY `name` AND `source_name`, because only those two are in
   * `REQUIRED_COLUMNS`. A snapshot with no source is a snapshot no rep can see
   * — `my_leads()` reaches a lead through `lead_source_reps` — so letting an
   * admin un-map it would produce an upload that works and shows nobody
   * anything. Every other field being absent is a legitimate file.
   */
  const mapped = new Set(
    columns
      .map((column) => mapping.get(column.index) ?? null)
      .filter((field): field is LeadField => field !== null),
  );
  const missingRequired = REQUIRED_COLUMNS.filter((field) => !mapped.has(field));

  return { duplicated, missingRequired };
}

export function ColumnMappingTable({
  columns,
  mapping,
  onChange,
  disabled = false,
}: ColumnMappingTableProps) {
  const { duplicated } = mappingProblems(columns, mapping);
  const clashing = new Set(duplicated);

  const notImported = columns.filter(
    (column) => (mapping.get(column.index) ?? null) === null,
  ).length;
  const suggested = columns.filter(
    (column) =>
      column.source === "keyword" &&
      (mapping.get(column.index) ?? null) !== null,
  ).length;
  const remembered = columns.filter((column) => column.source === "override").length;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium">
          {columns.length} {columns.length === 1 ? "column" : "columns"} in that
          file
        </p>
        {/*
          ⚠ THE SUMMARY SAYS THE AWKWARD NUMBERS OUT LOUD, including the common
          case of zero. The table is scrollable, so "two columns are suggested
          and one is being dropped" is a fact an admin cannot necessarily see
          from the rows on screen — and a count they have to scroll for is a
          count they will not check before an irreversible button.
        */}
        <p role="status" className="text-muted-foreground text-xs">
          {suggested > 0 && `${suggested} suggested · `}
          {remembered > 0 && `${remembered} remembered · `}
          {notImported === 0
            ? "every column will be imported"
            : `${notImported} will not be imported`}
        </p>
      </div>

      {/*
        ⚠ `TableFrame`, NOT A HAND-ROLLED SCROLL BOX, and the first draft of this
        file got that wrong. It pinned its own height cap and stuck its own
        heading to the top of a private wrapper, which is the old per-table
        pattern `table-frame.test.ts` exists to stop a NEW table quietly shipping
        — and that check caught this one. (It greps the raw source for the two
        offending utility strings, which is why this note describes them rather
        than quoting them.) The frame gives the bounded scroll, the pinned
        heading and the border from one place, and it is also what makes the
        table print correctly: the `@media print` block in globals.css releases
        the height cap and unpins the header for every frame at once, which a
        private scroll box would never get.

        `tone="secondary"` matches the targets-sheet upload preview, the closest
        thing in the app to this screen — another table an admin reads once,
        before an irreversible write.
      */}
      <TableFrame tone="secondary">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Column in your file
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Imports into
              </th>
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {columns.map((column) => {
              const chosen = mapping.get(column.index) ?? null;
              const isClashing = chosen !== null && clashing.has(chosen);
              const isUnmapped = chosen === null;
              /*
                ⚠ "CHANGED" IS READ FROM THE RESOLUTION, NOT FROM A FLAG. If the
                admin has moved a column away from what the parse decided, the
                row says so — otherwise an upload where somebody mis-clicked one
                dropdown looks identical to one where they did not.
              */
              const changed = chosen !== column.field;

              return (
                <tr
                  key={column.index}
                  className={cn(
                    isClashing && "bg-danger-subtle",
                    !isClashing && isUnmapped && "bg-warning-subtle",
                  )}
                >
                  <td className="px-3 py-2 align-top">
                    {/*
                      VERBATIM, because the admin is comparing this against the
                      spreadsheet open beside them. `break-words` rather than
                      truncate: a heading they cannot read in full is a heading
                      they cannot match to their file.
                    */}
                    <span className="block font-medium break-words">
                      {column.rawHeader}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge variant={SOURCE_TONE[column.source]}>
                        {SOURCE_LABEL[column.source]}
                      </Badge>
                      {changed && <Badge variant="neutral">Changed</Badge>}
                    </span>
                    {/*
                      ⚠ WHY THIS COLUMN LOST, when it lost. Without the
                      sentence, a column reading "Don't import" next to a
                      heading that plainly looks importable is a mystery the
                      admin has to solve by scanning every other row.
                    */}
                    {column.clashesWith !== null && (
                      <span className="text-muted-foreground mt-1 block text-xs">
                        “
                        {columns.find((c) => c.index === column.clashesWith)
                          ?.rawHeader ?? "another column"}
                        ” is already mapped to that field.
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 align-top">
                    <Select
                      value={chosen ?? NOT_IMPORTED}
                      disabled={disabled}
                      onValueChange={(value) =>
                        onChange(
                          column.index,
                          value === NOT_IMPORTED ? null : (value as LeadField),
                        )
                      }
                    >
                      <SelectTrigger
                        className="h-11 w-full min-w-[12rem]"
                        aria-label={`Field for the “${column.rawHeader}” column`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {/*
                          ⚠ "Don't import" IS THE FIRST OPTION AND IS A REAL
                          CHOICE. It is not the absence of an answer: chosen
                          here, it is SAVED, and the next upload of the same
                          report stops asking about this column. That is what
                          keeps an admin from learning to click past this panel.
                        */}
                        <SelectItem value={NOT_IMPORTED}>
                          Don&rsquo;t import
                        </SelectItem>
                        {LEAD_FIELDS.map((field) => (
                          <SelectItem key={field} value={field}>
                            {CLIENT_HEADINGS[field]}
                            {/*
                              ⚠ STORED BUT SHOWN NOWHERE. `replace_leads()`
                              writes `user_id` and `candidate_id` and
                              `my_leads()` returns neither, so a column mapped
                              to one of these is kept and visible on no screen.
                              They stay offered — excluding them would be the
                              only way for a file column to have nowhere
                              legitimate to go — but an admin picking one is
                              told what they are picking.
                            */}
                            {LEAD_FIELDS_STORED_ONLY.includes(field) &&
                              " (stored, not shown)"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {/*
                      `danger-subtle-foreground`, not `danger`: this sits ON the
                      subtle row tint, and the subtle pair is the one designed to
                      stay readable against it.
                    */}
                    {isClashing && (
                      <span className="text-danger-subtle-foreground mt-1 block text-xs font-medium">
                        Two columns are mapped to this field. Set one to
                        &ldquo;Don&rsquo;t import&rdquo;.
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
    </div>
  );
}
