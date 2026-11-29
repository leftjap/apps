/**
 * 글쓰기 띠 한 줄 · 최근 7일 창의 문구와 HTML — 순수 모듈 (DOM·DB 없음, 단위 테스트 대상).
 *
 * 숫자는 부르는 쪽(writingTime.js)이 SidebarCal 집계로 만들어 넘긴다.
 *  - day 모델: { key, date, sheets, seconds, rows: [{ id, title, kindLabel, sheets }] }
 *  - key 형식은 sidebarCal.localDayKey 와 같다 ('YYYY-M-D', 0 채움 없음).
 * HTML 에 들어가는 사용자 글(제목)은 escapeHtml 을 거친다. 나머지는 상수·숫자.
 */
import { fmtSheets, josa, nextTarget, round1, writerProgress } from './writerScale.js';
import { formatDuration } from './writingClock.js';

const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];

export function dayKeyOf(d) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 숫자만 mono 굵게 — 「6.2」→ <b>6.2</b>. */
const n = (v) => `<b>${v}</b>`;

/** 「42분」「2시간 52분」 → 숫자만 <b>. */
function durHtml(seconds) {
  return formatDuration(seconds).replace(/\d+/g, (m) => n(m));
}

function signed(value, fmt) {
  if (value === 0) return fmt(0);
  return `${value > 0 ? '+' : '−'}${fmt(Math.abs(value))}`;
}

// ───────────────────────────────────────────────────────────────────────────
// 한 줄 (#writeStripText)
// ───────────────────────────────────────────────────────────────────────────

/**
 * 띠 한 줄 HTML.
 *  - 「오늘 6.2매 · 42분 · 성석제까지 1.8매」
 *  - 넘는 순간(justPassed = 방금 넘은 작가 이름): 「… · 성석제를 넘었습니다 · 이기호까지 1.9매」
 *  - 25매 넘김: 「… · 내 최고 31.2매까지 5.4매」 / 「… · 스티븐 킹보다 0.8매 더」 / 「… · 오늘이 내 최고 기록」
 */
export function statusHtml({ sheets, seconds, best = 0, justPassed = '' }) {
  const head = `오늘 ${n(fmtSheets(sheets))}매 · ${durHtml(seconds)}`;
  const t = nextTarget(sheets, best);
  let tail;
  if (t.kind === 'writer' || t.kind === 'best') {
    const label = t.kind === 'best' ? `내 최고 ${fmtSheets(t.sheets)}매` : t.name;
    tail = justPassed
      ? `<span class="ws-hi">${justPassed}${josa(justPassed, '을', '를')} 넘었습니다</span> · ${label}까지 ${n(fmtSheets(t.remaining))}매`
      : `<em>${label}</em>까지 <b class="ws-hi">${fmtSheets(t.remaining)}</b>매`;
  } else if (justPassed) {
    tail = `<span class="ws-hi">${justPassed}${josa(justPassed, '을', '를')} 넘었습니다</span>`;
  } else if (t.isBest) {
    tail = '<span class="ws-hi">오늘이 내 최고 기록</span>';
  } else {
    tail = `${t.reached.name}보다 ${n(fmtSheets(t.over))}매 더`;
  }
  return `${head} · ${tail}`;
}

/** 화면 읽기용 한 문장. */
export function statusAria({ sheets, seconds, best = 0 }) {
  const head = `오늘 ${fmtSheets(sheets)}매, ${formatDuration(seconds)}.`;
  const t = nextTarget(sheets, best);
  let tail;
  if (t.kind === 'writer') {
    tail = t.reached
      ? `${t.reached.name}${josa(t.reached.name, '을', '를')} 넘었고 ${t.name}까지 ${fmtSheets(t.remaining)}매 남았습니다.`
      : `${t.name}까지 ${fmtSheets(t.remaining)}매 남았습니다.`;
  } else if (t.kind === 'best') {
    tail = `스티븐 킹을 넘었고 내 최고 ${fmtSheets(t.sheets)}매까지 ${fmtSheets(t.remaining)}매 남았습니다.`;
  } else if (t.isBest) {
    tail = '오늘이 내 최고 기록입니다.';
  } else {
    tail = `스티븐 킹보다 ${fmtSheets(t.over)}매 더 썼습니다.`;
  }
  return `${head} ${tail} 눌러서 최근 7일 보기`;
}

