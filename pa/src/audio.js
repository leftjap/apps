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

// ---------- V5 Onset Alignment DSP & Mirrored Area Waveform ----------

function percentileSorted(sorted, p) {
  if (!sorted.length) return -100;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)));
  return sorted[idx];
}

export function extract10msEnvelope(samples, sampleRate) {
  if (!samples || !samples.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { rms: new Float32Array(0), db: new Float32Array(0), hopSec: 0.01, floorDb: -100, durationSec: 0 };
  }
  const sr = sampleRate;
  const n = samples.length;
  // 1) 80Hz 1st-order high-pass filter to remove DC offset & low rumble
  const rc = 1 / (2 * Math.PI * 80);
  const dt = 1 / sr;
  const alpha = rc / (rc + dt);
  const hp = new Float32Array(n);
  let prevX = samples[0] || 0;
  let prevY = 0;
  hp[0] = 0;
  for (let i = 1; i < n; i++) {
    const x = samples[i];
    const y = alpha * (prevY + x - prevX);
    hp[i] = y;
    prevX = x;
    prevY = y;
  }

  // 2) 20ms window, 10ms hop RMS & dB
  const win = Math.max(1, Math.round(sr * 0.02));
  const hop = Math.max(1, Math.round(sr * 0.01));
  const frameCount = Math.max(1, Math.floor((n - win) / hop) + 1);
  const rms = new Float32Array(frameCount);
  const db = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hop;
    const end = Math.min(n, start + win);
    let sumSq = 0;
    for (let k = start; k < end; k++) {
      const v = hp[k];
      sumSq += v * v;
    }
    const meanSq = sumSq / Math.max(1, end - start);
    rms[f] = Math.sqrt(meanSq);
    db[f] = 10 * Math.log10(meanSq + 1e-10);
  }
  const sortedDb = Array.from(db).sort((a, b) => a - b);
  const floorDb = Math.max(-80, percentileSorted(sortedDb, 0.1));
  return { rms, db, hopSec: hop / sr, floorDb, durationSec: n / sr };
}

export function envelopeFromRms50ms(metrics) {
  const arr = decodeRms50ms(metrics?.rms50ms);
  if (!arr || arr.length < 2) return null;
  const n = arr.length;
  const rms = new Float32Array(n);
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, Number(arr[i]) || 0);
    rms[i] = v;
    db[i] = 20 * Math.log10(Math.max(v, 1e-5));
  }
  const sortedDb = Array.from(db).sort((a, b) => a - b);
  const floorDb = Math.max(-80, percentileSorted(sortedDb, 0.1));
  return { rms, db, hopSec: 0.05, floorDb, durationSec: n * 0.05 };
}

export function detectSpeechIslands(env, winStartSec = 0, winEndSec = Infinity) {
  if (!env || !env.db || !env.db.length) {
    return { islands: [], floorDb: -100, speechDb: -100, snrDb: 0, onThr: -94, offThr: -97 };
  }
  const { db, hopSec, floorDb } = env;
  const total = db.length;
  const i0 = Math.max(0, Math.min(total - 1, Math.floor((Number(winStartSec) || 0) / hopSec)));
  const i1 = Math.max(i0, Math.min(total - 1, Math.ceil((Number.isFinite(winEndSec) ? winEndSec : env.durationSec) / hopSec)));
  const winSlice = [];
  for (let i = i0; i <= i1; i++) winSlice.push(db[i]);
  winSlice.sort((a, b) => a - b);
  const speechDb = percentileSorted(winSlice, 0.9);
  const snrDb = speechDb - floorDb;
  // Clamp threshold to at least speechDb - 20dB so soft breaths/room hiss never glue sentences together
  const onThr = Math.max(floorDb + Math.max(6, 0.3 * snrDb), speechDb - 20);
  const offThr = onThr - 4;

  // Hysteresis segmentation
  const raw = [];
  let active = false;
  let sIdx = i0;
  for (let i = i0; i <= i1; i++) {
    const v = db[i];
    if (!active) {
      if (v >= onThr) {
        active = true;
        sIdx = i;
      }
    } else if (v < offThr) {
      raw.push({ s: sIdx, e: i });
      active = false;
    }
  }
  if (active) raw.push({ s: sIdx, e: i1 + 1 });

  // Merge silence gaps < 150ms (prevents plosive closure breaks)
  const maxMergeGap = Math.max(1, Math.round(0.15 / hopSec));
  const merged = [];
  for (const seg of raw) {
    if (merged.length && seg.s - merged[merged.length - 1].e < maxMergeGap) {
      merged[merged.length - 1].e = seg.e;
    } else {
      merged.push({ ...seg });
    }
  }

  // Drop islands < 80ms (or 2 frames at 50ms)
  const minFrames = hopSec >= 0.04 ? 2 : Math.max(1, Math.round(0.08 / hopSec));
  const kept = merged.filter((seg) => seg.e - seg.s >= minFrames);

  // Pull onset back up to 150ms while db > pullThr (preserves soft fricatives without grabbing breath noise)
  const maxPull = Math.max(1, Math.round(0.15 / hopSec));
  const pullThr = Math.max(floorDb + 4, speechDb - 28);
  for (let k = 0; k < kept.length; k++) {
    const minStart = k > 0 ? kept[k - 1].e : i0;
    const targetMin = Math.max(minStart, kept[k].s - maxPull);
    let s = kept[k].s;
    while (s > targetMin && db[s - 1] > pullThr) s--;
    kept[k].s = s;
  }

  // Compute silence gap before/after each island (scanning outside window if needed up to 1.5s)
  const scanMax = Math.round(1.5 / hopSec);
  const islands = kept.map((seg, idx) => {
    let gapBeforeFrames;
    if (idx > 0) {
      gapBeforeFrames = seg.s - kept[idx - 1].e;
    } else {
      let g = 0;
      for (let p = seg.s - 1; p >= Math.max(0, seg.s - scanMax); p--) {
        if (db[p] >= offThr) break;
        g++;
      }
      gapBeforeFrames = g;
    }
    let gapAfterFrames;
    if (idx + 1 < kept.length) {
      gapAfterFrames = kept[idx + 1].s - seg.e;
    } else {
      let g = 0;
      for (let p = seg.e; p < Math.min(total, seg.e + scanMax); p++) {
        if (db[p] >= offThr) break;
        g++;
      }
      gapAfterFrames = g;
    }
    return {
      start: Number((seg.s * hopSec).toFixed(3)),
      end: Number(Math.min(env.durationSec, seg.e * hopSec).toFixed(3)),
      gapBefore: Number((gapBeforeFrames * hopSec).toFixed(3)),
      gapAfter: Number((gapAfterFrames * hopSec).toFixed(3)),
    };
  });

  return { islands, floorDb, speechDb, snrDb, onThr, offThr };
}

