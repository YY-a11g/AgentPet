// ============================================================
// Agent-Animation Mapper — maps Agent states to visual animations
// Three-layer fusion: forced (state) + emotional (modulation) + physical (interaction)
// ============================================================

import {
  AgentState, AnimationMapping, EmotionVector, EmotionModifier,
  AnimationFrame,
} from '../types';
import { ConfigRuntime } from '../config-runtime';

export type ActiveAnimation = {
  name: string;
  priority: number;
  startTime: number;
  blendDuration: number;
  loop: boolean;
  speedMultiplier: number;
  amplitudeMultiplier: number;
  intensityMultiplier: number;
};

export class AgentAnimationMapper {
  private mappings: Map<AgentState, AnimationMapping> = new Map();
  private activeQueue: ActiveAnimation[] = [];
  private currentEmotion: EmotionVector | null = null;
  private toolAnimations: Map<string, { animationName: string; priority: number }> = new Map();
  private unsubConfig: () => void;

  constructor() {
    this.rebuildMappings();

    this.unsubConfig = ConfigRuntime.onChange(() => {
      this.rebuildMappings();
    });
  }

  private rebuildMappings(): void {
    this.mappings.clear();
    const stateConfigs = ConfigRuntime.get('stateAnimations');
    const emotionModifiers = ConfigRuntime.get('animationEmotionModifiers');

    for (const [stateKey, cfg] of Object.entries(stateConfigs)) {
      const state = stateKey as AgentState;
      this.mappings.set(state, {
        agentState: state,
        animationName: cfg.animationName,
        priority: cfg.priority,
        blendDuration: cfg.blendDuration,
        loop: cfg.loop,
        emotionModifiers: emotionModifiers[cfg.animationName] ?? [],
      });
    }
  }

  registerMapping(mapping: AnimationMapping): void {
    this.mappings.set(mapping.agentState, mapping);
  }

  registerToolAnimation(toolName: string, animationName: string, priority: number = 75): void {
    this.toolAnimations.set(toolName, { animationName, priority });
  }

  getToolAnimation(toolName: string): { animationName: string; priority: number } | undefined {
    return this.toolAnimations.get(toolName);
  }

  resolveAnimation(state: AgentState, emotion: EmotionVector, activeTool?: string): ActiveAnimation | null {
    this.currentEmotion = emotion;

    if (state === AgentState.Executing && activeTool) {
      const toolAnim = this.toolAnimations.get(activeTool);
      if (toolAnim) {
        return this.buildActive(toolAnim.animationName, toolAnim.priority, 150, true);
      }
    }

    const queued = this.activeQueue
      .filter(a => !a.loop)
      .sort((a, b) => b.priority - a.priority);

    if (queued.length > 0) {
      const now = performance.now();
      const remaining = queued.filter(a => (now - a.startTime) < 5000);
      this.activeQueue = [...this.activeQueue.filter(a => a.loop), ...remaining];

      if (remaining.length > 0) {
        return this.applyEmotionModifiers(remaining[0], emotion);
      }
    }

    const mapping = this.mappings.get(state);
    if (!mapping) {
      return this.buildActive('idle', 10, 300, true);
    }

    const active = this.buildActive(
      mapping.animationName,
      mapping.priority,
      mapping.blendDuration,
      mapping.loop,
    );

    return this.applyEmotionModifiers(active, emotion);
  }

  private buildActive(name: string, priority: number, blendDuration: number, loop: boolean): ActiveAnimation {
    return {
      name, priority, startTime: performance.now(), blendDuration, loop,
      speedMultiplier: 1.0, amplitudeMultiplier: 1.0, intensityMultiplier: 1.0,
    };
  }

  private applyEmotionModifiers(anim: ActiveAnimation, emotion: EmotionVector): ActiveAnimation {
    let modifiers: EmotionModifier[] = [];
    for (const [, mapping] of this.mappings) {
      if (mapping.animationName === anim.name) {
        modifiers = mapping.emotionModifiers;
        break;
      }
    }

    for (const mod of modifiers) {
      const emotionValue = emotion[mod.emotion] || 0;
      const delta = (emotionValue - 0.5) * mod.factor;

      switch (mod.targetAnimationProperty) {
        case 'speed':      anim.speedMultiplier += delta; break;
        case 'amplitude':  anim.amplitudeMultiplier += delta; break;
        case 'intensity':  anim.intensityMultiplier += delta; break;
      }
    }

    anim.speedMultiplier = clamp(anim.speedMultiplier, 0.3, 2.0);
    anim.amplitudeMultiplier = clamp(anim.amplitudeMultiplier, 0.2, 1.5);
    anim.intensityMultiplier = clamp(anim.intensityMultiplier, 0.2, 1.5);

    return anim;
  }

  queueOneShot(name: string, priority: number, duration: number): void {
    this.activeQueue.push({
      name, priority, startTime: performance.now(), blendDuration: 100,
      loop: false, speedMultiplier: 1.0, amplitudeMultiplier: 1.0, intensityMultiplier: 1.0,
    });
  }

  clearQueue(): void {
    this.activeQueue = [];
  }

  applyPhysicalLayer(anim: ActiveAnimation, physicalInputs: PhysicalInputs): ActiveAnimation {
    const result = { ...anim };
    const cfg = ConfigRuntime.get('physicalModifiers');

    if (physicalInputs.mouseDistance < cfg.mouseProximity.thresholdPx) {
      result.speedMultiplier *= 1.0 +
        (cfg.mouseProximity.thresholdPx - physicalInputs.mouseDistance) / cfg.mouseProximity.thresholdPx * cfg.mouseProximity.speedFactor;
    }

    if (physicalInputs.isDragging) {
      result.speedMultiplier *= cfg.dragging.speedMultiplier;
    }

    if (physicalInputs.collidingWithPet) {
      result.intensityMultiplier *= cfg.collision.intensityMultiplier;
    }

    return result;
  }

  getEmotionEffects(emotion: EmotionVector): EmotionEffect[] {
    const effects: EmotionEffect[] = [];
    const rules = ConfigRuntime.get('emotionVFXRules');

    for (const rule of rules) {
      const value = emotion[rule.emotion] || 0;
      if (value > rule.threshold) {
        effects.push({ type: rule.effectType, preset: rule.preset, intensity: value });
      }
    }

    return effects;
  }

  destroy(): void {
    this.unsubConfig();
  }
}

// ---- supporting types ----

export type PhysicalInputs = {
  mouseDistance: number;       // px from pet center
  mouseAngle: number;          // radians
  isDragging: boolean;
  isClicked: boolean;
  collidingWithPet: boolean;
  collisionDirection?: { x: number; y: number };
};

export type EmotionEffect = {
  type: 'particles' | 'overlay' | 'screen_shake';
  preset: string;
  intensity: number;  // 0..1
};

// ---- helpers ----

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
