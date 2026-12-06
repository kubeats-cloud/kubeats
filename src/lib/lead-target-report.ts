import type {
  LeadTargetModel,
  LeadTargetProgramRow,
  LeadTargetRep,
  LeadTargetTotals,
} from "@/lib/lead-targets";

/**
 * The Target-vs-Achievement report's presentation model.
 *
 * ⚠ IT HOLDS NO ARITHMETIC OF ITS OWN, and that boundary is the point.
 * `buildTargetAchievementModel()` in `lead-targets.ts` already summed the
 * counts and divided the percentages, and it is emphatic about one rule:
 * a percentage is computed from the SUMMED COUNTS and never averaged from the
 * row percentages. Re-deriving a figure here would put a second opinion about
 * the same number one import away from the first. So every function below reads
 * the model and formats it; the only new numbers are a bar's WIDTH and a
 * colour band, neither of which is a fact about the business.
 *
 * ⚠ AND IT EXISTS BECAUSE THIS PROJECT HAS NO DOM TEST ENVIRONMENT, which
 * `vitest.config.mts` states as a deliberate split. A rule inside a component
 * is a rule no test can ask about — `capture-fields.test.ts` records the bargain
 * that leaves — so the decisions on this screen that could be wrong live here:
 * what the two summary cards say, how wide a bar is when a rep has beaten their
 * target, which columns the grouped header has and in what order, what a
 * missing target renders as, and what the Expand All button does to every card
 * at once. `lead-target-form.ts` is Pass 2's equivalent and makes the same
 * argument.
 */

/* ------------------------------------------------------------------ */
/* The toggle                                                          */
/* ------------------------------------------------------------------ */

/**
 * The two leads reports, as one list.
 *
 * ⚠ ONE LIST, TWO PAGES THAT BOTH RENDER IT, which is the `NUMERIC_COLUMNS`
 * argument applied to navigation: the toggle appears in the PageHeader of
 * `/leads/report` and of `/leads/report/targets`, and written out twice it is
 * two places for a renamed route or a reworded label to be half-applied. The
 * failure is quiet — one screen's toggle still points at the old URL, which
 * 404s or, worse, silently works and shows the wrong report.
 *
 * ⚠ THERE IS NO NAV ENTRY FOR EITHER OF THESE, and the toggle is why.
 * `TEAM_LEAD_NAV` is pinned at six by `nav.test.ts` and already spends one slot
 * on `/leads/report`; `ADMIN_NAV` is at its eight-tab ceiling and spends none.
 * A second leads report is not a seventh tab — it is the same report answered a
 * different way, so it is reached from the report it sits beside.
 */
export const REPORT_TABS = [
  { key: "leads", label: "Leads Report", href: "/leads/report" },
  {
    key: "targets",
    label: "Target vs Achievement",
    href: "/leads/report/targets",
  },
] as const;

export type ReportTabKey = (typeof REPORT_TABS)[number]["key"];

/** Each tab, with whether it is the one being read. */
export function reportToggleLinks(
  active: ReportTabKey,
): { key: ReportTabKey; label: string; href: string; active: boolean }[] {
  return REPORT_TABS.map((tab) => ({ ...tab, active: tab.key === active }));
}

/* ------------------------------------------------------------------ */
/* The filters                                                         */
/* ------------------------------------------------------------------ */

/**
 * ⚠ THE `t_` PREFIX IS DELIBERATE AND IS NOT TIDINESS. This report is a SIBLING
 * route of `/leads/report`, which reads no query parameters today but is the
 * screen a reader toggles to and from — and both screens are bookmarked, shared
 * and reloaded. A bare `rep` or `campus` here would be a name the other report
 * may one day want for a filter of its own with different values, and the first
 * symptom would be a toggle that carried half a filter across and narrowed the
 * wrong thing. Disjoint names mean the two can never collide, so a link to
 * either is unambiguous for ever.
 */
export const TARGET_PARAM = {
  year: "t_year",
  rep: "t_rep",
  campus: "t_campus",
  teamLead: "t_tl",
  program: "t_program",
} as const;

