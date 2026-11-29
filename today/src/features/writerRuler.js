/**
 * 본문 자(writer ruler) — 글 화면 본문 왼쪽에 세로 자를 세우고, 작가 눈금을 실제 글자 높이에 놓는다.
 *
 *  - 넘은 작가: 그 분량을 넘긴 글자가 있는 줄 옆에 눈금(+이름).
 *  - 아직 안 넘은 작가: 마지막 줄 아래 빈 종이에 점선(+이름). 다음 목표가 화면 높이 60% 안에 들 때만.
 *  - 작가 구간: 한 칸 걸러 옅은 바탕. 이미 쓴 줄에만 깐다 (빈 종이에는 안 깐다).
 *
 * 그리는 층(.writer-ruler)은 article.doc 의 첫 자식이고 편집 영역(.doc__body) 밖에 있다.
 * 편집 영역 DOM 은 읽기만 하므로 한글 조합 입력·저장 내용·되돌리기에 영향이 없다.
 *
 * 글자 세기: 매수는 entries.charCount(row.content) — content 는 .doc__body.innerHTML 이고,
 * 태그를 지운 뒤 공백을 뺀 길이다. innerHTML 은 & < > nbsp 를 &amp; &lt; &gt; &nbsp; 로
 * 직렬화하므로 그 글자들은 5·4·4·6 글자로 세어진다. DOM 을 훑을 때도 같은 무게(charWeight)를 써야
 * 눈금 위치가 매수와 어긋나지 않는다.
 */
import { WRITERS, SCALE_MAX, round1 } from './writerScale.js';

export const SHEET_CHARS = 200;
/** 매수는 소수 1자리 반올림(charsToSheets)이라 n매 눈금은 n×200 − 10 글자에서 넘는다. */
export const ROUND_SLACK = 10;
export const MODE_WIDE_MIN = 140; // 본문 글자 왼쪽 끝 ~ #mainView 왼쪽 끝 거리(px) — 이름까지 그림
export const MODE_SLIM_MIN = 30;  // 이보다 좁으면 자를 그리지 않음 (iPhone, 댓글 창을 연 좁은 맥)
export const AHEAD_MAX_RATIO = 0.6; // 다음 목표가 #mainView 높이의 60% 안에 있을 때만 빈 종이에 그림
const AHEAD_PAD = 48; // 다음 목표 점선 아래 여유(px)

// ───────────────────────────────────────────────────────────────────────────
// 순수 계산 (단위 테스트 대상)
// ───────────────────────────────────────────────────────────────────────────

/** DOM 글자 하나가 charCount(innerHTML) 에서 몇 글자로 세어지는지. */
export function charWeight(ch) {
  if (ch === ' ') return 6; // &nbsp;
  if (/\s/.test(ch)) return 0;
  if (ch === '&') return 5;      // &amp;
  if (ch === '<' || ch === '>') return 4; // &lt; &gt;
  return 1;
}

/** 공간(px) → 그리는 방식. wide: 자+이름 / slim: 자(이름은 점선 위 오른쪽) / none: 자 없음. */
export function rulerMode(space) {
  if (space >= MODE_WIDE_MIN) return 'wide';
  if (space >= MODE_SLIM_MIN) return 'slim';
  return 'none';
}

/** n매 눈금이 이 글의 몇 번째 글자에서 넘어가는지 (1부터). other = 오늘 다른 글의 글자수. */
export function charAt(sheets, other) {
  return Math.round(sheets * SHEET_CHARS) - ROUND_SLACK - other;
}

/**
 * 이 글에 그릴 작가 눈금 (+25매를 넘긴 기록이 전에 있으면 「내 최고」).
 * 오늘 다른 글은 이 글보다 먼저 쓴 것으로 본다. 다른 글에서 이미 넘은 눈금(at ≤ 0)은 뺀다.
 * @returns [{ kind, name, sheets, at, done, isNext, remain }]
 */
