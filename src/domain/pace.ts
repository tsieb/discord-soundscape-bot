import { CurvePoint, PaceCurve, PaceSetting } from '../types';

/**
 * Pace curves describe how long the silence between two timeline sounds is.
 * A curve is a piecewise-linear density over gap length (seconds); sampling it
 * gives the next gap. Tall regions are likely gaps, flat-zero regions never
 * happen.
 */

export interface PacePreset {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly points: PaceCurve;
}

export const PACE_PRESETS: readonly PacePreset[] = [
  {
    name: 'ambient',
    label: 'Ambient',
    description:
      'Mostly one to four minutes of quiet, with the odd quick pair.',
    points: [
      { t: 0, d: 0.6 },
      { t: 5, d: 1.0 },
      { t: 10, d: 0.05 },
      { t: 20, d: 0.01 },
      { t: 30, d: 0.2 },
      { t: 60, d: 4.0 },
      { t: 120, d: 6.0 },
      { t: 240, d: 3.5 },
      { t: 480, d: 1.0 },
    ],
  },
  {
    name: 'bursty',
    label: 'Bursty',
    description: 'Sounds arrive in clusters, seconds apart, then a short lull.',
    points: [
      { t: 0, d: 2.8 },
      { t: 3, d: 3.4 },
      { t: 8, d: 2.4 },
      { t: 15, d: 1.0 },
      { t: 30, d: 0.9 },
      { t: 45, d: 0.5 },
      { t: 90, d: 0.15 },
    ],
  },
  {
    name: 'sparse',
    label: 'Sparse',
    description: 'Long silences. A sound every five to ten minutes.',
    points: [
      { t: 0, d: 0.02 },
      { t: 30, d: 0.02 },
      { t: 60, d: 0.08 },
      { t: 120, d: 0.7 },
      { t: 240, d: 2.0 },
      { t: 420, d: 2.4 },
      { t: 600, d: 1.8 },
      { t: 900, d: 0.6 },
    ],
  },
  {
    name: 'heartbeat',
    label: 'Heartbeat',
    description: 'A steady rhythm: about one sound a minute.',
    points: [
      { t: 30, d: 0.05 },
      { t: 45, d: 0.8 },
      { t: 60, d: 2.5 },
      { t: 75, d: 0.8 },
      { t: 90, d: 0.05 },
    ],
  },
  {
    name: 'steady',
    label: 'Steady',
    description: 'Evenly spread: anywhere from thirty seconds to five minutes.',
    points: [
      { t: 30, d: 1 },
      { t: 300, d: 1 },
    ],
  },
];

export const DEFAULT_PACE_PRESET = 'ambient';
export const MAX_CURVE_POINTS = 24;
export const MAX_CURVE_SECONDS = 3600;

export const getPacePreset = (name: string): PacePreset | undefined => {
  return PACE_PRESETS.find((preset) => preset.name === name);
};

export const presetSetting = (name: string): PaceSetting => {
  const preset = getPacePreset(name) ?? PACE_PRESETS[0];
  return {
    preset: preset.name,
    points: preset.points.map((point) => ({ ...point })),
  };
};

export type CurveValidationResult = { ok: true } | { ok: false; error: string };

export const validateCurve = (points: PaceCurve): CurveValidationResult => {
  if (!Array.isArray(points) || points.length < 2) {
    return { ok: false, error: 'A pace curve needs at least 2 points.' };
  }

  if (points.length > MAX_CURVE_POINTS) {
    return {
      ok: false,
      error: `A pace curve can have at most ${MAX_CURVE_POINTS} points.`,
    };
  }

  for (let index = 0; index < points.length; index += 1) {
    const point: CurvePoint = points[index];
    if (
      typeof point !== 'object' ||
      point === null ||
      !Number.isFinite(point.t) ||
      !Number.isFinite(point.d)
    ) {
      return { ok: false, error: `Point ${index + 1} is not a number pair.` };
    }

    if (point.t < 0 || point.t > MAX_CURVE_SECONDS) {
      return {
        ok: false,
        error: `Point ${index + 1} must sit between 0 and ${MAX_CURVE_SECONDS} seconds.`,
      };
    }

    if (point.d < 0) {
      return { ok: false, error: `Point ${index + 1} has a negative height.` };
    }

    if (index > 0 && point.t <= points[index - 1].t) {
      return {
        ok: false,
        error: `Point ${index + 1} must come later than the point before it.`,
      };
    }
  }

  if (!points.some((point) => point.d > 0)) {
    return { ok: false, error: 'At least one point must be above zero.' };
  }

  return { ok: true };
};

export interface CompiledCurve {
  readonly t: number[];
  readonly d: number[];
  readonly cdf: number[];
  readonly totalArea: number;
}

export const compileCurve = (points: PaceCurve): CompiledCurve => {
  const validation = validateCurve(points);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const cumulative: number[] = [0];
  let totalArea = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    totalArea += (right.t - left.t) * (left.d + right.d) * 0.5;
    cumulative.push(totalArea);
  }

  return {
    t: points.map((point) => point.t),
    d: points.map((point) => point.d),
    cdf: cumulative.map((area) => area / totalArea),
    totalArea,
  };
};

/** Draw a gap length in seconds from a compiled curve (inverse-CDF sampling). */
export const sampleGapSeconds = (
  curve: CompiledCurve,
  random: number = Math.random(),
): number => {
  const target = Math.min(Math.max(random, 0), 1);
  const last = curve.cdf.length - 1;
  if (target <= 0) {
    return curve.t[0];
  }

  if (target >= 1) {
    return curve.t[last];
  }

  let low = 0;
  let high = last;
  while (low < high - 1) {
    const middle = Math.floor((low + high) / 2);
    if (curve.cdf[middle] <= target) {
      low = middle;
    } else {
      high = middle;
    }
  }

  const leftTime = curve.t[low];
  const width = curve.t[low + 1] - leftTime;
  const leftDensity = curve.d[low];
  const slope = (curve.d[low + 1] - leftDensity) / width;
  const targetArea = (target - curve.cdf[low]) * curve.totalArea;

  if (Math.abs(slope) < Number.EPSILON) {
    return leftDensity <= 0 ? leftTime : leftTime + targetArea / leftDensity;
  }

  const discriminant = leftDensity * leftDensity + 2 * slope * targetArea;
  if (discriminant <= 0) {
    return leftTime;
  }

  const offset = (-leftDensity + Math.sqrt(discriminant)) / slope;
  return leftTime + Math.min(Math.max(offset, 0), width);
};

/** Gap length (seconds) below which `quantile` of all gaps fall. */
export const gapQuantile = (curve: CompiledCurve, quantile: number): number => {
  return sampleGapSeconds(curve, quantile);
};

export const describePace = (setting: PaceSetting): string => {
  const compiled = compileCurve(setting.points);
  const median = gapQuantile(compiled, 0.5);
  const label = getPacePreset(setting.preset)?.label ?? 'Custom';
  return `${label}, a sound about every ${formatGap(median)}`;
};

export const formatGap = (seconds: number): string => {
  if (seconds < 90) {
    return `${Math.max(1, Math.round(seconds))}s`;
  }

  const minutes = seconds / 60;
  return minutes < 10
    ? `${minutes.toFixed(1).replace(/\.0$/, '')} min`
    : `${Math.round(minutes)} min`;
};
