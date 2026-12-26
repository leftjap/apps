// 오늘의 럭키 UI 컨트롤러 (XSS 안전 DOM 생성, 접근성 탭·모달, 손상 저장 복구, 자정 자동 갱신)

import {
  CITIES,
  ELEMENT_LABELS,
  getTodayKstStr,
  parseDateStr,
  parseTimeStr,
} from './saju.js';
import {
  getDailyZodiacRanking,
  getPersonalFortune,
  getPillarDailyCard,
  getTodayCompatibility,
} from './fortune.js';
import {
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  buildSnsRankingText,
  canvasToDataUrl,
  downloadCanvasPng,
  renderCompatCardCanvas,
  renderPersonalCardCanvas,
  renderZodiacRankingCanvas,
} from './card.js';

const STORAGE_PROFILE_KEY = 'lucky:profile';
const DOMAIN_LABELS = { love: '연애', money: '돈', work: '일', condition: '컨디션' };

const state = {
  view: 'home',
  dateStr: getTodayKstStr(),
  autoToday: true,
  profile: null,
  fortune: null,
  ranking: null,
  compat: null,
  activeDomain: 'love',
  toastTimer: null,
  pendingImage: null,
};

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

function formatKoreanDate(dateStr) {
  const p = parseDateStr(dateStr);
  if (!p) return dateStr;
  const wd = ['일', '월', '화', '수', '목', '금', '토'][new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${p.year}.${String(p.month).padStart(2, '0')}.${String(p.day).padStart(2, '0')} (${wd})`;
}

function getDayLabel(dateStr) {
  const today = getTodayKstStr();
  if (dateStr === today) return '오늘';
  const p = parseDateStr(dateStr);
  return p ? `${p.month}월 ${p.day}일` : dateStr;
}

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

async function copyText(text, okMsg = '클립보드에 복사했어요!') {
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

function openImageSaveDialog(canvas, filename, titleText) {
  const dialog = document.getElementById('image-dialog');
  const preview = document.getElementById('image-dialog-preview');
  const titleEl = document.getElementById('image-dialog-title');
  const shareBtn = document.getElementById('btn-image-share');
  if (!dialog || !preview) return;

  try {
    const dataUrl = canvasToDataUrl(canvas);
    preview.src = dataUrl;
    preview.width = Math.round(canvas.width / 2);
    preview.height = Math.round(canvas.height / 2);
    titleEl.textContent = titleText;
    state.pendingImage = { canvas, filename, dataUrl };
    if (shareBtn) {
      shareBtn.hidden = !(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    }
    dialog.showModal();
  } catch {
    showToast('이미지를 만들지 못했어요. 다시 시도해 주세요.');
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

// 공유 URL 미리보기 (?v=60&p=24&d=2026-12-26 또는 ?v=zodiac&z=4&d=2026-12-26)
function renderSharedPreviewFromUrl() {
  const slot = document.getElementById('shared-preview-slot');
  if (!slot) return;
  const params = new URLSearchParams(window.location.search);
  const v = params.get('v');
  const d = parseDateStr(params.get('d') || '') ? params.get('d') : state.dateStr;

  clearNode(slot);
  if (v === '60') {
    const pIdx = parseStrictNonNegInt(params.get('p'), 59);
    if (pIdx === null) {
      slot.hidden = true;
      return;
    }
    const card = getPillarDailyCard(pIdx, d);
    const box = el(
      'article',
      { class: 'shared-card' },
      el(
        'div',
        { class: 'my-banner-top' },
        el('span', { class: 'chip chip-accent', text: `친구가 보낸 ${d} 럭키 카드` }),
        el('span', { class: `rank-pill tone-${card.tone}`, text: `60유형 중 ${card.rank}위` })
      ),
      el('strong', { text: `${card.profile.alias} (${card.pillar.name}일주)` }),
      el('p', { class: 'shared-quote', text: `“${card.headline}”` }),
      el('p', { class: 'muted', text: `대처법: ${card.caution.fix}` }),
      el(
        'div',
        { class: 'btn-group' },
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          id: 'btn-shared-try-mine',
          text: '내 생일로 진짜 순위 보기',
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          id: 'btn-shared-dismiss',
          text: '닫기',
        })
      )
    );
    slot.appendChild(box);
    slot.hidden = false;
  } else if (v === 'zodiac') {
    const zIdx = parseStrictNonNegInt(params.get('z'), 11);
    if (zIdx === null) {
      slot.hidden = true;
      return;
    }
    const ranking = getDailyZodiacRanking(d);
    const item = ranking.list.find((x) => x.branchIdx === zIdx);
    if (!item) return;
    const box = el(
      'article',
      { class: 'shared-card' },
      el(
        'div',
        { class: 'my-banner-top' },
        el('span', { class: 'chip chip-accent', text: `공유된 ${d} 12띠 순위` }),
        el('span', { class: `rank-pill tone-${item.tone}`, text: `${item.rank}위 · ${item.emoji} ${item.animal}띠` })
      ),
      el('p', { class: 'shared-quote', text: `“${item.oneLiner}”` }),
      el('p', { class: 'muted', text: `행운: ${item.color.name} · 숫자 ${item.numbers.join(', ')} · ${item.item}` }),
      el(
        'div',
        { class: 'btn-group' },
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          id: 'btn-shared-try-mine',
          text: '내 60유형 순위 보기',
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          id: 'btn-shared-dismiss',
          text: '닫기',
        })
      )
    );
    slot.appendChild(box);
    slot.hidden = false;
  } else {
    slot.hidden = true;
    return;
  }

  document.getElementById('btn-shared-try-mine')?.addEventListener('click', () => {
    slot.hidden = true;
    switchView(state.profile ? 'me' : 'home', true);
    if (!state.profile) document.getElementById('input-birth')?.focus();
  });
  document.getElementById('btn-shared-dismiss')?.addEventListener('click', () => {
    slot.hidden = true;
  });
}

function updateTitleForView() {
  const map = {
    home: '오늘의 12띠 순위 | 오늘의 럭키',
    me: '내 운세 영수증 | 오늘의 럭키',
    compat: '오늘 둘의 합 | 오늘의 럭키',
  };
  document.title = map[state.view] || '오늘의 럭키';
}

function switchView(nextView, moveFocus = false) {
  state.view = nextView;
  for (const key of ['home', 'me', 'compat']) {
    const sec = document.getElementById(`view-${key}`);
    if (sec) sec.hidden = key !== nextView;
  }
  for (const btn of document.querySelectorAll('.nav-btn')) {
    if (btn.dataset.view === nextView) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  updateTitleForView();
  if (nextView === 'me') renderMeView();
  if (nextView === 'compat') syncCompatFromProfile(false);
  window.scrollTo({ top: 0, behavior: 'auto' });

  if (moveFocus) {
    const headingMap = { home: 'home-heading', me: 'me-heading', compat: 'compat-heading' };
    document.getElementById(headingMap[nextView])?.focus();
  }
}

function recomputeData() {
  state.ranking = getDailyZodiacRanking(state.dateStr);
  if (state.profile) {
    try {
      state.fortune = getPersonalFortune(state.profile, state.dateStr);
      state.activeDomain = state.fortune.daily.focusDomain;
    } catch {
      // 손상된 프로필 자동 복구
      state.profile = null;
      state.fortune = null;
      saveProfile(null);
    }
  } else {
    state.fortune = null;
  }
}

function renderHeader() {
  const pill = document.getElementById('header-date-pill');
  if (pill && state.ranking) {
    pill.textContent = `${formatKoreanDate(state.dateStr)} · ${state.ranking.todayPillar.name}일`;
  }
}

function renderHomeView() {
  const banner = document.getElementById('saved-profile-banner');
  const startCard = document.getElementById('quick-start-card');
  const dayLabel = getDayLabel(state.dateStr);

  const eyebrow = document.getElementById('home-eyebrow');
  if (eyebrow) {
    eyebrow.textContent = `${dayLabel} · ${state.ranking.todayPillar.name}(${state.ranking.todayPillar.hanja})일 기준`;
  }

  if (state.fortune) {
    banner.hidden = false;
    startCard.hidden = true;
    clearNode(banner);
    const { daily, saju } = state.fortune;
    const owner = saju.input.name ? `${saju.input.name}님의` : '내';

    banner.appendChild(
      el(
        'div',
        { class: 'my-banner-top' },
        el('strong', { text: `${owner} ${dayLabel} · ${daily.profile.alias}` }),
        el('span', { class: `rank-pill tone-${daily.tone}`, text: `60유형 중 ${daily.rank}위` })
      )
    );
    banner.appendChild(el('p', { class: 'my-banner-quote', text: `“${daily.headline}”` }));
    banner.appendChild(
      el(
        'div',
        { class: 'my-banner-actions' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'btn-banner-open-me', text: '내 운세 영수증 자세히 보기' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'btn-banner-edit', text: '정보 바꾸기' })
      )
    );

    document.getElementById('btn-banner-open-me')?.addEventListener('click', () => switchView('me', true));
    document.getElementById('btn-banner-edit')?.addEventListener('click', openEditProfileDialog);
  } else {
    banner.hidden = true;
    startCard.hidden = false;
  }

  const title = document.getElementById('ranking-title');
  if (title) {
    title.textContent = `${dayLabel}의 12띠 순위`;
  }

  const spot = document.getElementById('zodiac-spotlight');
  clearNode(spot);
  const { first, last } = state.ranking;
  spot.appendChild(
    el(
      'div',
      { class: 'spot-box spot-first' },
      el('span', { class: 'spot-label', text: `👑 ${dayLabel}의 1위` }),
      el('strong', { class: 'spot-title', text: `${first.emoji} ${first.animal}띠 (${first.score}점)` }),
      el('p', { class: 'spot-line', text: first.oneLiner })
    )
  );
  spot.appendChild(
    el(
      'div',
      { class: 'spot-box spot-last' },
      el('span', { class: 'spot-label', text: `🧯 ${dayLabel}의 12위 · 반등 대기` }),
      el('strong', { class: 'spot-title', text: `${last.emoji} ${last.animal}띠 (${last.score}점)` }),
      el('p', { class: 'spot-line', text: `${last.oneLiner} → ${last.caution.fix}` })
    )
  );

  const listEl = document.getElementById('zodiac-ranking-list');
  clearNode(listEl);
  const myZodiacIdx = state.fortune ? state.fortune.saju.zodiacIdx : -1;

  for (const item of state.ranking.list) {
    const isMine = item.branchIdx === myZodiacIdx;
    const rankClass = item.rank === 1 ? 'z-rank top' : item.rank === 12 ? 'z-rank bottom' : 'z-rank';
    const rowBtn = el(
      'button',
      {
        type: 'button',
        class: `zodiac-row-btn${isMine ? ' is-mine' : ''}`,
        'aria-label': `${item.rank}위 ${item.animal}띠, ${item.oneLiner}, 자세히 보기`,
      },
      el('span', { class: rankClass, text: `${item.rank}위` }),
      el('span', { class: 'z-animal', text: `${item.emoji} ${item.animal}띠${isMine ? ' · 내 띠' : ''}` }),
      el('span', { class: 'z-line', text: item.oneLiner }),
      el('span', {
        class: 'z-swatch',
        style: { background: item.color.hex },
        'aria-hidden': 'true',
      })
    );
    rowBtn.addEventListener('click', () => openZodiacDialog(item));
    listEl.appendChild(el('li', {}, rowBtn));
  }
}

function openZodiacDialog(item) {
  const dialog = document.getElementById('zodiac-dialog');
  const title = document.getElementById('zodiac-dialog-title');
  const body = document.getElementById('zodiac-dialog-body');
  if (!dialog || !title || !body) return;

  const dayLabel = getDayLabel(state.dateStr);
  title.textContent = `${item.rank}위 · ${item.emoji} ${item.animal}띠 (${item.score}점)`;
  clearNode(body);

  body.appendChild(el('div', { class: 'quote-box', text: `“${item.oneLiner}”` }));
  body.appendChild(
    el(
      'div',
      { class: 'caution-box' },
      el('div', { class: 'caution-item caution-watch' }, el('strong', { text: `⚠️ ${dayLabel} 조심할 점` }), el('p', { text: item.caution.watch })),
      el('div', { class: 'caution-item caution-fix' }, el('strong', { text: '✅ 바로 해 볼 대처법' }), el('p', { text: item.caution.fix }))
    )
  );
  body.appendChild(
    el(
      'div',
      { class: 'lucky-grid' },
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 색깔' }),
        el(
          'span',
          { class: 'lucky-tile-val' },
          el('span', { class: 'z-swatch', style: { background: item.color.hex }, 'aria-hidden': 'true' }),
          item.color.name
        )
      ),
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 숫자' }),
        el('span', { class: 'lucky-tile-val', text: item.numbers.join(', ') })
      ),
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 아이템' }),
        el('span', { class: 'lucky-tile-val', text: item.item })
      )
    )
  );

  dialog.showModal();
}

function renderMeView() {
  const empty = document.getElementById('me-empty-state');
  const content = document.getElementById('me-content');
  const dayLabel = getDayLabel(state.dateStr);

  const meHeading = document.getElementById('me-heading');
  if (meHeading) meHeading.textContent = `${dayLabel}의 내 운세 영수증`;

  if (!state.fortune) {
    empty.hidden = false;
    content.hidden = true;
    return;
  }
  empty.hidden = true;
  content.hidden = false;

  const { saju, daily, sameZodiacNote, samjae, sinsalCards, cityNote, nameNote } = state.fortune;

  const receipt = document.getElementById('my-receipt-card');
  clearNode(receipt);
  const ownerTitle = saju.input.name ? `${saju.input.name} · ${daily.profile.alias}` : daily.profile.alias;

  receipt.appendChild(
    el(
      'div',
      { class: 'receipt-meta' },
      el('span', { text: 'TODAY LUCKY RECEIPT' }),
      el('span', { text: `${formatKoreanDate(daily.dateStr)} · ${daily.todayPillar.name}일` })
    )
  );

  receipt.appendChild(
    el(
      'div',
      { class: 'receipt-rank-row' },
      el('span', { class: `rank-pill tone-${daily.tone}`, text: `60유형 중 ${daily.rank}위` }),
      el('span', { class: 'chip chip-soft', text: `상위 ${daily.topPercent}% · ${daily.score}점` }),
      el('span', { class: 'chip chip-soft', text: `${saju.zodiacEmoji} ${saju.zodiacAnimal}띠` })
    )
  );

  receipt.appendChild(el('h3', { class: 'receipt-owner', text: ownerTitle }));
  receipt.appendChild(el('p', { class: 'same-zodiac-note', text: sameZodiacNote }));
  receipt.appendChild(el('div', { class: 'quote-box', text: `“${daily.headline}”` }));

  receipt.appendChild(
    el(
      'div',
      { class: 'caution-box' },
      el('div', { class: 'caution-item caution-watch' }, el('strong', { text: `⚠️ ${dayLabel} 조심할 점` }), el('p', { text: daily.caution.watch })),
      el('div', { class: 'caution-item caution-fix' }, el('strong', { text: '✅ 바로 해 볼 대처법' }), el('p', { text: daily.caution.fix }))
    )
  );

  receipt.appendChild(
    el(
      'div',
      { class: 'lucky-grid' },
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 색깔' }),
        el(
          'span',
          { class: 'lucky-tile-val' },
          el('span', { class: 'z-swatch', style: { background: daily.color.hex }, 'aria-hidden': 'true' }),
          daily.color.name
        )
      ),
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 숫자' }),
        el('span', { class: 'lucky-tile-val', text: daily.numbers.join(' · ') })
      ),
      el(
        'div',
        { class: 'lucky-tile' },
        el('span', { class: 'lucky-tile-label', text: '행운 아이템' }),
        el('span', { class: 'lucky-tile-val', text: daily.item })
      )
    )
  );

  receipt.appendChild(
    el(
      'div',
      { class: 'do-dont-row' },
      el('div', { class: 'do-pill' }, el('strong', { text: `👍 ${dayLabel} 할 일: ` }), daily.doAction),
      el('div', { class: 'dont-pill' }, el('strong', { text: '🙅 피할 일: ' }), daily.dontAction)
    )
  );

  const focusBadge = document.getElementById('focus-domain-badge');
  if (focusBadge) {
    focusBadge.textContent = `${dayLabel}의 핵심: ${DOMAIN_LABELS[daily.focusDomain]}`;
  }
  for (const dom of daily.domains) {
    const inner = document.getElementById(`panel-inner-${dom.key}`);
    if (!inner) continue;
    clearNode(inner);
    inner.appendChild(
      el(
        'div',
        { class: 'domain-score-row' },
        el('span', { class: dom.isFocus ? 'chip chip-accent' : 'chip chip-soft', text: dom.isFocus ? `★ ${DOMAIN_LABELS[dom.key]} 핵심일` : DOMAIN_LABELS[dom.key] }),
        el('strong', { text: `${dom.score}점` })
      )
    );
    inner.appendChild(el('h4', { class: 'domain-title', text: dom.title }));
    inner.appendChild(el('p', { class: 'domain-body', text: dom.body }));
    inner.appendChild(el('p', { class: 'domain-tip', text: `💡 팁: ${dom.tip}` }));
  }
  selectDomainTab(state.activeDomain, false);

  const charCard = document.getElementById('my-character-card');
  clearNode(charCard);

  charCard.appendChild(
    el(
      'div',
      { class: 'card-head' },
      el('h3', { class: 'section-subhead', text: `내 캐릭터 · ${daily.profile.alias}` }),
      el('span', { class: 'chip chip-cobalt', text: `${daily.pillar.name}(${daily.pillar.hanja}) 일주` })
    )
  );
  charCard.appendChild(el('p', { class: 'domain-title', text: daily.profile.analogy }));
  charCard.appendChild(el('p', { class: 'muted', text: daily.profile.trait }));

  const pillarList = [
    { label: '태어난 해', p: saju.yearPillar },
    { label: '태어난 달', p: saju.monthPillar },
    { label: '태어난 날(나)', p: saju.dayPillar },
    ...(saju.hourPillar ? [{ label: '태어난 시', p: saju.hourPillar }] : []),
  ];
  charCard.appendChild(
    el(
      'div',
      { class: `pillar-chips${saju.hourPillar ? ' has-hour' : ''}` },
      pillarList.map((item) =>
        el(
          'div',
          { class: 'pillar-box' },
          el('small', { text: item.label }),
          el('strong', { text: `${item.p.name} (${item.p.hanja})` }),
          el('span', { text: `${item.p.stemElement} · ${item.p.branchElement}` })
        )
      )
    )
  );

  const strongText = saju.strongestElements.map((e) => ELEMENT_LABELS[e]).join('·');
  const weakText = (saju.missingElements.length ? saju.missingElements : saju.weakestElements)
    .map((e) => ELEMENT_LABELS[e])
    .join('·');
  const weakLabel = saju.missingElements.length ? '없는 기운' : '가장 적은 기운';
  const elSummary = `내 사주에서 제일 강한 기운은 ${strongText}, ${weakLabel}은 ${weakText}예요.${saju.hourPillar ? '' : ' (시간 모름 기준 6글자)'}`;
  charCard.appendChild(el('p', { class: 'muted', text: elSummary }));

  charCard.appendChild(
    el(
      'div',
      { class: 'sinsal-grid' },
      sinsalCards.map((sc) =>
        el(
          'div',
          { class: `sinsal-box${sc.status === 'present' ? ' active' : ''}` },
          el('h4', { text: `${sc.name} · ${sc.badge}` }),
          el('p', { text: sc.summary })
        )
      )
    )
  );

  if (samjae && samjae.active) {
    charCard.appendChild(
      el(
        'div',
        { class: 'extra-note' },
        el('strong', { text: `${samjae.targetYear}년 삼재 체크 · ${samjae.phase}` }),
        el('span', { text: `${saju.zodiacAnimal}띠는 ${samjae.targetYear}년 ${samjae.phase} 구간이에요. 겁먹을 필요는 없고, 큰 계약·무리한 일정만 한 번 더 챙기면 무난히 넘어갑니다.` })
      )
    );
  }

  if (nameNote) {
    charCard.appendChild(
      el(
        'div',
        { class: 'extra-note' },
        el('strong', { text: `이름 소리 풀이 (${nameNote.standard})` }),
        el('span', { text: nameNote.summary })
      )
    );
  }

  if (cityNote) {
    charCard.appendChild(
      el(
        'div',
        { class: 'extra-note' },
        el('strong', { text: '지금 사는 곳 리듬 한 줄' }),
        el('span', { text: cityNote })
      )
    );
  }

  if (saju.correctionNotes.length > 0) {
    charCard.appendChild(
      el('p', { class: 'correction-note', text: `계산 참고: ${saju.correctionNotes.join(' · ')}` })
    );
  }
}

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

function readProfileFromForm(prefix) {
  const birthEl = document.getElementById(`${prefix}-birth`);
  const nameEl = document.getElementById(`${prefix}-name`);
  const timeEl = document.getElementById(`${prefix}-time`);
  const birthCityEl = document.getElementById(`${prefix}-birth-city`);
  const currentCityEl = document.getElementById(`${prefix}-current-city`);

  const dateStr = (birthEl?.value || '').trim();
  const birthErrMsg = validateBirthDate(dateStr);
  if (birthErrMsg) {
    return { error: birthErrMsg, field: birthEl };
  }

  const rawTime = (timeEl?.value || '').trim();
  if (rawTime && !parseTimeStr(rawTime)) {
    return { error: '태어난 시각을 올바른 시:분 형식으로 입력해 주세요.', field: timeEl };
  }

  return {
    profile: {
      dateStr,
      name: (nameEl?.value || '').trim(),
      timeStr: rawTime,
      birthCityId: birthCityEl?.value || 'seoul',
      currentCityId: currentCityEl?.value || '',
    },
  };
}

function openEditProfileDialog() {
  const dialog = document.getElementById('profile-dialog');
  if (!dialog) return;
  const p = state.profile;
  if (p) {
    document.getElementById('edit-birth').value = p.dateStr || '';
    document.getElementById('edit-name').value = p.name || '';
    document.getElementById('edit-time').value = p.timeStr || '';
    document.getElementById('edit-birth-city').value = p.birthCityId || 'seoul';
    document.getElementById('edit-current-city').value = p.currentCityId || '';
  }
  const err = document.getElementById('edit-error');
  if (err) err.hidden = true;
  dialog.showModal();
}

function syncCompatFromProfile(forceOverwrite) {
  const birthA = document.getElementById('compat-birth-a');
  const nameA = document.getElementById('compat-name-a');
  if (!birthA || !nameA) return;
  if (state.profile) {
    if (forceOverwrite || !birthA.value) birthA.value = state.profile.dateStr;
    if (forceOverwrite || !nameA.value) nameA.value = state.profile.name || '';
  }
}

function resetAllUserState() {
  state.profile = null;
  state.fortune = null;
  state.compat = null;
  saveProfile(null);

  document.getElementById('profile-form')?.reset();
  document.getElementById('edit-profile-form')?.reset();
  document.getElementById('compat-form')?.reset();

  const compatCard = document.getElementById('compat-result-card');
  if (compatCard) {
    clearNode(compatCard);
    compatCard.hidden = true;
  }
  const compatErr = document.getElementById('compat-error');
  if (compatErr) compatErr.hidden = true;
  const birthErr = document.getElementById('birth-error');
  if (birthErr) birthErr.hidden = true;
  const shareChk = document.getElementById('chk-share-nickname');
  if (shareChk) shareChk.checked = false;
}

function renderCompatResult(compat) {
  state.compat = compat;
  const card = document.getElementById('compat-result-card');
  clearNode(card);
  card.hidden = false;

  const dayLabel = getDayLabel(compat.todayDateStr);
  card.appendChild(
    el(
      'div',
      { class: 'receipt-meta' },
      el('span', { text: `${formatKoreanDate(compat.todayDateStr)} · ${dayLabel} 둘의 합` }),
      el('span', { text: compat.relationLabel })
    )
  );
  card.appendChild(
    el(
      'div',
      { class: 'receipt-rank-row' },
      el('span', { class: 'chip chip-accent', text: compat.badge }),
      el('span', { class: 'chip chip-soft', text: `${compat.personA.name} × ${compat.personB.name}` })
    )
  );
  card.appendChild(el('div', { class: 'compat-score-big', text: `${compat.score}점` }));
  card.appendChild(
    el('p', {
      class: 'muted',
      text: `${compat.personA.name}(${compat.personA.profile.alias}) × ${compat.personB.name}(${compat.personB.profile.alias})`,
    })
  );
  card.appendChild(el('div', { class: 'quote-box', text: `“${compat.headline}”` }));
  card.appendChild(el('p', { class: 'domain-body', text: compat.detail }));
  card.appendChild(el('p', { class: 'domain-tip', text: `🤝 같이 해 볼 일: ${compat.togetherTip}` }));

  const optRow = el(
    'div',
    { class: 'share-privacy-row', style: { 'margin-block-start': '0.8rem' } },
    el('input', { type: 'checkbox', id: 'chk-compat-share-nick' }),
    el('label', { for: 'chk-compat-share-nick', text: '공유 이미지·텍스트에 입력한 별명 포함' })
  );
  card.appendChild(optRow);

  const actions = el(
    'div',
    { class: 'btn-group', style: { 'margin-block-start': '0.45rem' } },
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'btn-download-compat', text: '궁합 카드 이미지 저장' }),
    el('button', { type: 'button', class: 'btn btn-outline btn-sm', id: 'btn-copy-compat', text: '결과 텍스트 복사' })
  );
  card.appendChild(actions);

  document.getElementById('btn-download-compat')?.addEventListener('click', () => {
    const includeNickname = Boolean(document.getElementById('chk-compat-share-nick')?.checked);
    const canvas = renderCompatCardCanvas(compat, { includeNickname });
    openImageSaveDialog(canvas, `lucky-compat-${compat.todayDateStr}.png`, '오늘 둘의 합 카드');
  });
  document.getElementById('btn-copy-compat')?.addEventListener('click', () => {
    const includeNickname = Boolean(document.getElementById('chk-compat-share-nick')?.checked);
    copyText(buildCompatShareText(compat, { includeNickname }), '오늘 둘의 합 결과를 복사했어요!');
  });
}

function getIncludeNicknameFlag() {
  return Boolean(document.getElementById('chk-share-nickname')?.checked);
}

function syncTodayIfMidnightPassed() {
  const realToday = getTodayKstStr();
  updateBirthMaxDate(realToday);
  if (state.autoToday && state.dateStr !== realToday) {
    state.dateStr = realToday;
    refreshAll();
  }
}

function updateBirthMaxDate(todayStr) {
  for (const id of ['input-birth', 'edit-birth', 'compat-birth-a', 'compat-birth-b']) {
    const inp = document.getElementById(id);
    if (inp) inp.max = todayStr;
  }
}

function bindEvents() {
  for (const btn of document.querySelectorAll('[data-view]')) {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view, true);
    });
  }

  document.getElementById('btn-prev-day')?.addEventListener('click', () => {
    state.dateStr = shiftDateStr(state.dateStr, -1);
    state.autoToday = state.dateStr === getTodayKstStr();
    refreshAll();
  });
  document.getElementById('btn-today')?.addEventListener('click', () => {
    state.autoToday = true;
    state.dateStr = getTodayKstStr();
    refreshAll();
  });
  document.getElementById('btn-next-day')?.addEventListener('click', () => {
    state.dateStr = shiftDateStr(state.dateStr, 1);
    state.autoToday = state.dateStr === getTodayKstStr();
    refreshAll();
  });

  // 홈 화면 추가 후 자정 경과 시 자동 날짜 갱신
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncTodayIfMidnightPassed();
  });
  window.addEventListener('pageshow', () => {
    syncTodayIfMidnightPassed();
  });

  // 홈 입력 폼
  const profileForm = document.getElementById('profile-form');
  const birthInput = document.getElementById('input-birth');
  const birthErr = document.getElementById('birth-error');

  birthInput?.addEventListener('input', () => {
    birthInput.removeAttribute('aria-invalid');
    if (birthErr) birthErr.hidden = true;
  });

  profileForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = readProfileFromForm('input');
    if (res.error) {
      if (birthErr) {
        birthErr.textContent = res.error;
        birthErr.hidden = false;
      }
      res.field?.setAttribute('aria-invalid', 'true');
      res.field?.focus();
      return;
    }
    state.profile = res.profile;
    saveProfile(state.profile);
    syncCompatFromProfile(true);
    state.compat = null;
    const oldCompatCard = document.getElementById('compat-result-card');
    if (oldCompatCard) {
      clearNode(oldCompatCard);
      oldCompatCard.hidden = true;
    }
    recomputeData();
    renderHomeView();
    switchView('me', true);
    showToast('내 오늘의 럭키 영수증이 나왔어요!');
  });

  document.getElementById('btn-zodiac-to-me')?.addEventListener('click', () => {
    document.getElementById('zodiac-dialog')?.close();
    if (state.profile) {
      switchView('me', true);
    } else {
      switchView('home', false);
      document.getElementById('input-birth')?.focus();
    }
  });

  document.getElementById('btn-copy-sns-ranking')?.addEventListener('click', () => {
    copyText(buildSnsRankingText(state.ranking), 'SNS용 12띠 순위 텍스트를 복사했어요!');
  });
  document.getElementById('btn-download-sns-ranking')?.addEventListener('click', () => {
    const canvas = renderZodiacRankingCanvas(state.ranking);
    openImageSaveDialog(canvas, `lucky-ranking-${state.dateStr}.png`, 'SNS 12띠 순위 카드');
  });

  document.getElementById('btn-go-input')?.addEventListener('click', () => {
    switchView('home', false);
    document.getElementById('input-birth')?.focus();
  });

  document.getElementById('btn-download-my-card')?.addEventListener('click', () => {
    if (!state.fortune) return;
    const canvas = renderPersonalCardCanvas(state.fortune, { includeNickname: getIncludeNicknameFlag() });
    openImageSaveDialog(canvas, `lucky-receipt-${state.dateStr}.png`, '오늘의 럭키 영수증 카드');
  });
  document.getElementById('btn-copy-my-text')?.addEventListener('click', () => {
    if (!state.fortune) return;
    const url = buildSafeShareUrl({ mode: 'pillar', pillarIdx: state.fortune.daily.pillarIdx, dateStr: state.dateStr });
    copyText(
      buildMyShareText(state.fortune, url, { includeNickname: getIncludeNicknameFlag() }),
      '내 운세 텍스트를 복사했어요!'
    );
  });
  document.getElementById('btn-copy-my-link')?.addEventListener('click', () => {
    if (!state.fortune) return;
    const url = buildSafeShareUrl({ mode: 'pillar', pillarIdx: state.fortune.daily.pillarIdx, dateStr: state.dateStr });
    if (/^file:/i.test(url)) {
      copyText(
        buildMyShareText(state.fortune, '', { includeNickname: getIncludeNicknameFlag() }),
        '로컬 미리보기 상태라 결과 텍스트로 복사했어요!'
      );
    } else {
      copyText(url, '생년월일·실명이 빠진 공유 링크를 복사했어요!');
    }
  });
  document.getElementById('btn-open-profile-edit')?.addEventListener('click', openEditProfileDialog);

  // 이미지 미리보기 모달 저장 & 공유 버튼
  document.getElementById('btn-image-download')?.addEventListener('click', () => {
    if (!state.pendingImage) return;
    const res = downloadCanvasPng(state.pendingImage.canvas, state.pendingImage.filename);
    if (res.ok) showToast('PNG 파일 다운로드를 시작했어요!');
    else showToast('자동 저장이 막혀 있어요. 위 이미지를 길게 눌러 저장해 주세요.');
  });

  document.getElementById('btn-image-share')?.addEventListener('click', async () => {
    if (!state.pendingImage || !navigator.share) return;
    try {
      const resp = await fetch(state.pendingImage.dataUrl);
      const blob = await resp.blob();
      const file = new File([blob], state.pendingImage.filename, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: '오늘의 럭키 카드' });
        return;
      }
      await navigator.share({ title: '오늘의 럭키', text: '오늘의 럭키 운세 카드' });
    } catch {
      showToast('공유가 취소됐거나 지원하지 않는 브라우저예요. 이미지를 길게 눌러 저장해 주세요.');
    }
  });

  // 프로필 수정 모달 폼
  const editBirthInput = document.getElementById('edit-birth');
  editBirthInput?.addEventListener('input', () => {
    editBirthInput.removeAttribute('aria-invalid');
    const err = document.getElementById('edit-error');
    if (err) err.hidden = true;
  });

  document.getElementById('edit-profile-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = readProfileFromForm('edit');
    const err = document.getElementById('edit-error');
    if (res.error) {
      if (err) {
        err.textContent = res.error;
        err.hidden = false;
      }
      res.field?.setAttribute('aria-invalid', 'true');
      res.field?.focus();
      return;
    }
    editBirthInput?.removeAttribute('aria-invalid');
    if (err) err.hidden = true;
    state.profile = res.profile;
    saveProfile(state.profile);
    syncCompatFromProfile(true);
    // 프로필 변경 시 이전 궁합 결과 무효화
    state.compat = null;
    const compatCard = document.getElementById('compat-result-card');
    if (compatCard) {
      clearNode(compatCard);
      compatCard.hidden = true;
    }
    document.getElementById('profile-dialog')?.close();
    refreshAll();
    showToast('정보를 저장했어요!');
  });

  document.getElementById('btn-reset-profile')?.addEventListener('click', () => {
    resetAllUserState();
    document.getElementById('profile-dialog')?.close();
    refreshAll();
    switchView('home', true);
    showToast('저장된 내 정보를 모두 지웠어요.');
  });

  // 오늘 둘의 합 폼
  document.getElementById('compat-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = document.getElementById('compat-error');
    const bA = document.getElementById('compat-birth-a');
    const bB = document.getElementById('compat-birth-b');
    const nA = document.getElementById('compat-name-a');
    const nB = document.getElementById('compat-name-b');

    const errA = validateBirthDate(bA.value);
    if (errA) {
      errEl.textContent = `첫 번째 사람: ${errA}`;
      errEl.hidden = false;
      bA.setAttribute('aria-invalid', 'true');
      bA.focus();
      return;
    }
    bA.removeAttribute('aria-invalid');
    const errB = validateBirthDate(bB.value);
    if (errB) {
      errEl.textContent = `두 번째 사람: ${errB}`;
      errEl.hidden = false;
      bB.setAttribute('aria-invalid', 'true');
      bB.focus();
      return;
    }
    bB.removeAttribute('aria-invalid');
    errEl.hidden = true;

    // 생일이 저장된 내 프로필과 같으면 어느 칸에 넣든 시간·도시 보정이 반영된 내 일주를 사용해 일관성 유지
    const useMyPillarA = state.fortune && state.profile && state.profile.dateStr === bA.value;
    const useMyPillarB = state.fortune && state.profile && state.profile.dateStr === bB.value;
    const compat = getTodayCompatibility({
      dateStrA: bA.value,
      pillarIdxA: useMyPillarA ? state.fortune.saju.dayPillar.idx : null,
      nameA: nA.value || '나',
      dateStrB: bB.value,
      pillarIdxB: useMyPillarB ? state.fortune.saju.dayPillar.idx : null,
      nameB: nB.value || '상대',
      todayDateStr: state.dateStr,
    });
    renderCompatResult(compat);
    showToast(`오늘 둘의 합은 ${compat.score}점!`);
  });
}

function refreshAll() {
  recomputeData();
  renderHeader();
  renderHomeView();
  if (state.view === 'me') renderMeView();
}

function init() {
  updateBirthMaxDate(getTodayKstStr());
  populateCitySelects();
  setupDomainTabs();
  setupDialogFallbacks();
  bindEvents();

  state.profile = loadProfile();
  refreshAll();
  renderSharedPreviewFromUrl();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
