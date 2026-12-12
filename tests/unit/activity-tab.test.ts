import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The Activity tab: Rep Activity, Call Activity, Pipeline by Rep,
 * Institute-Wise Activity and Daily Field Activity, consolidated into one
 * admin screen as five switchable cards over one report region.
 *
 * Same testing shape as `call-activity-relocation.test.ts`: the
 * codebase's existing convention for a feature made of mostly wiring is to
 * read the real source and assert its structural invariants, rather than
 * mount a DOM (no React Testing Library in this project).
 */
function read(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relativePath}`, import.meta.url)),
    "utf8",
  );
}

const activityTabs = read("src/components/activity/activity-tabs.tsx");
const activityTabsMeta = read("src/components/activity/activity-tabs-meta.ts");
const activityPage = read("src/app/(app)/activity/page.tsx");
const repBox = read("src/components/activity/rep-activity-box.tsx");
const callBox = read("src/components/activity/call-activity-box.tsx");
const pipelineBox = read("src/components/activity/pipeline-box.tsx");
const instituteBox = read("src/components/activity/institute-activity-box.tsx");
const fieldBox = read("src/components/activity/field-activity-box.tsx");
const fieldTable = read("src/components/report/field-activity-table.tsx");
const fieldFilters = read("src/components/report/field-activity-filters.tsx");
const fieldGrid = read("src/components/report/field-activity-grid.tsx");
const fieldPanel = read("src/components/report/field-activity-panel.tsx");
const reportDialog = read("src/components/report/visit-report-dialog.tsx");
/** The muted zero treatment, named once so the test cannot drift from it. */
const COUNT_ZERO = "COUNT_ZERO_CLASS";
const toolbar = read("src/components/activity/activity-toolbar.tsx");
const collapsible = read("src/components/activity/collapsible-section.tsx");
const pipelineExportRoute = read("src/app/api/export/pipeline/route.ts");
const pipelineExportLib = read("src/lib/exports/pipeline-export.ts");

describe("ActivityTabs: card switching is local state, not navigation", () => {
  it("has no router import and never calls router.push/replace", () => {
    expect(activityTabs).not.toMatch(/from ["']next\/navigation["']/);
    expect(activityTabs).not.toMatch(/router\.(push|replace)\(/);
  });

  it("switches the visible report with useState, not a fetch", () => {
    // State is keyed on the PANEL set, not every tab: the link-out card has no
    // panel to switch to (see activity-tabs-meta.ts). The handler is a no-op
    // for a link card, which is why the cast lives inside it.
    expect(activityTabs).toContain("useState<ActivityPanelKey>(initialTab)");
    expect(activityTabs).toMatch(
      /onClick=\{[\s\S]*?setTab\(card\.key as ActivityPanelKey\)/,
    );
    expect(activityTabs).not.toContain("fetch(");
  });

  it("renders all five panels and hides the other four with `hidden`, never unmounting them", () => {
    expect(activityTabs).toContain("hidden={tab !== card.key}");
    // Every panel is a named prop, so a card with no panel is a type error
    // rather than an empty region.
    for (const panel of ["rep", "call", "pipeline", "institute", "field"]) {
      expect(activityTabs).toMatch(
        new RegExp(`^\\s*${panel}: React\\.ReactNode;$`, "m"),
      );
    }
  });

  it("Rep Activity is the default tab", () => {
    // Typed as a panel key so a link-out card can never be the default.
    expect(activityTabsMeta).toContain('DEFAULT_ACTIVITY_TAB: ActivityPanelKey = "rep"');
    expect(activityTabs).toContain("DEFAULT_ACTIVITY_TAB");
  });

  it("each card carries its own report key and label", () => {
    for (const [key, label] of [
      ["rep", "Rep Activity"],
      ["call", "Call Activity"],
      ["pipeline", "Pipeline by Rep"],
      ["institute", "Institute-Wise Activity"],
      ["field", "Daily Field Activity"],
    ]) {
      expect(activityTabsMeta).toContain(`key: "${key}"`);
      expect(activityTabsMeta).toContain(`label: "${label}"`);
    }
  });

  it("keeps tab data out of the `use client` module, so the server page can read it", () => {
    // Regression: importing ACTIVITY_TABS from activity-tabs.tsx made it a
    // client reference on the server, and ACTIVITY_TABS.some() threw during
    // SSR. Plain data must stay in a module with no directive.
    expect(activityTabs).toMatch(/^"use client";/);
    const firstCodeLine = activityTabsMeta
      .split("\n")
      .map((line) => line.trim())
      .find(
        (line) =>
          line !== "" && !line.startsWith("*") && !line.startsWith("/*"),
      );
    expect(firstCodeLine ?? "").not.toMatch(/^["']use (client|server)["']/);
    expect(activityPage).not.toContain("ACTIVITY_TABS.some");
    expect(activityPage).toContain('from "@/components/activity/activity-tabs-meta"');
  });
});

describe("the Activity page: fetches all five reports, defaults to Rep Activity", () => {
  it("seeds ActivityTabs from ?tab=, falling back to the default", () => {
    expect(activityPage).toContain("initialTab={initialTab}");
    expect(activityPage).toContain("DEFAULT_ACTIVITY_TAB");
  });

  it("gates on staff, so a team lead gets the same five reports scoped by RLS", () => {
    expect(activityPage).toContain("const gate = await requireStaff();");
    expect(activityPage).not.toMatch(/requireAdmin/);
  });

  it("reuses the same model functions the four standalone screens use — no new counting", () => {
    expect(activityPage).toContain("getActivityReportModel(");
    expect(activityPage).toContain("getCallActivityReport(");
    expect(activityPage).toContain("getInstituteStatusModel(");
    expect(activityPage).toContain("getInstituteStatusActivityModel(");
    expect(activityPage).toContain("getFieldActivityModel(");
  });

  it("uses five disjoint sets of query-param names, so one report's range cannot bleed into another", () => {
    // Rep Activity: bare start/end. Call Activity: callFrom/callTo/...
    // Pipeline: pipeFrom/pipeTo/pipeSort/pipeDir. Institute-Wise: bare
    // from/to/sort/dir/page/member/campus/q. Daily Field Activity: fa_*.
    // None of the five sets share a key with another.
    const sets: Record<string, string[]> = {
      rep: ["start", "end", "repCampus"],
      call: ["callFrom", "callTo", "callMember", "callInstitute", "callStatus", "callSort", "callDir", "callPage"],
      pipeline: ["pipeFrom", "pipeTo", "pipeSort", "pipeDir", "pipeCampus"],
      institute: ["from", "to", "sort", "dir", "page", "member", "campus", "q"],
      /*
       * ⚠ EVERY KEY `fa_`-PREFIXED, and the pairwise check below is what makes
       * that a requirement rather than a convention. Institute-Wise owns the
       * BARE `from`/`to`/`campus`/`member`, so an unprefixed range on the
       * Daily Field Activity card would silently re-filter that report every
       * time somebody applied a month here.
       */
      field: ["fa_range", "fa_from", "fa_to", "fa_campus", "fa_tl", "fa_rep"],
    };
    for (const [name, keys] of Object.entries(sets)) {
      for (const key of keys) {
        expect(activityPage, `${name}'s own key "${key}" must appear`).toContain(key);
      }
    }
    const names = Object.keys(sets);
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const overlap = sets[names[i]].filter((k) => sets[names[j]].includes(k));
        expect(overlap, `${names[i]} and ${names[j]} must not share a param name`).toEqual([]);
      }
    }
  });

  it("feeds each model its own applied range and campus, never a shared one", () => {
    expect(activityPage).toMatch(
      /getActivityReportModel\(\s*\{\s*start: repRange\.start,\s*end: repRange\.end\s*\},\s*null,\s*\{\s*campus: repCampus\s*\},?\s*\)/,
    );
    expect(activityPage).toContain("getCallActivityReport(callFilters, callSort, callPage)");
    expect(activityPage).toMatch(
      /getInstituteStatusModel\(\{\s*range: pipelineParsed\.data/,
    );
    expect(activityPage).toContain("campus: pipeCampus");
    expect(activityPage).toMatch(
      /getInstituteStatusActivityModel\(\{\s*range: instituteRange/,
    );
    expect(activityPage).toContain("campus: instituteCampus");
  });
});

describe("each report's Download Excel calls its own export route, never another's", () => {
  it("Rep Activity → /api/export/activity only", () => {
    expect(repBox).toContain("/api/export/activity?");
    expect(repBox).not.toContain("/api/export/call-activity");
    expect(repBox).not.toContain("/api/export/pipeline");
    expect(repBox).not.toContain("/api/export/institute-activity");
  });

  it("Call Activity → /api/export/call-activity only", () => {
    expect(callBox).toContain("/api/export/call-activity?");
    expect(callBox).not.toContain("/api/export/activity?");
    expect(callBox).not.toContain("/api/export/pipeline");
    expect(callBox).not.toContain("/api/export/institute-activity");
  });

  it("Pipeline by Rep → its own new /api/export/pipeline only", () => {
    expect(pipelineBox).toContain("/api/export/pipeline?");
    expect(pipelineBox).not.toContain("/api/export/activity?");
    expect(pipelineBox).not.toContain("/api/export/call-activity");
    expect(pipelineBox).not.toContain("/api/export/institute-activity");
  });

  it("Institute-Wise Activity → the existing /api/export/institute-activity only", () => {
    expect(instituteBox).toContain("instituteActivityExportHref(");
    expect(instituteBox).not.toContain("/api/export/activity?");
    expect(instituteBox).not.toContain("/api/export/call-activity");
    expect(instituteBox).not.toContain("/api/export/pipeline");
  });
});

describe("Clear is offered on every report, and never invents a date range", () => {
  it("Pipeline and Institute-Wise Activity pass `optional` to RangeControls", () => {
    expect(pipelineBox).toMatch(/<RangeControls[\s\S]*?optional/);
    expect(instituteBox).toMatch(/<RangeControls[\s\S]*?optional/);
  });

  it("Rep Activity asks for Clear explicitly, while keeping its mandatory default range", () => {
    const rangeControlsCall = repBox.slice(
      repBox.indexOf("<RangeControls"),
      repBox.indexOf("/>", repBox.indexOf("<RangeControls")),
    );
    expect(rangeControlsCall).toContain("clearable");
    // Not `optional`: /team/report's contract is a mandatory range defaulting
    // to this month. Clear here navigates back to that default.
    expect(rangeControlsCall).not.toContain("optional");
  });

  it("RangeControls only renders Clear when asked, so /team/report is unchanged", () => {
    expect(repBox).toContain("clearable");
    expect(read("src/components/report/range-controls.tsx")).toContain(
      "(optional || clearable)",
    );
  });

  it("gives each of the four date inputs its own id, since all four render on one page", () => {
    // RangeControls defaults to idPrefix "range"; four of them on one page
    // would mean four #range-start inputs and broken label associations.
    expect(repBox).toContain('idPrefix="rep-range"');
    expect(pipelineBox).toContain('idPrefix="pipe-range"');
    expect(instituteBox).toContain('idPrefix="institute-range"');
  });

  it("Call Activity's Clear removes every call filter and its own dates", () => {
    expect(callBox).toContain("<CallActivityFilters");
    expect(read("src/components/report/call-activity-filters.tsx")).toContain(
      "function clear()",
    );
  });
});

describe("each report has a persistent toolbar: filters left, Download Excel right", () => {
  it.each([
    ["Rep Activity", repBox],
    ["Call Activity", callBox],
    ["Pipeline by Rep", pipelineBox],
    ["Institute-Wise Activity", instituteBox],
    ["Daily Field Activity", fieldBox],
  ])("%s uses the shared sticky toolbar", (_name, source) => {
    expect(source).toContain("<ActivityToolbar");
  });

  it("the toolbar sticks below the top bar and stays out of the collapsible area", () => {
    expect(toolbar).toContain("sticky");
    expect(toolbar).toContain("top-14");
    expect(toolbar).toContain("md:top-16");
  });

  it("Download Excel sits inside the toolbar, above CollapsibleSection", () => {
    for (const source of [repBox, pipelineBox, instituteBox]) {
      expect(source.indexOf("<ActivityToolbar")).toBeLessThan(
        source.indexOf("<DownloadButton"),
      );
      expect(source.indexOf("<DownloadButton")).toBeLessThan(
        source.indexOf("<CollapsibleSection"),
      );
    }
    // Call Activity passes its download into the filter bar's `actions` slot,
    // which is still above the collapsible table.
    expect(callBox.indexOf("actions={")).toBeLessThan(
      callBox.indexOf("<CollapsibleSection"),
    );
  });
});

describe("collapse/minimise keeps the cards and toolbar, hiding only the table", () => {
  it("CollapsibleSection toggles a `hidden` region and reports aria-expanded", () => {
    expect(collapsible).toContain("useState(false)");
    expect(collapsible).toContain("hidden={collapsed}");
    expect(collapsible).toContain("aria-expanded={!collapsed}");
  });

  it("every report wraps only its table in the collapsible region", () => {
    for (const source of [repBox, callBox, pipelineBox, instituteBox, fieldBox]) {
      expect(source).toMatch(/<CollapsibleSection[\s\S]*?<CustomisableGrid|<CollapsibleSection[\s\S]*?<InstituteStatusActivityTable|<CollapsibleSection[\s\S]*?<FieldActivityGrid/);
    }
  });
});

describe("Pipeline by Rep's export is new and explicitly reuses the on-screen query", () => {
  it("the route gates the same way the screen does, and refuses a bad range", () => {
    expect(pipelineExportRoute).toContain("requireStaff()");
    expect(pipelineExportRoute).toContain("pipelineRangeSchema");
  });

  it("the builder calls getInstituteStatusModel() — the same function /institutes/report renders from", () => {
    expect(pipelineExportLib).toContain("getInstituteStatusModel(");
    expect(pipelineExportLib).toContain("activitySheet(");
    expect(pipelineExportLib).toContain("buildWorkbook(");
  });
});

describe("every outgoing link restates its own tab, never trusting a stale ?tab=", () => {
  it("Rep, Pipeline and Institute boxes set tab explicitly via extraParams built by the page", () => {
    expect(activityPage).toContain('tab: "rep"');
    expect(activityPage).toContain('tab: "pipeline"');
    expect(activityPage).toContain('tab: "institute"');
    expect(activityPage).toContain('tab: "field"');
  });

  it("Call Activity forces tab via its own extraParams prop rather than trusting useSearchParams()", () => {
    expect(callBox).toContain('extraParams={{ tab: "call" }}');
    expect(callBox).toContain('params.set("tab", "call")');
  });
});

describe("Daily Field Activity: the fifth panel, with Student Lead Report last", () => {
  it("keeps the five panels in order and appends the link-out card", () => {
    const keys = [...activityTabsMeta.matchAll(/key: "(\w+)"/g)].map((m) => m[1]);
    expect(keys).toEqual([
      "rep",
      "call",
      "pipeline",
      "institute",
      "field",
      "studentLeads",
    ]);
    // The sixth is a LINK, not a panel — that is why it can be appended last
    // without touching the `panels` record.
    expect(activityTabsMeta).toMatch(
      /key: "studentLeads",[\s\S]*?href: "\/student-leads\/report"/,
    );
  });

  it("widens ActivityTabKey rather than replacing a key", () => {
    for (const key of ["rep", "call", "pipeline", "institute", "field"]) {
      expect(activityTabsMeta).toContain(`| "${key}"`);
    }
  });

  /**
   * ⚠ ADDING A CARD MUST NOT MOVE THE DEFAULT. Every bookmark, every Apply
   * link and every reader's habit points at Rep Activity, so an
   * unparameterised `/activity` has to keep opening there.
   */
  it("leaves Rep Activity as the default tab", () => {
    expect(activityTabsMeta).toContain(
      'DEFAULT_ACTIVITY_TAB: ActivityPanelKey = "rep"',
    );
    expect(activityTabsMeta).not.toContain(
      'DEFAULT_ACTIVITY_TAB: ActivityPanelKey = "field"',
    );
  });

  it("reads its range server-side and never hands the table an empty one", () => {
    expect(activityPage).toContain("resolveFieldRange(");
    expect(activityPage).toContain("searchParams.fa_range");
    expect(activityPage).toContain("searchParams.fa_from");
    expect(activityPage).toContain("searchParams.fa_to");
    // The notice is rendered, so a fallback is never silent.
    expect(activityPage).toContain("notice={fieldRange.notice}");
    expect(fieldBox).toContain("notice &&");
  });

  /**
   * ⚠ "TODAY" IS THE SERVER'S. A `todayISO()` call inside the table would read
   * the viewer's own timezone, so a reader in another zone would see a
   * different column highlighted from the one the server rendered — the
   * hydration mismatch `dates.ts` exists to prevent, in its quietest form.
   */
  it("resolves today on the server and passes it down", () => {
    expect(activityPage).toContain("const today = todayISO();");
    expect(activityPage).toContain("today={today}");
    /*
     * Asserted as "neither client-side file imports dates.ts" rather than as
     * "the string todayISO does not appear": both files EXPLAIN in prose why
     * today is the server's, and a substring check cannot tell a comment from
     * a call. The import is the thing that would have to exist for either to
     * read a clock of its own.
     */
    for (const source of [fieldTable, fieldFilters]) {
      expect(source).not.toContain('from "@/lib/dates"');
    }
  });

  it("passes every filter through to the RPC rather than filtering rows after", () => {
    expect(activityPage).toMatch(
      /getFieldActivityModel\(gate\.supabase,\s*\{[\s\S]*?campus: fieldCampus[\s\S]*?teamLead: fieldTeamLead[\s\S]*?repIds: fieldRepIds/,
    );
    // The RPC's own parameter names, written once in the data layer.
    const lib = read("src/lib/field-activity-report.ts");
    expect(lib).toContain("p_campus");
    expect(lib).toContain("p_team_lead");
    /*
     * ⚠ `p_reps`, THE ARRAY, SINCE MIGRATION 0093. The Representative filter
     * is a multi-select, and the SELECTION is sent to the database rather than
     * used to drop rows after they arrive — the four summary cards, the Total
     * column, the Total drill-down and both Excel exports all derive from
     * whatever the model function is handed, so a filter applied in TypeScript
     * would have to be applied again, identically, in five places.
     */
    expect(lib).toContain("p_reps");
    expect(lib).not.toMatch(/p_rep:\s*filters\./);
  });

  /**
   * ⚠ EMPTY MEANS EVERY REP, AND NULL IS WHAT THE RPC IS SENT FOR IT.
   * `pr.id = any('{}'::uuid[])` is FALSE in SQL, so an empty array passed
   * through as-is would ask for no reps at all — a completely blank grid, with
   * no error and nothing on screen to say why, for the filter's DEFAULT state.
   * 0093's body guards it too (`cardinality(p_reps) = 0`); this is the half a
   * reader of the TypeScript can see.
   */
  it("sends null, not an empty array, for an empty rep selection", () => {
    const lib = read("src/lib/field-activity-report.ts");
    expect(lib).toContain("export function repsParam(");
    expect(lib).toMatch(
      /return ids && ids\.length > 0 \? \[\.\.\.ids\] : null;/,
    );
    expect(lib).toContain("p_reps: repsParam(");
  });

  /**
   * ⚠ `fa_rep` CARRIES A COMMA LIST, AND IT IS PARSED IN ONE PLACE. The page
   * and both export routes have to cover the same reps — the file downloaded
   * from a table has to BE that table — so three hand-rolled `split(",")`s
   * would be three chances to disagree about whether a blank segment or a
   * hand-edited value means "everyone" or "nobody", and the second of those
   * blanks the grid.
   */
  it("reads fa_rep as a comma list through the one shared parser", () => {
    const lib = read("src/lib/field-activity-report.ts");
    expect(lib).toContain("export function parseRepIds(");
    expect(lib).toContain("export function joinRepIds(");
    // Every reader of the parameter goes through it.
    expect(activityPage).toContain("parseRepIds(first(searchParams.fa_rep))");
    expect(read("src/app/api/export/field-activity/route.ts")).toContain(
      'parseRepIds(params.get("fa_rep"))',
    );
    expect(read("src/app/api/export/field-activity-detail/route.ts")).toContain(
      'parseRepIds(params.get("reps"))',
    );
    // And nobody re-implements it: no bare split of the parameter anywhere.
    for (const source of [activityPage, fieldFilters, fieldBox]) {
      expect(source).not.toMatch(/fa_rep[^)]*\.split\(/);
    }
  });

  /**
   * ⚠ HIDING A CONTROL IS TIDINESS, NOT A BOUNDARY. Campus and Team Lead are
   * hidden from a team lead because neither narrows anything they can see; the
   * actual guard is `supervises()` inside `field_activity_report()`, which the
   * integration suite proves by having a team lead pass another lead's id and
   * get an empty grid. Both halves are asserted so neither can be mistaken for
   * the other.
   */
  it("offers the campus and team-lead filters to an admin only", () => {
    expect(activityPage).toContain('role={gate.isAdmin ? "admin" : "team_lead"}');
    expect(fieldBox).toContain('const isAdmin = role === "admin"');
    expect(fieldBox).toContain("showCampus={isAdmin}");
    expect(fieldBox).toContain("showTeamLead={isAdmin}");
    // And the box says out loud that this is not the scoping rule.
    expect(fieldBox).toMatch(/NOT a security boundary|NOT THIS COMPONENT/);
  });

  it("derives team leads from the roster, since there is no listTeamLeads()", () => {
    expect(activityPage).toContain("listTeamMembers()");
    expect(activityPage).toContain('member.role === "team_lead"');
    // Only read for an admin: the roster walks every page of profiles, and a
    // team lead has no team to pick between.
    expect(activityPage).toMatch(/gate\.isAdmin\s*\?\s*listTeamMembers\(\)/);
  });

  /**
   * ⚠ BOTH FILTERS, NOT JUST THE CAMPUS, AND THE MULTI-SELECT IS WHY. The
   * Representative control offers this list for TICKING, and
   * `field_activity_report()` narrows by `p_team_lead` as well — so an admin
   * who chose a Team Lead and then ticked a rep from another team got a
   * selection that was honoured and a rep who never appeared in the grid, with
   * nothing on screen to say why. An option that can only ever come back empty
   * is worse than an absent one.
   *
   * Still not the boundary: a team lead's list is `supervises()`-scoped by RLS
   * whatever is passed, and the RPC refuses to widen for a hand-edited id.
   */
  it("narrows the rep list by BOTH the campus and the team-lead filter", () => {
    expect(activityPage).toContain(
      "listReps(fieldCampus ?? undefined, fieldTeamLead || undefined)",
    );
    // Only asked for when one of them is actually set; otherwise the list
    // fetched for the other reports is reused rather than read twice.
    expect(activityPage).toContain("fieldCampus || fieldTeamLead");
    // And the two columns it filters on are the two the RPC reads.
    const closing = read("src/lib/closing-report.ts");
    expect(closing).toContain('query.eq("campus_id", campus)');
    expect(closing).toContain('query.eq("team_lead_id", teamLead)');
  });

  /** From/To are gated on the DRAFT preset, so Custom takes one Apply. */
  it("enables From/To only under a custom range", () => {
    expect(fieldFilters).toContain('const custom = draftPreset === "custom"');
    expect(fieldFilters.match(/disabled=\{!custom\}/g) ?? []).toHaveLength(2);
    // And the dates only reach the URL under custom, so a preset link cannot
    // carry a stale pair that reads as if it were in force.
    expect(fieldFilters).toMatch(
      /if \(next\.preset === "custom"\)[\s\S]*?search\.delete\("fa_from"\)/,
    );
  });

  it("applies on a button, not on every change", () => {
    expect(fieldFilters).toContain('type="submit"');
    expect(fieldFilters).toContain("event.preventDefault()");
    expect(fieldFilters).toContain("router.push(");
  });

  it("restates its own tab, never trusting a stale ?tab=", () => {
    // Spread first, `tab` last, so the page's own params cannot override it.
    expect(fieldBox).toContain('extraParams={{ ...extraParams, tab: "field" }}');
    expect(activityPage).toContain('tab: "field"');
  });

  it("offers its own Excel export, and no other report's", () => {
    expect(fieldBox).toContain("<DownloadButton");
    expect(fieldBox).toContain("/api/export/field-activity?");
    // The route's own gate and shape are covered in
    // `field-activity-export-route.test.ts`.
  });

  /**
   * ⚠ EVERY MEETINGS FIGURE IS A DOOR, AND A ZERO IS NOT. One `<Count>` serves
   * all four sites — rep total, cell, grand total, column total — so the
   * affordance and the zero rule cannot drift between them.
   */
  it("makes a non-zero count clickable and leaves a zero inert", () => {
    expect(fieldTable).toContain("COUNT_LINK_CLASS");
    expect(fieldTable).toContain("function Count(");
    expect(fieldTable).toContain("if (value === 0 || !onOpen)");
    expect(fieldTable).toContain(COUNT_ZERO);
    // Four call sites, one per clickable figure. Anchored to a line of its
    // own so the component's own prose (which names `<Count>`) is not counted
    // as a fifth.
    expect(fieldTable.match(/^\s*<Count$/gm) ?? []).toHaveLength(4);
  });

  /**
   * ⚠ A BUTTON, NOT A LINK, AND NOT A ROUTE. Closing the panel must leave the
   * report's filters and scroll position untouched — an `<a href>` would
   * navigate, rebuild a 95-column grid server-side and drop the reader at the
   * top of it.
   */
  it("opens the drill-down as React state rather than navigating", () => {
    expect(fieldTable).toContain('type="button"');
    expect(fieldTable).not.toContain('from "next/link"');
    expect(fieldGrid).toContain("useState<FieldDetailScope | null>(null)");
    expect(fieldGrid).not.toMatch(/from ["']next\/navigation["']/);
    expect(fieldPanel).not.toMatch(/router\.(push|replace)\(/);
  });

  /**
   * ⚠ AND NEITHER DOES THE FULL REPORT, which is the half that used to.
   *
   * "View Complete Visit Report" was a `<Link href="/review/[id]">` — the one
   * control on this panel that navigated — and it took the entire drill-down
   * with it: the report's filters, the open rep+date, the panel's search box
   * and page, and both scroll offsets, which live inside `.table-frame` and
   * not on the window. Back then landed on `/review`, a screen the reader had
   * never opened.
   *
   * So the panel has NO route to the report at all now. It raises the visit id
   * and the grid opens an overlay over a page that never unmounts.
   */
  it("opens the full report as an overlay, with no navigation from the panel", () => {
    // The panel does not link anywhere any more — not to /review/[id], not at
    // all. Asserted against the code, so the header's own prose (which names
    // the link it dropped, and why) is not read as the link coming back.
    const panelCode = fieldPanel
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(panelCode).not.toContain('from "next/link"');
    expect(panelCode).not.toContain("<Link");
    expect(panelCode).not.toContain("/review/");

    // It calls UP instead, guarded on a filed report exactly as the link was.
    expect(fieldPanel).toContain("onViewReport: (visitId: string) => void");
    expect(fieldPanel).toContain("{row.visitId !== null && (");
    expect(fieldPanel).toContain('type="button"');
    expect(fieldPanel).toContain("onClick={() => onViewReport(visitId)}");

    // The GRID owns the open report, not the panel: a dialog mounted inside
    // the Sheet would unmount with it, which is the bug this fixes.
    expect(fieldGrid).toContain("useState<string | null>(null)");
    expect(fieldGrid).toContain("onViewReport={setReport}");
    expect(fieldGrid).toContain(
      "<VisitReportDialog visitId={report} onClose={() => setReport(null)} />",
    );
    expect(fieldGrid).not.toMatch(/from ["']next\/navigation["']/);
  });

  /**
   * The overlay renders the SAME component `/review/[id]` does, from a
   * staff-gated action — not a second, thinner report that could drift.
   */
  it("renders ReportView from the server action, and fails quietly", () => {
    expect(reportDialog).toContain('from "@/components/visits/report-view"');
    expect(reportDialog).toContain("<ReportView report={state.report} />");
    expect(reportDialog).toContain("fetchVisitReport(visitId)");

    // Three states, and the failure is an inline message rather than a throw:
    // an error boundary here would take the drill-down and its filters down.
    expect(reportDialog).toContain('{ phase: "loading" }');
    expect(reportDialog).toContain('phase: "error"');
    expect(reportDialog).toContain("<p className=\"text-muted-foreground text-sm\">{state.message}</p>");

    // It never navigates either — the whole point of being an overlay.
    expect(reportDialog).not.toMatch(/from ["']next\/navigation["']/);
    expect(reportDialog).not.toContain('from "next/link"');
  });

  /**
   * ⚠ ALL THREE FILTERS, AND `repIds` IS THE ONE THAT IS EASY TO FORGET. The
   * grand total on screen is summed over the TICKED reps; a Total drill-down
   * carrying only the campus and the team lead would list every rep in scope,
   * so the panel would open from a figure of 12 and show 40 records — the one
   * failure the whole drill-down exists to avoid.
   */
  it("passes the report's own filters to the panel, so a Total matches", () => {
    expect(fieldBox).toMatch(
      /filters=\{\{\s*campus: campus \|\| null,\s*teamLead: teamLead \|\| null,\s*repIds,\s*\}\}/,
    );
    // And the grid hands them straight through to the detail RPC's p_reps.
    expect(fieldGrid).toContain("repIds?: readonly string[]");
    expect(fieldPanel).toContain("repIds: filters.repIds");
  });

  /**
   * ⚠ THE DOWNLOAD IS THE TABLE ON SCREEN, SO THE WHOLE SELECTION RIDES ON THE
   * HREF. An export carrying one rep — or none — out of three ticked would be
   * a file that quietly disagrees with the report it was downloaded from.
   */
  it("carries the whole rep selection onto the grid export href", () => {
    expect(fieldBox).toContain("joinRepIds(state.repIds)");
    expect(fieldBox).toMatch(/if \(reps\) params\.set\("fa_rep", reps\)/);
  });
});

describe("the Daily Field Activity table", () => {
  it("reuses TableFrame's grouped-header system instead of its own sticky rules", () => {
    expect(fieldTable).toContain("<TableFrame");
    expect(fieldTable).toContain("stickyFirstColumn");
    expect(fieldTable).toContain("table-head-row-1");
    expect(fieldTable).toContain("table-head-row-2");
  });

  it("builds a two-level header: the two frozen columns span both rows", () => {
    expect(fieldTable.match(/rowSpan=\{2\}/g) ?? []).toHaveLength(2);
    expect(fieldTable).toContain("colSpan={FIELD_SUB_COLUMNS.length}");
  });

  /**
   * ⚠ BOTH FROZEN COLUMNS ARE THE FRAME'S, AND THE OFFSET IS NO LONGER A
   * LITERAL TO KEEP IN STEP.
   *
   * This used to compare two hand-written strings: `NAME_W` of `w-28 md:w-40`
   * against `STICKY_TOTAL` of `sticky left-28 md:left-40`, because nothing but
   * a test could stop one breakpoint being updated without the other.
   * `--tf-col-2-left` is now DEFINED as `--tf-col-1-w` in the frame's own
   * recipe, so the width and the offset are one number and the pairing cannot
   * come apart. What is left to assert here is that this table asks the frame
   * for both columns and hand-writes neither.
   */
  it("asks the frame for both frozen columns rather than pinning one itself", () => {
    expect(fieldTable).toMatch(/<TableFrame[\s\S]{0,200}stickyFirstColumn/);
    expect(fieldTable).toMatch(/<TableFrame[\s\S]{0,200}stickySecondColumn/);

    // The widths are the frame's variables, which is what makes the offset
    // follow them — including across the responsive step.
    expect(fieldTable).toContain('const NAME_W = "w-[var(--tf-col-1-w)]"');
    expect(fieldTable).toContain('const TOTAL_W = "w-[var(--tf-col-2-w)]"');

    /*
     * ⚠ ASSERTED AGAINST THE CODE, NOT THE COMMENTS. The header still names
     * the literals it dropped, and explains why they were a trap — so a bare
     * `not.toContain` would fail on the very sentence promising they are
     * gone. The same strip `sign-out-guard.test.ts` uses, for the same reason.
     */
    const code = fieldTable
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toContain("STICKY_TOTAL");
    expect(code).not.toContain("left-28");
    expect(code).not.toContain("md:left-40");
    expect(code).not.toContain("z-[18]");

    // The p-0 cell plus inner span is the half of the old recipe that is still
    // load-bearing: it makes the first column exactly `--tf-col-1-w` wide,
    // which the second column's `left` is measured from. Six of them: both
    // frozen cells in each of the header, a body row and the footer.
    expect(code.match(/p-0/g) ?? []).toHaveLength(6);
    expect(fieldTable).toContain("truncate");
  });

  /**
   * ⚠ THE BODY'S REP NAME CELL IS FROZEN, WHICH IT WAS NOT.
   *
   * `stickyFirstColumn` pinned the header corner and nothing beneath it, so
   * this table's name column scrolled sideways out from under its own heading
   * — worse than no freeze at all, because the heading then labels the wrong
   * data. The freeze is the shared rule's now, so what this asserts is that
   * the cells are still shaped to receive it: first in their row, and OPAQUE,
   * because a translucent background lets the columns scrolling underneath
   * show through a frozen cell.
   */
  it("freezes the body Rep Name cell, opaque, as the first cell in its row", () => {
    expect(fieldTable).toMatch(/<th scope="row" className="bg-card[^"]*p-0"/);
    // The footer's matching cell, solid rather than tinted for the same reason.
    expect(fieldTable).toMatch(/<th scope="row" className="bg-secondary[^"]*"/);
    // And the shared recipe that supplies the freeze to both of them.
    expect(read("src/app/globals.css")).toContain(
      ".table-frame[data-sticky-first-column] :is(tbody, tfoot) tr > :first-child",
    );
  });

  it("marks today in brand colour rather than tinting a sticky header cell", () => {
    // A translucent tint on a sticky cell lets the rows scrolling beneath show
    // through it — the trap ActivityGridTable documents on its own tfoot.
    expect(fieldTable).toMatch(/group\.isToday &&[\s\S]{0,80}text-primary/);
    expect(fieldTable).toContain('group.isToday && "bg-primary/5"');
  });

  it("puts the total row in a tfoot, not as the last rep on the team", () => {
    expect(fieldTable).toContain("<tfoot>");
    expect(fieldTable).toContain("model.grandTotal");
    expect(fieldTable).toContain("group.total");
    // The frozen cells in the footer are SOLID, for the sticky reason above.
    expect(fieldTable.match(/bg-secondary/g) ?? []).not.toHaveLength(0);
  });

  it("shows a working-status label in place of the times, never over a count", () => {
    expect(fieldTable).toContain("view.context");
    expect(fieldTable).toContain("colSpan={2}");
    // The decision lives in the tested pure helper, not in the JSX.
    expect(fieldTable).toContain("describeCell(");
    expect(fieldTable).not.toContain("in_office");
    expect(fieldTable).not.toContain("on_leave");
  });

  it("marks an open arrival without overwriting the last check-out", () => {
    // Both rendered, and the marker AFTER the time — so it is additive. An
    // index comparison rather than a windowed regex, because the comment
    // between them is longer than any window worth pinning.
    const time = fieldTable.indexOf("{view.lastCheckout}");
    const marker = fieldTable.indexOf("view.pendingCheckout &&");
    expect(time).toBeGreaterThan(-1);
    expect(marker).toBeGreaterThan(time);
    expect(fieldTable).toContain("pending check-out");
  });

  it("formats every time through the data layer, never with its own tz logic", () => {
    // `describeCell()` has already turned both instants into IST 12-hour
    // strings, so the table needs no formatter — and importing dates.ts is
    // what it would have to do to grow one. The named APIs are asserted too,
    // since an inline `new Intl…` needs no import at all.
    expect(fieldTable).not.toContain('from "@/lib/dates"');
    expect(fieldTable).not.toContain("Intl.DateTimeFormat");
    expect(fieldTable).not.toContain("toLocaleTimeString");
    expect(fieldTable).not.toContain("toLocaleString");
  });

  /**
   * ⚠ THE SAME BREAKOUT AS THE LEADS SCREENS WITH ONE NUMBER CHANGED, and the
   * number is the point.
   *
   * `left: 50%` resolves against the card's offset parent, which is
   * `<main>` — and a supervisor's `<main>` sits to the right of a 17rem
   * sidebar while `100vw` still measures the whole window. Capped against the
   * window, the card was centred on main's centre and sized for the screen: at
   * 1008px it began 111px under the sidebar and ran 97px past the right edge,
   * with the page scrolling sideways to match.
   */
  it("caps the breakout against the space beside the sidebar, behind md:", () => {
    expect(fieldBox).toContain("md:w-[72rem]");
    expect(fieldBox).toContain("md:max-w-[calc(100vw_-_17rem_-_4rem)]");
    expect(fieldBox).toContain("md:-translate-x-1/2");
    // 17rem is the sidebar's own width; the two move together or not at all.
    expect(read("src/components/layout/sidebar-nav.tsx")).toContain("md:w-[17rem]");
  });

  /**
   * ⚠ AND THE REP SCREENS MUST NOT FOLLOW IT. `/leads` and `/leads/print` are
   * rep-only, a rep's shell renders no sidebar at all, and subtracting 17rem
   * there would shrink their list and their printout by a column that is not
   * on the screen. Three constants in three files is deliberate: the number
   * encodes what sits beside the card, and that genuinely differs. This is the
   * test that refuses the tidy-up.
   */
  it("leaves the rep breakouts at the full window, because reps have no sidebar", () => {
    for (const path of ["src/app/(app)/leads/page.tsx", "src/app/(app)/leads/print/page.tsx"]) {
      const source = read(path);
      expect(source, path).toContain("md:max-w-[calc(100vw_-_4rem)]");
      expect(source, path).not.toContain("17rem");
    }
    // The reason, asserted rather than trusted: the sidebar is staff-only.
    expect(read("src/app/(app)/layout.tsx")).toContain('const staff = role !== "rep"');
    expect(read("src/app/(app)/layout.tsx")).toContain("<AppSidebar groups={groups} />");
  });

  it("offers a minimise/expand toggle over the table alone", () => {
    expect(fieldBox).toContain("<CollapsibleSection");
    expect(fieldBox.indexOf("<ActivityToolbar")).toBeLessThan(
      fieldBox.indexOf("<CollapsibleSection"),
    );
  });

  it("shows the four summary figures above the table", () => {
    for (const label of [
      "Total Representatives",
      "Total Meetings",
      "Avg Meetings / Rep / Day",
      "Days with Recorded Field Activity",
    ]) {
      expect(fieldBox).toContain(label);
    }
    // One decimal, as the client's own sheet has it (49 / (4 x 3) = 4.1).
    expect(fieldBox).toContain("avgPerRepPerDay.toFixed(1)");
    expect(fieldBox.indexOf("Total Representatives")).toBeLessThan(
      fieldBox.indexOf("<CollapsibleSection"),
    );
  });

  /**
   * Institute names belong to the drill-down. The detail RPC joins
   * `institutes` LEFT and can return a null name for one the caller cannot
   * read; this grid counts arrivals rather than naming them, so the question
   * cannot arise here.
   */
  it("never renders an institute name", () => {
    expect(fieldTable).not.toContain("institute_name");
    expect(fieldTable).not.toContain("instituteName");
  });
});
