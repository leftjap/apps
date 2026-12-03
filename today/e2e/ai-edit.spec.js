import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const origin = 'https://today.test';
const mock = await readFile(new URL('../mocks/today-mac.html', import.meta.url), 'utf8');
const user = { id: '00000000-0000-4000-8000-000000000001' };
const source = '선택한 이 문장은 화면 시험에만 쓰입니다.';
const results = ['<b>첫 번째 시험 결과</b>', '두 번째 시험 결과에 글자를 조금 더 넣었습니다.', '세 번째 시험 결과입니다. '.repeat(100).trim()];
const row = {
  id: '00000000-0000-4000-8000-000000000002', owner_id: user.id, title: '화면 시험',
  kind: 'fiction',
  content: `<div>${source}</div><div>그다음 문단입니다.</div>`,
};

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => {
    const { origin: requestOrigin, pathname } = new URL(route.request().url());
    if (requestOrigin !== origin) return route.abort();
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (file !== 'index.html' && !/^assets\/[\w.-]+\.js$/.test(file)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL(`../dist/${file}`, import.meta.url)) });
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.todayEntries && window.todayEditor);
  await page.evaluate(({ mock, user, row }) => {
    const parsed = new DOMParser().parseFromString(mock, 'text/html');
    document.head.append(parsed.querySelector('style'));
    const main = document.createElement('main');
    main.id = 'mainView';
    document.body.replaceChildren(parsed.querySelector('#floatingToolbar'), parsed.querySelector('#aiEditCard'),
      parsed.querySelector('#aiAppliedPill'), main);
    document.body.dataset.authState = 'in';
    window.todayEntries.mountEntriesView(user);
    window.todayEntries.renderDocFromRow(row);
    window.todayEditor.mountEditorTools();
    window.aiEditAdded = [];
    window.todayQueries.addEntryAiChars = async (...args) => { window.aiEditAdded.push(args); };
    window.aiEditRemoved = [];
    window.todayQueries.removeEntryAiChars = async (...args) => { window.aiEditRemoved.push(args); };
    window.aiEditInputs = 0;
    window.aiEditCancels = 0;
    window.aiEditRequests = 0;
    main.addEventListener('input', () => { window.aiEditInputs++; });
    window.todayAiEdit.mountAiEdit(user, (params, onUpdate) => {
      window.aiEditRequests++;
      window.aiEditParams = params;
      window.finishAiEdit = onUpdate;
      return { cancel: () => { window.aiEditCancels++; } };
    });
  }, { mock, user, row });
});

async function selectFirstBlock(page, length) {
  return page.locator('.doc__body > div').first().evaluate((block, length) => {
    const range = document.createRange();
    range.selectNodeContents(block);
    if (length) range.setEnd(block.firstChild, length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return range.getBoundingClientRect().toJSON();
  }, length);
}

async function request(page) {
  const selection = await selectFirstBlock(page);
  const chips = page.locator('[data-ai-menu]');
  await expect(chips).toHaveText(['웃기게', '유려하게', '간결하게', '디테일하게', '긴장감 있게', '묘사 생생하게', '설명이 아닌 장면으로']);
  await chips.first().click();
  const card = page.getByRole('dialog', { name: 'AI 고쳐 쓰기' });
  await expect(card.getByRole('status')).toHaveText('고쳐 쓰는 중…');
  await expect(card.locator('.ai-card__text')).toHaveText(source);
  await expect(card.getByRole('tablist')).toBeHidden();
  await expect(card.getByRole('button')).toHaveText('취소');
  return selection;
}

async function finish(page) {
  await page.evaluate((results) => window.finishAiEdit({ status: 'done', results }), results);
  await expect(page.getByRole('tab', { name: '안 1' })).toHaveAttribute('aria-selected', 'true');
}

test('직접 입력에 포커스를 옮겨도 선택한 원문으로 요청하고 카드에 지시를 표시한다', async ({ page }) => {
  await selectFirstBlock(page);
  await page.getByRole('button', { name: '직접 입력' }).click();
  const input = page.getByRole('textbox', { name: '편집 지시 직접 입력' });
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    window.getSelection().collapse(document.body, 0);
    window.todayEditor.checkSelection();
  });
  await expect(input).toBeVisible();
  await input.pressSequentially('웃프게');
  await expect(input).toHaveValue('웃프게');
  await expect(input).toBeVisible();
  await input.press('Enter');
  expect(await page.evaluate(() => window.aiEditParams)).toEqual({
    userId: user.id, entryId: row.id, menu: '직접 입력', source, instruction: '웃프게',
  });
  await finish(page);
  await expect(page.locator('.ai-card__menu')).toHaveText('웃프게');
});

