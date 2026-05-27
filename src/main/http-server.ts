// ============================================================
// HTTP Server — serves control panel web UI + REST API
// Replaces IPC-based control panel; accessible from any browser.
// ============================================================

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { PetManager } from '../core/pet-manager';
import { WindowManager } from './window-manager';
import { PersistenceManager } from './persistence';
import { CoordinationStrategy, PetConfig } from '../core/types';
import { ConfigRuntime } from '../core/config-runtime';

export type HttpServerContext = {
  petManager: PetManager;
  windowManager: WindowManager;
  persistence: PersistenceManager;
};

const PORT = parseInt(process.env.AGENTPET_PORT || '9527', 10);
const STATIC_DIR = path.resolve(__dirname, '..', 'renderer');
const MODEL_DIR = path.resolve(__dirname, '..', '..', 'live2d_model');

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
    // Support both FileReferences.Motions (Cubism 4 standard) and top-level Motions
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

  // Prevent directory traversal
  if (!filePath.startsWith(STATIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  // Default to control-panel.html for root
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
    ['POST',   '/api/pets/:id/focus',               /^\/api\/pets\/([^\/]+)\/focus$/],
    ['POST',   '/api/pets/:id/chat',                /^\/api\/pets\/([^\/]+)\/chat$/],
    ['POST',   '/api/layout/row',                   /^\/api\/layout\/row$/],
    ['POST',   '/api/layout/aggregate',             /^\/api\/layout\/aggregate$/],
    ['POST',   '/api/layout/scatter',               /^\/api\/layout\/scatter$/],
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
      // Try static file serving
      if (serveStatic(req, res)) return;
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const petId = routeMatch[1] || '';

    try {
      // ---- Pet Lifecycle ----
      if (req.method === 'GET' && url.pathname === '/api/pets') {
        const pets = petManager.getAllPets().map(p => ({
          petId: p.config.id, name: p.config.name, role: p.config.role,
          state: p.state.agentState, emotion: p.emotion.current,
        }));
        return json(res, pets);
      }

      if (req.method === 'POST' && url.pathname === '/api/pets') {
        const body = await readBody(req);
        const instance = petManager.createPet(body as Partial<PetConfig>);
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
        return json(res, { petId: instance.config.id, config: instance.config });
      }

      if (req.method === 'DELETE' && routeMatch[1]) {
        windowManager.destroyWindow(petId);
        petManager.destroyPet(petId);
        return json(res, { success: true });
      }

      // ---- Pet Actions ----
      if (req.method === 'POST' && url.pathname.endsWith('/model')) {
        const body = await readBody(req);
        const win = windowManager.getWindow(petId);
        if (!win || win.browserWindow.isDestroyed()) return json(res, { error: 'Pet window not found' }, 404);
        const fullPath = path.resolve(MODEL_DIR, body.path);
        if (!fs.existsSync(fullPath)) return json(res, { error: 'Model file not found' }, 404);
        // Update the pet manager's config so motion queries return the correct model
        petManager.updatePetModelPath(petId, fullPath);
        win.browserWindow.webContents.send('pet:switchModel', fullPath);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/motion')) {
        const body = await readBody(req);
        const win = windowManager.getWindow(petId);
        if (!win || win.browserWindow.isDestroyed()) return json(res, { error: 'Pet window not found' }, 404);
        win.browserWindow.webContents.send('pet:triggerMotion', body.motion);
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

      if (req.method === 'POST' && url.pathname.endsWith('/focus')) {
        windowManager.bringToFront(petId);
        petManager.focusPet(petId);
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname.endsWith('/chat')) {
        const body = await readBody(req);
        const pet = petManager.getPet(petId);
        if (!pet) return json(res, { error: 'Pet not found' }, 404);
        try {
          const response = await pet.agent.converse([
            { id: 'sys', role: 'system', content: '', timestamp: Date.now() },
            { id: 'usr', role: 'user', content: body.message, timestamp: Date.now() },
          ]);
          return json(res, { text: response });
        } catch (err: any) {
          return json(res, { text: 'Error: ' + err.message });
        }
      }

      // ---- Layout ----
      if (req.method === 'POST' && url.pathname === '/api/layout/row') {
        petManager.arrangeRow(20);
        for (const pet of petManager.getAllPets()) {
          windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
        }
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/layout/aggregate') {
        const body = await readBody(req);
        petManager.arrangeAggregate(body.cx || 500, body.cy || 300);
        for (const pet of petManager.getAllPets()) {
          windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
        }
        return json(res, { success: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/layout/scatter') {
        petManager.arrangeScatter(1920, 1080);
        for (const pet of petManager.getAllPets()) {
          windowManager.moveWindow(pet.config.id, pet.state.position.x, pet.state.position.y);
        }
        return json(res, { success: true });
      }

      // ---- Models ----
      if (req.method === 'GET' && url.pathname === '/api/models') {
        if (!fs.existsSync(MODEL_DIR)) return json(res, []);
        const results: { name: string; path: string }[] = [];
        for (const entry of fs.readdirSync(MODEL_DIR, { withFileTypes: true })) {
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
          } catch (_) { /* skip */ }
        }
        return json(res, results);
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
        // If mouse config was reset, broadcast the new defaults to all open pet windows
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
        // Broadcast to all pet windows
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
          // Fall back to default model
          return json(res, scanModelMotions(path.resolve(MODEL_DIR, 'mao_pro_zh/runtime/mao_pro.model3.json')));
        }
        // modelPath may be relative or absolute
        const resolved = path.isAbsolute(modelPath) ? modelPath : path.resolve(MODEL_DIR, modelPath);
        return json(res, scanModelMotions(resolved));
      }

      json(res, { error: 'Unknown route' }, 404);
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
