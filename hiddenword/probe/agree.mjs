// 두 채점자의 일치를 잰다. 지난 방식(2판, all-N{a,b}.json)과 정답 카드 방식(grades/<정답>.<채점자>.tsv)을 같은 계산법으로 견준다.
// 쓰는 법: node probe/agree.mjs <채점자1> <채점자2> [정답 ...]     채점자 이름이 v2a·v2b 이면 지난 방식의 두 채점자다
//          node probe/agree.mjs <채점자1> <채점자2> --scans <훑기1>,<훑기2> [정답 ...]
//          --scans 를 붙이면 찾기부터 채점까지 따로 한 것으로 잰다: 채점자1의 점수는 훑기1이 찾은 낱말만, 채점자2의 점수는 훑기2가 찾은 낱말만 남긴다
// 모든 점수는 화면 점수(0~99)로 바꿔서 잰다. 지난 방식의 기준표 점수는 그때 쓴 환산(10→30, 30→60, 50→80, 70→95, 93→99)을 거친다.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadCard, anchorsOf, cardWords } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const V2_POINTS = [[0, 0], [10, 30], [30, 60], [50, 80], [70, 95], [93, 99], [100, 99]];
export function v2ToDisplay(raw) {
  for (let i = 1; i < V2_POINTS.length; i++) {
    const [x0, y0] = V2_POINTS[i - 1], [x1, y1] = V2_POINTS[i];
    if (raw <= x1) return Math.min(99, Math.round(y0 + ((raw - x0) / (x1 - x0)) * (y1 - y0)));
  }
  return 99;
}
const V2_ANCHORS = new Set(['비옷', '우산', '장마', '호랑이', '맹수', '고양이', '맹세', '계약', '만남', '혼인', '신부', '전철', '버스', '수첩', '날짜', '김치', '냉장고', '연필']);

export function loadScores(grader, answer) {
  const out = {};
  if (grader === 'v2a' || grader === 'v2b') {
    for (const f of readdirSync(at('.')).filter((f) => new RegExp(`^all-\\d+${grader[2]}\\.json$`).test(f))) {
      for (const [w, v] of Object.entries(JSON.parse(readFileSync(at(f), 'utf8'))[answer] ?? {})) if (!V2_ANCHORS.has(w)) out[w.normalize('NFC')] = v2ToDisplay(Array.isArray(v) ? v[0] : v);
    }
    return out;
  }
  const file = at(`grades/${answer}.${grader}.tsv`);
  if (!existsSync(file)) return null;
  const anchors = anchorsOf(loadCard(answer));
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [w, s] = line.split('\t');
    if (w && !(w in anchors) && /^\d+$/.test(s)) out[w] = Number(s);
  }
  return out;
}

const rank = (xs) => {
  const order = xs.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]);
  const r = Array(xs.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j < order.length && order[j][0] === order[i][0]) j++;
    for (let k = i; k < j; k++) r[order[k][1]] = (i + j - 1) / 2;
    i = j;
  }
  return r;
};
const pearson = (x, y) => {
  const n = x.length, mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
};
export const spearman = (x, y) => pearson(rank(x), rank(y));

export const THRESHOLDS = [30, 50, 60, 70, 80, 85, 95];
// 한 채점자가 적지 않은 낱말은 0점으로 본다(지난 방식에서 「고르지 않은 낱말」과 같다)
export function compare(A, B) {
  const words = [...new Set([...Object.keys(A), ...Object.keys(B)])];
  const a = words.map((w) => A[w] ?? 0), b = words.map((w) => B[w] ?? 0);
  const jaccard = {};
  for (const t of THRESHOLDS) {
    let inter = 0, uni = 0;
    for (let i = 0; i < words.length; i++) { const x = a[i] >= t, y = b[i] >= t; if (x || y) uni++; if (x && y) inter++; }
    jaccard[t] = [inter, uni];
  }
  const both = words.map((_, i) => i).filter((i) => a[i] >= 30 && b[i] >= 30);
  const diffs = both.map((i) => Math.abs(a[i] - b[i]));
  return {
    n: words.length, jaccard,
    both: both.length, meanDiff: diffs.reduce((p, q) => p + q, 0) / (diffs.length || 1), maxDiff: Math.max(0, ...diffs),
    big: diffs.filter((d) => d >= 15).length,
    // 모든 낱말에서 15점 넘게 갈린 수(한쪽이 고르지 않은 낱말은 0점으로 본다)
    bigAll: words.filter((_, i) => Math.abs(a[i] - b[i]) >= 15).length,
    rho: spearman(a, b),
  };
}

function scanned(name, answer) {
  const found = new Set();
  for (const line of readFileSync(at(`scans/${name}.tsv`), 'utf8').split('\n')) {
    const [w, hits] = line.split('\t');
    if (hits && hits.split(',').includes(answer)) found.add(w);
  }
  return found;
}
const keep = (scores, found) => Object.fromEntries(Object.entries(scores).filter(([w]) => found.has(w)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at2 = args.indexOf('--scans');
  const scans = at2 >= 0 ? args.splice(at2, 2)[1].split(',') : null;
  const [g1, g2, ...rest] = args;
  const answers = rest.length ? rest : cardWords();
  const total = Object.fromEntries(THRESHOLDS.map((t) => [t, [0, 0]]));
  let both = 0, sumDiff = 0, big = 0, bigAll = 0, n = 0;
  console.log(`${g1} 대 ${g2} (화면 점수)`);
  console.log(['정답', '낱말', ...THRESHOLDS.map((t) => `${t}↑ 일치`), '둘 다 30↑', '점수 차 평균', '최대', '15점↑ 차이', '전체에서 15점↑ 갈림', '순위 상관'].join('\t'));
  for (const answer of answers) {
    let A = loadScores(g1, answer), B = loadScores(g2, answer);
    if (!A || !B) continue;
    if (scans) { A = keep(A, scanned(scans[0], answer)); B = keep(B, scanned(scans[1], answer)); }
    const r = compare(A, B);
    for (const t of THRESHOLDS) { total[t][0] += r.jaccard[t][0]; total[t][1] += r.jaccard[t][1]; }
    both += r.both; sumDiff += r.meanDiff * r.both; big += r.big; bigAll += r.bigAll; n += r.n;
    console.log([answer, r.n, ...THRESHOLDS.map((t) => `${(r.jaccard[t][0] / (r.jaccard[t][1] || 1)).toFixed(2)} (${r.jaccard[t].join('/')})`), r.both, r.meanDiff.toFixed(1), r.maxDiff, r.big, `${r.bigAll} (${(100 * r.bigAll / r.n).toFixed(0)}%)`, r.rho.toFixed(2)].join('\t'));
  }
  console.log(['전체', '', ...THRESHOLDS.map((t) => `${(total[t][0] / (total[t][1] || 1)).toFixed(2)} (${total[t].join('/')})`), both, (sumDiff / (both || 1)).toFixed(1), '', big, `${bigAll} (${(100 * bigAll / (n || 1)).toFixed(0)}%)`, ''].join('\t'));
}
