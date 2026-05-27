// ============================================================
// Pet Window Renderer — PIXI + Live2D with drag/chat/bubble
// ============================================================

export {};

const { ipcRenderer } = require('electron');
const { AgentState } = require('../core/types');
const path = require('path');

// Load Live2D renderer (pixi-live2d-display patched for CJS compatibility)
let live2d: any = null;
try {
  live2d = require('./live2d-renderer');
  console.log('[PetWindow] Live2D module loaded');
} catch (err: any) {
  console.error('[PetWindow] Live2D module failed:', err.message);
}

// ---- State ----
let petId: string = '';
let petConfig: any = null;
let agentState: string = 'idle';
let modelPath: string = '';

// ---- Mouse interaction config (runtime-configurable) ----
// These are fallback defaults — normally overridden by pet:init IPC.
let mouseConfig: any = {
  click:       { type: 'motion', motionName: 'tap' },
  doubleClick: { type: 'chat' },
  rightClick:  { type: 'contextMenu' },
};

// ---- DOM ----
const bubble = document.getElementById('bubble')!;
const container = document.getElementById('pixi-container')!;

// ---- Drag state ----
let isDragging = false;
let dragStartScreenX = 0;
let dragStartScreenY = 0;
let dragStartWinX = 0;
let dragStartWinY = 0;
let hasMoved = false;

// ---- Resize (ResizeObserver — more reliable than 'resize' event) ----
let _resizeObserver: ResizeObserver | null = null;
let _isDraggingForResize = false;

function setupResizeObserver(): void {
  if (_resizeObserver) _resizeObserver.disconnect();
  _resizeObserver = new ResizeObserver((entries) => {
    // Ignore resize events during drag — some platforms fire
    // spurious resize events when the window is moved.
    if (_isDraggingForResize) return;

    for (const entry of entries) {
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 0 && h > 0 && live2d) {
        live2d.resizeLive2D(w, h);
      }
    }
  });
  _resizeObserver.observe(container);
}

// ---- Mouse events (attach to window for full coverage) ----
window.addEventListener('mousemove', (e: MouseEvent) => {
  // Pass mouse position for Live2D eye tracking and drag follow
  if (live2d && live2d.updateMouseTracking) {
    live2d.updateMouseTracking(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
  }

  if (isDragging) {
    const dx = e.screenX - dragStartScreenX;
    const dy = e.screenY - dragStartScreenY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      hasMoved = true;
      ipcRenderer.invoke('window:move', petId, dragStartWinX + dx, dragStartWinY + dy);
    }
  }
});

window.addEventListener('mousedown', async (e: MouseEvent) => {
  // Right-click (button === 2): handle immediately, skip drag logic
  if (e.button === 2) {
    e.preventDefault();
    console.log('[PetWindow] right-click mousedown, config:', JSON.stringify(mouseConfig.rightClick));
    if (mouseConfig.rightClick?.type === 'contextMenu') {
      ipcRenderer.send('show-pet-context-menu', petId, { x: e.clientX, y: e.clientY });
    } else {
      handleMouseAction(mouseConfig.rightClick);
    }
    return;
  }

  // Left-click: drag setup.
  // Capture coordinates first, then await bounds. isDragging is set AFTER
  // the await so that mousemove events during the async gap do not set
  // hasMoved=true and discard the click (especially double-clicks).
  if (e.button === 0) {
    hasMoved = false;
    dragStartScreenX = e.screenX;
    dragStartScreenY = e.screenY;

    const bounds = await ipcRenderer.invoke('window:getBounds', petId);
    if (bounds) {
      dragStartWinX = bounds.x;
      dragStartWinY = bounds.y;
    }

    isDragging = true;
    _isDraggingForResize = true;
    ipcRenderer.invoke('window:focus', petId);
  }
});

