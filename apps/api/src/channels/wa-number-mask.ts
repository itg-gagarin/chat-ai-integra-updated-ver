/** Keeps the country code and the last two digits: enough to recognise a contact, not to dial it. */
export function maskWaNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6) return '•'.repeat(digits.length || 3);
  return `${digits.slice(0, 4)}${'•'.repeat(Math.max(3, digits.length - 6))}${digits.slice(-2)}`;
}

const WHATSAPP_DOMAINS = ['s.whatsapp.net', 'c.us', 'g.us', 'lid'];

/** A customer who writes by email: the address is the identity, where a WhatsApp id only carries a suffix. */
export function isEmailContact(value: string | null | undefined): boolean {
  const domain = value?.split('@')[1]?.trim().toLowerCase();
  return Boolean(domain) && domain!.includes('.') && !WHATSAPP_DOMAINS.includes(domain!);
}

/** The contact as the dashboard shows it: the number in full, without WhatsApp's address suffix, or the email address. */
export function displayNumber(value: string | null | undefined): string | null {
  if (isEmailContact(value)) return value!.trim();
  return value?.split('@')[0]?.trim() || null;
}
