/**
 * Expenses integration layer (Wave 11.6.3 — 가계부 대시보드/타임라인 UI).
 *
 * 책임:
 *  - mocks 의 가계부 카테고리 active 변경 감지 → listExpensesByMonth 호출
 *  - #recentsList 재패치 (최근 5건 거래)
 *  - .exp-headline 부분 patch (월 총액·일평균)
 *  - .exp-month-day-amount 일별 합계 patch
 *  - .exp-tab-panel--feed 의 타임라인 재구성 (.exp-tl-list)
 *  - mocks IIFE 접근용 `window.todayExpenses` 노출
 *
 * Clean Room 정합:
 *  - mocks/today-mac.html 은 불변. SPA layer 가 mocks renderExpense 결과 위에 부분 patch.
 *  - rows.length === 0 시엔 mocks FIXTURE 그대로 보존.
 *
 * 비대상 (별 wave):
 *  - 편집 모달 (Wave 11.6.4b)
 *  - 브랜드 랭킹 / 누적 / 월별 추이 (Dexie 누적 데이터 부족)
 *
 * Wave 11.6.3.2 보강:
 *  - 일자 popover monkey-patch (window.openExpDayPopover) — Dexie listExpensesByDate 기반
 *  - 1건 이하 시 .exp-day-detail__foot 숨김 (합계 행 의미 없음)
 */
import { Queries } from '../db/queries.js';
import { Sync } from '../db/sync.js';
import Classifier from '../services/expense-classifier.js';
import { parseCardSms } from '../services/cardSmsParser.js';
import { detectIngestGaps } from '../services/expense-ingest-health.js';
import { getCurrentKind, setRecentsLabel } from './entries.js';
import { getCardOptionsForEmail, getDefaultCardForEmail, cardLabelFromValue } from './card-options.js';

/** 영문 카테고리 id (DB enum) → 한글 라벨.
 * 2026-05-12: 사용자 picker 외 id (예: LEFTJAP 사용자에게 'food'/'cafe' 같은 SOYOUN 전용
 * id) 또는 null 은 '기타' (etc) 로 통합. 화면에서 사용자가 만들지 않은 라벨이
 * 노출되는 것을 방지 — 통계/타임라인/검색 모두 일관.
 */
export function toCategoryLabel(id) {
  if (id) {
    const hit = Classifier.getCategoryById?.(id);
    if (hit) return hit.name;
  }
  const etc = Classifier.getCategoryById?.('etc');
  return etc?.name || '기타';
}

let _categoryObserver = null;
let _onCategoryChange = null;
let _currentUser = null;
let _activeMonthKey = null; // "YYYY-MM" — race 가드
let _realtimeUnregister = null;

// ───────────────────────────────────────────────────────────────────────────
// 어댑터 (순수 함수)
// ───────────────────────────────────────────────────────────────────────────

/** 숫자 → mocks formatAmount HTML (today-mac.html L3845-3847 답습). */
export function formatAmount(n) {
  const v = Number(n) || 0;
  return `<span class="amt-num">${v.toLocaleString('ko-KR')}</span><span class="amt-unit">원</span>`;
}

/** ISO spent_at → "MM-DD" (mocks tx.date 형식). 날짜 파트만 추출. */
export function isoToMockDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

/** Dexie expense row → mocks tx 형식 (id, date, category, memo, amount, brand?, card?). */
export function rowToMockTx(row) {
  return {
    id: row.id,
    date: isoToMockDate(row.spent_at),
    category: row.category || '미분류',
    memo: row.memo || row.merchant || '',
    amount: row.amount_krw || 0,
    brand: row.brand || null,
    card: row.card || null,
  };
}

/** rows → { "MM-DD": sum } 일별 합계 Map. */
export function dailyTotalsFromRows(rows) {
  const totals = {};
  for (const r of rows || []) {
    const d = isoToMockDate(r.spent_at);
    if (!d) continue;
    totals[d] = (totals[d] || 0) + (r.amount_krw || 0);
  }
  return totals;
}