test('한글 조합 중 Enter는 제출하지 않고 조합을 끝낸 뒤 한 번만 제출한다', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium CDP로 실제 조합 이벤트를 생성한다');
  await selectFirstBlock(page);
  await page.getByRole('button', { name: '직접 입력' }).click();
  const input = page.getByRole('textbox', { name: '편집 지시 직접 입력' });
  await expect(input).toBeFocused();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '웃프게', selectionStart: 3, selectionEnd: 3 });
  await expect(input).toHaveValue('웃프게');
  await input.evaluate((element) => {
    element.addEventListener('keydown', (event) => { window.aiEditEnteredWhileComposing = event.isComposing; }, { once: true });
  });

  await input.press('Enter');
  expect(await page.evaluate(() => window.aiEditEnteredWhileComposing)).toBe(true);
  expect(await page.evaluate(() => window.aiEditRequests)).toBe(0);
  await cdp.send('Input.insertText', { text: '웃프게' });
  await input.press('Enter');
  expect(await page.evaluate(() => [window.aiEditRequests, window.aiEditParams.instruction])).toEqual([1, '웃프게']);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.locator('.doc__body')).toHaveJSProperty('innerHTML', row.content);
});

test('취소로 결과 카드를 숨길 때 포커스가 카드 안에 남지 않는다', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium 접근성 경고를 확인한다');
  const cdp = await page.context().newCDPSession(page);
  const warnings = [];
  await cdp.send('Log.enable');
  await cdp.send('Accessibility.enable');
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (entry.text.startsWith('Blocked aria-hidden')) warnings.push(entry.text);
  });
  await request(page);
  await finish(page);
  const cancel = page.getByRole('button', { name: '취소' });
  const card = page.locator('#aiEditCard');
  await cancel.evaluate((button) => {
    button.addEventListener('blur', () => {
      window.aiEditBlurredBeforeHide = button.closest('#aiEditCard').getAttribute('aria-hidden') === 'false';
    }, { once: true });
  });
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await cdp.send('Accessibility.getFullAXTree');
  await cancel.click();
  await cdp.send('Accessibility.getFullAXTree');
  await expect(card).toBeHidden();
  expect(await card.evaluate((element) => [
    window.aiEditBlurredBeforeHide, element.contains(document.activeElement),
  ])).toEqual([true, false]);
  expect(warnings).toEqual([]);
  await expect(page.locator('.doc__body')).toHaveJSProperty('innerHTML', row.content);
});

