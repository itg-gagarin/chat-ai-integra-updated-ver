/** Up to `span` page numbers around the current one, kept inside 1–`pages`: page 9 of 10 gives 6–10. */
export function pageWindow(page: number, pages: number, span = 5): number[] {
  const first = Math.max(1, Math.min(page - Math.floor(span / 2), pages - span + 1));
  return Array.from({ length: Math.min(span, pages) }, (_, index) => first + index);
}
