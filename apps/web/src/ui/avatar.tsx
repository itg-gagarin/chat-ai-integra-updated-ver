import { contactInitials } from './initials';

/** The round initials avatar in front of a person's name (32px in lists and headers, 28px where space is short). */
export function Avatar({ name, size = 32 }: { name: string | null | undefined; size?: 28 | 32 }) {
  return <span aria-hidden="true" style={{ width: size, height: size }}
    className="grid shrink-0 place-items-center rounded-full bg-subtle text-[11px] font-semibold leading-none text-muted">
    {contactInitials(name)}
  </span>;
}
