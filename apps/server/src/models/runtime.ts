import { readFile } from 'node:fs/promises';
import type { ModelDefinition, ModelPublic } from '../types.js';
import { writeJsonAtomic } from '../lib/jsonStore.js';

interface RuntimeRecord {
  minuteWindow: number;
  minuteCount: number;
  dayKey: string;
  dayCount: number;
  cooldownUntil: number;
  disabledUntil: number;
  lastError: string | null;
  lastUsedAt: number | null;
  lastLatencyMs: number | null;
  successes: number;
  failures: number;
  latencyEmaMs: number | null;
}

interface PersistedRuntime {
  records: Record<string, RuntimeRecord>;
}

function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function nextUtcMidnight(now = Date.now()): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function emptyRecord(now = Date.now()): RuntimeRecord {
  return {
    minuteWindow: now,
    minuteCount: 0,
    dayKey: utcDayKey(now),
    dayCount: 0,
    cooldownUntil: 0,
    disabledUntil: 0,
    lastError: null,
    lastUsedAt: null,
    lastLatencyMs: null,
    successes: 0,
    failures: 0,
    latencyEmaMs: null,
  };
}

export class ModelRuntime {
  private readonly catalog: ModelDefinition[];
  private readonly configuredProviders: Set<string>;
  private readonly filePath: string;
  private records: Record<string, RuntimeRecord> = {};
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();

  constructor(catalog: ModelDefinition[], configuredProviders: Set<string>, filePath: string) {
    this.catalog = catalog;
    this.configuredProviders = configuredProviders;
    this.filePath = filePath;
  }

  async init(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as PersistedRuntime;
      this.records = parsed.records ?? {};
    } catch {
      this.records = {};
    }
    for (const model of this.catalog) {
      this.records[model.id] ??= emptyRecord();
      this.normalize(model.id);
    }
    this.scheduleFlush();
  }

  private normalize(modelId: string, now = Date.now()): RuntimeRecord {
    let record = this.records[modelId];
    if (!record) record = this.records[modelId] = emptyRecord(now);
    if (now - record.minuteWindow >= 60_000) {
      record.minuteWindow = now;
      record.minuteCount = 0;
    }
    if (record.dayKey !== utcDayKey(now)) {
      record.dayKey = utcDayKey(now);
      record.dayCount = 0;
    }
    if (typeof record.successes !== 'number') record.successes = 0;
    if (typeof record.failures !== 'number') record.failures = 0;
    if (typeof record.latencyEmaMs !== 'number') record.latencyEmaMs = record.lastLatencyMs;
    return record;
  }

  getPublic(model: ModelDefinition): ModelPublic {
    const now = Date.now();
    const record = this.normalize(model.id, now);
    const configured = this.configuredProviders.has(model.provider);
    const quotaExhausted = record.minuteCount >= model.limits.rpm || record.dayCount >= model.limits.rpd;
    let health: ModelPublic['health'] = 'ready';
    if (!configured) health = 'unconfigured';
    else if (record.disabledUntil > now) health = 'disabled';
    else if (record.cooldownUntil > now) health = 'cooling';
    else if (quotaExhausted) health = 'limited';

    return {
      ...model,
      providerConfigured: configured,
      quota: {
        minuteUsed: record.minuteCount,
        minuteLimit: model.limits.rpm,
        minuteResetsAt: new Date(record.minuteWindow + 60_000).toISOString(),
        dayUsed: record.dayCount,
        dayLimit: model.limits.rpd,
        dayResetsAt: new Date(nextUtcMidnight(now)).toISOString(),
      },
      health,
      cooldownUntil: record.cooldownUntil > now ? new Date(record.cooldownUntil).toISOString() : null,
      lastError: record.lastError,
      lastUsedAt: record.lastUsedAt ? new Date(record.lastUsedAt).toISOString() : null,
      stats: {
        successes: record.successes,
        failures: record.failures,
        latencyEmaMs: record.latencyEmaMs,
      },
    };
  }

  learned(modelId: string): { successes: number; failures: number; latencyEmaMs: number | null } {
    const record = this.normalize(modelId);
    return { successes: record.successes, failures: record.failures, latencyEmaMs: record.latencyEmaMs };
  }

  snapshot(): ModelPublic[] {
    return this.catalog.map((model) => this.getPublic(model));
  }

  isAvailable(model: ModelDefinition, now = Date.now()): boolean {
    if (!this.configuredProviders.has(model.provider)) return false;
    const record = this.normalize(model.id, now);
    if (record.disabledUntil > now || record.cooldownUntil > now) return false;
    return record.minuteCount < model.limits.rpm && record.dayCount < model.limits.rpd;
  }

  /** Reserves one request slot. Returns false when the quota is exhausted. */
  reserve(model: ModelDefinition): boolean {
    if (!this.isAvailable(model)) return false;
    const record = this.normalize(model.id);
    record.minuteCount += 1;
    record.dayCount += 1;
    record.lastUsedAt = Date.now();
    this.scheduleFlush();
    return true;
  }

  recordSuccess(modelId: string, latencyMs: number): void {
    const record = this.normalize(modelId);
    record.cooldownUntil = 0;
    record.lastError = null;
    record.lastLatencyMs = latencyMs;
    record.successes += 1;
    record.latencyEmaMs = record.latencyEmaMs == null ? latencyMs : Math.round(record.latencyEmaMs * 0.7 + latencyMs * 0.3);
    this.scheduleFlush();
  }

  recordFailure(modelId: string, status: number, message: string, retryAfterMs?: number | null): void {
    const now = Date.now();
    const record = this.normalize(modelId, now);
    const safeMessage = message.replace(/sk-[a-zA-Z0-9_-]+/g, 'sk-***').slice(0, 300);
    record.lastError = `${status}: ${safeMessage}`;
    record.lastLatencyMs = null;
    record.failures += 1;
    if (status === 429) {
      record.cooldownUntil = Math.max(record.cooldownUntil, now + Math.min(retryAfterMs ?? 60_000, 15 * 60_000));
    } else if (status === 402) {
      record.cooldownUntil = Math.max(record.cooldownUntil, now + 6 * 60 * 60_000);
    } else if (status === 401 || status === 403) {
      record.disabledUntil = Math.max(record.disabledUntil, now + 15 * 60_000);
    } else if (status >= 500 || status === 408) {
      record.cooldownUntil = Math.max(record.cooldownUntil, now + 20_000);
    } else {
      record.cooldownUntil = Math.max(record.cooldownUntil, now + 60_000);
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 750);
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const snapshot: PersistedRuntime = { records: structuredClone(this.records) };
    this.flushing = this.flushing.then(() => writeJsonAtomic(this.filePath, snapshot)).catch((error) => {
      console.error('[runtime] failed to persist model counters:', error);
    });
    await this.flushing;
  }
}
