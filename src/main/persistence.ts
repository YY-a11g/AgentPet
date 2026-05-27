// Data Persistence Layer — all data stored as JSON files under Pet/
//
// Pet/
//   <petId>.json          ← one file per pet (config, state, memory, conversation, etc.)
//   preferences.json      ← user preferences (LLM provider, model, API key, etc.)
//   runtime-config.json   ← runtime behavior config (mouse interactions, motion descriptions)
//   shared-memory.json    ← shared memory pool across all pets
import * as path from 'path';
import * as fs from 'fs';
import { PetConfig, PetInstanceState } from '../core/types';

export type PersistedPetData = {
  config: PetConfig;
  state: PetInstanceState;
  memory: {
    shortTerm: Array<{
      id: string; type: string; content: string; importance: number;
      createdAt: number; lastAccessed: number; accessCount: number;
      tags: string[]; source: string;
    }>;
    longTerm: Array<any>;
  };
  conversation: Array<{
    id: string; role: string; content: string; timestamp: number;
  }>;
  agentState: any;
  behaviorState: any;
  emotionState: any;
};

export type PersistedData = {
  pets: Record<string, PersistedPetData>;
  sharedMemory: Array<any>;
  userPreferences: UserPreferences;
  runtimeConfig?: Record<string, unknown>;
  lastSaved: string;
  version: string;
};

export type UserPreferences = {
  llmProvider: string;
  llmModel: string;
  llmApiKey: string;
  coordinationStrategy: string;
  autoStart: boolean;
  language: 'zh' | 'en';
  theme: 'light' | 'dark';
};

const DEFAULT_PREFERENCES: UserPreferences = {
  llmProvider: 'deepseek',
  llmModel: 'deepseek-chat',
  llmApiKey: '',
  coordinationStrategy: 'democratic',
  autoStart: false,
  language: 'zh',
  theme: 'light',
};

// ---- Resolve Pet/ directory (project root) ----
function getPetDir(): string {
  const base = path.resolve(__dirname, '..', '..');
  const petDir = path.join(base, 'Pet');
  ensureDir(petDir);
  return petDir;
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export class PersistenceManager {
  // ---- pet data (Pet/<petId>.json) ----

  savePet(petId: string, data: PersistedPetData): void {
    const filePath = path.join(getPetDir(), `${petId}.json`);
    writeJson(filePath, data);
  }

  loadPet(petId: string): PersistedPetData | null {
    const filePath = path.join(getPetDir(), `${petId}.json`);
    return readJson<PersistedPetData | null>(filePath, null);
  }

  deletePet(petId: string): void {
    const filePath = path.join(getPetDir(), `${petId}.json`);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  getAllPetIds(): string[] {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return [];
    return fs.readdirSync(petDir)
      .filter(f => f.endsWith('.json') && !f.startsWith('_') && f !== 'preferences.json' && f !== 'runtime-config.json' && f !== 'shared-memory.json')
      .map(f => f.replace('.json', ''));
  }

  getAllPets(): Record<string, PersistedPetData> {
    const result: Record<string, PersistedPetData> = {};
    for (const petId of this.getAllPetIds()) {
      const data = this.loadPet(petId);
      if (data) result[petId] = data;
    }
    return result;
  }

  // ---- shared memory (Pet/shared-memory.json) ----

  saveSharedMemory(data: Array<any>): void {
    writeJson(path.join(getPetDir(), 'shared-memory.json'), data);
  }

  loadSharedMemory(): Array<any> {
    return readJson<Array<any>>(path.join(getPetDir(), 'shared-memory.json'), []);
  }

  // ---- user preferences (Pet/preferences.json) ----

  savePreferences(prefs: Partial<UserPreferences>): void {
    const current = this.loadPreferences();
    const merged = { ...current, ...prefs };
    writeJson(path.join(getPetDir(), 'preferences.json'), merged);
  }

  loadPreferences(): UserPreferences {
    return readJson<UserPreferences>(
      path.join(getPetDir(), 'preferences.json'),
      DEFAULT_PREFERENCES,
    );
  }

  // ---- runtime config (Pet/runtime-config.json) ----

  saveRuntimeConfig(data: Record<string, unknown>): void {
    writeJson(path.join(getPetDir(), 'runtime-config.json'), data);
  }

  loadRuntimeConfig(): Record<string, unknown> | null {
    return readJson<Record<string, unknown> | null>(
      path.join(getPetDir(), 'runtime-config.json'),
      null,
    );
  }

  // ---- migration from old electron-store to Pet/ files ----

  migrateFromOldStore(): number {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Store = require('electron-store');
      // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
      const oldStore = new (Store.default || Store)({ name: 'agentpet-data' }) as any;
      const oldPets = oldStore.get('pets') as Record<string, any> | undefined;
      let count = 0;

      if (oldPets) {
        const petDir = getPetDir();
        for (const [petId, data] of Object.entries(oldPets)) {
          const filePath = path.join(petDir, `${petId}.json`);
          if (!fs.existsSync(filePath)) {
            this.savePet(petId, data as PersistedPetData);
            count++;
          }
        }
      }

      // Migrate preferences if not already saved
      const prefsPath = path.join(getPetDir(), 'preferences.json');
      if (!fs.existsSync(prefsPath)) {
        const oldPrefs = oldStore.get('userPreferences');
        if (oldPrefs) this.savePreferences(oldPrefs);
      }

      // Migrate runtime config
      const rcPath = path.join(getPetDir(), 'runtime-config.json');
      if (!fs.existsSync(rcPath)) {
        const oldRc = oldStore.get('runtimeConfig');
        if (oldRc) this.saveRuntimeConfig(oldRc);
      }

      return count;
    } catch {
      // electron-store not installed or no old data
      return 0;
    }
  }

  // ---- full export/import ----

  exportAll(): PersistedData {
    return {
      pets: this.getAllPets(),
      sharedMemory: this.loadSharedMemory(),
      userPreferences: this.loadPreferences(),
      runtimeConfig: this.loadRuntimeConfig() || undefined,
      lastSaved: new Date().toISOString(),
      version: '1.0.0',
    };
  }

  importAll(data: PersistedData): void {
    for (const [petId, petData] of Object.entries(data.pets)) {
      this.savePet(petId, petData);
    }
    if (data.sharedMemory) this.saveSharedMemory(data.sharedMemory);
    this.savePreferences(data.userPreferences);
    if (data.runtimeConfig) this.saveRuntimeConfig(data.runtimeConfig);
  }

  // ---- maintenance ----

  clearAll(): void {
    const petDir = getPetDir();
    if (fs.existsSync(petDir)) {
      const files = fs.readdirSync(petDir);
      for (const f of files) {
        if (f.endsWith('.json')) {
          fs.unlinkSync(path.join(petDir, f));
        }
      }
    }
  }

  getStorePath(): string {
    return getPetDir();
  }
}
