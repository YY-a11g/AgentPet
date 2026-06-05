// ============================================================
// VRM Renderer — Three.js + @pixiv/three-vrm
//
// Loading pipeline mirrors @proj-airi/stage-ui-three composables/vrm/core.ts:
//   - VRMUtils.removeUnnecessaryVertices + combineSkeletons post-load
//   - Face-front correction via setFromUnitVectors on wrapper Group
//   - Spring bone reset after rotation
//   - Camera positioned from bounding box (model position untouched)
//
// Animation:
//   - Procedural idle: multi-layer bone oscillation (breathing, sway, arm swing, head motion)
//   - State-driven parameter modulation (listening→reduced, speaking→boosted breathing, etc.)
//   - One-shot bone reactions (tap, success, error, surprised) composed on top of idle
//   - Facial expression blendshapes with cubic-eased transitions + auto-reset to neutral
//   - Blink + saccades on VRM lookAt/expression systems
//   - VRMSpringBone for hair/cloth physics (handled by vrm.update)
//   - Eye tracking via raycaster-based focus target
//
// Render loop order:
//   1. Eye tracking focus target computation
//   2. Blink + saccades
//   3. Procedural idle animation (bone rotations)
//   4. One-shot reactions (additive on top of idle)
//   5. Facial expression transitions
//   6. vrm.update(delta) → humanoid (copies normalized → raw) → lookAt → springBone → expressions
// ============================================================

const THREE = require('three');
const fs = require('fs');
const path = require('path');

import { injectDiffuseIBL, createIblProbeController, EnvMode } from './vrm/ibl';
import { prepareVrmOutlineRuntime, disposeVrmOutlineRuntime, patchOutlineForMaterial } from './vrm/outline';
import { createBlinkState, createSaccadeState, updateBlink, updateSaccades, instantUpdateSaccades, BlinkState, SaccadeState } from './vrm/animation';
import { createEyeTrackingContext, createEyeTrackingState, computeVRMFocusTarget, updateDefaultLookAt, EyeTrackingContext, EyeTrackingState, TrackingMode } from './vrm/eye-tracking';
import { createSkeletonState, SkeletonState, resetAllBones } from './vrm/skeleton';
import { createReactionState, updateReactions, ReactionState } from './vrm/reaction';
import { createEmoteState, updateEmote, setEmotion, setEmotionWithResetAfter, disposeEmote, EmoteState } from './vrm/expression';

export interface VrmAnimationConfig {
  /** Path to .vrma idle animation file ('procedural' or a file path). */
  idleAnimation?: string;
  /** Path to per-character animation directory. Defaults to model directory. */
  animationPath?: string;
  /** Path to shared animation directory. Defaults to vrm_model/shared/. */
  sharedAnimationPath?: string;
  /** State → .vrma path mappings for one-shot action animations. */
  animations?: Record<string, string>;
}

// ---- Lazy-loaded modules ----
let GLTFLoader: any = null;
let VRMLoaderPlugin: any = null;
let VRMUtils: any = null;

function ensureLoaders(): void {
  if (GLTFLoader && VRMLoaderPlugin) return;
  try {
    const gltfMod = require('./vendor/GLTFLoader.cjs.js');
    GLTFLoader = gltfMod.GLTFLoader;
  } catch (e: any) {
    console.error('[VRM] Failed to load GLTFLoader CJS bundle:', e.message);
    throw e;
  }
  try {
    const vrmMod = require('@pixiv/three-vrm');
    VRMLoaderPlugin = vrmMod.VRMLoaderPlugin;
    VRMUtils = vrmMod.VRMUtils;
  } catch (e: any) {
    console.error('[VRM] Failed to load @pixiv/three-vrm:', e.message);
    throw e;
  }
}

// ---- Global state ----
let renderer: any = null;
let scene: any = null;
let camera: any = null;
let vrm: any = null;
let vrmGroup: any = null;  // wrapper Group (face-front rotation lives here)
let container: HTMLElement | null = null;
let isRunning: boolean = false;
let animFrameId: number | null = null;
let clock: any = null;