/** The filters, resolved — the year always, the other four optional. */
export interface TargetReportFilterValues {
  year: number;
  rep: string;
  campus: string;
  teamLead: string;
  program: string;
}

/**
 * The filters as query parameters, with the empty ones left out.
 *
 * ⚠ THE YEAR IS ALWAYS WRITTEN, even when it is the default, and the other four
 * never are unless they are set. `leadFilterParams()` drops everything empty
 * for `/leads`, and the asymmetry here is the difference between a filter and a
 * SUBJECT: a link to this report with no year means "whatever year it is when
 * you open this", so a report shared in December silently becomes a different
 * report in January. The year is what the page is about; the rest narrow it.
 *
 * Which also means Clear is not "no parameters" — it is the default year and
 * nothing else, which `clearedTargetReportHref()` below spells out.
 */
export function targetFilterParams(
  filters: TargetReportFilterValues,
): Record<string, string> {
  const params: Record<string, string> = {
    [TARGET_PARAM.year]: String(filters.year),
  };
  if (filters.rep) params[TARGET_PARAM.rep] = filters.rep;
  if (filters.campus) params[TARGET_PARAM.campus] = filters.campus;
  if (filters.teamLead) params[TARGET_PARAM.teamLead] = filters.teamLead;
  if (filters.program) params[TARGET_PARAM.program] = filters.program;
  return params;
}

/** A link to this report under one set of filters. */
export function targetReportHref(filters: TargetReportFilterValues): string {
  const query = new URLSearchParams(targetFilterParams(filters)).toString();
  return `/leads/report/targets?${query}`;
}

/** Clear: the default year, and not one other filter. */
export function clearedTargetReportHref(defaultYear: number): string {
  return `/leads/report/targets?${TARGET_PARAM.year}=${defaultYear}`;
}

/**
 * The four narrowings in words, for the printout's header.
 *
 * ⚠ IT EXISTS BECAUSE A SHEET OF PAPER HAS NO FILTER BAR. On screen the
 * controls are three inches above the table, so "34 / 50" is obviously the
 * whole company or obviously one rep. On a PDF somebody has forwarded there is
 * nothing to say which — and a printout that cannot be told apart from a wider
 * one is worse than no printout, because it will be read as the wider one.
 *
 * ⚠ ALWAYS FOUR PARTS, INCLUDING THE "ALL" ONES, which is the opposite of
 * `targetFilterParams()` and deliberately so. That function omits what is not
 * set because a URL is read by a machine; this is read by a person, and the
 * difference between "we filtered to one campus" and "we did not filter by
 * campus" has to be visible rather than inferred from an absence. A
 * variable-length sentence would also make two printouts of different scopes
 * different SHAPES, so a reader could not compare them at a glance.
 *
 * The year is NOT in here: it is the report's subject rather than a narrowing,
 * and it is already in the title line above. Same split `targetFilterParams()`
 * makes.
 */
export function describeTargetScope(
  filters: Pick<TargetReportFilterValues, "program">,
  names: {
    /** Resolved labels, or null for "not narrowed". */
    rep: string | null;
    campus: string | null;
    teamLead: string | null;
  },
): string {
  return [
    names.rep ?? "All representatives",
    names.campus ?? "All campuses",
    names.teamLead ?? "All team leads",
    filters.program || "All programmes",
  ].join(" · ");
}

/* ------------------------------------------------------------------ */
/* Percentages on screen                                              */
/* ------------------------------------------------------------------ */

/**
 * A percentage as the reader sees it, or an em dash.
 *
 * ⚠ NULL IS A DASH AND NOT 0%, which `percentOf()` argues at length and this is
 * the render half of: a target of zero means "nobody committed to this
 * programme", so printing 0% would say "this rep delivered none of what they
 * promised" about a promise nobody made.
 *
 * ⚠ AND OVER 100 IS PRINTED AS IT STANDS. A rep who beat their target is the
 * single most interesting row in the report, and 140% is the whole of that
 * information. The BAR is capped (see `barWidth()`); the NUMBER is not, and the
 * two disagreeing is the intended design rather than an oversight.
 */
export function pctLabel(pct: number | null): string {
  return pct === null ? "—" : `${pct}%`;
}

