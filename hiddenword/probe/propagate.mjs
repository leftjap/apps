// 채점할 낱말을 일부로 줄이고 나머지 낱말의 점수를 단어 벡터(fastText) 이웃으로 어림할 수 있는지 잰다. 모델을 부르지 않는다.
// 정답지는 이미 있는 두 번 채점(grades/<정답>.<채점자>.tsv)을 build-puzzles.mjs 의 settle 로 합친 점수다.
// 후보 가운데 n 개만 「채점했다」고 치고(정답지 점수를 안다고 치고) 나머지의 점수를 어림해 정답지와 견준다.
//
// 쓰는 법:
//   node probe/propagate.mjs            확인용 정답 열넷에서 잰다(맞춤용 정답 셋에서 고른 설정으로)
//   node probe/propagate.mjs --tune     맞춤용 정답 셋에서 이웃 수(k)와 가중치를 고른다
//   node probe/propagate.mjs --detail   확인용 정답마다 한 줄씩도 찍는다
// 필요한 것: data-raw/fasttext/vectors.bin, vectors-words.json (build-vectors.mjs 가 만든다, 커밋하지 않음). 3~4분 걸린다.
//
// 어림하는 방법
//   (가) 이웃 점수: 채점한 낱말 가운데 벡터 코사인이 가까운 k 개 점수의 가중 평균(가중치 = 코사인^p)
//   (나) 이웃 묶음: 가까운 k 개가 가장 많이 든 묶음을 물려받고, 그 묶음에 든 채점한 낱말 점수의 가운데 값
//   (라) 두 번에 나눠 고르기: 절반은 무작위로 채점, 나머지 절반은 (가)의 어림이 높은 낱말을 채점, 남은 낱말은 (가)로 어림
// 채점할 낱말을 고르는 법 (다): 무작위(시드 셋 평균), 카드 기준 낱말과 가까운 순, 흔한 낱말 먼저(fastText 어휘 순서)
// 벡터가 없는 낱말은 채점한 낱말 점수의 가운데 값으로 어림한다.
//
// 재는 것(채점하지 않은 후보 낱말에서)
//   순위 상관(스피어먼), 같은 등급 비율(등급 경계 10·30·50·70·85·95·99), 정답지 70점 이상 가운데 30점 넘게 틀린 비율,
//   정답지 10점 미만(관계없는 말)인데 50점 이상으로 어림한 수, 점수표 전체(채점한 낱말 포함)의 같은 등급 비율,
//   후보가 아닌 사전 낱말 3,000개(무작위)를 어림했을 때 50점 이상이 된 수.
//   기준선은 같은 낱말에서 두 채점자끼리 견준 값이다(한쪽을 정답지로 놓고 양쪽 방향의 평균).
// 크기끼리는 같은 정답(후보 2,000개 넘는 것)에서 따로 견준다(큰 표는 크기마다 들어간 정답이 다르다).
// 덧붙여 대안을 따질 수치: 후보 가운데 정답지가 10·30·50·70점 이상인 비율, 두 번째 채점이 첫 채점의 등급을 바꾼 비율,
//   둘째 채점을 첫 채점이 30·50점 이상인 낱말에만 했을 때 둘째 채점할 몫과 두 번 다 채점한 결과와 등급이 다른 몫,
//   후보 찾기를 벡터로 좁혔을 때(정답과 기준 낱말에 가장 가까운 사전 낱말 N 개) 70점 이상 낱말을 얼마나 담는지.
// 결과는 docs/plans/2026-11-30-unattended-pipeline.md 3절에 옮겼다.
import { readFileSync, readdirSync } from 'node:fs';
import { loadCard, anchorsOf } from './cards.mjs';
import { settle } from './build-puzzles.mjs';

const at = (p) => new URL(p, import.meta.url);
const DEV = [['무지개', 'sol-a', 'sol-b'], ['지우개', 'sol-a', 'sol-b'], ['떡볶이', 'sol-a', 'sol-b']];
const TEST = [
  ...['낙지', '딸꾹질', '안경', '생일'].map((w) => [w, 'sol-a', 'sol-b']),
  ...['사자', '우비', '약속', '결혼', '지하철', '달력', '도서관', '소방관', '김밥', '비밀'].map((w) => [w, 'opus-a', 'sol']),
];
// --tune 으로 맞춤용 정답 셋에서 고른 값(1,000개 무작위 기준으로 순위 상관이 가장 높은 것)
const K = 20, P = 8;
const SIZES = [500, 1000, 2000];
const BANDS = [10, 30, 50, 70, 85, 95, 99];
const band = (s) => BANDS.filter((b) => s >= b).length;
const tune = process.argv.includes('--tune');
const detail = process.argv.includes('--detail');