function extractInternalPauses(env, onset, offset, minPauseSec = 0.25) {
  if (!env || !env.db?.length || offset - onset < minPauseSec) return [];
  const { islands } = detectSpeechIslands(env, onset, offset);
  const pauses = [];
  for (let i = 1; i < islands.length; i++) {
    const gapStart = islands[i - 1].end;
    const gapEnd = islands[i].start;
    const dur = gapEnd - gapStart;
    if (dur >= minPauseSec) {
      pauses.push({
        startRel: Number(Math.max(0, gapStart - onset).toFixed(3)),
        dur: Number(dur.toFixed(3)),
      });
    }
  }
  return pauses;
}

function findEnergyTroughSec(env, loSec, hiSec, offThr) {
  if (!env || !env.db?.length || hiSec <= loSec) return null;
  const { db, hopSec } = env;
  const i0 = Math.max(0, Math.floor(loSec / hopSec));
  const i1 = Math.min(db.length - 1, Math.ceil(hiSec / hopSec));
  const minRun = Math.max(1, Math.round(0.08 / hopSec));
  let bestIdx = -1;
  let bestVal = Infinity;
  let runStart = -1;
  let runMinIdx = -1;
  let runMinVal = Infinity;

  const commitRun = (endIdx) => {
    if (runStart >= 0 && endIdx - runStart >= minRun && runMinVal < bestVal) {
      bestVal = runMinVal;
      bestIdx = runMinIdx;
    }
    runStart = -1;
    runMinIdx = -1;
    runMinVal = Infinity;
  };

  for (let i = i0; i <= i1; i++) {
    if (db[i] < offThr) {
      if (runStart < 0) runStart = i;
      if (db[i] < runMinVal) {
        runMinVal = db[i];
        runMinIdx = i;
      }
    } else {
      commitRun(i);
    }
  }
  commitRun(i1 + 1);
  return bestIdx >= 0 ? Number((bestIdx * hopSec).toFixed(3)) : null;
}

