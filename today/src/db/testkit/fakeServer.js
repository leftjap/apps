/**
 * 시험용 서버 — PostgREST·Realtime·RLS 중 sync.js 가 기대는 동작만 메모리에서 흉내 낸다.
 *
 * 실제 서버와 같게 만든 것 (동기화 시험이 놓치기 쉬운 차이):
 *  - 시각은 'Z' 가 아니라 '+00:00' 표기로 돌아온다.
 *  - jsonb 는 키 순서가 바뀐다.
 *  - 모르는 컬럼을 보내면 PGRST204, 중복 키는 23505, 권한이 없으면 42501.
 *  - RLS 로 막힌 UPDATE 는 오류 없이 0행이다. 세션이 없으면 SELECT 도 빈 목록이다.
 *  - 긴 본문을 바꾸지 않은 UPDATE 의 Realtime 알림에는 content 가 빠진다 (replica identity default).
 */
const NETWORK_ERROR = { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' };
const TOAST_BYTES = 2000;

const TABLES = {
  today_entries: {
    pk: ['id'],
    columns: ['id', 'owner_id', 'kind', 'title', 'content', 'meta', 'is_shared', 'pinned',
      'created_at', 'updated_at', 'deleted_at', 'kind_number'],
    defaults: { meta: {}, is_shared: false, pinned: false },
    canRead: (r, uid, s) => r.owner_id === uid || (r.is_shared && !r.deleted_at && r.owner_id === s.partnerOf(uid)),
    canWrite: (r, uid) => r.owner_id === uid,
  },
  today_expenses: {
    pk: ['id'],
    columns: ['id', 'owner_id', 'spent_at', 'amount_krw', 'foreign_amount', 'currency', 'merchant_raw', 'merchant',
      'brand', 'category', 'card', 'memo', 'merchant_url', 'source', 'sms_raw', 'received_at', 'meta',
      'created_at', 'updated_at', 'deleted_at', 'installment_months'],
    defaults: { meta: {} },
    unique: [['owner_id', 'sms_raw', 'spent_at']],
    canRead: (r, uid) => r.owner_id === uid,
    canWrite: (r, uid) => r.owner_id === uid,
  },
  today_comments: {
    pk: ['id'],
    columns: ['id', 'entry_id', 'author_id', 'body', 'created_at', 'updated_at', 'deleted_at'],
    defaults: {},
    canRead: (r, uid, s) => s.seesEntry(r.entry_id, uid),
    canInsert: (r, uid, s) => {
      const e = s.find('today_entries', r.entry_id);
      return r.author_id === uid && !!e && !e.deleted_at && (e.is_shared || e.owner_id === uid);
    },
    canWrite: (r, uid) => r.author_id === uid,
  },
  today_reactions: {
    pk: ['id'],
    columns: ['id', 'entry_id', 'comment_id', 'author_id', 'emoji', 'created_at'],
    defaults: {},
    unique: [['author_id', 'entry_id', 'emoji'], ['author_id', 'comment_id', 'emoji']],
    canRead: (r, uid, s) => s.seesEntry(r.entry_id ?? s.find('today_comments', r.comment_id)?.entry_id, uid),
    canInsert: (r, uid, s) => r.author_id === uid
      && s.seesEntry(r.entry_id ?? s.find('today_comments', r.comment_id)?.entry_id, uid),
    canWrite: (r, uid) => r.author_id === uid,
  },
  today_notifications: {
    pk: ['id'],
    columns: ['id', 'recipient_id', 'kind', 'entry_id', 'comment_id', 'preview', 'read_at', 'created_at'],
    defaults: {},
    canRead: (r, uid) => r.recipient_id === uid,
    canWrite: (r, uid) => r.recipient_id === uid,
  },
  today_merchant_rules: {
    pk: ['id'],
    columns: ['id', 'user_id', 'scope', 'pattern', 'brand', 'category', 'priority', 'updated_at'],
    defaults: { priority: 0 },
    canRead: (r, uid) => r.scope === 'global' || r.user_id === uid,
    canWrite: (r, uid) => r.scope === 'user' && r.user_id === uid,
  },
  today_writing_time: {
    pk: ['user_id', 'day', 'device_id'],
    columns: ['user_id', 'day', 'device_id', 'seconds', 'updated_at'],
    defaults: {},
    canRead: (r, uid) => r.user_id === uid,
    canWrite: (r, uid) => r.user_id === uid,
  },
  today_user_categories: userTable(['user_id', 'id']),
  today_user_brand_categories: userTable(['user_id', 'brand']),
  today_user_merchant_aliases: userTable(['user_id', 'merchant_pattern']),
};

function userTable(pk) {
  return { pk, columns: null, defaults: {}, canRead: (r, uid) => r.user_id === uid, canWrite: (r, uid) => r.user_id === uid };
}

function pgValue(key, value) {
  if (value === undefined) return null;
  if (key.endsWith('_at') && typeof value === 'string') {
    return new Date(value).toISOString().replace(/\.?0*Z$/, '+00:00');
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    return Object.fromEntries(keys.map((k) => [k, structuredClone(value[k])]));
  }
  return structuredClone(value);
}

const bytes = (text) => new TextEncoder().encode(text ?? '').length;

export function createFakeServer({ partners = {} } = {}) {
  const data = new Map(Object.keys(TABLES).map((name) => [name, new Map()]));
  const clients = new Set();
  const keyOf = (name, row) => TABLES[name].pk.map((k) => row[k]).join('|');

  const server = {
    offline: false,
    /** 'auto': 바뀌는 즉시 알림 / 'manual': deliver() 를 부를 때까지 쌓아 둔다 / 'off': 연결이 끊긴 상태 */
    realtime: 'auto',
    log: [],
    queued: [],
    /** (ctx) => void|'lost'|'offline'|{ error } — 요청 하나하나에 끼어들어 지연·실패를 만든다. */
    before: null,
    after: null,
    partnerOf: (uid) => partners[uid] ?? null,
    find: (name, id) => data.get(name).get(String(id)) ?? null,
    rows: (name) => [...data.get(name).values()].map((r) => structuredClone(r)),
    seesEntry(entryId, uid) {
      const e = server.find('today_entries', entryId);
      return !!e && TABLES.today_entries.canRead(e, uid, server);
    },
    seed(name, rows) {
      for (const row of rows) data.get(name).set(keyOf(name, row), shape(name, row));
    },
    /** 앱을 거치지 않은 서버 쪽 변경 (스크립트·SQL). */
    change(name, id, patch) {
      const row = { ...server.find(name, id), ...shapePatch(patch) };
      const old = server.find(name, id);
      data.get(name).set(String(id), row);
      publish(name, 'UPDATE', row, old, Object.keys(patch));
    },
    remove(name, id) {
      const old = server.find(name, id);
      data.get(name).delete(String(id));
      publish(name, 'DELETE', null, old, []);
    },
    writes: (name) => server.log.filter((l) => l.table === name && l.op !== 'select'),
    reads: (name) => server.log.filter((l) => l.table === name && l.op === 'select'),
    async deliver(count = Infinity) {
      while (server.queued.length && count > 0) {
        const event = server.queued.shift();
        count -= 1;
        await event();
      }
    },
    client: (options) => createClient(options),
  };

  function shapePatch(patch) {
    return Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, pgValue(k, v)]));
  }

  /** 빠진 컬럼까지 채운 서버 행 — 실제 서버는 모든 컬럼을 돌려준다. */
  function shape(name, row) {
    const empty = Object.fromEntries((TABLES[name].columns ?? []).map((column) => [column, null]));
    return { ...empty, ...structuredClone(TABLES[name].defaults), ...shapePatch(row) };
  }

  function publish(name, eventType, row, old, changed) {
    if (server.realtime === 'off') return;
    for (const client of clients) {
      const handler = client.handlers[name];
      if (!handler) continue;
      const fits = client.filters[name] === '*' || client.filters[name] === eventType;
      if (!fits) continue;
      if (row && !TABLES[name].canRead(row, client.userId, server)) continue;
      const record = row ? structuredClone(row) : {};
      if (eventType === 'UPDATE' && 'content' in record && !changed.includes('content') && bytes(record.content) > TOAST_BYTES) {
        delete record.content;
      }
      const oldRecord = old ? Object.fromEntries(TABLES[name].pk.map((k) => [k, old[k]])) : {};
      const send = () => client.deliver(name, { schema: 'public', table: name, eventType, new: record, old: oldRecord, errors: null });
      if (server.realtime === 'manual') server.queued.push(send);
      else send();
    }
  }

  function createClient({ userId, session = true }) {
    const client = {
      userId,
      handlers: {},
      filters: {},
      session,
      offline: false,
      status: null,
      delivered: [],
      deliver(name, payload) {
        const run = client.around ?? ((fn) => fn());
        const result = run(() => client.handlers[name]?.(payload));
        client.delivered.push(result);
        return result;
      },
      auth: {
        getSession: async () => ({
          data: { session: client.session ? { user: { id: client.userId }, access_token: 't' } : null }, error: null,
        }),
      },
      from: (name) => new Query(client, name),
      channel() {
        const channel = {
          on(_type, filter, handler) {
            client.handlers[filter.table] = handler;
            client.filters[filter.table] = filter.event;
            return channel;
          },
          subscribe(callback) {
            clients.add(client);
            client.status = callback;
            callback?.('SUBSCRIBED');
            return channel;
          },
        };
        return channel;
      },
      removeChannel() {
        clients.delete(client);
        client.handlers = {};
        client.status = null;
      },
    };
    return client;
  }

  class Query {
    constructor(client, name) {
      if (!TABLES[name]) throw new Error(`시험용 서버에 없는 표: ${name}`);
      this.client = client;
      this.name = name;
      this.op = 'select';
      this.filters = [];
      this.orders = [];
    }

    select(columns = '*') {
      this.columns = columns;
      this.returning = true;
      return this;
    }

    insert(payload) { return this.write('insert', payload); }
    update(payload) { return this.write('update', payload); }
    upsert(payload, options) { this.options = options; return this.write('upsert', payload); }
    delete() { return this.write('delete', null); }

    write(op, payload) {
      this.op = op;
      this.payload = structuredClone(payload);
      this.returning = false;
      return this;
    }

    eq(column, value) { return this.where(column, (v) => same(column, v, value)); }
    in(column, values) { return this.where(column, (v) => values.some((x) => same(column, v, x))); }
    is(column, value) { return this.where(column, (v) => v === value); }

    where(column, test) {
      this.filters.push([column, test]);
      return this;
    }

    order(column) { this.orders.push(column); return this; }
    range(from, to) { this.window = [from, to]; return this; }
    maybeSingle() { this.single = true; return this; }

    then(resolve, reject) { return this.run().then(resolve, reject); }

    matches(row) { return this.filters.every(([column, test]) => test(row[column])); }

    async run() {
      const ctx = { table: this.name, op: this.op, payload: this.payload, columns: this.columns, client: this.client };
      server.log.push(ctx);
      if (server.offline || this.client.offline) return { data: null, error: { ...NETWORK_ERROR } };
      const verdict = await server.before?.(ctx);
      if (verdict === 'offline') return { data: null, error: { ...NETWORK_ERROR } };
      if (verdict?.error) return { data: null, error: verdict.error };
      const result = this.apply();
      await server.after?.(ctx, result);
      // 서버에는 반영됐지만 응답이 돌아오지 못한 경우
      if (verdict === 'lost') return { data: null, error: { ...NETWORK_ERROR } };
      return result;
    }

    apply() {
      const table = TABLES[this.name];
      const store = data.get(this.name);
      const uid = this.client.session ? this.client.userId : null;
      const visible = [...store.values()].filter((r) => table.canRead(r, uid, server));
      if (this.op === 'select') return this.answer(visible.filter((r) => this.matches(r)));

      const denied = { code: '42501', message: `new row violates row-level security policy for table "${this.name}"` };
      if (this.op === 'update' || this.op === 'delete') {
        const unknown = this.op === 'update' && unknownColumn(table, this.payload);
        if (unknown) return { data: null, error: unknown };
        const hits = visible.filter((r) => table.canWrite(r, uid, server) && this.matches(r));
        const next = [];
        for (const row of hits) {
          if (this.op === 'delete') {
            store.delete(keyOf(this.name, row));
            publish(this.name, 'DELETE', null, row, []);
            next.push(row);
            continue;
          }
          const updated = { ...row, ...shapePatch(this.payload) };
          if (!table.canWrite(updated, uid, server)) return { data: null, error: denied };
          store.set(keyOf(this.name, row), updated);
          publish(this.name, 'UPDATE', updated, row, Object.keys(this.payload));
          next.push(updated);
        }
        return this.answer(next);
      }

      const unknown = unknownColumn(table, this.payload);
      if (unknown) return { data: null, error: unknown };
      const row = shape(this.name, this.payload);
      const existing = store.get(keyOf(this.name, row));
      const canInsert = table.canInsert ?? table.canWrite;
      if (!canInsert(row, uid, server)) return { data: null, error: denied };
      const clash = [...store.values()].some((r) => r !== existing && (table.unique ?? [])
        .some((columns) => columns.every((c) => row[c] != null && r[c] === row[c])));
      if (clash || (existing && this.op === 'insert')) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
      }
      if (existing && !table.canWrite(existing, uid, server)) return { data: null, error: denied };
      const saved = existing ? { ...existing, ...shapePatch(this.payload) } : row;
      store.set(keyOf(this.name, row), saved);
      publish(this.name, existing ? 'UPDATE' : 'INSERT', saved, existing, Object.keys(this.payload));
      return this.answer([saved]);
    }

    answer(rows) {
      if (!this.returning) return { data: null, error: null };
      let list = [...rows];
      if (this.orders.length) {
        list.sort((a, b) => {
          for (const c of this.orders) if (a[c] !== b[c]) return a[c] < b[c] ? -1 : 1;
          return 0;
        });
      }
      if (this.window) list = list.slice(this.window[0], this.window[1] + 1);
      list = list.slice(0, 1000).map((r) => pick(r, this.columns));
      return { data: this.single ? list[0] ?? null : list, error: null };
    }
  }

  function same(column, stored, wanted) {
    if (column.endsWith('_at') && stored && wanted) return Date.parse(stored) === Date.parse(wanted);
    if (column === 'meta' && typeof wanted === 'string') {
      return JSON.stringify(pgValue('meta', stored)) === JSON.stringify(pgValue('meta', JSON.parse(wanted)));
    }
    return stored === wanted;
  }

  return server;
}

function unknownColumn(table, payload) {
  if (!table.columns) return null;
  const extra = Object.keys(payload).find((k) => !table.columns.includes(k));
  return extra
    ? { code: 'PGRST204', message: `Could not find the '${extra}' column in the schema cache` }
    : null;
}

function pick(row, columns) {
  if (!columns || columns === '*') return structuredClone(row);
  return Object.fromEntries(columns.split(',').map((c) => [c.trim(), structuredClone(row[c.trim()])]));
}
