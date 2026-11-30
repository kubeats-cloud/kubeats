import { describe, expect, it } from "vitest";
import {
  purposeIsAvailableToCampus,
  purposesAvailableToCampus,
  type PurposeScopeRow,
} from "@/lib/purpose-availability";

const purpose = (
  overrides: Partial<PurposeScopeRow> = {},
): PurposeScopeRow => ({
  id: "purpose-1",
  label: "Campus visit",
  activity: "campus_visit",
  lifecycle: "Set",
  requires_note: false,
  is_global: true,
  is_active: true,
  purpose_campuses: [],
  ...overrides,
});

describe("purpose campus availability", () => {
  it("offers a global active purpose to every campus and to null-campus users", () => {
    const row = purpose();
    expect(purposeIsAvailableToCampus(row, "campus-a")).toBe(true);
    expect(purposeIsAvailableToCampus(row, null)).toBe(true);
  });

  it("offers a scoped purpose only to a linked campus", () => {
    const row = purpose({
      is_global: false,
      purpose_campuses: [{ campus_id: "campus-a" }, { campus_id: "campus-b" }],
    });
    expect(purposeIsAvailableToCampus(row, "campus-a")).toBe(true);
    expect(purposeIsAvailableToCampus(row, "campus-c")).toBe(false);
    expect(purposeIsAvailableToCampus(row, null)).toBe(false);
  });

  it("never offers a retired purpose, even when global", () => {
    expect(purposeIsAvailableToCampus(purpose({ is_active: false }), "campus-a")).toBe(false);
  });

  it("returns only the options available to the requested campus", () => {
    const rows = [
      purpose({ id: "global", label: "Global" }),
      purpose({
        id: "mine",
        label: "Mine",
        is_global: false,
        purpose_campuses: { campus_id: "campus-a" },
      }),
      purpose({
        id: "theirs",
        label: "Theirs",
        is_global: false,
        purpose_campuses: [{ campus_id: "campus-b" }],
      }),
    ];
    expect(purposesAvailableToCampus(rows, "campus-a").map((row) => row.id)).toEqual([
      "global",
      "mine",
    ]);
  });
});