export function alignSentenceBounds(modelEnv, userEnv, segInputs) {
  // segInputs: [{ idx, mStart, mEnd, spoken, uStart, uEnd }]
  const results = new Map();
  let prevRefOffset = 0;

  // 1) Model bounds (per segment — skip ±0.15s overlap bleed from previous sentence!)
  for (const item of segInputs) {
    const mS = Math.max(0, Number(item.mStart) || 0);
    const mE = Math.max(mS + 0.1, Number(item.mEnd) || mS + 1);
    const searchStart = prevRefOffset > 0 && prevRefOffset + 0.04 < mE - 0.15
      ? Math.max(mS, prevRefOffset + 0.04)
      : mS;
    let refOnset = searchStart;
    let refOffset = mE;
    if (modelEnv && modelEnv.db?.length) {
      const det = detectSpeechIslands(modelEnv, searchStart, mE);
      if (det.islands.length > 0 && det.snrDb >= 10) {
        let firstIdx = 0;
        // Skip tiny trailing bleed from previous sentence when followed by a clear gap
        if (
          det.islands.length > 1 &&
          det.islands[0].start <= searchStart + 0.04 &&
          det.islands[0].end - det.islands[0].start < 0.28 &&
          det.islands[1].start - det.islands[0].end >= 0.18
        ) {
          firstIdx = 1;
        }
        refOnset = det.islands[firstIdx].start;
        refOffset = det.islands[det.islands.length - 1].end;
      }
    }
    if (refOffset <= refOnset + 0.08) {
      refOnset = searchStart;
      refOffset = mE;
    }
    results.set(item.idx, {
      idx: item.idx,
      refOnset: Number(refOnset.toFixed(3)),
      refOffset: Number(refOffset.toFixed(3)),
      refPrevOffset: Number(prevRefOffset.toFixed(3)),
      refDur: Math.max(0.1, refOffset - refOnset),
      refPauses: extractInternalPauses(modelEnv, refOnset, refOffset, 0.25),
      userOnset: item.uStart ?? 0,
      userOffset: item.uEnd ?? 0,
      userPrevOffset: 0,
      userDur: 0,
      userPauses: [],
      confidence: item.spoken ? 'high' : 'none',
    });
    prevRefOffset = refOffset;
  }

  // 2) User bounds (Global DP partition over speech islands when M >= K, with monotonic fallback)
  const spokenItems = segInputs.filter((s) => s.spoken);
  const hasUserEnv = Boolean(userEnv && userEnv.db?.length);
  const uMaxDur = hasUserEnv ? userEnv.durationSec : 0;
  const globalUserDet = hasUserEnv ? detectSpeechIslands(userEnv, 0, uMaxDur) : null;
  const allIslands = globalUserDet && globalUserDet.snrDb >= 8 ? globalUserDet.islands : [];
  const globalOffThr = globalUserDet ? globalUserDet.offThr : -90;

  const K = spokenItems.length;
  const M = allIslands.length;
  let dpAssigned = null;

  if (K > 0 && M >= K && M <= 160) {
    // dp[k][j] = min cost to cover sentences 0..k ending at island j (inclusive)
    const INF = 1e12;
    const dp = Array.from({ length: K }, () => new Float64Array(M).fill(INF));
    const prevEnd = Array.from({ length: K }, () => new Int16Array(M).fill(-1));
    const startIdx = Array.from({ length: K }, () => new Int16Array(M).fill(-1));

    const spanCost = (k, i, j) => {
      const item = spokenItems[k];
      const entry = results.get(item.idx);
      const refDur = entry ? entry.refDur : Math.max(0.5, (Number(item.uEnd) || 1) - (Number(item.uStart) || 0));
      const uS = Math.max(0, Number(item.uStart) || 0);
      const uE = Math.max(uS + 0.2, Number(item.uEnd) || uS + refDur);
      const st = allIslands[i].start;
      const en = allIslands[j].end;
      const dur = en - st;

      // For sentence 0, freely skip leading silence when actual speech starts after Gemini's uStart
      const startErr = k === 0 && st > uS ? Math.max(0, st - uS - 2.5) : Math.abs(st - uS);
      const endErr = Math.abs(en - uE);
      const durErr = Math.abs(dur - refDur);
      const shortPen = dur < refDur * 0.35 ? (refDur * 0.35 - dur) * 4.0 : 0;
      const gapReward = 0.85 * Math.min(allIslands[i].gapBefore, 1.0) + 0.85 * Math.min(allIslands[j].gapAfter, 1.0);
      return startErr * 1.15 + endErr * 1.15 + durErr * 0.65 + shortPen - gapReward;
    };

    // Base case k = 0: can start at any island i <= M - K (skipping leading non-speech/clicks if needed)
    for (let j = 0; j <= M - K; j++) {
      let bestCost = INF;
      let bestI = 0;
      for (let i = 0; i <= j; i++) {
        // Penalize skipping early speech islands before sentence 0 only if they occur after uStart
        const skipPen = i > 0 ? i * 0.35 : 0;
        const c = spanCost(0, i, j) + skipPen;
        if (c < bestCost) {
          bestCost = c;
          bestI = i;
        }
      }
      dp[0][j] = bestCost;
      startIdx[0][j] = bestI;
    }

    // Transitions k = 1..K-1
    for (let k = 1; k < K; k++) {
      for (let j = k; j <= M - (K - k); j++) {
        let bestCost = INF;
        let bestI = k;
        let bestPrevJ = k - 1;
        for (let i = k; i <= j; i++) {
          // Allow skipping at most 1 stray click/breath island between sentence k-1 and k
          for (let pj = Math.max(k - 1, i - 2); pj < i; pj++) {
            if (dp[k - 1][pj] >= INF * 0.5) continue;
            const skippedIslands = i - 1 - pj;
            const skipCost = skippedIslands * 0.9;
            const c = dp[k - 1][pj] + skipCost + spanCost(k, i, j);
            if (c < bestCost) {
              bestCost = c;
              bestI = i;
              bestPrevJ = pj;
            }
          }
        }
        dp[k][j] = bestCost;
        startIdx[k][j] = bestI;
        prevEnd[k][j] = bestPrevJ;
      }
    }

    // Pick best ending island for final sentence K - 1
    let bestFinalJ = -1;
    let bestFinalCost = INF;
    for (let j = K - 1; j < M; j++) {
      const tailSkipCost = (M - 1 - j) * 0.4;
      if (dp[K - 1][j] + tailSkipCost < bestFinalCost) {
        bestFinalCost = dp[K - 1][j] + tailSkipCost;
        bestFinalJ = j;
      }
    }

    if (bestFinalJ >= 0 && bestFinalCost < INF * 0.5) {
      dpAssigned = new Array(K);
      let curJ = bestFinalJ;
      for (let k = K - 1; k >= 0; k--) {
        const curI = startIdx[k][curJ];
        dpAssigned[k] = { onset: allIslands[curI].start, offset: allIslands[curJ].end };
        curJ = prevEnd[k][curJ];
      }
    }
  }

  let prevUserOffset = 0;
  const maxOnsetCap = hasUserEnv ? Math.max(0, uMaxDur - 0.2) : Infinity;

  for (let k = 0; k < K; k++) {
    const item = spokenItems[k];
    const nextItem = k + 1 < K ? spokenItems[k + 1] : null;
    const uS = Math.max(0, Number(item.uStart) || 0);
    const uE = Math.max(uS + 0.2, Number(item.uEnd) || uS + 1);
    const minAllowed = k === 0 ? 0 : Math.min(maxOnsetCap, prevUserOffset + 0.05);

    let onset;
    let offset;
    let lowSnr = false;

    if (dpAssigned && dpAssigned[k]) {
      onset = Math.max(minAllowed, Math.min(maxOnsetCap, dpAssigned[k].onset));
      offset = Math.max(onset + 0.15, Math.min(uMaxDur, dpAssigned[k].offset));
    } else {
      onset = Math.max(minAllowed, Math.min(maxOnsetCap, uS));
      if (hasUserEnv) {
        if (allIslands.length === 0) {
          lowSnr = true;
        } else {
          const trough = findEnergyTroughSec(userEnv, Math.max(minAllowed, uS - 0.8), Math.min(uMaxDur, uS + 0.8), globalOffThr);
          onset = trough !== null ? trough : Math.max(minAllowed, uS);
          onset = Math.max(minAllowed, Math.min(maxOnsetCap, onset));
        }
      }
      const nextHint = nextItem ? Math.max(onset + 0.3, Number(nextItem.uStart) || uE) : uMaxDur;
      offset = nextItem ? Math.max(onset + 0.2, Math.min(nextHint - 0.05, uE)) : Math.max(onset + 0.2, Math.min(uMaxDur || uE, uE));
    }

    const entry = results.get(item.idx);
    const userDur = Math.max(0.1, offset - onset);
    const ratio = entry.refDur > 0 ? userDur / entry.refDur : 1;
    const lowConf = lowSnr || ratio < 0.45 || ratio > 2.2;

    entry.userOnset = Number(onset.toFixed(3));
    entry.userOffset = Number(offset.toFixed(3));
    entry.userPrevOffset = Number(prevUserOffset.toFixed(3));
    entry.userDur = Number(userDur.toFixed(3));
    entry.userPauses = extractInternalPauses(userEnv, onset, offset, 0.25);
    entry.confidence = lowConf ? 'low' : 'high';
    entry.maxDur = Number(Math.max(entry.refDur, userDur).toFixed(3));
    entry.deltaSec = Number((userDur - entry.refDur).toFixed(2));
    prevUserOffset = offset;
  }

  for (const entry of results.values()) {
    if (!entry.maxDur) {
      entry.maxDur = Number(entry.refDur.toFixed(3));
      entry.deltaSec = 0;
    }
  }
  return results;
}

