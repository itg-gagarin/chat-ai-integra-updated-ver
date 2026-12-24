import type { ReplyLanguage } from '../prompt/prompt.service';

const ENGLISH = /\b(?:the|you|your|we|our|is|are|and|for|with|thank|thanks|please|would|need|looking|have|this|can|from|hello|company|price|interested)\b/giu;
const INDONESIAN = /\b(?:yang|dan|di|ke|dari|saya|kami|anda|untuk|sudah|akan|terima|kasih|bisa|ada|mau|ingin|pak|bu|kak|selamat|butuh|dengan|apakah|tidak|berapa|halo)\b/giu;

/**
 * The language a conversation is in, for a file that came without a word (2026-12-24): an English
 * customer who sent a drawing used to be answered in Indonesian. Null when nothing was said yet.
 */
export function conversationLanguage(history: readonly string[] | undefined): ReplyLanguage | null {
  const said = (history ?? []).slice(-8).map((line) => line.replace(/^\s*[\p{L} _-]{1,20}:\s*/u, '').replace(/\[[^\]]*\]/g, ' ')).join('\n');
  if ((said.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4) return 'zh';
  const english = said.match(ENGLISH)?.length ?? 0;
  const indonesian = said.match(INDONESIAN)?.length ?? 0;
  if (english === indonesian) return null;
  return english > indonesian ? 'en' : 'id';
}
