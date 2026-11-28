import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { JsonStore } from '../lib/jsonStore.js';

export interface Note {
  id: string;
  userId: string;
  text: string;
  createdAt: string;
}

interface NotesDocument {
  notes: Note[];
}

const MAX_NOTES = 200;
const MAX_TEXT = 2_000;

export class NoteRepository {
  private readonly store: JsonStore<NotesDocument>;

  constructor(dataDir: string) {
    this.store = new JsonStore(join(dataDir, 'notes.json'), () => ({ notes: [] }));
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async save(userId: string, text: string): Promise<Note> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (!clean) throw new Error('Пустая заметка');
    const note: Note = { id: randomUUID(), userId, text: clean, createdAt: new Date().toISOString() };
    await this.store.mutate((document) => {
      if (!Array.isArray(document.notes)) document.notes = [];
      document.notes.push(note);
      const mine = document.notes.filter((entry) => entry.userId === userId);
      if (mine.length > MAX_NOTES) {
        const drop = new Set(mine.slice(0, mine.length - MAX_NOTES).map((entry) => entry.id));
        document.notes = document.notes.filter((entry) => !drop.has(entry.id));
      }
    });
    return note;
  }

  async search(userId: string, query: string, limit = 8): Promise<Note[]> {
    const needle = query.trim().toLowerCase();
    const document = await this.store.read();
    return document.notes
      .filter((note) => note.userId === userId && (!needle || note.text.toLowerCase().includes(needle)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