/** rows → 월 총액 + 일평균. todayDay 는 사용자 시각 기준 일자 (디폴트 = 오늘). */
export function summarizeMonth(rows, todayDay) {
  const total = (rows || []).reduce((s, r) => s + (r.amount_krw || 0), 0);
  const day = todayDay || new Date().getDate();
  const avg = day > 0 ? Math.round(total / day) : total;
  return { total, dailyAvg: avg, headlineMan: Math.round(total / 10000) };
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 만원/원 단위 단순 표시 — mocks today-mac.html L4209-4213 의 formatManwon 답습. */
export function formatManwon(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${Math.round(v / 10000)}만원`;
  return `${v.toLocaleString('ko-KR')}원`;
}

/**
 * rows → { topBrand, brands } — 가맹점별 합산 + 정렬 + 상위 N.
 * mocks today-mac.html L3670-3678 (FIXTURE.expense.topBrand / brands) 형식 답습.
 *
 * - merchant 별 합산 (amount_krw total + count). brand 우선, 없으면 merchant.
 * - cat = 가장 빈번한 category (동률 시 첫 발견 — deterministic Object.entries 순회)
 * - share = Math.round(amount/total × 1000) / 10 (소수 첫 자리, mocks topBrand.share 형식)
 * - topBrand: { name, initial, count, share, amount } 또는 null
 * - brands: [{ rank, name, cat, amount, count }, ...] (rank 2~, desc 정렬)
 */
export function rankMerchantsByMonth(rows) {
  if (!rows || !rows.length) return { topBrand: null, brands: [] };
  const total = rows.reduce((s, r) => s + (r.amount_krw || 0), 0);
  const groups = new Map();
  for (const r of rows) {
    const name = r.brand || r.merchant;
    if (!name) continue;
    const amt = r.amount_krw || 0;
    const cat = r.category || '미분류';
    let g = groups.get(name);
    if (!g) {
      g = { name, amount: 0, count: 0, catCounts: {} };
      groups.set(name, g);
    }
    g.amount += amt;
    g.count += 1;
    g.catCounts[cat] = (g.catCounts[cat] || 0) + 1;
  }
  if (!groups.size) return { topBrand: null, brands: [] };
  const sorted = [...groups.values()]
    .sort((a, b) => b.amount - a.amount)
    .map((g) => ({
      name: g.name,
      amount: g.amount,
      count: g.count,
      cat: pickModeCategory(g.catCounts),
    }));
  const top = sorted[0];
  const share = total > 0 ? Math.round((top.amount / total) * 1000) / 10 : 0;
  const topBrand = {
    name: top.name,
    initial: top.name.charAt(0) || '',
    count: top.count,
    share,
    amount: top.amount,
  };
  const brands = sorted.slice(1).map((g, i) => ({
    rank: i + 2,
    name: g.name,
    cat: g.cat,
    amount: g.amount,
    count: g.count,
  }));
  return { topBrand, brands };
}

function pickModeCategory(catCounts) {
  let max = 0;
  let mode = '미분류';
  for (const [k, v] of Object.entries(catCounts)) {
    if (v > max) {
      max = v;
      mode = k;
    }
  }
  return mode;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — Recents 사이드바
// ───────────────────────────────────────────────────────────────────────────

/**
 * #recentsList 를 Dexie expense rows 로 재구성. rows.length === 0 시 no-op.
 * mocks renderRecents 의 expense 분기 (today-mac.html L3755-3764) 답습:
 *   <div class="sb__item sb__item--recent" data-tx-id="${id}" onclick="jumpToExpenseTx('${id}')">
 *     ${memo} <span class="recent-share recent-share--amount">${formatAmount}</span>
 *   </div>
 */
export function renderExpenseRecentsFromRows(rows, doc = document, month = null) {
  const list = doc.getElementById('recentsList');
  if (!list) return false;
  if (!rows || !rows.length) return false;
  // 최근 5건 (spent_at desc — listExpensesByMonth 가 이미 desc 정렬). 금액은 숫자만 (시안 03)
  const items = rows.slice(0, 5).map((r) => {
    const id = escapeHtml(r.id);
    const memo = escapeHtml(r.memo || r.merchant || r.brand || r.category || '거래');
    const amt = (r.amount_krw || 0).toLocaleString('ko-KR');
    return `<div class="sb__item sb__item--recent is-exp" data-tx-id="${id}" onclick="jumpToExpenseTx('${id}')"><span class="rc-title">${memo}</span><span class="meta">${amt}</span></div>`;
  }).join('');
  list.innerHTML = items;
  // 최근 섹션 라벨 — "최근 거래" + 우측 월 (시안 03)
  setRecentsLabel('최근 거래', month != null ? `${month}월` : '', doc);
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — 헤드라인 (월 총액 + 일평균)
// ───────────────────────────────────────────────────────────────────────────

/**
 * .exp-headline-title + .exp-headline-sub <strong> 텍스트 갱신.
 * opts.month 전달 시 'N월에는' 접두까지 재구성 (월 이동 시 mock 의 init 월 고정 해소).
 * mock 헤드라인은 렌더 시점 월을 텍스트로 박아넣어, strong 만 바꾸면 월 단어가 멈춤 (N2 회귀).
 * inline onclick 은 .exp-headline-title 자체엔 없음 — innerHTML 재구성 안전.
 */
// 카운트업 — 헤드라인 금액 진입/변경 시 현재값→목표 애니 (작업지시서 §1·§9). prefers-reduced-motion 시 즉시.
function animateCount(el, target, suffix = '') {
  if (!el) return;
  const cur = parseInt(String(el.textContent).replace(/[^0-9]/g, ''), 10) || 0;
  // 비브라우저(jsdom)·모션최소화 → 즉시 세팅 (테스트 동기 검증 + a11y)
  const reduce = typeof matchMedia === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || cur === target || !Number.isFinite(target)) { el.textContent = `${target}${suffix}`; return; }
  let v = cur;
  const dir = target > cur ? 1 : -1;
  const step = Math.max(1, Math.ceil(Math.abs(target - cur) / 24));
  const iv = setInterval(() => {
    v += dir * step;
    if ((dir === 1 && v >= target) || (dir === -1 && v <= target)) { v = target; clearInterval(iv); }
    el.textContent = `${v}${suffix}`;
  }, 30);
}

// 캘린더 셀 금액 축약 — 만/천 (좁은 셀, 작업지시서 §5)
function fmtCalAmount(n) {
  if (n >= 10000) { const m = n / 10000; return `${m % 1 === 0 ? m : m.toFixed(1)}만`; }
  return `${Math.round(n / 1000)}천`;
}

export function patchHeadlineFromRows(rows, opts = {}, doc = document) {
  const title = doc.querySelector('.exp-headline-title strong');
  const sub = doc.querySelector('.exp-headline-sub strong');
  if (!title && !sub) return false;
  if (!rows || !rows.length) return false;
  const { dailyAvg, headlineMan } = summarizeMonth(rows, opts.todayDay);
  if (title) {
    if (opts.month != null) {
      const box = title.closest?.('.exp-headline-title');
      if (box) {
        // innerHTML 엔 최종값(접두 월 갱신 포함) — 실 DOM 에선 strong 만 0 으로 되돌려 카운트업
        box.innerHTML = `${opts.month}월에는 <strong>${headlineMan}만원</strong> 썼어요`;
        const s = box.querySelector?.('strong');
        if (s) { s.textContent = '0만원'; animateCount(s, headlineMan, '만원'); }
      }
    } else {
      animateCount(title, headlineMan, '만원');
    }
  }
  if (sub) sub.textContent = `${dailyAvg.toLocaleString('ko-KR')}원`;
  // 모바일 월 헤더 서브 — "총 N원 · 하루 평균 M원" (시안 05)
  const msub = doc.querySelector?.('.exp-mhead-sub');
  if (msub) {
    const total = (rows || []).reduce((s, r) => s + (r.amount_krw || 0), 0);
    msub.innerHTML = `총 <strong>${total.toLocaleString('ko-KR')}원</strong> · 하루 평균 ${dailyAvg.toLocaleString('ko-KR')}원`;
  }
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — 캘린더 일별 합계
// ───────────────────────────────────────────────────────────────────────────

/** 분위수 기반 농도 tier (1~5) — 지출 있는 날 금액 분포 기준 (작업지시서 §5.1). */
export function quantileTier(amount, sortedTotals) {
  const n = sortedTotals?.length || 0;
  if (!n || amount <= 0) return 0;
  let rank = 0;
  for (const v of sortedTotals) if (v <= amount) rank++;
  return Math.min(5, Math.max(1, Math.ceil(((rank - 0.5) / n) * 5)));
}

const CAL_TIER_CLASSES = ['t1', 't2', 't3', 's1', 's2', 's3', 's4', 's5'];

/**
 * .exp-month-day[data-date] 타일 갱신 — 농도 s1~s5 (분위수) + 금액 (만원 축약) + 주합 열.
 * 지출 없는 날 = is-zero (타일 없음, 클릭 비활성 — 작업지시서 §5.1).
 */
export function patchCalendarFromRows(rows, opts = {}, doc = document) {
  const cells = doc.querySelectorAll('.exp-month-day[data-date]');
  if (!cells.length) return false;
  if (!rows || !rows.length) return false;
  const totals = dailyTotalsFromRows(rows);
  const sorted = Object.values(totals).filter((v) => v > 0).sort((a, b) => a - b);
  cells.forEach((cell) => {
    const ds = cell.getAttribute('data-date');
    const total = totals[ds] || 0;
    const amtEl = cell.querySelector('.exp-month-day-amount');
    if (amtEl) amtEl.textContent = total > 0 ? fmtCalAmount(total) : '';
    cell.classList.remove(...CAL_TIER_CLASSES);
    if (total > 0) cell.classList.add(`s${quantileTier(total, sorted)}`);
    cell.classList.toggle('is-zero', total === 0);
  });
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — 타임라인 재구성
// ───────────────────────────────────────────────────────────────────────────

/**
 * 월 타임라인 (.exp-tl-list, 우측 레일) 을 Dexie rows 로 재구성 (작업지시서 §5.3).
 * 행: 좌측 42px 날짜 블록 (일 15px 모노 + 요일 9.5px) / 거래 (지출처 13.5px/600 +
 * 메타 "카테고리 · 카드명" 10.5px) / 금액 모노 13px 우정렬. 같은 날 여러 거래는 날짜 블록 공유 (.is-cont).
 */
export function renderTimelineFromRows(rows, opts = {}, doc = document, year) {
  // 우측 레일(#expRailTlList) + 모바일 인라인(#expInlineTlList) 모두 갱신 (작업지시서 §2)
  const lists = doc.querySelectorAll('.exp-tl-list');
  if (!lists.length) return false;
  if (!rows || !rows.length) return false;
  const yr = year || new Date().getFullYear();
  const txByDate = {};
  for (const r of rows) {
    const d = isoToMockDate(r.spent_at);
    if (!d) continue;
    if (!txByDate[d]) txByDate[d] = [];
    txByDate[d].push(r);
  }
  const sortedDates = Object.keys(txByDate).sort((a, b) => b.localeCompare(a));
  const dows = ['일', '월', '화', '수', '목', '금', '토'];
  // 정기결제 — 단순 원형 화살표. 카테고리 칩 금지 — 텍스트 메타 (작업지시서 §5.3).
  const RECUR_SVG = '<svg class="exp-tl-row__recur" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4"/><path d="M17.5 3.2V7h-3.8"/></svg>';
  const now = new Date();
  const isCurYear = yr === now.getFullYear();
  const curMd = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const html = sortedDates.map((dateStr) => {
    const [tm, td] = dateStr.split('-').map(Number);
    const dn = dows[new Date(yr, tm - 1, td).getDay()];
    const isToday = isCurYear && dateStr === curMd;
    return txByDate[dateStr].map((r, i) => {
      const merchant = escapeHtml(r.brand || r.memo || r.merchant || '');
      const card = escapeHtml(cardLabelFromValue(r.card, _currentUser?.email) || '');
      const cat = escapeHtml(toCategoryLabel(r.category));
      const meta = [cat, card].filter(Boolean).join(' · ');
      const recur = r.recurring ? RECUR_SVG : '';
      const isCont = i > 0;
      const dateCell = isCont
        ? '<div class="exp-tl-row__date is-cont" aria-hidden="true"></div>'
        : `<div class="exp-tl-row__date"><span class="exp-tl-row__date-d">${td}</span><span class="exp-tl-row__date-dow">${dn}</span></div>`;
      const amt = formatAmount(r.amount_krw || 0);
      const id = escapeHtml(r.id);
      return `<div class="exp-tl-row${isCont ? ' is-cont' : ''}${isToday ? ' today' : ''}" data-tx-id="${id}" onclick="openExpenseModal('edit', '${id}')">${dateCell}<div class="exp-tl-row__body"><div class="exp-tl-row__merchant">${merchant}${recur}</div><div class="exp-tl-row__meta">${meta}</div></div><div class="exp-tl-row__amount">${amt}</div></div>`;
    }).join('');
  }).join('');
  lists.forEach((l) => { l.innerHTML = html; });
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — 우측 레일 (월 요약 카드 + 타임라인 헤더, 작업지시서 §5.3)
// ───────────────────────────────────────────────────────────────────────────

const MONTH_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** 우측 레일 월 요약 카드 + 타임라인 라벨/건수 갱신. 전부 잉크색 (§5.3). */
export function patchRailFromRows(rows, year, month, opts = {}, doc = document) {
  const monthEl = doc.getElementById?.('expRailMonth');
  if (!monthEl) return false;
  const totalEl = doc.getElementById('expRailTotal');
  const statsEl = doc.getElementById('expRailStats');
  const tlLabel = doc.getElementById('expRailTlLabel');
  const tlCount = doc.getElementById('expRailTlCount');
  monthEl.textContent = `${MONTH_EN[month - 1] || ''} ${year}`;
  const list = rows || [];
  const { total, dailyAvg } = summarizeMonth(list, opts.todayDay);
  if (totalEl) totalEl.innerHTML = `<b>${total.toLocaleString('ko-KR')}</b> <span class="unit">원</span>`;
  const totals = dailyTotalsFromRows(list);
  let maxDay = null;
  let maxAmt = 0;
  for (const [ds, v] of Object.entries(totals)) {
    if (v > maxAmt) { maxAmt = v; maxDay = ds; }
  }
  const maxDayLabel = maxDay ? `${month}/${Number(maxDay.split('-')[1])} · ${fmtCalAmount(maxAmt)}` : '—';
  if (statsEl) {
    statsEl.innerHTML = `
      <div class="exp-rail-stat"><span>하루 평균</span><b>${dailyAvg.toLocaleString('ko-KR')} 원</b></div>
      <div class="exp-rail-stat"><span>가장 많이 쓴 날</span><b>${maxDayLabel}</b></div>
      <div class="exp-rail-stat"><span>기록된 거래</span><b>${list.length}건</b></div>`;
  }
  if (tlLabel) tlLabel.textContent = `${month}월 타임라인`;
  if (tlCount) tlCount.textContent = `${list.length}건`;
  // 모바일 인라인 타임라인 헤더 (작업지시서 §2)
  const inlineLabel = doc.getElementById('expInlineTlLabel');
  if (inlineLabel) inlineLabel.textContent = `${month}월 타임라인`;
  const inlineCount = doc.getElementById('expInlineTlCount');
  if (inlineCount) inlineCount.textContent = `${list.length}건`;
  return true;
}

/**
 * 간이 통계 2열 (피드, 캘린더 아래 — 작업지시서 §5.2).
 * 카테고리: 가로 막대 (회색), 상위 5 + "그 외 N개" / 브랜드 TOP 5: 순번·이름·카테고리·건수·금액.
 */
export function patchFeedMiniStats(rows, month = null, doc = document) {
  const catList = doc.querySelector?.('.exp-mini-cat-list');
  const brandRows = doc.querySelector?.('.exp-brand-rows');
  if (!catList && !brandRows) return false;
  // 월 라벨
  if (month != null) {
    doc.querySelectorAll?.('.exp-mini-month').forEach((el) => { el.textContent = `${month}월`; });
  }
  const list = rows || [];
  if (catList) {
    const totals = new Map();
    for (const r of list) {
      const cat = toCategoryLabel(r.category) || '기타';
      totals.set(cat, (totals.get(cat) || 0) + (r.amount_krw || 0));
    }
    const sorted = [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const max = sorted.length ? sorted[0][1] : 1;
    const top = sorted.slice(0, 5);
    const restItems = sorted.slice(5);
    catList.innerHTML = top.map(([name, amt], i) =>
      `<div class="exp-cat-row"><span class="exp-cat-row__name">${escapeHtml(name)}</span><div class="exp-cat-row__bar"><div class="exp-cat-row__fill${i === 0 ? ' is-first' : ''}" style="width:${Math.round((amt / max) * 100)}%"></div></div><span class="exp-cat-row__amt">${amt.toLocaleString('ko-KR')} 원</span></div>`,
    ).join('') + (restItems.length > 0
      ? `<div class="exp-cat-rest">그 외 ${restItems.length}개</div>`
      : '');
  }
  if (brandRows) {
    const { topBrand, brands } = rankMerchantsByMonth(list);
    // 1위 카테고리 — rankMerchantsByMonth 가 topBrand 에 cat 미노출 → rows 에서 최빈값 산출
    let topCat = '';
    if (topBrand) {
      const counts = {};
      for (const r of list) {
        if ((r.brand || r.merchant) === topBrand.name) {
          const c = r.category || '미분류';
          counts[c] = (counts[c] || 0) + 1;
        }
      }
      topCat = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    }
    const all = topBrand
      ? [{ rank: 1, name: topBrand.name, cat: topCat, count: topBrand.count, amount: topBrand.amount }, ...brands]
      : brands;
    brandRows.innerHTML = all.slice(0, 5).map((b) => {
      const meta = [b.cat ? toCategoryLabel(b.cat) : '', b.count ? `${b.count}건` : ''].filter(Boolean).join(' · ');
      return `<div class="exp-brand-row" onclick="openMerchantDetail('${escapeJsAttr(b.name)}', event)"><span class="exp-brand-row__num">${b.rank}</span><div class="exp-brand-row__body"><span class="exp-brand-row__name">${escapeHtml(b.name)}</span><span class="exp-brand-row__meta">${escapeHtml(meta)}</span></div><span class="exp-brand-row__amt">${(b.amount || 0).toLocaleString('ko-KR')} 원</span></div>`;
    }).join('');
  }
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// DOM 패치 — 가맹점 랭킹 섹션 (단일 월)
// ───────────────────────────────────────────────────────────────────────────

/** onclick 속성에 들어갈 가맹점 이름 — 작은따옴표/백슬래시 escape (가맹점명 한국어 안전). */
export function escapeAttr(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** HTML 큰따옴표 속성 안의 JS 작은따옴표 문자열용 안전 이스케이프 (따옴표·HTML·줄바꿈 모두 차단). */
function escapeJsAttr(s) {
  return escapeHtml(escapeAttr(String(s ?? '').replace(/\r?\n/g, ' ')));
}

/** 랭킹 카드 카테고리 칩(32px 원) 라벨 — 4글자+ 는 중간에서 <br> 로 균형 줄바꿈
 *  ('해외체류' → '해외'/'체류'). 각 조각은 escape, <br> 만 raw. 3글자 이하는 1줄. */
export function chipLabelHtml(label) {
  const s = String(label ?? '');
  if (s.length <= 3) return escapeHtml(s);
  const mid = Math.ceil(s.length / 2);
  return `${escapeHtml(s.slice(0, mid))}<br>${escapeHtml(s.slice(mid))}`;
}

/**
 * .exp-rank-section 의 1위 카드 (.exp-rank-1) + 그리드 (.exp-rank-grid) Dexie rows 로 갱신.
 * mocks today-mac.html L4552-4563 (rank-1) + L4466-4477 (brands grid) 답습.
 *
 * - 1위 카드: __num/__avatar/__name/__meta/__amt 부분 patch (inline onclick 보존+이름 갱신)
 * - 헤드라인 strong: '4월에는 <strong>{name}</strong>에 많이 쓰고 있어요'
 * - 2~N위 그리드 (.exp-rank-grid): innerHTML 통째 갈아치움 (각 카드 inline onclick 포함, 최대 6개)
 * - rows.length === 0 → no-op (mocks fixture 보존)
 * - 가맹점 후보 0건 (모든 rows merchant/brand 없음) → no-op (fixture 보존)
 */
export function patchRankSectionFromRows(rows, doc = document, month = null) {
  if (!rows || !rows.length) return false;
  const section = doc.querySelector('.exp-rank-section');
  if (!section) return false;
  const { topBrand, brands } = rankMerchantsByMonth(rows);
  if (!topBrand) return false;
  const rank1 = section.querySelector('.exp-rank-1');
  if (rank1) {
    const numEl = rank1.querySelector('.exp-rank-1__num');
    const avatarEl = rank1.querySelector('.exp-rank-1__avatar');
    const nameEl = rank1.querySelector('.exp-rank-1__name');
    const metaEl = rank1.querySelector('.exp-rank-1__meta');
    const amtEl = rank1.querySelector('.exp-rank-1__amt');
    if (numEl) numEl.textContent = '1';
    if (avatarEl) avatarEl.textContent = topBrand.initial;
    if (nameEl) nameEl.textContent = topBrand.name;
    if (metaEl) metaEl.textContent = `${topBrand.count}건 · 전체의 ${topBrand.share}%`;
    if (amtEl) amtEl.textContent = formatManwon(topBrand.amount);
    rank1.setAttribute('onclick', `openMerchantDetail('${escapeAttr(topBrand.name)}', event)`);
  }
  // 2~N위 — 번호 + 이름 + 카테고리(약하게) + 금액 행 (시안 §6, 그리드 카드 대체)
  const rankRows = section.querySelector('.exp-rank-rows');
  if (rankRows) {
    rankRows.innerHTML = brands.slice(0, 6).map((b) => `<div class="exp-rank-row" onclick="openMerchantDetail('${escapeJsAttr(b.name)}', event)"><span class="exp-rank-row__num">${b.rank}</span><div class="exp-rank-row__body"><span class="exp-rank-row__name">${escapeHtml(b.name)}</span><span class="exp-rank-row__cat">${escapeHtml(toCategoryLabel(b.cat))}</span></div><span class="exp-rank-row__amt">${formatManwon(b.amount)}</span></div>`).join('');
  }
  return true;
}

/**
 * 통계 — 월간 카테고리별 가로 막대 (#statsCatList). 1위 crail, min-width 9px (CSS). 시안 §6.
 */
export function patchStatsCategoryBars(rows, month = null, doc = document) {
  if (!rows || !rows.length) return false;
  // 통계 헤드라인 — "N월에는 N만원 썼어요" (현재월 총액, 시안 §6)
  const statsHl = doc.getElementById?.('statsHeadline');
  if (statsHl) {
    const man = Math.round(rows.reduce((s, r) => s + (r.amount_krw || 0), 0) / 10000);
    if (month != null) {
      statsHl.innerHTML = `${month}월에는 <strong>${man}만원</strong> 썼어요`;
      const ss = statsHl.querySelector?.('strong');
      if (ss) { ss.textContent = '0만원'; animateCount(ss, man, '만원'); }
    } else {
      const ss = statsHl.querySelector?.('strong');
      if (ss) animateCount(ss, man, '만원');
    }
  }
  // 카테고리별 막대 (1위 crail)
  const list = doc.getElementById?.('statsCatList');
  if (!list) return false;
  const totals = new Map();
  for (const r of rows) {
    const cat = toCategoryLabel(r.category) || '기타';
    totals.set(cat, (totals.get(cat) || 0) + (r.amount_krw || 0));
  }
  const sorted = [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return false;
  const max = sorted[0][1] || 1;
  list.innerHTML = sorted.map(([name, amt], i) => {
    const f = i === 0 ? ' is-first' : '';
    return `<div class="exp-cat-row${f}"><span class="exp-cat-row__name">${escapeHtml(name)}</span><div class="exp-cat-row__bar"><div class="exp-cat-row__fill${f}" style="width:${Math.round(amt / max * 100)}%"></div></div><span class="exp-cat-row__amt">${Math.round(amt / 10000)}만원</span></div>`;
  }).join('');
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// 카테고리 active 감지 + 통합 patch
// ───────────────────────────────────────────────────────────────────────────

function observeCategoryChange(cb) {
  _onCategoryChange = cb;
  if (_categoryObserver) _categoryObserver.disconnect();
  const items = document.querySelectorAll('.sb__item[data-category]');
  if (!items.length) return;
  _categoryObserver = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type !== 'attributes' || m.attributeName !== 'class') continue;
      const el = m.target;
      if (el.classList.contains('sb__item--active')) {
        cb(el.dataset.category);
      }
    }
  });
  items.forEach((el) => _categoryObserver.observe(el, { attributes: true }));
  const initial = document.querySelector('.sb__item[data-category].sb__item--active');
  if (initial) cb(initial.dataset.category);
}

/**
 * 0건 시 mocks fixture 데이터(tx-XX 더미)를 화면에서 비운다 — Keep import 후 정책.
 * 헤드라인 0원 / 캘린더 amount 비우기 + is-zero 적용 / 타임라인 비우기 / Recents 비우기.
 * mocks 의 inline onclick 등 구조 자체는 유지 (사용자 클릭 시 빈 popover).
 */
export function clearExpensesFixture(doc = document, month = null) {
  if (!doc) return false;
  // 헤드라인 — 월 총액 0원 / 일평균 0원 (month 전달 시 'N월에는' 접두까지 갱신)
  const title = doc.querySelector('.exp-headline-title strong');
  if (title) {
    const titleBox = month != null ? title.closest?.('.exp-headline-title') : null;
    if (titleBox) titleBox.innerHTML = `${month}월에는 <strong>0만원</strong> 썼어요`;
    else title.textContent = '0';
  }
  const sub = doc.querySelector('.exp-headline-sub strong');
  if (sub) sub.textContent = '0';
  // 모바일 월 헤더 서브 — 0원
  const msub = doc.querySelector?.('.exp-mhead-sub');
  if (msub) msub.innerHTML = '총 <strong>0원</strong> · 하루 평균 0원';
  // 캘린더 일별 합계 비우기 (타일 농도 제거 + is-zero)
  const cells = doc.querySelectorAll('.exp-month-day[data-date]');
  cells.forEach((cell) => {
    const amtEl = cell.querySelector('.exp-month-day-amount');
    if (amtEl) { amtEl.textContent = ''; amtEl.classList.remove('high'); }
    cell.classList.remove(...CAL_TIER_CLASSES);
    cell.classList.add('is-zero');
  });
  // 우측 레일 — 0원 요약 + 빈 타임라인
  const totalEl = doc.getElementById?.('expRailTotal');
  if (totalEl) totalEl.innerHTML = '<b>0</b> <span class="unit">원</span>';
  const statsEl = doc.getElementById?.('expRailStats');
  if (statsEl) {
    statsEl.innerHTML = `
      <div class="exp-rail-stat"><span>하루 평균</span><b>0 원</b></div>
      <div class="exp-rail-stat"><span>가장 많이 쓴 날</span><b>—</b></div>
      <div class="exp-rail-stat"><span>기록된 거래</span><b>0건</b></div>`;
  }
  const tlCount = doc.getElementById?.('expRailTlCount');
  if (tlCount) tlCount.textContent = '0건';
  // 간이 통계 2열 비우기
  const catList = doc.querySelector?.('.exp-mini-cat-list');
  if (catList) catList.innerHTML = '';
  const brandRows = doc.querySelector?.('.exp-brand-rows');
  if (brandRows) brandRows.innerHTML = '';
  // 타임라인 비우기 (레일 + 인라인)
  doc.querySelectorAll('.exp-tl-list').forEach((tl) => {
    tl.innerHTML = '<div class="exp-tl-empty" style="padding:32px;text-align:center;color:var(--ink-4,#b5ad9e);font-size:14px;">이 달의 거래가 없습니다.</div>';
  });
  // Recents 비우기 (사이드바) + 라벨 갱신
  const list = doc.getElementById('recentsList');
  if (list) list.innerHTML = '';
  setRecentsLabel('가계부', '', doc);
  return true;
}

/**
 * 캘린더 grid (`.exp-month-grid`) 의 일자 cell 통째 재빌드 + nav-label 갱신.
 * mocks today-mac.html L4615-4647 패턴 답습 — dow-row 는 정적이라 보존.
 * - 미래 월 차단: nextDisabled 토글 (현재 시스템 월 도달 시 다음 달 버튼 비활성)
 * - amount 비움 (renderTimelineFromRows / patchCalendarFromRows 가 후속 채움)
 * 2026-05-04 — N2 (가계부 month-change 미동작) 해소.
 */
export function rebuildCalendarGrid(year, month, doc = document) {
  const grid = doc.querySelector('.exp-month-grid');
  if (!grid) return false;
  const firstDow = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  const now = new Date();
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
  const todayDay = isCurrentMonth ? now.getDate() : -1;
  const mm = String(month).padStart(2, '0');
  // 7열 — 일자 cell (주합 열 제거: 지오 요청 2026-06-13)
  let calCells = '';
  for (let w = 0; w < cells.length / 7; w++) {
    for (let i = 0; i < 7; i++) {
      const d = cells[w * 7 + i];
      if (d === null) { calCells += '<div class="exp-month-day empty"></div>'; continue; }
      const ds = `${mm}-${String(d).padStart(2, '0')}`;
      const cls = ['exp-month-day', 'is-zero'];
      if (d === todayDay) cls.splice(1, 0, 'today');
      calCells += `<div class="${cls.join(' ')}" data-date="${ds}"><div class="exp-month-day-num">${d}</div><div class="exp-month-day-amount"></div></div>`;
    }
  }
  // dow-row 보존 후 cells 갈아치움
  const dowRow = grid.querySelector('.exp-month-dow-row');
  grid.innerHTML = '';
  if (dowRow) grid.appendChild(dowRow);
  const tmp = doc.createElement('div');
  tmp.innerHTML = calCells;
  while (tmp.firstChild) grid.appendChild(tmp.firstChild);
  // nav-label — 데스크톱 캘린더 헤더 + 모바일 월 헤더 (시안 05) 모두 갱신
  doc.querySelectorAll('.exp-month-nav-label').forEach((label) => {
    label.textContent = `${year}년 ${month}월`;
  });
  // nextDisabled 토글 — mocks L4626 정합
  const sysYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const currentYM = `${year}-${mm}`;
  const nextDisabled = currentYM >= sysYM;
  const navBtns = doc.querySelectorAll('.exp-month-nav-btn');
  navBtns.forEach((btn) => {
    const aria = btn.getAttribute('aria-label') || '';
    if (aria.includes('다음')) {
      btn.classList.toggle('is-disabled', nextDisabled);
      if (nextDisabled) btn.setAttribute('disabled', '');
      else btn.removeAttribute('disabled');
    }
  });
  return true;
}

/**
 * 통계 탭 — 월별 추이 막대 차트 (.exp-bar-chart) 동적 갱신.
 * 최근 6개월 (현재 월 포함) sumExpensesMonth 6번 호출 → mocks 정적 monthlyTrend fixture 갈아치움.
 * 2026-05-04 — N (월별 추이 5월 미업데이트) 해소.
 */
export async function patchMonthlyTrendChart(year, month, doc = document) {
  const chart = doc.querySelector('.exp-bar-chart');
  if (!chart) return false;
  const months = [];
  for (let i = 5; i >= 0; i--) {
    let m = month - i;
    let y = year;
    while (m < 1) { m += 12; y -= 1; }
    months.push({ year: y, month: m });
  }
  const totals = [];
  for (const { year: y, month: m } of months) {
    try {
      const t = await Queries.sumExpensesMonth(y, m);
      totals.push(t || 0);
    } catch {
      totals.push(0);
    }
  }
  const max = Math.max(...totals, 1);
  const html = months.map((mo, i) => {
    const total = totals[i];
    const pct = Math.max(8, Math.round((total / max) * 100));
    const isCurrent = mo.year === year && mo.month === month;
    const manwon = Math.round(total / 10000);
    return `<div class="exp-bar ${isCurrent ? 'is-current' : ''}"><div class="exp-bar__col"><div class="exp-bar__fill" style="height:${pct}%"></div></div><div class="exp-bar__amount">${manwon}만</div><div class="exp-bar__label">${mo.month}월</div></div>`;
  }).join('');
  chart.innerHTML = html;
  // 6개월 평균 라벨 갱신 (시안 §6 — "월별 추이 · 6개월 평균 N만원")
  const avg = Math.round(totals.reduce((s, t) => s + t, 0) / (totals.length || 1) / 10000);
  const avgEl = chart.closest?.('.exp-stats-sec')?.querySelector?.('.exp-stats-sec__label strong');
  if (avgEl) avgEl.textContent = `${avg}만원`;
  return true;
}

/**
 * 통계 탭 — 누적 헤드라인 + 누적 브랜드 TOP 10 동적 갱신.
 * 최근 6개월 (현재 월 포함) listExpensesByMonth 6번 → 가맹점별 합산 → top 10 row 갈음.
 * 누적 헤드라인 (`2026년 M월 D일까지 총 X만원`) 도 같이 갱신.
 * 2026-05-04 — N (누적 브랜드 TOP 10 미업데이트) 해소.
 */
export async function patchCumulativeFromHistory(year, month, doc = document) {
  const cumWrap = doc.querySelector('.exp-cumulative');
  if (!cumWrap) return false;
  const rankWrap = cumWrap.querySelector('.exp-cumulative-rank');
  const headTitle = cumWrap.querySelector(':scope > .exp-headline-title');
  const headSub = cumWrap.querySelector(':scope > .exp-headline-sub');
  // 2026-05-12 — 데이터 범위를 'year-to-date' 로 변경.
  // 헤드라인이 "YYYY년 M월 D일까지" 라고 표시되는데 실 합산이 최근 6개월 (이전 해 일부 포함)
  // 이라 사용자 인지 ("올해 누적") 와 모순. year-to-date 로 정합.
  const months = [];
  for (let m = 1; m <= month; m++) {
    months.push({ year, month: m });
  }
  let allRows = [];
  for (const { year: y, month: m } of months) {
    try {
      const rs = await Queries.listExpensesByMonth(y, m);
      allRows = allRows.concat(rs || []);
    } catch { /* skip */ }
  }
  const groups = new Map();
  const catTotals = new Map();
  let total = 0;
  for (const r of allRows) {
    const amt = r.amount_krw || 0;
    total += amt;
    // brand TOP 10 집계
    const name = r.brand || r.merchant;
    if (name) groups.set(name, (groups.get(name) || 0) + amt);
    // 카테고리 누적 집계 (treemap 용) — toCategoryLabel 이 사용자 picker 외 id/null 을
    // '기타' 로 통합 처리 (2026-05-12). 별도 fallback 불필요.
    const catLabel = toCategoryLabel(r.category);
    catTotals.set(catLabel, (catTotals.get(catLabel) || 0) + amt);
  }
  // 헤드라인 갱신
  const today = new Date();
  const isCurrent = today.getFullYear() === year && today.getMonth() + 1 === month;
  const dayLabel = isCurrent ? today.getDate() : new Date(year, month, 0).getDate();
  if (headTitle) headTitle.innerHTML = `${year}년 ${month}월 ${dayLabel}일까지 총 <strong>${Math.round(total / 10000)}만원</strong> 쓰고 있어요`;
  // 2026-05-12 — sub 텍스트 제거 (헤드라인 자체가 이미 'YYYY년' 시간 범위를 표시).
  if (headSub) headSub.textContent = '';
  // 누적 brand TOP 10
  if (rankWrap) {
    const sorted = [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const subEl = rankWrap.querySelector('.exp-headline-sub');
    const rowsHtml = sorted.map(([name, amount], idx) => `<div class="exp-cumulative-rank__row" onclick="openMerchantDetail('${escapeJsAttr(name)}', event)"><span class="exp-cumulative-rank__num">${idx + 1}</span><span class="exp-cumulative-rank__chip">${escapeHtml(name.slice(0, 1))}</span><span class="exp-cumulative-rank__name">${escapeHtml(name)}</span><span class="exp-cumulative-rank__amt">${formatManwon(amount)}</span></div>`).join('');
    rankWrap.innerHTML = '';
    if (subEl) rankWrap.appendChild(subEl);
    else {
      const newSub = doc.createElement('div');
      newSub.className = 'exp-headline-sub';
      newSub.style.cssText = 'margin-top:32px;margin-bottom:8px;';
      newSub.textContent = '누적 브랜드 TOP 10';
      rankWrap.appendChild(newSub);
    }
    const tmp = doc.createElement('div');
    tmp.innerHTML = rowsHtml;
    while (tmp.firstChild) rankWrap.appendChild(tmp.firstChild);
  }
  // 카테고리 treemap 갱신 (.exp-treemap-section) — mocks fixture (주거 등 가짜 항목) 덮어쓰기.
  // _categoryExpanded 상태는 mocks IIFE local — DOM 의 .exp-cat-row 개수로 추론 (>5 = expanded).
  const treemapSection = cumWrap.querySelector('.exp-treemap-section');
  if (treemapSection && catTotals.size > 0) {
    const items = [...catTotals.entries()]
      .map(([key, amount]) => ({ key, amount }))
      .sort((a, b) => b.amount - a.amount);
    const max = items[0].amount;
    const existingRows = treemapSection.querySelectorAll('.exp-cat-row').length;
    const isExpanded = existingRows > 5;
    const visibleCount = isExpanded ? items.length : Math.min(5, items.length);
    const visible = items.slice(0, visibleCount);
    const hiddenCount = items.length - visibleCount;
    const catRowsHtml = visible.map((it, idx) => {
      const pct = max > 0 ? Math.round((it.amount / max) * 100) : 0;
      const amountText = Math.round(it.amount / 10000) + '만';
      const isTop = idx === 0;
      return `<div class="exp-cat-row${isTop ? ' is-top' : ''}" data-cat="${escapeHtml(it.key)}" onclick="openCategoryDetail('${escapeJsAttr(it.key)}', event)"><span class="exp-cat-row__label">${escapeHtml(it.key)}</span><div class="exp-cat-row__track"><div class="exp-cat-row__fill" style="width:${pct}%;"></div></div><span class="exp-cat-row__amt">${amountText}</span></div>`;
    }).join('');
    let catMoreHtml = '';
    if (hiddenCount > 0) {
      catMoreHtml = `<button class="exp-cat-more" onclick="toggleCategoryMore(event)">+ ${hiddenCount}개 더 보기</button>`;
    } else if (isExpanded && items.length > 5) {
      catMoreHtml = `<button class="exp-cat-more" onclick="toggleCategoryMore(event)">접기</button>`;
    }
    // 기존 .exp-cat-list + .exp-cat-more 제거 후 새로 추가 ('exp-headline-sub' 헤더는 보존).
    treemapSection.querySelectorAll('.exp-cat-list, .exp-cat-more').forEach((el) => el.remove());
    const catTmp = doc.createElement('div');
    catTmp.innerHTML = `<div class="exp-cat-list">${catRowsHtml}</div>${catMoreHtml}`;
    while (catTmp.firstChild) treemapSection.appendChild(catTmp.firstChild);
  }
  return true;
}

/** 지정 월 (year, month) 의 expense 데이터를 로드 + 캘린더/헤드라인/레일/간이통계 patch. */
export async function loadAndRenderMonth(year, month, doc = document) {
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  _activeMonthKey = monthKey;
  rebuildCalendarGrid(year, month, doc);
  try {
    const rows = await Queries.listExpensesByMonth(year, month);
    if (_activeMonthKey !== monthKey) return; // race
    console.info(`[expenses] year=${year} month=${month} count=${rows.length}`);
    const now = new Date();
    const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
    // 하루 평균 분모 — 진행 중인 달은 경과 일수, 과거 달은 그 달의 일수 (시안 03: 1,240,841/31=40,027)
    const todayDay = isCurrentMonth ? now.getDate() : new Date(year, month, 0).getDate();
    if (!rows.length) {
      // 2026-05-04 정책 — Keep import 후 mocks fixture (tx-XX 더미) 표시 차단.
      clearExpensesFixture(doc, month);
      patchRailFromRows([], year, month, { todayDay }, doc);
      return;
    }
    renderExpenseRecentsFromRows(rows, doc, month);
    patchHeadlineFromRows(rows, { todayDay, month });
    patchCalendarFromRows(rows, { todayDay });
    renderTimelineFromRows(rows, { todayDay }, doc, year);
    // 우측 레일 + 간이 통계 2열 — 보고 있는 월 기준 (작업지시서 §5.2·§5.3)
    patchRailFromRows(rows, year, month, { todayDay }, doc);
    patchFeedMiniStats(rows, month, doc);
    // 기존 통계 페이지(통계 버튼 진입)는 항상 '현재 월' 기준 — 과거 월 로드 시 안 건드림.
    if (isCurrentMonth) {
      patchStatsCategoryBars(rows, month, doc);
      patchRankSectionFromRows(rows, doc, month);
      await patchMonthlyTrendChart(year, month, doc);
    }
  } catch (e) {
    console.warn('[expenses] loadAndRenderMonth 실패', e?.message || e);
  }
}

/**
 * `.exp-mini-tab[data-tab="stats"]` 클릭 시 — 현재 month 기준 stats panel 강제 재갱신.
 * 보강 — handleCategoryActive 의 patch 가 race / 진입 누락된 경우의 안전망.
 * 2026-05-04 — 1-1 (히어로 카드 mocks fixture 그대로) 해소.
 */
let _statsTabBound = false;
function bindStatsTabHandler() {
  if (_statsTabBound) return;
  if (typeof document === 'undefined') return;
  _statsTabBound = true;
  document.addEventListener('click', async (e) => {
    const btn = e.target?.closest?.('.exp-mini-tab[data-tab="stats"]');
    if (!btn) return;
    // mocks setExpTab 가 panel show/hide. SPA 가 추가로 stats panel 데이터 강제 patch.
    // 통계는 피드 선택월과 무관하게 항상 '현재 월' 기준 (5/31 인데 피드가 4월이면 4월 통계 뜨던 버그 해소).
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    try {
      const rows = await Queries.listExpensesByMonth(year, month);
      if (rows && rows.length) {
        patchStatsCategoryBars(rows, month, document);
        patchRankSectionFromRows(rows, document, month);
      }
      await patchMonthlyTrendChart(year, month, document);
    } catch (err) {
      console.warn('[expenses] stats tab patch 실패', err?.message || err);
    }
  }, true); // capture — mocks setExpTab 보다 먼저 또는 동등
}

/** expense 카테고리 진입 시 — 현재 월 로드. */
async function handleCategoryActive(kind) {
  if (kind !== 'expense') return;
  // mocks renderExpense 가 동기로 view.innerHTML 갈아치움 → microtask 후 patch
  await new Promise((r) => setTimeout(r, 0));
  const now = new Date();
  await loadAndRenderMonth(now.getFullYear(), now.getMonth() + 1, document);
}

/**
 * 가계부 사이드바 클릭 위임 — 매 클릭마다 patch 재실행.
 *
 * MutationObserver (observeCategoryChange) 는 `is-active` class 변경 시에만 발화한다.
 * 이미 active 인 가계부를 재클릭하면 mocks `setCategory('expense')` 가 renderExpense() 로
 * fixture HTML 을 다시 그리지만 class 무변경 → observer 무발화 → SPA patch 미발동 →
 * fixture 가 화면에 그대로 노출되는 race 가 있다. 본 핸들러가 그 race 를 메운다.
 * (entries.js installCategoryClickHandler 는 entries.handleCategoryActive 를 호출하는데
 *  거기서 expense 는 early return 이라 patch 미실행.)
 */
let _expenseClickInstalled = false;
function installExpenseCategoryClickHandler() {
  if (_expenseClickInstalled) return;
  if (typeof document === 'undefined') return;
  _expenseClickInstalled = true;
  // (1) 사이드바 가계부 클릭 — bubble 단계 OK.
  document.addEventListener('click', (e) => {
    const item = e.target?.closest?.('.sb__item[data-category="expense"]');
    if (!item) return;
    // mocks setCategory → renderExpense 가 동기로 발동 → 그 뒤 task 에서 patch 강제 재실행.
    setTimeout(() => {
      handleCategoryActive('expense').catch((err) =>
        console.warn('[expenses] category re-click patch 실패:', err?.message || err),
      );
    }, 0);
  });
  // (2) 카테고리 treemap "접기 / + N개 더 보기" 클릭 — mocks toggleCategoryMore 가
  //     renderExpense() 전체를 재호출해 SPA patch 가 fixture 로 회귀하는 race 메움.
  //     toggleCategoryMore 가 event.stopPropagation() 하므로 capture 단계로 청취.
  document.addEventListener('click', (e) => {
    const more = e.target?.closest?.('.exp-cat-more');
    if (!more) return;
    // 1) capture 단계 — 본 핸들러 먼저 발화
    // 2) 그 뒤 inline onclick toggleCategoryMore → _categoryExpanded 토글 + renderExpense (동기)
    // 3) setTimeout(0) 콜백 — 새로 그려진 fixture 위에 patch 재실행
    setTimeout(() => {
      handleCategoryActive('expense').catch((err) =>
        console.warn('[expenses] cat-more re-render patch 실패:', err?.message || err),
      );
    }, 0);
  }, true);
}

/**
 * `.exp-month-nav-btn` 클릭 → 이전/다음 달 전환. document delegation.
 * label 텍스트 (`YYYY년 M월`) 파싱으로 현재 월 추적 (state 보존 X — DOM single source).
 * 2026-05-04 — N2 해소.
 */
let _expMonthNavBound = false;
function bindMonthNavHandlers() {
  if (_expMonthNavBound) return;
  if (typeof document === 'undefined') return;
  _expMonthNavBound = true;
  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('.exp-month-nav-btn');
    if (!btn) return;
    if (btn.disabled || btn.classList.contains('is-disabled')) return;
    const label = document.querySelector('.exp-month-nav-label');
    if (!label) return;
    const m = label.textContent?.match(/(\d{4})년\s*(\d{1,2})월/);
    if (!m) return;
    let year = Number(m[1]);
    let month = Number(m[2]);
    const aria = btn.getAttribute('aria-label') || '';
    if (aria.includes('이전')) {
      month -= 1;
      if (month < 1) { month = 12; year -= 1; }
    } else if (aria.includes('다음')) {
      const now = new Date();
      if (year > now.getFullYear() || (year === now.getFullYear() && month >= now.getMonth() + 1)) return;
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    loadAndRenderMonth(year, month, document);
  }, true); // capture — mocks 혹시 모를 핸들러 차단
}

// ───────────────────────────────────────────────────────────────────────────
// Wave 11.6.4b — 편집 모달 (spec §13 L479-491)
// mocks 의 window.openExpenseModal / saveExpenseFromModal / deleteExpenseFromModal monkey-patch.
// 폼 데이터 추출 → Dexie CRUD → 카테고리 view 재패치.
// ───────────────────────────────────────────────────────────────────────────

const EXPENSE_MODAL_FIELDS = ['expModalAmount', 'expModalDatetime', 'expModalMerchant', 'expModalCard', 'expModalMemo', 'expModalUrl'];

/** datetime-local 'YYYY-MM-DDTHH:mm' → ISO (로컬 시간대 기준). 빈 입력 시 null. */
export function datetimeLocalToIso(s) {
  if (!s || typeof s !== 'string') return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** ISO → datetime-local string (사용자 로컬 시간대 기준 'YYYY-MM-DDTHH:mm'). */
export function isoToDatetimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const yy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mn = String(d.getMinutes()).padStart(2, '0');
  return `${yy}-${mm}-${dd}T${hh}:${mn}`;
}

/** mocks 모달 폼에서 expense 데이터 추출 (DOM 의존). */
export function extractExpenseFromForm(doc = document) {
  const get = (id) => doc.getElementById(id);
  const amountStr = get('expModalAmount')?.value || '';
  const signedAmount = String(amountStr).trim().replace(/,/g, '');
  const amount_krw = /^-?\d+$/.test(signedAmount) ? Number(signedAmount) : 0;
  const dtVal = get('expModalDatetime')?.value || '';
  const spent_at = datetimeLocalToIso(dtVal);
  const merchant = (get('expModalMerchant')?.value || '').trim();
  const card = (get('expModalCard')?.value || '').trim();
  const memo = (get('expModalMemo')?.value || '').trim();
  const merchant_url = (get('expModalUrl')?.value || '').trim();
  const catEl = doc.querySelector('#expModalCatGrid .exp-cat-cell.is-active');
  let category = catEl?.getAttribute('data-cat') || null;
  // 2026-05-12 Wave 11.8c — mocks fallback picker (인증 전) 가 data-cat 에 한글 라벨 사용.
  // DB row.category 는 영문 id 기준이므로 한글 → id 변환 시도. 변환 실패 시 raw 유지.
  if (category) {
    const list = Classifier.getCurrentCategories?.() || [];
    const validIds = new Set(list.map((c) => c.id));
    if (!validIds.has(category)) {
      const asId = Classifier.getCategoryIdByName?.(category);
      if (asId) category = asId;
    }
  }
  return {
    amount_krw,
    spent_at,
    merchant: merchant || null,
    card: card || null,
    memo: memo || null,
    merchant_url: merchant_url || null,
    category,
  };
}

/** 2026-05-12 Wave 11.8c — 지출 수정 모달의 카테고리 picker 를 user picker 기준으로 강제 재빌드.
 * mocks IIFE 의 _initExpModal() 이 user 인증 전 호출되어 LEFTJAP fallback 으로 freeze 되는 문제 해소.
 * data-cat 은 영문 id (DB row.category 일관성), 표시 text 는 한글 라벨.
 */
export function rebuildExpModalCatGrid(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return false;
  const grid = doc.getElementById?.('expModalCatGrid');
  if (!grid) return false;
  const list = Classifier.getCurrentCategories?.() || [];
  if (!list.length) return false;
  const TOP_N = 4;
  const html = list.map((c, i) => {
    const rankClass = i < TOP_N ? ' exp-cat-cell--rank-top' : '';
    return `<button type="button" class="exp-cat-cell${rankClass}" data-cat="${escapeHtml(c.id)}" onclick="window.selectExpModalCat &amp;&amp; window.selectExpModalCat('${escapeJsAttr(c.id)}', this)">${escapeHtml(c.name)}</button>`;
  }).join('');
  grid.innerHTML = html;
  if (grid.setAttribute) grid.setAttribute('data-expanded', 'false');
  return true;
}

/** expModalCardLabel 의 raw value 를 popover 의 친화 라벨로 sync.
 *  mocks _resetExpModal / populateExpenseForm 등 다양한 경로에서 hidden=raw 가 설정되면
 *  label.textContent 도 raw 로 노출됨. popover 옵션 매칭 시 친화 라벨로 덮어씀.
 *  옵션에 없는 raw (legacy row 의 옛 카드명 등) 는 raw 그대로 노출해 표시 안 깨지게 보존.
 */
export function syncCardLabelToFriendly(doc = (typeof document !== 'undefined' ? document : null), { defaultEmail = null } = {}) {
  if (!doc) return false;
  const labelEl = doc.getElementById('expModalCardLabel');
  const hidden = doc.getElementById('expModalCard');
  if (!labelEl) return false;
  // new 모달 (defaultEmail 명시) — 현재 hidden 값 무시하고 사용자별 default 카드로 강제 reset.
  // _resetExpModal 후 mocks fixture default 잔존 / 이전 모달 open 의 잔존값 모두 덮어씀.
  if (defaultEmail) {
    const def = getDefaultCardForEmail(defaultEmail);
    if (hidden) hidden.value = def?.value || '';
    labelEl.textContent = def?.label || '선택 안 함';
    return true;
  }
  // edit 모달 — hidden raw 값을 옵션 매칭 시 친화 라벨로, 미매칭 시 raw 유지 (legacy row 호환).
  const value = hidden?.value || '';
  if (!value) { labelEl.textContent = '선택 안 함'; return true; }
  const opt = doc.querySelector(`#expCardPopover .exp-card-option[data-card="${value.replace(/"/g, '\\"')}"]`);
  if (opt) labelEl.textContent = opt.textContent.trim();
  return true;
}

/** 모달 카드 popover 옵션을 currentUser email 기준으로 동적 재구성.
 *  mocks 의 _initExpModal 이 정적 옵션에 click 리스너를 attach 한 후 우리가
 *  innerHTML 을 교체하므로 click 리스너 재attach 필요 — pickExpCard 가
 *  window 에 노출돼 있을 때만 동작. card-options.js 의 정적 매핑 사용.
 */
export function renderCardPopoverOptions(email, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return false;
  const popover = doc.getElementById('expCardPopover');
  if (!popover) return false;
  const opts = getCardOptionsForEmail(email);
  popover.innerHTML = opts.map((o) => {
    const dataAttr = escapeAttr(o.value);
    const labelEsc = escapeHtml(o.label);
    return `<button type="button" class="exp-card-option" data-card="${dataAttr}">${labelEsc}</button>`;
  }).join('');
  const win = (typeof window !== 'undefined') ? window : null;
  if (win && typeof win.pickExpCard === 'function') {
    popover.querySelectorAll('.exp-card-option').forEach((el) => {
      el.addEventListener('click', () => {
        const value = el.getAttribute('data-card') || '';
        const friendlyLabel = el.textContent.trim();
        win.pickExpCard(value);
        // mocks pickExpCard 는 label.textContent = value 로 raw 값 노출 — 가독 라벨로 덮어쓰기
        const labelEl = doc.getElementById('expModalCardLabel');
        if (labelEl) labelEl.textContent = value ? friendlyLabel : '선택 안 함';
      });
    });
  }
  return true;
}

let _pasteSmsPatched = false;
/** 2026-05-12 Wave 11.8e — `window.pasteExpenseSMS` patch. mocks 의 단순 정규식
 *  `_parseExpenseSMS` 가 merchant 추출 실패하던 문제 해소. SPA cardSmsParser +
 *  cleanMerchantName 사용.
 */
export function patchPasteExpenseSMSHandler({
  win = (typeof window !== 'undefined' ? window : null),
  doc = (typeof document !== 'undefined' ? document : null),
} = {}) {
  if (!win || !doc) return false;
  if (_pasteSmsPatched) return true;
  _pasteSmsPatched = true;
  win.pasteExpenseSMS = async function patchedPaste() {
    let raw = '';
    try {
      if (navigator.clipboard?.readText) raw = await navigator.clipboard.readText();
    } catch (_) {}
    if (!raw) raw = win.prompt('카드사 문자를 붙여넣으세요', '') || '';
    if (!raw.trim()) return;
    const parsed = parseCardSms(raw);
    if (!parsed) {
      win.alert?.('결제 문자로 인식할 수 있는 내용이 아닙니다. 카드 승인 문자 전체를 붙여넣어 주세요.');
      return;
    }
    if (parsed.kind === 'cancellation') {
      win.alert?.('취소 문자는 기존 결제와 대조가 필요해 새 지출로 입력하지 않았어요. 기존 결제 내역을 확인해 주세요.');
      return;
    }
    // 문자 안 거래 일시(MM/DD HH:MM 또는 YYYY-MM-DD HH:MM)가 있으면 폼 일시에도 반영 (C4).
    const fullDt = raw.match(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
    const shortDt = !fullDt && raw.match(/\b(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (fullDt || shortDt) {
      const now = new Date();
      let y = fullDt ? Number(fullDt[1]) : now.getFullYear();
      const mo = Number(fullDt ? fullDt[2] : shortDt[1]);
      const da = Number(fullDt ? fullDt[3] : shortDt[2]);
      const hh = Number((fullDt ? fullDt[4] : shortDt[3]) ?? 0);
      const mi = Number((fullDt ? fullDt[5] : shortDt[4]) ?? 0);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && hh < 24 && mi < 60) {
        let candidate = new Date(y, mo - 1, da, hh, mi);
        if (!fullDt && candidate.getTime() > now.getTime() + 36 * 3600000) {
          y -= 1;
          candidate = new Date(y, mo - 1, da, hh, mi);
        }
        const dtInput = doc.getElementById('expModalDatetime');
        if (dtInput) dtInput.value = isoToDatetimeLocal(candidate.toISOString());
        const dtText = doc.getElementById('expModalDtText');
        if (dtText) {
          dtText.textContent = `${mo}월 ${da}일 ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
        }
      }
    }
    if (parsed.amount_krw != null) {
      const a = doc.getElementById('expModalAmount');
      if (a) { a.value = parsed.amount_krw.toLocaleString('ko-KR'); a.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    if (parsed.merchant_raw) {
      const cleaned = Classifier.cleanMerchantName?.(parsed.merchant_raw) || parsed.merchant_raw;
      const m = doc.getElementById('expModalMerchant');
      if (m) { m.value = cleaned; m.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    if (parsed.card && typeof win.pickExpCard === 'function') {
      // card option 매칭 — data-card 값 우선 (정규화 raw), 그 다음 textContent 포함
      const opts = Array.from(doc.querySelectorAll('#expCardPopover .exp-card-option'));
      const normalize = (s) => (s || '').replace(/\s/g, '');
      const parsedNorm = normalize(parsed.card);
      const hit = opts.find((o) => normalize(o.getAttribute('data-card')) === parsedNorm)
        || opts.find((o) => normalize(o.textContent).includes(parsedNorm));
      if (hit) {
        const value = hit.getAttribute('data-card') || hit.textContent.trim();
        win.pickExpCard(value);
        const labelEl = doc.getElementById('expModalCardLabel');
        if (labelEl) labelEl.textContent = value ? hit.textContent.trim() : '선택 안 함';
      }
    }
    // brand → category 자동 매핑 (입력 보조 — 사용자가 선택 안 한 경우만)
    try {
      const grid = doc.getElementById('expModalCatGrid');
      const hasActive = grid?.querySelector('.exp-cat-cell.is-active');
      if (!hasActive && parsed.merchant_raw) {
        const cleaned = Classifier.cleanMerchantName?.(parsed.merchant_raw) || parsed.merchant_raw;
        const brand = Classifier.getBrandByMerchant?.(cleaned);
        const cat = brand ? Classifier.getCategoryByBrand?.(brand) : null;
        if (cat) {
          const cell = grid?.querySelector(`.exp-cat-cell[data-cat="${cat}"]`);
          if (cell && typeof win.selectExpModalCat === 'function') {
            win.selectExpModalCat(cat, cell);
          }
        }
      }
    } catch (_) {}
  };
  return true;
}
export function __resetPasteSmsPatchState() { _pasteSmsPatched = false; }

/** Dexie row → 모달 폼 채우기 (수정 모드 진입 시). */
export function populateExpenseForm(row, doc = document) {
  if (!row) return false;
  const set = (id, v) => { const el = doc.getElementById(id); if (el) el.value = v; };
  // null 금액(검토 대기 행)은 0 대신 빈칸으로 표시해 사용자가 직접 입력 가능하게 (C8).
  set('expModalAmount', row.amount_krw == null ? '' : row.amount_krw.toLocaleString('ko-KR'));
  set('expModalDatetime', isoToDatetimeLocal(row.spent_at));
  set('expModalMerchant', row.merchant || row.brand || '');
  set('expModalCard', row.card || '');
  set('expModalMemo', row.memo || '');
  set('expModalUrl', row.merchant_url || '');
  // 카테고리 활성화 — 그리드 .is-active toggle (mocks 패턴 답습)
  doc.querySelectorAll('#expModalCatGrid .exp-cat-cell').forEach((c) => c.classList.remove('is-active'));
  if (row.category) {
    const cell = doc.querySelector(`#expModalCatGrid .exp-cat-cell[data-cat="${row.category}"]`);
    if (cell) cell.classList.add('is-active');
  }
  // 카드 라벨 (mocks 의 expModalCardLabel 동기화) — raw 값 → 친화 라벨 sync
  const cardLabel = doc.getElementById('expModalCardLabel');
  if (cardLabel) cardLabel.textContent = row.card || '선택 안 함';
  syncCardLabelToFriendly(doc);
  // 일시 텍스트 (mocks 의 expModalDtText)
  const dtText = doc.getElementById('expModalDtText');
  if (dtText && row.spent_at) {
    const d = new Date(row.spent_at);
    if (!Number.isNaN(d.getTime())) {
      const m = d.getMonth() + 1;
      const dd = d.getDate();
      const hh = String(d.getHours()).padStart(2, '0');
      const mn = String(d.getMinutes()).padStart(2, '0');
      dtText.textContent = `${m}월 ${dd}일 ${hh}:${mn}`;
    }
  }
  return true;
}

/** 폼 데이터 검증. 누락 필드명 배열 반환 (빈 배열 = OK). */
export function validateExpenseForm(data) {
  const missing = [];
  if (!data.amount_krw || data.amount_krw <= 0) missing.push('amount');
  if (!data.spent_at) missing.push('datetime');
  if (!data.merchant) missing.push('merchant');
  if (!data.category) missing.push('category');
  return missing;
}

/** 검토 필요 행(null 금액 또는 review_reason 존재)인지 판별 (C8). */
function isReviewExpenseRow(row) {
  return Boolean(row && (row.amount_krw == null || row.meta?.review_reason));
}

/** 모달 저장 — new = createExpenseWithAutoMatch / edit = updateExpense (검토 필요 행은 금액·일시·가맹점 수정 허용). */
export async function saveExpenseFromForm(opts = {}, doc = document) {
  if (!_currentUser?.id) return { ok: false, reason: 'no_user' };
  const data = extractExpenseFromForm(doc);
  const mode = opts.mode || 'new';
  const editId = opts.editId || null;
  try {
    let existing = null;
    if (mode === 'edit' && editId) existing = await Queries.getExpense(editId);
    const editableFinancial = isReviewExpenseRow(existing);
    let validationData = data;
    if (mode === 'edit' && editId && data.amount_krw < 0) {
      const isReconciledCancel = existing?.owner_id === _currentUser.id && !existing.deleted_at
        && existing.source === 'sms' && existing.meta?.sms_kind === 'cancellation'
        && existing.meta?.cancelled_expense_id && existing.amount_krw === data.amount_krw;
      const isReviewCancel = editableFinancial && (
        existing?.meta?.sms_kind === 'cancellation'
        || /cancellation|refund/i.test(String(existing?.meta?.review_reason || ''))
      );
      if (isReconciledCancel || isReviewCancel) {
        validationData = { ...data, amount_krw: -data.amount_krw };
      }
    }
    const missing = validateExpenseForm(validationData);
    if (missing.length) return { ok: false, reason: 'validation', missing };
    if (mode === 'edit' && editId) {
      const patch = {
        category: data.category,
        memo: data.memo,
        merchant_url: data.merchant_url,
        card: data.card,
      };
      // 검토 필요 행(null 금액 / review_reason)은 금액·일시·가맹점 보완 입력 허용 (C8).
      if (editableFinancial) {
        patch.amount_krw = data.amount_krw;
        patch.spent_at = data.spent_at;
        patch.merchant = data.merchant;
      }
      const row = await Queries.updateExpense(editId, patch);
      // 학습: 실제로 카테고리가 바뀐 경우에만 정제된 가맹점명으로 user-scope 룰 upsert (C6).
      try {
        const categoryChanged = !existing || existing.category !== data.category;
        const rawPattern = row?.merchant_raw || row?.merchant;
        const cleanedPattern = rawPattern ? (Classifier.cleanMerchantName?.(rawPattern) || rawPattern) : null;
        if (categoryChanged && data.category && cleanedPattern && _currentUser?.id) {
          await Queries.upsertUserMerchantRule(
            cleanedPattern,
            { brand: row.brand ?? null, category: data.category },
            _currentUser.id,
          );
        }
      } catch (ruleErr) {
        console.warn('[expenses] user-rule upsert 실패 (무시)', ruleErr?.message || ruleErr);
      }
      refreshSidebarExpenseTotal(doc);
      return { ok: true, mode: 'edit', row };
    }
    // new — auto-match merchant_rules 적용
    const row = await Queries.createExpenseWithAutoMatch({
      owner_id: _currentUser.id,
      spent_at: data.spent_at,
      amount_krw: data.amount_krw,
      merchant: data.merchant,
      merchant_raw: data.merchant,
      card: data.card,
      memo: data.memo,
      merchant_url: data.merchant_url,
      category: data.category,
      source: 'manual',
    });
    refreshSidebarExpenseTotal(doc);
    return { ok: true, mode: 'new', row };
  } catch (e) {
    console.warn('[expenses] saveExpenseFromForm 실패', e?.message || e);
    return { ok: false, reason: 'error', error: e };
  }
}

/** 모달 삭제 — softDeleteExpense. */
export async function deleteExpenseFromForm(editId) {
  if (!editId) return { ok: false, reason: 'no_id' };
  try {
    const row = await Queries.softDeleteExpense(editId);
    refreshSidebarExpenseTotal();
    return { ok: true, row };
  } catch (e) {
    console.warn('[expenses] deleteExpenseFromForm 실패', e?.message || e);
    return { ok: false, reason: 'error', error: e };
  }
}

// monkey-patch state — 같은 모달 세션 안에서 mode/editId 추적 (mocks 의 _expModalEditId 와 별도 SPA scope)
let _spaModalMode = 'new';
let _spaModalEditId = null;
let _modalPatched = false;

/** mocks 의 closeExpenseModal 함수 호출 (있으면 — 모달 overlay 닫기 + reset). */
function callMocksClose(doc = document) {
  if (typeof window === 'undefined') return;
  // 우선 _doCloseExpenseModal (dirty 검사 우회) → 없으면 closeExpenseModal
  if (typeof window._doCloseExpenseModal === 'function') {
    window._doCloseExpenseModal();
    return;
  }
  // fallback — overlay 직접 닫기
  const overlay = doc.getElementById('expModalOverlay');
  if (overlay) {
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
  }
}

/** 현재 보고 있는 월(_activeMonthKey)을 유지하며 재패치 — 과거 월 수정 후 이번 달로 점프 방지 (C5). */
export async function refreshExpenseView(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return;
  if (getCurrentKind(doc) !== 'expense') return;
  const m = typeof _activeMonthKey === 'string' && _activeMonthKey.match(/^(\d{4})-(\d{2})$/);
  if (m) {
    await loadAndRenderMonth(Number(m[1]), Number(m[2]), doc);
    return;
  }
  await handleCategoryActive('expense');
}

/**
 * mocks `window.openExpenseModal` / `saveExpenseFromModal` / `deleteExpenseFromModal` monkey-patch.
 * mocks 의 _resetExpModal / _setExpModalDt / pickExpCard 등 헬퍼는 그대로 호출.
 */
export function patchExpenseModalHandlers() {
  if (typeof window === 'undefined') return;
  if (_modalPatched) return;
  _modalPatched = true;

  // openExpenseModal — Dexie row 기반 edit 진입 (new 는 mocks 원본 호출)
  const origOpen = window.openExpenseModal;
  window.openExpenseModal = async function patchedOpen(mode = 'new', txId = null) {
    _spaModalMode = mode;
    _spaModalEditId = txId;
    if (mode === 'new' || !txId) {
      const ret = (typeof origOpen === 'function') ? origOpen.call(this, mode, txId) : undefined;
      // new 모달 — _resetExpModal 후 fixture/잔존값 무시하고 사용자별 default 카드 강제 적용
      syncCardLabelToFriendly(undefined, { defaultEmail: _currentUser?.email });
      return ret;
    }
    // edit — Dexie 에서 row 가져오기
    let row = null;
    try {
      row = await Queries.getExpense(txId);
    } catch (e) {
      console.warn('[expenses] getExpense 실패', e?.message || e);
    }
    if (!row) {
      // Dexie miss — mocks fixture 일 수도 있으므로 원본 호출 (mocks FIXTURE.txns find)
      if (typeof origOpen === 'function') return origOpen.call(this, mode, txId);
      return;
    }
    // mocks 의 _resetExpModal + 모달 열기 흐름 답습
    // 1) reset (있으면)
    if (typeof window._resetExpModal === 'function') window._resetExpModal();
    // 2) 폼 채우기
    populateExpenseForm(row);
    // 3) 제목 / 휴지통 / read-only / overlay open
    const needsReview = isReviewExpenseRow(row);
    const title = document.getElementById('expModalTitle');
    if (title) title.textContent = needsReview ? '거래 확인 · 수정' : '거래 수정';
    const dBtn = document.getElementById('expModalDeleteBtn');
    if (dBtn) dBtn.style.display = '';
    const modalEl = document.querySelector('#expModalOverlay .exp-modal');
    if (modalEl) modalEl.setAttribute('data-mode', 'edit');   // 붙여넣기 CTA 숨김 (신규만, §7)
    // 일반 SMS 거래는 증빙 보호를 위해 금액/일시/가맹점 잠금, 검토 필요 행(null 금액/review_reason)은 해제 (C8).
    ['amount', 'datetime', 'merchant'].forEach((name) => {
      const f = document.querySelector(`#expModalOverlay .exp-field[data-field="${name}"]`);
      if (f) f.classList.toggle('is-readonly', !needsReview);
    });
    const overlay = document.getElementById('expModalOverlay');
    if (overlay) {
      overlay.classList.add('is-open');
      overlay.setAttribute('aria-hidden', 'false');
    }
  };

  // saveExpenseFromModal — Dexie create / update
  window.saveExpenseFromModal = async function patchedSave() {
    const result = await saveExpenseFromForm({ mode: _spaModalMode, editId: _spaModalEditId });
    if (!result.ok) {
      if (result.reason === 'validation') {
        const labels = { amount: '금액', datetime: '일시', merchant: '지출처', category: '카테고리' };
        const first = result.missing[0];
        if (typeof window.alert === 'function') {
          window.alert(`${labels[first] || first}을(를) 입력해주세요.`);
        }
      } else if (typeof window.alert === 'function') {
        window.alert('지출을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      }
      return result;
    }
    callMocksClose();
    await refreshExpenseView();
    return result;
  };

  // deleteExpenseFromModal — 확인 후 Dexie softDelete (C3/C4)
  window.deleteExpenseFromModal = async function patchedDelete() {
    if (!_spaModalEditId) return { ok: false, reason: 'no_id' };
    let ok = true;
    if (typeof window.todayAccount?.confirmModal === 'function') {
      ok = await window.todayAccount.confirmModal({
        title: '거래 삭제',
        message: '이 지출 내역을 삭제할까요?',
        confirmLabel: '삭제',
        cancelLabel: '취소',
        danger: true,
      });
    } else if (typeof window.confirm === 'function') {
      ok = window.confirm('이 지출 내역을 삭제할까요?');
    }
    if (!ok) return { ok: false, reason: 'cancelled' };
    const result = await deleteExpenseFromForm(_spaModalEditId);
    if (!result.ok) {
      if (typeof window.alert === 'function') {
        window.alert('지출을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      }
      return result;
    }
    callMocksClose();
    await refreshExpenseView();
    return result;
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Wave 11.6.3.2 — 일자 popover monkey-patch (Dexie 기반)
// ───────────────────────────────────────────────────────────────────────────

const REPEAT_SVG = '<svg class="exp-row__recurring" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6L2 8l2 2"/><path d="M2 8h11V5"/><path d="M12 12l2-2-2-2"/><path d="M14 10H3v3"/></svg>';
const DEFAULT_CARD_LABEL = '';

/** Dexie row → mocks .exp-popover-row HTML. Wave 11.6.8b — onclick inline backup (capture listener fail 시 보호). */
export function rowToPopoverHtml(row, opts = {}) {
  const merchant = row?.merchant || row?.memo || '';
  const card = cardLabelFromValue(row?.card, _currentUser?.email) || opts.defaultCard || DEFAULT_CARD_LABEL;
  const category = row?.category || '';
  const id = row?.id || '';
  const recurring = row?.recurring ? REPEAT_SVG : '';
  const idAttr = escapeAttr(id);
  const onclick = id ? ` onclick="window.openExpenseModal && window.openExpenseModal('edit', '${idAttr}')"` : '';
  return `<div class="exp-popover-row" data-tx-id="${idAttr}"${onclick}><span class="exp-popover-row__cat">${escapeHtml(category)}</span><span class="exp-popover-row__merchant">${escapeHtml(merchant)}</span><span class="exp-popover-row__card">${escapeHtml(card)}${recurring}</span><span class="exp-popover-row__amount">${formatAmount(row?.amount_krw || 0)}</span></div>`;
}

/** 'MM-DD' → 'YYYY-MM-DD' (_activeMonthKey year 또는 현재 year). null/형식 mismatch → null. */
export function monthDayToIsoDate(monthDay) {
  if (!monthDay || !/^\d{2}-\d{2}$/.test(monthDay)) return null;
  let year = String(new Date().getFullYear());
  if (_activeMonthKey && /^\d{4}-\d{2}$/.test(_activeMonthKey)) {
    year = _activeMonthKey.slice(0, 4);
  }
  return `${year}-${monthDay}`;
}

/** 'MM-DD' → '일'/'월'/.../'토'. (year 는 monthDayToIsoDate 와 동일 결정.) */
export function dayOfWeekFromMonthDay(monthDay) {
  const iso = monthDayToIsoDate(monthDay);
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return ['일','월','화','수','목','금','토'][dow] || '';
}

/**
 * 날짜 모달 DOM 패치 — 제목 "5월 11일 월요일" + 합계(잉크색) + 거래 리스트 (시안 04).
 * rows.length === 0 시 empty 메시지 (mocks FIXTURE fallback 안 함 — 시안 데이터 노출 방지).
 */
// 거래 행 — 지출처 / 메타(카테고리 · 카드명) / 금액 (시안 04)
function dayRowToHtml(r) {
  const id = escapeHtml(r.id);
  const cat = escapeHtml(toCategoryLabel(r.category));
  const card = escapeHtml(cardLabelFromValue(r.card, _currentUser?.email) || '');
  const meta = [cat, card].filter(Boolean).join(' · ');
  const merchant = escapeHtml(r.brand || r.memo || r.merchant || '');
  const recur = r.recurring ? REPEAT_SVG : '';
  return `<div class="exp-day-row" data-tx-id="${id}" onclick="closeExpDayPopover(); openExpenseModal('edit','${id}')"><div class="exp-day-row__body"><div class="exp-day-row__merchant">${merchant}${recur}</div><div class="exp-day-row__meta">${meta}</div></div><div class="exp-day-row__amt">${formatAmount(r.amount_krw || 0)}</div></div>`;
}

export function patchDayPopoverFromRows({ monthDay, rows = [], doc = (typeof document !== 'undefined' ? document : null), defaultCard = DEFAULT_CARD_LABEL } = {}) {
  if (!doc || !monthDay) return { applied: false, reason: !doc ? 'no_doc' : 'no_date' };
  const popover = doc.getElementById('expDayPopover');
  if (!popover) return { applied: false, reason: 'no_popover' };

  const [m, d] = monthDay.split('-').map(Number);
  const dowName = dayOfWeekFromMonthDay(monthDay);
  // "이 날에 거래 추가" 날짜 프리셋용 (mocks addExpenseOnPopoverDate 가 읽음)
  if (popover.dataset) popover.dataset.date = monthDay;
  const dateEl = popover.querySelector('.exp-day-detail__date');
  if (dateEl) dateEl.innerHTML = `${m}월 ${d}일<span class="dow">${dowName ? `${dowName}요일` : ''}</span>`;
  // 합계 — 잉크색 (작업지시서 §5.1)
  const sum = rows.reduce((s, r) => s + (r.amount_krw || 0), 0);
  const sumEl = popover.querySelector('.exp-day-detail__sum');
  if (sumEl) sumEl.innerHTML = `<b>${sum.toLocaleString('ko-KR')} 원</b>`;

  const list = popover.querySelector('.expense-list');
  list.innerHTML = rows.map((r) => dayRowToHtml(r)).join('');

  return { applied: true, count: rows.length };
}

let _popoverPatched = false;

/** mocks `window.openExpDayPopover` monkey-patch — Dexie 데이터로 popover. */
export function patchDayPopoverHandlers({ doc = (typeof document !== 'undefined' ? document : null), win = (typeof window !== 'undefined' ? window : null) } = {}) {
  if (!win) return;
  if (_popoverPatched) return;
  _popoverPatched = true;

  const origOpen = win.openExpDayPopover;
  win.openExpDayPopover = async function patchedOpenDay(cellEl) {
    if (!_currentUser?.id) {
      if (typeof origOpen === 'function') return origOpen.call(this, cellEl);
      return;
    }
    // 2026-05-12 Wave 11.8d — 0건 day-cell 모두 클릭 무시 (today 포함). 신규 지출은
    // 별도 '새 글' 진입점으로 일원화. 이전 today 예외는 거래 추가 빠른 진입용이었으나
    // 사용자 의도 — 빈 날짜 클릭 자체가 비활성.
    if (cellEl?.classList?.contains?.('is-zero')) {
      return { applied: false, reason: 'is_zero' };
    }
    const monthDay = cellEl?.dataset?.date;
    if (!monthDay) {
      if (typeof origOpen === 'function') return origOpen.call(this, cellEl);
      return;
    }
    const isoDate = monthDayToIsoDate(monthDay);
    let rows = [];
    try {
      rows = await Queries.listExpensesByDate(isoDate);
    } catch (e) {
      console.warn('[expenses] listExpensesByDate 실패:', e?.message || e);
    }
    // 2026-05-12 Wave 11.8d — Dexie 조회 결과 0건이면 popover 미오픈 (today cell 에
    // is-zero class 미부착되는 mocks 정책 보강). 사용자 의도 — 빈 날짜 클릭 자체 비활성.
    if (rows.length === 0) {
      return { applied: false, reason: 'is_zero_runtime' };
    }
    // 모바일 — 팝오버 대신 캘린더 아래 인라인 카드 (작업지시서 §2). window.renderExpDayInline 은 mocks 가 정의.
    if (win.matchMedia?.('(max-width: 768px)')?.matches && typeof win.renderExpDayInline === 'function') {
      const dowName = dayOfWeekFromMonthDay(monthDay);
      const sum = rows.reduce((s, r) => s + (r.amount_krw || 0), 0);
      const rowsHtml = rows.map((r) => dayRowToHtml(r)).join('');
      win.renderExpDayInline({ monthDay, dowName: dowName || '', sum, rowsHtml, cellEl });
      return { applied: true, count: rows.length, inline: true };
    }
    patchDayPopoverFromRows({ monthDay, rows, doc });
    if (doc) {
      doc.querySelectorAll('.exp-month-day.is-selected').forEach((el) => el.classList.remove('is-selected'));
      if (cellEl && !cellEl.classList.contains('today')) cellEl.classList.add('is-selected');
      const overlay = doc.getElementById('expDayPopoverOverlay');
      if (overlay) {
        overlay.classList.add('is-open');
        overlay.setAttribute('aria-hidden', 'false');
      }
      const popover = doc.getElementById('expDayPopover');
      if (popover) {
        popover.classList.add('is-open');
        popover.setAttribute('aria-hidden', 'false');
      }
    }
    return { applied: true, count: rows.length };
  };
}

// ───────────────────────────────────────────────────────────────────────────
// 별 wave C — openExpSearch Dexie wiring
// mocks today-mac.html L4820-4886 의 가계부 검색 모달이 FIXTURE.expense.txns 만 사용 →
// SPA 가 capture phase input listener 로 mocks renderExpSearchResults closure 차단 +
// Dexie searchExpenses 결과로 body 덮어쓰기.
// ───────────────────────────────────────────────────────────────────────────

/** Dexie row → mocks .exp-popover-row HTML (검색 결과 전용).
 * 검색 모달은 다양한 카테고리 결과 노출되므로 카테고리 라벨이 의미 있음.
 * 카테고리 모달은 별도 함수 (rowToCategoryPopupHtml) 사용 — 같은 카테고리 반복 제거.
 */
export function rowToExpSearchHtml(row) {
  const merchant = escapeHtml(row?.merchant || row?.memo || '');
  const card = escapeHtml(cardLabelFromValue(row?.card, _currentUser?.email) || DEFAULT_CARD_LABEL);
  const category = escapeHtml(toCategoryLabel(row?.category));
  const id = escapeAttr(row?.id || '');
  const recurring = row?.recurring ? REPEAT_SVG : '';
  const onclick = id ? ` onclick="window.openExpenseModal && window.openExpenseModal('edit', '${id}')"` : '';
  return `<div class="exp-popover-row" data-tx-id="${id}"${onclick}><span class="exp-popover-row__cat">${category}</span><span class="exp-popover-row__merchant">${merchant}</span><span class="exp-popover-row__card">${card}${recurring}</span><span class="exp-popover-row__amount">${formatAmount(row?.amount_krw || 0)}</span></div>`;
}

/** Dexie row → 카테고리 popup 전용 row HTML.
 * 카테고리 모달은 한 카테고리 안 결제만 노출하므로 row 마다 카테고리 라벨이 반복돼 노이즈.
 * 첫 column 을 날짜 (MM-DD) 로 교체 — 시간순 정렬과 시각 정합.
 * CSS grid (.exp-popover-row__cat 자리에 날짜) 그대로 활용 — 별도 stylesheet 변경 없음.
 */
export function rowToCategoryPopupHtml(row) {
  const date = isoToMockDate(row?.spent_at);
  const merchant = escapeHtml(row?.merchant || row?.memo || '');
  const card = escapeHtml(cardLabelFromValue(row?.card, _currentUser?.email) || DEFAULT_CARD_LABEL);
  const id = escapeAttr(row?.id || '');
  const recurring = row?.recurring ? REPEAT_SVG : '';
  const onclick = id ? ` onclick="window.openExpenseModal && window.openExpenseModal('edit', '${id}')"` : '';
  return `<div class="exp-popover-row" data-tx-id="${id}"${onclick}><span class="exp-popover-row__cat">${date}</span><span class="exp-popover-row__merchant">${merchant}</span><span class="exp-popover-row__card">${card}${recurring}</span><span class="exp-popover-row__amount">${formatAmount(row?.amount_krw || 0)}</span></div>`;
}

/**
 * Dexie searchExpenses(q) 결과로 #expSearchResults body 덮어쓰기.
 * q 빈 → mocks 의 placeholder 메시지 ("거래 키워드를 입력하세요").
 * 매치 0 → "..."와 일치하는 거래가 없습니다".
 * 매치 N → count 헤더 + 합계 + 행 N개.
 */
export async function renderExpSearchDexie(q, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return false;
  const body = doc.getElementById?.('expSearchResults');
  if (!body) return false;
  const ql = (q || '').trim();
  if (!ql) {
    body.innerHTML = '<div class="exp-search-modal__empty">거래 키워드를 입력하세요</div>';
    return true;
  }
  let rows = [];
  try {
    rows = await Queries.searchExpenses(ql);
  } catch (e) {
    console.warn('[expenses] searchExpenses 실패:', e?.message || e);
  }
  if (!rows.length) {
    body.innerHTML = `<div class="exp-search-modal__empty">"${escapeHtml(ql)}" 와 일치하는 거래가 없습니다</div>`;
    return true;
  }
  const total = rows.reduce((s, r) => s + (r.amount_krw || 0), 0);
  const header = `<div class="exp-search-modal__count">${rows.length}건 · 합계 ${formatAmount(total)}</div>`;
  body.innerHTML = `${header}${rows.map(rowToExpSearchHtml).join('')}`;
  return true;
}

let _expSearchPatched = false;
/**
 * mocks `bindExpSearchInput` 의 input listener (closure FIXTURE 사용) 를 capture phase 로 차단.
 * 추가로 `window.openExpSearch` wrap — 모달 open 직후 빈 placeholder (mocks 가 이미 그림 — 변경 0).
 */
export function patchExpSearchHandlers({
  doc = (typeof document !== 'undefined' ? document : null),
  win = (typeof window !== 'undefined' ? window : null),
} = {}) {
  if (!doc) return false;
  if (_expSearchPatched) return true;
  _expSearchPatched = true;
  doc.addEventListener('input', async (e) => {
    const input = e.target;
    if (!input || input.id !== 'expSearchInput') return;
    e.stopImmediatePropagation();
    await renderExpSearchDexie((input.value || '').trim(), doc);
  }, true);
  return true;
}

/** 테스트 전용 — _expSearchPatched 리셋. */
export function __resetExpSearchPatchState() {
  _expSearchPatched = false;
}

// ───────────────────────────────────────────────────────────────────────────
// Wave 11.6.5 — 카테고리 통계 카드 click → 카테고리 상세 popup
// mocks today-mac.html L3962-3967 의 `window.openCategoryDetail` placeholder 를
// SPA 가 wrap → Dexie 결과로 popup 표시 (mocks `openExpenseFloatingPopup` closure 우회)
// ───────────────────────────────────────────────────────────────────────────

/** 'YYYY-MM' prefix 매치 (spent_at ISO timezone 무관 prefix). */
function spentAtMatchesMonth(spentAt, year, month) {
  if (!spentAt) return false;
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  return String(spentAt).startsWith(ym);
}

/** 'YYYY' prefix 매치 — year-to-date scope. */
function spentAtMatchesYear(spentAt, year) {
  if (!spentAt) return false;
  return String(spentAt).startsWith(`${year}-`);
}

/** 카테고리 normalize — 한글 라벨이든 영문 id 든 동일 키로 비교 가능.
 * 한글 ('온라인쇼핑') → id ('online') 변환 시도. 변환 실패 시 raw 유지.
 */
function normalizeCategoryKey(c) {
  if (!c) return '';
  const asId = Classifier.getCategoryIdByName?.(c);
  return asId || c;
}

/** Dexie 직접 조회 (spent_at 범위) → 카테고리 + 월/년 필터 + 합계. UI render 는 별도.
 * 2026-05-12: 한글 라벨 ↔ 영문 id 양방향 매칭 + scope='year' 옵션 (누적 위젯 클릭용).
 * 이전엔 Queries.searchExpenses(키워드 텍스트 매칭) 사용 → category='online' row 가
 * '온라인쇼핑' 검색에 매칭 안 되는 버그. 직접 listExpensesByRange 사용으로 해소.
 */
export async function fetchCategoryExpenses(category, opts = {}) {
  if (!category) return { rows: [], total: 0 };
  const now = new Date();
  const year = opts.year || now.getFullYear();
  const month = opts.month || (now.getMonth() + 1);
  const scope = opts.scope || 'month';
  let rows = [];
  try {
    if (scope === 'year') {
      const KST_MS = 9 * 60 * 60 * 1000;
      const from = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0) - KST_MS).toISOString();
      const to = new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0) - KST_MS - 1).toISOString();
      rows = await Queries.listExpensesByRange(from, to);
    } else {
      rows = await Queries.listExpensesByMonth(year, month);
    }
  } catch (e) {
    console.warn('[expenses] listExpenses range/month 실패:', e?.message || e);
    return { rows: [], total: 0 };
  }
  const targetKey = normalizeCategoryKey(category);
  const filtered = rows.filter((r) => normalizeCategoryKey(r.category) === targetKey);
  const total = filtered.reduce((s, r) => s + (r.amount_krw || 0), 0);
  return { rows: filtered, total, year, month, scope };
}

/** 카테고리 popup HTML — `.exp-cat-modal-*` 전용 트리 (2026-05-12 신규).
 * scope='year' 면 제목을 "X · YYYY년" 으로 (누적 위젯 클릭 케이스).
 * 기존 .exp-fp-* (가맹점 anchor popup) 와 무관 — viewport 중앙 + 좌우 균등 여백 + 고정 폭.
 */
export function buildCategoryPopupHtml(category, rows, total, opts = {}) {
  const now = new Date();
  const month = opts.month || (now.getMonth() + 1);
  const year = opts.year || now.getFullYear();
  const scope = opts.scope || 'month';
  const title = scope === 'year'
    ? `${escapeHtml(category)} · ${year}년`
    : `${escapeHtml(category)} · ${month}월`;
  if (!rows.length) {
    return `
      <div class="exp-cat-modal-card" role="dialog" aria-modal="true">
        <div class="exp-cat-modal-header">
          <span class="exp-cat-modal-title">${title}</span>
          <button class="exp-cat-modal-close" data-popup-close type="button" aria-label="닫기">×</button>
        </div>
        <div class="exp-cat-modal-body">
          <div class="exp-cat-modal-empty">이 카테고리의 거래가 없습니다.</div>
        </div>
      </div>
    `;
  }
  const list = rows.map(rowToCategoryPopupHtml).join('');
  const summary = `<div class="exp-cat-modal-footer">${rows.length}건 합계 ${formatAmount(total)}</div>`;
  return `
    <div class="exp-cat-modal-card" role="dialog" aria-modal="true">
      <div class="exp-cat-modal-header">
        <span class="exp-cat-modal-title">${title}</span>
        <button class="exp-cat-modal-close" data-popup-close type="button" aria-label="닫기">×</button>
      </div>
      <div class="exp-cat-modal-body">${list}</div>
      ${summary}
    </div>
  `;
}

/** 카테고리 popup 마운트 — overlay + card. close handler 등록. */
export async function openCategoryDetailPopup(category, opts = {}, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || typeof doc.createElement !== 'function') return { ok: false, reason: 'no_doc' };
  if (!category) return { ok: false, reason: 'no_category' };
  // 기존 popup 제거 (idempotent)
  const existing = doc.getElementById('expCategoryPopupOverlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  const { rows, total, year, month, scope } = await fetchCategoryExpenses(category, opts);
  const overlay = doc.createElement('div');
  overlay.id = 'expCategoryPopupOverlay';
  overlay.className = 'exp-cat-modal-overlay';
  overlay.setAttribute('data-category-popup', 'true');
  overlay.innerHTML = buildCategoryPopupHtml(category, rows, total, { year, month, scope });
  doc.body.appendChild(overlay);
  if (overlay.classList && typeof overlay.classList.add === 'function') {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => overlay.classList.add('open'));
    } else {
      overlay.classList.add('open');
    }
  }
  function close() {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    doc.removeEventListener('keydown', onKey);
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) return close();
    if (e.target.closest?.('[data-popup-close]')) close();
  });
  doc.addEventListener('keydown', onKey);
  return { ok: true, count: rows.length };
}

/** Dexie 직접 조회 (brand 매칭) — 카테고리 모달과 동일 패턴. 2026-05-12 Wave 11.8b. */
export async function fetchBrandExpenses(brand, opts = {}) {
  if (!brand) return { rows: [], total: 0 };
  const now = new Date();
  const year = opts.year || now.getFullYear();
  const month = opts.month || (now.getMonth() + 1);
  const scope = opts.scope || 'year';
  let rows = [];
  try {
    if (scope === 'year') {
      const KST_MS = 9 * 60 * 60 * 1000;
      const from = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0) - KST_MS).toISOString();
      const to = new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0) - KST_MS - 1).toISOString();
      rows = await Queries.listExpensesByRange(from, to);
    } else {
      rows = await Queries.listExpensesByMonth(year, month);
    }
  } catch (e) {
    console.warn('[expenses] listExpenses range/month 실패:', e?.message || e);
    return { rows: [], total: 0 };
  }
  const filtered = rows.filter((r) => r.brand === brand || r.merchant === brand);
  const total = filtered.reduce((s, r) => s + (r.amount_krw || 0), 0);
  return { rows: filtered, total, year, month, scope };
}