const MIRROR_VB_W = 1000;
const MIRROR_AMP = 34;
const MIRROR_LANE = {
  model: { base: 44, dir: -1 },
  mine: { base: 92, dir: -1 },
};

export function buildMirrorLaneData(env, onset, offset, maxDur, lane) {
  const cfg = MIRROR_LANE[lane] || MIRROR_LANE.model;
  const dur = Math.max(0, Number(offset) - Number(onset));
  const span = Math.max(0.1, Number(maxDur) || dur || 1);
  if (!env || !env.rms?.length || dur < 0.05) {
    return { area: '', edge: '' };
  }
  const { rms, hopSec } = env;
  const i0 = Math.max(0, Math.min(rms.length - 1, Math.floor(onset / hopSec)));
  const i1 = Math.max(i0 + 1, Math.min(rms.length, Math.ceil(offset / hopSec)));
  const slice = [];
  for (let i = i0; i < i1; i++) slice.push(rms[i]);
  if (slice.length < 2) return { area: '', edge: '' };

  const sorted = slice.slice().sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 1e-4;
  const n = Math.max(24, Math.min(180, Math.round(dur * 12)));
  const per = slice.length / n;
  const norm = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * per);
    const b = Math.max(a + 1, Math.min(slice.length, Math.floor((i + 1) * per)));
    let s = 0;
    for (let k = a; k < b; k++) s += slice[k];
    const v = Math.min(1, s / (b - a) / p95) ** 0.6;
    norm[i] = v < 0.1 ? 0 : v;
  }
  norm[0] = 0;
  norm[n - 1] = 0;

  const w = Math.min(MIRROR_VB_W, (dur / span) * MIRROR_VB_W);
  const dx = w / (n - 1);
  if (dx <= 0 || !Number.isFinite(dx)) return { area: '', edge: '' };

  const pts = norm.map((v, i) => [i * dx, cfg.base + cfg.dir * v * MIRROR_AMP]);
  const slopes = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) slopes[i] = (pts[i + 1][1] - pts[i][1]) / dx;
  // Fritsch-Butland monotonic tangents (harmonic mean -> zero overshoot past baseline)
  const tangents = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    const a = slopes[i - 1];
    const b = slopes[i];
    tangents[i] = a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  }

  const f = (v) => v.toFixed(1);
  let edge = `M${f(pts[0][0])},${f(pts[0][1])}`;
  const h = dx / 3;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    edge += `C${f(x0 + h)},${f(y0 + tangents[i] * h)} ${f(x1 - h)},${f(y1 - tangents[i + 1] * h)} ${f(x1)},${f(y1)}`;
  }
  const area = `M0,${cfg.base}L${edge.slice(1)}L${f(w)},${cfg.base}Z`;
  return { area, edge };
}

