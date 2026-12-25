/**
 * Dexie ↔ Supabase 동기화.
 *
 * 지키는 것:
 *  1. 이 기기에서 고친 행(pending_sync=1)은 서버에 반영된 것을 확인할 때까지 받은 내용으로 덮어쓰지 않는다.
 *  2. 올릴 때는 서버가 이 기기가 아는 버전(sync_meta.sync_base)일 때만 바꾼다. 다른 기기가 먼저 고쳤으면 합친 뒤 다시 올린다.
 *  3. 같은 글의 본문을 두 기기가 따로 고쳤으면 밀려난 본문을 비공개 새 글로 남긴다 (규칙은 merge.js).
 *  4. 동기화 메타(sync_base·sync_sent·local_rev)는 별도 스토어(sync_meta)에 두어 구 번들 탭의 PGRST204 를 막는다.
 */
import { supabase } from '../services/supabase.js';
import {
  changesSince, isComplete, isOlder, mergeRow, nextStamp,
  sameContent, sameInstant, sameVersionStamp, serverRow, syncMetaId,
} from './merge.js';
import { keepLostText } from './queries.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMANENT_PG_CODES = new Set(['23514', '22P02', 'PGRST204']);

/** devSeed 예시 글의 id(entry-fixture-… 등)는 서버의 uuid 컬럼에 넣을 수 없다. */
export function isValidUuid(id) {
  return typeof id === 'string' && UUID_RE.test(id);
}

/** 오류 → 읽을 수 있는 문자열. 객체를 그대로 찍으면 `[object Object]` 로만 보이는 환경이 있다. */
export function formatError(e) {
  if (e == null) return '(no error)';
  if (typeof e === 'string') return e;
  if (typeof e.message === 'string') {
    const parts = [e.message];
    if (e.code) parts.push(`code=${e.code}`);
    if (e.hint) parts.push(`hint=${e.hint}`);
    return parts.join(' · ');
  }
  try { return JSON.stringify(e); } catch (_) { return String(e); }
}

const isMine = (row, userId) => (row.owner_id ?? row.author_id) === userId;

function storesWithMeta(db, store) {
  return db.sync_meta ? [store, db.sync_meta] : [store];
}

/**
 * Dexie 스토어 ↔ Supabase 표.
 *  - filterColumn : 본인 행만 받을 때 쓰는 컬럼. null = RLS 가 본인 + 파트너 공유분을 가려 준다
 *  - key          : 기본키
 *  - live         : Realtime 으로 받는 이벤트
 *  - versioned    : updated_at 이 버전인 표. 앱에 돌아왔을 때 바뀐 행만 받는다
 *  - pushed       : 이 앱이 고쳐서 올리는 표 (pending_sync 색인이 있다)
 *  - grows        : 줄어들지 않는 값. 더 작은 값은 옛것으로 본다
 *  - prune        : 서버가 더는 주지 않을 때 이 기기에서도 지울 행
 */
export const TABLE_MAP = Object.freeze([
  {
    dexie: 'entries', supabase: 'today_entries', filterColumn: null, live: '*', versioned: true, pushed: true,
    // 공유를 풀었거나 지운 파트너 글. 본인 글은 서버에 없다는 이유로 지우지 않는다.
    prune: (row, userId) => !isMine(row, userId),
  },
  { dexie: 'expenses', supabase: 'today_expenses', filterColumn: 'owner_id', live: '*', versioned: true, pushed: true },
  // 가맹점 분류 규칙 — 문자 수집 서버(sms-card-ingest)가 user 규칙을 읽어 새 문자에 적용한다.
  { dexie: 'merchant_rules', supabase: 'today_merchant_rules', filterColumn: null, pushed: true },
  { dexie: 'comments', supabase: 'today_comments', filterColumn: null, live: '*', versioned: true, pushed: true },
  // 알림은 서버 트리거가 만든다. 앱은 read_at 만 고친다.
  { dexie: 'notifications', supabase: 'today_notifications', filterColumn: 'recipient_id', live: 'INSERT', pushed: true },
  { dexie: 'reactions', supabase: 'today_reactions', filterColumn: null, live: '*', pushed: true, prune: () => true },
  // 사용자별 분류 설정 — 관리 화면이 서버에 먼저 쓴다.
  { dexie: 'user_categories', supabase: 'today_user_categories', filterColumn: 'user_id', live: '*', key: ['user_id', 'id'] },
  { dexie: 'user_brand_categories', supabase: 'today_user_brand_categories', filterColumn: 'user_id', live: '*', key: ['user_id', 'brand'] },
  { dexie: 'user_merchant_aliases', supabase: 'today_user_merchant_aliases', filterColumn: 'user_id', live: '*', key: ['user_id', 'merchant_pattern'] },
  // 글쓰기 시간 — 기기마다 하루 한 행. 초는 늘기만 한다.
  {
    dexie: 'writing_time', supabase: 'today_writing_time', filterColumn: 'user_id', live: '*', pushed: true,
    key: ['user_id', 'day', 'device_id'], grows: 'seconds',
  },
].map((mapping) => Object.freeze({ key: ['id'], ...mapping })));

