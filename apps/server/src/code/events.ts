import type { StoredEvent } from '../types.js';

export interface ProjectEvent {
  id: number;
  type: string;
  data: unknown;
  at: string;
}

type Listener = (event: ProjectEvent) => void;

/**
 * In-process fan-out for live Code Mode telemetry. The UI gets an initial
 * project snapshot on (re)connect, so only a short tail is retained here.
 */
export class CodeEventHub {
  private readonly logs = new Map<string, ProjectEvent[]>();
  private readonly counters = new Map<string, number>();
  private readonly listeners = new Map<string, Set<Listener>>();

  publish(projectId: string, type: string, data: unknown): ProjectEvent {
    const id = (this.counters.get(projectId) ?? 0) + 1;
    this.counters.set(projectId, id);
    const event: ProjectEvent = { id, type, data, at: new Date().toISOString() };
    const log = this.logs.get(projectId) ?? [];
    log.push(event);
    // Activity updates are frequent; 500 events is several minutes of history.
    if (log.length > 500) log.splice(0, log.length - 500);
    this.logs.set(projectId, log);
    for (const listener of this.listeners.get(projectId) ?? []) {
      try {
        listener(event);
      } catch (error) {
        console.error('[events] listener failed', error);
      }
    }
    return event;
  }

  subscribe(projectId: string, listener: Listener): () => void {
    const set = this.listeners.get(projectId) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(projectId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(projectId);
    };
  }

  tail(projectId: string): ProjectEvent[] {
    return [...(this.logs.get(projectId) ?? [])];
  }

  stored(projectId: string, limit = 120): StoredEvent[] {
    return this.tail(projectId)
      .slice(-limit)
      .map((event) => ({ id: event.id, type: event.type, data: event.data, at: event.at }));
  }

  clear(projectId: string): void {
    this.logs.delete(projectId);
    this.counters.delete(projectId);
  }
}
