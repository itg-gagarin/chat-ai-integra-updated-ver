import { displayNumber, isEmailContact } from './wa-number-mask';

/**
 * The sender of a conversation in a confidential category (the Confidential switch in Category
 * routing) is shown to nobody by name or number: not in the list, the thread, an export or the
 * email to the PIC. A super admin can look one up, which is recorded (identity_views).
 *
 * What the system adds is hidden for certain. What somebody typed is searched for the sender's own
 * name, number and address only; anything else they wrote about themselves stays readable.
 */
export interface ContactIdentity { display_name: string | null; external_id: string | null }

const HIDDEN = '•••';
/** Shorter names are too likely to be part of another word or somebody else's name. */
const MIN_NAME = 5;

/** How the sender is shown instead: enough of the number to tell two conversations apart. */
export function hiddenContact(contact: Pick<ContactIdentity, 'external_id'>): { display_name: string; external_id: string } {
  const digits = isEmailContact(contact.external_id) ? '' : (displayNumber(contact.external_id) ?? '').replace(/\D/g, '');
  if (digits.length < 8) return { display_name: 'Pelapor', external_id: HIDDEN };
  return { display_name: `Pelapor ${digits.slice(-4)}`, external_id: `••••${digits.slice(-4)}` };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Takes the sender's own name, number and address out of a text. */
export function identityScrubber(contact: ContactIdentity, alsoCalled: ReadonlyArray<string | null | undefined> = []): (text: string) => string {
  const patterns: RegExp[] = [];
  const id = displayNumber(contact.external_id);
  if (id && isEmailContact(id)) patterns.push(new RegExp(escape(id), 'gi'));
  const digits = id && !isEmailContact(id) ? id.replace(/\D/g, '') : '';
  if (digits.length >= 8) {
    // 62812…, +62 812-…, 0812…: the same number however it is written.
    const own = digits.replace(/^62/, '');
    patterns.push(new RegExp(`(?<!\\d)(?:\\+?62[\\s.()-]*|0)?${[...own].join('[\\s.()-]*')}(?!\\d)`, 'g'));
  }
  for (const name of new Set([contact.display_name, ...alsoCalled].map((entry) => entry?.trim() ?? ''))) {
    if (name.length >= MIN_NAME && /\p{L}/u.test(name)) patterns.push(new RegExp(`(?<![\\p{L}\\d])${escape(name).replace(/\s+/g, '\\s+')}(?![\\p{L}\\d])`, 'giu'));
  }
  return (text) => patterns.reduce((result, pattern) => result.replace(pattern, HIDDEN), text);
}

/** "Hello Diana," as the system opens an email, without the name. */
export function namelessGreeting(text: string): string {
  return text.replace(/^(\s*(?:halo|hai|hello|hi|dear))\s+[^,\n]{1,60},/i, '$1,').replace(/^\s*[^，\n]{1,60}，您好：/, '您好：');
}

/** Every text inside a value, scrubbed. Links stay whole, or they would no longer open. */
export function scrubDeep<T>(value: T, scrub: (text: string) => string): T {
  if (typeof value === 'string') return scrub(value) as T;
  if (Array.isArray(value)) return value.map((entry) => scrubDeep(entry, scrub)) as T;
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === 'file_link' ? entry : scrubDeep(entry, scrub)])) as T;
}
