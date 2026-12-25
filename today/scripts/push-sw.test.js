import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';

async function click(data, windows = []) {
  const handlers = {}, opened = [], navigated = [], focused = [], posted = [];
  const self = {
    registration: { scope: 'https://example.test/apps/today/' }, navigator: {},
    clients: {
      matchAll: async () => windows.map((url) => ({
        url,
        focus: async () => focused.push(url),
        navigate: async (next) => navigated.push(next),
        postMessage: (msg) => posted.push({ url, msg }),
      })),
      openWindow: async (url) => opened.push(url),
    },
    addEventListener: (type, handler) => { handlers[type] = handler; },
  };
  runInNewContext(readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8'), { self, URL });
  let task;
  handlers.notificationclick({ notification: { data, close() {} }, waitUntil: (promise) => { task = promise; } });
  await task;
  return { opened, navigated, focused, posted };
}

describe('notificationclick navigation', () => {
  it('opens the expense tab when a health alert is tapped', async () => {
    expect((await click({ section: 'expense' })).opened).toEqual(['https://example.test/apps/today/#/expense']);
  });
  it('navigates an existing app window and ignores other pages under the origin', async () => {
    const result = await click({ section: 'expense' }, ['https://example.test/apps/study/', 'https://example.test/apps/today/#/navi']);
    expect(result.navigated).toEqual(['https://example.test/apps/today/#/expense']);
    expect(result.focused).toEqual(['https://example.test/apps/today/#/navi']);
  });
  it('routes comment/post pushes to the target entry in an open window or via openWindow query params', async () => {
    const existing = await click({ entryId: 'e-1', commentId: 'c-2' }, ['https://example.test/apps/today/#/navi/17']);
    expect(existing.focused).toEqual(['https://example.test/apps/today/#/navi/17']);
    expect(existing.navigated).toEqual([]);
    expect(existing.posted).toEqual([{
      url: 'https://example.test/apps/today/#/navi/17',
      msg: { type: 'today-open-entry', entryId: 'e-1', commentId: 'c-2' },
    }]);
    expect((await click({ entryId: 'e-1', commentId: 'c-2' })).opened).toEqual([
      'https://example.test/apps/today/?openEntry=e-1&openComment=c-2',
    ]);
    expect((await click({ entryId: 'e-1' })).opened).toEqual([
      'https://example.test/apps/today/?openEntry=e-1',
    ]);
  });
});
