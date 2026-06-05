// ============================================================
// Pet Window Renderer — PIXI + Live2D with drag/chat/bubble
// ============================================================

export {};

const { ipcRenderer } = require('electron');
const path = require('path');

// Load Live2D renderer (pixi-live2d-display patched for CJS compatibility)
let live2d: any = null;
try {
  live2d = require('./live2d-renderer');
  console.log('[PetWindow] Live2D module loaded');
} catch (err: any) {
  console.error('[PetWindow] Live2D module failed:', err.message);
}

// Load VRM renderer (Three.js + @pixiv/three-vrm)
let vrm: any = null;
try {
  vrm = require('./vrm-renderer');
  console.log('[PetWindow] VRM module loaded');
} catch (err: any) {
  console.error('[PetWindow] VRM module failed:', err.message);
}

// Load GLB renderer (Three.js GLTFLoader for standard glTF models)
let glb: any = null;
try {
  glb = require('./glb-renderer');
  console.log('[PetWindow] GLB module loaded');
} catch (err: any) {
  console.error('[PetWindow] GLB module failed:', err.message);
}

// Load bubble manager
let BubbleManager: any = null;
let bubbles: any = null;
try {
  BubbleManager = require('./bubble.js').BubbleManager;
} catch (err: any) {
  console.error('[PetWindow] BubbleManager module failed:', err.message);
}

// ---- State ----
let petId: string = '';
let petConfig: any = null;
let agentState: string = 'idle';
let modelPath: string = '';
let modelType: string = 'live2d-cubism';  // 'live2d-cubism' | '3d-vrm' | '2d-sprite'

// ---- Renderer dispatch ----
function activeRenderer(): any {
  if (modelType === '3d-vrm' && vrm) return vrm;
  if (modelType === '3d-glb' && glb) return glb;
  return live2d;
}

// ---- Mouse interaction config (runtime-configurable) ----
// These are fallback defaults — normally overridden by pet:init IPC.
let mouseConfig: any = {
  click:       { type: 'motion', motionName: 'tap' },
  doubleClick: { type: 'chat' },
  rightClick:  { type: 'contextMenu' },
};

// ---- DOM ----
const container = document.getElementById('pixi-container')!;

// ---- Drag state ----
let isDragging = false;
let dragStartScreenX = 0;
let dragStartScreenY = 0;
let dragStartWinX = 0;
let dragStartWinY = 0;
let hasMoved = false;

// ---- Camera orbit state (middle-button drag on 3D models) ----
let isOrbiting = false;
let orbitPrevX = 0;
let orbitPrevY = 0;
let isPanning = false;
let panPrevX = 0;
let panPrevY = 0;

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
      if (w > 0 && h > 0) {
        const r = activeRenderer();
        if (r?.resizeLive2D) r.resizeLive2D(w, h);
        else if (r?.resizeVRM) r.resizeVRM(w, h);
      }
    }
  });
  _resizeObserver.observe(container);
}

