// 계산한 점수(score.mjs)가 카드와 모델 채점에 얼마나 맞는지 잰다. 낱말 정보가 있는 낱말만 본다.
// - 기준 낱말: 그 낱말을 카드에서 뺀 채로 계산한 점수를 카드의 점수와 견준다.
// - 후보 낱말: 계산한 점수를 두 채점자(opus-a, sol) 점수의 평균과 견준다. 두 채점자끼리의 일치도 같은 낱말로 함께 낸다.
// - 그 정답의 후보가 아닌 낱말: 두 번의 훑기가 모두 고르지 않은 낱말이므로 0점으로 본다.
// 쓰는 법: node probe/fit.mjs <정답> [<정답> …]     어긋난 낱말은 tmp/fit-<정답>.tsv 에 쓴다
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { loadCard, anchorsOf } from './cards.mjs';
import { loadLexicon } from './lexicon.mjs';
import { scoreWord } from './score.mjs';

const at = (p) => new URL(p, import.meta.url);
const BANDS = [10, 30, 50, 70, 85, 95, 99];
const band = (s) => BANDS.filter((b) => s >= b).length;
const grades = (answer, grader) => {
  const f = at(`grades/${answer}.${grader}.tsv`);
  const out = {};
  if (existsSync(f)) for (const line of readFileSync(f, 'utf8').split('\n')) { const [w, s] = line.split('\t'); if (w && /^\d+$/.test(s)) out[w] = Number(s); }
  return out;
};
const rank = (xs) => { const order = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = Array(xs.length); for (let i = 0; i < order.length;) { let j = i; while (j < order.length && order[j][0] === order[i][0]) j++; for (let k = i; k < j; k++) r[order[k][1]] = (i + j - 1) / 2; i = j; } return r; };
const pearson = (a, b) => { const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n; let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; } return sab / Math.sqrt(saa * sbb); };
const spearman = (a, b) => pearson(rank(a), rank(b));
const jaccard = (a, b, t) => { let both = 0, any = 0; for (let i = 0; i < a.length; i++) { if (a[i] >= t || b[i] >= t) any++; if (a[i] >= t && b[i] >= t) both++; } return any ? (both / any).toFixed(2) : '-'; };
const summary = (calc, ref) => {
  const n = calc.length;
  const same = calc.filter((c, i) => band(c) === band(ref[i])).length;
  const near = calc.filter((c, i) => Math.abs(band(c) - band(ref[i])) <= 1).length;
  const mae = calc.reduce((x, c, i) => x + Math.abs(c - ref[i]), 0) / n;
  return `${n}개 · 같은 등급 ${Math.round((100 * same) / n)}% · 한 등급 안쪽 ${Math.round((100 * near) / n)}% · 점수 차 평균 ${mae.toFixed(1)} · 순위 상관 ${spearman(calc, ref).toFixed(2)}`;
};

const lex = loadLexicon();
for (const answer of process.argv.slice(2)) {
  const card = loadCard(answer);
  const anchors = anchorsOf(card);
  const cands = new Set(readFileSync(at(`candidates/${answer}.txt`), 'utf8').split(/\s+/));
  const a = grades(answer, 'opus-a'), b = grades(answer, 'sol');
  const rows = [];
  for (const w of Object.keys(lex)) {
    if (w === answer) continue;
    if (w in anchors) {
      const without = { ...card, groups: card.groups.map((g) => ({ ...g, a: Object.fromEntries(Object.entries(g.a).filter(([x]) => x !== w)) })) };
      rows.push({ w, type: '기준', ref: anchors[w][0], ...scoreWord(without, lex, w) });
    } else if (cands.has(w)) {
      if (w in a && w in b) rows.push({ w, type: '후보', ref: (a[w] + b[w]) / 2, a: a[w], b: b[w], ...scoreWord(card, lex, w) });
    } else rows.push({ w, type: '밖', ref: 0, ...scoreWord(card, lex, w) });
  }
  const of = (type) => rows.filter((r) => r.type === type);
  console.log(`\n## ${answer}`);
  console.log(`기준 낱말(카드에서 빼고 계산): ${summary(of('기준').map((r) => r.score), of('기준').map((r) => r.ref))}`);
  const c = of('후보');
  console.log(`후보 낱말(두 채점자 평균과): ${summary(c.map((r) => r.score), c.map((r) => r.ref))}`);
  console.log(`  두 채점자끼리:            ${summary(c.map((r) => r.a), c.map((r) => r.b))}`);
  console.log(`  문턱별 일치  계산 대 평균: ${[30, 50, 70, 85].map((t) => `${t}↑ ${jaccard(c.map((r) => r.score), c.map((r) => r.ref), t)}`).join(' · ')}`);
  console.log(`              두 채점자끼리: ${[30, 50, 70, 85].map((t) => `${t}↑ ${jaccard(c.map((r) => r.a), c.map((r) => r.b), t)}`).join(' · ')}`);
  const out = of('밖');
  console.log(`후보가 아닌 낱말 ${out.length}개 가운데 10점 이상 ${out.filter((r) => r.score >= 10).length}개, 30점 이상 ${out.filter((r) => r.score >= 30).length}개, 50점 이상 ${out.filter((r) => r.score >= 50).length}개`);
  const rules = {};
  for (const r of rows) (rules[r.rule ?? '없음'] ??= []).push(r.score - r.ref);
  console.log(`규칙별(개수, 계산−기준의 평균): ${Object.entries(rules).map(([k, d]) => `${k} ${d.length}개 ${(d.reduce((x, y) => x + y, 0) / d.length).toFixed(1)}`).join(' · ')}`);
  rows.sort((x, y) => Math.abs(y.score - y.ref) - Math.abs(x.score - x.ref));
  writeFileSync(at(`../tmp/fit-${answer}.tsv`), rows.map((r) => [r.w, r.type, r.score, r.ref, r.id, r.rule ?? '', r.via ?? '', (lex[r.w].kinds ?? []).join(','), (lex[r.w].with ?? []).join(',')].join('\t')).join('\n') + '\n');
}
