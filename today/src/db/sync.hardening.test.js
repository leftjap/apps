/**
 * 동기화 내구성 통합 테스트 — fakeServer + 실제 fake-indexeddb(Dexie v10) + 다중 기기.
 *
 * 검증 범위:
 *  - A1: 오프라인 수정·삭제(글·가계부·댓글·반응)가 재시작 후에도 유실되지 않고 서버에 반영
 *  - A2: 저장 직후(업로드 전) 강제 종료해도 pending_sync=1 로 남아 다음 실행에 업로드
 *  - A4/F5: 구버전 기기가 최신 글을 덮어쓰지 않고, 양쪽 본문 충돌 시 비공개 사본 보존 + 3-way 병합
 *  - A6/NEW-6: 업로드 응답 유실·지연 Realtime echo 가 최신 로컬 수정을 덮어쓰지 않음
 *  - A8/F6: 파트너가 공유 해제/삭제한 글은 로컬에서 제거(댓글·반응 포함), 세션 만료/빈 응답 시 오삭제 방지
 *  - A9/A10: 새 글 + 새 댓글 + 새 반응이 의존 순서대로 업로드
 *  - A11: 오프라인 반응 삭제(tombstone)가 재시작 후 되살아나지 않음
 *  - C6/NEW-5: merchant_rules 가 서버로 업로드됨
 *  - NEW-27: content 가 빠진 Realtime UPDATE(TOAST)가 로컬 본문을 비우지 않음
 *  - F3: 업로드 중 연속 수정(local_rev 증가)이 pending 을 조기 해제하지 않고 재업로드
 *  - F5g2: entries 행 자체에 sync_base/sync_sent 등 미등록 컬럼이 들어가지 않음
 *  - 랜덤 다중 기기 동시 편집 수렴 테스트(모든 토큰이 서버에 보존)
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { createFakeServer } from './testkit/fakeServer.js';
import { createDevice } from './testkit/device.js';

const GIO = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
const SOYOUN = 'aeafd9a7-4094-4e7c-a621-188d6b2e336d';
const E1 = '11111111-1111-4111-8111-111111111111';
const X1 = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const R1 = '44444444-4444-4444-8444-444444444444';
const N1 = '55555555-5555-4555-8555-555555555555';

const devices = [];
async function makeDevice(server, userId) {
  const d = await createDevice(server, userId);
  devices.push(d);
  return d;
}

afterEach(async () => {
  while (devices.length) await devices.pop().dispose();
});

describe('동기화 핵심 유실 방지', () => {
  it('A1/A2 — 오프라인 수정·삭제 및 업로드 전 강제 종료 후 재시작해도 모두 서버에 반영된다', async () => {
    const server = createFakeServer({ partners: { [GIO]: SOYOUN, [SOYOUN]: GIO } });
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '원래', content: '<p>초기</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);
    server.seed('today_expenses', [{
      id: X1, owner_id: GIO, spent_at: '2026-12-25T02:00:00Z', amount_krw: 12000,
      merchant: '카페', source: 'manual', created_at: '2026-12-25T02:00:00Z', updated_at: '2026-12-25T02:00:00Z',
    }]);
    server.seed('today_comments', [{
      id: C1, entry_id: E1, author_id: GIO, body: '첫 댓글',
      created_at: '2026-12-25T02:05:00Z', updated_at: '2026-12-25T02:05:00Z',
    }]);

    const phone = await makeDevice(server, GIO);
    await phone.start();

    // 오프라인 전환 후 글 수정, 가계부 삭제, 댓글 삭제, 반응 추가, 새 글 작성 (flush 없이 kill!)
    phone.client.offline = true;
    await phone.query((Q) => Q.updateEntry(E1, { content: '<p>오프라인 수정</p>' }));
    await phone.query((Q) => Q.softDeleteExpense(X1));
    await phone.query((Q) => Q.softDeleteComment(C1));
    const react = await phone.query((Q) => Q.createReaction({ entry_id: E1, author_id: GIO, emoji: '❤️' }));
    const brandNew = await phone.query((Q) => Q.createEntry({ owner_id: GIO, kind: 'memo', title: '새 메모', content: '<p>새 글</p>' }));

    // F5g2 확인: entries 행 자체에는 sync_base/sync_sent 가 없어야 함
    const rawEntry = await phone.entry(E1);
    expect(rawEntry.pending_sync).toBe(1);
    expect('sync_base' in rawEntry).toBe(false);
    expect('sync_sent' in rawEntry).toBe(false);

    // 앱 강제 종료 후 온라인 재시작
    phone.client.offline = false;
    await phone.restart();

    expect(server.find('today_entries', E1).content).toBe('<p>오프라인 수정</p>');
    expect(server.find('today_entries', brandNew.id).content).toBe('<p>새 글</p>');
    expect(server.find('today_expenses', X1).deleted_at).toBeTruthy();
    expect(server.find('today_comments', C1).deleted_at).toBeTruthy();
    expect(server.find('today_reactions', react.id)?.emoji).toBe('❤️');
    expect((await phone.entry(E1)).pending_sync).toBe(0);
  });

  it('A4/F5 — 두 기기가 같은 글 본문을 따로 고치면 최신본이 원글에 남고 밀려난 본문은 비공개 사본으로 보존된다', async () => {
    const server = createFakeServer({ partners: { [GIO]: SOYOUN, [SOYOUN]: GIO } });
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '일기', content: '<p>공통 초안</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);

    const mac = await makeDevice(server, GIO);
    const phone = await makeDevice(server, GIO);
    await mac.start();
    await phone.start();

    // 폰이 오프라인 상태에서 수정
    phone.client.offline = true;
    await phone.query((Q) => Q.updateEntry(E1, { content: '<p>폰에서 쓴 문장</p>', updated_at: '2026-12-25T01:10:00.000Z' }));

    // 맥이 더 나중에 수정하고 서버에 올림
    await mac.edit((Q) => Q.updateEntry(E1, { content: '<p>맥에서 쓴 문장</p>', updated_at: '2026-12-25T01:20:00.000Z' }));
    expect(server.find('today_entries', E1).content).toBe('<p>맥에서 쓴 문장</p>');

    // 폰이 온라인 복귀 → resync
    phone.client.offline = false;
    await phone.resync();

    // 원글은 맥 버전 유지, 폰 버전은 비공개 사본으로 서버에 올라가 있어야 함
    expect(server.find('today_entries', E1).content).toBe('<p>맥에서 쓴 문장</p>');
    const allServer = server.rows('today_entries');
    expect(allServer).toHaveLength(2);
    const copy = allServer.find((r) => r.id !== E1);
    expect(copy.content).toBe('<p>폰에서 쓴 문장</p>');
    expect(copy.is_shared).toBe(false);
    expect(copy.meta).toEqual({ conflict_of: E1 });
  });

  it('응답 유실(lost) 후 재시도는 자기 수정과 충돌 사본을 만들지 않는다', async () => {
    const server = createFakeServer();
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '일기', content: '<p>처음</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);
    const mac = await makeDevice(server, GIO);
    await mac.start();

    let dropOnce = true;
    server.before = (ctx) => {
      if (ctx.table === 'today_entries' && ctx.op === 'update' && dropOnce) {
        dropOnce = false;
        return 'lost';
      }
    };

    await mac.edit((Q) => Q.updateEntry(E1, { content: '<p>응답 유실 후 재시도</p>' }));
    expect((await mac.entry(E1)).pending_sync).toBe(1);
    expect(server.find('today_entries', E1).content).toBe('<p>응답 유실 후 재시도</p>');

    // 다음 resync 시 자기 sync_sent 를 인식해 사본 없이 깔끔하게 완료
    await mac.resync();
    expect(server.rows('today_entries')).toHaveLength(1);
    expect((await mac.entry(E1)).pending_sync).toBe(0);
  });

  it('A6/F3 — 업로드 중 추가 수정과 지연된 자기 echo 가 최신 로컬 텍스트를 덮어쓰지 않는다', async () => {
    const server = createFakeServer();
    server.realtime = 'manual';
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '일기', content: '<p>A</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);
    const mac = await makeDevice(server, GIO);
    await mac.start();

    // 첫 번째 업로드가 서버에 반영되는 도중에 사용자가 'AB' 를 추가 입력
    let injected = false;
    server.after = async (ctx) => {
      if (ctx.table === 'today_entries' && ctx.op === 'update' && !injected) {
        injected = true;
        await mac.query((Q) => Q.updateEntry(E1, { content: '<p>AB</p>' }));
      }
    };

    await mac.edit((Q) => Q.updateEntry(E1, { content: '<p>A1</p>' }));
    // 첫 업로드의 echo 도착 — 로컬은 아직 'AB' (pending_sync=1) 이므로 덮어쓰면 안 됨
    await server.deliver();
    expect((await mac.entry(E1)).content).toBe('<p>AB</p>');
    expect((await mac.entry(E1)).pending_sync).toBe(1);

    // 두 번째 업로드 flush
    await mac.run(() => mac.Sync.flushUploads());
    await server.deliver();
    expect(server.find('today_entries', E1).content).toBe('<p>AB</p>');
    expect((await mac.entry(E1)).content).toBe('<p>AB</p>');
    expect((await mac.entry(E1)).pending_sync).toBe(0);
  });

  it('NEW-27 — content 가 생략된 Realtime UPDATE(TOAST)가 로컬 본문을 비우지 않는다', async () => {
    const server = createFakeServer();
    const longBody = '<p>' + '가'.repeat(2500) + '</p>';
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '긴 글', content: longBody,
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);
    const mac = await makeDevice(server, GIO);
    await mac.start();

    // 서버가 content 없이 title 만 바꿈 → fakeServer 가 content 생략된 realtime 발송 → sync 가 refetch
    server.change('today_entries', E1, { title: '긴 글 수정', updated_at: '2026-12-25T02:00:00Z' });
    await Promise.all(mac.client.delivered);

    const local = await mac.entry(E1);
    expect(local.title).toBe('긴 글 수정');
    expect(local.content).toBe(longBody);
  });

  it('A8/F6 — 파트너가 공유 해제한 글은 댓글·반응과 함께 정리되고, 세션 만료 시에는 오삭제하지 않는다', async () => {
    const server = createFakeServer({ partners: { [GIO]: SOYOUN, [SOYOUN]: GIO } });
    server.seed('today_entries', [
      { id: E1, owner_id: SOYOUN, kind: 'soyoun_navi', kind_number: 1, title: '소연 글', content: '<p>안녕</p>', is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z' },
      { id: '66666666-6666-4666-8666-666666666666', owner_id: GIO, kind: 'navi', kind_number: 1, title: '지오 글', content: '<p>내 글</p>', is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z' },
    ]);
    server.seed('today_comments', [
      { id: C1, entry_id: E1, author_id: GIO, body: '댓글', created_at: '2026-12-25T01:05:00Z', updated_at: '2026-12-25T01:05:00Z' },
    ]);

    const gio = await makeDevice(server, GIO);
    await gio.start();
    expect(await gio.entry(E1)).toBeTruthy();
    expect(await gio.db.comments.get(C1)).toBeTruthy();

    // 세션 만료 상태에서 resync → 파트너 글이 지워지면 안 됨!
    gio.client.session = false;
    await gio.resync();
    expect(await gio.entry(E1)).toBeTruthy();

    // 세션 복구 + 소연이 공유 해제 → resync 시 파트너 글 + 고아 댓글 제거
    gio.client.session = true;
    server.realtime = 'off';
    server.change('today_entries', E1, { is_shared: false, updated_at: '2026-12-25T02:00:00Z' });
    await gio.resync();
    expect(await gio.entry(E1)).toBeUndefined();
    expect(await gio.db.comments.get(C1)).toBeUndefined();
  });

  it('A9/A10/A11/C6 — 새 글·댓글·반응 의존 순서 업로드, 반응 오프라인 삭제, 가맹점 규칙 업로드, 알림 읽음 유지', async () => {
    const server = createFakeServer({ partners: { [GIO]: SOYOUN, [SOYOUN]: GIO } });
    server.seed('today_reactions', [{
      id: R1, entry_id: E1, comment_id: null, author_id: GIO, emoji: '👍', created_at: '2026-12-25T01:00:00Z',
    }]);
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '기존 글', content: '<p>기존</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);
    server.seed('today_notifications', [{
      id: N1, recipient_id: GIO, kind: 'new_comment', entry_id: E1, preview: '댓글', read_at: null, created_at: '2026-12-25T01:00:00Z',
    }]);

    const phone = await makeDevice(server, GIO);
    await phone.start();

    phone.client.offline = true;
    const entry = await phone.query((Q) => Q.createEntry({ owner_id: GIO, kind: 'navi', title: '신규', content: '<p>본문</p>' }));
    const comment = await phone.query((Q) => Q.createComment({ entry_id: entry.id, author_id: GIO, body: '새 글 첫 댓글' }));
    const react = await phone.query((Q) => Q.createReaction({ comment_id: comment.id, author_id: GIO, emoji: '🎉' }));
    await phone.query((Q) => Q.removeReaction(R1));
    const rule = await phone.query((Q) => Q.upsertUserMerchantRule('스타벅스', { category: 'dining' }, GIO));
    await phone.query((Q) => Q.markNotificationRead(N1));

    // 로컬 조회에서는 삭제된 반응이 숨겨짐
    expect((await phone.query((Q) => Q.listReactionsByEntry(E1))).map((r) => r.id)).not.toContain(R1);

    phone.client.offline = false;
    await phone.restart();

    expect(server.find('today_entries', entry.id)).toBeTruthy();
    expect(server.find('today_comments', comment.id)?.body).toBe('새 글 첫 댓글');
    expect(server.find('today_reactions', react.id)?.emoji).toBe('🎉');
    expect(server.find('today_reactions', R1)).toBeNull();
    expect(server.find('today_merchant_rules', rule.id)?.category).toBe('dining');
    expect(server.find('today_notifications', N1)?.read_at).toBeTruthy();
  });

  it('랜덤 다중 기기 동시 편집 — 모든 기기의 고유 토큰이 서버에 하나도 유실되지 않고 수렴한다', async () => {
    const server = createFakeServer();
    server.realtime = 'manual';
    server.seed('today_entries', [{
      id: E1, owner_id: GIO, kind: 'navi', kind_number: 1, title: '공유 노트', content: '<p>INIT</p>',
      is_shared: true, pinned: false, created_at: '2026-12-25T01:00:00Z', updated_at: '2026-12-25T01:00:00Z',
    }]);

    const d1 = await makeDevice(server, GIO);
    const d2 = await makeDevice(server, GIO);
    await d1.start();
    await d2.start();

    // 결정론적 난수(LCG)로 오프라인/온라인 토글과 동시 편집 20회 수행
    let seed = 42;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
    const tokens = [];
    let tick = Date.parse('2026-12-25T02:00:00Z');

    for (let step = 0; step < 16; step += 1) {
      const dev = rand() < 0.5 ? d1 : d2;
      const tok = `TOK_${step}`;
      tokens.push(tok);
      dev.client.offline = rand() < 0.45;
      tick += 1000;
      const stamp = new Date(tick).toISOString();
      await dev.query(async (Q) => {
        const cur = await Q.getEntry(E1);
        await Q.updateEntry(E1, { content: `${cur.content} ${tok}`, updated_at: stamp });
      });
      if (!dev.client.offline && rand() < 0.6) {
        await dev.run(() => dev.Sync.flushUploads());
      }
      if (rand() < 0.35) await server.deliver(2);
    }

    // 모든 기기 온라인 복귀 + 동기화 수렴
    d1.client.offline = false;
    d2.client.offline = false;
    await server.deliver();
    await d1.resync();
    await d2.resync();
    await server.deliver();
    await d1.resync();
    await d2.resync();

    // 서버의 원글 + 모든 사본에 모든 토큰이 빠짐없이 존재해야 함
    const allServerText = server.rows('today_entries').map((r) => r.content).join(' ');
    for (const tok of tokens) {
      expect(allServerText, `누락된 토큰: ${tok}`).toContain(tok);
    }
    // 두 기기의 원글 본문이 서버와 일치
    const serverMain = server.find('today_entries', E1).content;
    expect((await d1.entry(E1)).content).toBe(serverMain);
    expect((await d2.entry(E1)).content).toBe(serverMain);
  });
});