let iblProbe: { update: (mode: EnvMode, intensity: number, sh?: any) => void; dispose: () => void } | null = null;
let blinkState: BlinkState | null = null;
let saccadeState: SaccadeState | null = null;
let eyeTrackingCtx: EyeTrackingContext | null = null;
let eyeTrackingState: EyeTrackingState = createEyeTrackingState();
let skeletonState: SkeletonState | null = null;
let reactionState: ReactionState | null = null;
let emoteState: EmoteState | null = null;
// .vrma animation playback
let mixer: any = null;           // THREE.AnimationMixer
let idleClip: any = null;        // THREE.AnimationClip from .vrma
let idleClipAction: any = null;  // THREE.AnimationAction
// Action animation state → vrma path mapping + clip cache
let actionAnimMap: Record<string, string> = {};
let actionClipCache: Map<string, any> = new Map();
// Track when a one-shot VRMA was active — used to detect clip end
let _wasActiveClip: boolean = false;
// Active one-shot action — tracked so we can stop it when a new one triggers
let _activeOneShot: any = null;
let _screenBounds: { top: number; left: number; height: number; width: number } = { top: 0, left: 0, height: 600, width: 800 };
let _modelCenter: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
let _baseCamDist: number = 0;
let _currentZoom: number = 1.0;
// Orbit camera state — spherical coordinates relative to model center
let _initialTheta: number = 0;  // horizontal angle (radians)
let _initialPhi: number = 0;    // vertical angle (radians)
let _initialDist: number = 0;   // distance from model center
let _orbitAngleH: number = 0;   // horizontal orbit offset
let _orbitAngleV: number = 0;   // vertical orbit offset

const lookAtBase = { x: 0, y: 0.85, z: 1.5 };

// ---- Helpers ----

function resolveModelPath(modelPath: string): string {
  // Guard against IPC serialization issues
  if (typeof modelPath !== 'string' || modelPath.length === 0) {
    throw new Error('[VRM] Invalid modelPath: ' + JSON.stringify(modelPath));
  }

  let resolved = path.isAbsolute(modelPath) ? modelPath : path.resolve(modelPath);

  // If the resolved path exists as a file, use it directly
  try {
    const stat = fs.statSync(resolved);
    if (stat.isFile()) return resolved;

    // If it's a directory, find the first .vrm file inside
    if (stat.isDirectory()) {
      const entries: string[] = fs.readdirSync(resolved);
      const vrmFile = entries.find((f: string) => f.toLowerCase().endsWith('.vrm'));
      if (vrmFile) return path.join(resolved, vrmFile);
      throw new Error(`No .vrm file found in directory: ${resolved}`);
    }
  } catch (err: any) {
    if (err.code !== 'ENOENT') throw err;
    // Path doesn't exist — fall through to migration heuristics
  }

  // Migration: old flat structure (vrm_model/file.vrm) → per-folder structure
  // (vrm_model/file/file.vrm). Try to find the model in a subdirectory whose
  // name matches the file stem.
  const dirName = path.dirname(resolved);
  const fileName = path.basename(resolved);
  const stem = fileName.replace(/\.vrm$/i, '');
  const candidateDir = path.join(dirName, stem);
  try {
    if (fs.statSync(candidateDir).isDirectory()) {
      const entries: string[] = fs.readdirSync(candidateDir);
      const vrmFile = entries.find((f: string) => f.toLowerCase().endsWith('.vrm'));
      if (vrmFile) {
        console.log('[VRM] Migrated model path from flat to folder:', resolved, '→', path.join(candidateDir, vrmFile));
        return path.join(candidateDir, vrmFile);
      }
    }
  } catch (_) { /* no matching directory */ }

  // Last resort: return the original path and let readFileSync report the error
  return resolved;
}

/**
 * Resolve an animation path. Tries in order:
 *   1. Absolute path — use directly.
 *   2. Relative to animationPath (per-character dir).
 *   3. Relative to vrm_model/ (handles shared/xxx or model/xxx prefixes).
 *   4. Relative to sharedAnimationPath.
 *   5. Relative to model directory.
 * Returns null if the file doesn't exist at any location.
 */
function resolveAnimationPath(
  animFile: string,
  modelDir: string,
  animConfig?: VrmAnimationConfig,
): string | null {
  if (path.isAbsolute(animFile)) {
    return fs.existsSync(animFile) ? animFile : null;
  }

  const candidates: string[] = [];

  if (animConfig?.animationPath) {
    candidates.push(path.resolve(animConfig.animationPath, animFile));
  }
  // The animFile may already include a prefix like "shared/" or "modelName/"
  // (from scanAnimations). Resolve directly relative to vrm_model/ first.
  candidates.push(path.resolve('vrm_model', animFile));
  if (animConfig?.sharedAnimationPath) {
    candidates.push(path.resolve(animConfig.sharedAnimationPath, animFile));
  }
  // Fallback: bare filename under shared/
  candidates.push(path.resolve('vrm_model', 'shared', animFile));
  // Fallback: bare filename under model directory
  candidates.push(path.join(modelDir, animFile));

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }

  return null;
}

