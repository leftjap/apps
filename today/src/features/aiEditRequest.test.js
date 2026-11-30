import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAiEdit } from './aiEditRequest.js';

const params = {
  userId: 'test-user', entryId: 'test-entry', menu: '간결하게', source: '시험용 원문입니다.',
};
const result = { status: 'done', results: ['첫 번째 안', '두 번째 안', '세 번째 안'] };

function setup() {
  let receive;
  const channel = {
    on: vi.fn((_, __, callback) => { receive = callback; return channel; }),
    subscribe: vi.fn(),
  };
  const maybeSingle = vi.fn(async () => ({ data: { status: 'pending' }, error: null }));
  const selectById = vi.fn(() => ({ maybeSingle }));
  const deleteById = vi.fn(async () => ({ error: null }));
  const table = {
    insert: vi.fn(async () => ({ error: null })),
    select: vi.fn(() => ({ eq: selectById })),
    delete: vi.fn(() => ({ eq: deleteById })),
  };
  const sb = { from: vi.fn(() => table), channel: vi.fn(() => channel), removeChannel: vi.fn() };
  const onUpdate = vi.fn();
  return { sb, table, channel, maybeSingle, selectById, deleteById, onUpdate,
    start: (overrides) => requestAiEdit(sb, { ...params, ...overrides }, onUpdate),
    update: (row) => receive({ new: row }),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('requestAiEdit', () => {
  it('직접 입력한 지시를 요청 행에 넣는다', async () => {
    const f = setup();
    const request = f.start({ menu: '직접 입력', instruction: '웃프게' });
    expect(f.table.insert).toHaveBeenCalledWith(expect.objectContaining({ menu: '직접 입력', instruction: '웃프게' }));
    await request.cancel();
  });

  it('요청 행을 넣고 해당 id의 UPDATE만 구독한다', async () => {
    const f = setup();
    const request = f.start();
    await vi.advanceTimersByTimeAsync(0);
    const [row] = f.table.insert.mock.calls[0];
    expect(f.sb.from).toHaveBeenCalledWith('today_ai_edits');
    expect(row).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/i), user_id: params.userId,
      entry_id: params.entryId, menu: params.menu, source: params.source });
    expect(f.sb.channel).toHaveBeenCalledWith(`ai-edit-${row.id}`);
    expect(f.channel.on).toHaveBeenCalledWith('postgres_changes', {
      event: 'UPDATE', schema: 'public', table: 'today_ai_edits', filter: `id=eq.${row.id}`,
    }, expect.any(Function));
    expect(f.channel.subscribe).toHaveBeenCalledOnce();
    request.cancel();
  });

  it('실시간 결과로 끝나면 조회를 멈추고 채널을 제거한다', async () => {
    const f = setup();
    f.start();
    await vi.advanceTimersByTimeAsync(2000);
    f.update(result);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(f.onUpdate.mock.calls).toEqual([[result]]);
    expect(f.maybeSingle).toHaveBeenCalledOnce();
    expect(f.sb.removeChannel.mock.calls).toEqual([[f.channel]]);
    expect(f.deleteById).not.toHaveBeenCalled();
  });

  it('실시간 응답 없이 2초 조회로 결과를 받는다', async () => {
    const f = setup();
    f.maybeSingle.mockResolvedValue({ data: result, error: null });
    f.start();
    await vi.advanceTimersByTimeAsync(1999);
    expect(f.maybeSingle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.table.select).toHaveBeenCalledWith('status,results,error');
    expect(f.selectById).toHaveBeenCalledWith('id', f.table.insert.mock.calls[0][0].id);
    expect(f.onUpdate.mock.calls).toEqual([[result]]);
    expect(f.sb.removeChannel).toHaveBeenCalledOnce();
  });

  it.each(['pending', 'running'])('%s 상태가 길어지면 45초에 알리고 240초에 끝낸다', async (status) => {
    const f = setup();
    f.maybeSingle.mockResolvedValue({ data: { status }, error: null });
    f.start();
    await vi.advanceTimersByTimeAsync(44_999);
    expect(f.onUpdate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.onUpdate.mock.calls).toEqual([[{ status: 'slow' }]]);
    await vi.advanceTimersByTimeAsync(194_999);
    expect(f.onUpdate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.onUpdate.mock.calls).toEqual([[{ status: 'slow' }], [{ status: 'timeout' }]]);
    expect(f.sb.removeChannel).toHaveBeenCalledOnce();
  });

  it('조회와 실시간 응답이 겹쳐도 같은 결과를 한 번만 전달한다', async () => {
    const f = setup();
    let finishPoll;
    f.maybeSingle.mockImplementation(() => new Promise((resolve) => { finishPoll = resolve; }));
    f.start();
    await vi.advanceTimersByTimeAsync(2000);
    f.update(result);
    finishPoll({ data: result, error: null });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.onUpdate.mock.calls).toEqual([[result]]);
    expect(f.sb.removeChannel).toHaveBeenCalledOnce();
  });

  it('취소하면 행, 채널, 조회와 타이머를 정리한다', async () => {
    const f = setup();
    const request = f.start();
    await vi.advanceTimersByTimeAsync(0);
    request.cancel();
    request.cancel();
    f.update(result);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(f.deleteById.mock.calls).toEqual([['id', f.table.insert.mock.calls[0][0].id]]);
    expect(f.sb.removeChannel).toHaveBeenCalledOnce();
    expect(f.maybeSingle).not.toHaveBeenCalled();
    expect(f.onUpdate).not.toHaveBeenCalled();
  });

  it('요청 삽입 중 취소하면 삽입이 끝난 뒤 지운다', async () => {
    const f = setup();
    let finishInsert;
    f.table.insert.mockImplementation(() => new Promise((resolve) => { finishInsert = resolve; }));
    f.start().cancel();
    expect(f.deleteById).not.toHaveBeenCalled();
    finishInsert({ error: null });
    await vi.advanceTimersByTimeAsync(240_000);
    expect(f.deleteById).toHaveBeenCalledOnce();
    expect(f.sb.channel).not.toHaveBeenCalled();
    expect(f.onUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [{ data: null, error: null }, { status: 'missing' }],
    [{ data: { status: 'error', error: '시험 오류' }, error: null }, { status: 'error', error: '시험 오류' }],
  ])('행이 사라지거나 데몬 오류가 오면 조회를 멈춘다', async (response, update) => {
    const f = setup();
    f.maybeSingle.mockResolvedValue(response);
    f.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.onUpdate.mock.calls).toEqual([[update]]);
    expect(f.maybeSingle).toHaveBeenCalledOnce();
    expect(f.sb.removeChannel).toHaveBeenCalledOnce();
  });

  it('행 삽입이 실패하면 요청 실패를 알린다', async () => {
    const f = setup();
    f.table.insert.mockResolvedValue({ error: { message: '시험 오류' } });
    f.start();
    await vi.advanceTimersByTimeAsync(240_000);
    expect(f.onUpdate.mock.calls).toEqual([[{ status: 'send-error' }]]);
    expect(f.sb.channel).not.toHaveBeenCalled();
    expect(f.maybeSingle).not.toHaveBeenCalled();
  });
});
