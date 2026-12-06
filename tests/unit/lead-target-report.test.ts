import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildTargetAchievementModel, type LeadTargetAchievementRow } from "@/lib/lead-targets";
import {
  INITIAL_EXPAND,
  REPORT_TABS,
  TARGET_CELLS,
  TARGET_PARAM,
  barWidth,
  clearedTargetReportHref,
  collapseAll,
  expandAll,
  pctLabel,
  pctTone,
  programFlagOf,
  repSectionKey,
  repSummaryLine,
  reportToggleLinks,
  summaryCards,
  targetCellText,
  targetColumnGroups,
  targetFilterParams,
  targetReportHref,
} from "@/lib/lead-target-report";

/**
 * The Target-vs-Achievement report's presentation.
 *
 * ⚠ WHAT THIS SUITE DEFENDS, which is NOT the arithmetic. Summing the counts
 * and dividing the percentages is `buildTargetAchievementModel()`'s, and
 * `lead-target-model.test.ts` already pins it — including the rule that a
 * percentage comes from the summed counts and is never an average of the rows.
 * What is left is everything between that model and a reader's eyes, and four
 * of those failures are silent:
 *
 *   1. a bar drawn at 140% of its own track, which pushes the card's layout
 *      sideways — or a bar CAPPED along with the number, which deletes the one
 *      most interesting fact in the report;
 *   2. the grouped header's spans drifting out of step with the body, so a
 *      column of admission figures sits under a Forms heading;
 *   3. a missing target rendered as 0% — "this rep delivered none of what they
 *      promised", about a promise nobody made;
 *   4. a filter that writes a parameter the page does not read, or reads one
 *      the control cannot write.
 *
 * Every one of them lives in `lead-target-report.ts`, which is pure, which is
 * why they are askable at all: this project has no DOM test environment
 * (`vitest.config.mts` states the split), so a rule inside a component is a
 * rule no test can reach. The last block is the `capture-fields.test.ts`
 * bargain for the parts that genuinely cannot leave the components.
 */

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const row = (
  over: Partial<LeadTargetAchievementRow> = {},
): LeadTargetAchievementRow => ({
  rep_id: "rep-a",
  rep_name: "Asha Rao",
  campus_id: "campus-1",
  program: "B.Tech",
  form_target: 20,
  admission_target: 10,
  form_achieved: 15,
  admission_achieved: 5,
  leads_total: 40,
  ...over,
});

/**
 * Two reps, worked out by hand so the assertions know the answers
 * independently of anything the code produces.
 *
 *   Asha   B.Tech   forms 15/20   adms 5/10    leads 40
 *          BBA      forms  5/20   adms 0/0     leads 10
 *          ------------------------------------------------
 *          total    forms 20/40 = 50%   adms 5/10 = 50%
 *
 *   Vikram MBA      forms 14/10   adms 3/4     leads 9
 *          ------------------------------------------------
 *          total    forms 14/10 = 140%  adms 3/4 = 75%
 *
 *   report  forms 34/50 = 68%   adms 8/14 = 57% (8/14 = 57.14, rounds to 57)
 */
const MODEL = buildTargetAchievementModel([
  row(),
  row({
    program: "BBA",
    form_target: 20,
    admission_target: 0,
    form_achieved: 5,
    admission_achieved: 0,
    leads_total: 10,
  }),
  row({
    rep_id: "rep-b",
    rep_name: "Vikram Shah",
    program: "MBA",
    form_target: 10,
    admission_target: 4,
    form_achieved: 14,
    admission_achieved: 3,
    leads_total: 9,
  }),
]);

const asha = MODEL.reps[0];
const vikram = MODEL.reps[1];

/* ------------------------------------------------------------------ */
/* Percentages on screen                                              */
/* ------------------------------------------------------------------ */

