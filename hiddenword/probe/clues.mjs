// 모델의 추측으로 첫 단서를 고르고, 단서를 하나씩 열었을 때의 난이도를 검사한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { anchorsOf, loadCard } from './cards.mjs';
import { ANSWERS } from './config.mjs';
import { shuffled } from './grade.mjs';

const at = (p) => new URL(p, import.meta.url);
const answersFile = at('answers.json');
const readAnswers = () => JSON.parse(readFileSync(answersFile, 'utf8'));
const sequenceQuestionsFile = (name) => at(`../tmp/seq-${name}-questions.json`);
const LEVELS = ['쉬움', '보통', '어려움'];
const TARGET = [1, 3, 1];

export function firstClueCandidates(card) {
  return card.groups.filter((g) => g.lv === 'K' || g.lv === 'G1').flatMap((g) =>
    Object.entries(g.a)
      .filter(([w, s]) => s >= 95 && s <= 96 && !w.includes(card.word) && !card.word.includes(w))
      .map(([word, score]) => ({ word, score })));
}

function hintsFrom(card, first) {
  const later = new Map();
  for (const g of card.groups) {
    for (const [w, s] of Object.entries(g.a)) {
      if (s > first.score && !w.includes(card.word) && !later.has(s)) later.set(s, w);
    }
  }
  return [first.word, ...[...later.keys()].sort((a, b) => a - b).slice(0, 3).map((s) => later.get(s))];
}

export function pickClues(cards, guesses) {
  const ranks = [];
  const options = cards.map((card) => {
    const candidates = firstClueCandidates(card);
    if (!candidates.length) throw new Error(`${card.word}: 첫 단서 후보가 없다`);
    const assessed = candidates.map((first) => {
      const words = guesses.get(first.word);
      if (!words) throw new Error(`${first.word}: 추측 결과가 없다`);
      const rank = words.slice(0, 5).indexOf(card.word) + 1;
      const level = rank === 1 ? 0 : rank > 1 ? 1 : 2;
      return { first, rank: rank || null, level };
    });
    ranks.push({ word: card.word, candidates: assessed.map(({ first, rank }) => ({ word: first.word, rank })) });
    const byLevel = new Map();
    for (const { first, level } of assessed) {
      const hints = hintsFrom(card, first);
      if (hints.length >= 3 && !byLevel.has(level)) byLevel.set(level, { word: card.word, level, hints });
    }
    if (!byLevel.size) throw new Error(`${card.word}: 단서를 세 개 이상 만들 수 없다`);
    return [...byLevel.values()];
  });

  let best;
  let distance = Infinity;
  const counts = [0, 0, 0];
  const chosen = [];
  function search(i) {
    if (i === options.length) {
      const diff = counts.reduce((sum, count, j) => sum + Math.abs(count - TARGET[j]), 0);
      if (diff < distance) {
        best = { chosen: [...chosen], counts: [...counts] };
        distance = diff;
      }
      return;
    }
    for (const option of options[i]) {
      chosen.push(option);
      counts[option.level]++;
      search(i + 1);
      counts[option.level]--;
      chosen.pop();
    }
  }
  search(0);
  const answers = best.chosen.sort((a, b) => a.level - b.level)
    .map(({ word, level, hints }) => ({ word, level: LEVELS[level], hints }));
  return { answers, ranks, counts: best.counts, exact: distance === 0 };
}

export function assessSequence(ranks) {
  const passed = ranks.at(-1) === 1 && ranks.every((rank, i) =>
    i === 0 || (rank ?? Infinity) <= (ranks[i - 1] ?? Infinity));
  const first = ranks.indexOf(1);
  return { passed, level: first < 0 ? null : LEVELS[Math.min(first, 2)] };
}

export function checkSequences(answers, ranksByWord) {
  const results = answers.map(({ word, hints }) => {
    const ranks = ranksByWord.get(word);
    if (ranks?.length !== hints.length) throw new Error(`${word}: 단서별 추측 결과가 빠졌다`);
    return { word, ranks, ...assessSequence(ranks) };
  });
  const sorted = answers.map((answer, i) => ({ ...answer, level: results[i].level ?? answer.level }))
    .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  const counts = LEVELS.map((level) => sorted.filter((answer) => answer.level === level).length);
  return {
    answers: sorted, results, counts,
    exact: counts.every((count, i) => count === TARGET[i]),
    passed: results.every(({ passed }) => passed),
  };
}

export function sequenceQuestions(answers, name) {
  const remaining = new Map(answers.filter(({ hints }) => hints.length)
    .map(({ word, hints }) => [word, { hints, shown: 0 }]));
  const questions = [];
  while (remaining.size) {
    const number = questions.length + 1;
    const [word] = shuffled([...remaining.keys()], `seq:${name}:${number}:`);
    const entry = remaining.get(word);
    entry.shown++;
    questions.push({ id: String(number), word, hints: entry.hints.slice(0, entry.shown) });
    if (entry.shown === entry.hints.length) remaining.delete(word);
  }
  return questions;
}

