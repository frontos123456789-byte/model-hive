import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { JsonStore } from '../lib/jsonStore.js';
import type { ChatMessage, ChatRouting, ChatSession, ChatSessionSummary } from '../types.js';

interface ChatsDocument {
  sessions: ChatSession[];
}

export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Новый чат';
  return clean.length > 62 ? `${clean.slice(0, 62)}…` : clean;
}

const DELETED_TTL_MS = 24 * 60 * 60 * 1000;

function summaryOf(session: ChatSession, snippetSource?: string): ChatSessionSummary {
  const last = [...session.messages].reverse().find((message) => message.role === 'assistant' || message.role === 'user');
  const snippet = (snippetSource ?? last?.content ?? '').replace(/\s+/g, ' ').slice(0, 140);
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    lastSnippet: snippet,
    pinned: Boolean(session.pinned),
  };
}

export function sessionToMarkdown(session: ChatSession): string {
  const lines = [`# ${session.title}`, ''];
  for (const message of session.messages) {
    if (message.role === 'system') continue;
    const who = message.role === 'user' ? 'Вы' : message.modelLabel || 'ModelHive';
    lines.push(`## ${who}`, '', message.content || (message.error ? `> ${message.error}` : ''), '');
  }
  return lines.join('\n');
}

export class ChatRepository {
  private readonly store: JsonStore<ChatsDocument>;

  constructor(dataDir: string) {
    this.store = new JsonStore(join(dataDir, 'chats.json'), () => ({ sessions: [] }));
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async list(userId: string, query = ''): Promise<ChatSessionSummary[]> {
    const term = query.trim().toLowerCase();
    await this.purgeExpired();
    const document = await this.store.read();
    return document.sessions
      .filter((session) => session.userId === userId && !session.deletedAt)
      .filter((session) => {
        if (!term) return true;
        if (session.title.toLowerCase().includes(term)) return true;
        return session.messages.some((message) => message.content.toLowerCase().includes(term));
      })
      .sort((a, b) => {
        const pin = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pin !== 0) return pin;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map((session) => {
        if (!term) return summaryOf(session);
        const hit = session.messages.find((message) => message.content.toLowerCase().includes(term));
        return summaryOf(session, hit?.content);
      });
  }

  private async purgeExpired(): Promise<void> {
    const cutoff = Date.now() - DELETED_TTL_MS;
    await this.store.mutate((document) => {
      document.sessions = document.sessions.filter((session) => {
        if (!session.deletedAt) return true;
        const deleted = Date.parse(session.deletedAt);
        return Number.isFinite(deleted) && deleted > cutoff;
      });
    });
  }

  async create(userId: string, title = 'Новый чат'): Promise<ChatSession> {
    const now = new Date().toISOString();
    const session: ChatSession = {
      id: randomUUID(),
      userId,
      title,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    await this.store.mutate((document) => {
      document.sessions.push(session);
    });
    return session;
  }

  async get(userId: string, sessionId: string, includeDeleted = false): Promise<ChatSession | null> {
    const document = await this.store.read();
    const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId) ?? null;
    if (!session) return null;
    if (session.deletedAt && !includeDeleted) return null;
    return session;
  }

  async appendMessage(userId: string, sessionId: string, message: ChatMessage): Promise<ChatSession | null> {
    let result: ChatSession | null = null;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session || session.deletedAt) return;
      session.messages.push(message);
      if (session.messages.length === 1) session.title = titleFrom(message.content);
      session.updatedAt = new Date().toISOString();
      result = session;
    });
    return result;
  }

  async updateAssistant(
    userId: string,
    sessionId: string,
    messageId: string,
    patch: Partial<ChatMessage>,
  ): Promise<void> {
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session) return;
      const message = session.messages.find((entry) => entry.id === messageId);
      if (!message) return;
      Object.assign(message, patch);
      session.updatedAt = new Date().toISOString();
    });
  }

  async rename(userId: string, sessionId: string, title: string): Promise<boolean> {
    return this.patch(userId, sessionId, { title });
  }

  async patch(
    userId: string,
    sessionId: string,
    patch: { title?: string; pinned?: boolean; routing?: ChatRouting },
  ): Promise<boolean> {
    let changed = false;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session || session.deletedAt) return;
      if (patch.title !== undefined) session.title = patch.title.slice(0, 100);
      if (patch.pinned !== undefined) session.pinned = patch.pinned;
      if (patch.routing !== undefined) session.routing = patch.routing;
      session.updatedAt = new Date().toISOString();
      changed = true;
    });
    return changed;
  }

  async replaceMessages(userId: string, sessionId: string, messages: ChatMessage[], title?: string): Promise<ChatSession | null> {
    let result: ChatSession | null = null;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session || session.deletedAt) return;
      session.messages = messages;
      if (title) session.title = title.slice(0, 100);
      session.updatedAt = new Date().toISOString();
      result = session;
    });
    return result;
  }

  /** Hide the chat so it can be restored, instead of erasing it immediately. */
  async delete(userId: string, sessionId: string): Promise<boolean> {
    let removed = false;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session || session.deletedAt) return;
      session.deletedAt = new Date().toISOString();
      session.updatedAt = session.deletedAt;
      removed = true;
    });
    return removed;
  }

  async restore(userId: string, sessionId: string): Promise<boolean> {
    let restored = false;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session || !session.deletedAt) return;
      session.deletedAt = null;
      session.updatedAt = new Date().toISOString();
      restored = true;
    });
    return restored;
  }
}

export function newChatMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return {
    id: randomUUID(),
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}
