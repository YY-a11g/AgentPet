// Core VRM loading — parses .vrm files, sets up scene, computes bounding box.
// NOTICE: Ported from @proj-airi/stage-ui-three composables/vrm/core.ts.
// Adapted to CJS and stripped of Vue/TresJS dependencies.

const THREE = require('three');
import { useVRMLoader } from './loader';

// ---- Public API ----

export interface LoadVrmResult {
  vrm: any;
  vrmGroup: any;
  modelCenter: any;
  modelSize: any;
  initialCameraOffset: any;
}

export async function loadVrm(
  model: string,
  options?: {
    scene?: any;
    lookAt?: boolean;
    onProgress?: (progress: ProgressEvent) => void;
  },
): Promise<LoadVrmResult | undefined> {
  const vrmLoader = useVRMLoader();
  const gltf = await vrmLoader.loadAsync(model, (progress: ProgressEvent) => options?.onProgress?.(progress));

  const userData = gltf.userData as Record<string, any>;
  if (!userData.vrm) {
    console.error('[VRM] No VRM extension found in GLTF userData');
    return;
  }

  const vrm = userData.vrm;
  return setupVrmInstance(vrm, options?.scene);
}

export async function loadVrmFromBuffer(
  buffer: ArrayBuffer,
  options?: {
    scene?: any;
    lookAt?: boolean;
  },
): Promise<LoadVrmResult | undefined> {
  const vrmLoader = useVRMLoader();
  console.log('[VRM] parseAsync starting, buffer size:', buffer.byteLength);
  const gltf = await vrmLoader.parseAsync(buffer, '');
  console.log('[VRM] parseAsync done, userData keys:', Object.keys(gltf.userData || {}).join(', '));

  const userData = gltf.userData as Record<string, any>;
  if (!userData.vrm) {
    console.error('[VRM] No VRM extension found in GLTF userData');
    return;
  }

  const vrm = userData.vrm;
  console.log('[VRM] VRM instance obtained, entering setupVrmInstance...');
  return setupVrmInstance(vrm, options?.scene);
}

function setupVrmInstance(vrm: any, scene?: any): LoadVrmResult {
  const step = (name: string) => console.log('[VRM]   step:', name);

  // NOTICE: VRMUtils.removeUnnecessaryVertices and combineSkeletons match
  // airi-main @proj-airi/stage-ui-three composables/vrm/core.ts lines 36-37.
  // These greatly improve rendering performance.
  step('vrmUtils');
  try {
    const { VRMUtils } = require('@pixiv/three-vrm');
    VRMUtils.removeUnnecessaryVertices(vrm.scene);
    VRMUtils.combineSkeletons(vrm.scene);
  } catch (err: any) {
    console.warn('[VRM] VRMUtils optimization failed (non-fatal):', err.message);
  }

  step('frustumCulled');
  vrm.scene.traverse((object: any) => {
    object.frustumCulled = false;
  });

  step('groupWrap');
  const vrmGroup = new THREE.Group();
  vrmGroup.add(vrm.scene);

  if (scene) {
    step('addToScene');
    scene.add(vrmGroup);
  }

  step('lookAtAlign');
  const targetDirection = new THREE.Vector3(0, 0, -1);
  const lookAt = vrm.lookAt;
  const quaternion = new THREE.Quaternion();
  if (lookAt) {
    const ff = lookAt.faceFront;
    console.log('[VRM]   faceFront raw:', JSON.stringify(ff));
    const facingDir = new THREE.Vector3(ff?.x ?? 0, ff?.y ?? 0, ff?.z ?? 1);
    quaternion.setFromUnitVectors(
      facingDir.normalize(),
      targetDirection.normalize(),
    );
    vrmGroup.quaternion.premultiply(quaternion);
    vrmGroup.updateMatrixWorld(true);
  } else {
    console.warn('[VRM]   no lookAt on this model');
  }

  step('springBoneReset');
  if (vrm.springBoneManager) {
    vrm.springBoneManager.reset();
  }
  vrmGroup.updateMatrixWorld(true);

  step('boundingBox');
  const box = computeBoundingBox(vrm.scene);
  const modelSize = new THREE.Vector3();
  const modelCenter = new THREE.Vector3();
  box.getSize(modelSize);
  box.getCenter(modelCenter);
  modelCenter.y += modelSize.y / 5;

  step('cameraOffset');
  const fov = 40;
  const radians = (fov / 2 * Math.PI) / 180;
  const initialCameraOffset = new THREE.Vector3(
    modelSize.x / 16,
    modelSize.y / 8,
    -(modelSize.y / 3) / Math.tan(radians),
  );

  console.log('[VRM] setupVrmInstance complete');
  return {
    vrm,
    vrmGroup,
    modelCenter,
    modelSize,
    initialCameraOffset,
  };
}

function computeBoundingBox(root: any): any {
  const box = new THREE.Box3();
  const childBox = new THREE.Box3();

  root.updateMatrixWorld(true);

  root.traverse((obj: any) => {
    if (!obj.visible) return;
    const mesh = obj as any;
    if (!mesh.isMesh) return;
    if (!mesh.geometry) return;

    if (mesh.name.startsWith('VRMC_springBone_collider')) return;

    const geometry = mesh.geometry;
    if (!geometry.boundingBox) {
      geometry.computeBoundingBox();
    }

    childBox.copy(geometry.boundingBox!);
    childBox.applyMatrix4(mesh.matrixWorld);

    box.union(childBox);
  });

  return box;
}
