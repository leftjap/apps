/**
 * writerRuler.js 순수 계산 — 눈금 위치(글자 번호)·구간·그리는 방식.
 * DOM 재기·그리기는 e2e/writer-ruler.spec.js.
 */
import { describe, it, expect } from 'vitest';
import {
  charWeight, rulerMode, charAt, rulerTargets, sheetMarks, bandRanges, renderRuler,
} from './writerRuler.js';
import { charCount, charsToSheets } from './entries.js';
import { writerProgress } from './writerScale.js';

describe('charWeight — innerHTML 직렬화 기준 무게', () => {
  it('charCount(html) 과 같아지는 무게', () => {
    const cases = ['가 나', 'a&b', '1<2>3', 'x y', '"따옴표"', '줄\n바꿈\t탭'];
    for (const t of cases) {
      const div = { innerHTML: t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;') };
      const w = [...t].reduce((s, ch) => s + charWeight(ch), 0);
      expect(w, t).toBe(charCount(div.innerHTML));
    }
  });
});

describe('rulerMode', () => {
  it('140 이상 wide · 30~139 slim · 그 아래 none', () => {
    expect(rulerMode(223)).toBe('wide');
    expect(rulerMode(140)).toBe('wide');
    expect(rulerMode(139)).toBe('slim');
    expect(rulerMode(30)).toBe('slim');
    expect(rulerMode(6)).toBe('none');
  });
});

describe('charAt — 매수 반올림과 같은 자리', () => {
  it('n매는 n×200−10 번째 글자에서 넘는다 (charsToSheets 반올림)', () => {
    expect(charAt(3, 0)).toBe(590);
    expect(charsToSheets(589)).toBe(2.9);
    expect(charsToSheets(590)).toBe(3);
    expect(writerProgress(charsToSheets(590)).reached.name).toBe('김중혁');
    expect(charAt(3, 100)).toBe(490);
  });
});

describe('rulerTargets', () => {
  it('오늘 이 글만 — 6.2매(1240자)', () => {
    const t = rulerTargets({ todayChars: 1240, docChars: 1240 });
    expect(t.map((x) => `${x.name}:${x.at}:${x.done ? 'done' : x.isNext ? 'next' : '-'}`).slice(0, 5)).toEqual([
      '김중혁:590:done', '김연수:990:done', '헤밍웨이:1190:done', '성석제:1590:next', '이기호:1990:-',
    ]);
    expect(t.find((x) => x.isNext).remain).toBe(1.8);
    expect(t.filter((x) => x.isNext)).toHaveLength(1);
  });
  it('다른 글이 먼저 — 이미 넘은 눈금은 이 글에 없음', () => {
    const t = rulerTargets({ todayChars: 1240, docChars: 400 });
    expect(t[0]).toMatchObject({ name: '김연수', at: 150, done: true });
  });
  it('내 최고는 25매를 넘긴 기록이 있을 때만', () => {
    expect(rulerTargets({ todayChars: 5160, docChars: 5160, best: 20 }).some((x) => x.kind === 'best')).toBe(false);
    const t = rulerTargets({ todayChars: 5160, docChars: 5160, best: 31.2 });
    expect(t.at(-1)).toMatchObject({ kind: 'best', at: 6230, isNext: true, remain: 5.4 });
  });
  it('isNext 는 한 줄의 다음 목표와 같다 (반올림 경계)', () => {
    for (const chars of [0, 589, 590, 989, 990, 4990, 5000, 6229, 6230]) {
      const t = rulerTargets({ todayChars: chars, docChars: chars, best: 31.2 });
      const next = t.find((x) => x.isNext);
      const p = writerProgress(charsToSheets(chars));
      if (p.next) expect(next.name, String(chars)).toBe(p.next.name);
    }
  });
});

describe('sheetMarks · bandRanges', () => {
  it('1매 눈금 — 작가 매수는 빼고', () => {
    expect(sheetMarks({ todayChars: 1240, docChars: 1240, upTo: 1600 }).map((m) => m.sheets)).toEqual([1, 2, 4, 7]);
  });
  it('바탕 — 3~5매, 6~8매… 이 글에 쓴 데까지만', () => {
    expect(bandRanges({ todayChars: 1240, docChars: 1240 })).toEqual([
      { k: 1, from: 591, to: 990 }, { k: 3, from: 1191, to: 1240 },
    ]);
    expect(bandRanges({ todayChars: 100, docChars: 100 })).toEqual([]);
  });
});

it('채움이 이전 글자 다음 줄부터 시작한다', () => {
  const fill = { style: {} };
  const layer = {
    dataset: {}, children: [fill],
    querySelector: (s) => s === ':scope > .wr-fill' ? fill : null,
    insertAdjacentHTML() {},
  };
  const article = {
    style: {}, ownerDocument: {}, querySelector: () => layer,
    getBoundingClientRect: () => ({ top: 0 }),
  };
  const node = { data: '가'.repeat(30) };
  let i = 0;
  const doc = {
    createRange: () => ({
      setStart(_, index) { i = index; }, setEnd() {}, selectNodeContents() {},
      getBoundingClientRect: () => ({ top: Math.floor(i / 10) * 20, height: 20 }),
      getClientRects: () => [],
    }),
    createTreeWalker: () => {
      let next = node;
      return { nextNode: () => { const current = next; next = null; return current; } };
    },
    defaultView: { getComputedStyle: () => ({ lineHeight: '20', fontSize: '16' }) },
  };
  const body = { ownerDocument: doc, clientWidth: 160, getBoundingClientRect: () => ({ left: 160, top: 0 }) };
  const view = { clientHeight: 400, getBoundingClientRect: () => ({ left: 0 }) };
  renderRuler({ article, body, view, todayChars: 10, docChars: 10, skipChars: 20 });
  expect(fill.style).toEqual({ top: '40px', height: '20px' });

  renderRuler({ article, body, view, todayChars: 0, docChars: 0, skipChars: 30 });
  expect(fill.style.height).toBe('0px');
});
