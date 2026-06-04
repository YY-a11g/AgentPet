// Natural standing pose for VRM humanoid models.
//
// VRM models load in T-pose (arms horizontal). This module tests multiple
// rotation axes with diagnostics to find the correct axis for each skeleton,
// then applies a natural standing pose.
//
// After applying the natural pose, the skeleton's rest quaternions
// are updated so idle animation works from the relaxed baseline.

const THREE = require('three');
import { SkeletonState } from './skeleton';

/**
 * Apply the natural standing pose to a skeleton.
 *
 * Strategy:
 * 1. Arms: test each axis at ±1.2 rad (~69°) to find which brings the arm
 *    most downward. Once found, apply the full ~1.4 rad to bring arms from
 *    horizontal to near-vertical.
 * 2. Elbows: slight bend via Z-axis rotation.
 * 3. Spine: slight forward lean via X-axis.
 * 4. Head: slight downward tilt via X-axis.
 */
export function applyNaturalPose(skeleton: SkeletonState): void {
  const leftUpperArm  = skeleton.bones.get('leftUpperArm');
  const rightUpperArm = skeleton.bones.get('rightUpperArm');
  const leftLowerArm  = skeleton.bones.get('leftLowerArm');
  const rightLowerArm = skeleton.bones.get('rightLowerArm');
  const spine = skeleton.bones.get('spine');
  const head  = skeleton.bones.get('head');

  // ---- Diagnostic: dump bone info ----
  if (leftUpperArm) {
    const pos = new THREE.Vector3();
    leftUpperArm.node.getWorldPosition(pos);
    const dir = getArmWorldDir(leftUpperArm.node);
    console.log('[Pose] leftUpperArm world pos:', pos.toArray(), 'arm dir:', dir.toArray());
    console.log('[Pose] leftUpperArm restQuat:', leftUpperArm.restQuaternion.toArray());
    console.log('[Pose] leftUpperArm current quat:', leftUpperArm.node.quaternion.toArray());
  } else {
    console.warn('[Pose] leftUpperArm bone NOT FOUND in skeleton');
  }

  if (rightUpperArm) {
    const pos = new THREE.Vector3();
    rightUpperArm.node.getWorldPosition(pos);
    const dir = getArmWorldDir(rightUpperArm.node);
    console.log('[Pose] rightUpperArm world pos:', pos.toArray(), 'arm dir:', dir.toArray());
  } else {
    console.warn('[Pose] rightUpperArm bone NOT FOUND in skeleton');
  }

  // ---- Arms down ----
  // NOTICE: Different VRM skeletons use different local axes for the "arm
  // down" rotation. We test each axis at ±1.2 rad (sufficient to produce a
  // clear Y-direction change for detection) and pick the one that moves the
  // arm most downward. The actual applied angle targets bringing the arm
  // from horizontal to roughly 15° forward of vertical.
  //
  // After finding the dominant axis, we also search for a secondary axis
  // that brings the arm slightly forward (negative Z in world space),
  // matching a natural resting posture.

  if (leftUpperArm) {
    if (!tryArmDownAxes(leftUpperArm, 'leftUpperArm')) {
      // Last resort: apply a default Z rotation that works for most VRM models
      console.warn('[Pose] leftUpperArm axis detection failed — applying default Z −1.4 rad');
      applyLocalRot(leftUpperArm, 0, 0, -1.4);
      leftUpperArm.restQuaternion.copy(leftUpperArm.node.quaternion);
    }
  }

  if (rightUpperArm) {
    if (!tryArmDownAxes(rightUpperArm, 'rightUpperArm')) {
      console.warn('[Pose] rightUpperArm axis detection failed — applying default Z +1.4 rad');
      applyLocalRot(rightUpperArm, 0, 0, 1.4);
      rightUpperArm.restQuaternion.copy(rightUpperArm.node.quaternion);
    }
  }

  // ---- Elbow bend ----
  if (leftLowerArm) {
    applyLocalRot(leftLowerArm, 0, 0, -0.4);
    leftLowerArm.restQuaternion.copy(leftLowerArm.node.quaternion);
    console.log('[Pose] leftLowerArm bent Z −0.4');
  }
  if (rightLowerArm) {
    applyLocalRot(rightLowerArm, 0, 0, 0.4);
    rightLowerArm.restQuaternion.copy(rightLowerArm.node.quaternion);
    console.log('[Pose] rightLowerArm bent Z +0.4');
  }

  // ---- Spine slight forward lean ----
  if (spine) {
    applyLocalRot(spine, 0.10, 0, 0);
    spine.restQuaternion.copy(spine.node.quaternion);
    console.log('[Pose] spine leaned forward X +0.10');
  }

  // ---- Head slightly down ----
  if (head) {
    applyLocalRot(head, -0.12, 0, 0);
    head.restQuaternion.copy(head.node.quaternion);
    console.log('[Pose] head tilted down X −0.12');
  }

  console.log('[Pose] Natural standing pose complete');
}

