// 오늘의 럭키 화면 컨트롤러 (XSS 안전 DOM 생성, 다섯 단계 입력과 뒤로 가기, 접근성 탭·모달, 손상된 저장값 복구, 자정 자동 갱신)

import {
  BRANCHES,
  CITIES,
  ELEMENTS,
  ELEMENT_LABELS,
  STEMS_HANJA,
  TEN_STEM_NATURES,
  analyzeHangulName,
  calculateDaewun,
  calculateSaju,
  getShijinSlots,
  getTodayKstStr,
  josa,
  lunarToSolar,
  parseDateStr,
  parseFlexibleBirthInput,
  parseFlexibleTimeInput,
  shiftDateStr,
} from './saju.js';
import { getDailyStemFlow, getPersonalFortune, getPillarDailyCard, getTodayCompatibility, getTodayDaewunSpotlight } from './fortune.js';
import { ASK_MOM_MESSAGE, FOCUS_TOPICS, STEM_PROFILES } from './content.js';
import {
  FLOW_SYMBOLS,
  ICONS,
  MARK_SYMBOLS,
  SCENE_VIEWBOX,
  STEM_SYMBOLS,
  TOPIC_SYMBOLS,
  getScenePrims,
} from './symbols.js';
import {
  buildBoardShareText,
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  buildSpotlightShareText,
  canvasToDataUrl,
  downloadCanvasPng,
  ensureCardFonts,
  renderCompatCardCanvas,
  renderPersonalCardCanvas,
  renderSpotlightPosterCanvas,
  renderStemBoardCanvas,
} from './card.js';

const STORAGE_PROFILE_KEY = 'lucky:profile';
const DRAFT_KEY = 'lucky:intake-draft';
const SVG_NS = 'http://www.w3.org/2000/svg';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const VIEWS = ['home', 'intake', 'me', 'compat'];
const LAST_STEP = 5;

const state = {
  view: 'home',
  step: 1,
  dateStr: getTodayKstStr(),
  autoToday: true,
  profile: null,
  fortune: null,
  board: null,
  spotlight: null,
  compat: null,
  compatInput: null,
  activeDomain: 'love',
  domainPicked: false,
  daewunIndex: null,
  afterBack: null,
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
  return addTo(node, ...children);
}

// 조건에 안 맞아 빠진 조각(false·null)은 건너뛴다. 기본 append() 는 이 값을 'false' 라는 글자로 찍는다
function addTo(node, ...children) {
  for (const ch of children.flat()) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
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

/* ---------- 날짜와 시각 글자 ---------- */

const weekdayOf = (p) => WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];

function formatDate(dateStr) {
  const p = parseDateStr(dateStr);
  return p ? `${dateStr.replaceAll('-', '.')} ${weekdayOf(p)}` : dateStr;
}

function formatMonthDay(dateStr) {
  const p = parseDateStr(dateStr);
  return p ? `${p.month}월 ${p.day}일(${weekdayOf(p)})` : dateStr;
}

function formatKoreanDate({ year, month, day, isLeap = false }) {
  return `${year}년 ${isLeap ? '윤' : ''}${month}월 ${day}일`;
}

