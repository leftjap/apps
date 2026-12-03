/**
 * 글쓰기 시간 — DOM 이벤트 → writingClock 규칙 → Dexie 저장, 그리고 작가 눈금 띠·팝오버.
 *
 *  - 글 화면: #mainView article.doc 가 있고 읽기 전용이 아니며 가계부·매핑 화면이 아닐 때.
 *  - 창이 앞에 있는지: visibilitychange + window blur/focus (Mac 에서 다른 앱으로 가면
 *    visibilitychange 가 뜨지 않는다). pagehide·숨김 시 바로 저장.
 *  - 쌓인 시간은 1분마다 Dexie 에 저장(Queries.addWritingSeconds) → 기존 동기화 경로로 업로드.
 *  - 띠·팝오버·달력은 공통 집계를 쓰고, 지금 열린 글의 오늘 분량은 저장 전에도 화면을 따라 센다.
 *  - 본문 자는 writerRuler.js, 한 줄·창 문구는 writingStats.js.
 */
import { Queries } from '../db/queries.js';
import {
  createClock, onInput, setWriting, setFront, advance, drain, restore, formatDuration, isoDay,
} from './writingClock.js';
import { fmtSheets, writerProgress } from './writerScale.js';
import { CAL_KINDS, getCurrentKind } from './entries.js';
import { charCount, charsToSheets, countedChars, charsBeforeDay } from './entryVolume.js';
import { SidebarCal, calendarKind, localDayKey, KIND_LABEL } from './sidebarCal.js';
import { renderRuler, clearRuler, charAt } from './writerRuler.js';
import { statusHtml, statusAria, popoverHtml, bestBefore, lastWrittenBefore } from './writingStats.js';

const DEVICE_KEY = 'todayWritingDeviceId';
const COUNTED_UNTIL_KEY = 'todayWritingCountedUntil'; // 같은 기기 탭들이 함께 쓰는 「여기까지 셌다」 시각
const SAVE_EVERY_MS = 60 * 1000;
const INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel', 'scroll', 'touchstart'];
const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];
const JUST_MS = 4000;     // 「○○를 넘었습니다」 보이는 시간
const INPUT_DEBOUNCE_MS = 250;

let _user = null;
let _clock = createClock();
let _deviceId = null;
let _db = null; // mount 때의 사용자 DB — 계정 전환 중 다른 DB 에 쓰지 않게
let _countedUntil = -Infinity; // localStorage 를 못 쓸 때 대신
let _writing = false;
let _installed = false;
let _seenArticle = null;  // 「넘는 순간」 기준 — 글(article 요소)이나 날짜가 바뀌면 새로 잡는다.
let _seenDay = '';        //   새 글의 첫 저장(id 만 바뀜)은 같은 글로 본다
let _lastReached = null;  // 이 글에서 마지막으로 본 도달 작가 매수 (null = 아직 안 그림)
let _just = null;         // { sheets, name, until } 방금 넘은 작가
let _justTimer = 0;
let _typed = false;      // 지난 그리기 뒤 이 글 본문에 타자가 있었는지 (넘는 순간은 타자로 넘을 때만)
let _inputTimer = 0;

// ───────────────────────────────────────────────────────────────────────────
// 순수 로직
// ───────────────────────────────────────────────────────────────────────────

export function isWritingView(doc = document) {
  const cls = doc.body?.classList;
  if (!cls || cls.contains('is-expense') || cls.contains('is-admin')) return false;
  const art = doc.querySelector('#mainView article.doc');
  return !!art && art.dataset.readOnly !== '1';
}

function getDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch (_) {
    return _deviceId || crypto.randomUUID(); // 저장소를 못 쓰면 이 세션 동안만 같은 값
  }
}

/**
 * 쌓인 시간을 저장. 쌓은 계정(clock.userId)과 저장 시점 계정이 다르면 버리고,
 * 쓰기에 실패하면 아직 못 쓴 만큼을 시계에 되돌린 뒤 에러를 다시 던진다.
 */
export async function saveClock(clock, userId, add) {
  const rows = drain(clock);
  if (!rows.length || !userId || clock.userId !== userId) return;
  for (let i = 0; i < rows.length; i++) {
    try {
      await add(rows[i]);
    } catch (e) {
      restore(clock, rows.slice(i));
      throw e;
    }
  }
}

function readCountedUntil() {
  try {
    const v = Number(localStorage.getItem(COUNTED_UNTIL_KEY));
    return v > 0 ? Math.max(v, _countedUntil) : _countedUntil;
  } catch (_) {
    return _countedUntil;
  }
}

