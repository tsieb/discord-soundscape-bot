import { randomUUID } from 'node:crypto';
import { Decoder } from '../audio/decoder';
import { Mixer, VoiceHandle } from '../audio/mixer';
import { VoiceLink } from '../audio/voice';
import { CompiledCurve, sampleGapSeconds } from '../domain/pace';
import { PlayEvent, PlaySource, Sound, SoundMix } from '../types';
import * as logger from '../util/logger';

export interface MixEntry {
  readonly sound: Sound;
  readonly mix: SoundMix;
}

/** Everything a session needs to know about what it should be playing. */
export interface PlaybackPlan {
  readonly volume: number;
  readonly curve: CompiledCurve;
  /** Changes whenever the pace curve does, so pending gaps can be redrawn. */
  readonly paceKey: string;
  readonly oneShots: readonly MixEntry[];
  readonly beds: readonly MixEntry[];
}

export type SessionEvent =
  | { type: 'played'; event: PlayEvent }
  | { type: 'changed' };

const MAX_RECENT = 12;
const MAX_MANUAL_VOICES = 4;
const BED_FADE_IN_MS = 1500;
const BED_FADE_OUT_MS = 1200;
const PAUSE_FADE_MS = 400;

interface RunningBed {
  readonly handle: VoiceHandle;
  gain: number;
}

/**
 * One server's live soundscape: a voice link, a mixer, looping beds, and a
 * single timeline that drops a one-shot into the room every so often.
 */
export class GuildSession {
  public playing = false;

  public nextAt: number | null = null;

  public readonly connectedAt = Date.now();

  public readonly nowPlaying = new Map<string, PlayEvent>();

  public recent: PlayEvent[] = [];

  private readonly mixer: Mixer;

  private readonly beds = new Map<string, RunningBed>();

  private timer: NodeJS.Timeout | null = null;

  private timelineBusy = false;

  private lastTimelineKey: string | null = null;

  private paceKey: string | null = null;

  private manualVoices = 0;

  private destroyed = false;

  constructor(
    public readonly guildId: string,
    public readonly link: VoiceLink,
    private readonly decoder: Decoder,
    private readonly getPlan: () => PlaybackPlan,
    private readonly emit: (event: SessionEvent) => void,
    private readonly random: () => number = Math.random,
  ) {
    this.mixer = new Mixer((stream) => {
      this.link.play(stream);
    }, getPlan().volume);
  }

  public get channelId(): string {
    return this.link.channelId;
  }

  /** Returns false when there is nothing switched on to play. */
  public start(): boolean {
    const plan = this.getPlan();
    if (plan.oneShots.length === 0 && plan.beds.length === 0) {
      return false;
    }

    this.playing = true;
    this.refresh();
    return true;
  }

  public pause(): void {
    this.playing = false;
    this.clearTimer();
    this.mixer.stopAll(PAUSE_FADE_MS);
    this.beds.clear();
    this.emit({ type: 'changed' });
  }

  /** Re-read the plan and bring beds, volume and the timeline in line with it. */
  public refresh(): void {
    if (this.destroyed) {
      return;
    }

    const plan = this.getPlan();
    this.mixer.setMasterGain(plan.volume);

    if (!this.playing) {
      return;
    }

    if (plan.oneShots.length === 0 && plan.beds.length === 0) {
      this.pause();
      return;
    }

    this.syncBeds(plan);

    const paceChanged = this.paceKey !== null && this.paceKey !== plan.paceKey;
    this.paceKey = plan.paceKey;

    if (plan.oneShots.length === 0) {
      this.clearTimer();
    } else if (!this.timelineBusy && (this.timer === null || paceChanged)) {
      this.scheduleNext(plan);
    }

    this.emit({ type: 'changed' });
  }

  /** Play one sound right now, over whatever else is sounding. */
  public fire(sound: Sound, gain: number, by: string | null): PlayEvent | null {
    if (this.manualVoices >= MAX_MANUAL_VOICES) {
      return null;
    }

    this.manualVoices += 1;
    const { event, done } = this.startVoice(sound, gain, 'manual', by);
    void done.then(() => {
      this.manualVoices -= 1;
    });
    return event;
  }

