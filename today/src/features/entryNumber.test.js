import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTodayDB } from '../db/schema.js';
import { displayNumber, nextNaviNumber } from './entryNumber.js';
import {
  __setCurrentUserForTest, buildEntryShareUrl, computeEntryNumber, enterListView, exitListView,
  refreshAfterSync, saveArticle,
} from './entries.js';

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

describe('열려 있는 화면의 번호 갱신', () => {
  let db; let view; let article; let num; let doc;

  beforeEach(async () => {
    db = createTodayDB(`num-${Math.random()}`);
    await db.open();
    globalThis.todayDB = db;
    __setCurrentUserForTest({ id: GIO });
    await db.entries.bulkPut([row(1, '2026-01-01T00:00:00Z'), row(172, '2026-12-30T06:15:00Z')]);
    const h1 = { textContent: '', dataset: { emptyTitle: '#173 제목 없음' } };
    const body = { innerHTML: '<div>쓰는 중</div>' };
    article = {
      dataset: { entryId: 'new-1', entryKind: 'navi' },
      querySelector: (q) => ({ '.doc__h1': h1, '.doc__body': body }[q] || null),
    };
    view = { innerHTML: 'article' };
    num = { textContent: '173' };
    const active = { dataset: { category: 'navi' } };
    doc = {
      getElementById: (id) => (id === 'mainView' ? view : null),
      querySelector: (q) => ({
        '#mainView article.doc': article, '.crumb__num-val': num, '.sb__item[data-category].sb__item--active': active,
      }[q] || null),
      querySelectorAll: () => [],
    };
    vi.stubGlobal('document', doc);
  });

  afterEach(async () => {
    exitListView(doc);
    __setCurrentUserForTest(null);
    vi.unstubAllGlobals();
    globalThis.todayDB = null;
    await db.delete();
  });

  const title = () => article.querySelector('.doc__h1').dataset.emptyTitle;

  it('새 글을 처음 저장하면 정해진 번호로 제목 칸과 상단을 맞춘다 (해를 넘겨 저장)', async () => {
    const saved = await saveArticle(article, { id: GIO }, 'navi');
    expect(saved.kind_number).toBe(173);
    await vi.waitFor(() => expect(title()).toBe('#1 제목 없음'));
    expect(num.textContent).toBe('1');
  });

  it('새 글을 쓰는 중 다른 기기의 글이 동기화되면 번호만 바꾼다', async () => {
    await db.entries.put(row(173, new Date().toISOString()));
    await refreshAfterSync(doc);
    expect(title()).toBe('#2 제목 없음');
    expect(num.textContent).toBe('2');
    expect(article.querySelector('.doc__body').innerHTML).toBe('<div>쓰는 중</div>');
  });

  it('목록을 읽는 동안 글 화면으로 옮기면 목록이 글을 덮지 않는다', async () => {
    await enterListView('navi', doc);
    expect(view.innerHTML).toContain('doc-list');
    let open;
    const gate = new Promise((r) => { open = r; });
    const read = db.entries.toArray.bind(db.entries);
    vi.spyOn(db.entries, 'toArray').mockImplementation(async () => { await gate; return read(); });
    const sync = refreshAfterSync(doc);
    await new Promise((r) => setTimeout(r, 50));
    exitListView(doc);
    view.innerHTML = '새 글';
    open();
    await sync;
    expect(view.innerHTML).toBe('새 글');
  });
});
