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

  const button = toolbar.querySelector('[data-ai-open]');
  const separator = toolbar.querySelector('.ft-sep');
  const menuItems = [...menu.querySelectorAll('[data-ai-menu]')];
  const instructionInput = menu.querySelector('[data-ai-instruction]');
  const note = menu.querySelector('.ai-menu__note');
  const heading = card.querySelector('.ai-card__menu');
  const nav = card.querySelector('.ai-card__nav');
  const page = card.querySelector('.ai-card__page');
  const diff = card.querySelector('.ai-card__diff');
  const original = card.querySelector('del');
  const next = card.querySelector('ins');
  const status = card.querySelector('.ai-card__status');
  const actions = Object.fromEntries([...card.querySelectorAll('[data-ai-act]')].map((el) => [el.dataset.aiAct, el]));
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

  function updateButton() {
    const range = menuSelection && menu.contains(document.activeElement) ? menuSelection.range : selectedRange();
    button.hidden = separator.hidden = !pointer.matches || !containsRange(currentBody(), range);
    const offline = isOffline();
    button.disabled = offline || !!active;
    button.setAttribute('aria-disabled', String(button.disabled));
    button.title = offline ? button.dataset.offlineTitle : button.getAttribute('aria-label');
  }

  function closeMenu() {
    if (!menuSelection) return;
    menuSelection = null;
    clearTimeout(noteTimer);
    note.hidden = true;
    instructionInput.value = '';
    menu.classList.remove('is-open');
    menu.setAttribute('aria-hidden', 'true');
    button.setAttribute('aria-expanded', 'false');
  }

  function closeCard() {
    clearTimeout(cardRenderTimer);
    const request = active?.request;
    active = null;
    card.classList.remove('is-open');
    card.setAttribute('aria-hidden', 'true');
    heading.textContent = original.textContent = next.textContent = status.textContent = '';
    globalThis.CSS?.highlights?.delete(HIGHLIGHT);
    updateButton();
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

  function positionCard() {
    if (!active) return;
    const rect = active.range.getBoundingClientRect();
    if (rect.width || rect.height) active.rect = rect;
    const anchor = active.rect;
    const margin = 8;
    const below = anchor.bottom + margin;
    const top = below + card.offsetHeight <= window.innerHeight - margin ? below : anchor.top - card.offsetHeight - margin;
    card.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - card.offsetHeight - margin))}px`;
    card.style.left = `${Math.max(margin, Math.min(anchor.left, window.innerWidth - card.offsetWidth - margin))}px`;
  }

  function renderCard() {
    clearTimeout(cardRenderTimer);
    const state = active;
    const done = state.status === 'done';
    const waiting = state.status === 'waiting' || state.status === 'slow';
    const saving = state.status === 'saving';
    const changed = done && !sourceMatches(state);
    heading.textContent = state.instruction ?? state.menu;
    nav.hidden = diff.hidden = !done;
    page.textContent = `${state.index + 1}/3`;
    original.textContent = done ? state.source : '';
    next.textContent = done ? state.results[state.index] : '';
    actions.prev.disabled = state.index === 0;
    actions.next.disabled = state.index === 2;
    actions.apply.hidden = actions.insert.hidden = !done;
    actions.apply.disabled = actions.insert.disabled = changed;
    actions.retry.hidden = waiting || saving;
    updateRetry();
    status.textContent = changed ? status.dataset.changed : state.error || status.dataset[state.status] || '';
    status.hidden = !status.textContent;
    card.classList.add('is-open');
    card.setAttribute('aria-hidden', 'false');
    positionCard();
  }

  function start({ body, entryId, range, source, rect }, menuName, instruction) {
    const previous = active;
    const state = { body, entryId, range, source, rect, menu: menuName, instruction, status: 'waiting', index: 0 };
    active = state;
    closeMenu();
    Editor.hideFloatingToolbar();
    window.getSelection()?.removeAllRanges();
    updateButton();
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
    if (state.status !== 'done' || !sourceMatches(state)) {
      renderCard();
      return;
    }
    const { body, source } = state;
    const text = state.results[state.index];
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

  document.addEventListener('click', (event) => {
    if (event.target !== button || button.disabled || button.hidden) return;
    const body = currentBody();
    const range = selectedRange();
    const wasOpen = !!menuSelection;
    closeMenu();
    if (wasOpen || !containsRange(body, range)) return;
    menuSelection = { body, entryId: body.closest('article.doc').dataset.entryId,
      range: range.cloneRange(), rect: range.getBoundingClientRect(), ...readRange(range) };
    menu.classList.remove('is-above');
    menu.classList.add('is-open');
    const rect = menu.getBoundingClientRect();
    menu.classList.toggle('is-above', rect.bottom > window.innerHeight - 8 && toolbar.getBoundingClientRect().top > rect.height + 14);
    menu.setAttribute('aria-hidden', 'false');
    button.setAttribute('aria-expanded', 'true');
    if (event.detail === 0) menuItems[0].focus();
  }, { ...options, capture: true });

  function submit(menuName, instruction) {
    if (!menuSelection || isOffline() || active) return;
    const snapshot = menuSelection;
    if (!isCurrent(snapshot) || !containsRange(snapshot.body, snapshot.range)) {
      closeMenu();
      return;
    }
    const { source, hasImage } = readRange(snapshot.range);
    if (source !== snapshot.source || hasImage !== snapshot.hasImage) {
      closeMenu();
      return;
    }
    const { reason } = checkSource(source);
    if (hasImage || reason) {
      note.textContent = note.dataset[hasImage ? 'image' : reason === 'too_short' ? 'short' : 'long'];
      note.hidden = false;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { note.hidden = true; }, 2000);
      return;
    }
    start(snapshot, menuName, instruction);
  }

  menu.addEventListener('mousedown', (event) => {
    if (event.target !== instructionInput) event.preventDefault();
  }, options);
  menu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-ai-menu]');
    if (item) submit(item.dataset.aiMenu);
  }, options);

  menu.addEventListener('keydown', (event) => {
    if (event.target === instructionInput) {
      if (event.key === 'ArrowUp') {
        menuItems.at(-1).focus();
      } else if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        const { ok, value } = checkInstruction(instructionInput.value);
        if (ok && note.hidden) {
          if (AI_EDIT_MENUS.includes(value)) submit(value);
          else submit(AI_EDIT_CUSTOM_MENU, value);
        }
      } else if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      return;
    }
    const index = menuItems.indexOf(event.target);
    if (index === -1) return;
    if (event.key === 'Enter' || event.key === ' ') event.target.click();
    else if (event.key === 'ArrowDown') (menuItems[index + 1] ?? instructionInput).focus();
    else if (event.key === 'ArrowUp') menuItems[(index + menuItems.length - 1) % menuItems.length].focus();
    else return;
    event.preventDefault();
  }, options);

  card.addEventListener('click', (event) => {
    const action = event.target.closest('[data-ai-act]')?.dataset.aiAct;
    if (!active || !action || actions[action].hidden || actions[action].disabled) return;
    if (action === 'cancel') closeCard();
    else if (action === 'retry') {
      if (active.status === 'saveError') saveAiChars(active);
      else if (!isOffline()) start(active, active.menu, active.instruction);
    } else if (action === 'apply' || action === 'insert') apply(action === 'apply' ? 'replace' : 'insert');
    else if (action === 'prev' || action === 'next') {
      active.index += action === 'next' ? 1 : -1;
      renderCard();
      diff.scrollTop = 0;
    }
  }, options);

  function updateRetry() {
    actions.retry.disabled = active.status !== 'saveError' && isOffline();
  }

  function updateAvailability() {
    updateButton();
    if (button.hidden || button.disabled) closeMenu();
    if (active) updateRetry();
  }

  document.addEventListener('selectionchange', () => {
    updateAvailability();
    if (!menuSelection || menu.contains(document.activeElement)) return;
    const range = selectedRange();
    if (!range || range.compareBoundaryPoints(Range.START_TO_START, menuSelection.range) !== 0
      || range.compareBoundaryPoints(Range.END_TO_END, menuSelection.range) !== 0) closeMenu();
  }, options);
  document.addEventListener('mousedown', (event) => {
    if (menuSelection && !toolbar.contains(event.target)) closeMenu();
  }, options);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    closeMenu();
    if (active) closeCard();
  }, options);
  pointer.addEventListener('change', updateAvailability, options);
  window.addEventListener('online', updateAvailability, options);
  window.addEventListener('offline', updateAvailability, options);
  main.addEventListener('scroll', positionCard, options);
  window.addEventListener('resize', positionCard, options);
  window.addEventListener('pagehide', () => { closeMenu(); closeCard(); }, options);

  const observer = new MutationObserver(() => {
    updateAvailability();
    if (active && !isCurrent(active)) closeCard();
    else if (active?.status === 'done') {
      clearTimeout(cardRenderTimer);
      cardRenderTimer = setTimeout(renderCard, 100);
    }
  });
  observer.observe(main, { childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ['data-entry-id', 'data-read-only', 'contenteditable'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-auth-state'] });
  unmount = () => { closeMenu(); closeCard(); observer.disconnect(); controller.abort(); };
  updateButton();
}

export const AiEdit = { mountAiEdit };

if (typeof window !== 'undefined') window.todayAiEdit = AiEdit;
