import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IncomingMessageSchema } from '@integra/shared';
import { file, gmail } from '../email/mail-fixtures';
import { GmailApiError, GmailApiService, gmailFileUrl, parseGmailFileUrl } from './gmail-api.service';
import { GmailConnectionService } from './gmail-connection.service';
import { GMAIL_INBOX_KEY, GmailInboxConnection } from './gmail-inbox';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('GmailApiService', () => {
  const inbox = {
    credentials: vi.fn(async () => ({ email: 'info@integra.test', client_id: 'c', client_secret: 's', refresh_token: 'r' })),
    reportAuthFailure: vi.fn(), reportSuccess: vi.fn(),
  };
  let answers: Record<string, () => Response>;
  const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
    const path = Object.keys(answers).find((key) => String(url).includes(key));
    return path ? answers[path]!() : json({ error: { message: 'no such thing' } }, 404);
  });
  const service = () => new GmailApiService(inbox as never);
  beforeEach(() => {
    vi.clearAllMocks();
    answers = { 'oauth2.googleapis.com/token': () => json({ access_token: 'at', expires_in: 3600 }) };
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for added messages since the position, with one access token for many calls', async () => {
    answers['/history?'] = () => json({ history: [{ id: '11', messagesAdded: [{ message: { id: 'm1' } }] }, { id: '12' }], historyId: '15' });
    const api = service();
    expect(await api.history('10')).toEqual({ records: [{ id: '11', message_ids: ['m1'] }, { id: '12', message_ids: [] }], history_id: '15', next: null });
    await api.history('15');
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes('/token'))).toHaveLength(1);
    expect(urls[1]).toContain('startHistoryId=10&historyTypes=messageAdded');
    expect(fetchMock.mock.calls[1]![1]!.headers).toEqual({ Authorization: 'Bearer at' });
  });

  it('tells an expired position from other errors, and a deleted mail from a failed call', async () => {
    await expect(service().history('1')).rejects.toMatchObject({ status: 404 });
    expect(await service().message('gone')).toBeNull();
    answers['/messages/x'] = () => json({ error: { message: 'Rate Limit Exceeded' } }, 403);
    await expect(service().message('x')).rejects.toBeInstanceOf(GmailApiError);
  });

  it('reports a revoked grant to Settings, but not a passing fault', async () => {
    answers['oauth2.googleapis.com/token'] = () => json({ error: 'invalid_grant', error_description: 'Token has been revoked' }, 400);
    await expect(service().profile()).rejects.toThrow('revoked');
    expect(inbox.reportAuthFailure).toHaveBeenCalledTimes(1);
    answers['oauth2.googleapis.com/token'] = () => json({}, 503);
    await expect(service().profile()).rejects.toThrow('503');
    expect(inbox.reportAuthFailure).toHaveBeenCalledTimes(1);
  });

  it('fetches one file by its place in the mail, within the limit', async () => {
    answers['/attachments/a-1'] = () => json({ data: Buffer.from('isi').toString('base64url') });
    answers['/messages/m1?'] = () => json(gmail({ files: [file('1', 'a.pdf', 'application/pdf', 3)] }));
    expect(await service().file(gmailFileUrl('m1', '1'), 100)).toMatchObject({ ok: true, content: Buffer.from('isi'), contentType: 'application/pdf' });
    expect(await service().file(gmailFileUrl('m1', '1'), 2)).toMatchObject({ ok: false, reason: 'too_large' });
    expect(await service().file(gmailFileUrl('m1', '9'), 100)).toMatchObject({ ok: false, reason: 'failed' });
    expect(await service().file('https://evil.test/a', 100)).toMatchObject({ ok: false, reason: 'not_allowed' });
  });

  it('writes file links the worker accepts, and reads only those', () => {
    const url = gmailFileUrl('18c/..', '1.2');
    expect(parseGmailFileUrl(url)).toEqual({ message_id: '18c/..', part_id: '1.2' });
    for (const bad of ['https://x.test/a', 'gmail://message/a', 'gmail://message/a/b/c', null]) expect(parseGmailFileUrl(bad)).toBeNull();
    expect(IncomingMessageSchema.shape.message.safeParse({ type: 'document', media_url: url }).success).toBe(true);
  });
});

describe('two Gmail accounts, one redirect', () => {
  beforeEach(() => {
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'c'); vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 's');
    vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'https://api.integra.test/callback'); vi.stubEnv('JWT_SECRET', 'a-test-jwt-secret-long-enough');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const stateOf = (url: string) => new URL(url).searchParams.get('state')!;

  it('connects a consent only to the account it was asked for', async () => {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [], rowCount: 0 }));
    const sender = new GmailConnectionService({ query } as never);
    const inbox = new GmailInboxConnection({ query } as never);
    const state = stateOf(inbox.authorizationUrl('admin'));
    expect([inbox.owns(state), sender.owns(state)]).toEqual([true, false]);
    expect([inbox.owns(stateOf(sender.authorizationUrl(null))), inbox.owns('junk'), inbox.owns(undefined)]).toEqual([false, false, false]);
    await expect(sender.complete('code', state)).rejects.toThrow('tidak dikenali');

    const claims = Buffer.from(JSON.stringify({ email: 'info@integra.test' })).toString('base64url');
    vi.stubGlobal('fetch', vi.fn(async () => json({ refresh_token: 'r', scope: 'https://mail.google.com/', id_token: `h.${claims}.s` })));
    await inbox.complete('code', state);
    expect(query.mock.calls.find(([sql]) => sql.startsWith('INSERT'))![1]![0]).toBe(GMAIL_INBOX_KEY);
  });
});
