import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quantityLine, customQuantityLine, fillPrompt, splitAlternatives, loadConfig } from './ai-edit-lib.mjs';

const fixtureDir = fileURLToPath(new URL('./fixtures/ai-edit/', import.meta.url));

describe('편집 지시문', () => {
  it('직접 입력 지시에 늘리는 분량과 줄이는 분량을 안내한다', () => {
    expect(customQuantityLine(100)).toBe(
      '고쳐 쓸 원문은 공백을 빼고 100자다. 지시가 글을 줄이라는 뜻이 아니면 결과 1은 약 150자, 결과 2는 약 190자, 결과 3은 약 145자로 쓰고, 줄이라는 뜻이면 결과 1은 약 80자, 결과 2는 약 65자, 결과 3은 약 70자로 쓴다.',
    );
  });

  it('지시와 원문의 자리표시자 및 치환 기호를 다시 해석하지 않는다', () => {
    expect(fillPrompt('{{지시}} / {{분량}} / {{원문}} / {{지시}}', '원문 $& {{원문}}', '가짜 분량', '지시 $& {{원문}}')).toBe(
      '지시 $& {{원문}} / 가짜 분량 / 원문 $& {{원문}} / 지시 $& {{원문}}',
    );
  });

  it('직접 입력 지시를 채울 자리가 없으면 거부한다', () => {
    expect(() => fillPrompt('{{분량}} {{원문}}', '가짜 원문', '가짜 분량', '가짜 지시')).toThrow('지시문에 분량 또는 원문 자리가 없습니다');
  });

  it('5자 단위로 계산한 분량을 안내한다', () => {
    expect(quantityLine(100, [0.61, 0.86, 1.11])).toBe(
      '고쳐 쓸 원문은 공백을 빼고 100자다. 예시의 분량 비율에 맞추면 결과 1은 약 60자, 결과 2는 약 85자, 결과 3은 약 110자다.',
    );
  });

  it('결과 분량은 최소 5자다', () => {
    expect(quantityLine(1, [0.1, 0.5, 1])).toBe(
      '고쳐 쓸 원문은 공백을 빼고 1자다. 예시의 분량 비율에 맞추면 결과 1은 약 5자, 결과 2는 약 5자, 결과 3은 약 5자다.',
    );
  });

  it('두 자리를 채우고 원문의 치환 기호를 보존한다', () => {
    expect(fillPrompt('{{분량}}: {{원문}} / {{원문}}', '$& $1 {{분량}}', '가짜 분량')).toBe(
      '가짜 분량: $& $1 {{분량}} / $& $1 {{분량}}',
    );
  });

  it.each(['{{원문}}', '{{분량}}'])('지시문의 필수 자리가 빠지면 거부한다 (%s)', template => {
    expect(() => fillPrompt(template, '가짜 원문', '가짜 분량')).toThrow(/자리/);
  });
});

describe('결과 나누기', () => {
  it.each(['1.', '1)', '(1)', '1번', '1안', '안 1', '**1.**', '### 1', '## 1 / 3',
    '①', '  ** 1 ** .', '### ** 안 1 **', '( **1** )'])('번호 표지 %s를 인식한다', label => {
    const bodies = ['**첫 본문**', '두 번째 문단', '세 번째 문단\n\n마지막 문장을 그대로 둔다.'];
    const reply = bodies.map((body, i) => {
      const marker = label === '①' ? '①②③'[i] : label.replace('1', String(i + 1));
      return `${marker} ${body}`;
    }).join('\r\n');
    expect(splitAlternatives(reply)).toEqual(bodies);
  });

  it.each([
    [['1', '2', '3']],
    [['1.', ' \t**2** \t', '**(3)**']],
    [['**1.**', '2)', ' \t3 \t']],
  ])('번호만 있는 줄을 인식한다 (%j)', labels => {
    const bodies = ['**첫째 안**', '둘째 안', '셋째 안'];
    expect(splitAlternatives(bodies.map((body, i) => `${labels[i]}\n${body}`).join('\n\n'))).toEqual(bodies);
  });

  it.each([
    '1. 첫째\n2. 둘째',
    '### 1\n첫째\n1. 본문 목록\n2. 본문 목록\n### 2\n둘째\n### 3\n셋째',
    '① 첫째\n③ 셋째\n② 둘째',
    '1안 첫째\n2안 둘째\n3안 셋째\n4안 넷째',
    '## 1 / 3\n첫째\n## 2 / 4\n둘째\n## 3 / 3\n셋째',
    '1\n첫째\n**2**\n둘째\n2\n본문 목록\n3\n셋째',
    '1\n첫째\n3\n셋째\n2\n둘째',
    '1\n첫째\n2\n3\n셋째',
  ])('번호나 본문이 맞지 않으면 거부한다 (%j)', reply => {
    expect(splitAlternatives(reply)).toBeNull();
  });

  it('머리말과 맺음말을 자른다', () => {
    const reply = '아래는 세 가지 안입니다.\n\n1. 첫 문단\n2. 둘째 문단\n3. 셋째 문단\n\n가짜 본문.\n\n위 세 안은 문장 길이를 달리했습니다.';
    expect(splitAlternatives(reply)).toEqual(['첫 문단', '둘째 문단', '셋째 문단\n\n가짜 본문.']);
  });

  it('세 번째 안 중간의 설명 문구는 보존한다', () => {
    const finalBody = '셋째 문단\n\n설명: 가짜 본문.\n\n다음 문단.';
    expect(splitAlternatives(`1. 첫 문단\n2. 둘째 문단\n3. ${finalBody}`)).toEqual(['첫 문단', '둘째 문단', finalBody]);
  });
});

describe('비율 설정', () => {
  function readWithChange(change) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-'));
    try {
      const ratios = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'ratios.json'), 'utf8'));
      change(ratios);
      fs.writeFileSync(path.join(dir, 'ratios.json'), JSON.stringify(ratios));
      return loadConfig(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('일곱 메뉴의 비율을 읽는다', () => {
    const config = loadConfig(fixtureDir);
    expect(Object.keys(config)).toHaveLength(7);
    expect(config['간결하게']).toEqual([0.61, 0.86, 1.11]);
  });

  it('빠진 메뉴를 알려 준다', () => {
    expect(() => readWithChange(ratios => { delete ratios['간결하게']; })).toThrow(/간결하게.*없/);
  });

  it.each([[[1, 2]], [[1, '2', 3]], [[1, 0, 3]], [[1, -2, 3]], [null]])('잘못된 비율을 알려 준다 (%j)', value => {
    expect(() => readWithChange(ratios => { ratios['간결하게'] = value; })).toThrow(/간결하게.*양수/);
  });
});
