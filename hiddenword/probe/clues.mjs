// 단서를 하나씩 열 때 정답 순위가 좁혀지는지 재고, 통과한 단서 순서를 고른다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { anchorsOf, checkCard, loadCard } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const answersFile = at('answers.json');
const readAnswers = () => JSON.parse(readFileSync(answersFile, 'utf8'));
const measuresDir = at('measures/');
const measurementFile = (name) => new URL(`${encodeURIComponent(name)}.json`, measuresDir);
const MODEL = 'haiku';
const MIN_ATTEMPTS = 3;
const sameItems = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length
  && right.every((item, i) => item === left[i]);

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

export function assessSequence(ranks) {
  const passed = ranks.at(-1) === 1 && ranks.every((rank, i) =>
    i === 0 || (rank ?? Infinity) <= (ranks[i - 1] ?? Infinity));
  return { passed };
}

function cluePrefixes(anchors, hints) {
  const clues = hints.map((hint) => [hint, anchors[hint][0]]);
  return clues.map((_, i) => clues.slice(0, i + 1));
}

export function measurementQuestions(cards) {
  const questions = new Map();
  const sequences = [];
  for (const card of cards) {
    const anchors = anchorsOf(card);
    for (const first of firstClueCandidates(card)) {
      const hints = hintsFrom(card, first);
      const prefixes = hints.length < 3 ? [] : cluePrefixes(anchors, hints);
      const questionKeys = prefixes.map((prefix) => {
        const key = JSON.stringify(prefix);
        questions.set(key, prefix);
        return key;
      });
      sequences.push({ word: card.word, hints, questionKeys });
    }
  }
  return { questions, sequences };
}

export function medianRank(guesses, word) {
  const ranks = guesses.map((words) => (words.slice(0, 5).indexOf(word) + 1) || 6).sort((a, b) => a - b);
  // 짝수 번 쟀으면 두 가운데 값 중 더 낮은 순위를 쓴다.
  const rank = ranks[Math.floor(ranks.length / 2)];
  return rank === 6 ? null : rank;
}

function validGuesses(words) {
  return Array.isArray(words) && words.length === 5 && new Set(words).size === 5 && words.every((word) =>
    typeof word === 'string' && /^[\p{L}\p{M}\p{N}]+$/u.test(word) && word === word.normalize('NFC'));
}

function measuredRanks(word, questionKeys, guesses, times) {
  return questionKeys.map((key) => {
    const runs = guesses.get(key)?.slice(0, times);
    if (runs?.length === times && runs.every(validGuesses)) return medianRank(runs, word);
  });
}

export function assessMeasuredSequences(sequences, guesses, times) {
  return sequences.map(({ word, hints, questionKeys }) => {
    const ranks = measuredRanks(word, questionKeys, guesses, times);
    const assessment = ranks.includes(undefined) ? { passed: false } : assessSequence(ranks);
    return { word, hints, ranks, ...assessment };
  });
}

export function chooseSequence(sequences) {
  // measurementQuestions가 카드 순서로 후보를 만들고, 안정 정렬이 동률인 후보의 순서를 유지한다.
  const passing = sequences.filter(({ passed, hints }) => passed && hints.length >= 3);
  passing.sort((a, b) => Number(a.ranks[0] === 1) - Number(b.ranks[0] === 1)
    || a.ranks.indexOf(1) - b.ranks.indexOf(1));
  return passing[0] ?? null;
}

function loadCards(words) {
  const cards = new Map();
  for (const word of words) {
    try {
      cards.set(word, loadCard(word));
    } catch {
      cards.set(word, null);
    }
  }
  return cards;
}

function answerCardProblems(word, card) {
  if (!card || card.word !== word) return ['정답 카드를 읽을 수 없거나 정답 이름이 다르다'];
  try {
    return checkCard(card);
  } catch {
    return ['정답 카드의 형식이 잘못됐다'];
  }
}

