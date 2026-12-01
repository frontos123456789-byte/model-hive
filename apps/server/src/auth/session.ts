import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '../types.js';
import { DEV_USER_EMAIL, type ProfileRepository } from '../repositories/profiles.js';
import { googleSignInDecision } from './allowlist.js';

export const SESSION_COOKIE = 'mh_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface SessionPayload {
  userId: string;
  /** Session id; must be present in the profile's `sessions` list to be accepted. */
  sid: string;
  exp: number;
}

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

export function signSession(payload: SessionPayload, secret: string): string {
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function verifySession(token: string, secret: string): SessionPayload | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (typeof payload.sid !== 'string' || !payload.sid) return null;
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sessionCookieOptions(isProduction: boolean): {
  httpOnly: true;
  sameSite: 'lax';
  secure: boolean;
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export function createSessionToken(userId: string, secret: string, sid: string, exp = Date.now() + SESSION_TTL_MS): string {
  return signSession({ userId, sid, exp }, secret);
}

/**
 * Signs the user in on this device: records a new session id on the server
 * and sets the cookie that carries it. Logging out removes that id, so the
 * cookie stops working even if a copy of it was taken.
 */
export async function startSession(
  reply: FastifyReply,
  profiles: ProfileRepository,
  userId: string,
  secret: string,
  isProduction: boolean,
): Promise<void> {
  const sid = randomBytes(18).toString('base64url');
  const exp = Date.now() + SESSION_TTL_MS;
  await profiles.addSession(userId, sid, exp);
  reply.setCookie(SESSION_COOKIE, createSessionToken(userId, secret, sid, exp), sessionCookieOptions(isProduction));
}

/** The verified cookie payload, without checking that the session is still active. */
export function readSession(request: FastifyRequest, secret: string): SessionPayload | null {
  const token = request.cookies[SESSION_COOKIE];
  return token ? verifySession(token, secret) : null;
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export interface SessionAccessRules {
  /** ALLOWED_EMAILS. When set, sessions of accounts removed from it stop working. */
  allowedEmails?: Set<string>;
  isProduction?: boolean;
}

export async function getCurrentUser(
  request: FastifyRequest,
  profiles: ProfileRepository,
  secret: string,
  rules: SessionAccessRules = {},
): Promise<UserProfile | null> {
  const payload = readSession(request, secret);
  if (!payload) return null;
  const profile = await profiles.findById(payload.userId);
  if (!profile) return null;
  // Signed cookies alone are not enough: the session must still be on record,
  // so logout (or "log out everywhere") revokes it immediately.
  const now = Date.now();
  if (!profile.sessions?.some((session) => session.id === payload.sid && session.expiresAt > now)) return null;
  // Sessions are valid for 30 days, so the allowlist is re-checked on every
  // request: removing an email from ALLOWED_EMAILS logs that account out.
  if (rules.allowedEmails) {
    const isLocalDevUser = profile.email === DEV_USER_EMAIL && !rules.isProduction;
    const decision = googleSignInDecision({
      email: profile.email,
      emailVerified: undefined,
      allowed: rules.allowedEmails,
      isProduction: Boolean(rules.isProduction),
    });
    if (decision !== 'ok' && !isLocalDevUser) return null;
  }
  return profile;
}

/**
 * CSRF guard for state-changing requests. Browsers attach an `Origin` header to
 * every POST/PUT/PATCH/DELETE made by `fetch`, so a missing Origin means the
 * request did not come from our own page (or came from a tool that should not
 * be changing data). It is rejected instead of being trusted.
 */
export function isSameOrigin(request: FastifyRequest, allowedOrigins: string[]): boolean {
  const origin = request.headers.origin;
  if (!origin || origin === 'null') return false;
  try {
    const originUrl = new URL(origin);
    const host = request.headers.host;
    if (host && originUrl.host === host) return true;
    return allowedOrigins.includes(`${originUrl.protocol}//${originUrl.host}`);
  } catch {
    return false;
  }
}
