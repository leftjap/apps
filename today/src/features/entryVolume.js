import { countNonSpace } from './aiEditRules.js';
import { isoDay } from './writingClock.js';

export function htmlToText(html) {
  return String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function charCount(html) {
  return countNonSpace(htmlToText(html));
}

// 분량(매수)에 넣는 글자수 — AI 가 늘린 글자는 뺀다.
export function countedChars(row) {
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
