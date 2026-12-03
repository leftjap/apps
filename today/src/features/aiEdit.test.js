import { afterEach, describe, expect, it, vi } from 'vitest';
import markup from '../../mocks/today-mac.html?raw';
import { Queries } from '../db/queries.js';
import { mountAiEdit } from './aiEdit.js';
import { AI_EDIT_MENUS } from './aiEditRules.js';
import { Editor } from './editor.js';

vi.mock('../db/queries.js', () => ({ Queries: { addEntryAiChars: vi.fn() } }));
vi.mock('../services/supabase.js', () => ({ supabase: null }));

const entryId = '00000000-0000-4000-8000-000000000002';
const result = 'abcdefghijkl';

function element(selectors = {}, items = {}) {
  const events = {};
  return {
    dataset: {}, style: {}, offsetHeight: 100, offsetWidth: 200,
    classList: { add() {}, remove() {}, contains: () => false, toggle: vi.fn() },
    querySelector: (selector) => selectors[selector],
    querySelectorAll: (selector) => items[selector] ?? [],
    addEventListener: (type, listener) => { events[type] = listener; },
    fire: (type, event) => events[type]?.(event),
    setAttribute: vi.fn(),
    getAttribute: () => 'AI 고쳐 쓰기',
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 10, width: 10, height: 10 }),
  };
}

