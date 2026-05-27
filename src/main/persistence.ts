// ============================================================
// Data Persistence Layer — uses electron-store for disk persistence
// ============================================================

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

export class PersistenceManager {
  private store: Store<PersistedData>;

  constructor() {
    this.store = new Store<PersistedData>({
      name: 'agentpet-data',
      defaults: {
        pets: {},
        sharedMemory: [],
        userPreferences: DEFAULT_PREFERENCES,
        lastSaved: new Date().toISOString(),
        version: '1.0.0',
      },
    });
  }

  // ---- pet data ----

  savePet(petId: string, data: PersistedPetData): void {
    const pets = this.store.get('pets');
    pets[petId] = data;
    this.store.set('pets', pets);
    this.updateTimestamp();
  }

  loadPet(petId: string): PersistedPetData | null {
    const pets = this.store.get('pets');
    return pets[petId] || null;
  }

  deletePet(petId: string): void {
    const pets = this.store.get('pets');
    delete pets[petId];
    this.store.set('pets', pets);
    this.updateTimestamp();
  }

  getAllPetIds(): string[] {
    return Object.keys(this.store.get('pets'));
  }

  getAllPets(): Record<string, PersistedPetData> {
    return this.store.get('pets');
  }

  // ---- shared memory ----

  saveSharedMemory(data: Array<any>): void {
    this.store.set('sharedMemory', data);
    this.updateTimestamp();
  }

  loadSharedMemory(): Array<any> {
    return this.store.get('sharedMemory');
  }

  // ---- user preferences ----

  savePreferences(prefs: Partial<UserPreferences>): void {
    const current = this.store.get('userPreferences');
    this.store.set('userPreferences', { ...current, ...prefs });
  }

  loadPreferences(): UserPreferences {
    return this.store.get('userPreferences');
  }

  // ---- runtime config ----

  saveRuntimeConfig(data: Record<string, unknown>): void {
    this.store.set('runtimeConfig', data);
    this.updateTimestamp();
  }

  loadRuntimeConfig(): Record<string, unknown> | null {
    return this.store.get('runtimeConfig') || null;
  }

  // ---- full export/import ----

  exportAll(): PersistedData {
    return this.store.store;
  }

  importAll(data: PersistedData): void {
    this.store.set(data);
  }

  // ---- maintenance ----

  private updateTimestamp(): void {
    this.store.set('lastSaved', new Date().toISOString());
  }

  clearAll(): void {
    this.store.clear();
  }

  getStorePath(): string {
    return this.store.path;
  }
}
