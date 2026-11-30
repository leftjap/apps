import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processRequest, runOnce, startDaemon } from './ai-edit-daemon.mjs';

const scriptsDir = fileURLToPath(new URL('.', import.meta.url));
const fixtureDir = path.join(scriptsDir, 'fixtures/ai-edit');
const NOW = Date.parse('2026-01-12T01:00:00Z');
const SOURCE = '가짜원문을구분하는테스트문자열';
const REPLY = '1\n가짜 첫째\n2\n가짜 둘째\n3\n가짜 셋째';

function request(overrides = {}) {
  return {
    id: 'request-1', user_id: 'user-1', entry_id: 'entry-1', menu: '간결하게', source: SOURCE,
    status: 'pending', created_at: '2026-01-12T00:59:00.000Z', claimed_at: null, finished_at: null,
    results: null, error: null, ...overrides,
  };
}

function fakeSupabase(rows) {
  const realtime = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
  return {
    channel: vi.fn(() => realtime),
    realtime,
    from(table) {
      expect(table).toBe('today_ai_edits');
      const filters = [];
      let update;
      let remove = false;
      let columns;
      let order;
      let limit;
      const query = {
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        lt(key, value) { filters.push(row => row[key] !== null && row[key] < value); return query; },
        update(values) { update = values; return query; },
        delete() { remove = true; return query; },
        select(fields) { columns = fields.split(','); return query; },
        order(key) { order = key; return query; },
        limit(value) { limit = value; return query; },
        async maybeSingle() {
          const { data, error } = await query;
          return { data: data[0] ?? null, error };
        },
        then(resolve, reject) {
          let selected = rows.filter(row => filters.every(filter => filter(row)));
          if (order) selected.sort((a, b) => a[order].localeCompare(b[order]));
          if (limit !== undefined) selected = selected.slice(0, limit);
          if (update) for (const row of selected) Object.assign(row, update);
          if (remove) for (const row of selected) rows.splice(rows.indexOf(row), 1);
          const data = columns ? selected.map(row => Object.fromEntries(columns.map(key => [key, row[key]]))) : null;
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

let row;
let rows;
let deps;

beforeEach(() => {
  row = request();
  rows = [row];
  deps = {
    sb: fakeSupabase(rows), runClaude: vi.fn().mockResolvedValue({ stdout: REPLY }),
    now: () => NOW, configDir: fixtureDir, oauthToken: 'test-only-token', log: vi.fn(),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('AI 편집 요청 처리', () => {
  it('직접 입력 지시를 전용 지시문에 채우고 로그에는 메뉴 이름만 남긴다', async () => {
    Object.assign(row, { menu: '직접 입력', instruction: ' 가짜\n 지시 ' });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    const [, args] = deps.runClaude.mock.calls[0];
    expect(args.at(-1)).toMatch(/^가짜 직접 입력: 가짜 지시\n/);
    expect(args.at(-1)).toContain(SOURCE);
    expect(row.status).toBe('done');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('직접 입력'));
    expect(JSON.stringify(deps.log.mock.calls)).not.toContain('가짜 지시');
  });

  it.each([null, '가'.repeat(61)])('유효하지 않은 직접 입력 지시는 실행하지 않는다 (%j)', async (instruction) => {
    Object.assign(row, { menu: '직접 입력', instruction });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(row).toMatchObject({ status: 'error', error: '요청을 확인해 주세요' });
    expect(deps.runClaude).not.toHaveBeenCalled();
  });

  it('직접 입력 지시문 파일 또는 지시 자리가 없으면 설정 오류를 알린다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-'));
    try {
      fs.copyFileSync(path.join(fixtureDir, 'ratios.json'), path.join(dir, 'ratios.json'));
      const promptsDir = path.join(dir, 'prompts');
      fs.mkdirSync(promptsDir);
      Object.assign(row, { menu: '직접 입력', instruction: '가짜 지시' });
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(false);
      expect(row.error).toBe('맥에 지시문 설정이 없습니다');
      fs.copyFileSync(path.join(fixtureDir, 'prompts/간결하게.txt'), path.join(promptsDir, '_직접.txt'));
      row.status = 'pending';
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(false);
      expect(row.error).toBe('맥에 지시문 설정이 없습니다');
      expect(deps.runClaude).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('기존 메뉴는 직접 입력 지시문 파일이 없어도 실행한다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-'));
    try {
      fs.copyFileSync(path.join(fixtureDir, 'ratios.json'), path.join(dir, 'ratios.json'));
      const promptsDir = path.join(dir, 'prompts');
      fs.mkdirSync(promptsDir);
      fs.copyFileSync(path.join(fixtureDir, 'prompts/간결하게.txt'), path.join(promptsDir, '간결하게.txt'));
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('대기 중인 요청을 먼저 잡고 결과 세 안을 저장한다', async () => {
    deps.runClaude.mockImplementation(async () => {
      expect(row).toMatchObject({ status: 'running', claimed_at: '2026-01-12T01:00:00.000Z' });
      return { stdout: REPLY };
    });
    await expect(processRequest({ ...row }, deps)).resolves.toBe(true);
    expect(row).toMatchObject({ status: 'done', results: ['가짜 첫째', '가짜 둘째', '가짜 셋째'], finished_at: '2026-01-12T01:00:00.000Z' });
  });

  it('Claude를 격리된 환경에서 200초 제한으로 실행하고 작업 폴더를 지운다', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fake-db-key');
    await processRequest(row, deps);
    expect(deps.runClaude).toHaveBeenCalledTimes(1);
    const [file, args, options] = deps.runClaude.mock.calls[0];
    expect(file).toBe('/opt/homebrew/bin/claude');
    expect(args.slice(0, -1)).toEqual([
      '-p', '--model', 'opus', '--effort', 'medium', '--safe-mode', '--setting-sources', '',
      '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--output-format', 'text', '--',
    ]);
    expect(args.at(-1)).toContain(SOURCE);
    expect(options).toMatchObject({ timeout: 200_000, maxBuffer: 8 * 1024 * 1024 });
    expect(options.env).toEqual({
      HOME: expect.any(String), PATH: '/opt/homebrew/bin:/usr/bin:/bin', TMPDIR: options.cwd,
      CLAUDE_CODE_OAUTH_TOKEN: 'test-only-token', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect(path.dirname(options.cwd)).toBe(path.resolve(os.tmpdir()));
    expect(fs.existsSync(options.cwd)).toBe(false);
  });

  it('조건부 갱신이 0건이면 Claude를 부르지 않는다', async () => {
    const stale = { ...row };
    row.status = 'running';
    await expect(processRequest(stale, deps)).resolves.toBe(false);
    expect(deps.runClaude).not.toHaveBeenCalled();
    expect(row.status).toBe('running');
  });

  it('결과를 두 번 나누지 못하면 오류로 끝낸다', async () => {
    deps.runClaude.mockResolvedValue({ stdout: '가짜 단일 결과' });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(deps.runClaude).toHaveBeenCalledTimes(2);
    expect(deps.runClaude.mock.calls[0][1]).toEqual(deps.runClaude.mock.calls[1][1]);
    expect(row).toMatchObject({ status: 'error', error: '결과를 세 안으로 나누지 못했습니다', results: null });
  });

  it('형식 오류 이후 두 번째 결과가 유효하면 저장한다', async () => {
    deps.runClaude.mockResolvedValueOnce({ stdout: '가짜 단일 결과' });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    expect(deps.runClaude).toHaveBeenCalledTimes(2);
    expect(row.status).toBe('done');
  });

  it.each([[1, null], [null, 'SIGTERM']])('Claude 실행 오류의 코드나 신호를 기록한다 (%s, %s)', async (code, signal) => {
    const output = '가짜 결과 유출 검사';
    deps.runClaude.mockRejectedValue(Object.assign(new Error(`실행 실패 ${SOURCE}`), { code, signal, stdout: output, stderr: SOURCE }));
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(deps.runClaude).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ status: 'error', error: '생성에 실패했습니다', finished_at: '2026-01-12T01:00:00.000Z' });
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`Claude 실행 오류 (${code ?? signal})`));
    const logged = JSON.stringify(deps.log.mock.calls);
    expect(logged).not.toContain(SOURCE);
    expect(logged).not.toContain(output);
  });

  it('Claude 시간 초과를 알린다', async () => {
    deps.runClaude.mockRejectedValue(Object.assign(new Error('가짜 실행 오류'), { killed: true, signal: 'SIGKILL' }));
    await processRequest(row, deps);
    expect(row).toMatchObject({ status: 'error', error: '시간이 너무 오래 걸렸습니다' });
  });

  it('생성 중 삭제된 요청을 다시 만들지 않는다', async () => {
    deps.runClaude.mockImplementation(async () => {
      rows.pop();
      return { stdout: REPLY };
    });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(rows).toEqual([]);
  });

  it('선택한 메뉴의 지시문 파일이 없으면 실행하지 않는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-'));
    try {
      fs.copyFileSync(path.join(fixtureDir, 'ratios.json'), path.join(dir, 'ratios.json'));
      await processRequest(row, { ...deps, configDir: dir });
      expect(row).toMatchObject({ status: 'error', error: '맥에 지시문 설정이 없습니다' });
      expect(deps.runClaude).not.toHaveBeenCalled();
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['{}', '비율이 없습니다'],
    ['가짜_설정_내용', 'ratios.json JSON 형식 오류'],
  ])('비율 설정 실패의 사유만 로그에 남긴다 (%s)', async (content, reason) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-ai-edit-'));
    try {
      fs.writeFileSync(path.join(dir, 'ratios.json'), content);
      await processRequest(row, { ...deps, configDir: dir });
      expect(row).toMatchObject({ status: 'error', error: '맥에 지시문 설정이 없습니다' });
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(JSON.stringify(deps.log.mock.calls)).not.toContain(content);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['없는 메뉴', { menu: '가짜 메뉴' }],
    ['9자 원문', { source: '012345678' }],
    ['1,001자 원문', { source: '자'.repeat(1001) }],
  ])('유효하지 않은 요청은 실행하지 않는다 (%s)', async (_label, overrides) => {
    Object.assign(row, overrides);
    await processRequest(row, deps);
    expect(row.status).toBe('error');
    expect(deps.runClaude).not.toHaveBeenCalled();
  });
});

describe('수동 실행', () => {
  it('직접 입력 지시를 단발 시험 실행에도 넘긴다', async () => {
    Object.assign(row, { menu: '직접 입력', instruction: '가짜 지시' });
    await expect(runOnce(row.id, { ...deps, dryRun: true })).resolves.toBe(true);
    expect(deps.runClaude.mock.calls[0][1].at(-1)).toContain('가짜 지시');
  });

  it('dry-run은 행을 바꾸지 않고 결과의 글자 수와 초만 기록한다', async () => {
    Object.assign(row, { status: 'error', error: '가짜 오류' });
    const original = { ...row };
    deps.now = vi.fn().mockReturnValueOnce(NOW).mockReturnValue(NOW + 2000);
    await expect(runOnce(row.id, { ...deps, dryRun: true })).resolves.toBe(true);
    expect(row).toEqual(original);
    expect(deps.log.mock.calls).toEqual([['dry-run 4, 4, 4자 2초']]);
    expect(deps.sb.channel).not.toHaveBeenCalled();
  });

  it('오류 상태인 요청만 단발 실행으로 다시 잡을 수 있다', async () => {
    Object.assign(row, { status: 'error', error: '가짜 오류' });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    await expect(runOnce(row.id, deps)).resolves.toBe(true);
    expect(row).toMatchObject({ status: 'done', error: null });
  });
});

describe('데몬 유지 관리', () => {
  beforeEach(() => vi.useFakeTimers());

  it('시작 시 남아 있는 running만 오류로 바꾼다', async () => {
    const running = request({ id: 'running', status: 'running' });
    rows.push(running);
    await startDaemon(deps);
    expect(running).toMatchObject({ status: 'error', error: '생성이 중단되었습니다', finished_at: '2026-01-12T01:00:00.000Z' });
    expect(row.status).toBe('pending');
  });

  it('한 시간마다 7일을 넘긴 행만 지운다', async () => {
    rows.pop();
    rows.push(
      request({ id: 'expired', status: 'done', created_at: '2026-01-05T00:59:59.999Z' }),
      request({ id: 'boundary', status: 'error', created_at: '2026-01-05T01:00:00.000Z' }),
    );
    await startDaemon(deps);
    expect(rows.map(item => item.id)).toEqual(['expired', 'boundary']);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(rows.map(item => item.id)).toEqual(['boundary']);
  });

  it('실시간과 재검색 요청이 겹쳐도 두 건씩 한 번만 처리한다', async () => {
    rows.push(request({ id: 'request-2' }), request({ id: 'request-3' }));
    const complete = [];
    deps.runClaude.mockImplementation(() => new Promise(resolve => complete.push(() => resolve({ stdout: REPLY }))));
    await startDaemon(deps);
    expect(deps.sb.channel).toHaveBeenCalledWith('ai-edit-daemon');
    const [[event, filter, insert]] = deps.sb.realtime.on.mock.calls;
    expect([event, filter]).toEqual(['postgres_changes', { event: 'INSERT', schema: 'public', table: 'today_ai_edits' }]);
    insert({ new: { ...row } });
    deps.sb.realtime.subscribe.mock.calls[0][0]('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.map(item => item.status)).toEqual(['running', 'running', 'pending']);
    complete[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.map(item => item.status)).toEqual(['done', 'running', 'running']);
    complete[1]();
    complete[2]();
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.map(item => item.status)).toEqual(['done', 'done', 'done']);
    expect(deps.runClaude).toHaveBeenCalledTimes(3);
  });

  it('10초마다 재검색하고 11분 넘게 남은 running을 정리한다', async () => {
    await startDaemon(deps);
    const stuck = request({ id: 'stuck', status: 'running', claimed_at: '2026-01-12T00:48:59.999Z' });
    const recent = request({ id: 'recent', status: 'running', claimed_at: '2026-01-12T00:49:00.000Z' });
    rows.push(stuck, recent);
    await vi.advanceTimersByTimeAsync(9999);
    expect(row.status).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(stuck).toMatchObject({ status: 'error', error: '생성이 중단되었습니다' });
    expect(recent.status).toBe('running');
    expect(row.status).toBe('done');
  });
});
