// Pet factory — config defaults, personality profiles, and initial state builders.
import { v4 as uuidv4 } from 'uuid';
import {
  PetConfig, PetInstanceState, PersonalityProfile,
  AgentState,
} from './types';

export function buildPetConfig(
  overrides: Partial<PetConfig>,
  petIndex: number,
): PetConfig {
  const name = overrides.name || `Pet_${petIndex}`;
  const defaults: PetConfig = {
    id: uuidv4(),  // UUID for internal references
    name,
    personality: defaultPersonality(),
    appearance: {
      modelType: '2d-sprite',
      modelPath: 'resources/pets/default',
      scale: 1.0,
      animations: {},
    },
    tools: [],
  };

  return { ...defaults, ...overrides, id: overrides.id ?? defaults.id };
}

/** Convert pet name to a safe folder name. */
export function petNameToFolder(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').substring(0, 64);
}

export function defaultPersonality(): PersonalityProfile {
  return {
    traits: {
      openness: 0.6, conscientiousness: 0.5, extraversion: 0.7,
      agreeableness: 0.8, neuroticism: 0.3,
    },
    speechStyle: {
      formality: 0.3, verbosity: 0.5, playfulness: 0.7, empathy: 0.8,
    },
    interests: ['chatting', 'helping', 'learning'],
    boundaries: [],
  };
}

export function buildInitialState(config: PetConfig): PetInstanceState {
  const defaultEmotion = {
    joy: 0.6, sadness: 0.05, anger: 0.05, fear: 0.05,
    surprise: 0.1, trust: 0.6, anticipation: 0.15,
  };

  return {
    config,
    agentState: AgentState.Idle,
    emotion: {
      current: { ...defaultEmotion },
      baseline: { ...defaultEmotion },
      decayRate: 0.02,
      lastUpdated: Date.now(),
    },
    activePlan: null,
    conversation: [],
    position: { x: 100, y: 100, width: 200, height: 200 },
    visible: true,
    focused: false,
    fps: 30,
    createdAt: Date.now(),
    stats: {
      tasksCompleted: 0, tasksFailed: 0, messagesSent: 0,
      interactionsWithUser: 0, interactionsWithPets: 0, uptime: 0,
    },
  };
}
