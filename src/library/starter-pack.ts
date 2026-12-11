import { SoundKind } from '../types';

/**
 * The built-in starter pack. Every sound is synthesised with FFmpeg at build
 * time (`npm run generate-sounds`), so the pack carries no licensing baggage
 * and every server has something to play the moment the bot joins.
 *
 * `graph` is a complete lavfi filtergraph. Loops are built from frequencies
 * and LFO rates that complete whole cycles over their length, so they repeat
 * without a seam.
 */
export interface StarterSoundSpec {
  readonly slug: string;
  readonly name: string;
  readonly category: string;
  readonly kind: SoundKind;
  readonly seconds: number;
  readonly graph: string;
}

const hit = (start: number, body: string): string => {
  // A partial that begins at `start`; u is time since the hit.
  return `gte(t,${start})*(${body.replaceAll('u', `(t-${start})`)})`;
};

const tone = (frequency: number, level: number, decay: number): string => {
  return `${level}*sin(2*PI*${frequency}*u)*exp(-${decay}*u)`;
};

const expr = (parts: string[]): string => {
  return `aevalsrc='${parts.join('+')}':s=48000`;
};

export const STARTER_PACK: readonly StarterSoundSpec[] = [
  // Beds: continuous layers that loop for as long as the soundscape plays.
  {
    slug: 'rain',
    name: 'Rain',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      'anoisesrc=c=pink:a=0.9:r=48000,highpass=f=900,lowpass=f=9000,tremolo=f=0.3:d=0.2,volume=1.6',
  },
  {
    slug: 'wind',
    name: 'Wind',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      'anoisesrc=c=brown:a=1:r=48000,highpass=f=180,lowpass=f=900,tremolo=f=0.2:d=0.6,tremolo=f=0.1:d=0.5,volume=5',
  },
  {
    slug: 'ocean',
    name: 'Ocean',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      'anoisesrc=c=pink:a=0.9:r=48000,lowpass=f=1800,tremolo=f=0.1:d=0.9,volume=2.2',
  },
  {
    slug: 'campfire',
    name: 'Campfire',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      "aevalsrc='gt(random(0),0.9994)*(random(1)*2-1)':s=48000,highpass=f=700,lowpass=f=7000,volume=14[crackle];" +
      'anoisesrc=c=brown:a=1:r=48000,lowpass=f=260,tremolo=f=0.5:d=0.4,volume=2.2[roar];' +
      '[crackle][roar]amix=inputs=2:normalize=0',
  },
  {
    slug: 'deep-drone',
    name: 'Deep Drone',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      "aevalsrc='0.30*sin(2*PI*55*t)+0.20*sin(2*PI*82.5*t)+0.14*sin(2*PI*110.2*t)+0.08*sin(2*PI*164.9*t)':s=48000,tremolo=f=0.1:d=0.35",
  },
  {
    slug: 'room-tone',
    name: 'Room Tone',
    category: 'beds',
    kind: 'loop',
    seconds: 30,
    graph:
      'anoisesrc=c=brown:a=1:r=48000,lowpass=f=320,volume=1.6[air];' +
      'sine=f=60:r=48000,volume=0.03[hum];' +
      '[air][hum]amix=inputs=2:normalize=0',
  },

  // Chimes and bells.
  {
    slug: 'chime',
    name: 'Chime',
    category: 'chimes',
    kind: 'oneshot',
    seconds: 3,
    graph: expr([
      hit(0, tone(880, 0.4, 2.5)),
      hit(0, tone(1320, 0.22, 3)),
      hit(0, tone(2640, 0.12, 4)),
    ]),
  },
  {
    slug: 'wind-chimes',
    name: 'Wind Chimes',
    category: 'chimes',
    kind: 'oneshot',
    seconds: 5,
    graph: expr([
      hit(0, tone(1568, 0.28, 2.6)),
      hit(0.35, tone(1319, 0.26, 2.6)),
      hit(0.8, tone(1760, 0.24, 2.8)),
      hit(1.1, tone(1175, 0.26, 2.4)),
      hit(1.9, tone(1976, 0.2, 3)),
      hit(2.3, tone(1568, 0.2, 2.6)),
    ]),
  },
  {
    slug: 'bell',
    name: 'Bell',
    category: 'chimes',
    kind: 'oneshot',
    seconds: 4.5,
    graph: expr([
      hit(0, tone(220, 0.38, 1.1)),
      hit(0, tone(523, 0.22, 1.5)),
      hit(0, tone(659, 0.18, 1.9)),
      hit(0, tone(1108, 0.09, 3)),
    ]),
  },
  {
    slug: 'gong',
    name: 'Gong',
    category: 'chimes',
    kind: 'oneshot',
    seconds: 8,
    graph: expr([
      hit(0, tone(98, 0.4, 0.5)),
      hit(0, tone(147.5, 0.25, 0.6)),
      hit(0, tone(233, 0.18, 0.8)),
      hit(0, tone(371, 0.1, 1.2)),
    ]),
  },

  // Nature.
  {
    slug: 'drip',
    name: 'Drip',
    category: 'nature',
    kind: 'oneshot',
    seconds: 1.2,
    graph:
      expr([
        hit(0, '0.6*sin(2*PI*(1500-1800*u)*u)*exp(-26*u)'),
        hit(0.42, '0.4*sin(2*PI*(1900-2400*u)*u)*exp(-30*u)'),
      ]) + ',aecho=0.8:0.5:90:0.25',
  },
  {
    slug: 'thunder',
    name: 'Thunder',
    category: 'nature',
    kind: 'oneshot',
    seconds: 8,
    graph:
      'anoisesrc=c=brown:a=1:r=48000,lowpass=f=170,tremolo=f=6:d=0.5,afade=t=in:d=0.25,afade=t=out:st=1.4:d=6.4,volume=9',
  },
  {
    slug: 'hoot',
    name: 'Hoot',
    category: 'nature',
    kind: 'oneshot',
    seconds: 2,
    graph:
      "aevalsrc='0.5*sin(2*PI*330*t)*(exp(-pow((t-0.25)/0.12,2))+exp(-pow((t-0.95)/0.28,2)))':s=48000,aecho=0.8:0.4:120:0.2",
  },

  // Signals: the original "sudden sound in a silent room" set.
  {
    slug: 'beep',
    name: 'Beep',
    category: 'signals',
    kind: 'oneshot',
    seconds: 0.4,
    graph:
      'sine=f=1280:r=48000,volume=0.5,afade=t=in:d=0.01,afade=t=out:st=0.33:d=0.07',
  },
  {
    slug: 'bloop',
    name: 'Bloop',
    category: 'signals',
    kind: 'oneshot',
    seconds: 0.7,
    graph: expr([hit(0, '0.6*sin(2*PI*(300+420*u)*u)*exp(-6*u)')]),
  },
  {
    slug: 'sonar',
    name: 'Sonar Ping',
    category: 'signals',
    kind: 'oneshot',
    seconds: 4,
    graph:
      expr([hit(0, tone(1050, 0.5, 1.8))]) + ',aecho=0.8:0.7:450|900:0.35|0.18',
  },
  {
    slug: 'glitch',
    name: 'Glitch',
    category: 'signals',
    kind: 'oneshot',
    seconds: 0.9,
    graph:
      "aevalsrc='0.4*sin(2*PI*(400+floor(t*14)*170)*t)*lt(mod(t*14,1),0.55)':s=48000,afade=t=out:st=0.8:d=0.1",
  },
  {
    slug: 'static',
    name: 'Static Burst',
    category: 'signals',
    kind: 'oneshot',
    seconds: 0.6,
    graph:
      'anoisesrc=c=white:a=0.5:r=48000,tremolo=f=30:d=0.9,afade=t=in:d=0.02,afade=t=out:st=0.4:d=0.2',
  },

  // Presence: things that sound like somebody, or something, is nearby.
  {
    slug: 'knock',
    name: 'Knock',
    category: 'presence',
    kind: 'oneshot',
    seconds: 1.2,
    graph: expr([
      hit(0, '0.7*sin(2*PI*120*u)*exp(-38*u)+0.25*sin(2*PI*310*u)*exp(-55*u)'),
      hit(
        0.24,
        '0.7*sin(2*PI*120*u)*exp(-38*u)+0.25*sin(2*PI*310*u)*exp(-55*u)',
      ),
      hit(
        0.48,
        '0.6*sin(2*PI*120*u)*exp(-38*u)+0.2*sin(2*PI*310*u)*exp(-55*u)',
      ),
    ]),
  },
  {
    slug: 'heartbeat',
    name: 'Heartbeat',
    category: 'presence',
    kind: 'oneshot',
    seconds: 2.4,
    graph: expr([
      hit(0, '0.8*sin(2*PI*58*u)*exp(-16*u)'),
      hit(0.3, '0.6*sin(2*PI*50*u)*exp(-18*u)'),
      hit(1.1, '0.8*sin(2*PI*58*u)*exp(-16*u)'),
      hit(1.4, '0.6*sin(2*PI*50*u)*exp(-18*u)'),
    ]),
  },
  {
    slug: 'whoosh',
    name: 'Whoosh',
    category: 'presence',
    kind: 'oneshot',
    seconds: 1.8,
    graph:
      'anoisesrc=c=white:a=0.7:r=48000,bandpass=f=1100:w=2:t=o,afade=t=in:d=0.8,afade=t=out:st=0.9:d=0.9,volume=1.6',
  },
  {
    slug: 'distant-horn',
    name: 'Distant Horn',
    category: 'presence',
    kind: 'oneshot',
    seconds: 5,
    graph:
      "aevalsrc='(0.3*sin(2*PI*147*t)+0.2*sin(2*PI*220.5*t)+0.1*sin(2*PI*294*t))*min(t/0.5,1)*exp(-1.4*max(t-2.2,0))':s=48000,lowpass=f=900,aecho=0.8:0.6:300:0.3",
  },
];

export const builtInKey = (slug: string): string => `b:${slug}`;
