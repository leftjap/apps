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
  assert.ok(distHtml.includes('type="time"'));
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
});

test('배포 파일에 이모지, 12띠 순위, 점수판, 금지된 dialog 속성이 남아 있지 않음', () => {
  const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  assert.deepEqual(html.match(/\p{Extended_Pictographic}/gu), null);
  for (const word of ['12띠', '띠 순위', '60유형 중', 'zodiacEmoji', 'ZODIAC_EMOJI', 'getDailyZodiacRanking', 'topPercent']) {
    assert.ok(!html.includes(word), `남아 있으면 안 되는 표현: ${word}`);
  }
  assert.doesNotMatch(html, /role="dialog"|aria-modal/);
  // 라벨과 aria 참조가 가리키는 id 가 실제로 있는지 확인
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const markup = html.slice(html.indexOf('<body>'), html.lastIndexOf('<script>'));
  const dynamic = new Set(['stem-dialog-title', 'character-title']); // app.js 가 그린다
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
});
