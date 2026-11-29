/**
 * 작가 눈금 — 그날 쓴 매수로 도달한 작가, 다음 작가, 남은 매수를 정한다.
 */

export const WRITERS = Object.freeze([
  Object.freeze({ sheets: 3, name: '김중혁' }),
  Object.freeze({ sheets: 5, name: '김연수' }),
  Object.freeze({ sheets: 6, name: '헤밍웨이' }),
  Object.freeze({ sheets: 8, name: '성석제' }),
  Object.freeze({ sheets: 10, name: '이기호' }),
  Object.freeze({ sheets: 15, name: '장강명' }),
  Object.freeze({ sheets: 20, name: '무라카미 하루키' }),
  Object.freeze({ sheets: 25, name: '스티븐 킹' }),
]);

export const SCALE_MAX = 25;

export const round1 = (n) => Math.round(n * 10) / 10;

/** 매수 표기 — 정수면 소수점 생략, 아니면 소수 1자리 (달력 합계 행과 같음). */
export function fmtSheets(sheets) {
  const v = round1(sheets || 0);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** @returns {{ reached: object|null, next: object|null, remaining: number|null }} */
export function writerProgress(sheets) {
  const v = sheets || 0;
  let reached = null;
  let next = null;
  for (const w of WRITERS) {
    if (v >= w.sheets) reached = w;
    else { next = w; break; }
  }
  return { reached, next, remaining: next ? round1(next.sheets - v) : null };
}

/** 받침이 있으면 a, 없으면 b — josa('김중혁', '을', '를') → '을'. 한글이 아니면 b. */
export function josa(word, a, b) {
  const c = String(word || '').charCodeAt(String(word || '').length - 1) - 0xac00;
  return c >= 0 && c <= 11171 && c % 28 !== 0 ? a : b;
}

/**
 * 지금 쫓는 목표 — 다음 작가, 25매를 넘겼으면 내 최고 기록(오늘 이전 날들 중 최대 매수).
 * @param {number} sheets 오늘 매수
 * @param {number} best 오늘을 뺀 날짜별 매수의 최댓값 (없으면 0)
 * @returns {{ kind: 'writer'|'best'|'done', name?: string, sheets?: number,
 *             remaining?: number, reached: object|null, over?: number, isBest?: boolean }}
 *  - writer: 다음 작가까지 remaining 매
 *  - best:   25매를 넘겼고 내 최고(best)가 오늘보다 큼 → 내 최고까지 remaining 매
 *  - done:   더 쫓을 눈금 없음. isBest = 25매를 넘긴 기록이 전에 있었고 오늘이 그것을 넘음
 */
export function nextTarget(sheets, best = 0) {
  const v = sheets || 0;
  const { reached, next, remaining } = writerProgress(v);
  if (next) return { kind: 'writer', name: next.name, sheets: next.sheets, remaining, reached };
  if (best > v) return { kind: 'best', name: '내 최고', sheets: round1(best), remaining: round1(best - v), reached };
  return { kind: 'done', reached, over: round1(v - SCALE_MAX), isBest: best > SCALE_MAX };
}
