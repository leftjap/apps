// 정답 카드(probe/cards/<정답>.json)를 읽고, 채점자에게 보여 줄 글과 등급별 점수 범위를 만든다.
import { readFileSync, readdirSync } from 'node:fs';

const at = (p) => new URL(p, import.meta.url);

// 등급별 점수 범위와 화면에 보이는 이름. 기준과 근거는 docs/design.md
export const LEVELS = {
  S: { band: [99, 99], label: '같은 말' },
  K: { band: [95, 98], label: '가장 가까운 이웃' },
  G1: { band: [95, 98], label: '가장 가까운 이웃' },
  G2: { band: [85, 94], label: '가까운 말' },
  T1: { band: [85, 94], label: '가까운 말' },
  G3: { band: [70, 84], label: '이어지는 말' },
  T2: { band: [70, 84], label: '이어지는 말' },
  G4: { band: [50, 69], label: '느슨하게 이어지는 말' },
  T3: { band: [50, 69], label: '느슨하게 이어지는 말' },
  X1: { band: [30, 49], label: '멀리 이어지는 말' },
  X2: { band: [10, 29], label: '겨우 이어지는 말' },
  N: { band: [0, 9], label: '관계없는 말' },
};
const ORDER = ['S', 'K', 'G1', 'G2', 'T1', 'G3', 'T2', 'G4', 'T3'];

export function loadCard(word) {
  const card = JSON.parse(readFileSync(at(`cards/${word}.json`), 'utf8'));
  const seen = {};
  for (const g of card.groups) seen[g.lv] = (seen[g.lv] ?? 0) + 1;
  const idx = {};
  for (const g of card.groups) {
    if (!ORDER.includes(g.lv)) throw new Error(`${word}: 모르는 등급 ${g.lv}`);
    idx[g.lv] = (idx[g.lv] ?? 0) + 1;
    g.id = seen[g.lv] > 1 ? g.lv + String.fromCharCode(96 + idx[g.lv]) : g.lv;
  }
  return card;
}

export const cardWords = () => readdirSync(at('cards')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5).normalize('NFC'));

// 카드의 잘못을 찾는다: 범위를 벗어난 기준 점수, 두 묶음에 든 기준 낱말, 낮은 등급이 먼저 나오는 순서, 정답과 같은 말
export function checkCard(card) {
  const problems = [];
  const where = {};
  let last = -1;
  for (const g of card.groups) {
    const [lo, hi] = LEVELS[g.lv].band;
    const rank = ORDER.indexOf(g.lv);
    if (rank < last) problems.push(`${g.id}: 묶음 순서가 등급 순서와 다르다`);
    last = Math.max(last, rank);
    for (const [w, s] of Object.entries(g.a)) {
      if (s < lo || s > hi) problems.push(`${g.id} ${w} ${s}: 범위 ${lo}~${hi} 밖`);
      if (where[w]) problems.push(`${w}: ${where[w]} 와 ${g.id} 두 묶음에 있다`);
      where[w] = g.id;
      if (w === card.word) problems.push(`${g.id}: 정답이 기준 낱말에 있다`);
      if (g.lv === 'S' && !w.includes(card.word)) problems.push(`${g.id} ${w}: 정답과 같은 말이 있다`);
    }
  }
  return problems;
}

export const anchorsOf = (card) => Object.fromEntries(card.groups.flatMap((g) => Object.entries(g.a).map(([w, s]) => [w, [s, g.id]])));

export function cardText(card) {
  const lines = [`## 정답 카드: ${card.word}`, '', `뜻: ${card.sense}`, '', '묶음 (기호 · 점수 범위 · 이름 — 기준 낱말과 점수)', ''];
  for (const g of card.groups) {
    const [lo, hi] = LEVELS[g.lv].band;
    const anchors = Object.entries(g.a).sort((x, y) => y[1] - x[1]).map(([w, s]) => `${w} ${s}`).join(', ');
    lines.push(`- [${g.id}] ${lo === hi ? lo : `${lo}~${hi}`} · ${g.name}${g.note ? ` (${g.note})` : ''} — ${anchors || '기준 낱말 없음'}`);
  }
  if (card.notes?.length) lines.push('', '경계 판정', '', ...card.notes.map((n) => `- ${n}`));
  return lines.join('\n');
}
