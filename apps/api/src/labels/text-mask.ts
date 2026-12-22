/**
 * Masks the contact details in a customer's words before they are kept for reuse (manual labels,
 * docs/MANUAL-LABELING-PLAN.md §3.5): phone numbers become `[phone]`, email addresses `[email]`,
 * and links `[link]`. The rest of the text is left as the customer wrote it, because the words are
 * what a labelled example is for.
 *
 * Used for `label_corrections.message_text` now; the classifier's labelled examples (Tahap B) put
 * the same masked text into the prompt. Names are not masked at this stage.
 */

export const MASK_TOKENS = { phone: '[phone]', email: '[email]', link: '[link]' } as const;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;

/** A link with a scheme or a `www.` prefix. Trailing sentence punctuation is not part of it. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'()]+/gi;

/**
 * A bare domain such as `tokopedia.com/toko` or `wa.me/62812…`, on the endings customers actually
 * send. A sentence like "PT. Integra" or a price like "Rp.500" does not end in one of them.
 */
const BARE_DOMAIN = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|id|co|io|me|ly|gl|app|dev|biz|info|site|store|shop|online|xyz|my|sg|link|page)\b(?:\/[^\s<>"'()]*)?/gi;

/**
 * Something that starts like a phone number: `+` and a digit, `(0`, `0`, or `62`, then digits and
 * the separators people type between them. Whether it is one is decided by its digit count below,
 * so a price ("Rp 1.500.000"), a date ("2026-11-04") or a quantity is left alone.
 */
const PHONE_CANDIDATE = /(?<![\w+])(?:\+\s?\d|\(0|0|62)[\d\s().-]*\d/g;

const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

function isPhone(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, '');
  if (candidate.startsWith('+')) return digits.length >= 8 && digits.length <= 15;
  return (digits.startsWith('0') || digits.startsWith('62')) && digits.length >= 9 && digits.length <= 15;
}

function maskLink(match: string): string {
  const trailing = TRAILING_PUNCTUATION.exec(match)?.[0] ?? '';
  return `${MASK_TOKENS.link}${trailing}`;
}

/** The text with every phone number, email address and link replaced by its token. */
export function maskContactDetails(text: string | null | undefined): string {
  if (!text) return '';
  return text
    // Emails first: their domain would otherwise be taken for a link.
    .replace(EMAIL, MASK_TOKENS.email)
    .replace(LINK, maskLink)
    .replace(BARE_DOMAIN, maskLink)
    .replace(PHONE_CANDIDATE, (candidate) => (isPhone(candidate) ? MASK_TOKENS.phone : candidate));
}
