import { Readable } from 'node:stream';

/** Discord voice wants 48 kHz stereo signed 16-bit PCM in 20 ms frames. */
export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;
export const FRAME_MS = 20;
export const FRAME_SAMPLES = (SAMPLE_RATE / 1000) * FRAME_MS * CHANNELS;
export const FRAME_BYTES = FRAME_SAMPLES * 2;

const BUFFER_HIGH_BYTES = FRAME_BYTES * 50;
const BUFFER_LOW_BYTES = FRAME_BYTES * 20;
/** Frames of silence kept flowing after the last voice ends, so tails are not clipped. */
const IDLE_TAIL_FRAMES = 10;

/** A decoded PCM source: a readable stream plus a way to stop producing it. */
export interface PcmSource {
  readonly stream: Readable;
  stop(): void;
}

export interface VoiceOptions {
  /** Linear gain for this voice, before master volume. */
  readonly gain: number;
  readonly fadeInMs?: number;
}

export interface VoiceHandle {
  /** Resolves when the voice has finished or been stopped. */
  readonly done: Promise<void>;
  setGain(gain: number, rampMs?: number): void;
  stop(fadeMs?: number): void;
}

class Voice implements VoiceHandle {
  public readonly done: Promise<void>;

  public gain: number;

  public finished = false;

  private targetGain: number;

  private gainStep = 0;

  private stopping = false;

  private ended = false;

  private readonly chunks: Buffer[] = [];

  private bufferedBytes = 0;

  private resolveDone: () => void = () => undefined;

  constructor(
    private readonly source: PcmSource,
    options: VoiceOptions,
  ) {
    this.done = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });

    this.targetGain = options.gain;
    this.gain =
      options.fadeInMs !== undefined && options.fadeInMs > 0 ? 0 : options.gain;
    if (this.gain !== this.targetGain) {
      this.setGain(options.gain, options.fadeInMs);
    }

    source.stream.on('data', (chunk: Buffer) => {
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
      if (this.bufferedBytes >= BUFFER_HIGH_BYTES) {
        source.stream.pause();
      }
    });
    source.stream.once('end', () => {
      this.ended = true;
    });
    source.stream.once('error', () => {
      this.ended = true;
    });
    source.stream.once('close', () => {
      this.ended = true;
    });
  }

  /** True while the decoder has not delivered anything yet but still may. */
  public get waiting(): boolean {
    return (
      !this.finished && !this.ended && !this.stopping && this.bufferedBytes < 4
    );
  }

  public setGain(gain: number, rampMs = 60): void {
    this.targetGain = Math.max(0, gain);
    const frames = Math.max(1, Math.round(rampMs / FRAME_MS));
    this.gainStep = (this.targetGain - this.gain) / frames;
  }

  public stop(fadeMs = 0): void {
    if (this.finished) {
      return;
    }

    if (fadeMs <= 0) {
      this.finish();
      return;
    }

    this.stopping = true;
    this.setGain(0, fadeMs);
  }

  /**
   * Add one frame of this voice into `accumulator`. Returns false once the
   * voice has nothing left to contribute and can be dropped.
   */
  public mixInto(accumulator: Float32Array): boolean {
    if (this.finished) {
      return false;
    }

    const startGain = this.gain;
    const endGain = this.advanceGain();
    const frame = this.take(FRAME_BYTES);
    const samples = frame.length >> 1;

    if (samples > 0 && (startGain > 0 || endGain > 0)) {
      const slope = (endGain - startGain) / FRAME_SAMPLES;
      for (let index = 0; index < samples; index += 1) {
        accumulator[index] +=
          frame.readInt16LE(index << 1) * (startGain + slope * index);
      }
    }

    const drained = this.ended && this.bufferedBytes < 4;
    const fadedOut = this.stopping && this.gain <= 0;
    if (drained || fadedOut) {
      this.finish();
      return false;
    }

    return true;
  }

  private advanceGain(): number {
    if (this.gain === this.targetGain) {
      return this.gain;
    }

    const next = this.gain + this.gainStep;
    const overshoot =
      (this.gainStep > 0 && next >= this.targetGain) ||
      (this.gainStep < 0 && next <= this.targetGain) ||
      this.gainStep === 0;
    this.gain = overshoot ? this.targetGain : next;
    return this.gain;
  }

  /** Pull up to `bytes` of whole sample frames out of the buffered chunks. */
  private take(bytes: number): Buffer {
    const available = Math.min(
      bytes,
      this.bufferedBytes - (this.bufferedBytes % 4),
    );
    if (available <= 0) {
      return Buffer.alloc(0);
    }

    let result: Buffer;
    const first = this.chunks[0];
    if (first.length >= available) {
      result = first.subarray(0, available);
      if (first.length === available) {
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(available);
      }
    } else {
      result = Buffer.allocUnsafe(available);
      let offset = 0;
      while (offset < available) {
        const chunk = this.chunks[0];
        const wanted = Math.min(chunk.length, available - offset);
        chunk.copy(result, offset, 0, wanted);
        offset += wanted;
        if (wanted === chunk.length) {
          this.chunks.shift();
        } else {
          this.chunks[0] = chunk.subarray(wanted);
        }
      }
    }

    this.bufferedBytes -= available;
    if (
      this.bufferedBytes <= BUFFER_LOW_BYTES &&
      this.source.stream.isPaused()
    ) {
      this.source.stream.resume();
    }

    return result;
  }

  private finish(): void {
    if (this.finished) {
      return;
    }

    this.finished = true;
    this.chunks.length = 0;
    this.bufferedBytes = 0;
    this.source.stop();
    this.resolveDone();
  }
}