async function loadVrmaClip(vrmInstance: any, vrmaPath: string): Promise<any | null> {
  // Resolve relative paths against vrm_model/
  const resolved = path.isAbsolute(vrmaPath) ? vrmaPath : path.resolve('vrm_model', vrmaPath);
  try {
    const buffer = fs.readFileSync(resolved);
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

    // Use the VRMAnimation-capable loader from vrm/loader.ts
    let VRMAnimationLoaderPlugin: any;
    try {
      VRMAnimationLoaderPlugin = require('@pixiv/three-vrm-animation').VRMAnimationLoaderPlugin;
    } catch (_) {
      console.warn('[VRM] @pixiv/three-vrm-animation not available');
      return null;
    }

    const vrmaLoader = new GLTFLoader();
    vrmaLoader.register((parser: any) => new VRMAnimationLoaderPlugin(parser));

    const gltf = await vrmaLoader.parseAsync(arrayBuffer, '');
    const userData = gltf.userData as Record<string, any>;
    if (!userData.vrmAnimations || userData.vrmAnimations.length === 0) {
      console.warn('[VRM] No VRM animations found in:', vrmaPath);
      return null;
    }

    const vrmAnimation = userData.vrmAnimations[0];
    let clip: any;
    try {
      const { createVRMAnimationClip } = require('@pixiv/three-vrm-animation');
      clip = createVRMAnimationClip(vrmAnimation, vrmInstance);
    } catch (e: any) {
      console.warn('[VRM] createVRMAnimationClip failed:', e.message);
      return null;
    }

    // Re-anchor root position so the model doesn't drift
    const hipNode = vrmInstance.humanoid?.getNormalizedBoneNode?.('hips');
    if (hipNode && clip) {
      hipNode.updateMatrixWorld(true);
      const defaultHipPos = new THREE.Vector3();
      hipNode.getWorldPosition(defaultHipPos);

      const VectorKeyframeTrack = THREE.VectorKeyframeTrack;
      const hipsTrack = clip.tracks.find((track: any) =>
        track instanceof VectorKeyframeTrack
        && track.name === `${hipNode.name}.position`,
      );
      if (hipsTrack) {
        const animeHipPos = new THREE.Vector3(
          hipsTrack.values[0], hipsTrack.values[1], hipsTrack.values[2],
        );
        const animeDelta = new THREE.Vector3().subVectors(animeHipPos, defaultHipPos);
        clip.tracks.forEach((track: any) => {
          if (track.name.endsWith('.position') && track instanceof VectorKeyframeTrack) {
            for (let i = 0; i < track.values.length; i += 3) {
              track.values[i] -= animeDelta.x;
              track.values[i + 1] -= animeDelta.y;
              track.values[i + 2] -= animeDelta.z;
            }
          }
        });
      }
    }

    console.log('[VRM] Loaded .vrma clip:', resolved, 'duration:', clip.duration.toFixed(2), 's');
    return clip;
  } catch (err: any) {
    console.error('[VRM] Failed to load .vrma:', resolved, err.message);
    return null;
  }
}

function getExpressionNames(em: any): string[] {
  try {
    if (typeof em.getExpressionNames === 'function') return em.getExpressionNames();
    if (typeof em.getExpressions === 'function') {
      const exps = em.getExpressions();
      if (exps && typeof exps.keys === 'function') return Array.from(exps.keys());
    }
    return Object.keys(em).filter(k => typeof em[k] === 'object' && em[k] !== null);
  } catch (_) {
    return [];
  }
}

// ---- Render loop ----

