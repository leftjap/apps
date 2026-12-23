import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  trimSilence,
  analyzePcm,
  compareMetrics,
  encodeMono16kWav,
  buildSegmentsFromPauses,
  sliceWaveBars,
  sliceWaveBarsFromMetrics,
  computeVolumeSimilarity,
  computeSegmentVolumeSimilarity,
  decodeRms50ms,
  extract10msEnvelope,
  detectSpeechIslands,
  alignSentenceBounds,
  buildMirrorLaneData,
  estimateSingleFramePitchHz,
  extractPitchContour,
  alignShadowContours,
  buildPitchSvgPath,
  computeLiveVoiceThreshold,
} from '../src/audio.js';
import { renderScriptHtml, stripScriptMarkup } from '../src/markup.js';

function makeTone(sampleRate, durationSec, amp = 0.25, freq = 220) {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

function concat(...arrays) {
  const total = arrays.reduce((a, b) => a + b.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const arr of arrays) {
    out.set(arr, off);
    off += arr.length;
  }
  return out;
}

describe('audio.js: trimSilence, analyzePcm, compareMetrics', () => {
  it('trims leading and trailing silence accurately and ignores single-frame click', () => {
    const sr = 16000;
    const lead = new Float32Array(sr * 1.5);
    lead[sr * 0.2] = 0.4; // single sample click
    const speech = makeTone(sr, 2.0, 0.25);
    const trail = new Float32Array(sr * 1.0);
    const buf = concat(lead, speech, trail);

    const trimmed = trimSilence(buf, sr);
    assert.ok(Math.abs(trimmed.trimmedDurationSec - 2.0) <= 0.12, `expected ~2.0s got ${trimmed.trimmedDurationSec}`);
  });

  it('detects pauses >= 0.35s, computes 120-bin rmsTimeline, and detects ending volume drop', () => {
    const sr = 16000;
    const buf = concat(
      makeTone(sr, 1.5, 0.3),
      new Float32Array(Math.floor(sr * 0.6)),
      makeTone(sr, 1.5, 0.3),
      new Float32Array(Math.floor(sr * 0.8)),
      makeTone(sr, 1.0, 0.12), // noticeably quieter ending
    );
    const m = analyzePcm(buf, sr);
    assert.equal(m.pauseCount, 2);
    assert.ok(m.avgPauseSec >= 0.55 && m.avgPauseSec <= 0.85, `avgPauseSec=${m.avgPauseSec}`);
    assert.ok(m.maxPauseSec >= 0.7 && m.maxPauseSec <= 0.9, `maxPauseSec=${m.maxPauseSec}`);
    assert.equal(m.rmsTimeline.length, 120);
    assert.ok(m.endingDropDb < -2, `expected negative endingDropDb, got ${m.endingDropDb}`);
  });

  it('compareMetrics uses trimmedDurationSec so leading silence does not distort speed ratio', () => {
    const cmp = compareMetrics(
      { durationSec: 12, trimmedDurationSec: 10, pauseCount: 4, avgPauseSec: 0.6, maxPauseSec: 0.9 },
      { durationSec: 16, trimmedDurationSec: 11, pauseCount: 6, avgPauseSec: 1.0, maxPauseSec: 1.6 },
    );
    assert.equal(cmp.speedRatioPct, 110);
    assert.equal(cmp.pauseDeltaSec, 0.4);
    assert.equal(cmp.countDelta, 2);
  });

  it('encodeMono16kWav resamples 48kHz to 16kHz PCM16 mono with valid RIFF/WAVE header', () => {
    const input = makeTone(48000, 1.0, 0.3);
    const wav = encodeMono16kWav(input, 48000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const ascii = (o, n) => String.fromCharCode(...wav.slice(o, o + n));
    assert.equal(ascii(0, 4), 'RIFF');
    assert.equal(ascii(8, 4), 'WAVE');
    assert.equal(view.getUint16(20, true), 1); // PCM
    assert.equal(view.getUint16(22, true), 1); // mono
    assert.equal(view.getUint32(24, true), 16000); // 16kHz
    assert.equal(view.getUint16(34, true), 16); // 16-bit
    const dataBytes = view.getUint32(40, true);
    assert.equal(dataBytes, 16000 * 2);
    assert.equal(wav.byteLength, 44 + dataBytes);
  });

  it('returns hasSpeech: false for silent audio and avoids fake speedRatioPct', () => {
    const silent = new Float32Array(16000 * 2);
    const m = analyzePcm(silent, 16000);
    assert.equal(m.hasSpeech, false);
    assert.equal(m.trimmedDurationSec, 0);
    const cmp = compareMetrics({ trimmedDurationSec: 10 }, m);
    assert.equal(cmp.hasSpeech, false);
    assert.equal(cmp.speedRatioPct, null);
  });

  it('rejects invalid sample rates in encodeMono16kWav', () => {
    assert.throws(() => encodeMono16kWav(new Float32Array(100), 0));
    assert.throws(() => encodeMono16kWav(new Float32Array(100), NaN));
  });

  it('buildSegmentsFromPauses always produces monotonic start_sec < end_sec', () => {
    const segs = buildSegmentsFromPauses(
      ['First sentence.', 'Second sentence.', 'Third sentence.'],
      { durationSec: 10, trimStartSec: 0.2, trimEndSec: 9.5, pauses: [{ startSec: 3.1, endSec: 3.7, durationSec: 0.6 }, { startSec: 6.4, endSec: 7.0, durationSec: 0.6 }] },
    );
    assert.equal(segs.length, 3);
    for (const s of segs) assert.ok(s.start_sec < s.end_sec);
  });

  it('detects partial recording and computes volume similarity and wave slicing', () => {
    const timeline = Array.from({ length: 120 }, (_, i) => (i % 10 < 7 ? 0.8 : 0.05));
    const model = { durationSec: 95, trimmedDurationSec: 95, trimStartSec: 0, trimEndSec: 95, pauseCount: 20, avgPauseSec: 1.0, endingDropDb: 0, rmsTimeline: timeline };
    const partialUser = { durationSec: 5, trimmedDurationSec: 2.4, trimStartSec: 1, trimEndSec: 3.4, pauseCount: 0, avgPauseSec: 0, endingDropDb: -0.5, rmsTimeline: timeline };
    const partialCmp = compareMetrics(model, partialUser);
    assert.equal(partialCmp.isPartial, true);
    assert.equal(partialCmp.volumeSimilarityPct, null);
    assert.equal(partialCmp.speedSimilarityPct, null);

    const fullCmp = compareMetrics(model, { ...model, trimmedDurationSec: 96 });
    assert.equal(fullCmp.isPartial, false);
    assert.ok(fullCmp.volumeSimilarityPct >= 95, `expected >=95, got ${fullCmp.volumeSimilarityPct}`);
    assert.ok(fullCmp.speedSimilarityPct >= 95);

    const volSame = computeVolumeSimilarity(model, model);
    assert.equal(volSame.similarityPct, 100);
    assert.equal(volSame.stabilityLabel, '끝까지 안정적');

    const slice = sliceWaveBars(timeline, 95, 10, 20, 24);
    assert.equal(slice.length, 24);
    assert.ok(slice.every((v) => v >= 0 && v <= 1));

    // 50ms high-res RMS & segment-aligned partial volume similarity
    const sr = 16000;
    const toneA = concat(makeTone(sr, 1.0, 0.35), new Float32Array(sr * 0.5), makeTone(sr, 1.5, 0.2), makeTone(sr, 1.5, 0.3));
    const mA = analyzePcm(toneA, sr);
    assert.ok(mA.rms50ms && mA.rms50ms.length > 20);
    const decoded50 = decodeRms50ms(mA.rms50ms);
    assert.ok(decoded50 && decoded50.length >= 80);
    const bars50 = sliceWaveBarsFromMetrics(mA, 0, 2.0, 32);
    assert.equal(bars50.length, 32);
    const segVol = computeSegmentVolumeSimilarity(
      mA,
      mA,
      [{ index: 0, text: 'Line 1', start_sec: 0, end_sec: 2.0 }, { index: 1, text: 'Line 2', start_sec: 2.0, end_sec: 4.5 }],
      [{ segment_index: 0, spoken: true, user_start_sec: 0, user_end_sec: 2.0 }],
    );
    assert.ok(segVol.similarityPct >= 95, `expected >=95, got ${segVol.similarityPct}`);
    assert.equal(segVol.isEstimated, false);
  });
});

describe('markup.js: renderScriptHtml & stripScriptMarkup', () => {
  it('escapes XSS while rendering standalone /, //, **stress**, and preserving dates like 12/16', () => {
    const html = renderScriptHtml('<script>x</script> Date 12/16 / **world** // end.');
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('&lt;script&gt;'), true);
    assert.equal(html.includes('12/16'), true);
    assert.equal(html.includes('pa-pause-short'), true);
    assert.equal(html.includes('pa-pause-long'), true);
    assert.equal(html.includes('<strong>world</strong>'), true);
  });

  it('stripScriptMarkup removes pause markers while keeping 12/16 intact', () => {
    assert.equal(stripScriptMarkup('On 12/16, / **welcome** // aboard.'), 'On 12/16, welcome aboard.');
  });
});

describe('audio.js: V5 onset alignment DSP & Fritsch-Butland mirror SVG', () => {
  it('aligns model leading silence (1.1s) and user early onset (0.2s) accurately and pulls back late Gemini uStart', () => {
    const sr = 16000;
    // Model: 1.1s silence + 1.5s speech + 0.4s pause + 1.2s speech + 0.5s silence (total 4.7s)
    const modelPcm = concat(
      new Float32Array(sr * 1.1),
      makeTone(sr, 1.5, 0.3),
      new Float32Array(sr * 0.4),
      makeTone(sr, 1.2, 0.25),
      new Float32Array(sr * 0.5),
    );
    // User: 0.2s silence + 1.6s speech + 0.5s pause + 1.4s speech + 0.3s silence (total 4.0s)
    const userPcm = concat(
      new Float32Array(sr * 0.2),
      makeTone(sr, 1.6, 0.25),
      new Float32Array(sr * 0.5),
      makeTone(sr, 1.4, 0.22),
      new Float32Array(sr * 0.3),
    );
    const mEnv = extract10msEnvelope(modelPcm, sr);
    const uEnv = extract10msEnvelope(userPcm, sr);
    assert.ok(mEnv.db.length > 400);
    assert.ok(uEnv.db.length > 350);

    // Even when Gemini reports uStart 0.35s LATE (0.55 instead of 0.20), alignment pulls onset back to ~0.20
    const aligned = alignSentenceBounds(mEnv, uEnv, [
      { idx: 0, mStart: 0.0, mEnd: 4.7, spoken: true, uStart: 0.55, uEnd: 3.6 },
    ]);
    const a0 = aligned.get(0);
    assert.ok(Math.abs(a0.refOnset - 1.1) < 0.08, `refOnset=${a0.refOnset}`);
    assert.ok(Math.abs(a0.userOnset - 0.2) < 0.08, `userOnset=${a0.userOnset}`);
    assert.ok(Math.abs(a0.refOffset - 4.2) < 0.08, `refOffset=${a0.refOffset}`);
    assert.ok(Math.abs(a0.userOffset - 3.7) < 0.08, `userOffset=${a0.userOffset}`);
    assert.equal(a0.confidence, 'high');
    assert.ok(a0.refPauses.length >= 1, 'should detect >=250ms internal pause in model');
    assert.ok(a0.userPauses.length >= 1, 'should detect >=250ms internal pause in user');

    // Twin upright lane SVG paths must be finite, non-empty, and rise upward from each lane's own floor (y=44 & y=92)
    const mPath = buildMirrorLaneData(mEnv, a0.refOnset, a0.refOffset, a0.maxDur, 'model');
    const uPath = buildMirrorLaneData(uEnv, a0.userOnset, a0.userOffset, a0.maxDur, 'mine');
    assert.ok(mPath.area.startsWith('M0,44') && !mPath.area.includes('NaN'));
    assert.ok(uPath.area.startsWith('M0,92') && !uPath.area.includes('NaN'));
  });

  it('keeps multi-sentence user onsets strictly monotonic without crossing into previous sentence', () => {
    const sr = 16000;
    const pcm = concat(
      new Float32Array(sr * 0.3),
      makeTone(sr, 1.0, 0.3), // seg 0: 0.3..1.3
      new Float32Array(sr * 0.6),
      makeTone(sr, 1.2, 0.3), // seg 1: 1.9..3.1
      new Float32Array(sr * 0.4),
    );
    const env = extract10msEnvelope(pcm, sr);
    const aligned = alignSentenceBounds(env, env, [
      { idx: 0, mStart: 0.0, mEnd: 1.6, spoken: true, uStart: 0.25, uEnd: 1.4 },
      { idx: 1, mStart: 1.6, mEnd: 3.5, spoken: true, uStart: 1.35, uEnd: 3.2 },
    ]);
    const a0 = aligned.get(0);
    const a1 = aligned.get(1);
    assert.ok(a1.userOnset > a0.userOffset, `expected ${a1.userOnset} > ${a0.userOffset}`);
    assert.ok(Math.abs(a1.userOnset - 1.9) < 0.08, `seg1 onset=${a1.userOnset}`);
  });

  it('skips long >2s leading silence and separates sentences despite inaccurate Gemini timestamps', () => {
    const sr = 16000;
    const pcm = concat(
      new Float32Array(sr * 2.6), // 2.6s leading silence
      makeTone(sr, 1.5, 0.3), // seg 0: 2.6..4.1
      new Float32Array(sr * 0.7), // pause
      makeTone(sr, 2.2, 0.3), // seg 1: 4.8..7.0
      new Float32Array(sr * 0.4),
    );
    const env = extract10msEnvelope(pcm, sr);
    // Gemini starts seg 0 at 0.0 (2.6s too early) and seg 1 at 3.8 (1.0s too early)
    const aligned = alignSentenceBounds(null, env, [
      { idx: 0, mStart: 0.0, mEnd: 1.6, spoken: true, uStart: 0.0, uEnd: 3.6 },
      { idx: 1, mStart: 1.6, mEnd: 3.9, spoken: true, uStart: 3.8, uEnd: 7.0 },
    ]);
    const a0 = aligned.get(0);
    const a1 = aligned.get(1);
    assert.ok(Math.abs(a0.userOnset - 2.6) < 0.1, `seg0 onset=${a0.userOnset}`);
    assert.ok(Math.abs(a0.userOffset - 4.1) < 0.1, `seg0 offset=${a0.userOffset}`);
    assert.ok(Math.abs(a1.userOnset - 4.8) < 0.1, `seg1 onset=${a1.userOnset}`);
    assert.ok(Math.abs(a1.userOffset - 7.0) < 0.1, `seg1 offset=${a1.userOffset}`);
  });
});

describe('audio.js: YIN pitch contour & listen-and-repeat shadowing alignment', () => {
  function makeSineAtHz(sr, durSec, hz, amp = 0.35) {
    const n = Math.round(sr * durSec);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = Math.sin((2 * Math.PI * hz * i) / sr) * amp;
    }
    return out;
  }

  it('estimates pitch accurately at both 16kHz and 48kHz sample rates without assuming 48kHz', () => {
    const f16 = makeSineAtHz(16000, 0.032, 200);
    const hz16 = estimateSingleFramePitchHz(f16, 16000);
    assert.ok(hz16 !== null && Math.abs(hz16 - 200) < 4, `16kHz got ${hz16}`);

    const f48 = makeSineAtHz(48000, 0.032, 130);
    const hz48 = estimateSingleFramePitchHz(f48, 48000);
    assert.ok(hz48 !== null && Math.abs(hz48 - 130) < 4, `48kHz got ${hz48}`);
  });

  it('extracts onset-trimmed semitone contour, >=0.35s pauses, speech bars, and rejects silence', () => {
    const sr = 16000;
    const silent = extractPitchContour(new Float32Array(sr * 1.5), sr);
    assert.equal(silent.hasSpeech, false);

    // 0.3s silence + 0.5s at 180Hz + 0.5s at 240Hz (+5st) + 0.5s pause + 0.6s at 160Hz (-2st) + 0.3s silence
    const pcm = concat(
      new Float32Array(sr * 0.3),
      makeSineAtHz(sr, 0.5, 180),
      makeSineAtHz(sr, 0.5, 240),
      new Float32Array(sr * 0.5),
      makeSineAtHz(sr, 0.6, 160),
      new Float32Array(sr * 0.3),
    );
    const c = extractPitchContour(pcm, sr);
    assert.equal(c.hasSpeech, true);
    assert.ok(Math.abs(c.onsetSec - 0.3) < 0.08, `onset=${c.onsetSec}`);
    assert.ok(c.voicedCount >= 80, `voicedCount=${c.voicedCount}`);
    assert.equal(c.pauses.length, 1, 'should detect 0.5s pause (>=0.35s)');
    assert.equal(c.speechBars.length, 2, 'should produce 2 speech bars split by pause');

    const svg = buildPitchSvgPath(c.st, c.hopSec, 3.0, 44, 280, 12, 150);
    assert.ok(svg.d.startsWith('M') && !svg.d.includes('NaN'));
    assert.ok(Number.isFinite(svg.endX) && Number.isFinite(svg.endY));
  });

  it('alignShadowContours computes 1.25x baseline axis, length delta, and 비슷해요 threshold', () => {
    const m = { hasSpeech: true, speechDurSec: 3.0, pauses: [{ startRel: 1.2, endRel: 1.7, dur: 0.5 }] };
    const uClose = { hasSpeech: true, speechDurSec: 3.1, pauses: [] };
    const uSlow = { hasSpeech: true, speechDurSec: 4.2, pauses: [{ startRel: 1.5, endRel: 2.0, dur: 0.5 }] };

    const aClose = alignShadowContours(m, uClose);
    assert.equal(aClose.isSimilar, true);
    assert.equal(aClose.deltaText, '비슷해요');
    assert.equal(aClose.maxAxisSec, 3.75);

    const aSlow = alignShadowContours(m, uSlow);
    assert.equal(aSlow.isSimilar, false);
    assert.equal(aSlow.deltaText, '+1.2초');
    assert.equal(aSlow.maxAxisSec, 4.2);
    assert.equal(aSlow.modelPauseCount, 1);
    assert.equal(aSlow.userPauseCount, 1);
  });

  it('strips isolated trailing tap-click, tracks quiet RMS ~0.01 voice, clamps steep 9st fall, and downsamples 48kHz fast', () => {
    const sr = 16000;
    // 1) Speech 1.2s + 0.7s silence + 15ms loud tap click (0.1 amp) -> must NOT add +0.7s or fake pause!
    const tapClick = makeSineAtHz(sr, 0.015, 220, 0.15);
    const withTap = concat(
      new Float32Array(sr * 0.2),
      makeSineAtHz(sr, 1.2, 200, 0.3),
      new Float32Array(sr * 0.7),
      tapClick,
      new Float32Array(sr * 0.2),
    );
    const cTap = extractPitchContour(withTap, sr);
    assert.equal(cTap.hasSpeech, true);
    assert.ok(cTap.speechDurSec < 1.45, `tap leaked into speechDurSec=${cTap.speechDurSec}`);
    assert.equal(cTap.pauses.length, 0, 'tap must not create fake pause');

    // 2) Quiet voice (amp 0.015 => RMS ~0.0106) still extracts voiced pitch contour cleanly
    const quiet = concat(
      new Float32Array(sr * 0.2),
      makeSineAtHz(sr, 1.0, 190, 0.015),
      new Float32Array(sr * 0.2),
    );
    const cQuiet = extractPitchContour(quiet, sr);
    assert.equal(cQuiet.hasSpeech, true);
    assert.ok(cQuiet.voicedCount >= 60, `quiet voice voicedCount=${cQuiet.voicedCount}`);

    // 3) Steep 9-semitone sentence-end fall (260Hz -> 155Hz) is clamped instead of dropped
    const steep = concat(
      makeSineAtHz(sr, 0.8, 260, 0.3),
      makeSineAtHz(sr, 0.4, 155, 0.3),
    );
    const cSteep = extractPitchContour(steep, sr);
    const tailNonNull = cSteep.st.slice(-25).filter((v) => v !== null).length;
    assert.ok(tailNonNull >= 15, `steep fall tail lost: ${tailNonNull}/25`);

    // 4) 48kHz 4-second audio downsamples & finishes cleanly with accurate median Hz
    const pcm48 = concat(
      new Float32Array(48000 * 0.2),
      makeSineAtHz(48000, 3.6, 210, 0.3),
      new Float32Array(48000 * 0.2),
    );
    const c48 = extractPitchContour(pcm48, 48000);
    assert.equal(c48.hasSpeech, true);
    assert.ok(Math.abs(c48.medianHz - 210) < 6, `48kHz medianHz=${c48.medianHz}`);

    // 5) Ambient background noise (RMS ~0.0055) must NOT inflate duration or erase pauses!
    const noisyBase = concat(
      new Float32Array(sr * 0.8),
      makeSineAtHz(sr, 0.7, 200, 0.25),
      new Float32Array(sr * 0.55), // 0.55s pause
      makeSineAtHz(sr, 0.7, 190, 0.25),
      new Float32Array(sr * 0.8),
    );
    // Deterministic pseudo-random ambient noise RMS ~0.0055
    let seed = 1337;
    for (let i = 0; i < noisyBase.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = ((seed / 0xffffffff) * 2 - 1) * 0.0095; // uniform [-0.0095, 0.0095] -> RMS ~0.0055
      noisyBase[i] += n;
    }
    const cNoisy = extractPitchContour(noisyBase, sr);
    assert.equal(cNoisy.hasSpeech, true);
    assert.ok(cNoisy.speechDurSec < 2.25, `ambient noise inflated dur=${cNoisy.speechDurSec}`);
    assert.equal(cNoisy.pauses.length, 1, 'ambient noise must not erase 0.55s pause');

    // 6) Paired trailing tap-clicks (two 15ms clicks 0.1s apart after 0.6s gap) must be stripped!
    const pairedTaps = concat(
      new Float32Array(sr * 0.2),
      makeSineAtHz(sr, 1.2, 200, 0.3),
      new Float32Array(sr * 0.6),
      makeSineAtHz(sr, 0.015, 220, 0.15),
      new Float32Array(sr * 0.08),
      makeSineAtHz(sr, 0.015, 220, 0.15),
      new Float32Array(sr * 0.2),
    );
    const cPaired = extractPitchContour(pairedTaps, sr);
    assert.ok(cPaired.speechDurSec < 1.45, `paired taps leaked into dur=${cPaired.speechDurSec}`);
    assert.equal(cPaired.pauses.length, 0, 'paired taps must not create fake pause');

    // 7) 3-second sliding-min voice threshold stays immune to loud speech frames & tracks ambient noise
    const win = [
      { t: 1000, rms: 0.012 },
      { t: 1500, rms: 0.18 }, // loud speech must NOT pull noise floor up!
      { t: 2200, rms: 0.15 },
      { t: 2800, rms: 0.011 },
    ];
    const thr = computeLiveVoiceThreshold(win, 3000, 3000);
    assert.ok(Math.abs(thr - 0.011 * 2.2) < 0.001, `sliding min thr=${thr}`);
    // Quiet room floor clamps to 0.0035 minimum for soft microphones
    assert.equal(computeLiveVoiceThreshold([{ t: 2900, rms: 0.001 }], 3000, 3000), 0.0035);

    // 8) Short unvoiced consonant gap (140ms) bridges smoothly into one continuous Bezier curve, while >=0.35s pause stays broken
    const withConsonantAndPause = concat(
      new Float32Array(sr * 0.2),
      makeSineAtHz(sr, 0.35, 200, 0.3),
      new Float32Array(Math.round(sr * 0.14)), // 140ms unvoiced consonant gap -> should bridge!
      makeSineAtHz(sr, 0.35, 225, 0.3),
      new Float32Array(Math.round(sr * 0.45)), // 450ms real pause -> must stay broken!
      makeSineAtHz(sr, 0.4, 185, 0.3),
      new Float32Array(sr * 0.2),
    );
    const cBridge = extractPitchContour(withConsonantAndPause, sr);
    assert.equal(cBridge.pauses.length, 1, 'only 450ms pause counted');
    const pBridge = buildPitchSvgPath(cBridge.st, cBridge.hopSec, 2.5, 44, 280, 12, 150);
    const subpathCount = (pBridge.d.match(/M/g) || []).length;
    assert.equal(subpathCount, 2, `expected 2 continuous phrase curves split only at pause, got ${subpathCount}`);
    assert.ok(pBridge.d.includes('C'), 'should produce smooth cubic Bezier curves');

    // 9) Low male voice (105Hz) at 48kHz with slight mic hiss decimated accurately inside estimateSingleFramePitchHz
    const f48Low = makeSineAtHz(48000, 0.04, 105, 0.25);
    let hSeed = 42;
    for (let i = 0; i < f48Low.length; i++) {
      hSeed = (hSeed * 1664525 + 1013904223) >>> 0;
      f48Low[i] += ((hSeed / 0xffffffff) * 2 - 1) * 0.006;
    }
    const hzLow = estimateSingleFramePitchHz(f48Low, 48000);
    assert.ok(hzLow !== null && Math.abs(hzLow - 105) < 4, `48kHz low male voice got ${hzLow}`);

    // 10) Genuine short sentence-end falling syllable (150ms at -5.5st) must NOT be deleted by vocal-fry filter
    const endFall = concat(
      new Float32Array(sr * 0.15),
      makeSineAtHz(sr, 0.9, 200, 0.3),
      new Float32Array(Math.round(sr * 0.04)), // brief consonant
      makeSineAtHz(sr, 0.16, 146, 0.28), // -5.45st normal falling ending
      new Float32Array(sr * 0.15),
    );
    const cEndFall = extractPitchContour(endFall, sr);
    const endVals = cEndFall.st.slice(-14).filter((v) => v !== null);
    assert.ok(endVals.length >= 6 && Math.min(...endVals) < -3.5, `ending fall lost: ${JSON.stringify(endVals)}`);

    // 11) Long 7-second sentence preserves narrow 140ms +5st intonation peak height in buildPitchSvgPath
    const longSt = new Array(700).fill(0);
    for (let i = 340; i < 354; i++) {
      const u = (i - 340) / 13;
      longSt[i] = Number((5.0 * Math.sin(Math.PI * u)).toFixed(2));
    }
    const longPath = buildPitchSvgPath(longSt, 0.01, 7.5, 44, 296, 12, 150);
    // Extract all Y coordinates from path; 0st -> y=97, +5st -> y=47 (peak must reach well above y=58 => >= +3.9st)
    const ys = [...longPath.d.matchAll(/,(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    const minY = Math.min(...ys);
    assert.ok(minY <= 58, `long-sentence peak attenuated: minY=${minY} (expected <=58)`);
  });
});
