// VRM animation helpers — blink, idle eye saccades, VRMAnimation loading.
// NOTICE: Ported from @proj-airi/stage-ui-three composables/vrm/animation.ts.
// Stripped of Vue reactivity — uses plain mutable state instead.

const THREE = require('three');
import { randomSaccadeInterval } from './eye-motions';
import { useVRMLoader } from './loader';

// ---- Blink ----

export interface BlinkState {
  isBlinking: boolean;
  blinkProgress: number;
  timeSinceLastBlink: number;
  nextBlinkTime: number;
}

const BLINK_DURATION = 0.2;
const MIN_BLINK_INTERVAL = 1;
const MAX_BLINK_INTERVAL = 6;

export function createBlinkState(): BlinkState {
  return {
    isBlinking: false,
    blinkProgress: 0,
    timeSinceLastBlink: 0,
    nextBlinkTime: Math.random() * (MAX_BLINK_INTERVAL - MIN_BLINK_INTERVAL) + MIN_BLINK_INTERVAL,
  };
}

export function updateBlink(vrm: any, state: BlinkState, delta: number): void {
  if (!vrm?.expressionManager) return;

  state.timeSinceLastBlink += delta;

  // Check if it's time for next blink
  if (!state.isBlinking && state.timeSinceLastBlink >= state.nextBlinkTime) {
    state.isBlinking = true;
    state.blinkProgress = 0;
  }

  // Handle blinking animation
  if (state.isBlinking) {
    state.blinkProgress += delta / BLINK_DURATION;

    // Sine curve for smooth open-close
    const blinkValue = Math.sin(Math.PI * state.blinkProgress);

    vrm.expressionManager.setValue('blink', blinkValue);

    // Reset when animation is complete
    if (state.blinkProgress >= 1) {
      state.isBlinking = false;
      state.timeSinceLastBlink = 0;
      vrm.expressionManager.setValue('blink', 0);
      state.nextBlinkTime =
        Math.random() * (MAX_BLINK_INTERVAL - MIN_BLINK_INTERVAL) + MIN_BLINK_INTERVAL;
    }
  }
}

// ---- Idle Eye Saccades ----

export interface SaccadeState {
  nextSaccadeAfter: number;
  fixationTarget: any; // THREE.Vector3
  timeSinceLastSaccade: number;
  /** When true, skips random saccade generation — external caller owns the target. */
  locked: boolean;
  /** Timestamp (performance.now) of last external focus update. */
  lastFocusTime: number;
}

export function createSaccadeState(): SaccadeState {
  return {
    nextSaccadeAfter: -1,
    fixationTarget: new THREE.Vector3(),
    timeSinceLastSaccade: 0,
    locked: false,
    lastFocusTime: 0,
  };
}

function updateFixationTarget(state: SaccadeState, lookAtTarget: any): void {
  state.fixationTarget.set(
    lookAtTarget.x + randFloat(-0.25, 0.25),
    lookAtTarget.y + randFloat(-0.25, 0.25),
    lookAtTarget.z,
  );
}

/**
 * Snap the fixation target to an exact world-space position.
 *
 * Use when an external focus source (mouse, camera) should override idle
 * saccades. The saccade system will be locked until the external source
 * stops sending updates (see FOCUS_TIMEOUT_MS).
 */
export function instantUpdateSaccades(
  vrm: any,
  state: SaccadeState,
  target: { x: number; y: number; z: number },
): void {
  state.fixationTarget.set(target.x, target.y, target.z);
  state.locked = true;
  state.lastFocusTime = performance.now();

  if (!vrm?.lookAt) return;
  if (!vrm.lookAt.target) {
    vrm.lookAt.target = new THREE.Object3D();
  }
  vrm.lookAt.target.position.lerp(state.fixationTarget, 1);
  vrm.lookAt.update(0.016);
}

/** Window during which external focus (mouse) suppresses idle saccades. */
const FOCUS_TIMEOUT_MS = 1200;

