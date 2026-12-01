// AI 고쳐 쓰기로 「바꾸기」한 글의 기록 — 원문 보기와 되돌리기에 쓴다.
// 기록은 이 기기의 localStorage 에만 둔다(사용자별 키). 본문 DOM 에는 표시를 넣지 않고,
// 바꾼 글의 위치는 살아 있는 Range 로 따라가다 놓치면 바꾼 글을 본문에서 다시 찾는다.

const KEY_PREFIX = 'today.aiEditHistory.';
export const AI_EDIT_HISTORY_LIMIT = 200;

function isRecord(record) {
  return !!record && typeof record.id === 'string' && typeof record.entryId === 'string'
    && typeof record.original === 'string' && typeof record.applied === 'string';
}

export function loadAiEditHistory(storage, userId) {
  try {
    const list = JSON.parse(storage?.getItem(KEY_PREFIX + userId) ?? '[]');
    return Array.isArray(list) ? list.filter(isRecord) : [];
  } catch (_) {
    return [];
  }
}

export function saveAiEditHistory(storage, userId, list) {
  try {
    if (!storage) return;
    const kept = list.slice(-AI_EDIT_HISTORY_LIMIT);
    if (kept.length) storage.setItem(KEY_PREFIX + userId, JSON.stringify(kept));
    else storage.removeItem(KEY_PREFIX + userId);
  } catch (_) {
    // 저장 공간이 없으면 이번 화면에서만 기억한다.
  }
}

export function compactText(text) {
  return String(text ?? '').replace(/\s+/g, '');
}

// 공백을 뺀 본문 글자와, 글자마다 그 글자가 든 텍스트 노드·위치를 짝지어 둔다.
export function textIndex(root) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, doc.defaultView.NodeFilter.SHOW_TEXT);
  let text = '';
  const points = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue;
    for (let i = 0; i < value.length; i++) {
      if (/\s/.test(value[i])) continue;
      text += value[i];
      points.push([node, i]);
    }
  }
  return { text, points };
}

// 줄바꿈·문단 나눔과 상관없이 needle 과 같은 글이 있는 곳을 모두 Range 로 돌려준다.
export function findTextRanges(root, needle, index) {
  const target = compactText(needle);
  if (!root || !target) return [];
  const { text, points } = index ?? textIndex(root);
  const ranges = [];
  for (let at = text.indexOf(target); at !== -1; at = text.indexOf(target, at + 1)) {
    const [startNode, startOffset] = points[at];
    const [endNode, endOffset] = points[at + target.length - 1];
    const range = root.ownerDocument.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset + 1);
    ranges.push(range);
  }
  return ranges;
}

export function rangesOverlap(a, b) {
  const Range = a.startContainer.ownerDocument.defaultView.Range;
  return a.compareBoundaryPoints(Range.END_TO_START, b) < 0
    && b.compareBoundaryPoints(Range.END_TO_START, a) < 0;
}