export function computeSegmentRmsAndPeakFromSamples(samples, sampleRate, startSec, endSec) {
  if (!samples || !samples.length || !sampleRate) return { rms: 0, peak: 0 };
  const i0 = Math.max(0, Math.min(samples.length - 1, Math.floor(startSec * sampleRate)));
  const i1 = Math.max(i0 + 1, Math.min(samples.length, Math.ceil(endSec * sampleRate)));
  let sumSq = 0;
  let peak = 0;
  for (let i = i0; i < i1; i++) {
    const v = samples[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  return { rms: Math.sqrt(sumSq / Math.max(1, i1 - i0)), peak };
}

/* ---------- 6. 실시간·문장별 억양(음높이) 곡선 엔진 (YIN, 순수 JS) ---------- */

export const PITCH_ST_MIN = -6.5;
export const PITCH_ST_MAX = 8.5;

export function estimateSingleFramePitchHz(frame, sampleRate, opts = {}) {
  let buf = frame;
  let sr = Number(sampleRate);
  if (!buf || !buf.length || !Number.isFinite(sr) || sr < 8000) return null;
  // Auto-decimate >=32kHz frames (e.g. 48kHz live mic) to ~16kHz via box-average low-pass (~6-9x faster + removes mic hiss)
  if (sr >= 32000) {
    const factor = Math.max(2, Math.round(sr / 16000));
    const outLen = Math.floor(buf.length / factor);
    if (outLen >= 64) {
      const dec = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        let sum = 0;
        const base = i * factor;
        for (let k = 0; k < factor; k++) sum += buf[base + k];
        dec[i] = sum / factor;
      }
      buf = dec;
      sr = sr / factor;
    }
  }
  const minHz = opts.minHz ?? 70;
  const maxHz = opts.maxHz ?? 450;
  const yinThr = opts.yinThr ?? 0.18;
  const halfWin = Math.floor(buf.length / 2);
  const minLag = Math.max(2, Math.floor(sr / maxHz));
  const maxLag = Math.min(halfWin - 1, Math.ceil(sr / minHz));
  if (maxLag <= minLag) return null;

  const d = new Float32Array(maxLag + 1);
  const cmndf = new Float32Array(maxLag + 1);
  d[0] = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < halfWin; j++) {
      const diff = buf[j] - buf[j + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    runningSum += d[tau];
    cmndf[tau] = runningSum > 0 ? (d[tau] * tau) / runningSum : 1;
  }
  let tauBest = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndf[tau] < yinThr) {
      while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
      tauBest = tau;
      break;
    }
  }
  if (tauBest < 0) return null;
  let betterTau = tauBest;
  if (tauBest > minLag && tauBest < maxLag) {
    const s0 = cmndf[tauBest - 1];
    const s1 = cmndf[tauBest];
    const s2 = cmndf[tauBest + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) betterTau = tauBest + (s2 - s0) / denom;
  }
  const hz = sr / betterTau;
  return hz >= minHz && hz <= maxHz ? hz : null;
}

