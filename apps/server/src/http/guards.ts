import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '../types.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import { getCurrentUser } from '../auth/session.js';

interface AuthConfig {
  sessionSecret: string;
  allowedEmails?: Set<string>;
  isProduction?: boolean;
}

export async function requireUser(
  request: FastifyRequest,
  reply: FastifyReply,
  profiles: ProfileRepository,
  config: AuthConfig,
): Promise<UserProfile | null> {
  const user = await getCurrentUser(request, profiles, config.sessionSecret, config);
  if (!user) {
    reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Войдите, чтобы продолжить' } });
    return null;
  }
  return user;
}

export function sendError(reply: FastifyReply, status: number, message: string, code = 'ERROR'): void {
  if (reply.sent) return;
  reply.code(status).send({ error: { code, message } });
}
