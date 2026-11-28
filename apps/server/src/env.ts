import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { parseAllowedEmails } from './auth/allowlist.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

// `.env` lives at the repo root in both dev and compiled layouts. Hosted
// deployments inject real environment variables instead; dotenv never
// overrides values that are already set.
dotenv.config({ path: resolve(repoRoot, '.env') });
dotenv.config({ path: resolve(repoRoot, '.env.local'), override: true });

function bool(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export type SandboxModeSetting = 'auto' | 'docker' | 'process' | 'off';

const PLACEHOLDER_SECRETS = new Set([
  'replace-with-a-long-random-string',
  'model-hive-insecure-development-secret',
]);

/**
 * Production configuration rules. Pure so it can be unit-tested.
 * Returns human-readable problems; an empty list means the config is acceptable.
 * Secret values are never included in the messages.
 */
export function productionConfigProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  const secret = env.SESSION_SECRET ?? '';
  if (!secret) {
    problems.push('SESSION_SECRET is required');
  } else if (secret.length < 32 || PLACEHOLDER_SECRETS.has(secret)) {
    problems.push('SESSION_SECRET must be a random value of at least 32 characters (not the example placeholder)');
  }
  if (bool(env.DEV_AUTH)) problems.push('DEV_AUTH must be false in production');
  if (bool(env.MOCK_PROVIDER)) {
    problems.push('MOCK_PROVIDER must be false in production (demo output must never look like real models)');
  }
  const sandbox = env.SANDBOX_MODE || 'off';
  if (sandbox !== 'off' && sandbox !== 'docker') {
    problems.push('SANDBOX_MODE must be "off" or "docker" in production; the process fallback is not a security boundary');
  }
  for (const key of ['APP_URL', 'WEB_ORIGIN'] as const) {
    const value = env[key];
    if (!value) problems.push(`${key} is required`);
    else if (!value.startsWith('https://')) problems.push(`${key} must be an https:// URL`);
  }
  return problems;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';

if (isProduction) {
  const problems = productionConfigProblems(process.env);
  if (problems.length > 0) {
    throw new Error(`Invalid production configuration:\n  - ${problems.join('\n  - ')}`);
  }
}

const dataDir = resolve(repoRoot, process.env.DATA_DIR || '.data');

export interface ProviderKeyConfig {
  apiKey: string;
  baseUrl: string;
  siteUrl?: string;
  appName?: string;
}

export const config = {
  repoRoot,
  nodeEnv,
  isProduction,
  port: int(process.env.PORT, 8787),
  // Containers must listen on all interfaces; local dev stays on loopback.
  host: process.env.HOST || (isProduction ? '0.0.0.0' : '127.0.0.1'),
  // The API runs behind the Vercel rewrite and the host's edge proxy. Trusting
  // X-Forwarded-* gives correct protocol/host detection and the client IP. The IP
  // is never used for auth; it only keys the per-IP limits on /api/health.
  // Logged-in features are limited per user, not per IP.
  trustProxy: bool(process.env.TRUST_PROXY, isProduction),
  appUrl: process.env.APP_URL ?? 'http://localhost:8787',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sessionSecret: process.env.SESSION_SECRET ?? '',
  dataDir,
  // Never on in production, regardless of env (also enforced above).
  devAuth: !isProduction && bool(process.env.DEV_AUTH, true),
  mockProvider: !isProduction && bool(process.env.MOCK_PROVIDER, true),
  // Who may sign in with Google (comma-separated, case-insensitive). Empty in
  // production means nobody can sign in with Google (fail closed).
  allowedEmails: parseAllowedEmails(process.env.ALLOWED_EMAILS),
  // Simple in-memory limits (single instance). See apps/server/src/http/rateLimit.ts.
  rateLimits: {
    chatPerMinute: int(process.env.RATE_LIMIT_CHAT_PER_MIN, 20),
    codePerHour: int(process.env.RATE_LIMIT_CODE_PER_HOUR, 10),
    healthPerMinute: int(process.env.RATE_LIMIT_HEALTH_PER_MIN, 30),
    toolsPerMinute: int(process.env.RATE_LIMIT_TOOLS_PER_MIN, 40),
  },
  tavilyApiKey: process.env.TAVILY_API_KEY ?? '',
  braveApiKey: process.env.BRAVE_SEARCH_API_KEY ?? '',
  agent: {
    maxSteps: Math.min(40, Math.max(1, int(process.env.AGENT_MAX_STEPS, 25))),
    timeBudgetMs: int(process.env.AGENT_TIME_BUDGET_MS, 90_000),
    codeTimeBudgetMs: int(process.env.AGENT_CODE_TIME_BUDGET_MS, 180_000),
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    get configured() {
      return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
    },
  },
  providers: {
    openrouter: {
      apiKey: process.env.OPENROUTER_API_KEY ?? '',
      baseUrl: 'https://openrouter.ai/api/v1',
      siteUrl: process.env.OPENROUTER_SITE_URL ?? '',
      appName: process.env.OPENROUTER_APP_NAME ?? 'ModelHive',
    },
    groq: {
      apiKey: process.env.GROQ_API_KEY ?? '',
      baseUrl: 'https://api.groq.com/openai/v1',
    },
    cerebras: {
      apiKey: process.env.CEREBRAS_API_KEY ?? '',
      baseUrl: 'https://api.cerebras.ai/v1',
    },
    google: {
      apiKey: process.env.GOOGLE_AI_API_KEY ?? '',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    },
  } satisfies Record<string, ProviderKeyConfig>,
  sandbox: {
    mode: (process.env.SANDBOX_MODE || (isProduction ? 'off' : 'auto')) as SandboxModeSetting,
    idleTimeoutMs: int(process.env.SANDBOX_IDLE_TIMEOUT_MS, 10 * 60 * 1000),
  },
  webDist: resolve(repoRoot, 'apps/web/dist'),
  // When the SPA is hosted elsewhere (Vercel), the API does not serve it.
  serveWeb: bool(process.env.SERVE_WEB, true),
  portTimeoutMs: int(process.env.PROVIDER_TIMEOUT_MS, 120_000),
  ttftTimeoutMs: int(process.env.PROVIDER_TTFT_TIMEOUT_MS, 30_000),
};

// A stable local fallback keeps `npm run dev` working out of the box.
if (!config.sessionSecret) {
  config.sessionSecret = 'model-hive-insecure-development-secret';
}

if (isProduction && config.google.configured && config.allowedEmails.size === 0) {
  // Not fatal (the API still serves health checks), but Google sign-in is refused
  // for everyone until ALLOWED_EMAILS is set.
  console.warn('[auth] ALLOWED_EMAILS is empty: Google sign-in is disabled in production until you set it.');
}