export function extractPitchContour(samples, sampleRate, opts = {}) {
  const rawSr = Number(sampleRate);
  const hopMs = opts.hopMs ?? 10;
  const winMs = opts.winMs ?? 40;
  const minPauseSec = opts.minPauseSec ?? 0.35;
  const hopSec = hopMs / 1000;
  const empty = {
    hasSpeech: false,
    st: [],
    hopSec,
    durSec: 0,
    onsetSec: 0,
    offsetSec: 0,
    speechDurSec: 0,
    medianHz: 180,
    voicedCount: 0,
    pauses: [],
    speechBars: [],
  };
  if (!samples || !samples.length || !Number.isFinite(rawSr) || rawSr < 8000) return empty;

  // Downsample >=32kHz (e.g. 48kHz) to ~16kHz via box-average decimation (~9x faster on mobile, zero pitch accuracy loss for 70-450Hz)
  let pcm = samples;
  let sr = rawSr;
  if (rawSr >= 32000) {
    const factor = Math.max(2, Math.round(rawSr / 16000));
    const outLen = Math.floor(samples.length / factor);
    const dec = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      let sum = 0;
      const base = i * factor;
      for (let k = 0; k < factor; k++) sum += samples[base + k];
      dec[i] = sum / factor;
    }
    pcm = dec;
    sr = rawSr / factor;
  }

  const totalDurSec = pcm.length / sr;
  const hop = Math.max(1, Math.round((sr * hopMs) / 1000));
  const win = Math.max(8, Math.round((sr * winMs) / 1000));
  if (pcm.length < win) return { ...empty, durSec: Number(totalDurSec.toFixed(3)) };

  // 1) 10ms RMS envelope for onset/offset trimming & >=0.35s pause extraction
  const nFrames = Math.floor((pcm.length - win) / hop) + 1;
  const frameRms = new Float32Array(nFrames);
  let peakRms = 0;
  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    let sum = 0;
    for (let j = 0; j < win; j++) {
      const v = pcm[start + j];
      sum += v * v;
    }
    const r = Math.sqrt(sum / win);
    frameRms[f] = r;
    if (r > peakRms) peakRms = r;
  }

  const sortedRms = Float32Array.from(frameRms).sort();
  const p10 = sortedRms[Math.floor(sortedRms.length * 0.1)] || 0;
  const p90 = sortedRms[Math.floor(sortedRms.length * 0.9)] || peakRms;
  // Adaptive noise-aware floor: tracks quiet voices (0.003) while rejecting ambient room noise (~p10 * 2.5)
  const activeThr = Math.max(0.003, p90 * 0.13, Math.min(p10 * 2.5, p90 * 0.4));
  const smoothAct = new Uint8Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    let cnt = 0;
    for (let k = Math.max(0, i - 1); k <= Math.min(nFrames - 1, i + 1); k++) {
      if (frameRms[k] >= activeThr) cnt++;
    }
    smoothAct[i] = cnt >= 2 ? 1 : 0;
  }

  // Extract contiguous active islands and strip short isolated edge clicks/taps (including paired double-taps <200ms separated by >=0.35s)
  const islands = [];
  let isStart = -1;
  for (let i = 0; i < nFrames; i++) {
    if (smoothAct[i]) {
      if (isStart < 0) isStart = i;
    } else if (isStart >= 0) {
      islands.push({ s: isStart, e: i - 1 });
      isStart = -1;
    }
  }
  if (isStart >= 0) islands.push({ s: isStart, e: nFrames - 1 });

  const minEdgeIslandFrames = Math.max(1, Math.round((0.07 + winMs / 1000) / hopSec)); // scales with RMS window (~110ms at 40ms win)
  const maxClusterFrames = Math.max(2, Math.round((0.2 + winMs / 1000) / hopSec)); // ~240ms at 40ms win
  const minEdgeGapFrames = Math.max(1, Math.round(minPauseSec / hopSec)); // 350ms
  const stripLeadingNoise = () => {
    while (islands.length > 1) {
      let cut = -1;
      for (let k = 0; k < islands.length - 1; k++) {
        if (islands[k + 1].s - islands[k].e - 1 >= minEdgeGapFrames) {
          cut = k;
          break;
        }
      }
      if (cut < 0) break;
      const clusterSpan = islands[cut].e - islands[0].s + 1;
      let clusterActive = 0;
      for (let k = 0; k <= cut; k++) clusterActive += islands[k].e - islands[k].s + 1;
      if (clusterActive < minEdgeIslandFrames && clusterSpan <= maxClusterFrames) {
        islands.splice(0, cut + 1);
      } else {
        break;
      }
    }
  };
  const stripTrailingNoise = () => {
    while (islands.length > 1) {
      let cut = -1;
      for (let k = islands.length - 1; k >= 1; k--) {
        if (islands[k].s - islands[k - 1].e - 1 >= minEdgeGapFrames) {
          cut = k;
          break;
        }
      }
      if (cut < 0) break;
      const clusterSpan = islands[islands.length - 1].e - islands[cut].s + 1;
      let clusterActive = 0;
      for (let k = cut; k < islands.length; k++) clusterActive += islands[k].e - islands[k].s + 1;
      if (clusterActive < minEdgeIslandFrames && clusterSpan <= maxClusterFrames) {
        islands.splice(cut);
      } else {
        break;
      }
    }
  };
  stripLeadingNoise();
  stripTrailingNoise();

  let activeTotal = 0;
  for (const isl of islands) activeTotal += isl.e - isl.s + 1;
  if (!islands.length || activeTotal < Math.max(3, Math.round(0.2 / hopSec))) {
    return { ...empty, durSec: Number(totalDurSec.toFixed(3)) };
  }

  const firstAct = islands[0].s;
  const lastAct = islands[islands.length - 1].e;

  const onsetSec = Number((firstAct * hopSec).toFixed(3));
  const offsetSec = Number(Math.min(totalDurSec, (lastAct + 1) * hopSec + winMs / 2000).toFixed(3));
  const speechDurSec = Number(Math.max(0.1, offsetSec - onsetSec).toFixed(3));

  // Extract pauses >= minPauseSec (0.35s) and bottom speech bars within [firstAct..lastAct]
  const pauses = [];
  const speechBars = [];
  let inSil = false;
  let silStart = firstAct;
  let barStart = firstAct;
  for (let i = firstAct; i <= lastAct; i++) {
    if (!smoothAct[i]) {
      if (!inSil) {
        inSil = true;
        silStart = i;
      }
    } else if (inSil) {
      const gapDur = (i - silStart) * hopSec;
      if (gapDur >= minPauseSec) {
        const sRel = Number(((silStart - firstAct) * hopSec).toFixed(3));
        const eRel = Number(((i - firstAct) * hopSec).toFixed(3));
        pauses.push({ startRel: sRel, endRel: eRel, dur: Number(gapDur.toFixed(3)) });
        if (silStart > barStart) {
          speechBars.push({
            startRel: Number(((barStart - firstAct) * hopSec).toFixed(3)),
            endRel: sRel,
          });
        }
        barStart = i;
      }
      inSil = false;
    }
  }
  const finalEndRel = Number(Math.max(0.05, speechDurSec).toFixed(3));
  const lastBarStartRel = Number(((barStart - firstAct) * hopSec).toFixed(3));
  if (finalEndRel > lastBarStartRel + 0.04) {
    speechBars.push({ startRel: lastBarStartRel, endRel: finalEndRel });
  }

  // 2) YIN pitch tracking within [firstAct..lastAct]
  const rmsGate = Math.max(0.003, peakRms * 0.1);
  const spanCount = lastAct - firstAct + 1;
  const rawHz = new Array(spanCount).fill(null);
  const frameBuf = new Float32Array(win);
  for (let k = 0; k < spanCount; k++) {
    const f = firstAct + k;
    if (frameRms[f] < rmsGate) continue;
    const start = f * hop;
    frameBuf.set(pcm.subarray(start, start + win));
    rawHz[k] = estimateSingleFramePitchHz(frameBuf, sr, opts);
  }

  const voiced = rawHz.filter((v) => v !== null).sort((a, b) => a - b);
  const medianHz = voiced.length ? voiced[Math.floor(voiced.length * 0.5)] : 180;

  // Semitone conversion relative to speaker median; reject extreme octave/glottal errors outside [-11, +13]st, clamp natural steep falls to chart bounds
  const stRaw = rawHz.map((hz) => {
    if (hz === null) return null;
    const st = 12 * Math.log2(hz / medianHz);
    if (st < -11 || st > 13) return null;
    return Math.max(PITCH_ST_MIN, Math.min(PITCH_ST_MAX, st));
  });

  // 5-frame median filter + local jump rejection
  const med = stRaw.map((v, i) => {
    if (v === null) return null;
    const vals = [];
    for (let k = Math.max(0, i - 2); k <= Math.min(stRaw.length - 1, i + 2); k++) {
      if (stRaw[k] !== null) vals.push(stRaw[k]);
    }
    if (vals.length < 3) return null;
    vals.sort((a, b) => a - b);
    const m = vals[Math.floor(vals.length / 2)];
    if (Math.abs(v - m) > 3.0) return null;
    return m;
  });

  // Extract contiguous runs (breaking on >2.8st discontinuity) and drop <40ms runs
  const runs = [];
  let rStart = -1;
  for (let i = 0; i < med.length; i++) {
    if (med[i] === null) {
      if (rStart >= 0) {
        if (i - rStart >= 4) runs.push({ s: rStart, e: i - 1 });
        rStart = -1;
      }
    } else if (rStart < 0) {
      rStart = i;
    } else if (Math.abs(med[i] - med[i - 1]) > 2.8) {
      if (i - rStart >= 4) runs.push({ s: rStart, e: i - 1 });
      rStart = i;
    }
  }
  if (rStart >= 0 && med.length - rStart >= 4) runs.push({ s: rStart, e: med.length - 1 });

  // Drop short isolated sub-harmonic vocal-fry drops (rawSt < -8.5st, <=200ms) while preserving genuine sentence-start/end falls
  const keptRuns = runs.filter((r, idx) => {
    const len = r.e - r.s + 1;
    if (len > 20) return true;
    const hzs = [];
    for (let i = r.s; i <= r.e; i++) {
      if (rawHz[i] !== null) hzs.push(rawHz[i]);
    }
    if (!hzs.length) return true;
    hzs.sort((a, b) => a - b);
    const rawSt = 12 * Math.log2(hzs[Math.floor(hzs.length / 2)] / medianHz);
    if (rawSt >= -8.5) return true;

    const prevVal = idx > 0 ? med[runs[idx - 1].e] : -Infinity;
    const nextVal = idx + 1 < runs.length ? med[runs[idx + 1].s] : -Infinity;
    const prevGap = idx > 0 ? r.s - runs[idx - 1].e : 999;
    const nextGap = idx + 1 < runs.length ? runs[idx + 1].s - r.e : 999;
    let sum = 0;
    for (let i = r.s; i <= r.e; i++) sum += med[i];
    const avg = sum / len;
    // Internal V-shaped glottal fry dip between two higher real neighbors
    if (idx > 0 && idx + 1 < runs.length && prevVal > avg + 2.2 && nextVal > avg + 2.2 && (prevGap <= 25 || nextGap <= 25)) {
      return false;
    }
    // Short trailing octave-down fry tail (<120ms) isolated at very end
    if (idx === runs.length - 1 && idx > 0 && len <= 12 && prevVal > avg + 2.5) {
      return false;
    }
    return true;
  });

  // Bridge short unvoiced consonant gaps (<= 300ms) inside the same spoken phrase — NEVER across >=0.35s real pauses!
  const bridged = new Array(med.length).fill(null);
  for (const r of keptRuns) {
    for (let i = r.s; i <= r.e; i++) bridged[i] = med[i];
  }
  const maxBridgeFrames = Math.round(0.3 / hopSec);
  for (let k = 0; k < keptRuns.length - 1; k++) {
    const a = keptRuns[k];
    const b = keptRuns[k + 1];
    const gap = b.s - a.e - 1;
    if (gap > 0 && gap <= maxBridgeFrames) {
      const tA = a.e * hopSec;
      const tB = b.s * hopSec;
      const crossesPause = pauses.some((p) => p.startRel < tB && p.endRel > tA);
      if (!crossesPause) {
        const vA = med[a.e];
        const vB = med[b.s];
        for (let g = 1; g <= gap; g++) {
          const u = g / (gap + 1);
          const ease = (1 - Math.cos(Math.PI * u)) / 2;
          bridged[a.e + g] = vA + (vB - vA) * ease;
        }
      }
    }
  }

  // Smooth each continuous phrase (>=80ms, dropping tiny isolated specks) with 11-pt Gaussian (~55ms melody curve)
  const clean = new Array(bridged.length).fill(null);
  const wts = [1, 2, 4, 7, 10, 12, 10, 7, 4, 2, 1];
  const minPhraseFrames = Math.max(4, Math.round(0.08 / hopSec));
  let cStart = -1;
  const flushSmooth = (endExcl) => {
    if (cStart < 0) return;
    if (endExcl - cStart >= minPhraseFrames) {
      for (let i = cStart; i < endExcl; i++) {
        let num = 0;
        let den = 0;
        for (let k = -5; k <= 5; k++) {
          const j = i + k;
          if (j >= cStart && j < endExcl) {
            const w = wts[k + 5];
            num += bridged[j] * w;
            den += w;
          }
        }
        clean[i] = Number((num / den).toFixed(2));
      }
    }
    cStart = -1;
  };
  for (let i = 0; i < bridged.length; i++) {
    if (bridged[i] === null) flushSmooth(i);
    else if (cStart < 0) cStart = i;
  }
  flushSmooth(bridged.length);

  let voicedCount = 0;
  for (let i = 0; i < clean.length; i++) if (clean[i] !== null) voicedCount++;

  return {
    hasSpeech: true,
    st: clean,
    hopSec,
    durSec: Number(totalDurSec.toFixed(3)),
    onsetSec,
    offsetSec,
    speechDurSec,
    medianHz: Math.round(medianHz),
    voicedCount,
    pauses,
    speechBars,
  };
}

