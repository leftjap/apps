/**
 * 본문 자(writerRuler.js) — 브라우저 레이아웃에서 위치·방식·편집 영역 불변 확인.
 * 비인증 상태에서 page.evaluate 로 직접 호출 (autosave.spec.js 와 같은 방식).
 * mocks CSS 는 비인증 화면에 없으므로 필요한 배치만 인라인 스타일로 만든다.
 */
import { test, expect } from '@playwright/test';

const A = "민수가 인사 대신 '바나나'를 외치자 모임 사람들의 고개가 일제히 돌아갔다. 나는 민수의 어깨를 툭 치며 그만하라는 눈짓을 보내줬지만 뭐 어떠냐는 표정으로 더 크게 바나나를 외쳤다.";
const B = '짐작컨대 바나나는 바닷가에서 배운 인사말일 것이다.';

async function setup(page, { viewWidth, chars }) {
  await page.goto('/');
  await page.waitForSelector('#today-login-card', { timeout: 5_000 });
  return page.evaluate(({ viewWidth, chars, A, B }) => {
    const cnt = (t) => t.replace(/\s/g, '').length;
    const paras = []; let c = 0, i = 0;
    while (c < chars) {
      let p = i++ % 2 ? B : A;
      if (c + cnt(p) > chars) { let out = '', k = 0; for (const ch of p) { if (k >= chars - c) break; out += ch; if (!/\s/.test(ch)) k++; } p = out; }
      paras.push(p); c += cnt(p);
    }
    document.getElementById('wr-test')?.remove();
    const view = document.createElement('div');
    view.id = 'wr-test';
    view.style.cssText = `position:fixed;left:0;top:0;width:${viewWidth}px;height:800px;overflow-x:hidden;overflow-y:auto;display:flex;flex-direction:column;background:#fff;z-index:99999`;
    view.innerHTML = `<article class="doc" data-entry-id="e1" style="position:relative;max-width:700px;width:100%;margin:0 auto;padding:32px 4px 0;box-sizing:border-box">
        <h1 class="doc__h1" style="margin:0 0 10px;font-size:32px;line-height:1.25">바나나</h1>
        <div class="doc__body" contenteditable="true" style="font-size:16px;line-height:1.85">${paras.map((p) => `<div>${p}</div>`).join('<div><br></div>')}</div>
      </article>`;
    document.body.appendChild(view);
    return true;
  }, { viewWidth, chars, A, B });
}

