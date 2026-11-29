// 모델이 정답을 처음 맞힌 단서 번호를 사람의 풀이 기록과 비교한다.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { askClueQuestion, assessSequence, formatClues, medianRank, writeJson } from './clues.mjs';

export function assessPuzzle({ word, hints, tries }, guessesByPrefix) {
  const ranks = guessesByPrefix.map((guesses) => medianRank(guesses, word));
  const { passed } = assessSequence(ranks);
  const first = ranks.indexOf(1);
  return {
    word, ranks, passed,
    humanAt: tries === null ? null : Math.min(tries, hints.length),
    modelAt: first < 0 ? null : first + 1,
  };
}

export function summarize(results) {
  let same = 0;
  let withinOne = 0;
  let modelRejectedHumanSolves = 0;
  const humanMisses = [];
  for (const { word, humanAt, modelAt, passed } of results) {
    if (humanAt === null) {
      humanMisses.push({ word, modelMissed: !passed || modelAt === null });
      continue;
    }
    if (!passed) modelRejectedHumanSolves++;
    if (modelAt !== null) {
      if (humanAt === modelAt) same++;
      if (Math.abs(humanAt - modelAt) <= 1) withinOne++;
    }
  }
  return { same, withinOne, humanMisses, modelRejectedHumanSolves };
}

function readPuzzles(input) {
  const rows = JSON.parse(readFileSync(input, 'utf8'));
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('풀이 기록은 비어 있지 않은 배열이어야 한다');
  return rows.map((row, i) => {
    const { word, hints, tries } = row ?? {};
    if (typeof word !== 'string' || !word.trim() || !Array.isArray(hints) || hints.length === 0
      || !hints.every((hint) => Array.isArray(hint) && hint.length === 2
        && typeof hint[0] === 'string' && hint[0].trim() && Number.isFinite(hint[1]))
      || (tries !== null && (!Number.isSafeInteger(tries) || tries < 1))) {
      throw new Error(`풀이 기록 ${i + 1}번째 항목의 word, hints, tries를 확인하세요`);
    }
    const questions = hints.map((_, index) => ({ clues: hints.slice(0, index + 1), guesses: [] }));
    return { word, hints, tries, questions };
  });
}

async function calibrate(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    model: { type: 'string' }, effort: { type: 'string' }, times: { type: 'string', default: '3' },
    out: { type: 'string' }, dry: { type: 'boolean' },
  } });
  const { model, effort, out, dry } = values;
  if (positionals.length !== 1 || !model?.trim() || !['low', 'medium', 'high'].includes(effort)) {
    throw new Error('쓰는 법: node probe/calibrate.mjs <기록 파일> --model <모델> --effort <low|medium|high> [--times 3] [--out <결과 파일>] [--dry]');
  }
  const times = Number(values.times);
  if (!/^\d+$/.test(values.times) || !Number.isSafeInteger(times) || times < 1) {
    throw new Error('--times는 양의 정수여야 한다');
  }
  const puzzles = readPuzzles(positionals[0]);
  const questions = puzzles.flatMap((puzzle) => puzzle.questions);
  if (dry) {
    for (const { clues } of questions) console.log(formatClues(clues));
    return;
  }

  let next = 0;
  let failure;
  async function worker() {
    while (!failure && next < questions.length) {
      const { clues, guesses } = questions[next++];
      try {
        while (!failure && guesses.length < times) {
          const words = await askClueQuestion(clues, model, effort);
          if (!words) throw new Error('3회 형식 오류');
          guesses.push(words);
        }
      } catch (err) {
        failure ??= new Error(`${formatClues(clues)}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, questions.length) }, worker));
  if (out !== undefined) writeJson(pathToFileURL(out), { model, effort, times, puzzles });
  if (failure) throw failure;

  const results = puzzles.map((puzzle) => assessPuzzle(puzzle, puzzle.questions.map(({ guesses }) => guesses)));
  for (const { word, humanAt, modelAt, ranks, passed } of results) {
    console.log(`${word} / 사람 ${humanAt ?? '없음'} / 모델 ${modelAt ?? '없음'} / ranks ${JSON.stringify(ranks)} / R7 ${passed ? '통과' : '탈락'}`);
  }
  const { same, withinOne, humanMisses, modelRejectedHumanSolves } = summarize(results);
  const humanMissDetails = humanMisses.map(({ word, modelMissed }) => `${word}(${modelMissed ? '모델도 못 맞힘' : '모델은 맞힘'})`);
  console.log(`요약 / 같은 자리 ${same}개 / 한 칸 이내 ${withinOne}개 / 사람 미해결 ${humanMissDetails.join(', ') || '없음'} / 사람 정답 중 모델 R7 탈락 ${modelRejectedHumanSolves}개`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await calibrate(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
