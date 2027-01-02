import { describe, it, expect } from 'vitest';
import { displayNumber, nextNaviNumber } from './entryNumber.js';
import { buildEntryShareUrl, computeEntryNumber } from './entries.js';

const GIO = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
const SOYOUN = 'aeafd9a7-4094-4e7c-a621-188d6b2e336d';
const row = (n, created_at, extra = {}) => ({
  id: `${extra.owner_id || GIO}-${extra.kind || 'navi'}-${n}`, owner_id: GIO, kind: 'navi', kind_number: n, created_at, ...extra,
});
const NOW = new Date('2027-01-02T02:00:00Z');

describe('네비 표시 번호 — 해마다 1번부터', () => {
  const last2026 = row(172, '2026-12-31T06:15:00Z');
  const first2027 = row(173, '2027-01-01T05:07:00Z');
  const all = [row(1, '2025-12-31T15:00:00Z'), last2026, first2027,
    row(90, '2027-01-01T11:10:00Z', { owner_id: SOYOUN }), row(89, '2026-12-31T09:10:00Z', { owner_id: SOYOUN })];

  it('2026년 글은 그대로, 2027년 첫 글은 1번', () => {
    expect(displayNumber(all[0], all)).toBe(1);
    expect(displayNumber(last2026, all)).toBe(172);
    expect(displayNumber(first2027, all)).toBe(1);
    expect(displayNumber(all[3], all)).toBe(1);
  });

  it('새 글은 올해 다음 번호, 올해 글이 없으면 1번', () => {
    expect(nextNaviNumber(GIO, all, NOW)).toBe(2);
    expect(nextNaviNumber(GIO, [all[0], last2026], NOW)).toBe(1);
    expect(nextNaviNumber(GIO, [], NOW)).toBe(1);
    expect(computeEntryNumber('__new__', 'navi', all, GIO, NOW)).toBe(2);
  });

  it('해는 한국 시간으로 나눈다', () => {
    const before = row(200, '2027-12-31T14:59:00Z');
    const after = row(201, '2027-12-31T15:00:00Z');
    const rows = [...all, before, after];
    expect(displayNumber(before, rows)).toBe(28);
    expect(displayNumber(after, rows)).toBe(1);
  });

  it('글을 지워도 번호가 밀리지 않는다', () => {
    const rows = [last2026, { ...first2027, deleted_at: '2027-01-02T00:00:00Z' }, row(174, '2027-01-02T00:00:00Z')];
    expect(displayNumber(rows[2], rows)).toBe(2);
    expect(nextNaviNumber(GIO, rows, NOW)).toBe(3);
  });

  it('지난해 글의 충돌 사본이 올해 생겨도 올해 번호는 그대로', () => {
    const rows = [...all, row(174, '2026-12-31T06:15:00Z', { meta: { conflict_of: 'x' } })];
    expect(displayNumber(first2027, rows)).toBe(1);
  });

  it('지난해 글이 이 기기에 없으면 원래 번호를 보여준다', () => {
    const only = row(42, '2026-12-25T01:00:00Z');
    expect(displayNumber(only, [only])).toBe(42);
  });

  it('네비가 아닌 글과 공유 링크는 바뀌지 않는다', () => {
    const fiction = row(5, '2027-01-01T05:00:00Z', { kind: 'fiction' });
    expect(displayNumber(fiction, [fiction])).toBe(5);
    expect(computeEntryNumber(first2027.id, 'navi', all, GIO)).toBe(1);
    expect(buildEntryShareUrl(first2027, 'https://x/')).toBe('https://x/#/navi/gio/173');
  });
});
