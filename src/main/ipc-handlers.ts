// ============================================================
// IPC Handlers — bridge between main process and renderer
// ============================================================

import { ipcMain, BrowserWindow, dialog, Notification, Menu } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { PetManager, PetInstance } from '../core/pet-manager';
import { WindowManager } from './window-manager';
import { PersistenceManager } from './persistence';
import {
  PetConfig, AgentState, WindowPosition, PetRole,
  CoordinationStrategy, EmotionVector, ToolDefinition,
} from '../core/types';
import { ConfigRuntime, MouseInteractionConfig } from '../core/config-runtime';

export type IPCHandlerContext = {
  petManager: PetManager;
  windowManager: WindowManager;
  chatWindows: Map<string, BrowserWindow>;
  persistence: PersistenceManager;
};

export function registerIPCHandlers(ctx: IPCHandlerContext): void {
  const { petManager, windowManager } = ctx;

  // ==================== Debug / Logging ====================

  ipcMain.on('log', (_event, message: string) => {
    console.log(message);
  });

  // ==================== Pet Lifecycle ====================

  ipcMain.handle('pet:create', async (_event, overrides: Partial<PetConfig>) => {
    const instance = petManager.createPet(overrides);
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

    return { petId: instance.config.id, config: instance.config };
  });

  ipcMain.handle('pet:destroy', async (_event, petId: string) => {
    windowManager.destroyWindow(petId);
    petManager.destroyPet(petId);
    return { success: true };
  });

  ipcMain.handle('pet:clone', async (_event, sourcePetId: string) => {
    const instance = petManager.clonePet(sourcePetId);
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
    return { petId: instance.config.id, config: instance.config };
  });

  ipcMain.handle('pet:list', async () => {
    return petManager.getAllPets().map(p => ({
      petId: p.config.id,
      name: p.config.name,
      role: p.config.role,
      state: p.state.agentState,
      emotion: p.emotion.current,
    }));
  });

  // ==================== Instructions & Conversation ====================

  ipcMain.handle('pet:instruct', async (_event, petId: string, instruction: string) => {
    return petManager.processInstruction(petId, instruction);
  });

  ipcMain.handle('pet:converse', async (_event, petId: string, message: string) => {
    return petManager.converse(petId, message);
  });

  // Chat window: send message to pet's AgentEngine, get LLM response
  ipcMain.handle('chat:send', async (event, petId: string, message: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return { text: 'Pet not found' };

    try {
      const response = await pet.agent.converse([
        { id: 'sys', role: 'system', content: '', timestamp: Date.now() },
        { id: 'usr', role: 'user', content: message, timestamp: Date.now() },
      ]);
      const chatWin = ctx.chatWindows.get(petId);
      if (chatWin && !chatWin.isDestroyed()) {
        chatWin.webContents.send('chat:response', { text: response });
      }
      return { text: response };
    } catch (err: any) {
      const chatWin = ctx.chatWindows.get(petId);
      if (chatWin && !chatWin.isDestroyed()) {
        chatWin.webContents.send('chat:error', { text: err.message });
      }
      return { text: 'Error: ' + err.message };
    }
  });

  // Open a chat window for a pet
  ipcMain.handle('chat:open', async (_event, petId: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return;

    // Close existing chat window for this pet if any
    const existing = ctx.chatWindows.get(petId);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return;
    }

    const petColor = getPetColorHex(pet.config.role);
    const chatWin = new BrowserWindow({
      width: 380, height: 520,
      title: `${pet.config.name} - Chat`,
      resizable: true,
      minimizable: true,
      alwaysOnTop: true,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });

    ctx.chatWindows.set(petId, chatWin);

    chatWin.on('closed', () => {
      ctx.chatWindows.delete(petId);
    });

    // Register listener BEFORE loadFile (event fires during load)
    chatWin.webContents.on('did-finish-load', () => {
      chatWin.webContents.send('chat:init', {
        petId,
        petName: pet.config.name,
        petColor,
      });
    });

    await chatWin.loadFile('dist/renderer/chat.html');
  });

  // ==================== Window Control ====================

  ipcMain.handle('window:getBounds', async (_event, petId: string) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) return null;
    const [x, y] = win.browserWindow.getPosition();
    const [w, h] = win.browserWindow.getSize();
    return { x, y, width: w, height: h };
  });

  ipcMain.handle('window:move', async (_event, petId: string, x: number, y: number) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) return { success: true };

    windowManager.moveWindow(petId, x, y);

    // Re-assert the original window size after move.
    // On some platforms (Win11 + transparent frameless), setPosition can
    // trigger a DPI-related resize.  Use intendedWidth/Height (set at
    // creation time) rather than win.position (which gets overwritten by
    // the 'resize' event listener when the size drifts).
    // Use setBounds to work around Electron bug #42258.
    const [curW, curH] = win.browserWindow.getSize();
    if (curW !== win.intendedWidth || curH !== win.intendedHeight) {
      console.log(`[AgentPet] Window size drifted: ${curW}x${curH} → restoring ${win.intendedWidth}x${win.intendedHeight}`);
      const [x, y] = win.browserWindow.getPosition();
      win.browserWindow.setBounds({ x, y, width: win.intendedWidth, height: win.intendedHeight });
    }

    petManager.setPetPosition(petId, { x, y, width: win.intendedWidth, height: win.intendedHeight });
    return { success: true };
  });

  ipcMain.handle('window:resize', async (_event, petId: string, width: number, height: number) => {
    const win = windowManager.getWindow(petId);
    if (win) {
      win.intendedWidth = width;
      win.intendedHeight = height;
    }
    windowManager.resizeWindow(petId, width, height);
    return { success: true };
  });

  ipcMain.handle('window:focus', async (_event, petId: string) => {
    windowManager.bringToFront(petId);
    petManager.focusPet(petId);
    return { success: true };
  });

  ipcMain.handle('window:hide', async (_event, petId: string) => {
    windowManager.hideWindow(petId);
    petManager.setPetVisibility(petId, false);
    return { success: true };
  });

  ipcMain.handle('window:show', async (_event, petId: string) => {
    windowManager.showWindow(petId);
    petManager.setPetVisibility(petId, true);
    return { success: true };
  });

  ipcMain.handle('window:bringToFront', async (_event, petId: string) => {
    windowManager.bringToFront(petId);
    return { success: true };
  });

  // ==================== Layout ====================

  ipcMain.handle('layout:row', async () => {
    petManager.arrangeRow(20);
    // Sync window positions
    for (const pet of petManager.getAllPets()) {
      windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
    }
    return { success: true };
  });

  ipcMain.handle('layout:aggregate', async (_event, cx: number, cy: number) => {
    petManager.arrangeAggregate(cx, cy);
    for (const pet of petManager.getAllPets()) {
      windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
    }
    return { success: true };
  });

  ipcMain.handle('layout:scatter', async () => {
    // Get screen size from any window
    const wins = windowManager.getAllPositions();
    petManager.arrangeScatter(1920, 1080); // TODO: get actual screen size
    for (const pet of petManager.getAllPets()) {
      windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
    }
    return { success: true };
  });

  // ==================== Coordination ====================

  ipcMain.handle('coordinator:strategy', async (_event, strategy: CoordinationStrategy) => {
    petManager.setCoordinationStrategy(strategy);
    return { success: true };
  });

  ipcMain.handle('coordinator:setMaster', async (_event, petId: string) => {
    petManager.setMasterPet(petId);
    return { success: true };
  });

  // ==================== State Queries ====================

  ipcMain.handle('pet:getState', async (_event, petId: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return null;
    return {
      config: pet.config,
      state: pet.state,
      agentState: pet.agent.currentState,
      emotion: pet.emotion.current,
      mood: pet.emotion.mood,
      plan: pet.agent.currentPlan,
    };
  });

  ipcMain.handle('pet:getAllStates', async () => {
    return petManager.getAllPets().map(pet => ({
      petId: pet.config.id,
      name: pet.config.name,
      agentState: pet.agent.currentState,
      emotion: pet.emotion.current,
      mood: pet.emotion.mood,
      position: pet.state.position,
    }));
  });

  // ==================== Memory ====================

  ipcMain.handle('memory:query', async (_event, petId: string, query: any) => {
    const pet = petManager.getPet(petId);
    if (!pet) return [];
    return pet.memory.query(query);
  });

  ipcMain.handle('memory:search', async (_event, petId: string, semanticQuery: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return [];
    return pet.memory.search(semanticQuery);
  });

  ipcMain.handle('memory:shared', async () => {
    return petManager.getSharedMemory().buildUserProfile();
  });

  // ==================== Persistence ====================

  ipcMain.handle('persist:all', async () => {
    petManager.persistAll();
    return { success: true };
  });

  ipcMain.handle('persist:pet', async (_event, petId: string) => {
    const pet = petManager.getPet(petId);
    if (pet) petManager.persistPetState(pet);
    return { success: true };
  });

  // ==================== Config ====================

  ipcMain.handle('config:getLLM', async () => {
    return petManager.getLLMConfig();
  });

  ipcMain.handle('config:updateLLM', async (_event, cfg: { provider?: string; model?: string; apiKey?: string }) => {
    // Update runtime
    petManager.updateLLMConfig(cfg);

    // Persist to disk for next launch
    ctx.persistence.savePreferences({
      llmProvider: cfg.provider,
      llmModel: cfg.model,
      llmApiKey: cfg.apiKey,
    });

    console.log('[AgentPet] LLM config saved and persisted:', {
      provider: cfg.provider,
      model: cfg.model,
      apiKey: cfg.apiKey ? '***configured***' : 'not set',
    });

    return { success: true };
  });

  // ==================== Tools ====================

  ipcMain.handle('tools:list', async (_event, petId: string) => {
    return petManager.getToolScheduler().getAvailableTools(petId).map((t: ToolDefinition) => ({
      name: t.name,
      description: t.description,
      category: t.category,
      risk: t.risk,
    }));
  });

  // ==================== Context Menu ====================

  ipcMain.on('show-pet-context-menu', (event, petId: string, coords: { x: number; y: number }) => {
    const pet = petManager.getPet(petId);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;

    const menu = Menu.buildFromTemplate([
      {
        label: pet ? `${pet.config.name} — ${pet.config.role}` : 'AgentPet',
        enabled: false,
      },
      { type: 'separator' },
      {
        label: '打开聊天',
        click: () => {
          const existing = ctx.chatWindows.get(petId);
          if (existing && !existing.isDestroyed()) { existing.focus(); return; }
          const petColor = getPetColorHex(pet?.config.role || 'companion');
          const chatWin = new BrowserWindow({
            width: 380, height: 520,
            title: `${pet?.config.name || 'Pet'} - Chat`,
            resizable: true, minimizable: true, alwaysOnTop: true,
            webPreferences: { nodeIntegration: true, contextIsolation: false },
          });
          ctx.chatWindows.set(petId, chatWin);
          chatWin.on('closed', () => { ctx.chatWindows.delete(petId); });
          chatWin.webContents.on('did-finish-load', () => {
            chatWin.webContents.send('chat:init', { petId, petName: pet?.config.name || 'Pet', petColor });
          });
          chatWin.loadFile('dist/renderer/chat.html');
        },
      },
      {
        label: '隐藏宠物',
        click: () => {
          windowManager.hideWindow(petId);
          petManager.setPetVisibility(petId, false);
        },
      },
      { type: 'separator' },
      {
        label: '删除宠物',
        click: () => {
          windowManager.destroyWindow(petId);
          petManager.destroyPet(petId);
        },
      },
    ]);

    menu.popup({ window: win, x: coords.x, y: coords.y });
  });

  ipcMain.handle('dialog:confirm', async (_event, title: string, message: string) => {
    const result = await dialog.showMessageBox({
      type: 'question',
      buttons: ['取消', '确认'],
      defaultId: 1,
      title,
      message,
    });
    return result.response === 1;
  });

  ipcMain.handle('notification:show', async (_event, title: string, body: string) => {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show();
    }
    return { success: true };
  });

  // ==================== Model Management ====================

  // Discover available Live2D models in the live2d_model directory
  ipcMain.handle('model:list', async () => {
    const modelDir = path.resolve(__dirname, '..', '..', 'live2d_model');
    if (!fs.existsSync(modelDir)) return [];

    const results: { name: string; path: string }[] = [];
    const entries = fs.readdirSync(modelDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Look for .model3.json files (may be in runtime/ subdirectory)
      const dirPath = path.join(modelDir, entry.name);
      const rtPath = path.join(dirPath, 'runtime');
      const searchDir = fs.existsSync(rtPath) ? rtPath : dirPath;
      try {
        const files = fs.readdirSync(searchDir);
        for (const f of files) {
          if (f.endsWith('.model3.json')) {
            const modelPath = path.join(searchDir, f);
            // Convert to live2d:// URL path
            const relative = path.relative(modelDir, modelPath).replace(/\\/g, '/');
            results.push({
              name: entry.name.replace(/_/g, ' ') + ' (' + f.replace('.model3.json', '') + ')',
              path: relative,
            });
          }
        }
      } catch (_) { /* skip unreadable dirs */ }
    }
    return results;
  });

  // Switch a pet's Live2D model at runtime
  ipcMain.handle('pet:switchModel', async (_event, petId: string, modelPath: string) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) throw new Error('Pet window not found');

    // Resolve the relative model path to a full filesystem path
    const modelDir = path.resolve(__dirname, '..', '..', 'live2d_model');
    const fullPath = path.resolve(modelDir, modelPath);
    if (!fs.existsSync(fullPath)) throw new Error('Model file not found: ' + fullPath);

    // Update the pet manager's config so motion queries return the correct model
    petManager.updatePetModelPath(petId, fullPath);

    win.browserWindow.webContents.send('pet:switchModel', fullPath);
    return { success: true };
  });

  // Trigger a motion on a pet
  ipcMain.handle('pet:triggerMotion', async (_event, petId: string, motion: string) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) throw new Error('Pet window not found');
    win.browserWindow.webContents.send('pet:triggerMotion', motion);
    return { success: true };
  });

  // ==================== Mouse Interaction Config ====================

  ipcMain.handle('config:getMouseInteractions', async () => {
    return ConfigRuntime.get('mouseInteractions');
  });

  /** Broadcast updated mouse config to all open pet windows */
  ipcMain.handle('config:broadcastMouseInteractions', async () => {
    const config = ConfigRuntime.get('mouseInteractions');
    const wins = windowManager.getAllWindows();
    for (const win of wins) {
      if (win.browserWindow && !win.browserWindow.isDestroyed()) {
        win.browserWindow.webContents.send('pet:mouseConfig', config);
      }
    }
    return { success: true, count: wins.length };
  });
}

function getPetColorHex(role: PetRole): string {
  switch (role) {
    case 'assistant': return '#42a5f5';
    case 'butler': return '#78909c';
    case 'researcher': return '#ab47bc';
    case 'companion': return '#ff9966';
    case 'cheerleader': return '#ef5350';
    default: return '#ff9966';
  }
}
