import { randomBytes, createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../env.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import type { UserProfile } from '../types.js';
import { clearSessionCookie, getCurrentUser, readSession, startSession } from './session.js';
import { googleSignInDecision } from './allowlist.js';

interface OAuthState {
  codeVerifier: string;
  expiresAt: number;
}

const stateStore = new Map<string, OAuthState>();

setInterval(() => {
  const now = Date.now();
  for (const [state, value] of stateStore) {
    if (value.expiresAt < now) stateStore.delete(state);
  }
}, 60_000).unref();

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function frontendBase(): string {
  return config.isProduction ? config.appUrl : config.webOrigin;
}

function publicProfile(profile: UserProfile) {
  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    avatarUrl: profile.avatarUrl,
    stylePrompt: profile.stylePrompt,
    theme: profile.theme,
    mcp: profile.mcp,
    createdAt: profile.createdAt,
  };
}

export function registerAuthRoutes(app: FastifyInstance, profiles: ProfileRepository): void {
  app.get('/api/auth/config', async () => ({
    googleConfigured: config.google.configured,
    devAuth: config.devAuth && !config.isProduction,
    mockProvider: config.mockProvider,
    appName: 'ModelHive',
  }));

  app.get('/api/auth/google', async (request, reply) => {
    if (!config.google.configured) {
      return reply.redirect(`${frontendBase()}/login?error=google_not_configured`);
    }
    if (config.isProduction && config.allowedEmails.size === 0) {
      // Fail closed: without an allowlist anyone with a Google account could
      // spend the server's API keys.
      return reply.redirect(`${frontendBase()}/login?error=allowlist_empty`);
    }
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(48).toString('base64url');
    stateStore.set(state, { codeVerifier, expiresAt: Date.now() + 10 * 60_000 });
    const params = new URLSearchParams({
      client_id: config.google.clientId,
      redirect_uri: `${config.appUrl}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: pkceChallenge(codeVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
      access_type: 'online',
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  app.get('/api/auth/google/callback', async (request, reply) => {
    const query = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).safeParse(request.query);
    if (!query.success) return reply.redirect(`${frontendBase()}/login?error=oauth_bad_request`);
    if (query.data.error) return reply.redirect(`${frontendBase()}/login?error=${encodeURIComponent(query.data.error)}`);
    const stateValue = query.data.state ? stateStore.get(query.data.state) : undefined;
    if (!query.data.code || !stateValue || stateValue.expiresAt < Date.now()) {
      return reply.redirect(`${frontendBase()}/login?error=oauth_state`);
    }
    stateStore.delete(query.data.state!);

    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: query.data.code,
          client_id: config.google.clientId,
          client_secret: config.google.clientSecret,
          redirect_uri: `${config.appUrl}/api/auth/google/callback`,
          grant_type: 'authorization_code',
          code_verifier: stateValue.codeVerifier,
        }),
      });
      if (!tokenResponse.ok) {
        const detail = (await tokenResponse.text()).slice(0, 400);
        request.log.warn({ detail }, 'Google token exchange failed');
        return reply.redirect(`${frontendBase()}/login?error=oauth_exchange`);
      }
      const tokens = (await tokenResponse.json()) as { access_token?: string };
      if (!tokens.access_token) return reply.redirect(`${frontendBase()}/login?error=oauth_token`);
      const infoResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      if (!infoResponse.ok) return reply.redirect(`${frontendBase()}/login?error=oauth_profile`);
      const info = (await infoResponse.json()) as {
        email?: string;
        name?: string;
        picture?: string;
        email_verified?: boolean;
      };
      if (!info.email) return reply.redirect(`${frontendBase()}/login?error=oauth_email`);
      const decision = googleSignInDecision({
        email: info.email,
        emailVerified: info.email_verified,
        allowed: config.allowedEmails,
        isProduction: config.isProduction,
      });
      if (decision !== 'ok') {
        request.log.warn({ decision }, 'Google sign-in refused by ALLOWED_EMAILS');
        return reply.redirect(`${frontendBase()}/login?error=${decision}`);
      }
      const profile = await profiles.upsertIdentity({
        id: info.email,
        email: info.email,
        name: info.name ?? info.email.split('@')[0] ?? 'Pilot',
        avatarUrl: info.picture ?? null,
      });
      await startSession(reply, profiles, profile.id, config.sessionSecret, config.isProduction);
      return reply.redirect(`${frontendBase()}/chat`);
    } catch (error) {
      request.log.error({ error }, 'Google OAuth callback failed');
      return reply.redirect(`${frontendBase()}/login?error=oauth_failed`);
    }
  });

  app.post('/api/auth/dev', async (request, reply) => {
    if (!config.devAuth || config.isProduction) {
      return reply.code(403).send({ error: { code: 'DEV_AUTH_DISABLED', message: 'Dev-вход выключен' } });
    }
    const profile = await profiles.createDevUser();
    await startSession(reply, profiles, profile.id, config.sessionSecret, config.isProduction);
    return { user: publicProfile(profile) };
  });

  app.get('/api/auth/me', async (request, reply) => {
    const user = await getCurrentUser(request, profiles, config.sessionSecret, config);
    if (!user) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Нужен вход' } });
    return { user: publicProfile(user) };
  });

  // Revokes this device's session on the server, not just the cookie.
  app.post('/api/auth/logout', async (request, reply) => {
    const session = readSession(request, config.sessionSecret);
    if (session) await profiles.removeSession(session.userId, session.sid);
    clearSessionCookie(reply);
    return { ok: true };
  });

  // Signs the account out on every device (e.g. after a lost laptop or leaked cookie).
  app.post('/api/auth/logout-all', async (request, reply) => {
    const user = await getCurrentUser(request, profiles, config.sessionSecret, config);
    if (!user) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Нужен вход' } });
    await profiles.removeAllSessions(user.id);
    clearSessionCookie(reply);
    return { ok: true };
  });
}

export { publicProfile };
