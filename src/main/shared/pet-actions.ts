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
const GLB_MODEL_DIR = path.resolve(__dirname, '..', '..', '..', 'glb_model');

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
    role: p.config.name,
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
    existing.close();
    return;
  }

  const petColor = getPetColorHex(pet.config.name);
  const preloadPath = path.resolve(__dirname, '..', 'preload-chat.js');
  const chatWin = new BrowserWindow({
    width: 380,
    height: 520,
    title: `${pet.config.name} - Chat`,
    resizable: true,
    minimizable: true,
    alwaysOnTop: true,
    autoHideMenuBar: true,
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
    // Try to load avatar from pet folder
    let avatarUrl = '';
    try {
      const petDir = require('path').resolve(__dirname, '..', '..', '..', 'Pet');
      const entries = require('fs').readdirSync(petDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const cfgPath = require('path').join(petDir, e.name, 'config.json');
        if (require('fs').existsSync(cfgPath)) {
          const cfg = JSON.parse(require('fs').readFileSync(cfgPath, 'utf8'));
          if (cfg.config?.id === petId) {
            const avPath = require('path').join(petDir, e.name, 'avatar.png');
            if (require('fs').existsSync(avPath)) {
              avatarUrl = 'data:image/png;base64,' + require('fs').readFileSync(avPath).toString('base64');
            }
            break;
          }
        }
      }
    } catch (_) { /* ignore */ }
    chatWin.webContents.send('chat:init', {
      petId,
      petName: pet.config.name,
      petColor,
      petAvatar: avatarUrl,
    });
  });

  chatWin.loadFile('dist/renderer/chat.html');
}

// ---- Model scanning (Live2D + VRM) ----

export type ModelEntry = { name: string; path: string; modelType: string };

let _modelCache: ModelEntry[] | null = null;

export function scanModels(): ModelEntry[] {
  if (_modelCache) return _modelCache;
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

  // GLB models — scan per-character folders and top-level .glb files
  if (fs.existsSync(GLB_MODEL_DIR)) {
    try {
      const entries = fs.readdirSync(GLB_MODEL_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const dirPath = path.join(GLB_MODEL_DIR, entry.name);
          try {
            // Main model: .glb file with the same name as the folder
            const mainGlb = entry.name + '.glb';
            const mainPath = path.join(dirPath, mainGlb);
            if (fs.existsSync(mainPath)) {
              const relative = path.relative(GLB_MODEL_DIR, mainPath).replace(/\\/g, '/');
              results.push({
                name: entry.name.replace(/_/g, ' '),
                path: relative,
                modelType: '3d-glb',
              });
            } else {
              // Fallback: any .glb in the folder
              for (const f of fs.readdirSync(dirPath)) {
                if (f.toLowerCase().endsWith('.glb')) {
                  const modelPath = path.join(dirPath, f);
                  const relative = path.relative(GLB_MODEL_DIR, modelPath).replace(/\\/g, '/');
                  results.push({
                    name: entry.name.replace(/_/g, ' '),
                    path: relative,
                    modelType: '3d-glb',
                  });
                }
              }
            }
          } catch (_) { /* skip */ }
        } else if (entry.name.toLowerCase().endsWith('.glb')) {
          const relative = path.relative(GLB_MODEL_DIR, path.join(GLB_MODEL_DIR, entry.name)).replace(/\\/g, '/');
          results.push({
            name: entry.name.replace('.glb', '').replace(/_/g, ' '),
            path: relative,
            modelType: '3d-glb',
          });
        }
      }
    } catch (_) { /* skip */ }
  }

  _modelCache = results;
  return results;
}

export function invalidateModelCache(): void { _modelCache = null; }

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

// ---- Unified action scanning (Live2D + VRM + GLB) ----