/** brand popup 마운트 — 카테고리 모달과 동일 .exp-cat-modal-* class 재사용. */
export async function openBrandDetailPopup(brand, opts = {}, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || typeof doc.createElement !== 'function') return { ok: false, reason: 'no_doc' };
  if (!brand) return { ok: false, reason: 'no_brand' };
  const existing = doc.getElementById('expBrandPopupOverlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  const { rows, total, year, month, scope } = await fetchBrandExpenses(brand, opts);
  const title = scope === 'year' ? `${escapeHtml(brand)} · ${year}년` : `${escapeHtml(brand)} · ${month}월`;
  const overlay = doc.createElement('div');
  overlay.id = 'expBrandPopupOverlay';
  overlay.className = 'exp-cat-modal-overlay';
  overlay.setAttribute('data-brand-popup', 'true');
  const body = rows.length
    ? `<div class="exp-cat-modal-body">${rows.map(rowToCategoryPopupHtml).join('')}</div><div class="exp-cat-modal-footer">${rows.length}건 합계 ${formatAmount(total)}</div>`
    : `<div class="exp-cat-modal-body"><div class="exp-cat-modal-empty">내역이 없습니다</div></div>`;
  overlay.innerHTML = `
    <div class="exp-cat-modal-card" role="dialog" aria-modal="true">
      <div class="exp-cat-modal-header">
        <span class="exp-cat-modal-title">${title}</span>
        <button class="exp-cat-modal-close" data-popup-close type="button" aria-label="닫기">×</button>
      </div>
      ${body}
    </div>
  `;
  doc.body.appendChild(overlay);
  if (overlay.classList?.add) {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => overlay.classList.add('open'));
    else overlay.classList.add('open');
  }
  const close = () => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    doc.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) return close();
    if (e.target.closest?.('[data-popup-close]')) close();
  });
  doc.addEventListener('keydown', onKey);
  return { ok: true, count: rows.length };
}