/**
 * Update idle eye saccades.
 *
 * When `locked` is true (mouse/camera is driving the focus), saccade
 * generation is suppressed. After FOCUS_TIMEOUT_MS of no external updates,
 * idle saccades resume automatically.
 *
 * Call every frame *before* `vrm.lookAt.update(delta)`.
 */
export function updateSaccades(
  vrm: any,
  state: SaccadeState,
  lookAtTarget: any, // { x: number, y: number, z: number }
  delta: number,
): void {
  if (!vrm?.lookAt) return;

  // Auto-unlock after focus timeout
  if (state.locked && performance.now() - state.lastFocusTime > FOCUS_TIMEOUT_MS) {
    state.locked = false;
    state.timeSinceLastSaccade = 0;
    state.nextSaccadeAfter = -1; // trigger immediate new target
  }

  // When externally locked, just apply current fixation target
  if (state.locked) {
    if (!vrm.lookAt.target) {
      vrm.lookAt.target = new THREE.Object3D();
    }
    vrm.lookAt.target.position.lerp(state.fixationTarget, 0.3);
    state.timeSinceLastSaccade += delta;
    return;
  }

  if (state.timeSinceLastSaccade >= state.nextSaccadeAfter) {
    updateFixationTarget(state, lookAtTarget);
    state.timeSinceLastSaccade = 0;
    state.nextSaccadeAfter = randomSaccadeInterval() / 1000;
  } else if (!state.fixationTarget) {
    updateFixationTarget(state, lookAtTarget);
  }

  // Ensure lookAt has a target object
  if (!vrm.lookAt.target) {
    vrm.lookAt.target = new THREE.Object3D();
  }

  vrm.lookAt.target.position.lerp(state.fixationTarget, 1);

  state.timeSinceLastSaccade += delta;
}

function randFloat(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// ---- VRMAnimation loading (.vrma files) ----
// Ported from @proj-airi/stage-ui-three composables/vrm/animation.ts

export async function loadVRMAnimation(url: string): Promise<any> {
  const loader = useVRMLoader();
  const gltf = await loader.loadAsync(url);
  const userData = gltf.userData as Record<string, any>;
  if (!userData.vrmAnimations || userData.vrmAnimations.length === 0) {
    console.warn('[VRM] No VRM animations found in .vrma file');
    return undefined;
  }
  return userData.vrmAnimations[0];
}

export async function clipFromVRMAnimation(vrm: any, animation: any): Promise<any | undefined> {
  if (!vrm) { console.warn('[VRM] No VRM for clip creation'); return undefined; }
  if (!animation) return undefined;
  try {
    const { createVRMAnimationClip } = require('@pixiv/three-vrm-animation');
    return createVRMAnimationClip(animation, vrm);
  } catch (e: any) {
    console.warn('[VRM] createVRMAnimationClip failed:', e.message);
    return undefined;
  }
}

/**
 * Adjust the animation clip's root position track so the model stays in place.
 *
 * Without this, .vrma animations that animate the hips bone in world space would
 * cause the model to drift. We compute the offset between the model's current
 * hips position and the animation's first-frame hips position, then subtract
 * that delta from all position tracks.
 */
export function reAnchorRootPositionTrack(clip: any, vrm: any): void {
  const hipNode = vrm.humanoid?.getNormalizedBoneNode('hips');
  if (!hipNode) {
    console.warn('[VRM] No hips node found for re-anchoring');
    return;
  }
  hipNode.updateMatrixWorld(true);
  const defaultHipPos = new THREE.Vector3();
  hipNode.getWorldPosition(defaultHipPos);

  const VectorKeyframeTrack = THREE.VectorKeyframeTrack;
  const hipsTrack = clip.tracks.find((track: any) =>
    track instanceof VectorKeyframeTrack
    && track.name === `${hipNode.name}.position`,
  );
  if (!hipsTrack) {
    console.warn('[VRM] No Hips.position track found in animation');
    return;
  }

  const animeHipPos = new THREE.Vector3(
    hipsTrack.values[0],
    hipsTrack.values[1],
    hipsTrack.values[2],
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
