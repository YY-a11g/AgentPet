// Shared pet lifecycle actions — used by both IPC handlers and HTTP server.
import * as path from 'path';
import * as fs from 'fs';
import { BrowserWindow } from 'electron';
import type { PetManager, PetInstance } from '../../core/pet-manager';
import type { WindowManager } from '../window-manager';
import type { PetConfig } from '../../core/types';
import { ConfigRuntime } from '../../core/config-runtime';

const MODEL_DIR = path.resolve(__dirname, '..', '..', '..', 'live2d_model');

export async function createPetWithWindow(
  petManager: PetManager,
  windowManager: WindowManager,
  overrides: Partial<PetConfig>,
): Promise<{ petId: string; config: PetConfig }> {
  const instance = petManager.createPet(overrides);
  await initPetWindow(instance, windowManager);
  return { petId: instance.config.id, config: instance.config };
}

export async function clonePetWithWindow(
  petManager: PetManager,
  windowManager: WindowManager,
  sourcePetId: string,
): Promise<{ petId: string; config: PetConfig }> {
  const instance = petManager.clonePet(sourcePetId);
  await initPetWindow(instance, windowManager);
  return { petId: instance.config.id, config: instance.config };
}

async function initPetWindow(instance: PetInstance, windowManager: WindowManager): Promise<void> {
  const win = windowManager.createWindow(instance.config.id, instance.state.position);
  const initPayload = {
    config: instance.config,
    state: instance.state,
    mouseConfig: ConfigRuntime.get('mouseInteractions'),
  };
  win.browserWindow.webContents.on('did-finish-load', () => {
    win.browserWindow.webContents.send('pet:init', initPayload);
  });
  await win.browserWindow.loadFile('dist/renderer/index.html');
}

export function destroyPetWithWindow(
  petManager: PetManager,
  windowManager: WindowManager,
  petId: string,
): void {
  windowManager.destroyWindow(petId);
  petManager.destroyPet(petId);
}

export function petListSummary(petManager: PetManager) {
  return petManager.getAllPets().map((p) => ({
    petId: p.config.id,
    name: p.config.name,
    role: p.config.role,
    state: p.state.agentState,
    emotion: p.emotion.current,
  }));
}

export function openChatWindow(
  chatWindows: Map<string, BrowserWindow>,
  petManager: PetManager,
  petId: string,
): void {
  const pet = petManager.getPet(petId);
  if (!pet) return;

  const existing = chatWindows.get(petId);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return;
  }

  const petColor = getPetColorHex(pet.config.role);
  const preloadPath = path.resolve(__dirname, '..', 'preload-chat.js');
  const chatWin = new BrowserWindow({
    width: 380,
    height: 520,
    title: `${pet.config.name} - Chat`,
    resizable: true,
    minimizable: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  chatWindows.set(petId, chatWin);

  chatWin.on('closed', () => {
    chatWindows.delete(petId);
  });

  chatWin.webContents.on('did-finish-load', () => {
    chatWin.webContents.send('chat:init', {
      petId,
      petName: pet.config.name,
      petColor,
    });
  });

  chatWin.loadFile('dist/renderer/chat.html');
}

// ---- Live2D model scanning ----

export type ModelEntry = { name: string; path: string };

export function scanModels(): ModelEntry[] {
  if (!fs.existsSync(MODEL_DIR)) return [];

  const results: ModelEntry[] = [];
  const entries = fs.readdirSync(MODEL_DIR, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(MODEL_DIR, entry.name);
    const rtPath = path.join(dirPath, 'runtime');
    const searchDir = fs.existsSync(rtPath) ? rtPath : dirPath;
    try {
      for (const f of fs.readdirSync(searchDir)) {
        if (f.endsWith('.model3.json')) {
          const modelPath = path.join(searchDir, f);
          const relative = path.relative(MODEL_DIR, modelPath).replace(/\\/g, '/');
          results.push({
            name: entry.name.replace(/_/g, ' ') + ' (' + f.replace('.model3.json', '') + ')',
            path: relative,
          });
        }
      }
    } catch (_) {
      /* skip unreadable dirs */
    }
  }
  return results;
}

export function resolveModelPath(relativePath: string): string {
  return path.resolve(MODEL_DIR, relativePath);
}

export function getModelDir(): string {
  return MODEL_DIR;
}

// ---- Layout sync ----

export function syncLayoutToWindows(
  petManager: PetManager,
  windowManager: WindowManager,
): void {
  for (const pet of petManager.getAllPets()) {
    windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
  }
}

// ---- Color ----

function getPetColorHex(role: string): string {
  switch (role) {
    case 'assistant':
      return '#42a5f5';
    case 'butler':
      return '#78909c';
    case 'researcher':
      return '#ab47bc';
    case 'companion':
      return '#ff9966';
    case 'cheerleader':
      return '#ef5350';
    default:
      return '#ff9966';
  }
}
