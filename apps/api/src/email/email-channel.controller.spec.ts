import { describe, expect, it, vi } from 'vitest';
import { EmailChannelController, EmailChannelSchema } from './email-channel.controller';

const setup = (patch: { inbox?: string | null; sender?: string | null; domains?: string[] } = {}) => {
  let setting: Record<string, unknown> = { mode: 'live', staff_domains: null, categories: { SALES: 'reply' } };
  const inbox = patch.inbox === undefined ? 'info@integra.test' : patch.inbox;
  const channel = { get: vi.fn(async () => setting), save: vi.fn(async (next: Record<string, unknown>, _actor: string | null) => { setting = next; }) };
  const connection = {
    senderEmail: vi.fn(async () => inbox), status: vi.fn(async () => ({ email: inbox })), disconnect: vi.fn(), authorizationUrl: vi.fn(() => 'https://google.test'),
  };
  const sync = { status: vi.fn(async () => ({})), staffDomains: vi.fn(async () => patch.domains ?? ['integra.test']) };
  const controller = new EmailChannelController(channel as never, connection as never, { senderEmail: async () => patch.sender ?? 'forward@integra.test' } as never, sync as never, {} as never, {} as never);
  return { controller, channel, connection };
};
const admin = { user: { sub: 'admin-1' } } as never;

describe('Settings, Email channel', () => {
  it('refuses to switch on without a mailbox, or without knowing who staff are', async () => {
    const body = EmailChannelSchema.parse({ mode: 'read_only', staff_domains: null, categories: {} });
    await expect(setup({ inbox: null }).controller.save(admin, body)).rejects.toThrow('Connect the customer mailbox');
    await expect(setup({ domains: [] }).controller.save(admin, body)).rejects.toThrow('staff domain');
    const { controller, channel } = setup();
    await controller.save(admin, body);
    expect(channel.save).toHaveBeenCalledWith(body, 'admin-1');
  });

  it('switches the channel off before the mailbox is disconnected', async () => {
    const { controller, channel, connection } = setup();
    await controller.disconnect(admin);
    expect(channel.save).toHaveBeenCalledWith(expect.objectContaining({ mode: 'off', categories: { SALES: 'reply' } }), 'admin-1');
    expect(channel.save.mock.invocationCallOrder[0]).toBeLessThan(connection.disconnect.mock.invocationCallOrder[0]!);
  });

  it('says when one account would read its own forwards', async () => {
    expect((await setup({ sender: 'info@integra.test' }).controller.get()).data.shared_with_sender).toBe(true);
    expect((await setup().controller.get()).data.shared_with_sender).toBe(false);
  });

  it('names the domains colleagues write from that a saved list leaves out', async () => {
    const { controller, channel } = setup({ domains: ['integra.test', 'pabrik.test'] });
    expect((await controller.get()).data.staff_domains_missing).toEqual([]);
    channel.get.mockResolvedValue({ mode: 'live', staff_domains: ['integra.test'], categories: {} });
    const sync = (controller as unknown as { sync: { staffDomains: ReturnType<typeof vi.fn> } }).sync;
    sync.staffDomains.mockImplementation(async (setting: { staff_domains: string[] | null }) => setting.staff_domains ?? ['integra.test', 'pabrik.test']);
    expect((await controller.get()).data.staff_domains_missing).toEqual(['pabrik.test']);
  });

  it('cleans the domains, and never lets a public provider be staff', () => {
    const parse = (staff_domains: string[]) => EmailChannelSchema.safeParse({ mode: 'off', staff_domains, categories: {} });
    expect(parse(['@Integra.test', 'integra.test']).data?.staff_domains).toEqual(['integra.test']);
    expect(parse(['gmail.com']).success).toBe(false);
    expect(parse(['integra']).success).toBe(false);
    expect(EmailChannelSchema.safeParse({ mode: 'off', staff_domains: null, categories: { SALES: 'everything' } }).success).toBe(false);
  });
});
