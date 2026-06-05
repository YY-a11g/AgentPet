// HTTP Server — serves control panel web UI + REST API
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { PetManager } from '../core/pet-manager';
import { WindowManager } from './window-manager';
import { PersistenceManager } from './persistence';
import { CoordinationStrategy, PetConfig } from '../core/types';
import { ConfigRuntime } from '../core/config-runtime';
import {
  createPetWithWindow, destroyPetWithWindow, petListSummary,
  scanModels, scanAnimations, scanUnifiedActions, resolveModelPath, getModelDir,
} from './shared/pet-actions';

export type HttpServerContext = {
  petManager: PetManager;
  windowManager: WindowManager;
  persistence: PersistenceManager;
};

const PORT = parseInt(process.env.AGENTPET_PORT || '9527', 10);
const STATIC_DIR = path.resolve(__dirname, '..', 'renderer');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function json(res: http.ServerResponse, data: any, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function scanModelMotions(modelJsonPath: string): { modelName: string; groups: Record<string, string[]>; error?: string } {
  try {
    if (!fs.existsSync(modelJsonPath)) {
      return { modelName: path.basename(path.dirname(modelJsonPath)), groups: {}, error: 'Model file not found: ' + modelJsonPath };
    }
    const raw = fs.readFileSync(modelJsonPath, 'utf8');
    const model = JSON.parse(raw);
    const motions = model.FileReferences?.Motions || model.Motions || {};
    const groups: Record<string, string[]> = {};
    for (const [groupName, files] of Object.entries(motions)) {
      groups[groupName] = (files as any[]).map((f: any) => f.File as string);
    }
    return { modelName: path.basename(path.dirname(path.dirname(modelJsonPath))) + '/' + path.basename(path.dirname(modelJsonPath)), groups };
  } catch (e: any) {
    return { modelName: '', groups: {}, error: e.message };
  }
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  let filePath = path.join(STATIC_DIR, url.pathname.replace(/^\//, '') || 'control-panel.html');

  if (!filePath.startsWith(STATIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  if (!path.extname(filePath)) {
    filePath = path.join(STATIC_DIR, 'control-panel.html');
  }

  try {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'control-panel.html');
      fs.statSync(filePath);
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

function matchRoute(method: string, url: string): RegExpMatchArray | null {
  const routes: [string, string, RegExp][] = [
    ['GET',    '/api/pets',                         /^\/api\/pets$/],
    ['POST',   '/api/pets',                         /^\/api\/pets$/],
    ['DELETE', '/api/pets/:id',                     /^\/api\/pets\/([^\/]+)$/],
    ['POST',   '/api/pets/:id/model',               /^\/api\/pets\/([^\/]+)\/model$/],
    ['POST',   '/api/pets/:id/motion',              /^\/api\/pets\/([^\/]+)\/motion$/],
    ['GET',    '/api/pets/:id/bounds',              /^\/api\/pets\/([^\/]+)\/bounds$/],
    ['POST',   '/api/pets/:id/resize',              /^\/api\/pets\/([^\/]+)\/resize$/],
    ['POST',   '/api/pets/:id/chat',                /^\/api\/pets\/([^\/]+)\/chat$/],
    ['GET',    '/api/pets/:id/chat/history',         /^\/api\/pets\/([^\/]+)\/chat\/history$/],
    ['GET',    '/api/models',                       /^\/api\/models$/],
    ['GET',    '/api/config/llm',                   /^\/api\/config\/llm$/],
    ['POST',   '/api/config/llm',                   /^\/api\/config\/llm$/],
    ['POST',   '/api/coordinator/strategy',         /^\/api\/coordinator\/strategy$/],
    ['GET',    '/api/config/runtime',               /^\/api\/config\/runtime$/],
    ['POST',   '/api/config/runtime',               /^\/api\/config\/runtime$/],
    ['POST',   '/api/config/runtime/reset',         /^\/api\/config\/runtime\/reset$/],
    ['GET',    '/api/config/mouse',                 /^\/api\/config\/mouse$/],
    ['POST',   '/api/config/mouse',                 /^\/api\/config\/mouse$/],
    ['GET',    '/api/config/motion-descriptions',    /^\/api\/config\/motion-descriptions$/],
    ['POST',   '/api/config/motion-descriptions',    /^\/api\/config\/motion-descriptions$/],
    ['GET',    '/api/pets/:id/motions',             /^\/api\/pets\/([^\/]+)\/motions$/],
    ['POST',   '/api/pets/:id/anim-config',         /^\/api\/pets\/([^\/]+)\/anim-config$/],
    ['POST',   '/api/pets/:id/edit',                /^\/api\/pets\/([^\/]+)\/edit$/],
    ['GET',    '/api/pets/:id/soul',                /^\/api\/pets\/([^\/]+)\/soul$/],
    ['POST',   '/api/pets/:id/soul',                /^\/api\/pets\/([^\/]+)\/soul$/],
    ['GET',    '/api/pets/:id/avatar',              /^\/api\/pets\/([^\/]+)\/avatar$/],
    ['POST',   '/api/pets/:id/avatar',              /^\/api\/pets\/([^\/]+)\/avatar$/],
    ['GET',    '/api/animations',                   /^\/api\/animations$/],
    ['GET',    '/api/unified-actions',              /^\/api\/unified-actions$/],
  ];

  for (const [rmethod, , regex] of routes) {
    if (method === rmethod) {
      const m = url.match(regex);
      if (m) return m;
    }
  }
  return null;
}

export function startHttpServer(ctx: HttpServerContext): http.Server {
  const { petManager, windowManager, persistence } = ctx;

  const server = http.createServer(async (req, res) => {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://localhost:${PORT}`);
    const routeMatch = matchRoute(req.method || 'GET', url.pathname);

    if (!routeMatch) {
      if (serveStatic(req, res)) return;
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const petId = routeMatch[1] || '';

    try {
      // ---- Pet Lifecycle ----
      if (req.method === 'GET' && url.pathname === '/api/pets') {
        return json(res, petListSummary(petManager));
      }

      if (req.method === 'POST' && url.pathname === '/api/pets') {
        const body = await readBody(req);
        const result = await createPetWithWindow(petManager, windowManager, body as Partial<PetConfig>);
        return json(res, result);
      }

      if (req.method === 'DELETE' && routeMatch[1]) {
        destroyPetWithWindow(petManager, windowManager, petId);
        return json(res, { success: true });
      }

      // ---- Pet Actions ----
      if (req.method === 'POST' && url.pathname.endsWith('/anim-config')) {
        const body = await readBody(req);
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        if (body.idleAnimation !== undefined) {
          pet.config.appearance.idleAnimation = body.idleAnimation;
        }
        if (body.animations !== undefined) {
          pet.config.appearance.animations = body.animations;
        }
        petManager.persistPetState(pet);
        // Notify renderer to reload animations
        const win = windowManager.getWindow(petId);
        if (win && !win.browserWindow.isDestroyed()) {
          win.browserWindow.webContents.send('pet:animConfig', {
            idleAnimation: pet.config.appearance.idleAnimation,
            animations: pet.config.appearance.animations,
          });
        }
        return json(res, { success: true });
      }

      // ---- Pet Edit (name, role, personality) ----
      if (req.method === 'POST' && url.pathname.endsWith('/edit')) {
        const body = await readBody(req);
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        if (body.name) pet.config.name = body.name;
        if (body.role) pet.config.role = body.role;
        if (body.personality) pet.config.personality = body.personality;
        petManager.persistPetState(pet);
        return json(res, { success: true });
      }

      // ---- Pet Soul (.md file) ----
      if (req.method === 'GET' && url.pathname.endsWith('/soul')) {
        return json(res, { content: persistence.loadSoul(petId) });
      }
      if (req.method === 'POST' && url.pathname.endsWith('/soul')) {
        const body = await readBody(req);
        persistence.saveSoul(petId, body.content || '');
        return json(res, { success: true });
      }

      // ---- Pet Avatar ----
      if (req.method === 'GET' && url.pathname.endsWith('/avatar')) {
        return json(res, { dataUrl: persistence.getAvatarDataUrl(petId) });
      }
      if (req.method === 'POST' && url.pathname.endsWith('/avatar')) {
        const body = await readBody(req);
        if (body.dataUrl) persistence.saveAvatarBase64(petId, body.dataUrl);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/model')) {
        const body = await readBody(req);
        const win = windowManager.getWindow(petId);
        if (!win || win.browserWindow.isDestroyed()) return json(res, { error: 'Pet window not found' }, 404);
        console.log('[HTTP] Switching model — input:', JSON.stringify(body));
        const fullPath = resolveModelPath(body.path, body.modelType);
        console.log('[HTTP] Resolved path:', fullPath, '| exists:', fs.existsSync(fullPath));
        if (!fs.existsSync(fullPath)) return json(res, { error: 'Model file not found: ' + fullPath }, 404);
        petManager.updatePetModelPath(petId, fullPath);
        win.browserWindow.webContents.send('pet:switchModel', fullPath);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/motion')) {
        const body = await readBody(req);
        const win = windowManager.getWindow(petId);
        if (!win || win.browserWindow.isDestroyed()) return json(res, { error: 'Pet window not found' }, 404);
        // Forward full action info to renderer: name, file, path, modelType
        win.browserWindow.webContents.send('pet:triggerMotion', {
          motion: body.motion,
          file: body.file || body.motion,
          path: body.path || '',
          modelType: body.modelType || '',
        });
        return json(res, { success: true });
      }

      if (req.method === 'GET' && url.pathname.endsWith('/bounds')) {
        const win = windowManager.getWindow(petId);
        if (!win || win.browserWindow.isDestroyed()) return json(res, null, 404);
        const [x, y] = win.browserWindow.getPosition();
        const [w, h] = win.browserWindow.getSize();
        return json(res, { x, y, width: w, height: h });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/resize')) {
        const body = await readBody(req);
        const win = windowManager.getWindow(petId);
        if (win) { win.intendedWidth = body.width; win.intendedHeight = body.height; }
        windowManager.resizeWindow(petId, body.width, body.height);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/chat')) {
        const body = await readBody(req);
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        try {
          pet.conversation.addUserMessage(body.message);
          const response = await pet.agent.converse(pet.conversation.getMessages());
          pet.conversation.addAssistantMessage(response);
          petManager.persistAll();

          // Show speech bubble on the pet window
          const win = windowManager.getWindow(petId);
          if (win && !win.browserWindow.isDestroyed()) {
            windowManager.showSpeechBubble(petId, response, 8000);
          }

          return json(res, { text: response });
        } catch (err: any) {
          return json(res, { text: 'Error: ' + err.message });
        }
      }

      if (req.method === 'GET' && url.pathname.endsWith('/chat/history')) {
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        return json(res, pet.conversation.getMessages());
      }

      // ---- Models ----
      if (req.method === 'GET' && url.pathname === '/api/models') {
        return json(res, scanModels());
      }

      if (req.method === 'GET' && url.pathname === '/api/animations') {
        const modelPath = url.searchParams.get('model') || '';
        return json(res, scanAnimations(modelPath));
      }

      if (req.method === 'GET' && url.pathname === '/api/unified-actions') {
        const modelPath = url.searchParams.get('model') || '';
        const modelType = url.searchParams.get('type') || '';
        return json(res, scanUnifiedActions(modelPath, modelType));
      }

      // ---- Config ----
      if (req.method === 'GET' && url.pathname === '/api/config/llm') {
        return json(res, petManager.getLLMConfig());
      }

      if (req.method === 'POST' && url.pathname === '/api/config/llm') {
        const body = await readBody(req);
        petManager.updateLLMConfig(body);
        persistence.savePreferences({
          llmProvider: body.provider,
          llmModel: body.model,
          llmApiKey: body.apiKey,
        });
        console.log('[AgentPet] LLM config saved via HTTP:', {
          provider: body.provider, model: body.model,
          apiKey: body.apiKey ? '***configured***' : 'not set',
        });
        return json(res, { success: true });
      }

      // ---- Coordination ----
      if (req.method === 'POST' && url.pathname === '/api/coordinator/strategy') {
        const body = await readBody(req);
        petManager.setCoordinationStrategy(body.strategy as CoordinationStrategy);
        return json(res, { success: true });
      }

      // ---- Runtime Config ----
      if (req.method === 'GET' && url.pathname === '/api/config/runtime') {
        return json(res, ConfigRuntime.getAll());
      }

      if (req.method === 'POST' && url.pathname === '/api/config/runtime') {
        const body = await readBody(req);
        if (body.section && body.value !== undefined) {
          ConfigRuntime.set(body.section, body.value);
        } else if (body.data) {
          ConfigRuntime.setAll(body.data);
        }
        persistence.saveRuntimeConfig(ConfigRuntime.getAll() as unknown as Record<string, unknown>);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/config/runtime/reset') {
        const body = await readBody(req);
        ConfigRuntime.reset(body.section || undefined);
        persistence.saveRuntimeConfig(ConfigRuntime.getAll() as unknown as Record<string, unknown>);
        if (!body.section || body.section === 'mouseInteractions') {
          const mouseCfg = ConfigRuntime.get('mouseInteractions');
          const wins = windowManager.getAllWindows();
          for (const win of wins) {
            if (win.browserWindow && !win.browserWindow.isDestroyed()) {
              win.browserWindow.webContents.send('pet:mouseConfig', mouseCfg);
            }
          }
        }
        return json(res, { success: true });
      }

      // ---- Mouse Interaction Config ----
      if (req.method === 'GET' && url.pathname === '/api/config/mouse') {
        return json(res, ConfigRuntime.get('mouseInteractions'));
      }

      if (req.method === 'POST' && url.pathname === '/api/config/mouse') {
        const body = await readBody(req);
        ConfigRuntime.set('mouseInteractions', body);
        persistence.saveRuntimeConfig(ConfigRuntime.getAll() as unknown as Record<string, unknown>);
        const wins = windowManager.getAllWindows();
        for (const win of wins) {
          if (win.browserWindow && !win.browserWindow.isDestroyed()) {
            win.browserWindow.webContents.send('pet:mouseConfig', body);
          }
        }
        return json(res, { success: true, broadcastTo: wins.length });
      }

      // ---- Motion Descriptions Config ----
      if (req.method === 'GET' && url.pathname === '/api/config/motion-descriptions') {
        return json(res, ConfigRuntime.get('motionDescriptions'));
      }

      if (req.method === 'POST' && url.pathname === '/api/config/motion-descriptions') {
        const body = await readBody(req);
        ConfigRuntime.set('motionDescriptions', body);
        persistence.saveRuntimeConfig(ConfigRuntime.getAll() as unknown as Record<string, unknown>);
        return json(res, { success: true });
      }

      // ---- Model Motions ----
      if (req.method === 'GET' && url.pathname.endsWith('/motions')) {
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        const modelPath = pet.config.appearance?.modelPath;
        if (!modelPath || modelPath === 'resources/pets/default') {
          return json(res, scanModelMotions(path.resolve(getModelDir(), 'mao_pro_zh/runtime/mao_pro.model3.json')));
        }
        const resolved = path.isAbsolute(modelPath) ? modelPath : path.resolve(getModelDir(), modelPath);
        return json(res, scanModelMotions(resolved));
      }

      json(res, { error: 'Unknown route' }, 404);

      // ---- Model Motions ----
    } catch (err: any) {
      console.error('[AgentPet HTTP]', err);
      json(res, { error: err.message }, 500);
    }
  });

  server.listen(PORT, () => {
    console.log(`[AgentPet] HTTP server running at http://localhost:${PORT}`);
  });

  return server;
}

export function getPort(): number { return PORT; }
