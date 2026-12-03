import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgyPool, processRequest, runFile, runOnce, startDaemon } from './ai-edit-daemon.mjs';

const scriptsDir = fileURLToPath(new URL('.', import.meta.url));
const fixtureDir = path.join(scriptsDir, 'fixtures/ai-edit');
const NOW = Date.parse('2026-01-12T01:00:00Z');
const SOURCE = '가짜원문을구분하는테스트문자열';
const REPLY = JSON.stringify({ edits: ['가짜 첫째', '가짜 둘째', '가짜 셋째'] });
const geminiReply = (response) => JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response } }) + '\n';

function request(overrides = {}) {
  return {
    id: 'request-1', user_id: 'user-1', entry_id: 'entry-1', menu: '간결하게', source: SOURCE,
    status: 'pending', created_at: '2026-01-12T00:59:00.000Z', claimed_at: null, finished_at: null,
    results: null, error: null, ...overrides,
  };
}

function fakeSupabase(rows, entries = []) {
  const realtime = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
  return {
    channel: vi.fn(() => realtime),
    realtime,
    from(table) {
      const store = table === 'today_entries' ? entries : rows;
      expect(['today_ai_edits', 'today_entries']).toContain(table);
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
          let selected = store.filter(row => filters.every(filter => filter(row)));
          if (order) selected.sort((a, b) => a[order].localeCompare(b[order]));
          if (limit !== undefined) selected = selected.slice(0, limit);
          if (update) for (const row of selected) Object.assign(row, update);
          if (remove) for (const row of selected) store.splice(store.indexOf(row), 1);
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
let entries;
let deps;

beforeEach(() => {
  row = request();
  rows = [row];
  entries = [{ id: 'entry-1', title: '가짜 제목', content: `<div>앞 문단입니다.</div><div>${SOURCE}</div><div>뒤 문단입니다.</div>` }];
  deps = {
    sb: fakeSupabase(rows, entries),
    runGemini: vi.fn().mockResolvedValue({ stdout: geminiReply(REPLY) }),
    now: () => NOW, configDir: fixtureDir, log: vi.fn(),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('AI 편집 요청 처리', () => {
  it('자유 입력은 로그인된 Antigravity CLI의 표준 입력으로만 보내고 JSON 세 안을 저장한다', async () => {
    Object.assign(row, { menu: '직접 입력', instruction: '가짜 자유 입력' });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    expect(deps.runGemini).toHaveBeenCalledTimes(1);
    const [file, args, options, input] = deps.runGemini.mock.calls[0];
    expect(file).toBe('/Applications/Gemini.app/Contents/Helpers/agy');
    expect(args).toEqual(expect.arrayContaining(['gemini-4-neon-medium', '--disable-slash-commands', '--input-format', 'stream-json', '--output-format', '--settings']));
    expect(args.join(' ')).not.toMatch(/가짜 자유 입력|가짜원문/);
    expect(JSON.parse(input)).toMatchObject({
      event: 'user', message: { content: expect.stringContaining('가짜 직접 입력: 가짜 자유 입력') },
    });
    expect(options.timeout).toBe(95_000);
    expect(row.results).toEqual(['가짜 첫째', '가짜 둘째', '가짜 셋째']);
  });

  it('번호 형식 응답도 기존 방식대로 파싱한다', async () => {
    deps.runGemini.mockResolvedValue({ stdout: geminiReply('1\n첫째\n2\n둘째\n3\n셋째') });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    expect(row.results).toEqual(['첫째', '둘째', '셋째']);
  });

  it('분량 자리 없이 문맥 자리만 있는 단순 지시문은 ratios.json 없이 글 앞뒤 문맥을 채운다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-ctx-'));
    try {
      const promptsDir = path.join(dir, 'prompts');
      fs.mkdirSync(promptsDir);
      fs.writeFileSync(path.join(promptsDir, '간결하게.txt'), '단순 지시\n\n{{문맥}}\n\n[원문]\n{{원문}}');
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(true);
      const prompt = JSON.parse(deps.runGemini.mock.calls[0][3]).message.content;
      expect(prompt).toContain('제목: 가짜 제목');
      expect(prompt).toContain('앞 문맥: 앞 문단입니다.');
      expect(prompt).toContain('뒤 문맥: 뒤 문단입니다.');
      expect(JSON.stringify(deps.log.mock.calls)).not.toContain('가짜 제목');
      expect(JSON.stringify(deps.log.mock.calls)).not.toContain('앞 문단입니다.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('직접 입력 지시를 전용 지시문에 채우고 로그에는 메뉴 이름만 남긴다', async () => {
    Object.assign(row, { menu: '직접 입력', instruction: ' 가짜\n 지시 ' });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    const prompt = JSON.parse(deps.runGemini.mock.calls[0][3]).message.content;
    expect(prompt).toMatch(/\n\n가짜 직접 입력: 가짜 지시\n/);
    expect(prompt).toContain(SOURCE);
    expect(row.status).toBe('done');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('직접 입력'));
    expect(JSON.stringify(deps.log.mock.calls)).not.toContain('가짜 지시');
  });

  it.each([null, '가'.repeat(61)])('유효하지 않은 직접 입력 지시는 실행하지 않는다 (%j)', async (instruction) => {
    Object.assign(row, { menu: '직접 입력', instruction });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(row).toMatchObject({ status: 'error', error: '요청을 확인해 주세요' });
    expect(deps.runGemini).not.toHaveBeenCalled();
  });

  it('직접 입력 지시문 파일 또는 지시 자리가 없으면 설정 오류를 알린다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-'));
    try {
      const promptsDir = path.join(dir, 'prompts');
      fs.mkdirSync(promptsDir);
      Object.assign(row, { menu: '직접 입력', instruction: '가짜 지시' });
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(false);
      expect(row.error).toBe('맥에 지시문 설정이 없습니다');
      fs.copyFileSync(path.join(fixtureDir, 'prompts/간결하게.txt'), path.join(promptsDir, '_직접.txt'));
      row.status = 'pending';
      await expect(processRequest(row, { ...deps, configDir: dir })).resolves.toBe(false);
      expect(row.error).toBe('맥에 지시문 설정이 없습니다');
      expect(deps.runGemini).not.toHaveBeenCalled();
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
    deps.runGemini.mockImplementation(async () => {
      expect(row).toMatchObject({ status: 'running', claimed_at: '2026-01-12T01:00:00.000Z' });
      return { stdout: geminiReply(REPLY) };
    });
    await expect(processRequest({ ...row }, deps)).resolves.toBe(true);
    expect(row).toMatchObject({ status: 'done', results: ['가짜 첫째', '가짜 둘째', '가짜 셋째'], finished_at: '2026-01-12T01:00:00.000Z' });
  });

  it('CLI를 격리된 환경에서 실행하고 작업 폴더를 지운다', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fake-db-key');
    await processRequest(row, deps);
    expect(deps.runGemini).toHaveBeenCalledTimes(1);
    const [, args, options, payload] = deps.runGemini.mock.calls[0];
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    expect(settings).toEqual({
      permissions: {
        deny: ['read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'command(*)', 'mcp(*)'],
      },
    });
    expect(args).toEqual(['--mode', 'plan', '--model', 'gemini-4-neon-medium', '--disable-slash-commands',
      '--settings', JSON.stringify(settings), '--input-format', 'stream-json', '--output-format', 'stream-json']);
    expect(JSON.parse(payload).message.content).toContain(SOURCE);
    expect(options).toMatchObject({ timeout: 95_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
    expect(options.env).toEqual({ HOME: expect.any(String), PATH: '/opt/homebrew/bin:/usr/bin:/bin', TMPDIR: options.cwd });
    expect(path.dirname(options.cwd)).toBe(path.resolve(os.tmpdir()));
    expect(fs.existsSync(options.cwd)).toBe(false);
  });

  it('조건부 갱신이 0건이면 CLI를 부르지 않는다', async () => {
    const stale = { ...row };
    row.status = 'running';
    await expect(processRequest(stale, deps)).resolves.toBe(false);
    expect(deps.runGemini).not.toHaveBeenCalled();
    expect(row.status).toBe('running');
  });

  it('결과를 두 번 나누지 못하면 오류로 끝낸다', async () => {
    deps.runGemini.mockResolvedValue({ stdout: geminiReply('가짜 단일 결과') });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(deps.runGemini).toHaveBeenCalledTimes(2);
    expect(deps.runGemini.mock.calls[0][3]).toEqual(deps.runGemini.mock.calls[1][3]);
    expect(row).toMatchObject({ status: 'error', error: '결과를 세 안으로 나누지 못했습니다', results: null });
  });

  it('형식 오류 이후 두 번째 결과가 유효하면 저장한다', async () => {
    deps.runGemini.mockResolvedValueOnce({ stdout: geminiReply('가짜 단일 결과') });
    await expect(processRequest(row, deps)).resolves.toBe(true);
    expect(deps.runGemini).toHaveBeenCalledTimes(2);
    expect(row.status).toBe('done');
  });

  it.each([
    ['format', 'not-json'],
    ['format', '[]\n' + geminiReply(REPLY)],
    ['format', JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: REPLY, denied_actions: {} } })],
    ['final', JSON.stringify({ event: 'result', result: { status: 'ERROR', error: SOURCE } })],
    ['terminal', geminiReply(REPLY) + geminiReply(REPLY)],
    ['tool', JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool' } }) + '\n' + geminiReply(REPLY)],
    ['tool', JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: REPLY, denied_actions: [{}] } })],
  ])('CLI의 불완전하거나 허용되지 않은 응답을 저장하지 않는다 (%s)', async (reason, stdout) => {
    deps.runGemini.mockResolvedValue({ stdout });
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(row).toMatchObject({ status: 'error', results: null, error: '생성에 실패했습니다' });
    expect(deps.runGemini).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`AI 응답 오류 (${reason})`));
    expect(JSON.stringify(deps.log.mock.calls)).not.toContain(SOURCE);
  });

  it.each([[1, null], [null, 'SIGTERM']])('CLI 실행 오류의 코드나 신호를 기록한다 (%s, %s)', async (code, signal) => {
    const output = '가짜 결과 유출 검사';
    deps.runGemini.mockRejectedValue(Object.assign(new Error(`실행 실패 ${SOURCE}`), { code, signal, stdout: output, stderr: SOURCE }));
    await expect(processRequest(row, deps)).resolves.toBe(false);
    expect(deps.runGemini).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ status: 'error', error: '생성에 실패했습니다', finished_at: '2026-01-12T01:00:00.000Z' });
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`AI 실행 오류 (${code ?? signal})`));
    const logged = JSON.stringify(deps.log.mock.calls);
    expect(logged).not.toContain(SOURCE);
    expect(logged).not.toContain(output);
  });

  it('CLI 시간 초과를 알린다', async () => {
    deps.runGemini.mockRejectedValue(Object.assign(new Error('가짜 실행 오류'), { killed: true, signal: 'SIGKILL' }));
    await processRequest(row, deps);
    expect(row).toMatchObject({ status: 'error', error: '시간이 너무 오래 걸렸습니다' });
  });

  it('CLI가 먼저 시간 제한에 도달해도 시간 초과를 알린다', async () => {
    deps.runGemini.mockRejectedValue(Object.assign(new Error('가짜 실행 오류'), { code: 3 }));
    await processRequest(row, deps);
    expect(row).toMatchObject({ status: 'error', error: '시간이 너무 오래 걸렸습니다' });
  });

  it('생성 중 삭제된 요청을 다시 만들지 않는다', async () => {
    deps.runGemini.mockImplementation(async () => {
      rows.pop();
      return { stdout: geminiReply(REPLY) };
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
      expect(deps.runGemini).not.toHaveBeenCalled();
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['{}', '비율이 없습니다'],
    ['가짜_설정_내용', 'ratios.json JSON 형식 오류'],
  ])('비율 설정이 필요한 지시문에서 실패 사유만 로그에 남긴다 (%s)', async (content, reason) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-ai-edit-'));
    try {
      const promptsDir = path.join(dir, 'prompts');
      fs.mkdirSync(promptsDir);
      fs.copyFileSync(path.join(fixtureDir, 'prompts/간결하게.txt'), path.join(promptsDir, '간결하게.txt'));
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
    expect(deps.runGemini).not.toHaveBeenCalled();
  });
});