function keyOf(mapping, row) {
  return mapping.key.length === 1 ? row[mapping.key[0]] : mapping.key.map((column) => row[column]);
}

/** 서버 행 → Dexie 행. 색인할 수 있게 boolean 을 0/1 로 바꾼다. */
function toLocal(mapping, row) {
  const local = mapping.pushed ? { ...row, pending_sync: 0 } : { ...row };
  if (mapping.dexie === 'entries') {
    local.is_shared = row.is_shared ? 1 : 0;
    local.pinned = row.pinned ? 1 : 0;
  }
  return local;
}

let _userId = null; // 동기화 중인 사용자. null = 멈춤
let _onPulled = null;
let _pulled = false; // 이번 실행에서 전체를 한 번 받았는가
let _resyncing = null;
let _subscribedOnce = false;

/** 로그인이 살아 있는가. 만료되면 서버는 오류 대신 0행을 주므로, 받은 목록이나 지운 결과를 믿기 전에 확인한다. */
async function signedIn(userId) {
  if (!supabase?.auth?.getSession) return Boolean(userId);
  const { data } = await supabase.auth.getSession();
  return Boolean(userId) && data?.session?.user?.id === userId;
}

// ═══════════════════════════════════════════════════════════════════════════
// 받기
// ═══════════════════════════════════════════════════════════════════════════

const PULL_PAGE_SIZE = 1000; // Supabase REST 가 한 번에 주는 최대 행 수
const IDS_PER_REQUEST = 100; // URL 길이 제한

async function fetchAll(mapping, userId, columns) {
  const rows = [];
  for (;;) {
    let query = supabase.from(mapping.supabase).select(columns);
    if (mapping.filterColumn && query.eq) query = query.eq(mapping.filterColumn, userId);
    if (query.order) {
      for (const column of mapping.key) query = query.order(column);
    }
    const { data, error } = await query.range(rows.length, rows.length + PULL_PAGE_SIZE - 1);
    if (error) throw error;
    const chunk = data || [];
    rows.push(...chunk);
    if (chunk.length < PULL_PAGE_SIZE) return rows;
  }
}

