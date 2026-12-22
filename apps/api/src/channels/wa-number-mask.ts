/** Keeps the country code and the last two digits: enough to recognise a contact, not to dial it. */
export function maskWaNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6) return '•'.repeat(digits.length || 3);
  return `${digits.slice(0, 4)}${'•'.repeat(Math.max(3, digits.length - 6))}${digits.slice(-2)}`;
}

/**
 * A WhatsApp display name is whatever the sender or the gateway put there, and when the push name
 * is missing that is often the number itself. Any dialable run inside the name is masked the same
 * way as the contact's external id, so the name cannot become a side door for the number.
 */
export function maskDisplayName(value: string | null | undefined): string | null {
  if (!value) return null;
  return value
    .replace(/\S+@s\.whatsapp\.net/gi, (match) => maskWaNumber(match) ?? '•••')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, (match) => maskWaNumber(match) ?? '•••');
}
