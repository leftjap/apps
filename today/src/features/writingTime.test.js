/**
 * writingTime.js 저장 규칙 테스트 (DOM 없이) — 계정이 바뀌면 버리고, 쓰기에 실패하면 되돌린다.
 */
import { describe, it, expect } from 'vitest';
import { createClock, setWriting, advance, drain } from './writingClock.js';
import { saveClock, liveToday, stepJust } from './writingTime.js';
import { charsToSheets } from './entries.js';
import { aggregateEntriesByDay, localDayKey } from './sidebarCal.js';
import { rulerTargets } from './writerRuler.js';
import { writerProgress } from './writerScale.js';

const MIN = 60 * 1000;
const T0 = new Date(2026, 10, 29, 14, 0).getTime();

function clockWithTwoMinutes(userId) {
  const c = createClock(userId);
  setWriting(c, true, T0);
  advance(c, T0 + 2 * MIN);
  return c;
}

describe('saveClock', () => {
  it('쌓은 계정과 같으면 날짜별 초를 저장한다', async () => {
    const c = clockWithTwoMinutes('u1');
    const saved = [];
    await saveClock(c, 'u1', async (r) => { saved.push(r); });
    expect(saved).toEqual([{ day: '2026-11-29', seconds: 120 }]);
    expect(drain(c)).toEqual([]);
  });

  it('저장 시점의 계정이 다르면 저장하지 않고 버린다', async () => {
    const c = clockWithTwoMinutes('u1');
    const saved = [];
    await saveClock(c, 'u2', async (r) => { saved.push(r); });
    await saveClock(c, null, async (r) => { saved.push(r); });
    expect(saved).toEqual([]);
    expect(drain(c)).toEqual([]);
  });

  it('쓰기가 실패하면 비운 만큼을 다시 더해 둔다', async () => {
    const c = clockWithTwoMinutes('u1');
    await expect(saveClock(c, 'u1', async () => { throw new Error('dexie'); })).rejects.toThrow('dexie');
    expect(drain(c)).toEqual([{ day: '2026-11-29', seconds: 120 }]);
  });
});

// ── 오늘 글자수(liveToday) — DOM 은 필요한 것만 흉내 낸다 ──────────────────────
const NOW = new Date(2026, 10, 29, 14, 0);
const TODAY = localDayKey(NOW);
const YESTERDAY = localDayKey(new Date(2026, 10, 28));
const text = (n) => `<div>${'가'.repeat(n)}</div>`;

function fakeDoc({ id, html, kind = 'fiction' }) {
  const body = { innerHTML: html };
  const article = { dataset: { entryId: id, readOnly: '' }, querySelector: (s) => (s === '.doc__body' ? body : null) };
  return {
    querySelector: (s) => {
      if (s === '#mainView article.doc') return article;
      if (s.includes('sb__item--active')) return { dataset: { category: kind } };
      return null;
    },
  };
}
function dayData(rows) {
  return {
    agg: aggregateEntriesByDay(rows, 'test-user'),
    rows: new Map(rows.map((row) => [row.id, row])),
  };
}

function dataOf(slots) {
  return dayData(Object.entries(slots).flatMap(([key, rows]) => {
    const [y, m, d] = key.split('-').map(Number);
    const created_at = new Date(y, m - 1, d, 12).toISOString();
    return rows.map((row) => ({ kind: 'fiction', owner_id: 'test-user', created_at, ...row }));
  }));
}

describe('liveToday — AI 가 늘린 글자는 뺀다', () => {
  it('AI 100자를 포함한 600자 글: 한 줄 매수 = 달력 매수(2.5매), 자는 앞 100자를 건너뜀', () => {
    const row = { id: 'e1', content: text(600), meta: { ai_chars: 100 } };
    const data = dataOf({ [TODAY]: [row] });
    const live = liveToday(fakeDoc({ id: 'e1', html: text(600) }), data, NOW, new Map());
    expect(live.todayChars).toBe(500);
    expect(charsToSheets(live.todayChars)).toBe(charsToSheets(data.agg.get(TODAY).chars));
    expect(live.docChars).toBe(500);
    expect(live.skipChars).toBe(100);
  });
  it('넘은 작가가 한 줄과 자에서 같다', () => {
    const row = { id: 'e1', content: text(1240), meta: { ai_chars: 300 } };
    const data = dataOf({ [TODAY]: [{ id: 'e0', content: text(100) }, row] });
    const live = liveToday(fakeDoc({ id: 'e1', html: text(1240) }), data, NOW, new Map());
    const done = rulerTargets({ todayChars: live.todayChars, docChars: live.docChars }).filter((t) => t.done).map((t) => t.name);
    expect(done.at(-1)).toBe(writerProgress(charsToSheets(live.todayChars)).reached.name);
  });
  it('ai_chars 가 없거나 0이면 지금과 같다', () => {
    for (const meta of [undefined, {}, { ai_chars: 0 }]) {
      const row = { id: 'e1', content: text(600), meta };
      const live = liveToday(fakeDoc({ id: 'e1', html: text(650) }), dataOf({ [TODAY]: [row] }), NOW, new Map());
      expect(live.todayChars).toBe(650);
      expect(live.skipChars).toBe(0);
    }
  });
  it('AI 글자가 본문보다 많으면 0', () => {
    const row = { id: 'e1', content: text(50), meta: { ai_chars: 80 } };
    const live = liveToday(fakeDoc({ id: 'e1', html: text(50) }), dataOf({ [TODAY]: [row] }), NOW, new Map());
    expect(live.todayChars).toBe(0);
    expect(live.docChars).toBe(0);
  });
});

