/**
 * The default page size, and the reason it is a default rather than a constant.
 *
 * Fifty is what every audit list, the registry, Pending and the target roster
 * page at, and none of them moves. The leads list pages at FIFTEEN, because a
 * lead row carries seven columns of contact detail that a rep reads one at a
 * time on a phone, where fifty rows is a scroll nobody finishes.
 *
 * ⚠ ADDED AS AN OPTIONAL ARGUMENT, so every existing caller is untouched. The
 * alternative was a second near-identical window function for one screen, and
 * the two would have drifted the first time the page-clamping rule changed —
 * which is the whole reason this one is shared by six callers in the first
 * place.
 */
export const AUDIT_PAGE_SIZE = 50;

export function auditWindow(raw: string | undefined,total: number,size: number = AUDIT_PAGE_SIZE) {
  // A caller passing 0, a negative or a fraction would produce Infinity pages
  // or a NaN range, and the symptom would be an empty list rather than an
  // error. Clamped here so no caller has to remember.
  const per = Number.isSafeInteger(size) && size > 0 ? size : AUDIT_PAGE_SIZE;
  const n = Number(raw);
  const pages = Math.max(1,Math.ceil(total/per));
  const page = Math.min(pages,Number.isSafeInteger(n) && n > 0 ? n : 1);
  return {page,pages,from:(page-1)*per,to:page*per-1};
}
/**
 * The same window, for a list that deliberately does NOT count its total.
 *
 * ⚠ IT RETURNS NO `pages`, AND THAT IS THE POINT. `auditWindow` needs a total
 * to clamp the page and to decide whether there is a next one, and getting that
 * total meant a second `count:'exact'` pass over the whole matching set. On
 * `audit_open_follow_ups` that pass cost an admin as much as the page itself
 * and was what tipped /pending over the hosted statement timeout, so the list
 * asks for ONE ROW MORE than it shows instead: `to` is inclusive, so a caller
 * passing this straight to `.range(from, to)` gets `size + 1` rows back, and
 * the extra one existing IS "there is a next page".
 *
 * THE PAGE IS CLAMPED AT THE BOTTOM ONLY — a zero, a negative, a fraction or a
 * word still becomes 1, exactly as `auditWindow` does, because a stale bookmark
 * must land on a readable answer. It CANNOT be clamped at the top without a
 * total, so `?page=900` on a two-page list returns an empty page rather than
 * the last one. A caller showing this has to say so: a page past the end has no
 * Next (nothing came back) and its Previous is just as empty, so an empty page
 * above page 1 needs a route back to page 1 rather than only a Previous link.
 *
 * Use `auditWindow` wherever the total is wanted ON SCREEN and affordable —
 * the registry, the audit lists, the target roster. Six callers still do.
 */
export function auditPeek(raw: string | undefined,size: number = AUDIT_PAGE_SIZE) {
  const per = Number.isSafeInteger(size) && size > 0 ? size : AUDIT_PAGE_SIZE;
  const n = Number(raw);
  const page = Number.isSafeInteger(n) && n > 0 ? n : 1;
  return {page,size:per,from:(page-1)*per,to:page*per};
}
export function auditHref(base: string,params: Record<string,string>,page: number) {
  return `${base}?${new URLSearchParams({...params,page:String(page)})}`;
}
