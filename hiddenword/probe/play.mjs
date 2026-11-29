// 터미널에서 문제를 푼다. 화면과 같은 규칙(site/game.mjs)과 점수표를 쓰고, 넣은 낱말을 tmp/play/<이름>.json 에 남긴다.
// 모델에게 풀어 보게 하고 풀이 기록을 받을 때 쓴다. 정답은 그 문제가 끝난 뒤에만 보여 준다.
// 쓰는 법: node probe/play.mjs <이름> <문제 번호>           지금 상태(단서, 넣은 낱말, 남은 도전)
//          node probe/play.mjs <이름> <문제 번호> <낱말>    낱말을 넣는다
//          node probe/play.mjs <이름> record                 푼 문제 전체의 풀이 기록
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { MAX_TRIES, createGame, guess, recordText } from '../site/game.mjs';

const at = (p) => new URL(p, import.meta.url);
const [name, no, word] = process.argv.slice(2);
if (!name || !no) { console.error('쓰는 법: node probe/play.mjs <이름> <문제 번호> [낱말] | <이름> record'); process.exit(2); }
const puzzles = JSON.parse(readFileSync(at('../site/data/puzzles.json'), 'utf8'));
const byLength = JSON.parse(readFileSync(at('../site/data/words.json'), 'utf8'));
const words = new Set();
for (const [len, joined] of Object.entries(byLength)) for (let i = 0; i < joined.length; i += Number(len)) words.add(joined.slice(i, i + Number(len)));

mkdirSync(at('../tmp/play/'), { recursive: true });
const file = at(`../tmp/play/${name}.json`);
const inputs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
// 넣은 낱말을 처음부터 다시 넣어 그 문제의 지금 상태를 만든다
const replay = (p) => { const g = createGame(p, words); for (const w of inputs[p.no] ?? []) guess(g, w); return g; };

if (no === 'record') { console.log(recordText(puzzles.filter((p) => inputs[p.no]).map(replay))); process.exit(0); }
const puzzle = puzzles.find((p) => String(p.no) === no);
if (!puzzle) { console.error(`${no}번 문제가 없다(1~${puzzles.length})`); process.exit(2); }
const game = replay(puzzle);
if (word) {
  const r = guess(game, word);
  console.log({
    correct: '정답입니다.', scored: `${r.score?.toFixed(1)}점 · ${r.relation}`, far: '10점 미만 · 관계없는 말', unknown: '사전에 없는 말입니다. 도전 횟수는 줄지 않았습니다.',
    duplicate: '이미 넣은 낱말입니다.', clue: '단서로 나온 낱말입니다.', over: '이미 끝난 문제입니다.', empty: '낱말이 비었습니다.',
  }[r.kind]);
  if (r.kind !== 'over' && r.kind !== 'empty') { (inputs[puzzle.no] ??= []).push(word); writeFileSync(file, JSON.stringify(inputs)); }
}
console.log(`[${puzzle.no}번] 단서: ${game.hints.map((h) => `${h.word} ${h.score.toFixed(1)}`).join(' → ')}`);
console.log(game.done ? (game.solved ? `${game.tries.length}번 만에 맞혔습니다.` : `못 맞혔습니다. 정답은 ${puzzle.answer} 입니다.`) : `남은 도전 ${MAX_TRIES - game.tries.length}번`);