export function rulerTargets({ todayChars, docChars, best = 0 }) {
  const other = Math.max(0, todayChars - docChars);
  const sheetsNow = round1(todayChars / SHEET_CHARS);
  const list = WRITERS.map((w) => ({ kind: 'writer', name: w.name, sheets: w.sheets }));
  if (best > SCALE_MAX) list.push({ kind: 'best', name: '내 최고', sheets: round1(best) });
  let nextGiven = false;
  return list.map((t) => {
    const at = charAt(t.sheets, other);
    const done = sheetsNow >= t.sheets;
    const isNext = !done && !nextGiven;
    if (isNext) nextGiven = true;
    return { ...t, at, done, isNext, remain: done ? 0 : round1(t.sheets - sheetsNow) };
  }).filter((t) => t.at > 0);
}

/** 1매마다 작은 눈금 — 작가 눈금과 겹치는 매수는 뺀다. upTo 번째 글자까지. */
export function sheetMarks({ todayChars, docChars, upTo }) {
  const other = Math.max(0, todayChars - docChars);
  const skip = new Set(WRITERS.map((w) => w.sheets));
  const out = [];
  for (let s = 1; charAt(s, other) <= upTo; s++) {
    const at = charAt(s, other);
    if (at > 0 && !skip.has(s)) out.push({ sheets: s, at, done: at <= docChars });
  }
  return out;
}

/**
 * 바탕을 깔 구간 — 작가 사이 구간 k(0: 0~3매, 1: 3~5매 … 8: 25매~) 중 k 가 홀수인 것.
 * 이 글 안 글자 범위 [from, to] 로 돌려준다 (to 는 이 글 글자수를 넘지 않음).
 */
export function bandRanges({ todayChars, docChars }) {
  const other = Math.max(0, todayChars - docChars);
  const edges = [-Infinity, ...WRITERS.map((w) => charAt(w.sheets, other)), Infinity];
  const out = [];
  for (let k = 1; k < edges.length - 1; k += 2) {
    const from = Math.max(1, edges[k] + 1);
    const to = Math.min(docChars, edges[k + 1]);
    if (to >= from) out.push({ k, from, to });
  }
  return out;
}

// ───────────────────────────────────────────────────────────────────────────
// 위치 재기 — 편집 영역은 읽기만
// ───────────────────────────────────────────────────────────────────────────

/**
 * 글자 번호(공백 제외, charWeight 누적) → 그 글자 줄의 세로 가운데(px, article 기준).
 * @param wanted 오름차순 글자 번호
 */
export function measure(article, body, wanted) {
  const doc = body.ownerDocument;
  const top0 = article.getBoundingClientRect().top;
  const range = doc.createRange();
  const ys = new Map();
  const walker = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
  let count = 0;
  let k = 0;
  let firstNode = null; let firstIdx = 0; let lastNode = null; let lastIdx = 0;
  const yOf = (node, i) => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = range.getBoundingClientRect();
    return r.top - top0 + r.height / 2;
  };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const s = node.data;
    for (let i = 0; i < s.length; i++) {
      const w = charWeight(s[i]);
      if (!w) continue;
      if (!firstNode) { firstNode = node; firstIdx = i; }
      lastNode = node; lastIdx = i;
      const before = count;
      count += w;
      while (k < wanted.length && wanted[k] <= count) {
        if (wanted[k] > before) ys.set(wanted[k], yOf(node, i));
        k++;
      }
    }
  }
  const cs = doc.defaultView.getComputedStyle(body);
  const lh = parseFloat(cs.lineHeight) || 29.6;
  const fs = parseFloat(cs.fontSize) || 16;
  let first = null; let last = null; let lines = 0;
  if (firstNode) {
    first = yOf(firstNode, firstIdx);
    last = yOf(lastNode, lastIdx);
    // 줄 수 — 글자 조각(텍스트 노드)의 줄 상자만 센다. 블록(div) 상자는 top 이 달라 겹쳐 세어지므로 뺀다.
    const tops = new Set();
    const tw = doc.createTreeWalker(body, 4);
    for (let node = tw.nextNode(); node; node = tw.nextNode()) {
      if (!node.data.trim()) continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) tops.add(Math.round(r.top));
    }
    lines = tops.size;
  }
  const perLine = lines >= 8 ? count / lines : Math.max(10, Math.round((body.clientWidth / fs) * 0.82));
  return { ys, total: count, first, last, lh, perLine };
}

