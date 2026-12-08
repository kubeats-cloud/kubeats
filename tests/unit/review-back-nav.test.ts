import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { VisitRow } from "@/lib/admin-workspace";
import { visitToReviewRow, mergeReviewFeed } from "@/lib/review-feed";
import {
  REVIEW_BACK_FALLBACK,
  currentUrl,
  reviewBackHref,
  withReturnTo,
} from "@/lib/review-links";

/**
 * `/review/[id]`'s Back button, and the parameter that tells it where to go.
 *
 * THE BUG. Back was a hardcoded `<Link href="/review">` that consulted
 * nothing, in both branches of the page (the visit report and the call
 * report). Five screens link into `/review/[id]`, so four of them sent the
 * reader to a register they had never opened, and the fifth — the register
 * itself — threw away its filters and its page on the way back.
 *
 * Two halves, tested together because they have to agree: the link writes
 * `?from=`, the page reads it. The Daily Field Activity drill-down is the one
 * source that needs NEITHER, because its report opens as an overlay over a
 * page that never unmounts — that half is covered in `activity-tab.test.ts`.
 */
function read(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relativePath}`, import.meta.url)),
    "utf8",
  );
}

const detailPage = read("src/app/(app)/review/[id]/page.tsx");
const reviewPage = read("src/app/(app)/review/page.tsx");
const overview = read("src/components/admin/overview.tsx");
const memberHub = read("src/components/team/member-hub.tsx");
const memberPage = read("src/app/(app)/team/[memberId]/page.tsx");
const institutePage = read("src/app/(app)/institutes/[id]/page.tsx");
const reportAction = read("src/lib/visit-report-actions.ts");

describe("reviewBackHref — where Back is allowed to go", () => {
  it("honours an ordinary internal path, query string and all", () => {
    for (const path of [
      "/",
      "/review",
      "/review?member=abc&from=2026-01-01&to=2026-01-31&page=3",
      "/team/47f6a92a-405d-4b9e-bc9e-907cb7feeacc",
      "/institutes/47f6a92a-405d-4b9e-bc9e-907cb7feeacc",
      "/activity?tab=field",
    ]) {
      expect(reviewBackHref(path), path).toBe(path);
    }
  });

  /**
   * ⚠ "/" IS A LEGITIMATE SOURCE, which is why the guard compares rather than
   * calling. `safeNextPath()` answers a REJECTION with "/", so taking its
   * return value would turn every attacker-supplied value into a Back button
   * pointing at the Overview — and make this case indistinguishable from it.
   */
  it("keeps the Overview's own `from=/` rather than reading it as a refusal", () => {
    expect(reviewBackHref("/")).toBe("/");
  });

  it("falls back to /review when nothing was said", () => {
    for (const value of [undefined, null, "", 42, [], {}, ["/review"]]) {
      expect(reviewBackHref(value), String(value)).toBe("/review");
    }
    expect(REVIEW_BACK_FALLBACK).toBe("/review");
  });

  /**
   * The open-redirect shapes. `?from=` is reader-supplied — anyone can type
   * one, and anyone can send somebody a link carrying one — so the page must
   * not put it in an href unexamined.
   */
  it("refuses anything that is not a single-slash internal path", () => {
    for (const value of [
      "//evil.example",
      "//evil.example/review",
      "///evil.example",
      "http://evil.example",
      "https://evil.example/review",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "/\\evil.example",
      "\\\\evil.example",
      "evil.example",
      "../etc/passwd",
      "/x\r\nSet-Cookie: a=b",
      `/${"a".repeat(512)}`,
    ]) {
      expect(reviewBackHref(value), value).toBe("/review");
    }
  });

  it("never yields anything a link cannot safely be handed", () => {
    // The property, not the cases: whatever goes in, what comes out is always
    // an internal path that is not scheme-relative.
    for (const value of [
      "//evil.example",
      "https://evil.example",
      "/\\evil",
      "/x\r\ny",
      "",
      " ",
      undefined,
    ]) {
      const result = reviewBackHref(value);
      expect(result.startsWith("/"), String(value)).toBe(true);
      expect(result.startsWith("//"), String(value)).toBe(false);
      expect(result.includes("\\"), String(value)).toBe(false);
    }
  });
});

describe("withReturnTo — stamping the source onto the link", () => {
  it("encodes the whole source, so a filtered register survives the trip", () => {
    const list = "/review?member=abc&visitStatus=Session+done&page=2";
    const href = withReturnTo("/review/visit-1", list);
    // Encoded: an unencoded `&` would split the register's filters off into
    // search params of the DETAIL page, where they mean nothing.
    expect(href).toBe(`/review/visit-1?from=${encodeURIComponent(list)}`);
    // And it round-trips: what Back reads is what the register handed over.
    const from = new URL(`https://x.test${href}`).searchParams.get("from");
    expect(reviewBackHref(from)).toBe(list);
  });

  it("appends with & when the href already has a query string", () => {
    expect(withReturnTo("/review/call-1?kind=call", "/review")).toBe(
      "/review/call-1?kind=call&from=%2Freview",
    );
  });

  it("leaves the href untouched when there is no source to give", () => {
    for (const from of [undefined, null, ""]) {
      expect(withReturnTo("/review/visit-1", from)).toBe("/review/visit-1");
    }
  });
});

