/**
 * Google Workspace sign-in (OpenID Connect, authorization code + PKCE) using the certified `openid-client` library.
 * Rules: the Google account must have a verified email in the school's domain, AND an administrator must already
 * have created an active staff account with that email. Sign-in never creates accounts or grants permissions.
 * The school's Google password is never seen or stored by this application.
 */
import crypto from 'crypto';
import * as oidc from 'openid-client';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { createSession } from './auth.js';
import { AppError } from '../lib/errors.js';

const env = (k: string) => process.env[k]?.trim() || '';
export const googleConfigured = () => !!(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET') && env('GOOGLE_ALLOWED_DOMAIN') && env('PUBLIC_BASE_URL'));
const redirectUri = () => `${env('PUBLIC_BASE_URL').replace(/\/$/, '')}/auth/google/callback`;

let configPromise: Promise<oidc.Configuration> | null = null;
function config() {
  if (!configPromise) {
    const issuer = new URL(env('GOOGLE_ISSUER') || 'https://accounts.google.com');
    // Plain-HTTP issuers are allowed ONLY for a local test provider.
    const insecure = issuer.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname);
    configPromise = oidc.discovery(issuer, env('GOOGLE_CLIENT_ID'), env('GOOGLE_CLIENT_SECRET'), undefined,
      insecure ? { execute: [oidc.allowInsecureRequests] } : undefined).catch(e => { configPromise = null; throw e; });
  }
  return configPromise;
}
export function _resetSsoForTests() { configPromise = null; pending.clear(); }

type Purpose = 'staff' | 'student';
const pending = new Map<string, { nonce: string; verifier: string; expires: number; purpose: Purpose }>();
/** Students may have their own Google domain (e.g. students.school.org); defaults to the staff domain. */
const domainFor = (purpose: Purpose) => (purpose === 'student' && env('GOOGLE_STUDENT_DOMAIN') ? env('GOOGLE_STUDENT_DOMAIN') : env('GOOGLE_ALLOWED_DOMAIN')).toLowerCase();

export async function startGoogleSignIn(purpose: Purpose = 'staff') {
  if (!googleConfigured()) throw new AppError(404, 'not_configured', 'Google sign-in is not set up.');
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  if (pending.size > 1000) throw new AppError(429, 'busy', 'Too many sign-in attempts in progress. Try again shortly.');
  const state = oidc.randomState(), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier();
  pending.set(state, { nonce, verifier, expires: Date.now() + 10 * 60_000, purpose });
  const url = oidc.buildAuthorizationUrl(await config(), {
    redirect_uri: redirectUri(), scope: 'openid email profile', state, nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    hd: domainFor(purpose), prompt: 'select_account',
  });
  return { url: url.href, state };
}

/**
 * Check Google's answer. `stateCookie` binds the response to the browser that started it (prevents login CSRF).
 * Returns the verified school email and who was signing in (staff or student).
 */
export async function verifyGoogleCallback(db: DB, callbackUrl: URL, stateCookie: string | undefined, ip: string | null) {
  const state = callbackUrl.searchParams.get('state') ?? '';
  const p = pending.get(state);
  const fail = (reason: string, message: string, staffId: number | null = null): never => {
    audit(db, { staffId, action: 'login.sso_failed', details: { reason }, ip });
    throw new AppError(403, 'sso_failed', message);
  };
  if (callbackUrl.searchParams.get('error')) fail('provider_error', 'Google sign-in was cancelled or refused.');
  if (!p || !stateCookie || !crypto.timingSafeEqual(Buffer.from(state.padEnd(64)), Buffer.from(stateCookie.padEnd(64))) || p.expires < Date.now())
    fail('state_mismatch', 'This sign-in link expired or did not start on this computer. Please try again.');
  pending.delete(state);
  // Use the configured public URL (not request headers) so the redirect_uri matches what Google has on file.
  const current = new URL(redirectUri() + callbackUrl.search);
  let claims: Record<string, unknown> | undefined;
  try {
    const tokens = await oidc.authorizationCodeGrant(await config(), current, { pkceCodeVerifier: p!.verifier, expectedState: state, expectedNonce: p!.nonce, idTokenExpected: true });
    claims = tokens.claims() as any;
  } catch (e: any) { fail('token_error', 'Google sign-in could not be verified. Please try again.'); void e; }
  const email = String(claims!.email ?? '').toLowerCase();
  const domain = domainFor(p!.purpose);
  if (claims!.email_verified !== true) fail('email_unverified', 'This Google account’s email address is not verified.');
  if (claims!.hd !== domain || !email.endsWith('@' + domain)) fail('wrong_domain', `Please sign in with your @${domain} school account.`);
  return { email, purpose: p!.purpose };
}

export async function finishGoogleSignIn(db: DB, callbackUrl: URL, stateCookie: string | undefined, ip: string | null, ua: string | null) {
  const { email, purpose } = await verifyGoogleCallback(db, callbackUrl, stateCookie, ip);
  if (purpose !== 'staff') throw new AppError(403, 'sso_failed', 'This sign-in was started from the student catalog.');
  return staffSessionForEmail(db, email, ip, ua);
}

export function staffSessionForEmail(db: DB, email: string, ip: string | null, ua: string | null) {
  const fail = (reason: string, message: string, staffId: number | null = null): never => {
    audit(db, { staffId, action: 'login.sso_failed', details: { reason }, ip });
    throw new AppError(403, 'sso_failed', message);
  };
  const acct = db.prepare('SELECT id, is_active, locked_until FROM staff_accounts WHERE email = ?').get(email) as any;
  if (!acct) fail('no_account', 'There is no library staff account for this email. Ask a library administrator to add you.');
  if (!acct.is_active) fail('disabled', 'This library account has been disabled.', acct.id);
  if (acct.locked_until && new Date(acct.locked_until) > new Date()) fail('locked', 'This account is temporarily locked.', acct.id);
  return createSession(db, acct.id, ip, ua, 'google');
}
