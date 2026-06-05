// ============================================================
// GLB Renderer — Three.js GLTFLoader for standard glTF models
//
// Loading pipeline:
//   - GLTFLoader.parse() for .glb files
//   - Bounding box + camera positioning (same as VRM)
//   - THREE.AnimationMixer for embedded / external animations
//   - Eye tracking via raycaster-based focus target
//   - Camera orbit / pan / zoom controls
//
// Render loop order:
//   1. Eye tracking focus target computation
//   2. AnimationMixer.update(delta)
//   3. renderer.render(scene, camera)
// ============================================================

const THREE = require('three');
const fs = require('fs');
const path = require('path');

// ---- Lazy-loaded modules ----
let GLTFLoaderCJS: any = null;

function ensureLoader(): void {
  if (GLTFLoaderCJS) return;
  try {
    const mod = require('./vendor/GLTFLoader.cjs.js');
    GLTFLoaderCJS = mod.GLTFLoader;
  } catch (e: any) {
    console.error('[GLB] Failed to load GLTFLoader bundle:', e.message);
    throw e;
  }
}

// ---- Global state ----
let renderer: any = null;
let scene: any = null;
let camera: any = null;
let model: any = null;       // loaded glTF scene
let modelGroup: any = null;  // wrapper group
let container: HTMLElement | null = null;
let isRunning: boolean = false;
let animFrameId: number | null = null;
let clock: any = null;

// Animation
let mixer: any = null;
let idleAction: any = null;
let animClips: Map<string, any> = new Map();

// Camera params
let _modelCenter: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
let _baseCamDist: number = 0;
let _currentZoom: number = 1.0;
let _initialTheta: number = 0;
let _initialPhi: number = 0;
let _initialDist: number = 0;
let _orbitAngleH: number = 0;
let _orbitAngleV: number = 0;

// Animation config
let _animConfig: GlbAnimationConfig = {};
// Initial bone pose captured after model load. Used as "home" position
// to which the model returns after every one-shot action.
let _initialPose: Map<string, { pos: number[]; quat: number[]; scl: number[] }> = new Map();

export interface GlbAnimationConfig {
  /** Path to .glb idle animation file (or 'none' for no animation). */
  idleAnimation?: string;
  /** State → animation path mappings. */
  animations?: Record<string, string>;
}

// ---- Helpers ----

function resolveModelPath(modelPath: string): string {
  let resolved = path.isAbsolute(modelPath) ? modelPath : path.resolve(modelPath);
  try {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const entries: string[] = fs.readdirSync(resolved);
      const glbFile = entries.find((f: string) => f.toLowerCase().endsWith('.glb'));
      if (!glbFile) throw new Error(`No .glb file found in directory: ${resolved}`);
      resolved = path.join(resolved, glbFile);
    }
  } catch (err: any) {
    if (err.code !== 'ENOENT') throw err;
  }
  return resolved;
}

function computeBoundingBox(root: any): any {
  const box = new THREE.Box3();
  const childBox = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse((obj: any) => {
    if (!obj.visible || !obj.isMesh || !obj.geometry) return;
    const geo = obj.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    childBox.copy(geo.boundingBox);
    childBox.applyMatrix4(obj.matrixWorld);
    box.union(childBox);
  });
  return box;
}

function applyCameraOrbit(): void {
  if (!camera) return;
  const theta = _initialTheta + _orbitAngleH;
  const phi = _initialPhi + _orbitAngleV;
  const dist = _initialDist * _currentZoom;
  const cosPhi = Math.cos(phi);
  camera.position.set(
    _modelCenter.x + dist * Math.sin(theta) * cosPhi,
    _modelCenter.y + dist * Math.sin(phi),
    _modelCenter.z - dist * Math.cos(theta) * cosPhi,
  );
  camera.lookAt(_modelCenter.x, _modelCenter.y, _modelCenter.z);
}

// ---- Render loop ----

