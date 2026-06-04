// Shared pet lifecycle actions — used by both IPC handlers and HTTP server.
import * as path from 'path';
import * as fs from 'fs';
import { BrowserWindow } from 'electron';
import type { PetManager, PetInstance } from '../../core/pet-manager';
import type { WindowManager } from '../window-manager';
import type { PetConfig } from '../../core/types';
import { ConfigRuntime } from '../../core/config-runtime';

const MODEL_DIR = path.resolve(__dirname, '..', '..', '..', 'live2d_model');
const VRM_MODEL_DIR = path.resolve(__dirname, '..', '..', '..', 'vrm_model');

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

// ---- Model scanning (Live2D + VRM) ----

export type ModelEntry = { name: string; path: string; modelType: string };

export function scanModels(): ModelEntry[] {
  const results: ModelEntry[] = [];

  // Live2D models (*.model3.json in live2d_model/)
  if (fs.existsSync(MODEL_DIR)) {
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
              modelType: 'live2d-cubism',
            });
          }
        }
      } catch (_) {
        /* skip unreadable dirs */
      }
    }
  }

  // VRM models — scan per-character folders and top-level .vrm files
  if (fs.existsSync(VRM_MODEL_DIR)) {
    try {
      const entries = fs.readdirSync(VRM_MODEL_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === 'shared') continue; // shared animations, not a model
        if (entry.isDirectory()) {
          // Per-character folder: look for .vrm files inside
          const dirPath = path.join(VRM_MODEL_DIR, entry.name);
          try {
            for (const f of fs.readdirSync(dirPath)) {
              if (f.toLowerCase().endsWith('.vrm')) {
                const modelPath = path.join(dirPath, f);
                const relative = path.relative(VRM_MODEL_DIR, modelPath).replace(/\\/g, '/');
                results.push({
                  name: entry.name.replace(/_/g, ' '),
                  path: relative,
                  modelType: '3d-vrm',
                });
              }
            }
          } catch (_) { /* skip unreadable dir */ }
        } else if (entry.name.toLowerCase().endsWith('.vrm')) {
          // Top-level .vrm file (legacy)
          const modelPath = path.join(VRM_MODEL_DIR, entry.name);
          const relative = path.relative(VRM_MODEL_DIR, modelPath).replace(/\\/g, '/');
          results.push({
            name: entry.name.replace('.vrm', '').replace(/_/g, ' '),
            path: relative,
            modelType: '3d-vrm',
          });
        }
      }
    } catch (_) {
      /* skip unreadable dir */
    }
  }

  return results;
}

// ---- Animation scanning (.vrma files) ----

export type AnimationEntry = {
  name: string;       // display name, e.g. "idle_standing"
  path: string;       // relative path, e.g. "shared/idle_standing.vrma"
  source: 'shared' | 'model';  // where the animation lives
};

/**
 * Scan for .vrma animations available to a specific model.
 * Searches the model's own directory first, then the shared directory.
 */
export function scanAnimations(modelRelativePath: string): AnimationEntry[] {
  const results: AnimationEntry[] = [];

  // Determine the model's directory
  const modelDir = path.dirname(path.resolve(VRM_MODEL_DIR, modelRelativePath));

  // Helper: scan a directory and push .vrma files
  function pushFromDir(dir: string, source: 'shared' | 'model'): void {
    if (!fs.existsSync(dir)) return;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.toLowerCase().endsWith('.vrma')) {
          const full = path.join(dir, f);
          const relative = source === 'shared'
            ? path.join('shared', f).replace(/\\/g, '/')
            : path.relative(VRM_MODEL_DIR, full).replace(/\\/g, '/');
          results.push({
            name: f.replace(/\.vrma$/i, '').replace(/_/g, ' '),
            path: relative,
            source,
          });
        }
      }
    } catch (_) { /* skip unreadable */ }
  }

  // Scan shared directory
  pushFromDir(path.join(VRM_MODEL_DIR, 'shared'), 'shared');

  // Scan model directory (if different from shared)
  if (modelDir !== path.join(VRM_MODEL_DIR, 'shared')) {
    pushFromDir(modelDir, 'model');
  }

  return results;
}

export function resolveModelPath(relativePath: string, modelType?: string): string {
  // Auto-detect from path: .vrm file, directory containing .vrm, or Live2D
  if (modelType === '3d-vrm' || relativePath.toLowerCase().endsWith('.vrm')) {
    return path.resolve(VRM_MODEL_DIR, relativePath);
  }
  if (modelType === 'live2d-cubism' || relativePath.endsWith('.model3.json')) {
    return path.resolve(MODEL_DIR, relativePath);
  }
  // Could be a directory — check if it contains .vrm files
  try {
    const fullPath = path.resolve(VRM_MODEL_DIR, relativePath);
    if (fs.statSync(fullPath).isDirectory()) {
      const entries = fs.readdirSync(fullPath);
      if (entries.some((f: string) => f.toLowerCase().endsWith('.vrm'))) {
        return fullPath;
      }
    }
  } catch (_) { /* fall through */ }
  // Default: resolve to Live2D directory
  return path.resolve(MODEL_DIR, relativePath);
}

export function getModelDir(modelType?: string): string {
  if (modelType === '3d-vrm') return VRM_MODEL_DIR;
  return MODEL_DIR;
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
