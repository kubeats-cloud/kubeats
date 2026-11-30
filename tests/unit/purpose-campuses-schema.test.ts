import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

describe("0077 purpose campus schema", () => {
  const up = read("supabase/migrations/0077_purpose_campuses.sql");
  const down = read("supabase/rollbacks/0077_purpose_campuses_down.sql");

  it("keeps existing purposes global and creates the required junction keys", () => {
    expect(up).toMatch(/add column if not exists is_global boolean not null default true/i);
    expect(up).toMatch(/primary key \(purpose_id, campus_id\)/i);
    expect(up).toMatch(/references public\.purposes \(id\) on delete cascade/i);
    expect(up).toMatch(/references public\.campuses \(id\) on delete restrict/i);
    expect(up).toContain("purpose_campuses_campus_idx");
    expect(up).not.toMatch(/zero rows means all/i);
  });

  it("keeps purpose reads unchanged and gates junction access by role/campus", () => {
    expect(up).not.toMatch(/create policy purposes_select/i);
    expect(up).toMatch(/create policy purpose_campuses_select[\s\S]+public\.is_admin\(\)[\s\S]+public\.my_campus\(\)[\s\S]+public\.supervises\(r\.id\)/i);
    for (const verb of ["insert", "update", "delete"]) {
      expect(up).toMatch(new RegExp(`create policy purpose_campuses_${verb}[\\s\\S]+public\\.is_admin\\(\\)`, "i"));
    }
  });

  it("defines an invoker RPC that atomically replaces and validates the scope", () => {
    expect(up).toMatch(/create function public\.set_purpose_campuses\([\s\S]+security invoker/i);
    expect(up).toContain("Choose at least one campus, or choose All campuses.");
    expect(up).toContain("One or more selected campuses do not exist.");
    expect(up).toMatch(/delete from public\.purpose_campuses[\s\S]+insert into public\.purpose_campuses/i);
    expect(up).toContain("0077 did not apply cleanly");
  });

  it("has a matching rollback without touching historical plan rows", () => {
    expect(down).toContain("drop function if exists public.set_purpose_campuses");
    expect(down).toContain("drop table if exists public.purpose_campuses");
    expect(down).toContain("drop column if exists is_global");
    expect(down).not.toMatch(/daily_plans|follow_up_tasks/i);
  });
});

describe("purpose campus server wiring", () => {
  const actions = read("src/lib/visit-actions.ts");
  const adminActions = read("src/lib/admin-actions.ts");

  it("refuses crafted labels in self-plan, assignment, follow-up and batch plan paths", () => {
    for (const name of [
      "addToDailyPlan",
      "assignVisit",
      "startFollowUp",
      "addManyToDailyPlan",
    ]) {
      const start = actions.indexOf(`export async function ${name}`);
      expect(start).toBeGreaterThan(-1);
      const next = actions.indexOf("export async function ", start + 1);
      const body = actions.slice(start, next === -1 ? undefined : next);
      expect(body).toContain("resolveAvailablePurpose(");
      expect(body.indexOf("resolveAvailablePurpose(")).toBeLessThan(body.indexOf('.from("daily_plans").insert'));
      expect(body).toMatch(/not available for (your|that rep's) campus/i);
    }
  });

  it("uses the exact RPC argument shape for creation and edits", () => {
    const calls = adminActions.match(/\.rpc\("set_purpose_campuses", \{[\s\S]*?\n  \}\);/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call).toContain("p_purpose_id:");
      expect(call).toContain("p_is_global:");
      expect(call).toContain("p_campus_ids:");
    }
  });
});
