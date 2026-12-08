import { safeNextPath } from "@/lib/validation/auth";

/**
 * Getting into a visit report, and back out of it.
 *
 * `/review/[id]` is reached from five places — the Review register, the
 * Overview's recent list, a team member's hub, an institute's history, and
 * (until this change) the Daily Field Activity drill-down. Its Back button was
 * a hardcoded `<Link href="/review">`, so four of those five sent the reader
 * somewhere they had not been, and the one that was right still threw away the
 * register's filters and page.
 *
 * So the source travels with the link. `withReturnTo()` writes it on the way
 * in; `reviewBackHref()` reads it on the way out. One file, so the producer and
 * the consumer of the parameter cannot drift.
 *
 * ⚠ `?from=` ON `/review/[id]` IS NOT `?from=` ON `/review`. On the register
 * `from` has always meant the start of the date range, and still does — these
 * are different routes with different search params, and the register's own
 * `from=2026-01-01` survives inside the ENCODED value this writes. Nothing
 * aliases.
 *
 * ⚠ THE DAILY FIELD ACTIVITY PANEL USES NEITHER OF THESE, deliberately. Its
 * report opens as an overlay over a page that never unmounts, so there is no
 * journey to come back from — see `visit-report-dialog.tsx`. A `from` there
 * would be a link, and a link is the bug.
 */

/** Where Back goes when the link said nothing, or said something unsafe. */
export const REVIEW_BACK_FALLBACK = "/review";

/**
 * The source path a `/review/[id]` Back should return to.
 *
 * ⚠ UNTRUSTED INPUT, AND THE GUARD IS `safeNextPath()` — the same hardened
 * check the login screen's `?next=` goes through (pen-test finding F3), rather
 * than a second hand-rolled one here. It is the only sanitiser in the app that
 * already refuses the shapes that matter: `//evil.example` (scheme-relative,
 * the classic open redirect), `/\evil` (browsers have normalised the
 * backslash), `https://evil.example` (not a path), CR/LF and other control
 * characters, and anything absurdly long.
 *
 * ⚠ IT IS COMPARED FOR EQUALITY, not called for its return value, and that is
 * not a stylistic choice. `safeNextPath()` answers a REJECTION with "/", and
 * "/" is also a perfectly good source here — the Overview links with
 * `from=/`. So "did it survive unchanged?" is the question that separates the
 * two; taking the sanitiser's output would silently turn every rejected value
 * into a Back button pointing at the Overview.
 */
export function reviewBackHref(from: unknown): string {
  return typeof from === "string" && safeNextPath(from) === from
    ? from
    : REVIEW_BACK_FALLBACK;
}

/**
 * Stamps the current page onto a link into `/review/[id]`.
 *
 * Encoded, because the value is itself a URL with its own query string — the
 * register's filters are the whole reason this exists, and an unencoded `&`
 * would split them off into search params of the detail page. A falsy `from`
 * leaves the href exactly as it was, which is what keeps every existing caller
 * and every link already in the wild behaving as before.
 */
export function withReturnTo(href: string, from?: string | null): string {
  if (!from) return href;
  return `${href}${href.includes("?") ? "&" : "?"}from=${encodeURIComponent(from)}`;
}

/**
 * The URL a server page is currently being rendered at, for `withReturnTo()`.
 *
 * Built from the route plus its own resolved `searchParams`, because that is
 * all a server component has — there is no `window.location`, and
 * `headers()` would hand back the proxy's view rather than the reader's.
 *
 * Repeated params are dropped rather than rebuilt: every filter on every screen
 * that links here is read with a `first()` helper that takes the single string
 * form, so an array is already a value the page itself ignored. Empty strings
 * go too — they are what a cleared filter leaves behind, and carrying them
 * would make Back land on a URL the reader never had.
 */
export function currentUrl(
  pathname: string,
  searchParams: Record<string, string | string[] | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (typeof value !== "string" || value === "") continue;
    params.set(key, value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
