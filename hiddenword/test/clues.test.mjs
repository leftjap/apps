import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assessMeasuredSequences, assessSequence, chooseSequence,
  firstClueCandidates, measurementQuestions, medianRank, verifyAnswers,
} from '../probe/clues.mjs';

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
  const { sequences } = measurementQuestions([card]);
  assert.deepEqual(sequences[0].hints, ['라테', '아이스', '커피', '캔커피']);
});

const makeCard = (word, ...clues) => ({ word, groups: [{ lv: 'G1', a: {
  ...Object.fromEntries(clues.map((w) => [w, 96])), 연필: 97, 지우개: 98,
} }] });
const filler = ['종이', '공책', '신문', '잡지', '칠판'];

for (const [description, ranks, passed] of [
  ['첫 단서에서 1위', [1, 1, 1], true],
  ['둘째 단서에서 처음 1위', [3, 1, 1], true],
  ['마지막 단서에서 처음 1위', [5, 4, 2, 1], true],
  ['끝까지 1위에 오르지 못함', [5, 3, 2], false],
  ['중간에 순위가 내려감', [1, 2, 1], false],
  ['5위 밖에서 5위 안으로 들어옴', [null, null, 5, 1], true],
  ['5위 안에서 5위 밖으로 밀려남', [5, null, 1], false],
]) {
  test(`단서 순위 판정: ${description}`, () => {
    assert.deepEqual(assessSequence(ranks), { passed });
  });
}

function clueFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hiddenword-clues-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'probe/cards'), { recursive: true });
  mkdirSync(join(root, 'probe/measures'));
  for (const file of ['clues.mjs', 'cards.mjs']) {
    copyFileSync(new URL(`../probe/${file}`, import.meta.url), join(root, 'probe', file));
  }
  const writeJson = (path, data) => writeFileSync(join(root, 'probe', path), JSON.stringify(data));
  const readAnswers = () => JSON.parse(readFileSync(join(root, 'probe/answers.json'), 'utf8'));
  const writeAnswers = (answers) => writeJson('answers.json', answers);
  const writeCard = (word, card) => writeJson(`cards/${word}.json`, card);
  const writeMeasurement = (name, record) => writeJson(`measures/${name}.json`, record);
  const run = (cmd, ...args) => spawnSync(process.execPath, ['probe/clues.mjs', cmd, ...args], {
    cwd: root, encoding: 'utf8', timeout: 10_000, env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
  });
  return { root, run, readAnswers, writeAnswers, writeCard, writeMeasurement };
}

test('폐기된 명령이 목록과 순위를 갱신하지 못한다', (t) => {
  const { root, run, writeAnswers, readAnswers, writeCard } = clueFixture(t);
  const { answer, card } = verificationFixture('공책');
  writeAnswers([answer]);
  writeCard(answer.word, card);
  mkdirSync(join(root, 'tmp/sol'), { recursive: true });
  writeFileSync(join(root, 'tmp/seq-review-questions.json'), JSON.stringify(answer.hints.map((_, i) => ({
    id: String(i + 1), word: answer.word, hints: answer.hints.slice(0, i + 1),
  }))));
  writeFileSync(join(root, 'tmp/sol/seq-review-out.tsv'), answer.hints
    .map((_, i) => `${i + 1}\t공책,종이,신문,잡지,칠판`).join('\n'));
  for (const command of ['brief', 'check', 'pick', 'seq-brief', 'seq-check']) {
    const result = run(command, 'review');
    assert.equal(result.status, 2, `${command}: ${result.stdout + result.stderr}`);
    assert.doesNotMatch(result.stderr, /seq-brief|seq-check|\bpick\b/);
  }
  assert.deepEqual(readAnswers(), [answer]);
});

const verificationFixture = (word) => ({
  answer: { word, hints: ['필통', '샤프', '색연필'], ranks: [3, 1, 1],
    rankedHints: ['필통', '샤프', '색연필'] },
  card: { word, groups: [
    { id: 'G1', lv: 'G1', a: { 필통: 96, 필기장: 96, 샤프: 97, 만년필: 97, 색연필: 98 } },
  ] },
});