/**
 * How wide the progress bar is drawn, 0-100.
 *
 * ⚠ CAPPED WHERE `pctLabel()` IS NOT, and that is the one place this module
 * deliberately shows something other than the model's number. A bar is a
 * picture of a container being filled; 140% of a container is not a longer bar,
 * it is a bar that has overflowed its own card and pushed the layout sideways.
 * So the bar fills and the caption beside it says 140%.
 *
 * Null — no target — is an empty bar rather than a full one. There is nothing to
 * measure against, and a full bar would read as "done".
 */
export function barWidth(pct: number | null): number {
  if (pct === null) return 0;
  if (!Number.isFinite(pct) || pct < 0) return 0;
  return Math.min(pct, 100);
}

export type TargetTone = "none" | "low" | "mid" | "done";

/**
 * The colour band a percentage falls in.
 *
 * Maps onto CLAUDE.md's semantic palette, where green means done: at or past
 * target is `done`, halfway or better is `mid` (amber — in progress), under
 * half is `low` (red — behind). No target at all is `none`, which is grey:
 * "nobody committed to this" is not a state that is going badly.
 *
 * ⚠ THE BOUNDARY IS "AT OR PAST", not "past". A rep who hit exactly 100% has
 * achieved their target, and a report that paints that amber would be wrong
 * about the only figure anybody is looking for.
 */
export function pctTone(pct: number | null): TargetTone {
  if (pct === null) return "none";
  if (pct >= 100) return "done";
  if (pct >= 50) return "mid";
  return "low";
}

/* ------------------------------------------------------------------ */
/* The two summary cards                                              */
/* ------------------------------------------------------------------ */

export interface TargetSummaryCard {
  key: "form" | "admission";
  title: string;
  achieved: number;
  target: number;
  /** The model's own percentage. Null when there is no target. */
  pct: number | null;
  /** "1,250 / 2,000" — `en-IN`, as every figure in this feature is. */
  headline: string;
  /** "63% achieved", or the sentence for a report with no targets set. */
  caption: string;
  /** 0-100. Capped; see `barWidth()`. */
  width: number;
  tone: TargetTone;
}

/** `en-IN` everywhere a figure is printed, so the grouping never drifts. */
const figure = (value: number) => value.toLocaleString("en-IN");

/**
 * Overall Performance Summary: the two cards, from the model's own totals.
 *
 * ⚠ THE PERCENTAGE IS THE MODEL'S, WHICH MEANS IT IS TOTAL ÷ TOTAL AND NEVER AN
 * AVERAGE OF THE REPS'. `sealTotals()` in `lead-targets.ts` re-divides the
 * summed numerator by the summed denominator at every level and explains why
 * with a worked example: a rep with 1-of-1 and 1-of-99 has delivered 2 of 100,
 * which is 2%, where the mean of their two row percentages is 51% — a number
 * that is not a fact about anything. Taking `model.formPct` rather than
 * recomputing it here is what keeps that guarantee in ONE function.
 *
 * ⚠ AND THE CARDS FOLLOW THE FILTERS BY CONSTRUCTION. They read the model the
 * page was given, and that model came from `lead_target_achievement()` with the
 * filters already applied — so there is no second filtering step here that
 * could be forgotten, and no way for the cards to describe a wider set than the
 * tables under them. Which was the alternative: totals read from an unfiltered
 * call "so the headline stays stable" is how a summary stops matching its own
 * detail.
 */
export function summaryCards(
  model: LeadTargetModel,
): [TargetSummaryCard, TargetSummaryCard] {
  const card = (
    key: "form" | "admission",
    title: string,
    achieved: number,
    target: number,
    pct: number | null,
  ): TargetSummaryCard => ({
    key,
    title,
    achieved,
    target,
    pct,
    headline: `${figure(achieved)} / ${figure(target)}`,
    caption:
      pct === null
        ? "No target set for this selection"
        : `${pct}% achieved`,
    width: barWidth(pct),
    tone: pctTone(pct),
  });

  return [
    card(
      "form",
      "Form Achievement",
      model.formAchieved,
      model.formTarget,
      model.formPct,
    ),
    card(
      "admission",
      "Admission Achievement",
      model.admissionAchieved,
      model.admissionTarget,
      model.admissionPct,
    ),
  ];
}

