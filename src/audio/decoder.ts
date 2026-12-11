import { spawn } from 'node:child_process';
import * as logger from '../util/logger';
import { PcmSource } from './mixer';

export interface DecodeOptions {
  /** Repeat the file forever (for beds). */
  readonly loop: boolean;
}

export type Decoder = (filePath: string, options: DecodeOptions) => PcmSource;

/** Decode any audio file to the mixer's PCM format with an FFmpeg child process. */
export const createFfmpegDecoder = (ffmpegPath: string): Decoder => {
  return (filePath, options) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (options.loop) {
      args.push('-stream_loop', '-1');
    }

    args.push(
      '-i',
      filePath,
      '-vn',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    );

    const child = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) {
        stderr += chunk.toString();
      }
    });
    child.once('error', (error) => {
      logger.error(`Could not start FFmpeg for ${filePath}.`, error);
      child.stdout.destroy();
    });
    child.once('exit', (code) => {
      if (code !== null && code !== 0 && stderr !== '') {
        logger.warn(
          `FFmpeg exited with ${code} for ${filePath}: ${stderr.trim()}`,
        );
      }
    });

    return {
      stream: child.stdout,
      stop: (): void => {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGKILL');
        }
      },
    };
  };
};