  public destroy(): void {
    this.destroyed = true;
    this.playing = false;
    this.clearTimer();
    this.mixer.destroy();
    this.beds.clear();
    this.nowPlaying.clear();
    this.link.destroy();
  }

  private syncBeds(plan: PlaybackPlan): void {
    const wanted = new Map(plan.beds.map((entry) => [entry.sound.key, entry]));

    for (const [key, bed] of this.beds) {
      if (!wanted.has(key)) {
        bed.handle.stop(BED_FADE_OUT_MS);
        this.beds.delete(key);
      }
    }

    for (const [key, entry] of wanted) {
      const running = this.beds.get(key);
      if (running !== undefined) {
        if (running.gain !== entry.mix.volume) {
          running.gain = entry.mix.volume;
          running.handle.setGain(entry.mix.volume, 200);
        }
        continue;
      }

      const handle = this.mixer.play(
        this.decoder(entry.sound.path, { loop: true }),
        { gain: entry.mix.volume, fadeInMs: BED_FADE_IN_MS },
      );
      const bed: RunningBed = { handle, gain: entry.mix.volume };
      this.beds.set(key, bed);
      void handle.done.then(() => {
        // A bed that ends by itself (decoder died) is dropped so the next
        // refresh starts it again.
        if (this.beds.get(key) === bed) {
          this.beds.delete(key);
        }
      });
    }
  }

  private scheduleNext(plan: PlaybackPlan): void {
    this.clearTimer();
    const gapMs = Math.max(
      250,
      Math.round(sampleGapSeconds(plan.curve, this.random()) * 1000),
    );
    this.nextAt = Date.now() + gapMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, gapMs);
  }

  private async tick(): Promise<void> {
    this.nextAt = null;
    if (!this.playing || this.destroyed) {
      return;
    }

    const plan = this.getPlan();
    const entry = this.pick(plan.oneShots);
    if (entry === null) {
      this.emit({ type: 'changed' });
      return;
    }

    this.timelineBusy = true;
    this.lastTimelineKey = entry.sound.key;
    try {
      await this.startVoice(entry.sound, entry.mix.volume, 'timeline', null)
        .done;
    } catch (error: unknown) {
      logger.error(`Timeline sound failed in guild ${this.guildId}.`, error);
    } finally {
      this.timelineBusy = false;
    }

    if (this.playing && !this.destroyed) {
      const nextPlan = this.getPlan();
      if (nextPlan.oneShots.length > 0) {
        this.scheduleNext(nextPlan);
      }
      this.emit({ type: 'changed' });
    }
  }

  /** Weighted random pick that avoids playing the same sound twice running. */
  private pick(entries: readonly MixEntry[]): MixEntry | null {
    if (entries.length === 0) {
      return null;
    }

    const candidates =
      entries.length > 1
        ? entries.filter((entry) => entry.sound.key !== this.lastTimelineKey)
        : entries;
    const total = candidates.reduce((sum, entry) => sum + entry.mix.weight, 0);
    let target = this.random() * total;
    for (const entry of candidates) {
      target -= entry.mix.weight;
      if (target <= 0) {
        return entry;
      }
    }

    return candidates[candidates.length - 1];
  }

  private startVoice(
    sound: Sound,
    gain: number,
    source: PlaySource,
    by: string | null,
  ): { event: PlayEvent; done: Promise<void> } {
    const event: PlayEvent = {
      id: randomUUID(),
      key: sound.key,
      name: sound.name,
      category: sound.category,
      source,
      by,
      at: Date.now(),
      durationMs: sound.durationMs,
    };

    const handle = this.mixer.play(this.decoder(sound.path, { loop: false }), {
      gain,
    });
    this.nowPlaying.set(event.id, event);
    this.recent = [event, ...this.recent].slice(0, MAX_RECENT);
    this.emit({ type: 'played', event });

    const done = handle.done.then(() => {
      this.nowPlaying.delete(event.id);
      if (!this.destroyed) {
        this.emit({ type: 'changed' });
      }
    });

    return { event, done };
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.nextAt = null;
  }
}