/** 시계 함수 호출 — 기기 공용 countedUntil 을 넘기고, 올라간 값을 다시 적는다. */
function step(fn, ...args) {
  const before = readCountedUntil();
  const after = fn(_clock, ...args, before);
  if (after > before) {
    _countedUntil = after;
    try { localStorage.setItem(COUNTED_UNTIL_KEY, String(after)); } catch (_) { /* 메모리 값으로 대신 */ }
  }
}

/** 집계 → 날짜 모델 { key, date, sheets, seconds, rows }. */
function dayModel(date, agg, secs) {
  const key = localDayKey(date);
  const slot = agg.get(key);
  return {
    key,
    date,
    sheets: charsToSheets(slot?.chars || 0),
    seconds: secs.get(key) || 0,
    rows: (slot?.rows || []).map((r) => ({
      id: r.id, title: r.title, kindLabel: KIND_LABEL[r.kind] || r.kind, sheets: charsToSheets(slot.rowChars.get(r.id)),
    })),
  };
}

/**
 * 오늘 글자수 — 지금 열린 글의 저장된 오늘 분량을 화면의 오늘 분량으로 바꾼다.
 * @returns {{ todayChars, docChars, isTodayDoc, article, body }}
 */
export function liveToday(doc, { agg, rows }, now = new Date(), newDocDays = _newDocDays) {
  const todayKey = localDayKey(now);
  const slot = agg.get(todayKey);
  const base = slot?.chars || 0;
  const article = doc.querySelector('#mainView article.doc');
  const body = article?.querySelector('.doc__body') || null;
  const id = article?.dataset.entryId || '';
  const kind = calendarKind(getCurrentKind(doc));
  const saved = rows.get(id);
  const isNew = !!body && CAL_KINDS.includes(kind)
    && (!id || id.startsWith('new-') || (!saved && newDocDays.get(id) === todayKey));
  const isTodayDoc = !!body && CAL_KINDS.includes(kind) && article.dataset.readOnly !== '1' && (!!saved || isNew);
  if (!isTodayDoc) return { todayChars: base, docChars: 0, skipChars: 0, isTodayDoc: false, article, body };
  const domChars = charCount(body.innerHTML);
  const inKind = !saved?.kind || calendarKind(saved.kind) === kind;
  const before = saved ? charsBeforeDay(saved, isoDay(now)) : 0;
  const docChars = inKind ? Math.max(0, countedChars({ content: body.innerHTML, meta: saved?.meta }) - before) : 0;
  return {
    todayChars: base - (slot?.rowChars.get(id) || 0) + docChars,
    docChars, skipChars: domChars - docChars, isTodayDoc, article, body,
  };
}

/**
 * 넘는 순간 (순수) — 이 글에서 타자로 작가를 넘었을 때만 알리고, 그 아래로 내려가면 지운다.
 * @param prev { lastReached: number|null, just: {sheets,name,until}|null }
 * @param o { reached, typed: 지난 그리기 뒤 이 글에 타자가 있었는지, other: 앞선(다른 글) 글자수,
 *            tracking: 이 글이 오늘 집계에 드는지, now }
 */
export function stepJust(prev, { reached, typed, other, tracking, now }) {
  const r = reached?.sheets || 0;
  let just = prev.just && prev.just.until > now && r >= prev.just.sheets ? prev.just : null;
  if (tracking && prev.lastReached != null && typed && r > prev.lastReached && charAt(r, other) > 0) {
    just = { sheets: r, name: reached.name, until: now + JUST_MS };
  }
  // 오늘 글로 확인되기 전(앱 시작 때 집계가 늦게 오는 동안 등)에는 기준을 잡지 않는다
  return { lastReached: tracking ? r : null, just };
}

/** 집계의 모든 날 → [{ key, date, sheets, seconds }] (글 목록 없이 — 최고 기록·마지막으로 쓴 날 찾기용). */
function allDays(agg, secs) {
  return [...agg.entries()].map(([key, slot]) => {
    const [y, m, d] = key.split('-').map(Number);
    return { key, date: new Date(y, m - 1, d), sheets: charsToSheets(slot.chars || 0), seconds: secs.get(key) || 0 };
  });
}

// ───────────────────────────────────────────────────────────────────────────
// 저장
// ───────────────────────────────────────────────────────────────────────────

async function save() {
  step(advance, Date.now());
  const userId = _db && globalThis.todayDB === _db ? _user?.id : null;
  try {
    await saveClock(_clock, userId, (r) => Queries.addWritingSeconds(userId, _deviceId, r.day, r.seconds));
  } catch (e) {
    console.warn('[writingTime] 저장 실패:', e?.message || e);
    return;
  }
  SidebarCal.refresh?.()?.catch?.(() => {});
}

