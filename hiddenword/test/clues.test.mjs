import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessSequence, checkSequences, firstClueCandidates, pickClues } from '../probe/clues.mjs';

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

for (const [description, ranks, passed, level] of [
  ['첫 단서에서 1위', [1, 1, 1], true, '쉬움'],
  ['둘째 단서에서 처음 1위', [3, 1, 1], true, '보통'],
  ['마지막 단서에서 처음 1위', [5, 4, 2, 1], true, '어려움'],
  ['끝까지 1위에 오르지 못함', [5, 3, 2], false, null],
  ['중간에 순위가 내려감', [1, 2, 1], false, '쉬움'],
  ['5위 밖에서 5위 안으로 들어옴', [null, null, 5, 1], true, '어려움'],
  ['5위 안에서 5위 밖으로 밀려남', [5, null, 1], false, '어려움'],
]) {
  test(`단서 순위 판정: ${description}`, () => {
    assert.deepEqual(assessSequence(ranks), { passed, level });
  });
}

test('하루치를 R8 난이도 순으로 줄 세우고 같은 난이도 안에서 기존 순서를 유지한다', () => {
  const words = ['사자', '도서관', '비밀', '김밥', '안경'];
  const answers = words.map((word) => ({ word, level: '보통', hints: ['연필', '지우개', '공책'] }));
  const ranksByWord = new Map(words.map((word, i) => [word, [
    [5, 4, 1], [3, 1, 1], [1, 1, 1], [5, 1, 1], [2, 1, 1],
  ][i]]));
  const result = checkSequences(answers, ranksByWord);
  assert.deepEqual(result.answers.map(({ word, level }) => [word, level]), [
    ['비밀', '쉬움'], ['도서관', '보통'], ['김밥', '보통'], ['안경', '보통'], ['사자', '어려움'],
  ]);
  assert.deepEqual(result.answers[0].hints, answers[2].hints);
  assert.equal(answers[2].level, '보통');
  assert.deepEqual(result.counts, [1, 3, 1]);
  assert.equal(result.exact, true);
  assert.equal(result.passed, true);
});

test('첫째 추측이 한 번도 없으면 기존 난이도를 보존하고 하루 검사 실패를 알린다', () => {
  const answers = [{ word: '사자', level: '보통', hints: ['퓨마', '호랑이', '치타'] }];
  const result = checkSequences(answers, new Map([['사자', [null, 3, 2]]]));
  assert.deepEqual(result.answers, answers);
  assert.deepEqual(result.results, [{ word: '사자', ranks: [null, 3, 2], passed: false, level: null }]);
  assert.deepEqual(result.counts, [0, 1, 0]);
  assert.equal(result.exact, false);
  assert.equal(result.passed, false);
});

function sequenceFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hiddenword-seq-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'probe/cards'), { recursive: true });
  for (const file of ['clues.mjs', 'config.mjs', 'cards.mjs', 'grade.mjs']) {
    copyFileSync(new URL(`../probe/${file}`, import.meta.url), join(root, 'probe', file));
  }
  const answers = [
    { word: '사자', level: '보통', hints: ['치타', '퓨마', '호랑이', '맹수'] },
    { word: '김밥', level: '보통', hints: ['초밥', '주먹밥', '분식'] },
    { word: '비밀', level: '보통', hints: ['내막', '암호', '기밀'] },
  ];
  const writeAnswers = (items) => writeFileSync(join(root, 'probe/answers.json'), JSON.stringify(items));
  writeAnswers(answers);
  for (const { word, hints } of answers) {
    const a = Object.fromEntries(hints.map((hint, i) => [hint, 95 + i]));
    writeFileSync(join(root, `probe/cards/${word}.json`), JSON.stringify({ word, groups: [{ lv: 'G1', a }] }));
  }
  const run = (cmd) => spawnSync(process.execPath, ['probe/clues.mjs', cmd, 'review'], { cwd: root, encoding: 'utf8' });
  const brief = run('seq-brief');
  assert.equal(brief.status, 0, brief.stderr);
  const prompt = readFileSync(join(root, 'tmp/sol/prompt-seq-review.md'), 'utf8');
  const questions = prompt.split('## 문항\n\n')[1].trim().split('\n').map((line) => {
    const [id, clues] = line.split('. ');
    return { id, hints: clues.split(', ').map((clue) => clue.split(' ')[0]) };
  });
  const firstRankAt = { 사자: 3, 김밥: 1, 비밀: 2 };
  const rows = questions.map(({ id, hints }) => {
    const { word } = answers.find((answer) => answer.hints[0] === hints[0]);
    const words = hints.length >= firstRankAt[word] ? [word, ...filler.slice(1)] : filler;
    return `${id}\t${words.join(',')}`;
  });
  writeFileSync(join(root, 'tmp/sol/seq-review-out.tsv'), rows.reverse().join('\n'));
  const readAnswers = () => JSON.parse(readFileSync(join(root, 'probe/answers.json'), 'utf8'));
  return { answers, questions, run, readAnswers, writeAnswers };
}

test('문항 번호는 1부터 이어지고 각 정답의 단서는 짧은 접두부터 나오며 길이별로 몰리지 않는다', (t) => {
  const { answers, questions } = sequenceFixture(t);
  assert.deepEqual(questions.map(({ id }) => id), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  for (const { hints } of answers) {
    const prefixes = questions.filter((question) => question.hints[0] === hints[0]).map((question) => question.hints);
    assert.deepEqual(prefixes, hints.map((_, i) => hints.slice(0, i + 1)));
  }
  const lengths = questions.map(({ hints }) => hints.length);
  assert.notDeepEqual(lengths, [...lengths].sort((a, b) => a - b));
});

test('검사는 TSV의 문항 번호를 읽고 난이도 재정렬 뒤에도 같은 결과를 낸다', (t) => {
  const { run, readAnswers } = sequenceFixture(t);
  for (let i = 0; i < 2; i++) {
    const check = run('seq-check');
    assert.equal(check.status, 0, check.stderr);
    assert.deepEqual(readAnswers().map(({ word, level }) => [word, level]), [
      ['김밥', '쉬움'], ['비밀', '보통'], ['사자', '어려움'],
    ]);
  }
});

test('출제 뒤 첫 단서가 바뀌면 같은 문항 수라도 예전 추측을 적용하지 않는다', (t) => {
  const { answers, run, readAnswers, writeAnswers } = sequenceFixture(t);
  answers[0].hints = ['퓨마', '치타', '호랑이', '맹수'];
  writeAnswers(answers);
  const check = run('seq-check');
  assert.equal(check.status, 1, check.stdout);
  assert.match(check.stderr, /seq-brief/);
  assert.deepEqual(readAnswers(), answers);
});

test('같은 이름에 추측 결과가 있으면 바뀐 단서로 다시 출제할 수 없다', (t) => {
  const { answers, run, writeAnswers } = sequenceFixture(t);
  answers[0].hints = ['퓨마', '치타', '호랑이', '맹수'];
  writeAnswers(answers);
  const brief = run('seq-brief');
  assert.equal(brief.status, 1, brief.stdout);
  assert.match(brief.stderr, /새 이름/);
});
