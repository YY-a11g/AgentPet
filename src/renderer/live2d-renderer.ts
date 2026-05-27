// ============================================================
// Live2D Renderer — PixiJS + pixi-live2d-display (Cubism 4)
//
// Modeled after EchoBot-main's approach:
//   PIXI.Application (transparent WebGL canvas)
//   → PIXI.live2d.Live2DModel.from(url)
//   → auto breath, eye blink, physics, pose
//   → motion playback mapped to agent states
//
// PixiJS and pixi-live2d-display are loaded via <script> tags
// in index.html (same as EchoBot-main), so they share the window
// global scope.  This avoids CJS vs browser global scope issues.
//
// Model files are served via live2d:// custom protocol
// registered in the Electron main process, so fetch() and
// relative-path resolution work correctly with pixi-live2d-display.
// ============================================================

const PIXI = (window as any).PIXI;

if (!PIXI) {
  throw new Error('[Live2D] PIXI not found on window — check script load order in index.html');
}
if (!PIXI.live2d?.Live2DModel) {
  throw new Error('[Live2D] PIXI.live2d.Live2DModel not found — cubism4.min.js may have failed to load');
}

console.log('[Live2D] PIXI version:', PIXI.VERSION, '| Live2DModel:', typeof PIXI.live2d.Live2DModel);

// ============================================================
// Global state (one model per window)
// ============================================================

let app: any = null;
let model: any = null;
let container: HTMLElement | null = null;
let isRunning: boolean = false;
let lastModelPath: string = '';

// Store the model's *original* canvas dimensions once after loading.
// model.getBounds() returns current scaled bounds, so we must NOT use
// it for scale calculations after the initial setup — that causes the
// model to grow on every resize.
let nativeWidth: number = 1000;
let nativeHeight: number = 1000;

// ============================================================
// Helpers
// ============================================================

function getModelUrl(modelPath: string): string {
  // Convert a filesystem path like:
  //   D:\Code\AgentPet\live2d_model\mao_pro_zh\mao_pro.model3.json
  // to a live2d:// protocol URL like:
  //   live2d://models/mao_pro_zh/mao_pro.model3.json
  const normalized = modelPath.replace(/\\/g, '/');
  const idx = normalized.indexOf('live2d_model/');
  if (idx !== -1) {
    return 'live2d://models/' + normalized.substring(idx + 'live2d_model/'.length);
  }
  return 'live2d://models/' + normalized.replace(/^.*[\\/]live2d_model[\\/]/, '');
}

