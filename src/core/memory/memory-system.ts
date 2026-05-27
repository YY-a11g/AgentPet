// ============================================================
// Memory System — Short-term + Long-term memory per pet + shared pool
// ============================================================

import { MemoryEntry, SharedMemoryEntry } from '../types';

export interface MemoryQuery {
  type?: MemoryEntry['type'];
  tags?: string[];
  source?: string;
  minImportance?: number;
  since?: number;        // timestamp
  limit?: number;
  sortBy?: 'createdAt' | 'importance' | 'lastAccessed';
}

export class MemorySystem {
  private shortTerm: MemoryEntry[] = [];    // ring buffer, limited size
  private longTerm: SharedMemoryEntry[] = [];  // persistent, filtered by importance
  private maxShortTerm: number;
  private petId: string;

  constructor(petId: string, maxShortTerm: number = 50) {
    this.petId = petId;
    this.maxShortTerm = maxShortTerm;
  }

  // ---- add ----

  add(entry: Omit<MemoryEntry, 'id' | 'createdAt' | 'lastAccessed' | 'accessCount'>): MemoryEntry {
    const full: MemoryEntry = {
      ...entry,
      id: generateId(),
      createdAt: Date.now(),
      lastAccessed: Date.now(),
      accessCount: 0,
    };

    // Add to short-term ring buffer
    this.shortTerm.push(full);
    if (this.shortTerm.length > this.maxShortTerm) {
      // Evict oldest low-importance entry to long-term
      const evicted = this.shortTerm.shift();
      if (evicted && evicted.importance > 0.3) {
        this.longTerm.push({ ...evicted, visibility: 'private' });
      }
    }

    // High-importance entries go directly to long-term too
    if (full.importance > 0.7) {
      this.longTerm.push({ ...full, visibility: 'private' });
    }

    // Prune long-term if it grows too large (keep most important + recent)
    if (this.longTerm.length > 500) {
      this.longTerm.sort((a, b) => b.importance - a.importance || b.createdAt - a.createdAt);
      this.longTerm = this.longTerm.slice(0, 500);
    }

    return full;
  }

  // ---- query ----

  query(q: MemoryQuery = {}): MemoryEntry[] {
    const results: MemoryEntry[] = [];
    const limit = q.limit ?? 20;

    // Search both stores
    for (const store of [this.shortTerm, this.longTerm]) {
      for (const entry of store) {
        if (results.length >= limit) break;
        if (this.matches(entry, q)) {
          entry.lastAccessed = Date.now();
          entry.accessCount++;
          results.push(entry);
        }
      }
    }

    // Sort
    const sortBy = q.sortBy ?? 'importance';
    results.sort((a, b) => {
      if (sortBy === 'createdAt') return b.createdAt - a.createdAt;
      if (sortBy === 'lastAccessed') return b.lastAccessed - a.lastAccessed;
      return b.importance - a.importance;
    });

    return results.slice(0, limit);
  }

