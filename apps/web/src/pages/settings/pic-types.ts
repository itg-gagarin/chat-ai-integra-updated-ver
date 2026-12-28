import { t } from '../../i18n/t.ts';
export type Pic = {
  id: string; category: string; routing_key: string; name: string;
  wa_number: string; email: string | null; contact_share: ContactShare; priority: number; active: boolean; usable: boolean;
  /** The account they sign in with. */
  login_id?: string | null;
};

/** Which of a PIC's details the customer is given in the auto-reply. */
export type ContactShare = 'both' | 'whatsapp' | 'email';

export const CONTACT_SHARE_LABEL: Record<ContactShare, string> = {
  both: t('WhatsApp and email'), whatsapp: t('WhatsApp only'), email: t('Email only'),
};

/**
 * The contact line the customer would read, built the way the API builds it from the default
 * Indonesian template. A policy may word the line differently; what is shared does not change.
 * The sentence stays Indonesian on purpose: it is the customer's text, not dashboard copy.
 */
export function contactPreview(name: string, waNumber: string, email: string, share: ContactShare): string {
  const who = name.trim() || 'Nama PIC';
  const number = waNumber.trim() || '628…';
  const mail = email.trim();
  if (share === 'email' && mail) return `Kontak PIC kami: ${who} - ${mail}`;
  const line = `Kontak PIC kami: ${who} - ${number}`;
  return share !== 'whatsapp' && mail ? `${line} - ${mail}` : line;
}

/** One option in the destination picker, as the API describes it. */
export type Destination = {
  routing_key: string;
  category: string;
  product_code: string | null;
  label: string;
  /** `misconduct`: the confidential HR team misconduct reports go to until Internal audit is live (HR_MISCONDUCT). `project`: Sales enquiries for a building project that came by email. */
  kind: 'general' | 'product' | 'project' | 'misconduct' | 'archived' | 'unknown';
  /** False for archived or unrecognised desks — visible as history, never offered for new work. */
  assignable: boolean;
  usable_pic_count: number;
};

export type PicResponse = { data: Pic[]; destinations: Destination[] };

/** Mirrors isUsableWaNumber on the API so the warning shows before saving, not after. */
export function looksUsable(waNumber: string) {
  if (/(x{3,}|y{3,}|n{3,}|tbd)/i.test(waNumber)) return false;
  return waNumber.replace(/\D/g, '').length >= 8;
}

/** Mirrors the database check from migration 016: loose on purpose, it catches typos. */
export function looksLikeEmail(email: string) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
}

export const digitsOf = (waNumber: string) => waNumber.replace(/\D/g, '');

/** PICs on one desk in the order a message tries them. */
export function deskOrder(pics: Pic[]) {
  return [...pics].sort((left, right) => left.priority - right.priority || left.name.localeCompare(right.name));
}

export type PicRole = 'primary' | 'backup' | 'inactive' | 'invalid';

/** "Main" is the first PIC a message would actually reach on its desk. */
export function roleOf(pic: Pic, desk: Pic[]): PicRole {
  if (!pic.active) return 'inactive';
  if (!pic.usable) return 'invalid';
  const first = deskOrder(desk).find((candidate) => candidate.active && candidate.usable);
  return first?.id === pic.id ? 'primary' : 'backup';
}

/** One person with every team they are on. Stored as a row per team, which is what routing reads. */
export interface Person { key: string; name: string; wa_number: string; email: string | null; contact_share: ContactShare; rows: Pic[] }

/**
 * The same name and number is the same person. A number alone is not enough: a team may share one
 * phone. Rows keep the order they come in, and so do the people, by their first team.
 */
export function peopleOf(pics: readonly Pic[]): Person[] {
  const people = new Map<string, Person>();
  for (const pic of pics) {
    let key = `${pic.name.trim().toLowerCase()}|${digitsOf(pic.wa_number) || pic.wa_number}`;
    // Twice on one team is two entries, however alike: one save could not keep both.
    if (people.get(key)?.rows.some((row) => row.routing_key === pic.routing_key)) key = pic.id;
    const person = people.get(key);
    if (person) { person.rows.push(pic); person.email ??= pic.email; }
    else people.set(key, { key, name: pic.name, wa_number: pic.wa_number, email: pic.email, contact_share: pic.contact_share ?? 'both', rows: [pic] });
  }
  return [...people.values()];
}

/** The account of a PIC: the one they are connected to, or one that only has the same email. */
export function loginOf<A extends { id: string; email: string }>(person: Person, accounts: readonly A[]): { account: A; connected: boolean } | null {
  const linked = accounts.find((account) => person.rows.some((row) => row.login_id === account.id));
  if (linked) return { account: linked, connected: true };
  const email = person.email?.trim().toLowerCase();
  const same = email ? accounts.find((account) => account.email.toLowerCase() === email) : undefined;
  return same ? { account: same, connected: false } : null;
}

/** OTHERS is no department, so a PIC only there has nothing a login could be limited to. */
export const canHaveLogin = (person: Person) => Boolean(person.email) && person.rows.some((row) => row.category !== 'OTHERS');

export const ROLE_LABEL: Record<PicRole, string> = {
  primary: t('Main'), backup: t('Backup'), inactive: t('Inactive'), invalid: t('Number not valid'),
};
