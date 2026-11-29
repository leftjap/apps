import { describe, it, expect } from 'vitest';
import { checkSource, aiCharsAdded } from './aiEditRules.js';

describe('checkSource', () => {
  it.each([
    [9, false, 'too_short'],
    [10, true, null],
    [1000, true, null],
    [1001, false, 'too_long'],
  ])('공백을 제외한 %i자를 검사한다', (n, ok, reason) => {
    expect(checkSource(` \n${'가'.repeat(n)}\u00a0`)).toEqual({ ok, reason, n });
  });
});

describe('aiCharsAdded', () => {
  it('적용은 늘어난 글자만 센다', () => {
    expect(aiCharsAdded('가나다', '가나다라마', 'replace')).toBe(2);
    expect(aiCharsAdded('가나다', '가나', 'replace')).toBe(0);
  });

  it('삽입은 새 글 전체에서 공백을 빼고 센다', () => {
    expect(aiCharsAdded('가나다', '가나 라마', 'insert')).toBe(4);
  });
});
