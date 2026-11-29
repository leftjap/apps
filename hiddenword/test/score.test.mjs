import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreWord } from '../probe/score.mjs';
import { parseLexicon } from '../probe/lexicon.mjs';

// 점수 계산은 정답 카드와 낱말 정보만으로 정해지는 함수다(docs/design.md 「점수 계산」). 게임 중에도 채점 때도 모델을 부르지 않는다.
const card = {
  word: '사자',
  groups: [
    { lv: 'G1', id: 'G1', name: '큰 고양잇과 맹수', a: { 호랑이: 98, 표범: 97 } },
    { lv: 'G2', id: 'G2', name: '맹수와 고양잇과', a: { 맹수: 94, 늑대: 89, 곰: 89, 여우: 86 } },
    { lv: 'T2', id: 'T2', name: '사는 곳과 보는 곳', a: { 초원: 82, 동물원: 80 } },
    { lv: 'G4', id: 'G4', name: '동물', a: { 동물: 69, 개: 66, 토끼: 62, 닭: 54 } },
    { lv: 'T3', id: 'T3', name: '가두고 기르는 일', a: { 사육사: 66, 철창: 62 } },
  ],
};
const lex = parseLexicon([
  '사자\t갈기가 있는 맹수\t맹수,고양잇과,동물\t-\t-\t갈기,초원,사냥,포효,동물원',
  '호랑이\t줄무늬 맹수\t맹수,고양잇과,동물\t범\t-\t줄무늬,산,사냥',
  '표범\t점무늬 맹수\t맹수,고양잇과,동물\t-\t-\t무늬,나무,사냥',
  '늑대\t개와 닮은 들짐승\t맹수,갯과,동물\t-\t-\t울음,달,무리',
  '곰\t덩치 큰 짐승\t맹수,포유류,동물\t-\t-\t겨울잠,꿀,숲',
  '여우\t꾀 많은 들짐승\t갯과,들짐승,동물\t-\t-\t꼬리,꾀,굴',
  '개\t사람이 기르는 짐승\t가축,동물\t-\t-\t산책,목줄,주인',
  '토끼\t귀가 긴 짐승\t가축,동물\t-\t-\t당근,귀,풀',
  '닭\t알을 낳는 새\t가금,새,동물\t-\t-\t달걀,모이,볏',
  '초원\t풀이 난 넓은 들\t들,땅\t-\t-\t풀,말,유목',
  '동물원\t동물을 보는 곳\t시설\t-\t-\t사육사,우리,관람,기린',
  '사육사\t동물을 돌보는 사람\t직업\t-\t-\t동물원,먹이,우리',
  '철창\t쇠로 만든 창살\t창살\t-\t-\t감옥,우리,자물쇠',
  '범\t호랑이\t맹수,동물\t호랑이\t-\t산,가죽',
  '스라소니\t고양이를 닮은 들짐승\t맹수,고양잇과,동물\t-\t-\t숲,사냥,눈',
  '너구리\t개와 닮은 들짐승\t갯과,들짐승,동물\t-\t-\t굴,밤,꼬리',
  '오리\t물에 사는 새\t가금,새,동물\t-\t-\t연못,알,부리',
  '관람\t구경하며 보는 일\t구경\t-\t-\t동물원,전시,입장권,영화',
  '자물쇠\t문을 잠그는 쇠\t잠금장치\t-\t열쇠\t열쇠,문,철창,금고',
  '갈기\t목덜미의 긴 털\t털\t-\t-\t사자,말,목덜미,바람',
  '저축\t돈을 모아 두는 일\t금융\t-\t소비\t은행,통장,이자',
].join('\n'));
const score = (word) => scoreWord(card, lex, word);
const between = (x, lo, hi) => assert.ok(x >= lo && x < hi + 1, `${x} 는 ${lo}~${hi} 밖이다`);

test('정답은 100점이고 기준 낱말은 카드의 점수와 묶음을 그대로 갖는다', () => {
  assert.equal(score('사자').score, 100);
  for (const [w, s, id] of [['호랑이', 98, 'G1'], ['동물', 69, 'G4'], ['철창', 62, 'T3']]) {
    assert.equal(Math.floor(score(w).score), s, w);
    assert.equal(score(w).id, id, w);
  }
});

test('기준 낱말과 같은 말은 그 기준 낱말의 묶음에 들고 점수가 1점 안쪽으로 낮다', () => {
  const r = score('범');
  assert.equal(r.id, 'G1');
  assert.equal(r.via, '호랑이');
  between(r.score, 97, 97);
});

test('갈래 이름인 기준 낱말의 한 가지는 그 묶음에 들고, 점수는 묶음의 다른 낱말들 가운데쯤이다', () => {
  const r = score('스라소니'); // 맹수(94)의 한 가지. 같은 묶음의 맹수는 늑대 89, 곰 89
  assert.equal(r.id, 'G2');
  assert.equal(r.via, '맹수');
  between(r.score, 86, 92);
});

test('가장 좁은 갈래가 기준 낱말과 같으면 그 기준 낱말의 묶음에 든다', () => {
  const r = score('너구리'); // 여우(86)와 가장 좁은 갈래(갯과)가 같다
  assert.equal(r.id, 'G2');
  assert.equal(r.via, '여우');
  between(r.score, 85, 86);
  between(score('오리').score, 50, 54); // 닭(54)과 같은 가금
});

test('기준 낱말이 아닌 낱말은 같은 말이 아니면 95점을 넘지 못한다', () => {
  for (const w of Object.keys(lex)) {
    const r = score(w);
    if (w === '사자' || r.anchor || r.rule === '같은 말') continue;
    assert.ok(r.score < 95, `${w} ${r.score}`);
  }
});

test('정답과 직접 함께 쓰이는 말은 장면 낱말로 50점 이상이다', () => {
  const r = score('갈기'); // 사자의 함께 쓰이는 말에 갈기가 있고, 갈기의 함께 쓰이는 말에 사자가 있다
  assert.ok(r.score >= 70 && r.score < 95, String(r.score));
});

test('70점 이상 기준 낱말과 함께 쓰이기만 하는 말은 30~49점, 70점 미만 기준 낱말이면 10~29점이다', () => {
  const far = score('관람'); // 동물원(80)과 함께 쓰인다
  assert.equal(far.id, 'X1');
  assert.equal(far.via, '동물원');
  between(far.score, 30, 49);
  const farther = score('자물쇠'); // 철창(62)과 함께 쓰인다
  assert.equal(farther.id, 'X2');
  assert.equal(farther.via, '철창');
  between(farther.score, 10, 29);
});

test('이어지는 기준 낱말이 없거나 낱말 정보가 없으면 관계없는 말이다', () => {
  assert.deepEqual([score('저축').score, score('저축').id], [0, 'N']);
  assert.deepEqual([score('없는말').score, score('없는말').id], [0, 'N']);
});

test('점수는 소수 첫째 자리까지이고, 묶음의 점수 범위를 벗어나지 않는다', () => {
  const bands = { G1: [95, 98], G2: [85, 94], T2: [70, 84], G4: [50, 69], T3: [50, 69], X1: [30, 49], X2: [10, 29] };
  for (const w of Object.keys(lex)) {
    const r = score(w);
    assert.equal(r.score, Math.round(r.score * 10) / 10, w);
    if (bands[r.id] && !r.anchor) between(r.score, ...bands[r.id]);
  }
});
