import { Queries } from '../db/queries.js';
import { isValidUuid } from '../db/sync.js';
import { supabase } from '../services/supabase.js';
import { AI_EDIT_CUSTOM_MENU, AI_EDIT_MENUS, aiCharsAdded, checkInstruction, checkSource } from './aiEditRules.js';
import { compactText, findTextRanges, loadAiEditHistory, rangesOverlap, saveAiEditHistory, textIndex } from './aiEditHistory.js';
import { requestAiEdit } from './aiEditRequest.js';
import { Editor } from './editor.js';

const BLOCK_TAGS = ['DIV', 'P', 'H1', 'H2', 'H3', 'LI', 'BLOCKQUOTE', 'UL', 'OL'];
const HIGHLIGHT = 'ai-edit-source';
const APPLIED = 'ai-edit-applied';
const APPLIED_HOVER = 'ai-edit-applied-hover';

function setHighlight(name, ranges) {
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  if (ranges.length && typeof Highlight === 'function') highlights.set(name, new Highlight(...ranges));
  else highlights.delete(name);
}

function localStore() {
  try {
    return globalThis.localStorage ?? null;
  } catch (_) {
    return null;
  }
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function readRange(range) {
  const fragment = range.cloneContents();
  let text = '';
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
    const block = BLOCK_TAGS.includes(node.tagName);
    if (block && text && !text.endsWith('\n')) text += '\n';
    if (node.tagName === 'BR') text += '\n';
    for (const child of node.childNodes) visit(child);
    if (block && text && !text.endsWith('\n')) text += '\n';
  }
  visit(fragment);
  return { source: text.replace(/\n{3,}/g, '\n\n').trim(), hasImage: !!fragment.querySelector('img') };
}

function endOfBlock(range, body) {
  let last = range.endContainer;
  if (last === body) last = body.childNodes[range.endOffset - 1];
  if (!last) {
    range.collapse(false);
    return;
  }
  while (last.parentNode !== body) last = last.parentNode;
  if (last.tagName === 'BR') {
    range.setEndBefore(last);
  } else if (BLOCK_TAGS.includes(last.tagName)) {
    range.selectNodeContents(last);
  } else {
    while (last.nextSibling && last.nextSibling.tagName !== 'BR' && !BLOCK_TAGS.includes(last.nextSibling.tagName)) {
      last = last.nextSibling;
    }
    range.setEndAfter(last);
  }
  range.collapse(false);
}

let unmount;