// ───────────────────────────────────────────────────────────────────────────
// 최근 7일 창 (#sbCalDayPopover 의 .expense-list 안)
// ───────────────────────────────────────────────────────────────────────────

/** 오늘을 뺀, 오늘 이전 날짜들의 최대 매수. days: [{ key, date, sheets }] 아무 순서. */
export function bestBefore(allDays, today) {
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  let best = 0;
  for (const d of allDays) {
    if (d.date.getTime() < t0 && d.sheets > best) best = d.sheets;
  }
  return round1(best);
}

/** 어제보다 앞선 날 중 가장 최근에 쓴 날 (없으면 null). */
export function lastWrittenBefore(allDays, yesterday) {
  const y0 = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate()).getTime();
  let last = null;
  for (const d of allDays) {
    if (d.sheets > 0 && d.date.getTime() < y0 && (!last || d.date > last.date)) last = d;
  }
  return last;
}

function deltaHtml(today, other) {
  const ds = round1(today.sheets - other.sheets);
  const dm = Math.floor(today.seconds / 60) - Math.floor(other.seconds / 60);
  const b = (v) => (v > 0 ? '<b class="ws-up">' : '<b>'); // 같거나 줄었으면 기본 색(--ink-2)
  return `${b(ds)}${signed(ds, fmtSheets)}매</b> · `
    + `${b(dm)}${signed(dm, (m) => formatDuration(m * 60))}</b>`;
}

