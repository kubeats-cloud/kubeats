import { describe, expect, it } from "vitest";
import {
  buildTargetAchievementModel,
  percentOf,
  type LeadTargetAchievementRow,
} from "@/lib/lead-targets";

/**
 * The Target-vs-Achievement shaping.
 *
 * ⚠ THE WHOLE SUITE EXISTS FOR ONE ARITHMETIC MISTAKE, which is averaging the
 * row percentages instead of re-dividing the summed counts. A rep with two
 * programmes — 1 of 1 forms and 1 of 99 — has delivered 2 of 100, which is 2%.
 * The mean of their row percentages is 51%. Both numbers are plausible, both
 * render identically, and only one is a fact about anything. At the report level
 * the same error would tell a client their team is halfway to target when it has
 * barely started. `sealTotals()` is written to make it impossible and the block
 * below is written to prove it.
 *
 * The second reason is the pair of unmatched-programme flags. This feature
 * matches a target to a lead on a free-text programme name with no catalogue on
 * either side, so a misspelled target reports zero achievement for ever and
 * looks exactly like a target nobody has delivered against yet. `leads_total` is
 * the one column that separates them, and these tests pin which combination
 * means which.
 *
 * Pure in, pure out — no database anywhere near it, which is what
 * `leads-report.test.ts` does for the sibling report and for the same reason.
 */

const row = (
  over: Partial<LeadTargetAchievementRow> = {},
): LeadTargetAchievementRow => ({
  rep_id: "rep-1",
  rep_name: "Asha Rao",
  campus_id: "campus-1",
  program: "B.Tech",
  form_target: 0,
  admission_target: 0,
  form_achieved: 0,
  admission_achieved: 0,
  leads_total: 0,
  ...over,
});

/* ------------------------------------------------------------------ */
/* Percentages                                                         */
/* ------------------------------------------------------------------ */