/** 로그아웃 — DB 가 닫히기 전에 저장하고 시계를 멈춘다 (Auth.registerOnSignOut 으로 main.js 가 등록). */
export async function stopWritingTime() {
  await save();
  _user = null;
  _db = null;
  _clock = createClock();
}

function isFront() {
  return document.visibilityState === 'visible'
    && (typeof document.hasFocus !== 'function' || document.hasFocus());
}

/** 타자·본문 변경을 모아 250ms 뒤 한 번 그림. */
function scheduleRender() {
  clearTimeout(_inputTimer);
  _inputTimer = setTimeout(() => render(), INPUT_DEBOUNCE_MS);
}

let _articleSeen = null;
let _idSeen = '';
let _kindSeen = '';
/** 이 세션에서 새 글(new-…)로 시작해 저장된 글 id → 만든 날 key. 집계가 따라오기 전에도 오늘 글로 본다. */
const _newDocDays = new Map();

/** 글 화면 열림·닫힘·다른 글로 바뀜 → 시계와 한 줄·본문 자 갱신. 자기 층(.writer-ruler) 변경에는 반응하지 않는다. */
function syncWriting() {
  const on = isWritingView();
  step(setWriting, on, Date.now());
  const art = document.querySelector('#mainView article.doc');
  const id = art?.dataset.entryId || '';
  const kind = art?.dataset.entryKind || '';
  // 새 글의 첫 저장 — 같은 article 의 id 가 new-… 에서 진짜 id 로 바뀜
  if (art && art === _articleSeen && _idSeen.startsWith('new-') && id && !id.startsWith('new-')) {
    _newDocDays.set(id, localDayKey(new Date()));
  }
  if (on !== _writing || art !== _articleSeen || id !== _idSeen || kind !== _kindSeen) {
    _writing = on;
    _articleSeen = art;
    _idSeen = id;
    _kindSeen = kind;
    render();
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 띠 · 팝오버
// ───────────────────────────────────────────────────────────────────────────

/** 한 줄·본문 자 다시 그리기 — sidebarCal.refresh 끝에서도 불린다 (globalThis.todayWritingTime.render). */
export function render(doc = (typeof document !== 'undefined' ? document : null)) {
  const strip = doc?.getElementById('writeStrip');
  if (!strip) return;
  const writing = isWritingView(doc);
  const article = doc.querySelector('#mainView article.doc');
  const showWriterTools = writing && article.dataset.entryKind === 'fiction';
  strip.hidden = !showWriterTools;
  if (!showWriterTools) {
    _seenArticle = null;
    _typed = false;
    clearRuler(article);
  }
  if (!writing) {
    SidebarCal.renderToday(doc);
    return;
  }
  const data = SidebarCal.getDayData(doc);
  const { agg, secs } = data;
  const now = new Date();
  const live = liveToday(doc, data, now);
  SidebarCal.renderToday(doc, now, live);
  if (!showWriterTools) return;
  const sheets = charsToSheets(live.todayChars);
  const seconds = secs.get(localDayKey(now)) || 0;
  const best = bestBefore(allDays(agg, secs), now);

  // 넘는 순간 — 같은 날·같은 글에서 도달 작가가 올라갔을 때만 (처음 그릴 때·자정·다른 글로 바꿀 때 제외)
  const dayKey = localDayKey(now);
  const reached = writerProgress(sheets).reached;
  if (live.article !== _seenArticle || dayKey !== _seenDay) {
    _seenArticle = live.article;
    _seenDay = dayKey;
    _lastReached = null;
    _just = null;
  }
  const step = stepJust({ lastReached: _lastReached, just: _just }, {
    reached, typed: _typed, other: live.todayChars - live.docChars, tracking: live.isTodayDoc, now: Date.now(),
  });
  _typed = false;
  if (step.just && step.just !== _just) {
    clearTimeout(_justTimer);
    _justTimer = setTimeout(() => render(), JUST_MS + 20);
  }
  _lastReached = step.lastReached;
  _just = step.just;
  const just = _just;

  const textEl = doc.getElementById('writeStripText');
  if (textEl) textEl.innerHTML = statusHtml({ sheets, seconds, best, justPassed: just?.name || '' });
  strip.setAttribute('aria-label', statusAria({ sheets, seconds, best }));

  if (live.isTodayDoc) {
    renderRuler({
      article: live.article,
      body: live.body,
      view: doc.getElementById('mainView'),
      todayChars: live.todayChars,
      docChars: live.docChars,
      skipChars: live.skipChars,
      best,
      justPassed: just?.sheets ?? null,
    });
  } else {
    clearRuler(article);
  }
}

/** 최근 7일 창 — selectedKey 는 막대를 누른 날 (기본 오늘). */
function openStats(selectedKey) {
  const now = new Date();
  const { agg, secs } = SidebarCal.getDisplayDayData(document, now);
  const days = Array.from({ length: 7 }, (_, i) =>
    dayModel(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i), agg, secs));
  const all = allDays(agg, secs);
  const best = bestBefore(all, now);
  const last = lastWrittenBefore(all, days[1].date);
  SidebarCal.showDayPopover({
    dateHtml: `${now.getMonth() + 1}월 ${now.getDate()}일<span class="dow">${DOW_KO[now.getDay()]}요일</span>`,
    sumHtml: `<b>${fmtSheets(days[0].sheets)}매</b> · ${formatDuration(days[0].seconds)}`,
    listHtml: popoverHtml({ days, selectedKey: selectedKey || days[0].key, best, last, now }),
  });
}

// ───────────────────────────────────────────────────────────────────────────
// 이벤트
// ───────────────────────────────────────────────────────────────────────────

function installHandlers() {
  if (_installed || typeof document === 'undefined') return;
  _installed = true;

  const input = () => step(onInput, Date.now());
  for (const ev of INPUT_EVENTS) document.addEventListener(ev, input, { capture: true, passive: true });

  document.addEventListener('visibilitychange', () => {
    step(setFront, isFront(), Date.now());
    if (document.visibilityState === 'hidden') save();
  });
  window.addEventListener('blur', () => step(setFront, false, Date.now()));
  window.addEventListener('focus', () => step(setFront, document.visibilityState === 'visible', Date.now()));
  window.addEventListener('pagehide', () => {
    step(setFront, false, Date.now());
    save();
  });
  window.addEventListener('pageshow', () => step(setFront, isFront(), Date.now()));
  setInterval(save, SAVE_EVERY_MS);

  // 글 화면 열림·닫힘 — #mainView 는 글을 열 때마다 통째로 바뀐다. 읽기 전용 표시는 article 속성.
  const view = document.getElementById('mainView');
  if (view) {
    new MutationObserver((records) => {
      syncWriting();
      // 같은 글의 본문이 밖에서 바뀜(동기화·realtime 재패치) → 본문 자 위치 다시 계산
      if (records.some((r) => r.target?.closest?.('.doc__body'))) scheduleRender();
    }).observe(view, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-read-only', 'data-entry-id', 'data-entry-kind'],
    });
  }
  new MutationObserver(syncWriting).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  document.getElementById('writeStrip')?.addEventListener('click', () => openStats());
  // 7일 막대 — 누르면 그날로 바꿔 그림 (그날 글 행을 누르면 sidebarCal 이 그 글을 연다)
  document.getElementById('sbCalDayPopover')?.addEventListener('click', (e) => {
    const col = e.target?.closest?.('[data-ws-day]');
    if (col) openStats(col.dataset.wsDay);
  });

  // 본문 자 — 타자를 따라 다시 그림 (편집 영역 DOM 은 건드리지 않음)
  document.addEventListener('input', (e) => {
    if (e.target?.closest?.('#mainView .doc__body')) {
      _typed = true;
      scheduleRender();
    }
  }, true);
  // 이미지가 늦게 뜨면 줄 위치가 바뀜
  document.addEventListener('load', (e) => {
    if (e.target?.tagName === 'IMG' && e.target.closest?.('#mainView .doc__body')) render();
  }, true);
  if (view && typeof ResizeObserver === 'function') {
    let w = 0;
    new ResizeObserver(([entry]) => {
      const nw = Math.round(entry.contentRect.width);
      if (nw !== w) { w = nw; render(); }
    }).observe(view);
  }
  document.fonts?.ready?.then(() => render());
}

export function mountWritingTime(user) {
  if (!user?.id || typeof document === 'undefined') return;
  _user = user;
  _db = globalThis.todayDB || null;
  _clock = createClock(user.id); // 사용자 전환 시 이전 사용자 시간 섞임 방지
  _deviceId = getDeviceId();
  installHandlers();
  globalThis.todayWritingTime = { render, liveToday };
  step(setFront, isFront(), Date.now());
  _writing = isWritingView();
  step(setWriting, _writing, Date.now());
  render();
}

export const WritingTime = {
  mountWritingTime,
  stopWritingTime,
  render,
};