  /** Semantic search (placeholder — uses tag + content overlap for now; extend with embeddings) */
  search(semanticQuery: string, limit: number = 10): MemoryEntry[] {
    const terms = semanticQuery.toLowerCase().split(/\s+/);
    const scored = this.query({ limit: 200 }).map(entry => {
      let score = 0;
      const content = entry.content.toLowerCase();
      for (const term of terms) {
        if (content.includes(term)) score += 2;
        if (entry.tags.some(t => t.toLowerCase().includes(term))) score += 3;
      }
      return { entry, score };
    });

    return scored
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score || b.entry.importance - a.entry.importance)
      .slice(0, limit)
      .map(s => s.entry);
  }

  // ---- update ----

  update(id: string, patch: Partial<Pick<MemoryEntry, 'content' | 'importance' | 'tags'>>): boolean {
    for (const store of [this.shortTerm, this.longTerm]) {
      const idx = store.findIndex(e => e.id === id);
      if (idx !== -1) {
        store[idx] = { ...store[idx], ...patch, lastAccessed: Date.now() };
        return true;
      }
    }
    return false;
  }

  remove(id: string): boolean {
    for (const store of [this.shortTerm, this.longTerm]) {
      const idx = store.findIndex(e => e.id === id);
      if (idx !== -1) {
        store.splice(idx, 1);
        return true;
      }
    }
    return false;
  }

  // ---- context window for LLM (recent + relevant) ----

  buildContext(query?: string, maxEntries: number = 20): string {
    let entries: MemoryEntry[];

    if (query) {
      entries = this.search(query, maxEntries);
    } else {
      entries = this.query({ limit: maxEntries, sortBy: 'createdAt' });
    }

    if (entries.length === 0) return '';

    return entries
      .map(e => `[${e.type}] ${e.tags.join(', ')} | ${e.content}`)
      .join('\n');
  }

  // ---- shared memory access ----

  getSharedEntries(): SharedMemoryEntry[] {
    return this.longTerm.filter(e => e.visibility === 'shared' || e.visibility === 'public');
  }

  promoteToShared(id: string): boolean {
    const entry = this.longTerm.find(e => e.id === id);
    if (entry) {
      entry.visibility = 'shared';
      return true;
    }
    return false;
  }

  // ---- serialization ----

  serialize(): { shortTerm: MemoryEntry[]; longTerm: SharedMemoryEntry[] } {
    return {
      shortTerm: structuredClone(this.shortTerm),
      longTerm: structuredClone(this.longTerm),
    };
  }

  deserialize(data: { shortTerm: MemoryEntry[]; longTerm: SharedMemoryEntry[] }): void {
    this.shortTerm = structuredClone(data.shortTerm);
    this.longTerm = structuredClone(data.longTerm);
  }

  // ---- internal ----

  private matches(entry: MemoryEntry, q: MemoryQuery): boolean {
    if (q.type && entry.type !== q.type) return false;
    if (q.source && entry.source !== q.source) return false;
    const minImp = q.minImportance;
    if (minImp != null && entry.importance < minImp) return false;
    const since = q.since;
    if (since && entry.createdAt < since) return false;
    const tags = q.tags;
    if (tags && tags.length > 0) {
      if (!tags.some(t => entry.tags.includes(t))) return false;
    }
    return true;
  }
}

// ============================================================
// Shared Memory Pool — accessible by all pets
// ============================================================

export class SharedMemoryPool {
  private entries: SharedMemoryEntry[] = [];

  add(entry: Omit<SharedMemoryEntry, 'id' | 'createdAt' | 'lastAccessed' | 'accessCount'>): SharedMemoryEntry {
    const full: SharedMemoryEntry = {
      ...entry,
      id: generateId(),
      createdAt: Date.now(),
      lastAccessed: Date.now(),
      accessCount: 0,
    };
    this.entries.push(full);
    return full;
  }

  query(q: MemoryQuery & { visibility?: SharedMemoryEntry['visibility'] } = {}): SharedMemoryEntry[] {
    let results = [...this.entries];
    if (q.type) results = results.filter(e => e.type === q.type);
    if (q.visibility) results = results.filter(e => e.visibility === q.visibility);
    const minImp = q.minImportance;
    if (minImp != null) results = results.filter(e => e.importance >= minImp);
    const since = q.since;
    if (since) results = results.filter(e => e.createdAt >= since);
    const tags = q.tags;
    if (tags?.length) results = results.filter(e => tags.some(t => e.tags.includes(t)));

    const limit = q.limit ?? 20;
    results.sort((a, b) => b.importance - a.importance || b.createdAt - a.createdAt);
    return results.slice(0, limit);
  }

  /** Build a shared user profile from all public entries */
  buildUserProfile(): string {
    const facts = this.entries
      .filter(e => e.visibility === 'public' && (e.type === 'fact' || e.type === 'preference'))
      .sort((a, b) => b.importance - a.importance);

    if (facts.length === 0) return '';

    return facts.map(f => `- ${f.content}`).join('\n');
  }

  serialize(): SharedMemoryEntry[] {
    return structuredClone(this.entries);
  }

  deserialize(data: SharedMemoryEntry[]): void {
    this.entries = structuredClone(data);
  }
}

// ---- helpers ----

let idCounter = 0;
function generateId(): string {
  return `mem_${Date.now()}_${++idCounter}_${Math.random().toString(36).slice(2, 8)}`;
}