describe('사전 예열 워커 풀', () => {
  it('미리 띄운 워커로 시동 대기 없이 처리하고 임시 폴더를 정리한다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-pool-'));
    const spawnLog = path.join(dir, 'spawns');
    const fakeWorker = [
      "const fs = require('node:fs');",
      "const spawnLog = process.argv[1];",
      "fs.appendFileSync(spawnLog, process.pid + '\\n');",
      "setTimeout(() => process.stdout.write(JSON.stringify({ event: 'init' }) + '\\n'), 120);",
      "let data = '';",
      "process.stdin.on('data', chunk => { data += chunk; });",
      "process.stdin.on('end', () => {",
      "  const req = JSON.parse(data.trim());",
      "  const res = JSON.stringify({ edits: ['안1', '안2', req.message.content.slice(0, 5)] });",
      "  process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: res } }) + '\\n');",
      "});",
    ].join('\n');
    const pool = createAgyPool({
      file: process.execPath,
      args: ['-e', fakeWorker, spawnLog],
      tmpDir: dir,
      envBase: { HOME: dir, PATH: '/usr/bin:/bin' },
      requestTimeoutMs: 5000,
      initTimeoutMs: 5000,
      idleTtlMs: 60_000,
    });
    try {
      pool.warm();
      await new Promise(resolve => setTimeout(resolve, 250));
      const t0 = Date.now();
      const { stdout } = await pool.run(JSON.stringify({ event: 'user', message: { content: '가짜 요청 본문' } }) + '\n');
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(110);
      expect(stdout).toContain('SUCCESS');
      await new Promise(resolve => setTimeout(resolve, 200));
      const spawns = fs.readFileSync(spawnLog, 'utf8').trim().split('\n');
      expect(spawns.length).toBeGreaterThanOrEqual(2);
    } finally {
      pool.close();
      await new Promise(resolve => setTimeout(resolve, 50));
      const remaining = fs.readdirSync(dir).filter(name => name.startsWith('today-ai-edit-'));
      expect(remaining).toEqual([]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('CLI 실행 시간을 초과하면 같은 실행 그룹의 하위 프로세스도 끝낸다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-group-'));
  const pidFile = path.join(dir, 'pid');
  const marker = path.join(dir, 'continued');
  const parent = [
    "const fs = require('node:fs');",
    "const { spawn } = require('node:child_process');",
    "const [pidFile, marker] = process.argv.slice(1);",
    "const helper = spawn(process.execPath, ['-e', \"setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'alive'), 900);\", marker], { stdio: 'ignore' });",
    "fs.writeFileSync(pidFile, String(helper.pid));",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  try {
    await expect(runFile(process.execPath, ['-e', parent, pidFile, marker], {
      cwd: dir, env: {}, timeout: 200, killSignal: 'SIGKILL', maxBuffer: 4096,
    }, '')).rejects.toMatchObject({ killed: true, signal: 'SIGKILL' });
    expect(fs.existsSync(pidFile)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(fs.existsSync(marker)).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('다른 실행 그룹이 출력 파이프를 열고 있어도 제한 시간에 요청을 끝낸다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.test-ai-edit-pipe-'));
  const pidFile = path.join(dir, 'pid');
  const parent = [
    "const { spawn } = require('node:child_process');",
    "const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000);'], { detached: true, stdio: ['ignore','inherit','ignore'] });",
    "require('node:fs').writeFileSync(process.argv[1], String(helper.pid));",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const outcome = runFile(process.execPath, ['-e', parent, pidFile], {
    cwd: dir, env: {}, timeout: 250, killSignal: 'SIGKILL', maxBuffer: 4096,
  }, '').catch(error => error);
  let probeTimer;
  try {
    const expired = new Promise(resolve => { probeTimer = setTimeout(() => resolve('pending'), 900); });
    await expect(Promise.race([outcome, expired])).resolves.toMatchObject({ killed: true, signal: 'SIGKILL' });
    expect(fs.existsSync(pidFile)).toBe(true);
  } finally {
    clearTimeout(probeTimer);
    if (fs.existsSync(pidFile)) {
      const helperPid = Number(fs.readFileSync(pidFile, 'utf8'));
      try { process.kill(-helperPid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await outcome;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('수동 실행', () => {
  it('직접 입력 지시를 단발 시험 실행에도 넘긴다', async () => {
    Object.assign(row, { menu: '직접 입력', instruction: '가짜 지시' });
    await expect(runOnce(row.id, { ...deps, dryRun: true })).resolves.toBe(true);
    expect(JSON.parse(deps.runGemini.mock.calls[0][3]).message.content).toContain('가짜 지시');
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
  let handle;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { handle?.close(); handle = null; });

  it('시작 시 남아 있는 running만 오류로 바꾼다', async () => {
    const running = request({ id: 'running', status: 'running' });
    rows.push(running);
    handle = await startDaemon(deps);
    expect(running).toMatchObject({ status: 'error', error: '생성이 중단되었습니다', finished_at: '2026-01-12T01:00:00.000Z' });
    expect(row.status).toBe('pending');
  });

  it('한 시간마다 7일을 넘긴 행만 지운다', async () => {
    rows.pop();
    rows.push(
      request({ id: 'expired', status: 'done', created_at: '2026-01-05T00:59:59.999Z' }),
      request({ id: 'boundary', status: 'error', created_at: '2026-01-05T01:00:00.000Z' }),
    );
    handle = await startDaemon(deps);
    expect(rows.map(item => item.id)).toEqual(['expired', 'boundary']);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(rows.map(item => item.id)).toEqual(['boundary']);
  });

  it('실시간과 재검색 요청이 겹쳐도 두 건씩 한 번만 처리한다', async () => {
    rows.push(request({ id: 'request-2' }), request({ id: 'request-3' }));
    const complete = [];
    deps.runGemini.mockImplementation(() => new Promise(resolve => complete.push(() => resolve({ stdout: geminiReply(REPLY) }))));
    handle = await startDaemon(deps);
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
    expect(deps.runGemini).toHaveBeenCalledTimes(3);
  });

  it('3초마다 재검색하고 11분 넘게 남은 running을 정리한다', async () => {
    handle = await startDaemon(deps);
    const stuck = request({ id: 'stuck', status: 'running', claimed_at: '2026-01-12T00:48:59.999Z' });
    const recent = request({ id: 'recent', status: 'running', claimed_at: '2026-01-12T00:49:00.000Z' });
    rows.push(stuck, recent);
    await vi.advanceTimersByTimeAsync(2999);
    expect(row.status).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(stuck).toMatchObject({ status: 'error', error: '생성이 중단되었습니다' });
    expect(recent.status).toBe('running');
    expect(row.status).toBe('done');
  });
});
