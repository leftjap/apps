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

function encodeBytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function decodeRms50ms(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  try {
    const bin = atob(b64);
    const out = new Float32Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i) / 255;
    }
    return out;
  } catch {
    return null;
  }
}

export function computeRms50msBase64(samples, sampleRate, p90Ref = 0) {
  if (!samples || !samples.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return '';
  const { frames } = computeRmsFrames(samples, sampleRate, 0.05);
  if (!frames.length) return '';
  let norm = p90Ref;
  if (!(norm > 0)) {
    const sorted = Float32Array.from(frames).sort();
    norm = sorted[Math.floor(sorted.length * 0.9)] || 0;
  }
  const denom = Math.max(norm, 0.01);
  const bytes = new Uint8Array(Math.min(frames.length, 4000)); // up to 200s
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.max(0, Math.min(255, Math.round((frames[i] / denom) * 255)));
  }
  return encodeBytesToBase64(bytes);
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
    rms50ms: '',
  };
  if (!samples || samples.length === 0 || !validSr) return empty;

  const { frames, frameSec } = computeRmsFrames(samples, sampleRate, 0.02);
  if (frames.length === 0) return empty;

  const sorted = Float32Array.from(frames).sort();
  const p90 = sorted[Math.floor(sorted.length * 0.9)] || 0;
  const thresh = Math.max(0.008, p90 * 0.14);
  const smooth = smoothActiveFrames(frames, thresh);
  const rms50ms = computeRms50msBase64(samples, sampleRate, p90);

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
    return { ...empty, rmsTimeline, rms50ms };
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
    rms50ms,
  };
}

function extractActiveTimeline(timeline, durationSec, trimStartSec, trimEndSec, targetBins = 60) {
  const arr = Array.isArray(timeline) && timeline.length ? timeline : [];
  if (!arr.length) return new Array(targetBins).fill(0);
  const dur = Number(durationSec) || 0;
  let sIdx = 0;
  let eIdx = arr.length;
  if (dur > 0 && Number.isFinite(trimStartSec) && Number.isFinite(trimEndSec) && trimEndSec > trimStartSec) {
    sIdx = Math.max(0, Math.min(arr.length - 1, Math.floor((trimStartSec / dur) * arr.length)));
    eIdx = Math.max(sIdx + 1, Math.min(arr.length, Math.ceil((trimEndSec / dur) * arr.length)));
  }
  const span = eIdx - sIdx;
  const out = new Array(targetBins);
  for (let i = 0; i < targetBins; i++) {
    const pos = sIdx + ((i + 0.5) * span) / targetBins;
    const lo = Math.max(sIdx, Math.min(eIdx - 1, Math.floor(pos)));
    const hi = Math.max(sIdx, Math.min(eIdx - 1, Math.ceil(pos)));
    const frac = pos - lo;
    const a = Number(arr[lo] || 0);
    const b = Number(arr[hi] || 0);
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function sliceWaveBars(timeline, totalDurationSec, startSec, endSec, barCount = 36) {
  const arr = Array.isArray(timeline) && timeline.length ? timeline : [];
  const count = Math.max(4, Math.floor(barCount) || 36);
  if (!arr.length || !Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return new Array(count).fill(0);
  }
  const s = Math.max(0, Math.min(totalDurationSec, Number(startSec) || 0));
  const e = Math.max(s + 0.05, Math.min(totalDurationSec, Number(endSec) || totalDurationSec));
  const sFrac = s / totalDurationSec;
  const eFrac = e / totalDurationSec;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const f0 = sFrac + ((eFrac - sFrac) * i) / count;
    const f1 = sFrac + ((eFrac - sFrac) * (i + 1)) / count;
    const a = Math.max(0, Math.min(arr.length - 1, Math.floor(f0 * arr.length)));
    const b = Math.max(a + 1, Math.min(arr.length, Math.ceil(f1 * arr.length)));
    let peak = 0;
    for (let k = a; k < b; k++) {
      const v = Number(arr[k] || 0);
      if (v > peak) peak = v;
    }
    out[i] = Number(Math.max(0, Math.min(1, peak)).toFixed(3));
  }
  return out;
}

export function sliceWaveBarsFromMetrics(metrics, startSec, endSec, barCount = 32) {
  const count = Math.max(4, Math.floor(barCount) || 32);
  const r50 = decodeRms50ms(metrics?.rms50ms);
  if (r50 && r50.length >= 4) {
    const totalDur = r50.length * 0.05;
    const s = Math.max(0, Math.min(totalDur, Number(startSec) || 0));
    const e = Math.max(s + 0.05, Math.min(totalDur, Number(endSec) || totalDur));
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const t0 = s + ((e - s) * i) / count;
      const t1 = s + ((e - s) * (i + 1)) / count;
      const a = Math.max(0, Math.min(r50.length - 1, Math.floor(t0 / 0.05)));
      const b = Math.max(a + 1, Math.min(r50.length, Math.ceil(t1 / 0.05)));
      let peak = 0;
      for (let k = a; k < b; k++) {
        if (r50[k] > peak) peak = r50[k];
      }
      out[i] = Number(Math.max(0, Math.min(1, peak)).toFixed(3));
    }
    return out;
  }
  const dur = Number(metrics?.durationSec || 0);
  return sliceWaveBars(metrics?.rmsTimeline, dur, startSec, endSec, count);
}

