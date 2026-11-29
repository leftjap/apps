// 점수 계산: 정답 카드와 낱말 정보(lexicon.mjs)만으로 낱말의 점수를 정한다. 모델을 부르지 않고, 같은 입력에는 같은 점수가 나온다.
// 세 가지를 따로 계산해 가장 높은 것을 쓴다(docs/design.md 「점수 계산」).
//   갈래: 낱말의 갈래를 좁은 것부터 보면서 카드의 기준 낱말과 처음 만나는 곳을 찾는다.
//   짝: 정답과 반대말이거나 짝을 이루는 말인가.
//   장면: 낱말과 함께 쓰이는 말에 정답이나 기준 낱말이 있는가.
import { LEVELS, anchorsOf } from './cards.mjs';

export const PARAMS = {
  kindOfAnswer: 96, // 정답의 한 가지
  pairOfAnswer: 90, // 정답의 짝말
  answerKind: [92, 82, 66], // 정답의 갈래 이름(좁은 것부터)
  sceneBoth: 80, // 정답과 서로 함께 쓰이는 말
  sceneFromAnswer: 78, // 정답의 함께 쓰이는 말에만 있다
  sceneToAnswer: 72, // 낱말의 함께 쓰이는 말에만 정답이 있다
  depthStep: 2, // 더 넓은 갈래에서 만날 때마다 내리는 점수
  quantile: 0.25, // 갈래를 함께하는 기준 낱말들 가운데 어느 자리의 점수를 쓰는가
  extraLink: 1.5, // 이어지는 기준 낱말이 하나 더 있을 때마다 올리는 점수
  mutual: 2, // 서로의 함께 쓰이는 말에 있을 때 올리는 점수
  both: 1, // 갈래와 장면이 모두 이어질 때 올리는 점수
  sceneKindDrop: 25, // 장면 묶음의 기준 낱말의 한 가지일 때 그 기준 낱말보다 내리는 점수
};

const levelOf = (id) => id.replace(/[a-z]$/, '');
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const round1 = (x) => Math.round(x * 10) / 10;
const quantile = (sorted, q) => sorted[Math.floor((sorted.length - 1) * q)];
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2; };

const cache = new WeakMap();
function prepare(card) {
  if (!cache.has(card)) cache.set(card, { anchors: anchorsOf(card), groups: Object.fromEntries(card.groups.map((g) => [g.id, g])) });
  return cache.get(card);
}

// 점수에 맞는 묶음을 고른다: 이어진 기준 낱말의 묶음이 점수 범위에 맞으면 그 묶음, 아니면 같은 종류(갈래 G·장면 T)에서 범위가 맞는 묶음.
// 50점 미만은 묶음에 들지 않고 기준 낱말을 거쳐 닿는 말(X1, X2)이다.
function settleId(card, id, score, type) {
  if (score < 10) return 'N';
  if (score < 30) return 'X2';
  if (score < 50) return 'X1';
  const fits = (g) => { const [lo, hi] = LEVELS[g.lv].band; return score >= lo && score < hi + 1; };
  const { groups } = prepare(card);
  if (groups[id] && fits(groups[id])) return id;
  return (card.groups.find((g) => g.lv.startsWith(type) && fits(g)) ?? card.groups.find(fits))?.id ?? 'Z';
}

// 갈래: 낱말의 갈래를 좁은 것부터 보다가 정답이나 기준 낱말과 처음 이어지는 곳에서 멈춘다.
// 갈래 묶음(G)의 기준 낱말과 갈래가 같으면 그 묶음에 든다. 여러 묶음의 기준 낱말과 같으면 가장 낮은 묶음이다
// (동물이라는 갈래만 같으면 호랑이의 묶음이 아니라 개의 묶음). 장면 묶음(T)의 기준 낱말과는 갈래가 같아도
// 정답의 장면에 드는 것이 아니므로, 그 기준 낱말을 거쳐 닿는 말로 본다(link).
function byKind(card, lex, word, me, P) {
  const { anchors, groups } = prepare(card);
  const scene = (id) => groups[id].lv.startsWith('T');
  const answerKinds = lex[card.word]?.kinds ?? [];
  if (answerKinds.includes(word)) return { score: P.answerKind[Math.min(answerKinds.indexOf(word), 2)], id: 'Z', via: card.word, rule: '정답의 갈래 이름' };
  for (const [i, kind] of me.kinds.entries()) {
    const down = P.depthStep * i;
    if (kind === card.word) return { score: P.kindOfAnswer - down, id: 'K', via: card.word, rule: '정답의 한 가지' };
    if (kind in anchors) {
      const [s, id] = anchors[kind];
      if (scene(id)) return { score: s - P.sceneKindDrop - down, id, via: kind, rule: '장면 낱말의 한 가지', type: 'T' };
      const members = Object.entries(anchors).filter(([w, [, g]]) => g === id && w !== kind && lex[w]?.kinds.includes(kind)).map(([, [x]]) => x);
      return { score: Math.min(s - 1, members.length >= 2 ? median(members) : s - 2) - down, id, via: kind, rule: '기준 낱말의 한 가지' };
    }
    // 기준 낱말의 가장 좁은 갈래와 같을 때만 같은 갈래로 본다. 넓은 갈래(행동, 자연)만 같은 것은 그 기준 낱말과 가깝다는 뜻이 아니다
    const sharing = Object.entries(anchors).filter(([w]) => lex[w]?.kinds[0] === kind).map(([w, [x, g]]) => ({ w, x, g }));
    const inKind = sharing.filter((a) => !scene(a.g));
    if (inKind.length) {
      const low = (g) => LEVELS[groups[g].lv].band[0];
      const id = inKind.map((a) => a.g).sort((x, y) => low(x) - low(y))[0];
      const mine = inKind.filter((a) => low(a.g) === low(id));
      const score = median(mine.map((a) => a.x)) - 1 - down;
      const via = mine.sort((x, y) => Math.abs(x.x - score) - Math.abs(y.x - score))[0].w;
      return { score, id, via, rule: '기준 낱말과 같은 갈래' };
    }
    if (answerKinds[0] === kind) return { score: P.answerKind[0] - 4 - down, id: 'Z', via: card.word, rule: '정답과 같은 갈래' };
    if (sharing.length) return { link: sharing.sort((x, y) => y.x - x.x)[0] };
  }
  return null;
}

