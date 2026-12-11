import { presetSetting } from '../domain/pace';
import { Scene } from '../types';
import { builtInKey, STARTER_PACK } from './starter-pack';

type MixEntry = [slug: string, volume: number, weight?: number];

const mix = (entries: MixEntry[]): Scene['mix'] => {
  const result: Scene['mix'] = {};
  for (const [slug, volume, weight] of entries) {
    result[builtInKey(slug)] = { volume, weight: weight ?? 1 };
  }

  return result;
};

const everyOneShot = (): MixEntry[] => {
  return STARTER_PACK.filter((spec) => spec.kind === 'oneshot').map(
    (spec): MixEntry => [spec.slug, 1],
  );
};

export const DEFAULT_SCENE_ID = 'classic';

export const BUILT_IN_SCENES: readonly Scene[] = [
  {
    id: 'classic',
    name: 'Classic',
    emoji: '🎲',
    description:
      'Every one-off sound, no background. Long gaps between sounds.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('ambient'),
    mix: mix(everyOneShot()),
  },
  {
    id: 'rainy-night',
    name: 'Rainy Night',
    emoji: '🌧️',
    description: 'Rain in the background, with thunder and dripping water.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('ambient'),
    mix: mix([
      ['rain', 1],
      ['thunder', 0.9, 1],
      ['drip', 0.8, 2],
      ['wind-chimes', 0.5, 0.5],
    ]),
  },
  {
    id: 'campfire',
    name: 'Campfire',
    emoji: '🔥',
    description:
      'A crackling fire and light wind, with occasional forest sounds.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('ambient'),
    mix: mix([
      ['campfire', 1],
      ['wind', 0.5],
      ['hoot', 0.8, 2],
      ['knock', 0.5, 0.4],
      ['whoosh', 0.6, 1],
    ]),
  },
  {
    id: 'seaside',
    name: 'Seaside',
    emoji: '🌊',
    description: 'Waves and wind, with a bell and a distant horn.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('sparse'),
    mix: mix([
      ['ocean', 1],
      ['wind', 0.4],
      ['bell', 0.7, 2],
      ['distant-horn', 0.6, 1],
    ]),
  },
  {
    id: 'deep-space',
    name: 'Deep Space',
    emoji: '🛰️',
    description: 'A low drone and room hum, with sonar pings and beeps.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('heartbeat'),
    mix: mix([
      ['deep-drone', 1],
      ['room-tone', 0.6],
      ['sonar', 0.8, 3],
      ['beep', 0.5, 1],
      ['glitch', 0.5, 1],
      ['static', 0.4, 0.5],
    ]),
  },
  {
    id: 'haunted',
    name: 'Haunted',
    emoji: '🕯️',
    description: 'A low drone and wind, with knocks, a heartbeat and a gong.',
    builtIn: true,
    volume: 0.5,
    pace: presetSetting('sparse'),
    mix: mix([
      ['deep-drone', 0.7],
      ['wind', 0.6],
      ['knock', 1, 2],
      ['heartbeat', 0.9, 1],
      ['whoosh', 0.7, 1],
      ['gong', 0.6, 0.4],
    ]),
  },
  {
    id: 'focus',
    name: 'Focus',
    emoji: '📚',
    description: 'Quiet rain and room tone, with a rare chime.',
    builtIn: true,
    volume: 0.35,
    pace: presetSetting('sparse'),
    mix: mix([
      ['rain', 0.6],
      ['room-tone', 0.8],
      ['chime', 0.4, 1],
    ]),
  },
];

export const getBuiltInScene = (id: string): Scene | undefined => {
  return BUILT_IN_SCENES.find((scene) => scene.id === id);
};
