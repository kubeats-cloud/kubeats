import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 0086's shape layer, read off the SQL and the server wiring rather than off a
 * database — the same division `purpose-campuses-schema.test.ts` draws for
 * 0077, which this file deliberately mirrors. That a rep at one campus really
 * sees a status scoped to two campuses needs authenticated sessions and lives
 * in tests/integration/status-campuses.test.ts.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

describe("0086 status campus schema", () => {
  const up = read("supabase/migrations/0086_status_campuses.sql");
  const down = read("supabase/rollbacks/0086_status_campuses_down.sql");

  it("adds is_global and keeps every existing status global by default", () => {
    expect(up).toMatch(/add column if not exists is_global boolean not null default true/i);
  });

  it("keys the junction on the status NAME, because the table has no id", () => {
    expect(up).toMatch(/primary key \(status, campus_id\)/i);
    expect(up).toMatch(
      /references public\.institute_statuses \(status\)\s+on update cascade on delete cascade/i,
    );
    expect(up).toMatch(/references public\.campuses \(id\) on delete restrict/i);
    expect(up).toContain("status_campuses_campus_idx");
    // TEXT, not a uuid `status_id` — institute_statuses has no id column for
    // one to point at.
    expect(up).toMatch(
      /create table public\.status_campuses \(\s*status\s+text not null/i,
    );
    expect(up).not.toMatch(/^\s*status_id\s/im);
  });

  it("gates junction access by role and campus, exactly as 0077 does", () => {
    expect(up).toMatch(
      /create policy status_campuses_select[\s\S]+public\.is_admin\(\)[\s\S]+public\.my_campus\(\)[\s\S]+public\.supervises\(r\.id\)/i,
    );
    for (const verb of ["insert", "update", "delete"]) {
      expect(up).toMatch(
        new RegExp(`create policy status_campuses_${verb}[\\s\\S]+public\\.is_admin\\(\\)`, "i"),
      );
    }
  });

  it("defines an invoker RPC that atomically replaces and validates the scope", () => {
    expect(up).toMatch(
      /create function public\.set_status_campuses\([\s\S]+security invoker/i,
    );
    expect(up).toMatch(/set search_path = ''/);
    expect(up).toContain("Choose at least one campus, or choose All campuses.");
    expect(up).toContain("One or more selected campuses do not exist.");
    expect(up).toMatch(
      /delete from public\.status_campuses[\s\S]+insert into public\.status_campuses/i,
    );
  });

  it("leaves no unqualified DELETE or UPDATE for safeupdate to refuse", () => {
    for (const statement of up.match(/^\s*(delete from|update)\s+public\.[\w.]+/gim) ?? []) {
      const start = up.indexOf(statement);
      const body = up.slice(start, up.indexOf(";", start));
      expect(body, statement).toMatch(/\swhere\s/i);
    }
  });

  it("moves 0065's single campus into the junction and proves it did", () => {
    expect(up).toMatch(
      /insert into public\.status_campuses \(status, campus_id\)[\s\S]+where s\.campus_id is not null/i,
    );
    expect(up).toMatch(/set campus_id = null\s+where campus_id is not null/i);
    expect(up).toContain("0086 backfill did not preserve the scope");
  });

  it("rewrites BOTH policies that read a status's campus", () => {
    expect(up).toMatch(
      /create policy institute_statuses_select[\s\S]+is_global[\s\S]+status_campuses/i,
    );
    // 0067 copied 0065's predicate inline; leaving it behind would show a
    // multi-campus status and hide its dynamic fields.
    expect(up).toMatch(
      /create policy status_fields_select[\s\S]+s\.is_global[\s\S]+status_campuses/i,
    );
  });

  it("proves itself with array_append and a terminal NOTICE, never `||`", () => {
    expect(up).toContain("problems := array_append(");
    expect(up).not.toMatch(/problems := problems \|\|/);
    expect(up).toContain("0086 did not apply cleanly");
    expect(up).toMatch(/raise notice '0086 applied cleanly/);
    // 0035's false alarm: proconfig holds the FLATTENED guc value, so
    // containment against 'search_path=' is false on a function that pins it.
    expect(up).toMatch(/cfg\.setting like 'search_path=%'/);
    expect(up).not.toMatch(/proconfig @> array\['search_path='\]/);
  });

  it("has a rollback that restores both policies BEFORE dropping the table", () => {
    expect(down).toContain("drop function if exists public.set_status_campuses");
    expect(down).toContain("drop table if exists public.status_campuses");
    expect(down).toContain("drop column if exists is_global");
    // Postgres records the two rewritten policies as depending on the
    // junction, so dropping it first fails outright.
    expect(down.indexOf("create policy institute_statuses_select")).toBeLessThan(
      down.indexOf("drop table if exists public.status_campuses"),
    );
    expect(down.indexOf("create policy status_fields_select")).toBeLessThan(
      down.indexOf("drop table if exists public.status_campuses"),
    );
    // A status spread across several campuses goes global rather than being
    // pinned to an arbitrary one, and says so.
    expect(down).toMatch(/offered at more than one campus and are now GLOBAL again/);
    expect(down).toContain("0086 down did not apply cleanly");
  });
});

describe("status campus server wiring", () => {
  const adminActions = read("src/lib/admin-actions.ts");
  const admin = read("src/lib/admin.ts");
  const panel = read("src/components/settings/statuses-panel.tsx");
  const validation = read("src/lib/validation/admin.ts");

  it("uses the exact RPC argument shape wherever the scope is written", () => {
    const calls = adminActions.match(/\.rpc\("set_status_campuses", \{[\s\S]*?\n  {0,4}\}\);/g) ?? [];
    // Creation (non-global only) and the row editor.
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call).toContain("p_status:");
      expect(call).toContain("p_is_global:");
      expect(call).toContain("p_campus_ids:");
    }
  });

  it("removed setStatusCampus — it would write a column no policy reads", () => {
    expect(adminActions).not.toMatch(/export async function setStatusCampus\(/);
    expect(panel).not.toMatch(/\bsetStatusCampus\b/);
    // The CALL vocabulary still means one campus and keeps its own action.
    expect(adminActions).toMatch(/export async function setCallStatusCampus\(/);
  });

  it("reads the scope from is_global and the junction, not from campus_id", () => {
    const start = admin.indexOf("export async function listStatusRows");
    const body = admin.slice(start, admin.indexOf("\n}", start));
    expect(body).toContain("is_global, status_campuses(campus_id)");
    expect(body).not.toMatch(/campus_id: row\.campus_id/);
  });

  it("creates a non-global status with no campuses rather than a global one", () => {
    const start = adminActions.indexOf("export async function addStatus");
    const body = adminActions.slice(start, adminActions.indexOf("\n}", start));
    // is_global travels with the INSERT. The opposite order would make a
    // failed scope call leave one campus's status in every campus's picker,
    // and 0027 grants no DELETE to undo it with.
    expect(body).toContain("is_global: scope.data.is_global");
    expect(body).not.toMatch(/\.delete\(\)/);
    expect(body.indexOf("is_global: scope.data.is_global")).toBeLessThan(
      body.indexOf('.rpc("set_status_campuses"'),
    );
  });

  it("aliases the scope schema rather than keeping a second copy of the rule", () => {
    expect(validation).toMatch(/export const statusCampusesSchema = purposeCampusSchema;/);
  });

  it("gives the visit panel the multi-select and leaves the call panel alone", () => {
    expect(panel).toContain("CampusMultiSelect");
    expect(panel).toMatch(/\{!isCall && \(\s*<StatusCampusEditor/);
    expect(panel).toMatch(/isCall \? \(/);
  });
});