function renderLoop(): void {
  if (!isRunning) return;
  animFrameId = requestAnimationFrame(renderLoop);

  try {
    const delta = Math.min(clock.getDelta(), 0.1);

    if (vrm) {
      // 1. Compute eye focus target from tracking state, then blink + saccades
      if (saccadeState && eyeTrackingCtx && camera && vrmGroup) {
        const camPos = camera.position;
        const focusTarget = computeVRMFocusTarget(
          eyeTrackingCtx,
          eyeTrackingState,
          _screenBounds,
          { x: camPos.x, y: camPos.y, z: camPos.z },
        );

        if (eyeTrackingState.mode === 'mouse' && eyeTrackingState.source) {
          instantUpdateSaccades(vrm, saccadeState, focusTarget);
        } else if (eyeTrackingState.mode === 'camera') {
          instantUpdateSaccades(vrm, saccadeState, focusTarget);
        } else {
          updateDefaultLookAt(eyeTrackingCtx, focusTarget);
        }
      }

      if (blinkState) updateBlink(vrm, blinkState, delta);
      if (saccadeState) updateSaccades(vrm, saccadeState, lookAtBase, delta);

      // .vrma clip playback. One-shot actions (triggerAction) must
      // override the static T-pose; when they finish, reset bones to
      // rest pose so the model returns to its default stance.
      if (mixer) mixer.update(delta);
      const hasActiveClip = mixer && mixer._actions?.some(
        (a: any) => a.isRunning() && a !== idleClipAction,
      );

      if (!hasActiveClip) {
        if (reactionState && skeletonState) updateReactions(skeletonState, reactionState, delta);
      }
      if (emoteState) updateEmote(vrm, emoteState, delta);

      // When a one-shot VRMA just finished, reset skeleton to rest pose
      if (_wasActiveClip && !hasActiveClip && skeletonState) {
        resetAllBones(skeletonState);
        _activeOneShot = null;
      }
      _wasActiveClip = hasActiveClip;

      // 2. VRM subsystems (humanoid, lookAt, springBone, expressions)
      vrm.update(delta);
    }

    renderer.render(scene, camera);
  } catch (err: any) {
    console.error('[VRM] Render loop error:', err.message);
  }
}

// ---- Material setup ----

function setupMaterials(): void {
  if (!vrm) return;
  vrm.scene.traverse((object: any) => {
    if (!object.isMesh) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.forEach((material: any, index: number) => {
      if (material.isMToonMaterial && !material.isOutline) {
        if ('toneMapped' in material) (material as any).toneMapped = false;
        patchOutlineForMaterial(vrm, material, index, object);
      }
      if (material.isShaderMaterial && !material.isRawShaderMaterial) {
        injectDiffuseIBL(material);
      }
    });
  });
}

// ---- Exported API ----

