/**
 * writingStats.js — 글쓰기 한 줄·최근 7일 창 문구 (순수).
 */
import { describe, it, expect } from 'vitest';
import {
  statusHtml, statusAria, bestBefore, lastWrittenBefore, compareHtml, chartRefs, popoverHtml, dayKeyOf, escapeHtml,
} from './writingStats.js';
import { localDayKey } from './sidebarCal.js';

const text = (html) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const NOW = new Date(2026, 10, 29, 14, 0); // 2026-11-29 일
const day = (offset, sheets, seconds = 0, rows = []) => {
  const date = new Date(2026, 10, 29 - offset);
  return { key: dayKeyOf(date), date, sheets, seconds, rows };
};

describe('statusHtml — 한 줄', () => {
  it('3매 전', () => {
    expect(text(statusHtml({ sheets: 0.3, seconds: 120 }))).toBe('오늘 0.3매 · 2분 · 김중혁까지 2.7매');
  });
  it('중간 — 다음 작가와 남은 매수만', () => {
    const h = statusHtml({ sheets: 6.2, seconds: 2520 });
    expect(text(h)).toBe('오늘 6.2매 · 42분 · 성석제까지 1.8매');
    expect(h).toContain('<em>성석제</em>');
    expect(h).toContain('<b class="ws-hi">1.8</b>');
  });
  it('넘는 순간', () => {
    expect(text(statusHtml({ sheets: 8.1, seconds: 3480, justPassed: '성석제' })))
      .toBe('오늘 8.1매 · 58분 · 성석제를 넘었습니다 · 이기호까지 1.9매');
    expect(text(statusHtml({ sheets: 3, seconds: 600, justPassed: '김중혁' })))
      .toBe('오늘 3매 · 10분 · 김중혁을 넘었습니다 · 김연수까지 2매');
  });
  it('25매 넘김 — 내 최고 / 스티븐 킹보다 / 오늘이 최고', () => {
    expect(text(statusHtml({ sheets: 25.8, seconds: 10320, best: 31.2 })))
      .toBe('오늘 25.8매 · 2시간 52분 · 내 최고 31.2매까지 5.4매');
    expect(text(statusHtml({ sheets: 25.8, seconds: 10320, best: 12 })))
      .toBe('오늘 25.8매 · 2시간 52분 · 스티븐 킹보다 0.8매 더');
    expect(text(statusHtml({ sheets: 32, seconds: 10320, best: 31.2 })))
      .toBe('오늘 32매 · 2시간 52분 · 오늘이 내 최고 기록');
    expect(text(statusHtml({ sheets: 25, seconds: 9000, best: 0, justPassed: '스티븐 킹' })))
      .toBe('오늘 25매 · 2시간 30분 · 스티븐 킹을 넘었습니다');
  });
  it('aria — 한 문장', () => {
    expect(statusAria({ sheets: 6.2, seconds: 2520 }))
      .toBe('오늘 6.2매, 42분. 헤밍웨이를 넘었고 성석제까지 1.8매 남았습니다. 눌러서 최근 7일 보기');
    expect(statusAria({ sheets: 1, seconds: 60 }))
      .toBe('오늘 1매, 1분. 김중혁까지 2매 남았습니다. 눌러서 최근 7일 보기');
  });
});

describe('날짜 키 — sidebarCal.localDayKey 와 같은 형식', () => {
  it('같은 문자열', () => {
    const d = new Date(2026, 0, 5);
    expect(dayKeyOf(d)).toBe(localDayKey(d));
  });
});

describe('bestBefore · lastWrittenBefore', () => {
  const all = [day(0, 40), day(1, 0), day(2, 2.6, 1440), day(3, 7.4), day(30, 31.2)];
  it('오늘을 뺀 최대', () => {
    expect(bestBefore(all, NOW)).toBe(31.2);
    expect(bestBefore([day(0, 9)], NOW)).toBe(0);
  });
  it('어제보다 앞선 가장 최근에 쓴 날', () => {
    expect(lastWrittenBefore(all, day(1, 0).date).sheets).toBe(2.6);
    expect(lastWrittenBefore([day(0, 3), day(1, 2)], day(1, 0).date)).toBeNull();
  });
});