function renderLoop(): void {
  if (!isRunning) return;
  animFrameId = requestAnimationFrame(renderLoop);

  try {
    const delta = Math.min(clock.getDelta(), 0.1);

    if (model) {
      // Animation mixer
      if (mixer) mixer.update(delta);
    }

    renderer.render(scene, camera);
  } catch (err: any) {
    console.error('[GLB] Render loop error:', err.message);
  }
}

// ---- Exported API ----

export async function initGLB(
  el: HTMLElement,
  modelJsonPath: string,
  width: number,
  height: number,
  animConfig?: GlbAnimationConfig,
): Promise<void> {
  if (isRunning) destroyGLB();

  // Aggressively clear container: remove all leftover canvases from
  // other renderers before adding the GLB canvas.
  if (el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  container = el;
  ensureLoader();
  _animConfig = animConfig || {};

  // 1. Renderer
  renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;

  el.innerHTML = '';
  el.appendChild(renderer.domElement);

  // 2. Scene + Camera
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(28, width / Math.max(height, 1), 0.05, 50);

  // 3. Lighting
  scene.add(new THREE.AmbientLight(0xffffff, 0.7));
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(1, 2.5, 3);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xccccff, 0.4);
  fill.position.set(-1, 0.5, 0);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 0.3);
  rim.position.set(0, 0.8, -1);
  scene.add(rim);

  // 4. Load model
  const resolvedPath = resolveModelPath(modelJsonPath);
  let arrayBuffer: ArrayBuffer;
  try {
    const buffer = fs.readFileSync(resolvedPath);
    arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  } catch (err: any) {
    console.error('[GLB] Failed to read model:', resolvedPath, err.message);
    destroyGLB();
    throw err;
  }

  const loader = new GLTFLoaderCJS();
  let gltf: any;
  try {
    gltf = await loader.parseAsync(arrayBuffer, '');
  } catch (err: any) {
    console.error('[GLB] parseAsync failed:', err.message);
    destroyGLB();
    throw err;
  }

  model = gltf.scene;
  modelGroup = new THREE.Group();
  modelGroup.add(model);
  scene.add(modelGroup);

  // Disable frustum culling
  model.traverse((obj: any) => { obj.frustumCulled = false; });

  // Face-front correction: glTF 2.0 models face +Z by default, but our
  // camera sits at -Z looking toward the origin. Rotate 180° around Y
  // so the model faces the camera.
  const faceFrontRotation = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0), Math.PI,
  );
  model.quaternion.premultiply(faceFrontRotation);
  modelGroup.updateMatrixWorld(true);

  // Capture initial bone pose — the "home" position to return to
  _captureInitialPose();

  // 5. Animation mixer + clips from the model file
  mixer = new THREE.AnimationMixer(model);
  animClips.clear();

  if (gltf.animations && gltf.animations.length > 0) {
    for (const clip of gltf.animations) {
      animClips.set(clip.name, clip);
      console.log('[GLB] Embedded animation:', clip.name, 'duration:', clip.duration.toFixed(2), 's');
    }
    // Play first embedded animation as default idle loop
    const firstClip = gltf.animations[0];
    idleAction = mixer.clipAction(firstClip);
    idleAction.setLoop(THREE.LoopRepeat);
    idleAction.play();
    console.log('[GLB] Playing default idle:', firstClip.name);
  }

  // 6. Bounding box + camera positioning
  const box = computeBoundingBox(model);
  const modelSize = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(modelSize);
  box.getCenter(center);
  center.y += modelSize.y / 5;

  const fov = 40;
  const radians = (fov / 2 * Math.PI) / 180;
  const camDist = (modelSize.y / 3) / Math.tan(radians);

  camera.position.set(
    center.x + modelSize.x / 16,
    center.y + modelSize.y / 8,
    center.z - camDist,
  );
  camera.lookAt(center.x, center.y, center.z);

  _modelCenter = { x: center.x, y: center.y, z: center.z };
  _baseCamDist = camDist;
  _currentZoom = 1.0;
  const initOffX = modelSize.x / 16;
  const initOffY = modelSize.y / 8;
  const initOffZ = -camDist;
  _initialDist = Math.sqrt(initOffX * initOffX + initOffY * initOffY + initOffZ * initOffZ);
  _initialTheta = Math.atan2(initOffX, -initOffZ);
  _initialPhi = Math.atan2(initOffY, Math.sqrt(initOffX * initOffX + initOffZ * initOffZ));
  _orbitAngleH = 0;
  _orbitAngleV = 0;

  modelGroup.position.set(0, 0, 0);

  // 7. Load external idle animation if configured
  if (_animConfig.idleAnimation && _animConfig.idleAnimation !== 'none') {
    const idlePath = path.isAbsolute(_animConfig.idleAnimation)
      ? _animConfig.idleAnimation
      : path.resolve(path.dirname(resolvedPath), _animConfig.idleAnimation);
    await loadAndPlayIdle(idlePath);
  }

  // 8. Start render loop
  clock = new THREE.Clock();
  isRunning = true;
  animFrameId = requestAnimationFrame(renderLoop);

  console.log('[GLB] Render loop started, model:', resolvedPath);
}

