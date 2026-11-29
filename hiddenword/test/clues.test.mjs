import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstClueCandidates, pickClues } from '../probe/clues.mjs';

test('첫 단서는 K·G1의 95~96점이고 정답과 서로의 글자를 품지 않는다', () => {
  const card = { word: '아이스커피', groups: [
    { lv: 'K', a: { 아이스: 95, 모카: 96, 라테: 95, 커피: 97 } },
    { lv: 'G1', a: { 아이스커피잔: 96, 밀크티: 96, 녹차: 97 } },
    { lv: 'T1', a: { 카페: 95 } },
  ] };
  assert.deepEqual(firstClueCandidates(card).map(({ word }) => word), ['모카', '라테', '밀크티']);
});

test('뒤 단서는 정수 점수별로 카드에 처음 나오는 낱말을 낮은 점수부터 쓴다', () => {
  const card = { word: '아이스커피', groups: [
    { lv: 'K', a: { 라테: 95, 아이스: 96, 아이스커피잔: 97, 커피: 97, 캔커피: 98 } },
    { lv: 'G1', a: { 녹차: 97, 밀크티: 98 } },
  ] };
  const guesses = new Map([
    ['라테', ['녹차', '커피', '밀크티', '아이스', '아이스커피']],
  ]);
  const { answers } = pickClues([card], guesses);
  assert.deepEqual(answers, [{ word: '아이스커피', level: '보통', hints: ['라테', '아이스', '커피', '캔커피'] }]);
});

const makeCard = (word, ...clues) => ({ word, groups: [{ lv: 'G1', a: {
  ...Object.fromEntries(clues.map((w) => [w, 96])), 연필: 97, 지우개: 98,
} }] });
const filler = ['종이', '공책', '신문', '잡지', '칠판'];

test('하루치 난이도 1·3·1을 맞추고 정답이 나온 순위대로 분류한다', () => {
  const cards = [
    makeCard('사자', '치타', '퓨마'), makeCard('도서관', '서점'), makeCard('비밀', '내막'),
    makeCard('김밥', '초밥'), makeCard('안경', '돋보기'),
  ];
  const guesses = new Map([
    ['치타', ['사자', ...filler.slice(1)]], ['퓨마', ['호랑이', '사자', ...filler.slice(2)]],
    ['서점', ['도서관', ...filler.slice(1)]], ['내막', filler],
    ['초밥', [...filler.slice(0, 4), '김밥']], ['돋보기', ['선글라스', '안경', ...filler.slice(2)]],
  ]);
  const { answers, counts, exact } = pickClues(cards, guesses);
  assert.equal(exact, true);
  assert.deepEqual(counts, [1, 3, 1]);
  assert.deepEqual(answers.map(({ word, level, hints }) => [word, level, hints[0]]), [
    ['도서관', '쉬움', '서점'], ['사자', '보통', '퓨마'], ['김밥', '보통', '초밥'],
    ['안경', '보통', '돋보기'], ['비밀', '어려움', '내막'],
  ]);
});

test('1·3·1을 맞출 수 없으면 가장 가까운 구성을 고른다', () => {
  const cards = [
    makeCard('사자', '치타', '퓨마'), makeCard('도서관', '서점'), makeCard('비밀', '내막'),
    makeCard('김밥', '초밥'), makeCard('안경', '돋보기'),
  ];
  const guesses = new Map([
    ['치타', ['사자', ...filler.slice(1)]], ['퓨마', ['호랑이', '사자', ...filler.slice(2)]],
    ['서점', ['도서관', ...filler.slice(1)]], ['내막', filler], ['초밥', filler], ['돋보기', filler],
  ]);
  const { answers, counts, exact } = pickClues(cards, guesses);
  assert.equal(exact, false);
  assert.deepEqual(counts, [1, 1, 3]);
  assert.equal(answers[1].hints[0], '퓨마');
});

test('후보별 순위를 남기고 단서가 세 개 미만인 첫 단서는 고르지 않는다', () => {
  const card = { word: '도서관', groups: [{ lv: 'G1', a: { 서점: 96, 헌책방: 95, 도서실: 98 } }] };
  const guesses = new Map([['서점', ['도서관', ...filler.slice(1)]], ['헌책방', filler]]);
  const { answers, ranks } = pickClues([card], guesses);
  assert.deepEqual(ranks, [{ word: '도서관', candidates: [{ word: '서점', rank: 1 }, { word: '헌책방', rank: null }] }]);
  assert.deepEqual(answers, [{ word: '도서관', level: '어려움', hints: ['헌책방', '서점', '도서실'] }]);
});

test('첫 단서 후보가 없거나 추측 결과가 빠지면 정답을 확정하지 않는다', () => {
  assert.throws(() => pickClues([makeCard('사자')], new Map()), /사자.*첫 단서 후보/);
  assert.throws(() => pickClues([makeCard('사자', '퓨마')], new Map()), /퓨마.*추측/);
});
