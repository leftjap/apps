/**
 * sidebarCal.js 단위 테스트 — 사이드바 "최근 4주" 기록 캘린더 (작업지시서 §2~§7·§11).
 *
 * 범위 (순수 로직만 — DOM 렌더는 dev 서버 화면 검증):
 *   - computeWindow: rolling 4주 창 (마지막 행 = 오늘 포함 주, 월요일 시작, 28칸 고정)
 *   - alphaOf: 농도 수식 α = min(0.72, 0.14 + 0.58 × chars / FULL_CHARS) — §11 검증값
 *   - aggregateEntriesByDay: created_at 로컬 날짜 귀속 + 하루 여러 편 합산 + 파트너 제외 (§10-3)
 *   - computeSummary: 총 매수(글자수 합산 후 나눔) + 평균(분모 = 창 안에서 쓴 날 수)
 *   - buildCellModel: 셀 상태 판정 순서 ①~⑤ + 월 1일 `M/1` 표기 + 툴팁 문구
 *   - buildPagingModel: 범위 라벨 · ‹ title · › 비활성
 */
import { describe, it, expect, vi } from 'vitest';
import { Queries } from '../db/queries.js';
import {
  FULL_CHARS,
  localDayKey,
  computeWindow,
  alphaOf,
  aggregateEntriesByDay,
  fmtRange,
  buildCellModel,
  computeSummary,
  buildPagingModel,
  sumSecondsByDay,
  refreshOnEntryChange,
  SidebarCal,
} from './sidebarCal.js';
import { charCount, sheetCount, countedChars, charsToSheets } from './entries.js';
import * as writerRuler from './writerRuler.js';
import { mountWritingTime, render as renderWritingTime } from './writingTime.js';

// 시안 v4 픽스처 — 오늘 = 2026-04-23(목), 창 3.30 ~ 4.26 (작업지시서 동봉 시안 스크립트와 동일)
const SIAN_TODAY = new Date(2026, 3, 23, 14, 30);
const SIAN_CHARS = {
  '3-30': 380, '4-1': 520, '4-3': 240, '4-5': 610, '4-6': 450, '4-7': 300,
  '4-9': 680, '4-10': 410, '4-12': 560, '4-14': 240, '4-16': 520, '4-17': 380,
  '4-19': 640, '4-20': 430, '4-21': 720, '4-22': 380, '4-23': 340,
};

function sianAggMap() {
  const m = new Map();
  for (const [k, chars] of Object.entries(SIAN_CHARS)) {
    const [mo, d] = k.split('-').map(Number);
    m.set(localDayKey(new Date(2026, mo - 1, d)), { chars, rows: [] });
  }
  return m;
}

describe('computeWindow — rolling 4주 창 (§5)', () => {
  it('오늘 2026-04-23(목) → 3.30(월) ~ 4.26(일), 정확히 28칸', () => {
    const { start, end, days } = computeWindow(SIAN_TODAY, 0);
    expect(days.length).toBe(28);
    expect(localDayKey(start)).toBe('2026-3-30');
    expect(localDayKey(end)).toBe('2026-4-26');
    expect(days[0].getDay()).toBe(1); // 월요일 시작
    expect(days[27].getDay()).toBe(0); // 일요일 끝
  });

  it('offset -1 → 지난 창 3.2 ~ 3.29', () => {
    const { start, end } = computeWindow(SIAN_TODAY, -1);
    expect(localDayKey(start)).toBe('2026-3-2');
    expect(localDayKey(end)).toBe('2026-3-29');
  });

  it('월초(오늘 = 2026-05-02)에도 창이 끊기지 않고 4/6 ~ 5/3 으로 월을 걸친다 (§11)', () => {
    const { start, end, days } = computeWindow(new Date(2026, 4, 2), 0);
    expect(localDayKey(start)).toBe('2026-4-6');
    expect(localDayKey(end)).toBe('2026-5-3');
    expect(days.some((d) => d.getMonth() === 4 && d.getDate() === 1)).toBe(true);
  });

  it('오늘이 월요일이면 마지막 행 첫 칸이 오늘', () => {
    const today = new Date(2026, 3, 20); // 2026-04-20 월
    const { days } = computeWindow(today, 0);
    expect(localDayKey(days[21])).toBe('2026-4-20');
  });
});

