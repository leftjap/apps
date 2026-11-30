import { afterEach, describe, expect, it, vi } from 'vitest';
import markup from '../../mocks/today-mac.html?raw';
import { Queries } from '../db/queries.js';
import { mountAiEdit } from './aiEdit.js';
import { Editor } from './editor.js';

vi.mock('../db/queries.js', () => ({ Queries: { addEntryAiChars: vi.fn() } }));
vi.mock('../services/supabase.js', () => ({ supabase: null }));

const entryId = '00000000-0000-4000-8000-000000000002';
const result = 'abcdefghijkl';

function element(selectors = {}, items = []) {
  const events = {};
  return {
    dataset: {}, style: {}, offsetHeight: 100, offsetWidth: 200,
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector: (selector) => selectors[selector],
    querySelectorAll: () => items,
    addEventListener: (type, listener) => { events[type] = listener; },
    fire: (type, event) => events[type]?.(event),
    setAttribute: vi.fn(),
    getAttribute: () => 'AI 고쳐 쓰기',
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 10, width: 10, height: 10 }),
  };
}

function openMenu({ sourceText = 'abcdefghij', hasImage = false } = {}) {
  const button = element();
  const toolbar = element({ '[data-ai-open]': button, '.ft-sep': element() });
  toolbar.style.display = 'flex';
  const menuItem = { dataset: { aiMenu: '간결하게' }, focus: () => { doc.activeElement = menuItem; } };
  const note = { ...element(), hidden: true, dataset: { short: '10자 이상 선택하세요', image: '이미지가 든 부분은 고칠 수 없습니다' } };
  const input = { value: '', focus: () => { doc.activeElement = input; } };
  const menu = element({ '.ai-menu__note': note, '[data-ai-instruction]': input }, [menuItem]);
  input.closest = menuItem.closest = (selector) => selector === '#aiEditMenu.is-open' ? menu : null;
  menu.contains = (target) => target === input || target === menuItem;
  toolbar.contains = menu.contains;
  const status = element();
  const [statusTag] = markup.match(/<div class="ai-card__status"[^>]*>/);
  for (const [, name, value] of statusTag.matchAll(/data-([\w-]+)="([^"]+)"/g)) {
    status.dataset[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  const actions = Object.fromEntries(['prev', 'next', 'apply', 'insert', 'retry', 'cancel'].map((aiAct) => [
    aiAct, { ...element(), dataset: { aiAct } },
  ]));
  const card = element({
    '.ai-card__menu': element(), '.ai-card__nav': element(), '.ai-card__page': element(),
    '.ai-card__diff': element(), del: element(), ins: element(), '.ai-card__status': status,
  }, Object.values(actions));
  const body = { ...element(), innerHTML: 'abcdefghij', isContentEditable: true, contains: (node) => node === body, focus() {} };
  const article = element({ '.doc__body': body });
  article.dataset.entryId = entryId;
  body.closest = () => article;
  const main = element({ 'article.doc': article });
  const source = { nodeType: 3, nodeValue: sourceText, childNodes: [] };
  const range = {
    commonAncestorContainer: body,
    cloneContents: vi.fn(() => ({ childNodes: [source], querySelector: () => hasImage ? {} : null })),
    cloneRange: () => range,
    getBoundingClientRect: vi.fn(toolbar.getBoundingClientRect),
  };
  let selected = range;
  const selection = {
    get rangeCount() { return selected ? 1 : 0; },
    getRangeAt: () => selected,
    removeAllRanges: () => { selected = null; },
    addRange: (next) => { selected = next; },
  };
  const pointer = { ...element(), matches: true };
  const win = { ...element(), matchMedia: () => pointer, getSelection: () => selection };
  const doc = {
    ...element(), body: element(), execCommand: vi.fn((_, __, text) => {
      body.innerHTML = text;
      return true;
    }),
    getElementById: (id) => ({ mainView: main, floatingToolbar: toolbar, aiEditMenu: menu, aiEditCard: card })[id],
  };
  let observeChange;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback) { observeChange = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('Node', { TEXT_NODE: 3 });
  const refresh = vi.fn();
  vi.stubGlobal('todaySidebarCal', { refresh });
  let update;
  const sendRequest = vi.fn((_, callback) => {
    update = callback;
    return { cancel() {} };
  });
  mountAiEdit({ id: 'test-user' }, sendRequest);
  doc.fire('click', { target: button, detail: 1 });
  const click = (action) => card.fire('click', { target: { closest: () => actions[action] } });
  const finish = () => update({ status: 'done', results: [result, 'second', 'third'] });
  const choosePreset = () => menu.fire('click', { target: { closest: () => menuItem } });
  const key = (key, target = input, extra = {}) => {
    const preventDefault = vi.fn();
    menu.fire('keydown', { key, target, preventDefault, ...extra });
    return preventDefault;
  };
  return { status, actions, click, card, doc, win, sendRequest, refresh, range, source, observeChange,
    input, menu, toolbar, menuItem, note, key, finish, choosePreset, selection };
}

function openResult() {
  const ui = openMenu();
  ui.choosePreset();
  ui.finish();
  return ui;
}

afterEach(() => {
  window.fire('pagehide');
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AI 편집 지시 직접 입력', () => {
  it('입력 칸을 눌러도 메뉴가 열려 있고 본문 선택이 사라져도 원문을 요청한다', () => {
    const { input, menu, toolbar, doc, selection, key, sendRequest, card, finish } = openMenu();
    const preventDefault = vi.fn();
    menu.fire('mousedown', { target: input, preventDefault });
    doc.fire('mousedown', { target: input });
    expect(preventDefault).not.toHaveBeenCalled();
    input.focus();
    selection.removeAllRanges();
    doc.fire('selectionchange');
    Editor.checkSelection();
    expect(toolbar.style.display).toBe('flex');
    expect(menu.setAttribute).toHaveBeenLastCalledWith('aria-hidden', 'false');

    input.value = ' 웃프게 ';
    key('Enter');
    expect(sendRequest).toHaveBeenCalledWith({ userId: 'test-user', entryId,
      source: 'abcdefghij', menu: '직접 입력', instruction: '웃프게' }, expect.any(Function));
    finish();
    expect(card.querySelector('.ai-card__menu').textContent).toBe('웃프게');
    expect(input.value).toBe('');
  });

  it('다시 시도하면 같은 지시를 보낸다', () => {
    const { input, key, finish, click, sendRequest } = openMenu();
    input.value = '웃프게';
    key('Enter');
    finish();
    click('retry');
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(sendRequest.mock.calls[1][0]).toEqual(sendRequest.mock.calls[0][0]);
  });

  it('기존 메뉴 이름을 입력하면 지시 없이 기존 메뉴로 요청한다', () => {
    const { input, key, sendRequest } = openMenu();
    input.value = ' 웃기게 ';
    key('Enter');
    expect(sendRequest).toHaveBeenCalledWith({ userId: 'test-user', entryId, source: 'abcdefghij', menu: '웃기게' }, expect.any(Function));
  });

  it('한글 조합 중 Enter와 빈 값 Enter는 무시한다', () => {
    const { input, key, sendRequest } = openMenu();
    input.value = '웃프게';
    expect(key('Enter', input, { isComposing: true })).not.toHaveBeenCalled();
    expect(key('Enter', input, { keyCode: 229 })).not.toHaveBeenCalled();
    input.value = '  ';
    key('Enter');
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it.each([
    [{ sourceText: '짧다' }, '10자 이상 선택하세요'],
    [{ hasImage: true }, '이미지가 든 부분은 고칠 수 없습니다'],
  ])('잘못된 선택에는 기존 안내를 표시한다 (%j)', (selection, message) => {
    vi.useFakeTimers();
    const { input, key, sendRequest, note } = openMenu(selection);
    input.value = '웃프게';
    key('Enter');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(message);
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('오프라인이거나 안내가 표시된 동안에는 요청하지 않는다', () => {
    const { input, key, note, sendRequest } = openMenu();
    input.value = '웃프게';
    navigator.onLine = false;
    key('Enter');
    navigator.onLine = true;
    note.hidden = false;
    key('Enter');
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('마지막 항목과 입력 칸 사이를 이동하고 Escape로 닫으면 입력 값을 지운다', () => {
    const { input, key, doc, menu, menuItem } = openMenu();
    key('ArrowDown', menuItem);
    expect(doc.activeElement).toBe(input);
    key('ArrowDown');
    expect(doc.activeElement).toBe(input);
    expect(key('ArrowLeft')).not.toHaveBeenCalled();
    expect(key(' ')).not.toHaveBeenCalled();
    key('ArrowUp');
    expect(doc.activeElement).toBe(menuItem);
    input.value = '웃프게';
    doc.fire('keydown', { key: 'Escape' });
    expect(input.value).toBe('');
    expect(menu.setAttribute).toHaveBeenLastCalledWith('aria-hidden', 'true');
  });
});

describe('AI 편집 카드', () => {
  it('AI 글자 수를 저장하는 동안 진행 상태를 보여 준다', () => {
    Queries.addEntryAiChars.mockReturnValueOnce(new Promise(() => {}));
    const { click, status } = openResult();
    click('apply');

    expect(status.hidden).toBe(false);
    expect(status.textContent).toBeTruthy();
  });

  it('글자 수 저장에 실패하면 오프라인에서도 같은 글자 수만 다시 저장한다', async () => {
    Queries.addEntryAiChars.mockRejectedValueOnce(new Error('시험용 저장 실패')).mockResolvedValueOnce();
    const { click, actions, card, doc, win, sendRequest, refresh } = openResult();
    click('apply');
    await Promise.resolve();

    expect(actions.retry.hidden).toBe(false);
    navigator.onLine = false;
    win.fire('offline');
    expect(actions.retry.disabled).toBe(false);
    click('retry');
    click('retry');
    await Promise.resolve();

    expect(doc.execCommand).toHaveBeenCalledTimes(1);
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(Queries.addEntryAiChars.mock.calls).toEqual([
      [entryId, 2, { content: result }], [entryId, 2, { content: result }],
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(card.setAttribute).toHaveBeenLastCalledWith('aria-hidden', 'true');
  });

  it('아래에 삽입한 본문도 AI 글자 수와 함께 저장한다', () => {
    const { click, range } = openResult();
    range.collapse = vi.fn();
    click('insert');

    expect(Queries.addEntryAiChars).toHaveBeenCalledWith(entryId, 12, { content: `\n${result}` });
  });

  it('잇단 본문 변경 뒤 선택 확인과 카드 위치 계산을 한 번만 한다', () => {
    vi.useFakeTimers();
    const { actions, range, source, observeChange } = openResult();
    range.cloneContents.mockClear();
    range.getBoundingClientRect.mockClear();
    source.nodeValue = 'changed text';
    for (let i = 0; i < 3; i++) {
      observeChange();
      vi.advanceTimersByTime(25);
    }

    expect(range.cloneContents).not.toHaveBeenCalled();
    expect(range.getBoundingClientRect).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(range.cloneContents).toHaveBeenCalledTimes(1);
    expect(range.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(actions.apply.disabled).toBe(true);
  });
});