describe('compareHtml — 어제와 비교', () => {
  it('어제 썼으면 어제와', () => {
    expect(text(compareHtml({ today: day(0, 6.2, 2520), yesterday: day(1, 4.1, 1800), last: null, now: NOW })))
      .toBe('어제와 비교 · 어제(4.1매 · 30분)보다 +2.1매 · +12분');
  });
  it('줄었으면 −, 색 없음', () => {
    const h = compareHtml({ today: day(0, 2, 600), yesterday: day(1, 4.1, 1800), last: null, now: NOW });
    expect(text(h)).toBe('어제와 비교 · 어제(4.1매 · 30분)보다 −2.1매 · −20분');
    expect(h).not.toContain('ws-up');
    expect(h).not.toContain('class="ws-flat"'); // 스타일 없는 클래스는 붙이지 않는다
  });
  it('어제 쉬었으면 마지막으로 쓴 날과 — 6일 안이면 요일', () => {
    expect(text(compareHtml({ today: day(0, 6.2, 2520), yesterday: day(1, 0), last: day(2, 2.6, 1440), now: NOW })))
      .toBe('어제와 비교 · 어제는 쉬었습니다. 마지막으로 쓴 금요일(2.6매 · 24분)보다 +3.6매 · +18분');
  });
  it('그보다 멀면 날짜, 아예 없으면 한 문장', () => {
    expect(text(compareHtml({ today: day(0, 1, 60), yesterday: day(1, 0), last: day(10, 2, 60), now: NOW })))
      .toContain('마지막으로 쓴 11월 19일(2매 · 1분)보다 −1매 · 0분');
    expect(text(compareHtml({ today: day(0, 1), yesterday: day(1, 0), last: null, now: NOW })))
      .toBe('어제와 비교 · 어제는 쉬었습니다.');
  });
});

describe('chartRefs — 7일 그림 점선', () => {
  it('넘은 작가(옅게) + 다음 목표(진하게)', () => {
    expect(chartRefs(6.2)).toEqual([
      { name: '헤밍웨이', sheets: 6, strong: false }, { name: '성석제', sheets: 8, strong: true },
    ]);
    expect(chartRefs(1)).toEqual([{ name: '김중혁', sheets: 3, strong: true }]);
    expect(chartRefs(25.8, 31.2)).toEqual([
      { name: '스티븐 킹', sheets: 25, strong: false }, { name: '내 최고', sheets: 31.2, strong: true },
    ]);
  });
});

describe('popoverHtml — 최근 7일 창', () => {
  const days = [
    day(0, 6.2, 2520, [{ id: 'e<1>', title: '바나나 & 메모', kindLabel: '팬케이크', sheets: 6.2 }]),
    day(1, 0), day(2, 2.6, 1440), day(3, 7.4, 3660), day(4, 0), day(5, 0), day(6, 0),
  ];
  it('기본은 오늘 선택, 막대 7개(월→오늘), 제목은 이스케이프', () => {
    const h = popoverHtml({ days, selectedKey: days[0].key, best: 0, last: days[2], now: NOW });
    expect((h.match(/data-ws-day=/g) || []).length).toBe(7);
    expect(h.indexOf(days[6].key)).toBeLessThan(h.indexOf(days[0].key));
    expect(h).toContain('aria-pressed="true"');
    expect(h).toContain('data-cal-entry-id="e&lt;1&gt;"');
    expect(h).toContain('바나나 &amp; 메모');
    expect(text(h)).toContain('헤밍웨이 넘음 · 성석제까지 1.8매');
    expect(text(h)).toContain('오늘 · 6.2매 · 42분 · 헤밍웨이');
  });
  it('다른 날 선택 — 그날 줄, 쉰 날은 「쉼」', () => {
    expect(text(popoverHtml({ days, selectedKey: days[3].key, now: NOW }))).toContain('11월 26일 목 · 7.4매 · 1시간 1분 · 헤밍웨이');
    expect(text(popoverHtml({ days, selectedKey: days[4].key, now: NOW }))).toContain('11월 25일 수 · 쉼');
  });
});

describe('escapeHtml', () => {
  it('따옴표까지', () => expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'));
});