// ---- Internal helpers ----

/**
 * Test each axis at ±DETECT_ANGLE to find which brings the arm most downward.
 * Then apply APPLY_ANGLE on the winning axis, plus a secondary forward-bring
 * search on the remaining axes.
 *
 * Returns true if any axis produced a visible downward change.
 */
function tryArmDownAxes(
  bone: { node: any; restQuaternion: any; name: string },
  label: string,
): boolean {
  const DETECT_ANGLE = 1.2;   // large enough to produce a clear Y signal
  const APPLY_ANGLE = 1.4;    // target arm angle (slightly forward of vertical)

  const armWorldDirBefore = getArmWorldDir(bone.node);

  const axes: { axis: 'x' | 'y' | 'z'; sign: number; label: string }[] = [
    { axis: 'z', sign: -1, label: 'Z−' },
    { axis: 'z', sign:  1, label: 'Z+' },
    { axis: 'x', sign: -1, label: 'X−' },
    { axis: 'x', sign:  1, label: 'X+' },
    { axis: 'y', sign: -1, label: 'Y−' },
    { axis: 'y', sign:  1, label: 'Y+' },
  ];

  let bestLabel = '';
  let bestY = armWorldDirBefore.y;
  let bestZ = armWorldDirBefore.z;  // also track Z for forward-bring preference

  for (const test of axes) {
    // Reset to rest
    bone.node.quaternion.copy(bone.restQuaternion);

    // Apply test rotation
    const euler = new THREE.Euler(
      test.axis === 'x' ? test.sign * DETECT_ANGLE : 0,
      test.axis === 'y' ? test.sign * DETECT_ANGLE : 0,
      test.axis === 'z' ? test.sign * DETECT_ANGLE : 0,
    );
    const quat = new THREE.Quaternion().setFromEuler(euler);
    bone.node.quaternion.premultiply(quat);
    bone.node.updateMatrixWorld(true);

    const newDir = getArmWorldDir(bone.node);
    console.log(`[Pose] ${label} ${test.label}${DETECT_ANGLE.toFixed(1)}: arm dir (${armWorldDirBefore.x.toFixed(3)}, ${armWorldDirBefore.y.toFixed(3)}, ${armWorldDirBefore.z.toFixed(3)}) → (${newDir.x.toFixed(3)}, ${newDir.y.toFixed(3)}, ${newDir.z.toFixed(3)})`);

    // Prefer the axis that makes Y most negative (arm most downward).
    // Tie-break on Z (more negative = arm more forward of body).
    if (newDir.y < bestY - 0.01 || (Math.abs(newDir.y - bestY) < 0.01 && newDir.z < bestZ)) {
      bestY = newDir.y;
      bestZ = newDir.z;
      bestLabel = test.label;
    }
  }

  // Reset to rest
  bone.node.quaternion.copy(bone.restQuaternion);

  if (!bestLabel) {
    return false;
  }

  // Apply the winning rotation at the target angle
  const parts = bestLabel.match(/^([XYZ])([+\-])$/);
  if (!parts) return false;

  const axis = parts[1].toLowerCase() as 'x' | 'y' | 'z';
  const sign = parts[2] === '-' ? -1 : 1;
  applyLocalRot(bone,
    axis === 'x' ? sign * APPLY_ANGLE : 0,
    axis === 'y' ? sign * APPLY_ANGLE : 0,
    axis === 'z' ? sign * APPLY_ANGLE : 0,
  );

  // Try a secondary forward-bring on the other axes
  trySecondaryForward(bone, label, axis);

  bone.restQuaternion.copy(bone.node.quaternion);
  console.log(`[Pose] ${label} applied ${bestLabel}${APPLY_ANGLE.toFixed(1)}: arm Y went from ${armWorldDirBefore.y.toFixed(3)} → ${bestY.toFixed(3)}`);
  return true;
}

