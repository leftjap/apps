import { countNonSpace } from './aiEditRules.js';
import { isoDay } from './writingClock.js';

const NAMED_ENTITIES = Object.freeze({
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
});

export function decodeHtmlEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body) => {
    const key = body.toLowerCase();
    if (key in NAMED_ENTITIES) return NAMED_ENTITIES[key];
    if (key.startsWith('#x')) {
      const cp = parseInt(key.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    if (key.startsWith('#')) {
      const cp = parseInt(key.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    return full;
  });
}

export function htmlToText(html) {
  const stripped = String(html ?? '').replace(/<[^>]*>/g, ' ');
  return decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
}

export function charCount(html) {
  return countNonSpace(htmlToText(html));
}

// 분량(매수)에 넣는 글자수 — AI 가 늘린 글자와 충돌 사본(meta.conflict_of)은 뺀다.
export function countedChars(row) {
  if (row?.meta?.conflict_of) return 0;
  const aiChars = row?.meta?.ai_chars;
  const excluded = Number.isInteger(aiChars) && aiChars > 0 ? aiChars : 0;
  return Math.max(0, charCount(row?.content) - excluded);
}

export function charsToSheets(chars) {
  return Math.round((chars / 200) * 10) / 10;
}

export function entryCreatedDay(row) {
  const created = Date.parse(row.created_at);
  return Number.isNaN(created) ? null : isoDay(created);
}

export function entryDayCounts(row) {
  const counts = row.meta?.day_counts;
  if (counts && Object.keys(counts).length) return counts;
  const created = entryCreatedDay(row);
  return created ? { [created]: countedChars(row) } : {};
}

export function charsBeforeDay(row, day) {
  const counts = entryDayCounts(row);
  let previous = '';
  for (const key of Object.keys(counts)) {
    if (key < day && key > previous) previous = key;
  }
  return counts[previous] ?? 0;
}
