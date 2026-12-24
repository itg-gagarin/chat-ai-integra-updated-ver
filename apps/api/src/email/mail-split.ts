/**
 * Splits a mail into what the sender just wrote and the rest: quoted history and signature. The
 * classifier reads the first, the dashboard keeps both. Whenever the split is not certain the whole
 * text is kept as the message: a little history in the classifier's input is better than losing
 * the customer's words.
 */
export interface SplitMail { newest: string; rest: string | null }

/** Beyond this the tail goes to `rest`: a pasted contract is not read word by word by a model. */
export const MAX_NEWEST_CHARS = 8_000;
const MAX_REST_CHARS = 40_000;

const SEPARATOR = /^\s*(-{2,}\s*(original message|pesan asli|pesan asal|原始邮件|回复的原邮件)\s*-{2,}|_{20,})\s*$/i;
const FORWARDED = /^\s*(-{2,}\s*(forwarded message|pesan terusan|pesan yang diteruskan|转发的邮件)\s*-{2,}|begin forwarded message:)/i;
const HEADER_FROM = /^\s*\*?(from|dari|发件人)\s*[:：]\*?\s*\S/i;
const HEADER_NEXT = /^\s*\*?(sent|date|to|subject|dikirim|tanggal|kepada|perihal|subjek|发送时间|日期|收件人|主题)\s*[:：]/i;
const DEVICE_LINE = /^\s*(sent from my |get outlook for |dikirim dari (iphone|ipad|ponsel|perangkat|yahoo)|发自我的)/i;

/** "On Mon, 1 Dec 2026, Budi <b@x.id> wrote:", possibly folded over two or three lines. */
function attributionAt(lines: string[], index: number): boolean {
  const first = lines[index]!.trim();
  if (!/^(on|pada|le|am)\b|^\d{4}[-/年]|^在|^于/i.test(first)) return false;
  let joined = '';
  for (let step = 0; step < 3 && index + step < lines.length; step += 1) {
    joined += ` ${lines[index + step]!.trim()}`;
    if (joined.length > 400) return false;
    if (/\d/.test(joined) && /(wrote|menulis|写道|写到)\s*[:：]\s*$/i.test(joined)) return true;
  }
  return false;
}

function historyStart(lines: string[]): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (SEPARATOR.test(line)) {
      // A bare rule of underscores is Outlook's divider only when a header block follows it.
      if (!/^\s*_/.test(line) || lines.slice(index + 1, index + 4).some((next) => HEADER_FROM.test(next))) return index;
    }
    if (attributionAt(lines, index)) return index;
    if (HEADER_FROM.test(line) && lines.slice(index + 1, index + 5).filter((next) => HEADER_NEXT.test(next)).length >= 2) return index;
    if (/^\s*>/.test(line)) return index;
  }
  return -1;
}

/** Words the sender typed between quoted lines: an answer point by point, which no cut may touch. */
function answersInline(tail: string[]): boolean {
  const firstQuote = tail.findIndex((line) => /^\s*>/.test(line));
  if (firstQuote < 0) return false;
  const after = tail.slice(firstQuote);
  const lastQuote = after.length - 1 - [...after].reverse().findIndex((line) => /^\s*>/.test(line));
  const written = (line: string, index: number) => line.trim() !== '' && !/^\s*>/.test(line) && !attributionAt(after, index);
  return after.some((line, index) => index < lastQuote && written(line, index))
    // Written under the quote rather than above it.
    || after.slice(lastQuote + 1).some((line) => line.trim() !== '' && !/^\s*--\s*$/.test(line) && !DEVICE_LINE.test(line));
}

function signatureStart(lines: string[]): number {
  return lines.findIndex((line, index) => index > 0 && (/^-- ?$/.test(line) || DEVICE_LINE.test(line)));
}

/** Under "Original message" stands plain history, not quoted lines: whatever is quoted further down is older still. */
function plainHistory(lines: string[], cut: number): boolean {
  if (!SEPARATOR.test(lines[cut]!)) return false;
  const first = lines.slice(cut + 1).find((line, index) => line.trim() && !HEADER_FROM.test(line) && !HEADER_NEXT.test(line) && !attributionAt(lines, cut + 1 + index));
  return Boolean(first) && !/^\s*>/.test(first!);
}

export function splitMail(text: string): SplitMail {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const forwarded = lines.findIndex((line) => FORWARDED.test(line));
  let cut = historyStart(lines);
  // Forwarded mail is what the sender wants read, so it is not history.
  if (forwarded >= 0 && (cut < 0 || forwarded <= cut)) cut = -1;
  if (cut >= 0 && !plainHistory(lines, cut) && answersInline(lines.slice(cut))) cut = -1;
  if (cut >= 0 && !lines.slice(0, cut).join('').trim()) cut = -1;

  let end = cut >= 0 ? cut : lines.length;
  if (forwarded < 0) {
    const signature = signatureStart(lines.slice(0, end));
    if (signature > 0 && lines.slice(0, signature).join('').trim()) end = signature;
  }
  let newest = lines.slice(0, end).join('\n').trim();
  let rest = lines.slice(end).join('\n').trim();
  if (newest.length > MAX_NEWEST_CHARS) {
    rest = `${newest.slice(MAX_NEWEST_CHARS)}\n\n${rest}`.trim();
    newest = `${newest.slice(0, MAX_NEWEST_CHARS)}…`;
  }
  return { newest, rest: rest ? rest.slice(0, MAX_REST_CHARS) : null };
}
