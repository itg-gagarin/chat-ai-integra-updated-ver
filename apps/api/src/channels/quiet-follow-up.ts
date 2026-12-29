import { instant } from '../intake/conversation-session.service';
import type { TurnLabel } from '../intake/conversation-session.service';

/**
 * What a customer writes after they were given the PIC's contact, read by vocabulary (2026-12-24).
 * Found by replaying the real conversations: "baik pak" and every file of a series each got the
 * same acknowledgement, and "ada nomor yang bisa dihubungi?" was told a number cannot be shared.
 */

/** Words an "oke, terima kasih pak" is made of. One word outside the list and it says something. */
const ACKNOWLEDGES = new Set((
  'baik baiklah ok oke okay okey okk okee sip siap siapp noted ya iya yaa iyaa yes yep yup sure alright understood great perfect good nice '
  + 'terima kasih terimakasih trimakasih trima makasih makasi mksh thanks thank thx tks ty you u very much many so banyak sekali '
  + 'sama sm samasama atas untuk dan for the your and infonya informasinya informasi info bantuannya bantuan balasannya responnya respon responsnya '
  + 'feedbacknya feedback arahannya arahan konfirmasinya perhatiannya waktunya kerjasamanya help information reply response time assistance '
  + 'ditunggu tunggu kami saya nunggu menunggu sebentar bentar wait problem no got it that kembali nggih njih mantap '
  + 'pak bapak bpk bu ibu kak ka kakak mas mbak mba min admin sir madam maam bro sis tim team semua all '
  + 'selamat pagi siang sore malam halo hallo hello hi'
).split(' '));
const CHINESE_ACK = /(好的|好|谢谢您?|多谢|感谢|收到|明白了?|了解|知道了|没问题)/g;
const MAX_ACK_WORDS = 10;

export function isBareAcknowledgement(message: string | null | undefined): boolean {
  const text = (message ?? '').trim();
  if (!text || /[?？\[]/.test(text)) return false;
  const words = text.replace(CHINESE_ACK, ' ok ').toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return words.length <= MAX_ACK_WORDS && words.every((word) => ACKNOWLEDGES.has(word));
}

const ASKS_CONTACT = [
  // "ada nomor yang bisa dihubungi", "minta no tlp nya", "boleh minta kontak sales", "ada WA sales nya?"
  /\b(?:ada|minta|mnta|boleh|bisa|berapa|mohon|tolong|dapat|punya|info)\b[^.!?\n]{0,45}\b(?:nomor|nomer|nomo|no|kontak|contact|cp|wa|whatsapp|telepon|telp|tlp|email)(?:nya)?\b/i,
  /\b(?:nomor|nomer|no|kontak|contact)(?:nya)?\b[^.!?\n]{0,30}\b(?:hilang|berapa|mana|yang bisa)\b/i,
  /\b(?:siapa|kemana|ke mana)\b[^.!?\n]{0,25}\b(?:dihubungi|menghubungi|hubungi)\b|\b(?:hubungi|menghubungi)\s+(?:siapa|ke\s?mana)\b/i,
  // "ada yang bisa dikontak kah kak", "siapa yang bisa saya hubungi"
  /\byang\s+(?:bisa|dapat|boleh)\s+(?:saya\s+|kami\s+|aku\s+)?(?:di\s?)?(?:kontak|hubungi|telepon|telpon|telp)\b/i,
  /\b(?:any|have|has|share|give|send|need|get|what(?:'s| is)?|is there|may i|can i|could)\b[^.!?\n]{0,45}\b(?:phone|number|contact|whats\s?app|email address)\b/i,
  /\b(?:how|who|whom)\b[^.!?\n]{0,25}\bcontact\b/i,
  /(?:电话|号码|联系方式|微信|邮箱)/,
];
/** The customer's own number or mail, not a request for ours. */
const GIVES_THEIRS = /\b(?:nomor|nomer|no|wa|email|number|contact)\s+(?:saya|kami|aku)\b|\bmy\s+(?:phone|number|contact|email|whats\s?app)\b/i;

export function asksForContact(message: string | null | undefined): boolean {
  const text = message ?? '';
  return !GIVES_THEIRS.test(text) && ASKS_CONTACT.some((pattern) => pattern.test(text));
}

const ASKS = /[?？]|\b(?:apa|apakah|berapa|brp|kapan|bagaimana|gimana|gmn|dimana|di mana|kenapa|mengapa|siapa|bisa|bisakah|boleh|bolehkah|mohon|tolong|minta|can|could|would|how|when|what|where|why|who|which|please|is there|do you|are you)\b|吗|什么|多少|怎么|请/i;

/** Statements and files after one acknowledgement are passed on without another, this long. */
export const ACKNOWLEDGED_FOR_MS = 60 * 60 * 1000;

/**
 * Whether the assistant already said "received" in this quiet window, and this message asks for
 * nothing: a series of files or remarks reaches the PIC, and the customer is not told so each time.
 */
export function alreadyAcknowledged(message: string, earlier: readonly TurnLabel[], now: Date): boolean {
  if (ASKS.test(message)) return false;
  return earlier.some((turn) => {
    const at = instant(turn.at);
    return turn.label_source === 'conversation' && at !== null && at > now.getTime() - ACKNOWLEDGED_FOR_MS && !isBareAcknowledgement(turn.text);
  });
}

/**
 * How often the assistant answers one matter after a PIC has it (2026-12-29). Every answer from here
 * on can only say that the team has the message, so a customer who keeps writing got the same line
 * without end. The second is the last: it points to the PIC. A person reads the rest.
 */
export const MAX_REPLIES_AFTER_HANDOVER = 2;
/** "Halo" is greeted this often in one conversation. */
export const MAX_GREETINGS = 2;

/** Answers sent since the PIC got the matter, or since a person last gave the conversation back. */
export function repliesAfterHandover(earlier: readonly TurnLabel[], releasedAt?: string | null): number {
  const since = instant(releasedAt) ?? 0;
  return earlier.filter((turn) => turn.label_source === 'conversation' && turn.answered && (instant(turn.at) ?? 0) >= since).length;
}

const ADDS = /[\d@\[]|https?:|\b(?:nama|posisi|melamar|lamar|sebagai|name|position|applied|apply)\b/i;
const MAX_CHASE_WORDS = 12;

/** "Gimana kok belum ada kabar?" once more: the PIC was sent the first one, and this adds nothing to it. */
export function addsNothing(message: string): boolean {
  return !ADDS.test(message) && message.trim().split(/\s+/).length <= MAX_CHASE_WORDS;
}
