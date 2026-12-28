import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('build.mjs 실행 및 단일 파일 번들 무결성 검증', () => {
  execFileSync(process.execPath, [path.join(root, 'build.mjs')], { cwd: root });

  const distHtml = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  const localHtml = readFileSync(path.join(root, 'local.html'), 'utf8');

  assert.equal(distHtml, localHtml);
  assert.ok(Buffer.byteLength(distHtml, 'utf8') < 500 * 1024, '500KB 미리보기 상한 초과');
  assert.ok(!distHtml.includes('/*STYLE*/'));
  assert.ok(!distHtml.includes('/*SCRIPT*/'));
  assert.ok(!/onclick\s*=/i.test(distHtml), '인라인 onclick 핸들러 금지');
  assert.ok(distHtml.includes('<html lang="ko">'));
  assert.ok(distHtml.includes('closedby="any"'));
  assert.ok(distHtml.includes('role="tablist"'));
  assert.ok(distHtml.includes('role="group"'));
  assert.ok(distHtml.includes('hidden="until-found"'));
  assert.ok(distHtml.includes('beforematch'));
  assert.ok(distHtml.includes(':user-invalid'));
  assert.ok(distHtml.includes('isComposing'));
  assert.ok(distHtml.includes('color-scheme: light dark'));
  assert.ok(distHtml.includes('forced-colors: active'));
  assert.ok(distHtml.includes('prefers-reduced-motion: reduce'));
  assert.ok(distHtml.includes('overscroll-behavior: contain'));
  assert.ok(distHtml.includes('aria-live="polite"'));
  assert.ok(distHtml.includes('autocorrect="off"'));
  assert.ok(distHtml.includes('autocomplete="nickname"'));
  assert.ok(distHtml.includes('lucky:profile'));
  assert.ok(distHtml.includes('visibilitychange'));
  assert.ok(distHtml.includes('lucky:intake-draft'));
  assert.ok(distHtml.includes('popstate'));
});

