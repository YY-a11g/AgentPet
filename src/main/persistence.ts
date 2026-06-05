// Data Persistence Layer — each pet has its own folder under Pet/
//
// Pet/
//   <pet-name>/               ← folder named after pet (sanitized)
//     config.json             ← pet config + state + memory
//     chat.json               ← conversation history (separate file)
//     soul.md                 ← pet personality / backstory
//     avatar.png              ← pet avatar image
//   preferences.json
//   runtime-config.json
//   shared-memory.json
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
  agentState: any;
  behaviorState: any;
  emotionState: any;
};

export type PersistedChatData = Array<{
  id: string; role: string; content: string; timestamp: number;
}>;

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
  llmProvider: 'deepseek', llmModel: 'deepseek-chat', llmApiKey: '',
  coordinationStrategy: 'democratic', autoStart: false,
  language: 'zh', theme: 'light',
};

function getPetDir(): string {
  const base = path.resolve(__dirname, '..', '..');
  const petDir = path.join(base, 'Pet');
  if (!fs.existsSync(petDir)) fs.mkdirSync(petDir, { recursive: true });
  return petDir;
}

function sanitizeName(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').substring(0, 64);
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch { return fallback; }
}

function writeJson(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export class PersistenceManager {
  private getPetFolder(petId: string, petName?: string): string {
    if (petName) {
      const nameDir = path.join(getPetDir(), sanitizeName(petName));
      if (fs.existsSync(nameDir)) return nameDir;
    }
    const uuidDir = path.join(getPetDir(), petId);
    if (fs.existsSync(uuidDir)) return uuidDir;
    const newDir = petName ? path.join(getPetDir(), sanitizeName(petName)) : uuidDir;
    if (!fs.existsSync(newDir)) fs.mkdirSync(newDir, { recursive: true });
    return newDir;
  }

  savePet(petId: string, data: PersistedPetData): void {
    const folder = this.getPetFolder(petId, data.config?.name);
    writeJson(path.join(folder, 'config.json'), data);
  }

  loadPet(petId: string): PersistedPetData | null {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return null;
    for (const entry of fs.readdirSync(petDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cfg = readJson<PersistedPetData | null>(path.join(petDir, entry.name, 'config.json'), null);
      if (cfg?.config?.id === petId) return cfg;
    }
    return null;
  }

  deletePet(petId: string): void {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return;
    for (const entry of fs.readdirSync(petDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cfg = readJson<PersistedPetData | null>(path.join(petDir, entry.name, 'config.json'), null);
      if (cfg?.config?.id === petId) {
        fs.rmSync(path.join(petDir, entry.name), { recursive: true, force: true });
        return;
      }
    }
  }

  getAllPetIds(): string[] {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return [];
    const ids: string[] = [];
    for (const entry of fs.readdirSync(petDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const cfg = readJson<any>(path.join(petDir, entry.name, 'config.json'), null);
      if (cfg?.config?.id) ids.push(cfg.config.id);
    }
    return ids;
  }

  getAllPets(): Record<string, PersistedPetData> {
    const result: Record<string, PersistedPetData> = {};
    for (const petId of this.getAllPetIds()) {
      const data = this.loadPet(petId);
      if (data) result[petId] = data;
    }
    return result;
  }

  renamePetFolder(petId: string, newName: string): void {
    const petDir = getPetDir();
    for (const entry of fs.readdirSync(petDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cfg = readJson<any>(path.join(petDir, entry.name, 'config.json'), null);
      if (cfg?.config?.id === petId) {
        const newFolder = sanitizeName(newName);
        if (entry.name !== newFolder) {
          const newPath = path.join(petDir, newFolder);
          if (!fs.existsSync(newPath)) {
            fs.renameSync(path.join(petDir, entry.name), newPath);
          }
        }
        return;
      }
    }
  }

  // ---- chat history (Pet/<name>/chat.json) ----

  saveChat(petId: string, petName: string, data: PersistedChatData): void {
    const folder = this.getPetFolder(petId, petName);
    writeJson(path.join(folder, 'chat.json'), data);
  }

  loadChat(petId: string): PersistedChatData {
    const petData = this.loadPet(petId);
    if (!petData) return [];
    const folder = this.getPetFolder(petId, petData.config.name);
    return readJson<PersistedChatData>(path.join(folder, 'chat.json'), []);
  }

  // ---- pet soul ----

  saveSoul(petId: string, content: string): void {
    const petData = this.loadPet(petId);
    const folder = petData ? this.getPetFolder(petId, petData.config.name) : this.getPetFolder(petId);
    fs.writeFileSync(path.join(folder, 'soul.md'), content, 'utf8');
  }

  loadSoul(petId: string): string {
    const petData = this.loadPet(petId);
    if (!petData) return '';
    const folder = this.getPetFolder(petId, petData.config.name);
    const p = path.join(folder, 'soul.md');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  }

  // ---- pet avatar ----

  saveAvatarBase64(petId: string, base64: string): void {
    const petData = this.loadPet(petId);
    const folder = petData ? this.getPetFolder(petId, petData.config.name) : this.getPetFolder(petId);
    fs.writeFileSync(path.join(folder, 'avatar.png'), Buffer.from(base64.replace(/^data:image\/\w+;base64,/, ''), 'base64'));
  }

  getAvatarDataUrl(petId: string): string {
    const petData = this.loadPet(petId);
    if (!petData) return '';
    const folder = this.getPetFolder(petId, petData.config.name);
    const p = path.join(folder, 'avatar.png');
    return fs.existsSync(p) ? 'data:image/png;base64,' + fs.readFileSync(p).toString('base64') : '';
  }

  // ---- shared memory ----
  saveSharedMemory(data: Array<any>): void { writeJson(path.join(getPetDir(), 'shared-memory.json'), data); }
  loadSharedMemory(): Array<any> { return readJson<Array<any>>(path.join(getPetDir(), 'shared-memory.json'), []); }

  // ---- preferences ----
  savePreferences(prefs: Partial<UserPreferences>): void {
    writeJson(path.join(getPetDir(), 'preferences.json'), { ...this.loadPreferences(), ...prefs });
  }
  loadPreferences(): UserPreferences {
    return readJson<UserPreferences>(path.join(getPetDir(), 'preferences.json'), DEFAULT_PREFERENCES);
  }

  // ---- runtime config ----
  saveRuntimeConfig(data: Record<string, unknown>): void { writeJson(path.join(getPetDir(), 'runtime-config.json'), data); }
  loadRuntimeConfig(): Record<string, unknown> | null { return readJson<Record<string, unknown> | null>(path.join(getPetDir(), 'runtime-config.json'), null); }

  // ---- full export/import ----
  exportAll(): PersistedData {
    return {
      pets: this.getAllPets(), sharedMemory: this.loadSharedMemory(),
      userPreferences: this.loadPreferences(), runtimeConfig: this.loadRuntimeConfig() || undefined,
      lastSaved: new Date().toISOString(), version: '1.0.0',
    };
  }
  importAll(data: PersistedData): void {
    for (const [petId, petData] of Object.entries(data.pets)) this.savePet(petId, petData);
    if (data.sharedMemory) this.saveSharedMemory(data.sharedMemory);
    this.savePreferences(data.userPreferences);
    if (data.runtimeConfig) this.saveRuntimeConfig(data.runtimeConfig);
  }

  clearAll(): void {
    const petDir = getPetDir();
    if (!fs.existsSync(petDir)) return;
    for (const entry of fs.readdirSync(petDir, { withFileTypes: true })) {
      const full = path.join(petDir, entry.name);
      if (entry.isDirectory()) fs.rmSync(full, { recursive: true, force: true });
      else if (entry.name.endsWith('.json')) fs.unlinkSync(full);
    }
  }

  getStorePath(): string { return getPetDir(); }
}