function verifyWithMeasurements(answers, cards) {
  const measurements = answers.map(({ word, hints, ranks }) => {
    const scores = Object.assign({}, ...cards.get(word).groups.map((group) => group.a));
    const clues = hints.map((hint) => [hint, scores[hint]]);
    const guesses = new Map((ranks ?? []).map((rank, i) => {
      const words = ['종이', '책', '신문', '잡지', '칠판'];
      if (rank >= 1 && rank <= 5) words[rank - 1] = word;
      return [JSON.stringify(clues.slice(0, i + 1)), Array(3).fill(words)];
    }));
    return { model: 'haiku', times: 3, guesses };
  });
  return verifyAnswers(answers, cards, measurements);
}

for (const [description, fields, rule] of [
  ['순위 기록이 없음', { ranks: undefined }, 'R7'],
  ['순위 수가 단서 수와 다름', { ranks: [3, 1] }, 'R7'],
  ['마지막 순위가 1위가 아님', { ranks: [null, 5, 2] }, 'R7'],
  ['중간에 순위가 내려감', { ranks: [3, 4, 1] }, 'R7'],
  ['순위가 1~5 또는 null이 아님', { ranks: [6, 1, 1] }, 'R7'],
  ['같은 점수의 두 번째 낱말을 단서로 씀',
    { hints: ['필통', '만년필', '색연필'], rankedHints: ['필통', '만년필', '색연필'] }, 'R4'],
  ['R4를 지키는 새 단서에도 예전 순위 기록은 쓸 수 없음', { hints: ['필기장', '샤프', '색연필'] }, 'R7'],
]) {
  test(`부합 검사: ${description}`, () => {
    const { answer, card } = verificationFixture('공책');
    assert.deepEqual(verifyWithMeasurements([{ ...answer, ...fields }], new Map([[answer.word, card]])),
      [`공책 ${rule}`]);
  });
}

test('부합 검사는 카드의 R2 위반을 알린다', () => {
  const { answer, card } = verificationFixture('공책');
  card.groups[0].a.노트표지 = 95;
  card.groups.unshift({ id: 'S', lv: 'S', a: { 노트: 99 } });
  const hints = ['노트표지', ...answer.hints];
  const problems = verifyAnswers(
    [{ ...answer, hints, rankedHints: hints, ranks: [3, 1, 1, 1] }], new Map([[answer.word, card]]),
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /공책 .*R2.*노트/);
});

function rankRecord() {
  const clues = [['필통', 96], ['샤프', 97], ['색연필', 98]];
  const firstGuesses = [
    ['공책', '종이', '신문', '잡지', '칠판'],
    ['종이', '신문', '공책', '잡지', '칠판'],
    ['종이', '책', '신문', '잡지', '칠판'],
  ];
  return { model: 'haiku', times: 3, questions: clues.map((_, i) => ({
    clues: clues.slice(0, i + 1), guesses: i === 0 ? firstGuesses : Array(3).fill(firstGuesses[0]),
  })) };
}

for (const [description, edit] of [
  ['측정 파일이 없음', () => null],
  ['모델이 haiku가 아님', (record) => ({ ...record, model: 'opus' })],
  ['한 번만 측정함', (record) => ({ ...record, times: 1 })],
  ['현재 단서 접두 문항이 없음', (record) => ({ ...record, questions: record.questions.slice(1) })],
  ['같은 단서의 점수가 바뀜', (record) => {
    for (const question of record.questions) question.clues[0] = ['필통', 95];
    return record;
  }],
  ['끝 문항의 측정이 두 번뿐임', (record) => {
    record.questions[2].guesses.pop();
    return record;
  }],
  ['측정이 다섯 낱말을 반환하지 않음', (record) => {
    record.questions[2].guesses[0] = ['공책'];
    return record;
  }],
  ['현재 순위가 측정의 가운데 값과 다름', (record) => {
    record.questions[0].guesses[1] = ['종이', '공책', '신문', '잡지', '칠판'];
    return record;
  }],
]) {
  test(`verify가 측정 근거를 요구한다: ${description}`, (t) => {
    const { run, writeAnswers, writeCard, writeMeasurement } = clueFixture(t);
    const { answer, card } = verificationFixture('공책');
    writeAnswers([answer]);
    writeCard(answer.word, card);
    const record = edit(rankRecord());
    if (record) writeMeasurement('review', record);
    const result = run('verify');
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /공책 R10/);
  });
}

