import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleLoginService } from './google-login.service';

const NONCE = 'a-browser-nonce-1234';
const CLIENT = 'client.apps.test';
const claims = (over: object = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT, exp: Date.now() / 1000 + 600, email: 'Rina@Integra.test', email_verified: true, hd: 'integra.test', ...over });

/** Google answers with these claims; the list holds `listed`. */
function setup(idClaims: object = claims(), listed: string | null = 'user-1') {
  const body = { id_token: `h.${Buffer.from(JSON.stringify(idClaims)).toString('base64url')}.s` };
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
  vi.stubGlobal('fetch', fetch);
  const auth = { record: vi.fn(), listedForGoogle: vi.fn().mockResolvedValue(listed), loginWithGoogle: vi.fn().mockResolvedValue({ access_token: 't' }) };
  const google = new GoogleLoginService(auth as never);
  const state = new URL(google.authorizationUrl(NONCE)).searchParams.get('state')!;
  return { google, auth, fetch, state };
}

describe('sign in with Google', () => {
  beforeEach(() => {
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', CLIENT); vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 's'); vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'https://x.test/cb'); vi.stubEnv('JWT_SECRET', 'a-long-enough-secret');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('signs in the listed account, once, in the browser that started', async () => {
    const { google, auth, state } = setup();
    expect(google.owns(state)).toBe(true);
    const outcome = await google.complete({ code: 'c', state }, {});
    expect(auth.listedForGoogle).toHaveBeenCalledWith('rina@integra.test', {});
    const { ticket } = outcome as { ticket: string };
    await expect(google.finish(ticket, 'another-browser-nonce', {})).rejects.toThrow();
    await expect(google.finish(ticket, NONCE, {})).resolves.toEqual({ access_token: 't' });
    expect(auth.loginWithGoogle).toHaveBeenCalledWith('user-1', {});
    await expect(google.finish(ticket, NONCE, {})).rejects.toThrow();
  });

  it('gives an account that is not listed no ticket', async () => {
    const { google, state } = setup(claims(), null);
    await expect(google.complete({ code: 'c', state }, {})).resolves.toEqual({ error: 'not_listed', email: 'rina@integra.test' });
  });

  it('believes an address only when Google hosts it', async () => {
    for (const over of [{ hd: undefined }, { email_verified: false }]) {
      const { google, auth, state } = setup(claims(over));
      await expect(google.complete({ code: 'c', state }, {})).resolves.toMatchObject({ error: 'not_verified' });
      expect(auth.listedForGoogle).not.toHaveBeenCalled();
    }
    const { google, state } = setup(claims({ hd: undefined, email: 'someone@gmail.com' }));
    await expect(google.complete({ code: 'c', state }, {})).resolves.toHaveProperty('ticket');
  });

  it('refuses a token meant for another app, or expired', async () => {
    for (const over of [{ aud: 'other' }, { iss: 'https://evil.test' }, { exp: 1 }]) {
      const { google, state } = setup(claims(over));
      await expect(google.complete({ code: 'c', state }, {})).resolves.toEqual({ error: 'failed' });
    }
  });

  it('refuses a forged state or ticket without asking Google', async () => {
    const { google, fetch, state } = setup();
    const forged = `${Buffer.from(JSON.stringify({ key: 'sign_in', nonce: NONCE, exp: Date.now() + 1e6 })).toString('base64url')}.${state.split('.')[1]}`;
    await expect(google.complete({ code: 'c', state: forged }, {})).resolves.toEqual({ error: 'expired' });
    // A state is no ticket, although the same key signed it.
    await expect(google.finish(state, NONCE, {})).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is off without a Google client', () => {
    const { google } = setup();
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', '');
    expect(() => google.authorizationUrl(NONCE)).toThrow();
  });
});
