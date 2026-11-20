import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { JsonStore } from '../lib/jsonStore.js';
import type { ChatMessage, ChatSession, ChatSessionSummary } from '../types.js';

interface ChatsDocument {
  sessions: ChatSession[];
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Новый чат';
  return clean.length > 62 ? `${clean.slice(0, 62)}…` : clean;
}

export class ChatRepository {
  private readonly store: JsonStore<ChatsDocument>;

  constructor(dataDir: string) {
    this.store = new JsonStore(join(dataDir, 'chats.json'), () => ({ sessions: [] }));
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async list(userId: string): Promise<ChatSessionSummary[]> {
    const document = await this.store.read();
    return document.sessions
      .filter((session) => session.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((session) => {
        const last = [...session.messages].reverse().find((message) => message.role === 'assistant' || message.role === 'user');
        return {
          id: session.id,
          title: session.title,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.messages.length,
          lastSnippet: (last?.content ?? '').replace(/\s+/g, ' ').slice(0, 100),
        };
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

  async get(userId: string, sessionId: string): Promise<ChatSession | null> {
    const document = await this.store.read();
    return document.sessions.find((session) => session.id === sessionId && session.userId === userId) ?? null;
  }

  async appendMessage(userId: string, sessionId: string, message: ChatMessage): Promise<ChatSession | null> {
    let result: ChatSession | null = null;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session) return;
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
    let changed = false;
    await this.store.mutate((document) => {
      const session = document.sessions.find((entry) => entry.id === sessionId && entry.userId === userId);
      if (!session) return;
      session.title = title.slice(0, 100);
      session.updatedAt = new Date().toISOString();
      changed = true;
    });
    return changed;
  }

  async delete(userId: string, sessionId: string): Promise<boolean> {
    let removed = false;
    await this.store.mutate((document) => {
      const before = document.sessions.length;
      document.sessions = document.sessions.filter((session) => !(session.id === sessionId && session.userId === userId));
      removed = document.sessions.length < before;
    });
    return removed;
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
