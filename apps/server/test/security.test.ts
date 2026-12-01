import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { googleSignInDecision, parseAllowedEmails } from '../src/auth/allowlist.js';
import { RateLimiter } from '../src/http/rateLimit.js';
import { createSessionToken, getCurrentUser, signSession, type SessionPayload } from '../src/auth/session.js';
import type { ProfileRepository } from '../src/repositories/profiles.js';
import type { FastifyRequest } from 'fastify';

// ── Pure units ──────────────────────────────────────────────────────────────

describe('ALLOWED_EMAILS parsing and decision', () => {
  const allowed = parseAllowedEmails(' Owner@Example.com, friend@example.com ,,');

  it('parses a comma-separated, case-insensitive list', () => {
    expect([...allowed]).toEqual(['owner@example.com', 'friend@example.com']);
    expect(parseAllowedEmails(undefined).size).toBe(0);
    expect(parseAllowedEmails(' , ').size).toBe(0);
  });

  it('allows listed emails in any letter case', () => {
    expect(googleSignInDecision({ email: 'OWNER@example.COM', emailVerified: true, allowed, isProduction: true })).toBe('ok');
  });

  it('refuses emails that are not on the list', () => {
    expect(googleSignInDecision({ email: 'stranger@gmail.com', emailVerified: true, allowed, isProduction: true })).toBe(
      'email_not_allowed',
    );
  });

  it('refuses unverified Google emails', () => {
    expect(googleSignInDecision({ email: 'owner@example.com', emailVerified: false, allowed, isProduction: true })).toBe(
      'email_unverified',
    );
  });

  it('fails closed in production when the list is empty, stays open for local dev', () => {
    const empty = new Set<string>();
    expect(googleSignInDecision({ email: 'a@b.c', emailVerified: true, allowed: empty, isProduction: true })).toBe('allowlist_empty');
    expect(googleSignInDecision({ email: 'a@b.c', emailVerified: true, allowed: empty, isProduction: false })).toBe('ok');
  });
});

describe('RateLimiter', () => {
  it('allows max requests per window, then blocks until the window resets', () => {
    let now = 1_000;
    const limiter = new RateLimiter(2, 60_000, () => now);
    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('a').allowed).toBe(true);
    const third = limiter.hit('a');
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBe(60);
    expect(limiter.hit('b').allowed).toBe(true); // other keys are independent
    now += 60_000;
    expect(limiter.hit('a').allowed).toBe(true);
    limiter.stop();
  });

  it('treats max <= 0 as "no limit"', () => {
    const limiter = new RateLimiter(0, 60_000);
    for (let i = 0; i < 50; i++) expect(limiter.hit('x').allowed).toBe(true);
    limiter.stop();
  });
});


describe('existing sessions follow ALLOWED_EMAILS', () => {
  const secret = 's'.repeat(40);
  const profiles = {
    findById: async (id: string) =>
      id === 'u1'
        ? { id: 'u1', email: 'old-friend@example.com', sessions: [{ id: 'sid1', expiresAt: Date.now() + 60_000 }] }
        : null,
  } as unknown as ProfileRepository;
  const request = { cookies: { mh_session: createSessionToken('u1', secret, 'sid1') } } as unknown as FastifyRequest;

  it('logs out an account whose email was removed from the list', async () => {
    const stillAllowed = await getCurrentUser(request, profiles, secret, {
      allowedEmails: parseAllowedEmails('old-friend@example.com'),
      isProduction: true,
    });
    expect(stillAllowed?.id).toBe('u1');
    const removed = await getCurrentUser(request, profiles, secret, {
      allowedEmails: parseAllowedEmails('owner@example.com'),
      isProduction: true,
    });
    expect(removed).toBeNull();
  });

  it('rejects a validly signed cookie whose session is not on record', async () => {
    const revoked = { cookies: { mh_session: createSessionToken('u1', secret, 'gone') } } as unknown as FastifyRequest;
    expect(await getCurrentUser(revoked, profiles, secret)).toBeNull();
  });

  it('rejects old cookies without a session id', async () => {
    const legacy = { cookies: { mh_session: signSession({ userId: 'u1', exp: Date.now() + 60_000 } as SessionPayload, secret) } };
    expect(await getCurrentUser(legacy as unknown as FastifyRequest, profiles, secret)).toBeNull();
  });
});

describe('static preview CSP', () => {
  it('sandboxes the document even when opened outside the iframe', async () => {
    // Imported lazily: the module reads env at import time, after beforeAll sets it.
    const { previewCsp } = await import('../src/preview/routes.js');
    const csp = previewCsp('localhost:8787');
    expect(csp.split('; ')[0]).toBe('sandbox allow-scripts');
    expect(csp).not.toMatch(/allow-same-origin/);
    expect(csp).toContain("connect-src 'none'");
  });
});

// ── HTTP level (real Fastify app, in-memory requests) ────────────────────────

const ORIGIN = 'http://localhost:8787';
const dataDir = mkdtempSync(join(tmpdir(), 'mh-security-'));
type App = Awaited<ReturnType<typeof import('../src/app.js').buildApp>>['app'];
let app: App;

function cookieFrom(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  const session = list.find((value) => String(value).startsWith('mh_session='));
  return session ? String(session).split(';')[0]! : '';
}