// ---- 벡터
const vocab = JSON.parse(readFileSync(at('../data-raw/fasttext/vectors-words.json'), 'utf8'));
const vbuf = readFileSync(at('../data-raw/fasttext/vectors.bin'));
const VALL = new Float32Array(vbuf.buffer, vbuf.byteOffset, vbuf.length / 4);
const vindex = new Map(vocab.map((w, i) => [w, i]));
function unit(w) {
  const i = vindex.get(w);
  if (i === undefined) return null;
  const v = VALL.slice(i * 300, i * 300 + 300);
  let n = 0; for (let j = 0; j < 300; j++) n += v[j] * v[j];
  n = Math.sqrt(n) || 1; for (let j = 0; j < 300; j++) v[j] /= n;
  return v;
}
const dot = (a, b) => { let d = 0; for (let j = 0; j < 300; j++) d += a[j] * b[j]; return d; };

// ---- 사전 낱말(받는 낱말 전체)
const dict = [];
for (const [len, joined] of Object.entries(JSON.parse(readFileSync(at('../site/data/words.json'), 'utf8')))) for (let i = 0; i < joined.length; i += Number(len)) dict.push(joined.slice(i, i + Number(len)));

// ---- 난수
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle(xs, seed) { const r = rng(seed), a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---- 통계
function ranks(xs) {
  const o = xs.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]);
  const r = new Array(xs.length);
  for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; }
  return r;
}
function spearman(a, b) {
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0; for (let i = 0; i < n; i++) { num += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; }
  return num / Math.sqrt(da * db);
}
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2; };
function metrics(est, truth) { // 두 배열은 같은 낱말 순서
  const n = truth.length; let same = 0, hi = 0, hiMiss = 0, falseHi = 0;
  for (let i = 0; i < n; i++) {
    if (band(est[i]) === band(truth[i])) same++;
    if (truth[i] >= 70) { hi++; if (Math.abs(est[i] - truth[i]) > 30) hiMiss++; }
    if (truth[i] < 10 && est[i] >= 50) falseHi++;
  }
  return { rho: spearman(est, truth), same: same / n, hiMiss: hi ? hiMiss / hi : 0, falseHi, n };
}

// ---- 정답 하나의 자료
function load([answer, g1, g2]) {
  const card = loadCard(answer);
  const anchors = anchorsOf(card);
  const ids = new Set([...card.groups.map((g) => g.id), 'X1', 'X2', 'N', 'Z']);
  const read = (g) => {
    const out = new Map();
    for (const line of readFileSync(at(`grades/${answer}.${g}.tsv`), 'utf8').split('\n')) {
      const [w, s, id] = line.split('\t').map((x) => x?.trim());
      if (!w || out.has(w) || w in anchors || w === answer || !/^\d+$/.test(s) || !ids.has(id)) continue;
      out.set(w, [Number(s), id]);
    }
    return out;
  };
  const a = read(g1), b = read(g2);
  const words = [...a.keys()].filter((w) => b.has(w));
  const truth = words.map((w) => settle([a.get(w), b.get(w)], card)[0]);
  const gid = words.map((w) => settle([a.get(w), b.get(w)], card)[1]);
  const one = words.map((w) => settle([a.get(w)], card)[0]); // 첫 채점만 했을 때
  const s1 = words.map((w) => a.get(w)[0]), s2 = words.map((w) => b.get(w)[0]);
  const vecs = words.map(unit);
  const N = words.length;
  // 후보끼리 코사인
  const sim = new Float32Array(N * N);
  for (let i = 0; i < N; i++) { const vi = vecs[i]; if (!vi) continue; sim[i * N + i] = 1; for (let j = i + 1; j < N; j++) { const vj = vecs[j]; if (!vj) continue; const d = dot(vi, vj); sim[i * N + j] = d; sim[j * N + i] = d; } }
  // 카드 기준 낱말·정답과의 가장 큰 코사인
  const refs = [answer, ...Object.keys(anchors)].map(unit).filter(Boolean);
  const nearRef = vecs.map((v) => (v ? Math.max(...refs.map((r) => dot(v, r))) : -2));
  const freq = words.map((w) => vindex.get(w) ?? Infinity);
  return { answer, card, anchors, words, truth, gid, one, s1, s2, vecs, sim, N, refs, nearRef, freq };
}

