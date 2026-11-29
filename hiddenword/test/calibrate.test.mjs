import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assessPuzzle, summarize } from '../probe/calibrate.mjs';

const puzzle = {
  word: '지하철',
  hints: [['버스', 95], ['기차', 96], ['경전철', 97], ['전동차', 98], ['전철', 99]],
  tries: 6,
};
const guesses = (...ranks) => ranks.map((rank) => {
  const words = ['종이', '공책', '신문', '잡지', '칠판'];
  if (rank <= 5) words.splice(rank - 1, 0, puzzle.word);
  return words.slice(0, 5);
});

test('문항별 가운데 순위와 처음 맞힌 단서 번호를 구하고 사람 횟수는 단서 수로 제한한다', () => {
  const result = assessPuzzle(puzzle, [
    guesses(3, 6, 6), guesses(1, 6, 3), guesses(2, 2, 1), guesses(3, 1, 1), guesses(1, 1, 1),
  ]);
  assert.deepEqual(result, {
    word: '지하철', ranks: [null, 3, 2, 1, 1], passed: true, humanAt: 5, modelAt: 4,
  });
});

test('정답이 첫째였다가 밀리면 R7은 탈락하고 처음 맞힌 자리는 남는다', () => {
  const result = assessPuzzle({ ...puzzle, tries: null }, [
    guesses(3), guesses(1), guesses(2), guesses(1), guesses(1),
  ]);
  assert.deepEqual(result, {
    word: '지하철', ranks: [3, 1, 2, 1, 1], passed: false, humanAt: null, modelAt: 2,
  });
});

test('정답이 한 번도 첫째가 되지 않으면 모델이 푼 자리도 없다', () => {
  const result = assessPuzzle(puzzle, [guesses(6), guesses(5), guesses(4), guesses(3), guesses(2)]);
  assert.equal(result.passed, false);
  assert.equal(result.modelAt, null);
});

test('같은 자리와 한 칸 이내를 세고 사람의 성공 여부에 따라 R7 탈락을 집계한다', () => {
  const result = summarize([
    { word: '안경', humanAt: 1, modelAt: 1, passed: true },
    { word: '김밥', humanAt: 4, modelAt: 3, passed: false },
    { word: '우비', humanAt: 3, modelAt: 1, passed: true },
    { word: '달력', humanAt: 3, modelAt: null, passed: false },
    { word: '낙지', humanAt: null, modelAt: null, passed: false },
    { word: '딸꾹질', humanAt: null, modelAt: 2, passed: false },
    { word: '가위바위보', humanAt: null, modelAt: 2, passed: true },
  ]);
  assert.deepEqual(result, {
    same: 1,
    withinOne: 2,
    humanMisses: [
      { word: '낙지', modelMissed: true },
      { word: '딸꾹질', modelMissed: true },
      { word: '가위바위보', modelMissed: false },
    ],
    modelRejectedHumanSolves: 2,
  });
});

test('--dry는 모델 실행 환경 없이 기록의 모든 단서 접두 문항을 순서대로 출력한다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hiddenword-calibrate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'human.json');
  writeFileSync(input, JSON.stringify([puzzle, { word: '공책', hints: [['종이', 94], ['수첩', 97]], tries: 2 }]));
  const result = spawnSync(process.execPath, [
    'probe/calibrate.mjs', input, '--model', 'haiku', '--effort', 'low', '--times', '1', '--dry',
  ], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, PATH: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    '버스 95점',
    '버스 95점, 기차 96점',
    '버스 95점, 기차 96점, 경전철 97점',
    '버스 95점, 기차 96점, 경전철 97점, 전동차 98점',
    '버스 95점, 기차 96점, 경전철 97점, 전동차 98점, 전철 99점',
    '종이 94점',
    '종이 94점, 수첩 97점',
  ]);
});
