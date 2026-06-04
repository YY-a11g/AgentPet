// Procedural reaction animations for VRM humanoid bones.
//
// Temporary bone animations triggered by events (tap, success, error, etc.).
// Composes additively on top of the idle animation system.
//
// Each reaction is a keyframed bone rotation that plays once and self-removes.

const THREE = require('three');
import { SkeletonState } from './skeleton';

export interface ReactionDef {
  /** Bone names to animate */
  bones: string[];
  /** Rotation axis */
  axis: 'x' | 'y' | 'z';
  /** Peak angle in radians */
  amplitude: number;
  /** Duration in seconds */
  duration: number;
  /** Number of oscillation cycles (0 = one-way, 1 = there-and-back, 2 = double bounce) */
  cycles: number;
  /** Easing: 'easeOut' | 'easeInOut' | 'linear' */
  easing: 'easeOut' | 'easeInOut' | 'linear';
}

interface ActiveReaction {
  def: ReactionDef;
  elapsed: number;
}

export interface ReactionState {
  active: ActiveReaction[];
}

// ---- Reaction definitions per event type ----

const REACTION_MAP: Record<string, ReactionDef[]> = {
  tap: [
    { bones: ['head'], axis: 'x', amplitude: -0.15, duration: 0.4, cycles: 1, easing: 'easeInOut' },
    { bones: ['leftUpperArm'], axis: 'x', amplitude: 0.2, duration: 0.35, cycles: 1, easing: 'easeOut' },
    { bones: ['rightUpperArm'], axis: 'x', amplitude: 0.2, duration: 0.35, cycles: 1, easing: 'easeOut' },
  ],
  tapbody: [
    { bones: ['head'], axis: 'x', amplitude: -0.2, duration: 0.5, cycles: 1, easing: 'easeInOut' },
    { bones: ['spine'], axis: 'x', amplitude: 0.08, duration: 0.5, cycles: 1, easing: 'easeInOut' },
  ],
  flick: [
    { bones: ['head'], axis: 'z', amplitude: 0.25, duration: 0.3, cycles: 1, easing: 'easeOut' },
  ],
  success: [
    { bones: ['leftUpperArm'], axis: 'x', amplitude: 0.6, duration: 0.5, cycles: 1, easing: 'easeInOut' },
    { bones: ['rightUpperArm'], axis: 'x', amplitude: 0.6, duration: 0.5, cycles: 1, easing: 'easeInOut' },
    { bones: ['head'], axis: 'x', amplitude: -0.2, duration: 0.5, cycles: 1, easing: 'easeInOut' },
  ],
  error: [
    { bones: ['head'], axis: 'z', amplitude: 0.3, duration: 0.6, cycles: 2, easing: 'easeInOut' },
  ],
  surprised: [
    { bones: ['head'], axis: 'x', amplitude: -0.2, duration: 0.3, cycles: 1, easing: 'easeOut' },
    { bones: ['spine'], axis: 'x', amplitude: -0.06, duration: 0.3, cycles: 1, easing: 'easeOut' },
  ],
};

export function createReactionState(): ReactionState {
  return { active: [] };
}

/**
 * Trigger reactions for a given event.
 * Resolves the event to a reaction group (same logic as expression mapping).
 */
export function triggerReaction(state: ReactionState, event: string): void {
  const colonIdx = event.indexOf(':');
  const group = colonIdx >= 0 ? event.substring(0, colonIdx).toLowerCase() : event.toLowerCase();
  const defs = REACTION_MAP[group];
  if (!defs) return;

  for (const def of defs) {
    state.active.push({ def: { ...def }, elapsed: 0 });
  }
}

function applyEasing(t: number, easing: ReactionDef['easing']): number {
  switch (easing) {
    case 'easeOut':
      return 1 - (1 - t) ** 3;
    case 'easeInOut':
      return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    case 'linear':
      return t;
  }
}

/**
 * Call every frame BEFORE vrm.update(). Applies reaction bone rotations additively
 * on top of idle animation.
 */
export function updateReactions(
  skeleton: SkeletonState,
  state: ReactionState,
  delta: number,
): void {
  if (state.active.length === 0) return;

  const tempQuat = new THREE.Quaternion();
  const tempEuler = new THREE.Euler();

  // Group reactions by bone to accumulate multi-axis rotations
  const accum = new Map<string, { x: number; y: number; z: number }>();

  const remaining: ActiveReaction[] = [];

  for (const reaction of state.active) {
    reaction.elapsed += delta;
    const progress = Math.min(reaction.elapsed / reaction.def.duration, 1.0);

    if (progress >= 1.0) continue; // done

    remaining.push(reaction);

    const easedT = applyEasing(progress, reaction.def.easing);
    // Sinusoidal motion for the requested number of cycles
    const angle = Math.sin(easedT * Math.PI * (reaction.def.cycles * 2 - 1 + 1))
      * reaction.def.amplitude
      * (1 - easedT); // decay envelope

    for (const boneName of reaction.def.bones) {
      let e = accum.get(boneName);
      if (!e) { e = { x: 0, y: 0, z: 0 }; accum.set(boneName, e); }
      if (reaction.def.axis === 'x') e.x += angle;
      if (reaction.def.axis === 'y') e.y += angle;
      if (reaction.def.axis === 'z') e.z += angle;
    }
  }

  state.active = remaining;

  // Apply accumulated reaction rotations on top of the CURRENT bone pose.
  //
  // We premultiply on the current quaternion (which already contains idle
  // animation) rather than resetting to restQuat. The decay envelope
  // (1 - easedT) drives the angle toward zero, and once the reaction is
  // removed, the next idle update will restore the clean idle pose.
  for (const [boneName, e] of accum) {
    const bone = skeleton.bones.get(boneName);
    if (!bone) continue;

    tempEuler.set(e.x, e.y, e.z);
    tempQuat.setFromEuler(tempEuler);
    bone.node.quaternion.premultiply(tempQuat);
  }
}
