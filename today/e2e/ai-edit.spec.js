import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const origin = 'https://today.test';
const mock = await readFile(new URL('../mocks/today-mac.html', import.meta.url), 'utf8');
const user = { id: '00000000-0000-4000-8000-000000000001' };
const source = '선택한 이 문장은 화면 시험에만 쓰입니다.';
const results = ['<b>첫 번째 시험 결과</b>', '두 번째 시험 결과에 글자를 조금 더 넣었습니다.', '세 번째 시험 결과'];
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

async function selectFirstBlock(page) {
  await page.locator('.doc__body > div').first().evaluate((block) => {
    const range = document.createRange();
    range.selectNodeContents(block);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

async function request(page) {
  await selectFirstBlock(page);
  await page.locator('[data-ai-open]').click();
  await page.getByRole('menuitem', { name: '간결하게' }).click();
  await expect(page.getByRole('dialog', { name: 'AI 고쳐 쓰기' })).toContainText('고쳐 쓰는 중…');
}

async function finish(page) {
  await page.evaluate((results) => window.finishAiEdit({ status: 'done', results }), results);
  await expect(page.locator('.ai-card__page')).toHaveText('1/3');
}

test('직접 입력에 포커스를 옮겨도 선택한 원문으로 요청하고 카드에 지시를 표시한다', async ({ page }) => {
  await selectFirstBlock(page);
  await page.locator('[data-ai-open]').click();
  const input = page.getByRole('textbox', { name: '편집 지시 직접 입력' });
  await input.click();
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    window.getSelection().collapse(document.body, 0);
    window.todayEditor.checkSelection();
  });
  await expect(input).toBeVisible();
  await input.fill('웃프게');
  await input.press('Enter');
  expect(await page.evaluate(() => window.aiEditParams)).toEqual({
    userId: user.id, entryId: row.id, menu: '직접 입력', source, instruction: '웃프게',
  });
  await finish(page);
  await expect(page.locator('.ai-card__menu')).toHaveText('웃프게');
});

test('본문을 건드리지 않고 세 안을 보여 주고 적용 때만 한 번 입력한다', async ({ page }) => {
  const body = page.locator('.doc__body');
  await request(page);
  expect(await page.evaluate(() => window.aiEditParams)).toEqual({
    userId: user.id, entryId: row.id, menu: '간결하게', source,
  });
  await finish(page);
  await expect(page.locator('#aiEditCard del')).toHaveText(source);
  await expect(page.locator('#aiEditCard ins')).toHaveText(results[0]);
  await expect(page.locator('#aiEditCard ins b')).toHaveCount(0);
  await expect(body).toHaveJSProperty('innerHTML', row.content);
  await page.getByRole('button', { name: '다음 안' }).click();
  await expect(page.locator('.ai-card__page')).toHaveText('2/3');
  await page.getByRole('button', { name: '적용' }).click();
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
  await page.getByRole('button', { name: '아래에 삽입' }).click();
  await expect(page.locator('.doc__body > div')).toHaveText([source, results[0], '그다음 문단입니다.']);
  await expect(page.locator('.doc__body b')).toHaveCount(0);
  // 크로미움은 '\n' + 새 글을 줄마다 나눠 넣어 input 을 두 번 낸다(자동 저장은 디바운스로 한 번).
  expect(await page.evaluate(() => window.aiEditInputs)).toBe(2);
});

test('대기 중 원문이 바뀌면 적용과 삽입을 막는다', async ({ page }) => {
  await request(page);
  await page.locator('.doc__body > div').first().evaluate((block) => { block.textContent = '바뀐 시험 문장'; });
  await finish(page);
  await expect(page.getByRole('button', { name: '적용' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '아래에 삽입' })).toBeDisabled();
  await expect(page.locator('.ai-card__status')).toHaveText('선택한 부분이 바뀌어 넣을 수 없습니다');
  await expect(page.getByRole('button', { name: '다시 시도' })).toBeEnabled();
});

test('읽기 전용과 저장 전 글에는 AI 버튼이 표시되지 않는다', async ({ page }) => {
  const button = page.locator('[data-ai-open]');
  for (const change of [{ owner_id: 'test-reader' }, { id: 'new-1' }]) {
    await page.evaluate((row) => window.todayEntries.renderDocFromRow(row), row);
    await selectFirstBlock(page);
    await expect(button).toBeVisible();
    await page.evaluate((row) => window.todayEntries.renderDocFromRow(row), { ...row, ...change });
    await selectFirstBlock(page);
    await expect(button).toHaveJSProperty('hidden', true);
  }
});

test('오프라인이면 AI 버튼이 비활성화되고 돌아오면 다시 활성화된다', async ({ page }) => {
  await selectFirstBlock(page);
  const button = page.locator('[data-ai-open]');
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  await page.context().setOffline(true);
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('title', '오프라인에서는 쓸 수 없습니다');
  await page.context().setOffline(false);
  await expect(button).toBeEnabled();
});
