import { describe, it, expect } from 'vitest';
import {
  sameValue, sameInstant, sameVersionStamp, isOlder, nextStamp,
  serverRow, prepareEdit, changesSince, isComplete, sameContent,
  hasText, mergeRow, copyOfLost,
} from './merge.js';

const U1 = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
const E1 = '11111111-1111-4111-8111-111111111111';

const baseEntry = (over = {}) => ({
  id: E1,
  owner_id: U1,
  kind: 'navi',
  kind_number: 1,
  title: '초안',
  content: '<p>원래 본문</p>',
  meta: { day_counts: { '2026-12-25': 4 } },
  is_shared: true,
  pinned: false,
  created_at: '2026-12-25T01:00:00.000Z',
  updated_at: '2026-12-25T01:00:00.000Z',
  deleted_at: null,
  ...over,
});

describe('merge.js 순수 함수', () => {
  it('sameValue — 표기 차이(Z/+00:00, 0·1/boolean, jsonb 키 순서, null/undefined)를 동일하게 본다', () => {
    expect(sameValue('updated_at', '2026-12-25T01:00:00.000Z', '2026-12-25T01:00:00+00:00')).toBe(true);
    expect(sameValue('is_shared', 1, true)).toBe(true);
    expect(sameValue('pinned', 0, false)).toBe(true);
    expect(sameValue('meta', { b: 2, a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(sameValue('title', null, undefined)).toBe(true);
    expect(sameValue('title', '가', '나')).toBe(false);
  });

  it('sameVersionStamp — 마이크로초가 있는 타임스탬프는 정확히 구분한다', () => {
    expect(sameVersionStamp('2026-12-25T01:00:00.123456+00:00', '2026-12-25T01:00:00.123789+00:00')).toBe(false);
    expect(sameVersionStamp('2026-12-25T01:00:00.123456+00:00', '2026-12-25T01:00:00.123456+00:00')).toBe(true);
    expect(sameVersionStamp('2026-12-25T01:00:00.000Z', '2026-12-25T01:00:00+00:00')).toBe(true);
  });

  it('nextStamp — 기기 시계가 과거여도 직전 버전보다 최소 1ms 뒤다', () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const next = nextStamp(future);
    expect(Date.parse(next)).toBe(Date.parse(future) + 1);
  });

  it('prepareEdit — 행 자체에 sync_base/sync_sent 를 넣지 않고 sync_meta 로 분리한다 (구 번들 PGRST204 방지)', () => {
    const existing = { ...baseEntry(), is_shared: 1, pinned: 0, pending_sync: 0 };
    const { row, meta } = prepareEdit('entries', existing, null, { ...existing, title: '새 제목' });
    expect(row.pending_sync).toBe(1);
    expect('sync_base' in row).toBe(false);
    expect('sync_sent' in row).toBe(false);
    expect(meta.id).toBe(`entries:${E1}`);
    expect(meta.sync_base.title).toBe('초안');
    expect(meta.sync_base.is_shared).toBe(true);
    expect(meta.local_rev).toBe(1);

    // 이미 pending 이면 최초 sync_base 를 유지하고 local_rev 만 증가
    const { meta: meta2 } = prepareEdit('entries', row, meta, { ...row, title: '세 번째 제목' });
    expect(meta2.sync_base.title).toBe('초안');
    expect(meta2.local_rev).toBe(2);
  });

  it('changesSince — entries 는 항상 title·content 를 포함(TOAST 누락 방지)하고 바뀐 칸만 보낸다', () => {
    const base = baseEntry();
    const edited = { ...base, is_shared: 0, updated_at: '2026-12-25T02:00:00.000Z' };
    const patch = changesSince('entries', base, edited);
    expect(patch.is_shared).toBe(false);
    expect(patch.content).toBe(base.content);
    expect(patch.title).toBe(base.title);
    expect('pinned' in patch).toBe(false);
    expect('deleted_at' in patch).toBe(false);
  });

  it('mergeRow — 서로 다른 칸을 고쳤으면 양쪽 변경을 모두 보존하고 충돌 사본은 만들지 않는다', () => {
    const base = baseEntry();
    const local = { ...base, is_shared: 0, updated_at: '2026-12-25T01:05:00.000Z' };
    const remote = { ...base, content: '<p>맥에서 쓴 본문</p>', updated_at: '2026-12-25T01:10:00.000Z' };
    const { row, lost } = mergeRow('entries', base, local, remote);
    expect(row.is_shared).toBe(0);
    expect(row.content).toBe('<p>맥에서 쓴 본문</p>');
    expect(lost).toBeNull();
  });

  it('mergeRow — 양쪽 모두 본문을 고쳤으면 최신 본문이 원글에 남고 밀려난 본문은 lost 로 반환한다', () => {
    const base = baseEntry();
    const local = { ...base, content: '<p>폰에서 쓴 글</p>', updated_at: '2026-12-25T01:05:00.000Z' };
    const remote = { ...base, content: '<p>맥에서 쓴 글</p>', updated_at: '2026-12-25T01:10:00.000Z' };
    const { row, lost } = mergeRow('entries', base, local, remote);
    expect(row.content).toBe('<p>맥에서 쓴 글</p>');
    expect(lost.content).toBe('<p>폰에서 쓴 글</p>');
  });

  it('mergeRow — 삭제 이후에 다른 기기에서 본문을 수정했으면 글을 되살린다', () => {
    const base = baseEntry();
    const remote = { ...base, deleted_at: '2026-12-25T01:05:00.000Z', updated_at: '2026-12-25T01:05:00.000Z' };
    const local = { ...base, content: '<p>더 쓴 내용</p>', updated_at: '2026-12-25T01:10:00.000Z' };
    const { row } = mergeRow('entries', base, local, remote);
    expect(row.deleted_at).toBeNull();
    expect(row.content).toBe('<p>더 쓴 내용</p>');
  });

  it('copyOfLost — 비공개(is_shared=0)이고 day_counts/ai_chars 를 제거해 분량 이중 집계를 막는다', () => {
    const lost = baseEntry({ is_shared: 1, pinned: 1, meta: { day_counts: { '2026-12-25': 500 }, ai_chars: 100 } });
    const copy = copyOfLost(lost, { id: '22222222-2222-4222-8222-222222222222', kindNumber: 9 });
    expect(copy.is_shared).toBe(0);
    expect(copy.pinned).toBe(0);
    expect(copy.title).toContain('(다른 수정본)');
    expect(copy.meta).toEqual({ conflict_of: E1 });
    expect(copy.pending_sync).toBe(1);
    expect('sync_base' in copy).toBe(false);
  });

  it('hasText / isComplete / sameContent / sameInstant / isOlder 기본 확인', () => {
    expect(hasText('<p>&nbsp; </p>')).toBe(false);
    expect(hasText('<img src="x">')).toBe(true);
    expect(isComplete('entries', baseEntry())).toBe(true);
    const noContent = baseEntry();
    delete noContent.content;
    expect(isComplete('entries', noContent)).toBe(false);
    expect(sameContent('entries', baseEntry(), baseEntry({ is_shared: 1 }))).toBe(true);
    expect(sameInstant('2026-12-25T01:00:00.000Z', '2026-12-25T01:00:00+00:00')).toBe(true);
    expect(isOlder('2026-12-25T01:00:00Z', '2026-12-25T01:00:01Z')).toBe(true);
    expect(serverRow('entries', { ...baseEntry(), pending_sync: 1, sync_base: {} })).not.toHaveProperty('pending_sync');
  });
});
