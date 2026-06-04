// Procedural idle animation system for VRM humanoid bones.
//
// Layers multiple sinusoidal oscillators at different frequencies,
// amplitudes, and phases to create natural-looking idle motion.
// No keyframes — pure math, tuned for a "breathing, alive" feel.
//
// Layers:
//   1. Breathing    — spine/chest forward-backward rotation
//   2. Posture sway — slow side-to-side spine oscillation
//   3. Arm pendulum — subtle upper-arm swinging
//   4. Head motion  — gentle neck/head tilting and turning
//   5. Micro-jitter — tiny high-frequency perturbations

const THREE = require('three');
import { SkeletonState } from './skeleton';

// ---- Configuration per animation layer ----

interface Oscillator {
  /** Which bones to animate */
  bones: string[];
  /** Rotation axis: 'x'=pitch, 'y'=yaw, 'z'=roll */
  axis: 'x' | 'y' | 'z';
  /** Base frequency in Hz */
  frequency: number;
  /** Amplitude in radians */
  amplitude: number;
  /** Phase offset (0..1 fraction of cycle) */
  phase: number;
  /** Secondary frequency multiplier for organic feel (0 = none) */
  harmonic?: number;
  /** Harmonic amplitude relative to base (0..1) */
  harmonicWeight?: number;
}

// ---- State-dependent intensity multipliers ----

interface AnimationParams {
  /** Global intensity multiplier (0 = frozen, 1 = normal) */
  intensity: number;
  /** Breathing depth multiplier */
  breathDepth: number;
  /** Sway amount multiplier */
  swayAmount: number;
  /** Arm swing multiplier */
  armSwing: number;
  /** Head movement multiplier */
  headMotion: number;
  /** Micro-jitter amount */
  jitter: number;
}

const STATE_PARAMS: Record<string, AnimationParams> = {
  idle:        { intensity: 1.0, breathDepth: 1.0, swayAmount: 1.0, armSwing: 1.0, headMotion: 1.0, jitter: 1.0 },
  listening:   { intensity: 0.4, breathDepth: 0.6, swayAmount: 0.3, armSwing: 0.2, headMotion: 0.5, jitter: 0.3 },
  thinking:    { intensity: 0.6, breathDepth: 0.8, swayAmount: 0.5, armSwing: 0.4, headMotion: 1.2, jitter: 0.5 },
  planning:    { intensity: 0.7, breathDepth: 0.8, swayAmount: 0.5, armSwing: 0.4, headMotion: 1.0, jitter: 0.6 },
  executing:   { intensity: 0.5, breathDepth: 0.7, swayAmount: 0.4, armSwing: 0.3, headMotion: 0.4, jitter: 0.4 },
  working:     { intensity: 0.5, breathDepth: 0.7, swayAmount: 0.4, armSwing: 0.3, headMotion: 0.4, jitter: 0.4 },
  speaking:    { intensity: 0.8, breathDepth: 1.4, swayAmount: 1.2, armSwing: 1.3, headMotion: 1.3, jitter: 0.8 },
  talking:     { intensity: 0.8, breathDepth: 1.4, swayAmount: 1.2, armSwing: 1.3, headMotion: 1.3, jitter: 0.8 },
  success:     { intensity: 1.0, breathDepth: 1.0, swayAmount: 1.0, armSwing: 1.0, headMotion: 1.0, jitter: 1.0 },
  error:       { intensity: 0.3, breathDepth: 0.4, swayAmount: 0.2, armSwing: 0.1, headMotion: 0.3, jitter: 0.2 },
  interrupted: { intensity: 0.5, breathDepth: 0.6, swayAmount: 0.4, armSwing: 0.3, headMotion: 0.8, jitter: 0.5 },
};

// ---- Oscillator definitions (idle baseline) ----

const OSCILLATORS: Oscillator[] = [
  // Layer 1: Breathing — spine pitches forward/backward
  { bones: ['spine', 'chest'],             axis: 'x', frequency: 0.35, amplitude: 0.04, phase: 0.00, harmonic: 0.70, harmonicWeight: 0.35 },
  { bones: ['upperChest'],                  axis: 'x', frequency: 0.35, amplitude: 0.03, phase: 0.05, harmonic: 0.70, harmonicWeight: 0.30 },

  // Layer 2: Posture sway — slow lateral spine roll
  { bones: ['spine', 'chest', 'upperChest'], axis: 'z', frequency: 0.12, amplitude: 0.025, phase: 0.33 },
  { bones: ['hips'],                         axis: 'z', frequency: 0.12, amplitude: 0.015, phase: 0.33 },

  // Layer 3: Arm pendulum — subtle upper-arm swing
  { bones: ['leftUpperArm'],  axis: 'x', frequency: 0.45, amplitude: 0.05, phase: 0.00 },
  { bones: ['rightUpperArm'], axis: 'x', frequency: 0.45, amplitude: 0.05, phase: 0.50 },
  { bones: ['leftLowerArm'],  axis: 'x', frequency: 0.45, amplitude: 0.03, phase: 0.05 },
  { bones: ['rightLowerArm'], axis: 'x', frequency: 0.45, amplitude: 0.03, phase: 0.55 },

  // Layer 4: Head motion — gentle neck/head tilt
  { bones: ['neck'], axis: 'x', frequency: 0.18, amplitude: 0.04, phase: 0.50, harmonic: 0.55, harmonicWeight: 0.5 },
  { bones: ['neck'], axis: 'z', frequency: 0.22, amplitude: 0.05, phase: 0.75 },
  { bones: ['head'], axis: 'x', frequency: 0.18, amplitude: 0.04, phase: 0.55, harmonic: 0.55, harmonicWeight: 0.5 },
  { bones: ['head'], axis: 'y', frequency: 0.15, amplitude: 0.05, phase: 0.20 },
];

