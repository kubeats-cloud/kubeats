import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  bySortOrderThenName,
  hasActiveAdmissionStatus,
  LEAD_STATUS_CATEGORIES,
  LEAD_STATUS_TONES,
  LEAD_TONE_DEFAULT,
  leadCampusScopeSchema,
  leadNameLooksValid,
  leadStatusSchema,
  leadSubStatusSchema,
  programSchema,
  subStatusesOf,
  type LeadStatusAdminRow,
  type LeadSubStatusAdminRow,
} from "@/lib/student-lead-config";

/**
 * 0087's shape layer, read off the SQL and the server wiring rather than off a
 * database — the same division `status-campuses-schema.test.ts` draws for 0086
 * and `purpose-campuses-schema.test.ts` for 0077, both of which this file
 * deliberately mirrors. That a rep at one campus really sees a status scoped to
 * two campuses, and that a retired one disappears, needs authenticated sessions
 * and lives in tests/integration/student-lead-config.test.ts.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

describe("0087 student lead config schema", () => {
  const up = read("supabase/migrations/0087_student_lead_config.sql");
  const down = read("supabase/rollbacks/0087_student_lead_config_down.sql");

  it("creates all five tables apply-once, without `if not exists`", () => {
    for (const table of [
      "programs",
      "program_campuses",
      "lead_statuses",
      "lead_status_campuses",
      "lead_sub_statuses",
    ]) {
      expect(up, table).toMatch(new RegExp(`create table public\\.${table} \\(`, "i"));
      // Apply-once is the property: a second run must fail loudly rather than
      // re-seed the vocabulary. 0086 section 2 takes the same stance.
      expect(up, table).not.toMatch(
        new RegExp(`create table if not exists public\\.${table}`, "i"),
      );
    }
  });

  /**
   * ⚠ THE ONE PLACE institute_statuses IS DELIBERATELY NOT COPIED. That table's
   * `status text primary key` is what forced `status_campuses` to key on text
   * (0086's difference 1), and a child level needs a parent key that does not
   * move — so all three catalogues get a uuid id and the NAME is merely unique.
   */
  it("keys every catalogue on a uuid id, not on the name", () => {
    for (const table of ["programs", "lead_statuses", "lead_sub_statuses"]) {
      const start = up.indexOf(`create table public.${table} (`);
      const body = up.slice(start, up.indexOf(");", start));
      expect(body, table).toMatch(/id\s+uuid primary key default gen_random_uuid\(\)/);
      expect(body, table).not.toMatch(/name\s+text primary key/);
    }
    // And the junction therefore keys on the uuid, not on a text name.
    expect(up).toMatch(/primary key \(status_id, campus_id\)/i);
    expect(up).toMatch(/primary key \(program_id, campus_id\)/i);
    expect(up).toMatch(
      /lead_status_campuses_status_fk[\s\S]{0,120}references public\.lead_statuses \(id\) on delete cascade/i,
    );
  });

  it("makes a name unique case- and padding-insensitively, which 0084 could not", () => {
    expect(up).toMatch(
      /create unique index programs_name_unique\s+on public\.programs \(lower\(btrim\(name\)\)\)/i,
    );
    expect(up).toMatch(
      /create unique index lead_statuses_name_unique\s+on public\.lead_statuses \(lower\(btrim\(name\)\)\)/i,
    );
    // Per parent, so two statuses may each have a "Requested Callback".
    expect(up).toMatch(
      /create unique index lead_sub_statuses_name_unique\s+on public\.lead_sub_statuses \(status_id, lower\(btrim\(name\)\)\)/i,
    );
  });

  /**
   * AT MOST ONE, NOT EXACTLY ONE. A unique index has nothing to say about an
   * empty set, which is why the panel also warns — the migration header says so
   * rather than overclaiming, and this asserts both halves of that.
   */
  it("allows at most one admission-confirmed status, and leaves interest open", () => {
    expect(up).toMatch(
      /create unique index lead_statuses_one_admission_confirmed\s+on public\.lead_statuses \(\(is_admission_confirmed\)\)\s+where is_admission_confirmed/i,
    );
    // No equivalent index on is_interested: several statuses may count.
    expect(up).not.toMatch(/unique index[\s\S]{0,80}where is_interested/i);
    expect(up).toContain("DELIBERATELY unconstrained");
  });

  it("keeps the open/closed category a CHECK, as institute_statuses has since 0010", () => {
    expect(up).toMatch(
      /constraint lead_statuses_category_valid check \(category in \('open', 'closed'\)\)/i,
    );
    expect(up).toMatch(
      /constraint lead_statuses_tone_valid\s+check \(tone in \('success', 'warning', 'danger', 'neutral'\)\)/i,
    );
  });

  it("gates every catalogue read by role, scope AND is_active", () => {
    for (const [table, junction] of [
      ["programs", "program_campuses"],
      ["lead_statuses", "lead_status_campuses"],
    ] as const) {
      const start = up.indexOf(`create policy ${table}_select`);
      const body = up.slice(start, up.indexOf(";", start));
      expect(body, table).toContain("public.is_admin()");
      expect(body, table).toContain("is_active");
      expect(body, table).toContain("is_global");
      expect(body, table).toContain(junction);
      expect(body, table).toContain("public.my_campus()");
      expect(body, table).toContain("public.supervises(r.id)");
    }
  });

  /**
   * ⚠ THE SINGLE EASIEST LINE IN 0087 TO GET SUBTLY WRONG, so it is pinned.
   *
   * The supervises clause asks "is there a member I supervise at THIS campus" —
   * `r.campus_id = <junction>.campus_id and supervises(r.id)`, which is 0086
   * section 5 verbatim. Written as `r.id = auth.uid() and supervises(r.id)` it
   * would collapse into the `my_campus()` clause beside it and do nothing at
   * all, because supervises() returns true for the caller's own id by its first
   * branch (0041) — so a team lead would silently see nothing outside their own
   * campus and no error would ever be raised.
   */
  it("asks about a SUPERVISED rep's campus, never about the caller's own", () => {
    for (const policy of [
      "programs_select",
      "lead_statuses_select",
      "program_campuses_select",
      "lead_status_campuses_select",
    ]) {
      const start = up.indexOf(`create policy ${policy}`);
      const body = up.slice(start, up.indexOf(";", start));
      expect(body, policy).toMatch(/r\.campus_id = \w+\.campus_id/);
      expect(body, policy).not.toMatch(/r\.id = \(?select auth\.uid\(\)\)?/);
    }
  });

  /**
   * 0087's difference 4: a sub-status inherits its parent's audience or it means
   * nothing, so it has no campus of its own — a deliberate departure from
   * status_fields_select, which copies its parent's four clauses inline.
   */
  it("scopes a sub-status through its parent rather than giving it a campus", () => {
    const start = up.indexOf("create table public.lead_sub_statuses (");
    const body = up.slice(start, up.indexOf(");", start));
    expect(body).not.toContain("campus");

    expect(up).toMatch(
      /create policy lead_sub_statuses_select[\s\S]{0,140}using \(public\.is_admin\(\) or is_active\)/i,
    );
    expect(up).not.toMatch(/lead_sub_status_campuses/);
  });

  /**
   * RETIRE-ONLY, which is the invariant a later migration is most likely to
   * undo by habit. 0027's exact grant shape.
   */
  it("grants no DELETE on any catalogue and writes no delete policy for one", () => {
    for (const table of ["programs", "lead_statuses", "lead_sub_statuses"]) {
      expect(up, table).toMatch(
        new RegExp(`grant select, insert, update on public\\.${table} to authenticated;`),
      );
      expect(up, table).not.toMatch(
        new RegExp(`grant[^;]*delete[^;]*on public\\.${table}`, "i"),
      );
      expect(up, table).not.toMatch(
        new RegExp(`create policy ${table}_delete`, "i"),
      );
    }
  });

  /**
   * ⚠ AND THE JUNCTIONS MUST KEEP THEIRS. The scope RPCs are SECURITY INVOKER,
   * so they run with the CALLER's privileges — a junction granted SELECT alone
   * would make every scope save fail with "permission denied" for an admin who
   * is otherwise perfectly entitled. 0086 gives status_campuses all four for
   * exactly this reason.
   */
  it("keeps all four grants on the junctions, which an INVOKER RPC writes", () => {
    for (const junction of ["program_campuses", "lead_status_campuses"]) {
      expect(up, junction).toMatch(
        new RegExp(
          `grant select, insert, update, delete on public\\.${junction} to authenticated;`,
        ),
      );
      for (const verb of ["insert", "update", "delete"]) {
        expect(up, `${junction}_${verb}`).toMatch(
          new RegExp(
            `create policy ${junction}_${verb}[\\s\\S]{0,160}public\\.is_admin\\(\\)`,
            "i",
          ),
        );
      }
    }
  });

  it("revokes everything from anon and from public on all five tables", () => {
    for (const table of [
      "programs",
      "program_campuses",
      "lead_statuses",
      "lead_status_campuses",
      "lead_sub_statuses",
    ]) {
      expect(up, table).toMatch(new RegExp(`revoke all on public\\.${table} from public;`));
      expect(up, table).toMatch(new RegExp(`revoke all on public\\.${table} from anon;`));
      expect(up, table).toMatch(
        new RegExp(`revoke all on public\\.${table} from authenticated;`),
      );
      expect(up, table).toMatch(
        new RegExp(`alter table public\\.${table} enable row level security;`),
      );
    }
  });

  it("defines two invoker RPCs that atomically replace and validate a scope", () => {
    for (const [fn, param, junction] of [
      ["set_program_campuses", "p_program_id", "program_campuses"],
      ["set_lead_status_campuses", "p_status_id", "lead_status_campuses"],
    ] as const) {
      const start = up.indexOf(`create function public.${fn}(`);
      const body = up.slice(start, up.indexOf("\n$$;", start));
      expect(body, fn).toContain(`${param} uuid`);
      expect(body, fn).toContain("security invoker");
      expect(body, fn).toContain("set search_path = ''");
      expect(body, fn).toContain("insufficient_privilege");
      // `for update` on the parent, which both serialises two admins and turns
      // an unknown id into a sentence rather than a silent no-op.
      expect(body, fn).toMatch(/for update;\s+if not found then/);
      expect(body, fn).toContain("Choose at least one campus, or choose All campuses.");
      expect(body, fn).toContain("One or more selected campuses do not exist.");
      expect(body, fn).toMatch(
        new RegExp(
          `delete from public\\.${junction}[\\s\\S]+insert into public\\.${junction}`,
          "i",
        ),
      );
      expect(up, fn).toMatch(
        new RegExp(`grant execute on function public\\.${fn}\\(uuid, boolean, uuid\\[\\]\\)`),
      );
      expect(up, fn).toMatch(
        new RegExp(`revoke all on function public\\.${fn}\\(uuid, boolean, uuid\\[\\]\\) from anon;`),
      );
    }
  });

  it("leaves no unqualified DELETE or UPDATE for safeupdate to refuse", () => {
    for (const file of [up, down]) {
      for (const statement of file.match(/^\s*(delete from|update)\s+public\.[\w.]+/gim) ?? []) {
        const start = file.indexOf(statement);
        const body = file.slice(start, file.indexOf(";", start));
        expect(body, statement).toMatch(/\swhere\s/i);
      }
    }
  });

  /**
   * STARTER ROWS, NOT A FIXED VOCABULARY — and `programs` empty, because the
   * client supplied no list and a guessed programme in a picker gets chosen.
   */
  it("seeds the spec's statuses and sub-statuses, and no programmes", () => {
    for (const name of [
      "New Lead",
      "Interested",
      "Contacted",
      "Counselling Pending",
      "Application Pending",
      "Admission in Process",
      "Admission Confirmed",
      "Not Interested",
      "Admission Taken Elsewhere",
      "Invalid Lead",
    ]) {
      expect(up, name).toContain(`'${name}'`);
    }
    for (const name of [
      "Fees Discussion Pending",
      "Parents Counselling Pending",
      "Call Not Answered",
      "Requested Callback",
      "Financial Issue",
      "Selected Another University",
    ]) {
      expect(up, name).toContain(`'${name}'`);
    }
    expect(up).not.toMatch(/insert into public\.programs/i);
    expect(up).toContain("expected public.programs to be seeded EMPTY");
    expect(up).toContain("STARTER ROWS, NOT A FIXED VOCABULARY");
  });

  it("proves itself with array_append and a terminal NOTICE, never `||`", () => {
    expect(up).toContain("problems := array_append(");
    expect(up).not.toMatch(/problems := problems \|\|/);
    expect(up).toContain("0087 did not apply cleanly");
    expect(up).toMatch(/raise notice '0087 applied cleanly/);
    // 0035's false alarm: proconfig holds the FLATTENED guc value, so
    // containment against 'search_path=' is false on a function that pins it.
    expect(up).toMatch(/cfg\.setting like 'search_path=%'/);
    expect(up).not.toMatch(/proconfig @> array\['search_path='\]/);
  });

  it("asserts the retire-only grant and the seed's own invariants", () => {
    expect(up).toContain("retiring with is_active is supposed to be the only removal path");
    expect(up).toContain("expected exactly 1 status flagged is_admission_confirmed");
    expect(up).toContain("no status is flagged is_interested");
    expect(up).toContain("lead_statuses_one_admission_confirmed is missing, not unique, or not partial");
  });

  /**
   * ⚠ THE DEPENDENCY CYCLE, WHICH IS INTERNAL AND REAL. `programs_select`
   * references `program_campuses` inside the policy expression, so the junction
   * cannot be dropped while the policy stands — and the junction holds a foreign
   * key to `programs`, so the parent cannot be dropped first either. Neither
   * order works with plain drops. The two policies are therefore dropped
   * explicitly, BEFORE the tables, and CASCADE is deliberately not used.
   */
  it("has a rollback that drops both cross-table policies BEFORE the junctions", () => {
    expect(down).toContain("drop function if exists public.set_program_campuses");
    expect(down).toContain("drop function if exists public.set_lead_status_campuses");
    expect(down).toContain("drop policy if exists programs_select on public.programs");
    expect(down).toContain(
      "drop policy if exists lead_statuses_select on public.lead_statuses",
    );

    for (const policy of ["programs_select", "lead_statuses_select"]) {
      expect(down.indexOf(`drop policy if exists ${policy}`), policy).toBeLessThan(
        down.indexOf("drop table if exists public.program_campuses"),
      );
    }

    // Junctions before parents, and the child level before its own parent.
    expect(down.indexOf("drop table if exists public.program_campuses")).toBeLessThan(
      down.indexOf("drop table if exists public.programs"),
    );
    expect(down.indexOf("drop table if exists public.lead_sub_statuses")).toBeLessThan(
      down.indexOf("drop table if exists public.lead_statuses"),
    );

    /*
     * CASCADE would have silently taken whatever else was attached — which, on
     * a database that has had Pass 2 applied, is every lead's status.
     *
     * ⚠ MATCHED PER STATEMENT, NOT OVER THE WHOLE FILE. The header EXPLAINS
     * that CASCADE is not used, so a file-wide /drop table[^;]*cascade/ matches
     * that prose and fails on a rollback that is correct. Anchored to a line
     * that actually begins a statement instead.
     */
    for (const statement of down.match(/^drop table .*$/gim) ?? []) {
      expect(statement).not.toMatch(/cascade/i);
    }
    expect(down.match(/^drop table .*$/gim) ?? []).toHaveLength(5);
    expect(down).toContain("0087 down did not apply cleanly");
    // And it checks it did not take a neighbour's vocabulary with it.
    expect(down).toContain("public.status_campuses is gone");
    expect(down).toContain("institute_statuses_select is gone");
  });
});

