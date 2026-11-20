import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '../types.js';
import type { ProfileRepository } from '../repositories/profiles.js';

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

export async function getCurrentUser(
  request: FastifyRequest,
  profiles: ProfileRepository,
  secret: string,
): Promise<UserProfile | null> {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return null;
  const payload = verifySession(token, secret);
  if (!payload) return null;
  return profiles.findById(payload.userId);
}

export function isSameOrigin(request: FastifyRequest, allowedOrigins: string[]): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const host = request.headers.host;
    if (host && originUrl.host === host) return true;
    return allowedOrigins.includes(`${originUrl.protocol}//${originUrl.host}`);
  } catch {
    return false;
  }
}
