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
export function auditHref(base: string,params: Record<string,string>,page: number) {
  return `${base}?${new URLSearchParams({...params,page:String(page)})}`;
}