/**
 * Sums any number of PCM voices into one stream, with per-voice gain, fades,
 * and a live master volume.
 *
 * The mixer only produces audio while something is sounding. When the first
 * voice starts it opens an output stream and hands it to `onOutput`; when the
 * last voice ends the stream ends too, so the bot goes quiet (and stops
 * showing as speaking) during silences.
 */
export class Mixer {
  private readonly voices = new Set<Voice>();

  private readonly accumulator = new Float32Array(FRAME_SAMPLES);

  private output: Readable | null = null;

  private idleFrames = 0;

  private retry: NodeJS.Timeout | null = null;

  private masterGain: number;

  private masterTarget: number;

  constructor(
    private readonly onOutput: (stream: Readable) => void,
    masterGain = 1,
  ) {
    this.masterGain = masterGain;
    this.masterTarget = masterGain;
  }

  public get activeVoices(): number {
    return this.voices.size;
  }

  public setMasterGain(gain: number): void {
    this.masterTarget = Math.max(0, gain);
  }

  public play(source: PcmSource, options: VoiceOptions): VoiceHandle {
    const voice = new Voice(source, options);
    this.voices.add(voice);
    void voice.done.then(() => {
      this.voices.delete(voice);
    });
    this.ensureOutput();
    return voice;
  }

  public stopAll(fadeMs = 0): void {
    for (const voice of this.voices) {
      voice.stop(fadeMs);
    }
  }

  public destroy(): void {
    this.stopAll();
    this.voices.clear();
    if (this.retry !== null) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    this.output?.destroy();
    this.output = null;
  }

  private ensureOutput(): void {
    if (this.output !== null) {
      return;
    }

    this.idleFrames = 0;
    const output = new Readable({
      highWaterMark: FRAME_BYTES * 2,
      read: () => {
        this.pushFrame(output);
      },
    });
    this.output = output;
    this.onOutput(output);
  }

  private pushFrame(output: Readable): void {
    if (this.output !== output) {
      return;
    }

    // If every voice is still waiting on its decoder, hold the frame briefly
    // instead of emitting silence: a consumer that reads faster than real
    // time would otherwise spin here and never let the decoders be heard.
    if (
      this.voices.size > 0 &&
      [...this.voices].every((voice) => voice.waiting)
    ) {
      this.retry ??= setTimeout(() => {
        this.retry = null;
        this.pushFrame(output);
      }, 5);
      return;
    }

    if (this.voices.size === 0) {
      this.idleFrames += 1;
      if (this.idleFrames > IDLE_TAIL_FRAMES) {
        this.output = null;
        output.push(null);
        return;
      }
    } else {
      this.idleFrames = 0;
    }

    const accumulator = this.accumulator;
    accumulator.fill(0);
    for (const voice of this.voices) {
      if (!voice.mixInto(accumulator)) {
        this.voices.delete(voice);
      }
    }

    const startGain = this.masterGain;
    const endGain = startGain + (this.masterTarget - startGain) * 0.5;
    this.masterGain =
      Math.abs(this.masterTarget - endGain) < 0.001
        ? this.masterTarget
        : endGain;
    const slope = (this.masterGain - startGain) / FRAME_SAMPLES;

    const frame = Buffer.allocUnsafe(FRAME_BYTES);
    for (let index = 0; index < FRAME_SAMPLES; index += 1) {
      const sample = accumulator[index] * (startGain + slope * index);
      frame.writeInt16LE(
        sample > 32767 ? 32767 : sample < -32768 ? -32768 : Math.round(sample),
        index << 1,
      );
    }

    output.push(frame);
  }
}