function pearsonDbSimilarity(arrA, arrB) {
  const n = Math.min(arrA.length, arrB.length);
  if (n < 4) return null;
  const dbA = new Float64Array(n);
  const dbB = new Float64Array(n);
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    dbA[i] = 20 * Math.log10(Math.max(0.02, Number(arrA[i]) || 0));
    dbB[i] = 20 * Math.log10(Math.max(0.02, Number(arrB[i]) || 0));
    meanA += dbA[i];
    meanB += dbB[i];
  }
  meanA /= n;
  meanB /= n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = dbA[i] - meanA;
    const db = dbB[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  const denom = Math.sqrt(varA * varB);
  if (denom <= 1e-6) {
    // Both very flat or identical constant curves
    const diffStd = Math.abs(Math.sqrt(varA / n) - Math.sqrt(varB / n));
    return Math.max(0, Math.min(100, Math.round(85 - diffStd * 5)));
  }
  const r = Math.max(-1, Math.min(1, cov / denom)); // -1..1
  // Map r: 1.0 -> 100%, 0.5 -> 80%, 0.0 -> 58%, -1.0 -> 15%
  const corrPct = Math.round(58 + r * 42);
  // Also compare dynamic range (std in dB)
  const stdA = Math.sqrt(varA / n);
  const stdB = Math.sqrt(varB / n);
  const dynPenalty = Math.min(15, Math.round(Math.abs(stdA - stdB) * 1.6));
  return Math.max(0, Math.min(100, corrPct - dynPenalty));
}

export function computeSegmentVolumeSimilarity(modelMetrics, userMetrics, segments = [], alignments = []) {
  const drop = Number(userMetrics?.endingDropDb || 0);
  const stabilityLabel = drop < -4.5 ? '후반 크게 약해짐' : drop < -2.5 ? '후반 약간 약해짐' : '끝까지 안정적';
  if (userMetrics?.hasSpeech === false) {
    return { similarityPct: 0, stabilityLabel, isEstimated: false, isShortRef: false };
  }
  const uTrimDur = Number(userMetrics?.trimmedDurationSec || userMetrics?.durationSec || 0);
  const isShortRef = uTrimDur > 0 && uTrimDur < 1.5;

  // 1) Preferred: segment-by-segment weighted Pearson similarity on spoken segments
  const spoken = Array.isArray(alignments)
    ? alignments.filter((a) => a && a.spoken && Number(a.user_end_sec) > Number(a.user_start_sec) + 0.1)
    : [];
  if (spoken.length && Array.isArray(segments) && segments.length) {
    let weightedSum = 0;
    let totalWeight = 0;
    for (const a of spoken) {
      const seg = segments[Number(a.segment_index)];
      if (!seg || seg.start_sec == null || seg.end_sec == null) continue;
      const mS = Number(seg.start_sec);
      const mE = Number(seg.end_sec);
      if (!(mE > mS + 0.1)) continue;
      const mBars = sliceWaveBarsFromMetrics(modelMetrics, mS, mE, 32);
      const uBars = sliceWaveBarsFromMetrics(userMetrics, Number(a.user_start_sec), Number(a.user_end_sec), 32);
      const sim = pearsonDbSimilarity(mBars, uBars);
      if (sim !== null) {
        const w = Math.max(0.5, mE - mS);
        weightedSum += sim * w;
        totalWeight += w;
      }
    }
    if (totalWeight > 0) {
      const dropPenalty = spoken.length >= 3 && drop < -2.5 ? Math.min(12, Math.round(Math.abs(drop + 2.5) * 3)) : 0;
      const pct = Math.max(0, Math.min(100, Math.round(weightedSum / totalWeight) - dropPenalty));
      return { similarityPct: pct, stabilityLabel, isEstimated: false, isShortRef };
    }
  }

  // 2) Fallback (loading preview or no alignments): match equal length window from model start for partial, or full trimmed for full
  const mTrimStart = Number(modelMetrics?.trimStartSec || 0);
  const mTrimEnd = Number(modelMetrics?.trimEndSec || modelMetrics?.durationSec || 0);
  const mTrimDur = Math.max(0, mTrimEnd - mTrimStart);
  const uTrimStart = Number(userMetrics?.trimStartSec || 0);
  const uTrimEnd = Number(userMetrics?.trimEndSec || userMetrics?.durationSec || 0);
  const isPartial = mTrimDur >= 10 && uTrimDur > 0 && uTrimDur < mTrimDur * 0.45;
  const targetMEnd = isPartial ? Math.min(mTrimEnd, mTrimStart + Math.max(1.5, uTrimDur)) : mTrimEnd;

  const mBars = sliceWaveBarsFromMetrics(modelMetrics, mTrimStart, targetMEnd, 48);
  const uBars = sliceWaveBarsFromMetrics(userMetrics, uTrimStart, uTrimEnd, 48);
  const sim = pearsonDbSimilarity(mBars, uBars);
  const dropPenalty = !isPartial && drop < -2.5 ? Math.min(12, Math.round(Math.abs(drop + 2.5) * 3)) : 0;
  return {
    similarityPct: sim !== null ? Math.max(0, Math.min(100, sim - dropPenalty)) : 0,
    stabilityLabel,
    isEstimated: isPartial,
    isShortRef,
  };
}

