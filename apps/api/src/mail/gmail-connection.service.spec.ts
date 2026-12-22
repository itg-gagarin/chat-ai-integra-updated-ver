import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GMAIL_SENDER_KEY, GMAIL_SMTP_SCOPE, GmailConnectionService } from './gmail-connection.service';

const idToken = (claims: Record<string, unknown>) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;

/** app_settings as one in-memory row, so a stored token can be read back the way the mailer would. */
const settingsTable = () => {
  let row: { value: Record<string, unknown> } | null = null;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith('INSERT INTO app_settings')) row = { value: JSON.parse(values[1] as string) };
    else if (sql.startsWith('DELETE FROM app_settings')) row = null;
    else if (sql.includes("'last_error', $2::text") && row) row = { value: { ...row.value, last_error: values[1], last_error_at: 'now' } };
    else if (sql.includes("value - 'last_error'") && row) {
      const { last_error: _error, last_error_at: _at, ...rest } = row.value;
      row = { value: rest };
    } else if (sql.startsWith('SELECT')) return { rows: row ? [{ ...row, email: 'admin@integra.test' }] : [], rowCount: row ? 1 : 0 };
    return { rows: [], rowCount: 1 };
  });
  return { query, row: () => row };
};

const tokenResponse = (patch: Record<string, unknown> = {}) => new Response(JSON.stringify({
  access_token: 'access', refresh_token: 'refresh-secret', scope: `openid ${GMAIL_SMTP_SCOPE} https://www.googleapis.com/auth/userinfo.email`,
  id_token: idToken({ email: 'Contact@Integra.test', email_verified: true }), ...patch,
}), { status: 200 });

describe('GmailConnectionService', () => {
  beforeEach(() => {
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'client-id.apps.googleusercontent.com');
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'https://api.integra.test/api/v1/settings/gmail/callback');
    vi.stubEnv('JWT_SECRET', 'a-test-jwt-secret-long-enough');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const stateOf = (url: string) => new URL(url).searchParams.get('state')!;

  it('asks Google for an offline grant with the Gmail scope, through the consent screen', () => {
    const url = new URL(new GmailConnectionService(settingsTable() as never).authorizationUrl('admin-1'));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('client-id.apps.googleusercontent.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.integra.test/api/v1/settings/gmail/callback');
    expect(url.searchParams.get('scope')!.split(' ')).toContain(GMAIL_SMTP_SCOPE);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toContain('consent');
  });

  it('stores the refresh token encrypted, and gives it back to the mailer', async () => {
    const table = settingsTable();
    const fetchMock = vi.fn().mockResolvedValue(tokenResponse());
    vi.stubGlobal('fetch', fetchMock);
    const service = new GmailConnectionService(table as never);

    const email = await service.complete('auth-code', stateOf(service.authorizationUrl('admin-1')));

    expect(email).toBe('contact@integra.test');
    const body = fetchMock.mock.calls[0]![1].body as URLSearchParams;
    expect(body.get('code')).toBe('auth-code');
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(JSON.stringify(table.row())).not.toContain('refresh-secret');
    const insert = table.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT'))!;
    expect(insert[1]).toEqual([GMAIL_SENDER_KEY, expect.any(String), 'admin-1']);

    await expect(new GmailConnectionService(table as never).credentials()).resolves.toEqual({
      email: 'contact@integra.test', client_id: 'client-id.apps.googleusercontent.com', client_secret: 'client-secret', refresh_token: 'refresh-secret',
    });
  });

  it('refuses a state it did not sign, or one that has expired', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const service = new GmailConnectionService(settingsTable() as never);
    const state = stateOf(service.authorizationUrl('admin-1'));
    await expect(service.complete('code', `${state.split('.')[0]}.forged`)).rejects.toThrow('tidak dikenali');

    vi.useFakeTimers();
    try {
      const old = stateOf(service.authorizationUrl('admin-1'));
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      await expect(service.complete('code', old)).rejects.toThrow('habis');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a grant without the Gmail scope, since SMTP will not accept it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(tokenResponse({ scope: 'openid email' })));
    const table = settingsTable();
    const service = new GmailConnectionService(table as never);
    await expect(service.complete('code', stateOf(service.authorizationUrl(null)))).rejects.toThrow('tidak dicentang');
    expect(table.row()).toBeNull();
  });

  it('cannot be read back once JWT_SECRET changes, and says what to do', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(tokenResponse()));
    const table = settingsTable();
    const service = new GmailConnectionService(table as never);
    await service.complete('code', stateOf(service.authorizationUrl(null)));

    vi.stubEnv('JWT_SECRET', 'a-different-secret-entirely');
    await expect(new GmailConnectionService(table as never).credentials()).rejects.toThrow('Hubungkan Gmail lagi');
  });

  it('fails the forward with a reason while nothing is connected', async () => {
    await expect(new GmailConnectionService(settingsTable() as never).credentials()).rejects.toThrow('belum dihubungkan');
  });

  it('shows a refused token in Settings until a send works again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(tokenResponse()));
    const table = settingsTable();
    const service = new GmailConnectionService(table as never);
    await service.complete('code', stateOf(service.authorizationUrl(null)));

    await service.reportAuthFailure('SMTP 535: invalid_grant');
    expect(await service.status()).toMatchObject({ connected: true, email: 'contact@integra.test', last_error: 'SMTP 535: invalid_grant' });

    await service.reportSuccess();
    expect((await service.status()).last_error).toBeNull();
  });

  it('disconnects, revokes the grant at Google, and reports itself unconfigured without client settings', async () => {
    const fetchMock = vi.fn().mockResolvedValue(tokenResponse());
    vi.stubGlobal('fetch', fetchMock);
    const table = settingsTable();
    const service = new GmailConnectionService(table as never);
    await service.complete('code', stateOf(service.authorizationUrl(null)));

    await service.disconnect();
    expect(table.row()).toBeNull();
    const revoke = fetchMock.mock.calls.find(([url]) => String(url).includes('/revoke'))!;
    expect((revoke[1].body as URLSearchParams).get('token')).toBe('refresh-secret');

    vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', '');
    expect(await service.status()).toMatchObject({ configured: false, connected: false });
  });
});