function sequenceBrief(answers, name) {
  const questions = sequenceQuestions(answers, name);
  const anchors = new Map(answers.map(({ word }) => [word, anchorsOf(loadCard(word))]));
  const lines = questions.map(({ id, word, hints }) => {
    const clues = hints.map((hint) => {
      const score = anchors.get(word)[hint]?.[0];
      if (score === undefined) throw new Error(`${word}: 단서 ${hint}의 점수가 없다`);
      return `${hint} ${score}점`;
    });
    return `${id}. ${clues.join(', ')}`;
  });
  const promptFile = `tmp/sol/prompt-seq-${name}.md`;
  const briefFile = `tmp/sol/brief-seq-${name}.md`;
  const outFile = `tmp/sol/seq-${name}-out.tsv`;
  const questionsFile = sequenceQuestionsFile(name);
  const questionList = JSON.stringify(questions, null, 2) + '\n';
  const prompt = `# 단서 순서 검사

각 문항에는 지금까지 열린 단서 낱말과 숨은 낱말에 대한 유사도 점수가 나온다.
각 문항에 적힌 단서와 점수로 숨은 일상 명사를 그럴듯한 순서대로 다섯 개 추측한다. 고유명사는 쓰지 않는다.
문항마다 그 문항에 적힌 단서와 점수만 쓰고 다른 문항은 참고하지 않는다.
문항 번호와 추측을 탭으로 나누고, 추측 다섯 개는 쉼표로 나눈다. 머리 줄이나 설명은 쓰지 않는다.

## 문항

${lines.join('\n')}
`;
  const promptPath = at(`../${promptFile}`);
  if (existsSync(at(`../${outFile}`)) && (!existsSync(questionsFile) || !existsSync(promptPath)
    || readFileSync(questionsFile, 'utf8') !== questionList || readFileSync(promptPath, 'utf8') !== prompt)) {
    throw new Error('이 이름으로 받은 추측 결과가 있다. 새 이름으로 seq-brief를 실행한다');
  }
  mkdirSync(at('../tmp/sol/'), { recursive: true });
  writeFileSync(questionsFile, questionList);
  writeFileSync(promptPath, prompt);
  writeFileSync(at(`../${briefFile}`), `# 단서 순서 검사

## 읽을 것

- \`${promptFile}\` 하나만 읽는다.

## 할 일

1. 문항마다 그 문항에 적힌 단서 낱말과 점수만 써서 숨은 일상 명사를 그럴듯한 순서대로 다섯 개 직접 고른다. 다른 문항은 참고하지 않는다.
2. \`${outFile}\` 에 머리 줄 없이 \`문항 번호<탭>추측1,추측2,추측3,추측4,추측5\` 꼴로 적는다.

## 통과 조건

- 문항 번호 ${questions.length}개가 각각 한 줄에 한 번씩 나오고 줄마다 추측이 다섯 개다.

## 하지 않는 것

- 카드(\`probe/cards/\`), 정답 목록(\`probe/answers.json\`), 다른 결과 파일이나 문서를 읽지 않는다. 검색하지 않는다.
- 결과 파일 말고는 아무것도 고치지 않는다. 커밋하지 않는다.

## 답의 꼴

한 줄로 검사한 문항 수를 적는다.
`);
  console.log(promptFile);
  console.log(briefFile);
}

function sequenceCheck(name) {
  const answers = readAnswers();
  const questionsFile = sequenceQuestionsFile(name);
  if (!existsSync(questionsFile)) throw new Error('저장된 문항 목록이 없다. 새 이름으로 seq-brief를 실행한다');
  const questions = JSON.parse(readFileSync(questionsFile, 'utf8'));
  const finalHintsByWord = new Map(questions.map(({ word, hints }) => [word, hints]));
  if (finalHintsByWord.size !== answers.length || answers.some(({ word, hints }) => {
    const shown = finalHintsByWord.get(word);
    return shown?.length !== hints.length || hints.some((hint, i) => hint !== shown[i]);
  })) {
    throw new Error('출제 뒤 정답이나 단서가 바뀌었다. 새 이름으로 seq-brief를 실행한다');
  }
  const guesses = readGuesses(name, 'seq');
  const ranksByWord = new Map(answers.map(({ word }) => [word, []]));
  for (const { id, word } of questions) {
    const words = guesses.get(id);
    if (!words) throw new Error(`${id}번 문항: 추측 결과가 없다`);
    ranksByWord.get(word).push((words.indexOf(word) + 1) || null);
  }
  if (guesses.size !== questions.length) throw new Error('목록에 없는 문항 번호가 있다');

  const result = checkSequences(answers, ranksByWord);
  for (const { word, ranks, passed, level } of result.results) {
    const order = ranks.map((rank) => rank === null ? '5위 밖' : `${rank}위`).join(' → ');
    console.log(`${word}: ${order} / R7 ${passed ? '통과' : '탈락'} / R8 ${level ?? '미정 (기존 난이도 유지)'}`);
  }
  const mix = LEVELS.map((level, i) => `${level} ${result.counts[i]}개`).join(', ');
  console.log(`하루치: ${mix}${result.exact ? '' : ' (현재 단서로 1·3·1을 맞출 수 없다)'}`);
  writeFileSync(answersFile, JSON.stringify(result.answers, null, 2) + '\n');
  if (!result.passed) process.exitCode = 1;
}

