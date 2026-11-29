// 받는 낱말 목록(site/data/words.json)에 정답, 카드의 기준 낱말, 사전에 없는 외래어·합성어(words-loan.txt)를 더한다.
import { readFileSync, writeFileSync } from 'node:fs';
import { loadCard, cardWords, anchorsOf } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const byLength = JSON.parse(readFileSync(at('../site/data/words.json'), 'utf8'));
const words = new Set();
for (const [len, joined] of Object.entries(byLength)) for (let i = 0; i < joined.length; i += Number(len)) words.add(joined.slice(i, i + Number(len)));
const before = words.size;
for (const w of readFileSync(at('words-loan.txt'), 'utf8').split(/\s+/)) if (w) words.add(w.normalize('NFC'));
for (const answer of cardWords()) { words.add(answer); for (const w of Object.keys(anchorsOf(loadCard(answer)))) words.add(w); }
writeFileSync(at('../site/data/words.json'), JSON.stringify([...words].sort().reduce((o, w) => ((o[w.length] = (o[w.length] ?? '') + w), o), {})));
console.log(`받는 낱말 ${before}개 → ${words.size}개`);
