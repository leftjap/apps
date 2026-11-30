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
    document.body.replaceChildren(parsed.querySelector('#floatingToolbar'), parsed.querySelector('#aiEditCard'), main);
    document.body.dataset.authState = 'in';
    window.todayEntries.mountEntriesView(user);
    window.todayEntries.renderDocFromRow(row);
    window.todayEditor.mountEditorTools();
    window.aiEditAdded = [];
    window.todayQueries.addEntryAiChars = async (...args) => { window.aiEditAdded.push(args); };
    window.aiEditInputs = 0;
    window.aiEditCancels = 0;
    main.addEventListener('input', () => { window.aiEditInputs++; });
    window.todayAiEdit.mountAiEdit(user, (params, onUpdate) => {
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
    expect(await buttonRects()).toEqual(initialRects);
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
