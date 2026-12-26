// 오늘의 럭키 화면 컨트롤러 (XSS 안전 DOM 생성, 접근성 탭·모달, 손상된 저장값 복구, 자정 자동 갱신)

import { CITIES, ELEMENTS, ELEMENT_LABELS, getTodayKstStr, parseDateStr, parseTimeStr } from './saju.js';
import { getDailyStemFlow, getPersonalFortune, getPillarDailyCard, getTodayCompatibility } from './fortune.js';
import {
  FLOW_SYMBOLS,
  ICONS,
  MARK_SYMBOLS,
  SCENE_VIEWBOX,
  STEM_SYMBOLS,
  getScenePrims,
} from './symbols.js';
import {
  buildBoardShareText,
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  canvasToDataUrl,
  downloadCanvasPng,
  ensureCardFonts,
  renderCompatCardCanvas,
  renderPersonalCardCanvas,
  renderStemBoardCanvas,
} from './card.js';

const STORAGE_PROFILE_KEY = 'lucky:profile';
const SVG_NS = 'http://www.w3.org/2000/svg';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

const state = {
  view: 'home',
  dateStr: getTodayKstStr(),
  autoToday: true,
  profile: null,
  fortune: null,
  board: null,
  compat: null,
  compatInput: null,
  activeDomain: 'love',
  toastTimer: null,
  pendingImage: null,
};

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) node.style.setProperty(sk, sv);
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const ch of children.flat()) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function shiftDateStr(dateStr, deltaDays) {
  const p = parseDateStr(dateStr);
  if (!p) return getTodayKstStr();
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ---------- SVG ---------- */

function svgNode(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

// 장식용 선화 심볼. 뜻은 항상 옆의 글자가 전달하므로 보조 기술에는 숨긴다
function sym(d, grid, cls) {
  const svg = svgNode('svg', { viewBox: `0 0 ${grid} ${grid}`, class: `sym ${cls}`, 'aria-hidden': 'true', focusable: 'false' });
  svg.appendChild(svgNode('path', { d }));
  return svg;
}
const stemSym = (stemIdx) => sym(STEM_SYMBOLS[stemIdx], 48, 'sym-stem');
const flowSym = (flow) => sym(FLOW_SYMBOLS[flow], 24, 'sym-flow');
const uiSym = (name) => sym(ICONS[name], 24, 'sym-ui');

function flowTag(flow, label) {
  return el('span', { class: `flow-tag is-${flow}` }, flowSym(flow), label);
}

function daySceneSvg(pillar) {
  const { w, h } = SCENE_VIEWBOX;
  const svg = svgNode('svg', { viewBox: `0 0 ${w} ${h}`, class: 'scene', focusable: 'false' });
  const color = {
    stem: `var(--${EL_VAR[pillar.stemElement]})`,
    branch: `var(--${EL_VAR[pillar.branchElement]})`,
    ink: 'var(--ink)',
    paper: 'var(--paper)',
  };
  for (const p of getScenePrims(pillar.stemIdx, pillar.branchIdx)) {
    const node = svgNode('path', { d: p.d });
    node.style.fill = p.f ? color[p.f] : 'none';
    if (p.s) {
      node.style.stroke = color[p.s];
      node.style.strokeWidth = String(p.w);
      if (p.dash) node.style.strokeDasharray = p.dash.join(' ');
    }
    svg.appendChild(node);
  }
  return svg;
}
const EL_VAR = { 목: 'mok', 화: 'hwa', 토: 'to', 금: 'geum', 수: 'su' };

/* ---------- 날짜 ---------- */

function formatDate(dateStr) {
  const p = parseDateStr(dateStr);
  if (!p) return dateStr;
  const wd = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${dateStr.replaceAll('-', '.')} ${wd}`;
}

function getDayLabel(dateStr) {
  if (dateStr === getTodayKstStr()) return '오늘';
  const p = parseDateStr(dateStr);
  return p ? `${p.month}월 ${p.day}일` : dateStr;
}

/* ---------- 저장과 검증 ---------- */

function validateBirthDate(dateStr) {
  const parsed = parseDateStr(dateStr);
  const todayStr = getTodayKstStr();
  const curYear = todayStr.slice(0, 4);
  if (!parsed) {
    return `생년월일을 1900~${curYear}년 사이로 정확히 선택해 주세요.`;
  }
  if (dateStr > todayStr) {
    return '미래 날짜는 생년월일로 입력할 수 없어요.';
  }
  return null;
}

// 손상된 LocalStorage 방어: 모든 필드 타입·범위를 엄격히 검증
function sanitizeStoredProfile(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj.dateStr !== 'string' || validateBirthDate(obj.dateStr)) return null;
  const name = typeof obj.name === 'string' ? obj.name.slice(0, 20).trim() : '';
  let timeStr = '';
  if (typeof obj.timeStr === 'string' && parseTimeStr(obj.timeStr)) {
    const pt = parseTimeStr(obj.timeStr);
    timeStr = `${String(pt.hour).padStart(2, '0')}:${String(pt.minute).padStart(2, '0')}`;
  }
  const validCities = new Set(CITIES.map((c) => c.id));
  const birthCityId = typeof obj.birthCityId === 'string' && validCities.has(obj.birthCityId) ? obj.birthCityId : 'seoul';
  const currentCityId = typeof obj.currentCityId === 'string' && validCities.has(obj.currentCityId) ? obj.currentCityId : '';
  return { dateStr: obj.dateStr, name, timeStr, birthCityId, currentCityId };
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const clean = sanitizeStoredProfile(parsed);
    if (!clean) {
      localStorage.removeItem(STORAGE_PROFILE_KEY);
      return null;
    }
    return clean;
  } catch {
    try {
      localStorage.removeItem(STORAGE_PROFILE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

function saveProfile(profile) {
  try {
    if (!profile) {
      // lucky: 접두사 키 전체 삭제
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('lucky:')) toRemove.push(k);
      }
      for (const k of toRemove) localStorage.removeItem(k);
    } else {
      localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
    }
  } catch {
    // ignore
  }
}

function showToast(msg) {
  const box = document.getElementById('live-status');
  if (!box) return;
  box.textContent = msg;
  box.classList.add('is-visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    box.classList.remove('is-visible');
  }, 2400);
}

async function copyText(text, okMsg = '복사했어요.') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(okMsg);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = el('textarea', {
      style: { position: 'fixed', opacity: '0', inset: '0' },
      'aria-hidden': 'true',
    });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) {
      showToast(okMsg);
      return true;
    }
  } catch {
    // fall through
  }
  showToast('자동 복사에 실패했어요. 화면 내용을 직접 복사해 주세요.');
  return false;
}

// 카드에 쓸 글꼴을 먼저 받은 뒤 그려서 미리보기로 보여 준다
async function openImageDialog(button, sample, draw, filename, title) {
  const dialog = $('image-dialog');
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  try {
    await ensureCardFonts(sample);
    const canvas = draw();
    const dataUrl = canvasToDataUrl(canvas);
    const preview = $('image-dialog-preview');
    preview.src = dataUrl;
    preview.alt = title;
    $('image-dialog-title').textContent = title;
    $('btn-image-share').hidden = typeof navigator.share !== 'function';
    state.pendingImage = { canvas, filename, dataUrl };
    if (!dialog.open) dialog.showModal();
  } catch (err) {
    console.error(err);
    showToast('이미지를 만들지 못했어요. 다시 시도해 주세요.');
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function populateCitySelects() {
  const birthIds = ['input-birth-city', 'edit-birth-city'];
  const currentIds = ['input-current-city', 'edit-current-city'];

  for (const id of birthIds) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    clearNode(sel);
    for (const c of CITIES) {
      sel.appendChild(el('option', { value: c.id, text: c.name }));
    }
  }

  for (const id of currentIds) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    clearNode(sel);
    sel.appendChild(el('option', { value: '', text: '선택 안 함' }));
    for (const c of CITIES) {
      sel.appendChild(el('option', { value: c.id, text: c.name }));
    }
  }
}

function parseStrictNonNegInt(raw, maxVal) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 0 || n > maxVal) return null;
  return n;
}

/* ---------- 공유 링크(?v=60&p=42&d=2026-12-26)로 들어온 카드 ---------- */

function renderSharedPreviewFromUrl() {
  const slot = $('shared-preview-slot');
  const params = new URLSearchParams(window.location.search);
  const pIdx = params.get('v') === '60' ? parseStrictNonNegInt(params.get('p'), 59) : null;
  clearNode(slot);
  slot.hidden = pIdx === null;
  if (pIdx === null) return;

  const d = parseDateStr(params.get('d') || '') ? params.get('d') : state.dateStr;
  const card = getPillarDailyCard(pIdx, d);
  const tryBtn = el('button', { type: 'button', class: 'btn btn-primary' }, state.profile ? '내 영수증 보기' : '내 기질도 찾아보기');
  const closeBtn = el('button', { type: 'button', class: 'btn btn-line' }, '닫기');
  slot.appendChild(
    el(
      'article',
      { class: 'ticket shared', 'aria-label': '친구가 보낸 카드' },
      el('p', { class: 'kicker', text: `친구가 보낸 ${getDayLabel(d)}의 카드` }),
      whoBlock(card),
      el('p', { class: 'punch', text: card.headline }),
      el('div', { class: 'relation' }, flowTag(card.flow, card.flowLabel), el('p', { text: card.relationLine })),
      el('div', { class: 'btn-row' }, tryBtn, closeBtn)
    )
  );
  tryBtn.addEventListener('click', () => {
    slot.hidden = true;
    goToMine();
  });
  closeBtn.addEventListener('click', () => {
    slot.hidden = true;
    $('home-heading').focus();
  });
}

/* ---------- 화면 전환 ---------- */

function switchView(nextView, moveFocus = false) {
  state.view = nextView;
  for (const key of ['home', 'me', 'compat']) $(`view-${key}`).hidden = key !== nextView;
  for (const btn of document.querySelectorAll('.nav-btn')) {
    if (btn.dataset.view === nextView) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  if (nextView !== 'home') $('shared-preview-slot').hidden = true;
  if (nextView === 'me') renderMeView();
  if (nextView === 'compat') syncCompatFromProfile(false);
  updateTitle();
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (moveFocus) $(`${nextView}-heading`).focus({ preventScroll: true });
}

function updateTitle() {
  const titles = {
    home: `${state.board.weather.title} | 오늘의 럭키`,
    me: '오늘의 운세 영수증 | 오늘의 럭키',
    compat: '오늘 둘의 합 | 오늘의 럭키',
  };
  document.title = titles[state.view];
}

// 내 결과로 가거나, 아직 생일이 없으면 입력칸으로 간다
function goToMine() {
  if (state.fortune) {
    switchView('me', true);
    return;
  }
  switchView('home', false);
  const input = $('input-birth');
  input.scrollIntoView({ block: 'center' });
  input.focus({ preventScroll: true });
}

function recomputeData() {
  state.board = getDailyStemFlow(state.dateStr);
  state.fortune = null;
  if (!state.profile) return;
  try {
    state.fortune = getPersonalFortune(state.profile, state.dateStr);
    state.activeDomain = state.fortune.daily.focusDomain;
  } catch {
    state.profile = null; // 손상된 저장값 자동 복구
    saveProfile(null);
  }
}

/* ---------- 홈 ---------- */

function renderHeader() {
  const { weather, todayPillar } = state.board;
  const box = $('dateline');
  clearNode(box);
  box.append(
    el('span', { class: 'mono', text: formatDate(state.dateStr) }),
    el('span', { text: weather.title }),
    el('span', { class: 'hanja', text: todayPillar.hanja })
  );
}

function renderHomeView() {
  const { board } = state;
  const dayLabel = getDayLabel(state.dateStr);
  const isToday = dayLabel === '오늘';

  $('home-kicker').textContent = `${dayLabel}의 기운`;
  $('btn-today').setAttribute('aria-pressed', String(isToday));
  const title = $('home-heading');
  clearNode(title);
  title.append(el('span', { text: `${board.weather.titleLines[0]} ` }), el('span', { text: board.weather.titleLines[1] }));
  const scene = $('day-scene');
  clearNode(scene);
  scene.appendChild(daySceneSvg(board.todayPillar));
  $('day-weather').textContent = board.weather.description;
  $('board-title').textContent = `열 가지 기질의 ${dayLabel}`;

  $('start-card').hidden = Boolean(state.fortune);
  renderSummary();
  renderBoard();
}

function renderSummary() {
  const box = $('my-summary');
  clearNode(box);
  box.hidden = !state.fortune;
  if (!state.fortune) return;
  const { daily, saju } = state.fortune;
  const openBtn = el('button', { type: 'button', class: 'btn btn-primary' }, '내 영수증 보기');
  const editBtn = el('button', { type: 'button', class: 'btn btn-line' }, '정보 수정');
  box.append(
    el(
      'div',
      { class: `summary-top el-${daily.stem.element}` },
      stemSym(daily.stem.stemIdx),
      el(
        'div',
        {},
        el('h2', { class: 'summary-name', text: saju.input.name ? `${saju.input.name}, ${daily.profile.alias}` : daily.profile.alias }),
        flowTag(daily.flow, `${getDayLabel(state.dateStr)} ${daily.flowLabel}`)
      )
    ),
    el('p', { class: 'summary-quote', text: daily.headline }),
    el('div', { class: 'btn-row' }, openBtn, editBtn)
  );
  openBtn.addEventListener('click', () => switchView('me', true));
  editBtn.addEventListener('click', openEditProfileDialog);
}

function renderBoard() {
  const root = $('stem-board');
  clearNode(root);
  const mine = state.fortune ? state.fortune.daily.stem.stemIdx : -1;

  for (const g of state.board.groups) {
    const list = el('ul', { class: `stem-list${g.flow === 'rise' ? ' is-feature' : ''}` });
    for (const s of g.items) {
      const btn = el(
        'button',
        { type: 'button', class: `stem-btn el-${s.element}`, 'aria-haspopup': 'dialog' },
        stemSym(s.stemIdx),
        el(
          'span',
          { class: 'stem-text' },
          el(
            'span',
            { class: 'stem-name' },
            s.name,
            el('small', {}, el('span', { class: 'hanja', text: s.hanja }), ` ${s.plainElement}`),
            s.stemIdx === mine && el('span', { class: 'mine-tag', text: '나' })
          ),
          el('span', { class: 'stem-scene', text: s.scene })
        ),
        uiSym('arrow')
      );
      btn.addEventListener('click', () => openStemDialog(s));
      list.appendChild(el('li', {}, btn));
    }
    root.appendChild(
      el(
        'section',
        { class: `flow-group is-${g.flow}`, 'aria-labelledby': `flow-${g.flow}` },
        el('div', { class: 'flow-head' }, flowSym(g.flow), el('h3', { id: `flow-${g.flow}`, text: g.label }), el('p', { text: g.desc })),
        list
      )
    );
  }
}

/* ---------- 여러 화면이 함께 쓰는 조각 ---------- */

function whoBlock(daily, name = '') {
  return el(
    'div',
    { class: `who el-${daily.stem.element}` },
    stemSym(daily.stem.stemIdx),
    el(
      'div',
      {},
      el('p', { class: 'who-kind', text: `${daily.stem.name} · ${daily.stem.plainElement} 기질` }),
      el('h2', { class: 'who-alias', text: daily.profile.alias }),
      el('p', { class: 'who-meta' }, name && `${name}, `, `${daily.pillar.name} 일주 `, el('span', { class: 'hanja', text: daily.pillar.hanja }))
    )
  );
}

function cautionPair(caution) {
  return el(
    'div',
    { class: 'pair' },
    el('div', {}, el('h3', { class: 'watch', text: '조심할 점' }), el('p', { text: caution.watch })),
    el('div', {}, el('h3', { class: 'fix', text: '바로 해 볼 대처법' }), el('p', { text: caution.fix }))
  );
}

function luckyGrid(x) {
  return el(
    'dl',
    { class: 'lucky' },
    el('div', {}, el('dt', { text: '행운 색' }), el('dd', {}, el('span', { class: 'swatch', style: { background: x.color.hex } }), x.color.name)),
    el('div', {}, el('dt', { text: '행운 숫자' }), el('dd', { class: 'big' }, String(x.numbers[0]), el('span', { text: ',' }), ` ${x.numbers[1]}`)),
    el('div', {}, el('dt', { text: '행운 아이템' }), el('dd', { text: x.item }))
  );
}

function openStemDialog(s) {
  const body = $('stem-dialog-body');
  clearNode(body);
  body.className = `el-${s.element}`;
  body.append(
    el(
      'div',
      { class: 'stem-hero' },
      stemSym(s.stemIdx),
      flowTag(s.flow, `${getDayLabel(state.dateStr)} ${s.flowLabel}`),
      el('h2', { id: 'stem-dialog-title' }, s.name, el('small', {}, el('span', { class: 'hanja', text: s.hanja }), ` ${s.plainElement} 기질`)),
      el('p', { text: s.profile })
    ),
    el('div', { class: 'stem-says' }, el('strong', { text: s.scene }), el('p', { text: s.relationLine.slice(s.scene.length + 2) }), el('p', { text: s.groundLine })),
    cautionPair(s.caution),
    luckyGrid(s)
  );
  const cta = $('btn-stem-to-me');
  cta.textContent = state.fortune ? '내 영수증 보기' : '내 생일로 내 기질 찾기';
  $('stem-dialog').showModal();
  $('stem-dialog').scrollTop = 0;
}

/* ---------- 내 사주 ---------- */

function renderMeView() {
  const has = Boolean(state.fortune);
  $('me-empty-state').hidden = has;
  $('me-content').hidden = !has;
  if (!has) return;
  renderReceipt();
  renderDomains();
  renderCharacter();
}

function renderReceipt() {
  const { saju, daily } = state.fortune;
  const card = $('my-receipt-card');
  const dayLabel = getDayLabel(daily.dateStr);
  clearNode(card);
  card.append(
    el(
      'div',
      { class: 'ticket-meta' },
      el(
        'div',
        {},
        el('strong', { text: `${dayLabel}의 운세 영수증` }),
        el('span', { class: 'mono', text: formatDate(daily.dateStr) }),
        el('br'),
        el('span', { class: 'mono', text: `No. ${daily.issueNo}` })
      ),
      el('span', { class: 'day-stamp', 'aria-hidden': 'true', text: daily.todayPillar.hanja })
    ),
    whoBlock(daily, saju.input.name),
    el('p', { class: 'punch', text: daily.headline }),
    el('div', { class: 'relation' }, flowTag(daily.flow, daily.flowLabel), el('p', { text: daily.relationLine })),
    el('div', { class: 'perforation', 'aria-hidden': 'true' }),
    cautionPair(daily.caution),
    luckyGrid(daily),
    el('p', { class: 'lucky-why', text: `${daily.luckyReason}에서 골랐어요.` }),
    el(
      'dl',
      { class: 'todo' },
      el('div', {}, el('dt', { text: '할 일' }), el('dd', { text: daily.doAction })),
      el('div', {}, el('dt', { text: '피할 일' }), el('dd', { text: daily.dontAction }))
    )
  );
}

function printReceipt() {
  const card = $('my-receipt-card');
  card.classList.add('is-printing');
  card.addEventListener('animationend', () => card.classList.remove('is-printing'), { once: true });
}

function renderDomains() {
  const { daily } = state.fortune;
  for (const dom of daily.domains) {
    const tab = $(`tab-${dom.key}`);
    tab.dataset.focus = String(dom.isFocus);
    if (dom.isFocus) tab.setAttribute('aria-description', '오늘의 핵심 분야');
    else tab.removeAttribute('aria-description');
    const inner = $(`panel-inner-${dom.key}`);
    clearNode(inner);
    inner.append(
      el('div', { class: 'tab-status' }, flowTag(dom.flow, dom.flowLabel), dom.isFocus && el('span', { class: 'focus-mark', text: '오늘의 핵심' })),
      el('h3', { text: dom.title }),
      el('p', { text: dom.body }),
      el('p', { class: 'tip' }, el('strong', { text: '오늘 해 볼 일' }), dom.tip)
    );
  }
  selectDomainTab(state.activeDomain, false);
}

const plainEl = (e) => ELEMENT_LABELS[e].split('(')[0];

function pillarTable(saju) {
  const cols = [
    { label: '태어난 해', p: saju.yearPillar },
    { label: '달', p: saju.monthPillar },
    { label: '날(나)', p: saju.dayPillar, me: true },
    { label: '시', p: saju.hourPillar },
  ];
  const cell = (p, key) =>
    p
      ? el(
          'td',
          { class: `el-${p[`${key}Element`]}` },
          el('span', { class: 'glyph', text: p[`${key}Hanja`] }),
          el('span', { class: 'sound', text: `${p[key]} · ${plainEl(p[`${key}Element`])}` })
        )
      : null;
  const row = (key) =>
    el('tr', {}, cols.map((c) => cell(c.p, key)), !saju.hourPillar && key === 'stem' && el('td', { class: 'is-blank', rowspan: 2 }, '시각 모름'));
  return el(
    'table',
    { class: 'pillars' },
    el('caption', { class: 'sr-only', text: '내 사주 기둥' }),
    el('thead', {}, el('tr', {}, cols.map((c) => el('th', { scope: 'col', class: c.me ? 'is-me' : null, text: c.label })))),
    el('tbody', {}, row('stem'), row('branch'))
  );
}

function elementChart(saju) {
  const strong = saju.strongestElements.map(plainEl).join('·');
  const none = saju.missingElements.length > 0;
  const weak = (none ? saju.missingElements : saju.weakestElements).map(plainEl).join('·');
  return el(
    'div',
    { class: 'ohaeng' },
    el(
      'div',
      { class: 'ohaeng-bar', 'aria-hidden': 'true' },
      ELEMENTS.filter((e) => saju.elementCounts[e] > 0).map((e) => el('span', { class: `el-${e}`, style: { flex: String(saju.elementCounts[e]) } }))
    ),
    el(
      'ul',
      { class: 'ohaeng-list' },
      ELEMENTS.map((e) => el('li', { class: `el-${e}${saju.elementCounts[e] ? '' : ' is-zero'}`, text: `${plainEl(e)} ${saju.elementCounts[e]}` }))
    ),
    el('p', {
      class: 'ohaeng-note',
      text: `${saju.hourPillar ? '여덟' : '시각을 뺀 여섯'} 글자 중 ${strong} 기운이 가장 많고, ${weak} 기운은 ${none ? '없어요' : '가장 적어요'}.`,
    })
  );
}

function renderCharacter() {
  const { saju, daily, samjae, sinsalCards, cityNote, nameNote } = state.fortune;
  const box = $('my-character');
  clearNode(box);

  const note = (icon, title, sub, body, present = false) =>
    el(
      'li',
      { class: present ? 'is-present' : null },
      sym(MARK_SYMBOLS[icon], 24, 'sym-mark'),
      el('div', {}, el('h3', {}, title, sub && el('span', { text: sub })), el('p', { text: body }))
    );

  box.append(
    el('h2', { class: 'section-title', id: 'character-title', text: '타고난 사주' }),
    el('p', { class: 'char-line', text: `${daily.profile.analogy}.`.replace('..', '.') }),
    el('p', { class: 'char-trait', text: daily.profile.trait }),
    pillarTable(saju),
    elementChart(saju),
    el(
      'ul',
      { class: 'notes' },
      note('meet', '오늘과 내 태어난 날', '', daily.branchLine),
      sinsalCards.map((sc) => note(sc.key, sc.name, sc.badge.replace(`${sc.name} `, ''), sc.summary, sc.status === 'present')),
      samjae &&
        samjae.active &&
        note('samjae', `${samjae.targetYear}년 삼재`, samjae.phase, `${saju.zodiacAnimal}띠는 올해 삼재에 들어요. 큰 계약과 무리한 일정만 한 번 더 살피면 됩니다.`),
      nameNote && note('name', '이름 소리', nameNote.standard, nameNote.summary),
      cityNote && note('city', '지금 사는 곳', '', cityNote)
    ),
    saju.correctionNotes.length > 0 && el('p', { class: 'fine calc-note', text: `계산 참고: ${saju.correctionNotes.join(', ')}` }) || ''
  );
}

/* ---------- 탭과 모달 ---------- */

function selectDomainTab(domainKey, focusTab = false) {
  state.activeDomain = domainKey;
  const tabs = Array.from(document.querySelectorAll('#domain-tablist [role="tab"]'));
  const panels = Array.from(document.querySelectorAll('#domain-panels [role="tabpanel"]'));

  for (const tab of tabs) {
    const selected = tab.dataset.domain === domainKey;
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focusTab) {
      tab.focus();
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  for (const panel of panels) {
    const selected = panel.dataset.panel === domainKey;
    if (selected) {
      panel.removeAttribute('hidden');
      panel.tabIndex = 0;
    } else {
      panel.hidden = 'until-found';
      panel.removeAttribute('tabindex');
    }
  }
}

function setupDomainTabs() {
  const tablist = document.getElementById('domain-tablist');
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

  tablist.addEventListener('click', (e) => {
    const btn = e.target.closest('[role="tab"]');
    if (btn && btn.dataset.domain) selectDomainTab(btn.dataset.domain, false);
  });

  tablist.addEventListener('keydown', (e) => {
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next !== -1) {
      e.preventDefault();
      selectDomainTab(tabs[next].dataset.domain, true);
    }
  });

  for (const panel of document.querySelectorAll('#domain-panels [role="tabpanel"]')) {
    panel.addEventListener('beforematch', () => {
      if (panel.dataset.panel) selectDomainTab(panel.dataset.panel, false);
    });
  }
}

function setupDialogFallbacks() {
  const dialogs = document.querySelectorAll('dialog[closedby="any"]');
  for (const dialog of dialogs) {
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e)) dialog.close();
      });
    }
  }
}

/* ---------- 폼 ---------- */

function setFieldError(input, errorEl, message) {
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
    errorEl.hidden = false;
  } else {
    input.removeAttribute('aria-invalid');
    errorEl.hidden = true;
  }
}

const TIME_ERROR = '태어난 시각을 시:분 형식으로 넣어 주세요.';

// 칸을 벗어나거나 제출할 때 검사하고, 다시 입력하면 바로 오류를 지운다
function bindFieldCheck(inputId, errorId, check) {
  const input = $(inputId);
  const errorEl = $(errorId);
  input.addEventListener('blur', () => {
    if (input.value) setFieldError(input, errorEl, check(input.value));
  });
  input.addEventListener('input', () => setFieldError(input, errorEl, null));
}

function checkOnSubmit(inputId, errorId, check) {
  const input = $(inputId);
  const message = check(input.value.trim());
  setFieldError(input, $(errorId), message);
  return message ? input : null;
}

const checkTime = (v) => (v && !parseTimeStr(v) ? TIME_ERROR : null);

// 한글 조합 중에 누른 Enter 로 폼이 제출되지 않게 한다
function guardComposition(form) {
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault();
  });
}

function readProfile(prefix, birthErrorId, timeErrorId) {
  const badTime = checkOnSubmit(`${prefix}-time`, timeErrorId, checkTime);
  const badBirth = checkOnSubmit(`${prefix}-birth`, birthErrorId, validateBirthDate);
  const bad = badBirth || badTime;
  if (bad) {
    const details = bad.closest('details');
    if (details) details.open = true;
    bad.focus();
    return null;
  }
  return {
    dateStr: $(`${prefix}-birth`).value.trim(),
    name: $(`${prefix}-name`).value.trim(),
    timeStr: $(`${prefix}-time`).value.trim(),
    birthCityId: $(`${prefix}-birth-city`).value || 'seoul',
    currentCityId: $(`${prefix}-current-city`).value || '',
  };
}

function applyProfile(profile) {
  state.profile = profile;
  saveProfile(profile);
  syncCompatFromProfile(true);
  clearCompatResult();
  refreshAll();
}

function openEditProfileDialog() {
  const p = state.profile;
  if (p) {
    $('edit-birth').value = p.dateStr;
    $('edit-name').value = p.name || '';
    $('edit-time').value = p.timeStr || '';
    $('edit-birth-city').value = p.birthCityId || 'seoul';
    $('edit-current-city').value = p.currentCityId || '';
  }
  setFieldError($('edit-birth'), $('edit-error'), null);
  setFieldError($('edit-time'), $('edit-time-error'), null);
  $('profile-dialog').showModal();
}

function syncCompatFromProfile(forceOverwrite) {
  if (!state.profile) return;
  const birthA = $('compat-birth-a');
  const nameA = $('compat-name-a');
  if (forceOverwrite || !birthA.value) birthA.value = state.profile.dateStr;
  if (forceOverwrite || !nameA.value) nameA.value = state.profile.name || '';
}

function resetAllUserState() {
  state.profile = null;
  saveProfile(null);
  for (const id of ['profile-form', 'edit-profile-form', 'compat-form']) $(id).reset();
  for (const input of document.querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid');
  for (const err of document.querySelectorAll('.field-error')) err.hidden = true;
  $('chk-share-nickname').checked = false;
  clearCompatResult();
}

/* ---------- 둘의 합 ---------- */

function clearCompatResult() {
  state.compat = null;
  state.compatInput = null;
  clearNode($('compat-result-card'));
  $('compat-result').hidden = true;
  $('compat-idle').hidden = false;
  $('chk-compat-nickname').checked = false;
}

function renderCompatIdle() {
  const ring = (idx, e) => el('span', { class: `duo-ring el-${e}` }, stemSym(idx));
  $('compat-idle').appendChild(el('div', { class: 'duo' }, ring(2, '화'), ring(9, '수')));
}

function readCompatInput() {
  return {
    dateStrA: $('compat-birth-a').value,
    nameA: $('compat-name-a').value,
    dateStrB: $('compat-birth-b').value,
    nameB: $('compat-name-b').value,
  };
}

function computeCompat(input) {
  // 저장된 내 생일과 같으면 어느 칸이든 시각·도시까지 반영한 내 일주를 쓴다
  const mine = (v) => (state.fortune && state.profile.dateStr === v ? state.fortune.saju.dayPillar.idx : null);
  return getTodayCompatibility({
    ...input,
    pillarIdxA: mine(input.dateStrA),
    pillarIdxB: mine(input.dateStrB),
    todayDateStr: state.dateStr,
  });
}

function renderCompatResult(compat) {
  state.compat = compat;
  const { personA: a, personB: b } = compat;
  const card = $('compat-result-card');
  const ring = (p) => el('span', { class: `duo-ring el-${p.stem.element}` }, stemSym(p.stem.stemIdx));
  const reason = (dt, dd) => el('div', {}, el('dt', { text: dt }), el('dd', { text: dd }));
  clearNode(card);
  card.append(
    el(
      'div',
      { class: 'ticket-meta' },
      el('div', {}, el('strong', { text: `${getDayLabel(compat.todayDateStr)} 둘의 합` }), el('span', { class: 'mono', text: formatDate(compat.todayDateStr) })),
      el('span', { class: 'mono', text: `${a.stem.name} × ${b.stem.name}` })
    ),
    el('div', { class: 'duo', 'aria-hidden': 'true' }, ring(a), ring(b)),
    el('h2', { class: 'keyword', text: compat.keyword }),
    el('p', { class: 'pair-names' }, `${a.profile.alias} × ${b.profile.alias}`, el('span', { class: 'nick', text: `${a.name}, ${b.name}` })),
    el('div', { class: 'perforation', 'aria-hidden': 'true' }),
    el('p', { class: 'compat-head', text: compat.headline }),
    el('p', { class: 'compat-detail', text: compat.detail }),
    el('dl', { class: 'reasons' }, reason('타고난 기질', compat.elementNote), reason('태어난 날의 바탕', compat.branchNote), reason('오늘의 변수', compat.todayNote)),
    el('div', { class: 'together' }, el('strong', { text: '오늘 같이 해 볼 일' }), el('p', { text: compat.togetherTip }))
  );
  $('compat-result').hidden = false;
  $('compat-idle').hidden = true;
}

/* ---------- 자정 갱신 ---------- */

function updateBirthMaxDate(todayStr) {
  for (const id of ['input-birth', 'edit-birth', 'compat-birth-a', 'compat-birth-b']) $(id).max = todayStr;
}

function syncTodayIfMidnightPassed() {
  const realToday = getTodayKstStr();
  updateBirthMaxDate(realToday);
  if (state.autoToday && state.dateStr !== realToday) {
    state.dateStr = realToday;
    refreshAll();
  }
}

function moveDay(delta) {
  state.dateStr = delta === 0 ? getTodayKstStr() : shiftDateStr(state.dateStr, delta);
  state.autoToday = state.dateStr === getTodayKstStr();
  refreshAll();
}

function bindEvents() {
  for (const btn of document.querySelectorAll('[data-view]')) {
    btn.addEventListener('click', () => switchView(btn.dataset.view, true));
  }
  $('btn-prev-day').addEventListener('click', () => moveDay(-1));
  $('btn-today').addEventListener('click', () => moveDay(0));
  $('btn-next-day').addEventListener('click', () => moveDay(1));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncTodayIfMidnightPassed();
  });
  window.addEventListener('pageshow', syncTodayIfMidnightPassed);

  for (const form of document.querySelectorAll('.form')) guardComposition(form);
  bindFieldCheck('input-birth', 'birth-error', validateBirthDate);
  bindFieldCheck('input-time', 'time-error', checkTime);
  bindFieldCheck('edit-birth', 'edit-error', validateBirthDate);
  bindFieldCheck('edit-time', 'edit-time-error', checkTime);
  bindFieldCheck('compat-birth-a', 'compat-error-a', validateBirthDate);
  bindFieldCheck('compat-birth-b', 'compat-error-b', validateBirthDate);

  $('profile-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const profile = readProfile('input', 'birth-error', 'time-error');
    if (!profile) return;
    applyProfile(profile);
    switchView('me', true);
    printReceipt();
  });

  $('edit-profile-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const profile = readProfile('edit', 'edit-error', 'edit-time-error');
    if (!profile) return;
    $('profile-dialog').close();
    applyProfile(profile);
    showToast('정보를 저장했어요.');
  });

  $('btn-reset-profile').addEventListener('click', () => {
    resetAllUserState();
    $('profile-dialog').close();
    refreshAll();
    switchView('home', true);
    showToast('저장된 정보를 모두 지웠어요.');
  });

  $('compat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const badA = checkOnSubmit('compat-birth-a', 'compat-error-a', validateBirthDate);
    const badB = checkOnSubmit('compat-birth-b', 'compat-error-b', validateBirthDate);
    if (badA || badB) {
      (badA || badB).focus();
      return;
    }
    state.compatInput = readCompatInput();
    renderCompatResult(computeCompat(state.compatInput));
    const card = $('compat-result-card');
    card.focus({ preventScroll: true });
    // 결과가 화면 아래쪽에 있을 때만(좁은 화면) 제호 바로 밑까지 올린다
    const { top } = card.getBoundingClientRect();
    if (top > window.innerHeight * 0.4 || top < 0) window.scrollTo({ top: top + window.scrollY - 72 });
  });

  $('btn-stem-to-me').addEventListener('click', () => {
    $('stem-dialog').close();
    goToMine();
  });
  $('btn-go-input').addEventListener('click', goToMine);
  $('btn-open-profile-edit').addEventListener('click', openEditProfileDialog);

  $('btn-copy-board').addEventListener('click', () => {
    copyText(buildBoardShareText(state.board, buildSafeShareUrl({})), '열 가지 기질 텍스트를 복사했어요.');
  });
  $('btn-save-board').addEventListener('click', (e) => {
    const { board } = state;
    const sample = buildBoardShareText(board) + board.byStem.map((s) => s.hanja).join('') + board.todayPillar.hanja;
    openImageDialog(e.currentTarget, sample, () => renderStemBoardCanvas(board), `lucky-10-${board.dateStr}.png`, '열 가지 기질 포스터 카드');
  });

  const myUrl = () => buildSafeShareUrl({ pillarIdx: state.fortune.daily.pillarIdx, dateStr: state.dateStr });
  const myOpts = () => ({ includeNickname: $('chk-share-nickname').checked });
  $('btn-save-my-card').addEventListener('click', (e) => {
    const { fortune } = state;
    if (!fortune) return;
    const opts = myOpts();
    openImageDialog(e.currentTarget, buildMyShareText(fortune, '', opts) + fortune.daily.weather.title, () => renderPersonalCardCanvas(fortune, opts), `lucky-${fortune.daily.dateStr}.png`, '오늘의 운세 카드');
  });
  $('btn-copy-my-text').addEventListener('click', () => {
    if (state.fortune) copyText(buildMyShareText(state.fortune, myUrl(), myOpts()), '영수증 내용을 복사했어요.');
  });
  $('btn-copy-my-link').addEventListener('click', () => {
    if (!state.fortune) return;
    const url = myUrl();
    if (/^https?:/i.test(url)) copyText(url, '생년월일과 이름이 빠진 링크를 복사했어요.');
    else copyText(buildMyShareText(state.fortune, '', myOpts()), '미리보기에서는 링크 대신 내용을 복사했어요.');
  });

  const compatOpts = () => ({ includeNickname: $('chk-compat-nickname').checked });
  $('btn-save-compat').addEventListener('click', (e) => {
    const { compat } = state;
    if (!compat) return;
    const opts = compatOpts();
    openImageDialog(e.currentTarget, buildCompatShareText(compat, opts) + compat.weather.title + compat.todayPillar.hanja, () => renderCompatCardCanvas(compat, opts), `lucky-duo-${compat.todayDateStr}.png`, '오늘 둘의 합 카드');
  });
  $('btn-copy-compat').addEventListener('click', () => {
    if (state.compat) copyText(buildCompatShareText(state.compat, compatOpts()), '둘의 합 결과를 복사했어요.');
  });

  $('btn-image-download').addEventListener('click', () => {
    if (!state.pendingImage) return;
    const res = downloadCanvasPng(state.pendingImage.canvas, state.pendingImage.filename);
    showToast(res.ok ? '이미지를 저장했어요.' : '자동 저장이 막혀 있어요. 이미지를 길게 눌러 저장해 주세요.');
  });
  $('btn-image-share').addEventListener('click', async () => {
    if (!state.pendingImage || !navigator.share) return;
    try {
      const blob = await (await fetch(state.pendingImage.dataUrl)).blob();
      const file = new File([blob], state.pendingImage.filename, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: '오늘의 럭키' });
      else showToast('이 브라우저는 이미지 공유를 지원하지 않아요. 저장한 뒤 올려 주세요.');
    } catch (err) {
      if (!err || err.name !== 'AbortError') showToast('공유하지 못했어요. 이미지를 길게 눌러 저장해 주세요.');
    }
  });
}

function refreshAll() {
  recomputeData();
  renderHeader();
  renderHomeView();
  if (state.view === 'me') renderMeView();
  if (state.compat) renderCompatResult(computeCompat(state.compatInput));
  updateTitle();
}

function init() {
  for (const slot of document.querySelectorAll('[data-icon]')) slot.appendChild(uiSym(slot.dataset.icon));
  updateBirthMaxDate(getTodayKstStr());
  populateCitySelects();
  setupDomainTabs();
  setupDialogFallbacks();
  renderCompatIdle();
  bindEvents();

  state.profile = loadProfile();
  refreshAll();
  renderSharedPreviewFromUrl();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