export type UnifiedAction = {
  name: string;          // display name (from .md or filename)
  file: string;          // action file name (e.g. "walk.vrma")
  path: string;          // relative path to action file
  source: 'model' | 'shared';  // where the action lives
  modelType: string;     // '3d-vrm' | '3d-glb' | 'live2d-cubism'
  description: string;   // from .md file
  triggerState: string;  // suggested trigger state
  isLoop: boolean;       // looping or one-shot
  duration: string;      // estimated duration
  autoTrigger: boolean;  // auto-trigger on state change
};

function parseActionMd(dir: string, baseName: string): { description: string; triggerState: string; isLoop: boolean; duration: string; autoTrigger: boolean } {
  const mdPath = path.join(dir, baseName + '.md');
  const defaults = { description: '', triggerState: baseName.toLowerCase(), isLoop: false, duration: '', autoTrigger: false };
  try {
    if (!fs.existsSync(mdPath)) return defaults;
    const content = fs.readFileSync(mdPath, 'utf8');
    const lines = content.split('\n');
    let desc = '';
    let trigger = baseName.toLowerCase();
    let loop = false;
    let duration = '';
    let auto = false;
    let inDesc = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('## 描述') || trimmed.startsWith('## Description')) { inDesc = true; continue; }
      if (trimmed.startsWith('## ') && !trimmed.startsWith('## 描述')) { inDesc = false; }
      if (inDesc && trimmed && !trimmed.startsWith('#')) { desc += (desc ? ' ' : '') + trimmed; }
      if (trimmed.startsWith('- 状态:') || trimmed.startsWith('- State:')) trigger = trimmed.split(':')[1]?.trim() || trigger;
      if (trimmed.startsWith('- 循环:') || trimmed.startsWith('- Loop:')) loop = trimmed.toLowerCase().includes('是') || trimmed.toLowerCase().includes('yes') || trimmed.toLowerCase().includes('true');
      if (trimmed.startsWith('- 预估时长:') || trimmed.startsWith('- Duration:')) duration = trimmed.split(':')[1]?.trim() || '';
      if (trimmed.startsWith('- 自动触发:') || trimmed.startsWith('- Auto-trigger:')) auto = trimmed.toLowerCase().includes('是') || trimmed.toLowerCase().includes('yes') || trimmed.toLowerCase().includes('true');
    }
    return { description: desc, triggerState: trigger, isLoop: loop, duration, autoTrigger: auto };
  } catch (_) { return defaults; }
}

/**
 * Scan available actions for a model across all model types.
 */