// 장면: 정답이나 기준 낱말과 함께 쓰이는가. 정답과 직접 함께 쓰이면 장면 낱말이고,
// 기준 낱말과만 함께 쓰이면 그 기준 낱말을 거쳐 닿는 말이다(70점 이상 기준 낱말이면 30~49점, 아니면 10~29점).
function byScene(card, lex, word, me, P, kindLink) {
  const { anchors } = prepare(card);
  const to = me.with.includes(card.word);
  const from = (lex[card.word]?.with ?? []).includes(word);
  if (to || from) return { score: to && from ? P.sceneBoth : from ? P.sceneFromAnswer : P.sceneToAnswer, id: 'Z', via: card.word, rule: '정답과 함께 쓰이는 말', type: 'T' };
  const links = kindLink ? [[kindLink.x, kindLink.w, false]] : [];
  for (const [w, [s]] of Object.entries(anchors)) {
    const fwd = me.with.includes(w) || me.pair.includes(w);
    const back = (lex[w]?.with ?? []).includes(word);
    if ((fwd || back) && w !== kindLink?.w) links.push([s, w, fwd && back]);
  }
  if (!links.length) return null;
  links.sort((a, b) => b[0] - a[0]);
  const [s, via, mutual] = links[0];
  const near = s >= 70;
  const same = links.filter(([x]) => (x >= 70) === near).length;
  const base = near ? 30 + (19 * (s - 70)) / 29 : 10 + (19 * (s - 50)) / 19;
  const [lo, hi] = near ? [30, 49.9] : [10, 29.9];
  return { score: clamp(base + (mutual ? P.mutual : 0) + P.extraLink * Math.min(same - 1, 4), lo, hi), id: near ? 'X1' : 'X2', via, rule: '기준 낱말과 함께 쓰이는 말', type: 'T', links: links.length };
}

export function scoreWord(card, lex, word, P = PARAMS) {
  const { anchors, groups } = prepare(card);
  const none = { score: 0, id: 'N', via: null, rule: null, parts: {} };
  if (word === card.word) return { score: 100, id: 'A', via: null, rule: '정답', parts: {} };
  const me = lex[word];
  if (word in anchors) {
    // 기준 낱말은 카드의 점수가 정수 부분이고, 소수 부분은 카드의 낱말과 얼마나 많이 이어지는지로 정한다
    const [s, id] = anchors[word];
    const linked = me ? Object.keys(anchors).concat(card.word).filter((w) => w !== word && (me.with.includes(w) || me.kinds.includes(w) || lex[w]?.with.includes(word))).length : 0;
    return { score: round1(s + Math.min(0.9, 0.1 * linked)), id, via: null, rule: '기준 낱말', anchor: true, parts: {} };
  }
  if (!me) return none;

  // 같은 말: 정답의 같은 말은 99점, 기준 낱말의 같은 말은 그 기준 낱말 바로 아래
  if (me.same.includes(card.word) || (lex[card.word]?.same ?? []).includes(word)) return { score: 99, id: card.groups.find((g) => g.lv === 'S')?.id ?? 'Z', via: card.word, rule: '같은 말', parts: { sim: 99 } };
  const twin = Object.keys(anchors).filter((w) => me.same.includes(w) || lex[w]?.same.includes(word)).sort((a, b) => anchors[b][0] - anchors[a][0])[0];
  if (twin) return { score: round1(anchors[twin][0] - 0.5), id: anchors[twin][1], via: twin, rule: '같은 말', parts: { sim: anchors[twin][0] - 0.5 } };

  const k = byKind(card, lex, word, me, P);
  const kind = k && !k.link ? k : null;
  const scene = byScene(card, lex, word, me, P, k?.link);
  const pair = me.pair.includes(card.word) || (lex[card.word]?.pair ?? []).includes(word) ? { score: P.pairOfAnswer, id: 'Z', via: card.word, rule: '정답의 짝말' } : null;
  const found = [kind, pair, scene].filter(Boolean).sort((a, b) => b.score - a.score);
  if (!found.length) return none;
  const best = found[0];
  // 갈래와 장면이 모두 이어지면 조금 올린다. 기준 낱말이 아닌 낱말은 정답의 한 가지가 아니면 95점을 넘지 못한다
  let score = best.score + (kind && scene ? P.both : 0);
  if (best.id === 'X1') score = Math.min(score, 49.9);
  if (best.id === 'X2') score = Math.min(score, 29.9);
  score = round1(clamp(score, 0, best.rule === '정답의 한 가지' ? 98 : 94.9));
  const id = best.id === 'K' && score >= 95 ? 'K' : settleId(card, best.id, score, best.type ?? 'G');
  if (id === 'N') return none;
  return { score, id, via: best.via, rule: best.rule, parts: { sim: kind?.score, rel: pair?.score, ctx: scene?.score } };
}