function formatKoreanTime(timeStr) {
  const [h, m] = timeStr.split(':').map(Number);
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`;
}

function getDayLabel(dateStr) {
  if (dateStr === getTodayKstStr()) return '오늘';
  const p = parseDateStr(dateStr);
  return p ? `${p.month}월 ${p.day}일` : dateStr;
}

/* ---------- 저장과 검증 ---------- */

// 손상된 저장값 방어: 모든 필드의 타입과 범위를 다시 확인한다. 예전 버전(성별·음력·관심사 없음)은 빈 값으로 읽는다
function sanitizeStoredProfile(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const { dateStr } = obj;
  if (typeof dateStr !== 'string' || !parseDateStr(dateStr) || dateStr > getTodayKstStr()) return null;

  const cityIds = new Set(CITIES.map((c) => c.id));
  const time = typeof obj.timeStr === 'string' ? parseFlexibleTimeInput(obj.timeStr) : null;
  const hasSlot = !time && Number.isInteger(obj.hourBranchIdx) && obj.hourBranchIdx >= 0 && obj.hourBranchIdx <= 11;
  const topic = FOCUS_TOPICS.find((t) => t.key === obj.focusTopic);
  const situation = topic && topic.situations.find((x) => x.key === obj.focusSituation);

  // 음력 원본은 저장된 양력 날짜와 맞을 때만 믿는다
  const l = obj.lunar;
  const solar = l && typeof l === 'object' ? lunarToSolar(l.year, l.month, l.day, l.isLeap === true) : null;
  const lunar = solar && solar.dateStr === dateStr ? { year: l.year, month: l.month, day: l.day, isLeap: l.isLeap === true } : null;

  return {
    dateStr,
    lunar,
    gender: obj.gender === 'M' || obj.gender === 'F' ? obj.gender : '',
    timeStr: time ? time.timeStr : '',
    hourBranchIdx: hasSlot ? obj.hourBranchIdx : null,
    isNightZi: hasSlot && obj.hourBranchIdx === 0 && obj.isNightZi === true,
    birthCityId: cityIds.has(obj.birthCityId) ? obj.birthCityId : 'seoul',
    currentCityId: cityIds.has(obj.currentCityId) ? obj.currentCityId : '',
    focusTopic: topic ? topic.key : '',
    focusSituation: situation ? situation.key : '',
    name: typeof obj.name === 'string' ? obj.name.slice(0, 20).trim() : '',
  };
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
    if (!raw) return null;
    const clean = sanitizeStoredProfile(JSON.parse(raw));
    if (!clean) localStorage.removeItem(STORAGE_PROFILE_KEY);
    return clean;
  } catch {
    saveProfile(null);
    return null;
  }
}

// profile 이 없으면 lucky: 로 시작하는 저장값을 모두 지운다 (입력 중이던 값 포함)
function saveProfile(profile) {
  try {
    if (profile) {
      localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
      return;
    }
    for (const store of [localStorage, sessionStorage]) {
      const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
      for (const k of keys) if (k && k.startsWith('lucky:')) store.removeItem(k);
    }
  } catch {
    // 저장소가 막힌 브라우저에서도 화면은 그대로 쓸 수 있다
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

// 가족에게 태어난 시각을 물어보는 메시지: 공유 시트가 있으면 바로 열고, 없으면 복사한다
async function askMom() {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text: ASK_MOM_MESSAGE });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  copyText(ASK_MOM_MESSAGE, '물어볼 메시지를 복사했어요. 메신저에 붙여 넣어 보내세요.');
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
  const tryBtn = el('button', { type: 'button', class: 'btn btn-seal' }, state.profile ? '내 사주 결과 보기' : '내 사주에도 대운이 들었나 보기');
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

/* ---------- 화면 전환과 뒤로 가기 ---------- */

function switchView(nextView, moveFocus = false) {
  state.view = nextView;
  document.body.dataset.view = nextView;
  for (const key of VIEWS) $(`view-${key}`).hidden = key !== nextView;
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

// 사용자가 눌러서 옮긴 화면은 기록에 남겨 휴대폰 뒤로 가기로 돌아올 수 있게 한다
function navigate(view) {
  if (state.view !== view) history.pushState({ view }, '');
  switchView(view, true);
}

function updateTitle() {
  const titles = {
    home: `${getDayLabel(state.dateStr)} 대운이 든 사주, ${state.spotlight.stem.name} | 오늘의 럭키`,
    intake: `내 사주 채우기 ${state.step} / ${LAST_STEP} | 오늘의 럭키`,
    me: '내 사주 결과 | 오늘의 럭키',
    compat: '오늘 둘의 합 | 오늘의 럭키',
  };
  document.title = titles[state.view];
}

function goToMine() {
  if (state.fortune) navigate('me');
  else openIntake();
}

function onPopState(e) {
  if (state.afterBack) {
    const done = state.afterBack;
    state.afterBack = null;
    done();
    return;
  }
  if (!e.state) return; // 본문 바로가기 같은 # 이동
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  if (e.state.view === 'intake') {
    restoreDraft();
    switchView('intake');
    showStep(e.state.step, true);
  } else {
    switchView(VIEWS.includes(e.state.view) ? e.state.view : 'home', true);
  }
}

function recomputeData() {
  state.board = getDailyStemFlow(state.dateStr);
  state.spotlight = getTodayDaewunSpotlight(state.dateStr);
  state.fortune = null;
  if (!state.profile) return;
  try {
    state.fortune = getPersonalFortune(state.profile, state.dateStr);
    if (!state.domainPicked) state.activeDomain = state.profile.focusTopic || state.fortune.daily.focusDomain;
  } catch (err) {
    console.error(err);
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
  const { board, spotlight } = state;
  const { stem, representative: rep } = spotlight;
  const dayLabel = getDayLabel(state.dateStr);

  $('home-kicker').textContent = `${dayLabel} 대운이 든 사주`;
  $('btn-today').setAttribute('aria-pressed', String(dayLabel === '오늘'));

  const star = $('hero-star');
  clearNode(star);
  star.className = `star el-${stem.element}`;
  star.append(
    el(
      'div',
      {},
      el('p', { class: 'star-kind' }, el('span', { class: 'hanja', text: stem.hanja }), ` · ${stem.plainElement} 기질`, spotlight.hasGuiin && el('span', { class: 'guest-tag', text: '귀인 오는 날' })),
      el('h1', { id: 'home-heading', class: 'star-name', tabindex: '-1' }, el('span', { class: 'sr-only', text: `${dayLabel} 대운이 든 사주, ` }), stem.name)
    ),
    stemSym(stem.stemIdx)
  );

  const scene = $('day-scene');
  clearNode(scene);
  scene.appendChild(daySceneSvg(board.todayPillar));

  const story = $('hero-story');
  clearNode(story);
  story.append(
    el('p', { class: 'star-headline', text: spotlight.headline }),
    el('p', { class: 'star-story', text: `${spotlight.story} ${spotlight.help}` }),
    el('p', { class: 'fine star-term', text: '여기서 대운은 하루짜리 큰 운이에요. 10년마다 바뀌는 진짜 대운은 내 사주에서 볼 수 있어요.' })
  );

  const person = $('hero-person');
  clearNode(person);
  person.append(
    el('h2', { class: 'person-title', text: '이런 사람이에요' }),
    el('p', { class: 'person-line', text: spotlight.person }),
    el('p', { class: 'person-profile', text: stem.profile }),
    el(
      'p',
      { class: 'person-rep' },
      `그중에서도 ${dayLabel} 제일 빛나는 조합은 `,
      el('strong', { text: rep.profile.alias }),
      `, ${rep.pillar.name} 일주 `,
      el('span', { class: 'hanja', text: rep.pillar.hanja })
    )
  );

  $('hook-line').textContent = spotlight.hook;
  $('board-title').textContent = `열 가지 기질의 ${dayLabel}`;
  $('board-count').textContent = board.groups.map((g) => `${g.label} ${g.items.length}`).join(' · ');
  $('start-card').hidden = Boolean(state.fortune);
  renderSummary();
  renderBoard();
}

function renderSummary() {
  const box = $('my-summary');
  clearNode(box);
  box.hidden = !state.fortune;
  if (!state.fortune) return;
  const { daily, saju, isSpotlight, nextSpotlight } = state.fortune;
  const dayLabel = getDayLabel(state.dateStr);
  const openBtn = el('button', { type: 'button', class: 'btn btn-seal' }, '내 사주 결과 보기');
  const editBtn = el('button', { type: 'button', class: 'btn btn-line' }, '정보 수정');
  box.classList.toggle('is-star', isSpotlight);
  addTo(
    box,
    el(
      'div',
      { class: `summary-top el-${daily.stem.element}` },
      stemSym(daily.stem.stemIdx),
      el(
        'div',
        {},
        el('p', { class: 'summary-kind', text: `${saju.input.name ? `${saju.input.name}, ` : ''}${daily.stem.name} 기질` }),
        el('h2', { class: 'summary-name', text: isSpotlight ? `${dayLabel} 대운 주인공이 바로 나예요!` : daily.profile.alias })
      )
    ),
    el('div', { class: 'summary-flow' }, flowTag(daily.flow, `${dayLabel} ${daily.flowLabel}`), el('p', { text: daily.headline })),
    nextSpotlight &&
      el('p', { class: 'summary-next' }, `내 기질이 ${isSpotlight ? '다시 ' : ''}대운 주인공이 되는 다음 날은 `, el('strong', { text: formatMonthDay(nextSpotlight.dateStr) }), '이에요.'),
    el('div', { class: 'btn-row' }, openBtn, editBtn)
  );
  openBtn.addEventListener('click', () => navigate('me'));
  editBtn.addEventListener('click', () => openEditProfileDialog());
}

function renderBoard() {
  const root = $('stem-board');
  clearNode(root);
  const star = state.spotlight.stem.stemIdx;
  const mine = state.fortune ? state.fortune.daily.stem.stemIdx : -1;

  for (const g of state.board.groups) {
    const list = el('ul', { class: 'stem-list' });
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
            s.stemIdx === star && el('span', { class: 'star-tag', text: '대운' }),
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
  cta.textContent = state.fortune ? '내 사주 결과 보기' : '내 사주에도 대운이 들었나 보기';
  $('stem-dialog').showModal();
  $('stem-dialog').scrollTop = 0;
}

/* ---------- 내 사주 ---------- */

function renderMeView() {
  const has = Boolean(state.fortune);
  $('me-empty-state').hidden = has;
  $('me-content').hidden = !has;
  if (!has) return;
  renderAnswer();
  renderReceipt();
  renderFocus();
  renderDomains();
  renderDaewun();
  renderCharacter();
}

// 홈에서 던진 질문 "내 사주에도 대운이 들었나"에 대한 답
function renderAnswer() {
  const { daily, spotlight, isSpotlight, nextSpotlight } = state.fortune;
  const dayLabel = getDayLabel(state.dateStr);
  const box = $('my-answer');
  clearNode(box);
  box.className = `answer el-${daily.stem.element}${isSpotlight ? ' is-star' : ''}`;
  const next = nextSpotlight && formatMonthDay(nextSpotlight.dateStr);
  const left = nextSpotlight && (nextSpotlight.daysLeft === 1 ? '바로 다음 날이에요.' : `${nextSpotlight.daysLeft}일 남았어요.`);
  if (isSpotlight) {
    box.append(
      stemSym(daily.stem.stemIdx),
      el(
        'div',
        {},
        el('h2', { id: 'answer-title', class: 'answer-title', text: `맞아요, ${dayLabel} 대운이 든 사주가 바로 당신이에요!` }),
        el('p', { text: `${spotlight.story} ${spotlight.help}` }),
        next && el('p', { class: 'answer-meta', text: `다음 차례는 ${next}이에요.` })
      )
    );
    return;
  }
  box.append(
    stemSym(daily.stem.stemIdx),
    el(
      'div',
      {},
      el('p', { class: 'answer-meta', text: `${dayLabel} 대운은 ${spotlight.stem.name}에게 갔어요. 나는 ${josa(daily.stem.name, '이고', '고')}, ${josa(daily.flowLabel, '이에요', '예요')}.` }),
      el('h2', { id: 'answer-title', class: 'answer-title' }, '내 차례는 ', el('span', { class: 'nowrap', text: next }), '이에요'),
      el('p', { text: `${josa(daily.stem.name, '이', '가')} 대운 주인공이 되는 가장 가까운 날이에요. ${left}` })
    )
  );
}

function renderReceipt() {
  const { saju, daily } = state.fortune;
  const card = $('my-receipt-card');
  clearNode(card);
  // 영수증은 캡처해서 올리는 자리라 생년월일은 넣지 않고, 이름도 '별명 넣기'를 켰을 때만 넣는다
  card.append(
    el(
      'div',
      { class: 'ticket-meta' },
      el(
        'div',
        {},
        el('strong', { text: `${getDayLabel(daily.dateStr)}의 운세 영수증` }),
        el('span', { class: 'mono', text: formatDate(daily.dateStr) }),
        el('br'),
        el('span', { class: 'mono', text: `No. ${daily.issueNo}` })
      ),
      el('span', { class: 'day-stamp', 'aria-hidden': 'true', text: daily.todayPillar.hanja })
    ),
    whoBlock(daily, $('chk-share-nickname').checked ? saju.input.name : ''),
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

// 결과 화면 안에서 한 번 눌러 채우는 값(성별, 관심사). 누른 자리의 새 제목으로 초점을 옮긴다
function patchProfile(patch, focusId) {
  state.profile = { ...state.profile, ...patch };
  if (patch.focusTopic) state.domainPicked = false;
  saveProfile(state.profile);
  refreshAll();
  $(focusId).focus({ preventScroll: true });
}

function quickButtons(options, onPick) {
  return el(
    'div',
    { class: 'quick-row' },
    options.map((o) => {
      const btn = el('button', { type: 'button', class: 'btn btn-line' }, o.label);
      btn.addEventListener('click', () => onPick(o.key));
      return btn;
    })
  );
}

function renderFocus() {
  const { focusAdvice: f } = state.fortune;
  const box = $('my-focus');
  clearNode(box);
  if (!f) {
    box.append(
      el('h2', { id: 'focus-title', class: 'section-title', tabindex: '-1', text: '요즘 뭐가 제일 궁금해요?' }),
      el('p', { class: 'section-lede', text: '하나만 고르면 내 상황에 맞춘 풀이가 여기에 나와요.' }),
      quickButtons(FOCUS_TOPICS, (key) => patchProfile({ focusTopic: key, focusSituation: '' }, 'focus-title'))
    );
    return;
  }
  const topic = FOCUS_TOPICS.find((t) => t.key === f.topic);
  box.append(
    el(
      'p',
      { class: 'focus-kicker' },
      sym(TOPIC_SYMBOLS[f.topic], 24, 'sym-mark'),
      el('span', { text: `내가 고른 관심사: ${f.topicLabel}${f.situationLabel ? `, ${f.situationLabel}` : ''}` }),
      flowTag(f.flow, f.flowLabel)
    ),
    el('h2', { id: 'focus-title', class: 'focus-title', tabindex: '-1', text: f.title }),
    el('p', { text: f.body }),
    el('p', { class: 'tip' }, el('strong', { text: '오늘 해 볼 일' }), f.tip)
  );
  if (!f.situation) {
    box.append(
      el('p', { class: 'fine focus-more', text: `상황까지 고르면 더 딱 맞게 풀어 드려요. ${topic.ask}` }),
      quickButtons(topic.situations, (key) => patchProfile({ focusSituation: key }, 'focus-title'))
    );
  }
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

/* ---------- 10년 대운 ---------- */

function renderDaewun() {
  const { daewun } = state.fortune;
  const box = $('my-daewun');
  clearNode(box);
  box.append(el('h2', { id: 'daewun-title', class: 'section-title', tabindex: '-1', text: '나의 10년 대운' }));
  if (!daewun) {
    box.append(
      el('p', { class: 'section-lede', text: '성별만 알려 주면 10년마다 바뀌는 나의 큰 운(대운)이 바로 열려요.' }),
      quickButtons([{ key: 'M', label: '남성' }, { key: 'F', label: '여성' }], (gender) => patchProfile({ gender }, 'daewun-title'))
    );
    return;
  }

  const shown = state.daewunIndex ?? (daewun.currentIndex >= 0 ? daewun.currentIndex : daewun.phase === 'before' ? 0 : daewun.periods.length - 1);
  const detail = el('div', { class: 'dw-detail', id: 'daewun-detail', 'aria-live': 'polite' });
  const buttons = daewun.periods.map((p) => {
    const btn = el(
      'button',
      { type: 'button', class: `dw-item el-${p.pillar.stemElement}${p.isCurrent ? ' is-now' : ''}`, 'aria-controls': 'daewun-detail' },
      el('span', { class: 'dw-year', text: `${p.startYear}년 무렵` }),
      el('span', { class: 'dw-glyph hanja', 'aria-hidden': 'true', text: p.pillar.hanja }),
      el('span', { class: 'dw-name', text: p.pillar.name }),
      p.isCurrent && el('span', { class: 'dw-now', text: '지금' })
    );
    btn.addEventListener('click', () => {
      state.daewunIndex = p.index;
      select(p.index);
    });
    return btn;
  });
  const select = (index) => {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    clearNode(detail);
    detail.append(...daewunDetail(daewun, daewun.periods[index]));
  };

  const track = el('ol', { class: 'dw-track', 'aria-label': '10년 대운 여덟 구간' }, buttons.map((b) => el('li', {}, b)));
  box.append(
    el('p', {
      class: 'section-lede',
      text: `10년마다 삶의 계절이 바뀌어요. 내 대운은 태어난 달에서 ${daewun.forward ? '앞으로 나아가는 순행' : '거슬러 올라가는 역행'}이에요.`,
    }),
    track,
    detail,
    el('p', { class: 'fine', text: '10년 대운은 무조건 대박이라는 뜻이 아니라, 10년 동안 이어지는 삶의 계절을 뜻해요. 해마다 자로 자르듯 바뀌지 않아 ‘무렵’으로 적었어요.' })
  );
  select(shown);
  // 페이지는 움직이지 않고 가로 목록만 지금 구간이 가운데 오도록 민다
  const item = buttons[shown].parentElement;
  track.scrollLeft = item.offsetLeft - (track.clientWidth - item.offsetWidth) / 2;
}

function daewunDetail(daewun, p) {
  const next = daewun.periods[p.index + 1];
  const lead = p.isCurrent ? '지금 지나는 계절' : daewun.phase === 'before' && p.index === 0 ? '곧 시작될 첫 대운' : p.index < daewun.currentIndex || daewun.phase === 'after' ? '지나온 계절' : '앞으로 올 계절';
  return [
    el('p', { class: 'dw-when' }, el('strong', { text: lead }), ` ${p.startYear}년 무렵 ~ ${p.endYear}년 무렵`),
    el('h3', { class: 'dw-theme', text: p.theme }),
    el('p', { class: 'dw-meta', text: `${p.metaphor}, ${p.pillar.name} 대운(${p.skyGod.name}·${p.groundGod.name})` }),
    el('p', { text: p.summary }),
    el('p', { class: 'tip' }, el('strong', { text: '이렇게 지내 보세요' }), p.tip),
    p.isCurrent && next && el('p', { class: 'dw-next', text: `다음 대운은 ${next.startYear}년 무렵, ‘${next.theme}’이에요.` }),
  ].filter(Boolean);
}

/* ---------- 타고난 사주 ---------- */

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

// 출생지의 해 위치로 고친 시각이 시주나 일주를 실제로 바꿨을 때만 눈에 띄게 알린다
function correctionLines(saju) {
  const { input } = saju;
  const lines = [];
  if (saju.clockHourBranchIdx !== null && saju.clockHourBranchIdx !== saju.solarHourBranchIdx) {
    lines.push(
      `시계로는 ${input.timeStr} ${BRANCHES[saju.clockHourBranchIdx]}시지만, ${saju.dstApplied ? '서머타임을 빼고 ' : ''}${input.birthCity.name} 해 위치로는 ${saju.solarTimeStr} ${BRANCHES[saju.solarHourBranchIdx]}시로 계산했어요.`
    );
  }
  if (saju.dayShiftedBySolarTime) {
    lines.push(`해 위치로 보면 날짜가 바뀌어 ${saju.dayPillar.name} 일주로 계산했어요. 시계 날짜 그대로 보면 ${saju.clockDayPillar.name} 일주예요. 자정 무렵이라 보는 방식에 따라 일주가 달라질 수 있어요.`);
  } else if (saju.hourPillar && saju.hourPillar.branchIdx === 0) {
    lines.push('자정 무렵에 태어나서 보는 방식에 따라 일주가 달라질 수 있어요.');
  }
  return lines;
}

function birthMetaText(profile, saju) {
  const solar = formatDate(profile.dateStr).slice(0, 10);
  const l = profile.lunar;
  const date = l ? `음력 ${l.year}.${l.isLeap ? '윤' : ''}${String(l.month).padStart(2, '0')}.${String(l.day).padStart(2, '0')} → 양력 ${solar} 기준` : `양력 ${solar}`;
  const time = saju.input.timeStr ? formatKoreanTime(saju.input.timeStr) : saju.hourPillar ? `${saju.input.isNightZi ? '자정 전 ' : ''}${saju.hourPillar.branch}시` : '시각 모름';
  return `${date} · ${time} · ${saju.input.birthCity.name}`;
}

function fold(icon, title, badge, present, ...body) {
  return el(
    'details',
    { class: 'fold note-fold' },
    el('summary', { class: present ? 'is-present' : null }, sym(MARK_SYMBOLS[icon], 24, 'sym-mark'), el('h3', { text: title }), badge && el('span', { class: 'fold-note', text: badge })),
    el('div', { class: 'fold-body' }, ...body)
  );
}

function renderCharacter() {
  const { saju, daily, samjae, sinsalCards, cityNote, nameNote } = state.fortune;
  const box = $('my-character');
  clearNode(box);

  const fixes = correctionLines(saju);
  const askBtn = el('button', { type: 'button', class: 'btn btn-line' }, uiSym('ask'), '엄마에게 물어보기');
  const addBtn = el('button', { type: 'button', class: 'btn btn-line' }, uiSym('edit'), '시각 추가하기');
  askBtn.addEventListener('click', askMom);
  addBtn.addEventListener('click', () => openEditProfileDialog('edit-time'));
  const found = sinsalCards.filter((s) => s.status === 'present').map((s) => s.name);

  addTo(
    box,
    el('h2', { class: 'section-title', id: 'character-title', text: '타고난 사주' }),
    el('p', { class: 'char-line', text: `${daily.profile.analogy}.`.replace('..', '.') }),
    el('p', { class: 'char-trait', text: daily.profile.trait }),
    pillarTable(saju),
    el('p', { class: 'fine birth-meta', text: birthMetaText(state.profile, saju) }),
    fixes.length > 0 && el('div', { class: 'callout' }, fixes.map((t) => el('p', { text: t }))),
    !saju.hourPillar &&
      el(
        'div',
        { class: 'callout' },
        el('p', { text: '태어난 시각을 넣으면 비어 있는 두 칸이 채워지고, 숨은 기운도 확실해져요.' }),
        el('div', { class: 'btn-row' }, askBtn, addBtn)
      ),
    elementChart(saju),
    el('p', { class: 'today-link' }, el('strong', { text: '오늘과 내 태어난 날 ' }), daily.branchLine),
    el(
      'div',
      { class: 'folds' },
      nameNote && fold('name', '이름 소리 풀이', nameNote.elements.map(plainEl).join(' · '), nameNote.matchedNeeds.length > 0, el('p', { text: nameNote.summary }), el('p', { class: 'fine', text: nameNote.standard })),
      fold(
        found.length ? sinsalCards.find((s) => s.status === 'present').key : 'hwagae',
        '도화·역마·화개',
        found.length ? found.join(' · ') : saju.hourPillar ? '눈에 띄는 것 없음' : '시각을 넣으면 확실해져요',
        found.length > 0,
        sinsalCards.map((s) => el('div', { class: `sinsal${s.status === 'present' ? ' is-present' : ''}` }, sym(MARK_SYMBOLS[s.key], 24, 'sym-mark'), el('div', {}, el('h4', {}, s.name, el('span', { text: s.badge.replace(`${s.name} `, '') })), el('p', { text: s.summary }))))
      ),
      samjae &&
        fold(
          'samjae',
          `${samjae.targetYear}년 삼재`,
          samjae.active ? samjae.phase : '올해는 아니에요',
          samjae.active,
          el('p', { text: samjae.active ? `${saju.zodiacAnimal}띠는 올해 삼재에 들어요. 큰 계약과 무리한 일정만 한 번 더 살피면 됩니다.` : `${saju.zodiacAnimal}띠는 올해 삼재에 들지 않아요.` })
        ),
      cityNote && fold('city', '지금 사는 곳', saju.input.currentCity.name, false, el('p', { text: cityNote }))
    )
  );
  if (saju.correctionNotes.length > 0) box.append(el('p', { class: 'fine calc-note', text: `계산 참고: ${saju.correctionNotes.join(', ')}` }));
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

// 직접 고른 탭은 날짜를 옮겨도 그대로 둔다
function pickDomainTab(domainKey, focusTab) {
  state.domainPicked = true;
  selectDomainTab(domainKey, focusTab);
}

function setupDomainTabs() {
  const tablist = document.getElementById('domain-tablist');
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

  tablist.addEventListener('click', (e) => {
    const btn = e.target.closest('[role="tab"]');
    if (btn && btn.dataset.domain) pickDomainTab(btn.dataset.domain, false);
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
      pickDomainTab(tabs[next].dataset.domain, true);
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

/* ---------- 입력 부품: 생년월일 · 시각 · 관심사 ---------- */
// 다섯 단계 입력(intake), 정보 수정(edit), 둘의 합(compat-a, compat-b)이 같은 부품을 px 접두사만 바꿔 쓴다

const checkedValue = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value || '';

function setRadio(name, value) {
  for (const input of document.querySelectorAll(`input[name="${name}"]`)) input.checked = input.value === value;
}

function setFieldError(input, errorEl, message) {
  const refs = new Set((input.getAttribute('aria-describedby') || '').split(' ').filter(Boolean));
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
    refs.add(errorEl.id);
  } else {
    input.removeAttribute('aria-invalid');
    refs.delete(errorEl.id);
  }
  errorEl.hidden = !message;
  input.setAttribute('aria-describedby', [...refs].join(' '));
}

// 지금 칸에 있는 값을 읽고, 윤달 선택과 미리보기를 맞춘다. final 은 입력을 마쳤을 때(칸을 벗어남, 제출)
function syncBirth(px, final = false) {
  const read = (isLeap) =>
    parseFlexibleBirthInput($(`${px}-birth`).value, { calendar: checkedValue(`${px}-calendar`), isLeap, todayStr: getTodayKstStr(), allowAmbiguousSixDigit: final });
  let birth = read(false);
  const leapBox = $(`${px}-leap`);
  leapBox.hidden = !birth.hasLeapMonthForInput;
  if (birth.hasLeapMonthForInput) {
    $(`${px}-leap-legend`).textContent = `윤${birth.month}월생인가요?`;
    if (checkedValue(`${px}-leap`) === 'yes') birth = read(true);
  } else {
    setRadio(`${px}-leap`, 'no');
  }
  let text = '';
  if (birth.status === 'ok') {
    const solar = formatKoreanDate(parseDateStr(birth.solarDateStr));
    text = `${birth.lunar ? `음력 ${formatKoreanDate(birth.lunar)} → 양력 ${solar}` : solar} · 만 ${birth.age}세`;
  }
  $(`${px}-birth-preview`).textContent = text;
  return birth;
}

function checkBirth(px) {
  const birth = syncBirth(px, true);
  setFieldError($(`${px}-birth`), $(`${px}-birth-error`), birth.status === 'ok' ? null : birth.message);
  return birth.status === 'ok' ? birth : null;
}

function bindBirth(px, onChange = () => {}) {
  const input = $(`${px}-birth`);
  const refresh = () => {
    setFieldError(input, $(`${px}-birth-error`), null);
    syncBirth(px);
    onChange();
  };
  input.addEventListener('input', refresh);
  input.addEventListener('blur', () => {
    if (!input.value.trim()) return;
    checkBirth(px);
    onChange();
  });
  for (const radio of document.querySelectorAll(`input[name="${px}-calendar"], input[name="${px}-leap"]`)) {
    radio.addEventListener('change', () => {
      refresh();
      if (input.value.trim()) checkBirth(px);
      onChange();
    });
  }
}

// 저장된 생일을 입력칸에 되돌린다 (음력으로 넣었으면 음력 그대로)
function fillBirth(px, profile) {
  const pad = (n) => String(n).padStart(2, '0');
  const l = profile && profile.lunar;
  $(`${px}-birth`).value = !profile ? '' : l ? `${l.year}${pad(l.month)}${pad(l.day)}` : profile.dateStr.replaceAll('-', '');
  setRadio(`${px}-calendar`, l ? 'lunar' : 'solar');
  setRadio(`${px}-leap`, l && l.isLeap ? 'yes' : 'no');
  setFieldError($(`${px}-birth`), $(`${px}-birth-error`), null);
  syncBirth(px, true);
}

// 시각은 숫자, 12시진 버튼, 모름 가운데 하나만 살아 있다
function readTime(px) {
  const raw = $(`${px}-time`).value.trim();
  const none = { timeStr: '', hourBranchIdx: null, isNightZi: false };
  if (raw) {
    const time = parseFlexibleTimeInput(raw);
    return time ? { ...none, status: 'ok', timeStr: time.timeStr } : { ...none, status: 'invalid' };
  }
  const slot = checkedValue(`${px}-slot`);
  if (!slot || slot === 'unknown') return { ...none, status: slot || 'empty' };
  return { ...none, status: 'ok', hourBranchIdx: parseInt(slot, 10), isNightZi: slot.endsWith('n') };
}

const timeErrorText = '1430처럼 24시간 숫자 네 자리로 넣어 주세요.';

function syncTime(px) {
  const birth = syncBirth(px, true);
  const cityId = $(`${px}-birth-city`).value || 'seoul';
  const slots = getShijinSlots(birth.status === 'ok' ? birth.solarDateStr : '2000-06-15', cityId);
  const picked = checkedValue(`${px}-slot`);
  const grid = $(`${px}-shijin`);
  const signature = slots.map((s) => s.rangeText).join('|');
  if (grid.dataset.signature !== signature) {
    grid.dataset.signature = signature;
    clearNode(grid);
    for (const s of slots) {
      const input = el('input', { type: 'radio', name: `${px}-slot`, value: s.key });
      input.checked = s.key === picked;
      grid.appendChild(
        el('label', { class: 'choice shijin-item' }, input, el('span', {}, el('b', { text: s.name }), el('small', { text: s.mood }), el('small', { class: 'mono', text: s.rangeText })))
      );
    }
  }

  const time = readTime(px);
  let text = '';
  if (time.status === 'unknown') text = '시각 없이 여섯 글자로 볼게요. 나중에 언제든 넣을 수 있어요.';
  if (time.status === 'ok' && birth.status === 'ok') {
    const saju = calculateSaju({ dateStr: birth.solarDateStr, birthCityId: cityId, ...time });
    if (time.timeStr) {
      const sun = saju.solarTimeStr !== time.timeStr ? ` ${saju.input.birthCity.name} 해 위치로는 ${formatKoreanTime(saju.solarTimeStr)},` : '';
      text = `${formatKoreanTime(time.timeStr)}.${sun} ${saju.hourPillar.branch}시예요.`;
    } else {
      const slot = slots.find((s) => s.hourBranchIdx === time.hourBranchIdx && s.isNightZi === time.isNightZi);
      text = `${slot.label}, 시계로는 ${slot.rangeText} 사이예요.`;
    }
    if (saju.hourPillar.branchIdx === 0) text += ' 자정 무렵은 보는 방식에 따라 일주가 달라질 수 있어요.';
  }
  $(`${px}-time-preview`).textContent = text;
  return time;
}

function checkTimeField(px) {
  const time = syncTime(px);
  setFieldError($(`${px}-time`), $(`${px}-time-error`), time.status === 'invalid' ? timeErrorText : null);
  return time.status === 'invalid' ? null : time;
}

function bindTime(px, onChange = () => {}) {
  const input = $(`${px}-time`);
  input.addEventListener('input', () => {
    if (input.value.trim()) setRadio(`${px}-slot`, '');
    setFieldError(input, $(`${px}-time-error`), null);
    syncTime(px);
    onChange();
  });
  input.addEventListener('blur', () => checkTimeField(px));
  input.closest('.time-field').addEventListener('change', (e) => {
    if (e.target.name !== `${px}-slot`) return;
    input.value = '';
    checkTimeField(px);
    onChange();
  });
  $(`${px}-birth-city`).addEventListener('change', () => {
    syncTime(px);
    onChange();
  });
}

function fillTime(px, profile) {
  $(`${px}-birth-city`).value = profile.birthCityId || 'seoul';
  $(`${px}-time`).value = profile.timeStr ? profile.timeStr.replace(':', '') : '';
  syncTime(px); // 시진 버튼을 먼저 그린 뒤 고른다
  setRadio(`${px}-slot`, Number.isInteger(profile.hourBranchIdx) ? `${profile.hourBranchIdx}${profile.isNightZi ? 'n' : ''}` : '');
  checkTimeField(px);
}

// 주제를 고르면 바로 아래에 세부 상황이 열린다
function mountFocus(px, { withNone = false, onChange = () => {} } = {}) {
  const options = withNone ? [...FOCUS_TOPICS, { key: '', label: '고르지 않음' }] : FOCUS_TOPICS;
  const topicBox = el(
    'fieldset',
    { class: 'bare-fieldset' },
    el('legend', { class: withNone ? null : 'sr-only', text: '요즘 제일 궁금한 주제' }),
    el(
      'div',
      { class: 'choice-grid is-two' },
      options.map((t) =>
        el(
          'label',
          { class: `choice${t.key ? ' is-topic' : ' is-row'}` },
          el('input', { type: 'radio', name: `${px}-topic`, value: t.key }),
          el('span', {}, t.key && sym(TOPIC_SYMBOLS[t.key], 24, 'sym-mark'), el('b', { text: t.label }), t.hint && !withNone && el('small', { text: t.hint }))
        )
      )
    )
  );
  const situationBox = el('fieldset', { class: 'bare-fieldset situation', id: `${px}-situation`, hidden: true });
  $(`${px}-focus`).append(topicBox, situationBox);
  topicBox.addEventListener('change', () => {
    renderSituations(px, '');
    onChange();
  });
  situationBox.addEventListener('change', onChange);
}

function renderSituations(px, picked) {
  const topic = FOCUS_TOPICS.find((t) => t.key === checkedValue(`${px}-topic`));
  const box = $(`${px}-situation`);
  clearNode(box);
  box.hidden = !topic;
  if (!topic) return;
  box.append(
    el('legend', { text: topic.ask }),
    el(
      'div',
      { class: 'choice-grid is-two' },
      topic.situations.map((s) => {
        const input = el('input', { type: 'radio', name: `${px}-situation`, value: s.key });
        input.checked = s.key === picked;
        return el('label', { class: 'choice' }, input, el('span', { text: s.label }));
      })
    )
  );
}

function fillFocus(px, topic, situation) {
  setRadio(`${px}-topic`, topic || '');
  renderSituations(px, situation);
}

const readFocus = (px) => ({ focusTopic: checkedValue(`${px}-topic`), focusSituation: checkedValue(`${px}-situation`) });

function populateCitySelects() {
  for (const id of ['intake-birth-city', 'edit-birth-city']) $(id).append(...CITIES.map((c) => el('option', { value: c.id, text: c.name })));
  $('edit-current-city').append(el('option', { value: '', text: '선택 안 함' }), ...CITIES.map((c) => el('option', { value: c.id, text: c.name })));
}

// 한글 조합 중에 누른 Enter 로 폼이 제출되지 않게 한다
function guardComposition(form) {
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault();
  });
}

/* ---------- 다섯 단계 입력 ---------- */

function saveDraft() {
  const time = readTime('intake');
  const draft = {
    birth: $('intake-birth').value,
    calendar: checkedValue('intake-calendar'),
    leap: checkedValue('intake-leap'),
    gender: checkedValue('intake-gender'),
    time: $('intake-time').value,
    slot: checkedValue('intake-slot'),
    city: $('intake-birth-city').value,
    topic: checkedValue('intake-topic'),
    situation: checkedValue('intake-situation'),
    name: $('intake-name').value,
    hasTime: time.status === 'ok',
  };
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // 저장소가 막혀 있으면 화면에 넣은 값만으로 진행한다
  }
}

function restoreDraft() {
  let d = null;
  try {
    d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
  } catch {
    d = null;
  }
  if (!d || typeof d !== 'object') d = {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 20) : '');
  $('intake-birth').value = str(d.birth);
  setRadio('intake-calendar', d.calendar === 'lunar' ? 'lunar' : 'solar');
  setRadio('intake-leap', d.leap === 'yes' ? 'yes' : 'no');
  setRadio('intake-gender', str(d.gender));
  $('intake-birth-city').value = CITIES.some((c) => c.id === d.city) ? d.city : 'seoul';
  $('intake-time').value = str(d.time);
  syncTime('intake');
  setRadio('intake-slot', str(d.slot));
  fillFocus('intake', str(d.topic), str(d.situation));
  $('intake-name').value = str(d.name);
  syncTime('intake');
}

function clearDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // 지울 것이 없다
  }
}

// 지금까지 넣은 값으로 만든 프로필. 생일이 아직 없으면 null
function readIntakeProfile() {
  const birth = syncBirth('intake', true);
  if (birth.status !== 'ok') return null;
  const { status, ...time } = readTime('intake');
  return sanitizeStoredProfile({
    dateStr: birth.solarDateStr,
    lunar: birth.lunar,
    gender: checkedValue('intake-gender'),
    ...time,
    birthCityId: $('intake-birth-city').value,
    currentCityId: state.profile ? state.profile.currentCityId : '',
    ...readFocus('intake'),
    name: $('intake-name').value,
  });
}

// 위쪽 여덟 칸: 생일을 넣으면 여섯 글자, 시각까지 넣으면 여덟 글자가 찬다
function renderSlots() {
  const typed = parseFlexibleBirthInput($('intake-birth').value, { calendar: checkedValue('intake-calendar'), todayStr: getTodayKstStr() });
  const profile = state.step === 1 && typed.status === 'incomplete' && document.activeElement === $('intake-birth') ? null : readIntakeProfile();
  const saju = profile ? calculateSaju(profile) : null;
  const cols = [
    ['해', saju && saju.yearPillar],
    ['달', saju && saju.monthPillar],
    ['날', saju && saju.dayPillar],
    ['시', saju && saju.hourPillar],
  ];
  const box = $('intake-slots');
  const before = [...box.querySelectorAll('.slot')].map((n) => n.textContent);
  clearNode(box);
  let i = 0;
  for (const [label, p] of cols) {
    const cell = (glyph, element) => {
      const isNew = glyph && before[i] !== glyph;
      i += 1;
      return el('span', { class: `slot${glyph ? ` is-filled el-${element}` : ''}${isNew ? ' is-new' : ''}` }, glyph || '');
    };
    box.appendChild(
      el('span', { class: `slot-col${label === '날' ? ' is-me' : ''}` }, el('span', { class: 'slot-label', text: label }), cell(p && p.stemHanja, p && p.stemElement), cell(p && p.branchHanja, p && p.branchElement))
    );
  }
  const count = saju ? (saju.hourPillar ? 8 : 6) : 0;
  box.setAttribute('aria-label', count ? `사주 여덟 칸 중 ${count === 8 ? '여덟' : '여섯'} 칸이 찼어요: ${cols.filter(([, p]) => p).map(([, p]) => p.name).join(', ')}` : '사주 여덟 칸이 비어 있어요');

  const note = $('intake-slots-note');
  const stemIdx = saju ? saju.dayPillar.stemIdx : -1;
  const text = saju ? `${formatKoreanDate(parseDateStr(profile.dateStr))}생, 타고난 기질은 ${TEN_STEM_NATURES[stemIdx].name}` : '숫자를 넣으면 이 여덟 칸이 내 사주로 채워져요.';
  if (note.dataset.text !== text) {
    note.dataset.text = text;
    clearNode(note);
    note.className = `slots-note${saju ? ` is-found el-${TEN_STEM_NATURES[stemIdx].element}` : ''}`;
    if (saju) {
      note.append(
        stemSym(stemIdx),
        el('span', {}, el('small', { text: `${formatKoreanDate(parseDateStr(profile.dateStr))}생` }), el('strong', { text: `${TEN_STEM_NATURES[stemIdx].name} 기질이네요` }), el('small', { text: STEM_PROFILES[stemIdx] }))
      );
    } else {
      note.append(text);
    }
  }
  return { profile, saju };
}

function renderIntake() {
  const { profile, saju } = renderSlots();

  const daewun = saju && calculateDaewun(saju, profile.gender, getTodayKstStr());
  const now = daewun && (daewun.current ? ` 지금은 ‘${daewun.current.theme}’을 지나고 있어요.` : daewun.phase === 'before' ? ` 첫 대운은 ${daewun.next.startYear}년 무렵에 시작해요.` : '');
  $('intake-gender-reward').textContent = daewun ? `10년 대운이 ${daewun.forward ? '순행' : '역행'}으로 열렸어요.${now}` : '';

  const timeBtn = document.querySelector('[data-step="3"] [data-next]');
  timeBtn.textContent = ['empty', 'unknown'].includes(readTime('intake').status) ? '시각 없이 다음' : '다음';

  const name = $('intake-name').value.trim();
  const sound = analyzeHangulName(name);
  $('intake-name-preview').textContent = sound ? `${sound.name} → ${sound.elements.map(plainEl).join(' · ')}` : name ? '한글 이름이면 소리 풀이도 볼 수 있어요.' : '';
  $('btn-intake-finish').textContent = name ? `${name}님의 사주 결과 보기` : '내 사주 결과 보기';
}

function showStep(step, focusTitle = false) {
  // 앞 단계가 비어 있으면(기록에 남은 주소로 건너뛴 경우) 빈 단계부터 다시 묻는다
  let target = Math.max(1, Math.min(LAST_STEP, Number(step) || 1));
  if (target > 1 && syncBirth('intake', true).status !== 'ok') target = 1;
  else if (target > 2 && !checkedValue('intake-gender')) target = 2;
  state.step = target;
  for (const box of document.querySelectorAll('.step')) box.hidden = Number(box.dataset.step) !== target;
  document.querySelectorAll('.steps > li').forEach((li, i) => {
    if (i + 1 === target) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
    li.classList.toggle('is-done', i + 1 < target);
  });
  $('intake-count').textContent = `${target} / ${LAST_STEP}`;
  if (target === 3) syncTime('intake');
  renderIntake();
  updateTitle();
  window.scrollTo({ top: 0, behavior: 'auto' });
  const first = { 1: 'intake-birth', 5: 'intake-name' }[target];
  $(first && !focusTitle ? first : `step-title-${target}`).focus({ preventScroll: true });
}

// 누른 순간에 입력칸으로 초점을 옮겨야 아이폰에서 숫자 키패드가 바로 올라온다
function openIntake() {
  restoreDraft();
  history.pushState({ view: 'intake', step: 1 }, '');
  switchView('intake');
  showStep(1);
}

function goNextStep() {
  saveDraft();
  history.pushState({ view: 'intake', step: state.step + 1 }, '');
  showStep(state.step + 1);
}

function submitStep() {
  if (state.step === 1) {
    if (checkBirth('intake')) goNextStep();
    else $('intake-birth').focus();
  } else if (state.step === 2) {
    const ok = Boolean(checkedValue('intake-gender'));
    showGenderError(!ok);
    if (ok) goNextStep();
    else document.querySelector('input[name="intake-gender"]').focus();
  } else if (state.step === 3) {
    if (checkTimeField('intake')) goNextStep();
    else $('intake-time').focus();
  } else if (state.step === 4) {
    goNextStep();
  } else {
    finishIntake();
  }
}

function showGenderError(show) {
  for (const input of document.querySelectorAll('input[name="intake-gender"]')) {
    setFieldError(input, $('intake-gender-error'), show ? '남성과 여성 중 하나를 골라 주세요. 10년 대운의 방향이 달라져요.' : null);
  }
}

function finishIntake() {
  const profile = readIntakeProfile();
  if (!profile) {
    showStep(1);
    return;
  }
  clearDraft();
  applyProfile(profile);
  // 입력 단계들을 기록에서 걷어 내, 결과에서 뒤로 가면 입력이 아니라 홈으로 돌아가게 한다
  const depth = history.state && history.state.view === 'intake' ? history.state.step : 0;
  const push = () => history.pushState({ view: 'me' }, '');
  if (depth) {
    state.afterBack = push;
    history.go(-depth);
  } else {
    push();
  }
  switchView('me', true);
  printReceipt();
}

function bindIntake() {
  const form = $('intake-form');
  const onChange = () => {
    saveDraft();
    renderIntake();
  };
  bindBirth('intake', onChange);
  bindTime('intake', onChange);
  mountFocus('intake', { onChange });
  $('intake-name').addEventListener('input', onChange);
  for (const input of document.querySelectorAll('input[name="intake-gender"]')) {
    input.addEventListener('change', () => {
      showGenderError(false);
      onChange();
    });
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitStep();
  });
  $('btn-intake-back').addEventListener('click', () => history.back());
  form.addEventListener('click', (e) => {
    if (!e.target.closest('[data-skip]')) return;
    if (state.step === 4) {
      fillFocus('intake', '', '');
      goNextStep();
    } else {
      $('intake-name').value = '';
      finishIntake();
    }
  });
}

/* ---------- 정보 수정 ---------- */

function applyProfile(profile) {
  state.profile = profile;
  state.domainPicked = false;
  state.daewunIndex = null;
  saveProfile(profile);
  syncCompatFromProfile(true);
  clearCompatResult();
  refreshAll();
}

function openEditProfileDialog(focusId = '') {
  const p = state.profile;
  if (!p) return;
  fillBirth('edit', p);
  setRadio('edit-gender', p.gender);
  fillTime('edit', p);
  $('edit-current-city').value = p.currentCityId;
  fillFocus('edit', p.focusTopic, p.focusSituation);
  $('edit-name').value = p.name;
  const dialog = $('profile-dialog');
  dialog.showModal();
  dialog.scrollTop = 0;
  if (focusId) $(focusId).focus();
}

function submitEdit() {
  const birth = checkBirth('edit');
  const time = checkTimeField('edit');
  if (!birth || !time) {
    $(birth ? 'edit-time' : 'edit-birth').focus();
    return;
  }
  const { status, ...timeFields } = time;
  const profile = sanitizeStoredProfile({
    dateStr: birth.solarDateStr,
    lunar: birth.lunar,
    gender: checkedValue('edit-gender'),
    ...timeFields,
    birthCityId: $('edit-birth-city').value,
    currentCityId: $('edit-current-city').value,
    ...readFocus('edit'),
    name: $('edit-name').value,
  });
  $('profile-dialog').close();
  applyProfile(profile);
  showToast('정보를 저장했어요.');
}

function syncCompatFromProfile(forceOverwrite) {
  if (!state.profile) return;
  const nameA = $('compat-name-a');
  if (forceOverwrite || !$('compat-a-birth').value) fillBirth('compat-a', state.profile);
  if (forceOverwrite || !nameA.value) nameA.value = state.profile.name.slice(0, 16);
}

function resetAllUserState() {
  state.profile = null;
  state.domainPicked = false;
  state.daewunIndex = null;
  saveProfile(null);
  for (const id of ['intake-form', 'edit-profile-form', 'compat-form']) $(id).reset();
  for (const px of ['intake', 'edit', 'compat-a', 'compat-b']) fillBirth(px, null);
  for (const px of ['intake', 'edit']) {
    renderSituations(px, '');
    checkTimeField(px);
  }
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

function syncTodayIfMidnightPassed() {
  const realToday = getTodayKstStr();
  if (state.autoToday && state.dateStr !== realToday) {
    state.dateStr = realToday;
    state.daewunIndex = null;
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
    btn.addEventListener('click', () => navigate(btn.dataset.view));
  }
  window.addEventListener('popstate', onPopState);
  $('btn-prev-day').addEventListener('click', () => moveDay(-1));
  $('btn-today').addEventListener('click', () => moveDay(0));
  $('btn-next-day').addEventListener('click', () => moveDay(1));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncTodayIfMidnightPassed();
  });
  window.addEventListener('pageshow', syncTodayIfMidnightPassed);

  for (const form of document.querySelectorAll('.form')) guardComposition(form);
  for (const btn of document.querySelectorAll('[data-ask-mom]')) btn.addEventListener('click', askMom);

  bindIntake();
  $('btn-start-intake').addEventListener('click', openIntake);
  $('btn-go-input').addEventListener('click', openIntake);

  bindBirth('edit', () => syncTime('edit'));
  bindTime('edit');
  mountFocus('edit', { withNone: true });
  $('edit-profile-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitEdit();
  });
  $('btn-open-profile-edit').addEventListener('click', () => openEditProfileDialog());
  $('btn-reset-profile').addEventListener('click', () => {
    resetAllUserState();
    $('profile-dialog').close();
    refreshAll();
    navigate('home');
    showToast('저장된 정보를 모두 지웠어요.');
  });

  bindBirth('compat-a');
  bindBirth('compat-b');
  $('compat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const a = checkBirth('compat-a');
    const b = checkBirth('compat-b');
    if (!a || !b) {
      $(a ? 'compat-b-birth' : 'compat-a-birth').focus();
      return;
    }
    state.compatInput = { dateStrA: a.solarDateStr, nameA: $('compat-name-a').value, dateStrB: b.solarDateStr, nameB: $('compat-name-b').value };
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

  $('btn-save-spotlight').addEventListener('click', (e) => {
    const { spotlight } = state;
    const sample = `${buildSpotlightShareText(spotlight)}${STEMS_HANJA.join('')}${spotlight.todayPillar.hanja}${spotlight.weather.title}귀인 오는 날여기서 하루짜리 큰 운`;
    openImageDialog(e.currentTarget, sample, () => renderSpotlightPosterCanvas(spotlight), `lucky-star-${spotlight.dateStr}.png`, '오늘 대운이 든 사주 포스터');
  });
  $('btn-save-board').addEventListener('click', (e) => {
    const { board } = state;
    const sample = buildBoardShareText(board) + board.byStem.map((s) => s.hanja).join('') + board.todayPillar.hanja;
    openImageDialog(e.currentTarget, sample, () => renderStemBoardCanvas(board), `lucky-10-${board.dateStr}.png`, '열 가지 기질 포스터');
  });
  $('btn-copy-board').addEventListener('click', () => {
    copyText(buildSpotlightShareText(state.spotlight, state.board, buildSafeShareUrl({})), '오늘 대운이 든 사주 이야기를 복사했어요.');
  });

  $('chk-share-nickname').addEventListener('change', () => {
    if (state.fortune) renderReceipt();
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

// 새로고침하면 보던 화면과 입력 단계로 돌아온다. 공유 링크로 처음 들어온 경우는 항상 홈이다
function restoreFromHistory() {
  const saved = history.state;
  if (saved && saved.view === 'intake') {
    restoreDraft();
    switchView('intake');
    showStep(saved.step, true);
  } else if (saved && VIEWS.includes(saved.view)) {
    switchView(saved.view);
  } else {
    history.replaceState({ view: 'home' }, '');
    switchView('home');
  }
}

function init() {
  for (const slot of document.querySelectorAll('[data-icon]')) slot.appendChild(uiSym(slot.dataset.icon));
  populateCitySelects();
  setupDomainTabs();
  setupDialogFallbacks();
  renderCompatIdle();
  bindEvents();

  state.profile = loadProfile();
  refreshAll();
  renderSharedPreviewFromUrl();
  restoreFromHistory();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
