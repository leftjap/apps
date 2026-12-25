/**
 * sync.js 단위 테스트 — TABLE_MAP, 가드, 인터페이스, UUID 검증, formatError, 메타 업로드.
 * 다중 기기·오프라인·충돌 통합 검증은 sync.hardening.test.js.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTodayDB } from './schema.js';
import { createEntry, updateEntry } from './queries.js';

let mockSupabase = null;

vi.mock('../services/supabase.js', () => ({
  get supabase() { return mockSupabase; },
  isSupabaseConfigured: false,
}));

const { Sync, TABLE_MAP, startSync, stopSync, pullTable, pullAll, isSyncActive } =
  await import('./sync.js');

describe('TABLE_MAP', () => {
  it('entries + expenses + merchant_rules + comments + notifications + reactions + user 매핑 3종 + 글쓰기 시간', () => {
    expect(TABLE_MAP).toHaveLength(10);
    expect(TABLE_MAP[0].dexie).toBe('entries');
    expect(TABLE_MAP[0].filterColumn).toBeNull();
    expect(TABLE_MAP[1].dexie).toBe('expenses');
    expect(TABLE_MAP[1].filterColumn).toBe('owner_id');
    expect(TABLE_MAP[2].dexie).toBe('merchant_rules');
    expect(TABLE_MAP[2].filterColumn).toBeNull();
    expect(TABLE_MAP[3].dexie).toBe('comments');
    expect(TABLE_MAP[3].filterColumn).toBeNull();
    expect(TABLE_MAP[4].dexie).toBe('notifications');
    expect(TABLE_MAP[4].filterColumn).toBe('recipient_id');
    expect(TABLE_MAP[5].dexie).toBe('reactions');
    expect(TABLE_MAP[5].filterColumn).toBeNull();
    expect(typeof TABLE_MAP[5].prune).toBe('function');
    expect(TABLE_MAP[6].dexie).toBe('user_categories');
    expect(TABLE_MAP[6].filterColumn).toBe('user_id');
    expect(TABLE_MAP[7].dexie).toBe('user_brand_categories');
    expect(TABLE_MAP[7].filterColumn).toBe('user_id');
    expect(TABLE_MAP[8].dexie).toBe('user_merchant_aliases');
    expect(TABLE_MAP[8].filterColumn).toBe('user_id');
    expect(TABLE_MAP[9].dexie).toBe('writing_time');
    expect(TABLE_MAP[9].supabase).toBe('today_writing_time');
    expect(TABLE_MAP[9].filterColumn).toBe('user_id');
  });

  it('frozen — 런타임 변조 방지', () => {
    expect(Object.isFrozen(TABLE_MAP)).toBe(true);
    for (const m of TABLE_MAP) expect(Object.isFrozen(m)).toBe(true);
  });
});

describe('Sync 인터페이스 노출', () => {
  it('필수 멤버 노출', () => {
    const expected = [
      'TABLE_MAP', 'UPLOAD_DEBOUNCE_MS', 'pullTable', 'pullAll',
      'startSync', 'resync', 'stopSync', 'isSyncActive',
      'queueUpload', 'flushUploads', 'flushPending', 'upload',
      'startRealtime', 'stopRealtime', 'onRealtimeChange', 'isValidUuid', 'formatError',
    ];
    for (const k of expected) {
      expect(Sync, `Sync.${k} 누락`).toHaveProperty(k);
    }
    expect(Sync.UPLOAD_DEBOUNCE_MS).toBe(800);
  });
});

describe('startSync / stopSync 가드', () => {
  beforeEach(() => stopSync());
  afterEach(() => {
    stopSync();
    globalThis.todayDB = null;
  });

  it('user 누락 → no_user', async () => {
    expect(await startSync(null)).toEqual({ ok: false, reason: 'no_user' });
    expect(await startSync({})).toEqual({ ok: false, reason: 'no_user' });
  });

  it('todayDB 미초기화 → no_db', async () => {
    globalThis.todayDB = null;
    expect(await startSync({ id: 'u1' })).toEqual({ ok: false, reason: 'no_db' });
  });

  it('supabase 미설정 → preconditions OK 라도 pullAll 이 no_supabase 반환 (isSyncActive=true 유지)', async () => {
    globalThis.todayDB = { entries: { bulkPut: vi.fn() } };
    const r = await startSync({ id: 'u1' });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('no_supabase');
    expect(isSyncActive()).toBe(true);
  });

  it('stopSync → isSyncActive false', async () => {
    globalThis.todayDB = { entries: { bulkPut: vi.fn() } };
    await startSync({ id: 'u1' });
    expect(isSyncActive()).toBe(true);
    stopSync();
    expect(isSyncActive()).toBe(false);
  });
});

describe('pullTable / pullAll / upload / Realtime — supabase 미설정 가드', () => {
  it('no_supabase 반환', async () => {
    expect(await pullTable(TABLE_MAP[0], { entries: {} }, 'u1')).toMatchObject({ status: 'skipped', reason: 'no_supabase' });
    expect(await pullAll({ entries: {} }, 'u1')).toMatchObject({ ok: false, reason: 'no_supabase' });
    expect(await Sync.upload('entries', 'id1', { entries: {} })).toMatchObject({ key: 'id1', status: 'skipped', reason: 'no_supabase' });
    expect(Sync.startRealtime()).toEqual({ ok: false, reason: 'no_supabase' });
    expect(await Sync.flushPending({ entries: {} })).toEqual([]);
    expect(await Sync.flushUploads()).toEqual([]);
    expect(() => Sync.stopRealtime()).not.toThrow();
  });

  it('onRealtimeChange 등록/해제', () => {
    const unreg = Sync.onRealtimeChange(vi.fn());
    expect(typeof unreg).toBe('function');
    unreg();
  });

  it('queueUpload falsy key 무시', () => {
    expect(() => Sync.queueUpload('entries', null)).not.toThrow();
    expect(() => Sync.queueUpload('entries', '')).not.toThrow();
  });
});

describe('upload — 메타 업로드 & realtime 반영', () => {
  const U1 = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
  const E1 = '11111111-2222-3333-4444-555555555555';

  afterEach(async () => {
    stopSync();
    if (globalThis.todayDB) await globalThis.todayDB.delete();
    globalThis.todayDB = null;
    mockSupabase = null;
  });

  it('신규 글 insert 에 meta.ai_chars 와 day_counts 를 포함한다', async () => {
    const inserted = [];
    mockSupabase = {
      auth: { getSession: async () => ({ data: { session: { user: { id: U1 } } }, error: null }) },
      channel: () => ({ on() { return this; }, subscribe() { return this; } }),
      removeChannel() {},
      from: () => ({
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        range: async () => ({ data: [], error: null }),
        insert: async (payload) => { inserted.push(payload); return { error: null }; },
      }),
    };
    globalThis.todayDB = createTodayDB(`today_sync_meta_${Math.random()}`);
    await globalThis.todayDB.open();
    await startSync({ id: U1 });

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 3, 9, 1));
    try {
      await createEntry({
        id: E1, owner_id: U1, kind: 'navi',
        created_at: new Date(2026, 3, 8, 23).toISOString(),
        content: '가'.repeat(600),
        meta: { ai_chars: 5 },
      });
      await updateEntry(E1, { content: '가'.repeat(900) });
      const r = await Sync.upload('entries', E1);
      expect(r).toEqual({ key: E1, status: 'ok' });
      expect(inserted[0].meta).toEqual({
        ai_chars: 5,
        day_counts: { '2026-04-08': 595, '2026-04-09': 895 },
      });
      expect('pending_sync' in inserted[0]).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('realtime 으로 받은 당일 기록이나 기록 없는 행을 그대로 반영한다', async () => {
    let receive;
    const channel = {
      on(_, filter, handler) {
        if (filter.table === 'today_entries') receive = handler;
        return this;
      },
      subscribe() { return this; },
    };
    mockSupabase = { channel: () => channel, removeChannel() {} };
    globalThis.todayDB = createTodayDB(`today_sync_rt_${Math.random()}`);
    await globalThis.todayDB.open();
    const entries = globalThis.todayDB.entries;
    const created_at = new Date(2026, 3, 8, 23).toISOString();
    const meta = { day_counts: { '2026-04-08': 600, '2026-04-09': 900 } };
    const full = (id, content, m) => ({
      id, owner_id: U1, kind: 'navi', kind_number: 1, title: 't', content,
      meta: m, is_shared: true, pinned: false, created_at, updated_at: created_at, deleted_at: null,
    });
    expect(Sync.startRealtime()).toEqual({ ok: true });
    await receive({ eventType: 'UPDATE', new: full('tracked', '나', meta) });
    await receive({ eventType: 'INSERT', new: full('legacy', '가', {}) });
    expect((await entries.get('tracked')).meta).toEqual(meta);
    expect((await entries.get('legacy')).meta).toEqual({});
  });
});

describe('isValidUuid — UUID 형식 검증', () => {
  it('정상 UUID → true, fixture/비정상 → false', () => {
    expect(Sync.isValidUuid('11111111-2222-3333-4444-555555555555')).toBe(true);
    expect(Sync.isValidUuid('AABBCCDD-EEFF-0011-2233-445566778899')).toBe(true);
    expect(Sync.isValidUuid('tx-13')).toBe(false);
    expect(Sync.isValidUuid('entry-fixture-navi-3')).toBe(false);
    expect(Sync.isValidUuid(null)).toBe(false);
    expect(Sync.isValidUuid('')).toBe(false);
    expect(Sync.isValidUuid(12345)).toBe(false);
  });
});

describe('formatError', () => {
  it('다양한 오류 형태를 읽기 좋은 문자열로 변환한다', () => {
    expect(Sync.formatError(null)).toBe('(no error)');
    expect(Sync.formatError('SUBSCRIBED')).toBe('SUBSCRIBED');
    expect(Sync.formatError(new Error('boom'))).toBe('boom');
    expect(Sync.formatError({ message: 'permission denied', code: '42501', hint: 'check RLS' }))
      .toBe('permission denied · code=42501 · hint=check RLS');
    expect(Sync.formatError({ a: 1 })).toContain('"a":1');
  });
});