function handleMouseAction(action: any): void {
  if (!action) return;
  console.log('[PetWindow] handleMouseAction:', JSON.stringify(action));
  switch (action.type) {
    case 'motion':
      if (action.motionName && live2d) {
        ipcRenderer.send('log', '[PetWindow] motion → ' + action.motionName);
        // Defer via setTimeout to avoid conflict with PIXI's synchronous
        // event processing. Single-click already has a 380ms timer delay;
        // double-click and right-click fire immediately during mouseup/mousedown
        // and would otherwise race with PIXI's internal event handling.
        const motion = action.motionName;
        setTimeout(() => { if (live2d) live2d.playStateMotion(motion); }, 0);
      }
      break;
    case 'chat':
      ipcRenderer.invoke('chat:open', petId);
      break;
    case 'contextMenu':
      if (live2d && action.motionName) {
        const motion = action.motionName;
        setTimeout(() => { if (live2d) live2d.playStateMotion(motion); }, 0);
      }
      break;
    case 'none':
      break;
  }
}

// Manual click / double-click detection via mouseup.
// Using mouseup (after confirming no drag occurred) is more reliable
// than the 'click' / 'dblclick' DOM events in transparent frameless
// Electron windows, where those events may not fire consistently.
let clickCount = 0;
let clickTimer: ReturnType<typeof setTimeout> | null = null;
const CLICK_DELAY = 380; // ms window for double-click detection

window.addEventListener('mouseup', (e: MouseEvent) => {
  isDragging = false;
  setTimeout(() => { _isDraggingForResize = false; }, 200);

  // Only count left-button releases without dragging as clicks
  if (e.button !== 0 || hasMoved) return;

  clickCount++;
  if (clickCount === 1) {
    if (mouseConfig.doubleClick?.type === 'none') {
      // No double-click action configured — fire single-click immediately
      handleMouseAction(mouseConfig.click);
      clickCount = 0;
    } else {
      // Wait to see if a second click follows within CLICK_DELAY
      clickTimer = setTimeout(() => {
        handleMouseAction(mouseConfig.click);
        clickCount = 0;
        clickTimer = null;
      }, CLICK_DELAY);
    }
  } else if (clickCount >= 2) {
    // Double-click — fire immediately, cancel pending single-click
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
    handleMouseAction(mouseConfig.doubleClick);
    clickCount = 0;
  }
});

window.addEventListener('mouseleave', () => {
  isDragging = false;
  setTimeout(() => { _isDraggingForResize = false; }, 200);
});

// Prevent the browser context menu on right-click.
// Actual right-click handling is in mousedown (button === 2).
window.addEventListener('contextmenu', (e: MouseEvent) => {
  e.preventDefault();
});

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape') isDragging = false;
});

// ---- IPC listeners ----
ipcRenderer.on('pet:init', async (_event: any, data: any) => {
  petId = data.config.id;
  petConfig = data.config;

  // Apply mouse interaction config from init payload.
  // Enforce sensible defaults for double-click (chat) and right-click (contextMenu)
  // so stale persisted 'none' values can't break these features.
  if (data.mouseConfig) {
    mouseConfig = data.mouseConfig;
    if (!mouseConfig.doubleClick || mouseConfig.doubleClick.type === 'none') {
      mouseConfig.doubleClick = { type: 'chat' };
    }
    if (!mouseConfig.rightClick || mouseConfig.rightClick.type === 'none') {
      mouseConfig.rightClick = { type: 'contextMenu' };
    }
    console.log('[PetWindow] Mouse config from init:', JSON.stringify(mouseConfig));
  }

  document.title = data.config.name;

  if (live2d) {
    const configuredPath = data.config.appearance?.modelPath;
    if (configuredPath && configuredPath !== 'resources/pets/default') {
      modelPath = configuredPath;
    } else {
      modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
    }

    try {
      await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      live2d.playStateMotion(agentState);
      console.log('[PetWindow] Live2D initialized with:', modelPath);
    } catch (err: any) {
      console.error('[PetWindow] Live2D init failed:', err.message);
      showFallbackRendering();
    }
  } else {
    showFallbackRendering();
  }
});

ipcRenderer.on('pet:stateUpdate', (_event: any, update: any) => {
  if (update.agentState && update.agentState !== agentState) {
    agentState = update.agentState;
    if (live2d) live2d.playStateMotion(agentState);
  }
});

ipcRenderer.on('pet:showBubble', (_event: any, text: string, duration: number) => {
  showBubble(text, duration);
});

