/** How many `--avatar-n` colours index.css has. */
const TONES = 8;

/**
 * The colour of somebody's initials: the same person always gets the same one, whatever screen they
 * are on. Pass what does not change about them (address or number) before a name, which can.
 */
export function avatarTone(key: string | null | undefined): number | null {
  const text = key?.trim().toLowerCase();
  if (!text) return null;
  let hash = 0;
  for (const letter of text) hash = (hash * 31 + letter.codePointAt(0)!) >>> 0;
  return (hash % TONES) + 1;
}
