export const AI_EDIT_MENUS = Object.freeze([
  '웃기게', '긴장감 있게', '설명이 아닌 장면으로', '유려하게',
  '간결하게', '디테일하게', '묘사 생생하게',
]);
export const AI_EDIT_CUSTOM_MENU = '직접 입력';

export function checkInstruction(text) {
  const value = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!value) return { ok: false, reason: 'empty' };
  if ([...value].length > 60) return { ok: false, reason: 'too_long' };
  return { ok: true, value };
}

export function countNonSpace(text) {
  return text.replace(/\s/g, '').length;
}

export function checkSource(text) {
  const n = countNonSpace(text);
  if (n < 10) return { ok: false, reason: 'too_short', n };
  if (n > 1000) return { ok: false, reason: 'too_long', n };
  return { ok: true, reason: null, n };
}

export function aiCharsAdded(original, next, mode) {
  const n = countNonSpace(next);
  if (mode === 'insert') return n;
  return Math.max(0, n - countNonSpace(original));
}