test.describe('writer ruler — 본문 자', () => {
  test('넓은 화면: 눈금이 그 글자 줄 높이에, 편집 영역은 그대로', async ({ page }) => {
    await setup(page, { viewWidth: 1100, chars: 1240 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const before = body.innerHTML;
      const W = window.todayWriterRuler;
      const res = W.renderRuler({ article, body, view, todayChars: 1240, docChars: 1240 });
      const layer = article.firstElementChild;
      const tick = [...layer.querySelectorAll('.wr-tick')][1]; // 김연수 5매 = 990번째 글자
      const m = W.measure(article, body, [990]);
      return {
        mode: res.mode, ahead: res.ahead,
        layerIsFirst: layer.classList.contains('writer-ruler'),
        layerInBody: body.contains(layer),
        bodySame: body.innerHTML === before,
        tickTop: parseFloat(tick.style.top), want: m.ys.get(990),
        names: [...layer.querySelectorAll('.wr-name')].map((n) => n.textContent),
        nextLine: !!layer.querySelector('.wr-line.is-next'),
        pad: article.style.paddingBottom,
      };
    });
    expect(r.mode).toBe('wide');
    expect(r.layerIsFirst).toBe(true);
    expect(r.layerInBody).toBe(false);
    expect(r.bodySame).toBe(true);
    expect(Math.abs(r.tickTop - r.want)).toBeLessThan(1);
    expect(r.names.slice(0, 4)).toEqual(['김중혁3', '김연수5', '헤밍웨이6', '성석제81.8매 남음']);
    expect(r.nextLine).toBe(true);
    expect(r.ahead).toBeGreaterThan(0);
    expect(r.pad).toMatch(/px$/);
  });

  test('좁은 화면: 자 없음, 넘은 이름 없음, 지우면 원래대로', async ({ page }) => {
    await setup(page, { viewWidth: 708, chars: 1520 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const W = window.todayWriterRuler;
      const res = W.renderRuler({ article, body, view, todayChars: 1520, docChars: 1520 });
      const layer = article.querySelector('.writer-ruler');
      const out = {
        mode: res.mode,
        rail: !!layer.querySelector('.wr-rail'),
        doneNames: layer.querySelectorAll('.wr-name.is-done').length,
        nextName: layer.querySelector('.wr-name.is-next')?.textContent || '',
        bands: layer.querySelectorAll('.wr-band').length,
      };
      W.clearRuler(article);
      out.cleared = !article.querySelector('.writer-ruler') && article.style.paddingBottom === '';
      return out;
    });
    expect(r.mode).toBe('none');
    expect(r.rail).toBe(false);
    expect(r.doneNames).toBe(0);
    expect(r.nextName).toBe('성석제80.4매 남음');
    expect(r.bands).toBe(2);
    expect(r.cleared).toBe(true);
  });

  test('다음 목표가 멀면 빈 종이에 아무것도 안 그림', async ({ page }) => {
    await setup(page, { viewWidth: 1100, chars: 5160 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const res = window.todayWriterRuler.renderRuler({ article, body, view, todayChars: 5160, docChars: 5160, best: 31.2 });
      return { ahead: res.ahead, lines: article.querySelectorAll('.wr-line').length, pad: article.style.paddingBottom };
    });
    expect(r.ahead).toBe(0);
    expect(r.lines).toBe(0);
    expect(r.pad).toBe('');
  });

  test('다시 그려도 채움·방금 넘은 눈금 노드를 유지 (전환·번지는 점이 다시 시작되지 않음)', async ({ page }) => {
    await setup(page, { viewWidth: 1100, chars: 1640 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const W = window.todayWriterRuler;
      W.renderRuler({ article, body, view, todayChars: 1620, docChars: 1620, justPassed: 8 });
      const fill1 = article.querySelector('.wr-fill');
      const just1 = article.querySelector('.wr-tick.is-just');
      const h1 = fill1.style.height;
      W.renderRuler({ article, body, view, todayChars: 1640, docChars: 1640, justPassed: 8 });
      const fill2 = article.querySelector('.wr-fill');
      const just2 = article.querySelector('.wr-tick.is-just');
      return {
        sameFill: fill1 === fill2, sameJust: !!just1 && just1 === just2, h1, h2: fill2.style.height,
        fills: article.querySelectorAll('.wr-fill').length, justs: article.querySelectorAll('.wr-tick.is-just').length,
      };
    });
    expect(r.sameFill).toBe(true);
    expect(r.sameJust).toBe(true);
    expect(r.fills).toBe(1);
    expect(r.justs).toBe(1);
  });

  test('다음 목표까지 한 글자 남아도 점선은 마지막 줄 아래, 빈 글은 채움 0', async ({ page }) => {
    await setup(page, { viewWidth: 1100, chars: 589 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const W = window.todayWriterRuler;
      W.renderRuler({ article, body, view, todayChars: 589, docChars: 589 });
      const m = W.measure(article, body, []);
      const line = parseFloat(article.querySelector('.wr-line.is-next').style.top);
      body.innerHTML = '';
      W.renderRuler({ article, body, view, todayChars: 0, docChars: 0 });
      return { line, lastBottom: m.last + m.lh / 2, emptyFill: parseFloat(article.querySelector('.wr-fill').style.height) };
    });
    expect(r.line).toBeGreaterThanOrEqual(r.lastBottom);
    expect(r.emptyFill).toBe(0);
  });

  test('AI 가 늘린 글자는 글 앞에서부터 건너뛰고 센다', async ({ page }) => {
    await setup(page, { viewWidth: 1100, chars: 1240 });
    const r = await page.evaluate(() => {
      const view = document.getElementById('wr-test');
      const article = view.querySelector('article');
      const body = article.querySelector('.doc__body');
      const W = window.todayWriterRuler;
      // 화면 1240자 중 AI 100자 → 세는 글자 1140자(5.7매)
      W.renderRuler({ article, body, view, todayChars: 1140, docChars: 1140, skipChars: 100 });
      const ticks = [...article.querySelectorAll('.wr-tick')];
      const m = W.measure(article, body, [1090]);
      return {
        names: [...article.querySelectorAll('.wr-name')].map((n) => n.textContent),
        tick5: parseFloat(ticks[1].style.top), want5: m.ys.get(1090),
      };
    });
    // 한 줄과 같은 넘음: 5.7매 → 김연수까지 넘음, 다음은 헤밍웨이 0.3매
    expect(r.names.slice(0, 3)).toEqual(['김중혁3', '김연수5', '헤밍웨이60.3매 남음']);
    expect(Math.abs(r.tick5 - r.want5)).toBeLessThan(1);
  });
});

