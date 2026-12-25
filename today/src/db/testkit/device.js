/**
 * 시험용 기기 — 자기 IndexedDB 와 자기 모듈(sync.js · queries.js)을 가진 앱 한 벌.
 * 모듈은 globalThis.todayDB / todaySync 를 쓰므로, 기기마다 run() 으로 감싸 부른다.
 */
import { vi } from 'vitest';

let _names = 0;

export async function createDevice(server, userId) {
  const dbName = `device-${_names += 1}`;
  const client = server.client({ userId });
  const device = { client, userId, events: [] };

  async function boot() {
    vi.resetModules();
    vi.doMock('../../services/supabase.js', () => ({ supabase: client, isSupabaseConfigured: true }));
    const { Sync } = await import('../sync.js');
    const { Queries } = await import('../queries.js');
    const { createTodayDB } = await import('../schema.js');
    const db = createTodayDB(dbName);
    await db.open();
    Object.assign(device, { Sync, Queries, db });
  }

  /** 이 기기의 전역으로 바꿔 놓고 부른다. 비동기 함수면 끝날 때까지 전역을 유지한다. */
  function run(fn) {
    const saved = [globalThis.todayDB, globalThis.todaySync];
    [globalThis.todayDB, globalThis.todaySync] = [device.db, device.Sync];
    const restore = () => { [globalThis.todayDB, globalThis.todaySync] = saved; };
    let out;
    try {
      out = fn(device);
    } catch (e) {
      restore();
      throw e;
    }
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  }
  client.around = run;

  Object.assign(device, {
    run,
    async start(options) {
      run(() => device.Sync.onRealtimeChange((event) => device.events.push(event)));
      return run(() => device.Sync.startSync({ id: userId }, options));
    },
    /** 앱이 갑자기 닫혔다가 다시 켜진다. 기다리던 업로드는 사라지고 IndexedDB 만 남는다. */
    async kill() {
      run(() => device.Sync.stopSync());
      device.db.close();
      await boot();
    },
    async restart(options) {
      await device.kill();
      return device.start(options);
    },
    resync: () => run(() => device.Sync.resync()),
    /** 화면이 고친 것을 저장하고 바로 올린다. */
    async edit(fn) {
      const result = await run(() => fn(device.Queries));
      await run(() => device.Sync.flushUploads());
      return result;
    },
    query: (fn) => run(() => fn(device.Queries)),
    entry: (id) => device.db.entries.get(id),
    async dispose() {
      run(() => device.Sync.stopSync());
      await device.db.delete();
    },
  });

  await boot();
  return device;
}