test('verify는 일치하는 가운데 순위가 있으면 통과한다', (t) => {
  const { run, writeAnswers, writeCard, writeMeasurement } = clueFixture(t);
  const { answer, card } = verificationFixture('공책');
  writeAnswers([answer]);
  writeCard(answer.word, card);
  writeMeasurement('review', rankRecord());
  const result = run('verify');
  assert.equal(result.status, 0, result.stderr);
});

test('목록 전체가 부합한다', () => {
  const verification = spawnSync(process.execPath, ['probe/clues.mjs', 'verify'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8',
  });
  assert.equal(verification.status, 0, (verification.stdout + verification.stderr).trim());
});

test('세 번의 순위가 1·3·6이면 가운데 값인 3위를 쓴다', () => {
  const guesses = [filler, ['사자', ...filler.slice(1)], [...filler.slice(0, 2), '사자', ...filler.slice(3)]];
  assert.equal(medianRank(guesses, '사자'), 3);
});

test('세 번 모두 다섯 안에 없으면 순위 없음으로 남긴다', () => {
  assert.equal(medianRank([filler, filler, filler], '사자'), null);
});

test('짝수 번 측정에서는 가운데 두 순위 중 뒤쪽 순위를 쓴다', () => {
  assert.equal(medianRank([['사자', ...filler.slice(1)], filler], '사자'), null);
});

test('단서와 점수가 같은 문항을 공유하고 점수나 단서가 다르면 따로 잰다', () => {
  const cards = [makeCard('사자', '치타', '퓨마'), makeCard('표범', '치타'), {
    word: '호랑이', groups: [{ lv: 'G1', a: { 치타: 95, 맹수: 97, 야수: 98 } }],
  }];
  const { questions, sequences } = measurementQuestions(cards);
  assert.equal(questions.size, 9);
  assert.deepEqual(sequences.map(({ word, hints }) => [word, hints]), [
    ['사자', ['치타', '연필', '지우개']], ['사자', ['퓨마', '연필', '지우개']],
    ['표범', ['치타', '연필', '지우개']], ['호랑이', ['치타', '맹수', '야수']],
  ]);
  assert.deepEqual(sequences[0].questionKeys, sequences[2].questionKeys);
  assert.notEqual(sequences[0].questionKeys[0], sequences[3].questionKeys[0]);
  assert.deepEqual(sequences[0].questionKeys.map((key) => questions.get(key)), [
    [['치타', 96]], [['치타', 96], ['연필', 97]], [['치타', 96], ['연필', 97], ['지우개', 98]],
  ]);
});

test('횟수가 부족한 문항이 있는 순서는 누락한 접두 순위를 알리고 탈락한다', () => {
  const { sequences } = measurementQuestions([makeCard('사자', '치타', '퓨마')]);
  const [first, second] = sequences;
  const guesses = new Map(first.questionKeys.map((key, i) => [key,
    Array(3).fill(i === 0 ? filler : ['사자', ...filler.slice(1)]),
  ]));
  guesses.set(second.questionKeys[0], [filler]);
  assert.deepEqual(assessMeasuredSequences(sequences, guesses, 3), [
    { word: '사자', hints: first.hints, ranks: [null, 1, 1], passed: true },
    { word: '사자', hints: second.hints, ranks: [undefined, undefined, undefined], passed: false },
  ]);
});

test('단서가 모자란 순서는 진단에 남기고 해당 문항은 만들지 않는다', () => {
  const card = { word: '사자', groups: [{ lv: 'G1', a: { 치타: 96, 퓨마: 95, 야수: 98 } }] };
  const { questions, sequences } = measurementQuestions([card]);
  assert.deepEqual(sequences.map(({ hints }) => hints), [['치타', '야수'], ['퓨마', '치타', '야수']]);
  assert.deepEqual(sequences[0].questionKeys, []);
  assert.deepEqual([...questions.values()], [
    [['퓨마', 95]], [['퓨마', 95], ['치타', 96]], [['퓨마', 95], ['치타', 96], ['야수', 98]],
  ]);
  assert.equal(chooseSequence([{ ...sequences[0], ranks: [1, 1], passed: true }]), null);
});

