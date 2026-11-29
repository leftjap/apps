// 낱말 정보(낱말마다 정답과 무관하게 적어 둔 뜻·갈래·같은 말·짝말·함께 쓰이는 말)를 만들고 읽는다. 점수 계산(score.mjs)이 쓴다.
// 쓰는 법: node probe/lexicon.mjs brief <실행 이름> <정답,정답,…> [정답마다 뽑을 후보 수]
//   Sol(Codex)에게 줄 지시문과 낱말 목록을 tmp/sol/ 에 쓴다. 결과는 probe/lexicon/<실행 이름>.tsv 에 받는다.
//   낱말은 정답, 카드의 기준 낱말, 후보 표본을 합쳐 섞는다. 이미 낱말 정보가 있는 낱말은 뺀다.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadCard, anchorsOf } from './cards.mjs';
import { shuffled } from './grade.mjs';

const at = (p) => new URL(p, import.meta.url);
const list = (s) => (!s || s === '-' ? [] : s.split(',').map((x) => x.trim()).filter(Boolean));

export function parseLexicon(text) {
  const lex = {};
  for (const line of text.split('\n')) {
    const [word, sense, kinds, same, pair, withs] = line.split('\t').map((x) => x?.trim());
    if (!word || withs === undefined || sense === '?') continue;
    lex[word] = { sense, kinds: list(kinds), same: list(same), pair: list(pair), with: list(withs) };
  }
  return lex;
}

export function loadLexicon() {
  const dir = at('lexicon/');
  if (!existsSync(dir)) return {};
  return Object.assign({}, ...readdirSync(dir).filter((f) => f.endsWith('.tsv')).sort().map((f) => parseLexicon(readFileSync(new URL(f, dir), 'utf8'))));
}

function brief(run, answers, sample) {
  const have = loadLexicon();
  const words = new Set();
  for (const answer of answers) {
    const anchors = Object.keys(anchorsOf(loadCard(answer)));
    const rest = readFileSync(at(`candidates/${answer}.txt`), 'utf8').split(/\s+/).filter((w) => w && w !== answer && !anchors.includes(w));
    for (const w of [answer, ...anchors, ...shuffled(rest, `lexicon:${answer}:`).slice(0, sample)]) if (!(w in have)) words.add(w);
  }
  const order = shuffled([...words], `lexicon:${run}:`);
  mkdirSync(at('../tmp/sol/'), { recursive: true });
  mkdirSync(at('lexicon/'), { recursive: true });
  const promptFile = `tmp/sol/prompt-${run}.md`;
  const outFile = `probe/lexicon/${run}.tsv`;
  writeFileSync(at(`../${promptFile}`), `${readFileSync(at('lexicon-instructions.md'), 'utf8')}\n## 낱말 목록 (${order.length}개)\n\n${order.join('\n')}\n`);
  writeFileSync(at(`../tmp/sol/brief-${run}.md`), `# 낱말 정보 적기: ${run}

한국어 낱말 추리 게임이 두 낱말의 가까운 정도를 계산할 때 쓰는 낱말 정보를 만드는 일이다.

## 읽을 것

- \`${promptFile}\` 하나만 읽는다. 적는 기준, 출력 형식, 낱말 ${order.length}개가 들어 있다.

## 할 일

1. 위 파일의 기준대로 낱말마다 직접 판단해 한 줄씩 적는다. 목록을 위에서부터 80개쯤씩 끊어서 적고, 끊을 때마다 결과를 \`${outFile}\` 에 이어 쓴다.
2. 결과 파일의 형식은 위 파일의 「출력」 절 그대로다(탭으로 구분한 여섯 칸, 머리 줄 없음).

## 통과 조건

- \`${outFile}\` 의 줄 수가 ${order.length} 이고, 목록의 모든 낱말이 한 번씩 들어 있다. 확인: \`wc -l ${outFile}\`

## 하지 않는 것

- 스크립트나 규칙으로 내용을 만들지 않는다. 낱말마다 뜻을 보고 직접 적는다(파일에 이어 쓰는 데만 셸을 쓴다).
- 위 파일 말고 다른 파일이나 문서를 읽지 않는다. 검색하지 않는다.
- 결과 파일 말고는 아무것도 고치지 않는다. 커밋하지 않는다.

## 답의 꼴

두 줄 이내: 적은 낱말 수, 뜻을 \`?\` 로 적은 낱말 수.
`);
  console.log(`tmp/sol/brief-${run}.md (${order.length}개)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, run, answers, sample = '230'] = process.argv.slice(2);
  if (cmd === 'brief' && run && answers) brief(run, answers.split(','), Number(sample));
  else { console.error('쓰는 법: node probe/lexicon.mjs brief <실행 이름> <정답,정답,…> [정답마다 뽑을 후보 수]'); process.exit(2); }
}
