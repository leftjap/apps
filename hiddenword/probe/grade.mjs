// 정답 카드 방식의 채점을 돌린다. 후보 낱말을 작은 묶음으로 나눠 채점자(언어 모델)에게 따로 맡기고 결과를 grades/ 에 쓴다.
// 쓰는 법:
//   node probe/grade.mjs run <정답> <채점자 이름> [--model opus] [--effort high] [--chunk 60] [--par 6]
//   node probe/grade.mjs sol <정답> <채점자 이름>     Sol(Codex)에게 줄 지시문과 낱말 파일을 tmp/sol/ 에 쓴다
//   --only <파일> 을 붙이면 그 파일에 적힌 낱말만 채점한다(갈린 낱말을 다시 볼 때 쓴다)
// 채점자는 설정·도구·프로젝트 지침을 모두 뺀 문맥에서 돈다(claude -p --system-prompt … --setting-sources '' --tools '').
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadCard, cardText, anchorsOf, checkCard, LEVELS } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const SYSTEM = '당신은 한국어 낱말 채점자입니다. 주어진 기준과 정답 카드만을 근거로 판정하고, 지시한 형식으로만 답합니다.';

let only = null;
export function candidates(answer) {
  const card = loadCard(answer);
  const anchors = anchorsOf(card);
  const file = only ? new URL(only, `file://${process.cwd()}/`) : at(`candidates/${answer}.txt`);
  return readFileSync(file, 'utf8').split(/\s+/).filter((w) => w && w !== answer && !(w in anchors));
}

// 채점자마다 다른 순서로 섞는다(이름과 정답으로 정해지는 순서라 다시 돌려도 같다)
export function shuffled(words, seed) {
  const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0, 2166136261);
  return [...words].sort((a, b) => hash(seed + a) - hash(seed + b) || a.localeCompare(b));
}

export function buildPrompt(card, words) {
  const instructions = readFileSync(at('grade-instructions.md'), 'utf8');
  return `${instructions}\n${cardText(card)}\n\n## 채점할 낱말 (${words.length}개)\n\n${words.join('\n')}\n`;
}

export function parseLines(text, card, words) {
  const ids = new Set([...card.groups.map((g) => g.id), 'X1', 'X2', 'N', 'Z']);
  const want = new Set(words);
  const out = {};
  for (const line of text.split('\n')) {
    const [w, s, id, why = ''] = line.split('\t').map((x) => x.trim());
    const score = Number(s);
    if (!want.has(w) || !Number.isInteger(score) || score < 0 || score > 99 || !ids.has(id)) continue;
    out[w] = [score, id, why];
  }
  return out;
}

function callClaude(prompt, model, effort) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', model, '--effort', effort, '--output-format', 'json', '--system-prompt', SYSTEM,
      '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'], { cwd: tmpdir() });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('close', () => {
      try { resolve(JSON.parse(stdout)); } catch { resolve({ is_error: true, result: stdout.slice(0, 300) }); }
    });
    child.stdin.end(prompt);
  });
}

async function run(answer, grader, opts) {
  const card = loadCard(answer);
  const problems = checkCard(card);
  if (problems.length) throw new Error(`카드 ${answer} 에 문제가 있다:\n${problems.join('\n')}`);
  const outFile = at(`grades/${answer}.${grader}.tsv`);
  const done = existsSync(outFile) ? parseLines(readFileSync(outFile, 'utf8'), card, candidates(answer)) : {};
  let todo = shuffled(candidates(answer).filter((w) => !(w in done)), `${grader}:${answer}:`);
  const total = { calls: 0, in: 0, out: 0, cost: 0, ms: 0 };
  for (let round = 0; round < 3 && todo.length; round++) {
    const chunks = [];
    for (let i = 0; i < todo.length; i += opts.chunk) chunks.push(todo.slice(i, i + opts.chunk));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(opts.par, chunks.length) }, async () => {
      while (next < chunks.length) {
        const words = chunks[next++];
        const r = await callClaude(buildPrompt(card, words), opts.model, opts.effort);
        total.calls++; total.ms += r.duration_ms ?? 0; total.cost += r.total_cost_usd ?? 0;
        total.in += (r.usage?.input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0) + (r.usage?.cache_read_input_tokens ?? 0);
        total.out += r.usage?.output_tokens ?? 0;
        if (r.is_error) { console.error(`${answer}.${grader}: 호출 실패 ${String(r.result).slice(0, 200)}`); continue; }
        const got = parseLines(r.result ?? '', card, words);
        Object.assign(done, got);
        appendFileSync(outFile, Object.entries(got).map(([w, v]) => [w, ...v].join('\t')).join('\n') + '\n');
      }
    }));
    todo = todo.filter((w) => !(w in done));
  }
  const ledger = at('grades/ledger.tsv');
  if (!existsSync(ledger)) writeFileSync(ledger, '날짜\t정답\t채점자\t모델\t에포트\t묶음 크기\t호출\t입력 토큰\t출력 토큰\t분(호출 합)\t남은 낱말\n');
  appendFileSync(ledger, [new Date().toISOString().slice(0, 16), answer, grader, opts.model, opts.effort, opts.chunk, total.calls, total.in, total.out, Math.round(total.ms / 60000), todo.length].join('\t') + '\n');
  console.log(`${answer}.${grader}: ${Object.keys(done).length}개 채점, 못 한 것 ${todo.length}개, 호출 ${total.calls}번, 출력 ${total.out} 토큰`);
}

