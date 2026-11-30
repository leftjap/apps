import { expect, it, vi } from 'vitest';
import { findTextRanges } from './aiEditHistory.js';

it('한 번 만든 본문 색인으로 서로 다른 글의 범위를 찾는다', () => {
  const nodes = [{ nodeValue: '가 나' }, { nodeValue: '다 라 마' }];
  const index = { text: '가나다라마', points: [[nodes[0], 0], [nodes[0], 2], [nodes[1], 0], [nodes[1], 2], [nodes[1], 4]] };
  const doc = {
    defaultView: { NodeFilter: { SHOW_TEXT: 4 } },
    createTreeWalker: vi.fn(() => {
      const walk = nodes.values();
      return { nextNode: () => walk.next().value };
    }),
    createRange: () => ({
      setStart(node, offset) { this.start = [node, offset]; },
      setEnd(node, offset) { this.end = [node, offset]; },
    }),
  };
  const body = { ownerDocument: doc };
  const [first] = findTextRanges(body, '나다', index);
  const [second] = findTextRanges(body, '라 마', index);

  expect(first).toMatchObject({ start: [nodes[0], 2], end: [nodes[1], 1] });
  expect(second).toMatchObject({ start: [nodes[1], 2], end: [nodes[1], 5] });
  expect(doc.createTreeWalker).not.toHaveBeenCalled();
});