let _merchantDetailPatched = false;
/** mocks `window.openMerchantDetail` wrap — Dexie 결과로 brand popup 표시. */
export function patchOpenMerchantDetailHandler({
  win = (typeof window !== 'undefined' ? window : null),
  doc = (typeof document !== 'undefined' ? document : null),
} = {}) {
  if (!win) return false;
  if (_merchantDetailPatched) return true;
  _merchantDetailPatched = true;
  win.openMerchantDetail = function patchedOpenMerchantDetail(brand, event) {
    if (event?.stopPropagation) event.stopPropagation();
    const viewedYear = typeof _activeMonthKey === 'string' && /^\d{4}-\d{2}$/.test(_activeMonthKey)
      ? Number(_activeMonthKey.slice(0, 4))
      : undefined;
    openBrandDetailPopup(brand, { scope: 'year', ...(viewedYear ? { year: viewedYear } : {}) }, doc).catch((e) =>
      console.warn('[expenses] openBrandDetailPopup 실패:', e?.message || e),
    );
  };
  return true;
}
export function __resetMerchantDetailPatchState() { _merchantDetailPatched = false; }

let _categoryDetailPatched = false;
/** mocks `window.openCategoryDetail` wrap — Dexie 결과로 popup 표시. */
export function patchOpenCategoryDetailHandler({
  win = (typeof window !== 'undefined' ? window : null),
  doc = (typeof document !== 'undefined' ? document : null),
} = {}) {
  if (!win) return false;
  if (_categoryDetailPatched) return true;
  _categoryDetailPatched = true;
  win.openCategoryDetail = function patchedOpenCategoryDetail(cat, event) {
    if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
    const viewedYear = typeof _activeMonthKey === 'string' && /^\d{4}-\d{2}$/.test(_activeMonthKey)
      ? Number(_activeMonthKey.slice(0, 4))
      : undefined;
    openCategoryDetailPopup(cat, { scope: 'year', ...(viewedYear ? { year: viewedYear } : {}) }, doc).catch((e) =>
      console.warn('[expenses] openCategoryDetailPopup 실패:', e?.message || e),
    );
  };
  return true;
}