// ---- Mouse events (attach to window for full coverage) ----
window.addEventListener('mousemove', (e: MouseEvent) => {
  // Pass mouse position for Live2D/VRM eye tracking and drag follow
  const r = activeRenderer();
  if (r?.updateMouseTracking) {
    r.updateMouseTracking(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
  }

  if (isOrbiting && r?.orbitCamera) {
    r.orbitCamera(e.clientX - orbitPrevX, e.clientY - orbitPrevY);
    orbitPrevX = e.clientX;
    orbitPrevY = e.clientY;
  }

  if (isPanning && r?.panCamera) {
    r.panCamera(e.clientX - panPrevX, e.clientY - panPrevY, window.innerHeight);
    panPrevX = e.clientX;
    panPrevY = e.clientY;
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

  // Middle-click: orbit (or pan with Shift held) for 3D models
  if (e.button === 1) {
    e.preventDefault();
    if (e.shiftKey) {
      isPanning = true;
      panPrevX = e.clientX;
      panPrevY = e.clientY;
    } else {
      isOrbiting = true;
      orbitPrevX = e.clientX;
      orbitPrevY = e.clientY;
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
      if (action.motionName) {
        ipcRenderer.send('log', '[PetWindow] motion → ' + action.motionName);
        const motion = action.motionName;
        setTimeout(() => {
          const r = activeRenderer();
          if (r?.playStateMotion) r.playStateMotion(motion);
        }, 0);
      }
      break;
    case 'chat':
      ipcRenderer.invoke('chat:open', petId);
      break;
    case 'contextMenu':
      if (action.motionName) {
        const motion = action.motionName;
        setTimeout(() => {
          const r = activeRenderer();
          if (r?.playStateMotion) r.playStateMotion(motion);
        }, 0);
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

  if (e.button === 1) {
    isOrbiting = false;
    isPanning = false;
    return;
  }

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
  isOrbiting = false;
  isPanning = false;
  setTimeout(() => { _isDraggingForResize = false; }, 200);
});

// Prevent the browser context menu on right-click.
// Actual right-click handling is in mousedown (button === 2).
window.addEventListener('contextmenu', (e: MouseEvent) => {
  e.preventDefault();
});

// ---- Mouse wheel zoom (3D models only) ----
window.addEventListener('wheel', (e: WheelEvent) => {
  if ((modelType === '3d-vrm' && vrm?.zoomCamera) || (modelType === '3d-glb' && glb?.zoomCamera)) {
    e.preventDefault();
    const r = activeRenderer();
    if (r?.zoomCamera) r.zoomCamera(e.deltaY);
  }
}, { passive: false });

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape') isDragging = false;
});

// ---- IPC listeners ----
ipcRenderer.on('pet:init', async (_event: any, data: any) => {
  petId = data.config.id;
  petConfig = data.config;

  // Detect model type from config appearance
  modelType = data.config.appearance?.modelType || 'live2d-cubism';
  console.log('[PetWindow] Model type:', modelType);

  // Clean up stale animation config on init. Animation paths from
  // a different model type (e.g. GLB) should not leak into this one.
  if (data.config?.appearance) {
    const idle = data.config.appearance.idleAnimation;
    if (idle && typeof idle === 'string') {
      // .glb paths belong to GLB models, not VRM/Live2D
      if (idle.toLowerCase().endsWith('.glb')) {
        delete data.config.appearance.idleAnimation;
      }
    }
  }

  // Initialize bubble manager now that we have a pet
  if (BubbleManager && !bubbles) {
    bubbles = new BubbleManager();
  }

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

  // Resolve model path
  const configuredPath = data.config.appearance?.modelPath;
  if (configuredPath && configuredPath !== 'resources/pets/default') {
    modelPath = configuredPath;
  } else if (modelType === '3d-vrm') {
    modelPath = path.resolve('vrm_model/test_avatar.vrm');
  } else if (modelType === '3d-glb') {
    modelPath = path.resolve('glb_model');
  } else {
    modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
  }

  console.log('[PetWindow] Resolved model path:', modelPath, '| modelType:', modelType);

  // Initialize the appropriate renderer
  if (modelType === '3d-vrm' && vrm) {
    try {
      console.log('[PetWindow] Initializing VRM renderer...');
      const animCfg = buildVrmAnimConfig();
      await vrm.initVRM(container, modelPath, window.innerWidth, window.innerHeight, animCfg);
      setupResizeObserver();
      vrm.playStateMotion(agentState);
      stopFallbackRendering();
      console.log('[PetWindow] VRM initialized successfully with:', modelPath);
    } catch (err: any) {
      console.error('[PetWindow] VRM init FAILED:', err.message);
      console.error('[PetWindow] Full error:', err);
      if (bubbles) bubbles.showStatus('VRM 加载失败: ' + err.message, 6000);
      // Fallback: try Live2D first, then canvas
      if (live2d) {
        console.log('[PetWindow] Falling back to Live2D...');
        modelType = 'live2d-cubism';
        modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
        try {
          await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
          setupResizeObserver();
          live2d.playStateMotion(agentState);
          console.log('[PetWindow] Fallback to Live2D succeeded');
        } catch (err2: any) {
          console.error('[PetWindow] Live2D fallback also failed:', err2.message);
          showFallbackRendering();
        }
      } else {
        showFallbackRendering();
      }
    }
  } else if (modelType === '3d-glb' && glb) {
    try {
      console.log('[PetWindow] Initializing GLB renderer...');
      await glb.initGLB(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      glb.playStateMotion(agentState);
      console.log('[PetWindow] GLB initialized successfully with:', modelPath);
    } catch (err: any) {
      console.error('[PetWindow] GLB init FAILED:', err.message);
      if (bubbles) bubbles.showStatus('GLB 加载失败: ' + err.message, 6000);
      if (live2d) {
        modelType = 'live2d-cubism';
        modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
        try {
          await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
          setupResizeObserver();
          live2d.playStateMotion(agentState);
        } catch (_) { showFallbackRendering(); }
      } else { showFallbackRendering(); }
    }
  } else if (live2d) {
    try {
      console.log('[PetWindow] Initializing Live2D renderer...');
      await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      live2d.playStateMotion(agentState);
      console.log('[PetWindow] Live2D initialized with:', modelPath);
    } catch (err: any) {
      console.error('[PetWindow] Live2D init failed:', err.message);
      if (bubbles) bubbles.showStatus('Live2D 加载失败: ' + err.message, 6000);
      showFallbackRendering();
    }
  } else {
    console.warn('[PetWindow] No renderer available — using fallback canvas');
    showFallbackRendering();
  }
});

ipcRenderer.on('pet:stateUpdate', (_event: any, update: any) => {
  if (update.agentState && update.agentState !== agentState) {
    agentState = update.agentState;
    const r = activeRenderer();
    if (r?.playStateMotion) {
      r.playStateMotion(update.agentState);
    }
  }
});

ipcRenderer.on('pet:showBubble', (_event: any, text: string, duration: number) => {
  if (bubbles) bubbles.showStatus(text, duration);
});

ipcRenderer.on('pet:showChatBubble', () => {
  // Chat bubbles are now handled via a dedicated speech bubble window.
});

// ---- Model switching at runtime ----
ipcRenderer.on('pet:animConfig', (_event: any, data: any) => {
  console.log('[PetWindow] Animation config updated:', data);
  if (petConfig?.appearance) {
    if (data.idleAnimation !== undefined) {
      petConfig.appearance.idleAnimation = data.idleAnimation;
    }
    if (data.animations !== undefined) {
      petConfig.appearance.animations = data.animations;
    }
  }
  // Reload the VRM renderer to pick up new animation config
  const r = activeRenderer();
  if (r?.destroyVRM && modelType === '3d-vrm') {
    r.destroyVRM();
    const animCfg = buildVrmAnimConfig();
    r.initVRM(container, modelPath, window.innerWidth, window.innerHeight, animCfg)
      .then(() => { setupResizeObserver(); r.playStateMotion(agentState); })
      .catch((err: any) => {
        console.error('[PetWindow] VRM reload after anim config failed:', err.message);
        if (bubbles) bubbles.showStatus('VRM 重载失败: ' + err.message, 4000);
      });
  }
});

ipcRenderer.on('pet:switchModel', async (_event: any, newModelPath: string) => {
  console.log('[PetWindow] Switching model to:', newModelPath,
    '| exists:', require('fs').existsSync(newModelPath));

  // Detect model type — handles both files (.vrm, .model3.json) and
  // directories (scans for .vrm inside). Required because modelPath may
  // point to a per-character folder like "vrm_model/yuno".
  let newModelType: string;
  const lowerPath = newModelPath.toLowerCase();
  if (lowerPath.endsWith('.vrm')) {
    newModelType = '3d-vrm';
  } else if (lowerPath.endsWith('.glb')) {
    newModelType = '3d-glb';
  } else if (lowerPath.endsWith('.model3.json')) {
    newModelType = 'live2d-cubism';
  } else {
    // Could be a directory — check if it contains .vrm files
    try {
      const stat = require('fs').statSync(newModelPath);
      if (stat.isDirectory()) {
        const entries: string[] = require('fs').readdirSync(newModelPath);
        if (entries.some((f: string) => f.toLowerCase().endsWith('.vrm'))) {
          newModelType = '3d-vrm';
        } else if (entries.some((f: string) => f.toLowerCase().endsWith('.glb'))) {
          newModelType = '3d-glb';
        } else {
          newModelType = 'live2d-cubism';
        }
      } else {
        newModelType = 'live2d-cubism';
      }
    } catch (_) {
      newModelType = 'live2d-cubism';
    }
  }

  // Keep petConfig.appearance in sync with the new model so animation
  // paths resolve relative to the correct model directory.
  // Clear animation config from previous model type to prevent leaks
  // (e.g. GLB idleAnimation paths applied to VRM).
  if (petConfig?.appearance) {
    petConfig.appearance.modelPath = newModelPath;
    petConfig.appearance.modelType = newModelType;
    if (newModelType !== modelType) {
      delete petConfig.appearance.idleAnimation;
      petConfig.appearance.animations = {};
    }
  }

  // Build animation config from current appearance (only fields that are set)
  const animCfg = buildVrmAnimConfig();

  // If backend changed, destroy old and init new
  if (newModelType !== modelType) {
    console.log('[PetWindow] Renderer backend switch:', modelType, '→', newModelType);

    // Check that the target renderer module is actually loaded
    if (newModelType === '3d-vrm' && !vrm) {
      console.error('[PetWindow] Cannot switch to VRM: VRM module failed to load');
      if (bubbles) bubbles.showStatus('VRM 模块未加载，无法切换', 4000);
      return;
    }
    if (newModelType === '3d-glb' && !glb) {
      console.error('[PetWindow] Cannot switch to GLB: GLB module failed to load');
      if (bubbles) bubbles.showStatus('GLB 模块未加载，无法切换', 4000);
      return;
    }
    if (newModelType === 'live2d-cubism' && !live2d) {
      console.error('[PetWindow] Cannot switch to Live2D: Live2D module failed to load');
      if (bubbles) bubbles.showStatus('Live2D 模块未加载，无法切换', 4000);
      return;
    }

    // Destroy current renderer based on the ACTUAL modelType.
    // Also explicitly destroy any other renderer that might be running
    // to prevent stale render loops / canvases from leaking.
    if (vrm?.destroyVRM) { try { vrm.destroyVRM(); } catch (_) { /* */ } }
    if (glb?.destroyGLB) { try { glb.destroyGLB(); } catch (_) { /* */ } }
    if (live2d?.destroyLive2D) { try { live2d.destroyLive2D(); } catch (_) { /* */ } }

    modelType = newModelType;
    modelPath = newModelPath;

    // Init new renderer
    const r = activeRenderer();
    if (r?.initLive2D) {
      try {
        await r.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
        setupResizeObserver();
        r.playStateMotion(agentState);
        console.log('[PetWindow] Switched to Live2D backend');
      } catch (err: any) {
        console.error('[PetWindow] Live2D switch failed:', err.message);
        if (bubbles) bubbles.showStatus('Live2D 加载失败: ' + err.message, 6000);
        showFallbackRendering();
      }
    } else if (r?.initVRM) {
      try {
        await r.initVRM(container, modelPath, window.innerWidth, window.innerHeight, animCfg);
        setupResizeObserver();
        r.playStateMotion(agentState);
        console.log('[PetWindow] Switched to VRM backend');
      } catch (err: any) {
        console.error('[PetWindow] VRM switch FAILED:', err.message);
        console.error('[PetWindow] Full error:', err);
        if (bubbles) bubbles.showStatus('VRM 加载失败: ' + err.message, 6000);
        // Revert to previous renderer instead of silently falling back
        modelType = 'live2d-cubism';
        modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
        try {
          await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
          setupResizeObserver();
          live2d.playStateMotion(agentState);
        } catch (_) {
          showFallbackRendering();
        }
      }
    } else if (r?.initGLB) {
      try {
        await r.initGLB(container, modelPath, window.innerWidth, window.innerHeight);
        setupResizeObserver();
        r.playStateMotion(agentState);
        console.log('[PetWindow] Switched to GLB backend');
      } catch (err: any) {
        console.error('[PetWindow] GLB switch FAILED:', err.message);
        if (bubbles) bubbles.showStatus('GLB 加载失败: ' + err.message, 6000);
        modelType = 'live2d-cubism';
        modelPath = path.resolve('live2d_model/mao_pro_zh/runtime/mao_pro.model3.json');
        try {
          await live2d.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
          setupResizeObserver();
          live2d.playStateMotion(agentState);
        } catch (_) {
          showFallbackRendering();
        }
      }
    }
    return;
  }

  // Same backend — reload model in-place
  modelPath = newModelPath;
  const r = activeRenderer();
  if (r?.destroyLive2D) {
    try {
      r.destroyLive2D();
      await r.initLive2D(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      validateMouseConfig();
      r.playStateMotion(agentState);
      console.log('[PetWindow] Live2D model reloaded, available groups:',
        r.getAvailableMotionGroups().map((g: string) => g || '(default)').join(', '));
    } catch (err: any) {
      console.error('[PetWindow] Live2D model reload failed:', err.message);
      showFallbackRendering();
    }
  } else if (r?.destroyVRM) {
    try {
      r.destroyVRM();
      await r.initVRM(container, modelPath, window.innerWidth, window.innerHeight, animCfg);
      setupResizeObserver();
      validateMouseConfig();
      r.playStateMotion(agentState);
      console.log('[PetWindow] VRM model reloaded, available expressions:',
        r.getAvailableMotionGroups().join(', '));
    } catch (err: any) {
      console.error('[PetWindow] VRM model reload failed:', err.message);
      showFallbackRendering();
    }
  } else if (r?.destroyGLB) {
    try {
      r.destroyGLB();
      await r.initGLB(container, modelPath, window.innerWidth, window.innerHeight);
      setupResizeObserver();
      validateMouseConfig();
      r.playStateMotion(agentState);
      console.log('[PetWindow] GLB model reloaded, available clips:',
        r.getAvailableMotionGroups().join(', '));
    } catch (err: any) {
      console.error('[PetWindow] GLB model reload failed:', err.message);
      showFallbackRendering();
    }
  }
});

// ---- Validate mouse config against current model's available motions ----
function buildVrmAnimConfig() {
  if (!petConfig?.appearance) return undefined;
  const a = petConfig.appearance;
  const cfg: Record<string, any> = {};
  if (a.idleAnimation) cfg.idleAnimation = a.idleAnimation;
  if (a.animationPath) cfg.animationPath = a.animationPath;
  if (a.sharedAnimationPath) cfg.sharedAnimationPath = a.sharedAnimationPath;
  if (a.animations && Object.keys(a.animations).length > 0) cfg.animations = a.animations;
  return Object.keys(cfg).length > 0 ? cfg : undefined;
}

function validateMouseConfig(): void {
  const r = activeRenderer();
  if (!r?.getAvailableMotionGroups) return;
  const available = r.getAvailableMotionGroups();
  if (!Array.isArray(available) || available.length === 0) return;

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
ipcRenderer.on('pet:triggerMotion', (_event: any, data: any) => {
  const r = activeRenderer();
  // Support both old string format and new object format
  const motion = typeof data === 'string' ? data : data.motion;
  const actionFile = typeof data === 'string' ? '' : (data.file || '');
  const actionPath = typeof data === 'string' ? '' : (data.path || '');

  if (r?.playStateMotion) r.playStateMotion(motion);
  // Also trigger file-based action if the renderer supports it
  if (actionPath && r?.triggerAction) {
    r.triggerAction(actionPath, actionFile);
  }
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
let _fallbackFrameId: number | null = null;
function stopFallbackRendering(): void {
  if (_fallbackFrameId !== null) {
    cancelAnimationFrame(_fallbackFrameId);
    _fallbackFrameId = null;
  }
}

function showFallbackRendering(): void {
  stopFallbackRendering();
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

    _fallbackFrameId = requestAnimationFrame(fallbackLoop);
  }
  _fallbackFrameId = requestAnimationFrame(fallbackLoop);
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
// Managed by BubbleManager (bubble.ts). Initialized in pet:init.

