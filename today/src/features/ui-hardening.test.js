/**
 * Wave 3 UI 회귀 테스트:
 *  - B1/NEW-30: syncShareToggleFromRow 가 인라인 display:none 을 해제
 *  - B4: spotlight entryToSpotlightDoc 이 HTML 태그/엔티티를 디코딩한 평문으로 변환
 *  - B6: htmlToText / charCount 가 &nbsp;·&amp;·&lt; 를 실제 글자수로 계산 + conflict_of 는 0자
 *  - B9: 전체 보기 목록에서 kind_number 표시 + 소연 계정일 때 '지오가 공유한 글' 라벨
 *  - NEW-21: 가맹점명에 따옴표/HTML 이 들어와도 onclick 속성이 깨지거나 스크립트가 주입되지 않음
 *  - C2: 연간 카테고리/브랜드 팝업이 KST 1월 1일 00:00~08:59 거래를 포함
 *  - C6: 카테고리 수정 시 정제된 가맹점명으로 규칙 저장, 메모만 수정 시 불필요한 규칙 저장 생략
 *  - C8: null 금액 / review_reason 행은 폼 금액이 빈칸으로 열리고 금액·일시·가맹점 수정 가능
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTodayDB } from '../db/schema.js';
import { Queries } from '../db/queries.js';
import { htmlToText, charCount, countedChars } from './entryVolume.js';
import { syncShareToggleFromRow, renderListView, __setCurrentUserForTest } from './entries.js';
import { entryToSpotlightDoc } from './spotlight.js';
import {
  patchRankSectionFromRows,
  patchFeedMiniStats,
  populateExpenseForm,
  fetchCategoryExpenses,
  fetchBrandExpenses,
  saveExpenseFromForm,
  mountExpensesView,
} from './expenses.js';

const GIO = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
const SOYOUN = 'aeafd9a7-4094-4e7c-a621-188d6b2e336d';

describe('Wave 3 글쓰기·검색 회귀', () => {
  afterEach(() => {
    __setCurrentUserForTest(null);
  });

  it('B1/NEW-30 — syncShareToggleFromRow 가 newDoc 이 남긴 inline display:none 을 해제한다', () => {
    const shareEl = {
      style: { display: 'none' },
      classList: {
        set: new Set(),
        toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); },
      },
      querySelector: () => null,
      title: '',
    };
    const fakeDoc = { querySelector: (sel) => (sel === '.share' ? shareEl : null) };
    __setCurrentUserForTest({ id: GIO });
    syncShareToggleFromRow({ owner_id: GIO, is_shared: 1 }, fakeDoc);
    expect(shareEl.style.display).toBe('');
    expect(shareEl.classList.set.has('share--off')).toBe(false);
  });

  it('B4 — entryToSpotlightDoc 은 raw HTML 대신 디코딩된 평문 본문을 반환한다', () => {
    const doc = entryToSpotlightDoc({
      id: 'e1',
      kind: 'navi',
      title: '테스트',
      content: '<div>안녕<br>A &amp; B&nbsp;세상</div>',
    });
    expect(doc.body).toBe('안녕 A & B 세상');
    expect(doc.body).not.toContain('div');
    expect(doc.body).not.toContain('br');
  });

  it('B6/F5 — charCount 가 엔티티를 1글자/공백으로 세고 충돌 사본(conflict_of)은 0자로 제외한다', () => {
    expect(htmlToText('<p>A&nbsp;B &amp; &lt;C&gt;</p>')).toBe('A B & <C>');
    expect(charCount('<p>A&nbsp;B</p>')).toBe(2);
    expect(charCount('<p>A&amp;B</p>')).toBe(3);
    expect(charCount('<p>&lt;1&gt;</p>')).toBe(3);
    expect(countedChars({ content: '<p>충돌 사본 본문</p>', meta: { conflict_of: 'orig-1' } })).toBe(0);
  });

  it('B9 — 전체 보기 목록은 소연 계정에서 "지오가 공유한 글" 과 kind_number 를 표시한다', () => {
    __setCurrentUserForTest({ id: SOYOUN });
    const view = { innerHTML: '' };
    const fakeDoc = { getElementById: (id) => (id === 'mainView' ? view : null) };
    renderListView('navi', [
      { id: 'abcd-1234', owner_id: GIO, kind: 'navi', kind_number: 42, title: '지오 글', content: '<p>본문</p>', is_shared: 1, created_at: '2026-12-25T01:00:00Z' },
    ], fakeDoc);
    expect(view.innerHTML).toContain('지오가 공유한 글');
    expect(view.innerHTML).not.toContain('소연이 공유한 글');
    expect(view.innerHTML).toContain('#42');
    expect(view.innerHTML).not.toContain('#ABCD');
  });
});

describe('Wave 3 가계부 XSS·KST연간·검토행 회귀', () => {
  let db;

  beforeEach(async () => {
    db = createTodayDB(`ui-exp-${Math.random()}`);
    await db.open();
    globalThis.todayDB = db;
    mountExpensesView({ id: GIO, email: 'leftjap@gmail.com' });
  });

  afterEach(async () => {
    globalThis.todayDB = null;
    await db.delete();
  });

  it('NEW-21 — 가맹점명에 큰따옴표·HTML 이 있어도 onclick 속성이 탈출되지 않는다', () => {
    const evil = '카페"><img src=x onerror=alert(1)>';
    const rankRows = { innerHTML: '' };
    const rank1 = {
      querySelector: () => null,
      setAttribute: () => {},
    };
    const section = {
      querySelector: (sel) => (sel === '.exp-rank-1' ? rank1 : sel === '.exp-rank-rows' ? rankRows : null),
    };
    const fakeDoc = { querySelector: (sel) => (sel === '.exp-rank-section' ? section : null) };
    patchRankSectionFromRows([
      { amount_krw: 50000, brand: '정상1위', category: 'dining' },
      { amount_krw: 10000, brand: evil, category: 'dining' },
    ], fakeDoc);
    expect(rankRows.innerHTML).not.toContain('"><img');
    expect(rankRows.innerHTML).toContain('&quot;&gt;&lt;img');

    const brandRows = { innerHTML: '' };
    const fakeDoc2 = {
      getElementById: () => null,
      querySelector: (sel) => (sel === '.exp-brand-rows' ? brandRows : null),
    };
    patchFeedMiniStats([{ amount_krw: 10000, brand: evil, category: 'dining' }], 12, fakeDoc2);
    expect(brandRows.innerHTML).not.toContain('"><img');
    expect(brandRows.innerHTML).toContain('&quot;&gt;&lt;img');
  });

  it('C2 — 연간 카테고리·브랜드 팝업이 KST 1월 1일 새벽 거래를 포함하고 다음해 1월 1일 새벽은 제외한다', async () => {
    // 2026-01-01 03:00 KST = 2025-12-31T18:00:00Z → 2026년에 포함돼야 함
    await Queries.createExpense({
      owner_id: GIO, spent_at: '2025-12-31T18:00:00Z', amount_krw: 12000,
      source: 'sms', merchant: '스타벅스', brand: '스타벅스', category: 'dining',
    });
    // 2027-01-01 03:00 KST = 2026-12-31T18:00:00Z → 2026년에서 제외돼야 함
    await Queries.createExpense({
      owner_id: GIO, spent_at: '2026-12-31T18:00:00Z', amount_krw: 99000,
      source: 'sms', merchant: '스타벅스', brand: '스타벅스', category: 'dining',
    });

    const catRes = await fetchCategoryExpenses('dining', { scope: 'year', year: 2026 });
    expect(catRes.rows).toHaveLength(1);
    expect(catRes.total).toBe(12000);

    const brandRes = await fetchBrandExpenses('스타벅스', { scope: 'year', year: 2026 });
    expect(brandRes.rows).toHaveLength(1);
    expect(brandRes.total).toBe(12000);
  });

  it('C8/C6 — null 금액 검토 행은 빈칸으로 열리고 금액·가맹점을 보완 저장할 수 있으며, 카테고리 변경 시에만 정제 가맹점 규칙을 저장한다', async () => {
    const id = '99999999-9999-4999-8999-999999999999';
    await db.expenses.put({
      id, owner_id: GIO, spent_at: '2026-12-20T05:00:00Z', amount_krw: null,
      merchant_raw: '주식회사 테스트상점', merchant: '테스트상점', brand: null,
      category: null, card: '삼성1337', memo: null, merchant_url: null,
      source: 'sms', sms_raw: 'raw', meta: { review_reason: 'unparsed_cancellation', sms_kind: 'cancellation' },
      created_at: '2026-12-20T05:00:00Z', updated_at: '2026-12-20T05:00:00Z', deleted_at: null, pending_sync: 0,
    });

    const fields = {
      expModalAmount: { value: '' },
      expModalDatetime: { value: '' },
      expModalMerchant: { value: '' },
      expModalCard: { value: '' },
      expModalMemo: { value: '' },
      expModalUrl: { value: '' },
      expModalCardLabel: { textContent: '' },
      expModalDtText: { textContent: '' },
    };
    const activeCell = { getAttribute: () => 'dining', classList: { remove() {}, add() {} } };
    const fakeDoc = {
      getElementById: (k) => fields[k] || null,
      querySelector: (sel) => (sel.includes('.exp-cat-cell.is-active') ? activeCell : null),
      querySelectorAll: () => [],
    };

    populateExpenseForm(await Queries.getExpense(id), fakeDoc);
    expect(fields.expModalAmount.value).toBe(''); // 0 이 아닌 빈칸!

    // 검토 필요 취소 행에 음수 금액과 가맹점 보완 저장
    fields.expModalAmount.value = '-15,000';
    fields.expModalMerchant.value = '보완상점';
    const res = await saveExpenseFromForm({ mode: 'edit', editId: id }, fakeDoc);
    expect(res.ok).toBe(true);
    expect(res.row.amount_krw).toBe(-15000);
    expect(res.row.merchant).toBe('보완상점');
    expect(res.row.category).toBe('dining');

    // 카테고리가 새로 지정됐으므로 정제된 가맹점 규칙이 1건 생김
    const rules = await Queries.listMerchantRules(GIO);
    expect(rules).toHaveLength(1);
    expect(rules[0].category).toBe('dining');
    expect(rules[0].pending_sync).toBe(1);
  });
});