test('생년월일·시각 입력: 날짜 선택기를 쓰지 않고, 숫자 키패드가 뜨는 한 칸으로 받음', () => {
  const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  assert.doesNotMatch(html, /type\s*[=:]\s*["'](?:date|time|datetime-local|month|number|tel)["']/);
  const inputs = [...html.matchAll(/<input id="([^"]+)" class="digits"[^>]*>/g)];
  assert.deepEqual(inputs.map((m) => m[1]).sort(), ['compat-a-birth', 'compat-b-birth', 'edit-birth', 'edit-time', 'intake-birth', 'intake-time']);
  for (const [tag, id] of inputs) {
    assert.ok(tag.includes('type="text"') && tag.includes('inputmode="numeric"') && tag.includes('enterkeyhint='), id);
    assert.ok(html.indexOf(`id="${id}-hint"`) < html.indexOf(tag), `${id}: 힌트는 입력칸 위에 있다`);
  }
  const css = readFileSync(path.join(root, 'src/style.css'), 'utf8');
  // 16px 보다 작으면 아이폰이 화면을 확대한다
  assert.match(css, /input:not\(\[type="checkbox"\], \[type="radio"\]\), select \{[^}]*font-size: max\(1rem, 16px\)/);
  assert.match(css, /input\.digits \{[^}]*font-size: max\([^,]+, 16px\)/);
});

test('다섯 단계 입력: 첫 단계만 보이고 단계 표시가 한 곳에만 있음', () => {
  const page = readFileSync(path.join(root, 'src/page.html'), 'utf8');
  assert.equal(page.match(/aria-current="step"/g).length, 1);
  const steps = [...page.matchAll(/<div class="step" data-step="(\d)"( hidden)?>/g)];
  assert.deepEqual(steps.map((m) => [m[1], Boolean(m[2])]), [['1', false], ['2', true], ['3', true], ['4', true], ['5', true]]);
  assert.equal(page.match(/<ol class="steps"[\s\S]*?<\/ol>/)[0].match(/<li/g).length, 5);
  for (const n of [1, 2, 3, 4, 5]) assert.ok(page.includes(`id="step-title-${n}" tabindex="-1"`));
});

test('화면 조각: 네이티브 append() 에 조건식을 직접 넘기지 않음 (화면에 false 가 글자로 찍힌다)', () => {
  const app = readFileSync(path.join(root, 'src/app.js'), 'utf8');
  for (const m of app.matchAll(/\.append\(/g)) {
    let depth = 1;
    for (let i = m.index + m[0].length; depth > 0; i++) {
      if ('([{'.includes(app[i])) depth += 1;
      else if (')]}'.includes(app[i])) depth -= 1;
      assert.ok(depth !== 1 || app.slice(i, i + 2) !== '&&', `append() 대신 addTo() 를 쓴다: ${app.slice(m.index - 20, m.index + 60)}`);
    }
  }
});

test('내 사주 두 탭: 타고난 사주와 오늘의 운세가 나뉘고, 결과 화면에서는 대운을 하루 주인공에만 씀', () => {
  const page = readFileSync(path.join(root, 'src/page.html'), 'utf8');
  assert.deepEqual([...page.matchAll(/role="tab" id="([^"]+)"/g)].map((m) => m[1]), ['tab-base', 'tab-today']);
  assert.match(page, /id="panel-today"[^>]*hidden="until-found"/);
  const app = readFileSync(path.join(root, 'src/app.js'), 'utf8');
  assert.match(app, /state\.meTab = 'base'; \/\/ 방금 입력한 사람/);
  assert.doesNotMatch(page + app, /10년 대운/);
});

test('배포 파일에 이모지, 12띠 순위, 점수판, 금지된 dialog 속성이 남아 있지 않음', () => {
  const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  assert.deepEqual(html.match(/\p{Extended_Pictographic}/gu), null);
  for (const word of ['12띠', '띠 순위', '60유형 중', 'zodiacEmoji', 'ZODIAC_EMOJI', 'getDailyZodiacRanking', 'topPercent', '점수판', '행운 점수']) {
    assert.ok(!html.includes(word), `남아 있으면 안 되는 표현: ${word}`);
  }
  assert.doesNotMatch(html, /\d+\s*점(?![가-힣])|상위\s*\d+%/);
  assert.doesNotMatch(html, /role="dialog"|aria-modal/);
  // 라벨과 aria 참조가 가리키는 id 가 실제로 있는지 확인
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const markup = html.slice(html.indexOf('<body>'), html.lastIndexOf('<script>'));
  // app.js 가 그리는 id: 목록에만 있고 실제로는 그리지 않는 일이 없는지도 함께 본다
  const app = readFileSync(path.join(root, 'src/app.js'), 'utf8');
  const dynamic = new Set(['home-heading', 'daewun-title', 'character-title', 'stem-dialog-title']);
  for (const id of dynamic) {
    assert.ok(app.includes(`id: '${id}'`), `app.js 가 그리지 않는 id: ${id}`);
    assert.ok(!ids.has(id), `page.html 과 겹치는 id: ${id}`);
  }
  const all = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(all).size, all.length, '같은 id 가 두 번 나오지 않는다');
  // app.js 의 $('id') 가 가리키는 요소가 모두 있는지 확인
  for (const [, id] of app.matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(ids.has(id) || dynamic.has(id), `app.js 가 찾는 id 가 없음: ${id}`);
  for (const [, , refs] of markup.matchAll(/\s(for|aria-labelledby|aria-describedby|aria-controls)="([^"]+)"/g)) {
    for (const ref of refs.split(' ')) assert.ok(ids.has(ref) || dynamic.has(ref), `없는 id 참조: ${ref}`);
  }
});

test('색 대비: 라이트·다크 모두 글자색이 두 바탕에서 4.5:1 이상', () => {
  const css = readFileSync(path.join(root, 'src/style.css'), 'utf8');
  const blocks = [...css.matchAll(/:root \{([\s\S]*?)\}/g)].map((m) => Object.fromEntries([...m[1].matchAll(/--([\w-]+): (#[0-9A-F]{6})/gi)].map((x) => [x[1], x[2]])));
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  assert.equal(blocks.length, 2);
  for (const t of blocks) {
    for (const bg of ['paper', 'leaf']) {
      for (const fg of ['ink', 'ink-2', 'mok', 'hwa', 'to', 'geum', 'su']) {
        assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${fg} on ${bg}: ${ratio(t[fg], t[bg]).toFixed(2)}`);
      }
    }
    assert.ok(ratio(t['on-seal'], t.seal) >= 4.5, `on-seal: ${ratio(t['on-seal'], t.seal).toFixed(2)}`);
  }
  const [light, dark] = blocks;
  assert.deepEqual([light.paper, light.ink, light.seal, dark.paper], ['#F4EFE6', '#1A1612', '#B83B2A', '#141210']);
  // 인주색(--seal)은 어두운 바탕에서 글자로 쓰기에 어둡다. 글자에는 --hwa 를 쓰고 --seal 은 심볼과 면에만 쓴다
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/(?<![\w-])color: var\(--seal\)/.test(body)) assert.match(selector, /\.sym/, `글자색에 --seal 사용: ${selector.trim()}`);
  }
});

test('모달·동작 줄이기·강제 색상·입력 오류 스타일이 모두 있음', () => {
  const css = readFileSync(path.join(root, 'src/style.css'), 'utf8');
  assert.match(css, /dialog:modal \{[^}]*overscroll-behavior: contain/);
  assert.match(css, /dialog::backdrop \{[^}]*overflow: hidden;[^}]*overscroll-behavior: contain/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*animation: none !important/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /input:user-invalid/);
});
