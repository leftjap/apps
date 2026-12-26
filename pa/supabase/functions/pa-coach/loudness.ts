// Scoring-copy loudness match. Linear gain + click-only peak limiter; never touches EQ, noise, or dynamics.
export const TARGET_ACTIVE_RMS_DBFS = -24;
export const PEAK_CEILING_DBFS = -1.5;
export const MAX_GAIN_DB = 24;
export const MAX_ATTENUATION_DB = 12;
const DEADBAND_DB = 0.5;

export interface ScoringLoudness {
  wav: Uint8Array;
  activeRmsDbfs: number;
  gainDb: number;
  limitedPct: number;
  underCompensated: boolean;
}

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);
const fromDb = (d: number) => Math.pow(10, d / 20);

/** Gain-invariant speech level: power mean of 20ms frames within 20dB of the speech reference. */
export function measureActiveRms(frames: Float64Array): number {
  if (!frames.length) return 0;
  const sorted = Float64Array.from(frames).sort();
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const ref = Math.max(at(0.95), at(0.99) * 0.4); // p99 term keeps sparse speech (<5% of frames) measurable
  if (!(ref > 0)) return 0;
  let sum = 0;
  let n = 0;
  for (const f of frames) {
    if (f < ref * 0.1) continue;
    const v = Math.min(f, ref * 2); // clicks must not lower the gain
    sum += v * v;
    n++;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

export function normalizeWavForScoring(bytes: Uint8Array): ScoringLoudness {
  const passthrough = (activeRmsDbfs = -120, underCompensated = false): ScoringLoudness => ({
    wav: bytes,
    activeRmsDbfs,
    gainDb: 0,
    limitedPct: 0,
    underCompensated,
  });
  if (bytes.byteLength < 44) return passthrough();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ' && off + 24 <= bytes.byteLength) {
      format = view.getUint16(off + 8, true);
      channels = view.getUint16(off + 10, true);
      sampleRate = view.getUint32(off + 12, true);
      bits = view.getUint16(off + 22, true);
    } else if (id === 'data') {
      dataOffset = off + 8;
      dataSize = Math.min(size, bytes.byteLength - dataOffset);
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (format !== 1 || bits !== 16 || channels < 1 || channels > 2 || sampleRate < 8000 || dataOffset < 0) return passthrough();

  const total = Math.floor(dataSize / (2 * channels)) * channels; // interleaved samples
  const pcm = new Float32Array(total);
  for (let i = 0; i < total; i++) pcm[i] = view.getInt16(dataOffset + i * 2, true) / 32768;

  const frame = Math.round(sampleRate * 0.02) * channels;
  const frames = new Float64Array(Math.floor(total / frame));
  for (let f = 0; f < frames.length; f++) {
    let sq = 0;
    for (let i = f * frame, e = i + frame; i < e; i++) sq += pcm[i] * pcm[i];
    frames[f] = Math.sqrt(sq / frame);
  }
  const activeDb = Number(toDb(measureActiveRms(frames)).toFixed(1));
  if (activeDb <= -120) return passthrough();
  const wantedDb = TARGET_ACTIVE_RMS_DBFS - activeDb;
  const gainDb = Math.max(-MAX_ATTENUATION_DB, Math.min(MAX_GAIN_DB, wantedDb));
  const underCompensated = wantedDb > MAX_GAIN_DB;
  if (Math.abs(gainDb) < DEADBAND_DB) return passthrough(activeDb, underCompensated);

  const gain = fromDb(gainDb);
  const ceiling = fromDb(PEAK_CEILING_DBFS);

  // Limiter on 1ms blocks: min-filter +-6 blocks, then mean +-5 blocks => reduction never exceeds the ceiling.
  const block = Math.max(1, Math.round(sampleRate * 0.001)) * channels;
  const blocks = Math.ceil(total / block);
  const need = new Float32Array(blocks).fill(1);
  let limitedBlocks = 0;
  for (let b = 0; b < blocks; b++) {
    let peak = 0;
    for (let i = b * block, e = Math.min(total, i + block); i < e; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (peak * gain > ceiling) {
      need[b] = ceiling / (peak * gain);
      limitedBlocks++;
    }
  }
  let env = need;
  if (limitedBlocks) {
    const held = new Float32Array(blocks).fill(1);
    for (let b = 0; b < blocks; b++) {
      if (need[b] >= 1) continue;
      for (let k = Math.max(0, b - 6); k <= Math.min(blocks - 1, b + 6); k++) held[k] = Math.min(held[k], need[b]);
    }
    env = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, b - 5); k <= Math.min(blocks - 1, b + 5); k++) {
        s += held[k];
        n++;
      }
      env[b] = s / n;
    }
  }

  const out = bytes.slice();
  const ov = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < total; i++) {
    const pos = i / block - 0.5;
    const b0 = Math.max(0, Math.min(blocks - 1, Math.floor(pos)));
    const b1 = Math.min(blocks - 1, b0 + 1);
    const g = env[b0] + (env[b1] - env[b0]) * Math.max(0, Math.min(1, pos - b0));
    const v = Math.round(pcm[i] * gain * g * 32768);
    ov.setInt16(dataOffset + i * 2, Math.max(-32768, Math.min(32767, v)), true);
  }
  return {
    wav: out,
    activeRmsDbfs: activeDb,
    gainDb: Number(gainDb.toFixed(1)),
    limitedPct: Number(((limitedBlocks / Math.max(1, blocks)) * 100).toFixed(3)),
    underCompensated,
  };
}