/**
 * After applying the primary arm-down rotation, try a slight rotation on the
 * remaining axes to bring the arm slightly forward (natural resting posture).
 */
function trySecondaryForward(
  bone: { node: any; restQuaternion: any; name: string },
  label: string,
  primaryAxis: 'x' | 'y' | 'z',
): void {
  const dirBefore = getArmWorldDir(bone.node);

  const candidates: { axis: 'x' | 'y' | 'z'; sign: number }[] = [];
  for (const axis of ['x', 'y', 'z'] as const) {
    if (axis === primaryAxis) continue;
    candidates.push({ axis, sign: -0.3 });
    candidates.push({ axis, sign:  0.3 });
  }

  let bestZ = dirBefore.z;
  let bestCandidate: { axis: 'x' | 'y' | 'z'; sign: number } | null = null;

  const savedQuat = bone.node.quaternion.clone();

  for (const cand of candidates) {
    bone.node.quaternion.copy(savedQuat);
    const euler = new THREE.Euler(
      cand.axis === 'x' ? cand.sign : 0,
      cand.axis === 'y' ? cand.sign : 0,
      cand.axis === 'z' ? cand.sign : 0,
    );
    const quat = new THREE.Quaternion().setFromEuler(euler);
    bone.node.quaternion.premultiply(quat);
    bone.node.updateMatrixWorld(true);

    const dir = getArmWorldDir(bone.node);
    // Prefer arm more forward (more negative world Z) without raising Y too much
    if (dir.z < bestZ && dir.y < -0.3) {
      bestZ = dir.z;
      bestCandidate = cand;
    }
  }

  bone.node.quaternion.copy(savedQuat);

  if (bestCandidate) {
    const euler = new THREE.Euler(
      bestCandidate.axis === 'x' ? bestCandidate.sign : 0,
      bestCandidate.axis === 'y' ? bestCandidate.sign : 0,
      bestCandidate.axis === 'z' ? bestCandidate.sign : 0,
    );
    const quat = new THREE.Quaternion().setFromEuler(euler);
    bone.node.quaternion.premultiply(quat);
    console.log(`[Pose] ${label} secondary forward: ${bestCandidate.axis} ${bestCandidate.sign.toFixed(1)}`);
  }
}

function applyLocalRot(
  bone: { node: any; restQuaternion: any },
  rx: number, ry: number, rz: number,
): void {
  const euler = new THREE.Euler(rx, ry, rz, 'YXZ');
  const quat = new THREE.Quaternion().setFromEuler(euler);
  bone.node.quaternion.copy(bone.restQuaternion).premultiply(quat);
}

/**
 * Get the world-space direction of the bone's local +Y axis.
 * This represents the "arm direction" for upper arm bones.
 */
function getArmWorldDir(node: any): any {
  const pos = new THREE.Vector3();
  node.getWorldPosition(pos);
  const dir = new THREE.Vector3(0, 1, 0);
  node.localToWorld(dir);
  dir.sub(pos).normalize();
  return dir;
}
