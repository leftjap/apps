// 채점 결과(grades/<정답>.<채점자>.tsv)를 합쳐 문제 데이터(site/data/puzzles.json)를 만든다.
// - 카드의 기준 낱말은 카드에 적힌 점수와 묶음을 그대로 쓴다.
// - 그 밖의 낱말은 채점자들 점수의 가운데 값을 쓴다(채점자가 짝수면 가운데 두 값의 평균).
// - 묶음은 채점자들이 가장 많이 고른 것이고 점수는 그 묶음의 범위 안에 둔다. 판정이 반반으로 갈리면 가운데 점수를 그대로 쓴다(settle).
// - 95점 이상은 같은 말·한 가지·가장 좁은 갈래(S, K, G1)만 될 수 있다. 다른 묶음이면 94점으로 막는다.
// - 가운데 값이 10점 미만이면 점수표에 넣지 않는다(화면에서 「관계없는 말」).
// - 점수의 소수 첫째 자리는 단어 벡터(fastText) 유사도의 순위로 정한다(0~9). 같은 정수 점수에 다섯 낱말 이상이면 그 안에서, 아니면 같은 등급 안에서 순위를 매긴다.
//   정수 부분은 판정 그대로이므로 소수 자리가 등급이나 단서의 순서를 바꾸지 않는다.
//   벡터가 없는 낱말은 다섯 개 이상인 묶음에서 벡터가 있는 낱말 뒤에 가나다순으로 두고, 그 밖에는 0 으로 둔다.
// 쓰는 법: node probe/build-puzzles.mjs [--check]     --check 는 파일을 쓰지 않고 검사와 통계만 낸다
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ANSWERS } from './config.mjs';
import { loadCard, anchorsOf, checkCard, LEVELS } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const TOP = new Set(['S', 'K', 'G1']);
const levelOf = (id) => id.replace(/[a-z]$/, '');

const BANDS = [10, 30, 50, 70, 85, 95, 99];
export function rankDigits(scores, similarities) {
  const digits = {};
  const byScore = {};
  const byBand = {};
  const words = Object.keys(scores);
  const known = words.filter((w) => Number.isFinite(similarities[w]))
    .sort((a, b) => similarities[a] - similarities[b] || a.localeCompare(b));
  for (const w of known) {
    const score = scores[w];
    const lo = BANDS.findLast((b) => score >= b);
    (byScore[score] ??= []).push(w);
    (byBand[lo] ??= []).push(w);
  }
  const missing = words.filter((w) => !Number.isFinite(similarities[w])).sort((a, b) => a.localeCompare(b, 'ko'));
  for (const w of missing) {
    digits[w] = 0;
    (byScore[scores[w]] ??= []).push(w);
  }
  for (const band of Object.values(byBand)) {
    band.forEach((w, i) => { digits[w] = Math.floor((10 * i) / band.length); });
  }
  for (const group of Object.values(byScore)) {
    if (group.length >= 5) group.forEach((w, i) => { digits[w] = Math.floor((10 * i) / group.length); });
  }
  return digits;
}

// 정답과 낱말들의 벡터 코사인을 구한다. entries 는 { 낱말: [정수 점수, 묶음] }
let vectors;
export function fineDigits(answer, entries) {
  const words = Object.keys(entries);
  if (vectors === undefined) {
    const dir = at('../data-raw/fasttext/');
    if (!existsSync(new URL('vectors.bin', dir))) { vectors = null; console.error('data-raw/fasttext/vectors.bin 이 없어 벡터 없이 소수 자리를 매긴다'); } else {
      const buf = readFileSync(new URL('vectors.bin', dir));
      vectors = { all: new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4), index: new Map(JSON.parse(readFileSync(new URL('vectors-words.json', dir), 'utf8')).map((w, i) => [w, i])) };
    }
  }
  const vec = (w) => { const i = vectors?.index.get(w); return i === undefined ? null : vectors.all.subarray(i * 300, i * 300 + 300); };
  const a = vec(answer);
  const cos = (v) => { let d = 0, n = 0, m = 0; for (let i = 0; i < 300; i++) { d += a[i] * v[i]; n += a[i] * a[i]; m += v[i] * v[i]; } return d / Math.sqrt(n * m); };
  const scores = Object.fromEntries(words.map((w) => [w, entries[w][0]]));
  const similarities = Object.fromEntries(words.map((w) => [w, a && vec(w)]).filter(([, v]) => v).map(([w, v]) => [w, cos(v)]));
  return rankDigits(scores, similarities);
}

export function readGrades(answer) {
  const card = loadCard(answer);
  const ids = new Set([...card.groups.map((g) => g.id), 'X1', 'X2', 'N', 'Z']);
  const byWord = {};
  for (const f of readdirSync(at('grades/')).filter((f) => f.startsWith(`${answer}.`) && f.endsWith('.tsv'))) {
    const seen = new Set();
    for (const line of readFileSync(at(`grades/${f}`), 'utf8').split('\n')) {
      const [w, s, id] = line.split('\t').map((x) => x?.trim());
      if (!w || seen.has(w) || !/^\d+$/.test(s) || !ids.has(id)) continue;
      seen.add(w);
      (byWord[w] ??= []).push([Number(s), id]);
    }
  }
  return byWord;
}

