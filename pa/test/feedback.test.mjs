import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanMisreads,
  compareReasonText,
  isMajorMisread,
  isOldScoring,
  markPhraseOnce,
  pickCompareIssue,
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

describe('feedback.js: "compare here" sentence', () => {
  const iss = (segment_index, category = 'intonation', severity = 'low') => ({ segment_index, category, severity, phrase: 'the lamps', issue: '약간 단조로움' });
  const att = (n, phrase_issues, extra = {}) => ({
    id: `a${n}`,
    status: 'done',
    created_at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
    feedback: { verdict: 'ok', phrase_issues, misread_items: [], ...extra },
  });
  const all = () => true;
  const segOf = (a, list, can = all) => pickCompareIssue(a, list, can)?.seg ?? null;

  it('alternates when the same two sentences keep being noted', () => {
    const list = [0, 1, 2, 3].map((n) => att(n, [iss(1), iss(2)]));
    assert.deepEqual(list.map((a) => segOf(a, list)), [1, 2, 1, 2]);
  });

  it('keeps the only candidate and prefers the repeatedly noted one', () => {
    const only = [0, 1].map((n) => att(n, [iss(4)]));
    assert.deepEqual(only.map((a) => segOf(a, only)), [4, 4]);
    const list = [att(0, [iss(5)]), att(1, [iss(5)]), att(2, [iss(3)]), att(3, [iss(1), iss(5)])];
    assert.equal(segOf(list[3], list), 5);
  });

  it('ignores newer recordings, so an old result keeps its card', () => {
    const first = att(0, [iss(1), iss(2)]);
    assert.equal(segOf(first, [first]), segOf(first, [att(2, [iss(2)]), att(1, [iss(2)]), first]));
  });

  it('takes the most severe remark first', () => {
    const a = att(0, [iss(1), iss(3, 'stress', 'high'), iss(3, 'pause', 'low')]);
    assert.equal(pickCompareIssue(a, [a], all).issue.category, 'stress');
  });

  it('shows no card when nothing can be compared reliably', () => {
    assert.equal(segOf(att(0, [iss(1, 'pronunciation'), iss(2, 'tone')]), []), null);
    assert.equal(segOf(att(0, [iss(1)], { misread_items: [{ segment_index: 1 }] }), []), null);
    assert.equal(segOf(att(0, [iss(1)]), [], () => false), null);
    assert.equal(segOf(att(0, [iss(1)], { verdict: 'script_mismatch' }), []), null);
    assert.equal(segOf({ ...att(0, [iss(1)]), status: 'acoustic_only' }, []), null);
    assert.equal(segOf(att(0, []), []), null);
  });

  it('names the phrase only when it is in the sentence and not already in the remark', () => {
    const s = 'The season is on, and the lamps are bright.';
    assert.equal(compareReasonText(iss(1), s), 'AI 의견 · “the lamps” 약간 단조로움');
    assert.equal(compareReasonText({ phrase: 'other words', issue: '휴지가 김.' }, s), 'AI 의견 · 끊어읽기가 김');
    assert.equal(compareReasonText({ phrase: 'bright', issue: 'bright 강세 약함' }, s), 'AI 의견 · bright 강세 약함');
  });
});
