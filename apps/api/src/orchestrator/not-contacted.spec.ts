import { describe, expect, it } from 'vitest';
import type { SessionSnapshot } from '../intake/conversation-session.service';
import { chasesUs, notContacted, notContactedNote, saysNobodyContacted } from './not-contacted';

const session = (patch: Partial<SessionSnapshot>) => ({ status: 'HANDED_OVER', matter: null, carried: null, ...patch }) as SessionSnapshot;

describe('a customer nobody contacted', () => {
  it.each([
    'Sampai sekarang belum ada yang menghubungi saya', 'Pak, saya blm dihubungi', 'tim sales belum menghubungi kami', 'Belum ada kabar ya kak?',
    'tidak ada respon sama sekali', 'Belum ada balasan dari tim Integra', 'No one has contacted me yet', 'Nobody from your team called back',
    'I have not been contacted', "I haven't heard back from you", 'We did not get any response yet', '还没有人联系我', '一直没有回复',
    'kok ngak ada yang menjawab?', 'sales blm telpon saya', 'sampai hari ini masih blm ada feed back', 'Nobody answered me.',
  ])('hears it in "%s"', (text) => expect(saysNobodyContacted(text)).toBe(true));

  it.each([
    'Saya belum menghubungi tim Anda', 'Silakan hubungi saya besok', 'Ada yang bisa dihubungi?', 'Belum ada ukuran pastinya', 'No, thank you for the response',
    'I have not called them', 'Please contact me', 'Tidak perlu dibungkus', 'Terima kasih sudah menghubungi',
  ])('does not hear it in "%s"', (text) => expect(saysNobodyContacted(text)).toBe(false));

  it('leaves applicants and vendors out, by what the conversation is about', () => {
    expect(chasesUs('belum ada kabar', 'JOB', null)).toBe(false);
    expect(chasesUs('belum ada kabar', 'OTHERS', session({ matter: { category: 'JOB' } as never }))).toBe(false);
    expect(chasesUs('belum ada kabar', 'OTHERS', null)).toBe(true);
  });

  it('takes the label of the model only when there was something to chase, and names the date', () => {
    const chasing = { category: 'SALES', flags: ['repeated_chasing'] };
    expect(notContacted('halo??', chasing, null)).toBe(false);
    const waiting = session({ matter: { category: 'SALES', handed_over_at: '2026-11-12T20:00:00.000Z' } as never });
    expect(notContacted('halo??', chasing, waiting)).toBe(true);
    expect(notContactedNote(waiting)).toContain('13 November 2026');
    expect(notContactedNote(null)).not.toContain('Diteruskan sebelumnya');
  });
});