describe("student lead config server wiring", () => {
  const actions = read("src/lib/student-lead-admin-actions.ts");
  const config = read("src/lib/student-lead-config.ts");
  const reads = read("src/lib/student-lead-admin.ts");
  const campuses = read("src/lib/campuses.ts");
  const adminActions = read("src/lib/admin-actions.ts");
  const page = read("src/app/(app)/settings/student-leads/page.tsx");
  const settings = read("src/app/(app)/settings/page.tsx");

  /**
   * The rule `use-server-exports.test.ts` enforces across the repo, asserted
   * here for the one file this pass adds — and the reason `student-lead-config.ts`
   * exists at all.
   */
  it("exports only async functions from the actions file", () => {
    expect(actions.startsWith('"use server";')).toBe(true);
    const exports = actions.match(/^export\s+(?!async function)\S+/gm) ?? [];
    expect(exports).toEqual([]);
    expect(actions).toMatch(/^export async function/m);
  });

  it("keeps the schemas and labels in a plain module the panels can import", () => {
    /*
     * ⚠ THE DIRECTIVE, NOT THE WORD. This module's own header explains at
     * length why it is NOT a `"use server"` file, so a bare `not.toContain`
     * fails on the comment that documents the rule. What matters is that
     * neither directive is the first thing in the file.
     */
    const firstLine = config.slice(0, config.indexOf("import"));
    expect(firstLine).not.toContain("use server");
    expect(firstLine).not.toContain("server-only");
    for (const symbol of [
      "leadCampusScopeSchema",
      "leadStatusSchema",
      "leadSubStatusSchema",
      "programSchema",
    ]) {
      expect(config, symbol).toContain(`export const ${symbol}`);
    }
    for (const symbol of ["hasActiveAdmissionStatus", "subStatusesOf"]) {
      expect(config, symbol).toContain(`export function ${symbol}`);
    }
  });

  it("uses the exact RPC argument shape wherever a scope is written", () => {
    const calls = actions.match(/\.rpc\(rpc, \{[\s\S]*?\n {2}\}\);/g) ?? [];
    // ONE call site, shared by both catalogues through `applyScope` — which is
    // why the parameter name is a discriminated argument rather than a literal.
    expect(calls).toHaveLength(1);
    expect(actions).toContain("[idParam]: id");
    expect(actions).toContain("p_is_global: scope.is_global");
    expect(actions).toContain("p_campus_ids: scope.campus_ids");
    expect(actions).toContain('"set_program_campuses" | "set_lead_status_campuses"');
    expect(actions).toContain('"p_program_id" | "p_status_id"');
  });

  /**
   * `campusIsActiveOrAll()` is the only thing that asks the LIVE question — the
   * schemas can only check a uuid's shape, and the campus foreign keys miss a
   * campus that exists and has been deactivated.
   */
  it("shares campusIsActiveOrAll rather than keeping a second copy", () => {
    expect(campuses).toMatch(/export async function campusIsActiveOrAll\(/);
    expect(campuses).toContain('.eq("active", true)');
    // Moved out of admin-actions.ts, which now imports it.
    expect(adminActions).not.toMatch(/^async function campusIsActiveOrAll\(/m);
    expect(adminActions).toContain('import { campusIsActiveOrAll } from "@/lib/campuses";');
    expect(actions).toContain('import { campusIsActiveOrAll } from "@/lib/campuses";');
    expect(actions).toMatch(/await campusIsActiveOrAll\(supabase, campusId\)/);
  });

  it("gates every action on requireAdmin and never reaches for the service key", () => {
    const starts = actions.match(/^export async function (\w+)/gm) ?? [];
    expect(starts.length).toBeGreaterThanOrEqual(12);
    expect(actions.match(/const gate = await requireAdmin\(\);/g) ?? []).toHaveLength(
      starts.length,
    );
    expect(actions).not.toContain("createAdminClient");
    expect(actions).not.toContain("SERVICE_ROLE");
  });

  /**
   * ⚠ 23505 CANNOT BE REPORTED AS "that name is taken" WITHOUT CHECKING WHICH
   * INDEX FIRED. Two unique indexes sit on `lead_statuses`, so the code alone
   * cannot tell a duplicate name from the admission flag already being
   * elsewhere — and reporting the wrong one leaves an admin fixing a name that
   * was fine.
   */
  it("disambiguates the two unique violations on lead_statuses", () => {
    expect(actions).toContain("lead_statuses_one_admission_confirmed");
    expect(actions).toMatch(/function isAdmissionFlagClash\(/);
    expect(actions).toContain("ADMISSION_FLAG_TAKEN");
    const start = actions.indexOf("export async function addLeadStatus");
    const body = actions.slice(start, actions.indexOf("\n}", start));
    expect(body).toMatch(/isAdmissionFlagClash\(error\)\s*\n?\s*\?\s*denied\(ADMISSION_FLAG_TAKEN\)/);
  });

  /**
   * `addStatus()`'s order, not `addPurpose()`'s — 0087 grants no DELETE, so
   * there is no compensating delete and the insert has to be safe on its own.
   * `is_global` travels with it, which makes the failure window fail-closed.
   */
  it("creates a non-global row with no campuses rather than a global one", () => {
    for (const fn of ["addProgram", "addLeadStatus"]) {
      const start = actions.indexOf(`export async function ${fn}`);
      const body = actions.slice(start, actions.indexOf("\n}\n", start));
      expect(body, fn).toContain("is_global: scope.data.is_global");
      expect(body, fn).not.toMatch(/\.delete\(\)/);
      expect(body.indexOf("is_global: scope.data.is_global"), fn).toBeLessThan(
        body.indexOf("applyScope("),
      );
    }
  });

  /** Renaming is an ordinary UPDATE here; nothing points at the text. */
  it("renames by id and never translates a 23503 into 'add the corrected one'", () => {
    for (const fn of ["renameProgram", "renameLeadStatus", "renameLeadSubStatus"]) {
      const start = actions.indexOf(`export async function ${fn}`);
      const body = actions.slice(start, actions.indexOf("\n}\n", start));
      expect(body, fn).toMatch(/\.update\(\{ name: parsed\.data\.renameTo \}\)/);
      expect(body, fn).toMatch(/\.eq\("id", parsed\.data\.id\)/);
      expect(body, fn).not.toContain("and retire this");
    }
    // And a sub-status rename cannot reparent: no status_id is written.
    const start = actions.indexOf("export async function renameLeadSubStatus");
    const body = actions.slice(start, actions.indexOf("\n}\n", start));
    expect(body).not.toContain("status_id");
  });

  /** The two flags move alone, so a re-flag cannot carry a stale name back. */
  it("writes only the two flag columns when the flags change", () => {
    const start = actions.indexOf("export async function setLeadStatusFlags");
    const body = actions.slice(start, actions.indexOf("\n}\n", start));
    expect(body).toContain("is_admission_confirmed: parsed.data.is_admission_confirmed");
    expect(body).toContain("is_interested: parsed.data.is_interested");
    for (const column of ["name:", "category:", "tone:", "is_global:", "is_active:"]) {
      expect(body, column).not.toContain(column);
    }
  });

  it("reads all three catalogues including retired rows, with no campus filter", () => {
    for (const fn of ["listProgramRows", "listLeadStatusRows", "listLeadSubStatusRows"]) {
      const start = reads.indexOf(`export async function ${fn}`);
      const body = reads.slice(start, reads.indexOf("\n}\n", start));
      /*
       * ⚠ NO FILTER, WHICH IS NOT THE SAME AS NO MENTION. Two of these three
       * SELECT `<junction>(campus_id)` to read the scope, which is the whole
       * point — what must be absent is a WHERE on either column, because which
       * rows come back is the policies' answer and an app-side copy would be a
       * second, weaker version of a rule the database already enforces.
       */
      expect(body, fn).not.toMatch(/\.eq\("is_active"/);
      expect(body, fn).not.toMatch(/\.eq\("campus_id"/);
      expect(body, fn).not.toMatch(/my_campus/);
    }
    expect(reads).toContain('import "server-only"');
    expect(reads).toContain("is_global, sort_order, program_campuses(campus_id)");
    expect(reads).toContain("lead_status_campuses(campus_id)");
  });

  /**
   * ⚠ NO NAV SLOT AND NO ADMIN_ONLY_PATHS ENTRY, which is the whole reason the
   * route lives under /settings. `nav.ts` holds `/settings` and `matches()` is
   * prefix-based with a `/` boundary, so proxy.ts gates the subtree already —
   * and `settings/layout.tsx` notFound()s a non-admin for a second time.
   */
  it("inherits the admin gate from /settings and adds no route entry", () => {
    const nav = read("src/lib/nav.ts");
    expect(nav).toContain('"/settings"');
    /*
     * ⚠ THE ADMIN SETTINGS ROUTE, NOT THE REP TAB. This read
     * `not.toContain("student-leads")` until Pass 2, which was right when
     * nothing in the module had a tab and wrong the moment the rep's own
     * `/student-leads` pipeline earned the ninth one — two different routes
     * that happen to share a word.
     *
     * What this test is actually about is unchanged and is asserted below:
     * `/settings/student-leads` needs no nav entry and no ADMIN_ONLY_PATHS
     * entry of its own, because `/settings` is already in that list and
     * `matches()` is prefix-based with a `/` boundary, so proxy.ts gates the
     * whole subtree.
     */
    expect(nav).not.toContain("/settings/student-leads");
    expect(read("src/lib/nav.ts")).toContain('"/settings",');
    expect(read("src/app/(app)/settings/layout.tsx")).toContain(
      "if (!isAdmin(user)) notFound()",
    );
    // And the page checks again for itself rather than trusting the layout.
    expect(page).toContain("const gate = await requireAdmin();");
    // Reached from a card, at /data's and /leads/manage's distance.
    expect(settings).toContain('<Link href="/settings/student-leads">');
    expect(settings).toContain("Open Lead Management");
  });

  it("wraps each read so one unreachable catalogue cannot empty the others", () => {
    expect(page.match(/settled\(/g) ?? []).toHaveLength(4);
    expect(page).toContain("<ProgramsPanel");
    expect(page).toContain("<LeadStatusesPanel");
    expect(page).toContain("<LeadSubStatusesPanel");
  });

  /**
   * Pass 1 is admin-only, so `revalidatePath("/", "layout")` would cost every
   * dashboard a re-render for a list nobody is showing yet. Pass 2 is where that
   * changes.
   */
  it("revalidates only the two Settings surfaces it actually changes", () => {
    expect(actions).toMatch(/function revalidateSettings\(\)/);
    /*
     * ⚠ COUNTED AS CALLS, NOT SEARCHED AS TEXT. The helper's own comment
     * explains why `revalidatePath("/", "layout")` is deliberately absent, so a
     * `not.toContain` on that string fails on the comment documenting the
     * decision. Every action goes through `revalidateSettings()`, so there are
     * exactly two call sites in the file.
     */
    const calls = actions.match(/^\s*revalidatePath\(.*$/gm) ?? [];
    expect(calls).toHaveLength(2);
    const joined = calls.join(" | ");
    expect(joined).toContain('revalidatePath("/settings/student-leads");');
    expect(joined).toContain('revalidatePath("/settings");');
    expect(joined).not.toContain('"layout"');
  });
});

describe("the config module's own rules", () => {
  it("accepts the two categories and the four tones, and nothing else", () => {
    expect(LEAD_STATUS_CATEGORIES).toEqual(["open", "closed"]);
    expect(LEAD_STATUS_TONES).toEqual(["success", "warning", "danger", "neutral"]);
    // 0087 defaults the column to the same value, so the form and the database
    // agree by construction rather than by coincidence.
    expect(LEAD_TONE_DEFAULT).toBe("neutral");
  });

  it("refuses a name that is only punctuation, and one past 120 characters", () => {
    expect(leadNameLooksValid("B.Tech")).toBe(true);
    expect(leadNameLooksValid("   ")).toBe(false);
    expect(leadNameLooksValid("---")).toBe(false);
    expect(leadNameLooksValid("x".repeat(120))).toBe(true);
    // 0087's CHECK allows 120, so the schema must not refuse at 80 like
    // validation/admin.ts's `name()` does — it would refuse a name the database
    // would take.
    expect(leadNameLooksValid("x".repeat(121))).toBe(false);
    expect(programSchema.safeParse({ name: "  B.Tech  " }).success).toBe(true);
    expect(programSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("requires a category on a new status and never guesses one", () => {
    const base = {
      name: "Awaiting documents",
      tone: "warning",
      is_admission_confirmed: false,
      is_interested: false,
    };
    expect(leadStatusSchema.safeParse({ ...base, category: "open" }).success).toBe(true);
    expect(leadStatusSchema.safeParse({ ...base, category: "" }).success).toBe(false);
    expect(leadStatusSchema.safeParse({ ...base, category: "maybe" }).success).toBe(false);
    expect(
      leadStatusSchema.safeParse({ ...base, category: "open", tone: "purple" }).success,
    ).toBe(false);
  });

  it("refuses a non-global scope with no campuses, in the RPC's own words", () => {
    expect(leadCampusScopeSchema.safeParse({ is_global: true, campus_ids: [] }).success).toBe(
      true,
    );
    const empty = leadCampusScopeSchema.safeParse({ is_global: false, campus_ids: [] });
    expect(empty.success).toBe(false);
    if (!empty.success) {
      // Word for word what both RPCs raise, so the two ends cannot phrase one
      // refusal two ways.
      expect(empty.error.issues[0]?.message).toBe(
        "Choose at least one campus, or choose All campuses.",
      );
    }
  });

  it("needs a parent before a sub-status can be named", () => {
    expect(
      leadSubStatusSchema.safeParse({ status_id: "", name: "Requested Callback" }).success,
    ).toBe(false);
    expect(
      leadSubStatusSchema.safeParse({
        status_id: "8b1a9953-4c22-4d1f-9b1a-99534c224d1f",
        name: "Requested Callback",
      }).success,
    ).toBe(true);
  });

  /**
   * The other half of `lead_statuses_one_admission_confirmed`, which guarantees
   * at most one and can say nothing about none. ACTIVE, not merely present: a
   * retired status is offered to nobody, so a lead can never reach it and the
   * metric is just as dead as if the flag had never been set.
   */
  it("treats a RETIRED admission status as no admission status at all", () => {
    const row = (over: Partial<LeadStatusAdminRow>): LeadStatusAdminRow => ({
      id: crypto.randomUUID(),
      name: "x",
      category: "closed",
      isActive: true,
      isGlobal: true,
      sortOrder: 1,
      tone: "neutral",
      isAdmissionConfirmed: false,
      isInterested: false,
      campusIds: [],
      subStatusCount: 0,
      ...over,
    });

    expect(hasActiveAdmissionStatus([])).toBe(false);
    expect(hasActiveAdmissionStatus([row({})])).toBe(false);
    expect(hasActiveAdmissionStatus([row({ isAdmissionConfirmed: true })])).toBe(true);
    expect(
      hasActiveAdmissionStatus([row({ isAdmissionConfirmed: true, isActive: false })]),
    ).toBe(false);
    // One retired and one active: still covered.
    expect(
      hasActiveAdmissionStatus([
        row({ isAdmissionConfirmed: true, isActive: false }),
        row({ isAdmissionConfirmed: true }),
      ]),
    ).toBe(true);
  });

  it("narrows sub-statuses to the chosen parent and to nothing when none is", () => {
    const sub = (statusId: string, name: string): LeadSubStatusAdminRow => ({
      id: crypto.randomUUID(),
      statusId,
      name,
      isActive: true,
      sortOrder: null,
    });
    const all = [sub("a", "one"), sub("b", "two"), sub("a", "three")];

    expect(subStatusesOf(all, null)).toEqual([]);
    expect(subStatusesOf(all, "a").map((row) => row.name)).toEqual(["one", "three"]);
    expect(subStatusesOf(all, "zzz")).toEqual([]);
  });

  it("orders by sort_order with nulls last, then by name", () => {
    const rows = [
      { sortOrder: null, name: "Zeta" },
      { sortOrder: 2, name: "Beta" },
      { sortOrder: null, name: "Alpha" },
      { sortOrder: 1, name: "Gamma" },
    ];
    expect([...rows].sort(bySortOrderThenName).map((row) => row.name)).toEqual([
      "Gamma",
      "Beta",
      "Alpha",
      "Zeta",
    ]);
  });
});
