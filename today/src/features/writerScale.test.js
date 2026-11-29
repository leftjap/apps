/**
 * writerScale.js 단위 테스트 — 그날 매수 → 도달 작가 · 다음 작가 · 남은 매수.
 */
import { describe, it, expect } from 'vitest';
import { WRITERS, SCALE_MAX, writerProgress, josa, nextTarget } from './writerScale.js';

describe('WRITERS — 작가 눈금', () => {
  it('여덟 명, 매수 오름차순', () => {
    expect(WRITERS.map((w) => `${w.sheets}:${w.name}`)).toEqual([
      '3:김중혁', '5:김연수', '6:헤밍웨이', '8:성석제',
      '10:이기호', '15:장강명', '20:무라카미 하루키', '25:스티븐 킹',
    ]);
    expect(SCALE_MAX).toBe(25);
  });
});

describe('writerProgress', () => {
  it('2.9매: 도달 없음, 김중혁까지 0.1매', () => {
    const p = writerProgress(2.9);
    expect(p.reached).toBeNull();
    expect(p.next.name).toBe('김중혁');
    expect(p.remaining).toBe(0.1);
  });
  it('6매: 헤밍웨이, 성석제까지 2매', () => {
    const p = writerProgress(6);
    expect(p.reached.name).toBe('헤밍웨이');
    expect(p.next.name).toBe('성석제');
    expect(p.remaining).toBe(2);
  });
  it('25매: 스티븐 킹, 다음 없음', () => {
    const p = writerProgress(25);
    expect(p.reached.name).toBe('스티븐 킹');
    expect(p.next).toBeNull();
    expect(p.remaining).toBeNull();
  });
});

describe('josa — 을/를', () => {
  it('받침 있으면 을, 없으면 를', () => {
    expect(josa('김중혁', '을', '를')).toBe('을');
    expect(josa('장강명', '을', '를')).toBe('을');
    expect(josa('스티븐 킹', '을', '를')).toBe('을');
    expect(josa('김연수', '을', '를')).toBe('를');
    expect(josa('헤밍웨이', '을', '를')).toBe('를');
    expect(josa('무라카미 하루키', '을', '를')).toBe('를');
  });
  it('한글이 아니거나 비면 를', () => {
    expect(josa('King', '을', '를')).toBe('를');
    expect(josa('', '을', '를')).toBe('를');
  });
});

describe('nextTarget — 지금 쫓는 목표', () => {
  it('25매 전: 다음 작가', () => {
    expect(nextTarget(6.2)).toMatchObject({ kind: 'writer', name: '성석제', sheets: 8, remaining: 1.8 });
    expect(nextTarget(0)).toMatchObject({ kind: 'writer', name: '김중혁', remaining: 3, reached: null });
  });
  it('25매 넘김 + 전에 더 많이 쓴 날: 내 최고', () => {
    expect(nextTarget(25.8, 31.2)).toMatchObject({ kind: 'best', name: '내 최고', sheets: 31.2, remaining: 5.4 });
  });
  it('25매 넘김 + 25매 넘은 날이 없었음: 스티븐 킹보다 더', () => {
    expect(nextTarget(25.8, 20)).toMatchObject({ kind: 'done', over: 0.8, isBest: false });
  });
  it('25매 넘김 + 내 최고도 넘음: 오늘이 내 최고', () => {
    expect(nextTarget(32, 31.2)).toMatchObject({ kind: 'done', over: 7, isBest: true });
    expect(nextTarget(31.2, 31.2)).toMatchObject({ kind: 'done', isBest: true });
  });
});