/* ------------------------------------------------------------------ */
/* The grouped table                                                   */
/* ------------------------------------------------------------------ */

/**
 * The six numeric cells of a programme row, in render order.
 *
 * ⚠ ONE LIST, FIVE PLACES THAT MUST AGREE, AND THAT IS WHY IT EXISTS. The
 * figures on this table are rendered as two header rows, a `<tbody>` row per
 * programme and a bold Total row — and the group spans above them are DERIVED
 * from this list rather than written out. Written by hand that is five copies
 * of one ordering, and the failure is not a crash: it is a column of admission
 * figures under a Forms heading, on a report a client reads and nobody
 * re-checks. `/leads/report`'s `NUMERIC_COLUMNS` makes the identical argument
 * about its own four render sites.
 *
 * ⚠ THE ACCESSOR TAKES `LeadTargetTotals`, WHICH IS WHAT MAKES ONE LIST ENOUGH.
 * A programme row, a rep's subtotal and the whole report's bottom line all
 * extend that interface — `lead-targets.ts` says so and says why — so the same
 * six accessors serve a body cell and a total cell without a second list and
 * without a cast.
 *
 * `percent` marks the three cells that are a percentage rather than a count, so
 * the renderer knows to use `pctLabel()` and the tone bands rather than
 * `en-IN` grouping. It is on the DATA rather than decided by the column's
 * position, because position is exactly what drifts.
 */
export const TARGET_CELLS: readonly {
  group: string;
  label: string;
  value: (totals: LeadTargetTotals) => number | null;
  percent: boolean;
}[] = [
  { group: "Target", label: "Form", value: (t) => t.formTarget, percent: false },
  {
    group: "Target",
    label: "Admission",
    value: (t) => t.admissionTarget,
    percent: false,
  },
  {
    group: "Achievement",
    label: "Form",
    value: (t) => t.formAchieved,
    percent: false,
  },
  {
    group: "Achievement",
    label: "Admission",
    value: (t) => t.admissionAchieved,
    percent: false,
  },
  {
    group: "% of Achievement",
    label: "Form",
    value: (t) => t.formPct,
    percent: true,
  },
  {
    group: "% of Achievement",
    label: "Admission",
    value: (t) => t.admissionPct,
    percent: true,
  },
];

/**
 * The first header row's group cells, derived from `TARGET_CELLS`.
 *
 * ⚠ DERIVED AND NOT DECLARED, so a seventh cell added above cannot leave a
 * colSpan reading 2 over three columns — which renders as a table whose two
 * header rows are offset from each other and from the body, and is the exact
 * failure a hand-written span list produces. The Programme column is NOT in
 * here: it spans both rows and the renderer gives it `rowSpan={2}`, which is
 * `activity-grid-table.tsx`'s arrangement for its own column A.
 */
export function targetColumnGroups(): { label: string; span: number }[] {
  const groups: { label: string; span: number }[] = [];
  for (const cell of TARGET_CELLS) {
    const last = groups.at(-1);
    if (last && last.label === cell.group) last.span += 1;
    else groups.push({ label: cell.group, span: 1 });
  }
  return groups;
}

/** One cell, formatted — the only place a body or total cell is turned to text. */
export function targetCellText(
  cell: (typeof TARGET_CELLS)[number],
  totals: LeadTargetTotals,
): string {
  const value = cell.value(totals);
  if (cell.percent) return pctLabel(value);
  return figure(value ?? 0);
}

/* ------------------------------------------------------------------ */
/* A rep's card                                                        */
/* ------------------------------------------------------------------ */

/**
 * The line under a rep's name on their collapsed card.
 *
 * It is what makes collapsing useful: a reader scanning forty-seven folded
 * cards still sees how many programmes each rep is committed to and how far
 * along both counts are, so they can decide which one to open. A card that said
 * only the rep's name would make Collapse All a way of hiding the report.
 */