describe('alphaOf — 농도 수식 (§5·§11)', () => {
  it('시안 검증값: 240→0.314, 380→0.416, 520→0.517, 720→0.662 (±0.001)', () => {
    expect(alphaOf(240)).toBeCloseTo(0.314, 3);
    expect(alphaOf(380)).toBeCloseTo(0.416, 2);
    expect(Math.abs(alphaOf(380) - 0.416)).toBeLessThanOrEqual(0.001);
    expect(alphaOf(520)).toBeCloseTo(0.517, 3);
    expect(alphaOf(720)).toBeCloseTo(0.662, 3);
  });

  it('1,000자 → 0.72 상한 캡, 0자 → 0.14 바닥', () => {
    expect(alphaOf(1000)).toBe(0.72);
    expect(alphaOf(0)).toBeCloseTo(0.14, 3);
  });

  it('FULL_CHARS 기본 800 (§10-4 설정 상수)', () => {
    expect(FULL_CHARS).toBe(800);
  });
});

describe('aggregateEntriesByDay — 일 단위 귀속 (§7)', () => {
  const ME = 'user-me';
  it('created_at 로컬 날짜로 귀속하고 하루 여러 편은 글자수를 합산한다', () => {
    const rows = [
      { owner_id: ME, kind: 'navi', created_at: '2026-04-16T09:00:00', content: '<p>가나다 라마</p>' }, // 5자
      { owner_id: ME, kind: 'memo', created_at: '2026-04-16T22:10:00', content: '<b>바사</b>' }, // 2자
      { owner_id: ME, kind: 'blog', created_at: '2026-04-17T01:00:00', content: '아 자' }, // 2자
    ];
    const agg = aggregateEntriesByDay(rows, ME);
    expect(agg.get('2026-4-16').chars).toBe(7);
    expect(agg.get('2026-4-16').rows.length).toBe(2);
    expect(agg.get('2026-4-17').chars).toBe(2);
  });

  it('파트너 소유 행은 제외한다 (§10-3)', () => {
    const rows = [
      { owner_id: 'partner', kind: 'navi', created_at: '2026-04-16T09:00:00', content: '가나다', is_shared: 1 },
      { owner_id: ME, kind: 'navi', created_at: '2026-04-16T10:00:00', content: '라' },
    ];
    const agg = aggregateEntriesByDay(rows, ME);
    expect(agg.get('2026-4-16').chars).toBe(1);
    expect(agg.get('2026-4-16').rows.length).toBe(1);
  });

  it('하루 내 rows 는 created_at 오름차순 정렬', () => {
    const rows = [
      { owner_id: ME, kind: 'navi', created_at: '2026-04-16T22:00:00', content: '나' },
      { owner_id: ME, kind: 'navi', created_at: '2026-04-16T09:00:00', content: '가' },
    ];
    const agg = aggregateEntriesByDay(rows, ME);
    expect(agg.get('2026-4-16').rows.map((r) => r.content)).toEqual(['가', '나']);
  });

  it('첫날 3매, 다음 날은 마지막 저장에 따라 1.5매에서 2매가 된다', () => {
    const row = {
      owner_id: ME, kind: 'fiction', created_at: '2026-04-08T23:00:00',
      meta: { day_counts: { '2026-04-09': 900, '2026-04-08': 600 } },
    };
    const day = (date) => [new Date(2026, 3, date)];
    const first = aggregateEntriesByDay([row], ME);
    expect(computeSummary(first, day(8)).totalText).toBe('3');
    expect(computeSummary(first, day(9)).totalText).toBe('1.5');
    row.meta.day_counts['2026-04-09'] = 1000;
    expect(computeSummary(aggregateEntriesByDay([row], ME), day(9)).totalText).toBe('2');
  });

  it('분량이 줄어든 날은 목록에서 빼고 그다음 날은 줄어든 값부터 센다', () => {
    const row = {
      owner_id: ME, kind: 'fiction', created_at: '2026-04-07T12:00:00',
      meta: { day_counts: { '2026-04-07': 600, '2026-04-08': 400, '2026-04-10': 700 } },
    };
    const agg = aggregateEntriesByDay([row], ME);
    expect(agg.get('2026-4-8')?.chars || 0).toBe(0);
    expect(agg.get('2026-4-8')?.rows || []).toEqual([]);
    expect(agg.get('2026-4-9')?.chars || 0).toBe(0);
    expect(agg.get('2026-4-10')).toMatchObject({ chars: 300, rows: [row] });
  });
});