export async function initVRM(
  el: HTMLElement,
  modelJsonPath: string,
  width: number,
  height: number,
  animConfig?: VrmAnimationConfig,
): Promise<void> {
  if (isRunning) destroyVRM();

  // Aggressively clear container: remove all child elements (including
  // any leftover GLB canvases) so only the VRM canvas renders.
  if (el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  container = el;
  ensureLoaders();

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

  // 4. IBL probe
  iblProbe = createIblProbeController(scene);

  // 5. Load VRM model
  const resolvedPath = resolveModelPath(modelJsonPath);
  console.log('[VRM] Resolved model path:', resolvedPath,
    '| input:', modelJsonPath,
    '| exists:', fs.existsSync(resolvedPath));

  let arrayBuffer: ArrayBuffer;
  try {
    const buffer = fs.readFileSync(resolvedPath);
    arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  } catch (err: any) {
    console.error('[VRM] Failed to read model file:', resolvedPath, err.message);
    destroyVRM();
    throw err;
  }

  const loader = new GLTFLoader();
  loader.register((parser: any) =>
    new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }),
  );

  let gltf: any;
  try {
    gltf = await loader.parseAsync(arrayBuffer, '');
  } catch (err: any) {
    console.error('[VRM] parseAsync failed:', err.message);
    destroyVRM();
    throw err;
  }

  vrm = gltf.userData.vrm;
  if (!vrm) {
    destroyVRM();
    throw new Error('[VRM] No VRM extension found in file');
  }

  // 6. VRMUtils optimizations (matches airi-main core.ts)
  try {
    VRMUtils.removeUnnecessaryVertices(vrm.scene);
    VRMUtils.combineSkeletons(vrm.scene);
  } catch (err: any) {
    console.warn('[VRM] VRMUtils optimization failed (non-fatal):', err.message);
  }

  // 7. Disable frustum culling
  vrm.scene.traverse((object: any) => {
    object.frustumCulled = false;
  });

  // 8. Wrap in group + face-front correction (matches airi-main core.ts lines 51-72)
  vrmGroup = new THREE.Group();
  vrmGroup.add(vrm.scene);
  scene.add(vrmGroup);

  // Preset the facing direction — align model's faceFront to (0,0,-1)
  const targetDirection = new THREE.Vector3(0, 0, -1);
  const lookAt = vrm.lookAt;
  const quaternion = new THREE.Quaternion();
  if (lookAt) {
    const facingDirection = lookAt.faceFront;
    console.log('[VRM] faceFront:', JSON.stringify(facingDirection));
    quaternion.setFromUnitVectors(
      facingDirection.normalize(),
      targetDirection.normalize(),
    );
    vrmGroup.quaternion.premultiply(quaternion);
    vrmGroup.updateMatrixWorld(true);
  } else {
    console.warn('[VRM] No look-at target found in VRM model');
  }

  // 9. LookAt target — must be a child of vrmGroup so the face-front rotation
  //    transforms it correctly. Without this, the target stays in world space
  //    while the model rotates, causing eyes to look at an extreme angle.
  if (lookAt) {
    const lookTarget = new THREE.Object3D();
    lookTarget.position.set(lookAtBase.x, lookAtBase.y, lookAtBase.z);
    vrmGroup.add(lookTarget);
    vrm.lookAt.target = lookTarget;
  }

  // 10. Spring bone reset after rotation.
  // The VRM specification requires resetting spring bones after any transform
  // change to prevent the physics from being pulled by the rotation.
  if (vrm.springBoneManager) {
    vrm.springBoneManager.reset();
  }
  vrmGroup.updateMatrixWorld(true);

  // 11. Bounding box + camera positioning (matches airi-main core.ts lines 74-124)
  const box = computeBoundingBox(vrm.scene);
  const modelSize = new THREE.Vector3();
  const modelCenter = new THREE.Vector3();
  box.getSize(modelSize);
  box.getCenter(modelCenter);
  modelCenter.y += modelSize.y / 5;

  // NOTICE: After face-front correction the model faces -Z, so the camera must
  // sit at negative Z to see the model from the front.  Exact math matches
  // airi-main @proj-airi/stage-ui-three composables/vrm/core.ts lines 117-124.
  const fov = 40;
  const radians = (fov / 2 * Math.PI) / 180;
  const camDist = (modelSize.y / 3) / Math.tan(radians);

  camera.position.set(
    modelCenter.x + modelSize.x / 16,
    modelCenter.y + modelSize.y / 8,
    modelCenter.z - camDist,
  );
  camera.lookAt(modelCenter.x, modelCenter.y, modelCenter.z);

  // Save camera params for zoom + orbit
  _modelCenter = { x: modelCenter.x, y: modelCenter.y, z: modelCenter.z };
  _baseCamDist = camDist;
  _currentZoom = 1.0;

  // Capture initial spherical coords for orbit (camera offset from model center)
  const initOffX = modelSize.x / 16;
  const initOffY = modelSize.y / 8;
  const initOffZ = -camDist;
  _initialDist = Math.sqrt(initOffX * initOffX + initOffY * initOffY + initOffZ * initOffZ);
  _initialTheta = Math.atan2(initOffX, -initOffZ);
  _initialPhi = Math.atan2(initOffY, Math.sqrt(initOffX * initOffX + initOffZ * initOffZ));
  _orbitAngleH = 0;
  _orbitAngleV = 0;

  // Keep wrapper at origin — camera handles the view
  vrmGroup.position.set(0, 0, 0);

  console.log('[VRM] Camera at', camera.position.toArray(),
    '| model center:', modelCenter.toArray(),
    '| model size:', modelSize.toArray());

  // 12. Eye tracking context — raycaster-based gaze target computation
  eyeTrackingCtx = createEyeTrackingContext(camera, lookAtBase);
  eyeTrackingState = createEyeTrackingState();
  _screenBounds = { top: 0, left: 0, height, width };

  // 13. Material setup
  try {
    prepareVrmOutlineRuntime(vrm);
    setupMaterials();
  } catch (err: any) {
    console.warn('[VRM] Material/outline setup failed (non-fatal):', err.message);
  }

  // 14. Default expression
  const avail = getExpressionNames(vrm.expressionManager);
  console.log('[VRM] Available expressions:', avail.join(', '));
  if (avail.includes('neutral')) {
    vrm.expressionManager.setValue('neutral', 1.0);
  }

  // 15. Animation state — blink, saccades, skeleton, idle, reactions, expressions
  blinkState = createBlinkState();
  saccadeState = createSaccadeState();
  skeletonState = createSkeletonState(vrm);
  mixer = new THREE.AnimationMixer(vrm.scene);

  // Determine model directory for resolving relative animation paths
  const modelDir = path.dirname(resolvedPath);

  // Store action animation mappings for playStateMotion.
  // Only accept .vrma paths — filter out .glb paths from GLB configs.
  actionAnimMap = {};
  if (animConfig?.animations) {
    for (const [state, p] of Object.entries(animConfig.animations)) {
      if (typeof p === 'string' && !p.toLowerCase().endsWith('.glb')) {
        actionAnimMap[state] = p;
      }
    }
  }
  actionClipCache.clear();

  // Try to load .vrma idle animation (per-character override).
  // Value 'procedural' (default) means use the built-in procedural idle.
  // Ignore .glb paths — those belong to GLB renderer configs.
  if (animConfig?.idleAnimation && animConfig.idleAnimation !== 'procedural'
      && !animConfig.idleAnimation.toLowerCase().endsWith('.glb')) {
    const vrmaPath = resolveAnimationPath(animConfig.idleAnimation, modelDir, animConfig);
    if (vrmaPath) {
      idleClip = await loadVrmaClip(vrm, vrmaPath);
      if (idleClip) {
        idleClipAction = mixer.clipAction(idleClip);
        idleClipAction.setLoop(THREE.LoopRepeat);
        idleClipAction.play();
        console.log('[VRM] Using .vrma idle animation:', vrmaPath);
      }
    }
  }

  // No procedural idle animator — use static rest pose.
  // VRMA idle animation or triggered actions drive all motion.
  reactionState = createReactionState();
  emoteState = createEmoteState();

  // 16. Start render loop
  clock = new THREE.Clock();
  isRunning = true;
  animFrameId = requestAnimationFrame(renderLoop);

  console.log('[VRM] Render loop started, model:', resolvedPath);
}

