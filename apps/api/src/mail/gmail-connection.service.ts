import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';

export const GMAIL_SENDER_KEY = 'gmail_sender';

/** Full Gmail access is the only scope Google accepts for SMTP with XOAUTH2. */
export const GMAIL_SMTP_SCOPE = 'https://mail.google.com/';
const SCOPES = ['openid', 'email', GMAIL_SMTP_SCOPE];

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
/** Long enough to log in and click through Google's consent screen, short enough to be useless if leaked. */
const STATE_TTL_MS = 10 * 60 * 1000;
/** How long the stored token is trusted in memory before it is read again. */
const REFRESH_MS = 30_000;
const GOOGLE_TIMEOUT_MS = 15_000;

/** What the mailer needs to log in to smtp.gmail.com as the connected account. */
export interface GmailCredentials {
  email: string;
  client_id: string;
  client_secret: string;
  refresh_token: string;
}

export interface GmailSenderStatus {
  /** GOOGLE_OAUTH_* are set on the server, so connecting is possible at all. */
  configured: boolean;
  redirect_uri: string | null;
  connected: boolean;
  email: string | null;
  connected_at: string | null;
  connected_by_email: string | null;
  /** The last time Gmail refused the stored token. Cleared by the next send that works. */
  last_error: string | null;
  last_error_at: string | null;
}

interface StoredConnection {
  email: string;
  /** AES-256-GCM, as iv.tag.ciphertext in base64url. Never sent to the browser. */
  refresh_token: string;
  connected_at: string;
  last_error?: string | null;
  last_error_at?: string | null;
}

interface StatePayload { sub: string | null; exp: number; nonce: string; key?: string }

/**
 * The Gmail account PIC forwards are sent from, connected from Settings with Google's consent
 * screen (2026-10-22) instead of a password: Google accepts no password for SMTP without 2-Step
 * Verification, and an OAuth grant can be revoked from the account without touching its password.
 *
 * The client id and secret come from the environment (a Google Cloud OAuth client of type Web
 * application). The refresh token the consent produces is stored encrypted in app_settings under a
 * key derived from JWT_SECRET, so a database dump alone cannot send mail. Rotating JWT_SECRET
 * therefore means connecting Gmail again.
 */
@Injectable()
export class GmailConnectionService {
  protected readonly settingKey: string = GMAIL_SENDER_KEY;
  protected readonly missingMessage: string = 'Gmail pengirim belum dihubungkan. Hubungkan di Settings → Email pengirim forward.';
  private readonly logger = new Logger(GmailConnectionService.name);
  private cached: { at: number; value: StoredConnection | null } | null = null;

  constructor(private readonly database: DatabaseService) {}

  async status(): Promise<GmailSenderStatus> {
    const client = this.client();
    const row = (await this.database.query<{ value: StoredConnection; email: string | null }>(
      `SELECT s.value, a.email FROM app_settings s LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1`,
      [this.settingKey],
    )).rows[0];
    const stored = row?.value ?? null;
    return {
      configured: Boolean(client),
      redirect_uri: client?.redirect_uri ?? null,
      connected: Boolean(stored?.refresh_token),
      email: stored?.email ?? null,
      connected_at: stored?.connected_at ?? null,
      connected_by_email: row?.email ?? null,
      last_error: stored?.last_error ?? null,
      last_error_at: stored?.last_error_at ?? null,
    };
  }