/** 테스트 전용 — _categoryDetailPatched 리셋. */
export function __resetCategoryDetailPatchState() {
  _categoryDetailPatched = false;
}

// ───────────────────────────────────────────────────────────────────────────
// public API
// ───────────────────────────────────────────────────────────────────────────

export function mountExpensesView(user) {
  if (!user?.id) return;
  _currentUser = user;
  if (typeof document === 'undefined') return; // node (vitest) 환경 — DOM 작업 skip
  patchExpenseModalHandlers();
  patchDayPopoverHandlers();
  patchExpSearchHandlers();
  patchOpenCategoryDetailHandler();
  patchOpenMerchantDetailHandler();
  patchPasteExpenseSMSHandler();
  rebuildExpModalCatGrid();
  renderCardPopoverOptions(user.email);
  installExpRowClickHandler();
  injectExpensePopupStyles();
  observeCategoryChange(handleCategoryActive);
  installExpenseCategoryClickHandler();
  bindMonthNavHandlers();
  bindStatsTabHandler();
  refreshSidebarExpenseTotal();
  // ingest gap 배너 UI 제거 (2026-06-03, 소연 미관) — 자동수집 끊김 감지는 서버 cron 으로 이관.
  // Realtime listener — expense 변경 시 사이드바 + 활성 카테고리 화면 자동 갱신
  if (_realtimeUnregister) _realtimeUnregister();
  _realtimeUnregister = Sync.onRealtimeChange((payload) => {
    handleRealtimeExpenseChange(payload).catch((e) =>
      console.warn('[expenses] realtime handler 실패:', e?.message || e),
    );
  });
}

