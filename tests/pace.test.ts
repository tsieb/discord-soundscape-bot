import { describe, expect, it } from 'vitest';
import {
  compileCurve,
  describePace,
  formatGap,
  PACE_PRESETS,
  presetSetting,
  sampleGapSeconds,
  validateCurve,
} from '../src/domain/pace';

describe('pace curves', () => {
  it('accepts every built-in preset', () => {
    for (const preset of PACE_PRESETS) {
      expect(validateCurve(preset.points)).toEqual({ ok: true });
    }
  });

  it('rejects curves that cannot be sampled', () => {
    expect(validateCurve([{ t: 0, d: 1 }]).ok).toBe(false);
    expect(
      validateCurve([
        { t: 5, d: 1 },
        { t: 5, d: 1 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCurve([
        { t: 0, d: 0 },
        { t: 5, d: 0 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCurve([
        { t: 0, d: -1 },
        { t: 5, d: 1 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCurve([
        { t: 0, d: 1 },
        { t: 99999, d: 1 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCurve([
        { t: 0, d: Number.NaN },
        { t: 5, d: 1 },
      ]).ok,
    ).toBe(false);
  });

  it('samples a flat curve uniformly across its range', () => {
    const curve = compileCurve([
      { t: 30, d: 1 },
      { t: 300, d: 1 },
    ]);
    expect(sampleGapSeconds(curve, 0)).toBe(30);
    expect(sampleGapSeconds(curve, 0.5)).toBeCloseTo(165);
    expect(sampleGapSeconds(curve, 1)).toBe(300);
  });

  it('never samples from a region with zero density', () => {
    const curve = compileCurve([
      { t: 0, d: 1 },
      { t: 10, d: 0 },
      { t: 100, d: 0 },
      { t: 110, d: 1 },
    ]);
    for (let step = 0; step <= 100; step += 1) {
      const gap = sampleGapSeconds(curve, step / 100);
      expect(gap <= 10 || gap >= 100).toBe(true);
    }
  });

  it('keeps samples inside the curve for every preset', () => {
    for (const preset of PACE_PRESETS) {
      const curve = compileCurve(preset.points);
      const first = preset.points[0].t;
      const last = preset.points[preset.points.length - 1].t;
      for (let step = 0; step <= 50; step += 1) {
        const gap = sampleGapSeconds(curve, step / 50);
        expect(gap).toBeGreaterThanOrEqual(first);
        expect(gap).toBeLessThanOrEqual(last);
      }
    }
  });

  it('describes a pace in plain words', () => {
    expect(describePace(presetSetting('heartbeat'))).toBe(
      'Heartbeat, a sound about every 60s',
    );
    expect(formatGap(200)).toBe('3.3 min');
    expect(formatGap(900)).toBe('15 min');
  });
});