test('Escape로 카드를 닫을 때 본문 포커스와 선택을 보존한다', async ({ page }) => {
  await request(page);
  await finish(page);
  const body = page.locator('.doc__body');
  await body.focus();
  await selectFirstBlock(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#aiEditCard')).toBeHidden();
  await expect(body).toBeFocused();
  expect(await page.evaluate(() => window.getSelection().toString())).toBe(source);
});

test('본문을 건드리지 않고 세 안을 보여 주고 바꾸기 때만 한 번 입력한다', async ({ page }) => {
  const body = page.locator('.doc__body');
  const selection = await request(page);
  expect(await page.evaluate(() => window.aiEditParams)).toEqual({
    userId: user.id, entryId: row.id, menu: '웃기게', source,
  });
  await finish(page);
  const text = page.locator('.ai-card__text');
  const replace = page.getByRole('button', { name: '바꾸기' });
  const insert = page.getByRole('button', { name: '아래에 넣기' });
  const buttonRects = () => page.locator('.ai-card__head [data-ai-act]:visible')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
  const initialRects = await buttonRects();
  expect(initialRects).toHaveLength(4);
  const cardRect = await page.locator('#aiEditCard').boundingBox();
  const columnRect = await body.boundingBox();
  expect(cardRect.x).toBeCloseTo(columnRect.x - 16, 0);
  expect(cardRect.width).toBeCloseTo(columnRect.width + 32, 0);
  expect(cardRect.y).toBeCloseTo(selection.top - 12, 0);
  for (const property of ['font-size', 'line-height', 'word-break']) {
    await expect(text).toHaveCSS(property, await body.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), property));
  }
  await expect(text).toHaveText(results[0]);
  await expect(text.locator('b')).toHaveCount(0);
  for (const [name, value] of [['원문', source], ['안 3', results[2]], ['안 1', results[0]], ['안 2', results[1]]]) {
    const tab = page.getByRole('tab', { name });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(text).toHaveText(value);
    // 선택한 탭만 굵어져 생기는 1px 미만의 차이는 눈에 보이지 않으므로 반올림해 비교한다.
    const round = (rects) => rects.map(({ x, y, width, height }) => [x, y, width, height].map(Math.round));
    expect(round(await buttonRects())).toEqual(round(initialRects));
    if (name === '원문') {
      await expect(text).toHaveClass(/is-source/);
      await expect(replace).toBeDisabled();
      await expect(insert).toBeDisabled();
    } else {
      await expect(replace).toBeEnabled();
      await expect(insert).toBeEnabled();
    }
    if (name === '안 3') {
      expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    }
  }
  await expect(body).toHaveJSProperty('innerHTML', row.content);
  expect(await page.evaluate(() => window.aiEditInputs)).toBe(0);
  await replace.click();
  await expect(body).toHaveText(`${results[1]}그다음 문단입니다.`);
  await expect(page.locator('#aiEditCard')).toBeHidden();
  expect(await page.evaluate(() => window.aiEditInputs)).toBe(1);
  expect(await page.evaluate(() => window.aiEditAdded)).toEqual([[
    row.id, results[1].replace(/\s/g, '').length - source.replace(/\s/g, '').length,
    { content: `<div>${results[1]}</div><div>그다음 문단입니다.</div>` },
  ]]);
  expect(await page.evaluate(() => window.aiEditCancels)).toBe(1);
});