export function alignShadowContours(modelContour, userContour) {
  const mDur = Math.max(0.2, Number(modelContour?.speechDurSec) || 1);
  const uDur = userContour?.hasSpeech ? Math.max(0.1, Number(userContour.speechDurSec) || 0) : 0;
  const maxAxisSec = Number(Math.max(mDur * 1.25, uDur, 0.8).toFixed(3));
  const deltaSec = userContour?.hasSpeech ? Number((uDur - mDur).toFixed(2)) : 0;
  const absDelta = Math.abs(deltaSec);
  const isSimilar = absDelta < 0.2;
  const deltaText = isSimilar ? '비슷해요' : `${deltaSec > 0 ? '+' : '-'}${absDelta.toFixed(1)}초`;
  return {
    maxAxisSec,
    modelDurSec: mDur,
    userDurSec: uDur,
    deltaSec,
    isSimilar,
    deltaText,
    modelPauseCount: Array.isArray(modelContour?.pauses) ? modelContour.pauses.length : 0,
    userPauseCount: Array.isArray(userContour?.pauses) ? userContour.pauses.length : 0,
  };
}

export function computeLiveVoiceThreshold(rmsWindow, nowMs, windowMs = 3000) {
  let minRms = Infinity;
  const cutoff = nowMs - windowMs;
  for (let i = 0; i < rmsWindow.length; i++) {
    const item = rmsWindow[i];
    if (item.t >= cutoff && item.rms > 1e-5 && item.rms < minRms) {
      minRms = item.rms;
    }
  }
  const floor = Number.isFinite(minRms) ? Math.min(0.05, minRms) : 0.002;
  return Math.max(0.0035, floor * 2.2);
}

