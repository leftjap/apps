import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getAudioConstraints, pickRecorderMime } from '../src/recorder.js';
import { PA_STORAGE_KEYS } from '../src/api.js';

const ROOT = new URL('..', import.meta.url).pathname;

describe('recorder.js: iOS Safari constraints & MIME fallback', () => {
  it('disables echoCancellation, noiseSuppression, and autoGainControl', () => {
    const c = getAudioConstraints();
    assert.equal(c.audio.echoCancellation, false);
    assert.equal(c.audio.noiseSuppression, false);
    assert.equal(c.audio.autoGainControl, false);
  });

  it('prefers audio/mp4 over audio/webm for iOS Safari compatibility', () => {
    const iosMime = pickRecorderMime((m) => m.startsWith('audio/mp4'));
    assert.equal(iosMime.startsWith('audio/mp4'), true);

    const chromeMime = pickRecorderMime((m) => m === 'audio/webm;codecs=opus');
    assert.equal(chromeMime, 'audio/webm;codecs=opus');

    const fallback = pickRecorderMime(() => false);
    assert.equal(fallback, '');
  });
});

describe('api.js: localStorage isolation', () => {
  it('uses pa: prefix for all storage keys and never touches sb- keys', () => {
    const vals = Object.values(PA_STORAGE_KEYS);
    assert.ok(vals.length >= 3);
    for (const k of vals) {
      assert.equal(k.startsWith('pa:'), true, `key ${k} must start with pa:`);
      assert.equal(k.includes('sb-'), false);
    }
  });
});

describe('build output & public repo zero-leak guard', () => {
  it('dist/index.html exists, is under 500KB, and contains zero forbidden strings', () => {
    const distHtml = join(ROOT, 'dist', 'index.html');
    assert.equal(existsSync(distHtml), true, 'dist/index.html must exist');
    const content = readFileSync(distHtml, 'utf8');
    assert.ok(Buffer.byteLength(content) < 500_000, 'dist/index.html must stay under 500KB');

    const forbidden = [
      'supabase-js',
      'createClient',
      'service_role',
      'GEMINI_API_KEY',
      'PA_ACCESS_PIN',
      'PA_TOKEN_SECRET',
    ];
    const lower = content.toLowerCase();
    for (const term of forbidden) {
      assert.equal(lower.includes(term.toLowerCase()), false, `Forbidden string leaked in dist: ${term}`);
    }
  });

  it('dist/index.html contains V4 Duet UI, 7-factor UI, solo listen, dual-only compare, v3-wave, and omits coach-ribbon/lock/jargon', () => {
    const content = readFileSync(join(ROOT, 'dist', 'index.html'), 'utf8');
    assert.equal(content.includes('방송문 AI 어시스턴트'), true);
    assert.equal(content.includes('PA Voice Coach'), false);
    assert.equal(content.includes('btn-logout'), false);
    assert.equal(content.includes('끊어읽기'), true);
    assert.equal(content.includes('성량'), true);
    assert.equal(content.includes('내 녹음 듣기'), true);
    assert.equal(content.includes('동시 비교 재생'), true);
    assert.equal(content.includes('연속 비교'), false);
    assert.equal(content.includes('v3-wave'), true);
    assert.equal(content.includes('duet-player'), true);
    assert.equal(content.includes('다시 녹음하기'), true);
    assert.equal(content.includes('다른 방송문'), true);
    assert.equal(content.includes('btn-script-menu'), true);
    assert.equal(content.includes('coach-ribbon'), false);
  });
});
