export type Pic = {
  id: string; category: string; routing_key: string; name: string;
  wa_number: string; email: string | null; contact_share: ContactShare; priority: number; active: boolean; usable: boolean;
};

/** Which of a PIC's details the customer is given in the auto-reply. */
export type ContactShare = 'both' | 'whatsapp' | 'email';

export const CONTACT_SHARE_LABEL: Record<ContactShare, string> = {
  both: 'WhatsApp and email', whatsapp: 'WhatsApp only', email: 'Email only',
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
  /** `misconduct`: the confidential HR team misconduct reports go to (HR_MISCONDUCT). */
  kind: 'general' | 'product' | 'misconduct' | 'archived' | 'unknown';
  /** False for archived or unrecognised desks — visible as history, never offered for new work. */
  assignable: boolean;
  usable_pic_count: number;
};

export type PicResponse = { data: Pic[]; destinations: Destination[] };

export const CATEGORIES = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'] as const;

export const CATEGORY_LABEL: Record<string, string> = {
  SALES: 'Sales', HR: 'Human resources', SUPPLIER: 'Supplier offers',
  JOB: 'Jobs and internships', EXIM: 'Export and import', OTHERS: 'Others',
};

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

export const ROLE_LABEL: Record<PicRole, string> = {
  primary: 'Main', backup: 'Backup', inactive: 'Inactive', invalid: 'Number not valid',
};
