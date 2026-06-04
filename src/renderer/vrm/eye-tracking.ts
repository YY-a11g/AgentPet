// VRM Eye Tracking — raycaster-based world-space gaze target computation.
//
// NOTICE: Ported from @proj-airi/stage-ui-three composables/eye-tracking.ts.
// De-Vue-ified: ref()/computed()/toValue()/MaybeRefOrGetter → plain values.
//
// Key improvement over the previous NDC math in updateMouseTracking():
//   - Uses Three.js Raycaster for proper perspective projection
//   - Supports multiple tracking modes (mouse, camera, none)
//   - Correctly accounts for camera near-plane distance

const THREE = require('three');

// ---- Types ----

export type TrackingMode = 'mouse' | 'camera' | 'none';

export interface EyeFocusSource {
  x: number;
  y: number;
}

export interface EyeTrackingContext {
  raycaster: any; // THREE.Raycaster
  camera: any;    // THREE.PerspectiveCamera
  /** Default lookAt target when no active tracking source. */
  defaultLookAt: any; // THREE.Vector3
}

export interface EyeTrackingState {
  mode: TrackingMode;
  source: EyeFocusSource | null;
}

// ---- Public API ----

export function createEyeTrackingState(): EyeTrackingState {
  return { mode: 'none', source: null };
}

/**
 * Compute the VRM world-space eye focus target from the current tracking state.
 *
 * Use when:
 * - A VRM model needs a look-at target derived from cursor or camera position.
 * - The scene owns the screen bounds used to normalize pointer coordinates.
 *
 * Expects:
 * - Source coordinates are relative to the browser viewport or Electron window
 *   that contains the scene.
 * - Screen bounds are in the same client coordinate space as the source.
 *
 * Returns:
 * - A Three.js Vector3 suitable for VRM eye focus (lookAt.target.position).
 */
export function computeVRMFocusTarget(
  ctx: EyeTrackingContext,
  state: EyeTrackingState,
  screenBounds: { top: number; left: number; height: number; width: number },
  cameraPosition: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  // Camera mode: look at the camera itself
  if (state.mode === 'camera') {
    return { x: cameraPosition.x, y: cameraPosition.y, z: cameraPosition.z };
  }

  // No tracking source or mode is 'none': fall back to default
  if (state.mode === 'none' || !state.source) {
    return {
      x: ctx.defaultLookAt.x,
      y: ctx.defaultLookAt.y,
      z: ctx.defaultLookAt.z,
    };
  }

  // Mouse mode: cast screen coords to world space
  if (state.mode === 'mouse') {
    const ndcX = ((state.source.x - screenBounds.left) / screenBounds.width) * 2 - 1;
    const ndcY = -((state.source.y - screenBounds.top) / screenBounds.height) * 2 + 1;

    const casted = castScreenToCam(ctx, ndcX, ndcY);
    return { x: casted.x, y: casted.y, z: casted.z };
  }

  // Fallback
  return {
    x: ctx.defaultLookAt.x,
    y: ctx.defaultLookAt.y,
    z: ctx.defaultLookAt.z,
  };
}

/**
 * Cast normalized device coordinates through the camera's near plane
 * to a world-space point at a fixed distance from the camera.
 *
 * The target distance is 8 units forward from the near plane along
 * the camera's view direction, which places it in the comfortable
 * focal range for a VRM model positioned ~1.5m away.
 *
 * @returns World-space THREE.Vector3
 */
function castScreenToCam(ctx: EyeTrackingContext, ndcX: number, ndcY: number): any {
  const point = new THREE.Vector2(ndcX, ndcY);
  ctx.raycaster.setFromCamera(point, ctx.camera);

  const nearPlaneDistance = ctx.camera.near;
  const direction = ctx.raycaster.ray.direction.clone().normalize().multiplyScalar(8);

  const pointOnNearPlane = ctx.raycaster.ray.origin.clone()
    .add(direction.clone().multiplyScalar(nearPlaneDistance));

  return pointOnNearPlane;
}

/**
 * Create an EyeTrackingContext from an existing Three.js scene setup.
 *
 * @param camera - The PerspectiveCamera used for rendering
 * @param defaultLookAt - Fallback lookAt target when no tracking source is active
 */
export function createEyeTrackingContext(
  camera: any,
  defaultLookAt?: { x: number; y: number; z: number },
): EyeTrackingContext {
  return {
    raycaster: new THREE.Raycaster(),
    camera,
    defaultLookAt: defaultLookAt
      ? new THREE.Vector3(defaultLookAt.x, defaultLookAt.y, defaultLookAt.z)
      : new THREE.Vector3(0, 0.85, 1.5),
  };
}

/**
 * Update the default lookAt target (e.g., when camera position changes).
 */
export function updateDefaultLookAt(
  ctx: EyeTrackingContext,
  target: { x: number; y: number; z: number },
): void {
  ctx.defaultLookAt.set(target.x, target.y, target.z);
}

/**
 * Get a smoothed intermediate between current focus and target focus.
 *
 * Use when you want the eyes to smoothly track rather than snap.
 * The lerp factor controls how quickly the eyes follow (0 = no movement, 1 = instant).
 *
 * @param current - Current focus position (will be mutated in place)
 * @param target - Desired focus position
 * @param lerpFactor - 0–1 interpolation factor (higher = faster tracking)
 */
export function lerpFocusTarget(
  current: any, // THREE.Vector3 (mutated in place)
  target: { x: number; y: number; z: number },
  lerpFactor: number,
): void {
  current.x += (target.x - current.x) * lerpFactor;
  current.y += (target.y - current.y) * lerpFactor;
  current.z += (target.z - current.z) * lerpFactor;
}
