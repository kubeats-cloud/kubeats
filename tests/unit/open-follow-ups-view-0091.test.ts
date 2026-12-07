import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 0091 rewrites `audit_open_follow_ups` so it stops asking
 * `institute_status_is_open()` / `call_status_is_open()` once per institute.
 *
 * WHY A TEXT TEST. There is no database available to a unit test, and the
 * properties worth pinning here are ones a reader cannot see at a glance -
 * the same call 0074's suite makes. The SEMANTIC proof lives in the migration
 * itself: section 3d compares the rewritten `is_open` against the two functions
 * over every live institute and refuses to commit on a single disagreement.
 * That is the assertion that cannot be written here, so what is written here is
 * that it exists.
 *
 * The one real regression risk is somebody editing the view later without
 * reading 0091's header and putting a per-row function call back. The migration
 * guards that in SQL (section 3e) and this guards that the guard is there.
 */

const migration = readFileSync(
  fileURLToPath(
    new URL("../../supabase/migrations/0091_open_follow_ups_at_team_scale.sql", import.meta.url),
  ),
  "utf8",
);

const rollback = readFileSync(
  fileURLToPath(
    new URL(
      "../../supabase/rollbacks/0091_open_follow_ups_at_team_scale_down.sql",
      import.meta.url,
    ),
  ),
  "utf8",
);

const viewBody = migration.slice(
  migration.indexOf("create or replace view public.audit_open_follow_ups"),
  migration.indexOf("comment on view public.audit_open_follow_ups"),
);

describe("0091 — the same question, asked once per vocabulary", () => {
  it("replaces the view rather than dropping it, so the columns cannot be reshaped", () => {
    expect(migration).toContain(
      "create or replace view public.audit_open_follow_ups with (security_invoker = true)",
    );
    // ⚠ A `drop view` here would take the grant with it and let the column list
    // drift under getOpenFollowUps(), which selects all eighteen by name.
    expect(migration).not.toContain("drop view");
  });

  it("asks the two vocabularies by join, not by function, inside the view", () => {
    expect(viewBody).toContain("left join public.institute_statuses vs on vs.status = i.status");
    expect(viewBody).toContain("left join public.call_statuses cs on cs.status = i.call_status");
    expect(viewBody).toContain("coalesce(vs.category = 'open', false) as visit_open");
    expect(viewBody).toContain("coalesce(cs.category = 'open', false) as call_open");
    // The point of the whole file.
    expect(viewBody).not.toContain("institute_status_is_open");
    expect(viewBody).not.toContain("call_status_is_open");
  });

  it("keeps the coalesce, because no status yet is not closed", () => {
    // 0010 is explicit that null means "no status yet" and must not read as
    // closed. A bare `vs.category = 'open'` would make is_open nullable and
    // `.eq('is_open', true)` would then behave the same but the column would
    // start lying to anything that reads it directly.
    const opens = viewBody.match(/coalesce\((?:vs|cs)\.category = 'open', false\)/g) ?? [];
    expect(opens.length).toBeGreaterThanOrEqual(2);
  });

  it("leaves the governing-track probes in the CASE arm that needs them", () => {
    // Both tracks open, or neither, is the only case that needs to know which
    // event was later. 0073 computed both max() probes for every institute.
    expect(viewBody).toContain("when track.visit_open and not track.call_open then 'visit'");
    expect(viewBody).toContain("when track.call_open and not track.visit_open then 'call'");
    const probeAt = viewBody.indexOf("max(v.created_at)");
    const elseAt = viewBody.indexOf("else (");
    expect(elseAt).toBeGreaterThan(-1);
    expect(probeAt).toBeGreaterThan(elseAt);
  });

  it("keeps 0073's attribution lateral and tie-break untouched", () => {
    expect(viewBody).toContain("where events.source = gov.source");
    expect(viewBody).toContain("order by events.at desc, events.id");
    expect(viewBody).toContain("when lv.at >= lc.at then 'visit'");
    expect(viewBody).toContain("where i.deleted_at is null");
  });

  it("proves is_open still agrees with the functions it replaced, on live data", () => {
    expect(migration).toContain("a.is_open is distinct from (");
    expect(migration).toContain("coalesce(public.institute_status_is_open(i.status), false)");
    expect(migration).toContain("coalesce(public.call_status_is_open(i.call_status), false)");
    expect(migration).toContain("the rewrite is NOT the same question");
  });

  it("refuses to leave the per-row function calls back in the view", () => {
    expect(migration).toContain("select pg_get_viewdef('public.audit_open_follow_ups'::regclass)");
    expect(migration).toContain("position('institute_status_is_open' in definition) > 0");
    expect(migration).toContain("position('call_status_is_open' in definition) > 0");
  });

  it("asserts the uniqueness the two new joins depend on", () => {
    // Without it a duplicate catalogue row would DOUBLE every institute
    // holding that status, and the symptom is a doubled list, not an error.
    expect(migration).toContain("the vocabulary join could multiply institute rows");
  });

  it("creates the three probe indexes idempotently and asserts them", () => {
    for (const index of [
      "visits_institute_status_recent",
      "follow_up_tasks_call_institute_recent",
      "institutes_registered_by_idx",
    ]) {
      expect(migration).toContain(`create index if not exists ${index}`);
      expect(migration).toContain(`'${index}'`);
    }
  });

  it("changes no data and no vocabulary", () => {
    // A perf migration that writes a row is a perf migration that needs a
    // backup plan. This one does not.
    expect(migration).not.toMatch(
      /\b(insert into|update public\.|delete from|alter table|drop (table|column|policy|function))\b/i,
    );
  });
});

describe("0091 rollback — 0073's view, verbatim", () => {
  it("restores the function calls the up migration removed", () => {
    expect(rollback).toContain(
      "create or replace view public.audit_open_follow_ups with (security_invoker = true)",
    );
    expect(rollback).toContain("coalesce(public.institute_status_is_open(i.status), false)");
    expect(rollback).toContain("coalesce(public.call_status_is_open(i.call_status), false)");
    // And nothing of the rewrite survives it.
    expect(rollback).not.toContain("left join public.institute_statuses vs");
  });

  it("drops its own three indexes and not 0001's or 0038's", () => {
    expect(rollback).toContain("drop index if exists public.visits_institute_status_recent");
    expect(rollback).toContain(
      "drop index if exists public.follow_up_tasks_call_institute_recent",
    );
    expect(rollback).toContain("drop index if exists public.institutes_registered_by_idx");
    expect(rollback).not.toContain("drop index if exists public.visits_institute_id_idx");
    expect(rollback).not.toContain("drop index if exists public.follow_up_tasks_by_institute");
    // And it checks the older one is still standing, because the restored view
    // plans against it.
    expect(rollback).toContain("visits_institute_id_idx is gone");
  });

  it("says out loud what rolling back costs", () => {
    expect(rollback).toMatch(/TIMES OUT AGAIN/i);
  });

  it("retracts the comment the up migration wrote", () => {
    // Otherwise the view would describe a rewrite it no longer carries.
    expect(rollback).toContain("comment on view public.audit_open_follow_ups is null");
  });
});
