/** Two letters for an avatar: the first letters of the first two words. "?" when there are none. */
export function contactInitials(name: string | null | undefined): string {
  const letters = (name ?? '').split(/\s+/).map((word) => word.match(/\p{L}/u)?.[0] ?? '').filter(Boolean);
  return letters.slice(0, 2).join('').toUpperCase() || '?';
}
