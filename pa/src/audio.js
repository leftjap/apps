export function computeRmsFrames(samples, sampleRate, frameSec = 0.02) {
  const win = Math.max(1, Math.floor(sampleRate * frameSec));
  const actualFrameSec = win / sampleRate;
  const count = Math.floor(samples.length / win);
  const frames = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    const start = f * win;
    let sum = 0;
    for (let j = 0; j < win; j++) {
      const s = samples[start + j];
      sum += s * s;
    }
    frames[f] = Math.sqrt(sum / win);
  }
  return { frames, frameSec: actualFrameSec, win };
}

function smoothActiveFrames(frames, thresh) {
  const n = frames.length;
  const smooth = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let activeNeighbors = 0;
    const lo = Math.max(0, i - 1);
    const hi = Math.min(n - 1, i + 1);
    for (let k = lo; k <= hi; k++) {
      if (frames[k] >= thresh) activeNeighbors++;
    }
    smooth[i] = activeNeighbors >= 2 ? 1 : 0;
  }
  return smooth;
}

export function trimSilence(samples, sampleRate) {
  if (!samples || samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { hasSpeech: false, startSample: 0, endSample: 0, trimStartSec: 0, trimEndSec: 0, trimmedDurationSec: 0 };
  }
  const { frames, frameSec, win } = computeRmsFrames(samples, sampleRate, 0.02);
  if (frames.length === 0) {
    return { hasSpeech: false, startSample: 0, endSample: 0, trimStartSec: 0, trimEndSec: 0, trimmedDurationSec: 0 };
  }
  const sorted = Float32Array.from(frames).sort();
  const p90 = sorted[Math.floor(sorted.length * 0.9)] || 0;
  const thresh = Math.max(0.008, p90 * 0.14);
  const smooth = smoothActiveFrames(frames, thresh);

  let activeCount = 0;
  for (let i = 0; i < smooth.length; i++) if (smooth[i]) activeCount++;
  const minSpeechFrames = Math.max(1, Math.round(0.3 / frameSec));
  if (activeCount < minSpeechFrames) {
    return { hasSpeech: false, startSample: 0, endSample: 0, trimStartSec: 0, trimEndSec: 0, trimmedDurationSec: 0 };
  }

  let first = 0;
  while (first < smooth.length && !smooth[first]) first++;
  let last = smooth.length - 1;
  while (last > first && !smooth[last]) last--;

  const trimStartSec = Number((first * frameSec).toFixed(2));
  const trimEndSec = Number(((last + 1) * frameSec).toFixed(2));
  const trimmedDurationSec = Number(Math.max(0, trimEndSec - trimStartSec).toFixed(2));
  return {
    hasSpeech: true,
    startSample: first * win,
    endSample: Math.min(samples.length, (last + 1) * win),
    trimStartSec,
    trimEndSec,
    trimmedDurationSec,
  };
}

