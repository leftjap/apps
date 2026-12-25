import 'fake-indexeddb/auto';
import { afterEach, describe, it, expect } from 'vitest';
import { createFakeServer } from './testkit/fakeServer.js';
import { createDevice } from './testkit/device.js';

const OWNER = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
const ID = '11111111-1111-4111-8111-111111111111';

const devices = [];
async function makeDevice(server) {
  const d = await createDevice(server, OWNER);
  devices.push(d);
  return d;
}

afterEach(async () => {
  while (devices.length) await devices.pop().dispose();
});

describe('expense edits preserve server ingest metadata', () => {
  it('uploads the user edit without erasing private-alert or backfill evidence', async () => {
    const server = createFakeServer();
    server.seed('today_expenses', [{
      id: ID, owner_id: OWNER, spent_at: '2026-12-20T05:00:00Z', amount_krw: 15000,
      source: 'sms', memo: 'before',
      meta: { ingest_channel: 'backfill', ingest_gap_alert: { slot: 'week', state: 'sent' } },
      created_at: '2026-12-20T05:00:00Z', updated_at: '2026-12-20T05:00:00Z',
    }]);

    const dev = await makeDevice(server);
    await dev.start();
    await dev.edit((Q) => Q.updateExpense(ID, { memo: 'edited offline' }));

    const row = server.find('today_expenses', ID);
    expect(row.memo).toBe('edited offline');
    expect(row.meta.ingest_gap_alert).toEqual({ slot: 'week', state: 'sent' });
    expect(row.meta.ingest_channel).toBe('backfill');
  });

  it('preserves server meta even if the monitor claims an alert while the edit is in flight', async () => {
    const server = createFakeServer();
    server.seed('today_expenses', [{
      id: ID, owner_id: OWNER, spent_at: '2026-12-20T05:00:00Z', amount_krw: 15000,
      source: 'sms', memo: 'before',
      meta: { ingest_channel: 'live' },
      created_at: '2026-12-20T05:00:00Z', updated_at: '2026-12-20T05:00:00Z',
    }]);

    const dev = await makeDevice(server);
    await dev.start();
    let raced = false;
    server.before = (ctx) => {
      if (ctx.table === 'today_expenses' && ctx.op === 'update' && !raced) {
        raced = true;
        // check-ingest-gap.mjs updates meta without changing updated_at
        server.change('today_expenses', ID, {
          meta: { ingest_channel: 'live', ingest_gap_alert: { slot: 'new-week', state: 'sent' } },
        });
      }
    };

    await dev.edit((Q) => Q.updateExpense(ID, { memo: 'edited offline' }));
    const row = server.find('today_expenses', ID);
    expect(row.memo).toBe('edited offline');
    expect(row.meta.ingest_gap_alert).toEqual({ slot: 'new-week', state: 'sent' });
  });

  it('keeps the local edit pending when offline', async () => {
    const server = createFakeServer();
    server.seed('today_expenses', [{
      id: ID, owner_id: OWNER, spent_at: '2026-12-20T05:00:00Z', amount_krw: 15000,
      source: 'sms', memo: 'before', meta: { ingest_channel: 'live' },
      created_at: '2026-12-20T05:00:00Z', updated_at: '2026-12-20T05:00:00Z',
    }]);

    const dev = await makeDevice(server);
    await dev.start();
    dev.client.offline = true;
    await dev.edit((Q) => Q.updateExpense(ID, { memo: 'offline edit' }));

    expect(server.find('today_expenses', ID).memo).toBe('before');
    expect((await dev.db.expenses.get(ID)).pending_sync).toBe(1);
  });
});