describe("currentUrl — the page a server component is being rendered at", () => {
  it("rebuilds the route plus its own params", () => {
    expect(currentUrl("/review", { member: "abc", page: "2" })).toBe(
      "/review?member=abc&page=2",
    );
  });

  it("drops what the page itself would have ignored", () => {
    // An empty string is what a cleared filter leaves behind, and an array is
    // a repeated param every `first()` helper on these screens discards.
    expect(
      currentUrl("/review", {
        member: "abc",
        institute: "",
        status: undefined,
        activity: ["meeting", "session"],
      }),
    ).toBe("/review?member=abc");
  });

  it("returns the bare route when nothing is set", () => {
    expect(currentUrl("/review", {})).toBe("/review");
    expect(currentUrl("/team/m1", { period: "" })).toBe("/team/m1");
  });
});

describe("the review feed stamps its own URL onto every row", () => {
  function visit(id: string): VisitRow {
    return {
      id,
      date: "2026-02-10",
      activity: "meeting",
      activityLabel: "Meeting",
      lifecycle: null,
      status: "Session scheduled",
      notes: null,
      reportedAt: null,
      standing: "Session scheduled",
      memberId: "member-1",
      memberName: "Rep One",
      instituteId: "institute-1",
      instituteName: "Institute One",
      city: null,
      photo: null,
      instituteStatusUpdatedAt: null,
      instituteFollowUpDate: null,
    };
  }

  it("carries the list's filters and page into each row's href", () => {
    const from = "/review?member=member-1&page=2";
    const feed = mergeReviewFeed({
      visits: [visit("v1"), visit("v2")],
      calls: [],
      visitTotal: 2,
      callTotal: 0,
      requestedPage: 1,
      pageSize: 25,
      from,
    });
    expect(feed.rows).toHaveLength(2);
    for (const row of feed.rows) {
      expect(row.href).toBe(`/review/${row.id}?from=${encodeURIComponent(from)}`);
    }
  });

  /**
   * ⚠ `map((v) => f(v, from))`, NOT `map(f)`. `Array#map` passes the index as
   * a second argument, so a bare reference would put `?from=0` on the first
   * row and `?from=1` on the second — a Back button pointing at a path that
   * is not even internal.
   */
  it("does not let the map index land in `from`", () => {
    const feed = mergeReviewFeed({
      visits: [visit("v1"), visit("v2"), visit("v3")],
      calls: [],
      visitTotal: 3,
      callTotal: 0,
      requestedPage: 1,
      pageSize: 25,
    });
    expect(feed.rows).toHaveLength(3);
    for (const row of feed.rows) {
      expect(row.href).toBe(`/review/${row.id}`);
      expect(row.href).not.toContain("from=");
    }
  });

  it("still builds the plain href when no source is offered", () => {
    expect(visitToReviewRow(visit("v1")).href).toBe("/review/v1");
  });
});

