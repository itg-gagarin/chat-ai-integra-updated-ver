import { t } from '../../i18n/t.ts';
/**
 * The form side of Settings → Email sender → Forward copies. Mirrors the server's
 * ForwardRecipientsSchema (apps/api/src/mail/forward-recipients.service.ts): the same pattern,
 * the same limit, the same messages, so the form refuses exactly what the server would.
 */

export type RecipientList = 'cc' | 'bcc';

export type ForwardRecipients = { cc: string[]; bcc: string[] };

/** Per list, as on the server. */
export const MAX_FORWARD_RECIPIENTS = 20;

/** Matches a trimmed, lower-cased address; identical to the server's pattern. */
export const FORWARD_RECIPIENT_PATTERN = /^(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/;

export const LIST_NAME: Record<RecipientList, string> = { cc: 'CC', bcc: 'BCC' };

export function normalizeAddress(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Why `raw` cannot be added to `list`, or null when it can. `lists` holds both lists as they are
 * in the form now, so an address already in the other one is refused, as the server refuses it.
 */
export function addressProblem(raw: string, list: RecipientList, lists: ForwardRecipients): string | null {
  const address = normalizeAddress(raw);
  const other: RecipientList = list === 'cc' ? 'bcc' : 'cc';
  if (!address) return t('Enter an email address');
  if (address.length > 254 || !FORWARD_RECIPIENT_PATTERN.test(address)) return t('{0} is not a valid email address', address);
  if (lists[list].includes(address)) return t('Already in {0}', LIST_NAME[list]);
  if (lists[other].includes(address)) return t('Already in {0}. An address can be in CC or BCC, not both.', LIST_NAME[other]);
  if (lists[list].length >= MAX_FORWARD_RECIPIENTS) return t('Add at most {0} {1} addresses', MAX_FORWARD_RECIPIENTS, LIST_NAME[list]);
  return null;
}

export function sameRecipients(a: ForwardRecipients, b: ForwardRecipients): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((address, index) => address === y[index]);
  return same(a.cc, b.cc) && same(a.bcc, b.bcc);
}

/**
 * A 400 from the server, sorted onto the list each issue belongs to (`cc.3` → CC). Anything that
 * names neither list is returned under `other`, so it is still shown somewhere.
 */
export function serverProblems(body: unknown): Partial<Record<RecipientList | 'other', string>> {
  const issues = (body as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues)) return {};
  const problems: Partial<Record<RecipientList | 'other', string>> = {};
  for (const issue of issues) {
    const { path, message } = (issue ?? {}) as { path?: unknown; message?: unknown };
    if (typeof message !== 'string') continue;
    const head = typeof path === 'string' ? path.split('.')[0] : '';
    const key: RecipientList | 'other' = head === 'cc' || head === 'bcc' ? head : 'other';
    problems[key] = problems[key] ? `${problems[key]} ${message}` : message;
  }
  return problems;
}