it('선택한 종류로 달력을 바로 다시 그리고 가계부에서는 기존 집계를 쓴다', async () => {
  const owner_id = 'test-user';
  const fiction = { id: 'f', kind: 'fiction', owner_id, title: '시험 소설', created_at: '2026-04-08T12:00:00',
    content: '가'.repeat(900), meta: { day_counts: { '2026-04-08': 600, '2026-04-09': 900 } } };
  const nextFiction = { id: 'f2', kind: 'fiction', owner_id, title: '다른 시험 소설',
    created_at: '2026-04-09T10:00:00', content: '가'.repeat(200) };
  const navi = { id: 'n', kind: 'navi', owner_id, created_at: '2026-04-09T12:00:00', content: '가'.repeat(400) };
  const partner = { ...navi, id: 'p', owner_id: 'test-partner' };
  let category = 'fiction';
  let changeCategory;
  const observe = vi.fn();
  const navItems = ['fiction', 'navi', 'expense'].map((category) => ({ dataset: { category } }));
  let article = null;
  let openStats;
  const grid = { cells: [], set innerHTML(_) { this.cells = []; }, appendChild(cell) { this.cells.push(cell); },
    querySelector(s) { return this.cells.find((cell) => s === `[data-date="${cell.dataset.date}"]`); },
    addEventListener: (_, fn) => { grid.click = fn; } };
  const total = {};
  const average = {};
  const popoverSum = {};
  const popoverList = {};
  const popoverClicks = [];
  const popover = {
    querySelector: (s) => ({ '.exp-day-detail__sum': popoverSum, '.expense-list': popoverList })[s],
    addEventListener: (_, fn) => popoverClicks.push(fn), classList: { add() {}, remove() {} }, setAttribute() {},
  };
  const strip = { addEventListener: (_, fn) => { openStats = fn; }, setAttribute() {} };
  const doc = {
    body: { classList: { contains: () => false } }, addEventListener() {},
    createElement: () => ({ dataset: {}, style: {} }),
    querySelector: (s) => s === '#mainView article.doc' ? article : navItems.find((item) => item.dataset.category === category),
    querySelectorAll: (s) => s === '.sb__item[data-category]' ? navItems : [],
    getElementById: (id) => ({
      sbCalGrid: grid, sbCalSumTotal: total, sbCalSumAvg: average, sbCalDayPopover: popover, writeStrip: strip,
    })[id],
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { addEventListener() {} });
  vi.stubGlobal('localStorage', { getItem: () => 'test-device' });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback) { changeCategory ||= callback; }
    observe(target, options) { observe(target, options); }
  });
  vi.stubGlobal('todaySidebarCal', undefined);
  vi.stubGlobal('todayWritingTime', undefined);
  vi.spyOn(Queries, 'listEntries').mockImplementation(async (kind) =>
    [fiction, nextFiction, navi, partner].filter((r) => r.kind === kind));
  vi.spyOn(Queries, 'listWritingTime').mockResolvedValue([{ day: '2026-04-09', seconds: 120 }]);
  vi.spyOn(writerRuler, 'renderRuler').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
  vi.setSystemTime(new Date(2026, 3, 9, 14));
  const cell = (key) => grid.cells.find((x) => x.dataset.date === key);
  try {
    SidebarCal.mountSidebarCal({ id: owner_id });
    await SidebarCal.refresh();
    for (const item of navItems) {
      expect(observe).toHaveBeenCalledWith(item, { attributes: true, attributeFilter: ['class'] });
    }
    expect(total.textContent).toBe('5.5');
    expect(average.textContent).toBe('2.8');
    expect(cell('2026-4-8').title).toBe('4월 8일 · 600자');
    expect(cell('2026-4-9').title).toBe('오늘 · 500자 · 2분');
    grid.click({ target: { closest: () => cell('2026-4-9') } });
    expect(popoverSum.innerHTML).toContain('500자');
    expect(popoverList.innerHTML).toContain('1.5매');
    expect(popoverList.innerHTML).toContain('다른 시험 소설');

    const previousCell = cell('2026-4-8');
    const todayCell = cell('2026-4-9');
    mountWritingTime({ id: owner_id });
    article = { dataset: { entryId: fiction.id, entryKind: fiction.kind }, querySelector: () => ({ innerHTML: '가'.repeat(1000) }) };
    renderWritingTime();
    expect(strip.hidden).toBe(false);
    expect(writerRuler.renderRuler).toHaveBeenCalledTimes(1);
    expect(cell('2026-4-8')).toBe(previousCell);
    expect(cell('2026-4-9')).toBe(todayCell);
    expect(todayCell.title).toBe('오늘 · 600자 · 2분');
    expect(total.textContent).toBe('6');
    expect(average.textContent).toBe('3.0');
    openStats();
    expect(popoverSum.innerHTML).toBe('<b>3매</b> · 2분');
    expect(popoverList.innerHTML).toContain('오늘 · 3매 · 2분');
    expect(popoverList.innerHTML).toContain('다른 시험 소설');
    for (const click of popoverClicks) {
      click({ target: { closest: (s) => s === '[data-ws-day]' ? { dataset: { wsDay: '2026-4-8' } } : null } });
    }
    expect(popoverList.innerHTML).toContain('시험 소설');
    expect(popoverList.innerHTML).not.toContain('다른 시험 소설');
    article = null;
    renderWritingTime();
    expect(cell('2026-4-9')).toBe(todayCell);
    expect(todayCell.title).toBe('오늘 · 500자 · 2분');

    category = 'navi';
    const removeRuler = vi.fn();
    article = {
      dataset: { entryId: navi.id, entryKind: navi.kind },
      style: { paddingBottom: '20px' },
      querySelector: (selector) => selector === '.doc__body'
        ? { innerHTML: '가'.repeat(500) }
        : { remove: removeRuler },
    };
    changeCategory();
    expect(strip.hidden).toBe(true);
    expect(writerRuler.renderRuler).toHaveBeenCalledTimes(1);
    expect(removeRuler).toHaveBeenCalledOnce();
    expect(article.style.paddingBottom).toBe('');
    expect(total.textContent).toBe('2.5');
    expect(cell('2026-4-9').title).toBe('오늘 · 500자 · 2분');

    category = 'expense';
    article = null;
    changeCategory();
    expect(total.textContent).toBe('7.5');
    expect(cell('2026-4-8').title).toBe('4월 8일 · 900자');
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe('computeSummary — 합계 행 (§6·§11)', () => {
  it('시안 픽스처: 총 7,800자 → "39" (정수는 소수점 생략), 쓴 날 17일 → 평균 "2.3"', () => {
    const { days } = computeWindow(SIAN_TODAY, 0);
    const { totalText, avgText } = computeSummary(sianAggMap(), days);
    expect(totalText).toBe('39');
    expect(avgText).toBe('2.3'); // 39/17 = 2.294… → 2.3
  });

  it('글자수를 합산한 뒤 나눈다 — 일별 반올림 합산 아님 (§11)', () => {
    // 두 날 각 110자 → 일별 round1(0.6)+round1(0.6)=1.2 (오답) / 합산 220/200 = 1.1 (정답)
    const { days } = computeWindow(SIAN_TODAY, 0);
    const agg = new Map([
      [localDayKey(new Date(2026, 3, 20)), { chars: 110, rows: [] }],
      [localDayKey(new Date(2026, 3, 21)), { chars: 110, rows: [] }],
    ]);
    const { totalText } = computeSummary(agg, days);
    expect(totalText).toBe('1.1');
  });

  it('안 쓴 날은 분모에서 제외한다 — 쓴 날이 하루뿐이면 그날 매수가 그대로 평균', () => {
    const { days } = computeWindow(SIAN_TODAY, -1); // 3.2~3.29 — 오늘 미포함
    const agg = new Map([[localDayKey(new Date(2026, 2, 10)), { chars: 7800, rows: [] }]]);
    const { totalText, avgText } = computeSummary(agg, days);
    expect(totalText).toBe('39');
    expect(avgText).toBe('39.0'); // 창 28일을 분모로 삼았다면 1.4
  });

  it('창 안에 쓴 날이 하나도 없으면 0 으로 나누지 않고 평균 "0.0"', () => {
    const { days } = computeWindow(SIAN_TODAY, 0);
    const { totalText, avgText } = computeSummary(new Map(), days);
    expect(totalText).toBe('0');
    expect(avgText).toBe('0.0');
  });

  it('창 밖 날짜의 글자수는 합계에도 분모에도 넣지 않는다', () => {
    const { days } = computeWindow(SIAN_TODAY, 0);
    const agg = new Map([[localDayKey(new Date(2026, 2, 1)), { chars: 9999, rows: [] }]]);
    const { totalText, avgText } = computeSummary(agg, days);
    expect(totalText).toBe('0');
    expect(avgText).toBe('0.0');
  });
});

describe('buildCellModel — 셀 상태 판정 (§5, 순서 고정)', () => {
  const agg = sianAggMap();
  it('① 오늘·썼음 → is-today, 툴팁 "오늘 · 340자"', () => {
    const m = buildCellModel(new Date(2026, 3, 23), SIAN_TODAY, agg);
    expect(m.state).toBe('today');
    expect(m.title).toBe('오늘 · 340자');
    expect(m.label).toBe('23');
  });

  it('② 오늘·안 씀 → is-today-off (링), 툴팁 "오늘 · 0자"', () => {
    const m = buildCellModel(new Date(2026, 3, 23), SIAN_TODAY, new Map());
    expect(m.state).toBe('today-off');
    expect(m.title).toBe('오늘 · 0자');
  });

  it('③ 과거·썼음 → is-on + α, 툴팁 "4월 16일 · 520자"', () => {
    const m = buildCellModel(new Date(2026, 3, 16), SIAN_TODAY, agg);
    expect(m.state).toBe('on');
    expect(m.alpha).toBeCloseTo(0.517, 3);
    expect(m.title).toBe('4월 16일 · 520자');
  });

  it('④ 과거·안 씀 → is-off, 툴팁 "4월 18일 · 기록 없음"', () => {
    const m = buildCellModel(new Date(2026, 3, 18), SIAN_TODAY, agg);
    expect(m.state).toBe('off');
    expect(m.title).toBe('4월 18일 · 기록 없음');
  });

  it('⑤ 미래 → is-future, 툴팁 없음', () => {
    const m = buildCellModel(new Date(2026, 3, 25), SIAN_TODAY, agg);
    expect(m.state).toBe('future');
    expect(m.title).toBeUndefined();
  });

  it('매월 1일 셀만 "M/1" 표기 + m1 플래그 (§5)', () => {
    const m = buildCellModel(new Date(2026, 3, 1), SIAN_TODAY, agg);
    expect(m.label).toBe('4/1');
    expect(m.m1).toBe(true);
    expect(buildCellModel(new Date(2026, 3, 2), SIAN_TODAY, agg).m1).toBe(false);
  });

  it('1일이 오늘인 경우 today 스타일 우선 + "5/1" 표기 유지 (§11)', () => {
    const today = new Date(2026, 4, 1);
    const agg51 = new Map([[localDayKey(today), { chars: 200, rows: [] }]]);
    const m = buildCellModel(new Date(2026, 4, 1), today, agg51);
    expect(m.state).toBe('today');
    expect(m.label).toBe('5/1');
    expect(m.m1).toBe(true);
  });

  it('그날 쓴 시간이 있으면 툴팁 끝에 덧붙인다', () => {
    const secs = new Map([
      [localDayKey(new Date(2026, 3, 23)), 42 * 60],
      [localDayKey(new Date(2026, 3, 18)), 65 * 60],
    ]);
    expect(buildCellModel(new Date(2026, 3, 23), SIAN_TODAY, agg, secs).title).toBe('오늘 · 340자 · 42분');
    expect(buildCellModel(new Date(2026, 3, 18), SIAN_TODAY, agg, secs).title).toBe('4월 18일 · 기록 없음 · 1시간 5분');
    expect(buildCellModel(new Date(2026, 3, 16), SIAN_TODAY, agg, secs).title).toBe('4월 16일 · 520자');
  });
});

describe('매수 계산 한 곳 — countedChars · charsToSheets', () => {
  it('1240자는 6.2매', () => {
    expect(charsToSheets(1240)).toBe(6.2);
  });

  it('countedChars 는 지금은 본문 글자수와 같다 (기존 달력 결과 유지)', () => {
    const row = { content: '<p>가나다 라마</p><b>바사</b>' };
    expect(countedChars(row)).toBe(charCount(row.content));
    expect(countedChars(row)).toBe(7);
    expect(charsToSheets(countedChars(row))).toBe(sheetCount(row.content));
  });

  it.each([[4, 6], [11, 0], ['4', 10]])('ai_chars %s → %s자', (ai_chars, expected) => {
    const row = { content: '<p>가나다라마바사아자차</p>', meta: { ai_chars } };
    expect(countedChars(row)).toBe(expected);
  });
});

describe('sumSecondsByDay — 그날의 모든 기기 시간 합', () => {
  it('ISO 날짜를 달력 날짜 키로 바꾸고 기기별 행을 더한다', () => {
    const rows = [
      { user_id: 'u', day: '2026-04-16', device_id: 'mac', seconds: 600 },
      { user_id: 'u', day: '2026-04-16', device_id: 'phone', seconds: 120 },
      { user_id: 'u', day: '2026-04-17', device_id: 'mac', seconds: 60 },
    ];
    const m = sumSecondsByDay(rows);
    expect(m.get('2026-4-16')).toBe(720);
    expect(m.get('2026-4-17')).toBe(60);
  });
});

describe('fmtRange · buildPagingModel — 헤더 (§3)', () => {
  it('범위 표기 "3.30 – 4.26" (공백 포함 en dash)', () => {
    const { start, end } = computeWindow(SIAN_TODAY, 0);
    expect(fmtRange(start, end)).toBe('3.30 – 4.26');
  });

  it('현재 창: › 비활성, ‹ title "지난 4주 (3.2 – 3.29)" (§11)', () => {
    const p = buildPagingModel(SIAN_TODAY, 0);
    expect(p.rangeText).toBe('3.30 – 4.26');
    expect(p.nextDisabled).toBe(true);
    expect(p.prevTitle).toBe('지난 4주 (3.2 – 3.29)');
    expect(p.nextTitle).toBe('다음 4주');
  });

  it('과거 창: › 활성, 범위 라벨이 해당 창으로 갱신 (§11)', () => {
    const p = buildPagingModel(SIAN_TODAY, -1);
    expect(p.rangeText).toBe('3.2 – 3.29');
    expect(p.nextDisabled).toBe(false);
    expect(p.prevTitle).toBe('지난 4주 (2.2 – 3.1)');
  });
});

describe('refreshOnEntryChange — 다른 기기·탭에서 바뀐 본인 글이면 달력을 다시 센다', () => {
  const ME = 'u-me';
  it('본인 글의 추가·변경·삭제 → 잇단 변경은 모아서 한 번', () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => true);
    refreshOnEntryChange({ table: 'today_entries', eventType: 'INSERT', new: { id: 'a', owner_id: ME } }, ME, refresh);
    refreshOnEntryChange({ table: 'today_entries', eventType: 'UPDATE', new: { id: 'a', owner_id: ME } }, ME, refresh);
    refreshOnEntryChange({ table: 'today_entries', eventType: 'DELETE', old: { id: 'a' } }, ME, refresh);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('다른 표, 파트너 글은 다시 세지 않는다', () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => true);
    expect(refreshOnEntryChange({ table: 'today_comments', new: { owner_id: ME } }, ME, refresh)).toBe(false);
    expect(refreshOnEntryChange({ table: 'today_entries', eventType: 'UPDATE', new: { id: 'p', owner_id: 'u-partner' } }, ME, refresh)).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(refresh).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