export function mountAiEdit(user, sendRequest = supabase && ((params, update) => requestAiEdit(supabase, params, update))) {
  if (!user?.id || typeof document === 'undefined') return;
  unmount?.();
  const main = document.getElementById('mainView');
  const toolbar = document.getElementById('floatingToolbar');
  const menu = document.getElementById('aiEditMenu');
  const card = document.getElementById('aiEditCard');
  if (!main || !toolbar || !menu || !card) return;

  const customOpen = menu.querySelector('[data-ai-custom-open]');
  const customRow = menu.querySelector('.sel-menu__custom');
  const customSend = menu.querySelector('[data-ai-custom-send]');
  const chips = [...menu.querySelectorAll('[data-ai-menu]'), customOpen];
  const instructionInput = menu.querySelector('[data-ai-instruction]');
  const note = menu.querySelector('.sel-menu__note');
  const heading = card.querySelector('.ai-card__menu span');
  const tabList = card.querySelector('.ai-card__tabs');
  const allTabs = [...card.querySelectorAll('.ai-card__tab')];
  const tabs = allTabs.filter((tab) => tab.dataset.h === undefined);
  const historyTabs = allTabs.filter((tab) => tab.dataset.h !== undefined);
  const historyTabList = card.querySelector('.ai-card__tabs--history');
  const cancelButton = card.querySelector('[data-ai-act="cancel"]');
  const forgetButton = card.querySelector('[data-ai-act="forget"]');
  const revertButton = card.querySelector('[data-ai-act="revert"]');
  const pill = document.getElementById('aiAppliedPill');
  const historyUi = !!(pill && historyTabList && historyTabs.length === 2 && cancelButton && forgetButton && revertButton);
  const text = card.querySelector('.ai-card__text');
  const status = card.querySelector('.ai-card__status');
  const replaceButton = card.querySelector('[data-ai-act="apply"]');
  const insertButton = card.querySelector('[data-ai-act="insert"]');
  const retryButton = card.querySelector('[data-ai-act="retry"].ai-card__btn');
  const retryIcon = card.querySelector('.ai-card__icon');
  const pointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let menuSelection;
  let noteTimer;
  let cardRenderTimer;
  let active;
  let history = historyUi ? loadAiEditHistory(localStore(), user.id) : [];
  const liveRanges = new Map();
  let marksTimer;
  let hovered;
  let pillHideTimer;
  let hoverFrame;

  function isOffline() {
    return !sendRequest || navigator.onLine === false;
  }

  function currentBody() {
    const { dataset, classList } = document.body;
    if (dataset.authState === 'out' || classList.contains('is-admin') || classList.contains('is-expense')) return null;
    const article = main.querySelector('article.doc');
    if (article?.dataset.entryKind !== 'fiction' || article.dataset.readOnly === '1'
      || !isValidUuid(article.dataset.entryId)) return null;
    const body = article.querySelector('.doc__body');
    return body?.isContentEditable ? body : null;
  }

  function containsRange(body, range) {
    return !!body && !!range && !range.collapsed && body.contains(range.commonAncestorContainer);
  }

  function selectedRange() {
    const selection = window.getSelection();
    return selection?.rangeCount ? selection.getRangeAt(0) : null;
  }

  function captureSelection() {
    const body = currentBody();
    const range = selectedRange();
    if (!containsRange(body, range)) return null;
    return { body, entryId: body.closest('article.doc').dataset.entryId,
      range: range.cloneRange(), rect: range.getBoundingClientRect(), ...readRange(range) };
  }

  function closeMenu() {
    menuSelection = null;
    clearTimeout(noteTimer);
    noteTimer = null;
    instructionInput.value = '';
    customOpen.hidden = false;
    customRow.hidden = true;
  }

  function updateAvailability() {
    const range = menuSelection?.range ?? selectedRange();
    const hidden = !pointer.matches || !containsRange(currentBody(), range);
    const offline = isOffline();
    const disabled = offline || !!active;
    const wasCustom = !customRow.hidden;
    if (hidden || disabled) closeMenu();
    const hideNote = hidden || (!offline && !noteTimer);
    const resized = menu.hidden !== hidden || note.hidden !== hideNote || wasCustom !== !customRow.hidden;
    menu.hidden = hidden;
    menu.classList.toggle('is-off', disabled);
    for (const chip of chips) chip.disabled = disabled;
    customSend.disabled = disabled;
    if (offline && note.textContent !== note.dataset.offline) note.textContent = note.dataset.offline;
    note.hidden = hideNote;
    if (resized && range) Editor.positionFloatingToolbar(range.getBoundingClientRect());
    if (active) updateRetry();
  }

  function dismissMenu() {
    const range = menuSelection?.range ?? selectedRange();
    closeMenu();
    updateAvailability();
    if (range) Editor.positionFloatingToolbar(range.getBoundingClientRect());
  }

  function closeCard() {
    clearTimeout(cardRenderTimer);
    const request = active?.request;
    active = null;
    const focused = document.activeElement;
    if (card.contains(focused)) focused.blur?.();
    card.classList.remove('is-open', 'is-waiting');
    card.setAttribute('aria-hidden', 'true');
    heading.textContent = text.textContent = status.textContent = '';
    globalThis.CSS?.highlights?.delete(HIGHLIGHT);
    updateAvailability();
    request?.cancel();
    if (historyUi) scheduleMarks(0);
  }

  function isCurrent(state) {
    return currentBody() === state.body && state.body.closest('article.doc').dataset.entryId === state.entryId;
  }

  function sourceMatches(state) {
    if (!isCurrent(state) || !containsRange(state.body, state.range)) return false;
    const { source, hasImage } = readRange(state.range);
    return !hasImage && source === state.source;
  }

  function positionCard(measureHeight = false) {
    if (!active) return;
    const rect = active.range.getBoundingClientRect();
    if (rect.width || rect.height) active.rect = rect;
    const column = active.body.getBoundingClientRect();
    const margin = 8;
    card.style.width = `${column.width + 32}px`;
    if (measureHeight) {
      card.style.maxHeight = '';
      active.cardHeight = card.offsetHeight;
    }
    const top = Math.max(margin, Math.min(active.rect.top - 12, window.innerHeight - active.cardHeight - margin));
    card.style.top = `${top}px`;
    card.style.left = `${Math.max(margin, Math.min(column.left - 16, window.innerWidth - card.offsetWidth - margin))}px`;
    card.style.maxHeight = `calc(100dvh - ${top + margin}px)`;
  }

  function renderCardText() {
    const state = active;
    const done = state.status === 'done';
    const showSource = !done || state.index === 0;
    const changed = done && !sourceMatches(state);
    for (const tab of tabs) tab.setAttribute('aria-selected', String(Number(tab.dataset.i) === state.index));
    text.textContent = showSource ? state.source : state.results[state.index - 1];
    text.classList.toggle('is-source', showSource);
    replaceButton.disabled = insertButton.disabled = showSource || changed;
    const message = changed ? status.dataset.changed : state.error || status.dataset[state.status] || '';
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
  }

  function renderCard() {
    clearTimeout(cardRenderTimer);
    const state = active;
    if (state.kind === 'history') {
      renderHistory();
      return;
    }
    if (historyUi) {
      historyTabList.hidden = forgetButton.hidden = revertButton.hidden = true;
      cancelButton.textContent = '취소';
    }
    const done = state.status === 'done';
    const waiting = state.status === 'waiting' || state.status === 'slow';
    const failed = !done && !waiting && state.status !== 'saving';
    heading.textContent = state.instruction ?? state.menu;
    tabList.hidden = replaceButton.hidden = insertButton.hidden = retryIcon.hidden = !done;
    retryButton.hidden = !failed;
    status.classList.toggle('is-error', failed || !!state.error);
    card.classList.toggle('is-waiting', waiting);
    updateRetry();
    renderCardText();
    card.classList.add('is-open');
    card.setAttribute('aria-hidden', 'false');
    positionCard(true);
  }

  function start({ body, entryId, range, source, rect }, menuName, instruction) {
    const previous = active;
    const state = { body, entryId, range, source, rect, menu: menuName, instruction, status: 'waiting', index: 1 };
    active = state;
    closeMenu();
    Editor.hideFloatingToolbar();
    window.getSelection()?.removeAllRanges();
    updateAvailability();
    if (globalThis.CSS?.highlights && typeof Highlight === 'function') {
      CSS.highlights.set(HIGHLIGHT, new Highlight(range));
    }
    renderCard();
    try {
      state.request = sendRequest({ userId: user.id, entryId, menu: menuName, source, ...(instruction && { instruction }) }, (row) => {
        if (active !== state) return;
        if (row.status === 'missing') {
          closeCard();
          return;
        }
        state.status = row.status === 'send-error' ? 'sendError' : row.status;
        state.error = row.error;
        state.results = row.results;
        if (state.status === 'done' && !(Array.isArray(row.results) && row.results.length === 3
          && row.results.every((text) => typeof text === 'string' && text.trim()))) {
          state.status = 'error';
          state.error = status.dataset.invalidResult;
        }
        renderCard();
      });
      if (active !== state) state.request.cancel();
    } catch (_) {
      state.status = 'sendError';
      renderCard();
    }
    previous?.request?.cancel();
  }

  function apply(mode) {
    const state = active;
    if (state.status !== 'done' || state.index === 0 || !sourceMatches(state)) {
      renderCard();
      return;
    }
    const { body, source } = state;
    const text = state.results[state.index - 1];
    const range = state.range.cloneRange();
    const earlier = mode === 'replace' ? takeOverlapping(state) : null;
    if (mode === 'insert') endOfBlock(range, body);
    body.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand('insertText', false, mode === 'insert' ? `\n${text}` : text)) {
      state.error = status.dataset.insertError;
      renderCard();
      return;
    }
    state.addedChars = aiCharsAdded(source, text, mode);
    if (mode === 'replace') recordApplied(state, text, earlier);
    saveAiChars(state);
  }

  async function saveAiChars(state) {
    state.status = 'saving';
    state.error = '';
    renderCard();
    try {
      const content = { content: state.body.innerHTML };
      if (state.addedChars < 0) await Queries.removeEntryAiChars(state.entryId, -state.addedChars, content);
      else await Queries.addEntryAiChars(state.entryId, state.addedChars, content);
      globalThis.todayEntries?.syncShownContent?.(state.body.closest?.('article.doc'), state.body.innerHTML);
    } catch (_) {
      state.request?.cancel();
      if (active === state) {
        state.status = 'saveError';
        renderCard();
      }
      return;
    }
    globalThis.todaySidebarCal?.refresh?.();
    if (active === state) closeCard();
  }

  // ───────── 바꾼 글 기록: 원문 보기·되돌리기 ─────────

  function persistHistory() {
    saveAiEditHistory(localStore(), user.id, history);
  }

  function dropRecord(id) {
    history = history.filter((record) => record.id !== id);
    liveRanges.delete(id);
  }

  function bodyEntryId(body) {
    return body?.closest('article.doc')?.dataset.entryId;
  }

  // 살아 있는 Range 가 본문 안에 그대로 있으면 쓰고, 놓쳤으면 바꾼 글을 본문에서 다시 찾는다.
  function rangeFor(record, body, getIndex, onAmbiguous = persistHistory) {
    if (record.ambiguous) return { range: null };
    const live = liveRanges.get(record.id);
    if (live && !live.collapsed && body.contains(live.startContainer) && body.contains(live.endContainer)) return { range: live };
    liveRanges.delete(record.id);
    const found = findTextRanges(body, record.applied, getIndex?.());
    const range = found.length === 1 ? found[0] : null;
    if (range) liveRanges.set(record.id, range);
    else if (found.length > 1) {
      record.ambiguous = true;
      onAmbiguous();
    }
    return { range, missing: found.length === 0 };
  }

  // 같은 곳을 다시 고쳐 쓰면 맨 처음 원문을 이어받는다. 겹치기만 하는 기록은 버린다.
  function takeOverlapping(state) {
    if (!historyUi) return null;
    try {
      let same = null;
      const ids = [];
      for (const record of history.filter((item) => item.entryId === state.entryId)) {
        const { range } = rangeFor(record, state.body);
        if (!range || !rangesOverlap(range, state.range)) continue;
        if (!same && compactText(readRange(range).source) === compactText(state.source)) same = record;
        ids.push(record.id);
      }
      return { same, ids };
    } catch (_) {
      return null;
    }
  }

  function recordApplied(state, text, earlier) {
    if (!historyUi) return;
    try {
      const caret = selectedRange();
      const found = findTextRanges(state.body, text);
      const range = found.filter((item) => !caret || item.compareBoundaryPoints(Range.START_TO_START, caret) <= 0).at(-1)
        ?? found.at(-1);
      for (const id of earlier?.ids ?? []) dropRecord(id);
      if (!range) {
        persistHistory();
        return;
      }
      const same = earlier?.same;
      const record = {
        id: newId(), entryId: state.entryId, menu: state.instruction ?? state.menu,
        original: same?.original ?? state.source, applied: text, initialAppliedLength: compactText(text).length,
        addedChars: (same?.addedChars ?? 0) + state.addedChars, at: Date.now(),
      };
      if (compactText(record.original) === compactText(text)) {
        persistHistory();
        return;
      }
      history.push(record);
      liveRanges.set(record.id, range);
      persistHistory();
      refreshMarks();
    } catch (_) {
      // 기록을 못 남겨도 바꾸기 자체는 그대로 둔다.
    }
  }

  function trimAddedText(body, range, applied, now, getIndex) {
    const addedBefore = now.endsWith(applied);
    if (!addedBefore && !now.startsWith(applied)) return false;
    const matches = findTextRanges(body, applied, getIndex());
    if (addedBefore) matches.reverse();
    const inside = matches.find((match) => range.compareBoundaryPoints(Range.START_TO_START, match) <= 0
      && range.compareBoundaryPoints(Range.END_TO_END, match) >= 0);
    if (!inside) return false;
    if (addedBefore) range.setStart(inside.startContainer, inside.startOffset);
    else range.setEnd(inside.endContainer, inside.endOffset);
    return true;
  }

  // 본문이 바뀔 때마다(조금 늦춰서) 표시를 다시 칠하고, 고친 글을 기록에 반영한다.
  function refreshMarks() {
    clearTimeout(marksTimer);
    if (!historyUi) return;
    const body = currentBody();
    const entryId = bodyEntryId(body);
    const ranges = [];
    let changed = false;
    if (body) {
      let index;
      const getIndex = () => index ??= textIndex(body);
      const markChanged = () => { changed = true; };
      for (const record of [...history]) {
        if (record.entryId !== entryId) continue;
        let match;
        try {
          match = rangeFor(record, body, getIndex, markChanged);
        } catch (_) {
          continue;
        }
        const { range, missing } = match;
        if (!range && !missing) continue;
        let now = range ? readRange(range).source : '';
        if (range && now !== record.applied && trimAddedText(body, range, record.applied, now, getIndex)) now = record.applied;
        const compact = compactText(now);
        const initialLength = record.initialAppliedLength ?? compactText(record.applied).length;
        const revertedToOriginal = compact === compactText(record.original);
        if (!compact || compact.length < initialLength / 2 || revertedToOriginal) {
          // Cmd+Z 등으로 AI 치환을 원문으로 되돌린 경우 누적된 ai_chars 도 함께 차감 (B5).
          if (revertedToOriginal && record.addedChars > 0 && entryId) {
            Queries.removeEntryAiChars(entryId, record.addedChars)
              .then(() => globalThis.todaySidebarCal?.refresh?.())
              .catch(() => {});
          }
          dropRecord(record.id);
          changed = true;
          continue;
        }
        if (now !== record.applied) {
          record.initialAppliedLength = initialLength;
          record.applied = now;
          changed = true;
        }
        ranges.push(range);
      }
    }
    if (changed) persistHistory();
    setHighlight(APPLIED, ranges);
    if (hovered && !ranges.includes(hovered.range)) hidePill();
  }

  function scheduleMarks(delay = 300) {
    if (!historyUi) return;
    clearTimeout(marksTimer);
    marksTimer = setTimeout(refreshMarks, delay);
  }

  function hidePill() {
    clearTimeout(pillHideTimer);
    hovered = null;
    if (!pill) return;
    pill.hidden = true;
    setHighlight(APPLIED_HOVER, []);
  }

  function schedulePillHide() {
    clearTimeout(pillHideTimer);
    pillHideTimer = setTimeout(hidePill, 350);
  }

  function showPill(record, range, body) {
    clearTimeout(pillHideTimer);
    if (hovered?.record === record) return;
    hovered = { record, range };
    setHighlight(APPLIED_HOVER, [range]);
    pill.hidden = false;
    const first = range.getClientRects()[0] ?? range.getBoundingClientRect();
    const column = body.getBoundingClientRect();
    const view = main.getBoundingClientRect();
    const width = pill.offsetWidth;
    const height = pill.offsetHeight;
    let left = column.right + 12;
    let top = first.top + (first.height - height) / 2;
    if (left + width > Math.min(view.right, window.innerWidth) - 8) {
      left = column.right - width;
      top = first.top - height - 6;
    }
    pill.style.left = `${Math.max(8, left)}px`;
    pill.style.top = `${Math.max(8, top)}px`;
  }

  // 바꾼 글이 걸친 줄들 높이 × 본문 칼럼에서 오른쪽 여백까지를 마우스가 지나면 버튼을 띄운다.
  function hoverAt(x, y) {
    hoverFrame = null;
    const body = currentBody();
    const selection = window.getSelection();
    if (!body || active || !pointer.matches || (selection && !selection.isCollapsed)) {
      hidePill();
      return;
    }
    const entryId = bodyEntryId(body);
    const column = body.getBoundingClientRect();
    if (x >= column.left - 4) {
      for (const record of history) {
        if (record.entryId !== entryId) continue;
        const range = liveRanges.get(record.id);
        if (!range || range.collapsed || !body.contains(range.startContainer)) continue;
        const bounds = range.getBoundingClientRect();
        if (y >= bounds.top - 2 && y <= bounds.bottom + 2) {
          showPill(record, range, body);
          return;
        }
      }
    }
    if (hovered) schedulePillHide();
  }

  function openHistory(record) {
    const body = currentBody();
    const range = body && bodyEntryId(body) === record.entryId ? rangeFor(record, body).range : null;
    hidePill();
    if (!range) {
      scheduleMarks(0);
      return;
    }
    dismissMenu();
    Editor.hideFloatingToolbar();
    active = { kind: 'history', record, body, entryId: record.entryId, range, rect: range.getBoundingClientRect(),
      source: record.original, menu: record.menu, status: 'history', view: 0 };
    updateAvailability();
    setHighlight(HIGHLIGHT, [range]);
    renderCard();
  }

  function currentHistoryRange(state) {
    if (!isCurrent(state)) return null;
    refreshMarks();
    return liveRanges.get(state.record.id) ?? null;
  }

  function renderHistoryText() {
    const state = active;
    const range = currentHistoryRange(state);
    if (range !== state.range) {
      if (range) state.range = range;
      setHighlight(HIGHLIGHT, range ? [range] : []);
    }
    for (const tab of historyTabs) tab.setAttribute('aria-selected', String(Number(tab.dataset.h) === state.view));
    const showSource = state.view === 0;
    text.textContent = showSource || !range ? state.record.original : readRange(range).source;
    text.classList.toggle('is-source', showSource);
    revertButton.disabled = !range;
    const message = state.error || status.dataset[state.status] || (range ? '' : status.dataset.missing);
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
  }

  function renderHistory() {
    const state = active;
    const saving = state.status === 'saving';
    const saveError = state.status === 'saveError';
    heading.textContent = state.menu;
    tabList.hidden = replaceButton.hidden = insertButton.hidden = retryIcon.hidden = true;
    historyTabList.hidden = saving || saveError;
    forgetButton.hidden = revertButton.hidden = saving || saveError;
    retryButton.hidden = !saveError;
    cancelButton.textContent = cancelButton.dataset.closeLabel || '닫기';
    status.classList.toggle('is-error', saveError || !!state.error);
    card.classList.remove('is-waiting');
    updateRetry();
    renderHistoryText();
    card.classList.add('is-open');
    card.setAttribute('aria-hidden', 'false');
    positionCard(true);
  }

  function revert() {
    const state = active;
    const range = currentHistoryRange(state);
    if (!range) {
      renderHistory();
      return;
    }
    state.body.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range.cloneRange());
    if (!document.execCommand('insertText', false, state.record.original)) {
      state.error = status.dataset.insertError;
      renderHistory();
      return;
    }
    dropRecord(state.record.id);
    persistHistory();
    state.addedChars = -(Number.isInteger(state.record.addedChars) ? state.record.addedChars : 0);
    saveAiChars(state);
  }

  function forget() {
    dropRecord(active.record.id);
    persistHistory();
    closeCard();
  }

  function submit(snapshot, menuName, instruction) {
    if (!snapshot || isOffline() || active) return;
    if (!isCurrent(snapshot) || !containsRange(snapshot.body, snapshot.range)) {
      dismissMenu();
      return;
    }
    const { source, hasImage } = readRange(snapshot.range);
    if (source !== snapshot.source || hasImage !== snapshot.hasImage) {
      dismissMenu();
      return;
    }
    const { reason } = checkSource(source);
    if (hasImage || reason) {
      note.textContent = note.dataset[hasImage ? 'image' : reason === 'too_short' ? 'short' : 'long'];
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        noteTimer = null;
        updateAvailability();
      }, 2000);
      updateAvailability();
      return;
    }
    start(snapshot, menuName, instruction);
  }

  function sendCustom() {
    const { ok, value } = checkInstruction(instructionInput.value);
    if (!ok || !note.hidden) return;
    if (AI_EDIT_MENUS.includes(value)) submit(menuSelection, value);
    else submit(menuSelection, AI_EDIT_CUSTOM_MENU, value);
  }

  menu.addEventListener('mousedown', (event) => {
    if (event.target !== instructionInput) event.preventDefault();
  }, options);
  menu.addEventListener('click', (event) => {
    if (menu.hidden || isOffline() || active) return;
    const item = event.target.closest('[data-ai-menu]');
    if (item) {
      submit(menuSelection ?? captureSelection(), item.dataset.aiMenu);
    } else if (event.target.closest('[data-ai-custom-open]')) {
      menuSelection = captureSelection();
      if (!menuSelection) return;
      customOpen.hidden = true;
      customRow.hidden = false;
      instructionInput.focus();
      Editor.positionFloatingToolbar(menuSelection.rect);
    } else if (event.target.closest('[data-ai-custom-send]')) {
      sendCustom();
    }
  }, options);

  menu.addEventListener('keydown', (event) => {
    if (event.target !== instructionInput || event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    sendCustom();
  }, options);

  card.addEventListener('click', (event) => {
    if (!active) return;
    const tab = event.target.closest('.ai-card__tab');
    if (tab && active.kind === 'history' && tab.dataset.h !== undefined) {
      active.view = Number(tab.dataset.h);
      renderHistoryText();
      text.scrollTop = 0;
      return;
    }
    if (tab && active.status === 'done' && tab.dataset.h === undefined) {
      active.index = Number(tab.dataset.i);
      renderCardText();
      text.scrollTop = 0;
      return;
    }
    const button = event.target.closest('[data-ai-act]');
    if (!button || button.hidden || button.disabled) return;
    const action = button.dataset.aiAct;
    if (action === 'cancel') closeCard();
    else if (action === 'retry') {
      if (active.status === 'saveError') saveAiChars(active);
      else if (active.kind !== 'history' && !isOffline()) start(active, active.menu, active.instruction);
    } else if (action === 'apply' || action === 'insert') apply(action === 'apply' ? 'replace' : 'insert');
    else if (action === 'revert' && active.kind === 'history') revert();
    else if (action === 'forget' && active.kind === 'history') forget();
  }, options);

  function updateRetry() {
    retryIcon.disabled = isOffline();
    retryButton.disabled = active.status !== 'saveError' && retryIcon.disabled;
  }

  document.addEventListener('selectionchange', () => {
    if (menuSelection && !menu.contains(document.activeElement)) {
      const range = selectedRange();
      if (!range || range.compareBoundaryPoints(Range.START_TO_START, menuSelection.range) !== 0
        || range.compareBoundaryPoints(Range.END_TO_END, menuSelection.range) !== 0) closeMenu();
    }
    updateAvailability();
  }, options);
  document.addEventListener('mousedown', (event) => {
    if ((menuSelection || noteTimer) && !toolbar.contains(event.target)) dismissMenu();
  }, options);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    dismissMenu();
    if (active) closeCard();
  }, options);
  pointer.addEventListener('change', updateAvailability, options);
  window.addEventListener('online', updateAvailability, options);
  window.addEventListener('offline', updateAvailability, options);
  main.addEventListener('scroll', () => {
    positionCard();
    hidePill();
  }, options);
  if (historyUi) {
    main.addEventListener('mousemove', (event) => {
      if (hoverFrame) return;
      const { clientX, clientY } = event;
      hoverFrame = requestAnimationFrame(() => hoverAt(clientX, clientY));
    }, options);
    main.addEventListener('mouseleave', () => { if (hovered) schedulePillHide(); }, options);
    pill.addEventListener('mouseenter', () => clearTimeout(pillHideTimer), options);
    pill.addEventListener('mouseleave', schedulePillHide, options);
    pill.addEventListener('mousedown', (event) => event.preventDefault(), options);
    pill.addEventListener('click', () => { if (hovered) openHistory(hovered.record); }, options);
  }
  window.addEventListener('resize', () => positionCard(true), options);
  window.addEventListener('pagehide', () => { closeMenu(); closeCard(); }, options);

  const observer = new MutationObserver(() => {
    updateAvailability();
    if (currentBody()) scheduleMarks();
    else refreshMarks();
    if (active && !isCurrent(active)) closeCard();
    else if (active?.kind === 'history' && active.status === 'history') {
      clearTimeout(cardRenderTimer);
      cardRenderTimer = setTimeout(() => {
        renderHistoryText();
        positionCard();
      }, 100);
    } else if (active?.status === 'done') {
      clearTimeout(cardRenderTimer);
      cardRenderTimer = setTimeout(() => {
        renderCardText();
        positionCard();
      }, 100);
    }
  });
  observer.observe(main, { childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ['data-entry-id', 'data-entry-kind', 'data-read-only', 'contenteditable'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-auth-state', 'class'] });
  unmount = () => {
    closeMenu();
    closeCard();
    observer.disconnect();
    controller.abort();
    clearTimeout(marksTimer);
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hidePill();
    setHighlight(APPLIED, []);
  };
  updateAvailability();
  if (historyUi) refreshMarks();
}

export const AiEdit = { mountAiEdit };

if (typeof window !== 'undefined') window.todayAiEdit = AiEdit;