export function computeVolumeSimilarity(modelMetrics, userMetrics) {
  const drop = Number(userMetrics?.endingDropDb || 0);
  const stabilityLabel = drop < -4.5 ? '후반 크게 약해짐' : drop < -2.5 ? '후반 약간 약해짐' : '끝까지 안정적';
  const mLine = extractActiveTimeline(
    modelMetrics?.rmsTimeline,
    modelMetrics?.durationSec,
    modelMetrics?.trimStartSec,
    modelMetrics?.trimEndSec,
    60,
  );
  const uLine = extractActiveTimeline(
    userMetrics?.rmsTimeline,
    userMetrics?.durationSec,
    userMetrics?.trimStartSec,
    userMetrics?.trimEndSec,
    60,
  );
  const sim = pearsonDbSimilarity(mLine, uLine);
  const dropPenalty = drop < -2.5 ? Math.min(15, Math.round(Math.abs(drop + 2.5) * 3)) : 0;
  return {
    similarityPct: sim !== null ? Math.max(0, Math.min(100, sim - dropPenalty)) : 0,
    stabilityLabel,
  };
}

export function compareMetrics(modelMetrics, userMetrics) {
  if (userMetrics?.hasSpeech === false) {
    return {
      hasSpeech: false,
      isPartial: false,
      durationRatioPct: null,
      speedRatioPct: null,
      pauseDeltaSec: null,
      countDelta: null,
      volumeSimilarityPct: null,
      volumeStabilityLabel: '음성 없음',
      speedSimilarityPct: null,
      pauseSimilarityPct: null,
    };
  }
  const mDur = Number(modelMetrics?.trimmedDurationSec || modelMetrics?.durationSec || 0);
  const uDur = Number(userMetrics?.trimmedDurationSec || userMetrics?.durationSec || 0);
  const isPartial = mDur >= 15 && uDur > 0 && uDur < mDur * 0.35;
  // durationRatioPct: 110 means user took 10% longer (slower than model)
  const durationRatioPct = mDur > 0 && uDur > 0 ? Math.round((uDur / mDur) * 100) : null;
  const mPause = Number(modelMetrics?.avgPauseSec || 0);
  const uPause = Number(userMetrics?.avgPauseSec || 0);
  const pauseDeltaSec = Number((uPause - mPause).toFixed(2));
  const mCount = Number(modelMetrics?.pauseCount || 0);
  const uCount = Number(userMetrics?.pauseCount || 0);
  const countDelta = uCount - mCount;

  const vol = computeVolumeSimilarity(modelMetrics, userMetrics);
  const volumeSimilarityPct = isPartial ? null : vol.similarityPct;
  const speedSimilarityPct =
    !isPartial && durationRatioPct !== null
      ? Math.max(20, Math.min(100, Math.round(100 - Math.abs(durationRatioPct - 100) * 1.4)))
      : null;

  let pauseSimilarityPct = null;
  if (!isPartial && (mCount > 0 || uCount > 0)) {
    const countDiffRatio = mCount > 0 ? Math.abs(uCount - mCount) / mCount : 1;
    const lenDiffRatio = mPause > 0 ? Math.abs(uPause - mPause) / mPause : 0;
    const score = Math.round(100 - Math.min(80, countDiffRatio * 45 + lenDiffRatio * 45));
    pauseSimilarityPct = Math.max(20, Math.min(100, score));
  }

  return {
    hasSpeech: true,
    isPartial,
    durationRatioPct,
    speedRatioPct: durationRatioPct,
    pauseDeltaSec,
    countDelta,
    volumeSimilarityPct,
    volumeStabilityLabel: vol.stabilityLabel,
    speedSimilarityPct,
    pauseSimilarityPct,
  };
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
  const duration = Math.max(0.5, Number(metrics?.durationSec ?? 1));
  const hasValidTrim =
    metrics?.hasSpeech !== false &&
    Number.isFinite(Number(metrics?.trimStartSec)) &&
    Number.isFinite(Number(metrics?.trimEndSec)) &&
    Number(metrics.trimEndSec) > Number(metrics.trimStartSec) + 0.3;
  const start = hasValidTrim ? Math.max(0, Number(metrics.trimStartSec)) : 0;
  const end = hasValidTrim ? Math.min(duration, Number(metrics.trimEndSec)) : duration;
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