function solBrief(answer, grader) {
  const card = loadCard(answer);
  const words = shuffled(candidates(answer), `${grader}:${answer}:`);
  mkdirSync(at('../tmp/sol/'), { recursive: true });
  const promptFile = `tmp/sol/prompt-${answer}.${grader}.md`;
  const outFile = `probe/grades/${answer}.${grader}.tsv`;
  writeFileSync(at(`../${promptFile}`), buildPrompt(card, words));
  const brief = `# 낱말 채점: ${answer}

한국어 낱말 추리 게임의 점수표를 만드는 채점 일이다. 다른 채점자(다른 모델)도 같은 낱말을 따로 채점하고, 결과를 서로 견준다.

## 읽을 것

- \`${promptFile}\` 하나만 읽는다. 채점 기준, 정답 카드, 채점할 낱말 ${words.length}개가 들어 있다.

## 할 일

1. 위 파일의 기준과 정답 카드대로 낱말을 하나씩 직접 판정한다. 낱말 목록을 위에서부터 60개쯤씩 끊어서 판정하고, 끊을 때마다 결과를 \`${outFile}\` 에 이어 쓴다.
2. 결과 파일의 형식은 위 파일의 「출력」 절 그대로다(탭으로 구분한 낱말, 점수, 묶음, 근거. 머리 줄 없음).

## 통과 조건

- \`${outFile}\` 의 줄 수가 ${words.length} 이고, 낱말 목록의 모든 낱말이 한 번씩 들어 있다. 확인: \`wc -l ${outFile}\`

## 하지 않는 것

- 스크립트나 규칙으로 점수를 만들지 않는다. 낱말마다 뜻을 보고 직접 판정한다(파일에 이어 쓰는 데만 셸을 쓴다).
- 다른 채점 결과 파일(\`probe/grades/\` 의 다른 파일, \`probe/all-*.json\`)이나 문서를 읽지 않는다. 검색하지 않는다.
- 위 두 파일 말고는 아무것도 고치지 않는다. 커밋하지 않는다.

## 답의 꼴

두 줄 이내: 채점한 낱말 수, 등급 Z 로 적은 낱말 수.
`;
  const briefFile = `tmp/sol/brief-${answer}.${grader}.md`;
  writeFileSync(at(`../${briefFile}`), brief);
  console.log(briefFile);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, answer, grader, ...rest] = process.argv.slice(2);
  const opts = { model: 'opus', effort: 'high', chunk: 60, par: 6 };
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].slice(2)] = /^\d+$/.test(rest[i + 1]) ? Number(rest[i + 1]) : rest[i + 1];
  mkdirSync(at('grades/'), { recursive: true });
  only = opts.only ?? null;
  if (cmd === 'run') await run(answer, grader, opts);
  else if (cmd === 'sol') solBrief(answer, grader);
  else { console.error('쓰는 법: node probe/grade.mjs run|sol <정답> <채점자 이름> [--model opus] [--effort high] [--chunk 60] [--par 6]'); process.exit(2); }
}
