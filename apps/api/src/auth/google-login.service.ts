import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AuthService, type SignInSource } from './auth.service';
import { googleClient } from './google-client';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const STATE_TTL_MS = 10 * 60 * 1000;
/** From Google's redirect to the page that collects the session: one page load. */
const TICKET_TTL_MS = 60 * 1000;
const GOOGLE_TIMEOUT_MS = 15_000;

interface Signed { key: 'sign_in' | 'sign_in_ticket'; nonce: string; exp: number; sub?: string; jti?: string }
interface IdClaims { iss?: string; aud?: string; exp?: number; email?: string; email_verified?: boolean; hd?: string }
/** What the login page is told, in its own words: `not_listed` names the account that was used. */
export type GoogleOutcome = { ticket: string } | { error: 'cancelled' | 'not_listed' | 'not_verified' | 'expired' | 'failed'; email?: string };

/**
 * Sign in with Google. Google only says who the person is; `admin_users` says whether they may
 * come in and what they see, so an account nobody added is refused whatever its domain.
 *
 * It shares the OAuth client and the redirect URI of the Gmail connection (GmailController's
 * callback hands over what `owns` recognises), so nothing new has to be registered at Google.
 *
 * `nonce` is made by the browser that starts and is asked for again when it collects the session.
 * A link prepared by someone else therefore cannot sign a person in to that someone's account.
 */
@Injectable()
export class GoogleLoginService {
  private readonly logger = new Logger(GoogleLoginService.name);
  private readonly used = new Map<string, number>();

  constructor(private readonly auth: AuthService) {}

  authorizationUrl(nonce: string): string {
    const client = googleClient();
    if (!client) throw new ServiceUnavailableException('Login Google belum disiapkan di server');
    return `${AUTHORIZE_URL}?${new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: client.redirect_uri,
      response_type: 'code',
      scope: 'openid email',
      prompt: 'select_account',
      state: this.sign({ key: 'sign_in', nonce, exp: Date.now() + STATE_TTL_MS }),
    })}`;
  }

  /** Whether a redirect from Google answers a sign-in. Only picks the handler; `complete` verifies. */
  owns(state: string | undefined): boolean {
    try {
      return (JSON.parse(Buffer.from((state ?? '').split('.')[0]!, 'base64url').toString('utf8')) as Signed).key === 'sign_in';
    } catch {
      return false;
    }
  }

  async complete(input: { code?: string; state?: string; error?: string }, source: SignInSource): Promise<GoogleOutcome> {
    const state = this.verify(input.state, 'sign_in');
    if (!state) return { error: 'expired' };
    if (input.error) return { error: input.error === 'access_denied' ? 'cancelled' : 'failed' };
    if (!input.code) return { error: 'failed' };
    let claims: IdClaims;
    try {
      claims = await this.identity(input.code);
    } catch (cause) {
      this.logger.warn(`Google sign-in failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      return { error: 'failed' };
    }
    const email = claims.email!.toLowerCase();
    // Google vouches for an address only when it hosts it: Gmail, or a company on Google Workspace (`hd`).
    // Anyone can put another address on a Google account, and keep it after leaving that company.
    if (claims.email_verified !== true || !(claims.hd || email.endsWith('@gmail.com'))) {
      await this.auth.record(email, 'google', 'not_verified', source);
      return { error: 'not_verified', email };
    }
    const id = await this.auth.listedForGoogle(email, source);
    if (!id) return { error: 'not_listed', email };
    return { ticket: this.sign({ key: 'sign_in_ticket', sub: id, nonce: state.nonce, exp: Date.now() + TICKET_TTL_MS, jti: randomBytes(12).toString('base64url') }) };
  }

  /** Swaps the ticket for a session, once, in the browser that started. */
  async finish(ticket: string, nonce: string, source: SignInSource) {
    const payload = this.verify(ticket, 'sign_in_ticket');
    const now = Date.now();
    for (const [key, exp] of this.used) if (exp < now) this.used.delete(key);
    if (!payload?.sub || !payload.jti || payload.nonce !== nonce || this.used.has(payload.jti)) {
      throw new UnauthorizedException('Login Google kedaluwarsa. Coba lagi.');
    }
    this.used.set(payload.jti, payload.exp);
    return this.auth.loginWithGoogle(payload.sub, source);
  }

  /** Read without a signature check, which OpenID Connect allows for a token taken straight from Google's endpoint over TLS. */
  private async identity(code: string): Promise<IdClaims> {
    const client = googleClient();
    if (!client) throw new Error('GOOGLE_OAUTH_* is not configured');
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, ...client, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({})) as { id_token?: string; error?: string };
    if (!response.ok || !body.id_token) throw new Error(`token endpoint answered ${body.error ?? response.status}`);
    const claims = JSON.parse(Buffer.from(body.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as IdClaims;
    const issuer = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
    if (!issuer || claims.aud !== client.client_id || !claims.exp || claims.exp * 1000 < Date.now() || !claims.email) throw new Error('unexpected id token');
    return claims;
  }

  private mac(body: string): Buffer {
    const base = process.env.JWT_SECRET;
    if (!base) throw new ServiceUnavailableException('JWT_SECRET is not configured');
    return createHmac('sha256', createHash('sha256').update(`google-sign-in:${base}`).digest()).update(body).digest();
  }

  private sign(payload: Signed): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.mac(body).toString('base64url')}`;
  }

  private verify(value: string | undefined, key: Signed['key']): Signed | null {
    const [body, signature] = (value ?? '').split('.');
    if (!body || !signature) return null;
    const expected = this.mac(body);
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Signed;
    return payload.key === key && payload.exp > Date.now() ? payload : null;
  }
}
