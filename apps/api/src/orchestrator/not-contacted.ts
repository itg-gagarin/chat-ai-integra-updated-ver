import type { SessionSnapshot } from '../intake/conversation-session.service';

/**
 * A customer who says nobody has contacted them (docs/AI-QUALITY-PLAN.md, step 2). The words are
 * matched here, because the model filed most of these as a new, ordinary message. The model's own
 * label `repeated_chasing` counts only once there was something to chase.
 */
const NOT = '\\b(?:belum|blm|blum|tidak|tdk|ga|gak|gk|nggak|nggk|ngga|ngak)\\s+(?:(?:pernah|juga|ada|adanya|dapat|mendapat(?:kan)?|terima|menerima|yang|yg|satu|pun|tim|sales|orang|pihak|integra|dari|kami|saya|di)\\s+){0,4}';
const SAYS_NOBODY = [
  // "belum dihubungi", "tidak ada kabar", "belum ada balasan", "belum direspon".
  new RegExp(`${NOT}(?:di\\s?hubungi|kabar(?:nya)?|respon(?:s|nya)?|di\\s?respon|balasan(?:nya)?|jawaban(?:nya)?|feed\\s?back|di\\s?balas|(?:di\\s?)?follow\\s?up|tindak\\s?lanjut(?:nya)?|ditindaklanjuti)\\b`, 'i'),
  // "belum ada yang menghubungi saya", but not "saya belum menghubungi".
  new RegExp(`(?<!\\b(?:saya|kami|aku)\\s+)${NOT}(?:menghubungi|hubungi|merespon|membalas|menjawab|jawab|menelepon|menelpon|telepon|telpon|telp)\\b`, 'i'),
  /\b(?:nobody|no\s?one|none of you)\b[^.?!\n]{0,40}\b(?:contact(?:ed)?|call(?:ed)?|repl(?:y|ied)|respond(?:ed)?|follow(?:ed)?|got(?:ten)? back|reached|answer(?:ed)?)\b/i,
  /\b(?:haven'?t|have not|hasn'?t|has not|never|not|wasn'?t|was not)\s+(?:yet\s+)?(?:been|being)\s+(?:contacted|called|answered|followed up)\b/i,
  /\b(?:haven'?t|have not|never|not|didn'?t|did not|no)\s+(?:(?:yet|ever|get|gotten|got|received?|had|any|a|an)\s+){0,4}(?:heard (?:back|from|anything)|(?:reply|response|answer|follow[- ]?up|call back)\s+(?:yet|so far|from|back|until))\b/i,
  /(?:还没|没有|没|一直没)(?:有)?(?:任何)?(?:人)?(?:来)?(?:联系|回复|答复|消息)/,
];

export function saysNobodyContacted(message: string): boolean {
  return SAYS_NOBODY.some((pattern) => pattern.test(message));
}

/** An applicant or a vendor waiting for an answer is not a customer nobody called: forwarded as ever, not marked urgent. */
const NOT_URGENT: readonly string[] = ['JOB', 'SUPPLIER'];

/** An applicant or a vendor asking where their answer is, and nothing worse: no complaint, no other warning label. */
export function waitsPatiently(category: string, read: { flags?: readonly string[] | null; is_complaint?: boolean }): boolean {
  return NOT_URGENT.includes(category) && !read.is_complaint && Boolean(read.flags?.length) && read.flags!.every((flag) => flag === 'repeated_chasing');
}

/** What this message is about: the conversation's matter once it has one. */
export function chasesUs(message: string, category: string, session: SessionSnapshot | null): boolean {
  return saysNobodyContacted(message) && !NOT_URGENT.includes(session?.matter?.category ?? category);
}

/** When the customer's enquiry went to a person, or last closed: null when they never wrote before. */
export function waitingSince(session: SessionSnapshot | null): string | null {
  return session?.matter?.handed_over_at ?? session?.carried?.last_message_at ?? null;
}

export function notContacted(message: string, read: { category: string; flags?: readonly string[] | null }, session: SessionSnapshot | null): boolean {
  if (chasesUs(message, read.category, session)) return true;
  return Boolean(read.flags?.includes('repeated_chasing') && waitingSince(session)) && !NOT_URGENT.includes(read.category);
}

/** What the PIC reads first. In Indonesian, like the rest of the forward. */
export function notContactedNote(session: SessionSnapshot | null): string {
  const since = waitingSince(session);
  const date = since ? new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(since)) : null;
  return `MENDESAK: pelanggan menyampaikan belum ada yang menghubungi.${date ? ` Diteruskan sebelumnya: ${date}.` : ''} Mohon dihubungi hari ini.`;
}