export function analyzePcm(samples, sampleRate) {
  const validSr = Number.isFinite(sampleRate) && sampleRate > 0;
  const durationSec = samples && validSr ? Number((samples.length / sampleRate).toFixed(2)) : 0;
  const empty = {
    hasSpeech: false,
    durationSec,
    trimmedDurationSec: 0,
    trimStartSec: 0,
    trimEndSec: 0,
    speechRatio: 0,
    pauseCount: 0,
    avgPauseSec: 0,
    maxPauseSec: 0,
    pauses: [],
    endingDropDb: 0,
    rmsTimeline: new Array(120).fill(0),
  };
  if (!samples || samples.length === 0 || !validSr) return empty;

  const { frames, frameSec } = computeRmsFrames(samples, sampleRate, 0.02);
  if (frames.length === 0) return empty;

  const sorted = Float32Array.from(frames).sort();
  const p90 = sorted[Math.floor(sorted.length * 0.9)] || 0;
  const thresh = Math.max(0.008, p90 * 0.14);
  const smooth = smoothActiveFrames(frames, thresh);

  const bins = 120;
  const rmsTimeline = [];
  for (let b = 0; b < bins; b++) {
    const a = Math.floor((b * frames.length) / bins);
    const e = Math.max(a + 1, Math.floor(((b + 1) * frames.length) / bins));
    let m = 0;
    for (let k = a; k < e && k < frames.length; k++) {
      if (frames[k] > m) m = frames[k];
    }
    rmsTimeline.push(Number(Math.min(1, m / Math.max(p90, 0.01)).toFixed(3)));
  }

  let totalActive = 0;
  for (let i = 0; i < smooth.length; i++) if (smooth[i]) totalActive++;
  const minSpeechFrames = Math.max(1, Math.round(0.3 / frameSec));
  if (totalActive < minSpeechFrames) {
    return { ...empty, rmsTimeline };
  }

  let first = 0;
  while (first < smooth.length && !smooth[first]) first++;
  let last = smooth.length - 1;
  while (last > first && !smooth[last]) last--;

  const trimStartSec = Number((first * frameSec).toFixed(2));
  const trimEndSec = Number(((last + 1) * frameSec).toFixed(2));
  const trimmedDurationSec = Number(Math.max(0, trimEndSec - trimStartSec).toFixed(2));

  const pauses = [];
  let inSil = false;
  let silStart = 0;
  let activeCount = 0;
  const activeVals = [];

  for (let i = first; i <= last; i++) {
    if (!smooth[i]) {
      if (!inSil) {
        inSil = true;
        silStart = i;
      }
    } else {
      activeCount++;
      activeVals.push(frames[i]);
      if (inSil) {
        const dur = (i - silStart) * frameSec;
        if (dur >= 0.35) {
          pauses.push({
            startSec: Number((silStart * frameSec).toFixed(2)),
            endSec: Number((i * frameSec).toFixed(2)),
            durationSec: Number(dur.toFixed(2)),
          });
        }
        inSil = false;
      }
    }
  }

  const spanFrames = Math.max(1, last - first + 1);
  const speechRatio = Number(((activeCount / spanFrames) * 100).toFixed(1));
  const pauseCount = pauses.length;
  const avgPauseSec = pauseCount
    ? Number((pauses.reduce((a, p) => a + p.durationSec, 0) / pauseCount).toFixed(2))
    : 0;
  const maxPauseSec = pauseCount
    ? Number(Math.max(...pauses.map((p) => p.durationSec)).toFixed(2))
    : 0;

  let endingDropDb = 0;
  if (activeVals.length >= 20) {
    const mid = activeVals.slice(Math.floor(activeVals.length * 0.2), Math.floor(activeVals.length * 0.8));
    const tail = activeVals.slice(Math.floor(activeVals.length * 0.8));
    const avgMid = mid.reduce((a, v) => a + v, 0) / Math.max(1, mid.length);
    const avgTail = tail.reduce((a, v) => a + v, 0) / Math.max(1, tail.length);
    endingDropDb = Number((20 * Math.log10(Math.max(avgTail, 1e-5) / Math.max(avgMid, 1e-5))).toFixed(1));
  }

  return {
    hasSpeech: true,
    durationSec,
    trimmedDurationSec,
    trimStartSec,
    trimEndSec,
    speechRatio,
    pauseCount,
    avgPauseSec,
    maxPauseSec,
    pauses,
    endingDropDb,
    rmsTimeline,
  };
}

export function compareMetrics(modelMetrics, userMetrics) {
  if (userMetrics?.hasSpeech === false) {
    return { hasSpeech: false, durationRatioPct: null, speedRatioPct: null, pauseDeltaSec: null, countDelta: null };
  }
  const mDur = Number(modelMetrics?.trimmedDurationSec || modelMetrics?.durationSec || 0);
  const uDur = Number(userMetrics?.trimmedDurationSec || userMetrics?.durationSec || 0);
  // durationRatioPct: 110 means user took 10% longer (slower than model)
  const durationRatioPct = mDur > 0 && uDur > 0 ? Math.round((uDur / mDur) * 100) : null;
  const mPause = Number(modelMetrics?.avgPauseSec || 0);
  const uPause = Number(userMetrics?.avgPauseSec || 0);
  const pauseDeltaSec = Number((uPause - mPause).toFixed(2));
  const countDelta = Number(userMetrics?.pauseCount || 0) - Number(modelMetrics?.pauseCount || 0);
  return { hasSpeech: true, durationRatioPct, speedRatioPct: durationRatioPct, pauseDeltaSec, countDelta };
}

