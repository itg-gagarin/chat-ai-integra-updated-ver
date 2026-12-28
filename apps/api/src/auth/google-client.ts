/** The Google OAuth client of this server (GOOGLE_OAUTH_*), or null when it has none. Its presence turns Google sign-in on. */
export function googleClient(): { client_id: string; client_secret: string; redirect_uri: string } | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const redirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
  return clientId && clientSecret && redirectUri ? { client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri } : null;
}