// ---- Bounding box (matches airi-main core.ts computeBoundingBox) ----

function computeBoundingBox(root: any): any {
  const box = new THREE.Box3();
  const childBox = new THREE.Box3();

  root.updateMatrixWorld(true);

  root.traverse((obj: any) => {
    if (!obj.visible) return;
    if (!obj.isMesh) return;
    if (!obj.geometry) return;
    if (obj.name.startsWith('VRMC_springBone_collider')) return;

    const geometry = obj.geometry;
    if (!geometry.boundingBox) {
      geometry.computeBoundingBox();
    }

    childBox.copy(geometry.boundingBox!);
    childBox.applyMatrix4(obj.matrixWorld);
    box.union(childBox);
  });

  return box;
}

// ---- Camera orbit helper ----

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

// ---- State → emotion mapping ----

function mapStateToEmotion(state: string): string {
  const colonIdx = state.indexOf(':');
  const group = colonIdx >= 0 ? state.substring(0, colonIdx).toLowerCase() : state.toLowerCase();
  switch (group) {
    case 'idle':        return 'neutral';
    case 'listening':
    case 'waiting_user': return 'think';
    case 'thinking':
    case 'planning':    return 'think';
    case 'executing':
    case 'working':     return 'neutral';
    case 'speaking':
    case 'talking':     return 'happy';
    case 'success':     return 'happy';
    case 'error':       return 'sad';
    case 'interrupted': return 'surprised';
    default:            return 'neutral';
  }
}

// ---- State motion ----

export function playStateMotion(state: string): void {
  if (!vrm) return;

  // 0. Check for mapped .vrma action animation (one-shot)
  const colonIdx = state.indexOf(':');
  const stateKey = colonIdx >= 0 ? state.substring(0, colonIdx).toLowerCase() : state.toLowerCase();
  const vrmaRelPath = actionAnimMap[stateKey] || actionAnimMap[state];
  if (vrmaRelPath && mixer && !vrmaRelPath.toLowerCase().endsWith('.glb')) {
    // Resolve relative paths (from scanAnimations) against vrm_model/
    const vrmaPath = path.isAbsolute(vrmaRelPath)
      ? vrmaRelPath
      : path.resolve('vrm_model', vrmaRelPath);
    const exists = fs.existsSync(vrmaPath);

    if (exists) {
      _stopActiveOneShot();
      let actionClip = actionClipCache.get(vrmaPath);
      if (actionClip) {
        _playOneShotClip(actionClip, vrmaPath);
      } else {
        loadVrmaClip(vrm, vrmaPath).then(clip => {
          if (clip && mixer) {
            actionClipCache.set(vrmaPath, clip);
            _playOneShotClip(clip, vrmaPath);
          }
        }).catch(() => { /* ignore load errors */ });
      }
    }
  }

  // Bone reactions (tap head-nod, etc.) are disabled — VRM uses
  // explicit VRMA animations for all movement. Keep facial expressions.

  // Blend to matching facial expression with auto-reset to neutral
  if (emoteState) {
    const emotion = mapStateToEmotion(state);
    if (emotion === 'neutral') {
      setEmotion(vrm, emoteState, 'neutral');
    } else {
      setEmotionWithResetAfter(vrm, emoteState, emotion, 3000);
    }
  }
}

