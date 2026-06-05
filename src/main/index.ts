// ============================================================
// Electron Main Process — entry point
// ============================================================

import { app, BrowserWindow, Tray, Menu, nativeImage, protocol, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { PetManager } from '../core/pet-manager';
import { WindowManager } from './window-manager';
import { registerIPCHandlers } from './ipc-handlers';
import { BUILTIN_TOOLS, toolIPC } from '../tools/registry';
import { initConfig } from '../config/defaults';
import { PersistenceManager, PersistedPetData } from './persistence';
import { startHttpServer, getPort } from './http-server';
import { ConfigRuntime } from '../core/config-runtime';

// ---- Globals ----
let petManager: PetManager;
let windowManager: WindowManager;
let tray: Tray | null = null;
const chatWindows = new Map<string, BrowserWindow>();
let persistence: PersistenceManager;

// ---- App lifecycle ----

app.whenReady().then(async () => {
  // ---- Register live2d:// protocol for model asset loading ----
  // pixi-live2d-display uses fetch() internally; this protocol bridges
  // Electron's file:// restriction by serving model files from disk.
  protocol.handle('live2d', (request) => {
    const requestUrl = new URL(request.url);
    // live2d://models/mao_pro_zh/mao_pro.model3.json
    //                 → <project>/live2d_model/mao_pro_zh/mao_pro.model3.json
    const relativePath = requestUrl.pathname.replace(/^\//, '');
    const filePath = path.resolve(__dirname, '..', '..', 'live2d_model', relativePath);

    try {
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes: Record<string, string> = {
        '.json': 'application/json',
        '.moc3': 'application/octet-stream',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.mtn': 'application/octet-stream',
      };
      return new Response(buf, {
        status: 200,
        headers: {
          'content-type': mimeTypes[ext] || 'application/octet-stream',
          'access-control-allow-origin': '*',
        },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });

  // ---- Register vrm:// protocol for VRM model asset loading ----
  // Three.js GLTFLoader uses fetch() internally; this protocol bridges
  // Electron's file:// restriction for .vrm files.
  protocol.handle('vrm', (request) => {
    const requestUrl = new URL(request.url);
    // vrm://models/my_avatar.vrm
    //            → <project>/vrm_model/my_avatar.vrm
    const relativePath = requestUrl.pathname.replace(/^\//, '');
    const filePath = path.resolve(__dirname, '..', '..', 'vrm_model', relativePath);

    try {
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes: Record<string, string> = {
        '.vrm': 'application/octet-stream',
        '.glb': 'application/octet-stream',
        '.gltf': 'application/json',
        '.bin': 'application/octet-stream',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
      };
      return new Response(buf, {
        status: 200,
        headers: {
          'content-type': mimeTypes[ext] || 'application/octet-stream',
          'access-control-allow-origin': '*',
        },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });

  // Initialize centralized config (env vars override defaults)
  const config = initConfig();

  // Initialize persistence and load saved LLM preferences
  persistence = new PersistenceManager();
  const savedPrefs = persistence.loadPreferences();
  const llmConfig = {
    provider: (savedPrefs.llmProvider || config.llm.provider) ,
    model: savedPrefs.llmModel || config.llm.model,
    apiKey: savedPrefs.llmApiKey || config.llm.apiKey,
    baseUrl: config.llm.baseUrl || undefined,
    temperature: config.llm.temperature,
    maxTokens: config.llm.maxTokens,
  };

  console.log(`[AgentPet] LLM: provider=${llmConfig.provider} model=${llmConfig.model} apiKey=${llmConfig.apiKey ? 'configured' : 'not set'}`);

  // Restore saved runtime config (mouse interactions, behavior mappings, etc.)
  const savedRuntimeConfig = persistence.loadRuntimeConfig();
  if (savedRuntimeConfig) {
    ConfigRuntime.setAll(savedRuntimeConfig );
    console.log('[AgentPet] Runtime config restored from disk');
  }

  // Initialize core systems
  petManager = new PetManager({
    maxPets: config.multiPet.maxPets,
    defaultLLM: llmConfig,
    systemPrompt: `You are a desktop pet agent. You live on the user's desktop and help them with tasks.
Be friendly, concise, and in character. You are NOT a generic AI assistant — you are a cute desktop companion
with a personality. Keep responses short (1-3 sentences). Use your tools when helpful.`,
  });

  windowManager = new WindowManager({
    defaultWidth: config.appearance.defaultWidth,
    defaultHeight: config.appearance.defaultHeight,
    transparent: config.appearance.transparent,
    frame: config.appearance.frame,
    alwaysOnTop: config.appearance.alwaysOnTop,
    resizable: config.appearance.resizable,
  });

  // Wire windowManager into tool IPC bridge so trigger_motion can send to renderer
  toolIPC.windowManager = windowManager;

  // Wire behavior engine bubble actions → speech bubble window
  petManager.onShowBubble = (petId: string, text: string, duration: number) => {
    windowManager.showSpeechBubble(petId, text, duration);
  };

  // Wire agent state changes → pet window IPC
  petManager.onStateChange = (petId: string, agentState: string) => {
    const win = windowManager.getWindow(petId);
    if (win && !win.browserWindow.isDestroyed()) {
      win.browserWindow.webContents.send('pet:stateUpdate', { agentState });
    }
  };

  // Register built-in tools
  petManager.getToolScheduler().registerAll(BUILTIN_TOOLS);

  // ---- Wire persistence ----
  petManager.on('persist_pet', (data: unknown) => {
    const { petId, data: petData } = data as { petId: string; data: any };
    // Save chat separately from config for efficiency
    const chat = petData.conversation;
    if (chat) {
      delete petData.conversation;
      persistence.saveChat(petId, petData.config?.name || petId, chat);
    }
    persistence.savePet(petId, petData as PersistedPetData);
  });

  // Delete from persistence when pet is destroyed
  petManager.on('pet_destroyed', (data: unknown) => {
    const { petId } = data as { petId: string };
    persistence.deletePet(petId);
    console.log(`[AgentPet] Removed pet from persistence: ${petId}`);
  });

  // Auto-save on pet creation
  petManager.on('pet_created', () => {
    petManager.persistAll();
  });

  // ---- Restore saved pets or create default ----
  const savedPets = persistence.getAllPets();
  const savedPetIds = Object.keys(savedPets);

  if (savedPetIds.length > 0) {
    console.log(`[AgentPet] Restoring ${savedPetIds.length} saved pet(s): ${savedPetIds.join(', ')}`);
    for (const petId of savedPetIds) {
      const saved = savedPets[petId];
      try {
        const instance = petManager.restorePet({
          config: saved.config,
          state: saved.state,
          memory: saved.memory,
          conversation: persistence.loadChat(petId),
          agentState: saved.agentState,
          behaviorState: saved.behaviorState,
          emotionState: saved.emotionState,
        });

        // Create window for restored pet
        const win = windowManager.createWindow(instance.config.id, instance.state.position);
        win.browserWindow.webContents.on('did-finish-load', () => {
          win.browserWindow.webContents.send('pet:init', getPetInitPayload(instance));
        });
        await win.browserWindow.loadFile('dist/renderer/index.html');

        console.log(`[AgentPet] Restored pet: ${instance.config.name} (${instance.config.id})`);
      } catch (err: any) {
        console.error(`[AgentPet] Failed to restore pet ${petId}:`, err.message);
        persistence.deletePet(petId);
      }
    }
  } else {
    // Create default pet (first run)
    const defaultPet = petManager.createPet({});
    petManager.getToolScheduler().setPetPermissions(
    );

    const win = windowManager.createWindow(defaultPet.config.id, defaultPet.state.position);
    win.browserWindow.webContents.on('did-finish-load', () => {
      win.browserWindow.webContents.send('pet:init', getPetInitPayload(defaultPet));
    });
    await win.browserWindow.loadFile('dist/renderer/index.html');

    // Persist immediately
    petManager.persistAll();
    console.log(`[AgentPet] Created default pet: ${defaultPet.config.name} (${defaultPet.config.id})`);
  }

  // Register IPC handlers
  registerIPCHandlers({ petManager, windowManager, chatWindows, persistence });

  // Start HTTP server for web-based control panel
  startHttpServer({ petManager, windowManager, persistence });

  // Create system tray
  createTray();
});

// ---- System Tray ----

function getPetInitPayload(instance: ReturnType<typeof petManager.createPet>) {
  return {
    config: instance.config,
    state: instance.state,
    mouseConfig: ConfigRuntime.get('mouseInteractions'),
  };
}

function createTrayIconPNG(): Buffer {
  // Minimal 16x16 RGBA PNG: orange circle on transparent background
  const size = 16;
  // Generate raw RGBA pixel data
  const raw: number[] = [];
  for (let y = 0; y < size; y++) {
    raw.push(0); // filter byte
    for (let x = 0; x < size; x++) {
      const dx = x - 7.5, dy = y - 7.5;
      const inside = Math.sqrt(dx * dx + dy * dy) <= 6;
      raw.push(255); // R
      raw.push(inside ? 140 : 0); // G
      raw.push(inside ? 40 : 0);  // B
      raw.push(inside ? 255 : 0); // A
    }
  }

  // Build minimal PNG manually
  const zlib = require('zlib');
  const rawBuffer = Buffer.from(raw);
  const deflated = zlib.deflateSync(rawBuffer);

  const chunks: Buffer[] = [];
  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);   // width
  ihdr.writeUInt32BE(size, 4);   // height
  ihdr[8] = 8;                    // bit depth
  ihdr[9] = 6;                    // color type: RGBA
  ihdr[10] = 0;                   // compression
  ihdr[11] = 0;                   // filter
  ihdr[12] = 0;                   // interlace
  chunks.push(makePNGChunk('IHDR', ihdr));
  // IDAT
  chunks.push(makePNGChunk('IDAT', deflated));
  // IEND
  chunks.push(makePNGChunk('IEND', Buffer.alloc(0)));

  // PNG signature + chunks
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, ...chunks]);
}

function makePNGChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeB = Buffer.from(type, 'ascii');
  const crcData = Buffer.concat([typeB, data]);
  const crc = crc32(crcData);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc, 0);
  return Buffer.concat([len, typeB, data, crcBuf]);
}

function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function createTray(): void {
  // Create a 16x16 tray icon programmatically (simple colored circle PNG)
  const icon = nativeImage.createFromBuffer(createTrayIconPNG(), { width: 16, height: 16 });
  tray = new Tray(icon);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '创建新宠物',
      submenu: [
        { label: '新建宠物', click: () => createSimplePet() },
      ],
    },
    { type: 'separator' },
    {
      label: '协调策略',
      submenu: [
        { label: '中央协调 (Central)', click: () => petManager.setCoordinationStrategy('central' ) },
        { label: '民主协商 (Democratic)', click: () => petManager.setCoordinationStrategy('democratic' ) },
      ],
    },
    { type: 'separator' },
    { label: '显示全部', click: () => windowManager.showAll() },
    { label: '隐藏全部', click: () => windowManager.hideAll() },
    { type: 'separator' },
    { label: '控制台', click: openControlPanel },
    { label: '退出', click: () => app.quit() },
  ]);

  tray.setToolTip('AgentPet');
  tray.setContextMenu(contextMenu);
}

async function createSimplePet(): Promise<void> {
  const instance = petManager.createPet({} as any);
  const win = windowManager.createWindow(instance.config.id, instance.state.position);
  win.browserWindow.webContents.on('did-finish-load', () => {
    win.browserWindow.webContents.send('pet:init', getPetInitPayload(instance));
  });
  await win.browserWindow.loadFile('dist/renderer/index.html');
  petManager.persistAll();
}

function openControlPanel(): void {
  shell.openExternal(`http://localhost:${getPort()}/control-panel.html`);
}

// ---- App events ----

app.on('window-all-closed', () => {
  // Don't quit on Windows; keep running in tray
  if (process.platform !== 'darwin') {
    // Keep running
  }
});

app.on('before-quit', () => {
  petManager?.shutdown();
  windowManager?.destroyAll();
});

app.on('activate', () => {
  // macOS: re-create windows when dock icon clicked
  if (windowManager?.windowCount === 0) {
    // Re-create default pet
    createSimplePet();
  }
});