test('고쳐 쓰는 동안 진행 막대·도는 표시·원문 위를 지나는 빛이 움직이고 결과가 오면 멈춘다', async ({ page }) => {
  await request(page);
  const card = page.locator('#aiEditCard');
  await expect(card).toHaveClass(/is-waiting/);
  await expect(card.locator('.ai-card__progress')).toBeVisible();
  const running = await card.evaluate((el) => [
    getComputedStyle(el.querySelector('.ai-card__progress'), '::before').animationName,
    getComputedStyle(el.querySelector('.ai-card__status'), '::before').animationName,
    getComputedStyle(el.querySelector('.ai-card__text')).animationName,
    getComputedStyle(el.querySelector('.ai-card__menu svg')).animationName,
  ]);
  expect(running).toEqual(['aiEditProgress', 'aiEditSpin', 'aiEditSweep', 'aiEditSparkle']);

  await finish(page);
  await expect(card).not.toHaveClass(/is-waiting/);
  await expect(card.locator('.ai-card__progress')).toBeHidden();
  expect(await card.locator('.ai-card__text').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
});

test('선택한 블록을 보존하고 바로 다음 블록에 넣는다', async ({ page }) => {
  await request(page);
  await finish(page);
  await page.getByRole('button', { name: '아래에 넣기' }).click();
  await expect(page.locator('.doc__body > div')).toHaveText([source, results[0], '그다음 문단입니다.']);
  await expect(page.locator('.doc__body b')).toHaveCount(0);
  // 크로미움은 '\n' + 새 글을 줄마다 나눠 넣어 input 을 두 번 낸다(자동 저장은 디바운스로 한 번).
  expect(await page.evaluate(() => window.aiEditInputs)).toBe(2);
  expect(await page.evaluate(() => window.aiEditAdded)).toEqual([[
    row.id, results[0].replace(/\s/g, '').length,
    { content: await page.locator('.doc__body').evaluate((body) => body.innerHTML) },
  ]]);
});

test('대기 중 원문이 바뀌면 적용과 삽입을 막는다', async ({ page }) => {
  await request(page);
  await page.locator('.doc__body > div').first().evaluate((block) => { block.textContent = '바뀐 시험 문장'; });
  await finish(page);
  await expect(page.getByRole('button', { name: '바꾸기' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '아래에 넣기' })).toBeDisabled();
  await expect(page.locator('.ai-card__status')).toHaveText('선택한 부분이 바뀌어 넣을 수 없습니다');
  await expect(page.getByRole('button', { name: '다시 받기' })).toBeEnabled();
});

test('팬케이크에서 네비 글로 바꾸면 AI 메뉴 없이 기본 서식은 쓸 수 있다', async ({ page }) => {
  await request(page);
  const menu = page.locator('#aiEditMenu');
  const card = page.getByRole('dialog', { name: 'AI 고쳐 쓰기' });
  for (const kind of ['navi', 'soyoun_navi', 'memo', 'blog']) {
    await page.evaluate((entry) => window.todayEntries.renderDocFromRow(entry), { ...row, kind });
    await selectFirstBlock(page);
    await expect(menu).toHaveJSProperty('hidden', true);
    await expect(card).toBeHidden();
    await expect(page.locator('#floatingToolbar [data-cmd="bold"]')).toBeVisible();
  }
  expect(await page.evaluate(() => window.aiEditCancels)).toBe(1);
  await page.evaluate((entry) => window.todayEntries.renderDocFromRow(entry), row);
  await selectFirstBlock(page);
  await expect(menu).toBeVisible();
});

test('읽기 전용과 저장 전 글에는 AI 영역이 표시되지 않는다', async ({ page }) => {
  const menu = page.locator('#aiEditMenu');
  for (const change of [{ owner_id: 'test-reader' }, { id: 'new-1' }]) {
    await page.evaluate((row) => window.todayEntries.renderDocFromRow(row), row);
    await selectFirstBlock(page);
    await expect(menu).toBeVisible();
    await page.evaluate((row) => window.todayEntries.renderDocFromRow(row), { ...row, ...change });
    await selectFirstBlock(page);
    await expect(menu).toHaveJSProperty('hidden', true);
  }
});

test('관리 화면으로 넘어가면 아직 열린 팬케이크 요청을 취소한다', async ({ page }) => {
  await request(page);
  await page.evaluate(() => document.body.classList.add('is-admin'));
  await expect(page.getByRole('dialog', { name: 'AI 고쳐 쓰기' })).toBeHidden();
  expect(await page.evaluate(() => window.aiEditCancels)).toBe(1);
});

test('선택 아래에 메뉴가 뜨고 화면 아래 줄에서는 위에 뜬다', async ({ page }) => {
  const menu = page.locator('#floatingToolbar');
  const first = await selectFirstBlock(page);
  await expect(menu).toBeVisible();
  await expect.poll(async () => (await menu.boundingBox()).y).toBeCloseTo(first.bottom + 8, 0);
  expect((await menu.boundingBox()).x).toBeCloseTo(first.left, 0);

  await page.locator('.doc__body > div').first().evaluate((block) => {
    const top = block.getBoundingClientRect().top;
    block.style.transform = `translateY(${innerHeight - top - block.offsetHeight - 4}px)`;
  });
  const last = await selectFirstBlock(page, 10);
  await expect.poll(async () => {
    const rect = await menu.boundingBox();
    return rect.y + rect.height;
  }).toBeCloseTo(last.top - 8, 0);
});

test('5자를 선택하면 길이 안내를 보여 주고 요청하지 않는다', async ({ page }) => {
  await selectFirstBlock(page, 5);
  await page.getByRole('button', { name: '웃기게' }).click();
  await expect(page.locator('.sel-menu__note')).toHaveText('10자 이상 선택하세요');
  await expect(page.locator('.sel-menu__note')).toBeVisible();
  expect(await page.evaluate(() => window.aiEditParams)).toBeUndefined();
});

test('오프라인에서 AI 칩은 흐려지고 서식은 계속 동작한다', async ({ page }) => {
  await selectFirstBlock(page);
  const menu = page.locator('#aiEditMenu');
  const chip = page.getByRole('button', { name: '웃기게' });
  await expect(chip).toBeEnabled();
  await page.context().setOffline(true);
  await expect(menu).toHaveClass(/is-off/);
  await expect(menu.locator('.sel-menu__chips')).toHaveCSS('opacity', '0.4');
  await expect(menu.getByRole('status')).toHaveText('오프라인에서는 쓸 수 없습니다');
  await expect(chip).toBeDisabled();
  const bold = page.getByRole('button', { name: '굵게', exact: true });
  await bold.click();
  await expect(page.locator('.doc__body b')).toHaveText(source);
  await expect(bold).toHaveClass(/is-active/);
  await page.context().setOffline(false);
  await expect(chip).toBeEnabled();
  await expect(menu.locator('.sel-menu__note')).toBeHidden();
});

test('서식 버튼 5개의 명령과 활성 표시가 동작한다', async ({ page }) => {
  const format = page.locator('.sel-menu__format');
  for (const [name, selector] of [
    ['굵게', 'b'], ['기울임', 'i'], ['형광펜', '[style*="background-color"]'],
    ['취소선', 'strike'], ['밑줄', 'u'],
  ]) {
    await page.evaluate((row) => window.todayEntries.renderDocFromRow(row), row);
    await selectFirstBlock(page);
    const button = format.getByRole('button', { name, exact: true });
    await button.click();
    await expect(page.locator(`.doc__body ${selector}`)).toHaveText(source);
    await expect(button).toHaveClass(/is-active/);
    await button.click();
    await expect(button).not.toHaveClass(/is-active/);
  }
});

test.describe('터치 기기 크기', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('선택 메뉴에는 내용 너비의 서식 줄만 표시된다', async ({ page }) => {
    await selectFirstBlock(page);
    const menu = page.locator('#floatingToolbar');
    const format = menu.locator('.sel-menu__format');
    await expect(format).toBeVisible();
    await expect(format.getByRole('button')).toHaveCount(5);
    await expect(menu.locator('#aiEditMenu')).toBeHidden();
    expect((await menu.boundingBox()).width - (await format.boundingBox()).width).toBe(2);
  });
});