// ───────────────────────────────────────────────────────────────────────────
// 그리기
// ───────────────────────────────────────────────────────────────────────────

const fmt = (v) => {
  const r = round1(v);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/** 층 지우기 + article 아래 여백 되돌리기. */
export function clearRuler(article) {
  if (!article) return;
  article.querySelector(':scope > .writer-ruler')?.remove();
  article.style.paddingBottom = '';
}

/**
 * 자 그리기.
 * @param {{ article: Element, body: Element, view: Element, todayChars: number, docChars: number,
 *           best?: number, justPassed?: number|null, skipChars?: number }} o
 *   todayChars: 오늘 글자수(이 글의 오늘 글자수 포함), docChars: 이 글의 오늘 글자수,
 *   best: 오늘 이전 최고 매수, justPassed: 방금 넘은 작가의 매수(4초 동안),
 *   skipChars: 글 앞에서 건너뛸 이전 분량과 AI 글자 수.
 * @returns {{ mode: string, ahead: number }}
 */
export function renderRuler({ article, body, view, todayChars, docChars, best = 0, justPassed = null, skipChars = 0 }) {
  const doc = article.ownerDocument;
  let layer = article.querySelector(':scope > .writer-ruler');
  if (!layer) {
    layer = doc.createElement('div');
    layer.className = 'writer-ruler';
    layer.setAttribute('aria-hidden', 'true');
    // CSS 가 늦게 붙어도 본문을 밀지 않게 — 배치에 꼭 필요한 값은 인라인으로
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    article.prepend(layer);
  }
  const space = body.getBoundingClientRect().left - view.getBoundingClientRect().left;
  const mode = rulerMode(space);
  layer.dataset.mode = mode;

  // 세는 글자 번호 → 화면 글자 번호 (이전 분량과 AI 글자만큼 뒤로)
  const counted = rulerTargets({ todayChars, docChars, best });
  const targets = counted.map((t) => ({ ...t, at: t.at + skipChars }));
  const next = targets.find((t) => t.isNext) || null;
  const marks = sheetMarks({ todayChars, docChars, upTo: Math.max(docChars, counted.find((t) => t.isNext)?.at || 0) })
    .map((s) => ({ ...s, at: s.at + skipChars }));
  const bands = bandRanges({ todayChars, docChars })
    .map((b) => ({ ...b, from: b.from + skipChars, to: b.to + skipChars }));
  const domChars = docChars + skipChars;
  const wanted = [...new Set([
    ...targets.map((t) => t.at), ...marks.map((m) => m.at),
    ...bands.flatMap((b) => [b.from, b.to]),
    ...(skipChars && docChars ? [skipChars + 1] : []),
  ].filter((a) => a >= 1 && a <= domChars))].sort((a, b) => a - b);
  const m = measure(article, body, wanted);

  const bodyTop = body.getBoundingClientRect().top - article.getBoundingClientRect().top;
  const first = m.first ?? bodyTop + m.lh / 2;
  const railTop = first - m.lh / 2;
  // 마지막 줄 아래 — 빈 글이면 본문 맨 위 (채움 0)
  const lastBottom = m.last == null ? railTop : m.last + m.lh / 2;
  // 아직 안 쓴 글자: 마지막 줄 아래에서 「남은 글자 ÷ 줄당 글자 × 줄 높이」
  const y = (at) => (m.ys.has(at) ? m.ys.get(at) : lastBottom + ((at - domChars) / m.perLine) * m.lh);

  // 빈 종이 — 다음 목표가 가까우면 그 자리까지 article 아래 여백을 늘린다
  let ahead = 0;
  if (next) {
    const need = y(next.at) - lastBottom + AHEAD_PAD;
    if (need <= view.clientHeight * AHEAD_MAX_RATIO) ahead = Math.max(0, need);
  }
  article.style.paddingBottom = ahead ? `${Math.ceil(ahead)}px` : '';
  const limit = lastBottom + ahead;

  const px = (v) => `${Math.round(v * 10) / 10}px`;
  const parts = [];
  for (const b of bands) {
    const top = b.from <= 1 ? railTop : y(b.from) - m.lh / 2;
    const bottom = b.to >= domChars ? lastBottom : y(b.to) + m.lh / 2;
    if (bottom > top) parts.push(`<i class="wr-band" style="top:${px(top)};height:${px(bottom - top)}"></i>`);
  }
  if (mode !== 'none') {
    parts.push(`<i class="wr-rail" style="top:${px(railTop)};height:${px(Math.max(limit, lastBottom + 24) - railTop)}"></i>`);
    for (const s of marks) {
      const sy = y(s.at);
      if (sy <= limit) parts.push(`<i class="wr-sheet${s.done ? ' is-done' : ''}" style="top:${px(sy)}"></i>`);
    }
  }
  // 채움과 방금 넘은 눈금은 노드를 유지한다 — 새로 만들면 높이 전환(0.25초)이 없어지고 번지는 점이 다시 재생된다
  let fill = layer.querySelector(':scope > .wr-fill');
  let keepJust = null;
  for (const t of targets) {
    const ty = y(t.at);
    if (!t.done && (!ahead || ty > limit)) continue; // 빈 종이에 들지 않는 눈금은 안 그림
    const just = t.done && justPassed != null && t.sheets === justPassed;
    const st = just ? ' is-done is-just' : t.done ? ' is-done' : t.isNext ? ' is-next' : '';
    if (just && mode !== 'none') {
      keepJust = layer.querySelector(`:scope > .wr-tick.is-just[data-s="${t.sheets}"]`);
      if (keepJust) keepJust.style.top = px(ty);
      else parts.push(`<i class="wr-tick${st}" data-s="${t.sheets}" style="top:${px(ty)}"></i>`);
    } else if (mode !== 'none') parts.push(`<i class="wr-tick${st}" style="top:${px(ty)}"></i>`);
    if (!t.done) parts.push(`<i class="wr-line${st}" style="top:${px(ty)}"></i>`);
    if (t.done && mode !== 'wide') continue; // 좁을 때 넘은 이름은 안 씀
    const sub = just ? '<small>방금 넘음</small>'
      : t.isNext ? `<small><b>${fmt(t.remain)}</b>매 남음</small>` : '';
    parts.push(`<span class="wr-name${st}" style="top:${px(ty)}">${t.name}<b>${fmt(t.sheets)}</b>${sub}</span>`);
  }
  if (mode === 'none' && fill) { fill.remove(); fill = null; }
  for (const el of [...layer.children]) if (el !== fill && el !== keepJust) el.remove();
  layer.insertAdjacentHTML('beforeend', parts.join(''));
  if (mode !== 'none') {
    if (!fill) {
      fill = doc.createElement('i');
      fill.className = 'wr-fill';
      layer.prepend(fill);
    }
    const firstToday = m.ys.get(skipChars + 1);
    const fillTop = skipChars ? (firstToday == null ? lastBottom : firstToday - m.lh / 2) : railTop;
    fill.style.top = px(fillTop);
    fill.style.height = px(lastBottom - fillTop);
  }
  return { mode, ahead };
}

// e2e 가 브라우저에서 직접 부르도록 노출 (window.todayEntries 와 같은 방식)
if (typeof window !== 'undefined') {
  window.todayWriterRuler = { renderRuler, clearRuler, rulerTargets, rulerMode, charWeight, measure };
}