const measured = (first, ranks, passed = true) => ({
  hints: [first, '연필', '지우개', '종이'].slice(0, ranks.length), ranks, passed,
});

test('R7을 통과한 순서가 하나면 그 순서를 고른다', () => {
  const only = measured('퓨마', [null, 2, 1]);
  assert.equal(chooseSequence([measured('치타', [1, 2, 1], false), only]), only);
});

test('첫 순위가 1인 순서만 통과하면 카드에서 먼저 나온 순서를 고른다', () => {
  const first = measured('치타', [1, 1, 1]);
  assert.equal(chooseSequence([measured('표범', [2, 2, 2], false), first, measured('퓨마', [1, 1, 1])]), first);
});

test('첫 순위가 1이 아닌 순서 중 1위에 먼저 도달하는 순서를 고르고 동률이면 카드 순서를 따른다', () => {
  const preferred = measured('퓨마', [null, 1, 1]);
  assert.equal(chooseSequence([
    measured('치타', [1, 1, 1]),
    measured('표범', [2, 2, 1]),
    preferred,
    measured('재규어', [2, 1, 1, 1]),
  ]), preferred);
});

test('R7을 통과한 순서가 없으면 고르지 않는다', () => {
  assert.equal(chooseSequence([measured('치타', [1, 2, 1], false)]), null);
  assert.equal(chooseSequence([]), null);
});

test('choose는 저장된 측정으로 정답을 지정한 순서대로 쓰고 verify가 근거를 확인한다', (t) => {
  const { run, readAnswers, writeAnswers, writeCard, writeMeasurement } = clueFixture(t);
  const words = ['사자', '도서관', '비밀', '김밥', '눈사람'];
  const previous = [{ word: '사자', hints: ['이전단서'] }];
  writeAnswers(previous);
  const ranks = [2, 3, 2, 3, 2];
  const questions = words.flatMap((word, i) => {
    const first = `단서${i}`;
    writeCard(word, makeCard(word, first));
    const clues = [[first, 96], ['연필', 97], ['지우개', 98]];
    const firstGuesses = [...filler];
    firstGuesses[ranks[i] - 1] = word;
    return clues.map((_, j) => ({
      clues: clues.slice(0, j + 1),
      guesses: Array(3).fill(j === 0 ? firstGuesses : [word, ...filler.slice(1)]),
    }));
  });
  const args = ['choose', 'review', '--answers', words.slice().reverse().join(',')];
  for (const [model, times] of [['opus', 3], ['haiku', 1]]) {
    writeMeasurement('review', { model, times, questions });
    const invalid = run(...args);
    assert.equal(invalid.status, 1, invalid.stdout);
    assert.match(invalid.stderr, /haiku.*3회/);
    assert.deepEqual(readAnswers(), previous);
  }
  writeMeasurement('review', { model: 'haiku', times: 3, questions });
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readAnswers(), words.map((word, i) => {
    const hints = [`단서${i}`, '연필', '지우개'];
    return { word, hints, ranks: [ranks[i], 1, 1], rankedHints: hints };
  }).reverse());
  const verified = run('verify');
  assert.equal(verified.status, 0, verified.stderr);
});

test('choose는 통과한 순서가 없는 정답과 순서별 까닭을 출력하고 목록을 보존한다', (t) => {
  const { run, readAnswers, writeAnswers, writeCard, writeMeasurement } = clueFixture(t);
  const previous = [{ word: '사자' }];
  writeAnswers(previous);
  writeCard('사자', { word: '사자', groups: [{ lv: 'G1', a: { 치타: 99 } }] });
  writeCard('도서관', { word: '도서관', groups: [{ lv: 'G1', a: { 서점: 96, 열람실: 98 } }] });
  writeCard('비밀', makeCard('비밀', '내막', '기밀'));
  writeCard('김밥', makeCard('김밥'));
  writeMeasurement('review', { model: 'haiku', times: 3, questions: [
    ...[1, 2, 3].map((length) => ({
      clues: [['기밀', 96], ['연필', 97], ['지우개', 98]].slice(0, length),
      guesses: Array(3).fill(filler),
    })),
  ] });
  const result = run('choose', 'review', '--answers', '사자,도서관,비밀,김밥,안경');
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, /사자.*카드 검사.*범위/);
  assert.match(output, /도서관.*서점.*R4/);
  assert.match(output, /비밀.*내막.*1번째.*측정 부족/);
  assert.match(output, /비밀.*기밀.*R7.*마지막.*1위/);
  assert.match(output, /김밥.*첫 단서 후보가 없다/);
  assert.match(output, /안경.*카드 검사/);
  assert.deepEqual(readAnswers(), previous);
});

