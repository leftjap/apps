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
  computeSpeechLevel,
  matchPairGains,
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

  it('reports the same pauses and duration regardless of microphone level', () => {
    const sr = 16000;
    const noise = (sec) => Float32Array.from({ length: Math.floor(sr * sec) }, (_, i) => (((i * 7919) % 200) / 100 - 1) * 0.0005);
    const buf = concat(noise(1), makeTone(sr, 1.5, 0.3), noise(0.6), makeTone(sr, 1.5, 0.05), noise(0.8), makeTone(sr, 1, 0.2), noise(1));
    const base = analyzePcm(buf, sr);
    assert.equal(base.pauseCount, 2);
    for (const gain of [0.3, 0.1, 0.03]) {
      const m = analyzePcm(buf.map((v) => v * gain), sr);
      assert.deepEqual([m.pauseCount, m.trimmedDurationSec, m.speechRatio], [base.pauseCount, base.trimmedDurationSec, base.speechRatio]);
    }
    const sparse = analyzePcm(concat(noise(20), makeTone(sr, 1.5, 0.2), noise(20)), sr);
    assert.ok(Math.abs(sparse.trimmedDurationSec - 1.5) <= 0.1);
    assert.equal(analyzePcm(noise(5), sr).hasSpeech, false);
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

  it('buildSegmentsFromPauses is not thrown off by a long pause inside a later sentence', () => {
    // Sentences are spoken at 0-4, 4.8-5.8 and 6.6-13; the last one has a long pause at 8.6-11.
    const p = (startSec, endSec) => ({ startSec, endSec, durationSec: endSec - startSec });
    const segs = buildSegmentsFromPauses(
      ['a'.repeat(40), 'b'.repeat(10), 'c'.repeat(40)],
      { durationSec: 13, trimStartSec: 0, trimEndSec: 13, pauses: [p(4, 4.8), p(5.8, 6.6), p(8.6, 11)] },
    );
    assert.deepEqual(segs.map((s) => [s.start_sec, s.end_sec]), [[0, 4.55], [4.25, 6.35], [6.05, 13]]);
  });

  it('buildSegmentsFromPauses falls back to text length when there are too few pauses', () => {
    const segs = buildSegmentsFromPauses(['aaaa', 'bbbb', 'cccc'], { durationSec: 9, trimStartSec: 0, trimEndSec: 9, pauses: [] });
    assert.equal(segs.length, 3);
    for (const s of segs) assert.ok(s.start_sec < s.end_sec);
  });

  it('matchPairGains makes both sides equally loud without clipping', () => {
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-3, `${a} vs ${b}`);
    const level = (rms, peak) => ({ rms, peak });
    let g = matchPairGains(level(0.1, 0.4), level(0.05, 0.2)); // mine quieter
    near(g.model, 1); near(g.mine, 2);
    g = matchPairGains(level(0.1, 0.4), level(0.2, 0.8)); // mine louder: turned down
    near(g.model, 1); near(g.mine, 0.5);
    g = matchPairGains(level(0.1, 0.4), level(0.01, 0.0445)); // mine limited: the reference comes down to meet it
    near(g.mine, 8); near(0.1 * g.model, 0.01 * g.mine);
    g = matchPairGains(level(0.1, 0.4), level(0.05, 0.89)); // a click limits the boost
    near(g.mine, 1); near(0.1 * g.model, 0.05);
    g = matchPairGains(level(0, 0), level(0, 0));
    near(g.model, 1); near(g.mine, 1);
  });

  it('computeSpeechLevel ignores pauses inside the sentence', () => {
    const sr = 16000;
    const tone = makeTone(sr, 1, 0.2);
    const gappy = concat(tone, new Float32Array(sr * 2), tone);
    const a = computeSpeechLevel(tone, sr, 0, 1).rms;
    const b = computeSpeechLevel(gappy, sr, 0, 4).rms;
    assert.ok(Math.abs(a - b) < 0.005, `${a} vs ${b}`);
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
