/**
 * 같은 행을 두 기기에서 따로 고쳤을 때 합치는 규칙 (순수 함수 — Dexie·Supabase 를 모른다).
 *
 *  base   이 기기가 고치기 시작할 때의 서버 내용 (행의 sync_base).
 *         null = 서버에 없던 새 행, undefined = 옛 버전 앱이 남긴 행이라 알 수 없음
 *  local  이 기기에서 고친 내용
 *  remote 지금 서버에 있는 내용
 *
 * 한쪽만 고친 칸은 고친 쪽을, 양쪽이 고친 칸은 나중에 고친 쪽을 쓴다.
 * 본문을 양쪽이 고쳤으면 밀려난 쪽을 돌려줘 새 글로 남기게 한다 — 쓴 글은 어느 쪽도 버리지 않는다.
 */

/** 서버 표의 컬럼. 여기 없는 칸은 올리지 않는다 (모르는 칸이 하나라도 섞이면 요청 전체가 PGRST204 로 거부된다). */
const COLUMNS = Object.freeze({
  entries: {
    fixed: ['id', 'owner_id', 'kind', 'kind_number', 'created_at'],
    editable: ['title', 'content', 'meta', 'is_shared', 'pinned', 'deleted_at'],
  },
  expenses: {
    // meta 는 문자 수집 서버와 점검 스크립트가 관리한다. 만들 때만 보내고 고칠 때는 건드리지 않는다.
    fixed: ['id', 'owner_id', 'source', 'sms_raw', 'received_at', 'meta', 'created_at'],
    editable: ['spent_at', 'amount_krw', 'foreign_amount', 'currency', 'merchant_raw', 'merchant', 'brand',
      'category', 'card', 'memo', 'merchant_url', 'installment_months', 'deleted_at'],
  },
  comments: {
    fixed: ['id', 'entry_id', 'author_id', 'created_at'],
    editable: ['body', 'deleted_at'],
  },
});
const FLAGS = new Set(['is_shared', 'pinned']);

/**
 * 바뀌지 않았어도 늘 함께 보내는 칸. 긴 글을 빼고 고치면 Postgres 가 그 칸을 Realtime 알림에서 생략하고,
 * 옛 버전 앱은 그런 알림을 받으면 본문을 지운다.
 */
const ALWAYS_SENT = Object.freeze({ entries: ['title', 'content'], comments: ['body'] });

const instant = (value) => (value ? Date.parse(value) : null);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

/** 표기만 다른 값은 같다고 본다: 'Z'/'+00:00', 0·1/false·true, jsonb 의 키 순서, null/undefined. */
export function sameValue(column, a, b) {
  if (FLAGS.has(column)) return !a === !b;
  if (column.endsWith('_at')) return instant(a) === instant(b);
  if (column === 'meta') return JSON.stringify(canonical(a ?? {})) === JSON.stringify(canonical(b ?? {}));
  return (a ?? null) === (b ?? null);
}

const HAS_SUB_MS = /\.\d{4,}/;

export function sameInstant(a, b) {
  return instant(a) === instant(b);
}

/** 마이크로초가 있는 서버 타임스탬프는 문자열까지 비교해 미세 차이를 놓치지 않는다. */
export function sameVersionStamp(a, b) {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (HAS_SUB_MS.test(a) || HAS_SUB_MS.test(b)) return a === b;
  return instant(a) === instant(b);
}

export function isOlder(a, b) {
  return instant(a) < instant(b);
}

/** sync_meta 스토어 키. */
export function syncMetaId(table, key) {
  return `${table}:${Array.isArray(key) ? key.join('|') : key}`;
}

/** 새 버전의 시각. 기기 시계가 늦어도 직전 버전보다 뒤로 둔다 — 버전의 앞뒤를 이 시각으로 가린다. */
export function nextStamp(previous) {
  return new Date(Math.max(Date.now(), (instant(previous) ?? 0) + 1)).toISOString();
}

/** Dexie 행 → 서버에 보내는 모양. */
export function serverRow(table, row) {
  const { fixed, editable } = COLUMNS[table];
  return Object.fromEntries([...fixed, ...editable, 'updated_at']
    .filter((column) => row[column] !== undefined)
    .map((column) => [column, FLAGS.has(column) ? Boolean(row[column]) : row[column]]));
}