function openMenu({ sourceText = 'abcdefghij', hasImage = false, setupHistory } = {}) {
  const toolbar = element();
  toolbar.style.display = 'flex';
  const menuItem = { ...element(), dataset: { aiMenu: '간결하게' } };
  const customOpen = element();
  const customRow = { ...element(), hidden: true };
  const customSend = element();
  const note = { ...element(), hidden: true, dataset: {
    short: '10자 이상 선택하세요', image: '이미지가 든 부분은 고칠 수 없습니다',
    offline: '오프라인에서는 쓸 수 없습니다', long: '1,000자 이하로 선택하세요',
  } };
  const input = { value: '', focus: () => { doc.activeElement = input; } };
  const menu = element({
    '.sel-menu__note': note, '[data-ai-instruction]': input, '.sel-menu__custom': customRow,
    '[data-ai-custom-open]': customOpen, '[data-ai-custom-send]': customSend,
  }, { '[data-ai-menu]': [menuItem] });
  input.closest = (selector) => selector === '#aiEditMenu:not([hidden])' && !menu.hidden ? menu : null;
  menu.contains = (target) => target === input || target === menuItem;
  toolbar.contains = menu.contains;
  const status = element();
  const [statusTag] = markup.match(/<\w+ class="ai-card__status"[^>]*>/);
  for (const [, name, value] of statusTag.matchAll(/data-([\w-]+)="([^"]+)"/g)) {
    status.dataset[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  const actions = Object.fromEntries(['apply', 'insert', 'retry', 'cancel'].map((aiAct) => [
    aiAct, { ...element(), dataset: { aiAct } },
  ]));
  const retryIcon = { ...element(), dataset: { aiAct: 'retry' } };
  const tabs = [0, 1, 2, 3].map((i) => ({ ...element(), dataset: { i: String(i) } }));
  const text = element();
  const card = element({
    '.ai-card__menu span': element(), '.ai-card__tabs': element(), '.ai-card__text': text, '.ai-card__status': status,
    '.ai-card__icon': retryIcon, '[data-ai-act="apply"]': actions.apply, '[data-ai-act="insert"]': actions.insert,
    '[data-ai-act="retry"].ai-card__btn': actions.retry,
  }, { '.ai-card__tab': tabs });
  const cardControls = [...Object.values(actions), retryIcon, ...tabs];
  card.contains = (target) => cardControls.includes(target) || target === card;
  const body = { ...element(), innerHTML: 'abcdefghij', isContentEditable: true, contains: (node) => node === body, focus() {} };
  const article = element({ '.doc__body': body });
  article.dataset.entryId = entryId;
  article.dataset.entryKind = 'fiction';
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
    toString: () => sourceText,
    removeAllRanges: () => { selected = null; },
    addRange: (next) => { selected = next; },
  };
  const pointer = { ...element(), matches: true };
  const win = { ...element(), innerWidth: 1280, innerHeight: 800, matchMedia: () => pointer, getSelection: () => selection };
  const doc = {
    ...element(), body: element(), execCommand: vi.fn((_, __, text) => {
      body.innerHTML = text;
      return true;
    }),
    querySelector: () => body,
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
  setupHistory?.({ body, card, doc });
  mountAiEdit({ id: 'test-user' }, sendRequest);
  const click = (action) => card.fire('click', { target: {
    closest: (selector) => selector === '[data-ai-act]' ? (action === 'retryIcon' ? retryIcon : actions[action]) : null,
  } });
  const clickTab = (index) => card.fire('click', { target: {
    closest: (selector) => selector === '.ai-card__tab' ? tabs[index] : null,
  } });
  const finish = () => update({ status: 'done', results: [result, 'second', 'third'] });
  const clickMenu = (selector, element) => menu.fire('click', { target: {
    closest: (candidate) => candidate === selector ? element : null,
  } });
  const choosePreset = () => clickMenu('[data-ai-menu]', menuItem);
  const chooseCustom = () => clickMenu('[data-ai-custom-open]', customOpen);
  const sendCustom = () => clickMenu('[data-ai-custom-send]', customSend);
  const key = (key, target = input, extra = {}) => {
    const preventDefault = vi.fn();
    menu.fire('keydown', { key, target, preventDefault, ...extra });
    return preventDefault;
  };
  return { status, actions, click, card, doc, main, win, sendRequest, refresh, range, source, observeChange,
    input, menu, toolbar, menuItem, note, key, finish, choosePreset, selection,
    chooseCustom, sendCustom, customOpen, customRow, tabs, clickTab, text, retryIcon };
}

function openCustom(options) {
  const ui = openMenu(options);
  ui.chooseCustom();
  return ui;
}

function openResult() {
  const ui = openMenu();
  ui.choosePreset();
  ui.finish();
  return ui;
}

afterEach(() => {
  globalThis.window?.fire('pagehide');
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AI 편집 선택 메뉴', () => {
  it('웃기게부터 지시서 순서로 바로 누를 수 있는 칩을 제공한다', () => {
    const expected = ['웃기게', '유려하게', '간결하게', '디테일하게', '긴장감 있게', '묘사 생생하게', '설명이 아닌 장면으로'];
    const chips = [...markup.matchAll(/<button class="ai-chip" type="button" data-ai-menu="([^"]+)">/g)];
    expect(chips.map(([, name]) => name)).toEqual(expected);
    expect(AI_EDIT_MENUS).toEqual(expected);
  });

  it('메뉴를 선택 범위 왼쪽 아래에 두고 공간이 없으면 위에 둔다', () => {
    const { range, toolbar } = openMenu();
    range.getBoundingClientRect.mockReturnValue({ left: 120, top: 110, bottom: 140, width: 40, height: 30 });
    Editor.checkSelection();
    expect(toolbar.style.left).toBe('120px');
    expect(toolbar.style.top).toBe('148px');
    range.getBoundingClientRect.mockReturnValue({ left: 120, top: 750, bottom: 780, width: 40, height: 30 });
    Editor.checkSelection();
    expect(toolbar.style.top).toBe('642px');
  });

  it('오프라인일 때 AI 칩만 막고 상태를 표시한다', () => {
    const { win, menu, menuItem, customOpen, note } = openMenu();
    navigator.onLine = false;
    win.fire('offline');
    expect(menu.classList.toggle).toHaveBeenCalledWith('is-off', true);
    expect(menuItem.disabled).toBe(true);
    expect(customOpen.disabled).toBe(true);
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('오프라인에서는 쓸 수 없습니다');
    navigator.onLine = true;
    win.fire('online');
    expect(menuItem.disabled).toBe(false);
    expect(note.hidden).toBe(true);
  });

  it('5자 선택 안내는 요청 없이 2초만 표시한다', () => {
    vi.useFakeTimers();
    const { choosePreset, note, sendRequest } = openMenu({ sourceText: '가나다라마' });
    choosePreset();
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('10자 이상 선택하세요');
    expect(sendRequest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(note.hidden).toBe(true);
  });
});

describe('AI 편집 이력 갱신', () => {
  const key = 'today.aiEditHistory.test-user';
  const record = { id: 'history-1', entryId, original: '원래 문장', applied: '12345678' };

  function openHistory(records = [record], values = [record.applied]) {
    vi.useFakeTimers();
    const storage = new Map([[key, JSON.stringify(records)]]);
    const highlights = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    });
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('Highlight', SetHighlight);
    vi.stubGlobal('Range', { START_TO_START: 0, END_TO_END: 2 });
    let nodes = makeNodes(values);

    function makeNodes(values) {
      return values.map((nodeValue) => ({ nodeValue, nodeType: 3, childNodes: [] }));
    }

    const { doc, observeChange } = openMenu({ setupHistory({ body, card, doc }) {
      const tabList = element();
      const actions = Object.fromEntries(['cancel', 'forget', 'revert'].map((name) => [`[data-ai-act="${name}"]`, element()]));
      const { querySelector, querySelectorAll } = card;
      card.querySelector = (selector) => actions[selector] ?? (selector === '.ai-card__tabs--history' ? tabList : querySelector(selector));
      card.querySelectorAll = (selector) => [...querySelectorAll(selector), ...[0, 1].map((h) => ({ ...element(), dataset: { h } }))];
      const { getElementById } = doc;
      const pill = element();
      doc.getElementById = (id) => id === 'aiAppliedPill' ? pill : getElementById(id);
      body.ownerDocument = doc;
      body.contains = (node) => node === body || nodes.includes(node);
      doc.defaultView = { NodeFilter: { SHOW_TEXT: 4 } };
      doc.createTreeWalker = vi.fn(() => {
        const walk = nodes.values();
        return { nextNode: () => walk.next().value };
      });
      doc.createRange = () => ({
        setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
        setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
        get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; },
        compareBoundaryPoints(how, other) {
          return how === Range.START_TO_START ? this.startOffset - other.startOffset : this.endOffset - other.endOffset;
        },
        toString() { return this.startContainer.nodeValue.slice(this.startOffset, this.endOffset); },
        cloneContents() { return { childNodes: makeNodes([this.toString()]), querySelector: () => null }; },
      });
    } });
    const refresh = () => { observeChange(); vi.advanceTimersByTime(300); };
    const ranges = () => [...(highlights.get('ai-edit-applied') ?? [])];
    return {
      render: (...values) => { nodes = makeNodes(values); refresh(); },
      edit: (value) => {
        const [range] = ranges();
        nodes[0].nodeValue = value;
        range.endOffset = value.length;
        refresh();
      },
      marks: () => ranges().map(String),
      records: () => JSON.parse(storage.get(key) ?? '[]'),
      walk: doc.createTreeWalker,
    };
  }

  class SetHighlight extends Set {
    constructor(...ranges) { super(ranges); }
  }

  it('본문을 다시 그린 뒤 같은 글이 두 곳이면 기록을 남기고 표시하지 않는다', () => {
    const ui = openHistory();
    ui.render(record.applied, record.applied);
    expect(ui.marks()).toEqual([]);
    expect(ui.records()).toMatchObject([record]);
  });

  it('중복으로 위치를 잃은 기록을 남은 사본에 다시 연결하지 않는다', () => {
    const ui = openHistory();
    ui.render(record.applied, record.applied);
    ui.render('다시 바꾼 문장', record.applied);
    expect(ui.marks()).toEqual([]);

    mountAiEdit({ id: 'test-user' });
    expect(ui.marks()).toEqual([]);
    expect(ui.records()).toMatchObject([record]);
  });

  it('기록들이 본문 색인을 공유하고 이미 모호해진 기록은 다시 검색하지 않는다', () => {
    const other = { ...record, id: 'history-2', applied: 'abcdefgh' };
    const copies = [record.applied, record.applied, other.applied, other.applied];
    const ui = openHistory([record, other], [record.applied, other.applied]);
    ui.walk.mockClear();
    ui.render(...copies);
    expect(ui.walk).toHaveBeenCalledTimes(1);

    ui.walk.mockClear();
    ui.render(...copies, '새 문장');
    expect(ui.walk).not.toHaveBeenCalled();
  });

  it.each([{}, { initialAppliedLength: 8 }])('수정 전 길이의 절반 미만이 되면 기록을 버린다 (%j)', (length) => {
    const ui = openHistory([{ ...record, ...length }]);
    ui.edit('1234');
    expect(ui.marks()).toEqual(['1234']);
    ui.edit('123');
    expect(ui.marks()).toEqual([]);
    expect(ui.records()).toEqual([]);
  });

  it.each(['앞에 12345678', '12345678 뒤에'])('늘어난 범위의 바깥쪽 글자를 표시와 기록에서 뺀다 (%s)', (value) => {
    const ui = openHistory();
    ui.edit(value);
    expect(ui.marks()).toEqual([record.applied]);
    expect(ui.records()).toEqual([record]);
  });

  it('범위 앞에 붙은 글이 원문과 같은 문장을 만들어도 바꾼 글에만 표시한다', () => {
    const original = '앞에 12345678';
    const ui = openHistory([{ ...record, original }]);
    ui.edit(original);
    expect(ui.marks()).toEqual([record.applied]);
    expect(ui.records()).toEqual([{ ...record, original }]);
  });

  it('바꾼 글을 모두 지우면 현재 글의 기록만 버린다', () => {
    const other = { ...record, id: 'history-2', entryId: '00000000-0000-4000-8000-000000000003' };
    const ui = openHistory([record, other]);
    ui.edit('');
    expect(ui.marks()).toEqual([]);
    expect(ui.records()).toEqual([other]);
  });
});

