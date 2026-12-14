import { findAlignment, SYNC_SAMPLE_RATE } from '../../utils/audio-sync.js';

function noise(seconds: number, seed: number): Float32Array {
  let s = seed;
  const out = new Float32Array(Math.round(seconds * SYNC_SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = s / 0xffffffff - 0.5;
  }
  return out;
}

describe('findAlignment', () => {
  it('locates a clip inside a longer recording', () => {
    const ref = noise(60, 1);
    const probe = ref.slice(Math.round(12.5 * SYNC_SAMPLE_RATE), Math.round(22.5 * SYNC_SAMPLE_RATE));
    const r = findAlignment(ref, probe);
    expect(r.offsetSeconds).toBeCloseTo(12.5, 3);
    expect(r.confidence).toBeGreaterThan(0.9);
  });

  it('reports low confidence when the clip is not present', () => {
    const r = findAlignment(noise(60, 1), noise(10, 2));
    expect(r.confidence).toBeLessThan(0.2);
  });

  it('rejects silent and too-short clips', () => {
    expect(() => findAlignment(noise(30, 1), new Float32Array(SYNC_SAMPLE_RATE * 5))).toThrow(/silent/);
    expect(() => findAlignment(noise(30, 1), new Float32Array(100))).toThrow(/too short/);
  });
});
