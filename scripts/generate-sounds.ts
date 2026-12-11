import { execFile } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { STARTER_PACK } from '../src/library/starter-pack';

/**
 * Renders the built-in starter pack into ASSETS_DIR/sounds as Ogg/Opus.
 * Run once after cloning (needs FFmpeg); the Docker build runs it for you.
 */

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const outputDir = path.resolve(process.env.ASSETS_DIR ?? './assets', 'sounds');

/** Loudness targets, so nothing in the pack startles or disappears. */
const ONESHOT_PEAK_DB = -4;
const LOOP_MEAN_DB = -27;
const LOOP_PEAK_CEILING_DB = -5;

const measure = async (
  graph: string,
  seconds: number,
): Promise<{ mean: number; max: number }> => {
  const { stderr } = await run(ffmpeg, [
    '-hide_banner',
    '-f',
    'lavfi',
    '-i',
    graph,
    '-t',
    String(seconds),
    '-af',
    'volumedetect',
    '-f',
    'null',
    '-',
  ]);
  const read = (label: string): number => {
    const match = new RegExp(`${label}: (-?[0-9.]+) dB`).exec(stderr);
    if (match === null) {
      throw new Error(`FFmpeg did not report ${label}.`);
    }

    return Number(match[1]);
  };

  return { mean: read('mean_volume'), max: read('max_volume') };
};

const main = async (): Promise<void> => {
  await mkdir(outputDir, { recursive: true });

  for (const spec of STARTER_PACK) {
    const target = path.join(outputDir, `${spec.slug}.ogg`);
    const level = await measure(spec.graph, spec.seconds);
    const gain =
      spec.kind === 'loop'
        ? Math.min(
            LOOP_MEAN_DB - level.mean,
            LOOP_PEAK_CEILING_DB - level.max + 6,
          )
        : ONESHOT_PEAK_DB - level.max;
    const filters = [`volume=${gain.toFixed(2)}dB`];
    filters.push(
      `alimiter=limit=${spec.kind === 'loop' ? 0.56 : 0.8}:level=disabled`,
    );

    await run(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      spec.graph,
      '-t',
      String(spec.seconds),
      '-af',
      filters.join(','),
      '-ac',
      '2',
      '-ar',
      '48000',
      '-c:a',
      'libopus',
      '-b:a',
      spec.kind === 'loop' ? '80k' : '64k',
      target,
    ]);
    const { size } = await stat(target);
    console.log(
      `${spec.slug.padEnd(14)} ${(size / 1024).toFixed(0).padStart(5)} KB  ${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB`,
    );
  }

  console.log(`Rendered ${STARTER_PACK.length} sounds into ${outputDir}`);
};

main().catch((error: unknown) => {
  console.error('Could not render the starter pack. Is FFmpeg installed?');
  console.error(error);
  process.exit(1);
});
