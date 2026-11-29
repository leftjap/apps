import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LEVELS, loadCard, checkCard, cardWords, anchorsOf } from '../probe/cards.mjs';
import { settle } from '../probe/build-puzzles.mjs';
import { ANSWERS } from '../probe/config.mjs';

// 점수의 뜻과 등급은 docs/design.md 에 있다. 정답마다 카드(probe/cards/)가 등급별 묶음과 기준 낱말을 정한다.
test('등급의 점수 범위는 99, 95~98, 85~94, 70~84, 50~69, 30~49, 10~29, 0~9 로 빈틈없이 이어진다', () => {
  const bands = [...new Set(Object.values(LEVELS).map((l) => l.band.join('~')))];
  assert.deepEqual(bands, ['99~99', '95~98', '85~94', '70~84', '50~69', '30~49', '10~29', '0~9']);
});

test('95점 이상이 될 수 있는 등급은 같은 말, 한 가지, 가장 좁은 갈래뿐이다', () => {
  assert.deepEqual(Object.keys(LEVELS).filter((k) => LEVELS[k].band[0] >= 95), ['S', 'K', 'G1']);
});

test('정답마다 카드가 있고 카드에 잘못이 없다', () => {
  assert.deepEqual(cardWords().sort(), ANSWERS.map((a) => a.word).sort());
  for (const { word } of ANSWERS) assert.deepEqual(checkCard(loadCard(word)), [], word);
});

test('카드 검사는 범위를 벗어난 기준 점수와 두 묶음에 든 기준 낱말을 잡아낸다', () => {
  const card = { word: '가', groups: [{ lv: 'G1', id: 'G1', name: 'x', a: { 나: 94, 다: 96 } }, { lv: 'G2', id: 'G2', name: 'y', a: { 다: 90 } }] };
  const problems = checkCard(card).join('\n');
  assert.match(problems, /나 94/);
  assert.match(problems, /다: G1 와 G2/);
});

const card = { word: '가', groups: [{ lv: 'G1', id: 'G1', name: 'x', a: {} }, { lv: 'T1', id: 'T1', name: 'y', a: {} }, { lv: 'T2', id: 'T2', name: 'z', a: {} }] };

test('채점자들의 점수는 가운데 값으로 합친다', () => {
  assert.deepEqual(settle([[72, 'T2'], [80, 'T2'], [40, 'X1']], card), [72, 'T2']);
  assert.deepEqual(settle([[72, 'T2'], [78, 'T2']], card), [75, 'T2']);
});

test('묶음은 가장 많이 고른 것을 쓰고 점수는 그 묶음의 범위 안에 둔다', () => {
  assert.deepEqual(settle([[88, 'T1'], [86, 'T1'], [45, 'X1'], [44, 'X1'], [87, 'T1']], card), [86, 'T1']);
  assert.deepEqual(settle([[72, 'T2'], [86, 'T1'], [74, 'T2']], card), [74, 'T2']);
  assert.deepEqual(settle([[60, 'T2'], [62, 'T2'], [40, 'X1']], card), [70, 'T2']);
});

test('판정이 반반으로 갈리면 낮은 쪽으로 내리지 않고 두 점수의 가운데를 쓴다', () => {
  // 한 번은 장면 묶음(78점), 한 번은 기준 낱말을 거쳐 닿는 말(39점): 가운데 점수를 쓰고, 묶음 이름은 묶음을 고른 쪽 것을 남긴다
  assert.deepEqual(settle([[78, 'T2'], [39, 'X1']], card), [59, 'T2']);
  assert.deepEqual(settle([[74, 'T2'], [88, 'T1']], card), [81, 'T2']);
  // 가운데 점수가 50점에 못 미치면 묶음에 들지 않는 말이고, 등급은 점수에 맞춘다
  assert.deepEqual(settle([[72, 'T2'], [20, 'X2']], card), [46, 'X1']);
  assert.deepEqual(settle([[42, 'X1'], [20, 'X2']], card), [31, 'X1']);
  assert.deepEqual(settle([[40, 'X1'], [0, 'N']], card), [20, 'X2']);
  assert.deepEqual(settle([[97, 'G1'], [90, 'T1']], card), [94, 'T1']);
  // 95점 이상은 단서가 될 수 있는 낱말이므로, 한쪽만 가장 가까운 이웃으로 본 낱말은 94점까지다
  assert.deepEqual(settle([[96, 'G1'], [94, 'T1']], card), [94, 'T1']);
  assert.deepEqual(settle([[96, 'G1'], [95, 'G1'], [94, 'T1'], [93, 'T1']], card), [94, 'T1']);
});

test('장면 낱말은 95점을 넘지 못한다', () => {
  assert.deepEqual(settle([[96, 'T1'], [95, 'T1'], [96, 'G1']], card), [94, 'T1']);
  assert.deepEqual(settle([[96, 'G1'], [95, 'G1'], [90, 'T1']], card), [95, 'G1']);
});

const puzzles = JSON.parse(readFileSync(new URL('../site/data/puzzles.json', import.meta.url), 'utf8'));

test('문제마다 단서는 95점 이상이고 뒤로 갈수록 높으며 정답을 드러내지 않는다', () => {
  assert.equal(puzzles.length, ANSWERS.length);
  for (const p of puzzles) {
    assert.ok(p.hints.length >= 3, `${p.answer}: 단서가 셋보다 적다`);
    let prev = 94;
    for (const h of p.hints) {
      assert.ok(h.score > prev, `${p.answer}: ${h.word} ${h.score}`);
      assert.ok(!h.word.includes(p.answer) && !p.answer.includes(h.word), `${p.answer}: ${h.word}`);
      prev = h.score;
    }
  }
});

// 점수표의 낱말 끝에 붙은 숫자는 점수의 소수 첫째 자리다(정수 부분은 판정, 소수 부분은 쓰임새 유사도)
test('문제의 점수표는 10~99점이고 기준 낱말은 정수 부분이 카드의 점수 그대로다', () => {
  for (const p of puzzles) {
    const scores = {};
    for (const [score, group, words] of p.table) {
      assert.ok(score >= 10 && score <= 99, `${p.answer}: ${score}`);
      for (const token of words.split(' ')) { const w = token.slice(0, -1); assert.match(token.slice(-1), /\d/, `${p.answer}: ${token}`); assert.ok(!(w in scores), `${p.answer}: ${w} 가 두 번 나온다`); scores[w] = [score, group]; }
    }
    const loaded = loadCard(p.answer);
    for (const [w, [s, id]] of Object.entries(anchorsOf(loaded))) assert.deepEqual(scores[w], [s, loaded.groups.findIndex((g) => g.id === id)], `${p.answer}: ${w}`);
    assert.ok(!(p.answer in scores));
  }
});

test('95점 이상인 낱말은 같은 말, 한 가지, 가장 좁은 갈래의 묶음에만 있다', () => {
  for (const p of puzzles) {
    const top = loadCard(p.answer).groups.map((g, i) => (['S', 'K', 'G1'].includes(g.lv) ? i : -1)).filter((i) => i >= 0);
    for (const [score, group, words] of p.table) if (score >= 95) assert.ok(top.includes(group), `${p.answer}: ${words} ${score}`);
  }
});
