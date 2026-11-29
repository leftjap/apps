import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TRIES, createGame, guess, shareText, relationOf, recordText } from '../site/game.mjs';

// 단서는 유사도 95점 이상이고 뒤로 갈수록 높다. 틀릴 때마다 다음 단서가 열린다.
// scores 에는 정답과 관계가 있는 단어만 들어 있다(값은 [점수, 묶음 번호], 묶음이 없으면 [점수]). words 는 사전에 있는 단어 전체다.
const puzzle = {
  no: 1,
  answer: '우비',
  hints: [
    { word: '장화', score: 96 },
    { word: '우산', score: 97 },
    { word: '비옷', score: 99 },
  ],
  groups: ['같은 말', '우비의 한 가지', '비를 막으려고 쓰거나 신는 것', '비의 종류와 비 오는 때'],
  scores: { 장화: [96, 2], 우산: [97, 2], 비옷: [99, 0], 판초: [98, 1], 장마: [84, 3], 소나기: [82, 3], 예보: [38], 기상청: [15] },
};
const words = new Set(['우비', '장화', '우산', '비옷', '판초', '장마', '소나기', '예보', '기상청', '저축', '연필', '김치', '냉장고', '안경', '의자']);
const start = () => createGame(puzzle, words);

test('도전 횟수는 다섯 번이다', () => {
  assert.equal(MAX_TRIES, 5);
});

test('시작하면 첫 단서 하나만 열려 있다', () => {
  assert.deepEqual(start().hints, [{ word: '장화', score: 96 }]);
});

test('점수표에 있는 오답은 점수를 돌려주고 도전 횟수를 쓰고 다음 단서를 연다', () => {
  const g = start();
  const r = guess(g, '소나기');
  assert.equal(r.kind, 'scored');
  assert.equal(r.score, 82);
  assert.deepEqual(g.tries, [{ word: '소나기', score: 82, relation: '이어지는 말 · 비의 종류와 비 오는 때' }]);
  assert.deepEqual(g.hints.map((h) => h.word), ['장화', '우산']);
  assert.equal(g.done, false);
});

test('사전에는 있지만 점수표에 없는 단어는 관계없는 말로 처리하고 도전 횟수를 쓰고 다음 단서를 연다', () => {
  const g = start();
  const r = guess(g, '저축');
  assert.equal(r.kind, 'far');
  assert.deepEqual(g.tries, [{ word: '저축', score: null, relation: '관계없는 말' }]);
  assert.deepEqual(g.hints.map((h) => h.word), ['장화', '우산']);
});

test('사전에도 없는 말은 도전 횟수를 쓰지 않고 단서도 열지 않는다', () => {
  const g = start();
  assert.equal(guess(g, '판초우의').kind, 'unknown');
  assert.equal(g.tries.length, 0);
  assert.equal(g.hints.length, 1);
});

test('정답을 맞히면 끝나고 맞힌 것으로 기록하며 단서를 더 열지 않는다', () => {
  const g = start();
  guess(g, '소나기');
  const r = guess(g, '우비');
  assert.equal(r.kind, 'correct');
  assert.equal(g.done, true);
  assert.equal(g.solved, true);
  assert.deepEqual(g.tries[1], { word: '우비', score: 100, relation: '정답' });
  assert.equal(g.hints.length, 2);
});

test('앞뒤와 사이의 공백은 무시한다', () => {
  assert.equal(guess(start(), '  우 비 ').kind, 'correct');
});

test('이미 넣은 단어와 열려 있는 단서 단어는 도전 횟수를 쓰지 않는다', () => {
  const g = start();
  guess(g, '소나기');
  guess(g, '저축');
  assert.equal(guess(g, '소나기').kind, 'duplicate');
  assert.equal(guess(g, '저축').kind, 'duplicate');
  assert.equal(guess(g, '장화').kind, 'clue');
  assert.equal(guess(g, '우산').kind, 'clue');
  assert.equal(g.tries.length, 2);
});

test('아직 열리지 않은 단서 단어를 넣으면 오답으로 채점하고 그 단어는 단서로 다시 내지 않는다', () => {
  const g = start();
  const r = guess(g, '우산');
  assert.equal(r.kind, 'scored');
  assert.equal(r.score, 97);
  assert.deepEqual(g.hints.map((h) => h.word), ['장화', '비옷']);
});

test('단서가 모두 열린 뒤에는 틀려도 더 열지 않는다', () => {
  const g = start();
  for (const w of ['소나기', '연필', '장마']) guess(g, w);
  assert.deepEqual(g.hints.map((h) => h.word), ['장화', '우산', '비옷']);
  guess(g, '판초');
  assert.equal(g.hints.length, 3);
  assert.equal(g.done, false);
});

test('빈 입력은 무시한다', () => {
  const g = start();
  assert.equal(guess(g, '   ').kind, 'empty');
  assert.equal(g.tries.length, 0);
});