describe("percentOf", () => {
  /* The two the spec names, so the rounding rule is pinned to an example
     somebody wrote down rather than to whatever Math.round happens to do. */
  it("rounds 10 of 15 to 67% and 2 of 7 to 29%", () => {
    expect(percentOf(10, 15)).toBe(67);
    expect(percentOf(2, 7)).toBe(29);
  });

  /*
   * ⚠ NULL, NOT ZERO, AND THE SCREEN RENDERS IT AS A DASH. A target of zero
   * means nobody committed to this programme; dividing by it is undefined, and
   * printing 0% would say "this rep delivered none of what they promised" about
   * a promise nobody made. The other way this goes wrong is Infinity or NaN
   * reaching a `toLocaleString()`, which prints "∞" or "NaN" on a client's PDF.
   */
  it("is null when there is no target to measure against", () => {
    expect(percentOf(0, 0)).toBeNull();
    expect(percentOf(5, 0)).toBeNull();
    expect(percentOf(5, -1)).toBeNull();
  });

  it("never returns Infinity or NaN", () => {
    for (const [achieved, target] of [
      [1, 0],
      [0, 0],
      [Number.NaN, 5],
      [5, Number.NaN],
    ]) {
      const result = percentOf(achieved, target);
      expect(result === null || Number.isFinite(result)).toBe(true);
    }
  });

  /*
   * ⚠ OVER 100 PASSES THROUGH UNCHANGED. A rep who beat their target is the
   * single most interesting row in the report, and clamping to 100 would delete
   * exactly that information. The UI may colour it; it must not cap it.
   */
  it("lets a figure over 100% through", () => {
    expect(percentOf(30, 15)).toBe(200);
    expect(percentOf(16, 15)).toBe(107);
  });

  it("is 0% for a real target nothing was delivered against", () => {
    // Distinct from null above: there IS a commitment here, and zero is the
    // true answer about it.
    expect(percentOf(0, 15)).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Grouping and totals                                                 */
/* ------------------------------------------------------------------ */

describe("buildTargetAchievementModel", () => {
  it("returns an empty model for no rows", () => {
    const model = buildTargetAchievementModel([]);
    expect(model.reps).toEqual([]);
    expect(model.formTarget).toBe(0);
    expect(model.formAchieved).toBe(0);
    // No target anywhere means no percentage, not 0%.
    expect(model.formPct).toBeNull();
    expect(model.admissionPct).toBeNull();
  });

  it("groups flat rows into one block per rep", () => {
    const model = buildTargetAchievementModel([
      row({ rep_id: "a", rep_name: "Asha", program: "B.Tech" }),
      row({ rep_id: "a", rep_name: "Asha", program: "BBA" }),
      row({ rep_id: "b", rep_name: "Binod", program: "B.Tech" }),
    ]);

    expect(model.reps.map((rep) => rep.repId)).toEqual(["a", "b"]);
    expect(model.reps[0].programs.map((p) => p.program)).toEqual([
      "B.Tech",
      "BBA",
    ]);
    expect(model.reps[1].programs).toHaveLength(1);
  });

  /*
   * ⚠ IN ARRIVAL ORDER, NOT RE-SORTED. The RPC already orders by rep name then
   * programme; re-sorting here would mean the screen and the RPC each holding
   * an opinion about order, so the day somebody changes one the other silently
   * disagrees and nobody can tell which is right.
   */
  it("preserves the RPC's order rather than imposing its own", () => {
    const model = buildTargetAchievementModel([
      row({ rep_id: "z", rep_name: "Zoya", program: "MBA" }),
      row({ rep_id: "a", rep_name: "Asha", program: "BBA" }),
      row({ rep_id: "a", rep_name: "Asha", program: "B.Tech" }),
    ]);
    expect(model.reps.map((rep) => rep.repName)).toEqual(["Zoya", "Asha"]);
    expect(model.reps[1].programs.map((p) => p.program)).toEqual([
      "BBA",
      "B.Tech",
    ]);
  });

  it("labels a nameless profile the way the team list does", () => {
    const model = buildTargetAchievementModel([
      row({ rep_name: null }),
      row({ rep_id: "blank", rep_name: "   " }),
    ]);
    expect(model.reps[0].repName).toBe("Unnamed member");
    expect(model.reps[1].repName).toBe("Unnamed member");
  });

  it("carries the campus through, for the filter and the heading", () => {
    const model = buildTargetAchievementModel([
      row({ campus_id: "campus-7" }),
    ]);
    expect(model.reps[0].campusId).toBe("campus-7");
  });

  it("computes a percentage on every programme row", () => {
    const model = buildTargetAchievementModel([
      row({
        form_target: 15,
        form_achieved: 10,
        admission_target: 7,
        admission_achieved: 2,
        leads_total: 40,
      }),
    ]);

    expect(model.reps[0].programs[0]).toMatchObject({
      program: "B.Tech",
      formTarget: 15,
      formAchieved: 10,
      formPct: 67,
      admissionTarget: 7,
      admissionAchieved: 2,
      admissionPct: 29,
      leadsTotal: 40,
    });
  });

  it("sums a rep's programmes into their own line", () => {
    const model = buildTargetAchievementModel([
      row({
        program: "B.Tech",
        form_target: 10,
        form_achieved: 4,
        admission_target: 5,
        admission_achieved: 1,
        leads_total: 20,
      }),
      row({
        program: "BBA",
        form_target: 30,
        form_achieved: 11,
        admission_target: 5,
        admission_achieved: 4,
        leads_total: 35,
      }),
    ]);

    const rep = model.reps[0];
    expect(rep.formTarget).toBe(40);
    expect(rep.formAchieved).toBe(15);
    expect(rep.admissionTarget).toBe(10);
    expect(rep.admissionAchieved).toBe(5);
    expect(rep.leadsTotal).toBe(55);
    // 15/40 = 37.5 -> 38, and 5/10 = 50.
    expect(rep.formPct).toBe(38);
    expect(rep.admissionPct).toBe(50);
  });

  it("sums every rep into the overall total", () => {
    const model = buildTargetAchievementModel([
      row({ rep_id: "a", form_target: 10, form_achieved: 5, leads_total: 9 }),
      row({ rep_id: "b", form_target: 10, form_achieved: 3, leads_total: 7 }),
    ]);

    expect(model.formTarget).toBe(20);
    expect(model.formAchieved).toBe(8);
    expect(model.leadsTotal).toBe(16);
    expect(model.formPct).toBe(40);
  });
});

/* ------------------------------------------------------------------ */
/* The averaging trap                                                  */
/* ------------------------------------------------------------------ */

describe("a percentage is re-divided from the totals, never averaged", () => {
  /*
   * ⚠ THE WORKED EXAMPLE FROM THE MODULE HEADER, and the reason this suite
   * exists. 1 of 1 and 1 of 99 is 2 of 100 — 2%. The mean of the two row
   * percentages (100% and 1%) is 50.5%, which weights a one-form programme
   * equally with a ninety-nine-form one and is a fact about nothing.
   */
  it("gives 2% for 1-of-1 plus 1-of-99, not the 51% an average would", () => {
    const model = buildTargetAchievementModel([
      row({ program: "Tiny", form_target: 1, form_achieved: 1 }),
      row({ program: "Huge", form_target: 99, form_achieved: 1 }),
    ]);

    expect(model.reps[0].programs[0].formPct).toBe(100);
    expect(model.reps[0].programs[1].formPct).toBe(1);

    expect(model.reps[0].formPct).toBe(2);
    expect(model.formPct).toBe(2);
    // The average, stated so the assertion above cannot pass by coincidence.
    expect(model.formPct).not.toBe(51);
    expect(model.formPct).not.toBe(50);
  });

  it("does the same across reps, not only within one", () => {
    const model = buildTargetAchievementModel([
      row({ rep_id: "a", form_target: 1, form_achieved: 1 }),
      row({ rep_id: "b", form_target: 99, form_achieved: 1 }),
    ]);
    expect(model.reps[0].formPct).toBe(100);
    expect(model.reps[1].formPct).toBe(1);
    expect(model.formPct).toBe(2);
  });

  /*
   * A rep whose only targeted programme is unmeasurable contributes no
   * denominator, so a total that would otherwise be dragged towards null stays
   * meaningful: the one rep with a target still decides the percentage.
   */
  it("ignores a rep with no target when dividing the overall figure", () => {
    const model = buildTargetAchievementModel([
      row({ rep_id: "a", form_target: 10, form_achieved: 5 }),
      row({ rep_id: "b", form_target: 0, form_achieved: 0, leads_total: 3 }),
    ]);
    expect(model.reps[1].formPct).toBeNull();
    expect(model.formPct).toBe(50);
  });

  it("keeps an over-achievement over 100 at every level", () => {
    const model = buildTargetAchievementModel([
      row({ program: "B.Tech", form_target: 10, form_achieved: 25 }),
    ]);
    expect(model.reps[0].programs[0].formPct).toBe(250);
    expect(model.reps[0].formPct).toBe(250);
    expect(model.formPct).toBe(250);
  });

  it("renders a dash-worthy null at every level when no target exists", () => {
    const model = buildTargetAchievementModel([
      row({ form_target: 0, admission_target: 0, leads_total: 12, form_achieved: 4 }),
    ]);
    expect(model.reps[0].programs[0].formPct).toBeNull();
    expect(model.reps[0].formPct).toBeNull();
    expect(model.formPct).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* The unmatched-programme signals                                     */
/* ------------------------------------------------------------------ */

describe("the two unmatched-programme flags", () => {
  /*
   * ⚠ THIS IS THE MISSPELLING SIGNAL AND IT IS THE ONLY ONE THIS FEATURE HAS.
   * `lead_program_targets.program` is matched to `leads.programs` — both free
   * text, neither with a catalogue — by lower(btrim(...)) equality. A target
   * typed "B.Tech." against an export saying "B.Tech" matches nothing and
   * reports zero for ever, with nothing wrong on the face of it.
   * `leadsTotal === 0` beside a real target is what makes that visible.
   */
  it("flags a target with no leads at all under that programme", () => {
    const model = buildTargetAchievementModel([
      row({ form_target: 20, admission_target: 5, leads_total: 0 }),
    ]);
    expect(model.reps[0].programs[0]).toMatchObject({
      targetWithoutLeads: true,
      leadsWithoutTarget: false,
    });
  });

  /*
   * ⚠ AND THIS IS THE CASE `leads_total` EXISTS TO SEPARATE IT FROM. Fifty
   * leads of which none has reached form_initiated = Yes produces exactly the
   * same zeroes as the row above. One is a pipeline that has not converted —
   * normal, nothing to act on. The other is a broken target. Without the lead
   * count the report could not tell them apart, which is why the RPC returns a
   * ninth column.
   */
  it("does NOT flag a targeted programme that simply has not converted", () => {
    const model = buildTargetAchievementModel([
      row({
        form_target: 20,
        admission_target: 5,
        form_achieved: 0,
        admission_achieved: 0,
        leads_total: 50,
      }),
    ]);
    expect(model.reps[0].programs[0]).toMatchObject({
      targetWithoutLeads: false,
      leadsWithoutTarget: false,
    });
  });

  it("flags leads arriving under a programme nobody set a target for", () => {
    const model = buildTargetAchievementModel([
      row({
        form_target: 0,
        admission_target: 0,
        form_achieved: 3,
        leads_total: 12,
      }),
    ]);
    expect(model.reps[0].programs[0]).toMatchObject({
      targetWithoutLeads: false,
      leadsWithoutTarget: true,
    });
  });

  /* Both flags read the TARGET PAIR together: a programme with a form target
     and no admission target is still a targeted programme. */
  it("counts a half-set target as a target", () => {
    const withFormOnly = buildTargetAchievementModel([
      row({ form_target: 5, admission_target: 0, leads_total: 0 }),
    ]);
    expect(withFormOnly.reps[0].programs[0].targetWithoutLeads).toBe(true);

    const withAdmissionOnly = buildTargetAchievementModel([
      row({ form_target: 0, admission_target: 5, leads_total: 9 }),
    ]);
    expect(withAdmissionOnly.reps[0].programs[0].leadsWithoutTarget).toBe(false);
  });

  it("flags neither on an ordinary row", () => {
    const model = buildTargetAchievementModel([
      row({ form_target: 10, form_achieved: 6, leads_total: 25 }),
    ]);
    expect(model.reps[0].programs[0]).toMatchObject({
      targetWithoutLeads: false,
      leadsWithoutTarget: false,
    });
  });

  /*
   * The two are mutually exclusive by construction — one needs leadsTotal === 0
   * and the other needs it above zero — and that is worth pinning, because a
   * UI that rendered both badges on one row would be showing a contradiction.
   */
  it("never raises both on the same row", () => {
    const rows = [
      row({ form_target: 1, leads_total: 0 }),
      row({ form_target: 0, leads_total: 1 }),
      row({ form_target: 0, leads_total: 0 }),
      row({ form_target: 1, leads_total: 1 }),
    ];
    for (const entry of buildTargetAchievementModel(rows)[
      "reps"
    ][0].programs) {
      expect(entry.targetWithoutLeads && entry.leadsWithoutTarget).toBe(false);
    }
  });
});

/* ------------------------------------------------------------------ */
/* The union of target-programmes and lead-programmes                  */
/* ------------------------------------------------------------------ */

describe("the union of programmes the RPC returns", () => {
  /*
   * The RPC's rows are the UNION of (rep, programme) keys from the targets side
   * and the achievement side, so all three kinds arrive here as ordinary rows
   * with the missing side coalesced to zero. This asserts the shaping carries
   * all three rather than dropping one — which is what an inner join on either
   * side would have done, and what would have hidden exactly the two rows worth
   * looking at.
   */
  it("shapes a targeted-only, a leads-only and an ordinary programme alike", () => {
    const model = buildTargetAchievementModel([
      row({ program: "Targeted only", form_target: 10, leads_total: 0 }),
      row({ program: "Leads only", form_achieved: 2, leads_total: 9 }),
      row({
        program: "Both",
        form_target: 10,
        form_achieved: 5,
        leads_total: 30,
      }),
    ]);

    const rep = model.reps[0];
    expect(rep.programs.map((p) => p.program)).toEqual([
      "Targeted only",
      "Leads only",
      "Both",
    ]);
    expect(rep.programs.map((p) => p.targetWithoutLeads)).toEqual([
      true,
      false,
      false,
    ]);
    expect(rep.programs.map((p) => p.leadsWithoutTarget)).toEqual([
      false,
      true,
      false,
    ]);

    // The untargeted programme's achievement still counts towards the rep's
    // total, which is the honest sum: they did that work.
    expect(rep.formAchieved).toBe(7);
    // ...but contributes no denominator, so the percentage is 7 of 20.
    expect(rep.formTarget).toBe(20);
    expect(rep.formPct).toBe(35);
  });
});
