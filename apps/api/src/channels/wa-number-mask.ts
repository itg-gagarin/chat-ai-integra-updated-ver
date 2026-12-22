/** Keeps the country code and the last two digits: enough to recognise a contact, not to dial it. */
export function maskWaNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6) return '•'.repeat(digits.length || 3);
  return `${digits.slice(0, 4)}${'•'.repeat(Math.max(3, digits.length - 6))}${digits.slice(-2)}`;
}

/** The number as the dashboard shows it: in full, without WhatsApp's address suffix. */
export function displayNumber(value: string | null | undefined): string | null {
  return value?.split('@')[0]?.trim() || null;
}
