import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  FRAME_BYTES,
  FRAME_SAMPLES,
  Mixer,
  PcmSource,
} from '../src/audio/mixer';

/** A source of `frames` frames where every sample has the same value. */
const constantSource = (
  value: number,
  frames: number,
  chunkBytes = FRAME_BYTES,
): PcmSource => {
  const all = Buffer.alloc(FRAME_BYTES * frames);
  for (let index = 0; index < all.length; index += 2) {
    all.writeInt16LE(value, index);
  }

  const chunks: Buffer[] = [];
  for (let offset = 0; offset < all.length; offset += chunkBytes) {
    chunks.push(all.subarray(offset, offset + chunkBytes));
  }

  return { stream: Readable.from(chunks), stop: () => undefined };
};

const collect = async (stream: Readable): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const chunk of stream) {
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts);
};

const peak = (pcm: Buffer): number => {
  let max = 0;
  for (let index = 0; index < pcm.length; index += 2) {
    max = Math.max(max, Math.abs(pcm.readInt16LE(index)));
  }
  return max;
};

const openMixer = (masterGain = 1): { mixer: Mixer; outputs: Readable[] } => {
  const outputs: Readable[] = [];
  const mixer = new Mixer((stream) => outputs.push(stream), masterGain);
  return { mixer, outputs };
};

describe('Mixer', () => {
  it('passes a single voice through at its gain, in whole frames', async () => {
    const { mixer, outputs } = openMixer();
    const handle = mixer.play(constantSource(1000, 5), { gain: 0.5 });
    const pcm = await collect(outputs[0]);
    await handle.done;

    expect(pcm.length % FRAME_BYTES).toBe(0);
    expect(peak(pcm)).toBe(500);
  });

  it('sums overlapping voices', async () => {
    const { mixer, outputs } = openMixer();
    mixer.play(constantSource(1000, 5), { gain: 1 });
    mixer.play(constantSource(2000, 5), { gain: 1 });
    expect(peak(await collect(outputs[0]))).toBe(3000);
  });

  it('clips instead of wrapping when the sum is too loud', async () => {
    const { mixer, outputs } = openMixer();
    mixer.play(constantSource(30000, 3), { gain: 1 });
    mixer.play(constantSource(30000, 3), { gain: 1 });
    const pcm = await collect(outputs[0]);
    expect(peak(pcm)).toBe(32767);
    expect(pcm.readInt16LE(FRAME_BYTES)).toBeGreaterThan(0);
  });

  it('applies the master gain', async () => {
    const { mixer, outputs } = openMixer(0.25);
    mixer.play(constantSource(1000, 4), { gain: 1 });
    expect(peak(await collect(outputs[0]))).toBe(250);
  });

  it('reassembles samples split across awkward chunk boundaries', async () => {
    const { mixer, outputs } = openMixer();
    mixer.play(constantSource(1234, 4, 1001), { gain: 1 });
    const pcm = await collect(outputs[0]);
    const values = new Set<number>();
    for (let index = 0; index < FRAME_SAMPLES * 2; index += 2) {
      values.add(pcm.readInt16LE(index));
    }
    expect([...values].every((value) => value === 1234 || value === 0)).toBe(
      true,
    );
    expect(peak(pcm)).toBe(1234);
  });

  it('ends its output when the last voice finishes, and opens a new one later', async () => {
    const { mixer, outputs } = openMixer();
    mixer.play(constantSource(100, 2), { gain: 1 });
    await collect(outputs[0]);
    expect(mixer.activeVoices).toBe(0);

    mixer.play(constantSource(100, 2), { gain: 1 });
    expect(outputs).toHaveLength(2);
    expect(peak(await collect(outputs[1]))).toBe(100);
  });

  it('fades a voice out and resolves it when stopped', async () => {
    const { mixer, outputs } = openMixer();
    const handle = mixer.play(constantSource(10000, 500), { gain: 1 });
    const reading = collect(outputs[0]);
    handle.stop(100);
    await handle.done;
    const pcm = await reading;

    const firstFrame = Math.abs(pcm.readInt16LE(0));
    const lastAudible = Math.abs(pcm.readInt16LE(FRAME_BYTES * 4));
    expect(lastAudible).toBeLessThan(firstFrame);
    expect(pcm.length).toBeLessThan(FRAME_BYTES * 60);
  });

  it('fades a voice in from silence', async () => {
    const { mixer, outputs } = openMixer();
    mixer.play(constantSource(10000, 30), { gain: 1, fadeInMs: 200 });
    const pcm = await collect(outputs[0]);
    expect(Math.abs(pcm.readInt16LE(0))).toBeLessThan(1500);
    expect(Math.abs(pcm.readInt16LE(FRAME_BYTES * 20))).toBe(10000);
  });

  it('calls stop on the source when a voice is cut', async () => {
    const { mixer } = openMixer();
    let stopped = false;
    const source = constantSource(1, 1000);
    const handle = mixer.play(
      { stream: source.stream, stop: () => (stopped = true) },
      { gain: 1 },
    );
    handle.stop();
    await handle.done;
    expect(stopped).toBe(true);
  });
});