  /** Where the browser goes to ask Google for consent. The state ties the answer to this admin. */
  authorizationUrl(actorId: string | null): string {
    const client = this.requireClient();
    const params = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: client.redirect_uri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      // offline + consent: Google only hands out a refresh token when it shows the consent screen.
      access_type: 'offline',
      prompt: 'consent select_account',
      state: this.signState({ sub: actorId, exp: Date.now() + STATE_TTL_MS, nonce: randomBytes(12).toString('base64url'), key: this.settingKey }),
    });
    return `${AUTHORIZE_URL}?${params}`;
  }

  /** Google's answer: swaps the code for a refresh token and stores it. Returns the account connected. */
  async complete(code: string, state: string): Promise<string> {
    const client = this.requireClient();
    const payload = this.verifyState(state);
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: client.client_id, client_secret: client.client_secret,
        redirect_uri: client.redirect_uri, grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({})) as { refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };
    if (!response.ok) throw new BadRequestException(`Google menolak kode otorisasi: ${body.error_description ?? body.error ?? response.status}`);
    // Google's consent screen lets a person untick a scope. Without this one SMTP will not work.
    if (!body.scope?.split(' ').includes(GMAIL_SMTP_SCOPE)) {
      throw new BadRequestException('Izin "baca, tulis, kirim email" tidak dicentang di layar persetujuan Google. Hubungkan lagi dan centang semua izin.');
    }
    if (!body.refresh_token) throw new BadRequestException('Google tidak memberi refresh token. Hubungkan lagi.');
    const email = this.emailFromIdToken(body.id_token);

    const previous = await this.stored();
    const value: StoredConnection = { email, refresh_token: this.encrypt(body.refresh_token), connected_at: new Date().toISOString() };
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [this.settingKey, JSON.stringify(value), payload.sub],
    );
    this.cached = { at: Date.now(), value };
    // The grant it replaces would otherwise stay valid on the old account, unseen.
    if (previous) void this.revoke(previous.refresh_token);
    this.logger.log(JSON.stringify({ event: `${this.settingKey}_connected`, email }));
    return email;
  }

  async disconnect(): Promise<void> {
    const previous = await this.stored();
    await this.database.query(`DELETE FROM app_settings WHERE key = $1`, [this.settingKey]);
    this.cached = { at: Date.now(), value: null };
    if (previous) await this.revoke(previous.refresh_token);
    this.logger.log(JSON.stringify({ event: `${this.settingKey}_disconnected`, email: previous?.email ?? null }));
  }

  /** What the mailer logs in with. Throws when nothing is connected, so the forward fails visibly. */
  async credentials(): Promise<GmailCredentials> {
    const client = this.client();
    if (!client) throw new ServiceUnavailableException('GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET belum diisi di server');
    const stored = await this.storedCached();
    if (!stored) throw new ServiceUnavailableException(this.missingMessage);
    return { email: stored.email, client_id: client.client_id, client_secret: client.client_secret, refresh_token: this.decrypt(stored.refresh_token) };
  }

  /** The connected address, or null. Never throws: used to name the sender even in development. */
  async senderEmail(): Promise<string | null> {
    try {
      return (await this.storedCached())?.email ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Gmail refused the token: revoked, expired, or the account's password changed. Recorded so
   * Settings can say "connect again" instead of every forward failing in silence.
   */
  async reportAuthFailure(message: string): Promise<void> {
    await this.database.query(
      `UPDATE app_settings SET value = value || jsonb_build_object('last_error', $2::text, 'last_error_at', now()::text) WHERE key = $1`,
      [this.settingKey, message.slice(0, 300)],
    );
    this.cached = null;
  }

  /** A send went through; a stale error from before must not keep alarming anyone. */
  async reportSuccess(): Promise<void> {
    if (!(await this.storedCached())?.last_error) return;
    await this.database.query(`UPDATE app_settings SET value = value - 'last_error' - 'last_error_at' WHERE key = $1`, [this.settingKey]);
    this.cached = null;
  }

  /** Whether a state from Google's redirect was made by this connection. Only picks the handler; `complete` verifies it. */
  owns(state: string | undefined): boolean {
    try {
      const payload = JSON.parse(Buffer.from((state ?? '').split('.')[0]!, 'base64url').toString('utf8')) as StatePayload;
      return (payload.key ?? GMAIL_SENDER_KEY) === this.settingKey;
    } catch {
      return false;
    }
  }

  // --- internals ---------------------------------------------------------------------------

  private client(): { client_id: string; client_secret: string; redirect_uri: string } | null {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    const redirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
    return clientId && clientSecret && redirectUri ? { client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri } : null;
  }

  private requireClient() {
    const client = this.client();
    if (!client) throw new ServiceUnavailableException('GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET dan GOOGLE_OAUTH_REDIRECT_URI belum diisi di server');
    return client;
  }

  private async stored(): Promise<StoredConnection | null> {
    const row = (await this.database.query<{ value: StoredConnection }>(`SELECT value FROM app_settings WHERE key = $1`, [this.settingKey])).rows[0];
    return row?.value?.refresh_token ? row.value : null;
  }

  private async storedCached(): Promise<StoredConnection | null> {
    if (this.cached && Date.now() - this.cached.at < REFRESH_MS) return this.cached.value;
    const value = await this.stored();
    this.cached = { at: Date.now(), value };
    return value;
  }

  /** Best effort: the grant is gone from our side either way. */
  private async revoke(encrypted: string): Promise<void> {
    try {
      await fetch(REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: this.decrypt(encrypted) }),
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(`Could not revoke the old Gmail grant: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * The id token came straight from Google's token endpoint over TLS in exchange for our own
   * code and secret, which is the case OpenID Connect allows to be read without a signature check.
   */
  private emailFromIdToken(idToken: string | undefined): string {
    try {
      const claims = JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString('utf8')) as { email?: string; email_verified?: boolean };
      if (claims.email && claims.email_verified !== false) return claims.email.toLowerCase();
    } catch { /* falls through */ }
    throw new BadRequestException('Google tidak menyebutkan alamat email akun ini. Hubungkan lagi.');
  }

  private secret(purpose: string): Buffer {
    const base = process.env.JWT_SECRET;
    if (!base) throw new ServiceUnavailableException('JWT_SECRET is not configured');
    return createHash('sha256').update(`${purpose}:${base}`).digest();
  }

  private signState(payload: StatePayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', this.secret('gmail-oauth-state')).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  private verifyState(state: string): StatePayload {
    const [body, signature] = state.split('.');
    const expected = body ? createHmac('sha256', this.secret('gmail-oauth-state')).update(body).digest() : null;
    const given = signature ? Buffer.from(signature, 'base64url') : null;
    if (!expected || !given || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new BadRequestException('Permintaan dari Google tidak dikenali. Mulai lagi dari Settings.');
    }
    const payload = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as StatePayload;
    // A consent given for one account must not end up connected as the other.
    if ((payload.key ?? GMAIL_SENDER_KEY) !== this.settingKey) throw new BadRequestException('Permintaan dari Google tidak dikenali. Mulai lagi dari Settings.');
    if (payload.exp < Date.now()) throw new BadRequestException('Waktu persetujuan Google habis. Mulai lagi dari Settings.');
    return payload;
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.secret('gmail-refresh-token'), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
  }

  private decrypt(stored: string): string {
    try {
      const [iv, tag, data] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
      const decipher = createDecipheriv('aes-256-gcm', this.secret('gmail-refresh-token'), iv!);
      decipher.setAuthTag(tag!);
      return Buffer.concat([decipher.update(data!), decipher.final()]).toString('utf8');
    } catch {
      throw new ServiceUnavailableException('Token Gmail tidak bisa dibuka (JWT_SECRET berubah?). Hubungkan Gmail lagi di Settings.');
    }
  }
}
