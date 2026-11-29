// 2판 채점 결과(all-N{a,b}.json)에서 정답마다 한 채점자라도 고른 낱말을 모아 후보 목록(candidates/<정답>.txt)을 만든다.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const at = (p) => new URL(p, import.meta.url);
const found = {};
for (const f of readdirSync(at('.')).filter((f) => /^all-\d+[ab]\.json$/.test(f))) {
  for (const [answer, words] of Object.entries(JSON.parse(readFileSync(at(f), 'utf8')))) for (const w of Object.keys(words)) (found[answer] ??= new Set()).add(w.normalize('NFC'));
}
for (const [answer, set] of Object.entries(found)) {
  writeFileSync(at(`candidates/${answer}.txt`), [...set].sort().join('\n') + '\n');
  console.log(answer, set.size);
}
