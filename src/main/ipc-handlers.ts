// IPC Handlers — bridge between main process and renderer
import { ipcMain, BrowserWindow, dialog, Notification, Menu } from 'electron';
import * as fs from 'fs';
import { PetManager } from '../core/pet-manager';
import { WindowManager } from './window-manager';
import { PersistenceManager } from './persistence';
import {
  PetConfig, CoordinationStrategy, ToolDefinition,
} from '../core/types';
import { ConfigRuntime } from '../core/config-runtime';
import {
  createPetWithWindow, clonePetWithWindow, destroyPetWithWindow,
  petListSummary, openChatWindow, scanModels, resolveModelPath,
  syncLayoutToWindows,
} from './shared/pet-actions';

export type IPCHandlerContext = {
  petManager: PetManager;
  windowManager: WindowManager;
  chatWindows: Map<string, BrowserWindow>;
  persistence: PersistenceManager;
};

export function registerIPCHandlers(ctx: IPCHandlerContext): void {
  const { petManager, windowManager } = ctx;

  // ---- Debug / Logging ----
  ipcMain.on('log', (_event, message: string) => {
    console.log(message);
  });

  // ---- Pet Lifecycle ----

  ipcMain.handle('pet:create', async (_event, overrides: Partial<PetConfig>) => {
    return createPetWithWindow(petManager, windowManager, overrides);
  });

  ipcMain.handle('pet:destroy', async (_event, petId: string) => {
    destroyPetWithWindow(petManager, windowManager, petId);
    return { success: true };
  });

  ipcMain.handle('pet:clone', async (_event, sourcePetId: string) => {
    return clonePetWithWindow(petManager, windowManager, sourcePetId);
  });

  ipcMain.handle('pet:list', async () => {
    return petListSummary(petManager);
  });

  // ---- Instructions & Conversation ----

  ipcMain.handle('pet:instruct', async (_event, petId: string, instruction: string) => {
    return petManager.processInstruction(petId, instruction);
  });

  ipcMain.handle('pet:converse', async (_event, petId: string, message: string) => {
    return petManager.converse(petId, message);
  });

  ipcMain.handle('chat:send', async (_event, petId: string, message: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return { text: 'Pet not found' };

    try {
      pet.conversation.addUserMessage(message);
      const response = await pet.agent.converse(pet.conversation.getMessages());
      pet.conversation.addAssistantMessage(response);
      petManager.persistAll();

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

  ipcMain.handle('chat:history', async (_event, petId: string) => {
    const pet = petManager.getPet(petId);
    if (!pet) return [];
    return pet.conversation.getMessages();
  });

  ipcMain.handle('chat:open', async (_event, petId: string) => {
    openChatWindow(ctx.chatWindows, petManager, petId);
  });

  // ---- Window Control ----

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

  // ---- Layout ----

  ipcMain.handle('layout:row', async () => {
    petManager.arrangeRow(20);
    syncLayoutToWindows(petManager, windowManager);
    return { success: true };
  });

  ipcMain.handle('layout:aggregate', async (_event, cx: number, cy: number) => {
    petManager.arrangeAggregate(cx, cy);
    syncLayoutToWindows(petManager, windowManager);
    return { success: true };
  });

  ipcMain.handle('layout:scatter', async () => {
    petManager.arrangeScatter(1920, 1080);
    syncLayoutToWindows(petManager, windowManager);
    return { success: true };
  });

  // ---- Coordination ----

  ipcMain.handle('coordinator:strategy', async (_event, strategy: CoordinationStrategy) => {
    petManager.setCoordinationStrategy(strategy);
    return { success: true };
  });

  ipcMain.handle('coordinator:setMaster', async (_event, petId: string) => {
    petManager.setMasterPet(petId);
    return { success: true };
  });

  // ---- State Queries ----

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
    return petManager.getAllPets().map((pet) => ({
      petId: pet.config.id,
      name: pet.config.name,
      agentState: pet.agent.currentState,
      emotion: pet.emotion.current,
      mood: pet.emotion.mood,
      position: pet.state.position,
    }));
  });

  // ---- Memory ----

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

  // ---- Persistence ----

  ipcMain.handle('persist:all', async () => {
    petManager.persistAll();
    return { success: true };
  });

  ipcMain.handle('persist:pet', async (_event, petId: string) => {
    const pet = petManager.getPet(petId);
    if (pet) petManager.persistPetState(pet);
    return { success: true };
  });

  // ---- Config ----

  ipcMain.handle('config:getLLM', async () => {
    return petManager.getLLMConfig();
  });

  ipcMain.handle('config:updateLLM', async (_event, cfg: { provider?: string; model?: string; apiKey?: string }) => {
    petManager.updateLLMConfig(cfg);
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

  // ---- Tools ----

  ipcMain.handle('tools:list', async (_event, petId: string) => {
    return petManager.getToolScheduler().getAvailableTools(petId).map((t: ToolDefinition) => ({
      name: t.name,
      description: t.description,
      category: t.category,
      risk: t.risk,
    }));
  });

  // ---- Context Menu ----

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
        click: () => openChatWindow(ctx.chatWindows, petManager, petId),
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

  // ---- Model Management ----

  ipcMain.handle('model:list', async () => {
    return scanModels();
  });

  ipcMain.handle('pet:switchModel', async (_event, petId: string, modelPath: string) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) throw new Error('Pet window not found');

    const fullPath = resolveModelPath(modelPath);
    if (!fs.existsSync(fullPath)) throw new Error('Model file not found: ' + fullPath);

    petManager.updatePetModelPath(petId, fullPath);
    win.browserWindow.webContents.send('pet:switchModel', fullPath);
    return { success: true };
  });

  ipcMain.handle('pet:triggerMotion', async (_event, petId: string, motion: string) => {
    const win = windowManager.getWindow(petId);
    if (!win || win.browserWindow.isDestroyed()) throw new Error('Pet window not found');
    win.browserWindow.webContents.send('pet:triggerMotion', motion);
    return { success: true };
  });

  // ---- Mouse Interaction Config ----

  ipcMain.handle('config:getMouseInteractions', async () => {
    return ConfigRuntime.get('mouseInteractions');
  });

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