describe("the full-page entry points hand over their own URL", () => {
  /**
   * ⚠ BOTH BRANCHES OF THE DETAIL PAGE. It renders a call report and a visit
   * report, each with its own way back — the call branch's button said
   * "Review" and the visit branch's said "Back", and BOTH were hardcoded.
   * Fixing one and not the other is the shape of mistake this pins.
   */
  it("the detail page resolves Back once and uses it in both branches", () => {
    expect(detailPage).toContain(
      "const backHref = reviewBackHref(searchParams.from);",
    );
    expect(detailPage).toContain("<Link href={backHref}>Review</Link>");
    expect(detailPage).toMatch(/<Link href=\{backHref\}>\s*<ArrowLeftIcon/);

    // And nothing hardcodes the old destination any more. Asserted against
    // the code, because the page's own prose explains the literal it dropped.
    const code = detailPage
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toContain('href="/review"');
  });

  it("the register passes the list as the reader has it", () => {
    expect(reviewPage).toContain('from: currentUrl("/review", searchParams)');
  });

  it("the Overview links back to the Overview", () => {
    expect(overview).toContain('withReturnTo(`/review/${visit.id}`, "/")');
  });

  it("a team member's hub links back to that hub, period and all", () => {
    expect(memberHub).toContain("withReturnTo(`/review/${visit.id}`, backHref)");
    expect(memberPage).toContain(
      "backHref={currentUrl(`/team/${memberId}`, searchParams)}",
    );
  });

  /**
   * Only the STAFF branch. A rep's row goes to `/pending/[id]`, their own
   * closing-report screen, which has no Back of this kind to steer.
   */
  it("an institute's history links back to that institute, for staff only", () => {
    expect(institutePage).toMatch(
      /withReturnTo\(\s*`\/review\/\$\{visit\.id\}`,\s*`\/institutes\/\$\{id\}`,?\s*\)/,
    );
    expect(institutePage).toContain("`/pending/${visit.id}`");
  });
});

describe("fetchVisitReport — the overlay's own door to a report", () => {
  /**
   * ⚠ NOTHING IS WIDENED. The dialog needs a server read because
   * `closing-report.ts` is `server-only` — it signs the photo URL, reads
   * `place_cache` and lifts the check-in off the plan row — so the action is a
   * second door to one room: the SAME gate `/review/[id]` uses, and
   * `getVisitReport()` called unchanged, with RLS still deciding the rows.
   */
  it("gates with requireStaff and reuses getVisitReport unchanged", () => {
    expect(reportAction).toMatch(/^\s*["']use server["'];/);
    expect(reportAction).toContain("await requireStaff()");
    expect(reportAction).toContain("await getVisitReport(visitId)");
    expect(detailPage).toContain("await requireStaff()");
  });

  it("answers a refusal with a sentence rather than a throw", () => {
    expect(reportAction).toContain("return { ok: false, error: gate.error }");
    expect(reportAction).not.toContain("throw ");
    expect(reportAction).not.toContain("notFound(");
  });

  /**
   * A "use server" module may export async functions and types, and nothing
   * else — `use-server-exports.test.ts` sweeps for this, and this pins the one
   * module the change adds.
   */
  it("exports only its action and its result type", () => {
    const exports = reportAction
      .split("\n")
      .filter((line) => /^export\b/.test(line));
    expect(exports).toEqual([
      "export type VisitReportResult =",
      "export async function fetchVisitReport(visitId: string): Promise<VisitReportResult> {",
    ]);
  });
});