// 채점자들의 판정 여러 개에서 점수와 묶음 하나를 정한다
export function settle(votes, card) {
  const sorted = [...votes].sort((a, b) => a[0] - b[0]);
  const mid = (sorted.length - 1) / 2;
  let score = Math.round((sorted[Math.floor(mid)][0] + sorted[Math.ceil(mid)][0]) / 2);
  const count = {};
  for (const [, id] of votes) count[id] = (count[id] ?? 0) + 1;
  const best = Math.max(...Object.values(count));
  const tied = Object.keys(count).filter((id) => count[id] === best);
  let id = tied.length === 1 ? tied[0] : (tied.includes(sorted[Math.floor(mid)][1]) ? sorted[Math.floor(mid)][1] : tied[0]);
  if (tied.length > 1) {
    // 판정이 반반으로 갈리면 가운데 점수를 그대로 쓴다(낮은 쪽 등급으로 내리지 않는다). 등급은 갈린 판정 가운데 그 점수에 맞는 것,
    // 없으면 50점 이상은 묶음을 고른 쪽의 묶음(이름을 보여 주려고), 50점 미만은 점수에 맞는 X1·X2·N 이다.
    const groupOf = (x) => card.groups.find((g) => g.id === x);
    const bandOf = (x) => LEVELS[groupOf(x)?.lv ?? x]?.band;
    if (score >= 95 && !tied.every((x) => TOP.has(groupOf(x)?.lv))) score = 94; // 한쪽만 95점 이상으로 본 낱말은 94점까지
    const fit = tied.find((x) => bandOf(x) && score >= bandOf(x)[0] && score <= bandOf(x)[1]);
    const named = [...votes].sort((a, b) => b[0] - a[0]).find(([, x]) => tied.includes(x) && groupOf(x))?.[1];
    id = fit ?? (score >= 50 ? named ?? 'Z' : score >= 30 ? 'X1' : score >= 10 ? 'X2' : 'N');
    if (score >= 95 && !TOP.has(groupOf(id)?.lv)) score = 94;
    return [score, id];
  }
  const group = card.groups.find((g) => g.id === id);
  if (group) {
    const [lo, hi] = LEVELS[group.lv].band;
    score = Math.max(lo, Math.min(hi, score));
  } else if (id === 'X1' || id === 'X2' || id === 'N') {
    const [lo, hi] = LEVELS[id].band;
    score = Math.max(lo, Math.min(hi, score));
  }
  if (score >= 95 && !(group && TOP.has(group.lv))) score = 94;
  return [score, id];
}

export function buildPuzzle({ no, word: answer, level, hints }) {
  const card = loadCard(answer);
  const problems = checkCard(card).map((p) => `${answer}: 카드 ${p}`);
  const anchors = anchorsOf(card);
  const entries = { ...anchors };
  const graded = readGrades(answer);
  const voters = [];
  for (const [w, votes] of Object.entries(graded)) {
    if (w in anchors || w === answer) continue;
    voters.push(votes.length);
    const [score, id] = settle(votes, card);
    if (score >= 10) entries[w] = [score, id];
  }
  const groups = card.groups.map((g) => g.name);
  const index = Object.fromEntries(card.groups.map((g, i) => [g.id, i]));
  const rows = {};
  const digits = fineDigits(answer, entries);
  for (const [w, e] of Object.entries(entries)) { (rows[`${e[0]} ${index[e[1]] ?? -1}`] ??= []).push(`${w}${digits[w]}`); e[0] = (e[0] * 10 + digits[w]) / 10; }
  const table = Object.entries(rows).map(([k, ws]) => [...k.split(' ').map(Number), ws.sort().join(' ')]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  if (hints.length < 3 || hints.length > 4) problems.push(`${answer}: 단서는 셋에서 넷이어야 한다`);
  let prev = 94;
  for (const [i, h] of hints.entries()) {
    const e = anchors[h];
    const score = Math.floor(e?.[0]);
    if (!e) problems.push(`${answer}: 단서 ${h} 가 카드의 기준 낱말에 없다`);
    else if (h.includes(answer) || (i === 0 && answer.includes(h))) problems.push(`${answer}: 단서 ${h} 에 정답이 드러난다`);
    else if (i === 0 && (score < 95 || score > 96)) problems.push(`${answer}: 첫 단서 ${h} 는 95~96점이어야 한다`);
    else if (score <= prev) problems.push(`${answer}: 단서 ${h}(${e[0]}점)의 정수 점수가 앞 단서보다 높지 않다`);
    else if (!TOP.has(levelOf(e[1]))) problems.push(`${answer}: 단서 ${h} 는 같은 말·한 가지·가장 좁은 갈래의 낱말이 아니다`);
    if (e) prev = score;
  }
  const band = (lo, hi) => Object.values(entries).filter(([s]) => Math.floor(s) >= lo && Math.floor(s) <= hi).length;
  const stats = `${answer}: 점수표 ${Object.keys(entries).length}개 (기준 낱말 ${Object.keys(anchors).length}, 채점 ${voters.length}, 낱말당 판정 ${voters.length ? (voters.reduce((a, b) => a + b, 0) / voters.length).toFixed(1) : 0}개) · 99점 ${band(99, 99)} · 95~98 ${band(95, 98)} · 85~94 ${band(85, 94)} · 70~84 ${band(70, 84)} · 50~69 ${band(50, 69)} · 30~49 ${band(30, 49)} · 10~29 ${band(10, 29)}`;
  return { puzzle: { no, answer, level, hints: hints.map((w) => ({ word: w, score: entries[w]?.[0] })), groups, table }, problems, stats, entries };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = ANSWERS.map(buildPuzzle);
  for (const b of built) console.log(b.stats);
  const problems = built.flatMap((b) => b.problems);
  if (problems.length) { console.error(`\n문제 ${problems.length}건:\n${problems.join('\n')}`); process.exit(1); }
  if (!process.argv.includes('--check')) {
    const json = JSON.stringify(built.map((b) => b.puzzle));
    writeFileSync(at('../site/data/puzzles.json'), json);
    console.log(`\nsite/data/puzzles.json 을 썼다 (${Buffer.byteLength(json)} 바이트)`);
  }
}