export function resizeVRM(w: number, h: number): void {
  if (!renderer || !camera) return;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();

  // Keep screen bounds in sync for eye tracking coordinate mapping
  _screenBounds.width = w;
  _screenBounds.height = h;
}

/**
 * Update the gaze tracking source from a mouse/touch position.
 *
 * Uses raycaster-based world-space projection (ported from airi-main) to
 * convert screen coordinates into a VRM lookAt target that correctly
 * accounts for perspective projection and camera distance.
 *
 * @param x - Cursor X in client coordinates (relative to the window)
 * @param y - Cursor Y in client coordinates (relative to the window)
 * @param winW - Window width in pixels
 * @param winH - Window height in pixels
 */
export function updateMouseTracking(
  x: number, y: number, winW: number, winH: number,
): void {
  if (!vrm?.lookAt?.target || !saccadeState || !eyeTrackingCtx) return;

  // Keep screen bounds current for coordinate mapping
  _screenBounds.width = winW;
  _screenBounds.height = winH;

  // Set tracking state to mouse mode with current cursor position
  eyeTrackingState.mode = 'mouse';
  eyeTrackingState.source = { x, y };

  // Compute the world-space focus target via raycaster
  const camPos = camera.position;
  const focusTarget = computeVRMFocusTarget(
    eyeTrackingCtx,
    eyeTrackingState,
    _screenBounds,
    { x: camPos.x, y: camPos.y, z: camPos.z },
  );

  instantUpdateSaccades(vrm, saccadeState, focusTarget);
}

/**
 * Reset the Spring Bone physics system.
 * Call this after large model movements (teleport, reposition, etc.)
 * to prevent the physics from being pulled to extreme positions.
 */
export function resetSpringBone(): void {
  if (vrm?.springBoneManager) {
    vrm.springBoneManager.reset();
    console.log('[VRM] SpringBone reset');
  }
}

/**
 * Set the eye tracking mode.
 *
 * - 'mouse': follow cursor position (call updateMouseTracking each frame)
 * - 'camera': look toward the camera
 * - 'none': idle saccades only (default lookAt target)
 */
export function setTrackingMode(mode: TrackingMode): void {
  eyeTrackingState.mode = mode;
  if (mode !== 'mouse') {
    eyeTrackingState.source = null;
  }
}

export function zoomCamera(deltaY: number): void {
  if (!camera || _baseCamDist <= 0) return;
  const zoomSpeed = 0.005;
  _currentZoom += deltaY * zoomSpeed;
  _currentZoom = Math.max(0.3, Math.min(2.5, _currentZoom));
  applyCameraOrbit();
}

/**
 * Orbit the camera around the model center.
 * @param deltaX - Horizontal mouse delta
 * @param deltaY - Vertical mouse delta
 */
export function orbitCamera(deltaX: number, deltaY: number): void {
  if (!camera) return;
  const sensitivity = 0.005;
  _orbitAngleH += deltaX * sensitivity;
  _orbitAngleV += deltaY * sensitivity;
  // Clamp vertical angle to avoid flipping
  _orbitAngleV = Math.max(-1.2, Math.min(1.2, _orbitAngleV));
  applyCameraOrbit();
}

/**
 * Pan the camera (truck/pedestal) in screen space.
 * Moves both the model center and camera together, preserving the view angle.
 * @param deltaX - Horizontal mouse delta in pixels
 * @param deltaY - Vertical mouse delta in pixels
 * @param screenHeight - Height of the renderer viewport in pixels
 */