function fakeMeasurement(t, responses, card = makeCard('무지개', '햇무리')) {
  const fixture = clueFixture(t);
  const { root, writeAnswers, writeCard } = fixture;
  writeAnswers([{ word: '무지개' }]);
  writeCard('무지개', card);
  writeFileSync(join(root, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs');
const log = __dirname + '/prompts.jsonl';
const prompt = fs.readFileSync(0, 'utf8');
const entry = JSON.stringify(prompt);
const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(line => line === entry).length : 0;
fs.appendFileSync(log, entry + '\\n');
const responses = ${JSON.stringify(responses)};
const replies = responses[prompt.split('\\n\\n').at(-1)] ?? responses.default;
console.log(JSON.stringify({ is_error: false, result: replies[calls] ?? replies.at(-1) }));
`, { mode: 0o700 });
  const readPrompts = () => {
    const log = join(root, 'prompts.jsonl');
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  };
  const readRecord = () => JSON.parse(readFileSync(join(root, 'probe/measures/review.json'), 'utf8'));
  return { ...fixture, readPrompts, readRecord };
}

const rainbowGuesses = ['무지개', '구름', '노을', '별', '달'];

test('measure는 R4 미달 순서의 까닭을 찍고 유효한 순서의 문항만 묻는다', (t) => {
  const card = { word: '무지개', groups: [{ lv: 'G1', a: { 햇무리: 96, 달무리: 95, 채운: 98 } }] };
  const { root, run, readPrompts } = fakeMeasurement(t, { default: [rainbowGuesses.join(', ')] }, card);
  const dry = run('measure', 'review', '--dry');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /무지개.*햇무리.*R4 탈락/);
  const expected = ['달무리 95점', '달무리 95점, 햇무리 96점', '달무리 95점, 햇무리 96점, 채운 98점'];
  assert.deepEqual(dry.stdout.trim().split('\n').filter((line) => !line.includes('R4')), expected);
  assert.deepEqual(readPrompts(), []);
  assert.equal(existsSync(join(root, 'probe/measures/review.json')), false);

  const result = run('measure', 'review');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readPrompts().map((prompt) => prompt.split('\n\n').at(-1)).sort(),
    expected.flatMap((question) => Array(3).fill(question)).sort());
  const diagnostics = result.stdout.trim().split('\n').filter((line) => line.includes('R4'));
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0], /무지개.*햇무리.*R4 탈락/);
  assert.doesNotMatch(diagnostics[0], /ranks|R7|R8/);
});

for (const [setting, options] of [['횟수', ['--times', '1']], ['모델', ['--model', 'opus']]]) {
  test(`measure는 같은 이름의 ${setting} 설정이 다르면 기록을 보존하고 새 이름을 요구한다`, (t) => {
    const { root, run, readPrompts, writeMeasurement } = fakeMeasurement(t, { default: [rainbowGuesses.join(', ')] });
    writeMeasurement('review', { model: 'haiku', times: 3, questions: [
      { clues: [['햇무리', 96]], guesses: Array(3).fill(rainbowGuesses) },
    ] });
    const path = join(root, 'probe/measures/review.json');
    const saved = readFileSync(path, 'utf8');
    for (const extra of [[], ['--dry']]) {
      const result = run('measure', 'review', ...options, ...extra);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /새 이름/);
      assert.equal(readFileSync(path, 'utf8'), saved);
      assert.deepEqual(readPrompts(), []);
    }
  });
}

test('measure는 형식이 어긋나면 같은 문항을 다시 묻고 응답의 꾸밈을 벗겨 순위를 잰다', (t) => {
  const { run, readPrompts, readRecord } = fakeMeasurement(t, { default: [rainbowGuesses.join(', ')], '햇무리 96점': [
    '무지개, 구름, 노을, 별, 달 (다섯 가지 추측입니다)',
    '숨은 낱말은: “무지개”, 구름, 노을, 별, 달.',
    '1. 무지개, 2) 구름, 3. «노을», 4. 별, 5. 달.',
    ' 무지개, 구름, 노을, 별, 달 ',
  ] });
  const result = run('measure', 'review');
  const prompts = readPrompts().filter((prompt) => prompt.endsWith('\n\n햇무리 96점'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(prompts.length, 4);
  assert.equal(new Set(prompts).size, 1);
  assert.match(prompts[0], /햇무리 96점$/);
  assert.doesNotMatch(prompts[0], /무지개/);
  const question = readRecord().questions.find(({ clues }) => clues.length === 1);
  assert.deepEqual(question.guesses, Array(3).fill(rainbowGuesses));
  assert.match(result.stdout, /ranks \[1,1,1\] \/ R7 통과$/m);
});

test('measure는 같은 낱말이 반복된 추측을 버리고 같은 문항을 다시 묻는다', (t) => {
  const { run, readPrompts, readRecord } = fakeMeasurement(t, {
    default: [rainbowGuesses.join(', ')],
    '햇무리 96점': ['무지개, 구름, 구름, 별, 달', rainbowGuesses.join(', ')],
  });
  const result = run('measure', 'review');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readPrompts().filter((prompt) => prompt.endsWith('\n\n햇무리 96점')).length, 4);
  const question = readRecord().questions.find(({ clues }) => clues.length === 1);
  assert.deepEqual(question.guesses, Array(3).fill(rainbowGuesses));
});

test('measure는 낱말의 공백을 없앤 뒤 중복과 정답 순위를 확인한다', (t) => {
  const { run, readPrompts, readRecord } = fakeMeasurement(t, {
    default: ['무 지개, 휴대 전화, 색연필, 별, 달'],
    '햇무리 96점': ['무지개, 휴대 전화, 휴대전화, 별, 달', '무 지개, 휴대 전화, 색연필, 별, 달'],
  });
  const result = run('measure', 'review');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readPrompts().filter((prompt) => prompt.endsWith('\n\n햇무리 96점')).length, 4);
  for (const { guesses } of readRecord().questions) {
    assert.deepEqual(guesses, Array(3).fill(['무지개', '휴대전화', '색연필', '별', '달']));
  }
  assert.match(result.stdout, /ranks \[1,1,1\]/);
});

test('measure는 세 번 형식이 틀린 문항만 건너뛰고 끝에 모아 보고한다', (t) => {
  const invalid = ['무지개만 적었습니다.'];
  const firstFailure = '햇무리 96점';
  const lastFailure = '채운 96점, 연필 97점, 지우개 98점';
  const { run, readPrompts, readRecord } = fakeMeasurement(t, {
    default: [rainbowGuesses.join(', ')],
    [firstFailure]: invalid,
    [lastFailure]: invalid,
  }, makeCard('무지개', '햇무리', '달무리', '채운'));
  const result = run('measure', 'review');
  assert.equal(result.status, 1, result.stdout);
  const prompts = readPrompts().map((prompt) => prompt.split('\n\n').at(-1));
  assert.equal(prompts.filter((question) => question === firstFailure).length, 3);
  assert.equal(prompts.filter((question) => question === lastFailure).length, 3);
  assert.match(result.stderr, /형식 오류로 건너뛴 문항.*2개/);
  assert.match(result.stderr, /햇무리 96점.*3회 형식 오류/);
  assert.match(result.stderr, /채운 96점, 연필 97점, 지우개 98점.*3회 형식 오류/);
  assert.match(result.stdout, /달무리.*ranks \[1,1,1\]/);
  const { questions } = readRecord();
  assert.equal(questions.length, 7);
  assert.ok(questions.every(({ guesses }) => guesses.length === 3));
  assert.ok(!questions.some(({ clues }) =>
    clues[0][0] === '햇무리' && clues.length === 1 || clues[0][0] === '채운' && clues.length === 3));
});
