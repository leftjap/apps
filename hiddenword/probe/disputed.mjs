// 채점자 사이의 점수 차가 큰 낱말을 정답마다 모은다(재검토 대상). 목록은 tmp/disputed/<정답>.txt 에 쓴다.
// 쓰는 법: node probe/disputed.mjs [점수 차 문턱=15] [정답 ...]
import { writeFileSync, mkdirSync } from 'node:fs';
import { cardWords } from './cards.mjs';
import { readGrades } from './build-puzzles.mjs';

const at = (p) => new URL(p, import.meta.url);
const [t = '15', ...rest] = process.argv.slice(2);
const answers = rest.length ? rest : cardWords();
mkdirSync(at('../tmp/disputed/'), { recursive: true });
for (const answer of answers) {
  const rows = Object.entries(readGrades(answer)).map(([w, votes]) => [w, votes, Math.max(...votes.map((v) => v[0])) - Math.min(...votes.map((v) => v[0]))]).filter((r) => r[1].length > 1 && r[2] >= Number(t)).sort((a, b) => b[2] - a[2]);
  writeFileSync(at(`../tmp/disputed/${answer}.txt`), rows.map((r) => r[0]).join('\n') + '\n');
  console.log(`\n== ${answer}: 갈린 낱말 ${rows.length}개`);
  console.log(rows.slice(0, 60).map((r) => `${r[0]} ${r[1].map((v) => v.join('')).join('/')}`).join(', '));
}
