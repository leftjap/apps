import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { trimSilence, analyzePcm, compareMetrics, encodeMono16kWav, buildSegmentsFromPauses, sliceWaveBars, sliceWaveBarsFromMetrics, computeVolumeSimilarity, computeSegmentVolumeSimilarity, decodeRms50ms } from '../src/audio.js';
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