describe('liveToday — 새 글의 첫 저장이 자정을 넘긴 경우', () => {
  it('저장된 행이 어제 날짜(created_at)로 집계돼 있으면 오늘 글로 세지 않는다', () => {
    const row = { id: 'e9', content: text(300) };
    const data = dataOf({ [YESTERDAY]: [row] });
    const live = liveToday(fakeDoc({ id: 'e9', html: text(300) }), data, NOW, new Map([['e9', TODAY]]));
    expect(live.isTodayDoc).toBe(true);
    expect(live.todayChars).toBe(0);
  });
  it('집계가 아직 따라오지 않았으면(어느 날에도 없음) 오늘 새 글로 본다', () => {
    const live = liveToday(fakeDoc({ id: 'e9', html: text(300) }), dayData([]), NOW, new Map([['e9', TODAY]]));
    expect(live.isTodayDoc).toBe(true);
    expect(live.todayChars).toBe(300);
  });
});

describe('liveToday — 예전에 만든 글', () => {
  const row = {
    id: 'e1', owner_id: 'test-user', kind: 'fiction', created_at: '2026-11-26T12:00:00',
    content: text(950), meta: { ai_chars: 100, day_counts: { '2026-11-26': 600, '2026-11-29': 850 } },
  };

  it('기록된 분량을 교체해서 달력과 한 줄의 오늘 값이 같고 자는 이전 분량과 AI 글자를 건너뛴다', () => {
    const data = dayData([row]);
    const live = liveToday(fakeDoc({ id: row.id, html: row.content }), data, NOW, new Map());
    expect(live).toMatchObject({ isTodayDoc: true, todayChars: 250, docChars: 250, skipChars: 700 });
    expect(data.agg.get(TODAY).chars).toBe(live.todayChars);
  });

  it('아직 오늘 기록이 없는 옛 글에도 자가 보이고 새로 쓴 글자만 더한다', () => {
    const legacy = { ...row, content: text(600), meta: {} };
    const data = dayData([legacy]);
    const open = (n) => liveToday(fakeDoc({ id: legacy.id, html: text(n) }), data, NOW, new Map());
    expect(open(600)).toMatchObject({ isTodayDoc: true, todayChars: 0, docChars: 0, skipChars: 600 });
    expect(open(900)).toMatchObject({ isTodayDoc: true, todayChars: 300, docChars: 300, skipChars: 600 });
  });
});

describe('stepJust — 넘는 순간은 이 글에서 타자로 넘었을 때만', () => {
  const HEM = { name: '헤밍웨이', sheets: 6 };
  const SEONG = { name: '성석제', sheets: 8 };
  const T = 1_000_000;
  it('이 글에서 타자로 넘으면 알린다', () => {
    const s = stepJust({ lastReached: 6, just: null }, { reached: SEONG, typed: true, other: 0, tracking: true, now: T });
    expect(s.just).toMatchObject({ sheets: 8, name: '성석제' });
  });
  it('다른 글의 집계가 늦게 들어와 넘은 것은 알리지 않는다', () => {
    // 타자 없음
    expect(stepJust({ lastReached: 6, just: null }, { reached: SEONG, typed: false, other: 1000, tracking: true, now: T }).just).toBeNull();
    // 타자와 같은 때 들어왔더라도, 그 눈금(8매 = 1590자)이 이 글 안에 없으면(앞선 글자 1600자) 알리지 않는다
    expect(stepJust({ lastReached: 6, just: null }, { reached: SEONG, typed: true, other: 1600, tracking: true, now: T }).just).toBeNull();
  });
  it('기준 아래로 내려가면 지운다 (590자 → 589자)', () => {
    const just = { sheets: 3, name: '김중혁', until: T + 4000 };
    const s = stepJust({ lastReached: 3, just }, { reached: null, typed: true, other: 0, tracking: true, now: T + 500 });
    expect(s.just).toBeNull();
  });
  it('4초 안이고 아직 넘은 채면 유지, 처음 그릴 때는 알리지 않음', () => {
    const just = { sheets: 8, name: '성석제', until: T + 4000 };
    expect(stepJust({ lastReached: 8, just }, { reached: SEONG, typed: true, other: 0, tracking: true, now: T + 500 }).just).toBe(just);
    expect(stepJust({ lastReached: null, just: null }, { reached: HEM, typed: true, other: 0, tracking: true, now: T }).just).toBeNull();
  });
  it('오늘 글로 확인되기 전에는 기준을 잡지 않는다', () => {
    expect(stepJust({ lastReached: null, just: null }, { reached: null, typed: false, other: 0, tracking: false, now: T }).lastReached).toBeNull();
  });
});