async function fetchByIds(mapping, ids) {
  const rows = [];
  for (let from = 0; from < ids.length; from += IDS_PER_REQUEST) {
    const { data, error } = await supabase.from(mapping.supabase).select('*')
      .in('id', ids.slice(from, from + IDS_PER_REQUEST));
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

async function fetchRow(mapping, id) {
  const { data, error } = await supabase.from(mapping.supabase).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * 한 테이블 받기. changedOnly = 버전 목록을 견줘 바뀐 행만 받는다.
 *
 * 아직 올리지 못한 행과, 받는 사이 이 기기에서 바뀐 행은 그대로 둔다 (받은 내용이 더 옛것일 수 있다).
 */
export async function pullTable(mapping, db, userId, { changedOnly = false } = {}) {
  if (!supabase) return { table: mapping.dexie, status: 'skipped', reason: 'no_supabase' };
  if (!db) return { table: mapping.dexie, status: 'skipped', reason: 'no_db' };
  if (!userId) return { table: mapping.dexie, status: 'skipped', reason: 'no_user' };
  const store = db[mapping.dexie];
  if (!store) return { table: mapping.dexie, status: 'skipped', reason: 'no_store' };

  const slot = (row) => String(keyOf(mapping, row));
  const hasRealDexie = typeof db.transaction === 'function' && typeof store.toArray === 'function';

  try {
    if (!hasRealDexie) {
      // 단위 테스트의 경량 mock store (bulkPut 만 제공) 호환.
      const listed = await fetchAll(mapping, userId, '*');
      if (listed.length) await store.bulkPut(listed.map((r) => toLocal(mapping, r)));
      return { table: mapping.dexie, status: 'ok', count: listed.length };
    }

    const readLocals = async () => new Map((await store.toArray()).map((row) => [slot(row), row]));
    const before = await readLocals();
    const byVersion = changedOnly && mapping.versioned;
    const listed = await fetchAll(mapping, userId, byVersion ? 'id,updated_at' : '*');
    const rows = byVersion
      ? await fetchByIds(
          mapping,
          listed.filter(({ id, updated_at }) => !sameVersionStamp(before.get(id)?.updated_at, updated_at))
            .map(({ id }) => id),
        )
      : listed;

    // prune 은 받기 전·후 세션이 모두 살아 있고, entries 전체가 빈 응답이 아닐 때만 수행 (F6).
    const canPrune = Boolean(mapping.prune)
      && !(mapping.dexie === 'entries' && listed.length === 0)
      && (await signedIn(userId));

    const prunedPartnerEntryIds = [];
    const txStores = canPrune && mapping.dexie === 'entries'
      ? [store, db.comments, db.reactions].filter(Boolean)
      : [store];

    await db.transaction('rw', txStores, async () => {
      const locals = await readLocals();
      const untouched = (key) => {
        const [old, now] = [before.get(key), locals.get(key)];
        if (old?.pending_sync || now?.pending_sync) return false;
        if (!old !== !now) return false;
        if (old?.updated_at !== now?.updated_at) return false;
        if (mapping.dexie === 'notifications' && old?.read_at !== now?.read_at) return false;
        return true;
      };
      const writes = [];
      for (const row of rows) {
        const key = slot(row);
        const local = locals.get(key);
        if (!untouched(key)) continue;
        if (mapping.grows && local?.[mapping.grows] > row[mapping.grows]) continue;
        // 알림: 이 기기에서 이미 읽은 항목을 서버의 옛 미읽음 상태로 되돌리지 않는다.
        if (mapping.dexie === 'notifications' && local?.read_at && !row.read_at) continue;
        // 서버보다 새로운데 올릴 표시가 없다 = 옛 버전 앱이 올리기 전에 닫혔다. 덮어쓰지 말고 올릴 대상으로 바꾼다.
        if (mapping.versioned && local && isOlder(row.updated_at, local.updated_at)) {
          if (isMine(row, userId)) writes.push({ ...local, pending_sync: 1 });
          continue;
        }
        writes.push(toLocal(mapping, row));
      }
      if (writes.length) await store.bulkPut(writes);

      if (canPrune) {
        const alive = new Set(listed.map(slot));
        const toDelete = [...locals.values()]
          .filter((row) => !alive.has(slot(row)) && untouched(slot(row)) && mapping.prune(row, userId));
        if (toDelete.length) {
          await store.bulkDelete(toDelete.map((row) => keyOf(mapping, row)));
          if (mapping.dexie === 'entries') {
            for (const row of toDelete) prunedPartnerEntryIds.push(row.id);
            if (db.comments) {
              const orphanedComments = await db.comments.where('entry_id').anyOf(prunedPartnerEntryIds).toArray();
              const commentIds = orphanedComments.filter((c) => !c.pending_sync).map((c) => c.id);
              if (commentIds.length) await db.comments.bulkDelete(commentIds);
              if (db.reactions && commentIds.length) {
                const cReacts = await db.reactions.where('comment_id').anyOf(commentIds).toArray();
                const cReactIds = cReacts.filter((r) => !r.pending_sync).map((r) => r.id);
                if (cReactIds.length) await db.reactions.bulkDelete(cReactIds);
              }
            }
            if (db.reactions) {
              const eReacts = await db.reactions.where('entry_id').anyOf(prunedPartnerEntryIds).toArray();
              const eReactIds = eReacts.filter((r) => !r.pending_sync).map((r) => r.id);
              if (eReactIds.length) await db.reactions.bulkDelete(eReactIds);
            }
          }
        }
      }
    });

    // 공유 해제·삭제된 파트너 글이 화면에 열려 있으면 닫히도록 알린다.
    for (const id of prunedPartnerEntryIds) {
      announce({ table: 'today_entries', eventType: 'DELETE', old: { id }, applied: true });
    }
    return { table: mapping.dexie, status: 'ok', count: rows.length };
  } catch (e) {
    console.warn(`[sync] ${mapping.supabase} 받기 실패:`, formatError(e));
    return { table: mapping.dexie, status: 'error', error: e };
  }
}

/** 모든 테이블 받기. 일부가 실패해도 나머지는 반영한다. */
export async function pullAll(db, userId, options) {
  if (!supabase) return { ok: false, reason: 'no_supabase', results: [], failed: 0 };
  if (!db || !userId) return { ok: false, reason: 'preconditions', results: [], failed: 0 };
  if (!(await signedIn(userId))) return { ok: false, reason: 'no_session', results: [], failed: 0 };
  const results = await Promise.all(TABLE_MAP.map((m) => pullTable(m, db, userId, options)));
  const failed = results.filter((r) => r.status === 'error').length;
  return { ok: failed === 0, results, failed };
}

/**
 * 옛 버전 앱에서 새 글을 저장하자마자 앱이 닫히면, 그 글은 올리지 못했다는 표시도 없이 이 기기에만 남았다.
 * 전체를 받은 뒤에도 이 기기에서 만든 모양 그대로면 (서버가 준 행에는 pending_sync 가 있다) 올릴 대상으로 바꾼다.
 */
async function rescueUnsentEntries(db, userId) {
  if (typeof db.transaction !== 'function' || !db.entries?.filter) return;
  await db.transaction('rw', storesWithMeta(db, db.entries), async () => {
    const rescued = await db.entries
      .filter((row) => row.pending_sync === undefined && isMine(row, userId))
      .toArray();
    for (const row of rescued) {
      await db.entries.update(row.id, { pending_sync: 1 });
      if (db.sync_meta) {
        const metaKey = syncMetaId('entries', row.id);
        const cur = await db.sync_meta.get(metaKey);
        if (!cur) {
          await db.sync_meta.put({ id: metaKey, sync_base: null, sync_sent: [], local_rev: 1 });
        }
      }
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 올리기
// ═══════════════════════════════════════════════════════════════════════════

export const UPLOAD_DEBOUNCE_MS = 800;
const MAX_REBASES = 4;
const MAX_SENT = 20;

const _timers = new Map(); // `${table}:${key}` → { timer, send }
const _running = new Map(); // `${table}:${key}` → 진행 중인 업로드

/** 고친 행을 잠시 뒤 올린다. 잇단 수정은 마지막 내용 한 번만 보낸다. */
export function queueUpload(table, key, db = globalThis.todayDB) {
  if (!key) return;
  const slot = `${table}:${key}`;
  const send = () => {
    _timers.delete(slot);
    return upload(table, key, db);
  };
  clearTimeout(_timers.get(slot)?.timer);
  _timers.set(slot, { timer: setTimeout(send, UPLOAD_DEBOUNCE_MS), send });
}

/** 기다리던 업로드를 지금 보낸다 — 앱이 뒤로 가거나 닫힐 때. */
export function flushUploads() {
  const waiting = [..._timers.values()];
  clearUploadTimers();
  return Promise.all(waiting.map(({ send }) => send()));
}

function clearUploadTimers() {
  for (const { timer } of _timers.values()) clearTimeout(timer);
  _timers.clear();
}

async function pendingKeysOf(db, mapping) {
  const store = db[mapping.dexie];
  if (!store) return [];
  try {
    if (store.where && mapping.pushed) {
      return await store.where('pending_sync').equals(1).primaryKeys();
    }
  } catch (_) {
    // v9 구 스키마의 notifications 등 색인이 없는 경우 filter 로 fallback
  }
  if (store.filter) {
    return await store.filter((row) => row.pending_sync === 1).primaryKeys();
  }
  return [];
}

/** 올리지 못하고 남은 행을 의존 순서(entries → comments → reactions → 나머지)로 올린다. */
export async function flushPending(db = globalThis.todayDB) {
  if (!supabase || !db) return [];
  const results = [];
  const flushOneTable = async (dexieName) => {
    const mapping = TABLE_MAP.find((m) => m.dexie === dexieName);
    if (!mapping) return [];
    const keys = await pendingKeysOf(db, mapping);
    return Promise.all(keys.map((key) => upload(dexieName, key, db)));
  };
  // 1) entries 먼저 (신규 글·공유 전환이 완료돼야 댓글·반응 RLS 를 통과)
  results.push(...(await flushOneTable('entries')));
  // 2) comments 다음 (신규 댓글이 완료돼야 댓글 반응 RLS 를 통과)
  results.push(...(await flushOneTable('comments')));
  // 3) reactions 다음
  results.push(...(await flushOneTable('reactions')));
  // 4) 나머지 테이블은 독립적이므로 병렬
  const rest = ['expenses', 'merchant_rules', 'writing_time', 'notifications'];
  const restResults = await Promise.all(rest.map((name) => flushOneTable(name)));
  for (const chunk of restResults) results.push(...chunk);
  return results;
}

/**
 * 한 행을 지금 올린다. 같은 행은 한 번에 하나씩 올린다.
 * 실패하면 행이 pending 으로 남고, 일시 오류일 때만 간격을 늘려 가며 다시 시도한다.
 * @returns {{ key, status: 'ok'|'skipped'|'error', reason?, permanent?, error? }}
 */
export async function upload(table, key, db = globalThis.todayDB) {
  if (!supabase) return { key, status: 'skipped', reason: 'no_supabase' };
  if (!db) return { key, status: 'skipped', reason: 'no_db' };
  const slot = `${table}:${key}`;
  while (_running.has(slot)) await _running.get(slot);
  const mapping = TABLE_MAP.find((m) => m.dexie === table);
  if (!mapping || !SENDERS[table]) return { key, status: 'skipped', reason: 'unknown_table' };
  const run = sendRow(mapping, db, key).then(
    (reason) => ({ key, status: 'ok', ...(reason && { reason }) }),
    (error) => {
      const permanent = Boolean(error?.code && PERMANENT_PG_CODES.has(error.code));
      console.warn(`[sync] ${mapping.supabase} 올리기 실패${permanent ? ' (영구)' : ''}:`, formatError(error));
      if (!permanent) scheduleRetry();
      return { key, status: 'error', permanent, error };
    },
  );
  _running.set(slot, run);
  const result = await run;
  _running.delete(slot);
  return result;
}

/** @returns 평소와 다르게 끝났으면 그 까닭. 올리지 못했으면 던진다. */
async function sendRow(mapping, db, key) {
  const store = db[mapping.dexie];
  const row = await store.get(key);
  if (!row?.pending_sync) return 'nothing_to_send';
  if ([row.id, row.entry_id, row.comment_id].some((id) => id != null && !isValidUuid(id))) {
    await store.update(key, { pending_sync: 0 });
    if (db.sync_meta) await db.sync_meta.delete(syncMetaId(mapping.dexie, key));
    return 'non_uuid_local_only';
  }
  if (!(await signedIn(_userId))) throw new Error('로그인이 확인되지 않아 올리지 않음');
  await sendParents(db, row);
  try {
    return await SENDERS[mapping.dexie](mapping, db, key);
  } catch (error) {
    if (error?.code !== '42501' || mapping.dexie !== 'comments') throw error;
    // 부모 글이 아직 서버에 올라가지 않은 상태이거나 세션이 끊겼으면 버리지 않고 대기 유지.
    const parent = row.entry_id ? await db.entries?.get(row.entry_id) : null;
    if (parent?.pending_sync || !(await signedIn(_userId))) throw error;
    // 글이 지워졌거나 공유가 풀려 서버가 받지 않는 댓글. 다시 보내도 같으므로 이 기기에만 남긴다.
    await store.update(key, { pending_sync: 0 });
    if (db.sync_meta) await db.sync_meta.delete(syncMetaId('comments', key));
    return 'refused';
  }
}

/** 댓글·반응은 달린 글·댓글이 서버에 반영돼 있어야 받아 준다 (신규 또는 공유 전환 포함). */
async function sendParents(db, row) {
  for (const [table, id] of [['entries', row.entry_id], ['comments', row.comment_id]]) {
    const parent = id && await db[table]?.get(id);
    if (parent?.pending_sync) await uploadOrThrow(table, id, db);
  }
}

async function uploadOrThrow(table, key, db) {
  const { status, error } = await upload(table, key, db);
  if (status === 'error') throw error;
}

/** updated_at 으로 버전을 가리는 행 (글·가계부·댓글). */
async function sendVersioned(mapping, db, id) {
  const store = db[mapping.dexie];
  if (mapping.dexie === 'entries') await sendKeptCopies(db, id);
  let onServer = true;
  for (let attempt = 0; attempt < MAX_REBASES; attempt += 1) {
    const taken = await takeForUpload(mapping.dexie, db, id);
    if (!taken) return null;
    const written = await writeVersion(mapping, taken.row, taken.meta, onServer);
    if (written.ok) {
      await settle(mapping, db, taken.row, taken.meta, written.serverUpdatedAt);
      return null;
    }
    const remote = await fetchRow(mapping, id);
    onServer = Boolean(remote);
    if (!remote) {
      if (!(await isSameMessage(mapping, taken.row))) continue;
      await db.transaction('rw', storesWithMeta(db, store), async () => {
        await store.delete(id);
        if (db.sync_meta) await db.sync_meta.delete(syncMetaId(mapping.dexie, id));
      });
      return 'duplicate';
    }
    if (!isMine(remote, _userId)) {
      await db.transaction('rw', storesWithMeta(db, store), async () => {
        await store.put(toLocal(mapping, remote));
        if (db.sync_meta) await db.sync_meta.delete(syncMetaId(mapping.dexie, id));
      });
      return 'not_mine';
    }
    await rebase(mapping, db, id, remote);
  }
  throw new Error(`다른 기기의 수정과 계속 겹쳐 올리지 못함 (${id})`);
}

/** 밀려난 본문의 사본부터 올린다. 원래 글을 덮어쓴 뒤에 사본을 잃는 일이 없게 한다. */
async function sendKeptCopies(db, id) {
  const copies = await db.entries.where('pending_sync').equals(1)
    .filter((row) => row.meta?.conflict_of === id).primaryKeys();
  for (const copy of copies) await uploadOrThrow('entries', copy, db);
}

/** 보낼 내용과 sync_meta 를 꺼낸다. 응답을 받지 못해도 나중에 알아볼 수 있게 보내기 전에 버전을 적어 둔다. */
function takeForUpload(table, db, id) {
  const store = db[table];
  const metaKey = syncMetaId(table, id);
  return db.transaction('rw', storesWithMeta(db, store), async () => {
    const row = await store.get(id);
    if (!row?.pending_sync) return null;
    let meta = db.sync_meta ? await db.sync_meta.get(metaKey) : null;
    if (!meta) {
      // 옛 버전 앱이 남긴 행 또는 테스트에서 직접 put 한 행.
      meta = {
        id: metaKey,
        sync_base: 'sync_base' in row ? row.sync_base : undefined,
        sync_sent: Array.isArray(row.sync_sent) ? [...row.sync_sent] : [],
        local_rev: 0,
      };
    }
    const sent = meta.sync_sent ?? [];
    if (!sent.includes(row.updated_at)) {
      meta = { ...meta, sync_sent: [...sent, row.updated_at].slice(-MAX_SENT) };
      if (db.sync_meta) await db.sync_meta.put(meta);
    }
    return { row, meta };
  });
}

/** @returns {{ ok: boolean, serverUpdatedAt?: string }} */
async function writeVersion(mapping, row, meta, onServer) {
  const table = supabase.from(mapping.supabase);
  if (onServer && meta.sync_base === undefined) return { ok: false }; // 기준 버전을 모른다 — 서버 내용부터 견준다
  if (onServer && meta.sync_base) {
    const { data, error } = await table.update(changesSince(mapping.dexie, meta.sync_base, row))
      .eq('id', row.id).eq('updated_at', meta.sync_base.updated_at).select('id,updated_at');
    if (error) throw error;
    if (!data || data.length !== 1) return { ok: false };
    return { ok: true, serverUpdatedAt: data[0].updated_at || row.updated_at };
  }
  const { error } = await table.insert(serverRow(mapping.dexie, row));
  if (error && error.code !== '23505') throw error;
  if (error) return { ok: false };
  return { ok: true, serverUpdatedAt: row.updated_at };
}

/** 서버에 반영된 버전을 확정한다. local_rev 로 비교해 보내는 사이 더 고쳤으면 그 수정만 남긴다. */
async function settle(mapping, db, sentRow, sentMeta, serverUpdatedAt) {
  const store = db[mapping.dexie];
  const metaKey = syncMetaId(mapping.dexie, sentRow.id);
  await db.transaction('rw', storesWithMeta(db, store), async () => {
    const row = await store.get(sentRow.id);
    if (!row?.pending_sync) return;
    const curMeta = db.sync_meta ? await db.sync_meta.get(metaKey) : null;
    const sameRev = curMeta
      ? curMeta.local_rev === sentMeta.local_rev
      : row.updated_at === sentRow.updated_at;
    if (sameRev) {
      await store.update(row.id, { pending_sync: 0 });
      if (db.sync_meta) await db.sync_meta.delete(metaKey);
    } else {
      const nextBase = { ...serverRow(mapping.dexie, sentRow), updated_at: serverUpdatedAt || sentRow.updated_at };
      if (db.sync_meta) {
        await db.sync_meta.put({
          id: metaKey,
          sync_base: nextBase,
          sync_sent: [],
          local_rev: curMeta?.local_rev ?? (sentMeta.local_rev + 1),
        });
      }
      queueUpload(mapping.dexie, row.id, db);
    }
  });
}

/** 서버에 다른 버전이 있다 — 그 위에 이 기기의 수정을 다시 얹는다. */
async function rebase(mapping, db, id, remote) {
  const table = mapping.dexie;
  const store = db[table];
  const metaKey = syncMetaId(table, id);
  let merged = null;
  let copy = null;
  await db.transaction('rw', storesWithMeta(db, store), async () => {
    const local = await store.get(id);
    if (!local?.pending_sync) return;
    const curMeta = db.sync_meta ? await db.sync_meta.get(metaKey) : null;
    const sentList = curMeta?.sync_sent ?? local.sync_sent ?? [];
    const base = curMeta ? curMeta.sync_base : local.sync_base;
    // 응답을 못 받았을 뿐 이 기기가 보낸 내용이면 그것이 곧 기준이다.
    const ours = sentList.some((stamp) => sameInstant(stamp, remote.updated_at));
    const { row, lost } = mergeRow(table, ours ? remote : base, local, remote);
    if (lost) copy = await keepLostText(lost, { db, deletedAt: row.deleted_at });
    if (sameContent(table, row, remote)) {
      merged = toLocal(mapping, remote);
      await store.put(merged);
      if (db.sync_meta) await db.sync_meta.delete(metaKey);
    } else {
      merged = { ...toLocal(mapping, row), pending_sync: 1 };
      if (!isOlder(remote.updated_at, row.updated_at)) merged.updated_at = nextStamp(remote.updated_at);
      await store.put(merged);
      if (db.sync_meta) {
        await db.sync_meta.put({
          id: metaKey,
          sync_base: serverRow(table, remote),
          sync_sent: [],
          local_rev: (curMeta?.local_rev ?? 0) + 1,
        });
      }
    }
  });
  if (merged) announce({ table: mapping.supabase, eventType: 'UPDATE', new: merged, applied: true });
  if (copy) {
    announceCopy(copy);
    await uploadOrThrow(table, copy.id, db);
  }
}

/** 같은 문자를 서버가 이미 받아 두었는가. (owner_id, sms_raw, spent_at) 이 같으면 서버는 두 번째를 거부한다. */
async function isSameMessage(mapping, row) {
  if (mapping.dexie !== 'expenses' || !row.sms_raw) return false;
  const { data, error } = await supabase.from(mapping.supabase).select('id')
    .eq('owner_id', row.owner_id).eq('sms_raw', row.sms_raw).eq('spent_at', row.spent_at).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function sendRule(mapping, db, id) {
  const row = await db.merchant_rules.get(id);
  if (!row) return 'gone';
  const { user_id, scope, pattern, brand, category, priority, updated_at } = row;
  const { error } = await supabase.from(mapping.supabase)
    .upsert({ id, user_id, scope, pattern, brand, category, priority, updated_at }, { onConflict: 'id' });
  if (error) throw error;
  await clearPendingIf(db.merchant_rules, id, (now) => now.updated_at === updated_at);
}

async function sendReaction(mapping, db, id) {
  const store = db.reactions;
  const row = await store.get(id);
  if (!row) return 'gone';
  const { entry_id, comment_id, author_id, emoji, created_at, removed } = row;
  const table = supabase.from(mapping.supabase);
  if (removed) {
    const { error } = await table.delete().eq('id', id);
    if (error) throw error;
    await db.transaction('rw', store, async () => {
      if ((await store.get(id))?.removed) await store.delete(id);
    });
    return;
  }
  const { error } = await table.insert({ id, entry_id, comment_id, author_id, emoji, created_at });
  if (error) {
    // 42501 은 세션이 살아 있을 때만 영구 거절(삭제/공유 해제)로 본다. 세션이 끊겼으면 대기 유지.
    if (error.code === '42501' && !(await signedIn(_userId))) throw error;
    if (!['23505', '42501'].includes(error.code)) throw error;
    if (!(await fetchRow(mapping, id))) {
      await store.delete(id);
      return 'refused';
    }
  }
  await clearPendingIf(store, id, (now) => !now.removed);
}

/** key = [user_id, day, device_id]. 서버 트리거가 seconds 감소를 막는다. */
async function sendWritingTime(mapping, db, key) {
  const row = await db.writing_time.get(key);
  if (!row) return 'gone';
  const { user_id, day, device_id, seconds } = row;
  const { error } = await supabase.from(mapping.supabase)
    .upsert({ user_id, day, device_id, seconds }, { onConflict: 'user_id,day,device_id' });
  if (error) throw error;
  await clearPendingIf(db.writing_time, key, (now) => now.seconds === seconds);
}

async function sendReadAt(mapping, db, id) {
  const row = await db.notifications.get(id);
  if (!row) return 'gone';
  const { read_at } = row;
  const { error } = await supabase.from(mapping.supabase).update({ read_at }).eq('id', id);
  if (error) throw error;
  await clearPendingIf(db.notifications, id, () => true);
}

/** 올리는 사이 다시 바뀌지 않았을 때만 pending 을 끈다. 확인과 해제를 한 트랜잭션으로 묶는다. */
function clearPendingIf(store, key, unchanged) {
  return store.db.transaction('rw', store, async () => {
    const now = await store.get(key);
    if (now && unchanged(now)) await store.update(key, { pending_sync: 0 });
  });
}

const SENDERS = Object.freeze({
  entries: sendVersioned,
  expenses: sendVersioned,
  comments: sendVersioned,
  merchant_rules: sendRule,
  reactions: sendReaction,
  writing_time: sendWritingTime,
  notifications: sendReadAt,
});

// ═══════════════════════════════════════════════════════════════════════════
// Realtime
// ═══════════════════════════════════════════════════════════════════════════

let _channel = null;
const _listeners = new Set();

export function startRealtime() {
  if (!supabase) return { ok: false, reason: 'no_supabase' };
  if (_channel) return { ok: true, reason: 'already_subscribed' };
  _channel = supabase.channel('today_realtime');
  for (const mapping of TABLE_MAP) {
    if (!mapping.live) continue;
    _channel.on('postgres_changes', { event: mapping.live, schema: 'public', table: mapping.supabase },
      (payload) => handleServerChange(mapping, payload));
  }
  _subscribedOnce = false;
  _channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') {
      // 끊겼다 다시 붙었거나, 최초 받기가 구독 완료보다 먼저 끝났으면 그 사이 변경을 메운다 (F4).
      if (_subscribedOnce || _pulled) resync();
      _subscribedOnce = true;
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      console.warn('[sync] realtime status:', status);
    }
  });
  return { ok: true };
}

/** 알림을 Dexie 에 반영한 뒤 화면에 알린다. 리스너가 읽는 Dexie 는 이미 새 내용이다. */
async function handleServerChange(mapping, payload) {
  const store = globalThis.todayDB?.[mapping.dexie];
  if (!store) return;
  try {
    let applied = false;
    let effectiveRow = payload.new;
    if (payload.eventType === 'DELETE') {
      applied = await applyDelete(mapping, store, payload.old);
    } else {
      const res = await applyRow(mapping, store, payload.new);
      applied = res.applied;
      if (res.row) effectiveRow = res.row;
    }
    announce({ ...payload, new: effectiveRow, applied });
  } catch (e) {
    console.error(`[sync] realtime ${mapping.supabase} 반영 실패:`, formatError(e));
    scheduleRetry(); // 이 알림은 다시 오지 않는다 — 다음 받기에서 채운다
  }
}

function applyDelete(mapping, store, old) {
  if (!old) return false;
  const key = keyOf(mapping, old);
  return store.db.transaction('rw', store, async () => {
    const local = await store.get(key);
    if (!local || local.pending_sync) return false;
    await store.delete(key);
    return true;
  });
}

async function applyRow(mapping, store, incoming) {
  if (!incoming) return { applied: false, row: null };
  // 긴 칸을 그대로 둔 수정은 알림에 그 칸이 빠져 온다(TOAST). 빈 글로 덮어쓰지 않도록 서버에서 다시 읽는다.
  const row = !mapping.versioned || isComplete(mapping.dexie, incoming)
    ? incoming
    : await fetchRow(mapping, incoming.id);
  if (!row) return { applied: false, row: null };
  const localRow = toLocal(mapping, row);
  const applied = await store.db.transaction('rw', store, async () => {
    const local = await store.get(keyOf(mapping, row));
    if (local && (local.pending_sync || isStale(mapping, local, row))) return false;
    await store.put(localRow);
    return true;
  });
  return { applied, row: localRow };
}

/** 늦게 도착한 옛 알림인가. updated_at 이 없는 표(알림·반응)는 만들어진 뒤 바뀌지 않으므로 이미 있으면 옛것이다. */
function isStale(mapping, local, row) {
  if (mapping.grows) return local[mapping.grows] > row[mapping.grows];
  if (mapping.dexie === 'notifications' && local.read_at && !row.read_at) return true;
  return !row.updated_at || isOlder(row.updated_at, local.updated_at);
}

function announce(event) {
  for (const listener of _listeners) {
    try { listener(event); } catch (e) { console.error('[sync] listener 실패:', formatError(e)); }
  }
}

/** 밀려난 본문을 새 글로 남겼음을 화면에 알린다 (queries.js 의 저장도 부른다). */
export function announceCopy(copy) {
  announce({ table: 'today_entries', eventType: 'INSERT', new: copy, applied: true, conflict: true });
}

/** 데이터가 바뀔 때 부를 함수 등록. 반환: 해제 함수. */
export function onRealtimeChange(listener) {
  _listeners.add(listener);
  return () => _listeners.delete(listener);
}

/** Realtime 채널만 닫는다 — UI 리스너는 유지해 재구독 시 유실을 막는다 (F4). */
export function stopRealtime() {
  if (!_channel) return;
  try {
    supabase?.removeChannel(_channel);
  } catch (e) {
    console.error('[sync] removeChannel 실패:', formatError(e));
  }
  _channel = null;
  _subscribedOnce = false;
}

// ═══════════════════════════════════════════════════════════════════════════
// 시작 · 복귀 · 재시도 · 종료
// ═══════════════════════════════════════════════════════════════════════════

const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 300_000];
const _retry = { timer: null, count: 0 };

/**
 * 동기화 시작 (로그인마다 한 번). 구독을 먼저 걸어 받는 사이의 변경도 놓치지 않는다.
 * onPulled = 서버 내용을 받을 때마다 부를 함수 (화면 갱신).
 */
export async function startSync(user, { onPulled } = {}) {
  if (!user?.id) return { ok: false, reason: 'no_user' };
  if (!globalThis.todayDB) {
    console.warn('[sync] globalThis.todayDB 없음 — startSync 무시');
    return { ok: false, reason: 'no_db' };
  }
  if (_userId) return { ok: true, reason: 'already_active' };
  _userId = user.id;
  _onPulled = onPulled ?? null;
  startRealtime();
  return resync();
}

/** 서버에서 바뀐 것을 받고 못 올린 것을 올린다 — 시작할 때, 앱에 돌아왔을 때, 연결이 돌아왔을 때. */
export function resync() {
  if (!_userId) return Promise.resolve({ ok: false, reason: 'inactive' });
  if (!_resyncing) {
    const run = resyncOnce(_userId, globalThis.todayDB).finally(() => {
      if (_resyncing === run) _resyncing = null;
    });
    _resyncing = run;
  }
  return _resyncing;
}

async function resyncOnce(userId, db) {
  const result = await pullAll(db, userId, { changedOnly: _pulled });
  if (_userId !== userId || result.reason === 'no_supabase') return result; // 받는 사이 로그아웃했다
  if (result.ok && !_pulled) {
    _pulled = true;
    await rescueUnsentEntries(db, userId);
  }
  if (result.ok) {
    try { await _onPulled?.(result); } catch (e) { console.warn('[sync] onPulled 실패:', formatError(e)); }
  }
  const sent = await flushPending(db);
  if (!result.ok) scheduleRetry();
  else if (sent.every(({ status }) => status !== 'error')) _retry.count = 0;
  return result;
}

function scheduleRetry() {
  if (!_userId || _retry.timer) return;
  const delay = RETRY_DELAYS_MS[Math.min(_retry.count, RETRY_DELAYS_MS.length - 1)];
  _retry.count += 1;
  _retry.timer = setTimeout(() => {
    _retry.timer = null;
    resync();
  }, delay);
}

/** 동기화 정리 (로그아웃). 올리지 못한 수정은 pending 으로 남아 다음 로그인 때 올라간다. */
export function stopSync() {
  _userId = null;
  _onPulled = null;
  _pulled = false;
  _resyncing = null;
  clearUploadTimers();
  clearTimeout(_retry.timer);
  Object.assign(_retry, { timer: null, count: 0 });
  stopRealtime();
  _listeners.clear();
}

export function isSyncActive() {
  return _userId !== null;
}

// 하위 호환 별칭 (구 호출부·테스트 호환)
export const flushPendingUploads = flushUploads;
export const flushPendingFromDexie = flushPending;
export const flushPendingExpensesFromDexie = flushPending;
export const flushPendingWritingTimeFromDexie = flushPending;

export const Sync = {
  TABLE_MAP,
  UPLOAD_DEBOUNCE_MS,
  startSync,
  resync,
  stopSync,
  isSyncActive,
  pullTable,
  pullAll,
  queueUpload,
  flushUploads,
  flushPending,
  flushPendingUploads,
  flushPendingFromDexie,
  flushPendingExpensesFromDexie,
  flushPendingWritingTimeFromDexie,
  upload,
  startRealtime,
  stopRealtime,
  onRealtimeChange,
  announceCopy,
  isValidUuid,
  formatError,
};

if (typeof window !== 'undefined') {
  window.todaySync = Sync;
}

export default Sync;