export function buildPitchSvgPath(stArr, hopSec, maxAxisSec, x0, plotW, y0, plotH, stMin = PITCH_ST_MIN, stMax = PITCH_ST_MAX) {
  if (!Array.isArray(stArr) || !stArr.length || !(maxAxisSec > 0) || !(plotW > 0) || !(plotH > 0)) {
    return { d: '', endX: null, endY: null };
  }
  const stSpan = Math.max(1, stMax - stMin);
  const rawRuns = [];
  let cur = [];
  let gap = 0;

  for (let i = 0; i < stArr.length; i++) {
    const v = stArr[i];
    if (v === null || !Number.isFinite(v)) {
      gap++;
      if (gap > 4 && cur.length) {
        rawRuns.push(cur);
        cur = [];
      }
      continue;
    }
    gap = 0;
    const t = i * hopSec;
    const x = x0 + Math.min(1, Math.max(0, t / maxAxisSec)) * plotW;
    const norm = (Math.max(stMin, Math.min(stMax, v)) - stMin) / stSpan;
    const y = y0 + plotH - norm * plotH;
    cur.push([x, y]);
  }
  if (cur.length) rawRuns.push(cur);

  // Subsample to ~50ms time spacing (capped to 2..7px) so peaks stay accurate even on long 6-8s sentences
  const minDx = Math.max(2, Math.min(7, (plotW * 0.05) / maxAxisSec));
  let d = '';
  let endX = null;
  let endY = null;

  for (const run of rawRuns) {
    if (run.length < 2) {
      // Preserve single-point coordinate as endX/endY for live speaking dot without drawing a stray speck
      if (rawRuns.length === 1) {
        endX = Number(run[0][0].toFixed(1));
        endY = Number(run[0][1].toFixed(1));
      }
      continue;
    }
    const pts = [run[0]];
    for (let i = 1; i < run.length - 1; i++) {
      if (run[i][0] - pts[pts.length - 1][0] >= minDx) pts.push(run[i]);
    }
    const last = run[run.length - 1];
    if (last[0] - pts[pts.length - 1][0] < minDx * 0.4 && pts.length > 1) {
      pts[pts.length - 1] = last;
    } else {
      pts.push(last);
    }

    d += ` M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    if (pts.length === 2) {
      d += ` L${pts[1][0].toFixed(1)},${pts[1][1].toFixed(1)}`;
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const c1x = p1[0] + (p2[0] - p0[0]) / 6;
        const c1y = Math.max(y0, Math.min(y0 + plotH, p1[1] + (p2[1] - p0[1]) / 6));
        const c2x = p2[0] - (p3[0] - p1[0]) / 6;
        const c2y = Math.max(y0, Math.min(y0 + plotH, p2[1] - (p3[1] - p1[1]) / 6));
        d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
      }
    }
    endX = Number(pts[pts.length - 1][0].toFixed(1));
    endY = Number(pts[pts.length - 1][1].toFixed(1));
  }
  return { d: d.trim(), endX, endY };
}
