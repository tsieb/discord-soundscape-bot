import { execFile } from 'node:child_process';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Container formats we are willing to hand to FFmpeg. Anything else is refused. */
const ALLOWED_FORMATS = new Set([
  'mp3',
  'wav',
  'ogg',
  'flac',
  'matroska',
  'webm',
  'mov',
  'mp4',
  'm4a',
  'aac',
  'aiff',
]);

export const ACCEPTED_EXTENSIONS = [
  '.mp3',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.flac',
  '.webm',
  '.m4a',
  '.aac',
  '.aiff',
] as const;

export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

export interface ImportedAudio {
  readonly durationMs: number;
  readonly sizeBytes: number;
}

export interface MediaTools {
  /** Validate an upload and write a normalised Ogg/Opus copy to `targetPath`. */
  importAudio(
    data: Buffer,
    targetPath: string,
    maxSeconds: number,
  ): Promise<ImportedAudio>;
  probeDurationMs(filePath: string): Promise<number>;
}

interface ProbeResult {
  format?: { format_name?: string; duration?: string };
  streams?: { codec_type?: string }[];
}

export const createMediaTools = (
  ffmpegPath: string,
  ffprobePath: string,
): MediaTools => {
  const probe = async (filePath: string): Promise<ProbeResult> => {
    try {
      const { stdout } = await run(
        ffprobePath,
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-show_entries',
          'format=format_name,duration:stream=codec_type',
          '-of',
          'json',
          filePath,
        ],
        { timeout: 20_000 },
      );
      return JSON.parse(stdout) as ProbeResult;
    } catch {
      throw new MediaError('That file is not audio I can read.');
    }
  };

  const probeDurationMs = async (filePath: string): Promise<number> => {
    const result = await probe(filePath);
    const seconds = Number(result.format?.duration);
    return Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
  };

  // Transcodes run one at a time so a burst of uploads cannot starve playback.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  };

  const importAudio = (
    data: Buffer,
    targetPath: string,
    maxSeconds: number,
  ): Promise<ImportedAudio> => {
    return enqueue(async () => {
      const scratch = path.join(
        os.tmpdir(),
        `soundscape-upload-${randomBytes(8).toString('hex')}`,
      );
      await writeFile(scratch, data, { mode: 0o600 });

      try {
        const info = await probe(scratch);
        const formats = (info.format?.format_name ?? '').split(',');
        if (!formats.some((format) => ALLOWED_FORMATS.has(format))) {
          throw new MediaError(
            'That file type is not supported. Try MP3, WAV, OGG, FLAC, M4A or WebM.',
          );
        }

        if (
          info.streams?.some((stream) => stream.codec_type === 'audio') !== true
        ) {
          throw new MediaError('That file has no audio in it.');
        }

        const seconds = Number(info.format?.duration);
        if (Number.isFinite(seconds) && seconds > maxSeconds + 0.5) {
          throw new MediaError(
            `That sound is ${Math.round(seconds)}s long. The limit here is ${maxSeconds}s.`,
          );
        }

        await mkdir(path.dirname(targetPath), { recursive: true });
        try {
          await run(
            ffmpegPath,
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-nostdin',
              '-y',
              '-protocol_whitelist',
              'file',
              '-i',
              scratch,
              '-vn',
              '-map_metadata',
              '-1',
              '-t',
              String(maxSeconds),
              '-ac',
              '2',
              '-ar',
              '48000',
              '-c:a',
              'libopus',
              '-b:a',
              '96k',
              '-f',
              'ogg',
              targetPath,
            ],
            { timeout: 120_000 },
          );
        } catch {
          await rm(targetPath, { force: true });
          throw new MediaError(
            'That file could not be converted. It may be damaged.',
          );
        }

        const durationMs = await probeDurationMs(targetPath);
        if (durationMs <= 0) {
          await rm(targetPath, { force: true });
          throw new MediaError('That file came out empty after conversion.');
        }

        const { size } = await stat(targetPath);
        return { durationMs, sizeBytes: size };
      } finally {
        await rm(scratch, { force: true });
      }
    });
  };

  return { importAudio, probeDurationMs };
};