async function loadAndPlayIdle(animPath: string): Promise<void> {
  if (!fs.existsSync(animPath)) {
    console.warn('[GLB] Idle animation not found:', animPath);
    return;
  }
  try {
    const buffer = fs.readFileSync(animPath);
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const loader = new GLTFLoaderCJS();
    const gltf = await loader.parseAsync(arrayBuffer, '');
    if (gltf.animations && gltf.animations.length > 0 && mixer) {
      // Stop current idle
      if (idleAction) idleAction.stop();

      const clip = gltf.animations[0];
      animClips.set('__idle__', clip);
      idleAction = mixer.clipAction(clip);
      idleAction.setLoop(THREE.LoopRepeat);
      idleAction.play();
      console.log('[GLB] Loaded external idle:', animPath, 'duration:', clip.duration.toFixed(2), 's');
    }
  } catch (err: any) {
    console.error('[GLB] Failed to load idle animation:', animPath, err.message);
  }
}

export function playStateMotion(_state: string): void {
  // GLB uses explicit action files triggered via triggerAction().
  // playStateMotion is a no-op here — all motion is driven by
  // the control panel's trigger button or the idle loop.
}

const _oneShotCache = new Map<string, any>();
// Track active one-shot to purge stale finished listeners
let _oneShotId = 0;

function _captureInitialPose(): void {
  _initialPose.clear();
  if (!model) return;
  model.updateMatrixWorld(true);
  model.traverse((obj: any) => {
    if (obj.isBone) {
      _initialPose.set(obj.name || obj.uuid, {
        pos: obj.position.toArray(),
        quat: obj.quaternion.toArray(),
        scl: obj.scale.toArray(),
      });
    }
  });
}

function _resetToInitialPose(): void {
  if (!model) return;
  model.traverse((obj: any) => {
    if (!obj.isBone) return;
    const rest = _initialPose.get(obj.name || obj.uuid);
    if (rest) {
      obj.position.fromArray(rest.pos);
      obj.quaternion.fromArray(rest.quat);
      obj.scale.fromArray(rest.scl);
    }
  });
  model.updateMatrixWorld(true);
}

function _playOneShot(clip: any, label: string): void {
  if (!mixer || !model) return;
  mixer.stopAllAction();
  _resetToInitialPose();

  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce);
  action.clampWhenFinished = true;
  action.reset();
  action.play();

  // Track this one-shot so stale 'finished' listeners from previous
  // stopAllAction calls don't interfere with the current idle restart.
  const shotId = ++_oneShotId;
  mixer.addEventListener('finished', () => {
    if (shotId !== _oneShotId) return; // stale — a newer one-shot started
    if (!mixer) return;
    mixer.stopAllAction();
    _resetToInitialPose();
    const firstClip = animClips.values().next().value;
    if (firstClip) {
      const idle = mixer.clipAction(firstClip);
      idle.setLoop(THREE.LoopRepeat);
      idle.play();
      idleAction = idle;
    }
  });

  console.log('[GLB] One-shot:', label, 'duration:', clip.duration?.toFixed(2), 's');
}