/** 이 기기에서 고친 행의 저장본 + sync_meta 갱신분. 행 자체에는 pending_sync 만 둔다(구 번들 호환). */
export function prepareEdit(table, existing, existingMeta, next) {
  const cleanNext = { ...next, pending_sync: 1 };
  delete cleanNext.sync_base;
  delete cleanNext.sync_sent;
  const prevRev = existingMeta?.local_rev ?? 0;
  let syncBase;
  if (!existing) {
    syncBase = null;
  } else if (existing.pending_sync) {
    syncBase = existingMeta ? existingMeta.sync_base : existing.sync_base;
  } else {
    syncBase = serverRow(table, existing);
  }
  const meta = {
    id: syncMetaId(table, cleanNext.id),
    sync_base: syncBase,
    sync_sent: existingMeta?.sync_sent ?? existing?.sync_sent ?? [],
    local_rev: prevRev + 1,
  };
  return { row: cleanNext, meta };
}

/** 하위 호환 헬퍼 (순수 테스트용). */
export function markEdited(table, existing, next) {
  const { row, meta } = prepareEdit(table, existing, null, next);
  return { ...row, sync_base: meta.sync_base };
}

/** base 에서 바뀐 칸만 담은 수정 요청. 서버 쪽에서 따로 고친 칸을 옛 값으로 되돌리지 않는다. */
export function changesSince(table, base, row) {
  const sent = serverRow(table, row);
  const columns = COLUMNS[table].editable
    .filter((column) => ALWAYS_SENT[table]?.includes(column) || !sameValue(column, sent[column], base[column]));
  return Object.fromEntries([...columns, 'updated_at'].map((column) => [column, sent[column] ?? null]));
}

/** 서버 표의 칸이 빠짐없이 들어 있는가. */
export function isComplete(table, row) {
  const { fixed, editable } = COLUMNS[table];
  return [...fixed, ...editable].every((column) => column in row);
}

/** 고칠 수 있는 칸이 모두 같은가. */
export function sameContent(table, a, b) {
  return COLUMNS[table].editable.every((column) => sameValue(column, a[column], b[column]));
}

export function hasText(html) {
  return /<img\b/i.test(html ?? '') || String(html ?? '').replace(/<[^>]*>|&nbsp;|\s/g, '') !== '';
}

/** @returns {{ row: object, lost: object|null }} row = 합친 내용, lost = 본문이 밀려난 쪽 (따로 남길 글) */
export function mergeRow(table, base, local, remote) {
  const localIsLater = !isOlder(local.updated_at, remote.updated_at);
  const edited = (side, column) => !base || !sameValue(column, side[column], base[column]);
  const takesLocal = (column) => edited(local, column) && (localIsLater || !edited(remote, column));

  const row = { ...serverRow(table, remote), updated_at: (localIsLater ? local : remote).updated_at };
  for (const column of COLUMNS[table].editable) if (takesLocal(column)) row[column] = local[column];
  if (table !== 'entries') return { row, lost: null };

  // 분량 기록(meta)은 본문에 딸린 값이라 본문을 가져온 쪽을 따른다.
  const ownText = takesLocal('content') || (!edited(remote, 'content') && takesLocal('meta'));
  row.meta = (ownText ? local : remote).meta;

  // 지운 뒤에 더 쓴 글은 되살린다. 지우기 전에 쓴 글은 합친 채로 휴지통에 둔다.
  const wroteAfterDelete = [local, remote].some((side) => !side.deleted_at
    && (edited(side, 'content') || edited(side, 'title')) && isOlder(row.deleted_at, side.updated_at));
  if (row.deleted_at && wroteAfterDelete) row.deleted_at = null;

  const clash = edited(local, 'content') && edited(remote, 'content')
    && !sameValue('content', local.content, remote.content);
  const loser = localIsLater ? remote : local;
  return { row, lost: clash && hasText(loser.content) ? loser : null };
}

/** 밀려난 본문을 남기는 새 글. 원래 글 옆에 놓이도록 만든 날을 그대로 두고, 파트너·글자수 집계에서는 뺀다. */
export function copyOfLost(lost, { id, kindNumber, deletedAt = null }) {
  const base = serverRow('entries', lost);
  return {
    ...base,
    id,
    kind_number: kindNumber,
    title: [lost.title, '(다른 수정본)'].filter(Boolean).join(' '),
    // day_counts·ai_chars 는 복사하지 않아 분량 이중 집계를 막는다.
    meta: { conflict_of: lost.id },
    is_shared: 0,
    pinned: 0,
    deleted_at: deletedAt,
    pending_sync: 1,
  };
}