export function panCamera(deltaX: number, deltaY: number, screenHeight: number): void {
  if (!camera) return;

  // World-space dimensions of the viewport at the focal distance
  const dist = _initialDist * _currentZoom;
  const vFov = camera.fov * Math.PI / 180;
  const viewHeight = 2 * Math.tan(vFov / 2) * dist;

  // Camera local axes in world space
  const camDir = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  camera.matrixWorld.extractBasis(right, up, camDir);

  // Pixel-to-world ratio
  const worldPerPixel = viewHeight / Math.max(screenHeight, 1);

  _modelCenter.x += (right.x * -deltaX + up.x * deltaY) * worldPerPixel;
  _modelCenter.y += (right.y * -deltaX + up.y * deltaY) * worldPerPixel;
  _modelCenter.z += (right.z * -deltaX + up.z * deltaY) * worldPerPixel;

  applyCameraOrbit();
}

export function destroyVRM(): void {
  isRunning = false;

  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }

  blinkState = null;
  saccadeState = null;
  skeletonState = null;
  reactionState = null;
  if (emoteState) {
    disposeEmote(emoteState);
    emoteState = null;
  }
  if (mixer) { try { mixer.stopAllAction(); } catch (_) { /* ignore */ } mixer = null; }
  idleClip = null;
  idleClipAction = null;
  actionAnimMap = {};
  actionClipCache.clear();
  _wasActiveClip = false;
  _activeOneShot = null;
  eyeTrackingCtx = null;
  eyeTrackingState = createEyeTrackingState();

  if (vrm) {
    try { disposeVrmOutlineRuntime(vrm); } catch (_) { /* ignore */ }
    try {
      vrm.scene?.traverse?.((obj: any) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m: any) => disposeMaterial(m));
          } else {
            disposeMaterial(obj.material);
          }
        }
      });
    } catch (_) { /* ignore */ }
    vrm = null;
  }

  if (vrmGroup) {
    vrmGroup.removeFromParent();
    vrmGroup = null;
  }

  if (iblProbe) {
    try { iblProbe.dispose(); } catch (_) { /* ignore */ }
    iblProbe = null;
  }

  if (renderer) {
    try {
      if (renderer.domElement?.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer.dispose();
      renderer.forceContextLoss?.();
    } catch (_) { /* ignore */ }
    renderer = null;
  }

  scene = null;
  camera = null;
  clock = null;

  if (container) container.innerHTML = '';
  container = null;
}

function disposeMaterial(mat: any): void {
  for (const key of Object.keys(mat)) {
    const val = mat[key];
    if (val?.isTexture) val.dispose();
  }
  mat.dispose();
}

/**
 * Trigger a specific .vrma action file as a one-shot via the mixer.
 * If another one-shot is already playing, it is stopped cleanly first.
 */
export function triggerAction(relativePath: string, _fileName: string): void {
  if (!vrm || !mixer) return;
  const vrmaPath = path.isAbsolute(relativePath) ? relativePath : path.resolve('vrm_model', relativePath);
  if (!fs.existsSync(vrmaPath)) { console.warn('[VRM] Action file not found:', vrmaPath); return; }

  // Stop any currently-playing one-shot and reset to rest pose before
  // starting the new one. This prevents overlapping clips from fighting
  // over the same bones and breaking the skeleton state.
  _stopActiveOneShot();

  // Use cached clip
  if (actionClipCache.has(vrmaPath)) {
    _playOneShotClip(actionClipCache.get(vrmaPath)!, vrmaPath);
    return;
  }
  // Load async
  loadVrmaClip(vrm, vrmaPath).then(clip => {
    if (clip && mixer) {
      actionClipCache.set(vrmaPath, clip);
      _playOneShotClip(clip, vrmaPath);
    }
  }).catch(() => { /* ignore */ });
}

/** Stop the active one-shot action and reset bones to rest pose. */
function _stopActiveOneShot(): void {
  if (_activeOneShot) {
    try { _activeOneShot.stop(); } catch (_) { /* */ }
    _activeOneShot = null;
  }
  // Reset bones to rest pose so the next animation starts from T-pose
  if (skeletonState) {
    resetAllBones(skeletonState);
  }
}

/** Play a one-shot clip via the mixer. Tracks the action for later cleanup. */
function _playOneShotClip(clip: any, label: string): void {
  if (!mixer) return;
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce);
  action.clampWhenFinished = true;
  action.reset();
  action.play();
  _activeOneShot = action;
  console.log('[VRM] Triggered action:', label, 'duration:', clip.duration?.toFixed(2), 's');
}

export function getAvailableMotionGroups(): string[] {
  if (!vrm?.expressionManager) return [];
  return getExpressionNames(vrm.expressionManager);
}
