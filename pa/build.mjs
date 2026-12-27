// Zero-dependency bundler for PA Voice Coach with syntax & injection guards.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import vm from 'node:vm';

const here = (p) => new URL(p, import.meta.url);
const ORDER = ['audio.js', 'markup.js', 'feedback.js', 'api.js', 'recorder.js', 'main.js'];

const js = ORDER.map((f) => {
  const src = readFileSync(here(`src/${f}`), 'utf8')
    .replace(/^import [^;]+;\r?\n/gm, '')
    .replace(/^export (?=(async\s+)?(const|function|let) )/gm, '');
  return `// ---- ${f} ----\n${src}`;
}).join('\n');

if (/<\/script/i.test(js)) {
  throw new Error('Bundle contains forbidden </script sequence');
}
// Validate combined JS syntax (catches duplicate top-level identifiers or stray export/import)
new vm.Script(js, { filename: 'pa-bundle.js' });

const css = readFileSync(here('src/style.css'), 'utf8');
const page = readFileSync(here('src/page.html'), 'utf8')
  .replace('/*STYLE*/', () => css)
  .replace('/*SCRIPT*/', () => js);

mkdirSync(here('dist'), { recursive: true });
writeFileSync(here('dist/index.html'), page);
writeFileSync(here('dist/404.html'), page);
copyFileSync(here('src/manifest.webmanifest'), here('dist/manifest.webmanifest'));
copyFileSync(here('src/loading-cat.webp'), here('dist/loading-cat.webp'));

console.log(`dist/index.html ${Buffer.byteLength(page)} bytes (syntax verified)`);