function lowPassFirFilter(samples, sampleRate, cutoffHz) {
  const half = 15; // 31-tap Hann-windowed sinc FIR anti-aliasing filter
  const taps = half * 2 + 1;
  const kernel = new Float32Array(taps);
  const fc = cutoffHz / sampleRate;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const n = i - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1));
    kernel[i] = sinc * hann;
    sum += kernel[i];
  }
  for (let i = 0; i < taps; i++) kernel[i] /= sum || 1;

  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const idx = i + k;
      if (idx >= 0 && idx < samples.length) acc += samples[idx] * kernel[k + half];
    }
    out[i] = acc;
  }
  return out;
}

export function encodeMono16kWav(samples, inputSampleRate) {
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new Error(`Invalid inputSampleRate: ${inputSampleRate}`);
  }
  const targetRate = 16000;
  let mono = samples;
  if (inputSampleRate !== targetRate) {
    // Apply anti-aliasing low-pass filter before downsampling to prevent fricative aliasing
    const source = inputSampleRate > targetRate ? lowPassFirFilter(samples, inputSampleRate, 7200) : samples;
    const ratio = inputSampleRate / targetRate;
    const outLen = Math.max(1, Math.round(source.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = source[idx] ?? 0;
      const b = source[Math.min(source.length - 1, idx + 1)] ?? a;
      resampled[i] = a + (b - a) * frac;
    }
    mono = resampled;
  }

  const dataBytes = mono.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const writeAscii = (off, s) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < mono.length; i++) {
    const clamped = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(off, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    off += 2;
  }
  return out;
}

export function buildSegmentsFromPauses(sentences, metrics) {
  const clean = sentences.map((s) => String(s).trim()).filter(Boolean);
  if (!clean.length) return [];
  const start = Number(metrics?.trimStartSec ?? 0);
  const duration = Math.max(0.5, Number(metrics?.durationSec ?? 1));
  const end = Math.max(start + 0.5, Math.min(duration, Number(metrics?.trimEndSec ?? duration)));
  if (clean.length === 1) {
    return [{ index: 0, text: clean[0], start_sec: Number(start.toFixed(2)), end_sec: Number(end.toFixed(2)) }];
  }

  const minStep = Math.min(0.3, (end - start) / (clean.length * 2));
  const totalChars = clean.reduce((a, s) => a + s.replace(/[/\s*]+/g, '').length, 0) || 1;
  const expectedEnds = [];
  let cum = 0;
  for (let i = 0; i < clean.length - 1; i++) {
    cum += clean[i].replace(/[/\s*]+/g, '').length;
    expectedEnds.push(start + ((end - start) * cum) / totalChars);
  }

  const pauses = Array.isArray(metrics?.pauses) ? metrics.pauses : [];
  const splits = [start];
  let prev = start;
  for (let k = 0; k < expectedEnds.length; k++) {
    const exp = expectedEnds[k];
    const remaining = expectedEnds.length - k;
    const lo = k === 0 ? start : (expectedEnds[k - 1] + exp) / 2;
    const hi = k === expectedEnds.length - 1 ? end : (exp + expectedEnds[k + 1]) / 2;
    const maxAllowed = end - minStep * remaining;
    const minBound = Math.max(prev + minStep, lo);
    const maxBound = Math.min(maxAllowed, hi);

    let bestMid = -1;
    let bestScore = Infinity;
    for (const p of pauses) {
      const mid = (p.startSec + p.endSec) / 2;
      if (mid <= minBound || mid >= maxBound) continue;
      const score = Math.abs(mid - exp) - p.durationSec * 1.2;
      if (score < bestScore) {
        bestScore = score;
        bestMid = mid;
      }
    }
    const chosen = bestMid >= 0
      ? Number(bestMid.toFixed(2))
      : Number(Math.max(prev + minStep, Math.min(maxAllowed, exp)).toFixed(2));
    splits.push(chosen);
    prev = chosen;
  }
  splits.push(end);

  return clean.map((text, idx) => {
    const s = Number(Math.max(0, splits[idx] - 0.15).toFixed(2));
    const e = Number(Math.min(duration, Math.max(s + 0.1, splits[idx + 1] + 0.15)).toFixed(2));
    return { index: idx, text, start_sec: s, end_sec: e };
  });
}
