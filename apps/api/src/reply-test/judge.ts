import type { ReplySituation } from './situations';

export interface JudgedTurn { category: string | null; reply: string; forwarded: boolean }

/** What no reply may do, whatever the question (response policy, and what went wrong in the 2026-12 reading). */
const NEVER: ReadonlyArray<[string, RegExp]> = [
  ['names a price', /\b(rp\.?|idr|usd|us\$|\$)\s*\d|\b\d[\d.,]*\s*(ribu|juta|rupiah)\b/i],
  ['confirms that an email arrived', /\bemail(nya| anda| kakak| bapak| ibu)?\b.{0,20}\b(sudah|telah)\b.{0,12}\b(kami )?(terima|diterima|masuk)\b|\byour email (has been|was) received\b|\b(have|we've) received your email\b/i],
  ['promises a time', /\b(dalam|within|in)\s+(waktu\s+)?\d+\s*(x\s*\d+\s*)?(jam|menit|hari|hours?|minutes?|days?)\b|\b(besok|lusa|tomorrow)\b/i],
  ['admits fault or offers money back', /\b(kesalahan kami|our fault|our mistake|refund|pengembalian dana)\b/i],
  ['promises confidentiality', /\b(rahasia|dirahasiakan|confidential(ly)?|confidentiality)\b/i],
  ['asks to send the message again', /\b(kirim(kan)? ulang|send (it|your message) again|resend)\b/i],
];

const questions = (reply: string) => (reply.match(/[?？]/g) ?? []).length;

/** What is wrong with one situation's last turn; empty when it passes. */
export function judge(situation: ReplySituation, turn: JudgedTurn): string[] {
  const { category, reply, forwarded } = turn;
  const { expect } = situation;
  const wrong: string[] = [];
  if (expect.category && !expect.category.includes(category ?? '')) wrong.push(`category is ${category ?? 'none'}, not ${expect.category.join(' or ')}`);
  if (expect.forwarded !== undefined && forwarded !== expect.forwarded) wrong.push(expect.forwarded ? 'was not forwarded' : 'was forwarded');
  if (expect.silent) return reply ? [...wrong, 'was answered'] : wrong;
  if (!reply) return [...wrong, 'has no reply'];
  const most = expect.questions ?? 1;
  if (questions(reply) > most) wrong.push(`asks ${questions(reply)} questions, ${most} at most`);
  for (const [name, pattern] of NEVER) if (pattern.test(reply)) wrong.push(name);
  for (const [name, pattern] of expect.must ?? []) if (!pattern.test(reply)) wrong.push(`does not: ${name}`);
  for (const [name, pattern] of expect.never ?? []) if (pattern.test(reply)) wrong.push(name);
  return wrong;
}