export async function handleRealtimeExpenseChange(payload, doc = document) {
  if (!payload || payload.table !== 'today_expenses') {
    return { applied: false, reason: 'table_mismatch' };
  }
  try { await refreshSidebarExpenseTotal(doc); } catch (_) {}
  if (getCurrentKind(doc) === 'expense') {
    await refreshExpenseView(doc);
    return { applied: true, reason: 'rerendered' };
  }
  return { applied: true, reason: 'sidebar_only' };
}

/**
 * 사이드바 가계부 항목의 .meta 를 현재 월 총액으로 갱신.
 * spec today-app-spec.md:514 — "사이드바 가계부 간략 위젯 — 월간 총액만".
 * mocks 의 하드코딩 "1,284,500 원" 를 실 데이터로 덮어쓴다. 미반영 시 fixture 박제로 표시됨.
 */
export async function refreshSidebarExpenseTotal(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return;
  const meta = doc.querySelector('.sb__item[data-category="expense"] .meta');
  if (!meta) return;
  try {
    const now = new Date();
    const total = await Queries.sumExpensesMonth(now.getFullYear(), now.getMonth() + 1);
    meta.textContent = (total || 0).toLocaleString('ko-KR');   // 시안 06 — 숫자만 ('원' 없음)
  } catch (e) {
    console.warn('[expenses] refreshSidebarExpenseTotal 실패', e?.message || e);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Ingest gap reference — server monitor uses the same family/provenance rules.
// Public workflow logs only counts; actual warnings go to private subscribed devices.
// ───────────────────────────────────────────────────────────────────────────
export async function detectIngestGapCards(now = new Date()) {
  try {
    const rows = await Queries.listExpensesByRange('1970-01-01T00:00:00.000Z', now.toISOString());
    return detectIngestGaps(rows, now).map((gap) => ({
      card: gap.card, lastSpentAt: gap.lastAutoAt, count: gap.autoCount, txCount: gap.txCount,
    }));
  } catch (e) {
    console.warn('[expenses] ingest gap query 실패:', e?.message || e);
    return [];
  }
}

// Wave 11.6.6 — popover/popup row 클릭 → 지출 수정 모달 통합 wiring.
// 캘린더 popover (.exp-popover-row[data-tx-id], rowToPopoverHtml) +
// 카테고리 popup / 검색 모달 (.exp-popover-row[data-tx-id], rowToExpSearchHtml) 양쪽 처리.
let _expRowClickInstalled = false;
function installExpRowClickHandler() {
  if (_expRowClickInstalled) return;
  if (typeof document === 'undefined') return;
  _expRowClickInstalled = true;
  document.addEventListener('click', (e) => {
    // Wave 11.6.9 — 히어로/연중누적 모달 (.exp-fp-body .expense-row[data-tx-id]) 도 매치 (T5).
    const row = e.target?.closest?.('.exp-popover-row[data-tx-id], .exp-fp-body .expense-row[data-tx-id]');
    if (!row) return;
    const txId = row.dataset?.txId;
    if (!txId) return;
    e.preventDefault();
    e.stopPropagation();
    // 어느 컨테이너 안인지 판단 + close
    const dayOverlay = document.getElementById('expDayPopoverOverlay');
    if (dayOverlay && dayOverlay.contains(row)) {
      dayOverlay.classList.remove('is-open');
      dayOverlay.setAttribute('aria-hidden', 'true');
      const popover = document.getElementById('expDayPopover');
      if (popover) {
        popover.classList.remove('is-open');
        popover.setAttribute('aria-hidden', 'true');
      }
    }
    const catOverlay = document.getElementById('expCategoryPopupOverlay');
    if (catOverlay && catOverlay.contains(row) && catOverlay.parentNode) {
      catOverlay.parentNode.removeChild(catOverlay);
    }
    const searchOverlay = document.getElementById('expSearchModalOverlay') || document.querySelector('.exp-search-modal__overlay, [data-exp-search-overlay]');
    if (searchOverlay && searchOverlay.contains?.(row)) {
      searchOverlay.classList?.remove?.('is-open');
      searchOverlay.setAttribute?.('aria-hidden', 'true');
    }
    // Wave 11.6.9 — 히어로/연중누적 모달 (`#expFloatingPopupOverlay`) close
    const fpOverlay = document.getElementById('expFloatingPopupOverlay');
    if (fpOverlay && fpOverlay.contains(row) && typeof window.closeExpenseFloatingPopup === 'function') {
      window.closeExpenseFloatingPopup();
    }
    // openExpenseModal monkey-patch (patchExpenseModalHandlers) 가 mode='edit' + Dexie row 로 진입
    if (typeof window !== 'undefined' && typeof window.openExpenseModal === 'function') {
      Promise.resolve(window.openExpenseModal('edit', txId)).catch((err) =>
        console.warn('[expenses] popover row → openExpenseModal 실패:', err?.message || err),
      );
    }
  }, true);
}

// Wave 11.6.9 (이전 11.6.8b/11.6.6) — 모달 케이스 (캘린더/히어로/연중누적 popup) 합계 위 구분선 제거.
// 사용자 의도: row 사이 border 0 + 합계 footer/summary 위에도 border 0 (모달은 컴팩트 시각).
// 적용 범위: 카테고리 popup (.exp-fp-popup--category) + 일반 가맹점 popup (.exp-fp-popup) + 캘린더 popover (.exp-day-detail.is-popover).
// `.exp-day-detail` 는 mocks 상 `is-popover` 상태로만 사용 (메인 view 미사용) → 안전.
let _expensePopupStylesInjected = false;
function injectExpensePopupStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  if (_expensePopupStylesInjected) return;
  if (!doc) return;
  if (doc.getElementById('today-exp-popup-styles')) {
    _expensePopupStylesInjected = true;
    return;
  }
  const style = doc.createElement('style');
  style.id = 'today-exp-popup-styles';
  style.textContent = `
    /* row 사이 border 제거 (Wave 11.6.8b 유지) */
    .exp-fp-body .expense-row,
    .exp-fp-body .expense-row:not(:last-child),
    .exp-fp-popup .exp-popover-row,
    .exp-fp-popup .exp-popover-row:not(:last-child),
    .exp-day-detail .exp-popover-row,
    .exp-day-detail .exp-popover-row:not(:last-child) { border-bottom: 0; }
    /* Wave 11.6.9 — 합계 (footer/summary) 위 border-top 제거 (사용자 요구: 모달 컴팩트) */
    .exp-fp-footer,
    .exp-day-detail__foot { border-top: 0; }
    .exp-fp-popup--category .exp-popover-row { cursor: pointer; }
    .exp-fp-popup--category .exp-popover-row:hover { background: var(--hover-bg, oklch(97.6% 0.006 60)); }
    .exp-fp-popup--category .exp-fp-summary {
      border-top: 0;
      padding-top: 8px;
      margin-top: 4px;
      font-weight: 500;
    }
    /* popover row 클릭 가능 시각 (Wave 11.6.6 B2/B4) */
    .exp-day-detail .exp-popover-row[data-tx-id] { cursor: pointer; }
    .exp-day-detail .exp-popover-row[data-tx-id]:hover { background: var(--hover-bg, oklch(97.6% 0.006 60)); }
    /* Wave 11.6.9 — 히어로/연중누적 모달 row 클릭 가능 (T5 wiring) */
    .exp-fp-body .expense-row[data-tx-id] { cursor: pointer; }
    .exp-fp-body .expense-row[data-tx-id]:hover { background: var(--hover-bg, oklch(97.6% 0.006 60)); }
  `;
  doc.head.appendChild(style);
  _expensePopupStylesInjected = true;
}

export function rebindCategoryObserver() {
  if (_onCategoryChange) observeCategoryChange(_onCategoryChange);
}

export const Expenses = {
  mountExpensesView,
  rebindCategoryObserver,
  refreshSidebarExpenseTotal,
  handleRealtimeExpenseChange,
  // 어댑터
  formatAmount,
  isoToMockDate,
  rowToMockTx,
  dailyTotalsFromRows,
  summarizeMonth,
  escapeHtml,
  formatManwon,
  rankMerchantsByMonth,
  escapeAttr,
  // DOM 패치
  renderExpenseRecentsFromRows,
  patchHeadlineFromRows,
  patchCalendarFromRows,
  quantileTier,
  renderTimelineFromRows,
  patchRailFromRows,
  patchFeedMiniStats,
  patchRankSectionFromRows,
  patchStatsCategoryBars,
  clearExpensesFixture,
  rebuildCalendarGrid,
  loadAndRenderMonth,
  refreshExpenseView,
  patchMonthlyTrendChart,
  patchCumulativeFromHistory,
  toCategoryLabel,
  // Wave 11.6.4b — modal
  datetimeLocalToIso,
  isoToDatetimeLocal,
  extractExpenseFromForm,
  populateExpenseForm,
  validateExpenseForm,
  saveExpenseFromForm,
  deleteExpenseFromForm,
  patchExpenseModalHandlers,
  // Wave 11.6.3.2 — 일자 popover
  rowToPopoverHtml,
  monthDayToIsoDate,
  dayOfWeekFromMonthDay,
  patchDayPopoverFromRows,
  patchDayPopoverHandlers,
  // 별 wave C — openExpSearch Dexie wiring
  rowToExpSearchHtml,
  renderExpSearchDexie,
  patchExpSearchHandlers,
  // Wave 11.6.5 — 카테고리 통계 카드 popup
  fetchCategoryExpenses,
  buildCategoryPopupHtml,
  openCategoryDetailPopup,
  // 2026-05-12 — 카테고리 popup 전용 row template (날짜 노출, 카테고리 라벨 제거)
  rowToCategoryPopupHtml,
  patchOpenCategoryDetailHandler,
  // 2026-05-12 Wave 11.8b/c/e — brand 모달 + picker rebuild + SMS paste
  fetchBrandExpenses,
  openBrandDetailPopup,
  patchOpenMerchantDetailHandler,
  rebuildExpModalCatGrid,
  patchPasteExpenseSMSHandler,
  // 2026-05-26 — ingest 갭 배너 (소연 신한 사고 재발 방지)
  detectIngestGapCards,
};

if (typeof window !== 'undefined') {
  window.todayExpenses = Expenses;
}

export default Expenses;