describe("a percentage on screen", () => {
  /*
   * ⚠ THE DASH IS THE WHOLE POINT. A target of zero means "nobody committed to
   * this programme"; 0% says "this rep delivered none of what they promised"
   * about a promise nobody made. `percentOf()` returns null for it and this is
   * the render half of that decision.
   */
  it("renders no target as an em dash, never as 0%", () => {
    expect(pctLabel(null)).toBe("—");
    expect(pctLabel(0)).toBe("0%");
  });

  it("prints a figure over 100 exactly as it stands", () => {
    // A rep who beat their target is the most interesting row in the report;
    // clamping the text would delete precisely that information.
    expect(pctLabel(140)).toBe("140%");
    expect(pctLabel(1000)).toBe("1000%");
  });

  /*
   * ⚠ THE BAR AND THE NUMBER DISAGREE ON PURPOSE, and this pair of assertions
   * is the one that says so. A bar is a picture of a container filling up; 140%
   * of a container is not a longer bar, it is a bar that has overflowed its card
   * and pushed the layout sideways.
   */
  it("caps the bar where it does not cap the text", () => {
    expect(barWidth(140)).toBe(100);
    expect(pctLabel(140)).toBe("140%");
    expect(barWidth(100)).toBe(100);
    expect(barWidth(63)).toBe(63);
  });

  it("draws an empty bar for no target, not a full one", () => {
    // There is nothing to measure against, and a full bar would read as done.
    expect(barWidth(null)).toBe(0);
  });

  it("never emits a width a style attribute cannot use", () => {
    // The numerator arrives from Postgres, so this is arithmetic on numbers
    // from another process — `percentOf()` guards both sides for the same
    // reason, and a NaN in a width is a bar of indeterminate length.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      expect(barWidth(bad)).toBe(0);
    }
  });

  /*
   * ⚠ "AT OR PAST", NOT "PAST". A rep who hit exactly 100% has achieved their
   * target, and painting that amber would be wrong about the only figure
   * anybody is looking for.
   */
  it("bands a percentage against the semantic palette", () => {
    expect(pctTone(140)).toBe("done");
    expect(pctTone(100)).toBe("done");
    expect(pctTone(99)).toBe("mid");
    expect(pctTone(50)).toBe("mid");
    expect(pctTone(49)).toBe("low");
    expect(pctTone(0)).toBe("low");
    // Nothing committed to is not a state that is going badly.
    expect(pctTone(null)).toBe("none");
  });
});

/* ------------------------------------------------------------------ */
/* The two summary cards                                              */
/* ------------------------------------------------------------------ */

describe("Overall Performance Summary", () => {
  const [form, admission] = summaryCards(MODEL);

  it("is exactly two cards, Forms then Admissions", () => {
    expect(summaryCards(MODEL)).toHaveLength(2);
    expect(form.key).toBe("form");
    expect(form.title).toBe("Form Achievement");
    expect(admission.key).toBe("admission");
    expect(admission.title).toBe("Admission Achievement");
  });

  it("shows achieved over target as the headline", () => {
    // 15 + 5 + 14 forms achieved against 20 + 20 + 10 targeted.
    expect(form.achieved).toBe(34);
    expect(form.target).toBe(50);
    expect(form.headline).toBe("34 / 50");
    expect(admission.headline).toBe("8 / 14");
  });

  /*
   * ⚠ THE OVERALL PERCENTAGE IS TOTAL ÷ TOTAL AND NEVER THE MEAN OF THE REPS'.
   * Asha is at 50% on forms and Vikram at 140%; their mean is 95%, which is not
   * a fact about anything — it weights a ten-form commitment equally with a
   * forty-form one. The report has delivered 34 of 50, which is 68%.
   */
  it("divides the summed counts rather than averaging the reps", () => {
    expect(form.pct).toBe(68);
    expect(asha.formPct).toBe(50);
    expect(vikram.formPct).toBe(140);
    const mean = Math.round((50 + 140) / 2);
    expect(form.pct).not.toBe(mean);
    // 8 of 14 is 57.14, rounded rather than truncated.
    expect(admission.pct).toBe(57);
  });

  it("captions with the real percentage and bars with the capped one", () => {
    const beaten = summaryCards(
      buildTargetAchievementModel([
        row({ form_target: 10, form_achieved: 14, admission_target: 0, admission_achieved: 0 }),
      ]),
    );
    expect(beaten[0].caption).toBe("140% achieved");
    expect(beaten[0].width).toBe(100);
    expect(beaten[0].tone).toBe("done");
  });

  it("says so rather than printing 0% when nothing is targeted", () => {
    const untargeted = summaryCards(
      buildTargetAchievementModel([
        row({ form_target: 0, admission_target: 0, form_achieved: 0, admission_achieved: 0, leads_total: 5 }),
      ]),
    );
    expect(untargeted[0].pct).toBeNull();
    expect(untargeted[0].caption).toBe("No target set for this selection");
    expect(untargeted[0].width).toBe(0);
    expect(untargeted[0].tone).toBe("none");
  });

  it("groups its figures en-IN, as every figure in this feature is", () => {
    const big = summaryCards(
      buildTargetAchievementModel([
        row({ form_target: 200000, form_achieved: 125000 }),
      ]),
    );
    // 1,25,000 — the Indian grouping, not 125,000.
    expect(big[0].headline).toBe("1,25,000 / 2,00,000");
  });
});