// ---- 어림
function knnScores(d, labeled, targets, k, p, noiseSim) {
  // targets: 후보 번호 배열, 또는 noiseSim 이 있으면 (잡음 낱말 번호 → labeled 와의 코사인 배열을 주는 함수)
  const lt = labeled.map((i) => d.truth[i]);
  const fallback = median(lt);
  return targets.map((t) => {
    const sims = noiseSim ? noiseSim(t) : (d.vecs[t] ? labeled.map((i) => d.sim[t * d.N + i]) : null);
    if (!sims) return { score: fallback, near: [] };
    const idx = sims.map((s, j) => [s, j]).filter(([s]) => s > -1.5).sort((x, y) => y[0] - x[0]).slice(0, k);
    let num = 0, den = 0;
    for (const [s, j] of idx) { const w = Math.max(s, 1e-4) ** p; num += w * lt[j]; den += w; }
    return { score: den ? num / den : fallback, near: idx };
  });
}
function groupScores(d, labeled, targets, k, p) {
  const byGroup = {};
  for (const i of labeled) (byGroup[d.gid[i]] ??= []).push(d.truth[i]);
  const med = Object.fromEntries(Object.entries(byGroup).map(([g, xs]) => [g, median(xs)]));
  const base = knnScores(d, labeled, targets, k, p);
  return base.map(({ score, near }) => {
    if (!near.length) return score;
    const vote = {};
    for (const [s, j] of near) { const g = d.gid[labeled[j]]; vote[g] = (vote[g] ?? 0) + Math.max(s, 1e-4) ** p; }
    const g = Object.entries(vote).sort((x, y) => y[1] - x[1])[0][0];
    return med[g];
  });
}

function pick(d, n, how, seed) {
  const all = [...Array(d.N).keys()];
  if (how === 'random') return shuffle(all, seed).slice(0, n);
  if (how === 'near') return [...all].sort((a, b) => d.nearRef[b] - d.nearRef[a]).slice(0, n);
  if (how === 'freq') return [...all].sort((a, b) => d.freq[a] - d.freq[b]).slice(0, n);
  throw new Error(how);
}

function run(d, n, how, method, seed, k = K, p = P, noise) {
  let labeled;
  if (method === 'active') {
    const first = pick(d, Math.floor(n / 2), 'random', seed);
    const set = new Set(first);
    const rest = [...Array(d.N).keys()].filter((i) => !set.has(i));
    const est = knnScores(d, first, rest, k, p).map((x) => x.score);
    const second = rest.map((i, j) => [est[j], i]).sort((a, b) => b[0] - a[0]).slice(0, n - first.length).map(([, i]) => i);
    labeled = [...first, ...second];
  } else labeled = pick(d, n, how, seed);
  const set = new Set(labeled);
  const un = [...Array(d.N).keys()].filter((i) => !set.has(i));
  const est = method === 'group' ? groupScores(d, labeled, un, k, p) : knnScores(d, labeled, un, k, p).map((x) => x.score);
  const truth = un.map((i) => d.truth[i]);
  const m = metrics(est, truth);
  m.whole = (labeled.length + m.same * un.length) / d.N;
  if (noise) {
    const lv = labeled.map((i) => d.vecs[i]);
    const ns = knnScores(d, labeled, noise.map((_, j) => j), k, p, (j) => lv.map((v) => (v ? dot(noise[j], v) : -2))).map((x) => x.score);
    m.noise50 = ns.filter((s) => s >= 50).length;
  }
  return m;
}

const mean = (xs) => { const ok = xs.filter(Number.isFinite); return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN; }; // 계산할 수 없는 값(어림이 모두 같아 순위 상관이 없는 정답)은 뺀다
const pct = (x) => `${(100 * x).toFixed(0)}%`;
const f2 = (x) => x.toFixed(2);

// 후보가 아닌 사전 낱말 3,000개(벡터가 있는 것, 고정 시드)
function noiseWords(d) {
  const cand = new Set(d.words);
  const pool = dict.filter((w) => !cand.has(w) && w !== d.answer && !(w in d.anchors) && vindex.has(w));
  return shuffle(pool, 7).slice(0, 3000).map(unit);
}

if (tune) {
  const ds = DEV.map(load);
  console.log('# 맞춤용 정답(무지개, 지우개, 떡볶이): 1,000개 무작위 채점, (가) 이웃 점수, 시드 셋 평균');
  console.log('k\tp\t순위 상관\t같은 등급\t70↑ 30점 넘게 틀림');
  for (const k of [5, 10, 20, 40]) for (const p of [1, 4, 8]) {
    const ms = ds.flatMap((d) => [1, 2, 3].map((s) => run(d, Math.min(1000, d.N - 200), 'random', 'knn', s, k, p)));
    console.log(`${k}\t${p}\t${f2(mean(ms.map((m) => m.rho)))}\t${pct(mean(ms.map((m) => m.same)))}\t${pct(mean(ms.map((m) => m.hiMiss)))}`);
  }
  process.exit(0);
}