function solBrief(cards, name) {
  const words = shuffled([...new Set(cards.flatMap((card) => firstClueCandidates(card).map(({ word }) => word)))], `clues:${name}:`);
  const promptFile = `tmp/sol/prompt-clues-${name}.md`;
  const briefFile = `tmp/sol/brief-clues-${name}.md`;
  const outFile = `tmp/sol/clues-${name}-out.tsv`;
  mkdirSync(at('../tmp/sol/'), { recursive: true });
  writeFileSync(at(`../${promptFile}`), `# 첫 단서 검사

아래 낱말마다 그 낱말과 유사도 95~96점인 숨은 일상 명사를 그럴듯한 순서로 다섯 개 적는다. 고유명사는 쓰지 않는다.
한 줄에 단서와 추측을 탭으로 나누고, 추측 다섯 개는 쉼표로 나눈다. 머리 줄이나 설명은 쓰지 않는다.

## 낱말

${words.join('\n')}
`);
  writeFileSync(at(`../${briefFile}`), `# 첫 단서 검사

## 읽을 것

- \`${promptFile}\` 하나만 읽는다.

## 할 일

1. 낱말마다 유사도 95~96점인 숨은 일상 명사를 그럴듯한 순서로 다섯 개 직접 고른다.
2. \`${outFile}\` 에 머리 줄 없이 \`단서<탭>추측1,추측2,추측3,추측4,추측5\` 꼴로 적는다.

## 통과 조건

- 낱말 ${words.length}개가 각각 한 줄에 한 번씩 나오고 줄마다 추측이 다섯 개다.

## 하지 않는 것

- 카드(\`probe/cards/\`), 정답 목록(\`probe/answers.json\`), 다른 결과 파일이나 문서를 읽지 않는다. 검색하지 않는다.
- 결과 파일 말고는 아무것도 고치지 않는다. 커밋하지 않는다.

## 답의 꼴

한 줄로 검사한 낱말 수를 적는다.
`);
  console.log(briefFile);
}

function readGuesses(name, prefix = 'clues') {
  const guesses = new Map();
  const text = readFileSync(at(`../tmp/sol/${prefix}-${name}-out.tsv`), 'utf8');
  for (const line of text.split('\n').filter((l) => l.trim())) {
    const [word, rest, extra] = line.split('\t').map((part) => part.trim().normalize('NFC'));
    const words = rest?.split(',').map((w) => w.trim());
    if (!word || extra !== undefined || words?.length !== 5 || words.some((w) => !w) || guesses.has(word)) {
      throw new Error(`${word}: 추측을 다섯 개씩 한 줄로 적어야 한다`);
    }
    guesses.set(word, words);
  }
  return guesses;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, name] = process.argv.slice(2);
  if (!['brief', 'pick', 'seq-brief', 'seq-check'].includes(cmd) || !name || /[/\\]/.test(name)) {
    console.error('쓰는 법: node probe/clues.mjs brief|pick|seq-brief|seq-check <이름>');
    process.exit(2);
  }
  try {
    if (cmd === 'seq-brief') sequenceBrief(readAnswers(), name);
    else if (cmd === 'seq-check') sequenceCheck(name);
    else {
      const cards = ANSWERS.map(({ word }) => loadCard(word));
      if (cmd === 'brief') solBrief(cards, name);
      else {
        const { answers, ranks, counts, exact } = pickClues(cards, readGuesses(name));
        for (const { word, candidates } of ranks) {
          const picked = answers.find((a) => a.word === word);
          console.log(`${word}: ${candidates.map((c) => `${c.word} ${c.rank ? `${c.rank}위` : '5위 밖'}`).join(', ')} → ${picked.hints[0]} (${picked.level})`);
        }
        console.log(`하루치: ${LEVELS.map((level, i) => `${level} ${counts[i]}개`).join(', ')}${exact ? '' : ' (1·3·1을 맞출 수 없어 가장 가까운 구성)'}`);
        writeFileSync(answersFile, JSON.stringify(answers, null, 2) + '\n');
      }
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
