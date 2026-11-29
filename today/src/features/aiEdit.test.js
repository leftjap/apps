import { afterEach, describe, expect, it, vi } from 'vitest';
import markup from '../../mocks/today-mac.html?raw';
import { Queries } from '../db/queries.js';
import { mountAiEdit } from './aiEdit.js';

vi.mock('../db/queries.js', () => ({ Queries: { addEntryAiChars: vi.fn() } }));
vi.mock('../services/supabase.js', () => ({ supabase: null }));
vi.mock('./editor.js', () => ({ Editor: { hideFloatingToolbar() {} } }));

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

function openResult() {
  const button = element();
  const toolbar = element({ '[data-ai-open]': button, '.ft-sep': element() });
  const menuItem = { dataset: { aiMenu: '간결하게' } };
  const menu = element({ '.ai-menu__note': element() }, [menuItem]);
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
  const source = { nodeType: 3, nodeValue: 'abcdefghij', childNodes: [] };
  const range = {
    commonAncestorContainer: body,
    cloneContents: vi.fn(() => ({ childNodes: [source], querySelector: () => null })),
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
  menu.fire('click', { target: { closest: () => menuItem } });
  update({ status: 'done', results: [result, 'second', 'third'] });
  const click = (action) => card.fire('click', { target: { closest: () => actions[action] } });
  return { status, actions, click, card, doc, win, sendRequest, refresh, range, source, observeChange };
}

afterEach(() => {
  window.fire('pagehide');
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