// ---- Easing helpers ----

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ---- Idle animator state ----

export interface IdleAnimator {
  /** Current animation params (target) */
  targetParams: AnimationParams;
  /** Current animation params (actual, smoothed) */
  currentParams: AnimationParams;
  elapsed: number;
  skeleton: SkeletonState;
  /** Per-oscillator phase randomization for organic feel */
  phaseJitter: Float64Array;
}

export function createIdleAnimator(skeleton: SkeletonState): IdleAnimator {
  const defaultParams: AnimationParams = {
    intensity: 1.0,
    breathDepth: 1.0,
    swayAmount: 1.0,
    armSwing: 1.0,
    headMotion: 1.0,
    jitter: 1.0,
  };

  return {
    targetParams: { ...defaultParams },
    currentParams: { ...defaultParams },
    elapsed: 0,
    skeleton,
    phaseJitter: new Float64Array(OSCILLATORS.length),
  };
}

/**
 * Transition to a new state's animation parameters.
 * Smoothly blends over time (handled in updateIdleAnimation).
 */
export function setIdleState(animator: IdleAnimator, state: string): void {
  const colonIdx = state.indexOf(':');
  const group = colonIdx >= 0 ? state.substring(0, colonIdx).toLowerCase() : state.toLowerCase();
  const params = STATE_PARAMS[group] || STATE_PARAMS['idle'];
  animator.targetParams = { ...params };
}

/**
 * Main update — call once per frame before vrm.update().
 * Computes all oscillator values and applies bone rotations.
 * Accumulates rotations per bone so multiple oscillator layers
 * (e.g. breathing on X + sway on Z for spine) compose correctly.
 */
export function updateIdleAnimation(animator: IdleAnimator, delta: number): void {
  const { skeleton, currentParams, targetParams } = animator;

  // Smoothly blend current params toward target
  const blendSpeed = 2.0; // per-second blend rate
  const t = Math.min(blendSpeed * delta, 1.0);
  currentParams.intensity = lerp(currentParams.intensity, targetParams.intensity, t);
  currentParams.breathDepth = lerp(currentParams.breathDepth, targetParams.breathDepth, t);
  currentParams.swayAmount = lerp(currentParams.swayAmount, targetParams.swayAmount, t);
  currentParams.armSwing = lerp(currentParams.armSwing, targetParams.armSwing, t);
  currentParams.headMotion = lerp(currentParams.headMotion, targetParams.headMotion, t);
  currentParams.jitter = lerp(currentParams.jitter, targetParams.jitter, t);

  if (currentParams.intensity < 0.001) return;

  animator.elapsed += delta;
  const tSec = animator.elapsed;

  // Accumulate per-bone Euler rotations so multi-axis oscillators compose
  const accum = new Map<string, { x: number; y: number; z: number }>();

  for (let i = 0; i < OSCILLATORS.length; i++) {
    const osc = OSCILLATORS[i];

    // Determine layer-specific intensity multiplier
    let layerMult: number;
    switch (osc.bones[0]) {
      case 'spine': case 'chest': case 'upperChest':
        layerMult = osc.axis === 'x' ? currentParams.breathDepth : currentParams.swayAmount;
        break;
      case 'hips':
        layerMult = currentParams.swayAmount;
        break;
      case 'leftUpperArm': case 'rightUpperArm':
      case 'leftLowerArm': case 'rightLowerArm':
        layerMult = currentParams.armSwing;
        break;
      case 'neck': case 'head':
        layerMult = currentParams.headMotion;
        break;
      default:
        layerMult = 1.0;
    }

    const amp = osc.amplitude * layerMult * currentParams.intensity;

    // Primary frequency
    let angle = Math.sin(tSec * osc.frequency * Math.PI * 2 + osc.phase * Math.PI * 2) * amp;

    // Add harmonic for organic feel
    if (osc.harmonic && osc.harmonicWeight) {
      angle += Math.sin(tSec * osc.frequency * osc.harmonic * Math.PI * 2 + osc.phase * Math.PI * 2 + 0.7) * amp * osc.harmonicWeight;
    }

    for (const boneName of osc.bones) {
      let e = accum.get(boneName);
      if (!e) { e = { x: 0, y: 0, z: 0 }; accum.set(boneName, e); }
      if (osc.axis === 'x') e.x += angle;
      if (osc.axis === 'y') e.y += angle;
      if (osc.axis === 'z') e.z += angle;
    }
  }

  // Apply accumulated rotations to bones
  const tempQuat = new THREE.Quaternion();
  const tempEuler = new THREE.Euler();

  for (const [boneName, e] of accum) {
    const bone = skeleton.bones.get(boneName);
    if (!bone) continue;

    tempEuler.set(e.x, e.y, e.z);
    tempQuat.setFromEuler(tempEuler);
    bone.node.quaternion.copy(bone.restQuaternion).premultiply(tempQuat);
  }
}
