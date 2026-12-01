import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { JsonStore } from '../lib/jsonStore.js';
import type { AuthUser, McpBinding, Persona, UserProfile } from '../types.js';
import { normalizeAgent } from '../agent/prefs.js';

/** Local-only account used by the dev login (never available in production). */
export const DEV_USER_EMAIL = 'dev@modelhive.local';

/** Signed-in devices kept per account; the oldest is signed out when a new one exceeds it. */
const MAX_SESSIONS = 20;

interface ProfilesDocument {
  profiles: UserProfile[];
}

export class ProfileRepository {
  private readonly store: JsonStore<ProfilesDocument>;

  constructor(dataDir: string) {
    this.store = new JsonStore(join(dataDir, 'profiles.json'), () => ({ profiles: [] }));
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async findById(id: string): Promise<UserProfile | null> {
    const document = await this.store.read();
    const profile = document.profiles.find((entry) => entry.id === id);
    return profile ? this.hydrate(profile) : null;
  }

  /** Older profiles predate personas and the system theme. Fill the gaps in place. */
  private hydrate(profile: UserProfile): UserProfile {
    if (!Array.isArray(profile.personas)) profile.personas = [];
    if (profile.theme !== 'light' && profile.theme !== 'dark' && profile.theme !== 'system') profile.theme = 'dark';
    profile.agent = normalizeAgent(profile.agent);
    return profile;
  }

  private makeId(email: string): string {
    return createHash('sha256').update(`modelhive:${email.toLowerCase()}`).digest('hex').slice(0, 20);
  }

  async upsertIdentity(identity: AuthUser): Promise<UserProfile> {
    let found: UserProfile | null = null;
    await this.store.mutate((document) => {
      found = document.profiles.find((profile) => profile.email.toLowerCase() === identity.email.toLowerCase()) ?? null;
      const now = new Date().toISOString();
      if (found) {
        this.hydrate(found);
        found.name = identity.name || found.name;
        found.avatarUrl = identity.avatarUrl ?? found.avatarUrl;
        found.updatedAt = now;
      } else {
        found = {
          id: this.makeId(identity.email),
          email: identity.email,
          name: identity.name || identity.email.split('@')[0] || 'Pilot',
          avatarUrl: identity.avatarUrl,
          stylePrompt: '',
          theme: 'system',
          agent: normalizeAgent(undefined),
          personas: [],
          mcp: [],
          createdAt: now,
          updatedAt: now,
        };
        document.profiles.push(found);
      }
    });
    if (!found) throw new Error('Не удалось создать профиль');
    return found;
  }

  async createDevUser(): Promise<UserProfile> {
    return this.upsertIdentity({
      id: 'dev',
      email: DEV_USER_EMAIL,
      name: 'Dev Pilot',
      avatarUrl: null,
    });
  }

  async update(
    userId: string,
    patch: Partial<Pick<UserProfile, 'stylePrompt' | 'theme' | 'name' | 'agent'>>,
  ): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      this.hydrate(profile);
      if (patch.stylePrompt !== undefined) profile.stylePrompt = patch.stylePrompt.slice(0, 4_000);
      if (patch.theme !== undefined) profile.theme = patch.theme;
      if (patch.name !== undefined) profile.name = patch.name.slice(0, 80);
      if (patch.agent !== undefined) profile.agent = normalizeAgent(patch.agent);
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Профиль не найден');
    return result;
  }

  async addPersona(userId: string, input: { name: string; prompt: string }): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      this.hydrate(profile);
      if (profile.personas.length >= 24) return;
      const persona: Persona = {
        id: randomUUID(),
        name: input.name.trim().slice(0, 40),
        prompt: input.prompt.trim().slice(0, 4_000),
        createdAt: new Date().toISOString(),
      };
      profile.personas.push(persona);
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Профиль не найден или список персон заполнен');
    return result;
  }

  async updatePersona(userId: string, personaId: string, input: { name: string; prompt: string }): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      this.hydrate(profile);
      const persona = profile.personas.find((entry) => entry.id === personaId);
      if (!persona) return;
      persona.name = input.name.trim().slice(0, 40);
      persona.prompt = input.prompt.trim().slice(0, 4_000);
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Персона не найдена');
    return result;
  }

  async deletePersona(userId: string, personaId: string): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      this.hydrate(profile);
      const before = profile.personas.length;
      profile.personas = profile.personas.filter((entry) => entry.id !== personaId);
      if (profile.personas.length === before) return;
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Персона не найдена');
    return result;
  }

  async setMcpBinding(userId: string, binding: McpBinding): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      profile.mcp = profile.mcp.filter((entry) => entry.connectorId !== binding.connectorId);
      profile.mcp.push(binding);
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Профиль не найден');
    return result;
  }

  async removeMcpBinding(userId: string, connectorId: string): Promise<UserProfile> {
    let result: UserProfile | null = null;
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      profile.mcp = profile.mcp.filter((entry) => entry.connectorId !== connectorId);
      profile.updatedAt = new Date().toISOString();
      result = profile;
    });
    if (!result) throw new Error('Профиль не найден');
    return result;
  }

  /** Records a new signed-in device. Expired entries are dropped; at most MAX_SESSIONS are kept. */
  async addSession(userId: string, sessionId: string, expiresAt: number): Promise<void> {
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile) return;
      const now = Date.now();
      const live = (profile.sessions ?? []).filter((session) => session.expiresAt > now);
      live.push({ id: sessionId, expiresAt });
      profile.sessions = live.slice(-MAX_SESSIONS);
    });
  }

  async removeSession(userId: string, sessionId: string): Promise<void> {
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (!profile?.sessions) return;
      profile.sessions = profile.sessions.filter((session) => session.id !== sessionId);
    });
  }

  async removeAllSessions(userId: string): Promise<void> {
    await this.store.mutate((document) => {
      const profile = document.profiles.find((entry) => entry.id === userId);
      if (profile) profile.sessions = [];
    });
  }

  async updateTheme(userId: string, theme: UserProfile['theme']): Promise<void> {
    await this.update(userId, { theme });
  }

  static newLocalId(): string {
    return randomUUID();
  }
}

export function toPublicProfile(profile: UserProfile) {
  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    avatarUrl: profile.avatarUrl,
    stylePrompt: profile.stylePrompt,
    theme: profile.theme,
    personas: profile.personas ?? [],
    agent: normalizeAgent(profile.agent),
    mcp: profile.mcp,
    createdAt: profile.createdAt,
  };
}
