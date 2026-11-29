import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

describe("0076 target-status delete permissions", () => {
  const up = read("supabase/migrations/0076_target_status_delete.sql");
  const down = read("supabase/rollbacks/0076_target_status_delete_down.sql");

  it("grants DELETE only behind an authenticated admin policy", () => {
    expect(up).toContain("grant delete on public.target_statuses to authenticated");
    expect(up).toMatch(
      /create policy target_statuses_delete on public\.target_statuses[\s\S]+for delete to authenticated\s+using \(public\.is_admin\(\)\)/,
    );
    expect(up).toContain("expected exactly one DELETE policy on target_statuses");
    expect(up).toContain("anon holds DELETE on target_statuses");
  });

  it("keeps the saved-value foreign key ON DELETE RESTRICT", () => {
    expect(up).toContain("target_status_targets_status_fk");
    expect(up).toContain("confdeltype = 'r'");
    expect(up).not.toMatch(/delete from public\.target_status_targets/i);
    expect(up).not.toMatch(/on delete cascade/i);
  });

  it("rolls back only the DELETE policy and grant", () => {
    expect(down).toContain("drop policy if exists target_statuses_delete");
    expect(down).toContain("revoke delete on public.target_statuses from authenticated");
    expect(down).toContain("target_status_targets_status_fk");
    expect(down).not.toMatch(/delete from public\.target_status_targets/i);
  });
});