// ---- Model switching at runtime ----
ipcRenderer.on('pet:switchModel', async (_event: any, newModelPath: string) => {
  console.log('[PetWindow] Switching model to:', newModelPath);
  if (live2d) {
    try {
      live2d.destroyLive2D();
      modelPath = newModelPath;
      await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      validateMouseConfig();
      live2d.playStateMotion(agentState);
      console.log('[PetWindow] Model switched successfully, available groups:',
        live2d.getAvailableMotionGroups().map((g: string) => g || '(default)').join(', '));
    } catch (err: any) {
      console.error('[PetWindow] Model switch failed:', err.message);
      showFallbackRendering();
    }
  }
});

// ---- Validate mouse config against current model's available motions ----
function validateMouseConfig(): void {
  const available = live2d?.getAvailableMotionGroups?.() || [];
  if (available.length === 0) return;

  const defaults = {
    click:       { type: 'motion', motionName: 'tap' },
    doubleClick: { type: 'motion', motionName: 'flick' },
    rightClick:  { type: 'motion', motionName: 'special' },
  };

  for (const key of ['click', 'doubleClick', 'rightClick'] as const) {
    const action = mouseConfig[key];
    if (!action || action.type !== 'motion' || !action.motionName) continue;

    const motionName: string = action.motionName;
    const colonIdx = motionName.indexOf(':');
    if (colonIdx >= 0) {
      // Direct Group:Index — validate group exists and index is in range
      const group = motionName.substring(0, colonIdx);
      const index = parseInt(motionName.substring(colonIdx + 1), 10);
      const idx = available.indexOf(group);
      if (idx === -1) {
        console.log('[PetWindow] Resetting', key, 'config: group', JSON.stringify(group), 'not in new model');
        mouseConfig[key] = { ...defaults[key] };
      }
      // Note: we can't validate the index without loading motion definitions
    } else {
      // Symbolic name — stateToMotionGroup will resolve it; findBestMotion
      // now falls back to any non-Idle group, so this always works.
    }
  }
}

// ---- Motion triggering from control panel ----
ipcRenderer.on('pet:triggerMotion', (_event: any, motion: string) => {
  if (live2d) live2d.playStateMotion(motion);
});

// ---- Mouse interaction config updates ----
ipcRenderer.on('pet:mouseConfig', (_event: any, config: any) => {
  if (config) {
    mouseConfig = config;
    // Enforce sensible defaults so stale persisted values can't break features
    if (!mouseConfig.doubleClick || mouseConfig.doubleClick.type === 'none') {
      mouseConfig.doubleClick = { type: 'chat' };
    }
    if (!mouseConfig.rightClick || mouseConfig.rightClick.type === 'none') {
      mouseConfig.rightClick = { type: 'contextMenu' };
    }
    console.log('[PetWindow] Mouse config updated:', JSON.stringify(mouseConfig));
  }
});

// ---- Fallback: Canvas 2D rendering when Live2D is unavailable ----
function showFallbackRendering(): void {
  const canvas = document.createElement('canvas');
  canvas.id = 'pet-canvas-fallback';
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  container.innerHTML = '';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d')!;
  function fallbackLoop() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;

    // Simple colored circle
    ctx.beginPath();
    ctx.arc(cx, cy, 50, 0, Math.PI * 2);
    ctx.fillStyle = getFallbackColor();
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Eyes
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx - 14, cy - 8, 8, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + 14, cy - 8, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(cx - 12, cy - 9, 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + 16, cy - 9, 4, 0, Math.PI * 2); ctx.fill();

    // Mouth
    ctx.strokeStyle = '#333';
    ctx.beginPath();
    ctx.arc(cx, cy + 10, 18, 0.1, Math.PI - 0.1);
    ctx.stroke();

    // Name
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(petConfig?.name || 'Pet', cx, cy + 72);

    requestAnimationFrame(fallbackLoop);
  }
  requestAnimationFrame(fallbackLoop);
}

function getFallbackColor(): string {
  if (!petConfig) return '#ff9966';
  switch (petConfig.role) {
    case 'assistant': return '#42a5f5';
    case 'butler': return '#78909c';
    case 'researcher': return '#ab47bc';
    case 'companion': return '#ff9966';
    case 'cheerleader': return '#ef5350';
    default: return '#ff9966';
  }
}

// ---- Bubble ----
let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
function showBubble(text: string, duration: number = 3000): void {
  bubble.textContent = text;
  bubble.classList.add('visible');
  if (bubbleTimer) clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => bubble.classList.remove('visible'), duration);
}