export function repSummaryLine(rep: LeadTargetRep): string {
  const count = rep.programs.length;
  return [
    `${count} ${count === 1 ? "Program" : "Programs"}`,
    `Forms ${figure(rep.formAchieved)}/${figure(rep.formTarget)}`,
    `Admissions ${figure(rep.admissionAchieved)}/${figure(rep.admissionTarget)}`,
  ].join(" · ");
}

export type ProgramFlag =
  | { kind: "no-leads"; label: string; title: string }
  | { kind: "no-target"; label: string; title: string }
  | null;

/**
 * The unmatched-programme signal for one row, or null.
 *
 * ⚠ IT READS THE MODEL'S TWO FLAGS AND INVENTS NEITHER.
 * `LeadTargetProgramRow.targetWithoutLeads` and `leadsWithoutTarget` are
 * computed in `lead-targets.ts`, which explains what they observe and — more
 * importantly — what they do NOT prove: a programme genuinely nobody has
 * enquired about looks identical to a misspelled target. So both are worded
 * here as an observation, never as an accusation, and the row is flagged
 * subtly rather than coloured like an error.
 *
 * This is the only surfacing of the one failure 0084's header says the schema
 * cannot prevent: `lead_program_targets.program` is free text matched to
 * `leads.programs` by `lower(btrim(...))` equality, with no catalogue either
 * side can reference, so a target spelled differently from the export matches
 * nothing and reports zero achievement for ever with nothing wrong on the face
 * of it.
 */
export function programFlagOf(row: LeadTargetProgramRow): ProgramFlag {
  if (row.targetWithoutLeads) {
    return {
      kind: "no-leads",
      label: "No leads",
      title:
        "A target is set and this rep has no leads under this programme. Either nobody has enquired about it, or the programme is spelled differently in the leads export — achievement is matched on the name.",
    };
  }
  if (row.leadsWithoutTarget) {
    return {
      kind: "no-target",
      label: "No target",
      title:
        "Leads are arriving under this programme and no target is set for it. Either it has not been set yet, or it was set under a different spelling.",
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Expand all / collapse all                                           */
/* ------------------------------------------------------------------ */

/**
 * Which way every card is folded, and a counter.
 *
 * ⚠ THE COUNTER IS THE WHOLE MECHANISM, and the reason it is needed is worth
 * stating because it looks like a hack and is the opposite of one.
 * `CollapsibleSection` is deliberately UNCONTROLLED — its header says so: one
 * bit of state inside, `defaultCollapsed` deciding only how it reads at first,
 * "so the component stays uncontrolled and no effect has to chase a changing
 * prop". Three other screens rely on that. Adding a controlled mode to it for
 * this report would put a prop-chasing effect into a shared component, which is
 * the thing its header exists to refuse.
 *
 * So Expand All does not reach into each card: it changes the DEFAULT and bumps
 * the generation, the React key changes, every card remounts and mounts the new
 * way. Per-card toggling then works exactly as before, locally, until the next
 * Expand All. It is the remount-to-reset trick `source-mapping-panel.tsx` and
 * `leads-filters.tsx` both use, applied to a list rather than a row.
 *
 * ⚠ AND THE INITIAL STATE IS EXPANDED, which is a print decision rather than a
 * taste one. `CollapsibleSection` hides its children with the `hidden`
 * attribute, and `[hidden] { display: none }` is honoured by the printer — so a
 * collapsed card is ABSENT from the PDF, not folded in it. Defaulting to
 * collapsed would mean the obvious "open the report and print it" produced a
 * document with summary cards and no tables. Pass 4's export is the real answer
 * for a full document; until then the default has to be the honest one.
 */
export interface ExpandState {
  collapsed: boolean;
  generation: number;
}

export const INITIAL_EXPAND: ExpandState = { collapsed: false, generation: 0 };

export const expandAll = (state: ExpandState): ExpandState => ({
  collapsed: false,
  generation: state.generation + 1,
});

export const collapseAll = (state: ExpandState): ExpandState => ({
  collapsed: true,
  generation: state.generation + 1,
});

/**
 * A rep card's React key.
 *
 * The generation is in it and the rep id is too: without the id, reordering the
 * list under a new filter would re-use a card's state for a different rep.
 */
export const repSectionKey = (repId: string, state: ExpandState): string =>
  `${repId}:${state.generation}`;
