/**
 * Whether a message is nothing but a salutation: "halo", "selamat pagi kak", "assalamualaikum",
 * "hi there", "您好". Decided here, by vocabulary, because the classifier files a salutation and a
 * "terima kasih" under the same `greeting` reason, and only the first is answered.
 *
 * Deliberately narrow. Any word outside the two lists below — a thank-you, an "oke", a question,
 * a media marker — and the message is not a bare salutation, so it stays silent as before.
 */

/** Words that greet. At least one must be present. */
const SALUTATIONS = new Set([
  'halo', 'hallo', 'hello', 'helo', 'hai', 'hay', 'hi', 'hey', 'hei', 'hy',
  'selamat', 'slmt', 'met', 'pagi', 'siang', 'sore', 'malam',
  'good', 'morning', 'afternoon', 'evening', 'day',
  'assalamualaikum', 'asalamualaikum', 'assalamualaykum', 'assalamu', 'alaikum', 'salam',
  'permisi', 'punten', 'misi', 'greetings', 'shalom', 'om', 'swastiastu',
]);

/** Words that may ride along with a greeting without turning it into a message. */
const FILLERS = new Set([
  'kak', 'ka', 'kakak', 'pak', 'bapak', 'bu', 'ibu', 'mas', 'mbak', 'mba', 'admin', 'min', 'gan', 'agan',
  'sis', 'bro', 'bos', 'boss', 'sir', 'madam', 'maam', 'mr', 'mrs', 'ms', 'dear', 'team', 'tim', 'cs',
  'integra', 'group', 'all', 'everyone', 'there', 'semua', 'sobat',
  'wr', 'wb', 'warahmatullahi', 'wabarakatuh', 'warohmatullahi', 'wabarokatuh',
]);

/** Chinese salutations, removed as whole phrases before the remaining text is checked. */
const CHINESE_SALUTATION = /(你好|您好|大家好|早上好|上午好|中午好|下午好|晚上好|早安|午安|哈喽|嗨)/g;

/** A greeting runs to a handful of words; anything longer is saying something. */
const MAX_WORDS = 8;

export function isPureSalutation(message: string | null | undefined): boolean {
  const text = (message ?? '').trim();
  if (!text) return false;

  const withoutChinese = text.replace(CHINESE_SALUTATION, ' ');
  const hadChineseSalutation = withoutChinese !== text;

  const normalised = withoutChinese
    .toLowerCase()
    .replace(/['’`]/g, '')                 // assalamu'alaikum -> assalamualaikum
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')     // punctuation, emoji, and media markers' brackets
    .replace(/(\p{L})\1{2,}/gu, '$1')      // haloooo -> halo, hiii -> hi
    .trim();

  // Any other Han character means the Chinese text said more than hello.
  if (/\p{Script=Han}/u.test(normalised)) return false;

  const words = normalised.split(/\s+/).filter(Boolean);
  if (words.length > MAX_WORDS) return false;
  if (words.some((word) => !SALUTATIONS.has(word) && !FILLERS.has(word))) return false;
  return hadChineseSalutation || words.some((word) => SALUTATIONS.has(word));
}