function report(title, sets) {
  console.log(`\n## ${title}: ${sets.map((s) => s[0]).join(', ')}`);
  const ds = sets.map(load);
  const noise = ds.map(noiseWords);
  console.log(`후보 수: ${ds.map((d) => d.N).join(', ')} (벡터가 있는 비율 ${pct(mean(ds.map((d) => d.vecs.filter(Boolean).length / d.N)))})`);

  // 기준선: 두 채점자끼리(전체 후보)
  const base = ds.map((d) => { const x = metrics(d.s2, d.s1), y = metrics(d.s1, d.s2); return { rho: (x.rho + y.rho) / 2, same: (x.same + y.same) / 2, hiMiss: (x.hiMiss + y.hiMiss) / 2, falseHi: (x.falseHi + y.falseHi) / 2 }; });
  console.log('\n채점 낱말 수\t고르는 법\t어림\t순위 상관\t같은 등급(어림한 낱말)\t같은 등급(점수표 전체)\t70↑ 30점 넘게 틀림\t관계없는 말→50↑(정답당)\t사전 3천 개 중 50↑');
  console.log(`(기준선)\t두 채점자끼리\t-\t${f2(mean(base.map((m) => m.rho)))}\t${pct(mean(base.map((m) => m.same)))}\t-\t${pct(mean(base.map((m) => m.hiMiss)))}\t${mean(base.map((m) => m.falseHi)).toFixed(1)}\t-`);
  const rows = [];
  for (const n of SIZES) for (const [how, method] of [['random', 'knn'], ['random', 'group'], ['near', 'knn'], ['freq', 'knn'], ['random', 'active']]) {
    const per = ds.map((d, i) => {
      if (n >= d.N) return null;
      const seeds = how === 'random' ? [1, 2, 3] : [1];
      const ms = seeds.map((s, j) => run(d, n, how, method, s, K, P, j === 0 ? noise[i] : null));
      return { answer: d.answer, rho: mean(ms.map((m) => m.rho)), same: mean(ms.map((m) => m.same)), whole: mean(ms.map((m) => m.whole)), hiMiss: mean(ms.map((m) => m.hiMiss)), falseHi: mean(ms.map((m) => m.falseHi)), noise50: ms[0].noise50 };
    }).filter(Boolean);
    if (!per.length) continue;
    const name = { random: '무작위', near: '기준 낱말과 가까운 순', freq: '흔한 낱말 먼저' }[how];
    const mname = { knn: '(가) 이웃 점수', group: '(나) 이웃 묶음', active: '(라) 두 번에 나눠 고르기' }[method];
    const nan = per.filter((m) => !Number.isFinite(m.rho)).length;
    console.log(`${n}\t${name}\t${mname}\t${f2(mean(per.map((m) => m.rho)))}${nan ? `(${nan}개 계산 불가)` : ''}\t${pct(mean(per.map((m) => m.same)))}\t${pct(mean(per.map((m) => m.whole)))}\t${pct(mean(per.map((m) => m.hiMiss)))}\t${mean(per.map((m) => m.falseHi)).toFixed(1)}\t${mean(per.map((m) => m.noise50)).toFixed(0)}\t(정답 ${per.length}개)`);
    if (detail && n === 1000 && how === 'random' && method === 'knn') rows.push(...per);
  }
  // 크기끼리 견주려면 같은 정답에서: 후보가 2,000개 넘는 정답만
  const big = ds.map((d, i) => [d, i]).filter(([d]) => d.N > 2000);
  if (big.length) {
    console.log(`\n같은 정답에서 크기만 바꿔 봄(후보가 2,000개 넘는 ${big.map(([d]) => d.answer).join(', ')}, 무작위, (가))`);
    for (const n of SIZES) {
      const per = big.map(([d, i]) => { const ms = [1, 2, 3].map((s, j) => run(d, n, 'random', 'knn', s, K, P, j === 0 ? noise[i] : null)); return { rho: mean(ms.map((m) => m.rho)), same: mean(ms.map((m) => m.same)), whole: mean(ms.map((m) => m.whole)), hiMiss: mean(ms.map((m) => m.hiMiss)), noise50: ms[0].noise50, share: n / d.N }; });
      console.log(`${n}개(후보의 ${pct(mean(per.map((m) => m.share)))})\t순위 상관 ${f2(mean(per.map((m) => m.rho)))}\t같은 등급 ${pct(mean(per.map((m) => m.same)))}\t점수표 전체 ${pct(mean(per.map((m) => m.whole)))}\t70↑ 30점 넘게 틀림 ${pct(mean(per.map((m) => m.hiMiss)))}\t사전 3천 개 중 50↑ ${mean(per.map((m) => m.noise50)).toFixed(0)}`);
    }
  }
  if (detail) {
    console.log('\n정답마다(1,000개 무작위, (가)) / 기준선');
    ds.forEach((d, i) => { const r = rows.find((x) => x.answer === d.answer); console.log(`${d.answer}\t후보 ${d.N}\t${r ? `${f2(r.rho)}\t${pct(r.same)}\t${pct(r.hiMiss)}` : '후보가 1,000개 이하'}\t/ ${f2(base[i].rho)}\t${pct(base[i].same)}\t${pct(base[i].hiMiss)}`); });
  }

  // 대안을 따질 수치
  console.log('\n정답\t후보\t10↑\t30↑\t50↑\t70↑\t둘째 채점이 등급을 바꿈\t15점 넘게 바꿈\t70↑ 가운데 등급을 바꿈\t둘째 채점을 첫 채점 30↑에만(채점 몫/남는 등급 차이)\t50↑에만\t벡터로 좁힌 2천/5천/1만 개에 든 70↑');
  const alt = [];
  for (const d of ds) {
    const share = (t) => d.truth.filter((s) => s >= t).length / d.N;
    let ch = 0, big = 0, hi = 0, hiCh = 0;
    for (let i = 0; i < d.N; i++) {
      if (band(d.one[i]) !== band(d.truth[i])) ch++;
      if (Math.abs(d.one[i] - d.truth[i]) > 15) big++;
      if (d.truth[i] >= 70) { hi++; if (band(d.one[i]) !== band(d.truth[i])) hiCh++; }
    }
    // 둘째 채점을 첫 채점이 t 점 이상인 낱말에만 하면: 둘째 채점할 낱말의 몫, 두 번 다 채점한 결과와 등급이 다른 낱말의 몫
    const part = (t) => { let k = 0, diff = 0; for (let i = 0; i < d.N; i++) { const again = d.s1[i] >= t; if (again) k++; else if (band(d.one[i]) !== band(d.truth[i])) diff++; } return [k / d.N, diff / d.N]; };
    const [p30, d30] = part(30), [p50, d50] = part(50);
    // 사전 전체를 정답·기준 낱말과의 가장 큰 코사인으로 줄 세운다
    const order = dict.filter((w) => w !== d.answer && !(w in d.anchors) && vindex.has(w)).map((w) => { const v = unit(w); return [w, Math.max(...d.refs.map((r) => dot(v, r)))]; }).sort((a, b) => b[1] - a[1]).map(([w]) => w);
    const pos = new Map(order.map((w, i) => [w, i]));
    const hiWords = d.words.filter((_, i) => d.truth[i] >= 70);
    const within = (n) => hiWords.filter((w) => (pos.get(w) ?? Infinity) < n).length / hiWords.length;
    const row = { s10: share(10), s30: share(30), s50: share(50), s70: share(70), ch: ch / d.N, big: big / d.N, hiCh: hiCh / hi, p30, d30, p50, d50, w2: within(2000), w5: within(5000), w10: within(10000) };
    alt.push(row);
    console.log(`${d.answer}\t${d.N}\t${pct(row.s10)}\t${pct(row.s30)}\t${pct(row.s50)}\t${pct(row.s70)}\t${pct(row.ch)}\t${pct(row.big)}\t${pct(row.hiCh)}\t${pct(p30)}/${pct(d30)}\t${pct(p50)}/${pct(d50)}\t${pct(row.w2)}/${pct(row.w5)}/${pct(row.w10)}`);
  }
  const m = (k) => pct(mean(alt.map((r) => r[k])));
  console.log(`평균\t-\t${m('s10')}\t${m('s30')}\t${m('s50')}\t${m('s70')}\t${m('ch')}\t${m('big')}\t${m('hiCh')}\t${m('p30')}/${m('d30')}\t${m('p50')}/${m('d50')}\t${m('w2')}/${m('w5')}/${m('w10')}`);
}

console.log(`설정: 이웃 ${K}개, 가중치 코사인^${P} (맞춤용 정답 셋에서 고름). 정답지는 두 채점의 가운데 값(settle).`);
report('맞춤용 정답', DEV);
report('확인용 정답', TEST);
