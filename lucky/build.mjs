// 의존성 0 번들러: src/* -> dist/index.html + local.html (단일 파일 미리보기)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const here = (p) => new URL(p, import.meta.url);
const ORDER = ['saju.js', 'content.js', 'readings.js', 'fortune.js', 'symbols.js', 'card.js', 'app.js'];

function stripEsm(source) {
  return source
    // side-effect import ('import "./x.js";') 및 named/default import 안전 제거
    .replace(/^import\s+['"][^'"]+['"];\r?\n?/gm, '')
    .replace(/^import\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];\r?\n?/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?(?:const|function|let)\s)/gm, '');
}

const rawJs = ORDER.map((file) => {
  const src = readFileSync(here(`src/${file}`), 'utf8');
  return `// ---- ${file} ----\n${stripEsm(src)}`;
}).join('\n');

// 모든 파일이 한 범위로 합쳐지므로, 이름이 같은 최상위 함수가 있으면 뒤의 것이 앞의 것을 조용히 덮어쓴다
const topLevelFns = [...rawJs.matchAll(/^(?:async )?function\s+([\w$]+)/gm)].map((m) => m[1]);
const duplicated = topLevelFns.filter((name, i) => topLevelFns.indexOf(name) !== i);
if (duplicated.length) {
  throw new Error(`Duplicate top-level function names in bundle: ${duplicated.join(', ')}`);
}

const wrappedJs = `'use strict';\n(() => {\n${rawJs}\n})();\n`;

if (/<\/script/i.test(wrappedJs)) {
  throw new Error('Bundle contains forbidden </script sequence');
}

// 결합 JS 구문 검증 (잔여 import/export 및 const/let 중복 선언 탐지)
new vm.Script(wrappedJs, { filename: 'lucky-bundle.js' });

const css = readFileSync(here('src/style.css'), 'utf8');
if (/<\/style/i.test(css)) {
  throw new Error('CSS contains forbidden </style sequence');
}

const html = readFileSync(here('src/page.html'), 'utf8')
  .replace('/*STYLE*/', () => css)
  .replace('/*SCRIPT*/', () => wrappedJs);

const sizeBytes = Buffer.byteLength(html, 'utf8');
if (sizeBytes > 500 * 1024) {
  throw new Error(`Single-file bundle too large (${sizeBytes} bytes > 500KB preview limit)`);
}

mkdirSync(here('dist'), { recursive: true });
writeFileSync(here('dist/index.html'), html);
writeFileSync(here('local.html'), html);

console.log(`Built dist/index.html & local.html (${sizeBytes} bytes, syntax verified)`);
