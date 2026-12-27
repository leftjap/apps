import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanMisreads,
  isMajorMisread,
  isOldScoring,
  markPhraseOnce,
  plainFeedbackText,
  withSentenceNote,
} from '../src/feedback.js';
import { renderScriptHtml } from '../src/markup.js';

const sub = (expected, heard, seg = 0) => ({ seg, expected, heard, kind: 'sub' });

describe('feedback.js: displayed feedback matches what was measured', () => {
  it('drops remarks, spelling variants and duplicates but keeps real misreads', () => {
    const kept = cleanMisreads([
      sub('garden', 'garden (발음 불분명)'),
      sub('raincoat', 'rain coat'),
      sub('Quiet', 'quiet'),
      sub('the hall', '말더듬 후 수정'),
      sub('lamp', 'lamb'),
      sub('lamp', 'lamb'),
      { seg: 1, expected: 'a', heard: '', kind: 'omit' },
      { seg: 1, expected: 'a', heard: '', kind: 'omit' },
      { seg: 0, expected: '', heard: 'And', kind: 'insert' },
    ]);
    assert.deepEqual(kept.map((m) => `${m.kind}:${m.expected}>${m.heard}`), [
      'sub:lamp>lamb', 'omit:a>', 'omit:a>', 'insert:>And',
    ]);
    assert.equal(cleanMisreads([sub('정원', '정문')], 'ko').length, 1);
  });

  it('shows the script warning only when misreads actually lowered the score', () => {
    assert.equal(isMajorMisread('ok', 0.98, 4), false);
    assert.equal(isMajorMisread('ok', 0.95, 2), true);
    assert.equal(isMajorMisread('ok', 0.5, 0), false);
    assert.equal(isMajorMisread('ok', undefined, 3), true);
    assert.equal(isMajorMisread('script_mismatch', 1, 0), true);
  });

  it('labels only scored attempts older than the newest scoring version', () => {
    const at = (v, status = 'done') => ({ status, total_score: status === 'done' ? 80 : null, feedback: { score_version: v } });
    const list = [at(3), at(2), at(2, 'error')];
    assert.deepEqual(list.map((a) => isOldScoring(a, list)), [false, true, false]);
    assert.equal(isOldScoring(at(2), [at(2)]), false);
  });

  it('links item remarks to sentence remarks and removes jargon', () => {
    const issues = [{ category: 'intonation', segment_index: 4 }, { category: 'intonation', segment_index: 1 }, { category: 'pause', segment_index: 0 }];
    assert.equal(withSentenceNote('안정적인 억양입니다.', 'intonation', issues), '안정적인 억양입니다 · 2·5번 문장에 다듬을 곳이 있어요');
    assert.equal(withSentenceNote('알맞은 속도', 'speed', issues), '알맞은 속도');
    assert.equal(plainFeedbackText('glow[ɡloʊ] 뒤 휴지를 살려 주세요'), 'glow 뒤 끊어읽기를 살려 주세요');
    assert.equal(renderScriptHtml('a / b // c').includes('휴지'), false);
  });

  it('marks whole words only, and never guesses between repeated words', () => {
    assert.equal(markPhraseOnce('The season is on now', 'on'), 'The season is <mark class="mis-mark">on</mark> now');
    assert.equal(markPhraseOnce('on and on', 'on'), 'on and on');
  });

  it('result screen no longer shows a score delta', () => {
    const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
    assert.equal(/직전 대비|▲\$|▼\$/.test(main), false);
  });
});
