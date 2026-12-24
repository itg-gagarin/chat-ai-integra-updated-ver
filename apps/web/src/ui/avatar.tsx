import { MessageCircle, Mail, User } from 'lucide-react';
import { CHANNEL_LABEL, type Channel } from '../channels';
import { cn } from '../lib';
import { avatarTone } from './avatar-tone';
import { contactInitials } from './initials';

/**
 * The round picture in front of a person's name (32px in lists and headers, 28px where space is
 * short, 40px for the sender of a mail): their initials on a colour of their own, so two people are
 * told apart at a glance. `id` (address or number) picks the colour; without it the name does.
 * `channel` adds the WhatsApp or email mark at its corner.
 */
export function Avatar({ name, id, size = 32, channel }: { name: string | null | undefined; id?: string | null; size?: 28 | 32 | 40; channel?: Channel | null }) {
  const tone = avatarTone(id ?? name);
  const initials = contactInitials(name);
  const Icon = channel === 'email' ? Mail : MessageCircle;
  return <span className="relative block shrink-0" style={{ width: size, height: size }}>
    <span aria-hidden="true" style={tone ? { background: `var(--avatar-${tone})`, color: 'var(--avatar-ink)' } : undefined}
      className={cn('grid h-full w-full place-items-center rounded-full font-semibold leading-none', size === 40 ? 'text-body' : 'text-[11px]', !tone && 'bg-subtle text-muted')}>
      {initials === '?' ? <User size={size / 2}/> : initials}
    </span>
    {channel && <span role="img" aria-label={CHANNEL_LABEL[channel]} title={CHANNEL_LABEL[channel]}
      className="absolute -bottom-1 -right-1 grid h-[18px] w-[18px] place-items-center rounded-full border-2 border-card text-card"
      style={{ background: channel === 'email' ? 'var(--file-pdf)' : 'var(--file-sheet)', color: 'var(--file-mark)' }}>
      <Icon size={10} strokeWidth={2.5} aria-hidden="true"/>
    </span>}
  </span>;
}