describe('AI 편집 지시 직접 입력', () => {
  it('입력 칸을 눌러도 메뉴가 열려 있고 본문 선택이 사라져도 원문을 요청한다', () => {
    const { input, menu, toolbar, doc, selection, key, sendRequest, card, finish } = openCustom();
    const preventDefault = vi.fn();
    menu.fire('mousedown', { target: input, preventDefault });
    doc.fire('mousedown', { target: input });
    expect(preventDefault).not.toHaveBeenCalled();
    input.focus();
    selection.removeAllRanges();
    doc.fire('selectionchange');
    Editor.checkSelection();
    expect(toolbar.style.display).toBe('flex');
    expect(menu.hidden).toBe(false);

    input.value = ' 웃프게 ';
    key('Enter');
    expect(sendRequest).toHaveBeenCalledWith({ userId: 'test-user', entryId,
      source: 'abcdefghij', menu: '직접 입력', instruction: '웃프게' }, expect.any(Function));
    finish();
    expect(card.querySelector('.ai-card__menu span').textContent).toBe('웃프게');
    expect(input.value).toBe('');
  });

  it('다시 받기를 누르면 같은 지시를 보낸다', () => {
    const { input, key, finish, click, sendRequest } = openCustom();
    input.value = '웃프게';
    key('Enter');
    finish();
    click('retryIcon');
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(sendRequest.mock.calls[1][0]).toEqual(sendRequest.mock.calls[0][0]);
  });

  it('기존 메뉴 이름을 입력하면 지시 없이 기존 메뉴로 요청한다', () => {
    const { input, sendCustom, sendRequest } = openCustom();
    input.value = ' 웃기게 ';
    sendCustom();
    expect(sendRequest).toHaveBeenCalledWith({ userId: 'test-user', entryId, source: 'abcdefghij', menu: '웃기게' }, expect.any(Function));
  });

  it('한글 조합 중 Enter와 빈 값 Enter는 무시한다', () => {
    const { input, key, sendRequest } = openCustom();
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
    const { input, key, sendRequest, note } = openCustom(selection);
    input.value = '웃프게';
    key('Enter');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(message);
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('오프라인이거나 안내가 표시된 동안에는 요청하지 않는다', () => {
    const { input, key, note, sendRequest } = openCustom();
    input.value = '웃프게';
    navigator.onLine = false;
    key('Enter');
    navigator.onLine = true;
    note.hidden = false;
    key('Enter');
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('직접 입력을 펼쳐 포커스하고 Escape로 닫으면 입력 값을 지운다', () => {
    const { input, key, doc, menuItem, customOpen, customRow } = openCustom();
    expect(customOpen.hidden).toBe(true);
    expect(customRow.hidden).toBe(false);
    expect(doc.activeElement).toBe(input);
    expect(key('ArrowDown', menuItem)).not.toHaveBeenCalled();
    expect(key('ArrowUp')).not.toHaveBeenCalled();
    input.value = '웃프게';
    doc.fire('keydown', { key: 'Escape' });
    expect(input.value).toBe('');
    expect(customRow.hidden).toBe(true);
    expect(customOpen.hidden).toBe(false);
  });
});

describe('AI 편집 카드', () => {
  it('탭에 지시서의 좌우 여백을 쓰고 개별 너비는 고정하지 않는다', () => {
    const [, style] = markup.match(/\.ai-card__tab\s*\{([^}]+)\}/);
    expect(style).toMatch(/\bpadding:\s*0 14px\s*;/);
    expect(style).not.toMatch(/\bwidth\s*:/);
  });

  it('카드 너비에 따라 지시서의 버튼 줄을 줄바꿈하지 않는다', () => {
    const [, style] = markup.match(/\.ai-card\s*\{([^}]+)\}/);
    expect(style).not.toMatch(/\bcontainer-type\s*:/);
    expect(markup).not.toMatch(/@container[^{}]*\{\s*\.ai-card__head\b/);
  });

  it('대기 중 원문을 표시하고 안 1부터 탭으로 읽으며 원문 탭에서는 넣을 수 없다', () => {
    const { text, tabs, choosePreset, finish, clickTab, click, actions, retryIcon, doc } = openMenu();
    choosePreset();
    expect(text.textContent).toBe('abcdefghij');
    expect(actions.apply.hidden).toBe(true);
    expect(retryIcon.hidden).toBe(true);
    finish();
    expect(tabs[1].setAttribute).toHaveBeenLastCalledWith('aria-selected', 'true');
    expect(text.textContent).toBe(result);
    clickTab(3);
    expect(text.textContent).toBe('third');
    clickTab(0);
    expect(text.textContent).toBe('abcdefghij');
    expect(actions.apply.disabled).toBe(true);
    expect(actions.insert.disabled).toBe(true);
    click('apply');
    expect(doc.execCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['스크롤', ({ main }) => main.fire('scroll')],
    ['본문 변경', ({ observeChange }) => { observeChange(); vi.advanceTimersByTime(100); }],
  ])('%s 때 긴 탭의 높이와 관계없이 카드가 선택 범위를 따라간다', (_, reposition) => {
    vi.useFakeTimers();
    const ui = openMenu();
    const { card, range, text, choosePreset, finish, clickTab } = ui;
    const rect = { left: 120, top: 680, bottom: 710, width: 40, height: 30 };
    range.getBoundingClientRect.mockReturnValue(rect);
    Object.defineProperty(card, 'offsetHeight', { get: () => text.textContent === 'third' ? 580 : 160 });
    choosePreset();
    finish();
    expect(card.style.top).toBe('632px');

    clickTab(3);
    expect(card.style.top).toBe('632px');
    range.getBoundingClientRect.mockReturnValue({ ...rect, top: 620, bottom: 650 });
    reposition(ui);
    expect(card.style.top).toBe('608px');
    expect(card.style.maxHeight).toBe('calc(100dvh - 616px)');
  });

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