export function scanUnifiedActions(modelPath: string, modelType: string): UnifiedAction[] {
  const results: UnifiedAction[] = [];
  const mdCache = new Map<string, any>();

  if (modelType === 'live2d-cubism') {
    const fullPath = path.resolve(MODEL_DIR, modelPath);
    const dir = path.dirname(fullPath);
    try {
      const jsonPath = fs.existsSync(fullPath) ? fullPath : path.join(dir, path.basename(fullPath));
      if (fs.existsSync(jsonPath)) {
        const modelJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const motions: Record<string, any[]> = modelJson.FileReferences?.Motions || {};
        for (const [group, files] of Object.entries(motions)) {
          const groupName = group || 'default';
          for (const f of (files as any[])) {
            const fileName = (f.File || f.file || '');
            const baseName = fileName.replace(/\.[^.]*$/, '');
            const md = parseActionMd(dir, baseName);
            results.push({
              name: md.description ? `${groupName}: ${md.description}` : `${groupName}: ${baseName}`,
              file: fileName, path: path.relative(MODEL_DIR, path.join(dir, fileName)).replace(/\\/g, '/'),
              source: 'model', modelType: 'live2d-cubism',
              description: md.description || `${groupName} 动作`,
              triggerState: md.triggerState || groupName.toLowerCase(),
              isLoop: groupName === 'Idle' ? true : md.isLoop,
              duration: md.duration, autoTrigger: groupName === 'Idle' ? true : md.autoTrigger,
            });
          }
        }
      }
    } catch (_) { /* skip */ }
  }

  if (modelType === '3d-vrm') {
    const fullModelPath = path.resolve(VRM_MODEL_DIR, modelPath);
    const modelDir = path.dirname(fullModelPath);
    const scanDirs = [
      { dir: modelDir, source: 'model' as const },
      { dir: path.join(VRM_MODEL_DIR, 'shared'), source: 'shared' as const },
    ];
    const seen = new Set<string>();
    for (const { dir, source } of scanDirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir)) {
          if (!f.toLowerCase().endsWith('.vrma')) continue;
          const baseName = f.replace(/\.vrma$/i, '');
          if (seen.has(baseName)) continue;
          seen.add(baseName);
          const md = mdCache.get(baseName) || parseActionMd(dir, baseName);
          mdCache.set(baseName, md);
          results.push({
            name: baseName.replace(/_/g, ' '),
            file: f,
            path: source === 'shared' ? path.join('shared', f).replace(/\\/g, '/') : path.relative(VRM_MODEL_DIR, path.join(dir, f)).replace(/\\/g, '/'),
            source, modelType: '3d-vrm',
            description: md.description || `${baseName} 动作`,
            triggerState: md.triggerState || baseName.toLowerCase(),
            isLoop: md.isLoop, duration: md.duration, autoTrigger: md.autoTrigger,
          });
        }
      } catch (_) { /* skip */ }
    }
  }

  if (modelType === '3d-glb') {
    const fullModelPath = path.resolve(GLB_MODEL_DIR, modelPath);
    const modelDir = path.dirname(fullModelPath);
    const mainFileName = path.basename(fullModelPath).toLowerCase();
    try {
      if (fs.existsSync(modelDir)) {
        for (const f of fs.readdirSync(modelDir)) {
          if (!f.toLowerCase().endsWith('.glb')) continue;
          if (f.toLowerCase() === mainFileName) continue;
          const baseName = f.replace(/\.glb$/i, '');
          const md = parseActionMd(modelDir, baseName);
          results.push({
            name: baseName.replace(/_/g, ' '),
            file: f,
            path: path.relative(GLB_MODEL_DIR, path.join(modelDir, f)).replace(/\\/g, '/'),
            source: 'model', modelType: '3d-glb',
            description: md.description || `${baseName} 动作`,
            triggerState: md.triggerState || baseName.toLowerCase(),
            isLoop: md.isLoop, duration: md.duration, autoTrigger: md.autoTrigger,
          });
        }
      }
    } catch (_) { /* skip */ }
  }

  return results;
}

export function resolveModelPath(relativePath: string, modelType?: string): string {
  // Auto-detect from path: .vrm file, .glb file, directory containing either, or Live2D
  if (modelType === '3d-vrm' || relativePath.toLowerCase().endsWith('.vrm')) {
    return path.resolve(VRM_MODEL_DIR, relativePath);
  }
  if (modelType === '3d-glb' || relativePath.toLowerCase().endsWith('.glb')) {
    return path.resolve(GLB_MODEL_DIR, relativePath);
  }
  if (modelType === 'live2d-cubism' || relativePath.endsWith('.model3.json')) {
    return path.resolve(MODEL_DIR, relativePath);
  }
  // Could be a directory — check what kind
  try {
    const fullPath = path.resolve(VRM_MODEL_DIR, relativePath);
    if (fs.statSync(fullPath).isDirectory()) {
      const entries = fs.readdirSync(fullPath);
      if (entries.some((f: string) => f.toLowerCase().endsWith('.vrm'))) return fullPath;
    }
  } catch (_) { /* fall through */ }
  try {
    const fullPath = path.resolve(GLB_MODEL_DIR, relativePath);
    if (fs.statSync(fullPath).isDirectory()) {
      const entries = fs.readdirSync(fullPath);
      if (entries.some((f: string) => f.toLowerCase().endsWith('.glb'))) return fullPath;
    }
  } catch (_) { /* fall through */ }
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
