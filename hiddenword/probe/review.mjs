// 정답 카드를 쓴 모델과 다른 모델에게 카드를 검수시킨다. 결과는 tmp/review/<정답>.<검수자>.md 에 쓴다.
// 쓰는 법: node probe/review.mjs opus [정답 ...]      오퍼스로 카드마다 따로 검수
//          node probe/review.mjs sol                 Sol 에게 줄 지시문(tmp/sol/brief-review.md)을 쓴다
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadCard, cardText, cardWords } from './cards.mjs';

const at = (p) => new URL(p, import.meta.url);
const scale = readFileSync(at('grade-instructions.md'), 'utf8').split('## 판정 순서')[0].split('## 점수의 뜻')[1];
const ASK = `한국어 낱말 추리 게임의 채점 기준을 검수하는 일입니다. 게임은 정답과 낱말의 가까운 정도를 0~99점으로 보여 주고, 첫 단서로 95점 이상인 낱말을 냅니다. 정답마다 「정답 카드」를 만들어 등급별 묶음과 기준 낱말의 점수를 정해 두고, 채점자들은 이 카드를 보고 사전의 낱말을 채점합니다. 카드가 틀리면 모든 점수가 틀어지므로, 아래 카드에서 고쳐야 할 곳을 찾아 주세요. 카드를 쓴 사람과 의견이 달라도 됩니다.

## 점수의 뜻
${scale}
## 찾을 것

1. **등급이 틀린 기준 낱말**: 위 표의 정의에 비추어 다른 등급의 묶음에 있어야 하는 낱말. 특히 95점 이상(S, K, G1)에 있는데 정답과 같은 말·한 가지·가장 좁은 갈래의 이웃이 아닌 낱말, 장면 낱말인데 갈래 묶음에 있는 낱말.
2. **순서가 뒤집힌 낱말**: 정답에서 더 먼 낱말이 더 가까운 낱말보다 점수가 높은 곳(같은 묶음 안이든 다른 묶음 사이든).
3. **빠진 묶음**: 정답과 직접 이어지는 흔한 낱말 무리인데 카드에 받아 줄 묶음이 없는 것(세 개 이내).
4. **두 채점자가 다르게 읽을 곳**: 묶음 이름이나 경계 판정이 모호해서 같은 낱말이 서로 다른 묶음에 들어갈 수 있는 곳. 어떤 낱말이 갈릴지 예를 듭니다.
5. **단서로 쓰기 어려운 낱말**: 95점 이상 기준 낱말 가운데 일상에서 거의 쓰지 않아 단서로 내기 어려운 낱말.

고칠 것이 분명한 곳만 적습니다. 취향 차이나 1~2점 차이는 적지 않습니다.

## 답의 형식

한 줄에 하나씩, 스무 줄 이내로 적습니다. 다른 말은 적지 않습니다. 고칠 곳이 없으면 「고칠 곳 없음」 한 줄만 적습니다.

\`\`\`
번호(1~5) | 낱말 또는 묶음 기호 | 지금 | 제안 | 이유 한 줄
\`\`\`
`;
const prompt = (word) => `${ASK}\n${cardText(loadCard(word))}\n`;

const [who, ...rest] = process.argv.slice(2);
const words = rest.length ? rest : cardWords();
mkdirSync(at('../tmp/review/'), { recursive: true });
if (who === 'sol') {
  mkdirSync(at('../tmp/sol/'), { recursive: true });
  for (const w of words) writeFileSync(at(`../tmp/review/${w}.prompt.md`), prompt(w));
  writeFileSync(at('../tmp/sol/brief-review.md'), `# 정답 카드 검수

한국어 낱말 추리 게임의 채점 기준(정답 카드) ${words.length}장을 검수한다. 카드는 다른 모델이 썼다. 고치지 않는다. 고쳐야 할 곳을 찾아 적기만 한다.

## 읽을 것

- \`tmp/review/<정답>.prompt.md\` ${words.length}개(${words.join(', ')}). 파일마다 검수 기준과 카드 한 장이 들어 있다. 검수 기준은 모든 파일이 같으므로 첫 파일에서만 읽고, 나머지는 \`## 정답 카드\` 아래만 읽는다(\`sed -n '/^## 정답 카드/,$p' <파일>\`).

## 할 일

카드마다 검수 기준의 「찾을 것」 다섯 가지를 찾아, 「답의 형식」대로 \`tmp/review/<정답>.sol.md\` 에 쓴다(카드마다 파일 하나, 스무 줄 이내).

## 통과 조건

- \`ls tmp/review/*.sol.md | wc -l\` 이 ${words.length} 이다.

## 하지 않는 것

- 카드 파일(\`probe/cards/\`)과 다른 파일을 고치지 않는다. 커밋하지 않는다. 검색하지 않는다.
- \`tmp/review/\` 의 다른 검수 결과(\`*.opus.md\`)와 \`probe/grades/\` 를 읽지 않는다.

## 답의 꼴

세 줄 이내: 검수한 카드 수, 가장 크게 고쳐야 할 곳 두 가지.
`);
  console.log('tmp/sol/brief-review.md');
} else {
  await Promise.all(words.map((w) => new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', who, '--effort', 'high', '--output-format', 'json', '--system-prompt', '당신은 한국어 낱말 뜻과 쓰임을 꼼꼼히 따지는 검수자입니다. 지시한 형식으로만 답합니다.',
      '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'], { cwd: tmpdir() });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => { try { writeFileSync(at(`../tmp/review/${w}.${who}.md`), JSON.parse(out).result + '\n'); } catch { console.error(`${w}: 실패`); } resolve(); });
    child.stdin.end(prompt(w));
  })));
  console.log(`검수 끝: ${words.length}장`);
}