/** 날짜 이름 — 2~6일 전은 「금요일」, 그보다 멀면 「11월 3일」. */
function farDayName(date, today) {
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const diff = Math.round((t0 - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86400000);
  return diff <= 6 ? `${DOW_KO[date.getDay()]}요일` : `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/** 「어제와 비교」 한 문장. */
export function compareHtml({ today, yesterday, last, now }) {
  const head = '<strong>어제와 비교</strong> · ';
  if (yesterday.sheets > 0) {
    return `${head}어제(${n(fmtSheets(yesterday.sheets))}매 · ${durHtml(yesterday.seconds)})보다 ${deltaHtml(today, yesterday)}`;
  }
  if (!last) return `${head}어제는 쉬었습니다.`;
  return `${head}어제는 쉬었습니다. 마지막으로 쓴 ${farDayName(last.date, now)}(${n(fmtSheets(last.sheets))}매 · ${durHtml(last.seconds)})보다 ${deltaHtml(today, last)}`;
}

/** 7일 막대 그림의 점선 둘 — 오늘 넘은 눈금(옅게)과 다음 목표(진하게). */
export function chartRefs(sheets, best = 0) {
  const t = nextTarget(sheets, best);
  const refs = [];
  if (t.reached) refs.push({ name: t.reached.name, sheets: t.reached.sheets, strong: false });
  if (t.kind === 'writer' || t.kind === 'best') refs.push({ name: t.name, sheets: t.sheets, strong: true });
  return refs;
}

const PLOT_H = 120; // 막대 그림 높이(px)

/**
 * 창 안쪽 HTML.
 * @param days 최근 7일, 오늘이 [0] (writingTime.openStats 가 만든 순서)
 * @param selectedKey 선택한 날 (기본 오늘)
 */
export function popoverHtml({ days, selectedKey, best = 0, last = null, now }) {
  const [today, yesterday] = days;
  const t = nextTarget(today.sheets, best);
  let lead;
  if (t.kind === 'writer' || t.kind === 'best') {
    const label = t.kind === 'best' ? `내 최고 ${fmtSheets(t.sheets)}매` : t.name;
    lead = `${t.reached ? `${t.reached.name} 넘음 · ` : ''}<em>${label}</em>까지 ${n(fmtSheets(t.remaining))}매`;
  } else {
    lead = t.isBest ? '스티븐 킹 넘음 · <em>오늘이 내 최고 기록</em>' : `스티븐 킹보다 ${n(fmtSheets(t.over))}매 더`;
  }

  const refs = chartRefs(today.sheets, best);
  const maxDay = Math.max(...days.map((d) => d.sheets));
  const top = Math.max(maxDay, ...refs.map((r) => r.sheets), 1) * 1.15;
  const y = (s) => Math.round(PLOT_H - (s / top) * PLOT_H);
  const refHtml = refs.map((r) => `
      <div class="ws-pop__ref${r.strong ? ' is-strong' : ''}" style="top:${y(r.sheets)}px">
        <span>${r.name} <i>${fmtSheets(r.sheets)}</i></span>
      </div>`).join('');

  const cols = [...days].reverse().map((d) => {
    const isSel = d.key === selectedKey;
    const isToday = d === today;
    const label = isToday ? '오늘' : DOW_KO[d.date.getDay()];
    const h = d.sheets > 0 ? Math.max(3, Math.round((d.sheets / top) * PLOT_H)) : 0;
    const aria = `${d.date.getMonth() + 1}월 ${d.date.getDate()}일 ${DOW_KO[d.date.getDay()]}요일 ${d.sheets > 0 ? `${fmtSheets(d.sheets)}매` : '쉼'}`;
    return `
      <button type="button" class="ws-pop__col${d.sheets > 0 ? ' has-value' : ''}${isSel ? ' is-selected' : ''}" data-ws-day="${d.key}" aria-pressed="${isSel}" aria-label="${aria}">
        <span class="ws-pop__bar-slot">${h ? `<span class="ws-pop__bar" style="height:${h}px"></span>` : ''}</span>
        <span class="ws-pop__dow">${label}</span>
        <span class="ws-pop__val">${d.sheets > 0 ? fmtSheets(d.sheets) : '쉼'}</span>
      </button>`;
  }).join('');

  const sel = days.find((d) => d.key === selectedKey) || today;
  const selName = sel === today ? '오늘'
    : `${sel.date.getMonth() + 1}월 ${sel.date.getDate()}일 ${DOW_KO[sel.date.getDay()]}`;
  const selWriter = writerProgress(sel.sheets).reached?.name || '';
  const dayLine = sel.sheets > 0
    ? `${selName} · ${fmtSheets(sel.sheets)}매 · ${formatDuration(sel.seconds)}${selWriter ? ` · ${selWriter}` : ''}`
    : `${selName} · 쉼`;
  const rows = (sel.rows || []).map((r) => `
      <div class="exp-day-row" data-cal-entry-id="${escapeHtml(r.id)}">
        <div class="exp-day-row__body">
          <div class="exp-day-row__merchant">${escapeHtml(r.title || '제목 없음')}</div>
          <div class="exp-day-row__meta">${escapeHtml(r.kindLabel || '')}</div>
        </div>
        <div class="exp-day-row__amt">${fmtSheets(r.sheets)}매</div>
      </div>`).join('');

  return `
    <div class="ws-pop">
      <p class="ws-pop__lead">${lead}</p>
      <p class="ws-pop__cmp">${compareHtml({ today, yesterday, last, now })}</p>
      <div class="ws-pop__label">최근 7일</div>
      <div class="ws-pop__chart" role="group" aria-label="최근 7일 매수">
        <div class="ws-pop__refs" aria-hidden="true">${refHtml}</div>
        <div class="ws-pop__cols">${cols}</div>
      </div>
      <div class="ws-pop__day" aria-live="polite">${dayLine}</div>
      <div class="ws-pop__rows">${rows}</div>
    </div>`;
}
