import type { FastifyReply } from 'fastify';

/**
 * Small in-memory fixed-window rate limiter.
 *
 * Good enough for one API instance (the current Fly setup runs exactly one
 * machine). With several instances each one would count separately; then a
 * shared store such as Redis is needed.
 */
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    // Forget expired windows so memory does not grow with every visitor.
    this.timer = setInterval(() => this.sweep(), Math.min(windowMs, 60_000));
    this.timer.unref();
  }

  hit(key: string): RateLimitResult {
    const now = this.now();
    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, entry);
    }
    entry.count += 1;
    const allowed = this.max <= 0 ? true : entry.count <= this.max;
    return {
      allowed,
      remaining: Math.max(0, this.max - entry.count),
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) this.windows.delete(key);
    }
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

/**
 * Counts one request for `key`. When the limit is exceeded it answers
 * 429 Too Many Requests (with Retry-After) and returns false.
 * A max of 0 or less disables the limit.
 */
export function takeRateLimit(reply: FastifyReply, limiter: RateLimiter, key: string, message: string): boolean {
  const result = limiter.hit(key);
  if (result.allowed) return true;
  if (!reply.sent) {
    reply
      .code(429)
      .header('Retry-After', String(result.retryAfterSeconds))
      .send({ error: { code: 'RATE_LIMITED', message: `${message} Попробуйте через ${result.retryAfterSeconds} с.` } });
  }
  return false;
}
