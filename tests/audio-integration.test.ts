import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StreamType, createAudioResource } from '@discordjs/voice';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFfmpegDecoder } from '../src/audio/decoder';
import { createMediaTools, MediaError } from '../src/audio/media';
import { FRAME_BYTES, Mixer } from '../src/audio/mixer';
import type { Readable } from 'node:stream';

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';

const hasFfmpeg = ((): boolean => {
  try {
    execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' });
    execFileSync(ffprobe, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// These run the real pipeline: FFmpeg in, mixer, Opus packets out. They are
// skipped on machines without FFmpeg.
describe.skipIf(!hasFfmpeg)('audio pipeline with real FFmpeg', () => {
  let dir: string;
  let wav: Buffer;
  const media = createMediaTools(ffmpeg, ffprobe);

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'soundscape-audio-'));
    wav = execFileSync(
      ffmpeg,
      [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:d=0.5',
        '-f',
        'wav',
        'pipe:1',
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('converts an upload to Ogg/Opus and measures it', async () => {
    const target = path.join(dir, 'a', 'tone.ogg');
    const imported = await media.importAudio(wav, target, 60);
    expect(imported.durationMs).toBeGreaterThan(400);
    expect(imported.durationMs).toBeLessThan(700);
    expect(imported.sizeBytes).toBeGreaterThan(500);
  });

  it('refuses files that are not audio, or are too long', async () => {
    await expect(
      media.importAudio(
        Buffer.from('this is a text file'),
        path.join(dir, 'b.ogg'),
        60,
      ),
    ).rejects.toThrow(MediaError);
    const long = execFileSync(
      ffmpeg,
      [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:d=3',
        '-f',
        'wav',
        'pipe:1',
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
    await expect(
      media.importAudio(long, path.join(dir, 'c.ogg'), 1),
    ).rejects.toThrow(/limit here is 1s/);
  });

  it('decodes, mixes and encodes to Opus packets Discord can play', async () => {
    const target = path.join(dir, 'tone.ogg');
    await media.importAudio(wav, target, 60);

    const decode = createFfmpegDecoder(ffmpeg);
    const outputs: Readable[] = [];
    const mixer = new Mixer((stream) => outputs.push(stream), 1);
    const handle = mixer.play(decode(target, { loop: false }), { gain: 1 });

    const resource = createAudioResource(outputs[0], {
      inputType: StreamType.Raw,
    });
    let packets = 0;
    let bytes = 0;
    await new Promise<void>((resolve, reject) => {
      resource.playStream.on('data', (packet: Buffer) => {
        packets += 1;
        bytes += packet.length;
      });
      resource.playStream.once('end', resolve);
      resource.playStream.once('error', reject);
    });
    await handle.done;

    // Half a second of audio is 25 frames of 20 ms, plus the mixer's short tail.
    expect(packets).toBeGreaterThanOrEqual(25);
    expect(packets).toBeLessThan(60);
    // A real tone compresses to far more than Opus silence (3 bytes a frame).
    expect(bytes / packets).toBeGreaterThan(20);
  });

  it('loops a bed until it is stopped, then kills the decoder', async () => {
    const target = path.join(dir, 'loop.ogg');
    await media.importAudio(wav, target, 60);
    const decode = createFfmpegDecoder(ffmpeg);
    const outputs: Readable[] = [];
    const mixer = new Mixer((stream) => outputs.push(stream), 1);
    const handle = mixer.play(decode(target, { loop: true }), { gain: 1 });

    let frames = 0;
    for await (const chunk of outputs[0]) {
      frames += (chunk as Buffer).length / FRAME_BYTES;
      // 0.5 s of source is 25 frames; going well past that proves it looped.
      if (frames >= 90) {
        handle.stop();
      }
    }
    await handle.done;
    expect(frames).toBeGreaterThanOrEqual(90);
  });
});
