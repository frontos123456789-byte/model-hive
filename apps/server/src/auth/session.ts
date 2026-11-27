import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '../types.js';
import { DEV_USER_EMAIL, type ProfileRepository } from '../repositories/profiles.js';
import { googleSignInDecision } from './allowlist.js';

export const SESSION_COOKIE = 'mh_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface SessionPayload {
  userId: string;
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

export function createSessionToken(userId: string, secret: string): string {
  return signSession({ userId, exp: Date.now() + SESSION_TTL_MS }, secret);
}

export function setSessionCookie(reply: FastifyReply, userId: string, secret: string, isProduction: boolean): void {
  reply.setCookie(SESSION_COOKIE, createSessionToken(userId, secret), sessionCookieOptions(isProduction));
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
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return null;
  const payload = verifySession(token, secret);
  if (!payload) return null;
  const profile = await profiles.findById(payload.userId);
  if (!profile) return null;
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
