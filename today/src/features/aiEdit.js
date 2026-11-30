import { Queries } from '../db/queries.js';
import { isValidUuid } from '../db/sync.js';
import { supabase } from '../services/supabase.js';
import { AI_EDIT_CUSTOM_MENU, AI_EDIT_MENUS, aiCharsAdded, checkInstruction, checkSource } from './aiEditRules.js';
import { requestAiEdit } from './aiEditRequest.js';
import { Editor } from './editor.js';

const BLOCK_TAGS = ['DIV', 'P', 'H1', 'H2', 'H3', 'LI', 'BLOCKQUOTE', 'UL', 'OL'];
const HIGHLIGHT = 'ai-edit-source';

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
  const tabs = [...card.querySelectorAll('.ai-card__tab')];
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

  function isOffline() {
    return !sendRequest || navigator.onLine === false;
  }

  function currentBody() {
    if (document.body.dataset.authState === 'out') return null;
    const article = main.querySelector('article.doc');
    if (!article || article.dataset.readOnly === '1' || !isValidUuid(article.dataset.entryId)) return null;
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
    card.classList.remove('is-open');
    card.setAttribute('aria-hidden', 'true');
    heading.textContent = text.textContent = status.textContent = '';
    globalThis.CSS?.highlights?.delete(HIGHLIGHT);
    updateAvailability();
    request?.cancel();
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
    const done = state.status === 'done';
    const waiting = state.status === 'waiting' || state.status === 'slow';
    const failed = !done && !waiting && state.status !== 'saving';
    heading.textContent = state.instruction ?? state.menu;
    tabList.hidden = replaceButton.hidden = insertButton.hidden = retryIcon.hidden = !done;
    retryButton.hidden = !failed;
    status.classList.toggle('is-error', failed || !!state.error);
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
    saveAiChars(state);
  }

  async function saveAiChars(state) {
    state.status = 'saving';
    state.error = '';
    renderCard();
    try {
      await Queries.addEntryAiChars(state.entryId, state.addedChars, { content: state.body.innerHTML });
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
    if (tab && active.status === 'done') {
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
      else if (!isOffline()) start(active, active.menu, active.instruction);
    } else if (action === 'apply' || action === 'insert') apply(action === 'apply' ? 'replace' : 'insert');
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
  main.addEventListener('scroll', () => positionCard(), options);
  window.addEventListener('resize', () => positionCard(true), options);
  window.addEventListener('pagehide', () => { closeMenu(); closeCard(); }, options);

  const observer = new MutationObserver(() => {
    updateAvailability();
    if (active && !isCurrent(active)) closeCard();
    else if (active?.status === 'done') {
      clearTimeout(cardRenderTimer);
      cardRenderTimer = setTimeout(() => {
        renderCardText();
        positionCard();
      }, 100);
    }
  });
  observer.observe(main, { childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ['data-entry-id', 'data-read-only', 'contenteditable'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-auth-state'] });
  unmount = () => { closeMenu(); closeCard(); observer.disconnect(); controller.abort(); };
  updateAvailability();
}

export const AiEdit = { mountAiEdit };

if (typeof window !== 'undefined') window.todayAiEdit = AiEdit;
