// 받는 낱말 전체를 훑어 정답마다 후보 낱말(카드의 묶음에 들거나 기준 낱말과 이어지는 낱말)을 찾는다.
// 여기서는 점수를 매기지 않는다. 빠뜨리지 않는 것이 목적이고, 점수는 grade.mjs 가 후보만 놓고 따로 매긴다.
// 쓰는 법: node probe/scan.mjs run <훑는 이 이름> [--model opus] [--effort medium] [--chunk 400] [--par 8]
//          node probe/scan.mjs merge        scans/*.tsv 와 2판 결과를 합쳐 candidates/<정답>.txt 를 쓴다
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadCard, cardWords, anchorsOf } from './cards.mjs';
import { shuffled } from './grade.mjs';

const at = (p) => new URL(p, import.meta.url);

export function allWords() {
  const byLength = JSON.parse(readFileSync(at('../site/data/words.json'), 'utf8'));
  const words = [];
  for (const [len, joined] of Object.entries(byLength)) for (let i = 0; i < joined.length; i += Number(len)) words.push(joined.slice(i, i + Number(len)));
  return words;
}

function scanPrompt(cards, words) {
  const lines = [
    '한국어 낱말 추리 게임의 점수표를 만드는 일의 첫 단계입니다. 아래 정답들과 조금이라도 이어지는 낱말을 사전 낱말 목록에서 골라냅니다. 점수는 다음 단계에서 따로 매기므로, 여기서는 이어지는 낱말을 빠뜨리지 않는 것이 중요합니다. 도구나 검색은 쓰지 않습니다.',
    '',
    '## 이어진다는 것',
    '',
    '정답마다 묶음과 기준 낱말이 적혀 있습니다. 낱말이 다음 가운데 하나에 해당하면 그 정답과 이어지는 것입니다.',
    '',
    '- 어느 묶음에든 든다(묶음의 이름에 맞고 기준 낱말과 같은 종류다). 넓은 갈래의 묶음(동물, 옷, 탈것, 음식, 직업 따위)에는 그 갈래에 속하는 낱말이 모두 든다.',
    '- 묶음에는 들지 않아도 기준 낱말 하나와 바로 이어진다.',
    '- 묶음에는 없지만 정답과 직접 이어지는 것이 분명하다.',
    '',
    '낱말의 뜻은 사람들이 흔히 떠올리는 뜻으로 봅니다. 글자가 닮은 것은 보지 않습니다. 헷갈리면 고릅니다. 정답과 함께 문장을 만들 수 있다는 것만으로는 고르지 않습니다.',
    '',
    '## 정답과 묶음',
    '',
  ];
  for (const card of cards) {
    lines.push(`### ${card.word} (${card.sense})`);
    for (const g of card.groups) lines.push(`- ${g.name}: ${Object.keys(g.a).slice(0, 6).join(', ')}`);
    lines.push('');
  }
  lines.push('## 출력', '', '낱말 목록의 순서대로 모든 낱말을 한 줄에 하나씩 적습니다. 이어지는 정답이 있으면 탭 뒤에 그 정답을 쉼표로 구분해 적고, 없으면 탭 뒤에 `-` 를 적습니다. 다른 말은 적지 않습니다.', '', '```', '낱말<탭>정답,정답', '낱말<탭>-', '```', '', `## 낱말 (${words.length}개)`, '', words.join('\n'), '');
  return lines.join('\n');
}

function call(prompt, model, effort) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', model, '--effort', effort, '--output-format', 'json', '--system-prompt', '당신은 한국어 낱말을 분류하는 일을 합니다. 지시한 형식으로만 답합니다.',
      '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'], { cwd: tmpdir() });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => { try { resolve(JSON.parse(out)); } catch { resolve({ is_error: true }); } });
    child.stdin.end(prompt);
  });
}

function readScan(file) {
  const seen = {};
  if (!existsSync(file)) return seen;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [w, hits] = line.split('\t');
    if (w && hits) seen[w] = hits === '-' ? [] : hits.split(',').map((x) => x.trim());
  }
  return seen;
}

async function run(name, opts) {
  const answers = cardWords();
  const cards = answers.map(loadCard);
  const file = at(`scans/${name}.tsv`);
  const seen = readScan(file);
  const skip = new Set(answers);
  let todo = shuffled(allWords().filter((w) => !skip.has(w) && !(w in seen)), `${name}:`);
  let calls = 0, outTokens = 0;
  for (let round = 0; round < 3 && todo.length; round++) {
    const chunks = [];
    for (let i = 0; i < todo.length; i += opts.chunk) chunks.push(todo.slice(i, i + opts.chunk));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(opts.par, chunks.length) }, async () => {
      while (next < chunks.length) {
        const words = chunks[next++];
        const want = new Set(words);
        const r = await call(scanPrompt(cards, words), opts.model, opts.effort);
        calls++; outTokens += r.usage?.output_tokens ?? 0;
        if (r.is_error) continue;
        const lines = [];
        for (const line of (r.result ?? '').split('\n')) {
          const [w, hits] = line.split('\t').map((x) => x.trim());
          if (!want.has(w) || !hits || w in seen) continue;
          const list = hits === '-' ? [] : hits.split(',').map((x) => x.trim()).filter((x) => answers.includes(x));
          seen[w] = list;
          lines.push(`${w}\t${list.join(',') || '-'}`);
        }
        if (lines.length) appendFileSync(file, lines.join('\n') + '\n');
      }
    }));
    todo = todo.filter((w) => !(w in seen));
  }
  console.log(`${name}: ${Object.keys(seen).length}개 훑음, 못 한 것 ${todo.length}개, 호출 ${calls}번, 출력 ${outTokens} 토큰`);
}

function merge() {
  const answers = cardWords();
  const found = Object.fromEntries(answers.map((a) => [a, new Set()]));
  const scans = readdirSync(at('scans/')).filter((f) => f.endsWith('.tsv'));
  for (const f of scans) for (const [w, hits] of Object.entries(readScan(at(`scans/${f}`)))) for (const a of hits) found[a]?.add(w);
  // 2판 채점(정답 6개)에서 한 채점자라도 고른 낱말도 후보에 넣는다
  for (const f of readdirSync(at('.')).filter((f) => /^all-\d+[ab]\.json$/.test(f))) {
    for (const [a, words] of Object.entries(JSON.parse(readFileSync(at(f), 'utf8')))) for (const w of Object.keys(words)) found[a]?.add(w.normalize('NFC'));
  }
  const accepted = new Set(allWords());
  for (const a of answers) {
    for (const w of Object.keys(anchorsOf(loadCard(a)))) found[a].add(w);
    const list = [...found[a]].filter((w) => w !== a && accepted.has(w)).sort();
    writeFileSync(at(`candidates/${a}.txt`), list.join('\n') + '\n');
    console.log(a, list.length);
  }
}

const [cmd, name, ...rest] = process.argv.slice(2);
const opts = { model: 'opus', effort: 'medium', chunk: 400, par: 8 };
for (let i = 0; i < rest.length; i += 2) opts[rest[i].slice(2)] = /^\d+$/.test(rest[i + 1]) ? Number(rest[i + 1]) : rest[i + 1];
mkdirSync(at('scans/'), { recursive: true });
if (cmd === 'run') await run(name, opts);
else if (cmd === 'merge') merge();
else { console.error('쓰는 법: node probe/scan.mjs run <이름> | merge'); process.exit(2); }
