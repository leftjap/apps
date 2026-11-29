export const MAX_TRIES = 5;

// 점수가 뜻하는 관계. 기준은 docs/design.md 의 「점수의 뜻」
const LEVELS = [[99, '같은 말'], [95, '가장 가까운 이웃'], [85, '가까운 말'], [70, '이어지는 말'], [50, '느슨하게 이어지는 말'], [30, '멀리 이어지는 말'], [10, '겨우 이어지는 말']];

export function relationOf(puzzle, word) {
  if (word === puzzle.answer) return '정답';
  const entry = puzzle.scores[word];
  if (!entry) return '관계없는 말';
  const [score, group] = entry;
  const level = LEVELS.find(([min]) => score >= min)?.[1] ?? '관계없는 말';
  const name = puzzle.groups?.[group]?.replaceAll(puzzle.answer, '○○'); // 묶음 이름에 든 정답은 가린다
  return name && name !== level ? `${level} · ${name}` : level;
}

// 문제 데이터는 점수표를 [점수, 묶음 번호, '낱말3 낱말0 …'] 줄로 담아 온다. 낱말 끝의 숫자는 점수의 소수 첫째 자리다. 낱말별 점수로 푼다.
function unpack(puzzle) {
  if (puzzle.scores) return puzzle;
  const scores = {};
  for (const [score, group, words] of puzzle.table) for (const t of words.split(' ')) scores[t.slice(0, -1)] = [(score * 10 + Number(t.slice(-1))) / 10, group];
  return { ...puzzle, scores };
}

export function createGame(puzzle, words) {
  puzzle = unpack(puzzle);
  return { puzzle, words, tries: [], unknown: [], hints: puzzle.hints.slice(0, 1), done: false, solved: false };
}

export function guess(game, input) {
  if (game.done) return { kind: 'over' };
  const word = String(input).replace(/\s+/g, '');
  if (!word) return { kind: 'empty' };
  const { answer, hints, scores } = game.puzzle;
  if (game.hints.some((h) => h.word === word)) return { kind: 'clue' };
  if (game.tries.some((t) => t.word === word)) return { kind: 'duplicate' };
  const relation = relationOf(game.puzzle, word);
  if (word === answer) {
    game.tries.push({ word, score: 100, relation });
    game.done = true;
    game.solved = true;
    return { kind: 'correct', score: 100 };
  }
  const known = word in scores;
  if (!known && !game.words.has(word)) {
    if (!game.unknown.includes(word)) game.unknown.push(word);
    return { kind: 'unknown' };
  }
  const score = known ? scores[word][0] : null;
  game.tries.push({ word, score, relation });
  const next = hints.find((h) => !game.hints.includes(h) && !game.tries.some((t) => t.word === h.word));
  if (next) game.hints.push(next);
  if (game.tries.length >= MAX_TRIES) game.done = true;
  return known ? { kind: 'scored', score, relation } : { kind: 'far', relation };
}

export function shareText(game) {
  const result = game.solved ? `${game.tries.length}/${MAX_TRIES}` : `X/${MAX_TRIES}`;
  const line = game.tries.map((t) => (game.solved && t.word === game.puzzle.answer ? '정답' : t.score?.toFixed(1) ?? '10↓')).join(' → ');
  return `히든 워드 ${game.puzzle.no}번 ${result}\n${line}`;
}

// 푼 내용을 글로 적는다(넣은 단어, 점수, 관계). 정답은 끝난 판에만 적는다.
export function recordText(games) {
  return games.filter((g) => g.tries.length || g.unknown.length).map((g) => {
    const state = !g.done ? `푸는 중 · 도전 ${g.tries.length}번` : `정답 ${g.puzzle.answer} · ${g.solved ? `${g.tries.length}번 만에 맞힘` : '못 맞힘'}`;
    const lines = [`[${g.puzzle.no}번] ${state}`, `단서: ${g.hints.map((h) => `${h.word} ${h.score.toFixed(1)}`).join(' → ')}`];
    g.tries.forEach((t, i) => lines.push(`${i + 1}. ${t.word} ${t.score === 100 ? '정답' : t.score == null ? `10점 미만 (${t.relation})` : `${t.score.toFixed(1)} (${t.relation})`}`));
    if (g.unknown.length) lines.push(`사전에 없다고 나온 말: ${g.unknown.join(', ')}`);
    return lines.join('\n');
  }).join('\n\n');
}
