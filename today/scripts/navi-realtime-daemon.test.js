import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Only the two external boundaries are replaced: Supabase and paid model processes.
// Prompts, files, verification gates and orchestration all run as production code.
const state = vi.hoisted(() => ({ entries: [], comments: [], calls: [], behavior: null, queryError: null, subscribed: null, beforeInsert: null }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal();
  const real = actual.default;
  return { ...actual, default: {
    ...real,
    existsSync(p) { return String(p).endsWith('/apps/today/.env.local') || real.existsSync(p); },
    readFileSync(p, ...args) {
      if (String(p).endsWith('/apps/today/.env.local')) return 'SUPABASE_URL=https://test.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-only-key';
      return real.readFileSync(p, ...args);
    },
    mkdirSync(p, ...args) {
      if (String(p).endsWith('/.local/state/navi-daemon')) return;
      return real.mkdirSync(p, ...args);
    },
  } };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    channel() {
      const channel = { on() { return channel; }, subscribe(fn) { state.subscribed = fn; return channel; } };
      return channel;
    },
    from(table) {
      const filters = [];
      let inserted;
      const query = {
        select() { return query; },
        eq(key, value) { filters.push(r => r[key] === value); return query; },
        is(key, value) { filters.push(r => (r[key] ?? null) === value); return query; },
        in(key, values) { filters.push(r => values.includes(r[key])); return query; },
        gte(key, value) { filters.push(r => r[key] >= value); return query; },
        order() { return query; },
        insert(row) { inserted = row; return query; },
        async single() { const r = await query; return { ...r, data: r.data?.[0] ?? null }; },
        then(resolve, reject) {
          if (state.queryError === table) return Promise.resolve({ data: null, error: { message: 'DB unavailable' } }).then(resolve, reject);
          if (inserted) {
            state.beforeInsert?.(inserted);
            if (state.comments.some(c => c.id === inserted.id)) return Promise.resolve({ data: null, error: { code: '23505' } }).then(resolve, reject);
            const row = { id: 'generated-id', created_at: new Date().toISOString(), deleted_at: null, ...inserted };
            state.comments.push(row);
            return Promise.resolve({ data: [row], error: null }).then(resolve, reject);
          }
          const rows = table === 'today_entries' ? state.entries : state.comments;
          return Promise.resolve({ data: rows.filter(r => filters.every(f => f(r))).map(r => ({ ...r })), error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  }),
}));
vi.mock('node:child_process', () => {
  const run = (...args) => {
    const result = Promise.resolve().then(() => state.behavior(...args));
    result.child = { stdin: { end() {} } };
    return result;
  };
  run[Symbol.for('nodejs.util.promisify.custom')] = run;
  return { execFile: run };
});

const mailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-mail-test-'));
process.env.NAVI_GMAIL_CONFIG = path.join(mailDir, 'gmail.json');
process.env.NAVI_SOYOUN_MAIL_STATE = path.join(mailDir, 'state.json');
const BOT = 'f74a3d8a-f449-4c25-82d1-509dc70a9988';
const originalArgv = process.argv;
let exitSpy;
let logSpy;
let hook;
let onSpy;

function aiComment(overrides = {}) {
  return { id: 'existing-ai', entry_id: 'entry-1', author_id: BOT, body: '기존 댓글', created_at: '2026-01-01T03:00:00Z', deleted_at: null, ...overrides };
}

beforeEach(() => {
  vi.resetModules();
  state.entries = [{ id: 'entry-1', kind: 'navi', title: '일기', content: '오늘 산책했다.', is_shared: true, deleted_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }];
  state.comments = [];
  state.calls = [];
  state.queryError = null;
  state.beforeInsert = null;
  hook = () => {};
  state.behavior = async (file, args, options) => {
    const output = args[args.indexOf('--output-last-message') + 1];
    state.calls.push({ file, args, options, output });
    if (!file.endsWith('/codex')) throw new Error(`unexpected model process: ${file}`);
    const text = /verdict-/.test(output)
      ? JSON.stringify({ ok: true, problems: [], fix: '' })
      : '산책 한 번에 오늘의 기분도 한 바퀴 돌았네요.';
    fs.writeFileSync(output, text);
    hook({ output });
    return { stdout: text, stderr: '' };
  };
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`test exit ${code}`); });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  process.argv = originalArgv;
  exitSpy.mockRestore();
  logSpy.mockRestore();
  onSpy?.mockRestore();
  onSpy = null;
  vi.clearAllTimers();
  vi.useRealTimers();
});
async function run(mode = '--once', extra = []) {
  process.argv = ['node', '/Users/gio_c/apps/today/scripts/navi-realtime-daemon.mjs', mode, 'entry-1', ...extra];
  await import('./navi-realtime-daemon.mjs').catch(e => {
    if (!/^test exit \d+$/.test(e.message)) throw e;
  });
}

