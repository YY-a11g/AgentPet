// Data Persistence Layer
// Pet data → Pet/<petId>.json files (one per pet, stored in project folder)
// App config → electron-store (preferences, runtime config, shared memory)
import * as path from 'path';
import * as fs from 'fs';
import Store from 'electron-store';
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

// ---- Determine Pet directory (project-root/Pet/) ----
function getPetDir(): string {
  // __dirname = dist/main, so ../../ = project root
  const base = path.resolve(__dirname, '..', '..');
  const petDir = path.join(base, 'Pet');
  if (!fs.existsSync(petDir)) {
    fs.mkdirSync(petDir, { recursive: true });
  }
  return petDir;
}

type AppConfig = {
  sharedMemory: Array<any>;
  userPreferences: UserPreferences;
  runtimeConfig?: Record<string, unknown>;
  lastSaved: string;
  version: string;
};

export class PersistenceManager {
  private store: Store<AppConfig>;

  constructor() {
    this.store = new Store<AppConfig>({
      name: 'agentpet-config',
      defaults: {
        sharedMemory: [],
        userPreferences: DEFAULT_PREFERENCES,
        lastSaved: new Date().toISOString(),
        version: '1.0.0',
      },
    });
  }

  // ---- migration from old electron-store to Pet/ files ----

  /** Migrate pet data from old electron-store (single JSON) to Pet/<id>.json files. */
  migrateFromOldStore(): number {
    const oldStore = new Store<{ pets?: Record<string, PersistedPetData> }>({
      name: 'agentpet-data',
    });
    const oldPets = oldStore.get('pets');
    if (!oldPets || Object.keys(oldPets).length === 0) return 0;

    let count = 0;
    for (const [petId, data] of Object.entries(oldPets)) {
      // Only migrate if the file doesn't already exist
      const petDir = getPetDir();
      const filePath = path.join(petDir, `${petId}.json`);
      if (!fs.existsSync(filePath)) {
        this.savePet(petId, data);
        count++;
      }
    }
    // Don't clear old store — user may still need it
    return count;
  }

  // ---- pet data (file-based, Pet/<petId>.json) ----

  savePet(petId: string, data: PersistedPetData): void {
    const petDir = getPetDir();
    const filePath = path.join(petDir, `${petId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }

  loadPet(petId: string): PersistedPetData | null {
    const petDir = getPetDir();
    const filePath = path.join(petDir, `${petId}.json`);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  }

  deletePet(petId: string): void {
    const petDir = getPetDir();
    const filePath = path.join(petDir, `${petId}.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  getAllPetIds(): string[] {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return [];
    return fs.readdirSync(petDir)
      .filter(f => f.endsWith('.json'))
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

  getPetDir(): string {
    return getPetDir();
  }

  // ---- shared memory (electron-store) ----

  saveSharedMemory(data: Array<any>): void {
    this.store.set('sharedMemory', data);
    this.updateTimestamp();
  }

  loadSharedMemory(): Array<any> {
    return this.store.get('sharedMemory');
  }

  // ---- user preferences (electron-store) ----

  savePreferences(prefs: Partial<UserPreferences>): void {
    const current = this.store.get('userPreferences');
    this.store.set('userPreferences', { ...current, ...prefs });
  }

  loadPreferences(): UserPreferences {
    return this.store.get('userPreferences');
  }

  // ---- runtime config (electron-store) ----

  saveRuntimeConfig(data: Record<string, unknown>): void {
    this.store.set('runtimeConfig', data);
    this.updateTimestamp();
  }

  loadRuntimeConfig(): Record<string, unknown> | null {
    return this.store.get('runtimeConfig') || null;
  }

  // ---- full export/import ----

  exportAll(): PersistedData {
    return {
      pets: this.getAllPets(),
      sharedMemory: this.loadSharedMemory(),
      userPreferences: this.loadPreferences(),
      runtimeConfig: this.loadRuntimeConfig() || undefined,
      lastSaved: this.store.get('lastSaved'),
      version: this.store.get('version'),
    };
  }

  importAll(data: PersistedData): void {
    for (const [petId, petData] of Object.entries(data.pets)) {
      this.savePet(petId, petData);
    }
    this.saveSharedMemory(data.sharedMemory);
    this.savePreferences(data.userPreferences);
    if (data.runtimeConfig) this.saveRuntimeConfig(data.runtimeConfig);
  }

  // ---- maintenance ----

  private updateTimestamp(): void {
    this.store.set('lastSaved', new Date().toISOString());
  }

  clearAll(): void {
    // Remove all pet files
    const petDir = getPetDir();
    if (fs.existsSync(petDir)) {
      const files = fs.readdirSync(petDir);
      for (const f of files) {
        if (f.endsWith('.json')) {
          fs.unlinkSync(path.join(petDir, f));
        }
      }
    }
    this.store.clear();
  }

  getStorePath(): string {
    return getPetDir();
  }
}
