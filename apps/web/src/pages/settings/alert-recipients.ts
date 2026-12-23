/**
 * The form side of Settings → Email sender → Alert recipients. Mirrors the server's
 * AlertRecipientsSchema (apps/api/src/observability/alert-recipients.service.ts), which uses the
 * forward copies' address rules, so this uses the forward copies' pattern and limit too.
 */
import { FORWARD_RECIPIENT_PATTERN, MAX_FORWARD_RECIPIENTS, normalizeAddress } from './forward-recipients.ts';
import { t } from '../../i18n/t.ts';

export const MAX_ALERT_RECIPIENTS = MAX_FORWARD_RECIPIENTS;

export interface AlertRecipientsSetting {
  recipients: string[];
  updated_at: string | null;
  updated_by_email: string | null;
  /** The server's ALERTS_ENABLED switch, read-only here. */
  alerts_enabled: boolean;
}

/** Why `raw` cannot be added to the list, or null when it can. The server's messages, word for word. */
export function alertAddressProblem(raw: string, list: string[]): string | null {
  const address = normalizeAddress(raw);
  if (!address) return t('Enter an email address');
  if (address.length > 254 || !FORWARD_RECIPIENT_PATTERN.test(address)) return t('{0} is not a valid email address', address);
  if (list.includes(address)) return t('Already in the list');
  if (list.length >= MAX_ALERT_RECIPIENTS) return t('Add at most {0} alert addresses', MAX_ALERT_RECIPIENTS);
  return null;
}

export function sameAddresses(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((address, index) => address === b[index]);
}

/** A 400 from the server as one line, or null when the body carries no issues. */
export function alertServerProblem(body: unknown): string | null {
  const issues = (body as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues)) return null;
  const messages = issues
    .map((issue) => (issue as { message?: unknown } | null)?.message)
    .filter((message): message is string => typeof message === 'string');
  return messages.length ? messages.join(' ') : null;
}