test.describe('바꾼 뒤 원문 보기와 되돌리기', () => {
  const compact = (value) => value.replace(/\s/g, '').length;
  const added = compact(results[1]) - compact(source);

  async function replaceWith(page, index = 2) {
    await request(page);
    await finish(page);
    await page.getByRole('tab', { name: `안 ${index}` }).click();
    await page.getByRole('button', { name: '바꾸기' }).click();
    await expect(page.locator('#aiEditCard')).toBeHidden();
  }

  const marked = (page) => page.evaluate(() => {
    const highlight = CSS.highlights.get('ai-edit-applied');
    return highlight ? [...highlight].map((range) => range.toString()) : [];
  });

  async function hoverFirstBlock(page) {
    const rect = await page.locator('.doc__body > div').first().boundingBox();
    await page.mouse.move(rect.x + 20, rect.y + 8);
    await page.mouse.move(rect.x + 30, rect.y + 10);
  }

  async function openOriginal(page) {
    await hoverFirstBlock(page);
    const pill = page.getByRole('button', { name: '원문 보기' });
    await expect(pill).toBeVisible();
    await pill.click();
    await expect(page.getByRole('tab', { name: '원문', exact: true })).toHaveAttribute('aria-selected', 'true');
  }

  test('네비 글로 넘어가는 즉시 원문 보기와 AI 표시가 사라진다', async ({ page }) => {
    await replaceWith(page);
    await expect.poll(() => marked(page)).toEqual([results[1]]);
    await hoverFirstBlock(page);
    await expect(page.getByRole('button', { name: '원문 보기' })).toBeVisible();
    const hidden = await page.evaluate(async (entry) => {
      window.todayEntries.renderDocFromRow(entry);
      await Promise.resolve();
      return document.getElementById('aiAppliedPill').hidden && !CSS.highlights.has('ai-edit-applied');
    }, { ...row, kind: 'navi' });
    expect(hidden).toBe(true);
  });

  test('바꾼 글에 표시가 남고, 원문을 보고 되돌리면 원문과 AI 글자 수가 돌아온다', async ({ page }) => {
    const body = page.locator('.doc__body');
    await replaceWith(page);
    await expect.poll(() => marked(page)).toEqual([results[1]]);

    const pill = page.getByRole('button', { name: '원문 보기' });
    await expect(pill).toBeHidden();
    await hoverFirstBlock(page);
    await expect(pill).toBeVisible();
    const pillRect = await pill.boundingBox();
    const columnRect = await body.boundingBox();
    expect(pillRect.x).toBeGreaterThan(columnRect.x + columnRect.width);
    // 칼럼 오른쪽 빈자리를 지나 버튼으로 가도 사라지지 않는다.
    await page.mouse.move(pillRect.x - 4, pillRect.y + pillRect.height / 2);
    await page.mouse.move(pillRect.x + 8, pillRect.y + pillRect.height / 2);
    await pill.click();

    const card = page.getByRole('dialog', { name: 'AI 고쳐 쓰기' });
    const text = card.locator('.ai-card__text');
    await expect(card.locator('.ai-card__menu')).toHaveText('웃기게');
    await expect(text).toHaveText(source);
    await expect(text).toHaveClass(/is-source/);
    await expect(card.getByRole('tab')).toHaveText(['원문', '바꾼 글']);
    await expect(card.locator('.ai-card__head [data-ai-act]:visible')).toHaveText(['닫기', '표시 지우기', '원문으로 되돌리기']);
    await card.getByRole('tab', { name: '바꾼 글' }).click();
    await expect(text).toHaveText(results[1]);
    await expect(text).not.toHaveClass(/is-source/);
    await expect(body).toHaveText(`${results[1]}그다음 문단입니다.`);

    await card.getByRole('button', { name: '원문으로 되돌리기' }).click();
    await expect(page.locator('#aiEditCard')).toBeHidden();
    await expect(body).toHaveText(`${source}그다음 문단입니다.`);
    expect(await page.evaluate(() => window.aiEditRemoved)).toEqual([[
      row.id, added, { content: await body.evaluate((el) => el.innerHTML) },
    ]]);
    await expect.poll(() => marked(page)).toEqual([]);
    expect(await page.evaluate((key) => localStorage.getItem(key), `today.aiEditHistory.${user.id}`)).toBeNull();
  });

  test('닫기는 그대로 두고, 표시 지우기는 바꾼 글을 남긴 채 표시만 없앤다', async ({ page }) => {
    const body = page.locator('.doc__body');
    await replaceWith(page);
    await openOriginal(page);
    await page.getByRole('button', { name: '닫기' }).click();
    await expect(page.locator('#aiEditCard')).toBeHidden();
    await expect.poll(() => marked(page)).toEqual([results[1]]);

    await openOriginal(page);
    await page.getByRole('button', { name: '표시 지우기' }).click();
    await expect(page.locator('#aiEditCard')).toBeHidden();
    await expect(body).toHaveText(`${results[1]}그다음 문단입니다.`);
    await expect.poll(() => marked(page)).toEqual([]);
    await hoverFirstBlock(page);
    await expect(page.getByRole('button', { name: '원문 보기' })).toBeHidden();
    expect(await page.evaluate(() => window.aiEditRemoved)).toEqual([]);
  });

  test('바꾼 글을 손으로 고쳐도 따라가고, 되돌리면 고친 부분까지 원문으로 돌아간다', async ({ page }) => {
    const body = page.locator('.doc__body');
    await replaceWith(page);
    await page.locator('.doc__body > div').first().evaluate((block) => {
      const node = block.firstChild;
      const range = document.createRange();
      range.setStart(node, 3);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.type('고친');
    const edited = await page.locator('.doc__body > div').first().textContent();
    expect(edited).not.toBe(results[1]);
    await expect.poll(() => marked(page)).toEqual([edited]);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))[0].applied,
      `today.aiEditHistory.${user.id}`)).toBe(edited);

    await openOriginal(page);
    await page.getByRole('tab', { name: '바꾼 글' }).click();
    await expect(page.locator('.ai-card__text')).toHaveText(edited);
    await page.getByRole('button', { name: '원문으로 되돌리기' }).click();
    await expect(body).toHaveText(`${source}그다음 문단입니다.`);
  });

  test('글을 다시 열어도 표시가 남고, 같은 곳을 두 번 고쳐도 처음 원문으로 되돌린다', async ({ page }) => {
    const body = page.locator('.doc__body');
    await replaceWith(page);
    await page.evaluate(({ row, content }) => window.todayEntries.renderDocFromRow({ ...row, content }),
      { row, content: await body.evaluate((el) => el.innerHTML) });
    await expect.poll(() => marked(page)).toEqual([results[1]]);

    await selectFirstBlock(page);
    await page.getByRole('button', { name: '간결하게' }).click();
    expect(await page.evaluate(() => window.aiEditParams.source)).toBe(results[1]);
    await finish(page);
    await page.getByRole('button', { name: '바꾸기' }).click();
    await expect(body).toHaveText(`${results[0]}그다음 문단입니다.`);
    await expect.poll(() => marked(page)).toEqual([results[0]]);
    const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), `today.aiEditHistory.${user.id}`);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ menu: '간결하게', original: source, applied: results[0], addedChars: added });

    await openOriginal(page);
    await expect(page.locator('.ai-card__text')).toHaveText(source);
    await page.getByRole('button', { name: '원문으로 되돌리기' }).click();
    await expect(body).toHaveText(`${source}그다음 문단입니다.`);
    expect((await page.evaluate(() => window.aiEditRemoved))[0][1]).toBe(added);
  });

  const historyKey = `today.aiEditHistory.${user.id}`;
  const history = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), historyKey);

  test('본문을 다시 그렸을 때 바꾼 글이 두 곳이면 표시와 되돌리기가 꺼진다', async ({ page }) => {
    await replaceWith(page);
    await openOriginal(page);
    const content = `<div>${results[1]}</div><div>${results[1]}</div><div>그다음 문단입니다.</div>`;
    await page.evaluate((next) => {
      window.todayEntries.clearArticleDirty(document.querySelector('article.doc'));
      window.todayEntries.renderDocFromRow(next);
    }, { ...row, content });
    const body = page.locator('.doc__body');
    await expect(body).toHaveJSProperty('innerHTML', content);
    const revert = page.getByRole('button', { name: '원문으로 되돌리기' });
    await expect(revert).toBeDisabled();
    await expect(page.locator('#aiEditCard').getByRole('status')).toHaveText('바꾼 글을 본문에서 찾지 못했습니다');
    await expect.poll(() => marked(page)).toEqual([]);
    await revert.evaluate((button) => button.click());
    await expect(body).toHaveJSProperty('innerHTML', content);
    expect(await history(page)).toHaveLength(1);
  });

  test('바꾼 글을 여러 번 지워 처음 길이의 절반 아래로 줄면 기록을 버린다', async ({ page }) => {
    await replaceWith(page);
    const block = page.locator('.doc__body > div').first();
    await block.evaluate((el) => el.firstChild.deleteData(0, '두 번째 시험 결과에 '.length));
    await expect.poll(() => marked(page)).toEqual(['글자를 조금 더 넣었습니다.']);
    await expect.poll(async () => (await history(page))[0]?.applied).toBe('글자를 조금 더 넣었습니다.');
    await block.evaluate((el) => el.firstChild.deleteData(0, '글자를 조금 '.length));
    await expect.poll(() => marked(page)).toEqual([]);
    expect(await history(page)).toEqual([]);
    await expect(block).toHaveText('더 넣었습니다.');
  });

  test('바꾼 글 앞에 같은 텍스트 노드로 입력한 글은 되돌린 뒤 남는다', async ({ page }) => {
    await replaceWith(page);
    await expect.poll(() => marked(page)).toEqual([results[1]]);
    await page.evaluate(() => {
      const [applied] = CSS.highlights.get('ai-edit-applied');
      window.getSelection().collapse(applied.startContainer, applied.startOffset);
    });
    await page.keyboard.type('앞에 쓴 글 ');
    await expect(page.locator('.doc__body > div').first()).toHaveText(`앞에 쓴 글 ${results[1]}`);
    await expect.poll(() => marked(page)).toEqual([results[1]]);
    expect((await history(page))[0].applied).toBe(results[1]);

    await openOriginal(page);
    await page.getByRole('button', { name: '원문으로 되돌리기' }).click();
    await expect(page.locator('.doc__body')).toHaveText(`앞에 쓴 글 ${source}그다음 문단입니다.`);
  });

  test('바꾼 글을 모두 지우면 현재 글의 기록만 버린다', async ({ page }) => {
    await replaceWith(page);
    const [record] = await history(page);
    const other = { ...record, id: 'other-history', entryId: '00000000-0000-4000-8000-000000000003' };
    await page.evaluate(({ key, user, records }) => {
      localStorage.setItem(key, JSON.stringify(records));
      window.todayAiEdit.mountAiEdit(user);
    }, { key: historyKey, user, records: [record, other] });
    await expect.poll(() => marked(page)).toEqual([results[1]]);
    await page.evaluate(() => {
      const [applied] = CSS.highlights.get('ai-edit-applied');
      applied.cloneRange().deleteContents();
    });
    await expect.poll(() => history(page)).toEqual([other]);
    await expect.poll(() => marked(page)).toEqual([]);
  });
});