export function triggerAction(relativePath: string, _fileName: string): void {
  const resolved = path.isAbsolute(relativePath) ? relativePath : path.resolve('glb_model', relativePath);
  if (!fs.existsSync(resolved)) { console.warn('[GLB] Action file not found:', resolved); return; }

  if (_oneShotCache.has(resolved)) {
    _playOneShot(_oneShotCache.get(resolved), relativePath);
    return;
  }
  const loader = new GLTFLoaderCJS();
  const buffer = fs.readFileSync(resolved);
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  loader.parseAsync(arrayBuffer, '').then((gltf: any) => {
    if (gltf.animations && gltf.animations.length > 0) {
      const clip = gltf.animations[0];
      _oneShotCache.set(resolved, clip);
      _playOneShot(clip, relativePath);
    }
  }).catch((err: any) => { console.error('[GLB] Failed to load action:', relativePath, err.message); });
}

export function resizeGLB(w: number, h: number): void {
  if (!renderer || !camera) return;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}

export function updateMouseTracking(_x: number, _y: number, _winW: number, _winH: number): void {
  // GLB models use camera orbit/pan for viewing angles.
  // Eye tracking is not available for generic glTF models.
}

export function zoomCamera(deltaY: number): void {
  if (!camera || _baseCamDist <= 0) return;
  _currentZoom += deltaY * 0.005;
  _currentZoom = Math.max(0.3, Math.min(2.5, _currentZoom));
  applyCameraOrbit();
}

export function orbitCamera(deltaX: number, deltaY: number): void {
  if (!camera) return;
  _orbitAngleH += deltaX * 0.005;
  _orbitAngleV += deltaY * 0.005;
  _orbitAngleV = Math.max(-1.2, Math.min(1.2, _orbitAngleV));
  applyCameraOrbit();
}

export function panCamera(deltaX: number, deltaY: number, screenHeight: number): void {
  if (!camera) return;
  const dist = _initialDist * _currentZoom;
  const vFov = camera.fov * Math.PI / 180;
  const viewHeight = 2 * Math.tan(vFov / 2) * dist;
  const camDir = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  camera.matrixWorld.extractBasis(right, up, camDir);
  const worldPerPixel = viewHeight / Math.max(screenHeight, 1);
  _modelCenter.x += (right.x * -deltaX + up.x * deltaY) * worldPerPixel;
  _modelCenter.y += (right.y * -deltaX + up.y * deltaY) * worldPerPixel;
  _modelCenter.z += (right.z * -deltaX + up.z * deltaY) * worldPerPixel;
  applyCameraOrbit();
}

export function getAvailableMotionGroups(): string[] {
  return Array.from(animClips.keys());
}

export function destroyGLB(): void {
  console.log('[GLB] destroyGLB called, isRunning:', isRunning);
  isRunning = false;

  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }

  if (mixer) { try { mixer.stopAllAction(); } catch (_) { /* */ } mixer = null; }
  idleAction = null;
  animClips.clear();
  _oneShotCache.clear();
  _initialPose.clear();
  _oneShotId = 0;

  if (model) {
    try {
      model.traverse((obj: any) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m: any) => {
            for (const key of Object.keys(m)) {
              if (m[key]?.isTexture) m[key].dispose();
            }
            m.dispose();
          });
        }
      });
    } catch (_) { /* */ }
    model = null;
  }

  if (modelGroup) { modelGroup.removeFromParent(); modelGroup = null; }

  // Dispose renderer and remove its canvas from DOM
  if (renderer) {
    try {
      if (renderer.domElement?.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer.dispose();
      renderer.forceContextLoss?.();
    } catch (_) { /* */ }
    renderer = null;
  }
  console.log('[GLB] destroyGLB complete, renderer disposed');

  scene = null;
  camera = null;
  clock = null;

  if (container) container.innerHTML = '';
  container = null;
}
