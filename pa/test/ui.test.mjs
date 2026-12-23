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

  it('prefers audio/mp4 on Safari and audio/webm on Chromium when both are supported', () => {
    const safariUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const chromeUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    const iosMime = pickRecorderMime((m) => m.startsWith('audio/mp4'), safariUa);
    assert.equal(iosMime.startsWith('audio/mp4'), true);

    const safariBoth = pickRecorderMime(() => true, safariUa);
    assert.equal(safariBoth, 'audio/mp4;codecs=mp4a.40.2');

    const chromeBoth = pickRecorderMime(() => true, chromeUa);
    assert.equal(chromeBoth, 'audio/webm;codecs=opus');

    const chromeMime = pickRecorderMime((m) => m === 'audio/webm;codecs=opus', chromeUa);
    assert.equal(chromeMime, 'audio/webm;codecs=opus');

    const fallback = pickRecorderMime(() => false, chromeUa);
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

  it('dist/index.html contains V5 Duet UI, 7-factor UI, onset-aligned mirror graph, 3-button row, and omits legacy listen-compare-card/lock/jargon', () => {
    const content = readFileSync(join(ROOT, 'dist', 'index.html'), 'utf8');
    assert.equal(content.includes('방송문 AI 어시스턴트'), true);
    assert.equal(content.includes('PA Voice Coach'), false);
    assert.equal(content.includes('btn-logout'), false);
    assert.equal(content.includes('끊어읽기'), true);
    assert.equal(content.includes('성량'), true);
    assert.equal(content.includes('내 녹음 전체 듣기'), true);
    assert.equal(content.includes('동시 비교'), true);
    assert.equal(content.includes('다시 연습할 문장'), false);
    assert.equal(content.includes('seg-filter-bar'), false);
    assert.equal(content.includes('btn-auto-next'), true);
    assert.equal(content.includes('mis-card'), true);
    assert.equal(content.includes('factor-ref'), true);
    assert.equal(content.includes('gauge-target'), true);
    assert.equal(content.includes('hero-verdict'), true);
    assert.equal(content.includes('최저 70'), false);
    assert.equal(content.includes('hero-top3'), false);
    assert.equal(content.includes('mirror-svg'), true);
    assert.equal(content.includes('pbtn--both'), true);
    assert.equal(content.includes('연속 비교'), false);
    assert.equal(content.includes('listen-compare-card'), false);
    assert.equal(content.includes('seg-solo-group'), false);
    assert.equal(content.includes('v3-wave'), true);
    assert.equal(content.includes('duet-player'), true);
    assert.equal(content.includes('다시 녹음하기'), true);
    assert.equal(content.includes('다른 방송문'), true);
    assert.equal(content.includes('btn-script-menu'), true);
    assert.equal(content.includes('coach-ribbon'), false);
    assert.equal(content.includes('id="rec-dock"'), true);
    assert.equal(content.includes('rec-floating-bar'), false);
    assert.equal(content.includes('seg-idx'), false);
    assert.equal(content.includes('mp-badge'), true);
    assert.equal(content.includes('viewBox="0 0 1000 96"'), true);
    assert.equal(content.includes('btn-model-speed'), false);
    assert.equal(content.includes('script-play-hint'), false);
    assert.equal(content.includes('잠깐 끊기'), false);
    assert.equal(content.includes('100점 기준'), false);
    assert.equal(content.includes('loading-cat.webp'), true);
    assert.equal(content.includes('radar-svg'), true);
    assert.equal(content.includes('pbtn--mini'), true);
    assert.equal(content.includes('핵심 개선 TOP'), false);
    assert.equal(content.includes('id="dialog-shadow"'), true);
    assert.equal(content.includes('seg-shadow-btn'), true);
    assert.equal(content.includes('따라 말하기'), true);
    assert.equal(content.includes('시작점을 맞췄어요'), true);
    assert.equal(content.includes('세미톤'), false);
    assert.equal(existsSync(join(ROOT, 'dist', 'loading-cat.webp')), true, 'dist/loading-cat.webp must exist');
  });
});
