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
  assert.ok(distHtml.includes('aria-live="polite"'));
  assert.ok(distHtml.includes('autocorrect="off"'));
  assert.ok(distHtml.includes('autocomplete="nickname"'));
  assert.ok(distHtml.includes('lucky:profile'));
  assert.ok(distHtml.includes('visibilitychange'));
});