test('다섯 번 틀리면 끝나고 못 맞힌 것으로 기록한다', () => {
  const g = start();
  for (const w of ['연필', '김치', '냉장고', '안경']) guess(g, w);
  assert.equal(g.done, false);
  guess(g, '의자');
  assert.equal(g.done, true);
  assert.equal(g.solved, false);
  assert.equal(guess(g, '저축').kind, 'over');
  assert.equal(g.tries.length, 5);
});

test('공유 문구에는 정답과 넣은 단어와 단서가 들어가지 않고 점수만 들어간다', () => {
  const g = start();
  guess(g, '저축');
  guess(g, '소나기');
  guess(g, '우비');
  const text = shareText(g);
  assert.match(text, /히든 워드 1번/);
  assert.match(text, /3\/5/);
  assert.match(text, /10↓ → 82\.0 → 정답/);
  for (const w of ['우비', '소나기', '저축', '장화', '우산', '비옷']) assert.ok(!text.includes(w), `${w} 가 공유 문구에 들어갔다`);
});

test('못 맞힌 판의 공유 문구는 X/5 로 적는다', () => {
  const g = start();
  for (const w of ['연필', '김치', '냉장고', '안경', '의자']) guess(g, w);
  const text = shareText(g);
  assert.match(text, /X\/5/);
  assert.ok(!text.includes('우비'));
});

test('점수마다 어떤 관계인지 말로 알려 준다', () => {
  assert.equal(relationOf(puzzle, '비옷'), '같은 말');
  // 묶음 이름에 정답이 들어 있으면 가린다(이름을 보고 정답을 알게 되면 안 된다)
  assert.equal(relationOf(puzzle, '판초'), '가장 가까운 이웃 · ○○의 한 가지');
  assert.equal(relationOf(puzzle, '우산'), '가장 가까운 이웃 · 비를 막으려고 쓰거나 신는 것');
  assert.equal(relationOf(puzzle, '소나기'), '이어지는 말 · 비의 종류와 비 오는 때');
  assert.equal(relationOf(puzzle, '예보'), '멀리 이어지는 말');
  assert.equal(relationOf(puzzle, '기상청'), '겨우 이어지는 말');
  assert.equal(relationOf(puzzle, '저축'), '관계없는 말');
  assert.equal(relationOf(puzzle, '우비'), '정답');
});

test('사전에 없는 말도 무엇을 넣었는지는 남긴다', () => {
  const g = start();
  guess(g, '판초우의');
  guess(g, '판초우의');
  assert.deepEqual(g.unknown, ['판초우의']);
});

test('풀이 기록은 문제마다 단서, 넣은 단어, 점수, 관계를 글로 적는다', () => {
  const g1 = start();
  guess(g1, '저축');
  guess(g1, '판초우의');
  guess(g1, '소나기');
  guess(g1, '우비');
  const g2 = createGame({ ...puzzle, no: 2 }, words);
  guess(g2, '예보');
  const g3 = createGame({ ...puzzle, no: 3 }, words);
  assert.equal(recordText([g1, g2, g3]), [
    '[1번] 정답 우비 · 3번 만에 맞힘',
    '단서: 장화 96.0 → 우산 97.0 → 비옷 99.0',
    '1. 저축 10점 미만 (관계없는 말)',
    '2. 소나기 82.0 (이어지는 말 · 비의 종류와 비 오는 때)',
    '3. 우비 정답',
    '사전에 없다고 나온 말: 판초우의',
    '',
    '[2번] 푸는 중 · 도전 1번',
    '단서: 장화 96.0 → 우산 97.0',
    '1. 예보 38.0 (멀리 이어지는 말)',
  ].join('\n'));
});

test('못 맞힌 판의 풀이 기록에는 정답을 적는다', () => {
  const g = start();
  for (const w of ['연필', '김치', '냉장고', '안경', '의자']) guess(g, w);
  assert.match(recordText([g]), /^\[1번\] 정답 우비 · 못 맞힘/);
});

test('아무 문제도 풀지 않았으면 풀이 기록은 비어 있다', () => {
  assert.equal(recordText([start()]), '');
});

test('문제 데이터의 표(점수, 묶음 번호, 낱말들)를 낱말별 점수로 푼다. 낱말 끝의 숫자는 점수의 소수 첫째 자리다', () => {
  const packed = { no: 9, answer: '우비', hints: [{ word: '우산', score: 96.3 }], groups: ['같은 말', '비를 막는 것'], table: [[99, 0, '비옷2 우의0'], [96, 1, '우산3'], [38, -1, '예보7']] };
  const g = createGame(packed, words);
  assert.deepEqual(g.puzzle.scores, { 비옷: [99.2, 0], 우의: [99, 0], 우산: [96.3, 1], 예보: [38.7, -1] });
  assert.equal(guess(g, '예보').relation, '멀리 이어지는 말');
  assert.equal(guess(g, '비옷').relation, '같은 말');
  assert.match(shareText(g), /38\.7 → 99\.2/);
});