function expectSolCalls(calls) {
  for (const { file, args, options } of calls) {
    expect(file).toMatch(/\/codex$/);
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-6.2-sol');
    expect(args).toContain('model_reasoning_effort="xhigh"');
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(options.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(options.env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
  }
}

describe('automatic comments with Sol and submission guards', () => {
  it('falls back to Claude for every pass when Codex rejects the model', async () => {
    state.behavior = async (file, args, options) => {
      state.calls.push({ file, args, options });
      if (file.endsWith('/codex')) {
        const e = new Error('codex failed');
        e.stderr = "ERROR: The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.";
        throw e;
      }
      expect(file).toBe('/opt/homebrew/bin/claude');
      expect(options.env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
      const prompt = args[args.indexOf('-p') + 1];
      const text = /팩트체커|톤 검토자/.test(prompt)
        ? JSON.stringify({ ok: true, problems: [], fix: '' })
        : '산책 한 번에 오늘의 기분도 한 바퀴 돌았네요.';
      return { stdout: `${text}\n`, stderr: '' };
    };
    await run();
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0].body).toBe('산책 한 번에 오늘의 기분도 한 바퀴 돌았네요.');
    const claudeCalls = state.calls.filter(c => c.file.endsWith('/claude'));
    expect(claudeCalls).toHaveLength(3);
    expect(claudeCalls[1].args[claudeCalls[1].args.indexOf('--allowedTools') + 1]).toBe('Read,WebSearch,WebFetch');
    expect(claudeCalls[0].args[claudeCalls[0].args.indexOf('--allowedTools') + 1]).toBe('Read');
  });

  it.each(['navi', 'soyoun_navi'])('uses GPT-6.2 Sol xhigh for all passes on %s', async kind => {
    state.entries[0].kind = kind;
    await run();
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0].body).toBe('산책 한 번에 오늘의 기분도 한 바퀴 돌았네요.');
    expect(state.calls.map(c => path.basename(c.output))).toEqual(['draft.txt', 'verdict-fact.json', 'verdict-tone.json']);
    expectSolCalls(state.calls);
    expect(state.calls.map(c => c.args.find(arg => arg.startsWith('web_search=')))).toEqual([
      'web_search="disabled"', 'web_search="live"', 'web_search="disabled"',
    ]);
  });
  it('holds the comment and logs both CLI errors when Sol and Claude are unavailable', async () => {
    state.behavior = async (file, args, options) => {
      state.calls.push({ file, args, options });
      const out = file.endsWith('/codex') ? 'Codex usage limit reached\n' : "You've hit your weekly limit\n";
      throw Object.assign(new Error('Command failed'), { stdout: out, stderr: '' });
    };
    await run();
    const lines = logSpy.mock.calls.map(c => c.join(' '));
    expect(lines.find(l => l.includes('PROVIDER-FALLBACK'))).toContain('Codex usage limit reached');
    expect(lines.find(l => l.includes('generation failed'))).toContain("You've hit your weekly limit");
    expect(state.comments).toHaveLength(0);
    expect(state.calls.map(c => path.basename(c.file))).toEqual(['codex', 'claude']);
    expectSolCalls(state.calls.slice(0, 1));
  });
  it.each([null, '2026-01-01T04:00:00Z'])('does not recreate an existing or deleted AI comment (%s)', async deleted_at => {
    state.comments = [aiComment({ deleted_at })];
    await run();
    expect(state.comments).toHaveLength(1);
    expect(state.calls).toHaveLength(0);
  });
  it('discards a draft if another AI comment arrives during generation', async () => {
    hook = () => { if (!state.comments.length) state.comments.push(aiComment()); };
    await run();
    expect(state.comments.map(c => c.id)).toEqual(['existing-ai']);
  });
  it('discards a draft if the entry changes during generation', async () => {
    hook = () => { state.entries[0].updated_at = '2026-01-01T05:00:00Z'; };
    await run();
    expect(state.comments).toHaveLength(0);
    expect(state.calls).toHaveLength(3);
  });
  it.each([{ is_shared: false }, { deleted_at: '2026-01-01T05:00:00Z' }, { kind: 'memo' }, { content: '<p></p>' }])('does not generate for an ineligible entry %o', async change => {
    Object.assign(state.entries[0], change);
    await run();
    expect(state.comments).toHaveLength(0);
    expect(state.calls).toHaveLength(0);
  });
  it('fails closed when the comments query fails', async () => {
    state.queryError = 'today_comments';
    await run();
    expect(state.comments).toHaveLength(0);
    expect(state.calls).toHaveLength(0);
  });
  it('uses Sol for a pending human reply and prevents another reply to itself', async () => {
    state.comments = [aiComment(), aiComment({ id: 'human-reply', author_id: 'human', created_at: '2026-01-01T04:00:00Z' })];
    await run('--reply');
    expect(state.comments).toHaveLength(3);
    expect(state.comments[2].body).toBe('산책 한 번에 오늘의 기분도 한 바퀴 돌았네요.');
    expect(state.calls).toHaveLength(3);
    expectSolCalls(state.calls);
    vi.resetModules();
    await run('--reply');
    expect(state.comments).toHaveLength(3);
  });
  it('uses Sol for both revisions and holds when fact verification still fails', async () => {
    hook = ({ output }) => {
      if (output.endsWith('verdict-fact.json')) fs.writeFileSync(output, '{"ok":false,"problems":["unverified"]}');
      if (output.endsWith('revised.txt')) expect(fs.readFileSync(path.join(path.dirname(output), 'draft.txt'), 'utf8')).not.toBe('');
    };
    await run();
    expect(state.comments).toHaveLength(0);
    expect(state.calls).toHaveLength(9);
    expect(state.calls.filter(c => c.output.endsWith('revised.txt'))).toHaveLength(2);
    expectSolCalls(state.calls);
  });
  it('dry run verifies but does not insert', async () => {
    await run('--once', ['--dry-run']);
    expect(state.calls).toHaveLength(3);
    expect(state.comments).toHaveLength(0);
  });
  it('treats a concurrent deterministic-ID insert as already submitted', async () => {
    state.beforeInsert = row => state.comments.push({ ...aiComment(), ...row });
    await run();
    expect(state.comments).toHaveLength(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
  it('does not publish a stale reply when a new human message arrives', async () => {
    state.comments = [aiComment(), aiComment({ id: 'reply-1', author_id: 'human', created_at: '2026-01-01T04:00:00Z' })];
    hook = () => {
      if (state.comments.length === 2) state.comments.push(aiComment({ id: 'reply-2', author_id: 'human', created_at: '2026-01-01T05:00:00Z' }));
    };
    await run('--reply');
    expect(state.comments.map(c => c.id)).toEqual(['existing-ai', 'reply-1', 'reply-2']);
  });
  it('does not recreate an intentionally deleted legacy AI reply', async () => {
    state.comments = [
      aiComment(),
      aiComment({ id: 'human-reply', author_id: 'human', created_at: '2026-01-01T04:00:00Z' }),
      aiComment({ id: 'legacy-random-id', created_at: '2026-01-01T05:00:00Z', deleted_at: '2026-01-01T06:00:00Z' }),
    ];
    await run('--reply');
    expect(state.comments).toHaveLength(3);
    expect(state.calls).toHaveLength(0);
  });
});

describe('daemon scheduling', () => {
  async function start() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    onSpy = vi.spyOn(process, 'on').mockReturnValue(process);
    process.argv = ['node', '/Users/gio_c/apps/today/scripts/navi-realtime-daemon.mjs'];
    await import('./navi-realtime-daemon.mjs');
    state.subscribed('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(1);
  }
  it('waits one hour after the last edit, even when creation was earlier', async () => {
    state.entries[0].updated_at = '2026-01-01T01:30:00Z';
    await start();
    await vi.advanceTimersByTimeAsync(29 * 60 * 1000);
    expect(state.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(state.comments).toHaveLength(1);
  });
  it('retries missed comments on the next scan without a reconnect', async () => {
    const success = state.behavior;
    state.behavior = async () => { throw new Error('Codex temporarily unavailable'); };
    await start();
    expect(state.comments).toHaveLength(0);
    state.behavior = success;
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(state.comments).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(state.comments).toHaveLength(1);
  });
});

describe('soyoun mail', () => {
  let inserts;
  beforeEach(() => {
    fs.rmSync(process.env.NAVI_SOYOUN_MAIL_STATE, { force: true });
    fs.writeFileSync(process.env.NAVI_GMAIL_CONFIG, JSON.stringify({ client_id: 'c', client_secret: 's', refresh_token: 'r', label_id: 'Label_1', address: 'me@example.com' }));
    inserts = [];
    vi.stubGlobal('fetch', async (url, init) => {
      if (String(url).startsWith('https://oauth2')) return { ok: true, json: async () => ({ access_token: 'a', expires_in: 3600 }) };
      inserts.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ id: 'm' }) };
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  async function start() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:30:00Z'));
    fs.writeFileSync(process.env.NAVI_SOYOUN_MAIL_STATE, JSON.stringify({ since: '2026-01-01T00:00:00Z', sent: [] }));
    onSpy = vi.spyOn(process, 'on').mockReturnValue(process);
    process.argv = ['node', '/Users/gio_c/apps/today/scripts/navi-realtime-daemon.mjs'];
    await import('./navi-realtime-daemon.mjs');
    state.subscribed('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(1);
  }
  it('mails a shared soyoun entry once, only after one hour without edits', async () => {
    state.entries[0].kind = 'soyoun_navi';
    await start(); // 마지막 수정 30분 후
    expect(inserts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(25 * 60 * 1000);
    expect(inserts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000); // 정착 1시간이 지난 다음 재검색
    expect(inserts).toHaveLength(1);
    expect(inserts[0].labelIds).toEqual(['Label_1']);
    state.entries[0].content = '<p>고쳐 쓴 글</p>';
    state.entries[0].updated_at = '2026-01-01T01:00:00Z';
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(inserts).toHaveLength(1);
  });
  it('does not mail Gio navi entries', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(inserts).toHaveLength(0);
  });
  it('--mail-soyoun --dry-run builds the mail without sending', async () => {
    state.entries[0].kind = 'soyoun_navi';
    process.argv = ['node', '/Users/gio_c/apps/today/scripts/navi-realtime-daemon.mjs', '--mail-soyoun', 'entry-1', '--dry-run'];
    await import('./navi-realtime-daemon.mjs').catch(e => { if (!/^test exit \d+$/.test(e.message)) throw e; });
    expect(inserts).toHaveLength(0);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(logSpy.mock.calls.map(c => c.join(' ')).join('\n')).toContain('[dry-run] soyoun-mail entry-1: [투데이 소연 새 글] 2026-01-01 일기');
  });
});