export function verifyAnswers(answers, cards, measurements = []) {
  const problems = [];
  for (const { word, hints, ranks, rankedHints } of answers) {
    const card = cards.get(word);
    const cardProblems = answerCardProblems(word, card);
    let validHints = false;
    if (cardProblems.length) {
      problems.push(`${word} 카드 검사(R2 포함): ${cardProblems.join(', ')}`);
    } else {
      const first = firstClueCandidates(card).find((candidate) => candidate.word === hints?.[0]);
      validHints = Array.isArray(hints) && hints.length >= 3 && first && sameItems(hints, hintsFrom(card, first));
      if (!validHints) problems.push(`${word} R4`);
    }
    if (!sameItems(rankedHints, hints) || !Array.isArray(ranks) || ranks.length !== hints.length
      || !ranks.every((rank) => rank === null || (Number.isInteger(rank) && rank >= 1 && rank <= 5))) {
      problems.push(`${word} R7`);
      continue;
    }
    if (!assessSequence(ranks).passed) problems.push(`${word} R7`);
    if (validHints) {
      const keys = cluePrefixes(anchorsOf(card), hints).map((prefix) => JSON.stringify(prefix));
      const supported = measurements.some((record) => qualifiedMeasurement(record)
        && sameItems(ranks, measuredRanks(word, keys, record.guesses, record.times)));
      if (!supported) problems.push(`${word} R10: 현재 단서와 순위에 일치하는 ${MODEL} ${MIN_ATTEMPTS}회 이상 측정 기록이 없다`);
    }
  }
  return problems;
}

const wordList = (value = '') => value.split(',').map((word) => word.trim().normalize('NFC')).filter(Boolean);
const validTimes = (times) => Number.isSafeInteger(times) && times > 0;
export const formatClues = (clues) => clues.map(([word, score]) => `${word} ${score}점`).join(', ');

function qualifiedMeasurement({ model, times }) {
  return model === MODEL && validTimes(times) && times >= MIN_ATTEMPTS;
}

function readMeasurement(file) {
  const { model, times, questions } = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof model !== 'string' || !model.trim() || !validTimes(times) || !Array.isArray(questions)) {
    throw new Error('측정 기록의 형식이 잘못됐다');
  }
  const guesses = new Map();
  for (const question of questions) {
    const key = JSON.stringify(question?.clues);
    if (!Array.isArray(question?.clues) || !Array.isArray(question.guesses) || guesses.has(key)) {
      throw new Error('측정 기록의 문항 형식이 잘못됐거나 같은 문항이 두 번 적혀 있다');
    }
    guesses.set(key, question.guesses);
  }
  return { model, times, guesses };
}

function readMeasurements() {
  if (!existsSync(measuresDir)) return [];
  const records = [];
  for (const file of readdirSync(measuresDir).filter((file) => file.endsWith('.json'))) {
    try {
      records.push(readMeasurement(new URL(encodeURIComponent(file), measuresDir)));
    } catch {
      // 다른 기록이 있더라도 잘못된 파일은 순위의 근거가 될 수 없다.
    }
  }
  return records;
}

export function writeJson(file, data) {
  const temporary = new URL(`${file.href}.${process.pid}.tmp`);
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n');
  renameSync(temporary, file);
}

function parseClueGuesses(result) {
  if (typeof result !== 'string') return null;
  const line = result.trim().normalize('NFC');
  if (/[\r\n\u2028\u2029]/u.test(line)) return null;
  const words = line
    .replace(/^[\p{P}\s]*(?:숨은\s*(?:낱말|단어)|추측(?:\s*후보)?|답변|정답|후보)[은는]?\s*[:：]\s*/u, '')
    .split(/[,，]/u)
    .map((word) => word.trim()
      .replace(/^(?:\d+[.)、:]|\(\d+\))\s*/u, '')
      .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '')
      .replace(/\s+/gu, '').normalize('NFC'));
  return validGuesses(words) ? words : null;
}