/* ------------------------------------------------------------------ */
/* The grouped table                                                   */
/* ------------------------------------------------------------------ */

describe("the grouped header and the cells under it", () => {
  it("is Program plus three bands of Form and Admission", () => {
    expect(targetColumnGroups()).toEqual([
      { label: "Target", span: 2 },
      { label: "Achievement", span: 2 },
      { label: "% of Achievement", span: 2 },
    ]);
    expect(TARGET_CELLS.map((cell) => cell.label)).toEqual([
      "Form",
      "Admission",
      "Form",
      "Admission",
      "Form",
      "Admission",
    ]);
  });

  /*
   * ⚠ THE SPANS ARE DERIVED FROM THE CELL LIST, so a seventh cell cannot leave
   * a colSpan reading 2 over three columns — which renders as two header rows
   * offset from each other and from the body, and is exactly what a
   * hand-written span list produces. Asserted by arithmetic rather than by
   * restating the numbers: the spans must add up to the cells.
   */
  it("keeps the spans adding up to the cells", () => {
    const groups = targetColumnGroups();
    const spanned = groups.reduce((sum, group) => sum + group.span, 0);
    expect(spanned).toBe(TARGET_CELLS.length);
    // And the group labels are in the cells' own order, not re-sorted.
    expect(groups.map((group) => group.label)).toEqual([
      ...new Set(TARGET_CELLS.map((cell) => cell.group)),
    ]);
  });

  /*
   * ⚠ ONE ACCESSOR LIST FILLS A PROGRAMME ROW AND A TOTAL ROW, which is what
   * makes one list enough for five render sites. A programme row, a rep's
   * subtotal and the report's bottom line all extend `LeadTargetTotals`.
   */
  it("reads a programme row and a rep subtotal with the same six accessors", () => {
    const bTech = asha.programs[0];
    expect(TARGET_CELLS.map((cell) => targetCellText(cell, bTech))).toEqual([
      "20",
      "10",
      "15",
      "5",
      "75%",
      "50%",
    ]);
    expect(TARGET_CELLS.map((cell) => targetCellText(cell, asha))).toEqual([
      "40",
      "10",
      "20",
      "5",
      "50%",
      "50%",
    ]);
    // And the grand total, through the identical list.
    expect(TARGET_CELLS.map((cell) => targetCellText(cell, MODEL))).toEqual([
      "50",
      "14",
      "34",
      "8",
      "68%",
      "57%",
    ]);
  });

  it("renders a dash in the percentage cells of an untargeted programme", () => {
    const bba = asha.programs[1];
    expect(bba.program).toBe("BBA");
    expect(bba.admissionTarget).toBe(0);
    const cells = TARGET_CELLS.map((cell) => targetCellText(cell, bba));
    // Forms 5/20 = 25%; admissions have no target, so a dash and not 0%.
    expect(cells).toEqual(["20", "0", "5", "0", "25%", "—"]);
  });

  it("marks the three percentage cells on the data, not by position", () => {
    // Position is exactly what drifts when a column is inserted.
    expect(TARGET_CELLS.filter((cell) => cell.percent)).toHaveLength(2);
    expect(
      TARGET_CELLS.filter((cell) => cell.group === "% of Achievement").every(
        (cell) => cell.percent,
      ),
    ).toBe(true);
    expect(
      TARGET_CELLS.filter((cell) => cell.group !== "% of Achievement").every(
        (cell) => !cell.percent,
      ),
    ).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* A rep's card                                                        */
/* ------------------------------------------------------------------ */

describe("a rep's summary line", () => {
  it("says how many programmes and how far along both counts are", () => {
    // What makes a folded card useful: a reader scanning forty-seven of them
    // can still decide which to open.
    expect(repSummaryLine(asha)).toBe(
      "2 Programs · Forms 20/40 · Admissions 5/10",
    );
  });

  it("says Program, singular, for one", () => {
    expect(repSummaryLine(vikram)).toBe(
      "1 Program · Forms 14/10 · Admissions 3/4",
    );
  });
});

describe("the unmatched-programme flag", () => {
  /*
   * ⚠ THE ONLY SURFACING OF THE ONE FAILURE 0084 SAYS THE SCHEMA CANNOT
   * PREVENT. `lead_program_targets.program` is free text matched to
   * `leads.programs` by `lower(btrim(...))` equality with no catalogue either
   * side can reference, so a target spelled differently from the export matches
   * nothing and reports zero achievement for ever with nothing wrong on the
   * face of it.
   */
  it("flags a target with no leads behind it", () => {
    const [onlyTarget] = buildTargetAchievementModel([
      row({ form_target: 5, admission_target: 0, form_achieved: 0, admission_achieved: 0, leads_total: 0 }),
    ]).reps[0].programs;
    const flag = programFlagOf(onlyTarget);
    expect(flag?.kind).toBe("no-leads");
    expect(flag?.label).toBe("No leads");
    // Worded as an observation: a programme nobody has enquired about looks
    // identical to a misspelling, so it must not read as an accusation.
    expect(flag?.title).toMatch(/or the programme is spelled differently/i);
  });

  it("flags leads arriving under a programme nobody targeted", () => {
    const [onlyLeads] = buildTargetAchievementModel([
      row({ form_target: 0, admission_target: 0, form_achieved: 0, admission_achieved: 0, leads_total: 12 }),
    ]).reps[0].programs;
    const flag = programFlagOf(onlyLeads);
    expect(flag?.kind).toBe("no-target");
    expect(flag?.label).toBe("No target");
  });

  it("flags nothing on an ordinary row", () => {
    expect(programFlagOf(asha.programs[0])).toBeNull();
  });

  it("reads the model's flags and invents neither", () => {
    // A row with both a target and leads is ordinary however badly it is going
    // — "behind" is not "unmatched", and colouring it would make every poor
    // month look like a data problem.
    const behind = buildTargetAchievementModel([
      row({ form_target: 100, form_achieved: 1, leads_total: 80 }),
    ]).reps[0].programs[0];
    expect(behind.formPct).toBe(1);
    expect(programFlagOf(behind)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Expand all / collapse all                                           */
/* ------------------------------------------------------------------ */

describe("Expand All and Collapse All", () => {
  /*
   * ⚠ THEY CHANGE A DEFAULT AND BUMP A GENERATION, which looks like a hack and
   * is the opposite. `CollapsibleSection` is deliberately UNCONTROLLED — its
   * header says `defaultCollapsed` decides only how it reads at first, "so the
   * component stays uncontrolled and no effect has to chase a changing prop",
   * and three other screens rely on that. The generation changes each card's
   * React key, so every card remounts and mounts the new way.
   */
  it("starts expanded, which is what makes the printout complete", () => {
    // `CollapsibleSection` hides children with the `hidden` attribute, and
    // `[hidden] { display: none }` is honoured by the printer — so a collapsed
    // card is ABSENT from the PDF rather than folded in it.
    expect(INITIAL_EXPAND.collapsed).toBe(false);
  });

  it("bumps the generation on every press, so a repeat press still remounts", () => {
    let state = INITIAL_EXPAND;
    const first = repSectionKey("rep-a", state);

    state = collapseAll(state);
    expect(state.collapsed).toBe(true);
    const collapsed = repSectionKey("rep-a", state);
    expect(collapsed).not.toBe(first);

    // ⚠ PRESSING COLLAPSE AGAIN MUST STILL CHANGE THE KEY. A reader who opened
    // two cards by hand and presses Collapse All expects both to fold — and
    // `collapsed` has not changed, so without the counter nothing would remount
    // and the button would silently do nothing.
    state = collapseAll(state);
    expect(state.collapsed).toBe(true);
    expect(repSectionKey("rep-a", state)).not.toBe(collapsed);

    state = expandAll(state);
    expect(state.collapsed).toBe(false);
    expect(state.generation).toBe(3);
  });

  it("keys on the rep as well as the generation", () => {
    // Without the id, a list reordered by a new filter would reuse one card's
    // state for a different rep.
    const state = INITIAL_EXPAND;
    expect(repSectionKey("rep-a", state)).not.toBe(repSectionKey("rep-b", state));
  });

  it("is pure — neither control mutates the state it was given", () => {
    const state = INITIAL_EXPAND;
    collapseAll(state);
    expandAll(state);
    expect(state).toEqual({ collapsed: false, generation: 0 });
  });
});

/* ------------------------------------------------------------------ */
/* The toggle and the filters                                          */
/* ------------------------------------------------------------------ */

describe("the Leads Report / Target vs Achievement toggle", () => {
  it("marks exactly the tab being read", () => {
    const onTargets = reportToggleLinks("targets");
    expect(onTargets.filter((tab) => tab.active).map((tab) => tab.key)).toEqual([
      "targets",
    ]);
    const onLeads = reportToggleLinks("leads");
    expect(onLeads.filter((tab) => tab.active).map((tab) => tab.key)).toEqual([
      "leads",
    ]);
  });

  it("points each tab at its own route", () => {
    expect(REPORT_TABS.map((tab) => tab.href)).toEqual([
      "/leads/report",
      "/leads/report/targets",
    ]);
    expect(REPORT_TABS.map((tab) => tab.label)).toEqual([
      "Leads Report",
      "Target vs Achievement",
    ]);
  });

  /*
   * ⚠ THE TARGETS ROUTE MUST STAY UNDER `/leads/report/`. That prefix is what
   * puts it behind the staff gate with no new entry in any path list —
   * `STAFF_PATHS` holds `/leads/report` and `matches()` is prefix-with-boundary
   * — so moving it to a sibling of that prefix would silently un-gate it.
   */
  it("keeps the targets route under the gated prefix", () => {
    expect(REPORT_TABS[1].href.startsWith("/leads/report/")).toBe(true);
  });
});

describe("the filter query string", () => {
  const base = { year: 2026, rep: "", campus: "", teamLead: "", program: "" };

  /*
   * ⚠ EVERY PARAMETER IS PREFIXED `t_`, DISJOINT FROM `/leads/report`. That
   * report is one toggle away and both are bookmarked; a bare `rep` or `campus`
   * here would be a name the other may one day want with different values, and
   * the symptom would be a toggle carrying half a filter across.
   */
  it("prefixes every parameter", () => {
    expect(Object.values(TARGET_PARAM).every((key) => key.startsWith("t_"))).toBe(
      true,
    );
    const params = targetFilterParams({
      year: 2031,
      rep: "rep-a",
      campus: "campus-1",
      teamLead: "lead-1",
      program: "B.Tech",
    });
    expect(params).toEqual({
      t_year: "2031",
      t_rep: "rep-a",
      t_campus: "campus-1",
      t_tl: "lead-1",
      t_program: "B.Tech",
    });
  });

  /*
   * ⚠ THE YEAR IS ALWAYS WRITTEN AND THE OTHER FOUR ONLY WHEN SET, which is the
   * difference between a SUBJECT and a filter: a link with no year means
   * "whatever year it is when you open this", so a report shared in December
   * would silently become a different report in January.
   */
  it("always carries the year and drops the empty filters", () => {
    expect(targetFilterParams(base)).toEqual({ t_year: "2026" });
    expect(targetReportHref(base)).toBe("/leads/report/targets?t_year=2026");
  });

  it("encodes a programme that needs it", () => {
    expect(targetReportHref({ ...base, program: "B.Tech & Design" })).toContain(
      "t_program=B.Tech+%26+Design",
    );
  });

  it("clears to the default year and not one other filter", () => {
    expect(clearedTargetReportHref(2026)).toBe(
      "/leads/report/targets?t_year=2026",
    );
    // Which is the same URL `targetFilterParams` builds for an unfiltered view,
    // so Clear and "nothing selected" cannot disagree.
    expect(clearedTargetReportHref(2026)).toBe(targetReportHref(base));
  });
});

/* ------------------------------------------------------------------ */
/* What cannot leave the components                                    */
/* ------------------------------------------------------------------ */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), "utf8");

const PAGE = "src/app/(app)/leads/report/targets/page.tsx";
const LEADS_REPORT = "src/app/(app)/leads/report/page.tsx";
const FILTERS = "src/components/leads/target-report-filters.tsx";
const TABLE = "src/components/leads/target-program-table.tsx";
const LIST = "src/components/leads/target-rep-list.tsx";

/**
 * ⚠ SOURCE-LEVEL ASSERTIONS, WHICH IS THE `capture-fields.test.ts` BARGAIN.
 * Proving these properly needs a DOM — render, apply a filter, press Print —
 * and this project has no DOM test environment by design. So these check what
 * is checkable from Node and what actually prevents the regression.
 */
describe("the report page's wiring", () => {
  it("gates on requireStaff and reads no lead rows", () => {
    const page = read(PAGE);
    expect(page).toContain("requireStaff()");
    // The same negative `leads-print.test.ts` holds over the report beside it:
    // this screen's whole justification for a team lead is that no contact
    // detail is in its payload.
    expect(page).not.toContain('from("leads")');
    expect(page).not.toContain("myLeads");
    expect(page).not.toContain("createAdminClient");
  });

  it("reads the model through the RPC and shapes nothing itself", () => {
    const page = read(PAGE);
    expect(page).toContain("getLeadTargetAchievement(");
    // No second opinion about the totals: the page hands `model` to the cards.
    expect(page).not.toContain("buildTargetAchievementModel");
  });

  it("reads every filter from its own prefixed parameter", () => {
    const page = read(PAGE);
    for (const key of Object.keys(TARGET_PARAM)) {
      expect(page, key).toContain(`TARGET_PARAM.${key}`);
    }
    // And never by a bare literal, which is how the two reports' parameters
    // would drift apart.
    expect(page).not.toMatch(/searchParams\.(rep|campus|program|year)\b/);
  });

  it("writes the same parameters the page reads", () => {
    const filters = read(FILTERS);
    for (const key of Object.keys(TARGET_PARAM)) {
      expect(filters, key).toContain(`TARGET_PARAM.${key}`);
    }
    // A GET form, so the filters reach a server render — see the component.
    expect(filters).toContain('action="/leads/report/targets"');
  });

  /*
   * ⚠ THE COMBOBOX IS MIRRORED INTO A HIDDEN INPUT OR IT IS NOT SUBMITTED AT
   * ALL. Radix portals the panel out of the form, so the control is not inside
   * it in the DOM and a GET submit would carry no rep. Silent: the form works,
   * the filter is simply ignored.
   */
  it("mirrors the rep combobox into a hidden field", () => {
    const filters = read(FILTERS);
    expect(filters).toContain("<Combobox");
    expect(filters).toMatch(
      /<input\s+type="hidden"\s+name=\{TARGET_PARAM\.rep\}/,
    );
    expect(filters).toContain("All Representatives");
  });

  it("prints landscape and keeps each rep's card whole", () => {
    // Seven columns do not fit across portrait's 190mm, and a printer has no
    // scrollbar — the missing band would simply be cut off the sheet.
    expect(read(PAGE)).toContain("data-print-landscape");
    expect(read(LIST)).toContain("data-print-block");
  });

  it("puts the toggle on both reports and nothing else on the old one", () => {
    expect(read(PAGE)).toContain('<ReportToggle active="targets" />');
    const leads = read(LEADS_REPORT);
    expect(leads).toContain('<ReportToggle active="leads" />');
    // ⚠ AND THE OLD REPORT'S OWN GUARANTEES ARE UNTOUCHED, which is the reason
    // only a link was added to it. `leads-print.test.ts` holds all three; they
    // are restated here so a change to THIS feature that breaks THAT page fails
    // in this file too.
    expect(leads).toContain("getLeadsReport");
    expect(leads).toContain("requireStaff()");
    expect(leads).toContain("data-print-landscape");
    expect(leads).not.toContain("myLeads");
  });

  it("drives the table from the shared cell list, not from literal columns", () => {
    const table = read(TABLE);
    expect(table).toContain("TARGET_CELLS.map");
    expect(table).toContain("targetColumnGroups()");
    expect(table).toContain("targetCellText(");
    // The Program column spans both header rows — it is a column, not a band.
    expect(table).toContain("rowSpan={2}");
    expect(table).toContain("table-head-row-1");
    expect(table).toContain("table-head-row-2");
  });

  it("reuses the shared collapsible rather than forking one", () => {
    const list = read(LIST);
    expect(list).toContain(
      'from "@/components/activity/collapsible-section"',
    );
    expect(list).toContain("repSectionKey(rep.repId, state)");
    expect(list).toContain("Expand All");
    expect(list).toContain("Collapse All");
  });
});

/* ------------------------------------------------------------------ */
/* Migration 0085                                                      */
/* ------------------------------------------------------------------ */

/**
 * SQL with its comments taken out.
 *
 * ⚠ NEEDED FOR THE NEGATIVE ASSERTIONS AND FOR NOTHING ELSE. These files are
 * mostly prose — this repo's migrations explain themselves at length — and a
 * header that says "a `drop ... cascade` typed here would take the table's
 * dependents with it" contains every word a naive `not.toContain("cascade")`
 * is looking for. Scanning the raw text therefore fails on the comment that
 * exists to prevent the very thing being asserted, which is the worst kind of
 * false positive: it punishes the explanation. The positive assertions stay on
 * the raw text, where a comment matching is harmless.
 */
const statementsOf = (sql: string) =>
  sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*/g, " ");

describe("0085 last_lead_upload_at", () => {
  const up = read("supabase/migrations/0085_last_lead_upload.sql");
  const down = read("supabase/rollbacks/0085_last_lead_upload_down.sql");

  /*
   * ⚠ DEFINER IS THE WHOLE REASON THE FUNCTION EXISTS. `leads_select` (0078 §4)
   * is a bare `is_admin()`, so a TEAM LEAD — half this report's audience —
   * matches no row in `public.leads` and a direct `max(uploaded_at)` hands them
   * NULL, which renders as "nothing has ever been uploaded": the one answer
   * that is both wrong and reassuring.
   */
  it("is a STABLE SECURITY DEFINER scalar with a pinned search_path", () => {
    expect(up).toMatch(
      /create function public\.last_lead_upload_at\(\)\s*returns timestamptz/i,
    );
    expect(up).toMatch(/security definer/i);
    expect(up).toMatch(/\bstable\b/i);
    expect(up).toContain("set search_path = ''");
    expect(up).toContain("select max(uploaded_at) from public.leads");
  });

  it("takes no parameter, which is the safety argument", () => {
    // A filter pushed into a DEFINER function over public.leads is the thing to
    // think twice about; this one has nothing to push.
    expect(up).toContain("public.last_lead_upload_at()");
    expect(statementsOf(up)).not.toMatch(/last_lead_upload_at\(\s*p_/);
  });

  it("grants staff and revokes everyone else", () => {
    expect(up).toContain(
      "revoke all on function public.last_lead_upload_at() from public",
    );
    expect(up).toContain(
      "revoke all on function public.last_lead_upload_at() from anon",
    );
    expect(up).toContain(
      "grant execute on function public.last_lead_upload_at() to authenticated",
    );
  });

  it("proves all five of those in SQL before it commits", () => {
    expect(up).toContain("prosecdef");
    expect(up).toContain("provolatile");
    /*
     * ⚠ THE search_path CHECK MUST BE `LIKE 'search_path=%'` AGAINST UNNESTED
     * proconfig, AND THIS REPO HAS HAD THE OPPOSITE BUG TWICE. 0032 hunted the
     * source spelling in `pg_get_functiondef()`, whose output is normalised to
     * ` SET search_path TO ''` so the string never appears there at all; 0035
     * then read proconfig correctly and used array CONTAINMENT, which demands
     * an element spelled exactly `search_path=` — Postgres stores the flattened
     * GUC value and an empty search_path flattens WITH QUOTING, so the element
     * reads `search_path=""` and the test is false. Both rolled a migration
     * back while naming a fault in a function that pinned search_path
     * perfectly. 0085 shipped with 0035's version of the bug and this assertion
     * is what it is here to stop coming back a fourth time.
     */
    expect(up).toContain("cfg.setting like 'search_path=%'");
    expect(statementsOf(up)).not.toContain("proconfig @> array");
    expect(statementsOf(up)).not.toContain("pg_get_functiondef");
    expect(up).toContain("pronargs");
    expect(up).toContain("has_function_privilege('authenticated'");
    expect(up).toContain("has_function_privilege('anon'");
    expect(up).toContain("0085 did not apply cleanly");
    // array_append throughout, never `||` — 0041 §7 records why.
    expect(up).toContain("array_append(");
    expect(statementsOf(up)).not.toMatch(/problems\s*:=\s*problems\s*\|\|/);
  });

  it("adds no column, so check-schema.mjs needs no probe", () => {
    expect(statementsOf(up)).not.toMatch(/alter table|add column|create table/i);
  });

  /*
   * ⚠ THE ROLLBACK MUST DROP THE FUNCTION AND NOTHING ELSE. `public.leads` is
   * only READ by 0085; a `cascade` typed here instead of the plain drop would
   * take that table's dependents with it.
   */
  it("reverses by dropping just the function, and proves the table survived", () => {
    expect(down).toContain(
      "drop function if exists public.last_lead_upload_at()",
    );
    expect(statementsOf(down)).not.toMatch(/drop table|drop policy|cascade/i);
    expect(down).toContain("to_regclass('public.leads')");
    expect(down).toContain("leads_select");
    // 0084's objects are a separate feature and must stand either way.
    expect(down).toContain("lead_target_achievement");
    expect(down).toContain("0085 down did not apply cleanly");
  });

  it("says in its header that it is not deploy-coupled", () => {
    // One new function nothing else reads, so either order is safe — the
    // opposite of 0027 and 0033, which CLAUDE.md records.
    expect(up).toContain("NOT DEPLOY-COUPLED");
  });
});

describe("the last-upload read", () => {
  const lib = read("src/lib/lead-targets.ts");

  it("goes through the RPC rather than selecting from leads", () => {
    expect(lib).toContain('rpc("last_lead_upload_at")');
    // The version that works for an admin and silently returns null for a team
    // lead. Asserted as a negative because it is the tempting simplification.
    expect(lib).not.toContain('from("leads")');
  });

  it("maps a failure to null, since no figure on the page depends on it", () => {
    const start = lib.indexOf("export async function getLastLeadUpload");
    expect(start).toBeGreaterThan(-1);
    const body = lib.slice(start);
    expect(body).toContain("logError(");
    expect(body).toContain("return null;");
  });

  it("is rendered through dates.ts and nowhere else", () => {
    const page = read(PAGE);
    expect(page).toContain("formatDateTime(lastUpload)");
    // A rendered date that depends on where the code runs is React #418, which
    // CLAUDE.md records at length; `dates.ts` pins the timezone and the wording.
    expect(page).toContain('from "@/lib/dates"');
    expect(page).not.toContain("toLocaleDateString");
  });
});
