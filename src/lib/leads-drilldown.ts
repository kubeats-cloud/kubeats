import type { LeadDrillField } from "@/lib/leads-report-v2";

/**
 * The drill-down behind one clicked figure on the leads report.
 *
 * ⚠ NO `server-only`, AND IT CANNOT HAVE ONE. The panel fetches from the
 * BROWSER, exactly as `FieldActivityPanel` does, and that is safe for the same
 * reason the screen is: `lead_rows()` (migration 0099 §6) raises for a rep and
 * for a rep the caller does not supervise, masks email and mobile in SQL, and
 * the browser client carries the ANON key so nothing is elevated on this path.
 *
 * This file holds the SCOPE — what was clicked — and, from pass 3, the read.
 * The scope type lives here rather than in `leads-report-v2.ts` because it is
 * the contract between the table and the panel, and both import it.
 */

/**
 * What a clicked figure asks for.
 *
 * ⚠ THE RAW VALUE AND THE NULL FLAG ARE SEPARATE FIELDS, NEVER ONE NULLABLE
 * STRING, and that is the whole reason this type is shaped the way it is. A
 * dynamic column keyed `(not set)` must open on `p_value_null` rather than by
 * sending the sentinel as a value — the sentinel is a LABEL, and a counsellor
 * status literally spelled "(not set)" would be the only thing it matched.
 * Collapsing the two into "null means the blanks" would work right up until
 * somebody passes a null value for a different reason, at which point the panel
 * silently lists the blank column's rows under another column's heading.
 *
 * ⚠ `expected` IS THE FIGURE THAT WAS CLICKED AND IT IS CHECKED. A drill-down
 * that disagrees with its own number is worse than none: a client sees two
 * plausible figures and nothing says which is wrong. So the clicked figure
 * travels and the panel SAYS SO when `total_count` does not match it, rather
 * than quietly rendering a different list. `FieldDetailScope.expected` is the
 * same mechanism and its panel's header makes the same argument.
 */
export interface LeadDrillScope {
  /** The heading the panel prints. Built where the click happens. */
  title: string;
  /**
   * The clicked rep, or null for a figure that spans reps.
   *
   * ⚠ NULL IS MEANINGFUL AND IS NOT "NO REP FILTER". `lead_rows()` reads it as
   * "every rep the caller supervises", which is exactly the set the grand total
   * was summed over — see 0099 §6's scope CTE. Defaulting it to anything would
   * turn a grand-total drill-down into a different question.
   */
  rep: string | null;
  /** The clicked source, or null for every source of that rep. */
  source: string | null;
  /**
   * Which BUCKET was clicked, or null for a whole-row Total.
   *
   * A bucket name rather than a column and a value — see `LeadDrillField` for
   * why the predicate lives in SQL beside the count that uses it.
   */
  field: LeadDrillField | null;
  /** A dynamic column's RAW value, for `p_value`. Null for the blank column. */
  value: string | null;
  /** The blank column, which opens on the predicate rather than the label. */
  valueNull: boolean;
  /** The figure on screen. The panel checks `total_count` against it. */
  expected: number;
}