export async function askClueQuestion(clues, model, effort = 'low') {
  const prompt = '숨은 낱말은 누구나 아는 일상 명사이고 고유명사가 아니다. '
    + '아래 낱말들은 숨은 낱말과의 유사도 점수(100점 만점)다. '
    + '서로 다른 추측 다섯 개를 그럴듯한 순서로 쉼표로 이어 한 줄로만 적는다.\n\n'
    + formatClues(clues);
  for (let attempt = 0; attempt < 3; attempt++) {
    const words = parseClueGuesses(await runClueQuestion(prompt, model, effort));
    if (words) return words;
  }
  return null;
}

function runClueQuestion(prompt, model, effort) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p', '--model', model, '--effort', effort, '--output-format', 'json',
      '--system-prompt', '', '--setting-sources', '', '--tools', '', '--strict-mcp-config',
      '--disable-slash-commands', '--no-session-persistence'], { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', (code, signal) => {
      try {
        if (code !== 0) throw new Error(`claude 종료 (${signal ?? code})`);
        const response = JSON.parse(stdout);
        if (response.is_error) throw new Error('claude가 호출 오류를 반환했다');
        resolve(response.result);
      } catch (err) {
        reject(err);
      }
    });
    child.stdin.end(prompt);
  });
}

async function measure(answers, name, args) {
  const { values } = parseArgs({ args, options: {
    also: { type: 'string' }, model: { type: 'string', default: MODEL },
    times: { type: 'string', default: String(MIN_ATTEMPTS) }, dry: { type: 'boolean' },
  } });
  const { model, dry } = values;
  if (!model.trim()) throw new Error('--model에 모델 이름을 적는다');
  const times = Number(values.times);
  if (!/^\d+$/.test(values.times) || !validTimes(times)) throw new Error('--times는 양의 정수여야 한다');
  const file = measurementFile(name);
  const saved = existsSync(file) ? readMeasurement(file) : null;
  if (saved && saved.model !== model) throw new Error(`이 이름으로 ${saved.model} 측정 기록이 있다. 모델이 다르면 새 이름을 쓴다`);
  if (saved && saved.times !== times) throw new Error(`이 이름으로 ${saved.times}회 측정 기록이 있다. --times가 다르면 새 이름을 쓴다`);

  const words = [...new Set([...answers.map(({ word }) => word), ...wordList(values.also)])];
  const { questions, sequences } = measurementQuestions(words.map((word) => loadCard(word)));
  for (const sequence of sequences.filter(({ hints }) => hints.length < 3)) {
    console.log(`${sequence.word} (${sequence.hints[0]}): ${sequenceProblem(sequence, times)}`);
  }
  if (dry) {
    for (const clues of questions.values()) console.log(formatClues(clues));
    return;
  }

  const guesses = saved?.guesses ?? new Map();
  for (const [key, runs] of guesses) guesses.set(key, runs.filter(validGuesses));
  const save = () => writeJson(file, { model, times, questions: [...guesses].map(([key, runs]) => ({
    clues: JSON.parse(key), guesses: runs,
  })) });
  mkdirSync(measuresDir, { recursive: true });
  if (!saved) save();

  const pending = [...questions].filter(([key]) => (guesses.get(key)?.length ?? 0) < times);
  const skipped = [];
  let next = 0;
  let failure;
  async function worker() {
    while (!failure && next < pending.length) {
      const [key, clues] = pending[next++];
      const runs = guesses.get(key) ?? [];
      try {
        while (!failure && runs.length < times) {
          const words = await askClueQuestion(clues, model);
          if (!words) {
            skipped.push(clues);
            break;
          }
          runs.push(words);
          guesses.set(key, runs);
          save();
        }
      } catch (err) {
        failure ??= new Error(`${formatClues(clues)}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, pending.length) }, worker));

  if (!failure) {
    for (const { word, hints, ranks, passed } of assessMeasuredSequences(sequences, guesses, times)) {
      if (hints.length < 3) continue;
      console.log(`${word} (${hints.join(' → ')}): ranks ${JSON.stringify(ranks)} / R7 ${passed ? '통과' : '탈락'}`);
    }
  }
  const problems = failure ? [failure.message] : [];
  if (skipped.length) {
    problems.push(`형식 오류로 건너뛴 문항 (${skipped.length}개)`);
    for (const clues of skipped) problems.push(`- ${formatClues(clues)} (3회 형식 오류)`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

function sequenceProblem({ hints, ranks, passed }, times) {
  if (hints.length < 3) return `R4 탈락 (단서 ${hints.length}개)`;
  const missing = ranks.flatMap((rank, i) => rank === undefined ? [`${i + 1}번째`] : []);
  if (missing.length) return `${missing.join(', ')} 문항의 측정 부족 (유효한 추측 ${times}회 필요)`;
  if (!passed) {
    const reason = ranks.at(-1) !== 1 ? '마지막 순위가 1위가 아님' : '단서를 더했을 때 순위가 내려감';
    return `R7 탈락 (${reason}, 순위 ${JSON.stringify(ranks)})`;
  }
  return null;
}

function choose(name, args) {
  const { values } = parseArgs({ args, options: { answers: { type: 'string' } } });
  const words = wordList(values.answers);
  if (!words.length || new Set(words).size !== words.length) {
    throw new Error('--answers에 서로 다른 정답을 쉼표로 이어 적는다');
  }
  const measurement = readMeasurement(measurementFile(name));
  if (!qualifiedMeasurement(measurement)) {
    throw new Error(`${MODEL}로 ${MIN_ATTEMPTS}회 이상 잰 측정 기록이 필요하다`);
  }
  const { guesses, times } = measurement;
  const cards = loadCards(words);
  const rejectedCards = new Map();
  const validCards = [];
  for (const [word, card] of cards) {
    const problems = answerCardProblems(word, card);
    if (problems.length) rejectedCards.set(word, problems);
    else validCards.push(card);
  }
  const { sequences } = measurementQuestions(validCards);
  const assessed = assessMeasuredSequences(sequences, guesses, times);
  const answers = [];
  for (const word of words) {
    if (rejectedCards.has(word)) {
      console.log(`${word} 카드 검사(R2 포함): ${rejectedCards.get(word).join(', ')}`);
      continue;
    }
    const candidates = assessed.filter((sequence) => sequence.word === word);
    const selected = chooseSequence(candidates);
    if (selected) {
      const { hints, ranks } = selected;
      answers.push({ word, hints, ranks, rankedHints: [...hints] });
      continue;
    }
    if (!candidates.length) console.log(`${word} R4: 첫 단서 후보가 없다`);
    for (const candidate of candidates) {
      console.log(`${word} (${candidate.hints.join(' → ')}): ${sequenceProblem(candidate, times)}`);
    }
  }
  if (answers.length !== words.length) throw new Error('R7을 통과한 단서 순서가 없는 정답이 있다');
  const problems = verifyAnswers(answers, cards, [measurement]);
  if (problems.length) throw new Error(problems.join('\n'));
  writeJson(answersFile, answers);
  for (const { word, hints, ranks } of answers) console.log(`${word}: ${hints.join(' → ')} / ranks ${JSON.stringify(ranks)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, name, ...options] = process.argv.slice(2);
  const validCommand = cmd === 'verify' ? name === undefined
    : ['measure', 'choose'].includes(cmd) && name && !name.startsWith('--') && !/[/\\]/.test(name);
  if (!validCommand) {
    console.error('쓰는 법: node probe/clues.mjs verify');
    console.error('  node probe/clues.mjs measure <이름> [--also 정답,정답] [--model haiku] [--times 3] [--dry]');
    console.error('  node probe/clues.mjs choose <이름> --answers 정답,정답,…');
    process.exit(2);
  }
  try {
    if (cmd === 'measure') await measure(readAnswers(), name, options);
    else if (cmd === 'choose') choose(name, options);
    else {
      const answers = readAnswers();
      const cards = loadCards(answers.map(({ word }) => word));
      const problems = verifyAnswers(answers, cards, readMeasurements());
      if (problems.length) throw new Error(problems.join('\n'));
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