beforeAll(async () => {
  // env.ts reads process.env once at import time, so configure before importing the app.
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    DEV_AUTH: 'true',
    MOCK_PROVIDER: 'true',
    SANDBOX_MODE: 'off',
    APP_URL: ORIGIN,
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    ALLOWED_EMAILS: 'Owner@Example.com, friend@example.com',
    RATE_LIMIT_HEALTH_PER_MIN: '3',
    RATE_LIMIT_CHAT_PER_MIN: '2',
    RATE_LIMIT_CODE_PER_HOUR: '2',
  });
  const { buildApp } = await import('../src/app.js');
  ({ app } = await buildApp());
  await app.ready();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function devLogin(): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/dev', headers: { origin: ORIGIN } });
  expect(response.statusCode).toBe(200);
  return cookieFrom(response);
}

describe('logged-out requests', () => {
  it('get 401 on private endpoints', async () => {
    for (const url of ['/api/auth/me', '/api/chat/sessions', '/api/code/projects', '/api/models']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(401);
    }
    const post = await app.inject({ method: 'POST', url: '/api/chat/sessions', headers: { origin: ORIGIN }, payload: {} });
    expect(post.statusCode).toBe(401);
  });
});

describe('CSRF Origin check on mutating /api requests', () => {
  it('rejects a missing Origin with 403', async () => {
    const cookie = await devLogin();
    const response = await app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie }, payload: { theme: 'dark' } });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('BAD_ORIGIN');
  });

  it('rejects a foreign or malformed Origin with 403', async () => {
    const cookie = await devLogin();
    for (const origin of ['https://evil.example', 'null', 'not a url']) {
      const response = await app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie, origin }, payload: { theme: 'dark' } });
      expect(response.statusCode, origin).toBe(403);
    }
  });

  it('accepts our own Origin', async () => {
    const cookie = await devLogin();
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { cookie, origin: ORIGIN },
      payload: { theme: 'dark' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('does not affect GET requests without Origin', async () => {
    const cookie = await devLogin();
    const response = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(response.statusCode).toBe(200);
  });
});

describe('server-side session revocation', () => {
  it('logout makes the same cookie stop working', async () => {
    const cookie = await devLogin();
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, origin: ORIGIN } });
    expect(logout.statusCode).toBe(200);
    // A copy of the cookie kept after logout is rejected.
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it('logout on one device keeps the others signed in', async () => {
    const first = await devLogin();
    const second = await devLogin();
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: first, origin: ORIGIN } });
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: second } })).statusCode).toBe(200);
  });

  it('logout-all signs out every device', async () => {
    const first = await devLogin();
    const second = await devLogin();
    const response = await app.inject({ method: 'POST', url: '/api/auth/logout-all', headers: { cookie: first, origin: ORIGIN } });
    expect(response.statusCode).toBe(200);
    for (const cookie of [first, second]) {
      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    }
  });

  it('logout-all needs a valid session', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/logout-all', headers: { origin: ORIGIN } });
    expect(response.statusCode).toBe(401);
  });
});

describe('Google sign-in allowlist (end to end with a fake Google)', () => {
  async function signInAs(email: string) {
    const start = await app.inject({ method: 'GET', url: '/api/auth/google' });
    expect(start.statusCode).toBe(302);
    const state = new URL(String(start.headers.location)).searchParams.get('state');
    expect(state).toBeTruthy();
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'fake-token' }), { status: 200 });
      }
      if (url.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(JSON.stringify({ email, email_verified: true, name: 'Test' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });
    try {
      return await app.inject({ method: 'GET', url: `/api/auth/google/callback?code=abc&state=${state}` });
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it('refuses an email that is not on ALLOWED_EMAILS and sets no session', async () => {
    const response = await signInAs('stranger@gmail.com');
    expect(response.statusCode).toBe(302);
    expect(String(response.headers.location)).toMatch(/\/login\?error=email_not_allowed$/);
    expect(cookieFrom(response)).toBe('');
  });

  it('lets an allowlisted email in, regardless of letter case', async () => {
    const response = await signInAs('OWNER@example.com');
    expect(response.statusCode).toBe(302);
    expect(String(response.headers.location)).toMatch(/\/chat$/);
    const cookie = cookieFrom(response);
    expect(cookie).toMatch(/^mh_session=/);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
  });
});

describe('public health endpoint', () => {
  it('only exposes ok and modelsReady', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.1' });
    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json()).sort()).toEqual(['modelsReady', 'ok']);
  });

  it('is rate limited per IP', async () => {
    const ip = '10.0.0.2';
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: 'GET', url: '/api/health', remoteAddress: ip })).statusCode).toBe(200);
    }
    const blocked = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: ip });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect((await app.inject({ method: 'GET', url: '/api/health/stream', remoteAddress: ip })).statusCode).toBe(429);
    // Another IP is not affected.
    expect((await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.3' })).statusCode).toBe(200);
  });
});

describe('per-user limits on expensive actions', () => {
  it('limits chat messages per user', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    // Empty messages are rejected (400) but still count, so no model is called here.
    for (let i = 0; i < 2; i++) {
      const response = await app.inject({ method: 'POST', url: '/api/chat/sessions/x/messages', headers, payload: { content: '' } });
      expect(response.statusCode).toBe(400);
    }
    const blocked = await app.inject({ method: 'POST', url: '/api/chat/sessions/x/messages', headers, payload: { content: '' } });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('RATE_LIMITED');
  });

  it('limits new Code Mode projects per user', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    for (let i = 0; i < 2; i++) {
      const response = await app.inject({ method: 'POST', url: '/api/code/projects', headers, payload: { brief: 'x' } });
      expect(response.statusCode).toBe(400);
    }
    const blocked = await app.inject({ method: 'POST', url: '/api/code/projects', headers, payload: { brief: 'x' } });
    expect(blocked.statusCode).toBe(429);
  });
});