function stateToMotionGroup(state: string): string {
  const normalized = state.toLowerCase();
  switch (normalized) {
    case 'idle':        return 'Idle';
    case 'tap':         return 'Tap';
    case 'tapbody':     return 'Tap@Body';
    case 'flick':       return 'Flick';
    case 'flickup':     return 'FlickUp';
    case 'flickdown':   return 'FlickDown';
    case 'flickbody':   return 'Flick@Body';
    case 'special':     return '';
    // For emotional/semantic names (happy, sad, surprised, thinking, etc.),
    // pass through the capitalized form. findBestMotion will try it as a
    // group name, then fall back to any visible non-Idle group.
    default:            return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
}

// Find the best available motion group across different model formats.
// Hiyori uses standard group names (Tap, Flick); Mao uses empty-string.
// Falls back through: preferred → empty-string → any non-Idle group → Idle.
function findBestMotion(defs: Record<string, any>, preferred: string): { group: string; length: number } | null {
  // 1. Try the exact preferred group
  if (defs[preferred]?.length > 0) return { group: preferred, length: defs[preferred].length };

  // 2. Try the empty-string group (Mao-style models)
  if (preferred !== '' && defs['']?.length > 0) return { group: '', length: defs[''].length };

  // 3. Try any non-Idle group so the user sees a visible reaction
  for (const [group, motions] of Object.entries(defs)) {
    if (group !== 'Idle' && group !== preferred && (motions as any[]).length > 0) {
      return { group, length: (motions as any[]).length };
    }
  }

  // 4. Last resort: Idle
  if (defs['Idle']?.length > 0) return { group: 'Idle', length: defs['Idle'].length };

  return null;
}

function fitModelToSize(viewW: number, viewH: number): void {
  if (!model) return;
  const s = Math.min(viewW / nativeWidth, viewH / nativeHeight) * 0.82;
  model.scale.set(s);
  model.position.set(viewW * 0.5, viewH * 0.5);
}

// ============================================================
// Exported API
// ============================================================

export async function initLive2D(
  el: HTMLElement,
  modelJsonPath: string,
  width: number,
  height: number,
): Promise<void> {
  if (isRunning) destroyLive2D();

  container = el;
  lastModelPath = modelJsonPath;
  const modelUrl = getModelUrl(modelJsonPath);

  console.log('[Live2D] Init with URL:', modelUrl, 'size:', width, 'x', height);

  // 1. Create PIXI Application (transparent, no background).
  //    autoDensity: true lets PIXI manage canvas.style.width/height
  //    to match the logical screen size, keeping the canvas buffer and
  //    CSS layout in sync when the window is resized in either direction.
  app = new PIXI.Application({
    width,
    height,
    backgroundAlpha: 0,
    antialias: true,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
  });

  const view = app.view as HTMLCanvasElement;
  view.style.display = 'block';
  el.innerHTML = '';
  el.appendChild(view);

  // 2. Load the Live2D model
  try {
    console.log('[Live2D] Loading model from:', modelUrl);
    model = await PIXI.live2d.Live2DModel.from(modelUrl, {
      autoInteract: false,
    });

    if (!model) {
      throw new Error('Live2DModel.from returned null/undefined');
    }

    console.log('[Live2D] Model loaded successfully');
  } catch (e: any) {
    console.error('[Live2D] Failed to load model:', e.message, e);
    destroyLive2D();
    throw e;
  }

  // 3. Configure model
  model.anchor.set(0.5, 0.5);
  model.interactive = true;
  model.cursor = 'grab';

  // 4. Determine native model dimensions (before any scaling).
  const im = model.internalModel;
  if (im) {
    nativeWidth = im.width || im.canvasSize?.x || im._canvasSize?.x || 0;
    nativeHeight = im.height || im.canvasSize?.y || im._canvasSize?.y || 0;
  }
  if (!nativeWidth || !nativeHeight) {
    const b = model.getBounds();
    nativeWidth = nativeWidth || b.width || 1000;
    nativeHeight = nativeHeight || b.height || 1000;
  }
  console.log('[Live2D] Native model size:', nativeWidth, 'x', nativeHeight,
              '| window:', width, 'x', height);

  // 5. Scale to fit the container
  fitModelToSize(width, height);

  // 6. Add to stage
  app.stage.addChild(model);

  // 7. Start render loop
  isRunning = true;

  console.log('[Live2D] Render loop started');
}

export function playStateMotion(state: string): void {
  if (!model) { console.log('[Live2D] playStateMotion: no model loaded'); return; }

  // Check if it's a direct "Group:Index" key from mouse config
  const colonIdx = state.indexOf(':');
  if (colonIdx >= 0) {
    const group = state.substring(0, colonIdx);
    const index = parseInt(state.substring(colonIdx + 1), 10);
    if (!isNaN(index)) {
      console.log('[Live2D] playStateMotion: direct', group, index);
      try {
        model.motion(group, index, 5);
      } catch (e: any) { console.log('[Live2D] motion error:', e.message); }
      return;
    }
  }

  // Legacy: map state name to motion group
  const preferred = stateToMotionGroup(state);
  console.log('[Live2D] playStateMotion:', state, '→ group:', JSON.stringify(preferred));

  try {
    const defs = model.internalModel?.motionManager?.definitions || {};
    const groupNames = Object.keys(defs);
    console.log('[Live2D] available groups:', groupNames.map(g => g || '(default)').join(', '));
    const best = findBestMotion(defs, preferred);

    if (best) {
      const idx = Math.floor(Math.random() * best.length);
      console.log('[Live2D] playing group:', JSON.stringify(best.group), 'index:', idx, 'of', best.length);
      model.motion(best.group, idx, 5);
    } else {
      console.log('[Live2D] no motion found for:', state);
    }
  } catch (e: any) {
    console.log('[Live2D] motion error:', e.message);
  }
}

export function resizeLive2D(w: number, h: number): void {
  if (!isRunning || !model || !app) return;

  // PIXI autoDensity handles canvas.style.width/height automatically.
  app.renderer.resize(w, h);

  fitModelToSize(w, h);
}

export function updateMouseTracking(
  x: number, y: number, winW: number, winH: number,
): void {
  if (!model) return;

  // Map mouse position to [-1, 1] relative to window center.
  const nx = (x / Math.max(winW, 1) - 0.5) * 2;
  const ny = (y / Math.max(winH, 1) - 0.5) * 2;

  // Directly set Cubism head/eye tracking parameters.
  // This avoids dispatching synthetic events that could interfere
  // with window dragging or trigger pixi-live2d-display autoInteract.
  try {
    const core = model.internalModel?.coreModel;
    if (!core) return;

    const set = (id: string, v: number) => {
      try { core.setParameterValueById(id, v); } catch (_) { /* param may not exist */ }
    };

    set('ParamAngleX', nx * 30);
    set('ParamAngleY', ny * 30);
    set('ParamAngleZ', nx * 10);
    set('ParamBodyAngleX', nx * 10);
    set('ParamBodyAngleY', nx * 5);
    set('ParamBodyAngleZ', nx * 3);
    set('ParamEyeBallX', nx);
    set('ParamEyeBallY', ny);
  } catch (_) {
    // Silently ignore
  }
}

export function destroyLive2D(): void {
  isRunning = false;

  if (model) {
    try {
      model.destroy?.();
    } catch (e) { /* ignore */ }
    model = null;
  }

  if (app) {
    try {
      app.destroy?.(true, { children: true, texture: true });
    } catch (e) { /* ignore */ }
    app = null;
  }

  if (container) {
    container.innerHTML = '';
  }
  container = null;
}

/** Return the available motion group names for the currently loaded model */
export function getAvailableMotionGroups(): string[] {
  if (!model) return [];
  try {
    const defs = model.internalModel?.motionManager?.definitions || {};
    return Object.keys(defs).filter(k => defs[k]?.length > 0);
  } catch (_) {
    return [];
  }
}
