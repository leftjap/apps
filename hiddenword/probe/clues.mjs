// 첫 단서 후보를 가려서 모델에게 맡기고, 결과로 하루치 단서와 난이도를 정한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadCard } from './cards.mjs';
import { ANSWERS } from './config.mjs';
import { shuffled } from './grade.mjs';

const at = (p) => new URL(p, import.meta.url);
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

function readGuesses(name) {
  const guesses = new Map();
  const text = readFileSync(at(`../tmp/sol/clues-${name}-out.tsv`), 'utf8');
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
  if (!['brief', 'pick'].includes(cmd) || !name || /[/\\]/.test(name)) {
    console.error('쓰는 법: node probe/clues.mjs brief|pick <이름>');
    process.exit(2);
  }
  try {
    const cards = ANSWERS.map(({ word }) => loadCard(word));
    if (cmd === 'brief') solBrief(cards, name);
    else {
      const { answers, ranks, counts, exact } = pickClues(cards, readGuesses(name));
      for (const { word, candidates } of ranks) {
        const picked = answers.find((a) => a.word === word);
        console.log(`${word}: ${candidates.map((c) => `${c.word} ${c.rank ? `${c.rank}위` : '5위 밖'}`).join(', ')} → ${picked.hints[0]} (${picked.level})`);
      }
      console.log(`하루치: ${LEVELS.map((level, i) => `${level} ${counts[i]}개`).join(', ')}${exact ? '' : ' (1·3·1을 맞출 수 없어 가장 가까운 구성)'}`);
      writeFileSync(at('answers.json'), JSON.stringify(answers, null, 2) + '\n');
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
