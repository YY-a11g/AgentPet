// VRM Skeleton Standardizer
//
// After loading a VRM model, this module saves the rest pose of every
// humanoid bone and provides helpers to apply rotations relative to rest.
// This is essential because different VRM models have different bind poses.
//
// NOTICE: Uses getNormalizedBoneNode() (not getRawBoneNode()) because
// @pixiv/three-vrm autoUpdateHumanBones copies pose FROM normalized bones
// TO raw bones during vrm.update().  Writing to raw bones would be
// overwritten each frame, leaving the model stuck in T-pose.

const THREE = require('three');
const { VRMHumanBoneName } = require('@pixiv/three-vrm');

export interface BoneRef {
  /** The normalized THREE.Bone or Object3D node */
  node: any;
  /** Bone name from VRMHumanBoneName */
  name: string;
  /** Saved rest quaternion (local, relative to parent) */
  restQuaternion: any; // THREE.Quaternion
  /** Parent bone name, if any */
  parentName: string | null;
}

export interface SkeletonState {
  /** Map of bone name → BoneRef */
  bones: Map<string, BoneRef>;
  /** List of bone names found in this model */
  boneNames: string[];
}

/**
 * Initialize skeleton state from a loaded VRM.
 * Iterates all humanoid bones, saves their rest quaternions,
 * and zeroes out the transform to establish a clean baseline.
 */
export function createSkeletonState(vrm: any): SkeletonState {
  const bones = new Map<string, BoneRef>();
  const humanoid = vrm.humanoid;

  if (!humanoid) {
    console.warn('[Skeleton] VRM has no humanoid — bone animation unavailable');
    return { bones, boneNames: [] };
  }

  const boneNameValues: string[] = Object.values(VRMHumanBoneName);

  for (const boneName of boneNameValues) {
    const node = humanoid.getNormalizedBoneNode(boneName);
    if (!node) continue;

    // Save rest pose before any animation touches it
    const restQuat = node.quaternion.clone();

    // Determine parent bone
    let parentName: string | null = null;
    if (node.parent && node.parent.isBone) {
      for (const [, val] of Object.entries(VRMHumanBoneName)) {
        if (val === boneName) continue;
        const parentNode = humanoid.getNormalizedBoneNode(val as string);
        if (parentNode === node.parent) {
          parentName = val as string;
          break;
        }
      }
    }

    bones.set(boneName, {
      node,
      name: boneName,
      restQuaternion: restQuat,
      parentName,
    });
  }

  const boneNames = Array.from(bones.keys());
  console.log(
    '[Skeleton] Standardized',
    boneNames.length,
    'normalized bones:',
    boneNames.filter((n) => !n.includes('Thumb') && !n.includes('Index') && !n.includes('Middle') && !n.includes('Ring') && !n.includes('Little')).join(', '),
  );

  return { bones, boneNames };
}

/**
 * Set a bone's local rotation relative to its saved rest pose.
 * The result is: restQuaternion * rotation
 *
 * @param quatOut — reused THREE.Quaternion to avoid GC
 */
export function applyBoneRotation(
  bone: BoneRef,
  rx: number,
  ry: number,
  rz: number,
  quatOut?: any,
): void {
  const q = quatOut || new THREE.Quaternion();
  q.setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  // Apply rotation on top of rest pose
  bone.node.quaternion.copy(bone.restQuaternion).premultiply(q);
}

/**
 * Reset a bone to its saved rest pose.
 */
export function resetBone(bone: BoneRef): void {
  bone.node.quaternion.copy(bone.restQuaternion);
}

/**
 * Reset all bones to rest pose.
 */
export function resetAllBones(skeleton: SkeletonState): void {
  for (const bone of skeleton.bones.values()) {
    resetBone(bone);
  }
}
